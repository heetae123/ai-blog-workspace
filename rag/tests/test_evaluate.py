from __future__ import annotations

import json
import math
from pathlib import Path

import pytest

from aibw_rag.core.errors import ConfigError, DataError, StageFailed
from aibw_rag.core.hashing import digest
from aibw_rag.core.models import (
    ANSWERS_FILE,
    CHUNKS_FILE,
    DOCUMENTS_FILE,
    METRICS_FILE,
    PER_QUERY_FILE,
    RESULTS_FILE,
    Answer,
    Chunk,
    Citation,
    Document,
    EvalItem,
    Evidence,
    Hit,
    QueryResult,
    write_jsonl,
)
from aibw_rag.core.stage import Lab
from aibw_rag.core.tokenize import Tokenizer
from aibw_rag.stages import evaluate as ev

LOG2_3 = math.log2(3)


# -- helpers --------------------------------------------------------------------------------------


def doc(doc_id: str, path: str, text: str) -> Document:
    return Document(doc_id, path, "markdown", path, text, (), "0" * 64)


def chunk(document: Document, index: int, start: int, end: int) -> Chunk:
    return Chunk(
        f"{document.doc_id}:{index}",
        document.doc_id,
        document.source_path,
        index,
        start,
        end,
        document.text[start:end],
        (),
    )


DOC_A = doc("a", "a.md", "Alpha beta gamma.\nDelta epsilon zeta.\nEta theta iota.")
DOC_B = doc("b", "b.md", "Kappa lambda mu.")
CHUNKS = [chunk(DOC_A, 0, 0, 17), chunk(DOC_A, 1, 18, 37), chunk(DOC_A, 2, 38, 53)]
CHUNKS.append(chunk(DOC_B, 0, 0, 16))

ITEMS = [
    EvalItem(
        "q1",
        "first?",
        (Evidence("a.md", "Alpha beta gamma."), Evidence("b.md", "Kappa lambda mu.")),
        "alpha beta gamma",
    ),
    EvalItem("q2", "second?", (Evidence("a.md", "Delta epsilon zeta."),), "delta"),
    EvalItem("q3", "third?", (), None, False),
]
RETRIEVAL = {"q1": ["a:1", "a:0", "b:0"], "q2": ["a:1"], "q3": ["a:0"]}
RANKING = {"q1": ["a:0", "a:1"], "q2": ["a:2"], "q3": []}


def results(ranked: dict[str, list[str]], key: str, times: list[float]) -> list[QueryResult]:
    return [
        QueryResult(
            qid,
            qid,
            tuple(Hit(c, i, 1.0 / i) for i, c in enumerate(ids, start=1)),
            {key: t},
        )
        for (qid, ids), t in zip(ranked.items(), times, strict=True)
    ]


def answer(
    qid: str, text: str, cited: list[str], *, abstained: bool = False, ms: float | None = None
) -> Answer:
    return Answer(
        qid,
        qid,
        text,
        abstained,
        tuple(Citation(i, c) for i, c in enumerate(cited, start=1)),
        tuple(cited),
        "",
        {},
        {} if ms is None else {"generate": ms},
    )


ANSWERS = [
    answer("q1", "Alpha beta gamma. [1]", ["a:0"], ms=100.0),
    answer("q2", "", [], abstained=True, ms=300.0),
    answer("q3", "", [], abstained=True),
]


def run_evaluate(
    tmp_path: Path,
    *,
    items: list[EvalItem] = ITEMS,
    chunks: list[Chunk] = CHUNKS,
    retrieval: list[QueryResult] | None = None,
    ranking: list[QueryResult] | None = None,
    answers: list[Answer] | None = ANSWERS,
    config: dict | None = None,
    sha: str | None = None,
) -> tuple[Lab, Path]:
    """Build the input artifacts with tiny stages, then run evaluate through the real Lab."""
    lab = Lab(tmp_path / "data")
    rows = {
        "documents": (DOCUMENTS_FILE, [DOC_A, DOC_B]),
        "chunks": (CHUNKS_FILE, chunks),
        "retrieval": (
            RESULTS_FILE,
            retrieval if retrieval is not None else results(RETRIEVAL, "total", [10.0, 20.0, 30.0]),
        ),
        "ranking": (
            RESULTS_FILE,
            ranking if ranking is not None else results(RANKING, "rerank", [1.0, 2.0, 3.0]),
        ),
    }
    if answers is not None:
        rows["answers"] = (ANSWERS_FILE, answers)
    refs = {}
    for name, (filename, records) in rows.items():
        payload = [r.to_dict() for r in records]

        def write(ctx, filename=filename, payload=payload):
            write_jsonl(ctx.out_dir / filename, payload)

        refs[name] = lab.run_stage(
            stage=name, version="1", config={"d": digest(payload)}, fn=write
        ).artifact
    raw_items = [it.to_dict() for it in items]
    cfg = config if config and "depths" in config else ev.normalize_config(config or {"ks": [1, 2]})
    result = lab.run_stage(
        stage="evaluate",
        version=ev.VERSION,
        config={**cfg, "eval_sha256": sha or digest(raw_items)},
        inputs=refs,
        fn=ev.run,
        params={"items": raw_items},
    )
    return lab, result.artifact.path


def read_outputs(path: Path) -> tuple[dict, dict[str, dict]]:
    metrics = json.loads((path / METRICS_FILE).read_text(encoding="utf-8"))
    lines = (path / PER_QUERY_FILE).read_text(encoding="utf-8").splitlines()
    return metrics, {row["id"]: row for row in map(json.loads, lines)}


