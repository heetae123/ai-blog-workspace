from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from aibw_rag.core.errors import ConfigError, DataError
from aibw_rag.core.hashing import digest
from aibw_rag.core.models import (
    CHUNKS_FILE,
    RESULTS_FILE,
    Chunk,
    read_query_results,
    write_jsonl,
)
from aibw_rag.core.stage import Lab, StageContext, StageResult
from aibw_rag.stages import embed, index, retrieve
from aibw_rag.stages.retrieve import Leg, normalize_config, search

CHUNKS = ("d:0", "d:1", "d:2", "d:3")


class FakeEmbedder:
    """Every question becomes the same vector; the fake index below ignores it anyway."""

    kind = "fake"
    metric = "dot"
    is_sparse = False
    dim = 1

    def embed_documents(self, texts: Sequence[str]) -> np.ndarray:
        return np.ones((len(texts), 1), np.float32)

    def embed_query(self, text: str) -> np.ndarray:
        return np.ones(1, np.float32)


class FixedIndex:
    """Returns a fixed ranking, so fusion can be checked by hand."""

    kind = "fixed"
    metric = "dot"
    size = len(CHUNKS)

    def __init__(self, ranking: list[tuple[int, float]]) -> None:
        self.ranking = ranking
        self.asked: list[int] = []

    def search(self, query: Any, top_k: int) -> tuple[np.ndarray, np.ndarray]:
        self.asked.append(top_k)
        cut = self.ranking[:top_k]
        return (
            np.array([p for p, _ in cut], np.int64),
            np.array([s for _, s in cut], np.float64),
        )


def leg(name: str, ranking: list[tuple[int, float]], chunk_ids: tuple[str, ...] = CHUNKS) -> Leg:
    return Leg(name, FakeEmbedder(), FixedIndex(ranking), chunk_ids)


def config(*legs: Leg, weights: dict[str, float] | None = None, **raw: Any) -> dict[str, Any]:
    out = normalize_config(raw)
    out["legs"] = [x.name for x in legs]
    out["weights"] = weights or {x.name: 1.0 for x in legs}
    return out


def ids(hits: Sequence[Any]) -> list[str]:
    return [h.chunk_id for h in hits]


def test_single_leg_passes_scores_through() -> None:
    a = leg("a", [(2, 9.0), (0, 4.0), (1, 4.0)])
    hits, timing = search("q", [a], config(a, top_k=2, candidate_k=3))
    assert ids(hits) == ["d:2", "d:0"]
    assert [h.rank for h in hits] == [1, 2]
    assert [h.score for h in hits] == [9.0, 4.0]
    assert hits[1].detail == {"legs": {"a": {"rank": 2, "score": 4.0}}}
    assert isinstance(a.index, FixedIndex) and a.index.asked == [3]
    assert set(timing) == {"embed_query.a", "search.a", "fuse", "total"}
    assert all(v >= 0 for v in timing.values())


def test_rrf_hand_computed() -> None:
    a = leg("a", [(0, 10.0), (1, 5.0), (2, 1.0)])
    b = leg("b", [(2, 0.9), (0, 0.8), (3, 0.1)])
    hits, timing = search("q", [a, b], config(a, b, rrf_k=1))
    # d:0 = 1/(1+1) + 1/(1+2) = 0.8333   d:2 = 1/(1+3) + 1/(1+1) = 0.75
    # d:1 = 1/(1+2)           = 0.3333   d:3 = 1/(1+3)           = 0.25
    assert ids(hits) == ["d:0", "d:2", "d:1", "d:3"]
    assert [h.score for h in hits] == pytest.approx([1 / 2 + 1 / 3, 0.75, 1 / 3, 0.25])
    assert hits[0].detail == {
        "fusion": "rrf",
        "legs": {"a": {"rank": 1, "score": 10.0}, "b": {"rank": 2, "score": 0.8}},
    }
    assert set(hits[2].detail["legs"]) == {"a"}
    assert set(timing) == {
        "embed_query.a",
        "search.a",
        "embed_query.b",
        "search.b",
        "fuse",
        "total",
    }


def test_rrf_ties_go_to_the_earlier_chunk() -> None:
    a = leg("a", [(3, 2.0), (1, 1.0)])
    b = leg("b", [(1, 2.0), (3, 1.0)])
    hits, _ = search("q", [a, b], config(a, b))
    assert ids(hits) == ["d:1", "d:3"]
    assert hits[0].score == hits[1].score == pytest.approx(1 / 61 + 1 / 62)


