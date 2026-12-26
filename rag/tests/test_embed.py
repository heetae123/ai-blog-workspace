import json
import random
import tracemalloc
import zlib
from collections import Counter
from math import log, sqrt

import numpy as np
import pytest

from aibw_rag.adapters.ollama import OllamaClient
from aibw_rag.core.errors import ConfigError, DataError, StageFailed
from aibw_rag.core.models import CHUNKS_FILE, Chunk, write_jsonl
from aibw_rag.core.protocols import Embedder
from aibw_rag.core.sparse import CSRMatrix, SparseVector
from aibw_rag.core.stage import Lab
from aibw_rag.stages import embed
from aibw_rag.stages.embed import (
    build_embedder,
    embed_text,
    load_chunk_ids,
    load_embedder,
    load_embedding,
    normalize_config,
    randomized_svd,
)

WORD = {"kind": "word"}
DOCS = ["apple banana", "apple apple cherry", "banana"]  # columns: apple, banana, cherry

TOPICS = [
    "engine car wheel",
    "automobile engine wheel",
    "car engine road",
    "automobile road wheel",
    "recipe salt oven",
    "chef salt recipe",
    "oven bread chef",
    "bread recipe salt",
]


class FakeClient:
    """Stands in for the Ollama server: vector = [length of text, 1]."""

    def __init__(self):
        self.batches = []

    def embed(self, model, inputs):
        self.batches.append((model, list(inputs)))
        return [[float(len(t)), 1.0] for t in inputs]


class ShortClient:
    def embed(self, model, inputs):
        return [[1.0, 2.0] for _ in inputs[1:]]


def make(kind, client=None, **settings):
    return build_embedder({"kind": kind, "tokenizer": WORD, **settings}, client=client)


def dense(x):
    if isinstance(x, CSRMatrix | SparseVector):
        return x.to_dense()
    return x


# -- settings --------------------------------------------------------------------------------------


def test_defaults_are_filled_and_types_fixed():
    cfg = normalize_config({})
    assert cfg["kind"] == "bm25" and cfg["include_heading"] is True
    assert (cfg["k1"], cfg["b"], cfg["min_df"], cfg["max_df_ratio"]) == (1.2, 0.75, 1, 1.0)
    assert cfg["tokenizer"]["kind"] == "mixed"
    assert "dim" not in cfg and "sublinear_tf" not in cfg
    assert normalize_config({"k1": 2})["k1"] == 2.0
    assert isinstance(normalize_config({"k1": 2})["k1"], float)
    lsa = normalize_config({"kind": "lsa"})
    assert (lsa["dim"], lsa["oversample"], lsa["power_iters"], lsa["seed"]) == (128, 10, 2, 0)
    assert normalize_config({"kind": "hashing"})["dim"] == 2048
    ollama = normalize_config({"kind": "ollama", "model": "m", "base_url": "http://host:1/"})
    assert ollama["base_url"] == "http://host:1" and ollama["batch_size"] == 16


@pytest.mark.parametrize("kind", embed.KINDS)
def test_normalize_is_idempotent(kind):
    raw = {"kind": kind, **({"model": "m"} if kind == "ollama" else {})}
    cfg = normalize_config(raw)
    assert normalize_config(cfg) == cfg


@pytest.mark.parametrize(
    "raw",
    [
        {"kind": "word2vec"},
        {"kind": "tfidf", "k1": 1.0},
        {"kind": "bm25", "dim": 16},
        {"k1": -0.1},
        {"b": 1.5},
        {"min_df": 0},
        {"min_df": 1.5},
        {"max_df_ratio": 0},
        {"max_df_ratio": 1.1},
        {"kind": "tfidf", "max_features": -1},
        {"kind": "tfidf", "sublinear_tf": 1},
        {"kind": "lsa", "dim": 1},
        {"kind": "lsa", "seed": -1},
        {"kind": "hashing", "dim": 7},
        {"kind": "ollama"},
        {"kind": "ollama", "model": "  "},
        {"kind": "ollama", "model": "m", "batch_size": 257},
        {"kind": "ollama", "model": "m", "timeout_s": 0},
        {"kind": "ollama", "model": "m", "base_url": "ftp://x"},
        {"tokenizer": "word"},
        {"tokenizer": {"kind": "nope"}},
        {"include_heading": "yes"},
    ],
)
def test_bad_settings(raw):
    with pytest.raises(ConfigError):
        normalize_config(raw)


