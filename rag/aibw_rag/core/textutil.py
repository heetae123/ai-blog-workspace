"""Text helpers shared by chunking, extractive generation and evaluation."""

from __future__ import annotations

import re

# A sentence ends at . ! ? 。 … (plus closing quotes/brackets) when whitespace follows.
# "1.5" or "v1.2" have no whitespace after the dot, so they are not split. A row of a million dots
# is looked at once: only its beginning can match, and none of it is given back.
_END = re.compile(r"(?<![.!?。…])[.!?。…]++[\"'”’)\]]*+(?=\s)")
_LIST_MARKER = re.compile(r"^\s*(?:\d+|[A-Za-z])[.)]$")


def split_sentences(text: str) -> list[tuple[int, int]]:
    """Return (start, end) spans of sentences in ``text``.

    Rules: every line break ends a sentence (headings, list items and table rows are units of
    their own); inside a line a sentence ends at terminal punctuation followed by whitespace.
    A numbered list marker such as "1." stays attached to the text after it. Spans carry no
    leading or trailing whitespace and never overlap; whitespace-only stretches produce nothing.
    """
    spans: list[tuple[int, int]] = []
    line_start = 0
    for line in text.splitlines(keepends=True):
        body = line.rstrip("\r\n")
        cut = 0
        pending_start: int | None = None
        for m in _END.finditer(body):
            piece_start = cut if pending_start is None else pending_start
            piece = body[piece_start : m.end()]
            if _LIST_MARKER.match(piece):
                pending_start = piece_start
            else:
                _add(spans, text, line_start + piece_start, line_start + m.end())
                pending_start = None
            cut = m.end()
        tail_start = cut if pending_start is None else pending_start
        _add(spans, text, line_start + tail_start, line_start + len(body))
        line_start += len(line)
    return spans


def _add(spans: list[tuple[int, int]], text: str, start: int, end: int) -> None:
    while start < end and text[start].isspace():
        start += 1
    while end > start and text[end - 1].isspace():
        end -= 1
    if end > start:
        spans.append((start, end))


def collapse_whitespace(text: str) -> tuple[str, list[int]]:
    """Replace every whitespace run with one space and strip the ends.

    Returns the collapsed text and, for each of its characters, the offset of the corresponding
    character in ``text`` (for a collapsed run: the offset of the run's first character). Used
    to find a quote regardless of line wrapping and to map the match back to original offsets.
    """
    out: list[str] = []
    offsets: list[int] = []
    in_space = False
    for i, ch in enumerate(text):
        if ch.isspace():
            if out and not in_space:
                out.append(" ")
                offsets.append(i)
            in_space = True
        else:
            out.append(ch)
            offsets.append(i)
            in_space = False
    if out and out[-1] == " ":
        out.pop()
        offsets.pop()
    return "".join(out), offsets