def failure(tmp_path: Path, **kwargs) -> DataError:
    with pytest.raises(StageFailed) as info:
        run_evaluate(tmp_path, **kwargs)
    assert isinstance(info.value.cause, DataError), info.value.cause
    assert not list((tmp_path / "data" / "artifacts").glob("evaluate/*"))
    return info.value.cause


# -- pure metrics ---------------------------------------------------------------------------------


def test_hit_and_precision():
    ranked, relevant = ["x", "r1", "y"], {"r1"}
    assert ev.hit_at_k(ranked, relevant, 1) == 0.0
    assert ev.hit_at_k(ranked, relevant, 2) == 1.0
    assert ev.precision_at_k(ranked, relevant, 2) == 1 / 2
    assert ev.precision_at_k(ranked, relevant, 5) == 1 / 5  # short list: denominator stays k


def test_recall_counts_evidence_not_chunks():
    two = [{"r1", "r2"}, {"r3"}]
    assert ev.recall_at_k(["r1", "r2", "r3"], two, 2) == 1 / 2  # both chunks serve evidence 1
    assert ev.recall_at_k(["r1", "r2", "r3"], two, 3) == 1.0
    assert ev.recall_at_k(["r3"], two, 10) == 1 / 2  # list shorter than k
    assert ev.recall_at_k(["r1"], [{"r1"}, set()], 1) == 1 / 2  # unreachable never found


def test_ndcg_two_units_among_five():
    ranked, units = ["r1", "x", "r2", "y", "z"], [{"r1"}, {"r2"}]
    dcg = 1 / math.log2(2) + 1 / math.log2(4)  # ranks 1 and 3 = 1.5
    ideal = 1 / math.log2(2) + 1 / math.log2(3)
    assert ev.ndcg_at_k(ranked, units, 5) == pytest.approx(dcg / ideal)
    assert ev.ndcg_at_k(ranked, units, 1) == 1.0


def test_ndcg_ideal_is_capped_by_unit_count_and_by_k():
    assert ev.ndcg_at_k(["r1", "x", "y"], [{"r1"}], 3) == 1.0  # U = 1, not k = 3
    assert ev.ndcg_at_k(["r1"], [{"r1"}, {"r2"}, {"r3"}], 1) == 1.0  # k = 1 < U
    # U = 3 but only two results: ideal still counts three positions.
    assert ev.ndcg_at_k(["r1", "r2"], [{"r1"}, {"r2"}, {"r3"}], 3) == pytest.approx(
        (1 + 1 / LOG2_3) / (1 + 1 / LOG2_3 + 0.5)
    )


def test_ndcg_a_second_chunk_of_a_found_unit_gains_nothing():
    ranked = ["r1", *[f"x{i}" for i in range(15)], "r2"]  # r2 at rank 17
    assert ev.ndcg_at_k(ranked, [{"r1", "r2"}], 5) == 1.0
    assert ev.ndcg_at_k(ranked, [{"r1", "r2"}], 20) == 1.0
    # ranks 1 and 2 serve unit 1, rank 3 finds unit 2: (1 + 0 + 0.5) / (1 + 1/log2(3))
    assert ev.ndcg_at_k(["r1", "r2", "s"], [{"r1", "r2"}, {"s"}], 3) == pytest.approx(
        1.5 / (1 + 1 / LOG2_3)
    )
    # One chunk holds both units: the ideal ranking has it at rank 1 (IDCG = 2).
    assert ev.ndcg_at_k(["r1"], [{"r1"}, {"r1"}], 2) == 1.0
    # The same chunk at rank 2: (2 / log2(3)) / 2 = 1 / log2(3)
    assert ev.ndcg_at_k(["x", "r1"], [{"r1"}, {"r1"}], 2) == pytest.approx(1 / LOG2_3)
    # Two chunks holding one unit each at ranks 1 and 2 are ideal for their own data.
    assert ev.ndcg_at_k(["a", "b"], [{"a"}, {"b"}], 2) == 1.0


def test_ndcg_does_not_saturate_while_a_unit_is_still_missing():
    # Units A, B, C sit in chunk c1; unit D sits in d1, which was not retrieved.
    units = [{"c1"}, {"c1"}, {"c1"}, {"d1"}]
    # Ideal: c1 (gain 3) then d1 (gain 1): IDCG@5 = 3 + 1/log2(3). Found: only c1 -> DCG = 3.
    assert ev.ndcg_at_k(["c1", "x", "y"], units, 5) == pytest.approx(3 / (3 + 1 / LOG2_3))
    assert ev.ndcg_at_k(["c1", "x", "y"], units, 1) == 1.0  # one rank can do no better
    assert ev.ndcg_at_k(["c1", "d1"], units, 5) == 1.0
    # A unit that no chunk holds still counts as a rank of the ideal ranking.
    assert ev.ndcg_at_k(["a"], [{"a"}, set()], 5) == pytest.approx(1 / (1 + 1 / LOG2_3))


def test_coverage_counts_the_union_of_chunks():
    d = doc("d", "d.md", "x" * 40)
    other = doc("e", "e.md", "y" * 40)
    chunks = {
        c.chunk_id: c
        for c in (
            chunk(d, 0, 0, 14),
            chunk(d, 1, 12, 16),
            chunk(d, 2, 18, 30),
            chunk(other, 0, 0, 40),
        )
    }
    spans = [[("d", 10, 20)]]
    assert ev.coverage_at_k(["e:0"], spans, chunks, 1) == 0.0  # another document
    assert ev.coverage_at_k(["d:0"], spans, chunks, 1) == 4 / 10  # [10, 14)
    assert ev.coverage_at_k(["d:0", "d:1"], spans, chunks, 2) == 6 / 10  # [10, 16), overlap once
    assert ev.coverage_at_k(["d:0", "d:1", "d:2"], spans, chunks, 3) == 8 / 10  # plus [18, 20)
    # unit = best of its spans (4/10, 1); mean with an uncovered unit: (1 + 0) / 2
    two = [[("d", 10, 20), ("e", 0, 10)], [("d", 32, 40)]]
    assert ev.coverage_at_k(["d:0", "e:0"], two, chunks, 2) == 1 / 2
    assert ev.coverage_at_k(["d:0"], [], chunks, 1) == 0.0