def test_weighted_hand_computed() -> None:
    a = leg("a", [(0, 10.0), (1, 6.0), (2, 2.0)])
    b = leg("b", [(3, 0.5), (1, 0.5)])  # all equal: both normalize to 1
    weights = {"a": 3.0, "b": 1.0}
    hits, _ = search("q", [a, b], config(a, b, weights=weights, fusion="weighted"))
    # norm a: d:0 = 1, d:1 = (6-2)/8 = 0.5, d:2 = 0
    # d:0 = 3*1/4 = 0.75   d:1 = (3*0.5 + 1*1)/4 = 0.625   d:3 = 1/4 = 0.25   d:2 = 0
    assert ids(hits) == ["d:0", "d:1", "d:3", "d:2"]
    assert [h.score for h in hits] == pytest.approx([0.75, 0.625, 0.25, 0.0])
    assert set(hits[2].detail["legs"]) == {"b"}  # present in only one leg
    assert hits[0].detail["fusion"] == "weighted"


@pytest.mark.parametrize("fusion", ["rrf", "weighted"])
def test_weights_change_the_order(fusion: str) -> None:
    a = leg("a", [(0, 2.0), (1, 1.0)])
    b = leg("b", [(1, 2.0), (0, 1.0)])
    for weights, first in (({"a": 2.0, "b": 1.0}, "d:0"), ({"a": 1.0, "b": 2.0}, "d:1")):
        hits, _ = search("q", [a, b], config(a, b, weights=weights, fusion=fusion))
        assert hits[0].chunk_id == first


def test_top_k_cut_has_consecutive_ranks() -> None:
    a = leg("a", [(0, 3.0), (1, 2.0), (2, 1.0)])
    b = leg("b", [(3, 3.0), (2, 2.0), (1, 1.0)])
    hits, _ = search("q", [a, b], config(a, b, top_k=3, candidate_k=3))
    assert len(hits) == 3
    assert [h.rank for h in hits] == [1, 2, 3]


def test_no_candidates_gives_no_hits() -> None:
    a, b = leg("a", []), leg("b", [])
    for fusion in ("rrf", "weighted"):
        assert search("q", [a, b], config(a, b, fusion=fusion))[0] == []
    assert search("q", [a], config(a))[0] == []


def test_legs_with_different_chunks_are_rejected() -> None:
    a = leg("a", [(0, 1.0)])
    b = leg("b", [(0, 1.0)], chunk_ids=("d:1", "d:0", "d:2", "d:3"))
    with pytest.raises(DataError, match="different chunks"):
        search("q", [a, b], config(a, b))


def test_missing_weight_or_no_leg_is_rejected() -> None:
    a, b = leg("a", [(0, 1.0)]), leg("b", [(0, 1.0)])
    with pytest.raises(ConfigError, match="weight"):
        search("q", [a, b], config(a, b, weights={"a": 1.0}))
    with pytest.raises(ConfigError):
        search("q", [], config())


def test_run_rejects_questions_that_do_not_match_the_settings(tmp_path: Path) -> None:
    queries = [{"id": "q1", "query": "a"}]
    cfg = {**normalize_config({}), "legs": ["a"], "weights": {"a": 1.0}}
    cfg["queries_sha256"] = digest([{"id": "q1", "query": "b"}])
    ctx = StageContext("retrieve", "", cfg, {}, {"queries": queries}, tmp_path)
    with pytest.raises(DataError, match="questions"):
        retrieve.run(ctx)
    assert not list(tmp_path.iterdir())


def test_normalize_config_defaults() -> None:
    assert normalize_config({}) == {"top_k": 20, "candidate_k": 50, "fusion": "rrf", "rrf_k": 60}


@pytest.mark.parametrize(
    "raw",
    [
        {"legs": ["a"]},
        {"weights": {"a": 1.0}},
        {"queries_sha256": "x"},
        {"top_k": 0},
        {"top_k": 1001, "candidate_k": 2000},
        {"top_k": 10, "candidate_k": 9},
        {"top_k": 60},  # above the default candidate_k
        {"candidate_k": 5001},
        {"fusion": "sum"},
        {"rrf_k": 0},
        {"top_k": True},
    ],
)
def test_normalize_config_rejects(raw: dict[str, object]) -> None:
    with pytest.raises(ConfigError):
        normalize_config(raw)


