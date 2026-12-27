"""The evaluate stage: score retrieval, reranking and answers against a gold question set.

Gold evidence is a quote from a source document, not a chunk id, so the same question set can
compare experiments with different chunking. Every non-overlapping occurrence of a quote in the
parsed document is a character span of that evidence, and a chunk is relevant when it covers
enough of any span.

What one must find is a *unit*: an evidence entry without ``group``, or all entries of a question
that share a ``group`` (alternatives: any of them is enough).

Ranking metrics at ``k``:

- ``hit@k`` = 1 if a relevant chunk is in the top k; ``precision@k`` = relevant chunks in the
  top k / k; MRR = mean of 1 / rank of the first relevant chunk (all three count chunks).
- ``recall@k`` = units with a relevant chunk in the top k / units.
- ``ndcg@k`` = DCG@k / IDCG@k over units: a rank gains 1 only if its chunk finds a unit that no
  earlier rank found.
- ``coverage@k`` = mean over units of the best share of a span's characters that lies inside the
  top k chunks. It shows when a "found" unit was only a small fragment of the quote.

A scope whose result list is shorter by construction (config ``depths``) reports no ``k`` beyond
its depth: larger values are replaced by the depth.

All metrics are implemented here directly. Averages are macro averages: one value per question,
then the plain mean over the questions the metric applies to.
"""

from __future__ import annotations

import json
import math
import re
import unicodedata
from collections import Counter
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ..core.config import check_keys, opt_float, opt_int_list, table
from ..core.errors import ConfigError, DataError
from ..core.hashing import digest
from ..core.models import (
    ANSWERS_FILE,
    CHUNKS_FILE,
    DOCUMENTS_FILE,
    METRICS_FILE,
    PER_QUERY_FILE,
    RESULTS_FILE,
    Answer,
    Chunk,
    Document,
    EvalItem,
    Evidence,
    QueryResult,
    read_answers,
    read_chunks,
    read_documents,
    read_query_results,
    write_jsonl,
)
from ..core.stage import StageContext
from ..core.textutil import collapse_whitespace, split_sentences
from ..core.tokenize import Tokenizer, normalize_tokenizer_config

# 5: quote_precision / quote_recall of extractive answers; 4: only repeated evidence is refused;
# 3: exact ideal ranking for nDCG
VERSION = "5"

_SETTINGS = {"ks", "min_overlap", "groundedness_threshold", "tokenizer"}
_MARKER = re.compile(r"\[(\d+)\]")
_LEADING_MARKERS = re.compile(r"(?:\s*\[\d+\])+")
_EPS = 1e-9  # tolerance so that a ratio exactly at a threshold is not lost to rounding
_METRIC_SCOPES = ("retrieve", "rerank", "answer", "latency")


def normalize_config(raw: Mapping[str, Any]) -> dict[str, Any]:
    """Fill defaults and validate the ``[evaluate]`` table."""
    where = "[evaluate]"
    check_keys(raw, _SETTINGS, where)
    # opt_int_list guarantees a non-empty list of integers >= 1, returned sorted and de-duplicated.
    # ``depths`` is not a user setting: the pipeline adds it afterwards, like ``eval_sha256``.
    cfg: dict[str, Any] = {"ks": opt_int_list(raw, "ks", [1, 3, 5, 10], where)}
    for name, default in (("min_overlap", 0.5), ("groundedness_threshold", 0.6)):
        value = opt_float(raw, name, default, where, minimum=0.0, maximum=1.0)
        if value <= 0:
            raise ConfigError(f"{where}: {name} must be greater than 0 and at most 1")
        cfg[name] = value
    cfg["tokenizer"] = normalize_tokenizer_config(table(raw, "tokenizer", where))
    return cfg


# -- ranking metrics ------------------------------------------------------------------------------


def hit_at_k(ranked: Sequence[str], relevant: Collection[str], k: int) -> float:
    """``hit@k`` = 1 if any of the first ``k`` chunks is relevant, else 0."""
    return 1.0 if any(c in relevant for c in ranked[:k]) else 0.0