def test_depth_ks():
    assert ev.depth_ks([1, 3, 5, 10], 5) == [1, 3, 5]
    assert ev.depth_ks([10], 5) == [5]
    assert ev.depth_ks([1, 10], None) == [1, 10]
    assert ev.depth_ks([1, 10], 20) == [1, 10]


def test_nothing_relevant():
    assert ev.hit_at_k(["x"], set(), 3) == 0.0
    assert ev.ndcg_at_k(["x"], [], 3) == 0.0
    assert ev.precision_at_k([], {"r"}, 3) == 0.0
    assert ev.recall_at_k(["x"], [], 3) == 0.0
    assert ev.reciprocal_rank(["x", "y"], {"r"}) == 0.0
    assert ev.first_relevant_rank([], {"r"}) is None


def test_reciprocal_rank_uses_whole_list():
    assert ev.reciprocal_rank(["a", "b", "c", "r"], {"r"}) == 1 / 4


def test_token_f1_is_a_multiset_measure():
    # overlap {a: 1, b: 1} = 2; P = 2/4, R = 2/3; F1 = 2PR/(P+R) = 4/7
    assert ev.token_f1(["a", "a", "b", "x"], ["a", "b", "c"]) == pytest.approx(4 / 7)
    assert ev.token_f1([], ["a"]) == 0.0
    assert ev.token_f1(["x"], ["a"]) == 0.0


def test_percentile_nearest_rank():
    values = [float(v) for v in range(20, 0, -1)]
    assert ev.percentile(values, 50) == 10.0  # ceil(10.0) = 10th
    assert ev.percentile(values, 95) == 19.0  # ceil(19.0) = 19th, not 20th
    assert ev.percentile([7.0], 95) == 7.0
    assert ev.percentile([1.0, 2.0, 3.0], 50) == 2.0  # ceil(1.5) = 2nd
    with pytest.raises(ValueError):
        ev.percentile([], 50)


# -- groundedness ---------------------------------------------------------------------------------

TOKENS = {"c1": {"apple", "banana"}, "c2": {"cherry", "date"}}


def grounded(text: str, citations: dict[int, str], threshold: float = 0.6) -> float:
    return ev.groundedness(text, citations, TOKENS, threshold, Tokenizer())


def test_groundedness_supported_and_unsupported_sentence():
    both = {1: "c1", 2: "c2"}
    # s1: 2 of 3 tokens in c1 (0.67 >= 0.6); s2: 1 of 4 in c2 (0.25)
    assert grounded("apple banana kiwi [1]. cherry mango melon fig [2].", both) == 0.5
    # same, with markers after the full stop
    assert grounded("apple banana kiwi. [1] cherry mango melon fig. [2]", both) == 0.5
    assert grounded("apple banana kiwi.\n[1]\ncherry mango melon fig. [2]", both) == 0.5


def test_groundedness_uses_the_sentence_markers():
    both = {1: "c1", 2: "c2"}
    # c2 is cited by the answer but not by the first sentence
    assert grounded("cherry date [1]. apple banana [1].", both) == 0.5
    assert grounded("cherry date. [1] apple banana. [1]", both) == 0.5
    # a marker at the start of a new line belongs to that line
    assert grounded("apple banana. [1]\n[2] cherry date.", both) == 1.0


def test_groundedness_fallback_threshold_and_empty():
    assert grounded("apple cherry.", {1: "c1", 2: "c2"}) == 1.0  # all cited chunks
    assert grounded("apple cherry.", {}) == 0.0  # nothing to support it
    assert grounded("apple banana kiwi fig mango.", {1: "c1"}, 0.4) == 1.0  # exactly 2/5
    assert grounded("apple banana kiwi fig mango.", {1: "c1"}, 0.41) == 0.0
    assert grounded("---\napple [1].", {1: "c1"}) == 1.0  # tokenless line is ignored
    assert grounded("", {}) == 0.0


# -- evidence -------------------------------------------------------------------------------------


def item(item_id: str, *evidence: tuple[str, str]) -> EvalItem:
    return EvalItem(item_id, "?", tuple(Evidence(p, q) for p, q in evidence))


def test_quote_across_a_line_break_maps_to_original_offsets():
    d = doc("d", "d.md", "one two\n  three four")
    found = ev.resolve_evidence([item("q", ("d.md", "two three"))], [d], [chunk(d, 0, 0, 20)], 0.5)
    assert found["q"][0].spans == ((4, 15),)
    assert d.text[4:15] == "two\n  three"


def test_every_occurrence_is_a_span():
    d = doc("d", "d.md", "abc x abc")
    chunks = [chunk(d, 0, 0, 3), chunk(d, 1, 4, 5), chunk(d, 2, 6, 9)]
    (found,) = ev.resolve_evidence([item("q", ("d.md", "abc"))], [d], chunks, 0.5)["q"]
    assert (found.spans, found.relevant_chunk_ids) == (((0, 3), (6, 9)), ("d:0", "d:2"))


