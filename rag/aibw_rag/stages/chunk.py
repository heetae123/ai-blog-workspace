"""Chunk stage: documents -> retrieval units.

Every chunker works on offsets into ``Document.text`` and never edits the text, so
``document.text[chunk.start:chunk.end] == chunk.text`` holds by construction. Chunks have no
surrounding whitespace, and every non-whitespace character of a document is in some chunk.

Strategies:

- ``fixed``: character windows of ``max_chars`` that overlap by ``overlap_chars``.
- ``sentence``: whole sentences packed up to ``max_chars``, repeating ``overlap_sentences``.
- ``heading``: one chunk per section; long sections are sentence-packed, tiny ones merged.

Merging never makes a chunk longer than ``max_chars + min_chars + 2`` (the 2 is the blank line
between the joined parts).
"""

from __future__ import annotations

from bisect import bisect_right
from collections.abc import Mapping
from typing import Any

from ..core.config import check_keys, opt_int, opt_str
from ..core.errors import DataError
from ..core.models import (
    CHUNKS_FILE,
    DOCUMENTS_FILE,
    Chunk,
    Document,
    read_documents,
    write_jsonl,
)
from ..core.stage import StageContext
from ..core.textutil import split_sentences

__all__ = ["VERSION", "chunk_document", "normalize_config", "run"]

VERSION = "3"  # 3: short sections merge only into subsections; size bound; no nested windows
_STRATEGIES = ("heading", "sentence", "fixed")

Span = tuple[int, int]


def normalize_config(raw: Mapping[str, Any]) -> dict[str, Any]:
    """Fill defaults and reject unknown settings or values out of range.

    The defaults of ``overlap_chars`` and ``min_chars`` shrink to ``max_chars // 2`` for small
    ``max_chars``, so that setting only ``max_chars`` is always valid. Explicit values are never
    adjusted.
    """
    where = "[chunk]"
    check_keys(
        raw, {"strategy", "max_chars", "overlap_chars", "overlap_sentences", "min_chars"}, where
    )
    max_chars = opt_int(raw, "max_chars", 800, where, minimum=50)
    half = max_chars // 2
    return {
        "strategy": opt_str(raw, "strategy", "heading", where, choices=_STRATEGIES),
        "max_chars": max_chars,
        "overlap_chars": opt_int(
            raw, "overlap_chars", min(100, half), where, minimum=0, maximum=half
        ),
        "overlap_sentences": opt_int(raw, "overlap_sentences", 1, where, minimum=0),
        "min_chars": opt_int(raw, "min_chars", min(50, half), where, minimum=0, maximum=half),
    }


def _trim(text: str, start: int, end: int) -> Span:
    """Move the offsets inwards past whitespace."""
    while start < end and text[start].isspace():
        start += 1
    while end > start and text[end - 1].isspace():
        end -= 1
    return start, end


