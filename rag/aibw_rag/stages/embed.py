"""The embed stage: one vector per chunk, and a fitted embedder that can embed questions.

Five embedders, all written on NumPy:

- ``tfidf``   sparse, cosine
- ``bm25``    sparse, dot (BM25 written as a sparse dot product)
- ``lsa``     dense, cosine (randomized truncated SVD of the tfidf matrix)
- ``hashing`` dense, cosine (the hashing trick; nothing to learn)
- ``ollama``  dense, cosine (a neural model behind a local server)

Artifact files written by :func:`run`:

- ``embedder.json``   settings and learned scalars
- ``vocab.json``      terms, list position = column (tfidf, bm25, lsa)
- ``idf.npy``         inverse document frequencies, float64 (tfidf, bm25, lsa)
- ``components.npy``  right singular vectors V, n_terms x dim, float64 (lsa)
- ``vectors.npy``     float32, n_chunks x dim (dense kinds)
- ``vectors_{data,indices,indptr,shape}.npy``  CSR matrix (sparse kinds)
- ``chunk_ids.json``  chunk id of each vector row
"""

from __future__ import annotations

import json
import zlib
from abc import ABC, abstractmethod
from array import array
from collections import Counter
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import numpy as np
from numpy.typing import NDArray

from ..adapters.ollama import DEFAULT_BASE_URL, OllamaClient
from ..core.config import check_keys, opt_bool, opt_float, opt_int, opt_str
from ..core.errors import ConfigError, DataError
from ..core.models import CHUNKS_FILE, Chunk, read_chunks
from ..core.protocols import DenseVector, DocMatrix, Embedder, Embedding, QueryVector
from ..core.sparse import CSRMatrix, SparseVector
from ..core.stage import StageContext
from ..core.tokenize import Tokenizer, normalize_tokenizer_config

VERSION = "2"  # LSA drops zero-singular-value components

EMBEDDER_FILE = "embedder.json"
VOCAB_FILE = "vocab.json"
IDF_FILE = "idf.npy"
COMPONENTS_FILE = "components.npy"
VECTORS_FILE = "vectors.npy"
VECTORS_PREFIX = "vectors"
CHUNK_IDS_FILE = "chunk_ids.json"

KINDS = ("bm25", "tfidf", "lsa", "hashing", "ollama")

_COMMON_KEYS = ("kind", "tokenizer", "include_heading")
_TFIDF_KEYS = ("sublinear_tf", "min_df", "max_df_ratio", "max_features")
_KIND_KEYS: dict[str, tuple[str, ...]] = {
    "tfidf": _TFIDF_KEYS,
    "bm25": ("k1", "b", "min_df", "max_df_ratio"),
    "lsa": (*_TFIDF_KEYS, "dim", "oversample", "power_iters", "seed"),
    "hashing": ("dim", "signed", "sublinear_tf"),
    "ollama": ("model", "base_url", "batch_size", "timeout_s", "normalize"),
}

# A projected row is built from a unit (or zero) tfidf row, so a length below this is rounding
# noise; scaling it to length 1 would invent a random direction.
_ZERO_NORM = 1e-8

# Hashing vectors are dense: n_chunks x dim x 4 bytes as float32.
_MAX_HASHING_DIM = 16384
_HASHING_BLOCK_CELLS = 1 << 20  # float64 cells built at a time (8 MiB)


# -- settings --------------------------------------------------------------------------------------