def test_occurrences_do_not_overlap_and_ignore_line_wrapping():
    d = doc("d", "d.md", "aaaaa")  # "aa" at 0 and 2; the one at 1 overlaps the first
    (found,) = ev.resolve_evidence([item("q", ("d.md", "aa"))], [d], [chunk(d, 0, 0, 5)], 0.5)["q"]
    assert found.spans == ((0, 2), (2, 4))
    d = doc("d", "d.md", "one two, one\ntwo")
    (found,) = ev.resolve_evidence(
        [item("q", ("d.md", "one two"))], [d], [chunk(d, 0, 0, 16)], 0.5
    )["q"]
    assert found.spans == ((0, 7), (9, 16))


def test_units_merge_the_entries_of_a_group():
    evidence = (
        Evidence("a.md", "Alpha", "g"),
        Evidence("a.md", "Delta"),
        Evidence("b.md", "Kappa", "g"),
    )
    found = ev.resolve_evidence([EvalItem("q", "?", evidence)], [DOC_A, DOC_B], CHUNKS, 0.5)
    units = ev.group_units(found["q"])
    assert [[e.evidence.quote for e in u] for u in units] == [["Alpha", "Kappa"], ["Delta"]]


def test_all_unresolvable_quotes_are_reported_together():
    items = [
        item("good", ("a.md", "Alpha")),
        item("bad-quote", ("a.md", "alpha " + "z" * 100)),  # case matters
        item("bad-source", ("missing.md", "Alpha")),
    ]
    with pytest.raises(DataError) as info:
        ev.resolve_evidence(items, [DOC_A], CHUNKS, 0.5)
    message = str(info.value)
    assert message.startswith("2 evidence problem(s)")
    assert f'bad-quote: a.md: "{("alpha " + "z" * 100)[:60]}"' in message
    assert 'bad-source: missing.md: "Alpha"' in message
    assert "good:" not in message


@pytest.mark.parametrize(
    ("start", "end", "expected"),
    [
        (5, 25, True),  # overlap 5 = 0.5 * min(10, 20)
        (6, 26, False),  # overlap 4
        (8, 12, True),  # short chunk: overlap 2 = 0.5 * 4
        (9, 13, False),  # overlap 1
        (10, 20, False),  # adjacent
    ],
)
def test_relevance_threshold(start, end, expected):
    d = doc("d", "d.md", "x" * 30)
    assert ev.is_relevant(0, 10, chunk(d, 0, start, end), 0.5) is expected


def test_split_evidence_makes_both_chunks_relevant():
    d = doc("d", "d.md", "Alpha beta gamma delta")
    chunks = [chunk(d, 0, 0, 11), chunk(d, 1, 11, 22)]
    found = ev.resolve_evidence([item("q", ("d.md", d.text))], [d], chunks, 0.5)
    assert found["q"][0].relevant_chunk_ids == ("d:0", "d:1")


# -- settings -------------------------------------------------------------------------------------


def test_config_defaults_and_fixing():
    cfg = ev.normalize_config({})
    assert cfg["ks"] == [1, 3, 5, 10]
    assert cfg["min_overlap"] == 0.5
    assert cfg["groundedness_threshold"] == 0.6
    assert cfg["tokenizer"]["kind"] == "mixed"
    assert ev.normalize_config({"ks": [5, 1, 5], "min_overlap": 1})["ks"] == [1, 5]
    assert isinstance(ev.normalize_config({"min_overlap": 1})["min_overlap"], float)


@pytest.mark.parametrize(
    "raw",
    [
        {"ks": []},
        {"ks": [0]},
        {"ks": [1.5]},
        {"ks": 3},
        {"min_overlap": 0},
        {"min_overlap": 1.1},
        {"groundedness_threshold": -0.1},
        {"groundedness_threshold": True},
        {"tokenizer": "mixed"},
        {"tokenizer": {"kind": "morph"}},
        {"eval_sha256": "x"},
        {"depths": {"rerank": 5}},
        {"k": [1]},
    ],
)
def test_config_rejects(raw):
    with pytest.raises(ConfigError):
        ev.normalize_config(raw)


# -- stage ----------------------------------------------------------------------------------------


