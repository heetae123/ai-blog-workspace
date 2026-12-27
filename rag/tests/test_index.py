from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from aibw_rag.core.errors import ArtifactError, ConfigError, DataError
from aibw_rag.core.protocols import Index
from aibw_rag.core.sparse import CSRMatrix, SparseVector
from aibw_rag.stages.index import (
    FlatIndex,
    InvertedIndex,
    IVFIndex,
    load_index,
    normalize_config,
)

METRICS = ("cosine", "dot", "euclidean")


def random_dense(n: int, d: int, seed: int) -> np.ndarray:
    return np.random.default_rng(seed).standard_normal((n, d)).astype(np.float32)


def reference(matrix: np.ndarray, q: np.ndarray, metric: str) -> np.ndarray:
    """Brute-force scores in float64, one row at a time."""
    out = []
    for row in matrix.astype(np.float64):
        x, y = row, q.astype(np.float64)
        if metric == "euclidean":
            out.append(-np.linalg.norm(x - y))
            continue
        if metric == "cosine":
            nx, ny = np.linalg.norm(x), np.linalg.norm(y)
            x = x / nx if nx else x
            y = y / ny if ny else y
        out.append(float(np.dot(x, y)))
    return np.asarray(out)


def brute_top(scores: np.ndarray, k: int) -> list[int]:
    return sorted(range(len(scores)), key=lambda i: (-scores[i], i))[:k]


def sparse(values: list[float]) -> SparseVector:
    return SparseVector.from_pairs(dict(enumerate(values)), len(values))


def assert_same(a: Index, b: Index, query: np.ndarray | SparseVector, k: int) -> None:
    pa, sa = a.search(query, k)
    pb, sb = b.search(query, k)
    np.testing.assert_array_equal(pa, pb)
    np.testing.assert_array_equal(sa, sb)


# -- flat ----------------------------------------------------------------------------------------


@pytest.mark.parametrize("metric", METRICS)
def test_flat_matches_brute_force(metric: str) -> None:
    matrix = random_dense(200, 12, seed=1)
    index = FlatIndex.build(matrix, metric)
    assert isinstance(index, Index)
    for q in random_dense(10, 12, seed=2):
        positions, scores = index.search(q, 15)
        expected = reference(matrix, q, metric)
        assert positions.tolist() == brute_top(expected, 15)
        np.testing.assert_allclose(scores, expected[positions], atol=1e-6)
        assert positions.dtype == np.int64 and scores.dtype == np.float64


def test_flat_hand_computed_euclidean() -> None:
    index = FlatIndex.build(np.array([[0, 0], [3, 4], [6, 8]], np.float32), "euclidean")
    positions, scores = index.search(np.array([3, 4], np.float32), 3)
    assert positions.tolist() == [1, 0, 2]  # rows 0 and 2 are both 5 away
    assert scores.tolist() == [0.0, -5.0, -5.0]


def test_flat_zero_vectors_under_cosine() -> None:
    matrix = np.array([[0, 0], [2, 0], [-1, 0]], np.float32)
    index = FlatIndex.build(matrix, "cosine")
    positions, scores = index.search(np.array([5, 0], np.float32), 3)
    assert positions.tolist() == [1, 0, 2]
    assert scores.tolist() == [1.0, 0.0, -1.0]
    positions, scores = index.search(np.zeros(2, np.float32), 3)
    assert positions.tolist() == [0, 1, 2]
    assert scores.tolist() == [0.0, 0.0, 0.0]


@pytest.mark.parametrize("metric", METRICS)
def test_flat_exact_ties_also_at_the_cut(metric: str) -> None:
    matrix = random_dense(41, 7, seed=3)
    q = random_dense(1, 7, seed=4)[0]
    matrix[[2, 9, 17, 40]] = q  # four identical best vectors (for dot: scaled up)
    if metric == "dot":
        matrix[[2, 9, 17, 40]] = q * 10
    index = FlatIndex.build(matrix, metric)
    for k in (1, 2, 3, 4):
        positions, scores = index.search(q, k)
        assert positions.tolist() == [2, 9, 17, 40][:k]
        assert len(set(scores.tolist())) == 1


