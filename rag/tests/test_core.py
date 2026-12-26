"""Core of the lab: digests, output store, run history, stage runner, tokenizer, sparse math,
experiment files and the evaluation-set loader."""

from __future__ import annotations

import json
from pathlib import Path
from time import perf_counter

import numpy as np
import pytest

from aibw_rag.core.artifacts import ArtifactStore
from aibw_rag.core.config import load_experiment
from aibw_rag.core.errors import ArtifactError, ConfigError, DataError, StageFailed
from aibw_rag.core.hashing import canonical_json, digest
from aibw_rag.core.models import (
    Answer,
    Chunk,
    Citation,
    Document,
    Hit,
    QueryResult,
    Section,
    load_eval_items,
    read_jsonl,
    write_jsonl,
)
from aibw_rag.core.registry import Registry
from aibw_rag.core.sparse import CSRMatrix, SparseVector
from aibw_rag.core.stage import Lab, StageContext
from aibw_rag.core.textutil import collapse_whitespace, split_sentences
from aibw_rag.core.tokenize import Tokenizer, normalize_tokenizer_config

# -- digests -------------------------------------------------------------------------------------


def test_digest_ignores_key_order_and_accepts_numpy_values() -> None:
    a = {"b": 1, "a": [1.5, np.float32(2.0), np.int64(3)]}
    b = {"a": [1.5, 2.0, 3], "b": 1}
    assert canonical_json(a) == canonical_json(b) == '{"a":[1.5,2.0,3],"b":1}'
    assert digest(a) == digest(b)
    assert digest({"a": 1}) != digest({"a": 2})


def test_digest_rejects_nan() -> None:
    with pytest.raises(ValueError):
        digest({"x": float("nan")})


# -- output store --------------------------------------------------------------------------------


def _commit(store: ArtifactStore, key: str, text: str = "hello", **kw: bool):
    tmp = store.begin("parse", key)
    (tmp / "out.txt").write_text(text, encoding="utf-8")
    return store.commit(tmp, "parse", key, {"stats": {"n": 1}}, **kw)


def test_store_commit_find_and_manifest(tmp_path: Path) -> None:
    store = ArtifactStore(tmp_path)
    key = "a" * 64
    assert store.find("parse", key) is None
    ref = _commit(store, key)
    found = store.find("parse", key)
    assert found is not None and found.path == ref.path
    manifest = ref.manifest()
    assert manifest["key"] == key and manifest["stats"] == {"n": 1}
    assert [f["name"] for f in manifest["files"]] == ["out.txt"]
    assert ref.file("out.txt").read_text(encoding="utf-8") == "hello"
    with pytest.raises(ArtifactError):
        ref.file("missing.txt")
    assert not any((tmp_path / ".tmp").iterdir())


def test_store_treats_incomplete_output_as_absent(tmp_path: Path) -> None:
    store = ArtifactStore(tmp_path)
    key = "b" * 64
    ref = _commit(store, key)
    (ref.path / "out.txt").unlink()
    assert store.find("parse", key) is None
    ref = _commit(store, key)  # the broken folder is replaced
    assert store.find("parse", key) is not None
    (ref.path / "out.txt").write_text("hello world", encoding="utf-8")  # size differs
    assert store.find("parse", key) is None


def test_store_verify_detects_same_size_corruption(tmp_path: Path) -> None:
    store = ArtifactStore(tmp_path)
    ref = _commit(store, "c" * 64, "hello")
    assert store.verify(ref) == []
    (ref.path / "out.txt").write_text("jello", encoding="utf-8")
    assert store.verify(ref) == ["out.txt has different content"]
    assert store.find("parse", "c" * 64) is None  # never offered for reuse


def test_store_existing_output_wins_unless_replaced(tmp_path: Path) -> None:
    store = ArtifactStore(tmp_path)
    key = "d" * 64
    _commit(store, key, "first")
    ref = _commit(store, key, "second")
    assert ref.file("out.txt").read_text(encoding="utf-8") == "first"
    ref = _commit(store, key, "third", replace=True)
    assert ref.file("out.txt").read_text(encoding="utf-8") == "third"