def test_stage_end_to_end(tmp_path):
    lab, path = run_evaluate(tmp_path)
    metrics, rows = read_outputs(path)
    stats = json.loads((path / "manifest.json").read_text(encoding="utf-8"))["stats"]
    lab.close()

    counts = ("n_questions", "n_answerable", "n_unanswerable", "n_evidence")
    assert [metrics[k] for k in counts] == [3, 2, 1, 3]
    assert metrics["unreachable_evidence"] == 0

    # q1 (relevant a:0, b:0) retrieved [a:1, a:0, b:0]; q2 (relevant a:1) retrieved [a:1]
    ndcg2_q1 = (1 / LOG2_3) / (1 + 1 / LOG2_3)
    assert metrics["retrieve"] == pytest.approx(
        {
            "hit@1": 0.5,
            "recall@1": 0.5,
            "precision@1": 0.5,
            "ndcg@1": 0.5,
            "coverage@1": 0.5,  # q1: a:1 covers nothing; q2: all of its span
            "coverage@2": 0.75,  # q1: a:0 covers one of two units
            "hit@2": 1.0,
            "recall@2": 0.75,
            "precision@2": 0.5,
            "ndcg@2": (ndcg2_q1 + 1) / 2,
            "mrr": 0.75,
        }
    )
    # rerank: q1 [a:0, a:1]; q2 [a:2] misses and is shorter than k = 2
    assert metrics["rerank"] == pytest.approx(
        {
            "hit@1": 0.5,
            "recall@1": 0.25,
            "precision@1": 0.5,
            "ndcg@1": 0.5,
            "coverage@1": 0.25,  # q1: one of two units; q2: none
            "coverage@2": 0.25,
            "hit@2": 0.5,
            "recall@2": 0.25,
            "precision@2": 0.25,
            "ndcg@2": (1 / (1 + 1 / LOG2_3)) / 2,
            "mrr": 0.5,
        }
    )
    assert metrics["answer"] == pytest.approx(
        {
            "answered_rate": 0.5,
            "citation_precision": 0.5,  # (1/1 + 0) / 2
            "citation_recall": 0.25,  # (1/2 + 0) / 2
            "groundedness": 1.0,  # only q1: the abstained q2 is left out
            "answer_f1": 0.5,  # q1 = 1, abstained q2 = 0
            "abstain_accuracy": 1.0,
        }
    )
    assert metrics["latency"] == {
        "retrieve_p50_ms": 20.0,
        "retrieve_p95_ms": 30.0,
        "rerank_p50_ms": 2.0,
        "rerank_p95_ms": 3.0,
        "generate_p50_ms": 100.0,
        "generate_p95_ms": 300.0,
    }

    assert list(rows) == ["q1", "q2", "q3"]
    q1 = rows["q1"]
    assert q1["relevant_chunk_ids"] == ["a:0", "b:0"]
    assert q1["evidence"][1] == {
        "source_path": "b.md",
        "quote": "Kappa lambda mu.",
        "doc_id": "b",
        "spans": [[0, 16]],
        "relevant_chunk_ids": ["b:0"],
        "reachable": True,
    }
    assert q1["retrieve"]["first_relevant_rank"] == 2
    assert q1["retrieve"]["ranked_chunk_ids"] == ["a:1", "a:0", "b:0"]
    assert q1["answer"]["cited_chunk_ids"] == ["a:0"]
    assert rows["q2"]["rerank"]["first_relevant_rank"] is None
    assert rows["q3"]["retrieve"]["metrics"] == {}
    assert rows["q3"]["answer"]["metrics"] == {"abstain_accuracy": 1.0}

    assert stats == {
        "n_questions": 3,
        "n_answerable": 2,
        "unreachable_evidence": 0,
        "retrieve.hit@k": 1.0,
        "retrieve.recall@k": 0.75,
        "retrieve.mrr": 0.75,
        "rerank.hit@k": 0.5,
        "rerank.mrr": 0.5,
    }

    table = ev.metric_rows(path / METRICS_FILE)
    assert ("data", "n_questions", 3.0) in table
    assert ("data", "unreachable_evidence", 0.0) in table
    rebuilt: dict[str, dict[str, float]] = {}
    for scope, name, value in table:
        assert isinstance(value, float)
        rebuilt.setdefault(scope, {})[name] = value
    assert rebuilt.pop("data") == {k: v for k, v in metrics.items() if not isinstance(v, dict)}
    assert rebuilt == {k: v for k, v in metrics.items() if isinstance(v, dict)}


def test_output_is_deterministic(tmp_path):
    lab_a, a = run_evaluate(tmp_path / "a")
    lab_b, b = run_evaluate(tmp_path / "b")
    for name in (METRICS_FILE, PER_QUERY_FILE):
        assert (a / name).read_bytes() == (b / name).read_bytes()
    lab_a.close()
    lab_b.close()


def test_unreachable_evidence_is_counted_and_listed(tmp_path):
    keep = [c for c in CHUNKS if c.chunk_id != "b:0"]
    retrieval = results({**RETRIEVAL, "q1": ["a:0"]}, "total", [1.0, 1.0, 1.0])
    lab, path = run_evaluate(tmp_path, chunks=keep, retrieval=retrieval, answers=None)
    metrics, rows = read_outputs(path)
    lab.close()
    assert metrics["unreachable_evidence"] == 1
    assert metrics["n_evidence"] == 3
    assert rows["q1"]["evidence"][1]["reachable"] is False
    assert rows["q1"]["retrieve"]["metrics"]["recall@2"] == 0.5


def test_inapplicable_metrics_are_omitted(tmp_path):
    items = [EvalItem("q2", "second?", ITEMS[1].evidence)]  # no gold answer, nothing unanswerable
    one = [QueryResult("q2", "second?", (Hit("a:1", 1, 1.0),))]  # no timing
    lab, path = run_evaluate(
        tmp_path,
        items=items,
        retrieval=one,
        ranking=one,
        answers=[answer("q2", "", [], abstained=True)],
    )
    metrics, rows = read_outputs(path)
    lab.close()
    assert set(metrics["answer"]) == {"answered_rate", "citation_precision", "citation_recall"}
    assert metrics["latency"] == {}
    assert "answer" in rows["q2"]


def test_no_answers_input_means_no_answer_scope(tmp_path):
    lab, path = run_evaluate(tmp_path, answers=None)
    metrics, rows = read_outputs(path)
    lab.close()
    assert "answer" not in metrics
    assert "answer" not in rows["q1"]
    assert "generate_p50_ms" not in metrics["latency"]


def test_failing_evidence_fails_the_run(tmp_path):
    items = [EvalItem("q1", "?", (Evidence("a.md", "not there"),)), *ITEMS[1:]]
    assert "q1: a.md" in str(failure(tmp_path, items=items))


@pytest.mark.parametrize("which", ["retrieval", "ranking", "answers"])
def test_mismatched_question_ids_are_rejected(tmp_path, which):
    records = {
        "retrieval": results(RETRIEVAL, "total", [1.0, 1.0, 1.0]),
        "ranking": results(RANKING, "rerank", [1.0, 1.0, 1.0]),
        "answers": ANSWERS,
    }[which]
    message = str(failure(tmp_path, **{which: records[:2]}))
    assert "missing ['q3']" in message
    assert which in message