def test_flat_top_k_larger_than_size_and_invalid() -> None:
    index = FlatIndex.build(random_dense(3, 4, seed=0), "dot")
    positions, _ = index.search(np.ones(4, np.float32), 100)
    assert sorted(positions.tolist()) == [0, 1, 2]
    with pytest.raises(ValueError):
        index.search(np.ones(4, np.float32), 0)


def test_flat_rejects_bad_input() -> None:
    with pytest.raises(DataError):
        FlatIndex.build(np.zeros((0, 3), np.float32), "dot")
    with pytest.raises(DataError):
        FlatIndex.build(np.array([[np.nan, 1.0]], np.float32), "dot")
    index = FlatIndex.build(random_dense(3, 4, seed=0), "dot")
    with pytest.raises(DataError):
        index.search(np.ones(5, np.float32), 1)
    with pytest.raises(DataError):
        index.search(sparse([1, 0, 0, 0]), 1)


def test_flat_blocked_scores_are_bit_identical_to_one_product() -> None:
    """2048 dimensions give 512 rows per 8 MiB block, so 1100 rows span three blocks."""
    matrix = random_dense(1100, 2048, seed=20)
    q = random_dense(1, 2048, seed=21)[0].astype(np.float64)
    same = [0, 511, 512, 1023, 1024, 1099]  # both sides of each block boundary
    matrix[same] = matrix[0]
    expected = (matrix * q).sum(axis=1)
    index = FlatIndex.build(matrix, "dot")
    positions, scores = index.search(q.astype(np.float32), 1100)
    np.testing.assert_array_equal(scores, expected[positions])
    assert len(set(expected[same].tolist())) == 1
    strided = np.repeat(matrix, 2, axis=1)[:, ::2]  # the same values, not contiguous in memory
    assert not strided.flags.c_contiguous
    other = FlatIndex(strided, "dot").search(q.astype(np.float32), 1100)
    np.testing.assert_array_equal(other[0], positions)
    np.testing.assert_array_equal(other[1], scores)


# -- inverted ------------------------------------------------------------------------------------


@pytest.mark.parametrize("metric", ["dot", "cosine"])
def test_inverted_matches_dense_reference(metric: str) -> None:
    rng = np.random.default_rng(5)
    dense = (rng.random((80, 30)) * (rng.random((80, 30)) < 0.1)).astype(np.float32)
    index = InvertedIndex.build(CSRMatrix.from_dense(dense), metric)
    assert isinstance(index, Index)
    for _ in range(20):
        q = (rng.random(30) * (rng.random(30) < 0.15)).astype(np.float32)
        positions, scores = index.search(sparse(q.tolist()), 10)
        expected = reference(dense, q, metric)
        matched = [i for i in range(80) if np.any((dense[i] != 0) & (q != 0))]
        want = sorted(matched, key=lambda i: (-expected[i], i))[:10]
        assert positions.tolist() == want
        np.testing.assert_allclose(scores, expected[want], atol=1e-6)


def test_inverted_untouched_rows_unknown_terms_and_ties() -> None:
    matrix = CSRMatrix.from_dense(
        np.array([[0, 0, 1], [2, 0, 0], [0, 0, 0], [2, 0, 0]], np.float32)
    )
    index = InvertedIndex.build(matrix, "dot")
    positions, scores = index.search(sparse([1, 0, 0]), 10)
    assert positions.tolist() == [1, 3]
    assert scores.tolist() == [2.0, 2.0]
    assert index.search(sparse([1, 0, 0]), 1)[0].tolist() == [1]
    for query in (sparse([0, 1, 0]), sparse([0, 0, 0])):  # a term no chunk has; no term at all
        positions, scores = index.search(query, 5)
        assert positions.size == 0 and scores.size == 0


