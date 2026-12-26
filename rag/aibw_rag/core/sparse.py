"""Sparse vectors and matrices on plain NumPy arrays (no SciPy).

``CSRMatrix`` stores rows (one row per chunk): good for "the vector of chunk i". ``CSCMatrix``
stores columns (one column per term): the inverted index, good for "which chunks contain term t
and with what weight". Products with dense matrices are what randomized SVD (LSA) needs.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from numpy.typing import NDArray

FloatArray = NDArray[np.float32]
IntArray = NDArray[np.int32]


@dataclass(frozen=True)
class SparseVector:
    """Non-zero entries of a vector of length ``dim``; ``indices`` strictly increasing."""

    indices: IntArray
    values: FloatArray
    dim: int

    @classmethod
    def from_pairs(cls, pairs: dict[int, float], dim: int) -> SparseVector:
        idx = np.fromiter(sorted(pairs), dtype=np.int32, count=len(pairs))
        val = np.fromiter((pairs[int(i)] for i in idx), dtype=np.float32, count=len(pairs))
        keep = val != 0
        return cls(idx[keep], val[keep], dim)

    def norm(self) -> float:
        return float(np.sqrt(np.sum(self.values.astype(np.float64) ** 2)))

    def scaled(self, factor: float) -> SparseVector:
        return SparseVector(self.indices, (self.values * factor).astype(np.float32), self.dim)

    def to_dense(self) -> FloatArray:
        out = np.zeros(self.dim, dtype=np.float32)
        out[self.indices] = self.values
        return out

    def dot(self, other: SparseVector) -> float:
        if self.dim != other.dim:
            raise ValueError("sparse vectors have different dimensions")
        _, ia, ib = np.intersect1d(
            self.indices, other.indices, assume_unique=True, return_indices=True
        )
        return float(np.dot(self.values[ia].astype(np.float64), other.values[ib]))


class CSRMatrix:
    """Compressed sparse rows. Row ``i`` owns ``data[indptr[i]:indptr[i+1]]`` and the matching
    column numbers in ``indices`` (strictly increasing inside a row)."""

    def __init__(
        self,
        data: NDArray[np.floating],
        indices: NDArray[np.integer],
        indptr: NDArray[np.integer],
        shape: tuple[int, int],
    ) -> None:
        self.data: FloatArray = np.ascontiguousarray(data, dtype=np.float32)
        self.indices: IntArray = np.ascontiguousarray(indices, dtype=np.int32)
        self.indptr: NDArray[np.int64] = np.ascontiguousarray(indptr, dtype=np.int64)
        self.shape = (int(shape[0]), int(shape[1]))
        if self.indptr.shape != (self.shape[0] + 1,) or self.indptr[0] != 0:
            raise ValueError("indptr must have n_rows + 1 entries and start at 0")
        if self.indptr[-1] != self.data.size or self.data.size != self.indices.size:
            raise ValueError("data, indices and indptr disagree on the number of entries")
        if np.any(np.diff(self.indptr) < 0):
            raise ValueError("indptr must not decrease")
        if self.indices.size and (self.indices.min() < 0 or self.indices.max() >= self.shape[1]):
            raise ValueError("a column index is outside the matrix")

    # -- construction ------------------------------------------------------------------------

    @classmethod
    def from_coo(
        cls,
        rows: NDArray[np.integer],
        cols: NDArray[np.integer],
        values: NDArray[np.floating],
        shape: tuple[int, int],
    ) -> CSRMatrix:
        """Build from (row, column, value) triples. Repeated positions are summed and explicit
        zeros dropped. Triples that are in order already (by row, then column) need less memory."""
        rows = np.asarray(rows, dtype=np.int64)
        cols = np.asarray(cols, dtype=np.int64)
        vals = np.asarray(values, dtype=np.float64)
        n_rows, n_cols = int(shape[0]), int(shape[1])
        if rows.size:
            if rows.min() < 0 or rows.max() >= n_rows or cols.min() < 0 or cols.max() >= n_cols:
                raise ValueError("an entry is outside the matrix")
            flat = rows * n_cols + cols
            if not np.all(flat[1:] > flat[:-1]):
                unique, inverse = np.unique(flat, return_inverse=True)
                vals = np.bincount(inverse, weights=vals, minlength=unique.size)
                rows, cols = unique // n_cols, unique % n_cols
            keep = vals != 0
            if not np.all(keep):
                rows, cols, vals = rows[keep], cols[keep], vals[keep]
        counts = np.bincount(rows, minlength=n_rows) if rows.size else np.zeros(n_rows, np.int64)
        indptr = np.concatenate(([0], np.cumsum(counts)))
        return cls(vals, cols, indptr, (n_rows, n_cols))

    @classmethod
    def from_rows(cls, rows: Sequence[SparseVector], n_cols: int) -> CSRMatrix:
        counts = np.fromiter((r.indices.size for r in rows), dtype=np.int64, count=len(rows))
        indptr = np.concatenate(([0], np.cumsum(counts)))
        if rows:
            data = np.concatenate([r.values for r in rows])
            indices = np.concatenate([r.indices for r in rows])
        else:
            data, indices = np.zeros(0, np.float32), np.zeros(0, np.int32)
        return cls(data, indices, indptr, (len(rows), n_cols))

    @classmethod
    def from_dense(cls, dense: NDArray[np.floating]) -> CSRMatrix:
        rows, cols = np.nonzero(dense)
        return cls.from_coo(rows, cols, dense[rows, cols], (dense.shape[0], dense.shape[1]))

    # -- access ------------------------------------------------------------------------------

    @property
    def nnz(self) -> int:
        return int(self.data.size)

    def row(self, i: int) -> SparseVector:
        lo, hi = int(self.indptr[i]), int(self.indptr[i + 1])
        return SparseVector(self.indices[lo:hi], self.data[lo:hi], self.shape[1])

    def take_rows(self, rows: Sequence[int] | NDArray[np.integer]) -> CSRMatrix:
        picked = [self.row(int(i)) for i in rows]
        return CSRMatrix.from_rows(picked, self.shape[1])

    def to_dense(self) -> FloatArray:
        out = np.zeros(self.shape, dtype=np.float32)
        out[self._row_ids(), self.indices] = self.data
        return out

    def _row_ids(self) -> NDArray[np.int64]:
        return np.repeat(np.arange(self.shape[0], dtype=np.int64), np.diff(self.indptr))

    # -- arithmetic --------------------------------------------------------------------------

    def row_norms(self) -> NDArray[np.float64]:
        squares = self.data.astype(np.float64) ** 2
        return np.sqrt(np.bincount(self._row_ids(), weights=squares, minlength=self.shape[0]))

    def scale_rows(self, factors: NDArray[np.floating]) -> CSRMatrix:
        factors = np.asarray(factors, dtype=np.float64)
        if factors.shape != (self.shape[0],):
            raise ValueError("need one factor per row")
        return CSRMatrix(
            self.data * factors[self._row_ids()], self.indices, self.indptr, self.shape
        )

    def normalized_rows(self) -> CSRMatrix:
        """Rows scaled to length 1; all-zero rows stay zero."""
        norms = self.row_norms()
        return self.scale_rows(np.divide(1.0, norms, out=np.zeros_like(norms), where=norms > 0))

    def dot_dense(self, x: NDArray[np.floating]) -> NDArray[np.float64]:
        """``A @ x`` for dense ``x`` of shape (n_cols,) or (n_cols, k)."""
        x = np.asarray(x, dtype=np.float64)
        single = x.ndim == 1
        x2 = x[:, None] if single else x
        if x2.shape[0] != self.shape[1]:
            raise ValueError("x has the wrong number of rows")
        row_ids = self._row_ids()
        data = self.data.astype(np.float64)
        out = np.empty((self.shape[0], x2.shape[1]), dtype=np.float64)
        for j in range(x2.shape[1]):
            weights = data * x2[self.indices, j]
            out[:, j] = np.bincount(row_ids, weights=weights, minlength=self.shape[0])
        return out[:, 0] if single else out

    def rdot_dense(self, y: NDArray[np.floating]) -> NDArray[np.float64]:
        """``A.T @ y`` for dense ``y`` of shape (n_rows,) or (n_rows, k)."""
        y = np.asarray(y, dtype=np.float64)
        single = y.ndim == 1
        y2 = y[:, None] if single else y
        if y2.shape[0] != self.shape[0]:
            raise ValueError("y has the wrong number of rows")
        row_ids = self._row_ids()
        data = self.data.astype(np.float64)
        out = np.empty((self.shape[1], y2.shape[1]), dtype=np.float64)
        for j in range(y2.shape[1]):
            weights = data * y2[row_ids, j]
            out[:, j] = np.bincount(self.indices, weights=weights, minlength=self.shape[1])
        return out[:, 0] if single else out

    def dot_sparse(self, v: SparseVector) -> NDArray[np.float64]:
        """``A @ v`` for a sparse vector, by scanning rows (reference; the inverted index in
        ``CSCMatrix.dot_sparse`` gives the same numbers faster)."""
        if v.dim != self.shape[1]:
            raise ValueError("vector has the wrong dimension")
        dense = np.zeros(self.shape[1], dtype=np.float64)
        dense[v.indices] = v.values
        return self.dot_dense(dense)

    def to_csc(self) -> CSCMatrix:
        order = np.argsort(self.indices, kind="stable")
        counts = np.bincount(self.indices, minlength=self.shape[1])
        indptr = np.concatenate(([0], np.cumsum(counts)))
        return CSCMatrix(self.data[order], self._row_ids()[order], indptr, self.shape)

    # -- files -------------------------------------------------------------------------------

    def save(self, directory: Path, prefix: str) -> None:
        np.save(directory / f"{prefix}_data.npy", self.data)
        np.save(directory / f"{prefix}_indices.npy", self.indices)
        np.save(directory / f"{prefix}_indptr.npy", self.indptr)
        np.save(directory / f"{prefix}_shape.npy", np.asarray(self.shape, dtype=np.int64))

    @classmethod
    def load(cls, directory: Path, prefix: str) -> CSRMatrix:
        shape = np.load(directory / f"{prefix}_shape.npy")
        return cls(
            np.load(directory / f"{prefix}_data.npy"),
            np.load(directory / f"{prefix}_indices.npy"),
            np.load(directory / f"{prefix}_indptr.npy"),
            (int(shape[0]), int(shape[1])),
        )


class CSCMatrix:
    """Compressed sparse columns: column ``t`` owns ``data[indptr[t]:indptr[t+1]]`` and the
    matching row numbers in ``indices`` (increasing). With rows = chunks and columns = terms,
    a column is the posting list of a term."""

    def __init__(
        self,
        data: NDArray[np.floating],
        indices: NDArray[np.integer],
        indptr: NDArray[np.integer],
        shape: tuple[int, int],
    ) -> None:
        self.data: FloatArray = np.ascontiguousarray(data, dtype=np.float32)
        self.indices: IntArray = np.ascontiguousarray(indices, dtype=np.int32)
        self.indptr: NDArray[np.int64] = np.ascontiguousarray(indptr, dtype=np.int64)
        self.shape = (int(shape[0]), int(shape[1]))
        if self.indptr.shape != (self.shape[1] + 1,) or self.indptr[0] != 0:
            raise ValueError("indptr must have n_cols + 1 entries and start at 0")
        if self.indptr[-1] != self.data.size or self.data.size != self.indices.size:
            raise ValueError("data, indices and indptr disagree on the number of entries")

    @property
    def nnz(self) -> int:
        return int(self.data.size)

    def column(self, t: int) -> tuple[IntArray, FloatArray]:
        """Posting list of column ``t``: (row numbers, values)."""
        lo, hi = int(self.indptr[t]), int(self.indptr[t + 1])
        return self.indices[lo:hi], self.data[lo:hi]

    def dot_sparse(self, v: SparseVector) -> NDArray[np.float64]:
        """``A @ v``: add up the posting lists of the query's terms, each scaled by the query
        weight. Only rows that share a term with the query are touched."""
        if v.dim != self.shape[1]:
            raise ValueError("vector has the wrong dimension")
        scores = np.zeros(self.shape[0], dtype=np.float64)
        for t, weight in zip(v.indices.tolist(), v.values.tolist(), strict=True):
            rows, values = self.column(t)
            scores[rows] += weight * values.astype(np.float64)
        return scores

    def save(self, directory: Path, prefix: str) -> None:
        np.save(directory / f"{prefix}_data.npy", self.data)
        np.save(directory / f"{prefix}_indices.npy", self.indices)
        np.save(directory / f"{prefix}_indptr.npy", self.indptr)
        np.save(directory / f"{prefix}_shape.npy", np.asarray(self.shape, dtype=np.int64))

    @classmethod
    def load(cls, directory: Path, prefix: str) -> CSCMatrix:
        shape = np.load(directory / f"{prefix}_shape.npy")
        return cls(
            np.load(directory / f"{prefix}_data.npy"),
            np.load(directory / f"{prefix}_indices.npy"),
            np.load(directory / f"{prefix}_indptr.npy"),
            (int(shape[0]), int(shape[1])),
        )
