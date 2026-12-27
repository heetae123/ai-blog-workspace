from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import pytest

from aibw_rag.core.errors import ConfigError, DataError
from aibw_rag.core.models import Chunk, Hit
from aibw_rag.core.protocols import Embedding
from aibw_rag.core.sparse import CSRMatrix
from aibw_rag.core.stage import Lab, StageContext
from aibw_rag.stages import rerank


def chunk(cid: str, text: str = "본문") -> Chunk:
    return Chunk(cid, "d", "doc.md", 0, 0, len(text), text, ())


def chunk_map(*texts: tuple[str, str]) -> dict[str, Chunk]:
    return {cid: chunk(cid, text) for cid, text in texts}


def hits(*pairs: tuple[str, float]) -> list[Hit]:
    return [Hit(cid, rank, score, {"leg": "x"}) for rank, (cid, score) in enumerate(pairs, 1)]


ABC = chunk_map(("a", "x"), ("b", "y"), ("c", "z"))
# rel after min-max: a = 1.0, b = 9/10 = 0.9, c = 0.0
ABC_HITS = hits(("a", 10.0), ("b", 9.0), ("c", 0.0))


def embedding(rows: list[list[float]], ids: str = "abc", sparse: bool = False) -> Embedding:
    dense = np.asarray(rows, dtype=np.float32)
    vectors = CSRMatrix.from_dense(dense) if sparse else dense
    return Embedding(object(), vectors, tuple(ids))  # type: ignore[arg-type]


def config(**raw: Any) -> dict[str, Any]:
    return rerank.normalize_config(raw)


def ids(result: list[Hit]) -> list[str]:
    return [h.chunk_id for h in result]


def test_none_keeps_order_and_cuts() -> None:
    out = rerank.rerank("q", ABC_HITS, ABC, config(top_n=2), None)
    assert ids(out) == ["a", "b"]
    assert [(h.rank, h.score) for h in out] == [(1, 10.0), (2, 9.0)]
    assert out[1].detail == {
        "leg": "x",
        "prev_rank": 2,
        "prev_score": 9.0,
        "rerank": {"kind": "none"},
    }
    assert rerank.rerank("q", [], ABC, config(), None) == []


@pytest.mark.parametrize("sparse", [False, True])
def test_mmr_picks_the_diverse_candidate_second(sparse: bool) -> None:
    # a and b point the same way, c is orthogonal to both.
    emb = embedding([[1, 0], [2, 0], [0, 1]], sparse=sparse)
    # lambda = 0.5, first pick: a = 0.5*1.0 = 0.5, b = 0.45, c = 0      -> a
    # second pick:  b = 0.45 - 0.5*1 = -0.05, c = 0.0 - 0.5*0 = 0.0     -> c
    # third pick:   b = 0.45 - 0.5*max(1, 0) = -0.05
    out = rerank.rerank("q", ABC_HITS, ABC, config(kind="mmr", **{"lambda": 0.5}), emb)
    assert ids(out) == ["a", "c", "b"]
    assert [h.score for h in out] == pytest.approx([0.5, 0.0, -0.05])
    assert out[2].detail["rerank"] == {
        "kind": "mmr",
        "rel": pytest.approx(0.9),
        "max_sim": pytest.approx(1.0),
    }
    assert out[2].detail["prev_rank"] == 2 and out[2].detail["prev_score"] == 9.0


def test_mmr_lambda_one_keeps_relevance_order() -> None:
    emb = embedding([[1, 0], [1, 0], [0, 1]])
    out = rerank.rerank("q", ABC_HITS, ABC, config(kind="mmr", **{"lambda": 1.0}), emb)
    assert ids(out) == ["a", "b", "c"]
    assert [h.score for h in out] == pytest.approx([1.0, 0.9, 0.0])


@pytest.mark.parametrize("sparse", [False, True])
def test_mmr_zero_vector_has_no_similarity(sparse: bool) -> None:
    emb = embedding([[1, 0], [0, 0], [1, 0]], sparse=sparse)
    # second pick: b = 0.45 - 0 = 0.45 (zero vector), c = 0 - 0.5 = -0.5
    out = rerank.rerank("q", ABC_HITS, ABC, config(kind="mmr", **{"lambda": 0.5}), emb)
    assert ids(out) == ["a", "b", "c"]
    assert out[1].detail["rerank"]["max_sim"] == 0.0


def test_mmr_ties_follow_previous_rank() -> None:
    same = hits(("c", 2.0), ("a", 2.0), ("b", 2.0))  # all rel = 1.0
    emb = embedding([[1, 0, 0], [0, 1, 0], [0, 0, 1]])
    out = rerank.rerank("q", same, ABC, config(kind="mmr"), emb)
    assert ids(out) == ["c", "a", "b"]


def test_mmr_errors() -> None:
    with pytest.raises(ConfigError, match="needs chunk vectors"):
        rerank.rerank("q", ABC_HITS, ABC, config(kind="mmr"), None)
    with pytest.raises(DataError, match="no vector"):
        rerank.rerank("q", ABC_HITS, ABC, config(kind="mmr"), embedding([[1], [1]], "ab"))


@pytest.mark.parametrize("kind", ["none", "mmr", "lexical"])
def test_unknown_chunk_id(kind: str) -> None:
    with pytest.raises(DataError, match="'zz'"):
        rerank.rerank("q", hits(("zz", 1.0)), ABC, config(kind=kind), None)