def normalize_config(raw: Mapping[str, Any]) -> dict[str, Any]:
    """All settings of the chosen kind with defaults filled in and types fixed."""
    where = "embed"
    kind = opt_str(raw, "kind", "bm25", where, choices=KINDS)
    check_keys(raw, (*_COMMON_KEYS, *_KIND_KEYS[kind]), f"{where} (kind={kind!r})")
    tokenizer = raw.get("tokenizer")
    if tokenizer is not None and not isinstance(tokenizer, Mapping):
        raise ConfigError(f"{where}: tokenizer must be a table")
    cfg: dict[str, Any] = {
        "kind": kind,
        "tokenizer": normalize_tokenizer_config(tokenizer),
        "include_heading": opt_bool(raw, "include_heading", True, where),
    }

    if kind in ("tfidf", "lsa"):
        cfg["sublinear_tf"] = opt_bool(raw, "sublinear_tf", True, where)
        cfg["max_features"] = opt_int(raw, "max_features", 0, where, minimum=0)
    if kind == "bm25":
        cfg["k1"] = opt_float(raw, "k1", 1.2, where, minimum=0.0)
        cfg["b"] = opt_float(raw, "b", 0.75, where, minimum=0.0, maximum=1.0)
    if kind in ("tfidf", "lsa", "bm25"):
        cfg["min_df"] = opt_int(raw, "min_df", 1, where, minimum=1)
        ratio = opt_float(raw, "max_df_ratio", 1.0, where, maximum=1.0)
        if ratio <= 0:
            raise ConfigError(f"{where}: max_df_ratio must be greater than 0")
        cfg["max_df_ratio"] = ratio
    if kind == "lsa":
        cfg["dim"] = opt_int(raw, "dim", 128, where, minimum=2)
        cfg["oversample"] = opt_int(raw, "oversample", 10, where, minimum=0)
        cfg["power_iters"] = opt_int(raw, "power_iters", 2, where, minimum=0)
        cfg["seed"] = opt_int(raw, "seed", 0, where, minimum=0)
    if kind == "hashing":
        cfg["dim"] = opt_int(raw, "dim", 2048, where, minimum=8)
        if cfg["dim"] > _MAX_HASHING_DIM:
            raise ConfigError(
                f"{where}: dim must be at most {_MAX_HASHING_DIM}, got {cfg['dim']}; hashing "
                "vectors are dense and take n_chunks x dim x 4 bytes"
            )
        cfg["signed"] = opt_bool(raw, "signed", True, where)
        cfg["sublinear_tf"] = opt_bool(raw, "sublinear_tf", True, where)
    if kind == "ollama":
        model = opt_str(raw, "model", "", where)
        if not model.strip():
            raise ConfigError(f"{where}: kind='ollama' needs 'model' (the name of a pulled model)")
        cfg["model"] = model
        base_url = opt_str(raw, "base_url", DEFAULT_BASE_URL, where)
        cfg["base_url"] = OllamaClient(base_url).base_url  # rejects a non-http URL
        cfg["batch_size"] = opt_int(raw, "batch_size", 16, where, minimum=1, maximum=256)
        timeout = opt_float(raw, "timeout_s", 120.0, where)
        if timeout <= 0:
            raise ConfigError(f"{where}: timeout_s must be greater than 0")
        cfg["timeout_s"] = timeout
        cfg["normalize"] = opt_bool(raw, "normalize", True, where)
    return cfg


def embed_text(chunk: Chunk, include_heading: bool) -> str:
    """The text embedded for a chunk: ``"H1 > H2\\n" + chunk.text`` when headings are included."""
    if include_heading and chunk.heading_path:
        return " > ".join(chunk.heading_path) + "\n" + chunk.text
    return chunk.text


# -- linear algebra --------------------------------------------------------------------------------


def randomized_svd(
    a: CSRMatrix, rank: int, *, oversample: int, power_iters: int, seed: int
) -> tuple[NDArray[np.float64], NDArray[np.float64], NDArray[np.float64]]:
    """Truncated SVD ``A ~= U diag(S) Vt`` (Halko, Martinsson, Tropp 2011).

    With ``r = min(rank, n_rows, n_cols)`` and ``l = min(r + oversample, n_rows, n_cols)``:

    1. ``Omega`` = standard normal, n_cols x l; ``Y = A Omega`` samples the range of A.
    2. ``power_iters`` times: ``Q = qr(Y)``, ``Q2 = qr(A.T Q)``, ``Y = A Q2`` (sharpens the
       decay of the singular values; the QRs keep the columns from collapsing).
    3. ``Q = qr(Y)``, ``B = (A.T Q).T = Q.T A`` (l x n_cols), ``B = U~ S Vt``.
    4. ``U = Q U~``; keep the first r triples.

    Each pair of singular vectors is flipped so that the entry of the right vector with the
    largest absolute value is positive. Returns U (n_rows x r), S (r), Vt (r x n_cols).
    When r exceeds the rank of A, the surplus singular values are rounding noise around 0 and
    their vectors are arbitrary.

    Results are bit-reproducible for the same machine and BLAS thread setting. On large matrices a
    different BLAS thread count was measured to change about 1 in 25,000 entries by about 1e-8
    (rankings unchanged).
    """
    n_rows, n_cols = a.shape
    r = min(rank, n_rows, n_cols)
    if r < 1:
        raise DataError(f"cannot take an SVD of rank {rank} from a {n_rows} x {n_cols} matrix")
    width = min(r + oversample, n_rows, n_cols)
    omega = np.random.default_rng(seed).standard_normal((n_cols, width))
    y = a.dot_dense(omega)
    for _ in range(power_iters):
        q, _r = np.linalg.qr(y)
        q2, _r = np.linalg.qr(a.rdot_dense(q))
        y = a.dot_dense(q2)
    q, _r = np.linalg.qr(y)
    b = a.rdot_dense(q).T
    u_small, s, vt = np.linalg.svd(b, full_matrices=False)
    u = q @ u_small[:, :r]
    s, vt = s[:r], vt[:r]
    signs = np.where(vt[np.arange(r), np.argmax(np.abs(vt), axis=1)] < 0, -1.0, 1.0)
    return u * signs, s, vt * signs[:, None]