def recall_at_k(ranked: Sequence[str], unit_chunk_sets: Sequence[Collection[str]], k: int) -> float:
    """``recall@k`` = units with a relevant chunk in the first ``k`` / units.

    Counted per unit, not per chunk: overlapping chunks that cover the same passage do not
    count twice. A unit with an empty set (unreachable) is never found.
    """
    if not unit_chunk_sets:
        return 0.0
    top = set(ranked[:k])
    found = sum(1 for chunks in unit_chunk_sets if not top.isdisjoint(chunks))
    return found / len(unit_chunk_sets)


def precision_at_k(ranked: Sequence[str], relevant: Collection[str], k: int) -> float:
    """``precision@k`` = relevant chunks among the first ``k`` / ``k``.

    The denominator stays ``k`` when the list is shorter: missing results are not relevant.
    """
    return sum(1 for c in ranked[:k] if c in relevant) / k


_EXACT_IDEAL_UNITS = 12  # up to this many units the ideal ranking is found exactly


def ndcg_at_k(ranked: Sequence[str], unit_chunk_sets: Sequence[Collection[str]], k: int) -> float:
    """``nDCG@k = DCG@k / IDCG@k`` over units.

    ``DCG@k = sum_{i=1..k} gain_i / log2(i + 1)`` where ``gain_i`` = number of units the chunk at
    rank ``i`` is relevant to and that no earlier rank found (a second chunk holding an evidence
    that was already found gains nothing).
    ``IDCG@k`` is the DCG of the best ranking the existing chunks allow (:func:`ideal_dcg`). When
    no chunk holds two units this is the usual ``sum_{i=1..min(k, U)} 1 / log2(i + 1)``.
    0 when there are no units.
    """
    ideal = ideal_dcg(unit_chunk_sets, k)
    if ideal == 0:
        return 0.0
    remaining = list(unit_chunk_sets)
    dcg = 0.0
    for i, chunk_id in enumerate(ranked[:k], start=1):
        left = [chunks for chunks in remaining if chunk_id not in chunks]
        dcg += (len(remaining) - len(left)) / math.log2(i + 1)
        remaining = left
    return min(1.0, dcg / ideal)  # the cap matters only beyond _EXACT_IDEAL_UNITS


def ideal_dcg(unit_chunk_sets: Sequence[Collection[str]], k: int) -> float:
    """DCG of the best possible ranking of the chunks that exist.

    A unit that no chunk holds counts as a rank of its own, so it still lowers the score. With at
    most ``_EXACT_IDEAL_UNITS`` units the best order is found exactly, by trying every set of
    found units rank by rank; taking the chunk with the most new units at each rank is not always
    best (two chunks with fewer units each can cover more by rank 2). Beyond that the greedy
    order is used, with ties decided by chunk id so the result does not depend on set order.
    """
    n = len(unit_chunk_sets)
    covers: dict[str, int] = {}  # chunk id -> bit set of the units it holds
    orphans: list[int] = []
    for bit, chunks in enumerate(unit_chunk_sets):
        if not chunks:
            orphans.append(1 << bit)
        for chunk_id in chunks:
            covers[chunk_id] = covers.get(chunk_id, 0) | (1 << bit)
    steps = min(k, n)
    if n <= _EXACT_IDEAL_UNITS:
        moves = sorted({*covers.values(), *orphans})
        best = {0: 0.0}
        top = 0.0
        for rank in range(1, steps + 1):
            discount = 1.0 / math.log2(rank + 1)
            following: dict[int, float] = {}
            for found, value in best.items():
                for move in moves:
                    both = found | move
                    if both != found:
                        gained = value + (both.bit_count() - found.bit_count()) * discount
                        if gained > following.get(both, -1.0):
                            following[both] = gained
            if not following:
                break
            best = following
            top = max(top, *following.values())
        return top
    found, total = 0, 0.0
    candidates = sorted(covers.items(), key=lambda item: (len(item[0]), item[0]))
    candidates += [(f"\x00{i}", mask) for i, mask in enumerate(orphans)]
    for rank in range(1, steps + 1):
        gain, pick = max(
            (((mask | found).bit_count() - found.bit_count(), -position), mask)
            for position, (_, mask) in enumerate(candidates)
        )
        if gain[0] == 0:
            break
        total += gain[0] / math.log2(rank + 1)
        found |= pick
    return total


