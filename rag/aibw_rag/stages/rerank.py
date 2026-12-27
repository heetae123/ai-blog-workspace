"""Rerank stage: re-order the retrieved candidates and keep the best ``top_n``.

Three methods, all written directly:

- ``none``    keep the retrieval order.
- ``mmr``     maximal marginal relevance (Carbonell & Goldstein, 1998): pick greedily, maximizing
              ``lambda * rel(c) - (1 - lambda) * max_{s in selected} sim(c, s)``, so that a chunk
              that repeats an already selected one is pushed down.
- ``lexical`` mix the retrieval score with how much of the question a chunk covers and how close
              together the matched tokens are.

``rel(c)`` is the previous score min-max normalized over the candidates:
``(score - min) / (max - min)``, or 1.0 when all scores are equal. Ties are always broken by the
smaller previous rank.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Mapping, Sequence, Set
from time import perf_counter
from typing import Any

import numpy as np

from ..core.config import check_keys, opt_bool, opt_float, opt_int, opt_str, table
from ..core.errors import ConfigError, DataError
from ..core.models import (
    CHUNKS_FILE,
    RESULTS_FILE,
    Chunk,
    Hit,
    QueryResult,
    read_chunks,
    read_query_results,
    write_jsonl,
)
from ..core.protocols import Embedding
from ..core.sparse import CSRMatrix
from ..core.stage import StageContext
from ..core.tokenize import Tokenizer, normalize_tokenizer_config

VERSION = "1"

KINDS = ("none", "mmr", "lexical")
_COMMON_KEYS = {"kind", "top_n"}
_KIND_KEYS: dict[str, set[str]] = {
    "none": set(),
    "mmr": {"lambda", "leg"},
    "lexical": {"weight", "proximity", "tokenizer"},
}


def normalize_config(raw: Mapping[str, Any]) -> dict[str, Any]:
    """Fill defaults and validate; settings of another ``kind`` are rejected."""
    where = "[rerank]"
    kind = opt_str(raw, "kind", "none", where, choices=KINDS)
    check_keys(raw, _COMMON_KEYS | _KIND_KEYS[kind], f"{where} with kind = {kind!r}")
    cfg: dict[str, Any] = {
        "kind": kind,
        "top_n": opt_int(raw, "top_n", 5, where, minimum=1, maximum=100),
    }
    if kind == "mmr":
        cfg["lambda"] = opt_float(raw, "lambda", 0.7, where, minimum=0.0, maximum=1.0)
        cfg["leg"] = opt_str(raw, "leg", "", where)
    elif kind == "lexical":
        cfg["weight"] = opt_float(raw, "weight", 0.5, where, minimum=0.0, maximum=1.0)
        cfg["proximity"] = opt_bool(raw, "proximity", True, where)
        cfg["tokenizer"] = normalize_tokenizer_config(table(raw, "tokenizer", where))
    return cfg


def vector_leg(config: Mapping[str, Any]) -> str | None:
    """The retriever whose chunk vectors are needed: only ``mmr`` needs any ("" = not chosen)."""
    if config["kind"] != "mmr":
        return None
    return str(config["leg"])


def min_window(tokens: Sequence[str], wanted: Set[str]) -> int:
    """Length of the shortest run of consecutive ``tokens`` holding every token of ``wanted``;
    0 when ``wanted`` is empty or not completely present."""
    if not wanted:
        return 0
    inside: Counter[str] = Counter()
    best = 0
    left = 0
    for right, token in enumerate(tokens):
        if token in wanted:
            inside[token] += 1
        # Shrink from the left for as long as the window still holds everything.
        while len(inside) == len(wanted):
            length = right - left + 1
            if best == 0 or length < best:
                best = length
            first = tokens[left]
            if first in inside:
                inside[first] -= 1
                if not inside[first]:
                    del inside[first]
            left += 1
    return best


def _relevance(hits: Sequence[Hit]) -> list[float]:
    """Min-max normalization ``(score - min) / (max - min)``; all equal -> 1.0."""
    scores = [h.score for h in hits]
    low, high = min(scores), max(scores)
    if high == low:
        return [1.0] * len(scores)
    return [(s - low) / (high - low) for s in scores]


def _reranked(hit: Hit, rank: int, score: float, parts: dict[str, Any]) -> Hit:
    detail = {**hit.detail, "prev_rank": hit.rank, "prev_score": hit.score, "rerank": parts}
    return Hit(hit.chunk_id, rank, score, detail)


def _similarities(hits: Sequence[Hit], embedding: Embedding) -> np.ndarray:
    """Cosine similarity ``a.b / (|a| |b|)`` between all candidates' vectors; a zero vector has
    similarity 0 with everything."""
    position = {chunk_id: i for i, chunk_id in enumerate(embedding.chunk_ids)}
    rows: list[int] = []
    for h in hits:
        if h.chunk_id not in position:
            raise DataError(
                f"rerank: chunk {h.chunk_id!r} has no vector in the embedding; "
                "re-run the embed stage for the current chunks"
            )
        rows.append(position[h.chunk_id])
    vectors = embedding.vectors
    n = len(rows)
    dots = np.zeros((n, n), dtype=np.float64)
    norms = np.zeros(n, dtype=np.float64)
    if isinstance(vectors, CSRMatrix):
        picked = [vectors.row(r) for r in rows]
        norms[:] = [v.norm() for v in picked]
        for i in range(n):
            for j in range(i, n):
                dots[i, j] = dots[j, i] = picked[i].dot(picked[j])
    else:
        dense = np.asarray(vectors[rows], dtype=np.float64)
        norms[:] = np.linalg.norm(dense, axis=1)
        dots = dense @ dense.T
    scale = np.outer(norms, norms)
    return np.divide(dots, scale, out=np.zeros_like(dots), where=scale > 0)


def _mmr(hits: Sequence[Hit], config: Mapping[str, Any], embedding: Embedding | None) -> list[Hit]:
    """Greedy MMR: ``lambda * rel(c) - (1 - lambda) * max_{s in selected} sim(c, s)``, where the
    max term is 0 while nothing is selected."""
    if embedding is None:
        raise ConfigError("rerank kind 'mmr' needs chunk vectors (an embedding), but got none")
    lam = float(config["lambda"])
    rel = _relevance(hits)
    sim = _similarities(hits, embedding)
    remaining = list(range(len(hits)))
    selected: list[int] = []
    out: list[Hit] = []
    while remaining and len(out) < config["top_n"]:
        best: tuple[float, int, int, float] | None = None  # (value, -prev_rank, index, max_sim)
        for i in remaining:
            max_sim = max((float(sim[i, s]) for s in selected), default=0.0)
            value = lam * rel[i] - (1.0 - lam) * max_sim
            candidate = (value, -hits[i].rank, i, max_sim)
            if best is None or candidate[:2] > best[:2]:
                best = candidate
        assert best is not None
        value, _, chosen, max_sim = best
        remaining.remove(chosen)
        selected.append(chosen)
        parts = {"kind": "mmr", "rel": rel[chosen], "max_sim": max_sim}
        out.append(_reranked(hits[chosen], len(out) + 1, value, parts))
    return out


def _lexical(
    query: str, hits: Sequence[Hit], chunks: Mapping[str, Chunk], config: Mapping[str, Any]
) -> list[Hit]:
    """With Q = distinct question tokens and M = those found in the chunk::

    coverage = |M| / |Q|
    prox     = |M| / shortest window holding all of M   (0 when |M| < 2)
    lexical  = coverage * (0.5 + 0.5 * prox)            (just coverage if proximity is off)
    final    = (1 - weight) * rel + weight * lexical
    """
    tokenizer = Tokenizer(config["tokenizer"])
    weight = float(config["weight"])
    question = set(tokenizer.tokenize(query))
    scored: list[tuple[float, Hit, dict[str, Any]]] = []
    for hit, rel in zip(hits, _relevance(hits), strict=True):
        tokens = tokenizer.tokenize(chunks[hit.chunk_id].text)
        matched = question & set(tokens)
        coverage = len(matched) / len(question) if question else 0.0
        prox = 0.0
        lexical = coverage
        if config["proximity"]:
            if len(matched) >= 2:
                prox = len(matched) / min_window(tokens, matched)
            lexical = coverage * (0.5 + 0.5 * prox)
        final = (1.0 - weight) * rel + weight * lexical
        parts = {
            "kind": "lexical",
            "coverage": coverage,
            "proximity": prox,
            "lexical": lexical,
            "rel": rel,
        }
        scored.append((final, hit, parts))
    scored.sort(key=lambda item: (-item[0], item[1].rank))
    return [
        _reranked(hit, rank, final, parts)
        for rank, (final, hit, parts) in enumerate(scored[: config["top_n"]], start=1)
    ]


def rerank(
    query: str,
    hits: Sequence[Hit],
    chunks: Mapping[str, Chunk],
    config: Mapping[str, Any],
    embedding: Embedding | None,
) -> list[Hit]:
    """At most ``top_n`` hits with ranks 1..n. ``config`` is a normalized rerank config."""
    for h in hits:
        if h.chunk_id not in chunks:
            raise DataError(
                f"rerank: retrieved chunk {h.chunk_id!r} is not among the chunks; "
                "the retrieval results and the chunks come from different runs"
            )
    if not hits:
        return []
    kind = config["kind"]
    if kind == "none":
        return [
            _reranked(h, rank, h.score, {"kind": "none"})
            for rank, h in enumerate(hits[: config["top_n"]], start=1)
        ]
    if kind == "mmr":
        return _mmr(hits, config, embedding)
    if kind == "lexical":
        return _lexical(query, hits, chunks, config)
    raise ConfigError(f"[rerank]: kind must be one of {list(KINDS)}, got {kind!r}")


def run(ctx: StageContext) -> None:
    """Rerank the results of every question and write ``results.jsonl``."""
    queries = read_query_results(ctx.inputs["retrieval"].file(RESULTS_FILE))
    chunks = {c.chunk_id: c for c in read_chunks(ctx.inputs["chunks"].file(CHUNKS_FILE))}
    embedding: Embedding | None = None
    if ctx.config["kind"] == "mmr":
        if "embedding" not in ctx.inputs:
            raise ConfigError("rerank kind 'mmr' needs the 'embedding' input of a retriever")
        from . import embed

        embedding = embed.load_embedding(ctx.inputs["embedding"].path)

    out: list[QueryResult] = []
    shifts: list[int] = []
    top1_changed = 0
    for q in queries:
        started = perf_counter()
        ranked = rerank(q.query, q.hits, chunks, ctx.config, embedding)
        elapsed = (perf_counter() - started) * 1000
        out.append(QueryResult(q.query_id, q.query, tuple(ranked), {"rerank": elapsed}))
        shifts.extend(abs(h.detail["prev_rank"] - h.rank) for h in ranked)
        if ranked and ranked[0].chunk_id != min(q.hits, key=lambda h: h.rank).chunk_id:
            top1_changed += 1

    write_jsonl(ctx.out_dir / RESULTS_FILE, (r.to_dict() for r in out))
    ctx.stats.update(
        kind=ctx.config["kind"],
        n_queries=len(out),
        top_n=ctx.config["top_n"],
        avg_rank_shift=sum(shifts) / len(shifts) if shifts else 0.0,
        n_top1_changed=top1_changed,
    )