def _unit_rows(x: NDArray[np.float64], zero_norm: float = 0.0) -> NDArray[np.float32]:
    """``x_i / ||x_i||`` per row; a row with length <= ``zero_norm`` becomes zero."""
    norms = np.linalg.norm(x, axis=1, keepdims=True)
    out = np.divide(x, norms, out=np.zeros_like(x), where=norms > zero_norm)
    return out.astype(np.float32)


# -- embedders -------------------------------------------------------------------------------------


class FittableEmbedder(ABC):
    """An :class:`~..core.protocols.Embedder` that can learn from texts and be saved."""

    kind: str
    metric: str
    is_sparse: bool
    dim: int

    def __init__(self, config: dict[str, Any]) -> None:
        self.config = config
        self.kind = config["kind"]
        self.metric = "cosine"
        self.is_sparse = False
        self.dim = 0
        self.n_docs = 0

    def fit(self, texts: Sequence[str]) -> DocMatrix:
        """Learn vocabulary / statistics from ``texts`` and return their vectors, one row each."""
        if not texts:
            raise DataError("embed: there are no texts to fit on")
        self.n_docs = len(texts)
        return self._fit(texts)

    def _fit(self, texts: Sequence[str]) -> DocMatrix:
        return self.embed_documents(texts)

    @abstractmethod
    def embed_documents(self, texts: Sequence[str]) -> DocMatrix: ...

    @abstractmethod
    def embed_query(self, text: str) -> QueryVector: ...

    def save(self, directory: Path) -> None:
        """Write everything :func:`load_embedder` needs (not the chunk vectors)."""
        meta = {
            "settings": self.config,
            "kind": self.kind,
            "metric": self.metric,
            "is_sparse": self.is_sparse,
            "dim": self.dim,
            "n_docs": self.n_docs,
            **self._scalars(),
        }
        _write_json(directory / EMBEDDER_FILE, meta)
        self._save_arrays(directory)

    def _scalars(self) -> dict[str, Any]:
        return {}

    def _save_arrays(self, directory: Path) -> None:
        return None

    def _restore(self, directory: Path, meta: Mapping[str, Any]) -> None:
        self.dim = int(meta["dim"])
        self.n_docs = int(meta["n_docs"])