def covered_share(start: int, end: int, intervals: Iterable[tuple[int, int]]) -> float:
    """``characters of [start, end) inside the union of intervals / (end - start)``."""
    covered, reach = 0, start
    for low, high in sorted(intervals):
        low, high = max(low, reach), min(high, end)
        if high > low:
            covered += high - low
            reach = high
    return covered / (end - start)


def coverage_at_k(
    ranked: Sequence[str],
    unit_spans: Sequence[Sequence[tuple[str, int, int]]],
    chunks: Mapping[str, Chunk],
    k: int,
) -> float:
    """``coverage@k = (1 / U) * sum_units max_{spans of the unit} covered_share(span)``.

    A span is ``(doc_id, start, end)`` and is covered by the union of the first ``k`` chunks of
    its own document (overlapping chunks count once). 0 when there are no units.
    """
    if not unit_spans:
        return 0.0
    intervals: dict[str, list[tuple[int, int]]] = {}
    for chunk_id in ranked[:k]:
        chunk = chunks[chunk_id]
        intervals.setdefault(chunk.doc_id, []).append((chunk.start, chunk.end))
    best = [
        max(
            (covered_share(start, end, intervals.get(doc_id, ())) for doc_id, start, end in spans),
            default=0.0,
        )
        for spans in unit_spans
    ]
    return math.fsum(best) / len(best)


def depth_ks(ks: Sequence[int], depth: int | None) -> list[int]:
    """``ks`` with every value above ``depth`` replaced by ``depth``, sorted, without repeats."""
    return list(ks) if depth is None else sorted({min(k, depth) for k in ks})


def first_relevant_rank(ranked: Sequence[str], relevant: Collection[str]) -> int | None:
    """Rank (from 1) of the first relevant chunk in the whole list, or ``None``."""
    return next((i for i, c in enumerate(ranked, start=1) if c in relevant), None)


def reciprocal_rank(ranked: Sequence[str], relevant: Collection[str]) -> float:
    """``1 / rank of the first relevant chunk`` over the whole list, 0 if none. Its mean over
    questions is MRR."""
    rank = first_relevant_rank(ranked, relevant)
    return 0.0 if rank is None else 1.0 / rank


# -- answer and latency metrics -------------------------------------------------------------------


def token_f1(predicted: Sequence[str], gold: Sequence[str]) -> float:
    """``F1 = 2PR / (P + R)`` on token multisets: ``P = overlap / len(predicted)``,
    ``R = overlap / len(gold)``. 0 when nothing overlaps."""
    overlap = sum((Counter(predicted) & Counter(gold)).values())
    if overlap == 0:
        return 0.0
    precision, recall = overlap / len(predicted), overlap / len(gold)
    return 2 * precision * recall / (precision + recall)


def _sentences_with_markers(answer: str) -> list[tuple[str, list[int]]]:
    """Split ``answer`` into ``(sentence without markers, markers of that sentence)``.

    A citation written after the full stop ("A. [1] B.") is split off by the sentence splitter
    and lands at the start of the next piece. Such leading markers on the same line, and pieces
    made of markers only, belong to the sentence before them.
    """
    out: list[tuple[str, list[int]]] = []
    previous_end = 0
    for start, end in split_sentences(answer):
        piece = answer[start:end]
        leading = _LEADING_MARKERS.match(piece)
        if leading and out:
            marker_only = not piece[leading.end() :].strip()
            if marker_only or "\n" not in answer[previous_end:start]:
                out[-1][1].extend(int(m) for m in _MARKER.findall(leading.group()))
                piece = piece[leading.end() :]
        previous_end = end
        if piece.strip():
            out.append((_MARKER.sub(" ", piece), [int(m) for m in _MARKER.findall(piece)]))
    return out


def _quoted_sentences(answer: Answer) -> list[tuple[str, list[int]]] | None:
    """``(sentence, [marker])`` pairs recorded by the extractive generator, or ``None``.

    Quoted source sentences may contain literals such as ``[1]``; reading the record instead of
    the answer text keeps them from being taken for citations.
    """
    records = answer.generator.get("sentences")
    if answer.generator.get("kind") != "extractive" or not records:
        return None
    return [(str(s["text"]), [int(s["marker"])]) for s in records]


