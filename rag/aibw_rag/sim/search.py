"""What happens between a question and its answer, for the "답을 찾는 과정" screen: the real pieces
of the texts, the words of the question, and how much each word adds to the score of each piece.

A BM25 score is a sum over the tokens of the question, so it splits exactly by word::

    score(piece) = sum over the words w of the question of
                       sum over the tokens t of w of  weight(t, piece)

A long library is drawn in part (``MAX_TEXTS``, ``MAX_PIECES``); the counts always are those of
the whole library. Places in a text are given as JavaScript counts them (:class:`_Page`).
"""

from __future__ import annotations

import math
import unicodedata
from bisect import bisect_left
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np

from ..core.errors import DataError
from ..core.models import Chunk
from ..core.tokenize import Tokenizer
from ..pipeline import Session
from ..stages.embed import BM25Embedder
from ..stages.index import InvertedIndex

MAX_TEXTS = 8
MAX_PIECES = 24
MAX_CARDS = 14
_FEW_CARDS = 6  # up to here a card may also lead to something written only once
_OPENING_CHARS = 700  # of a text, to draw it as a sheet of paper

Mark = tuple[int, int, int]  # start, end, word of the question


@dataclass(frozen=True)
class _Word:
    text: str
    tokens: tuple[str, ...]


class _Page:
    """What the sheet of a piece shows: the headings the piece stands under (of a PDF: its page),
    which count for its score like its own words, and then its text. JavaScript counts a character
    beyond U+FFFF (most emoji) as two, so every place goes through :meth:`at` or
    :meth:`in_piece`."""

    def __init__(self, chunk: Chunk) -> None:
        title = " › ".join(chunk.heading_path)
        pdf = chunk.source_path.lower().endswith(".pdf")
        self.above = ("page" if pdf else "title") if title else None
        self.text = f"{title}\n{chunk.text}" if title else chunk.text
        self._shift = len(self.text) - len(chunk.text)
        self._wide = [i for i, char in enumerate(self.text) if char > "\uffff"]

    def at(self, place: int) -> int:
        return place + bisect_left(self._wide, place)

    def in_piece(self, place: int) -> int:
        """The same for a place in the text of the piece."""
        return self.at(self._shift + place)

    def marks(self, owner: Mapping[str, int], tokenizer: Tokenizer) -> list[Mark]:
        return [(self.at(s), self.at(e), w) for s, e, w in _marks(self.text, owner, tokenizer)]


def _words(query: str, tokenizer: Tokenizer) -> list[_Word]:
    """The question cut at its spaces. A token never crosses a space, so the tokens of the words
    are together those of the question."""
    words = []
    for raw in query.split():
        tokens = tuple(tokenizer.tokenize(raw))
        if tokens:
            words.append(_Word(_without_punctuation(raw), tokens))
    return words


def _without_punctuation(raw: str) -> str:
    kept = [i for i, c in enumerate(raw) if unicodedata.category(c)[0] in "LNM"]
    return raw[kept[0] : kept[-1] + 1] if kept else raw


def _marks(text: str, owner: Mapping[str, int], tokenizer: Tokenizer) -> list[Mark]:
    """The parts of ``text`` that share a token with the question, touching ones joined."""
    found = sorted((s, e, owner[token]) for token, s, e in tokenizer.spans(text) if token in owner)
    joined: list[Mark] = []
    for start, end, word in found:
        if joined and joined[-1][2] == word and start <= joined[-1][1]:
            start, end = joined[-1][0], max(end, joined.pop()[1])
        elif joined and start < joined[-1][1]:
            start = joined[-1][1]  # a character has one colour: that of the earlier mark
        if start < end:
            joined.append((start, end, word))
    return joined


def _drawn(by_text: Mapping[str, list[Chunk]], ranked: Sequence[Chunk]) -> list[Chunk]:
    """The pieces to draw, in reading order: those ranked highest, then the first ones of every
    drawn text."""
    order = dict.fromkeys([c.source_path for c in ranked] + list(by_text))
    texts = set(list(order)[:MAX_TEXTS])
    chosen = {c.chunk_id: c for c in ranked[:5] if c.source_path in texts}
    for turn in range(max(map(len, by_text.values()))):
        for name in texts:
            if turn < len(by_text[name]) and len(chosen) < MAX_PIECES:
                chunk = by_text[name][turn]
                chosen.setdefault(chunk.chunk_id, chunk)
    place = {name: i for i, name in enumerate(by_text)}
    return sorted(chosen.values(), key=lambda c: (place[c.source_path], c.index))


def _opening(chunks: Sequence[Chunk]) -> str:
    """The beginning of a text, put together from its pieces."""
    text, end = "", 0
    for chunk in chunks:
        text += ("\n" if text and chunk.start > end else "") + chunk.text[
            max(0, end - chunk.start) :
        ]
        end = max(end, chunk.end)
        if len(text) >= _OPENING_CHARS:
            break
    return text[:_OPENING_CHARS]