def test_store_rejects_empty_output(tmp_path: Path) -> None:
    store = ArtifactStore(tmp_path)
    tmp = store.begin("parse", "e" * 64)
    with pytest.raises(ArtifactError):
        store.commit(tmp, "parse", "e" * 64, {})


# -- stage runner --------------------------------------------------------------------------------


def _writer(text: str):
    def fn(ctx: StageContext) -> None:
        (ctx.out_dir / "out.txt").write_text(text, encoding="utf-8")
        ctx.stats["chars"] = np.int64(len(text))

    return fn


def test_stage_is_reused_until_settings_or_inputs_change(tmp_path: Path) -> None:
    lab = Lab(tmp_path / "var")
    first = lab.run_stage(stage="parse", version="1", config={"a": 1}, fn=_writer("x"))
    again = lab.run_stage(stage="parse", version="1", config={"a": 1}, fn=_writer("IGNORED"))
    assert (first.status, again.status) == ("succeeded", "reused")
    assert again.key == first.key and again.stats == {"chars": 1}
    assert again.artifact.file("out.txt").read_text(encoding="utf-8") == "x"

    other_setting = lab.run_stage(stage="parse", version="1", config={"a": 2}, fn=_writer("y"))
    other_version = lab.run_stage(stage="parse", version="2", config={"a": 1}, fn=_writer("z"))
    assert len({first.key, other_setting.key, other_version.key}) == 3

    down_1 = lab.run_stage(
        stage="chunk", version="1", config={}, inputs={"documents": first.artifact}, fn=_writer("c")
    )
    down_2 = lab.run_stage(
        stage="chunk",
        version="1",
        config={},
        inputs={"documents": other_setting.artifact},
        fn=_writer("c"),
    )
    assert down_1.key != down_2.key  # a different input is a different output
    lab.close()


def test_failed_stage_leaves_no_output_and_keeps_the_error(tmp_path: Path) -> None:
    lab = Lab(tmp_path / "var")
    parsed = lab.run_stage(stage="parse", version="1", config={}, fn=_writer("x"))

    def broken(ctx: StageContext) -> None:
        (ctx.out_dir / "partial.txt").write_text("half", encoding="utf-8")
        raise DataError("quote not found")

    with pytest.raises(StageFailed) as caught:
        lab.run_stage(
            stage="chunk",
            version="1",
            config={},
            inputs={"documents": parsed.artifact},
            fn=broken,
            label="demo",
        )
    assert isinstance(caught.value.cause, DataError)
    row = lab.registry.get_run(caught.value.run_id)
    assert row is not None
    assert row["status"] == "failed" and row["label"] == "demo"
    assert row["error_type"] == "DataError" and row["error_message"] == "quote not found"
    assert "quote not found" in row["traceback"] and row["artifact_dir"] is None
    assert lab.find("chunk", "1", {}, {"documents": parsed.artifact}) is None
    assert not any((tmp_path / "var" / "artifacts" / ".tmp").iterdir())

    # The earlier output is still valid and the repaired stage now succeeds.
    assert lab.run_stage(stage="parse", version="1", config={}, fn=_writer("x")).status == "reused"
    fixed = lab.run_stage(
        stage="chunk",
        version="1",
        config={},
        inputs={"documents": parsed.artifact},
        fn=_writer("ok"),
    )
    assert fixed.status == "succeeded"
    statuses = [r["status"] for r in lab.registry.list_runs(stage="chunk")]
    assert statuses == ["succeeded", "failed"]
    lab.close()


