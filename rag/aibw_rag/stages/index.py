"""Index stage: turn the chunk vectors of the embed stage into a structure that can be searched.

Three indexes, all written directly on NumPy:

- ``FlatIndex``     exact search: score every dense vector.
- ``InvertedIndex`` exact search over sparse vectors: score only chunks sharing a query term.
- ``IVFIndex``      approximate search: k-means clusters, score only the closest ones.

Every index ranks by score (higher is better), ties broken by the smaller position.
"""

from __future__ import annotations

import json
from collections.abc import Iterator, Mapping
from pathlib import Path
from typing import Any

import numpy as np
from numpy.typing import NDArray

from ..core.config import check_keys, opt_int, opt_str
from ..core.errors import ArtifactError, ConfigError, DataError
from ..core.protocols import METRICS, Index, QueryVector
from ..core.sparse import CSCMatrix, CSRMatrix, SparseVector
from ..core.stage import StageContext
from . import embed

VERSION = "4"  # 4: IVF probes by a near-duplicate bound, drops empty clusters; 3: exact scores
INDEX_FILE = "index.json"
KINDS = ("auto", "flat", "inverted", "ivf")
IVF_DEFAULTS = {"nlist": 16, "nprobe": 4, "iters": 20, "seed": 0}
_TIE_RTOL = 1e-6  # dot: clusters this close to the last probed one count as tied with it
# Stored vectors this close to the question (relative to its length) are always in a probed
# cluster: 8 times the spacing of float32 numbers.
_NEAR = 8 * float(np.finfo(np.float32).eps)
_BLOCK_BYTES = 8 * 1024 * 1024  # size limit of a float64 temporary with one row per vector

Positions = NDArray[np.int64]
Scores = NDArray[np.float64]


def normalize_config(raw: Mapping[str, Any]) -> dict[str, Any]:
    """Fill defaults. ``nlist``/``nprobe``/``iters``/``seed`` exist only for ``kind = "ivf"``."""
    where = "[retriever.index]"
    kind = opt_str(raw, "kind", "auto", where, choices=KINDS)
    allowed = {"kind", "metric"} | (set(IVF_DEFAULTS) if kind == "ivf" else set())
    check_keys(raw, allowed, where)
    out: dict[str, Any] = {
        "kind": kind,
        "metric": opt_str(raw, "metric", "auto", where, choices=("auto", *METRICS)),
    }
    if kind == "ivf":
        for key, default in IVF_DEFAULTS.items():
            minimum = 0 if key == "seed" else 1
            out[key] = opt_int(raw, key, default, where, minimum=minimum)
    return out


# -- shared scoring ------------------------------------------------------------------------------


def _top_k(positions: Positions, scores: Scores, top_k: int) -> tuple[Positions, Scores]:
    """The ``top_k`` best (position, score) pairs: score descending, then position ascending.

    Everything tied with the k-th best score is kept until the final sort, so a tie at the cut
    boundary is decided by position and not by the partition algorithm.
    """
    if top_k < 1:
        raise ValueError("top_k must be at least 1")
    if positions.size > top_k:
        kth = np.partition(scores, scores.size - top_k)[scores.size - top_k]
        keep = scores >= kth
        positions, scores = positions[keep], scores[keep]
    order = np.lexsort((positions, -scores))[:top_k]
    return positions[order].astype(np.int64), scores[order].astype(np.float64)


def _unit_rows(matrix: NDArray[np.float32]) -> NDArray[np.float32]:
    """Rows scaled to length 1; all-zero rows stay zero."""
    norms = np.sqrt(np.sum(matrix.astype(np.float64) ** 2, axis=1, keepdims=True))
    unit = np.divide(matrix, norms, out=np.zeros(matrix.shape), where=norms > 0)
    return np.ascontiguousarray(unit, dtype=np.float32)