def test_inverted_rejects_bad_input() -> None:
    matrix = CSRMatrix.from_dense(np.eye(3, dtype=np.float32))
    with pytest.raises(ConfigError):
        InvertedIndex.build(matrix, "euclidean")
    with pytest.raises(DataError):
        InvertedIndex.build(CSRMatrix.from_rows([], 3), "dot")
    index = InvertedIndex.build(matrix, "dot")
    with pytest.raises(DataError):
        index.search(np.ones(3, np.float32), 1)
    with pytest.raises(DataError):
        index.search(sparse([1, 0]), 1)


# -- ivf -----------------------------------------------------------------------------------------


@pytest.mark.parametrize("metric", METRICS)
def test_ivf_with_all_probes_equals_flat(metric: str) -> None:
    matrix = random_dense(150, 9, seed=6)
    matrix[77] = matrix[3]  # a tie that may land anywhere
    flat = FlatIndex.build(matrix, metric)
    for nprobe in (8, 100):
        ivf = IVFIndex.build(matrix, metric, nlist=8, nprobe=nprobe)
        assert isinstance(ivf, Index)
        for q in [*random_dense(10, 9, seed=7), matrix[3]]:
            assert_same(ivf, flat, q, 20)


def test_ivf_members_partition_the_vectors_and_seed_is_reproducible() -> None:
    matrix = random_dense(120, 6, seed=8)
    a = IVFIndex.build(matrix, "cosine", nlist=7, seed=11)
    b = IVFIndex.build(matrix, "cosine", nlist=7, seed=11)
    np.testing.assert_array_equal(a.centroids, b.centroids)
    for x, y in zip(a.members, b.members, strict=True):
        np.testing.assert_array_equal(x, y)
    assert sorted(np.concatenate(a.members).tolist()) == list(range(120))
    assert min(m.size for m in a.members) >= 1
    assert 1 <= a.iters_run <= 20


def test_ivf_converged_clusters_are_nearest_centroid_and_iters_is_a_limit() -> None:
    matrix = random_dense(100, 3, seed=9)
    index = IVFIndex.build(matrix, "euclidean", nlist=4, iters=100)
    assert index.iters_run < 100
    distances = np.linalg.norm(matrix[:, None, :] - index.centroids[None], axis=2)
    for cluster, members in enumerate(index.members):
        assert (distances[members].argmin(axis=1) == cluster).all()
        np.testing.assert_allclose(index.centroids[cluster], matrix[members].mean(axis=0), 1e-6)
    assert IVFIndex.build(matrix, "euclidean", nlist=4, iters=1).iters_run == 1


def test_ivf_nlist_capped_and_duplicate_points_leave_no_empty_cluster() -> None:
    assert IVFIndex.build(random_dense(5, 4, seed=0), "dot", nlist=16).nlist == 5
    index = IVFIndex.build(np.ones((6, 3), np.float32), "euclidean", nlist=3, nprobe=3)
    assert index.nlist == 3
    assert min(m.size for m in index.members) >= 1
    assert index.search(np.ones(3, np.float32), 4)[0].tolist() == [0, 1, 2, 3]


@pytest.mark.parametrize("metric", ["cosine", "euclidean"])
def test_ivf_copies_of_a_vector_are_all_found_with_one_probe(metric: str) -> None:
    # With more clusters than distinct vectors the copies are spread over clusters with equal
    # centroids; one probe used to reach a single copy. Tied clusters are now probed together.
    matrix = np.array([[1, 0], [1, 0], [1, 0], [0, 1]], np.float32)
    index = IVFIndex.build(matrix, metric, nlist=4, nprobe=1)
    flat = FlatIndex.build(matrix, metric)
    for row in matrix:
        assert (
            index.search(row, 3)[0].tolist()[:3]
            == flat.search(row, 4)[0].tolist()[: len(index.search(row, 3)[0])]
        )
    assert index.search(matrix[0], 4)[0].tolist() == [0, 1, 2]