def test_force_recomputes_and_damaged_output_is_rebuilt(tmp_path: Path) -> None:
    lab = Lab(tmp_path / "var")
    first = lab.run_stage(stage="parse", version="1", config={}, fn=_writer("old"))
    forced = lab.run_stage(stage="parse", version="1", config={}, fn=_writer("new"), force=True)
    assert forced.status == "succeeded" and forced.key == first.key
    assert forced.artifact.file("out.txt").read_text(encoding="utf-8") == "new"

    (forced.artifact.path / "out.txt").unlink()
    rebuilt = lab.run_stage(stage="parse", version="1", config={}, fn=_writer("again"))
    assert rebuilt.status == "succeeded"
    assert rebuilt.artifact.file("out.txt").read_text(encoding="utf-8") == "again"
    lab.close()


def test_interrupted_stage_is_recorded_and_not_reused(tmp_path: Path) -> None:
    lab = Lab(tmp_path / "var")

    def interrupted(ctx: StageContext) -> None:
        (ctx.out_dir / "out.txt").write_text("half", encoding="utf-8")
        raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        lab.run_stage(stage="parse", version="1", config={}, fn=interrupted)
    assert [r["status"] for r in lab.registry.list_runs()] == ["interrupted"]
    assert lab.run_stage(stage="parse", version="1", config={}, fn=_writer("x")).status == (
        "succeeded"
    )
    lab.close()


# -- run history ---------------------------------------------------------------------------------


def test_registry_experiment_versions_metrics_and_questions(tmp_path: Path) -> None:
    reg = Registry(tmp_path / "lab.sqlite3")
    v1 = reg.upsert_experiment("bm25", {"k1": 1.2}, "hash-1")
    assert reg.upsert_experiment("bm25", {"k1": 1.2}, "hash-1") == v1
    v2 = reg.upsert_experiment("bm25", {"k1": 2.0}, "hash-2")
    assert v2 != v1
    assert reg.latest_metrics("bm25") is None

    old = reg.record_reused(
        experiment_id=v1, stage="evaluate", label="", key="k1", config={}, inputs={},
        artifact_dir="artifacts/evaluate/k1", stats={}, code_version="t",
    )  # fmt: skip
    reg.record_metrics(old, v1, [("retrieve", "mrr", 0.5)])
    new = reg.start_run(
        experiment_id=v2, stage="evaluate", label="", key="k2", config={}, inputs={},
        code_version="t",
    )  # fmt: skip
    reg.finish_run(new, status="succeeded", artifact_dir="artifacts/evaluate/k2", duration_ms=3.0)
    reg.record_metrics(new, v2, [("retrieve", "mrr", 0.75), ("answer", "groundedness", 1.0)])
    latest = reg.latest_metrics("bm25")
    assert latest is not None and latest["run_id"] == new and latest["config_hash"] == "hash-2"
    assert latest["metrics"] == {"retrieve": {"mrr": 0.75}, "answer": {"groundedness": 1.0}}

    listed = reg.list_experiments()
    assert [(e["name"], e["versions"], e["last_status"]) for e in listed] == [
        ("bm25", 2, "succeeded")
    ]
    assert [r["id"] for r in reg.list_runs(experiment="bm25")] == [new, old]
    assert reg.list_runs(status="failed") == []

    qid = reg.log_query(v2, "BM25란?", {"answer": None})
    assert reg.list_queries()[0] == {
        "id": qid,
        "experiment": "bm25",
        "query": "BM25란?",
        "created_at": reg.list_queries()[0]["created_at"],
        "trace": {"answer": None},
    }
    reg.close()


def test_registry_marks_a_dead_running_row_interrupted(tmp_path: Path) -> None:
    reg = Registry(tmp_path / "lab.sqlite3")
    kw = dict(experiment_id=None, stage="embed", label="", config={}, inputs={}, code_version="t")
    dead = reg.start_run(key="same", **kw)
    other = reg.start_run(key="other", **kw)
    alive = reg.start_run(key="same", **kw)
    status = {r["id"]: r["status"] for r in reg.list_runs()}
    assert status == {dead: "interrupted", other: "running", alive: "running"}
    reg.close()


# -- tokenizer -----------------------------------------------------------------------------------