def test_extra_and_duplicate_ids_are_rejected(tmp_path):
    message = str(failure(tmp_path / "extra", answers=[*ANSWERS, answer("q9", "", [])]))
    assert "unexpected ['q9']" in message
    message = str(failure(tmp_path / "dup", answers=[*ANSWERS, ANSWERS[0]]))
    assert "duplicate question id(s) ['q1']" in message


def test_unknown_or_repeated_chunk_is_rejected(tmp_path):
    bad = results({**RETRIEVAL, "q1": ["nope"]}, "total", [1.0, 1.0, 1.0])
    assert "nope" in str(failure(tmp_path / "unknown", retrieval=bad))
    twice = results({**RETRIEVAL, "q1": ["a:0", "a:0"]}, "total", [1.0, 1.0, 1.0])
    assert "more than once" in str(failure(tmp_path / "twice", retrieval=twice))


def test_digest_mismatch_is_rejected(tmp_path):
    assert "eval_sha256" in str(failure(tmp_path, sha="0" * 64))


def test_no_answerable_question_is_rejected(tmp_path):
    assert "no answerable question" in str(failure(tmp_path, items=[ITEMS[2]]))


def test_groups_count_as_one_unit_in_the_stage(tmp_path):
    alternatives = (
        Evidence("a.md", "Alpha beta gamma.", "g"),
        Evidence("b.md", "Kappa lambda mu.", "g"),
    )
    items = [EvalItem("q1", "first?", alternatives), *ITEMS[1:]]
    lab, path = run_evaluate(tmp_path, items=items)
    metrics, rows = read_outputs(path)
    lab.close()
    # q1 retrieved [a:1, a:0, b:0]: rank 2 finds the only unit, rank 3 adds nothing
    q1 = rows["q1"]["retrieve"]["metrics"]
    assert (q1["recall@2"], q1["ndcg@2"]) == (1.0, pytest.approx(1 / LOG2_3))
    assert q1["coverage@2"] == 1.0
    assert rows["q1"]["answer"]["metrics"]["citation_recall"] == 1.0
    assert rows["q1"]["evidence"][0]["group"] == "g"
    assert metrics["unreachable_evidence"] == 0 and metrics["n_evidence"] == 3


@pytest.mark.parametrize(("kept", "unreachable"), [(["b:0"], 1), ([], 2)])
def test_unreachable_counts_units(tmp_path, kept, unreachable):
    group = (Evidence("a.md", "Alpha beta gamma.", "g"), Evidence("b.md", "Kappa lambda mu.", "g"))
    items = [EvalItem("q1", "?", group), EvalItem("q2", "?", ITEMS[1].evidence)]
    # without b:0 the group has no chunk; q2's chunk a:1 is removed as well
    chunks = [c for c in CHUNKS if c.chunk_id in {"a:2", *kept}]
    hits = [QueryResult(q, q, ()) for q in ("q1", "q2")]
    lab, path = run_evaluate(
        tmp_path, items=items, chunks=chunks, retrieval=hits, ranking=hits, answers=None
    )
    metrics, _ = read_outputs(path)
    lab.close()
    assert metrics["unreachable_evidence"] == unreachable


def test_depths_cap_the_ks_of_each_scope(tmp_path):
    config = {**ev.normalize_config({"ks": [1, 3, 5]}), "depths": {"retrieve": 3, "rerank": 1}}
    lab, path = run_evaluate(tmp_path, config=config)
    metrics, _ = read_outputs(path)
    stats = json.loads((path / "manifest.json").read_text(encoding="utf-8"))["stats"]
    names = {(scope, name) for scope, name, _ in ev.metric_rows(path / METRICS_FILE)}
    lab.close()
    assert {n for n in metrics["retrieve"] if n.startswith("hit@")} == {"hit@1", "hit@3"}
    assert {n for n in metrics["rerank"] if n.startswith("hit@")} == {"hit@1"}
    assert ("rerank", "coverage@1") in names and ("rerank", "coverage@3") not in names
    assert stats["retrieve.hit@k"] == metrics["retrieve"]["hit@3"] == 1.0
    assert stats["rerank.hit@k"] == metrics["rerank"]["hit@1"] == 0.5


def test_quoted_brackets_are_not_citations(tmp_path):
    text = "Delta epsilon [1] zeta."
    quoted = Answer(
        "q2",
        "q2",
        f"{text} [2]",
        False,
        (Citation(1, "a:0"), Citation(2, "a:1")),
        ("a:0", "a:1"),
        "",
        {"kind": "extractive", "sentences": [{"marker": 2, "score": 1.0, "text": text}]},
    )
    gold = EvalItem("q2", "second?", ITEMS[1].evidence, "delta epsilon 1 zeta")
    answers = [ANSWERS[0], quoted, ANSWERS[2]]
    lab, path = run_evaluate(tmp_path, items=[ITEMS[0], gold, ITEMS[2]], answers=answers)
    _, rows = read_outputs(path)
    lab.close()
    # tokens {delta, epsilon, 1, zeta}: 3 of 4 are in a:1 (>= 0.6). The literal "1" stays part
    # of the text for answer F1 (dropping it would give 2*1*(3/4) / (1 + 3/4) = 6/7).
    assert rows["q2"]["answer"]["metrics"]["groundedness"] == 1.0
    assert rows["q2"]["answer"]["metrics"]["answer_f1"] == 1.0