def test_embed_text():
    chunk = Chunk("d:0", "d", "d.md", 0, 0, 4, "body", ("A", "B"))
    assert embed_text(chunk, True) == "A > B\nbody"
    assert embed_text(chunk, False) == "body"
    assert embed_text(Chunk("d:0", "d", "d.md", 0, 0, 4, "body", ()), True) == "body"


# -- tfidf -----------------------------------------------------------------------------------------


def test_tfidf_hand_computed():
    e = make("tfidf")
    m = e.fit(DOCS)
    assert e.terms == ["apple", "banana", "cherry"]
    assert (e.kind, e.metric, e.is_sparse, e.dim) == ("tfidf", "cosine", True, 3)
    assert isinstance(e, Embedder)
    # N=3; df: apple 2, banana 2, cherry 1
    common, rare = log(4 / 3) + 1, log(4 / 2) + 1
    np.testing.assert_allclose(e.idf, [common, common, rare])
    # d1: apple tf = 1 + ln 2, cherry tf = 1
    apple, cherry = (1 + log(2)) * common, rare
    n1 = sqrt(apple**2 + cherry**2)
    expected = [
        [1 / sqrt(2), 1 / sqrt(2), 0],
        [apple / n1, 0, cherry / n1],
        [0, 1, 0],
    ]
    np.testing.assert_allclose(m.to_dense(), expected, atol=1e-6)


def test_tfidf_raw_counts():
    e = make("tfidf", sublinear_tf=False)
    m = e.fit(DOCS)
    apple, cherry = 2 * (log(4 / 3) + 1), log(2) + 1
    np.testing.assert_allclose(m.to_dense()[1, 0], apple / sqrt(apple**2 + cherry**2), atol=1e-6)


def test_tfidf_query_ranking_and_unknown_terms():
    e = make("tfidf")
    m = e.fit(DOCS)
    scores = m.dot_sparse(e.embed_query("apple banana durian"))
    assert scores[0] == pytest.approx(1.0, abs=1e-6)  # same direction as d0
    assert scores[0] > scores[2] > scores[1] > 0
    unknown = e.embed_query("durian")
    assert unknown.indices.size == 0 and unknown.dim == 3
    assert e.embed_documents(["durian"]).nnz == 0


# -- vocabulary ------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "settings, terms",
    [
        ({}, ["a", "b", "c", "d"]),
        ({"min_df": 2}, ["a", "b"]),
        ({"max_df_ratio": 0.9}, ["b", "c", "d"]),
        ({"max_features": 1}, ["a"]),
        ({"max_features": 3}, ["a", "b", "c"]),  # c and d tie on df; term order decides
    ],
)
def test_vocabulary_pruning(settings, terms):
    e = make("tfidf", **settings)
    e.fit(["d a", "b a", "c b a"])
    assert e.terms == terms


@pytest.mark.parametrize("kind", ["tfidf", "bm25", "lsa"])
def test_empty_vocabulary_and_unfitted(kind):
    with pytest.raises(DataError, match="vocabulary is empty"):
        make(kind).fit(["!!!", "  "])
    with pytest.raises(DataError, match="vocabulary is empty"):
        make(kind, min_df=3).fit(["a", "b"])
    with pytest.raises(DataError, match="not been fitted"):
        make(kind).embed_query("a")


@pytest.mark.parametrize("kind", ["tfidf", "bm25", "lsa", "hashing"])
def test_fit_without_texts(kind):
    with pytest.raises(DataError, match="no texts"):
        make(kind).fit([])


# -- bm25 ------------------------------------------------------------------------------------------


def textbook_bm25(query, docs, k1=1.2, b=0.75):
    tokens = [d.split() for d in docs]
    n, avg = len(tokens), sum(map(len, tokens)) / len(tokens)
    scores = []
    for d in tokens:
        tf = Counter(d)
        score = 0.0
        for q in query.split():
            df = sum(q in other for other in tokens)
            if tf[q]:
                idf = log(1 + (n - df + 0.5) / (df + 0.5))
                score += idf * tf[q] * (k1 + 1) / (tf[q] + k1 * (1 - b + b * len(d) / avg))
        scores.append(score)
    return scores