def test_mixed_tokenizer_bigrams_hangul_and_keeps_latin_words() -> None:
    tokens = Tokenizer().tokenize("BM25는 문서 길이를 정규화한다. TF-IDF v1.2")
    # Each Hangul run gives its first syllable, then its bigrams; Latin words stay whole.
    assert tokens == [
        "bm25", "는",
        "문", "문서",
        "길", "길이", "이를",
        "정", "정규", "규화", "화한", "한다",
        "tf", "idf", "v1", "2",
    ]  # fmt: skip
    plain = Tokenizer({"lead_syllable": False}).tokenize("BM25는 문서 길이를")
    assert plain == ["bm25", "는", "문서", "길이", "이를"]
    both = Tokenizer({"ngram_min": 1}).tokenize("길이를")
    assert both == ["길", "이", "를", "길이", "이를"]


def test_one_syllable_words_are_findable() -> None:
    # With bigrams only, the question "값" (token 값) shared nothing with "값을" (token 값을).
    question, text = Tokenizer().tokenize("값"), Tokenizer().tokenize("값을 계산한다")
    assert question == ["값"] and text == ["값", "값을", "계", "계산", "산한", "한다"]
    bigrams_only = Tokenizer({"lead_syllable": False})
    assert not set(bigrams_only.tokenize("값")) & set(bigrams_only.tokenize("값을 계산한다"))


def test_middle_dots_separate_words() -> None:
    for dot in ("\u318d", "\u00b7", "\u30fb"):
        assert Tokenizer({"lead_syllable": False}).tokenize(f"검색{dot}색인") == ["검색", "색인"]


def test_stopwords_remove_whole_words_and_equal_ngrams() -> None:
    tokens = Tokenizer({"stopwords": ["그리고", "은", "The"]}).tokenize(
        "검색 그리고 색인은 the end"
    )
    # 그리고 and "the" go as whole words; the bigram 인은 stays (see module doc).
    assert tokens == ["검", "검색", "색", "색인", "인은", "end"]
    # A one-syllable stopword removes that syllable where it stands alone or leads a run.
    assert Tokenizer({"stopwords": ["이"]}).tokenize("이 값이 이것") == ["값", "값이", "이것"]


def test_tokenizer_settings_with_the_same_effect_are_the_same_settings() -> None:
    assert normalize_tokenizer_config({"stopwords": ["The", "the", "ＴＨＥ"]}) == (
        normalize_tokenizer_config({"stopwords": ["the"]})
    )
    assert normalize_tokenizer_config({"kind": "word", "ngram_max": 5}) == (
        normalize_tokenizer_config({"kind": "word"})
    )
    assert normalize_tokenizer_config({"ngram_min": 1, "lead_syllable": False}) == (
        normalize_tokenizer_config({"ngram_min": 1})
    )
    assert normalize_tokenizer_config({"kind": "word", "lead_syllable": False}) == (
        normalize_tokenizer_config({"kind": "word"})
    )
    assert normalize_tokenizer_config({"lead_syllable": False}) != normalize_tokenizer_config({})
    kept = normalize_tokenizer_config({"stopwords": ["The"], "lowercase": False})
    assert kept["stopwords"] == ["The"]


def test_particles_no_longer_block_a_match() -> None:
    tok = Tokenizer()
    assert "검색" in tok.tokenize("검색은") and "검색" in tok.tokenize("검색을 한다")
    word = Tokenizer({"kind": "word"})
    assert word.tokenize("검색은 빠르다") == ["검색은", "빠르다"]


def test_tokenizer_normalizes_width_and_applies_stopwords() -> None:
    assert Tokenizer().tokenize("ＢＭ２５") == ["bm25"]
    assert Tokenizer({"lowercase": False}).tokenize("BM25 Okapi") == ["BM25", "Okapi"]
    assert Tokenizer({"stopwords": ["THE", "는"]}).tokenize("the BM25는") == ["bm25"]
    grams = Tokenizer(
        {"kind": "char_ngram", "ngram_min": 2, "ngram_max": 3, "lead_syllable": False}
    ).tokenize("rag 청킹")
    assert grams == ["ra", "ag", "rag", "청킹"]