def test_recorded_marker_alone_supports_a_quoted_sentence():
    record = {"marker": 2, "score": 1.0, "text": "apple banana [1] kiwi"}
    quoted = Answer(
        "q", "q", "apple banana [1] kiwi [2]", False, (), (), "",
        {"kind": "extractive", "sentences": [record]},
    )  # fmt: skip
    both = {1: "c1", 2: "c2"}
    sentences = ev._quoted_sentences(quoted)
    # recorded: support is c2 only, 0 of {apple, banana, 1, kiwi} -> unsupported
    assert ev.groundedness(quoted.answer, both, TOKENS, 0.5, Tokenizer(), sentences) == 0.0
    # read from the text, "[1]" would add c1: 2 of {apple, banana, kiwi} -> supported
    assert ev.groundedness(quoted.answer, both, TOKENS, 0.5, Tokenizer()) == 1.0


@pytest.mark.parametrize("gold", ["?!", "..."])
def test_gold_answer_without_tokens_is_rejected(tmp_path, gold):
    items = [ITEMS[0], EvalItem("q2", "second?", ITEMS[1].evidence, gold), ITEMS[2]]
    message = str(failure(tmp_path, items=items, answers=None))
    assert "q2" in message and "without any token" in message


def test_duplicate_evidence_in_params_is_rejected(tmp_path):
    twice = (Evidence("a.md", "Alpha", "g"), Evidence("a.md", "Alpha"))
    message = str(failure(tmp_path, items=[EvalItem("q1", "?", twice), *ITEMS[1:]]))
    assert "'q1'" in message and "duplicate evidence" in message


def test_the_same_passage_is_not_counted_twice_but_a_part_of_one_is_its_own_evidence():
    # Exact duplicates are caught when the file is loaded. These resolve to the very same place
    # and would otherwise count as two things to find.
    d = doc("d", "d.md", "alpha beta gamma. delta epsilon. alpha beta gamma delta.")
    chunks = [chunk(d, 0, 0, len(d.text))]

    def problems(*quotes: str, group: str | None = None) -> str:
        item = EvalItem("q", "?", tuple(Evidence("d.md", q, group) for q in quotes))
        try:
            ev.resolve_evidence([item], [d], chunks, 0.5)
        except DataError as exc:
            return str(exc)
        return ""

    message = problems("delta epsilon.", "delta  epsilon.", "delta\nepsilon.")  # spacing only
    assert message.startswith("2 evidence problem") and "listed twice" in message
    assert problems("delta epsilon.", "delta  epsilon.", group="g") == ""  # alternatives
    # A quote inside a longer one asks for something else (the fact, and the passage around it).
    # Refusing it once rejected valid files and still let near-repeats through, and whether two
    # quotes share their chunks depends on the chunking, so it is the author's call.
    assert problems("delta epsilon.", "epsilon") == ""
    assert problems("alpha beta gamma. delta epsilon.", "delta epsilon.") == ""
    assert problems("alpha beta gamma", "alpha beta gamma. delta") == ""
    assert problems("beta gamma. delta", "delta epsilon.") == ""
    one_chunk = ev.resolve_evidence(
        [EvalItem("q", "?", (Evidence("d.md", "delta epsilon."), Evidence("d.md", "epsilon")))],
        [d],
        chunks,
        0.5,
    )["q"]
    assert len(ev.group_units(one_chunk)) == 2


def test_ndcg_ideal_is_the_best_possible_order_not_the_greedy_one():
    # Units A..D; d:10 holds B and C, d:9 holds A and B, d:11 holds C and D. Greedy takes one of
    # the two-unit chunks first and, depending on the tie, ends with 3 units by rank 2; the best
    # order (d:9 then d:11) finds all four. The score must not depend on how ids sort.
    units = [{"d:9"}, {"d:9", "d:10"}, {"d:10", "d:11"}, {"d:11"}]
    best = 2 + 2 / LOG2_3
    assert ev.ideal_dcg(units, 2) == pytest.approx(best)
    assert ev.ndcg_at_k(["d:9", "d:11"], units, 2) == pytest.approx(1.0)
    assert ev.ndcg_at_k(["d:10", "d:9"], units, 2) == pytest.approx((2 + 1 / LOG2_3) / best)
    renamed = [{"d:1"}, {"d:1", "d:2"}, {"d:2", "d:3"}, {"d:3"}]
    assert ev.ndcg_at_k(["d:2", "d:1"], renamed, 2) == pytest.approx((2 + 1 / LOG2_3) / best)


def test_ideal_dcg_matches_exhaustive_search():
    import itertools
    import random

    rng = random.Random(7)
    for _ in range(300):
        n_units, n_chunks, k = rng.randint(1, 6), rng.randint(1, 5), rng.randint(1, 4)
        ids = [f"c:{i}" for i in range(n_chunks)]
        units = [set(rng.sample(ids, rng.randint(0, min(2, n_chunks)))) for _ in range(n_units)]
        pool = ids + [f"orphan:{i}" for i, u in enumerate(units) if not u]
        holders = [u or {f"orphan:{i}"} for i, u in enumerate(units)]
        best = 0.0
        for order in itertools.permutations(pool, min(k, len(pool))):
            left, dcg = list(holders), 0.0
            for rank, chunk_id in enumerate(order, start=1):
                rest = [u for u in left if chunk_id not in u]
                dcg += (len(left) - len(rest)) / math.log2(rank + 1)
                left = rest
            best = max(best, dcg)
        assert ev.ideal_dcg(units, k) == pytest.approx(best), (units, k)


def test_a_quote_typed_in_decomposed_hangul_is_found():
    import unicodedata

    d = doc("d", "d.md", "커피는 높은 압력으로 추출한다.")
    quote = unicodedata.normalize("NFD", "높은 압력")
    assert quote != "높은 압력"
    item = EvalItem("q", "?", (Evidence("d.md", quote),))
    found = ev.resolve_evidence([item], [d], [chunk(d, 0, 0, len(d.text))], 0.5)["q"]
    assert d.text[slice(*found[0].spans[0])] == "높은 압력"


