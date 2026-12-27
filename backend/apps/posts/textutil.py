"""Pure text helpers: search normalisation, slugs, names, plain-text extraction (13.2,
13.6, 13.7)."""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable, Mapping
from typing import Any

_WS = re.compile(r"\s+")
_SLUG_SEPARATORS = re.compile(r"[\s_]+")
_DASHES = re.compile(r"-{2,}")

SLUG_GENERATE_MAX = 60
SLUG_MAX = 80
MAX_TERMS = 5
SNIPPET_CHARS = 160
SNIPPET_MAX_SEGMENTS = 40


def norm(text: str) -> str:
    """Search normalisation: NFKC, lower case, whitespace runs to one space, trimmed (13.6)."""
    return _WS.sub(" ", unicodedata.normalize("NFKC", text).lower()).strip()


def norm_with_map(text: str) -> tuple[str, list[int]] | None:
    """`norm(text)` plus, for every normalised character, the index of its source character.

    Returns None when a per-character normalisation does not reproduce `norm(text)` (combining
    sequences): callers then show an un-highlighted segment (13.6).
    """
    out: list[str] = []
    index: list[int] = []
    for i, char in enumerate(text):
        for piece in unicodedata.normalize("NFKC", char).lower():
            if piece.isspace():
                if not out or out[-1] == " ":
                    continue
                out.append(" ")
            else:
                out.append(piece)
            index.append(i)
    while out and out[-1] == " ":
        out.pop()
        index.pop()
    result = "".join(out)
    return (result, index) if result == norm(text) else None


def split_terms(query: str) -> list[str]:
    """Normalised search words, at most five (13.6)."""
    return norm(query).split(" ")[:MAX_TERMS] if norm(query) else []


def clean_title(title: str) -> str:
    """Trim; line breaks become spaces (13.2)."""
    return re.sub(r"[\r\n]+", " ", title).strip()


def slugify(text: str, *, cut: int | None = SLUG_GENERATE_MAX, fallback: str = "post") -> str:
    """Slug rules of 13.2. `cut=None` is the validation form for a user-chosen slug."""
    value = unicodedata.normalize("NFKC", text).lower()
    value = _SLUG_SEPARATORS.sub("-", value)
    value = "".join(ch for ch in value if ch == "-" or ch.isalnum())
    value = _DASHES.sub("-", value).strip("-")
    if cut is not None:
        value = value[:cut].strip("-")
    return value or fallback


def clean_name(name: str) -> str:
    """Category name: trimmed, NFKC (13.7)."""
    return unicodedata.normalize("NFKC", name).strip()


def clean_tag_name(name: str) -> str:
    """Tag name: trimmed, leading '#' removed, NFKC, whitespace runs to one space (13.7)."""
    value = unicodedata.normalize("NFKC", name).strip().lstrip("#").strip()
    return _WS.sub(" ", value)


# --- Document text ---------------------------------------------------------------------------

_TEXT_BLOCKS = {"paragraph", "heading", "codeBlock"}


def _inline_text(node: Mapping[str, Any]) -> str:
    kind = node.get("type")
    if kind == "text":
        return str(node.get("text", ""))
    if kind == "mathInline":
        return str((node.get("attrs") or {}).get("latex", ""))
    if kind == "hardBreak":
        return "\n"
    return "".join(_inline_text(c) for c in node.get("content") or [])


def _collect(node: Mapping[str, Any], blocks: list[str]) -> None:
    kind = node.get("type")
    attrs: Mapping[str, Any] = node.get("attrs") or {}
    if kind in _TEXT_BLOCKS:
        blocks.append("".join(_inline_text(c) for c in node.get("content") or []))
    elif kind in ("mathBlock", "mathInline"):
        blocks.append(str(attrs.get("latex", "")))
    elif kind == "mermaid":
        blocks.append(str(attrs.get("code", "")))
    elif kind == "image":
        blocks.append(str(attrs.get("alt", "")))
    elif kind == "attachment":
        blocks.append(str(attrs.get("name", "")))
    elif kind == "unsupportedBlock":
        blocks.append(str(attrs.get("raw", "")))
    else:
        for child in node.get("content") or []:
            _collect(child, blocks)


def body_text(document: Mapping[str, Any]) -> str:
    """Plain text for search (13.6): blocks in document order joined by line breaks, NFKC."""
    blocks: list[str] = []
    _collect(document.get("doc") or {}, blocks)
    return unicodedata.normalize("NFKC", "\n".join(b for b in blocks if b))