def test_bm25_hand_computed_cell():
    e = make("bm25")
    m = e.fit(DOCS)
    assert (e.metric, e.is_sparse, e.dim, e.avg_len) == ("dot", True, 3, 2.0)
    # "apple" in d1: N=3, df=2 -> idf = ln(1 + 1.5/2.5) = ln 1.6 = 0.470004
    # tf=2, len=3, avg=2 -> denominator = 2 + 1.2 * (0.25 + 0.75 * 1.5) = 3.65
    # w = 0.470004 * 2 * 2.2 / 3.65 = 0.566580
    assert m.to_dense()[1, 0] == pytest.approx(0.566580, abs=1e-6)


def test_bm25_dot_product_equals_textbook_sum():
    e = make("bm25")
    m = e.fit(DOCS)
    query = "apple apple cherry banana durian"  # repeated query terms count twice
    np.testing.assert_allclose(
        m.dot_sparse(e.embed_query(query)), textbook_bm25(query, DOCS), rtol=1e-6
    )
    q = e.embed_query(query)
    assert q.to_dense().tolist() == [2.0, 1.0, 1.0]


def test_bm25_term_frequency_saturates():
    e = make("bm25")
    w = e.fit(["x p p p", "x x p p", "x x x p", "x x x x", "q q q q"]).to_dense()
    column = e.terms.index("x")
    gains = np.diff(w[:4, column])
    assert np.all(gains > 0) and np.all(np.diff(gains) < 0)
    assert w[3, column] < e.idf[column] * 2.2  # bounded by idf * (k1 + 1)


@pytest.mark.parametrize("b, shorter_wins", [(0.75, True), (0.0, False)])
def test_bm25_length_normalization(b, shorter_wins):
    e = make("bm25", b=b)
    m = e.fit(["cat dog", "cat dog dog dog dog"])
    short, long = m.to_dense()[:, e.terms.index("cat")]
    assert short > long if shorter_wins else short == long


def test_bm25_k1_zero_is_binary():
    e = make("bm25", k1=0)
    m = e.fit(DOCS)
    assert m.to_dense()[1, 0] == pytest.approx(log(1.6), abs=1e-6)


def test_bm25_needs_little_memory_while_it_learns():
    """The posts of a workspace are indexed in a container of 512 MB. With a string of its own for
    every token 3,000 of them did not fit in there: 106 bytes for each token here, now 30."""
    rnd = random.Random(0)
    syllables = "가나다라마바사아자차카타파하"
    texts = [" ".join("".join(rnd.choices(syllables, k=3)) for _ in range(150)) for _ in range(300)]
    embedder = build_embedder({"kind": "bm25"})
    n_tokens = 150 * 300 * 3  # of "가나다": 가, 가나, 나다
    tracemalloc.start()
    try:
        embedder.fit(texts)
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert peak / n_tokens < 50


def test_bm25_new_documents_use_fitted_statistics():
    e = make("bm25")
    e.fit(DOCS)
    # idf(cherry) = ln(1 + 2.5/1.5); len 1, fitted avg 2
    expected = log(1 + 2.5 / 1.5) * 2.2 / (1 + 1.2 * (0.25 + 0.75 * 0.5))
    assert e.embed_documents(["cherry"]).to_dense()[0, 2] == pytest.approx(expected, abs=1e-6)
    assert e.avg_len == 2.0


# -- lsa -------------------------------------------------------------------------------------------


def test_randomized_svd_against_dense_svd():
    rng = np.random.default_rng(7)
    u, _ = np.linalg.qr(rng.standard_normal((30, 12)))
    v, _ = np.linalg.qr(rng.standard_normal((20, 12)))
    a = CSRMatrix.from_dense((u * 0.6 ** np.arange(12)) @ v.T)
    reference = np.linalg.svd(a.to_dense().astype(np.float64), compute_uv=False)
    ru, s, vt = randomized_svd(a, 5, oversample=5, power_iters=3, seed=0)
    assert ru.shape == (30, 5) and s.shape == (5,) and vt.shape == (5, 20)
    np.testing.assert_allclose(s, reference[:5], rtol=1e-4)
    np.testing.assert_allclose(ru.T @ ru, np.eye(5), atol=1e-10)
    np.testing.assert_allclose(vt @ vt.T, np.eye(5), atol=1e-10)
    np.testing.assert_allclose(a.dot_dense(vt.T), ru * s, atol=1e-3)
    assert all(row[np.argmax(np.abs(row))] > 0 for row in vt)