@pytest.mark.parametrize("metric", METRICS)
def test_ivf_recall_on_separated_blobs(metric: str) -> None:
    """Eight tight blobs (50 points each) around orthogonal directions of length 10, noise 0.3.

    A query's ten true neighbours lie in its own blob, so if k-means recovers the blobs, one probe
    finds all of them. 0.95 is asserted rather than 1.0 to leave room for a single badly seeded
    split, which would still be a working index.
    """
    rng = np.random.default_rng(10)
    centers = np.eye(8, 16) * 10
    matrix = np.repeat(centers, 50, axis=0) + rng.normal(0, 0.3, (400, 16))
    matrix = matrix.astype(np.float32)
    queries = (centers + rng.normal(0, 0.3, (8, 16))).astype(np.float32)
    flat = FlatIndex.build(matrix, metric)
    ivf = IVFIndex.build(matrix, metric, nlist=8, nprobe=1)
    found = sum(
        len(set(flat.search(q, 10)[0].tolist()) & set(ivf.search(q, 10)[0].tolist()))
        for q in queries
    )
    assert found / 80 >= 0.95


def test_ivf_cosine_single_probe_finds_every_stored_vector() -> None:
    """A tight topic and a wide topic: their centroids (means of unit vectors) differ in length,
    so ranking clusters by ``q . c`` would not follow the k-means assignment by distance."""
    rng = np.random.default_rng(0)
    axes = np.eye(16)
    tight = axes[0] + 0.05 * rng.standard_normal((200, 16))
    wide = axes[1] + 0.6 * rng.standard_normal((200, 16))
    matrix = np.vstack([tight, wide]).astype(np.float32)
    index = IVFIndex.build(matrix, "cosine", nlist=8, nprobe=1, iters=100)
    assert index.iters_run < 100  # converged: assignments are nearest to the final centroids
    lengths = np.linalg.norm(index.centroids, axis=1)
    assert lengths.max() - lengths.min() > 0.1
    missed = [i for i, row in enumerate(matrix) if index.search(row, 1)[0].tolist() != [i]]
    assert missed == []

    # Stopped early (not converged): members are still those nearest to the final centroids.
    early = IVFIndex.build(matrix, "cosine", nlist=8, nprobe=1, iters=2)
    assert early.iters_run == 2
    assert [i for i, row in enumerate(matrix) if early.search(row, 1)[0].tolist() != [i]] == []
    assert sorted(np.concatenate(early.members).tolist()) == list(range(len(matrix)))


def test_ivf_clusters_with_equal_centroids_are_probed_together() -> None:
    vectors = random_dense(4, 3, seed=22)
    centroids = np.tile(np.array([0.1, 0.2, 0.3]), (3, 1))
    members = [np.array([2], np.int64), np.array([0, 3], np.int64), np.array([1], np.int64)]
    for metric in ("cosine", "euclidean", "dot"):
        index = IVFIndex(
            vectors, metric, centroids, members, nprobe=1, iters=1, seed=0, iters_run=1
        )
        found = index.search(np.ones(3, np.float32), 4)[0].tolist()
        assert (
            found == FlatIndex.build(vectors, metric).search(np.ones(3, np.float32), 4)[0].tolist()
        )