# -- stage level: the real embed -> index -> retrieve chain --------------------------------------

CORPUS = [
    "환불은 결제일로부터 7일 이내에 고객센터에서 신청할 수 있습니다.",
    "비밀번호를 잊었다면 로그인 화면에서 재설정 메일을 요청하세요.",
    "블로그 글은 예약 발행 메뉴에서 원하는 시간을 지정해 게시합니다.",
    "이미지 업로드는 한 장당 10MB 이하의 PNG 또는 JPG 파일만 지원합니다.",
    "서버 점검은 매주 화요일 새벽 두 시에 진행되며 접속이 제한됩니다.",
]
QUERIES = [
    {"id": "q1", "query": "환불 신청은 며칠 이내에 해야 하나요?"},
    {"id": "q2", "query": "비밀번호 재설정 방법"},
    {"id": "q3", "query": "zzzz qqqq"},
]
EXPECTED = {"q1": "doc:0", "q2": "doc:1"}


def write_chunks(ctx: StageContext) -> None:
    """Stands in for parse + chunk: one chunk per corpus sentence."""
    rows, start = [], 0
    for i, text in enumerate(CORPUS):
        chunk = Chunk(f"doc:{i}", "doc", "doc.md", i, start, start + len(text), text, ())
        rows.append(chunk.to_dict())
        start += len(text) + 1
    write_jsonl(ctx.out_dir / CHUNKS_FILE, rows)


def run_chain(lab: Lab, kinds: dict[str, str]) -> StageResult:
    chunks = lab.run_stage(stage="chunk", version="test", config={}, fn=write_chunks).artifact
    inputs = {}
    for name, kind in kinds.items():
        emb = lab.run_stage(
            stage="embed",
            version=embed.VERSION,
            config=embed.normalize_config({"kind": kind}),
            inputs={"chunks": chunks},
            fn=embed.run,
            label=name,
        ).artifact
        built = lab.run_stage(
            stage="index",
            version=index.VERSION,
            config=index.normalize_config({}),
            inputs={"embedding": emb},
            fn=index.run,
            label=name,
        )
        assert built.stats["size"] == len(CORPUS)
        assert built.stats["kind"] == ("inverted" if kind == "bm25" else "flat")
        inputs[f"embedding:{name}"] = emb
        inputs[f"index:{name}"] = built.artifact
    settings = {
        **retrieve.normalize_config({"top_k": 3}),
        "legs": list(kinds),
        "weights": dict.fromkeys(kinds, 1.0),
        "queries_sha256": digest(QUERIES),
    }
    return lab.run_stage(
        stage="retrieve",
        version=retrieve.VERSION,
        config=settings,
        inputs=inputs,
        fn=retrieve.run,
        params={"queries": QUERIES},
    )


@pytest.mark.parametrize(
    ("kinds", "fusion"),
    [({"words": "bm25"}, "none"), ({"words": "bm25", "meaning": "lsa"}, "rrf")],
)
def test_stages_rank_the_matching_chunk_first(
    tmp_path: Path, kinds: dict[str, str], fusion: str
) -> None:
    lab = Lab(tmp_path / "data")
    try:
        result = run_chain(lab, kinds)
    finally:
        lab.close()
    rows = read_query_results(result.artifact.file(RESULTS_FILE))
    assert [r.query_id for r in rows] == ["q1", "q2", "q3"]
    by_id = {r.query_id: r for r in rows}
    for query_id, chunk_id in EXPECTED.items():
        hits = by_id[query_id].hits
        assert hits[0].chunk_id == chunk_id
        assert [h.rank for h in hits] == list(range(1, len(hits) + 1))
        assert set(hits[0].detail["legs"]) == set(kinds)
        assert "total" in by_id[query_id].timing_ms
    assert result.stats["n_queries"] == 3
    assert result.stats["legs"] == list(kinds)
    assert result.stats["fusion"] == fusion
    assert 0 <= result.stats["latency_p50_ms"] <= result.stats["latency_p95_ms"]
    if fusion == "none":  # no word of q3 is known, so the sparse index returns nothing
        assert by_id["q3"].hits == ()
        assert result.stats["n_empty"] == 1