def test_randomized_svd_reconstructs_low_rank_matrix():
    rng = np.random.default_rng(1)
    a = CSRMatrix.from_dense(rng.standard_normal((25, 3)) @ rng.standard_normal((3, 18)))
    u, s, vt = randomized_svd(a, 3, oversample=4, power_iters=1, seed=3)
    np.testing.assert_allclose((u * s) @ vt, a.to_dense(), atol=1e-5)


def test_randomized_svd_rank_is_capped_and_checked():
    a = CSRMatrix.from_dense(np.eye(3, 5))
    assert randomized_svd(a, 10, oversample=10, power_iters=0, seed=0)[1].shape == (3,)
    with pytest.raises(DataError, match="rank"):
        randomized_svd(a, 0, oversample=1, power_iters=0, seed=0)


def test_lsa_topics_and_co_occurring_terms():
    e = make("lsa", dim=2)
    m = e.fit(TOPICS)
    assert (e.metric, e.is_sparse, e.dim) == ("cosine", False, 2)
    assert m.dtype == np.float32 and m.shape == (8, 2)
    np.testing.assert_allclose(np.linalg.norm(m, axis=1), 1, atol=1e-6)
    sim = m @ m.T
    assert sim[:4, :4].min() > 0.99 and sim[4:, 4:].min() > 0.99
    assert np.abs(sim[:4, 4:]).max() < 0.01
    # "car engine road" never says "automobile", yet belongs to what the word retrieves.
    scores = m @ e.embed_query("automobile")
    assert scores[2] > 0.99 and scores[:4].min() > scores[4:].max()


def test_lsa_is_deterministic_and_dim_is_capped():
    first, second = make("lsa", seed=5), make("lsa", seed=5)
    np.testing.assert_array_equal(first.fit(DOCS), second.fit(DOCS))
    np.testing.assert_array_equal(first.components, second.components)
    assert first.dim == 3 and first.components.shape == (3, 3)


def test_lsa_text_without_vocabulary_terms_is_zero():
    e = make("lsa", dim=2)
    e.fit(TOPICS)
    assert not e.embed_query("unheard").any()


@pytest.mark.parametrize("dim", [3, 4, 6])
@pytest.mark.parametrize("seed", range(6))
def test_lsa_drops_components_beyond_the_rank(dim, seed, tmp_path):
    """Three texts, four times each: rank 3. The texts share no term, so the three directions of
    V are the texts themselves. "alpha epsilon" has weight 1/2 along the first and the third
    (1/sqrt(2) in the query times 1/sqrt(2) in the text), so its projection is (.5, 0, .5) and
    its best cosine is .5 / sqrt(.5) = 0.7071."""
    texts = ["alpha beta", "gamma delta", "epsilon zeta"] * 4
    e = make("lsa", dim=dim, seed=seed)
    m = e.fit(texts)
    assert e.dim == 3 and m.shape == (12, 3) and e.components.shape == (6, 3)
    assert (m @ e.embed_query("alpha epsilon")).max() == pytest.approx(1 / sqrt(2), abs=1e-6)
    # Each direction is shared by four unit rows: s = sqrt(4).
    np.testing.assert_allclose(e.singular_values, [2, 2, 2], rtol=1e-6)

    e.save(tmp_path)
    meta = json.loads((tmp_path / "embedder.json").read_text(encoding="utf-8"))
    assert (meta["dim"], meta["requested_dim"]) == (3, dim)
    assert meta["singular_values"] == e.singular_values.tolist()
    loaded = load_embedder(tmp_path)
    assert loaded.dim == 3
    np.testing.assert_array_equal(loaded.singular_values, e.singular_values)
    np.testing.assert_array_equal(loaded.embed_query("alpha"), e.embed_query("alpha"))


def test_lsa_empty_texts_give_zero_rows():
    e = make("lsa", dim=4)
    m = e.fit(["alpha beta", "", "gamma", "!!!"])
    assert e.dim == 2 and np.isfinite(m).all()
    assert not m[1].any() and not m[3].any()
    with pytest.raises(DataError, match="vocabulary is empty"):
        make("lsa", dim=4).fit(["", "!!!"])


def test_randomized_svd_of_a_zero_matrix_has_no_nan():
    u, s, vt = randomized_svd(
        CSRMatrix.from_dense(np.zeros((4, 3))), 3, oversample=2, power_iters=2, seed=0
    )
    assert np.isfinite(u).all() and np.isfinite(vt).all() and not s.any()