def _quoted_spans(answer: Answer, chunks: Mapping[str, Chunk]) -> list[tuple[str, int, int]] | None:
    """``(doc_id, start, end)`` of every sentence an extractive answer quotes, or ``None`` when
    the answer is not extractive or does not record where its sentences stand. An abstained
    answer quotes nothing (``[]``); an answered one without a sentence record is ``None``."""
    if answer.generator.get("kind") != "extractive":
        return None
    records = answer.generator.get("sentences") or []
    if not records and not answer.abstained:
        return None
    cited = {c.marker: c.chunk_id for c in answer.citations}
    spans: list[tuple[str, int, int]] = []
    for record in records:
        start, end, chunk_id = record.get("start"), record.get("end"), cited.get(record["marker"])
        if not isinstance(start, int) or not isinstance(end, int):
            return None
        if chunk_id is None or chunk_id not in chunks:
            return None
        spans.append((chunks[chunk_id].doc_id, start, end))
    return spans


def quote_metrics(
    quotes: Sequence[tuple[str, int, int]],
    unit_spans: Sequence[Sequence[tuple[str, int, int]]],
    min_overlap: float,
) -> tuple[float, float]:
    """``(quote_precision, quote_recall)`` of the quoted sentences against the evidence.

    A sentence and an evidence span of the same document match when they share at least
    ``min_overlap * min(len(sentence), len(evidence))`` characters and at least one (the rule of
    :func:`is_relevant`). ``precision`` = matching sentences / sentences; ``recall`` = units with
    a matching span / units. Both are 0 without sentences or without units.
    """

    def match(quote: tuple[str, int, int], span: tuple[str, int, int]) -> bool:
        if quote[0] != span[0]:
            return False
        overlap = min(quote[2], span[2]) - max(quote[1], span[1])
        needed = min_overlap * min(quote[2] - quote[1], span[2] - span[1])
        return overlap > 0 and overlap >= needed - _EPS

    if not quotes or not unit_spans:
        return 0.0, 0.0
    spans = [span for unit in unit_spans for span in unit]
    precise = sum(1 for quote in quotes if any(match(quote, span) for span in spans))
    found = sum(1 for unit in unit_spans if any(match(q, span) for q in quotes for span in unit))
    return precise / len(quotes), found / len(unit_spans)


def groundedness(
    answer: str,
    citations: Mapping[int, str],
    chunk_tokens: Mapping[str, Collection[str]],
    threshold: float,
    tokenizer: Tokenizer,
    sentences: Sequence[tuple[str, list[int]]] | None = None,
) -> float:
    """``supported sentences / counted sentences`` (lexical support, no language model).

    A sentence is supported when ``|distinct tokens found in its support chunks| /
    |distinct tokens| >= threshold``. Support chunks are those cited by the sentence's own
    ``[n]`` markers; a sentence without a resolvable marker uses every chunk the answer cites.
    No support chunk means unsupported. Sentences without tokens are ignored; an answer with no
    countable sentence scores 0.

    ``citations`` maps marker number to chunk id; ``chunk_tokens`` maps chunk id to its tokens.
    ``sentences``, when given, replaces the splitting of ``answer`` by its markers.
    """
    supported = counted = 0
    if sentences is None:
        sentences = _sentences_with_markers(answer)
    for sentence, markers in sentences:
        tokens = set(tokenizer.tokenize(sentence))
        if not tokens:
            continue
        counted += 1
        support = [citations[m] for m in markers if m in citations] or list(citations.values())
        if not support:
            continue
        known: set[str] = set()
        for chunk_id in support:
            known.update(chunk_tokens[chunk_id])
        if len(tokens & known) / len(tokens) >= threshold - _EPS:
            supported += 1
    return supported / counted if counted else 0.0