class SilentEmbedder(FakeEmbedder):
    """An embedder that learned none of the question's words: the question vector is all zeros."""

    def embed_query(self, text: str) -> np.ndarray:
        return np.zeros(1, np.float32)


def test_a_retriever_with_an_all_zero_question_vector_finds_nothing() -> None:
    # Against a zero vector every chunk scores the same, so a dense index would return the first
    # chunks of the corpus. Those must not be ranked, and must not earn fusion credit.
    arbitrary = FixedIndex([(0, 0.0), (1, 0.0), (2, 0.0)])
    silent = Leg("silent", SilentEmbedder(), arbitrary, CHUNKS)
    real = leg("real", [(3, 2.0), (1, 1.0)])

    hits, _ = search("q", [silent], config(silent))
    assert hits == [] and arbitrary.asked == []

    for fusion in ("rrf", "weighted"):
        fused, _ = search("q", [real, silent], config(real, silent, fusion=fusion))
        assert ids(fused) == [CHUNKS[3], CHUNKS[1]]
        assert all(set(h.detail["legs"]) == {"real"} for h in fused)


def test_zero_vector_detection_for_dense_and_sparse_questions() -> None:
    from aibw_rag.core.sparse import SparseVector

    assert retrieve._is_zero(np.zeros(4, np.float32))
    assert not retrieve._is_zero(np.array([0.0, 1e-9], np.float32))
    assert retrieve._is_zero(SparseVector.from_pairs({}, 5))
    assert not retrieve._is_zero(SparseVector.from_pairs({2: 1.0}, 5))


def test_dense_candidates_with_zero_similarity_are_dropped() -> None:
    # A dense index fills candidate_k with score-0 chunks in corpus order. They matched nothing.
    dense = leg("dense", [(3, 0.9), (0, 0.0), (1, 0.0), (2, 0.0)])
    sparse = leg("sparse", [(3, 4.0), (2, 1.0)])
    assert ids(search("q", [dense], config(dense))[0]) == [CHUNKS[3]]
    for fusion in ("rrf", "weighted"):
        hits, _ = search("q", [sparse, dense], config(sparse, dense, fusion=fusion))
        assert ids(hits) == [CHUNKS[3], CHUNKS[2]]
        assert set(hits[1].detail["legs"]) == {"sparse"}


def test_negative_dot_scores_and_euclidean_zero_are_kept() -> None:
    negative = leg("neg", [(1, 0.5), (2, -0.25)])
    assert ids(search("q", [negative], config(negative))[0]) == [CHUNKS[1], CHUNKS[2]]

    # The index decides what a score means: an embedder trained for cosine can be searched by
    # euclidean distance, where 0 is an exact match and must stay.
    by_distance = FixedIndex([(2, 0.0), (1, -1.5)])
    by_distance.metric = "euclidean"
    exact = Leg("euclid", FakeEmbedder(), by_distance, CHUNKS)
    assert ids(search("q", [exact], config(exact))[0]) == [CHUNKS[2], CHUNKS[1]]


def test_rrf_ties_between_different_rank_pairs_are_exact() -> None:
    # rrf_k = 60: chunk 4 has ranks (6, 39), chunk 5 has ranks (12, 28).
    # 1/66 + 1/99 = 5/198 and 1/72 + 1/88 = 5/198, but the two float sums differ in the last bit.
    assert 1 / 66 + 1 / 99 != 1 / 72 + 1 / 88
    ids_ = tuple(f"c{i}" for i in range(50))
    filler = list(range(6, 50))  # positions that only pad the rankings (37 needed per leg)

    def ranking(at: dict[int, int]) -> list[tuple[int, float]]:
        order: list[int | None] = [None] * 39
        for pos, rank in at.items():
            order[rank - 1] = pos
        spare = iter(filler)
        return [(next(spare) if p is None else p, 1.0 - i / 100) for i, p in enumerate(order)]

    a = leg("a", ranking({4: 6, 5: 12}), ids_)
    b = leg("b", ranking({4: 39, 5: 28}), ids_)
    hits, _ = search("q", [a, b], config(a, b, top_k=60, candidate_k=60))
    by_id = {h.chunk_id: h for h in hits}
    assert by_id["c4"].score == by_id["c5"].score == pytest.approx(5 / 198)
    assert by_id["c4"].rank + 1 == by_id["c5"].rank  # tie goes to the earlier chunk