# -- hashing ---------------------------------------------------------------------------------------


def test_hashing_hand_computed():
    e = make("hashing", dim=8)
    expected = np.zeros(8)
    for token, count in (("apple", 2), ("banana", 1)):
        sign = 1 if zlib.crc32(b"sign:" + token.encode()) & 1 else -1
        expected[zlib.crc32(token.encode()) % 8] += sign * count
    nonzero = expected != 0
    expected[nonzero] = np.sign(expected[nonzero]) * (1 + np.log(np.abs(expected[nonzero])))
    np.testing.assert_allclose(
        e.embed_query("apple apple banana"), expected / np.linalg.norm(expected), atol=1e-6
    )


def test_hashing_properties():
    e = make("hashing", dim=32)
    assert e.dim == 32 and e.metric == "cosine" and not e.is_sparse
    a = e.embed_documents(TOPICS)  # no fit needed
    np.testing.assert_array_equal(a, make("hashing", dim=32).fit(TOPICS))
    assert a.shape == (8, 32) and a.dtype == np.float32
    np.testing.assert_allclose(np.linalg.norm(a, axis=1), 1, atol=1e-6)
    assert not e.embed_query("!!!").any()
    assert e.embed_documents([]).shape == (0, 32)
    unsigned = make("hashing", dim=32, signed=False).embed_documents(TOPICS)
    assert unsigned.min() >= 0 and (a < 0).any()


def test_hashing_dim_has_an_upper_limit():
    assert normalize_config({"kind": "hashing", "dim": 16384})["dim"] == 16384
    with pytest.raises(ConfigError, match="n_chunks x dim x 4 bytes"):
        normalize_config({"kind": "hashing", "dim": 16385})


def test_hashing_rows_do_not_depend_on_the_block():
    """dim 16384 gives 2^20 / 2^14 = 64 rows per block, so 150 texts span three blocks."""
    e = make("hashing", dim=16384)
    texts = [f"{TOPICS[i % 8]} n{i}" for i in range(150)]
    together = e.embed_documents(texts)
    assert together.shape == (150, 16384) and together.dtype == np.float32
    for i in (0, 63, 64, 127, 128, 149):
        np.testing.assert_array_equal(together[i], e.embed_query(texts[i]))


# -- ollama ----------------------------------------------------------------------------------------


def test_ollama_batches_and_normalizes():
    client = FakeClient()
    e = make("ollama", client, model="m", batch_size=2)
    texts = ["a", "bbb", "cc", "dddd", "e"]
    m = e.fit(texts)
    assert [b for _, b in client.batches] == [["a", "bbb"], ["cc", "dddd"], ["e"]]
    assert {name for name, _ in client.batches} == {"m"}
    assert (e.dim, e.metric, e.is_sparse, m.dtype) == (2, "cosine", False, np.float32)
    np.testing.assert_allclose(m[1], np.array([3, 1]) / sqrt(10), atol=1e-6)
    raw = make("ollama", FakeClient(), model="m", normalize=False).fit(texts)
    assert raw[1].tolist() == [3.0, 1.0]


def test_ollama_wrong_count_and_dimension_change():
    with pytest.raises(DataError, match="returned 1 vectors for 2 texts"):
        make("ollama", ShortClient(), model="m").fit(["a", "b"])
    e = make("ollama", FakeClient(), model="m")
    e.dim = 3  # as restored from an artifact made by another model
    with pytest.raises(DataError, match="length 2"):
        e.embed_query("a")


def test_ollama_default_client_comes_from_settings():
    e = make("ollama", model="m", base_url="http://example:9", timeout_s=7)
    assert isinstance(e.client, OllamaClient)
    assert (e.client.base_url, e.client.timeout_s) == ("http://example:9", 7.0)


# -- save / load -----------------------------------------------------------------------------------