class _VocabularyEmbedder(FittableEmbedder):
    """Shared by the kinds whose columns are terms learned from the training texts."""

    def __init__(self, config: dict[str, Any]) -> None:
        super().__init__(config)
        self.tokenizer = Tokenizer(config["tokenizer"])
        self.terms: list[str] = []
        self.idf: NDArray[np.float64] = np.zeros(0, dtype=np.float64)
        self._columns: dict[str, int] = {}

    def _learn_vocabulary(self, docs: Sequence[Sequence[str]]) -> NDArray[np.float64]:
        """Keep term t when ``df(t) >= min_df`` and ``df(t) / N <= max_df_ratio``; with
        ``max_features > 0`` only the terms of highest df (ties in term order). Columns are in
        term order. Returns df per column."""
        n = len(docs)
        df: Counter[str] = Counter()
        for tokens in docs:
            df.update(set(tokens))
        min_df, max_ratio = self.config["min_df"], self.config["max_df_ratio"]
        kept = [t for t, d in df.items() if d >= min_df and d / n <= max_ratio]
        max_features = self.config.get("max_features", 0)
        if max_features > 0:
            kept = sorted(kept, key=lambda t: (-df[t], t))[:max_features]
        if not kept:
            raise DataError(
                f"embed: the vocabulary is empty ({len(df)} distinct terms in {n} texts); "
                "check that the texts are not blank, or lower min_df / raise max_df_ratio"
            )
        self._set_terms(sorted(kept))
        return np.array([df[t] for t in self.terms], dtype=np.float64)

    def _set_terms(self, terms: list[str]) -> None:
        self.terms = terms
        self._columns = {t: i for i, t in enumerate(terms)}

    def _require_fitted(self) -> None:
        if not self.terms:
            raise DataError(f"embed: the {self.kind} embedder has not been fitted")

    def _tokenize(self, texts: Sequence[str]) -> list[list[str]]:
        # The same string for every equal token. A few thousand texts have millions of tokens, and
        # as strings of their own these take far more memory than the finished index.
        once: dict[str, str] = {}
        return [[once.setdefault(t, t) for t in self.tokenizer.tokenize(text)] for text in texts]

    def _counts(
        self, docs: Sequence[Sequence[str]]
    ) -> tuple[NDArray[np.int64], NDArray[np.int64], NDArray[np.float64]]:
        """(row, column, count) of every in-vocabulary term of every text, in this order."""
        rows, cols, counts = array("q"), array("q"), array("d")
        for i, tokens in enumerate(docs):
            known = Counter(column for t in tokens if (column := self._columns.get(t)) is not None)
            for column, count in sorted(known.items()):
                rows.append(i)
                cols.append(column)
                counts.append(count)
        return (
            np.asarray(rows, dtype=np.int64),
            np.asarray(cols, dtype=np.int64),
            np.asarray(counts, dtype=np.float64),
        )

    def _tfidf(self, docs: Sequence[Sequence[str]]) -> CSRMatrix:
        """``w(t,d) = tf(t,d) * idf(t)``, rows L2-normalized (all-zero rows stay zero), where
        ``tf`` is the count, or ``1 + ln(count)`` with ``sublinear_tf``."""
        rows, cols, tf = self._counts(docs)
        if self.config["sublinear_tf"]:
            tf = 1.0 + np.log(tf)
        shape = (len(docs), len(self.terms))
        return CSRMatrix.from_coo(rows, cols, tf * self.idf[cols], shape).normalized_rows()

    def _learn_tfidf(self, docs: Sequence[Sequence[str]]) -> CSRMatrix:
        """``idf(t) = ln((1 + N) / (1 + df(t))) + 1``."""
        df = self._learn_vocabulary(docs)
        self.idf = np.log((1.0 + len(docs)) / (1.0 + df)) + 1.0
        return self._tfidf(docs)

    def _save_arrays(self, directory: Path) -> None:
        self._require_fitted()
        _write_json(directory / VOCAB_FILE, self.terms)
        np.save(directory / IDF_FILE, self.idf)

    def _restore(self, directory: Path, meta: Mapping[str, Any]) -> None:
        super()._restore(directory, meta)
        self._set_terms([str(t) for t in _read_json(directory / VOCAB_FILE)])
        self.idf = _load_array(directory / IDF_FILE)
        if self.idf.shape != (len(self.terms),):
            raise DataError(f"embed: {VOCAB_FILE} and {IDF_FILE} disagree; run embed again")


class TfidfEmbedder(_VocabularyEmbedder):
    """``v(d) = w(., d) / ||w(., d)||``, ``w(t,d) = tf(t,d) * (ln((1+N)/(1+df(t))) + 1)``.
    Questions get the same transform, so the dot product of two vectors is their cosine."""

    def __init__(self, config: dict[str, Any]) -> None:
        super().__init__(config)
        self.is_sparse = True

    def _fit(self, texts: Sequence[str]) -> CSRMatrix:
        matrix = self._learn_tfidf(self._tokenize(texts))
        self.dim = len(self.terms)
        return matrix

    def embed_documents(self, texts: Sequence[str]) -> CSRMatrix:
        self._require_fitted()
        return self._tfidf(self._tokenize(texts))

    def embed_query(self, text: str) -> SparseVector:
        return self.embed_documents([text]).row(0)


