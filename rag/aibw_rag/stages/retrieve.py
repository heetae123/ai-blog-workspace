"""Retrieve stage: for each question, ask every retriever (a "leg": embedder + index) for its
best chunks and, with several legs, fuse the rankings into one.

Fusion methods, over the union of the legs' candidates (ranks start at 1):

- ``rrf``      score(c) = sum over legs that found c of weight / (rrf_k + rank)
- ``weighted`` score(c) = sum over legs of weight * norm(c) / sum of all weights, where ``norm``
  is the leg's candidate score min-max scaled to [0, 1] (0 if the leg did not find c)
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from time import perf_counter
from typing import Any

import numpy as np

from ..core.config import check_keys, opt_int, opt_str
from ..core.errors import ConfigError, DataError
from ..core.hashing import digest
from ..core.models import RESULTS_FILE, Hit, QueryResult, write_jsonl
from ..core.protocols import Embedder, Index
from ..core.sparse import SparseVector
from ..core.stage import StageContext
from . import embed
from . import index as index_stage

VERSION = "3"  # 3: chunks with no similarity to the question are not candidates; exact RRF ties
FUSIONS = ("rrf", "weighted")

# One leg's candidates: chunk position -> (rank, score).
Candidates = dict[int, tuple[int, float]]


@dataclass(frozen=True)
class Leg:
    """One retriever, ready to search. ``chunk_ids[i]`` is the chunk at index position ``i``."""

    name: str
    embedder: Embedder
    index: Index
    chunk_ids: tuple[str, ...]


def normalize_config(raw: Mapping[str, Any]) -> dict[str, Any]:
    """Fill defaults. ``legs``, ``weights`` and ``queries_sha256`` are added by the pipeline and
    are therefore rejected here."""
    where = "[retrieve]"
    check_keys(raw, {"top_k", "candidate_k", "fusion", "rrf_k"}, where)
    out: dict[str, Any] = {
        "top_k": opt_int(raw, "top_k", 20, where, minimum=1, maximum=1000),
        "candidate_k": opt_int(raw, "candidate_k", 50, where, minimum=1, maximum=5000),
        "fusion": opt_str(raw, "fusion", "rrf", where, choices=FUSIONS),
        "rrf_k": opt_int(raw, "rrf_k", 60, where, minimum=1),
    }
    if out["candidate_k"] < out["top_k"]:
        raise ConfigError(
            f"{where}: candidate_k ({out['candidate_k']}) must be at least top_k ({out['top_k']})"
        )
    return out


def load_leg(name: str, embedding_dir: Path, index_dir: Path) -> Leg:
    """Load one retriever from its embed and index outputs."""
    embedder = embed.load_embedder(embedding_dir)
    chunk_ids = embed.load_chunk_ids(embedding_dir)
    index = index_stage.load_index(index_dir)
    if index.size != len(chunk_ids):
        raise DataError(
            f"retriever {name!r}: the index holds {index.size} vectors but the embedding lists "
            f"{len(chunk_ids)} chunks; re-run from the embed stage"
        )
    return Leg(name, embedder, index, chunk_ids)


def _leg_weights(legs: Sequence[Leg], config: Mapping[str, Any]) -> list[float]:
    weights = config.get("weights") or {}
    out: list[float] = []
    for leg in legs:
        weight = weights.get(leg.name)
        if weight is None or not math.isfinite(weight) or weight <= 0:
            raise ConfigError(f"retriever {leg.name!r} needs a weight greater than 0")
        out.append(float(weight))
    return out


def _min_max(candidates: Candidates) -> dict[int, float]:
    """Scores scaled to [0, 1] within one leg; if all are equal, all become 1."""
    scores = [score for _, score in candidates.values()]
    if not scores:
        return {}
    low, high = min(scores), max(scores)
    if high == low:
        return dict.fromkeys(candidates, 1.0)
    return {pos: (score - low) / (high - low) for pos, (_, score) in candidates.items()}


def _fuse(
    found: Sequence[Candidates], weights: Sequence[float], method: str, rrf_k: int
) -> Mapping[int, float | Fraction]:
    """Fused score of every chunk any leg found.

    RRF: ``score(c) = sum_legs w_leg / (rrf_k + rank_leg(c))``, summed as exact fractions.
    Different rank pairs can be mathematically equal (1/66 + 1/99 = 1/72 + 1/88) and floating
    point would order such ties by rounding error instead of by position in the corpus.
    Weighted: ``score(c) = sum_legs w_leg * minmax_leg(c) / sum_legs w_leg``.
    """
    positions = set().union(*found)
    if method == "rrf":
        exact = [Fraction(w) for w in weights]
        return {
            pos: sum(
                (w / (rrf_k + c[pos][0]) for c, w in zip(found, exact, strict=True) if pos in c),
                Fraction(0),
            )
            for pos in positions
        }
    if method != "weighted":
        raise ConfigError(f"fusion must be one of {list(FUSIONS)}, got {method!r}")
    norms = [_min_max(c) for c in found]
    total = math.fsum(weights)
    return {
        pos: math.fsum(w * n.get(pos, 0.0) for n, w in zip(norms, weights, strict=True)) / total
        for pos in positions
    }


def _is_zero(vector: Any) -> bool:
    """True when the question shares nothing with the vocabulary the embedder learned."""
    values = vector.values if isinstance(vector, SparseVector) else vector
    return not bool(np.any(values))


def search(
    query: str, legs: Sequence[Leg], config: Mapping[str, Any]
) -> tuple[list[Hit], dict[str, float]]:
    """Rank chunks for one question. Returns (hits, timing in milliseconds).

    With one leg the hit score is that leg's score. With several legs it is the fused score; ties
    go to the chunk that comes first in the corpus.

    A chunk is a candidate of a leg only if it has some similarity to the question. With the
    cosine and dot metrics a score of exactly 0 means "shares nothing"; a dense index still
    returns such chunks (in corpus order) to fill ``candidate_k``, and fusion would then reward
    the first chunks of the corpus for a match that never happened. Those are dropped here, and a
    leg whose question vector is all zeros is not searched at all. Euclidean distance has no such
    "nothing in common" value, so its candidates are all kept.
    """
    if not legs:
        raise ConfigError("retrieval needs at least one retriever")
    chunk_ids = legs[0].chunk_ids
    for leg in legs[1:]:
        if leg.chunk_ids != chunk_ids:
            raise DataError(
                f"retrievers {legs[0].name!r} and {leg.name!r} index different chunks; "
                "they must be built from the same chunk output"
            )
    top_k, candidate_k = int(config["top_k"]), int(config["candidate_k"])

    timing: dict[str, float] = {}
    began = perf_counter()
    found: list[Candidates] = []
    for leg in legs:
        started = perf_counter()
        vector = leg.embedder.embed_query(query)
        embedded = perf_counter()
        if _is_zero(vector):
            positions, scores = np.empty(0, dtype=np.int64), np.empty(0, dtype=np.float64)
        else:
            positions, scores = leg.index.search(vector, candidate_k)
        searched = perf_counter()
        timing[f"embed_query.{leg.name}"] = (embedded - started) * 1000
        timing[f"search.{leg.name}"] = (searched - embedded) * 1000
        pairs = list(zip(positions.tolist(), scores.tolist(), strict=True))
        if leg.index.metric in ("cosine", "dot"):  # the index decides what a score means
            pairs = [(pos, score) for pos, score in pairs if score != 0.0]
        found.append({pos: (rank, score) for rank, (pos, score) in enumerate(pairs, start=1)})

    started = perf_counter()
    method = str(config["fusion"])
    final: Mapping[int, float | Fraction]
    if len(legs) == 1:
        final = {pos: score for pos, (_, score) in found[0].items()}
        order = list(final)[:top_k]  # already ranked by the index
    else:
        final = _fuse(found, _leg_weights(legs, config), method, int(config["rrf_k"]))
        order = sorted(final, key=lambda pos: (-final[pos], pos))[:top_k]

    hits: list[Hit] = []
    for rank, pos in enumerate(order, start=1):
        detail: dict[str, Any] = {} if len(legs) == 1 else {"fusion": method}
        detail["legs"] = {
            leg.name: {"rank": c[pos][0], "score": c[pos][1]}
            for leg, c in zip(legs, found, strict=True)
            if pos in c
        }
        hits.append(Hit(chunk_ids[pos], rank, float(final[pos]), detail))
    ended = perf_counter()
    timing["fuse"] = (ended - started) * 1000
    timing["total"] = (ended - began) * 1000
    return hits, timing


def run(ctx: StageContext) -> None:
    """Retrieve for every evaluation question and write ``results.jsonl``."""
    queries = ctx.params["queries"]
    if digest(queries) != ctx.config["queries_sha256"]:
        raise DataError("the questions passed to retrieve do not match its settings")
    names = ctx.config["legs"]
    legs = [
        load_leg(name, ctx.inputs[f"embedding:{name}"].path, ctx.inputs[f"index:{name}"].path)
        for name in names
    ]

    results: list[QueryResult] = []
    for item in queries:
        hits, timing = search(item["query"], legs, ctx.config)
        results.append(QueryResult(item["id"], item["query"], tuple(hits), timing))
    write_jsonl(ctx.out_dir / RESULTS_FILE, (r.to_dict() for r in results))

    totals = [r.timing_ms["total"] for r in results]
    p50, p95 = np.percentile(totals, [50, 95]) if totals else (0.0, 0.0)
    ctx.stats.update(
        n_queries=len(results),
        n_empty=sum(not r.hits for r in results),
        latency_p50_ms=float(p50),
        latency_p95_ms=float(p95),
        legs=list(names),
        fusion=ctx.config["fusion"] if len(legs) > 1 else "none",
    )
