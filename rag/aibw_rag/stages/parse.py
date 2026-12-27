"""Parse stage: corpus files -> normalized plain text with a heading outline.

Every format is first turned into two things: a list of output lines, and a list of *marks* saying
"a section with this level and title starts at line i". One function (``_assemble``) then applies
the shared text normalization and computes the section offsets while it joins the lines, so the
offsets always refer to the final text (normalizing afterwards would shift them).

Text normalization (all formats): Unicode NFC, ``\\n`` line endings, no trailing spaces, at most
one empty line in a row, no leading or trailing empty lines. It applies to code blocks too.

Sections are ordered, contiguous and cover the whole text. A heading line belongs to the section
it opens; text before the first heading is a level-0 section with an empty ``heading_path``.
"""

from __future__ import annotations

import hashlib
import html
import io
import re
import unicodedata
from bisect import bisect_right
from collections import Counter
from collections.abc import Callable, Iterable, Mapping
from functools import partial
from html.entities import html5
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, NamedTuple

from ..core.config import check_keys, opt_bool, opt_str_list
from ..core.errors import DataError
from ..core.hashing import text_sha256
from ..core.models import DOCUMENTS_FILE, Document, Section, write_jsonl
from ..core.stage import StageContext

__all__ = [
    "SUPPORTED_SUFFIXES",
    "VERSION",
    "normalize_config",
    "parse_html",
    "parse_markdown",
    "parse_source",
    "parse_text",
    "run",
]

VERSION = "3"  # 3: comment rules (block vs inline); 2: fixes silent loss of content
SUPPORTED_SUFFIXES = frozenset({".md", ".markdown", ".txt", ".html", ".htm", ".pdf"})
_FORMATS = {
    ".md": "markdown",
    ".markdown": "markdown",
    ".txt": "text",
    ".html": "html",
    ".htm": "html",
    ".pdf": "pdf",
}

Parsed = tuple[str, tuple[Section, ...], str | None]


class _Mark(NamedTuple):
    line: int  # index of the first output line of the section
    level: int
    title: str


def normalize_config(raw: Mapping[str, Any]) -> dict[str, Any]:
    """Fill defaults and reject unknown settings (``sources`` is added later by the pipeline).

    Code languages are lower-cased, de-duplicated and sorted so equal meanings hash equally.
    """
    where = "[parse]"
    check_keys(raw, {"strip_front_matter", "keep_code", "drop_code_languages"}, where)
    languages = opt_str_list(raw, "drop_code_languages", ["mermaid"], where)
    return {
        "strip_front_matter": opt_bool(raw, "strip_front_matter", True, where),
        "keep_code": opt_bool(raw, "keep_code", True, where),
        "drop_code_languages": sorted({language.lower() for language in languages}),
    }


# -- shared normalization ------------------------------------------------------------------------