def search_view(
    session: Session, trace: Mapping[str, Any], names: Mapping[str, str] | None = None
) -> dict[str, Any]:
    """Everything the screen draws for one answered question. ``trace`` is the result of
    ``session.ask``; the session must use the keyword method. ``names``: what to call the texts,
    by ``source_path``, when that is not a name to show."""
    leg = session.legs[0]
    embedder, index = leg.embedder, leg.index
    if not isinstance(embedder, BM25Embedder) or not isinstance(index, InvertedIndex):
        raise DataError("the search view shows the keyword method only")
    column = {term: i for i, term in enumerate(embedder.terms)}
    words = _words(str(trace["query"]), embedder.tokenizer)

    # Score of every piece, by word of the question.
    parts = np.zeros((len(leg.chunk_ids), len(words)))
    n_found = []
    for w, word in enumerate(words):
        for token, count in Counter(word.tokens).items():
            if token in column:
                rows, weights = index.postings.column(column[token])
                parts[rows, w] += count * weights.astype(np.float64)
        n_found.append(int(np.count_nonzero(parts[:, w])))

    by_text: dict[str, list[Chunk]] = {}
    for chunk in session.chunks.values():
        by_text.setdefault(chunk.source_path, []).append(chunk)
    ranks = {hit["chunk_id"]: int(hit["rank"]) for hit in trace["retrieved"]}
    pieces = _drawn(by_text, [session.chunks[chunk_id] for chunk_id in ranks])
    texts = list(dict.fromkeys(c.source_path for c in pieces))
    pages = [_Page(chunk) for chunk in pieces]
    row_of = {chunk_id: i for i, chunk_id in enumerate(leg.chunk_ids)}
    owner: dict[str, int] = {}
    for w, word in enumerate(words):
        for token in word.tokens:
            if token in column:
                owner.setdefault(token, w)

    def described(chunk: Chunk, page: _Page) -> dict[str, Any]:
        before = by_text[chunk.source_path][chunk.index - 1] if chunk.index else None
        repeated = max(0, before.end - chunk.start) if before is not None else 0
        own = parts[row_of[chunk.chunk_id]]
        return {
            "text": texts.index(chunk.source_path),
            "number": chunk.index + 1,
            "body": page.text,
            "above": page.above,
            "marks": page.marks(owner, embedder.tokenizer),
            "repeated": [page.in_piece(0), page.in_piece(repeated)],
            "score": round(float(own.sum()), 6),
            "parts": [round(float(part), 6) for part in own],
            "rank": ranks.get(chunk.chunk_id),
        }

    return {
        "query": trace["query"],
        "n_texts": len(by_text),
        "n_pieces": len(session.chunks),
        "n_matched": int(np.count_nonzero(parts.any(axis=1))),
        "n_entries": len(embedder.terms),
        "texts": [
            {
                "name": name if names is None else names[name],
                "opening": _opening(by_text[name]),
                "n_pieces": len(by_text[name]),
            }
            for name in texts
        ],
        "pieces": [described(*one) for one in zip(pieces, pages, strict=True)],
        "words": [
            {"text": word.text, "cut": list(word.tokens), "n_pieces": n}
            for word, n in zip(words, n_found, strict=True)
        ],
        "cards": _cards(index, column, words, pieces, row_of, embedder.tokenizer),
        "quote": _quote(trace["answer"], pieces, pages),
    }


def _cards(
    index: InvertedIndex,
    column: Mapping[str, int],
    words: Sequence[_Word],
    pieces: Sequence[Chunk],
    row_of: Mapping[str, int],
    tokenizer: Tokenizer,
) -> list[dict[str, Any]]:
    """Some entries of the index with the drawn pieces they lead to: one for every word of the
    question, then others that say something about the texts."""
    drawn = {row_of[chunk.chunk_id]: i for i, chunk in enumerate(pieces)}

    def places(token: str) -> list[int]:
        rows, _ = index.postings.column(column[token])
        return [drawn[row] for row in rows.tolist() if row in drawn]

    def total(token: str) -> int:
        return len(index.postings.column(column[token])[0])

    chosen: dict[str, int | None] = {}
    for w, word in enumerate(words):
        known = [t for t in word.tokens if t in column and t not in chosen]
        if known:  # its first two letters, or the first one if no piece has both
            chosen[next((t for t in known if len(t) > 1), known[0])] = w
    # Beginnings of words, best first: often written, but in few of the pieces.
    beginnings: Counter[str] = Counter()
    for chunk in pieces:
        spans = tokenizer.spans(chunk.text)
        starts = {s for t, s, _ in spans if len(t) == 1}
        beginnings.update(t for t, s, _ in spans if len(t) == 2 and s in starts and t in column)
    n = len(row_of)
    for token in sorted(beginnings, key=lambda t: (-beginnings[t] * math.log(n / total(t)), t)):
        if len(chosen) >= MAX_CARDS:
            break
        if beginnings[token] >= 2 or len(chosen) < _FEW_CARDS:
            chosen.setdefault(token, None)
    return [
        {"text": token, "word": w, "pieces": places(token), "n_pieces": total(token)}
        for token, w in list(chosen.items())[:MAX_CARDS]
    ]


def _quote(
    answer: Mapping[str, Any] | None, pieces: Sequence[Chunk], pages: Sequence[_Page]
) -> dict[str, Any] | None:
    """The piece and the parts of it that the answer copies."""
    sentences = (answer or {}).get("generator", {}).get("sentences") or []
    if answer is None or answer["abstained"] or not sentences:
        return None
    by_marker = {c["marker"]: c["chunk_id"] for c in answer["citations"]}
    chunk_id = by_marker[sentences[0]["marker"]]
    at = next(i for i, chunk in enumerate(pieces) if chunk.chunk_id == chunk_id)
    start, place = pieces[at].start, pages[at].in_piece
    parts = [[place(s["start"] - start), place(s["end"] - start)] for s in sentences]
    return {"piece": at, "parts": parts}