@pytest.mark.parametrize("metric", ["cosine", "euclidean"])
def test_ivf_finds_copies_that_differ_only_in_the_last_float_digit(metric: str) -> None:
    """Texts that are the same, embedded twice, can differ by one float32 step (LSA does this).
    Such vectors are distinct for a cluster count but not for a distance, so they can land in
    clusters whose centroids are equal up to rounding."""
    rng = np.random.default_rng(3)
    missed = 0
    for trial in range(60):
        base = rng.standard_normal((int(rng.integers(3, 10)), 8)).astype(np.float32)
        near = np.nextafter(base, np.float32(np.inf))
        matrix = np.concatenate([base, base, near])
        index = IVFIndex.build(matrix, metric, nlist=16, nprobe=1, seed=trial)
        for row in range(matrix.shape[0]):
            positions, _ = index.search(matrix[row], matrix.shape[0])
            twins = {row % base.shape[0] + i * base.shape[0] for i in range(3)}
            missed += not twins <= set(positions.tolist())
    assert missed == 0


def test_ivf_single_probe_only_returns_one_cluster() -> None:
    matrix = random_dense(60, 5, seed=12)
    index = IVFIndex.build(matrix, "dot", nlist=6, nprobe=1)
    positions, _ = index.search(matrix[0], 60)
    assert any(set(positions.tolist()) == set(m.tolist()) for m in index.members)
    assert positions.size < 60


# -- persistence and settings ---------------------------------------------------------------------


@pytest.mark.parametrize("metric", METRICS)
@pytest.mark.parametrize("kind", ["flat", "ivf"])
def test_dense_round_trip(tmp_path: Path, kind: str, metric: str) -> None:
    matrix = random_dense(90, 8, seed=13)
    built: FlatIndex | IVFIndex
    if kind == "flat":
        built = FlatIndex.build(matrix, metric)
    else:
        built = IVFIndex.build(matrix, metric, nlist=5, nprobe=2)
    built.save(tmp_path)
    loaded = load_index(tmp_path)
    assert (loaded.kind, loaded.metric, loaded.size) == (kind, metric, 90)
    for q in random_dense(10, 8, seed=14):
        assert_same(built, loaded, q, 12)


@pytest.mark.parametrize("metric", ["cosine", "dot"])
def test_inverted_round_trip(tmp_path: Path, metric: str) -> None:
    rng = np.random.default_rng(15)
    dense = (rng.random((40, 12)) * (rng.random((40, 12)) < 0.3)).astype(np.float32)
    built = InvertedIndex.build(CSRMatrix.from_dense(dense), metric)
    built.save(tmp_path)
    loaded = load_index(tmp_path)
    assert (loaded.kind, loaded.metric, loaded.size) == ("inverted", metric, 40)
    for row in dense[:10]:
        assert_same(built, loaded, sparse(row.tolist()), 7)


def test_load_index_reports_a_missing_or_broken_folder(tmp_path: Path) -> None:
    with pytest.raises(ArtifactError):
        load_index(tmp_path)
    (tmp_path / "index.json").write_text('{"kind": "tree", "metric": "dot"}', encoding="utf-8")
    with pytest.raises(ArtifactError):
        load_index(tmp_path)


def test_normalize_config_defaults_and_ivf_keys() -> None:
    assert normalize_config({}) == {"kind": "auto", "metric": "auto"}
    assert normalize_config({"kind": "ivf", "nprobe": 2}) == {
        "kind": "ivf",
        "metric": "auto",
        "nlist": 16,
        "nprobe": 2,
        "iters": 20,
        "seed": 0,
    }


@pytest.mark.parametrize(
    "raw",
    [
        {"kind": "hnsw"},
        {"metric": "manhattan"},
        {"nlist": 4},
        {"kind": "flat", "nprobe": 2},
        {"kind": "ivf", "nlist": 0},
        {"kind": "ivf", "nprobe": 0},
        {"kind": "ivf", "iters": 0},
        {"kind": "ivf", "seed": -1},
        {"kind": "ivf", "nlist": 2.5},
        {"unknown": 1},
    ],
)
def test_normalize_config_rejects(raw: dict[str, object]) -> None:
    with pytest.raises(ConfigError):
        normalize_config(raw)