@pytest.mark.parametrize(
    "raw",
    [
        {"kind": "morph"},
        {"ngram_min": 0},
        {"ngram_min": 3, "ngram_max": 2},
        {"ngram_max": True},
        {"stopwords": "the"},
        {"typo": 1},
    ],
)
def test_tokenizer_settings_are_validated(raw: dict) -> None:
    with pytest.raises(ConfigError):
        normalize_tokenizer_config(raw)


def test_tokenizer_settings_are_canonical() -> None:
    assert normalize_tokenizer_config(None) == normalize_tokenizer_config({"kind": "mixed"})
    assert normalize_tokenizer_config({"stopwords": ["b", "a", "b"]})["stopwords"] == ["a", "b"]


# -- sparse math ---------------------------------------------------------------------------------


def _random_sparse(rows: int = 7, cols: int = 9, seed: int = 0) -> np.ndarray:
    rng = np.random.default_rng(seed)
    dense = (rng.random((rows, cols)) * (rng.random((rows, cols)) < 0.35)).astype(np.float32)
    dense[3] = 0  # an empty row must not break anything
    return dense


def test_csr_matches_dense_reference() -> None:
    dense = _random_sparse()
    a = CSRMatrix.from_dense(dense)
    rng = np.random.default_rng(1)
    x, y = rng.random((9, 4)), rng.random((7, 4))
    assert a.nnz == int(np.count_nonzero(dense))
    np.testing.assert_allclose(a.to_dense(), dense)
    np.testing.assert_allclose(a.dot_dense(x), dense @ x, atol=1e-6)
    np.testing.assert_allclose(a.dot_dense(x[:, 0]), dense @ x[:, 0], atol=1e-6)
    np.testing.assert_allclose(a.rdot_dense(y), dense.T @ y, atol=1e-6)
    np.testing.assert_allclose(a.row_norms(), np.linalg.norm(dense, axis=1), atol=1e-6)
    np.testing.assert_allclose(a.row(2).to_dense(), dense[2])
    np.testing.assert_allclose(a.take_rows([5, 0]).to_dense(), dense[[5, 0]])

    unit = a.normalized_rows().to_dense()
    norms = np.linalg.norm(unit, axis=1)
    assert norms[3] == 0
    np.testing.assert_allclose(norms[norms > 0], 1.0, atol=1e-6)


def test_inverted_index_scores_equal_row_scan() -> None:
    dense = _random_sparse(seed=3)
    a = CSRMatrix.from_dense(dense)
    q = SparseVector.from_pairs({1: 0.5, 4: 2.0, 8: 1.0, 2: 0.0}, 9)
    assert q.indices.tolist() == [1, 4, 8]  # sorted, explicit zero dropped
    expected = dense @ q.to_dense()
    np.testing.assert_allclose(a.to_csc().dot_sparse(q), expected, atol=1e-6)
    np.testing.assert_allclose(a.dot_sparse(q), expected, atol=1e-6)
    rows, values = a.to_csc().column(4)
    assert rows.tolist() == np.nonzero(dense[:, 4])[0].tolist()
    np.testing.assert_allclose(values, dense[rows, 4])


def test_from_coo_sums_duplicates_and_drops_zeros() -> None:
    a = CSRMatrix.from_coo(
        np.array([0, 0, 2, 2, 1]),
        np.array([1, 1, 0, 3, 2]),
        np.array([1.0, 2.0, 4.0, 0.0, -1.0]),
        (3, 4),
    )
    np.testing.assert_allclose(a.to_dense(), [[0, 3, 0, 0], [0, 0, -1, 0], [4, 0, 0, 0]])
    assert a.nnz == 3
    with pytest.raises(ValueError):
        CSRMatrix.from_coo(np.array([3]), np.array([0]), np.array([1.0]), (3, 4))