def test_quote_metrics_compare_quoted_sentences_with_the_evidence():
    first, second = ("a", 0, 17), ("a", 18, 37)  # "Alpha beta gamma." / "Delta epsilon zeta."
    units = [[("a", 0, 17)], [("b", 0, 16)]]
    assert ev.quote_metrics([first], units, 0.5) == (1.0, 0.5)
    assert ev.quote_metrics([first, second], units, 0.5) == (0.5, 0.5)
    assert ev.quote_metrics([second], units, 0.5) == (0.0, 0.0)
    assert ev.quote_metrics([("b", 0, 17)], units, 0.5) == (1.0, 0.5)  # same numbers, other file
    assert ev.quote_metrics([], units, 0.5) == (0.0, 0.0)
    assert ev.quote_metrics([first], [], 0.5) == (0.0, 0.0)
    # 8 shared characters of a 17-character evidence: below one half, at 8.5 it would count
    assert ev.quote_metrics([("a", 9, 30)], units, 0.5) == (0.0, 0.0)
    assert ev.quote_metrics([("a", 8, 30)], units, 0.5) == (1.0, 0.5)
    # two spans of one unit (the same fact said twice) are one thing to find
    assert ev.quote_metrics([first], [[("a", 0, 17), ("a", 38, 53)]], 0.5) == (1.0, 1.0)


def extractive(qid: str, records: list[dict], cited: list[str]) -> Answer:
    text = " ".join(f"{r['text']} [{r['marker']}]" for r in records)
    return Answer(
        qid, qid, text or "none", not records,
        tuple(Citation(i, c) for i, c in enumerate(cited, start=1)), tuple(cited), "",
        {"kind": "extractive", "sentences": records},
    )  # fmt: skip


def test_quote_metrics_of_extractive_answers_reach_the_report(tmp_path):
    hit = {"marker": 1, "score": 1.0, "text": "Alpha beta gamma.", "start": 0, "end": 17}
    miss = {"marker": 1, "score": 1.0, "text": "Eta theta iota.", "start": 38, "end": 53}
    answers = [
        extractive("q1", [hit], ["a:0"]),  # one of the two things to find
        extractive("q2", [miss], ["a:2"]),  # quotes a sentence that is not the evidence
        extractive("q3", [], []),
    ]
    lab, path = run_evaluate(tmp_path, answers=answers)
    metrics, rows = read_outputs(path)
    lab.close()
    assert rows["q1"]["answer"]["metrics"]["quote_precision"] == 1.0
    assert rows["q1"]["answer"]["metrics"]["quote_recall"] == 0.5
    assert rows["q2"]["answer"]["metrics"]["quote_precision"] == 0.0
    assert rows["q2"]["answer"]["metrics"]["quote_recall"] == 0.0
    assert "quote_recall" not in rows["q3"]["answer"]["metrics"]  # no answer exists: only abstain
    assert metrics["answer"]["quote_precision"] == 0.5 and metrics["answer"]["quote_recall"] == 0.25


def test_quote_metrics_are_left_out_when_positions_are_not_recorded(tmp_path):
    old = {"marker": 1, "score": 1.0, "text": "Alpha beta gamma."}  # an answer of an older version
    declined = extractive("q2", [], [])  # an extractive answer that quotes nothing scores 0
    lab, path = run_evaluate(
        tmp_path, answers=[extractive("q1", [old], ["a:0"]), declined, ANSWERS[2]]
    )
    _, rows = read_outputs(path)
    lab.close()
    assert "quote_recall" not in rows["q1"]["answer"]["metrics"]
    assert rows["q2"]["answer"]["metrics"]["quote_recall"] == 0.0
    assert rows["q2"]["answer"]["metrics"]["quote_precision"] == 0.0


def test_unmeasured_answers_do_not_turn_the_quote_means_into_zero(tmp_path):
    """Abstentions alone must not stand for answers whose quotes cannot be located."""
    old = {"marker": 1, "score": 1.0, "text": "Alpha beta gamma."}
    answers = [extractive("q1", [old], ["a:0"]), extractive("q2", [], []), ANSWERS[2]]
    lab, path = run_evaluate(tmp_path, answers=answers)
    metrics, rows = read_outputs(path)
    lab.close()
    assert rows["q2"]["answer"]["metrics"]["quote_recall"] == 0.0  # the row keeps its 0
    assert "quote_precision" not in metrics["answer"] and "quote_recall" not in metrics["answer"]


@pytest.mark.parametrize("info", [{}, {"sentences": []}], ids=["no record", "empty record"])
def test_an_answer_without_a_sentence_record_is_not_scored_as_zero(tmp_path, info):
    unrecorded = Answer(
        "q1", "q1", "Alpha beta gamma. [1]", False, (Citation(1, "a:0"),), ("a:0",), "",
        {"kind": "extractive", **info},
    )  # fmt: skip
    hit = {"marker": 1, "score": 1.0, "text": "Delta epsilon zeta.", "start": 18, "end": 37}
    answers = [unrecorded, extractive("q2", [hit], ["a:1"]), ANSWERS[2]]
    lab, path = run_evaluate(tmp_path, answers=answers)
    metrics, rows = read_outputs(path)
    lab.close()
    assert "quote_recall" not in rows["q1"]["answer"]["metrics"]
    assert metrics["answer"]["quote_precision"] == 1.0 and metrics["answer"]["quote_recall"] == 1.0