def _check_dense(matrix: NDArray[np.float32], metric: str) -> NDArray[np.float32]:
    """Validate chunk vectors and apply the metric's preparation (cosine: normalize rows)."""
    if metric not in METRICS:
        raise ConfigError(f"unknown metric {metric!r}; choose one of {list(METRICS)}")
    array = np.ascontiguousarray(matrix, dtype=np.float32)
    if array.ndim != 2 or array.shape[0] == 0 or array.shape[1] == 0:
        raise DataError(f"need a non-empty (chunks x dimensions) matrix, got shape {array.shape}")
    if not np.isfinite(array).all():
        raise DataError("chunk vectors contain NaN or infinity; re-run the embed stage")
    return _unit_rows(array) if metric == "cosine" else array


def _dense_query(query: QueryVector, dim: int, metric: str) -> Scores:
    """The query as float64, normalized for cosine (a zero query stays zero)."""
    if isinstance(query, SparseVector):
        raise DataError("this index holds dense vectors but the question vector is sparse")
    q = np.asarray(query, dtype=np.float64)
    if q.shape != (dim,):
        raise DataError(f"the question vector has shape {q.shape}, the index expects ({dim},)")
    if not np.isfinite(q).all():
        raise DataError("the question vector contains NaN or infinity")
    if metric == "cosine":
        norm = float(np.linalg.norm(q))
        if norm > 0:
            q = q / norm
    return q