def test_from_coo_is_the_same_for_triples_in_order() -> None:
    dense = _random_sparse(seed=11)
    rows, cols = np.nonzero(dense)
    values = dense[rows, cols].astype(np.float64)
    values[[0, 7]] = 0.0  # these are dropped
    mixed = np.random.default_rng(0).permutation(rows.size)
    in_order = CSRMatrix.from_coo(rows, cols, values, dense.shape)
    shuffled = CSRMatrix.from_coo(rows[mixed], cols[mixed], values[mixed], dense.shape)
    assert in_order.nnz == rows.size - 2
    for a, b in [
        (in_order.data, shuffled.data),
        (in_order.indices, shuffled.indices),
        (in_order.indptr, shuffled.indptr),
    ]:
        np.testing.assert_array_equal(a, b)


def test_sparse_vector_dot_and_file_round_trip(tmp_path: Path) -> None:
    a = SparseVector.from_pairs({0: 1.0, 3: 2.0}, 5)
    b = SparseVector.from_pairs({3: 4.0, 4: 1.0}, 5)
    assert a.dot(b) == pytest.approx(8.0)
    assert a.norm() == pytest.approx(5**0.5)
    with pytest.raises(ValueError):
        a.dot(SparseVector.from_pairs({0: 1.0}, 6))

    m = CSRMatrix.from_dense(_random_sparse(seed=5))
    m.save(tmp_path, "vectors")
    np.testing.assert_array_equal(CSRMatrix.load(tmp_path, "vectors").to_dense(), m.to_dense())
    csc = m.to_csc()
    csc.save(tmp_path, "postings")
    q = SparseVector.from_pairs({2: 1.0, 7: 3.0}, 9)
    loaded = type(csc).load(tmp_path, "postings")
    np.testing.assert_array_equal(loaded.dot_sparse(q), csc.dot_sparse(q))


# -- text helpers --------------------------------------------------------------------------------


def test_split_sentences() -> None:
    text = "1. 첫 항목이다. 둘째 문장! 값은 1.5 이다.\n\n## 제목\n- 항목 a) 끝\n   \n마지막?  "
    spans = split_sentences(text)
    assert [text[a:b] for a, b in spans] == [
        "1. 첫 항목이다.",
        "둘째 문장!",
        "값은 1.5 이다.",
        "## 제목",
        "- 항목 a) 끝",
        "마지막?",
    ]
    assert all(a < b and not text[a].isspace() and not text[b - 1].isspace() for a, b in spans)
    assert all(spans[i][1] <= spans[i + 1][0] for i in range(len(spans) - 1))
    assert split_sentences("  \n\n ") == []
    # A table of contents has long rows of dots. Without a space behind them this took a minute.
    dots = "가" + "." * 100_000 + "나"
    began = perf_counter()
    assert split_sentences(dots) == [(0, len(dots))]
    assert perf_counter() - began < 5


def test_collapse_whitespace_maps_back_to_original_offsets() -> None:
    text = "  문서\n길이를   정규화\t한다  "
    collapsed, offsets = collapse_whitespace(text)
    assert collapsed == "문서 길이를 정규화 한다"
    assert len(offsets) == len(collapsed)
    at = collapsed.index("정규화")
    assert text[offsets[at] : offsets[at + 2] + 1] == "정규화"


# -- experiment files ----------------------------------------------------------------------------


def _experiment(tmp_path: Path, body: str, name: str = "demo") -> Path:
    (tmp_path / "corpus").mkdir(exist_ok=True)
    (tmp_path / "qa.jsonl").write_text(
        '{"id": "q1", "query": "질문", "evidence": [{"source_path": "a.md", "quote": "근거"}]}\n',
        encoding="utf-8",
    )
    path = tmp_path / f"{name}.toml"
    path.write_text(body, encoding="utf-8")
    return path


_VALID = """
name = "demo"
[corpus]
dir = "corpus"
[eval]
path = "qa.jsonl"
[chunk]
strategy = "fixed"
[[retriever]]
name = "bm25"
[retriever.embed]
kind = "bm25"
[[retriever]]
name = "lsa"
weight = 2
[retriever.embed]
kind = "lsa"
"""


