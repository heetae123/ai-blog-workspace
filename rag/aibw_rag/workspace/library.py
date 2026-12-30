"""The posts of one person, held in memory and ready to be searched.

The workspace says with every question which posts there are now and in which version. A library
answers which of them it has to be sent, and drops those that are gone. So it can never be behind,
and nothing has to be told to it when a post is saved.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from pathlib import Path

from ..core.errors import DataError
from ..core.models import Chunk, Document
from ..core.sparse import CSRMatrix
from ..pipeline import Session
from ..stages import chunk, embed, generate, index, parse, rerank, retrieve

UNTITLED = "제목 없는 글"

# The keyword method of the lab ("낱말로 찾기"): studio._METHODS["keyword"].
_CHUNK = chunk.normalize_config({"strategy": "sentence", "max_chars": 400, "overlap_sentences": 1})
_EMBED = embed.normalize_config({"kind": "bm25"})
_RETRIEVE = {**retrieve.normalize_config({"top_k": 20}), "legs": ["bm25"], "weights": {"bm25": 1.0}}
_RERANK = rerank.normalize_config({})
_GENERATE = generate.normalize_config({})

Listing = Sequence[tuple[str, str]]  # (id, version) of every post, the latest first


@dataclass(frozen=True)
class Post:
    id: str
    version: str  # another one whenever the title or the text changed
    title: str
    blocks: tuple[tuple[int, str], ...]  # (level of a heading or 0, text), in reading order


def make_session(documents: Iterable[Document]) -> Session | None:
    """Cut and index some texts. None when there is nothing in them that could be found."""
    documents = list(documents)
    return _session(
        [piece for document in documents for piece in chunk.chunk_document(document, _CHUNK)],
        generate.heading_titles(documents),
    )


def _session(pieces: list[Chunk], headings: dict[str, frozenset[str]]) -> Session | None:
    if not pieces:
        return None
    embedder = embed.BM25Embedder(_EMBED)
    try:
        vectors = embedder.fit([embed.embed_text(p, _EMBED["include_heading"]) for p in pieces])
    except DataError:
        return None  # not one letter or digit in them
    assert isinstance(vectors, CSRMatrix)
    leg = retrieve.Leg(
        "bm25",
        embedder,
        index.InvertedIndex.build(vectors, embedder.metric),
        tuple(piece.chunk_id for piece in pieces),
    )
    return Session(
        "workspace",
        pieces,
        [leg],
        retrieve_cfg=_RETRIEVE,
        rerank_cfg=_RERANK,
        generator=generate.make_generator(_GENERATE, corpus=pieces, headings=headings),
    )


def read_texts(folder: Path) -> list[Document]:
    documents = []
    for path in sorted(folder.glob("*.txt")):
        text, sections, _ = parse.parse_text(path.read_text(encoding="utf-8"))
        documents.append(Document(path.name, path.name, "text", path.stem, text, sections, ""))
    return documents


@dataclass(frozen=True)
class _Kept:
    version: str
    title: str
    pieces: tuple[Chunk, ...]
    headings: frozenset[str]
    document: Document  # to be cut in another way in the lab


class Library:
    """Not for several threads at once; a :class:`Session` that it gave out never changes."""

    def __init__(self) -> None:
        self._kept: dict[str, _Kept] = {}
        self._listed: tuple[tuple[str, str], ...] = ()
        self._session: Session | None = None
        self._built: tuple[tuple[str, str], ...] | None = None  # the listing of the session

    def look_over(self, listing: Listing) -> list[str]:
        """Take the list of the posts as it is now. Returns the ids of the posts that have to be
        :meth:`put` before the library is up to date."""
        self._listed = tuple(listing)
        if self._built != self._listed:  # there is something in it of a post that is gone
            self._session = self._built = None
        now = dict(self._listed)
        self._kept = {id: kept for id, kept in self._kept.items() if id in now}
        return [
            id
            for id, version in self._listed
            if id not in self._kept or self._kept[id].version != version
        ]

    def put(self, post: Post) -> None:
        text, sections, _ = parse.parse_blocks(post.title, post.blocks)
        document = Document(post.id, post.id, "text", post.title, text, sections, "")
        self._kept[post.id] = _Kept(
            post.version,
            " ".join(post.title.split()) or UNTITLED,
            tuple(chunk.chunk_document(document, _CHUNK)),
            generate.heading_titles([document])[post.id],
            document,
        )

    @property
    def listed(self) -> Listing:
        return self._listed

    @property
    def titles(self) -> dict[str, str]:
        """What to call the posts, by id."""
        return {id: kept.title for id, kept in self._kept.items()}

    @property
    def headings(self) -> dict[str, frozenset[str]]:
        """The lines of the posts that are headings, by id."""
        return {id: kept.headings for id, kept in self._kept.items()}

    @property
    def documents(self) -> list[Document]:
        """The posts that have anything in them, the latest first."""
        found = (self._kept[id] for id, _ in self._listed if id in self._kept)
        return [kept.document for kept in found if kept.pieces]

    def __len__(self) -> int:
        return len(self._kept)

    @property
    def session(self) -> Session | None:
        """The posts, ready to be asked. None when there is nothing in them."""
        if self._built != self._listed:
            posts = [self._kept[id] for id, _ in self._listed if id in self._kept]
            pieces = [piece for kept in posts for piece in kept.pieces]
            self._session = _session(pieces, self.headings)
            self._built = self._listed
        return self._session