def _fixed_windows(text: str, start: int, end: int, max_chars: int, overlap: int) -> list[Span]:
    """Cut ``text[start:end]`` into windows.

    A window ends at the last whitespace in its final 20% if there is one (so words stay whole).
    The next window starts ``overlap`` characters before that end; because a window is at least
    80% of ``max_chars`` and ``overlap`` at most 50%, every step moves forward.
    """
    spans: list[Span] = []
    pos = start
    while end - pos > max_chars:
        stop = pos + max_chars
        for i in range(stop - 1, stop - max_chars // 5 - 1, -1):
            if text[i].isspace():
                stop = i
                break
        spans.append(_trim(text, pos, stop))
        pos = stop - overlap
    spans.append(_trim(text, pos, end))
    # Around a long run of whitespace, trimming can leave a window inside its neighbour; such a
    # window would only repeat text and take a rank of its own.
    kept: list[Span] = []
    for s, e in spans:
        if e <= s or (kept and kept[-1][0] <= s and e <= kept[-1][1]):
            continue
        if kept and s <= kept[-1][0] and kept[-1][1] <= e:
            kept[-1] = (s, e)
        else:
            kept.append((s, e))
    return kept


def _pack_sentences(
    text: str, start: int, end: int, max_chars: int, overlap_sentences: int
) -> list[Span]:
    """Pack consecutive sentences of ``text[start:end]`` while the span stays <= ``max_chars``.

    The next chunk starts ``overlap_sentences`` back, but at least one sentence further than the
    previous one. The overlap is reduced when keeping it would leave no room for the next new
    sentence (that chunk would only repeat text). A sentence longer than ``max_chars`` is cut
    into fixed windows without overlap.
    """
    sentences = [(start + s, start + e) for s, e in split_sentences(text[start:end])]
    spans: list[Span] = []
    i = 0
    while i < len(sentences):
        first, last_end = sentences[i]
        if last_end - first > max_chars:
            spans.extend(_fixed_windows(text, first, last_end, max_chars, 0))
            i += 1
            continue
        j = i
        while j + 1 < len(sentences) and sentences[j + 1][1] - first <= max_chars:
            j += 1
        spans.append((first, sentences[j][1]))
        if j == len(sentences) - 1:
            break
        i = max(i + 1, j + 1 - overlap_sentences)
        while i <= j and sentences[j + 1][1] - sentences[i][0] > max_chars:
            i += 1
    return spans


def _size_bound(max_chars: int, min_chars: int) -> int:
    """Longest chunk that merging may produce: ``max_chars + min_chars + 2``."""
    return max_chars + min_chars + 2


def _merge_short_tail(spans: list[Span], max_chars: int, min_chars: int) -> list[Span]:
    """A final fragment shorter than ``min_chars`` joins the previous chunk, unless the joined
    span would exceed ``_size_bound``."""
    if (
        len(spans) > 1
        and spans[-1][1] - spans[-1][0] < min_chars
        and spans[-1][1] - spans[-2][0] <= _size_bound(max_chars, min_chars)
    ):
        return [*spans[:-2], (spans[-2][0], spans[-1][1])]
    return spans


def _heading_chunks(
    document: Document, config: Mapping[str, Any]
) -> list[tuple[Span, tuple[str, ...]]]:
    """Section-based chunking.

    A unit shorter than ``min_chars`` is merged forward only when the next section is deeper than
    the unit's last section (``next.level > last.level``: a heading with little or no text before
    its first subheading). Such a merged unit takes the heading path of its last, deepest section.

    Otherwise (the next section is at the same or a shallower level, or there is none) the short
    unit joins the previous chunk, which keeps its own heading path, provided the result is at
    most ``max_chars + min_chars + 2`` long. Failing that it is a chunk of its own with its own
    heading path. Text before the first heading has level 0, so it always merges forward into a
    following heading section.
    """
    text = document.text
    sections = document.sections
    max_chars, min_chars = config["max_chars"], config["min_chars"]
    result: list[tuple[Span, tuple[str, ...]]] = []
    pending: int | None = None  # start of the sections waiting to be merged forward
    for number, section in enumerate(sections):
        unit_start = section.start if pending is None else pending
        pending = None
        start, end = _trim(text, unit_start, section.end)
        short = end - start < min_chars
        if short and number + 1 < len(sections) and sections[number + 1].level > section.level:
            pending = unit_start
            continue
        if end <= start:
            continue
        if short and result:
            (previous_start, _), path = result[-1]
            if end - previous_start <= _size_bound(max_chars, min_chars):
                result[-1] = ((previous_start, end), path)
                continue
        if end - start <= max_chars:
            spans = [(start, end)]
        else:
            spans = _merge_short_tail(
                _pack_sentences(text, start, end, max_chars, config["overlap_sentences"]),
                max_chars,
                min_chars,
            )
        result.extend((span, section.heading_path) for span in spans)
    return result


def chunk_document(document: Document, config: Mapping[str, Any]) -> list[Chunk]:
    """Chunk one document with a normalized config. Indexes follow the order of ``start``."""
    text = document.text
    start, end = _trim(text, 0, len(text))
    if end <= start:
        return []
    if not document.sections:
        raise DataError(f"{document.source_path}: document has no sections")

    strategy = config["strategy"]
    if strategy == "heading":
        pieces = _heading_chunks(document, config)
    else:
        if strategy == "fixed":
            spans = _fixed_windows(text, start, end, config["max_chars"], config["overlap_chars"])
        else:
            spans = _pack_sentences(
                text, start, end, config["max_chars"], config["overlap_sentences"]
            )
        starts = [s.start for s in document.sections]
        pieces = [
            ((s, e), document.sections[bisect_right(starts, s) - 1].heading_path)
            for s, e in _merge_short_tail(spans, config["max_chars"], config["min_chars"])
        ]

    return [
        Chunk(
            chunk_id=f"{document.doc_id}:{index}",
            doc_id=document.doc_id,
            source_path=document.source_path,
            index=index,
            start=s,
            end=e,
            text=text[s:e],
            heading_path=path,
        )
        for index, ((s, e), path) in enumerate(pieces)
    ]


def run(ctx: StageContext) -> None:
    """Chunk every document, in document order, and write ``chunks.jsonl``."""
    documents = read_documents(ctx.inputs["documents"].file(DOCUMENTS_FILE))
    chunks = [c for d in documents for c in chunk_document(d, ctx.config)]
    if not chunks:
        raise DataError("chunking produced no chunks: the parsed documents contain no text")
    write_jsonl(ctx.out_dir / CHUNKS_FILE, (c.to_dict() for c in chunks))
    sizes = [len(c.text) for c in chunks]
    ctx.stats.update(
        n_documents=len(documents),
        n_chunks=len(chunks),
        avg_chars=round(sum(sizes) / len(sizes), 2),
        min_chars_seen=min(sizes),
        max_chars_seen=max(sizes),
        strategy=ctx.config["strategy"],
    )
