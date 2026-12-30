"""Where the words of a question stand in a text, for the screens that colour them.

Places are given as JavaScript counts them (:class:`Places`)."""

from __future__ import annotations

import unicodedata
from bisect import bisect_left
from collections.abc import Mapping
from dataclasses import dataclass

from .models import Chunk
from .tokenize import Tokenizer

Mark = tuple[int, int, int]  # start, end, word of the question


@dataclass(frozen=True)
class Word:
    text: str
    tokens: tuple[str, ...]


class Places:
    """Places in a text as JavaScript counts them: a character beyond U+FFFF (most emoji) is two."""

    def __init__(self, text: str) -> None:
        self._wide = [i for i, char in enumerate(text) if char > "\uffff"]

    def at(self, place: int) -> int:
        return place + bisect_left(self._wide, place)


class Page(Places):
    """What the sheet of a piece shows: the headings the piece stands under (of a PDF: its page),
    which count for its score like its own words, and then its text."""

    def __init__(self, chunk: Chunk) -> None:
        title = " › ".join(chunk.heading_path)
        pdf = chunk.source_path.lower().endswith(".pdf")
        self.above = ("page" if pdf else "title") if title else None
        self.text = f"{title}\n{chunk.text}" if title else chunk.text
        self._shift = len(self.text) - len(chunk.text)
        super().__init__(self.text)

    def in_piece(self, place: int) -> int:
        """The same for a place in the text of the piece."""
        return self.at(self._shift + place)

    def marks(self, owner: Mapping[str, int], tokenizer: Tokenizer) -> list[Mark]:
        return [(self.at(s), self.at(e), w) for s, e, w in _marks(self.text, owner, tokenizer)]


def words_of(query: str, tokenizer: Tokenizer) -> list[Word]:
    """The question cut at its spaces. A token never crosses a space, so the tokens of the words
    are together those of the question."""
    words = []
    for raw in query.split():
        tokens = tuple(tokenizer.tokenize(raw))
        if tokens:
            words.append(Word(_without_punctuation(raw), tokens))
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