class BM25Embedder(_VocabularyEmbedder):
    """BM25 as a sparse dot product ``score(q, d) = doc_vector(d) . query_vector(q)``.

    ``w(t,d) = idf(t) * tf * (k1 + 1) / (tf + k1 * (1 - b + b * len_d / avg_len))``,
    ``idf(t) = ln(1 + (N - df(t) + 0.5) / (df(t) + 0.5))``, ``len_d`` = number of tokens of d
    (before vocabulary pruning). The query vector holds the count of each in-vocabulary token.
    ``idf`` and ``avg_len`` stay those of the training texts.
    """

    def __init__(self, config: dict[str, Any]) -> None:
        super().__init__(config)
        self.is_sparse = True
        self.metric = "dot"
        self.avg_len = 0.0

    def _fit(self, texts: Sequence[str]) -> CSRMatrix:
        docs = self._tokenize(texts)
        df = self._learn_vocabulary(docs)
        self.idf = np.log1p((len(docs) - df + 0.5) / (df + 0.5))
        self.avg_len = sum(len(d) for d in docs) / len(docs)
        self.dim = len(self.terms)
        return self._weights(docs)

    def _weights(self, docs: Sequence[Sequence[str]]) -> CSRMatrix:
        rows, cols, tf = self._counts(docs)
        k1, b = self.config["k1"], self.config["b"]
        lengths = np.array([len(d) for d in docs], dtype=np.float64)
        length_norm = 1.0 - b + b * lengths[rows] / self.avg_len
        weights = self.idf[cols] * tf * (k1 + 1.0) / (tf + k1 * length_norm)
        return CSRMatrix.from_coo(rows, cols, weights, (len(docs), len(self.terms)))

    def embed_documents(self, texts: Sequence[str]) -> CSRMatrix:
        self._require_fitted()
        return self._weights(self._tokenize(texts))

    def embed_query(self, text: str) -> SparseVector:
        self._require_fitted()
        counts = Counter(self.tokenizer.tokenize(text))
        pairs = {self._columns[t]: float(c) for t, c in counts.items() if t in self._columns}
        return SparseVector.from_pairs(pairs, len(self.terms))

    def _scalars(self) -> dict[str, Any]:
        return {"avg_len": self.avg_len}

    def _restore(self, directory: Path, meta: Mapping[str, Any]) -> None:
        super()._restore(directory, meta)
        self.avg_len = float(meta["avg_len"])


class LsaEmbedder(_VocabularyEmbedder):
    """Latent semantic analysis: ``A ~= U S V.T`` for the L2-normalized tfidf matrix A.

    ``v(d) = unit(A_d V)``, ``v(q) = unit(tfidf(q) V)``. Terms that occur together share
    directions of V, so a question can match a text that uses none of its words.

    Only components with ``s_i > eps * s_0``, ``eps = max(n_rows, n_cols) * 2^-52``, are kept, so
    ``dim`` can be smaller than the requested ``dim`` (duplicate or empty texts lower the rank of
    A). A zero-``s`` direction is arbitrary: texts have no extent along it but questions do, which
    would shrink every cosine by an amount that depends on the seed.

    Results are bit-reproducible for the same machine and BLAS thread setting (see
    ``randomized_svd``).
    """

    def __init__(self, config: dict[str, Any]) -> None:
        super().__init__(config)
        self.components: NDArray[np.float64] = np.zeros((0, 0), dtype=np.float64)
        self.singular_values: NDArray[np.float64] = np.zeros(0, dtype=np.float64)

    def _fit(self, texts: Sequence[str]) -> NDArray[np.float32]:
        matrix = self._learn_tfidf(self._tokenize(texts))
        _, s, vt = randomized_svd(
            matrix,
            self.config["dim"],
            oversample=self.config["oversample"],
            power_iters=self.config["power_iters"],
            seed=self.config["seed"],
        )
        keep = s > max(matrix.shape) * np.finfo(np.float64).eps * s[0]
        self.singular_values = s[keep]
        self.components = np.ascontiguousarray(vt[keep].T)
        self.dim = self.components.shape[1]
        return self._project(matrix)

    def _project(self, matrix: CSRMatrix) -> NDArray[np.float32]:
        return _unit_rows(matrix.dot_dense(self.components), _ZERO_NORM)

    def embed_documents(self, texts: Sequence[str]) -> NDArray[np.float32]:
        self._require_fitted()
        return self._project(self._tfidf(self._tokenize(texts)))

    def embed_query(self, text: str) -> DenseVector:
        row: DenseVector = self.embed_documents([text])[0]
        return row

    def _scalars(self) -> dict[str, Any]:
        return {
            "requested_dim": self.config["dim"],
            "singular_values": self.singular_values.tolist(),
        }

    def _save_arrays(self, directory: Path) -> None:
        super()._save_arrays(directory)
        np.save(directory / COMPONENTS_FILE, self.components)

    def _restore(self, directory: Path, meta: Mapping[str, Any]) -> None:
        super()._restore(directory, meta)
        # Keep the memory layout used when fitting, so products round identically.
        self.components = np.ascontiguousarray(_load_array(directory / COMPONENTS_FILE))
        if self.components.shape != (len(self.terms), self.dim):
            raise DataError(f"embed: {COMPONENTS_FILE} does not match the vocabulary/dim")
        self.singular_values = np.array(meta["singular_values"], dtype=np.float64)
        if self.singular_values.shape != (self.dim,):
            raise DataError(f"embed: {EMBEDDER_FILE} singular_values do not match dim")