def percentile(values: Sequence[float], p: int) -> float:
    """Nearest-rank percentile: the value at rank ``ceil(p / 100 * n)`` (from 1) of the sorted
    values. Always one of the observed values; no interpolation."""
    if not values or not 0 < p <= 100:
        raise ValueError("percentile needs at least one value and 0 < p <= 100")
    ordered = sorted(values)
    return ordered[(p * len(ordered) + 99) // 100 - 1]


# -- gold evidence --------------------------------------------------------------------------------


@dataclass(frozen=True)
class ResolvedEvidence:
    """An evidence quote located in its document, with the chunks that cover it."""

    evidence: Evidence
    doc_id: str
    spans: tuple[tuple[int, int], ...]  # every occurrence of the quote, left to right
    relevant_chunk_ids: tuple[str, ...]  # in corpus order; empty = unreachable

    def to_dict(self) -> dict[str, Any]:
        return {
            **self.evidence.to_dict(),
            "doc_id": self.doc_id,
            "spans": [list(span) for span in self.spans],
            "relevant_chunk_ids": list(self.relevant_chunk_ids),
            "reachable": bool(self.relevant_chunk_ids),
        }


def group_units(found: Sequence[ResolvedEvidence]) -> list[list[ResolvedEvidence]]:
    """The units of one question, in order of first appearance."""
    units: dict[str | int, list[ResolvedEvidence]] = {}
    for position, evidence in enumerate(found):
        group = evidence.evidence.group
        units.setdefault(position if group is None else group, []).append(evidence)
    return list(units.values())


def is_relevant(start: int, end: int, chunk: Chunk, min_overlap: float) -> bool:
    """``overlap >= min_overlap * min(len(evidence), len(chunk))`` in characters, with the
    evidence span ``[start, end)`` of the chunk's own document. At least one shared character
    is required."""
    overlap = min(end, chunk.end) - max(start, chunk.start)
    needed = min_overlap * min(end - start, chunk.end - chunk.start)
    return overlap > 0 and overlap >= needed - _EPS


def resolve_evidence(
    items: Sequence[EvalItem],
    documents: Sequence[Document],
    chunks: Sequence[Chunk],
    min_overlap: float,
) -> dict[str, list[ResolvedEvidence]]:
    """Locate every non-overlapping occurrence of every quote (ignoring whitespace differences)
    and collect the relevant chunks, keyed by item id. All unresolvable quotes are reported in
    one error."""
    by_path = {d.source_path: d for d in documents}
    by_doc: dict[str, list[Chunk]] = {}
    for chunk in chunks:
        by_doc.setdefault(chunk.doc_id, []).append(chunk)
    collapsed: dict[str, tuple[str, list[int]]] = {}

    resolved: dict[str, list[ResolvedEvidence]] = {}
    failures: list[str] = []
    for item in items:
        found = resolved.setdefault(item.id, [])
        for evidence in item.evidence:
            label = f'{item.id}: {evidence.source_path}: "{evidence.quote[:60]}"'
            document = by_path.get(evidence.source_path)
            if document is None:
                failures.append(f"{label} (no parsed document with this source_path)")
                continue
            if document.doc_id not in collapsed:
                collapsed[document.doc_id] = collapse_whitespace(document.text)
            text, offsets = collapsed[document.doc_id]
            # The parsed text is NFC; a quote typed on macOS may arrive decomposed.
            quote = collapse_whitespace(unicodedata.normalize("NFC", evidence.quote))[0]
            spans: list[tuple[int, int]] = []
            at = text.find(quote) if quote else -1
            while at >= 0:
                spans.append((offsets[at], offsets[at + len(quote) - 1] + 1))
                at = text.find(quote, at + len(quote))
            if not spans:
                failures.append(f"{label} (quote not found in the parsed text)")
                continue
            relevant = tuple(
                c.chunk_id
                for c in by_doc.get(document.doc_id, [])
                if any(is_relevant(start, end, c, min_overlap) for start, end in spans)
            )
            found.append(ResolvedEvidence(evidence, document.doc_id, tuple(spans), relevant))
        # The same passage must not count as two things to find. Only an exact repeat is refused:
        # a quote that is part of a longer one asks for something different (the sentence, and
        # the passage around it), and whether two quotes fall into the same chunks depends on
        # the chunking, which must not decide whether an evaluation file is valid.
        seen: dict[tuple[str, tuple[tuple[int, int], ...]], int] = {}
        for unit, members in enumerate(group_units(found)):
            for member in members:
                first = seen.setdefault((member.doc_id, member.spans), unit)
                if first != unit:
                    failures.append(
                        f'{item.id}: {member.evidence.source_path}: "{member.evidence.quote[:60]}" '
                        "(the same passage is listed twice, so it would be counted twice; "
                        "remove one or give both the same group)"
                    )
    failures = list(dict.fromkeys(failures))
    if failures:
        raise DataError(
            f"{len(failures)} evidence problem(s); fix the evaluation file or "
            "the corpus:\n" + "\n".join(failures)
        )
    return resolved


# -- stage ----------------------------------------------------------------------------------------


def _load_items(ctx: StageContext) -> list[EvalItem]:
    raw = ctx.params.get("items")
    if not isinstance(raw, list):
        raise DataError("evaluate needs the evaluation items in params['items']")
    if digest(raw) != ctx.config.get("eval_sha256"):
        raise DataError(
            "the evaluation items do not match eval_sha256; reload the evaluation file and rerun"
        )
    items = [EvalItem.from_dict(d) for d in raw]
    if len({it.id for it in items}) != len(items):
        raise DataError("the evaluation items contain duplicate ids")
    lacking = [it.id for it in items if it.answerable and not it.evidence]
    if lacking:
        raise DataError(f"answerable question(s) without evidence: {lacking}")
    if not any(it.answerable for it in items):
        raise DataError("the evaluation set has no answerable question; nothing to measure")
    return items


def _by_query_id[T: (QueryResult, Answer)](
    records: Sequence[T], items: Sequence[EvalItem], what: str
) -> dict[str, T]:
    """Index records by question id and require exactly the ids of the evaluation items."""
    out = {r.query_id: r for r in records}
    if len(out) != len(records):
        repeated = sorted(q for q, n in Counter(r.query_id for r in records).items() if n > 1)
        raise DataError(f"{what}: duplicate question id(s) {repeated}")
    expected = {it.id for it in items}
    missing, extra = sorted(expected - set(out)), sorted(set(out) - expected)
    if missing or extra:
        raise DataError(
            f"{what} does not cover the same questions as the evaluation set: "
            f"missing {missing}, unexpected {extra}"
        )
    return out


def _check_known(ids: Sequence[str], known: Mapping[str, Chunk], where: str) -> None:
    unknown = sorted(set(ids) - set(known))
    if unknown:
        raise DataError(f"{where} refers to chunk(s) that are not in {CHUNKS_FILE}: {unknown}")


def _ranked_ids(result: QueryResult, known: Mapping[str, Chunk], what: str) -> list[str]:
    ids = [h.chunk_id for h in sorted(result.hits, key=lambda h: h.rank)]
    where = f"{what} of question {result.query_id}"
    _check_known(ids, known, where)
    if len(set(ids)) != len(ids):
        raise DataError(f"{where} lists the same chunk more than once")
    return ids


def _ranking_metrics(
    ranked: Sequence[str],
    relevant: Collection[str],
    unit_sets: Sequence[Collection[str]],
    unit_spans: Sequence[Sequence[tuple[str, int, int]]],
    chunks: Mapping[str, Chunk],
    ks: Sequence[int],
) -> dict[str, float]:
    out: dict[str, float] = {}
    for k in ks:
        out[f"hit@{k}"] = hit_at_k(ranked, relevant, k)
        out[f"recall@{k}"] = recall_at_k(ranked, unit_sets, k)
        out[f"precision@{k}"] = precision_at_k(ranked, relevant, k)
        out[f"ndcg@{k}"] = ndcg_at_k(ranked, unit_sets, k)
        out[f"coverage@{k}"] = coverage_at_k(ranked, unit_spans, chunks, k)
    out["mrr"] = reciprocal_rank(ranked, relevant)
    return out


def _mean(rows: Sequence[Mapping[str, float]]) -> dict[str, float]:
    """Mean of every metric over the rows that have it; a metric no row has is omitted."""
    names = dict.fromkeys(name for row in rows for name in row)
    out: dict[str, float] = {}
    for name in names:
        values = [row[name] for row in rows if name in row]
        out[name] = math.fsum(values) / len(values)
    return out


def _answer_means(rows: Sequence[Mapping[str, Any]]) -> dict[str, float]:
    """The means of the answer metrics over ``rows`` of ``per_query.jsonl``.

    When there are answers to answerable questions and the quotes of none of them could be
    measured, the quote means are left out: the 0 of the abstained questions alone would read
    as the score of the answers.
    """
    means = _mean([row["answer"]["metrics"] for row in rows])
    answered = [
        row["answer"]["metrics"]
        for row in rows
        if row["answerable"] and not row["answer"]["abstained"]
    ]
    if answered and not any("quote_recall" in metrics for metrics in answered):
        means.pop("quote_precision", None)
        means.pop("quote_recall", None)
    return means


def _answer_metrics(
    item: EvalItem,
    answer: Answer,
    relevant: Collection[str],
    unit_sets: Sequence[Collection[str]],
    unit_spans: Sequence[Sequence[tuple[str, int, int]]],
    chunks: Mapping[str, Chunk],
    cfg: Mapping[str, Any],
    tokenizer: Tokenizer,
) -> tuple[list[str], dict[str, float]]:
    """Per-question answer metrics and the distinct cited chunk ids.

    ``citation_precision`` = relevant cited chunks / cited chunks (0 without citations);
    ``citation_recall`` = units with a relevant chunk among the cited / units;
    ``quote_precision`` / ``quote_recall``: see :func:`quote_metrics` (extractive answers that
    record where their sentences stand, others are left out; 0 when abstained);
    ``groundedness``: see :func:`groundedness` (answered questions only);
    ``answer_f1``: see :func:`token_f1` (needs a gold answer; 0 when abstained).
    Unanswerable questions only have ``abstain_accuracy`` = 1 if the generator abstained.
    """
    cited = list(dict.fromkeys(c.chunk_id for c in answer.citations))
    _check_known(cited, chunks, f"the answer of question {item.id}")
    if not item.answerable:
        return cited, {"abstain_accuracy": float(answer.abstained)}
    quoted = _quoted_sentences(answer)
    good = sum(1 for c in cited if c in relevant)
    metrics = {
        "answered_rate": float(not answer.abstained),
        "citation_precision": good / len(cited) if cited else 0.0,
        "citation_recall": recall_at_k(cited, unit_sets, len(cited)),
    }
    quotes = _quoted_spans(answer, chunks)
    if quotes is not None:
        metrics["quote_precision"], metrics["quote_recall"] = quote_metrics(
            quotes, unit_spans, cfg["min_overlap"]
        )
    if not answer.abstained:
        metrics["groundedness"] = groundedness(
            answer.answer,
            {c.marker: c.chunk_id for c in answer.citations},
            {c: set(tokenizer.tokenize(chunks[c].text)) for c in cited},
            cfg["groundedness_threshold"],
            tokenizer,
            quoted,
        )
    if item.answer is not None:
        said = _MARKER.sub(" ", answer.answer) if quoted is None else " ".join(s for s, _ in quoted)
        metrics["answer_f1"] = (
            0.0
            if answer.abstained
            else token_f1(tokenizer.tokenize(said), tokenizer.tokenize(item.answer))
        )
    return cited, metrics


def _latency(sources: Sequence[tuple[str, str, Sequence[Mapping[str, float]]]]) -> dict[str, float]:
    out: dict[str, float] = {}
    for name, key, timings in sources:
        values = [float(t[key]) for t in timings if key in t]
        if values:
            out[f"{name}_p50_ms"] = percentile(values, 50)
            out[f"{name}_p95_ms"] = percentile(values, 95)
    return out


def run(ctx: StageContext) -> None:
    """Write ``metrics.json`` and ``per_query.jsonl``."""
    cfg = ctx.config
    depths: Mapping[str, int] = cfg.get("depths") or {}
    ks = {scope: depth_ks(cfg["ks"], depths.get(scope)) for scope in ("retrieve", "rerank")}
    items = _load_items(ctx)
    tokenizer = Tokenizer(cfg["tokenizer"])
    empty = [it.id for it in items if it.answer is not None and not tokenizer.tokenize(it.answer)]
    if empty:
        raise DataError(f"gold answer without any token (answer_f1 would always be 0): {empty}")
    documents = read_documents(ctx.inputs["documents"].file(DOCUMENTS_FILE))
    chunk_list = read_chunks(ctx.inputs["chunks"].file(CHUNKS_FILE))
    chunks = {c.chunk_id: c for c in chunk_list}
    results = {
        scope: _by_query_id(
            read_query_results(ctx.inputs[name].file(RESULTS_FILE)), items, f"{name} results"
        )
        for scope, name in (("retrieve", "retrieval"), ("rerank", "ranking"))
    }
    answers: dict[str, Answer] | None = None
    if "answers" in ctx.inputs:
        answers = _by_query_id(
            read_answers(ctx.inputs["answers"].file(ANSWERS_FILE)), items, "answers"
        )
    resolved = resolve_evidence(items, documents, chunk_list, cfg["min_overlap"])
    order = {c.chunk_id: i for i, c in enumerate(chunk_list)}

    rows: list[dict[str, Any]] = []
    scores: dict[str, list[dict[str, float]]] = {"retrieve": [], "rerank": []}
    for item in items:
        evidence = resolved[item.id]
        units = group_units(evidence)
        unit_sets = [{c for e in unit for c in e.relevant_chunk_ids} for unit in units]
        unit_spans = [[(e.doc_id, *span) for e in unit for span in e.spans] for unit in units]
        relevant = set().union(*unit_sets)
        row: dict[str, Any] = {
            "id": item.id,
            "query": item.query,
            "answerable": item.answerable,
            "evidence": [e.to_dict() for e in evidence],
            "relevant_chunk_ids": sorted(relevant, key=order.__getitem__),
        }
        for scope in ("retrieve", "rerank"):
            ranked = _ranked_ids(results[scope][item.id], chunks, f"the {scope} result")
            metrics: dict[str, float] = {}
            if item.answerable:
                metrics = _ranking_metrics(
                    ranked, relevant, unit_sets, unit_spans, chunks, ks[scope]
                )
                scores[scope].append(metrics)
            row[scope] = {
                "first_relevant_rank": first_relevant_rank(ranked, relevant),
                "ranked_chunk_ids": ranked,
                "metrics": metrics,
            }
        if answers is not None:
            answer = answers[item.id]
            cited, metrics = _answer_metrics(
                item, answer, relevant, unit_sets, unit_spans, chunks, cfg, tokenizer
            )
            row["answer"] = {
                "abstained": answer.abstained,
                "cited_chunk_ids": cited,
                "metrics": metrics,
            }
        rows.append(row)

    n_answerable = sum(1 for it in items if it.answerable)
    all_evidence = [e for found in resolved.values() for e in found]
    unreachable = sum(
        1
        for found in resolved.values()
        for unit in group_units(found)
        if not any(e.relevant_chunk_ids for e in unit)
    )
    summary: dict[str, Any] = {
        "n_questions": len(items),
        "n_answerable": n_answerable,
        "n_unanswerable": len(items) - n_answerable,
        "n_evidence": len(all_evidence),
        "unreachable_evidence": unreachable,
        "retrieve": _mean(scores["retrieve"]),
        "rerank": _mean(scores["rerank"]),
    }
    if answers is not None:
        summary["answer"] = _answer_means(rows)
    sources = [
        ("retrieve", "total", [r.timing_ms for r in results["retrieve"].values()]),
        ("rerank", "rerank", [r.timing_ms for r in results["rerank"].values()]),
    ]
    if answers is not None:
        sources.append(("generate", "generate", [a.timing_ms for a in answers.values()]))
    summary["latency"] = _latency(sources)

    (ctx.out_dir / METRICS_FILE).write_text(
        json.dumps(summary, ensure_ascii=False, indent=2, allow_nan=False) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    write_jsonl(ctx.out_dir / PER_QUERY_FILE, rows)

    top = {scope: values[-1] for scope, values in ks.items()}
    ctx.stats.update(
        {
            "n_questions": len(items),
            "n_answerable": n_answerable,
            "unreachable_evidence": unreachable,
            "retrieve.hit@k": summary["retrieve"][f"hit@{top['retrieve']}"],
            "retrieve.recall@k": summary["retrieve"][f"recall@{top['retrieve']}"],
            "retrieve.mrr": summary["retrieve"]["mrr"],
            "rerank.hit@k": summary["rerank"][f"hit@{top['rerank']}"],
            "rerank.mrr": summary["rerank"]["mrr"],
        }
    )


def metric_rows(metrics_path: Path) -> list[tuple[str, str, float]]:
    """Flatten ``metrics.json`` into ``(scope, name, value)`` rows for the run registry."""
    summary = json.loads(metrics_path.read_text(encoding="utf-8"))
    rows = [
        ("data", name, float(value))
        for name, value in summary.items()
        if name not in _METRIC_SCOPES
    ]
    for scope in _METRIC_SCOPES:
        rows.extend((scope, name, float(v)) for name, v in summary.get(scope, {}).items())
    return rows