def test_load_experiment(tmp_path: Path) -> None:
    cfg = load_experiment(_experiment(tmp_path, _VALID))
    assert cfg.name == "demo" and cfg.corpus_dir == (tmp_path / "corpus").resolve()
    assert cfg.eval_path == (tmp_path / "qa.jsonl").resolve()
    assert cfg.include == ("**/*",) and cfg.chunk == {"strategy": "fixed"}
    assert [(r.name, r.weight, r.embed) for r in cfg.retrievers] == [
        ("bm25", 1.0, {"kind": "bm25"}),
        ("lsa", 2.0, {"kind": "lsa"}),
    ]
    assert cfg.rerank == {} and cfg.generate == {}


@pytest.mark.parametrize(
    ("change", "message"),
    [
        (('name = "demo"', 'name = "other"'), "file is named"),
        (('name = "demo"', 'name = "Bad Name"'), "lower-case"),
        (('dir = "corpus"', 'dir = "nowhere"'), "corpus folder not found"),
        (('path = "qa.jsonl"', 'path = "none.jsonl"'), "evaluation file not found"),
        (('name = "lsa"', 'name = "bm25"'), "duplicate retriever"),
        (("weight = 2", "weight = 0"), "greater than 0"),
        (("[chunk]", "[chunks]"), "unknown setting"),
        (('[retriever.embed]\nkind = "lsa"', "[retriever.embedding]\nx = 1"), "unknown setting"),
    ],
)
def test_load_experiment_rejects_bad_files(
    tmp_path: Path, change: tuple[str, str], message: str
) -> None:
    body = _VALID.replace(*change)
    assert body != _VALID
    with pytest.raises(ConfigError, match=message):
        load_experiment(_experiment(tmp_path, body))


def test_load_experiment_requires_a_retriever_and_valid_toml(tmp_path: Path) -> None:
    with pytest.raises(ConfigError, match="at least one"):
        load_experiment(_experiment(tmp_path, 'name = "demo"\n[corpus]\ndir = "corpus"\n'))
    with pytest.raises(ConfigError, match="not valid TOML"):
        load_experiment(_experiment(tmp_path, "name = "))
    with pytest.raises(ConfigError, match="not found"):
        load_experiment(tmp_path / "absent.toml")


# -- records and the evaluation set --------------------------------------------------------------


def test_records_round_trip_through_jsonl(tmp_path: Path) -> None:
    doc = Document(
        "d1", "a.md", "markdown", "제목", "제목\n본문", (Section(("제목",), 1, 0, 5),), "s"
    )
    chunk = Chunk("d1:0", "d1", "a.md", 0, 0, 5, "제목\n본문", ("제목",))
    result = QueryResult(
        "q1", "질문", (Hit("d1:0", 1, 0.5, {"legs": {"bm25": {"rank": 1}}}),), {"total": 1.0}
    )
    answer = Answer(
        "q1", "질문", "본문 [1]", False, (Citation(1, "d1:0"),), ("d1:0",), "prompt",
        {"kind": "extractive", "model": None}, {"generate": 0.1},
    )  # fmt: skip
    path = tmp_path / "rows.jsonl"
    assert (
        write_jsonl(path, [doc.to_dict(), chunk.to_dict(), result.to_dict(), answer.to_dict()]) == 4
    )
    rows = list(read_jsonl(path))
    assert Document.from_dict(rows[0]) == doc
    assert Chunk.from_dict(rows[1]) == chunk
    assert QueryResult.from_dict(rows[2]) == result
    assert Answer.from_dict(rows[3]) == answer
    assert "제목" in path.read_text(encoding="utf-8")  # stored readable, not \\u escapes


def _qa(tmp_path: Path, *rows: dict) -> Path:
    path = tmp_path / "qa.jsonl"
    path.write_text(
        "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8"
    )
    return path


_EV = {"source_path": "a.md", "quote": "근거"}
_GOOD = {"id": "q1", "query": "질문", "evidence": [_EV]}