class HashingEmbedder(FittableEmbedder):
    """The hashing trick: no vocabulary, a fixed number of buckets.

    ``bucket = crc32(token) % dim``, ``sign = +1 if crc32("sign:" + token) & 1 else -1`` (always
    +1 when ``signed`` is off), ``x[bucket] += sign`` per token; with ``sublinear_tf`` each
    ``x != 0`` becomes ``sign(x) * (1 + ln|x|)``; then ``x / ||x||``.
    """

    def __init__(self, config: dict[str, Any]) -> None:
        super().__init__(config)
        self.tokenizer = Tokenizer(config["tokenizer"])
        self.dim = config["dim"]

    def embed_documents(self, texts: Sequence[str]) -> NDArray[np.float32]:
        out = np.empty((len(texts), self.dim), dtype=np.float32)
        step = max(1, _HASHING_BLOCK_CELLS // self.dim)
        for start in range(0, len(texts), step):
            out[start : start + step] = self._embed_block(texts[start : start + step])
        return out

    def _embed_block(self, texts: Sequence[str]) -> NDArray[np.float32]:
        out = np.zeros((len(texts), self.dim), dtype=np.float64)
        signed = self.config["signed"]
        for i, text in enumerate(texts):
            for token, count in Counter(self.tokenizer.tokenize(text)).items():
                data = token.encode("utf-8")
                sign = 1.0 if not signed or zlib.crc32(b"sign:" + data) & 1 else -1.0
                out[i, zlib.crc32(data) % self.dim] += sign * count
        if self.config["sublinear_tf"]:
            nonzero = out != 0
            out[nonzero] = np.sign(out[nonzero]) * (1.0 + np.log(np.abs(out[nonzero])))
        return _unit_rows(out)

    def embed_query(self, text: str) -> DenseVector:
        row: DenseVector = self.embed_documents([text])[0]
        return row


class OllamaEmbedder(FittableEmbedder):
    """A neural embedding model served by Ollama: ``v = e / ||e||`` when ``normalize`` is on,
    else the model's output ``e`` as float32."""

    def __init__(self, config: dict[str, Any], client: Any = None) -> None:
        super().__init__(config)
        self.client = (
            client
            if client is not None
            else OllamaClient(config["base_url"], timeout_s=config["timeout_s"])
        )

    def embed_documents(self, texts: Sequence[str]) -> NDArray[np.float32]:
        model, size = self.config["model"], self.config["batch_size"]
        rows: list[Sequence[float]] = []
        dim = self.dim
        for start in range(0, len(texts), size):
            batch = list(texts[start : start + size])
            vectors = self.client.embed(model, batch)
            if len(vectors) != len(batch):
                raise DataError(
                    f"embed: model {model!r} returned {len(vectors)} vectors for {len(batch)} texts"
                )
            for vector in vectors:
                dim = dim or len(vector)
                if not vector or len(vector) != dim:
                    raise DataError(
                        f"embed: model {model!r} returned a vector of length {len(vector)}, "
                        f"expected {dim or 'at least 1'}; was the model changed? run embed again"
                    )
                rows.append(vector)
        out = np.array(rows, dtype=np.float64).reshape(len(rows), dim)
        if not np.all(np.isfinite(out)):
            raise DataError(f"embed: model {model!r} returned NaN or infinite values")
        self.dim = dim
        return _unit_rows(out) if self.config["normalize"] else out.astype(np.float32)

    def embed_query(self, text: str) -> DenseVector:
        row: DenseVector = self.embed_documents([text])[0]
        return row


_CLASSES: dict[str, type[FittableEmbedder]] = {
    "tfidf": TfidfEmbedder,
    "bm25": BM25Embedder,
    "lsa": LsaEmbedder,
    "hashing": HashingEmbedder,
}


def build_embedder(config: Mapping[str, Any], *, client: Any = None) -> FittableEmbedder:
    """A new (unfitted) embedder. ``client`` replaces the Ollama client (kind ``ollama`` only)."""
    cfg = normalize_config(config)
    if cfg["kind"] == "ollama":
        return OllamaEmbedder(cfg, client)
    return _CLASSES[cfg["kind"]](cfg)


# -- files -----------------------------------------------------------------------------------------


def _write_json(path: Path, value: Any) -> None:
    text = json.dumps(value, ensure_ascii=False, allow_nan=False)
    path.write_text(text + "\n", encoding="utf-8", newline="\n")


def _read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise DataError(f"embed: cannot read {path} ({exc}); run embed again") from exc


def _load_array(path: Path) -> NDArray[Any]:
    try:
        array: NDArray[Any] = np.load(path)
    except (OSError, ValueError) as exc:
        raise DataError(f"embed: cannot read {path} ({exc}); run embed again") from exc
    return array


def load_embedder(artifact_dir: Path, *, client: Any = None) -> Embedder:
    """The fitted embedder of an embed artifact, ready for ``embed_query``."""
    meta = _read_json(artifact_dir / EMBEDDER_FILE)
    embedder = build_embedder(meta["settings"], client=client)
    embedder._restore(artifact_dir, meta)
    return embedder


def load_chunk_ids(artifact_dir: Path) -> tuple[str, ...]:
    """Chunk id of each vector row."""
    return tuple(str(i) for i in _read_json(artifact_dir / CHUNK_IDS_FILE))


def load_embedding(artifact_dir: Path, *, client: Any = None) -> Embedding:
    """Embedder, chunk vectors and chunk ids of an embed artifact."""
    embedder = load_embedder(artifact_dir, client=client)
    chunk_ids = load_chunk_ids(artifact_dir)
    vectors: DocMatrix
    if embedder.is_sparse:
        try:
            vectors = CSRMatrix.load(artifact_dir, VECTORS_PREFIX)
        except (OSError, ValueError) as exc:
            raise DataError(f"embed: cannot read the sparse vectors ({exc})") from exc
    else:
        vectors = _load_array(artifact_dir / VECTORS_FILE)
    if vectors.shape != (len(chunk_ids), embedder.dim):
        raise DataError(
            f"embed: vectors have shape {vectors.shape}, expected "
            f"({len(chunk_ids)}, {embedder.dim}); run embed again"
        )
    return Embedding(embedder, vectors, chunk_ids)


# -- stage -----------------------------------------------------------------------------------------


def run(ctx: StageContext) -> None:
    """Fit on the chunk texts and write the artifact (see the module docstring)."""
    config = normalize_config(ctx.config)
    chunks = read_chunks(ctx.inputs["chunks"].file(CHUNKS_FILE))
    if not chunks:
        raise DataError("embed: there are no chunks; check the corpus and the chunk settings")
    embedder = build_embedder(config)
    vectors = embedder.fit([embed_text(c, config["include_heading"]) for c in chunks])

    embedder.save(ctx.out_dir)
    if isinstance(vectors, CSRMatrix):
        vectors.save(ctx.out_dir, VECTORS_PREFIX)
        nonzero = vectors.nnz
    else:
        np.save(ctx.out_dir / VECTORS_FILE, vectors)
        nonzero = int(np.count_nonzero(vectors))
    _write_json(ctx.out_dir / CHUNK_IDS_FILE, [c.chunk_id for c in chunks])

    cells = len(chunks) * embedder.dim
    ctx.stats.update(
        kind=embedder.kind,
        metric=embedder.metric,
        is_sparse=embedder.is_sparse,
        n_chunks=len(chunks),
        dim=embedder.dim,
        density=nonzero / cells if cells else 0.0,
    )
    if isinstance(vectors, CSRMatrix):
        ctx.stats["nnz"] = nonzero
    if isinstance(embedder, _VocabularyEmbedder):
        ctx.stats["vocab_size"] = len(embedder.terms)