@pytest.mark.parametrize("kind", ["flat", "ivf"])
def test_euclidean_exact_match_scores_zero_and_ranks_first(kind: str) -> None:
    # Long vectors with a neighbour one float32 step away: the expanded form
    # |x|^2 - 2 x.q + |q|^2 loses the exact match to rounding.
    rng = np.random.default_rng(5)
    base = (rng.standard_normal((200, 16)) * 1000).astype(np.float32)
    near = np.nextafter(base, np.float32(np.inf))
    matrix = np.concatenate([base, near])
    index = (
        FlatIndex.build(matrix, "euclidean")
        if kind == "flat"
        else IVFIndex.build(matrix, "euclidean", nlist=4, nprobe=4)
    )
    for row in range(0, 400, 7):
        positions, scores = index.search(matrix[row], 2)
        assert positions[0] == row and scores[0] == 0.0, row


def test_ivf_stopped_after_one_step_still_finds_every_stored_vector() -> None:
    """Once the last assignment was thrown away when it left a cluster empty, and members stayed
    in clusters whose centroid was not their nearest: 4 of these 17 vectors could not find
    themselves. Now the empty cluster is dropped."""
    matrix = np.array(
        [
            [0.8884111046791077, -0.2366778552532196], [-14.150524139404297, -10.835853576660156],
            [0.7748966813087463, -0.5287409424781799], [-7.318603515625, 1.3635197877883911],
            [0.5239642262458801, 0.1558929830789566], [-1.3504886627197266, 0.45097586512565613],
            [-0.021366987377405167, -1.2061911821365356], [-143.7823028564453, 2.674286365509033],
            [-170.7279510498047, 44.43974685668945], [-1.3472322225570679, -21.9078311920166],
            [-247.66455078125, 92.49934387207031], [-0.31200647354125977, -1.0847822427749634],
            [-33.70558166503906, -67.05661010742188], [-0.6609267592430115, -1.029250144958496],
            [-13.111751556396484, 6.4657111167907715], [6.738554954528809, 4.445034503936768],
            [-0.39348670840263367, 0.8272202610969543],
        ],
        dtype=np.float32,
    )  # fmt: skip
    index = IVFIndex.build(matrix, "euclidean", nlist=3, nprobe=1, iters=1, seed=872)
    assert index.nlist == 2 and all(m.size for m in index.members)
    assert sorted(np.concatenate(index.members).tolist()) == list(range(17))
    for i in range(17):
        assert i in index.search(matrix[i], 17)[0]
    # Saved and loaded with the smaller number of clusters.
    for iters in (2, 20):
        again = IVFIndex.build(matrix, "euclidean", nlist=3, nprobe=1, iters=iters, seed=872)
        assert all(i in again.search(matrix[i], 17)[0] for i in range(17))


@pytest.mark.parametrize("metric", ["euclidean", "cosine"])
def test_ivf_probing_does_not_depend_on_where_the_data_lies(metric: str) -> None:
    """The bound for nearly equal vectors once grew with the distance from the origin: data
    shifted by 1000 was scanned completely whatever ``nprobe`` said."""
    base = random_dense(2000, 6, seed=3)
    shares = []
    for offset in (0.0, 1000.0):
        matrix = (base + offset).astype(np.float32)
        index = IVFIndex.build(matrix, metric, nlist=16, nprobe=1)
        probed = [index.search(matrix[i], 2000)[0].size for i in range(0, 2000, 20)]
        shares.append(float(np.mean(probed)) / 2000)
        copies = np.concatenate([matrix, np.nextafter(matrix[:50], np.float32(np.inf))])
        index = IVFIndex.build(copies, metric, nlist=16, nprobe=1)
        for i in range(50):  # a vector and its float32 neighbour find each other
            assert {i, 2000 + i} <= set(index.search(copies[i], 2050)[0])
            assert {i, 2000 + i} <= set(index.search(copies[2000 + i], 2050)[0])
    assert shares[0] < 0.2 and shares[1] < 0.2