def test_load_eval_items(tmp_path: Path) -> None:
    items = load_eval_items(
        _qa(
            tmp_path,
            {**_GOOD, "answer": "답"},
            {"id": "q2", "query": "없는 내용", "evidence": [], "answerable": False},
        )
    )
    assert [(i.id, i.answerable, len(i.evidence), i.answer) for i in items] == [
        ("q1", True, 1, "답"),
        ("q2", False, 0, None),
    ]


@pytest.mark.parametrize(
    ("rows", "message"),
    [
        ([_GOOD, _GOOD], "duplicate id"),
        ([{**_GOOD, "query": " "}], "'query'"),
        ([{**_GOOD, "evidence": []}], "at least one evidence"),
        ([{**_GOOD, "evidence": [{"source_path": "a.md"}]}], "'q1'.*each evidence"),
        ([{**_GOOD, "evidence": [{**_EV, "group": ""}]}], "'q1'.*'group'"),
        ([{**_GOOD, "evidence": [{**_EV, "group": 1}]}], "'q1'.*'group'"),
        ([{**_GOOD, "evidence": [{**_EV, "group": None}]}], "'q1'.*'group'"),
        ([{**_GOOD, "evidence": [{**_EV, "grup": "g"}]}], "'q1'.*each evidence"),
        ([{**_GOOD, "evidence": [_EV, _EV]}], "'q1'.*duplicate evidence"),
        ([{**_GOOD, "evidence": [_EV, {**_EV, "group": "g"}]}], "'q1'.*duplicate evidence"),
        ([{**_GOOD, "answerable": False}], "must not have evidence"),
        ([{**_GOOD, "answerable": "no"}], "true or false"),
        ([{**_GOOD, "answr": "typo"}], "unknown field"),
        ([{**_GOOD, "answer": ""}], "'answer'"),
        ([], "empty"),
    ],
)
def test_load_eval_items_rejects_what_would_distort_scores(
    tmp_path: Path, rows: list[dict], message: str
) -> None:
    with pytest.raises(DataError, match=message):
        load_eval_items(_qa(tmp_path, *rows))


def test_load_eval_items_keeps_the_group(tmp_path: Path) -> None:
    grouped = {**_EV, "quote": "다른 근거", "group": "g1"}
    (item,) = load_eval_items(_qa(tmp_path, {**_GOOD, "evidence": [_EV, grouped]}))
    assert [e.group for e in item.evidence] == [None, "g1"]
    # no "group" key without a group, so the digest of existing data does not change
    assert [e.to_dict() for e in item.evidence] == [_EV, grouped]


def test_load_eval_items_reports_broken_json_with_its_line(tmp_path: Path) -> None:
    path = tmp_path / "qa.jsonl"
    path.write_text(json.dumps(_GOOD) + "\n{broken\n", encoding="utf-8")
    with pytest.raises(DataError, match="line 2"):
        load_eval_items(path)


# -- independence from the blog service (B-R01) --------------------------------------------------


def test_package_imports_nothing_from_the_blog_service() -> None:
    package = Path(__file__).resolve().parent.parent / "aibw_rag"
    files = sorted(package.rglob("*.py"))
    assert len(files) > 15
    for path in files:
        for line in path.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if not stripped.startswith(("import ", "from ")):
                continue
            module = stripped.split()[1]
            root = module.split(".")[0]
            assert root not in {
                "django",
                "rest_framework",
                "apps",
                "backend",
                "config",
                "shared",
            }, f"{path.name}: {stripped}"


def test_an_evaluation_file_that_is_not_utf8_is_a_data_problem(tmp_path: Path) -> None:
    path = tmp_path / "qa.jsonl"
    row = {"id": "q1", "query": "질문?", "evidence": [{"source_path": "a.md", "quote": "가"}]}
    path.write_bytes(json.dumps(row, ensure_ascii=False).encode("cp949"))
    with pytest.raises(DataError, match="not UTF-8"):
        load_eval_items(path)