def _lines(node: Mapping[str, Any]) -> list[str]:
    """The lines of a block as a reader sees them: a list has one per item, a table one per row."""
    kind = node.get("type")
    children = node.get("content") or []
    if kind in ("bulletList", "orderedList", "taskList"):
        first = int((node.get("attrs") or {}).get("start") or 1)
        lines: list[str] = []
        for number, item in enumerate(children, first):
            sign = "- "
            if kind == "orderedList":
                sign = f"{number}. "
            elif kind == "taskList":
                sign = "☑ " if (item.get("attrs") or {}).get("checked") else "☐ "
            inside = [line for block in item.get("content") or [] for line in _lines(block)]
            lines += [sign + line if i == 0 else f"  {line}" for i, line in enumerate(inside)]
        return lines
    if kind == "table":
        return [
            " | ".join(
                " ".join(" ".join(_lines(cell)).split()) for cell in row.get("content") or []
            )
            for row in children
        ]
    if kind in ("blockquote", "callout", "tableHeader", "tableCell"):
        return [line for block in children for line in _lines(block)]
    texts: list[str] = []
    _collect(node, texts)
    return "\n".join(texts).split("\n")


def text_blocks(document: Mapping[str, Any]) -> list[tuple[int, str]]:
    """The body in reading order (13.10, A13): ``(1 to 6, text)`` for a heading, ``(0, text)`` for
    any other block with text in it. Unlike :func:`body_text` it keeps what belongs together, and
    what an item is (its number, whether a task is done)."""
    blocks: list[tuple[int, str]] = []

    def walk(node: Mapping[str, Any], quoted: bool) -> None:
        for block in node.get("content") or []:
            kind = block.get("type")
            if kind in ("blockquote", "callout"):
                walk(block, True)  # a heading in there is not one of the post
                continue
            level = 0 if quoted or kind != "heading" else (block.get("attrs") or {}).get("level", 1)
            text = "\n".join(_lines(block))
            if text.strip():
                blocks.append((int(level), text))

    walk(document.get("doc") or {}, False)
    return blocks


def heading_text(document: Mapping[str, Any], level: int = 1) -> str | None:
    """Text of the first heading of `level` (used for the import title)."""
    stack: list[Mapping[str, Any]] = [document.get("doc") or {}]
    while stack:
        node = stack.pop(0)
        if node.get("type") == "heading" and (node.get("attrs") or {}).get("level") == level:
            text = clean_title("".join(_inline_text(c) for c in node.get("content") or []))
            return text or None
        stack = list(node.get("content") or []) + stack
    return None


# --- Match display ---------------------------------------------------------------------------


def _merge(spans: Iterable[tuple[int, int]]) -> list[tuple[int, int]]:
    merged: list[tuple[int, int]] = []
    for start, end in sorted(spans):
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


def hit_spans(text: str, terms: list[str]) -> list[tuple[int, int]] | None:
    """Original-text spans covered by the terms, or None if positions cannot be mapped."""
    mapped = norm_with_map(text)
    if mapped is None:
        return None
    normalised, index = mapped
    spans: list[tuple[int, int]] = []
    for term in terms:
        pos = normalised.find(term)
        while pos != -1:
            spans.append((index[pos], index[pos + len(term) - 1] + 1))
            pos = normalised.find(term, pos + 1)
    return _merge(spans)


def _segments(text: str, spans: list[tuple[int, int]]) -> list[dict[str, Any]]:
    segments: list[dict[str, Any]] = []
    cursor = 0
    for start, end in spans:
        if start > cursor:
            segments.append({"text": text[cursor:start], "hit": False})
        segments.append({"text": text[start:end], "hit": True})
        cursor = end
    if cursor < len(text):
        segments.append({"text": text[cursor:], "hit": False})
    return segments


def title_segments(title: str, terms: list[str]) -> list[dict[str, Any]]:
    if not title:
        return []
    spans = hit_spans(title, terms)
    return _segments(title, spans or []) if spans else [{"text": title, "hit": False}]


def snippet_segments(body: str, terms: list[str]) -> list[dict[str, Any]]:
    """Plain-text excerpt of at most 160 characters around the first match (13.6)."""
    spans = hit_spans(body, terms)
    if not spans:
        return []
    first = spans[0][0]
    start = max(0, first - SNIPPET_CHARS // 3)
    end = min(len(body), start + SNIPPET_CHARS)
    window = body[start:end].replace("\r", " ").replace("\n", " ")
    local = [
        (max(s, start) - start, min(e, end) - start) for s, e in spans if e > start and s < end
    ]
    segments = _segments(window, local)
    if len(segments) > SNIPPET_MAX_SEGMENTS:
        keep = segments[: SNIPPET_MAX_SEGMENTS - 1]
        rest = "".join(str(s["text"]) for s in segments[SNIPPET_MAX_SEGMENTS - 1 :])
        segments = [*keep, {"text": rest, "hit": False}]
    return segments