@pytest.mark.parametrize("kind", embed.KINDS)
def test_consistency_after_fit_and_load(kind, tmp_path):
    settings = {"model": "m"} if kind == "ollama" else {}
    if kind in ("lsa", "hashing"):
        settings["dim"] = 16
    e = make(kind, FakeClient() if kind == "ollama" else None, **settings)
    matrix = e.fit(TOPICS)
    again = e.embed_documents(TOPICS)
    if kind == "lsa":
        np.testing.assert_allclose(dense(again), dense(matrix), atol=1e-5)
    else:
        np.testing.assert_array_equal(dense(again), dense(matrix))

    e.save(tmp_path)
    loaded = load_embedder(tmp_path, client=FakeClient())
    assert (loaded.kind, loaded.metric, loaded.is_sparse, loaded.dim) == (
        e.kind,
        e.metric,
        e.is_sparse,
        e.dim,
    )
    for query in ("car road salt", "nothing known"):
        np.testing.assert_array_equal(dense(loaded.embed_query(query)), dense(e.embed_query(query)))


def test_missing_artifact(tmp_path):
    with pytest.raises(DataError, match="run embed again"):
        load_embedder(tmp_path)


def test_korean_with_default_tokenizer():
    e = build_embedder({"kind": "bm25"})
    m = e.fit(["검색은 벡터를 쓴다", "요리는 소금을 쓴다"])
    assert "검색" in e.terms and "색은" in e.terms
    scores = m.dot_sparse(e.embed_query("검색을"))  # another particle than in the text
    # First syllable + bigrams: each text has 8 tokens (3 + 3 + 2 per word), so len_d = avg_len
    # and w(t,d) = idf(t) * 1 * 2.2 / (1 + 1.2) = idf(t). Query tokens: 검 검색 색을.
    # Text 0 shares 검 and 검색 (the stem); 색을 is in neither; text 1 shares nothing.
    # Each shared term has N = 2, df = 1: idf = ln(1 + 1.5 / 1.5) = ln 2.
    np.testing.assert_allclose(scores, [2 * log(2), 0.0], rtol=1e-6, atol=1e-9)


# -- stage -----------------------------------------------------------------------------------------


@pytest.fixture
def lab(tmp_path):
    lab = Lab(tmp_path / "data")
    yield lab
    lab.close()


def chunk_artifact(lab, chunks):
    def write(ctx):
        write_jsonl(ctx.out_dir / CHUNKS_FILE, [c.to_dict() for c in chunks])

    return lab.run_stage(
        stage="chunk", version="test", config={"n": len(chunks)}, fn=write
    ).artifact


def run_embed(lab, chunks_ref, raw):
    return lab.run_stage(
        stage="embed",
        version=embed.VERSION,
        config=normalize_config(raw),
        inputs={"chunks": chunks_ref},
        fn=embed.run,
    )


@pytest.mark.parametrize("kind", ["tfidf", "bm25", "lsa", "hashing"])
def test_stage(kind, lab):
    chunks = [
        Chunk(f"d:{i}", "d", "d.md", i, 0, len(t), t, ("Title",)) for i, t in enumerate(TOPICS)
    ]
    ref = chunk_artifact(lab, chunks)
    result = run_embed(lab, ref, {"kind": kind})
    assert result.status == "succeeded"

    loaded = load_embedding(result.artifact.path)
    ids = tuple(f"d:{i}" for i in range(8))
    assert loaded.chunk_ids == ids == load_chunk_ids(result.artifact.path)
    assert loaded.vectors.shape == (8, loaded.embedder.dim)
    assert result.stats["n_chunks"] == 8 and result.stats["dim"] == loaded.embedder.dim
    assert result.stats["is_sparse"] is loaded.embedder.is_sparse
    assert 0 < result.stats["density"] <= 1
    assert ("vocab_size" in result.stats) == (kind != "hashing")
    assert ("nnz" in result.stats) == loaded.embedder.is_sparse
    # The heading was embedded together with the chunk text.
    expected = loaded.embedder.embed_documents([embed_text(c, True) for c in chunks])
    np.testing.assert_allclose(dense(loaded.vectors), dense(expected), atol=1e-5)

    assert run_embed(lab, ref, {"kind": kind}).status == "reused"


def test_stage_without_chunks_fails(lab):
    ref = chunk_artifact(lab, [])
    with pytest.raises(StageFailed, match="no chunks"):
        run_embed(lab, ref, {"kind": "bm25"})


def test_stage_with_only_zero_vectors(lab):
    chunk = Chunk("d:0", "d", "d.md", 0, 0, 3, "!!!", ())
    result = run_embed(lab, chunk_artifact(lab, [chunk]), {"kind": "hashing"})
    assert result.stats["density"] == 0.0
