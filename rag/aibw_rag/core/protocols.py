"""Interfaces between stages. Anything that satisfies them can be swapped in: the embedders and
generators written directly in this package, or adapters to a model server (Ollama) later.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Protocol, runtime_checkable

import numpy as np
from numpy.typing import NDArray

from .models import Chunk, Citation
from .sparse import CSRMatrix, SparseVector

DenseVector = NDArray[np.float32]
QueryVector = DenseVector | SparseVector
DocMatrix = NDArray[np.float32] | CSRMatrix

METRICS = ("cosine", "dot", "euclidean")


@runtime_checkable
class Embedder(Protocol):
    """Turns text into vectors. A fitted embedder is ready to embed questions.

    ``metric`` is how its vectors are meant to be compared: "cosine" or "dot" ("euclidean" is an
    index option for dense vectors). ``is_sparse`` tells whether vectors are ``SparseVector`` /
    ``CSRMatrix`` (one dimension per vocabulary term) or dense float32 arrays. ``dim`` is the
    vector length.
    """

    kind: str
    metric: str
    is_sparse: bool
    dim: int

    def embed_documents(self, texts: Sequence[str]) -> DocMatrix: ...

    def embed_query(self, text: str) -> QueryVector: ...


@dataclass(frozen=True)
class Embedding:
    """Output of the embed stage, loaded: the fitted embedder, one vector per chunk (row ``i``
    belongs to ``chunk_ids[i]``)."""

    embedder: Embedder
    vectors: DocMatrix
    chunk_ids: tuple[str, ...]


@runtime_checkable
class Index(Protocol):
    """A search structure over chunk vectors.

    ``search`` returns (positions, scores): row positions into the embedding's ``chunk_ids``,
    best first, at most ``top_k``. Higher score is better for every metric (euclidean distance is
    returned negated). Ties are broken by the smaller position so results are reproducible.
    Positions with no similarity at all (score 0 in a sparse index) are not returned.
    """

    kind: str
    metric: str
    size: int

    def search(
        self, query: QueryVector, top_k: int
    ) -> tuple[NDArray[np.int64], NDArray[np.float64]]: ...


@dataclass(frozen=True)
class Generation:
    """What a generator returns for one question."""

    answer: str
    abstained: bool
    citations: tuple[Citation, ...]
    prompt: str
    info: dict[str, Any]  # {"kind": ..., "model": ...} and generator-specific details


@runtime_checkable
class Generator(Protocol):
    kind: str

    def generate(self, query: str, contexts: Sequence[Chunk]) -> Generation: ...