@pytest.mark.parametrize(
    ("tokens", "wanted", "expected"),
    [
        ("x a b y", {"a", "b"}, 2),  # adjacent
        ("a x x b", {"a", "b"}, 4),  # spread
        ("a x x b a", {"a", "b"}, 2),  # a later, tighter window wins
        ("a a a b b", {"a", "b"}, 2),  # repeated tokens
        ("a x", {"a"}, 1),
        ("a x", {"a", "b"}, 0),  # missing
        ("", {"a"}, 0),
        ("a", set(), 0),
    ],
)
def test_min_window(tokens: str, wanted: set[str], expected: int) -> None:
    assert rerank.min_window(tokens.split(), wanted) == expected


ENGLISH = chunk_map(("far", "the vector search uses an index"), ("one", "vector database"))
ENGLISH_HITS = hits(("one", 2.0), ("far", 1.0))  # rel: one = 1.0, far = 0.0
QUESTION = "vector index search"


def test_lexical_english_values() -> None:
    out = rerank.rerank(QUESTION, ENGLISH_HITS, ENGLISH, config(kind="lexical", weight=0.8), None)
    assert ids(out) == ["far", "one"]
    # far: coverage 3/3, window "vector .. index" = 5 -> prox 0.6, lexical 1*(0.5+0.3) = 0.8
    assert out[0].detail["rerank"] == {
        "kind": "lexical",
        "coverage": 1.0,
        "proximity": pytest.approx(0.6),
        "lexical": pytest.approx(0.8),
        "rel": 0.0,
    }
    assert out[0].score == pytest.approx(0.8 * 0.8)
    # one: coverage 1/3, one match -> prox 0, lexical 1/6; final 0.2*1 + 0.8/6
    assert out[1].detail["rerank"]["proximity"] == 0.0
    assert out[1].score == pytest.approx(0.2 + 0.8 / 6)


def test_lexical_korean_values() -> None:
    # tokens of "검색 결과의 순위": 검 검색 | 결 결과 과의 | 순 순위 (7 tokens).
    # The question has 4 distinct tokens (검 검색 순 순위); the shortest window holding all of
    # them is the whole text: prox 4/7, lexical = 0.5 + 0.5 * 4/7 = 11/14.
    chunks = chunk_map(("spread", "검색 결과의 순위"), ("tight", "검색 순위"))
    cfg = config(kind="lexical", weight=1.0)
    out = rerank.rerank("검색 순위", hits(("spread", 5.0), ("tight", 1.0)), chunks, cfg, None)
    assert ids(out) == ["tight", "spread"]
    assert [h.score for h in out] == pytest.approx([1.0, 11 / 14])
    assert out[1].detail["rerank"]["proximity"] == pytest.approx(4 / 7)
    assert out[1].detail["prev_rank"] == 1


def test_lexical_without_proximity_is_coverage() -> None:
    cfg = config(kind="lexical", weight=1.0, proximity=False)
    out = rerank.rerank(QUESTION, ENGLISH_HITS, ENGLISH, cfg, None)
    assert [h.score for h in out] == pytest.approx([1.0, 1 / 3])


def test_lexical_weight_zero_keeps_order_and_cuts() -> None:
    cfg = config(kind="lexical", weight=0.0, top_n=1)
    out = rerank.rerank(QUESTION, ENGLISH_HITS, ENGLISH, cfg, None)
    assert ids(out) == ["one"]


def test_lexical_empty_question_and_ties() -> None:
    same = hits(("c", 1.0), ("a", 1.0))
    out = rerank.rerank("?!", same, ABC, config(kind="lexical"), None)
    assert ids(out) == ["c", "a"]
    assert out[0].detail["rerank"]["coverage"] == 0.0
    assert out[0].score == pytest.approx(0.5)


def test_normalize_config() -> None:
    assert config() == {"kind": "none", "top_n": 5}
    assert config(kind="mmr") == {"kind": "mmr", "top_n": 5, "lambda": 0.7, "leg": ""}
    lexical = config(kind="lexical", weight=1)
    assert lexical["weight"] == 1.0 and lexical["tokenizer"]["kind"] == "mixed"
    assert rerank.normalize_config(lexical) == lexical
    assert rerank.vector_leg(config()) is None
    assert rerank.vector_leg(lexical) is None
    assert rerank.vector_leg(config(kind="mmr")) == ""
    assert rerank.vector_leg(config(kind="mmr", leg="bm25")) == "bm25"


@pytest.mark.parametrize(
    "raw",
    [
        {"kind": "cross"},
        {"top_n": 0},
        {"top_n": 101},
        {"top_n": True},
        {"lambda": 0.5},
        {"kind": "mmr", "weight": 0.5},
        {"kind": "mmr", "lambda": 1.5},
        {"kind": "lexical", "leg": "bm25"},
        {"kind": "lexical", "proximity": 1},
        {"kind": "lexical", "tokenizer": {"nope": 1}},
    ],
)
def test_bad_settings(raw: dict[str, Any]) -> None:
    with pytest.raises(ConfigError):
        rerank.normalize_config(raw)


def test_run_mmr_without_embedding_input(tmp_path: Path) -> None:
    def retrieval(ctx: StageContext) -> None:
        (ctx.out_dir / "results.jsonl").write_text("", encoding="utf-8")

    def chunking(ctx: StageContext) -> None:
        (ctx.out_dir / "chunks.jsonl").write_text("", encoding="utf-8")

    lab = Lab(tmp_path)
    try:
        inputs = {
            "retrieval": lab.run_stage(
                stage="retrieve", version="t", config={}, fn=retrieval
            ).artifact,
            "chunks": lab.run_stage(stage="chunk", version="t", config={}, fn=chunking).artifact,
        }
        with pytest.raises(Exception, match="'embedding' input"):
            lab.run_stage(
                stage="rerank",
                version=rerank.VERSION,
                config=config(kind="mmr"),
                inputs=inputs,
                fn=rerank.run,
            )
    finally:
        lab.close()