def _clean_input(raw: str) -> str:
    """Drop a BOM, unify line endings, apply NFC and refuse NUL (a binary or UTF-16 file)."""
    if "\x00" in raw:
        raise DataError("the text contains NUL characters (binary or UTF-16 file?)")
    text = raw.removeprefix("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    return unicodedata.normalize("NFC", text)


def _assemble(lines: list[str], marks: list[_Mark]) -> tuple[str, tuple[Section, ...]]:
    """Join ``lines`` under the normalization rules and turn ``marks`` into sections."""
    kept: list[str] = []
    offsets: list[int] = []  # offset in the final text of each mark, in mark order
    length = 0  # length of "\n".join(kept)
    next_mark = 0
    for i, raw_line in enumerate(lines):
        line = unicodedata.normalize("NFC", raw_line).rstrip()
        if not line and (not kept or not kept[-1]):
            continue
        start = length + 1 if kept else 0
        # A mark is resolved by the first non-empty line at or after it.
        while line and next_mark < len(marks) and marks[next_mark].line <= i:
            offsets.append(start)
            next_mark += 1
        kept.append(line)
        length = start + len(line)
    while kept and not kept[-1]:
        kept.pop()
    text = "\n".join(kept)
    if not text:
        return "", ()

    heads: list[tuple[int, int, tuple[str, ...]]] = []  # (start, level, heading_path)
    stack: list[tuple[int, str]] = []
    for mark, offset in zip(marks, offsets, strict=False):
        while stack and stack[-1][0] >= mark.level:
            stack.pop()
        stack.append((mark.level, unicodedata.normalize("NFC", mark.title)))
        heads.append((offset, mark.level, tuple(title for _, title in stack)))
    if not heads or heads[0][0] > 0:
        heads.insert(0, (0, 0, ()))
    ends = [start for start, _, _ in heads[1:]] + [len(text)]
    sections = tuple(
        Section(path, level, start, end)
        for (start, level, path), end in zip(heads, ends, strict=True)
    )
    return text, sections


def parse_text(raw: str) -> Parsed:
    """Plain text: content as it is (normalized), one level-0 section."""
    text, sections = _assemble(_clean_input(raw).split("\n"), [])
    return text, sections, None


def parse_blocks(title: str, blocks: Iterable[tuple[int, str]]) -> Parsed:
    """A text that comes in parts already, such as a post of the workspace: ``(0, text)`` for
    what is written, ``(1 to 6, text)`` for a heading. The title stands above all of it, as the
    first line; a first heading that only repeats it is left out."""
    title = " ".join(title.replace("\x00", " ").split())
    lines: list[str] = [title, ""] if title else []
    marks: list[_Mark] = [_Mark(0, 0, title)] if title else []
    first = True
    for level, raw in blocks:
        text = _clean_input(raw.replace("\x00", " ")).strip("\n")
        if level > 0:
            text = " ".join(text.split())
        if not text.strip():
            continue
        if level > 0 and not (first and text == title):
            marks.append(_Mark(len(lines), level, text))
        if not (level > 0 and first and text == title):
            lines += [*text.split("\n"), ""]
        first = False
    text, sections = _assemble(lines, marks)
    return text, sections, title or None


# -- markdown ------------------------------------------------------------------------------------

_FENCE = re.compile(r"^[ \t]*(`{3,}|~{3,})(.*)$")
_QUOTE = re.compile(r"^ {0,3}>[ \t]?")
_HEADING = re.compile(r"^ {0,3}(#{1,6})(?:[ \t]+(.*))?$")
_CLOSING_HASHES = re.compile(r"(?:^|[ \t]+)#+[ \t]*$")
_YAML_KEY = re.compile(r"^(?:\"[^\"]*\"|'[^']*'|[^\s#\-\"'\[\]{}<>|*`!][^:]*):(?:[ \t].*)?$")
_YAML_OTHER = re.compile(r"^(?:[ \t]|-(?:[ \t]|$)|#)")
_RULE = re.compile(r"^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$")
_BULLET = re.compile(r"^([ \t]*)[-*+](?:[ \t]+|$)(.*)$")
_TABLE_SEPARATOR = re.compile(r"^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$")
_REFERENCE = re.compile(
    r"^ {0,3}\[([^\]^][^\]]*)\]:[ \t]+(?:<[^>]*>|\S+)"
    r"(?:[ \t]+(?:\"[^\"]*\"|'[^']*'|\([^)]*\)))?[ \t]*$"
)
_CODE_OR_ESCAPE = re.compile(
    r"(?<!`)(?P<ticks>`+)(?!`)(?P<code>.+?)(?<!`)(?P=ticks)(?!`)"
    r"|\\(?P<escaped>[!-/:-@\[-`{-~])"
)
_AUTOLINK = re.compile(r"<((?:https?|mailto):[^<>\s]+|[^@<>\s/]+@[^@<>\s/]+\.[^@<>\s/]+)>")
_LABEL = r"((?:[^\[\]]|\[[^\[\]]*\])*)"
_TARGET = (
    r"\(\s*(?:<[^<>]*>|(?:[^()\s]|\([^()\s]*\))*)"
    r"(?:\s+(?:\"[^\"]*\"|'[^']*'|\([^()]*\)))?\s*\)"
)
_IMAGE = re.compile(r"!\[" + _LABEL + r"\]" + _TARGET)
_LINK = re.compile(r"\[" + _LABEL + r"\]" + _TARGET)
_REFERENCE_USE = re.compile(r"!?\[([^\[\]]+)\]\[([^\[\]]*)\]")
_URL = re.compile(r"https?://[^\s<>()\[\]*~|\x00]+")
# Only real HTML element names are tags; "Optional<T>" or "<your-name>" in prose stay as written.
_TAG_NAMES = (
    "a|abbr|address|article|aside|audio|b|bdi|bdo|blockquote|br|button|caption|cite|code|col|"
    "colgroup|dd|del|details|dfn|div|dl|dt|em|figcaption|figure|font|footer|h[1-6]|header|hr|i|"
    "iframe|img|input|ins|kbd|label|li|main|mark|nav|ol|p|picture|pre|q|rp|rt|ruby|s|samp|script|"
    "section|small|source|span|strike|strong|style|sub|summary|sup|svg|table|tbody|td|tfoot|th|"
    "thead|tr|tt|u|ul|var|video|wbr|center"
)
# A tag must be syntactically complete: in "a<b and then c>d" with non-ASCII words there is no tag.
_ATTRIBUTE = r"""\s+[A-Za-z_:][A-Za-z0-9_.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?"""
_TAG = re.compile(
    rf"<(?:{_TAG_NAMES})(?![\w:.-])(?:{_ATTRIBUTE})*\s*/?>|</(?:{_TAG_NAMES})\s*>",
    re.IGNORECASE,
)
_BREAK = re.compile(r"<br[ \t]*/?>", re.IGNORECASE)
_CELL_BREAK = re.compile(r"[ \t]*<br[ \t]*/?>[ \t]*", re.IGNORECASE)
# Only ";"-terminated references: "?a=1&region=kr&copy=2" is a URL, not two entities.
_ENTITY = re.compile(r"&(#[0-9]+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);")
# (opening delimiter, closing delimiter); matched by _strip_pairs, not by one lazy regex.
_EMPHASIS = tuple(
    (re.compile(opener), re.compile(closer))
    for opener, closer in (
        (r"\*\*(?=\S)", r"(?<=\S)\*\*"),
        (r"(?<!\w)__(?=\S)", r"(?<=\S)__(?!\w)"),
        (r"~~(?=\S)", r"(?<=\S)~~"),
        # "*" may sit directly against Korean text, but not against ASCII letters/digits (2*3*4).
        (r"(?<![*A-Za-z0-9])\*(?=[^\s*])", r"(?<=[^\s*])\*(?![*A-Za-z0-9])"),
        # "_" never works inside a word, which keeps snake_case identifiers intact.
        (r"(?<!\w)_(?=[^\s_])", r"(?<=[^\s_])_(?!\w)"),
    )
)
_PLACEHOLDER = re.compile("\x00(\\d+)\x00")


def _strip_pairs(text: str, opener: re.Pattern[str], closer: re.Pattern[str]) -> str:
    """Remove delimiter pairs around non-empty content, left to right, in linear time.

    When an opener has no closer after it, no later opener has one either, so the scan stops
    instead of searching to the end of the line again from every following opener.
    """
    out: list[str] = []
    pos = 0
    while (first := opener.search(text, pos)) and (last := closer.search(text, first.end() + 1)):
        out += (text[pos : first.start()], text[first.end() : last.start()])
        pos = last.end()
    out.append(text[pos:])
    return "".join(out)


def _entity(m: re.Match[str]) -> str:
    name = m[1]
    if name.startswith("#") or f"{name};" in html5:
        return html.unescape(m[0])
    return m[0]  # html.unescape would decode a prefix: "&region;" -> "(R)ion;"


class _Inline:
    """Removes inline markup from one line.

    Spans whose content must not be touched (inline code, backslash escapes, URLs) are first
    replaced by placeholders and put back at the very end.
    """

    def __init__(self, references: set[str]) -> None:
        self.references = references
        self.saved: list[str] = []

    def save(self, value: str) -> str:
        self.saved.append(value)
        return f"\x00{len(self.saved) - 1}\x00"

    def protect(self, line: str) -> str:
        def keep(m: re.Match[str]) -> str:
            if m["escaped"] is not None:
                return self.save(m["escaped"])
            code = m["code"]
            if len(code) > 2 and code[0] == code[-1] == " " and code.strip():
                code = code[1:-1]
            return self.save(code)

        line = _CODE_OR_ESCAPE.sub(keep, line)
        return _AUTOLINK.sub(lambda m: self.save(m[1]), line)

    def strip_markup(self, line: str) -> str:
        if "](" in line:  # skip the bracket scan on lines that cannot hold a link
            line = _IMAGE.sub(r"\1", line)
            line = _LINK.sub(r"\1", line)

        def reference(m: re.Match[str]) -> str:
            key = (m[2] or m[1]).casefold()
            return m[1] if key in self.references else m[0]

        line = _REFERENCE_USE.sub(reference, line)
        line = _BREAK.sub("\n", line)
        line = _TAG.sub("", line)
        line = _URL.sub(lambda m: self.save(m[0]), line)
        parts = line.split("\n")  # emphasis never spans a line break
        for n, part in enumerate(parts):
            for opener, closer in _EMPHASIS:
                part = _strip_pairs(part, opener, closer)
            # An entity such as "&#10;" must not create a new line.
            parts[n] = _ENTITY.sub(_entity, part).replace("\n", " ").replace("\r", " ")
        return "\n".join(parts)

    def restore(self, line: str) -> str:
        while _PLACEHOLDER.search(line):
            line = _PLACEHOLDER.sub(lambda m: self.saved[int(m[1])], line)
        return line


def _remove_comments(
    line: str, in_comment: bool, has_end: Callable[[bool], bool]
) -> tuple[str, bool]:
    """Cut HTML comments out of a line; inline code is left alone.

    A comment that is still open at the end of the line continues only if ``has_end`` finds its
    closing line (the argument says whether the opener starts its line, see :class:`_CommentEnds`).
    An opener that is never closed is kept as ordinary text, so a stray ``<!--`` cannot silently
    delete later content. Inside a comment the first ``-->`` closes it, whatever stands between.
    """
    if not in_comment and "<!--" not in line:
        return line, False
    out: list[str] = []
    pos = 0
    start = -1
    # The next code span or escape at or after ``pos``; searched again only once passed, so a
    # line of many comments is read once instead of once per comment.
    code: re.Match[str] | None = None
    more_code = True
    while pos < len(line):
        if in_comment:
            end = line.find("-->", pos)
            if end < 0:
                return "".join(out), True
            pos, in_comment = end + 3, False
            continue
        if start < pos:  # search again only after passing the last hit
            start = line.find("<!--", pos)
            if start < 0:
                start = len(line)
        if more_code and (code is None or code.start() < pos):
            code = _CODE_OR_ESCAPE.search(line, pos)
            more_code = code is not None
        if code is not None and pos <= code.start() < start:
            out.append(line[pos : code.end()])
            pos = code.end()
            continue
        if start == len(line):
            out.append(line[pos:])
            break
        after = start + 4
        if line.startswith(">", after) or line.startswith("->", after):
            # "<!-->" and "<!--->" are complete, empty comments in HTML.
            out.append(line[pos:start])
            pos = after + (1 if line[after] == ">" else 2)
            continue
        if line.find("-->", after) < 0:
            starts_line = not ("".join(out) + line[pos:start]).strip(" \t>")
            if not has_end(starts_line):
                out.append(line[pos:])
                break
        out.append(line[pos:start])
        pos, in_comment = after, True
    return "".join(out), in_comment


def _is_front_matter(block: list[str]) -> bool:
    """Whether the lines between two ``---`` rules look like YAML rather than Markdown.

    Every non-blank line must be a key, a list item, an indented continuation or a comment, at
    least one of them a key. A line that reads as a Markdown heading (which includes a YAML
    comment written as "# text") means the block is content: keeping metadata is harmless,
    deleting content is not.
    """
    has_key = False
    content = False
    for line in block:
        if not line.strip():
            continue
        content = True
        if _HEADING.match(line):
            return False
        if _YAML_KEY.match(line):
            has_key = True
        elif not _YAML_OTHER.match(line):
            return False
    return has_key or not content


def _split_front_matter(lines: list[str]) -> tuple[int, str | None]:
    """Return (number of front-matter lines, title) for a leading ``---`` ... ``---`` block."""
    if not lines or lines[0].rstrip() != "---":
        return 0, None
    for end in range(1, len(lines)):
        if lines[end].rstrip() == "---":
            if not _is_front_matter(lines[1:end]):
                break
            title = None
            for line in lines[1:end]:
                m = re.match(r"title:[ \t]*(.*)$", line)
                if m:
                    value = m[1].strip()
                    if len(value) > 1 and value[0] == value[-1] and value[0] in "\"'":
                        value = value[1:-1].strip()
                    title = value or None
                    break
            return end + 1, title
    return 0, None


def _strip_quotes(line: str, limit: int | None = None) -> tuple[str, int]:
    depth = 0
    while (limit is None or depth < limit) and (m := _QUOTE.match(line)):
        line = line[m.end() :]
        depth += 1
    return line, depth


def _fence_opening(line: str) -> re.Match[str] | None:
    m = _FENCE.match(line)
    return None if m is None or (m[1][0] == "`" and "`" in m[2]) else m


def _closes_fence(body: str, marker: str) -> bool:
    closing = body.strip()
    return closing.startswith(marker) and not closing.strip(marker[0])


def _fence_end(lines: list[str], start: int, marker: str, depth: int) -> int | None:
    """Index of the first line after the fence opened on line ``start``; ``None`` if unclosed.

    A fence inside a quote also ends where the quote ends.
    """
    for i in range(start + 1, len(lines)):
        body, found = _strip_quotes(lines[i], depth)
        if found != depth:
            return i
        if _closes_fence(body, marker):
            return i + 1
    return None


class _CommentEnds:
    """Where a comment closes that is still open at the end of the line it starts on.

    The two cases of CommonMark, read conservatively (a wrong guess must keep text rather than
    delete it):

    - The opener starts its line (a block comment, e.g. a commented-out section). It closes on
      the first later line that ends with ``-->`` and is not inside a closed fenced code block.
      Blank lines, headings and whole code blocks in between are part of the comment. A line that
      merely contains an arrow ("A --> B is the flow") does not close it.
    - The opener follows other text (an inline comment). It closes on the first later line with
      ``-->`` in the same paragraph, i.e. before a blank line or a code fence.

    Without such a line the opener is ordinary text. The lines are scanned once, so many stray
    openers cost no more than one.
    """

    def __init__(self, lines: list[str]) -> None:
        self.line = -1  # the closing line found last
        self._arrows: list[int] = []  # lines with "-->", outside closed fences
        self._closers: list[int] = []  # those that end with it
        self._breaks: list[int] = []  # paragraph ends: blank lines and fence openers
        # (fence character, quote depth) -> shortest fence known to stay open to the end of the
        # text. A later, equally long fence cannot close either, so a document of nothing but
        # openers is still scanned in linear time.
        unclosed: dict[tuple[str, int], int] = {}
        i = 0
        while i < len(lines):
            body, depth = _strip_quotes(lines[i])
            opening = _fence_opening(body)
            if opening:
                self._breaks.append(i)
                marker = opening[1]
                kind = (marker[0], depth)
                end = None
                if len(marker) < unclosed.get(kind, len(marker) + 1):
                    end = _fence_end(lines, i, marker, depth)
                    if end is None:
                        unclosed[kind] = len(marker)
                if end is not None:
                    i = end
                    continue
            elif not body.strip():
                self._breaks.append(i)
            if "-->" in lines[i]:
                self._arrows.append(i)
                if lines[i].rstrip().endswith("-->"):
                    self._closers.append(i)
            i += 1

    def find(self, start: int, starts_line: bool) -> bool:
        candidates = self._closers if starts_line else self._arrows
        k = bisect_right(candidates, start)
        if k == len(candidates):
            return False
        if not starts_line:
            b = bisect_right(self._breaks, start)
            if b < len(self._breaks) and self._breaks[b] <= candidates[k]:
                return False  # the paragraph ends first (a fence opener is not part of it)
        self.line = candidates[k]
        return True


def parse_markdown(
    raw: str, config: Mapping[str, Any], counts: Counter[str] | None = None
) -> Parsed:
    """Markdown -> plain text by line scanning.

    Fenced code keeps its content (or is dropped by settings) and is never read as markup.
    Outside code: ATX headings open sections, table separators and horizontal rules disappear,
    table cells are joined with `` | ``, quote markers are removed, bullets become ``- ``.

    A fence that would be dropped but is never closed keeps its content, so that one missing
    line cannot delete the rest of the document; ``counts["n_unclosed_fences"]`` records it.
    """
    lines = _clean_input(raw).split("\n")
    out: list[str] = []
    marks: list[_Mark] = []

    skip, title = _split_front_matter(lines)
    if skip and not config["strip_front_matter"]:
        out.extend(lines[:skip])
    lines = lines[skip:]

    references = {m[1].casefold() for line in lines if (m := _REFERENCE.match(line))}
    comment_ends = _CommentEnds(lines)
    drop = set(config["drop_code_languages"])

    fence: tuple[str, int, bool] | None = None  # (opening fence, quote depth, keep content)
    in_comment = False
    in_table = False
    for i, line in enumerate(lines):
        if fence is not None:
            marker, depth, keep = fence
            body, found = _strip_quotes(line, depth)
            if found == depth:
                if _closes_fence(body, marker):
                    fence = None
                elif keep:
                    out.append(body)
                continue
            fence = None  # the quote that contained the code block ended

        had_text = bool(line.strip())
        if in_comment and i > comment_ends.line:
            in_comment = False  # cannot happen; a comment never runs past its closing line
        # A line that opens a code fence is never searched for comments, and a line that is
        # searched never opens one: what is left of "```js <!-- note" is text, not a fence.
        # Otherwise the fence would swallow the comment's closing line as code and the comment
        # would run to the end of the document.
        searched = in_comment or not _fence_opening(_strip_quotes(line)[0])
        if in_comment and i < comment_ends.line:
            # Inside the comment: whatever the line holds (a commented-out fence, an arrow, another
            # "<!--") is not content.
            line = ""
        elif searched:
            line, in_comment = _remove_comments(line, in_comment, partial(comment_ends.find, i))
        line, depth = _strip_quotes(line)
        if not line.strip():
            in_table = False
            if not had_text or (depth and not in_comment):
                out.append("")
            continue

        opening = None if searched else _fence_opening(line)
        if opening:
            info = opening[2].strip().strip("{}").lstrip(".").split()
            language = info[0].lower() if info else ""
            keep = config["keep_code"] and language not in drop
            if not keep and _fence_end(lines, i, opening[1], depth) is None:
                keep = True
                if counts is not None:
                    counts["n_unclosed_fences"] += 1
            fence = (opening[1], depth, keep)
            in_table = False
            continue
        if _REFERENCE.match(line) or _RULE.match(line):
            in_table = False
            continue

        inline = _Inline(references)
        heading = _HEADING.match(line)
        if heading:
            in_table = False
            text = _CLOSING_HASHES.sub("", heading[2] or "")
            text = inline.restore(inline.strip_markup(inline.protect(text)))
            text = " ".join(text.split())
            if not text:
                continue
            if not depth:  # a heading quoted from elsewhere is not part of the outline
                marks.append(_Mark(len(out), len(heading[1]), text))
            out.append(text)
            continue

        if "|" in line and _TABLE_SEPARATOR.match(line):
            continue
        line = inline.protect(line)
        stripped = line.strip()
        following = _strip_quotes(lines[i + 1])[0] if i + 1 < len(lines) else ""
        starts_table = "|" in following and bool(_TABLE_SEPARATOR.match(following))
        in_table = "|" in line and (in_table or starts_table)
        if in_table or (len(stripped) > 1 and stripped[0] == "|" and stripped[-1] == "|"):
            cells = stripped.removeprefix("|").removesuffix("|").split("|")
            line = " | ".join(
                inline.strip_markup(_CELL_BREAK.sub(" ", cell).strip()) for cell in cells
            )
        else:
            bullet = _BULLET.match(line)
            if bullet:
                line = f"{bullet[1]}- {inline.strip_markup(bullet[2])}"
            else:
                line = inline.strip_markup(line)
        line = inline.restore(line)
        if line.strip():
            out.extend(line.split("\n"))
        elif "\n" in line:  # the line was only <br>
            out.append("")

    text, sections = _assemble(out, marks)
    if title is None:
        top = [m.title for m in marks if m.level == 1] or [m.title for m in marks]
        title = top[0] if top else None
    return text, sections, title


# -- HTML ----------------------------------------------------------------------------------------

_HTML_SKIP = {"script", "style", "noscript", "template"}
_HTML_HEADINGS = {f"h{n}": n for n in range(1, 7)}
_HTML_BLOCKS = {
    "p",
    "div",
    "li",
    "tr",
    "section",
    "article",
    "table",
    "ul",
    "ol",
    "pre",
    "blockquote",
    *_HTML_HEADINGS,
}


class _HtmlText(HTMLParser):
    """Collects visible text as lines; block elements end lines, h1-h6 open sections."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.lines: list[str] = []
        self.marks: list[_Mark] = []
        self.title: str | None = None
        self._buffer = ""
        self._skip: list[str] = []
        self._title_parts: list[str] | None = None
        self._heading = 0
        self._pre = 0
        self._pre_start = False
        self._item = False  # the next text starts a list item
        self._in_cell = False
        self._cells = 0

    def flush(self, *, keep_empty: bool = False) -> None:
        line = self._buffer.rstrip() if self._pre else self._buffer.strip()
        if self._heading and line:
            line = " ".join(line.split())
            self.marks.append(_Mark(len(self.lines), self._heading, line))
        if line or keep_empty:
            self.lines.append(line)
        self._buffer = ""
        if line:  # else the heading is still waiting for its text, as in <h2><div>x</div></h2>
            self._heading = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in _HTML_SKIP:
            self._skip.append(tag)
        if self._skip:
            return
        if tag == "title":
            self._title_parts = []
        elif tag == "br":
            if self._heading or self._in_cell:
                self._buffer += " "
            else:
                self.flush(keep_empty=True)
        elif tag in ("td", "th"):
            if self._cells:
                self._buffer = self._buffer.rstrip() + " | "
            self._cells += 1
            self._in_cell = True
        elif tag in _HTML_BLOCKS:
            if tag in ("tr", "table"):
                self._in_cell = False
                self._cells = 0
            if self._in_cell:  # a block inside a cell must not split the table row
                self._buffer += " "
                return
            self.flush()
            if tag in _HTML_HEADINGS:
                self._heading = _HTML_HEADINGS[tag]
            elif tag == "li":
                self._item = True
            elif tag == "pre":
                self._pre += 1
                self._pre_start = True

    def handle_endtag(self, tag: str) -> None:
        if self._skip:
            if tag == self._skip[-1]:
                self._skip.pop()
            return
        if tag == "title" and self._title_parts is not None:
            if self.title is None:
                self.title = " ".join("".join(self._title_parts).split()) or None
            self._title_parts = None
        elif tag in ("td", "th"):
            self._in_cell = False
        elif tag in _HTML_BLOCKS:
            if tag in ("tr", "table"):
                self._in_cell = False
                self._cells = 0
            if self._in_cell:
                self._buffer += " "
                return
            self.flush()
            if tag in _HTML_HEADINGS:
                self._heading = 0  # an empty heading must not claim the next block
            if tag == "li":
                self._item = False
            elif tag == "pre" and self._pre:
                self._pre -= 1

    def handle_data(self, data: str) -> None:
        if self._skip:
            return
        if self._title_parts is not None:
            self._title_parts.append(data)
            return
        if self._pre:
            data = data.replace("\r\n", "\n").replace("\r", "\n")  # from "&#13;"
            if self._pre_start:
                data = data.removeprefix("\n")
                self._pre_start = False
            for n, part in enumerate(data.split("\n")):
                if n:
                    self.flush(keep_empty=True)
                self._add(part)
        else:
            data = re.sub(r"[ \t\r\n\f]+", " ", data)
            if not self._buffer or self._buffer.endswith(" "):
                data = data.lstrip(" ")
            self._add(data)

    def _add(self, data: str) -> None:
        if not data:
            return
        if self._item and data.strip():
            self._buffer += "- "
            self._item = False
        self._buffer += data

    def finish(self) -> None:
        self.close()
        if self._skip:
            raise DataError(f"HTML has an unclosed <{self._skip[-1]}> element")
        self.flush()


def parse_html(raw: str, config: Mapping[str, Any]) -> Parsed:
    """HTML -> plain text with the standard library parser.

    Content of script/style/noscript/template is skipped. The title is ``<title>``, else the
    first h1. No setting of ``config`` applies to HTML.
    """
    parser = _HtmlText()
    parser.feed(_clean_input(raw))
    parser.finish()
    text, sections = _assemble(parser.lines, parser.marks)
    title = parser.title or next((m.title for m in parser.marks if m.level == 1), None)
    return text, sections, title


# -- PDF -----------------------------------------------------------------------------------------


def _parse_pdf(data: bytes) -> tuple[str, tuple[Section, ...]]:
    """Each page with text is a level-1 section ``p.<n>``; no heading line is added to the text.

    Characters that cannot be stored as UTF-8 text (NUL, lone surrogates from broken fonts)
    become U+FFFD.
    """
    try:
        from pypdf import PdfReader
    except ImportError as exc:
        raise DataError(
            "reading PDF needs pypdf; install the 'pdf' extra: pip install 'aibw-rag[pdf]'"
        ) from exc
    try:
        pages = [page.extract_text() for page in PdfReader(io.BytesIO(data)).pages]
    except Exception as exc:  # pypdf raises many unrelated types for damaged files
        raise DataError(f"unreadable PDF ({type(exc).__name__}: {exc})") from exc

    lines: list[str] = []
    marks: list[_Mark] = []
    for number, page in enumerate(pages, start=1):
        page = re.sub("[\x00\ud800-\udfff]", "\ufffd", page)
        page = _clean_input(page).strip("\n")
        if not page.strip():
            continue
        if lines:
            lines.append("")
        marks.append(_Mark(len(lines), 1, f"p.{number}"))
        lines.extend(page.split("\n"))
    return _assemble(lines, marks)


# -- stage ---------------------------------------------------------------------------------------


def parse_source(
    corpus_dir: Path,
    source_path: str,
    sha256: str,
    config: Mapping[str, Any],
    counts: Counter[str] | None = None,
) -> Document | None:
    """Parse one corpus file; ``None`` when it has no text.

    The bytes must still match ``sha256``: the listed digest is part of the cache key, so parsing
    other content would store a result under the wrong key.
    """
    path = corpus_dir / source_path
    try:
        data = path.read_bytes()
    except OSError as exc:
        raise DataError(f"cannot read source file {source_path}: {exc}") from exc
    if _bytes_sha256(data) != sha256:
        raise DataError(f"{source_path} changed during the run; run the experiment again")

    suffix = path.suffix.lower()
    kind = _FORMATS.get(suffix)
    if kind is None:
        raise DataError(f"{source_path}: unsupported file type {suffix!r}")
    title: str | None = None
    try:
        if kind == "pdf":
            text, sections = _parse_pdf(data)
        else:
            try:
                raw = data.decode("utf-8-sig")
            except UnicodeDecodeError as exc:
                raise DataError(f"not valid UTF-8 ({exc.reason} at byte {exc.start})") from exc
            if kind == "markdown":
                text, sections, title = parse_markdown(raw, config, counts)
            elif kind == "html":
                text, sections, title = parse_html(raw, config)
            else:
                text, sections, title = parse_text(raw)
    except DataError as exc:
        raise DataError(f"{source_path}: {exc}") from exc

    if not text:
        return None
    return Document(
        doc_id=text_sha256(source_path)[:16],
        source_path=source_path,
        format=kind,
        title=unicodedata.normalize("NFC", title or path.stem),
        text=text,
        sections=sections,
        content_sha256=sha256,
    )


def _bytes_sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def run(ctx: StageContext) -> None:
    """Parse every listed source and write ``documents.jsonl`` sorted by source path."""
    corpus_dir = Path(ctx.params["corpus_dir"])
    documents: list[Document] = []
    skipped = 0
    counts: Counter[str] = Counter()
    for source in sorted(ctx.config["sources"], key=lambda s: s["path"]):
        document = parse_source(corpus_dir, source["path"], source["sha256"], ctx.config, counts)
        if document is None:
            skipped += 1
        else:
            documents.append(document)
    if not documents:
        raise DataError(f"no text found in any of the {skipped} source file(s) in {corpus_dir}")
    write_jsonl(ctx.out_dir / DOCUMENTS_FILE, (d.to_dict() for d in documents))
    by_format: dict[str, int] = {}
    for d in documents:
        by_format[d.format] = by_format.get(d.format, 0) + 1
    ctx.stats.update(
        n_documents=len(documents),
        n_chars=sum(len(d.text) for d in documents),
        by_format=dict(sorted(by_format.items())),
        n_empty_skipped=skipped,
        **counts,  # present only when something was counted
    )