def _row_blocks(n_rows: int, n_cols: int) -> Iterator[slice]:
    """Row ranges whose ``rows x n_cols`` float64 temporary stays within ``_BLOCK_BYTES``."""
    step = max(1, _BLOCK_BYTES // (8 * max(n_cols, 1)))
    for start in range(0, n_rows, step):
        yield slice(start, start + step)


def _row_sq_norms(matrix: NDArray[np.float32]) -> Scores:
    return np.sum(matrix.astype(np.float64) ** 2, axis=1)


def _dense_scores(matrix: NDArray[np.float32], sq_norms: Scores, q: Scores, metric: str) -> Scores:
    """cosine/dot: ``x . q`` per row; euclidean: ``-sqrt(sum((x - q)^2))`` per row.

    Both are elementwise operations summed row by row (not a BLAS matrix product), so a row's
    score does not depend on where it sits in the matrix and duplicates tie exactly. The
    distance is taken from the differences themselves, not from ``|x|^2 - 2 x.q + |q|^2``: that
    expansion cancels badly for long vectors, and an exact match would then score slightly below
    0 and could lose rank 1 to a near neighbour. Work is done a block of rows at a time, in C
    order, to bound the float64 temporary. ``sq_norms`` is unused here; cluster assignment
    (:func:`_sq_distances`) is what needs it.
    """
    out = np.empty(matrix.shape[0])
    for rows in _row_blocks(*matrix.shape):
        if metric == "euclidean":
            diff = np.subtract(matrix[rows], q, dtype=np.float64, order="C")
            out[rows] = 0.0 - np.sqrt(np.square(diff, out=diff).sum(axis=1))
        else:
            out[rows] = np.multiply(matrix[rows], q, order="C").sum(axis=1)
    return out


def _write_header(
    directory: Path, kind: str, metric: str, size: int, dim: int, parameters: dict[str, Any]
) -> None:
    header = {"kind": kind, "metric": metric, "size": size, "dim": dim, "parameters": parameters}
    (directory / INDEX_FILE).write_text(json.dumps(header, indent=2), encoding="utf-8")


# -- indexes -------------------------------------------------------------------------------------


class FlatIndex:
    """Exact search over a dense float32 matrix: every chunk is scored for every question.

    cosine stores unit-length rows and normalizes the question; dot stores rows as they are;
    euclidean returns the negated distance so that higher is still better.
    """

    kind = "flat"

    def __init__(self, vectors: NDArray[np.float32], metric: str) -> None:
        """``vectors`` must already be prepared for ``metric`` (use ``build``)."""
        self.metric = metric
        self.vectors = vectors
        self.size, self.dim = vectors.shape
        self._sq_norms = _row_sq_norms(vectors)

    @classmethod
    def build(cls, matrix: NDArray[np.float32], metric: str) -> FlatIndex:
        return cls(_check_dense(matrix, metric), metric)

    def search(self, query: QueryVector, top_k: int) -> tuple[Positions, Scores]:
        q = _dense_query(query, self.dim, self.metric)
        scores = _dense_scores(self.vectors, self._sq_norms, q, self.metric)
        return _top_k(np.arange(self.size, dtype=np.int64), scores, top_k)

    def save(self, directory: Path) -> None:
        _write_header(directory, self.kind, self.metric, self.size, self.dim, {})
        np.save(directory / "vectors.npy", self.vectors)


class InvertedIndex:
    """Sparse vectors as posting lists (one per term).

    A score is the sum, over the question's terms, of question weight times chunk weight. Chunks
    that share no term with the question (score 0) are not returned. cosine normalizes chunk rows
    before building and the question before searching.
    """

    kind = "inverted"

    def __init__(self, postings: CSCMatrix, metric: str) -> None:
        self.metric = metric
        self.postings = postings
        self.size, self.dim = postings.shape

    @classmethod
    def build(cls, matrix: CSRMatrix, metric: str) -> InvertedIndex:
        if metric not in ("cosine", "dot"):
            raise ConfigError(f"an inverted index supports cosine and dot, not {metric!r}")
        if matrix.shape[0] == 0:
            raise DataError("there are no chunk vectors to index")
        if not np.isfinite(matrix.data).all():
            raise DataError("chunk vectors contain NaN or infinity; re-run the embed stage")
        rows = matrix.normalized_rows() if metric == "cosine" else matrix
        return cls(rows.to_csc(), metric)

    def search(self, query: QueryVector, top_k: int) -> tuple[Positions, Scores]:
        if not isinstance(query, SparseVector):
            raise DataError("this index holds sparse vectors but the question vector is dense")
        if query.dim != self.dim:
            raise DataError(
                f"the question vector has {query.dim} dimensions, the index expects {self.dim}"
            )
        if self.metric == "cosine":
            norm = query.norm()
            if norm > 0:
                query = query.scaled(1.0 / norm)
        scores = self.postings.dot_sparse(query)
        matched = np.flatnonzero(scores).astype(np.int64)
        return _top_k(matched, scores[matched], top_k)

    def save(self, directory: Path) -> None:
        _write_header(directory, self.kind, self.metric, self.size, self.dim, {})
        self.postings.save(directory, "postings")


def _sq_distances(data: Scores, centroids: Scores) -> Scores:
    """Squared euclidean distance of every point (row) to every centroid (column):
    ``max(|x|^2 - 2 x.c + |c|^2, 0)``, one matrix product per block of rows.

    k-means assignment and ``IVFIndex`` probing both use this, so they follow the same rule.
    Equal centroids are computed once and copied, so they tie exactly (a BLAS product need not
    round equal columns alike) and the lowest centroid index wins.
    """
    unique, inverse = np.unique(centroids, axis=0, return_inverse=True)
    inverse = inverse.reshape(-1)
    centroid_sq = np.sum(unique**2, axis=1)
    out = np.empty((data.shape[0], centroids.shape[0]))
    for rows in _row_blocks(*data.shape):
        block = data[rows]
        squared = np.sum(block**2, axis=1)[:, None] - 2.0 * (block @ unique.T) + centroid_sq
        out[rows] = np.maximum(squared, 0.0)[:, inverse]
    return out


def _sq_distances_to_point(data: Scores, point: Scores) -> Scores:
    """``sum((x - p)^2)`` per row, subtracted directly so that a copy of ``p`` gives exactly 0."""
    out = np.empty(data.shape[0])
    for rows in _row_blocks(*data.shape):
        out[rows] = np.sum((data[rows] - point) ** 2, axis=1)
    return out


def _kmeans_plus_plus(data: Scores, k: int, rng: np.random.Generator) -> Scores:
    """k-means++ seeding: each next centre is drawn with probability proportional to the squared
    distance to the closest centre chosen so far."""
    n = data.shape[0]
    chosen = [int(rng.integers(n))]
    closest = _sq_distances_to_point(data, data[chosen[0]])
    while len(chosen) < k:
        total = float(closest.sum())
        if total > 0:
            pick = int(rng.choice(n, p=closest / total))
        else:  # every remaining point coincides with a centre
            pick = int(rng.choice(np.setdiff1d(np.arange(n), chosen)))
        chosen.append(pick)
        closest = np.minimum(closest, _sq_distances_to_point(data, data[pick]))
    return data[chosen].copy()


def _kmeans(data: Scores, k: int, iters: int, seed: int) -> tuple[Scores, Positions, int]:
    """Lloyd's algorithm. Returns (centroids, cluster of each point, assignment steps run).

    Stops when the assignments stop changing or after ``iters`` steps. A cluster left empty takes
    the point farthest from its own centroid (only from clusters that keep at least one point).

    When ``iters`` ends the loop before convergence, the centroids were updated after the last
    assignment, so some points no longer sit in the cluster of their nearest centroid. One more
    assignment against the final centroids repairs that; a cluster it leaves empty is dropped
    (fewer clusters than asked for). The search probes clusters by the same distance, so a
    stored vector then always probes its own cluster first.
    """
    rng = np.random.default_rng(seed)
    centroids = _kmeans_plus_plus(data, k, rng)
    assign = np.full(data.shape[0], -1, dtype=np.int64)
    steps = 0
    while steps < iters:
        steps += 1
        distances = _sq_distances(data, centroids)
        new = np.argmin(distances, axis=1).astype(np.int64)
        own = distances[np.arange(data.shape[0]), new]
        counts = np.bincount(new, minlength=k)
        for empty in np.flatnonzero(counts == 0):
            movable = np.where(counts[new] > 1, own, -1.0)
            far = int(np.argmax(movable))
            counts[new[far]] -= 1
            counts[empty] = 1
            new[far] = empty
            own[far] = 0.0
        if np.array_equal(new, assign):
            return centroids, assign, steps
        assign = new
        for c in range(k):
            centroids[c] = data[assign == c].mean(axis=0)
    assign = np.argmin(_sq_distances(data, centroids), axis=1).astype(np.int64)
    used = np.flatnonzero(np.bincount(assign, minlength=k))
    if used.size < k:
        renumbered = np.full(k, -1, dtype=np.int64)
        renumbered[used] = np.arange(used.size)
        centroids, assign = centroids[used], renumbered[assign]
    return centroids, assign, steps


class IVFIndex:
    """Inverted-file index: approximate nearest-neighbour search for dense vectors.

    Chunks are grouped by k-means (on unit vectors for cosine). A question is compared with the
    centroids, and only the members of the ``nprobe`` closest clusters are scored, exactly as
    ``FlatIndex`` would score them. With fewer probes than clusters it can miss true neighbours
    that sit in an unprobed cluster; with ``nprobe >= nlist`` the result equals ``FlatIndex``.

    "Closest" means smallest ``|q - c|^2`` for cosine (``q`` normalized to length 1) and for
    euclidean: the rule that assigns vectors to clusters, so a stored vector probes its own
    cluster first (also when ``iters`` stops k-means early: the members are then assigned once
    more against the final centroids). Ranking clusters by ``q . c`` instead would
    differ, because centroids of unit vectors have different lengths. ``dot`` has no matching
    assignment rule (k-means is euclidean): it ranks clusters by largest ``q . c``.
    """

    kind = "ivf"

    def __init__(
        self,
        vectors: NDArray[np.float32],
        metric: str,
        centroids: Scores,
        members: list[Positions],
        *,
        nprobe: int,
        iters: int,
        seed: int,
        iters_run: int,
    ) -> None:
        """``vectors`` must already be prepared for ``metric`` (use ``build``)."""
        self.metric = metric
        self.vectors = vectors
        self.size, self.dim = vectors.shape
        self.centroids = centroids
        self.members = members
        self.nlist = len(members)
        self.nprobe = nprobe
        self.iters = iters
        self.seed = seed
        self.iters_run = iters_run
        self._sq_norms = _row_sq_norms(vectors)
        self._max_centroid_sq = float((np.asarray(centroids, dtype=np.float64) ** 2).sum(1).max())

    @classmethod
    def build(
        cls,
        matrix: NDArray[np.float32],
        metric: str,
        *,
        nlist: int = IVF_DEFAULTS["nlist"],
        nprobe: int = IVF_DEFAULTS["nprobe"],
        iters: int = IVF_DEFAULTS["iters"],
        seed: int = IVF_DEFAULTS["seed"],
    ) -> IVFIndex:
        if min(nlist, nprobe, iters) < 1:
            raise ConfigError("nlist, nprobe and iters must be at least 1")
        vectors = _check_dense(matrix, metric)
        k = min(nlist, vectors.shape[0])
        centroids, assign, steps = _kmeans(vectors.astype(np.float64), k, iters, seed)
        members = [np.flatnonzero(assign == c).astype(np.int64) for c in range(centroids.shape[0])]
        return cls(
            vectors,
            metric,
            centroids,
            members,
            nprobe=nprobe,
            iters=iters,
            seed=seed,
            iters_run=steps,
        )

    def _probe(self, q: Scores) -> Positions:
        """Positions (ascending) of the members of the ``nprobe`` closest clusters, plus the
        clusters a stored vector equal or nearly equal to the question could be in.

        cosine and euclidean: a vector ``v`` with ``|v - q| <= s`` was assigned to the cluster
        ``j`` nearest to it, so for the cluster ``c`` nearest to ``q``:
        ``|q - c_j|^2 - |q - c|^2 <= 2 s |c_j - c|``. Every cluster within that bound is probed,
        with ``s`` = ``_NEAR`` times the length of ``q``. Copies of a vector, and vectors that
        differ only in the last float32 digits, are therefore found wherever the cluster border
        runs, and clusters whose centroids are equal are probed together. The bound depends on
        how far apart the two centroids are, not on how far the data lies from the origin.

        dot has no assignment rule to rely on; there, clusters whose closeness equals that of
        the last chosen one (up to rounding) are probed too.
        """
        if self.metric == "dot":
            closeness = (self.centroids * q).sum(axis=1)
            order = np.lexsort((np.arange(self.nlist), -closeness))
            chosen, rest = order[: self.nprobe], order[self.nprobe :]
            if rest.size:
                scale = max(float(np.abs(closeness).max()), float(q @ q))
                cutoff = closeness[chosen[-1]] - _TIE_RTOL * scale
                chosen = np.concatenate([chosen, rest[closeness[rest] >= cutoff]])
        else:
            distance = _sq_distances(q[None, :], self.centroids)[0]
            order = np.lexsort((np.arange(self.nlist), distance))
            chosen, rest = order[: self.nprobe], order[self.nprobe :]
            if rest.size:
                nearest = self.centroids[order[0]]
                gap = np.sqrt(((self.centroids[rest] - nearest) ** 2).sum(axis=1))
                length = float(np.sqrt(q @ q))
                # The last term covers the rounding of the distances themselves.
                rounding = 1e-12 * (float(q @ q) + self._max_centroid_sq)
                bound = 2.0 * _NEAR * length * gap + rounding
                near = distance[rest] - distance[order[0]] <= bound
                chosen = np.concatenate([chosen, rest[near]])
        return np.sort(np.concatenate([self.members[int(c)] for c in chosen]))

    def search(self, query: QueryVector, top_k: int) -> tuple[Positions, Scores]:
        q = _dense_query(query, self.dim, self.metric)
        positions = self._probe(q)
        scores = _dense_scores(self.vectors[positions], self._sq_norms[positions], q, self.metric)
        return _top_k(positions, scores, top_k)

    def save(self, directory: Path) -> None:
        parameters = {
            "nlist": self.nlist,
            "nprobe": self.nprobe,
            "iters": self.iters,
            "seed": self.seed,
            "kmeans_iters_run": self.iters_run,
        }
        _write_header(directory, self.kind, self.metric, self.size, self.dim, parameters)
        np.save(directory / "vectors.npy", self.vectors)
        np.save(directory / "centroids.npy", self.centroids)
        sizes = [m.size for m in self.members]
        np.save(directory / "members.npy", np.concatenate(self.members))
        np.save(directory / "member_indptr.npy", np.concatenate(([0], np.cumsum(sizes))))


def load_index(artifact_dir: Path) -> Index:
    """Restore the index an index-stage run wrote into ``artifact_dir``."""
    try:
        header = json.loads((artifact_dir / INDEX_FILE).read_text(encoding="utf-8"))
        kind, metric = header["kind"], header["metric"]
        if kind == "flat":
            return FlatIndex(np.load(artifact_dir / "vectors.npy"), metric)
        if kind == "inverted":
            return InvertedIndex(CSCMatrix.load(artifact_dir, "postings"), metric)
        if kind == "ivf":
            parameters = header["parameters"]
            flat = np.load(artifact_dir / "members.npy")
            indptr = np.load(artifact_dir / "member_indptr.npy")
            members = [flat[lo:hi] for lo, hi in zip(indptr[:-1], indptr[1:], strict=True)]
            return IVFIndex(
                np.load(artifact_dir / "vectors.npy"),
                metric,
                np.load(artifact_dir / "centroids.npy"),
                members,
                nprobe=parameters["nprobe"],
                iters=parameters["iters"],
                seed=parameters["seed"],
                iters_run=parameters["kmeans_iters_run"],
            )
    except (OSError, ValueError, KeyError) as exc:
        raise ArtifactError(f"cannot load the index in {artifact_dir}: {exc}") from exc
    raise ArtifactError(f"unknown index kind {kind!r} in {artifact_dir}")


# -- stage ---------------------------------------------------------------------------------------


def run(ctx: StageContext) -> None:
    """Build the configured index over the chunk vectors and write it to ``ctx.out_dir``."""
    embedding = embed.load_embedding(ctx.inputs["embedding"].path)
    vectors = embedding.vectors
    is_sparse = isinstance(vectors, CSRMatrix)
    size = vectors.shape[0]
    if size == 0:
        raise DataError("the embedding holds no vectors; check the parse and chunk outputs")
    if size != len(embedding.chunk_ids):
        raise DataError(
            f"the embedding has {size} vectors for {len(embedding.chunk_ids)} chunk ids; "
            "re-run the embed stage"
        )

    kind = ctx.config["kind"]
    if kind == "auto":
        kind = "inverted" if is_sparse else "flat"
    metric = ctx.config["metric"]
    if metric == "auto":
        metric = embedding.embedder.metric

    index: FlatIndex | InvertedIndex | IVFIndex
    if isinstance(vectors, CSRMatrix):
        if kind != "inverted":
            raise ConfigError(
                f"index kind {kind!r} needs dense vectors, but this embedder is sparse; "
                "use kind 'inverted' or 'auto'"
            )
        if metric == "euclidean":
            raise ConfigError("euclidean is not available for sparse vectors; use cosine or dot")
        index = InvertedIndex.build(vectors, metric)
    elif kind == "inverted":
        raise ConfigError(
            "index kind 'inverted' needs sparse vectors, but this embedder is dense; "
            "use kind 'flat', 'ivf' or 'auto'"
        )
    elif kind == "ivf":
        index = IVFIndex.build(vectors, metric, **{k: ctx.config[k] for k in IVF_DEFAULTS})
    else:
        index = FlatIndex.build(vectors, metric)

    index.save(ctx.out_dir)
    ctx.stats.update(kind=index.kind, metric=index.metric, size=index.size, dim=index.dim)
    if isinstance(index, IVFIndex):
        sizes = [int(m.size) for m in index.members]
        ctx.stats.update(
            nlist=index.nlist,
            min_cluster=min(sizes),
            max_cluster=max(sizes),
            kmeans_iters_run=index.iters_run,
        )
