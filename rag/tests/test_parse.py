from __future__ import annotations

import sys
import time
import unicodedata
from collections import Counter
from pathlib import Path
from typing import Any

import pytest

from aibw_rag.core.errors import ConfigError, DataError
from aibw_rag.core.hashing import file_sha256, text_sha256
from aibw_rag.core.models import DOCUMENTS_FILE, Document, Section, read_documents
from aibw_rag.core.stage import StageContext
from aibw_rag.stages import parse

CFG = parse.normalize_config({})


def md(raw: str, **overrides: Any) -> str:
    return parse.parse_markdown(raw, parse.normalize_config(overrides))[0]


def assert_covering(text: str, sections: tuple[Section, ...]) -> None:
    assert sections[0].start == 0
    assert sections[-1].end == len(text)
    for a, b in zip(sections, sections[1:], strict=False):
        assert a.end == b.start
        assert a.start < a.end


def test_normalize_config_defaults_and_canonical_languages() -> None:
    assert parse.normalize_config({}) == {
        "strip_front_matter": True,
        "keep_code": True,
        "drop_code_languages": ["mermaid"],
    }
    raw = {"drop_code_languages": ["SQL", "mermaid", "sql"]}
    assert parse.normalize_config(raw)["drop_code_languages"] == ["mermaid", "sql"]


@pytest.mark.parametrize(
    "raw",
    [{"keep_cod": True}, {"sources": []}, {"keep_code": 1}, {"drop_code_languages": "sql"}],
)
def test_normalize_config_rejects(raw: dict[str, Any]) -> None:
    with pytest.raises(ConfigError):
        parse.normalize_config(raw)


def test_markdown_outline_and_offsets() -> None:
    raw = (
        "머리말입니다.\n\n# A00 공통 기반\n\n\n\n## 범위 ##\n내용.   \n"
        "### 세부\n세부 내용\n## 일정\n끝"
    )
    text, sections, title = parse.parse_markdown(raw, CFG)
    assert text == ("머리말입니다.\n\nA00 공통 기반\n\n범위\n내용.\n세부\n세부 내용\n일정\n끝")
    assert title == "A00 공통 기반"
    assert [(s.level, s.heading_path) for s in sections] == [
        (0, ()),
        (1, ("A00 공통 기반",)),
        (2, ("A00 공통 기반", "범위")),
        (3, ("A00 공통 기반", "범위", "세부")),
        (2, ("A00 공통 기반", "일정")),
    ]
    assert_covering(text, sections)
    assert [text[s.start : s.end].split("\n")[0] for s in sections] == [
        "머리말입니다.",
        "A00 공통 기반",
        "범위",
        "세부",
        "일정",
    ]


def test_markdown_no_heading_is_one_level_zero_section() -> None:
    text, sections, title = parse.parse_markdown("\n\n그냥 글\n\n", CFG)
    assert text == "그냥 글"
    assert sections == (Section((), 0, 0, 4),)
    assert title is None


def test_markdown_title_priority() -> None:
    front = '---\ntitle: "앞머리 제목"\n---\n# H1\n'
    assert parse.parse_markdown(front, CFG)[::2] == ("H1", "앞머리 제목")
    assert parse.parse_markdown("## two\n# one\n", CFG)[2] == "one"
    assert parse.parse_markdown("### three\n## two\n", CFG)[2] == "three"


def test_front_matter_kept_on_request_and_unclosed_is_not_front_matter() -> None:
    raw = "---\ntitle: t\n---\nbody"
    assert md(raw) == "body"
    assert md(raw, strip_front_matter=False) == "---\ntitle: t\n---\nbody"
    assert md("---\nbody") == "body"  # a lone rule, the body survives


def test_fenced_code_is_verbatim_and_never_a_heading() -> None:
    raw = "a\n```python\n# not a heading\nx = a * b * c  # **keep**\n```\nb"
    text, sections, title = parse.parse_markdown(raw, CFG)
    assert text == "a\n# not a heading\nx = a * b * c  # **keep**\nb"
    assert len(sections) == 1 and title is None
    assert md(raw, keep_code=False) == "a\nb"


def test_dropped_languages_tilde_and_nested_fences() -> None:
    assert md("a\n```Mermaid\ngraph TD\n```\nb") == "a\nb"
    assert md("~~~~\n```\ninner\n~~~\n~~~~\nafter") == "```\ninner\n~~~\nafter"
    assert md("```\nunclosed\n# still code") == "unclosed\n# still code"
    assert md("> ```\n> code\nplain **b**") == "code\nplain b"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("**굵게**합니다 *기울임*입니다", "굵게합니다 기울임입니다"),
        ("__b__ _i_ ~~s~~ ***all***", "b i s all"),
        ("snake_case_name and 2 * 3 * 4 and 2*3*4", "snake_case_name and 2 * 3 * 4 and 2*3*4"),
        ("*.py and *.md", "*.py and *.md"),
        ("run `a_b **x** <br>` now", "run a_b **x** <br> now"),
        (r"\*not italic\*", "*not italic*"),
        ("[문서](http://x.com/a_(b)) ![그림](i.png)", "문서 그림"),
        ("[![logo](a.png)](http://x)", "logo"),
        ("see http://x.com/_a_ and <https://y.com/q>", "see http://x.com/_a_ and https://y.com/q"),
        ("<span class='x'>in</span> Optional<T> a &lt; b &amp; c", "in Optional<T> a < b & c"),
        ("one<br/>two", "one\ntwo"),
        ("x <!-- hidden --> y", "x  y"),
        ("a[i][j] stays", "a[i][j] stays"),
        ("> quoted\n>> deeper", "quoted\ndeeper"),
        ("* one\n+ two\n  - three\n3. four", "- one\n- two\n  - three\n3. four"),
        ("a\n\n---\n***\nb", "a\n\nb"),
    ],
)
def test_markdown_inline_and_blocks(raw: str, expected: str) -> None:
    assert md(raw) == expected


def test_multiline_comment_and_unclosed_comment() -> None:
    assert md("a\n<!--\n# hidden\n-->\nb") == "a\nb"
    assert md("a <!-- never closed\nb") == "a <!-- never closed\nb"


def test_reference_links() -> None:
    raw = '[글][r] and [r][]\n\n[r]: http://x.com "t"\n[note]: this is prose'
    assert md(raw) == "글 and r\n\n[note]: this is prose"


def test_tables() -> None:
    raw = "| 이름 | 값 |\n|:--|--:|\n| `a|b` | **2** |\n\nx | y\n---|---\n1 | 2"
    assert md(raw) == "이름 | 값\na|b | 2\n\nx | y\n1 | 2"


def test_nfc_crlf_and_bom() -> None:
    decomposed = unicodedata.normalize("NFD", "한글")
    text, sections, _ = parse.parse_markdown(f"\ufeff# {decomposed}\r\n본문\r\n", CFG)
    assert text == "한글\n본문"
    assert sections[0].heading_path == ("한글",)
    assert_covering(text, sections)


def test_parse_text_is_untouched_markup() -> None:
    text, sections, title = parse.parse_text("# not heading  \n\n\n\n**x**\n")
    assert text == "# not heading\n\n**x**"
    assert sections == (Section((), 0, 0, len(text)),)
    assert title is None


def test_html() -> None:
    raw = """<!doctype html><html><head><title> 페이지 제목 </title>
    <style>p {color: red}</style><script>var x = "<p>no</p>";</script></head><body>
    intro
    <h1>첫  <em>장</em></h1><p>a &amp;
       b</p><noscript>no</noscript><template><p>no</p></template>
    <h2>목록</h2><ul><li>하나</li><li><p>둘</p></li></ul>
    <table><tr><th>k</th><th>v</th></tr><tr><td><p>x</p></td><td>1</td></tr></table>
    <pre>
def f():
    return 1</pre>line<br>break</body></html>"""
    text, sections, title = parse.parse_html(raw, CFG)
    assert text == (
        "intro\n첫 장\na & b\n목록\n- 하나\n- 둘\nk | v\nx | 1\ndef f():\n    return 1\nline\nbreak"
    )
    assert title == "페이지 제목"
    assert [s.heading_path for s in sections] == [(), ("첫 장",), ("첫 장", "목록")]
    assert_covering(text, sections)


def test_html_title_falls_back_to_h1_and_unclosed_skip_fails() -> None:
    assert parse.parse_html("<h2>x</h2><h1>y</h1>", CFG)[2] == "y"
    assert parse.parse_html("<p>x</p>", CFG)[2] is None
    with pytest.raises(DataError, match="unclosed <template>"):
        parse.parse_html("<p>a</p><template><p>lost</p>", CFG)


def write(tmp_path: Path, name: str, data: bytes) -> str:
    (tmp_path / name).write_bytes(data)
    return file_sha256(tmp_path / name)


def test_parse_source_fields(tmp_path: Path) -> None:
    (tmp_path / "sub").mkdir()
    sha = write(tmp_path, "sub/노트.txt", "\ufeff안녕".encode())
    doc = parse.parse_source(tmp_path, "sub/노트.txt", sha, CFG)
    assert doc is not None
    assert doc.doc_id == text_sha256("sub/노트.txt")[:16]
    assert (doc.format, doc.title, doc.text, doc.content_sha256) == ("text", "노트", "안녕", sha)


def test_parse_source_errors(tmp_path: Path) -> None:
    sha = write(tmp_path, "a.md", b"# t")
    with pytest.raises(DataError, match="changed during the run"):
        parse.parse_source(tmp_path, "a.md", "0" * 64, CFG)
    with pytest.raises(DataError, match="cannot read"):
        parse.parse_source(tmp_path, "gone.md", sha, CFG)
    bad = write(tmp_path, "bad.md", b"\xff\xfe\x00a")
    with pytest.raises(DataError, match="bad.md: not valid UTF-8"):
        parse.parse_source(tmp_path, "bad.md", bad, CFG)
    nul = write(tmp_path, "nul.txt", b"a\x00b")
    with pytest.raises(DataError, match="nul.txt.*NUL"):
        parse.parse_source(tmp_path, "nul.txt", nul, CFG)


def make_context(tmp_path: Path, names: list[str]) -> StageContext:
    out = tmp_path / "out"
    out.mkdir(exist_ok=True)
    sources = [
        {"path": n, "sha256": file_sha256(tmp_path / n), "bytes": (tmp_path / n).stat().st_size}
        for n in names
    ]
    config = {**CFG, "sources": sources}
    return StageContext("parse", "", config, {}, {"corpus_dir": str(tmp_path)}, out)


def test_run_sorts_counts_and_is_deterministic(tmp_path: Path) -> None:
    write(tmp_path, "b.md", b"# B\nbody")
    write(tmp_path, "a.txt", b"hello")
    write(tmp_path, "empty.md", b"<!-- only a comment -->\n")
    ctx = make_context(tmp_path, ["empty.md", "b.md", "a.txt"])
    parse.run(ctx)
    docs: list[Document] = read_documents(ctx.out_dir / DOCUMENTS_FILE)
    assert [d.source_path for d in docs] == ["a.txt", "b.md"]
    assert ctx.stats == {
        "n_documents": 2,
        "n_chars": 11,
        "by_format": {"markdown": 1, "text": 1},
        "n_empty_skipped": 1,
    }
    first = (ctx.out_dir / DOCUMENTS_FILE).read_bytes()
    parse.run(ctx)
    assert (ctx.out_dir / DOCUMENTS_FILE).read_bytes() == first


def test_run_with_only_empty_documents_fails(tmp_path: Path) -> None:
    write(tmp_path, "empty.txt", b"  \n\n")
    with pytest.raises(DataError, match="no text found"):
        parse.run(make_context(tmp_path, ["empty.txt"]))


def make_pdf(pages: list[str]) -> bytes:
    """A minimal valid PDF: one Helvetica text object per page (empty string = blank page)."""
    kids = " ".join(f"{4 + 2 * i} 0 R" for i in range(len(pages)))
    objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        f"<< /Type /Pages /Kids [{kids}] /Count {len(pages)} >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    for i, content in enumerate(pages):
        stream = f"BT /F1 12 Tf 72 720 Td ({content}) Tj ET" if content else ""
        objects.append(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {5 + 2 * i} 0 R >>"
        )
        objects.append(f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream")
    out = b"%PDF-1.4\n"
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n{body}\nendobj\n".encode("ascii")
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    out += "".join(f"{o:010d} 00000 n \n" for o in offsets).encode()
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n".encode()
    return out + f"startxref\n{xref}\n%%EOF\n".encode()


def test_pdf_pages_become_sections(tmp_path: Path) -> None:
    pytest.importorskip("pypdf")
    sha = write(tmp_path, "doc.pdf", make_pdf(["First page", "", "Third page"]))
    doc = parse.parse_source(tmp_path, "doc.pdf", sha, CFG)
    assert doc is not None
    assert doc.text == "First page\n\nThird page"
    assert doc.sections == (
        Section(("p.1",), 1, 0, 12),
        Section(("p.3",), 1, 12, 22),
    )
    assert (doc.format, doc.title) == ("pdf", "doc")


def test_damaged_pdf_fails(tmp_path: Path) -> None:
    pytest.importorskip("pypdf")
    sha = write(tmp_path, "x.pdf", b"not a pdf at all")
    with pytest.raises(DataError, match="x.pdf: unreadable PDF"):
        parse.parse_source(tmp_path, "x.pdf", sha, CFG)


def test_missing_pypdf_message(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    sha = write(tmp_path, "x.pdf", make_pdf(["x"]))
    monkeypatch.setitem(sys.modules, "pypdf", None)  # makes "import pypdf" raise ImportError
    with pytest.raises(DataError, match=r"pip install 'aibw-rag\[pdf\]'"):
        parse.parse_source(tmp_path, "x.pdf", sha, CFG)


# -- regressions: silent loss or corruption of content -------------------------------------------


def test_rules_around_markdown_are_not_front_matter() -> None:
    raw = "---\n# 제목\n본문 A…\n## 둘\n내용\n---\n본문 B"
    text, sections, title = parse.parse_markdown(raw, CFG)
    assert text == "제목\n본문 A…\n둘\n내용\n본문 B"
    assert title == "제목"
    assert [s.heading_path for s in sections] == [("제목",), ("제목", "둘")]
    assert md("---\n- a\n- b\n---\nbody") == "- a\n- b\nbody"  # a list, no key
    assert md("---\n#only a comment\n---\nbody") == "#only a comment\nbody"


def test_yaml_front_matter_is_still_stripped() -> None:
    raw = "---\n제목: 값\ntitle: t\ntags:\n- a\n  - b\nnote: |\n  text\n#comment\n\nk:\n---\nbody"
    assert parse.parse_markdown(raw, CFG)[::2] == ("body", "t")


def test_unclosed_comment_does_not_reach_into_a_fence() -> None:
    raw = "앞 <!-- 설명…\n\n# 중요한 제목\n본문\n```mermaid\nA --> B\n```\n끝"
    text, sections, _ = parse.parse_markdown(raw, CFG)
    assert text == "앞 <!-- 설명…\n\n중요한 제목\n본문\n끝"
    assert [s.heading_path for s in sections] == [(), ("중요한 제목",)]


def test_commented_out_fence_with_arrow_is_removed_whole() -> None:
    assert md("a\n<!--\n```mermaid\nA --> B\n```\n-->\nb") == "a\nb"
    assert md("a\n<!--\n```\nhidden\n-->\nb") == "a\nb"  # an odd fence line inside


def test_a_stray_comment_opener_never_pairs_with_a_later_arrow() -> None:
    # An opener at the start of a line closes only on a later line that ends with "-->".
    raw = "<!-- TODO: fix\n\n## Section\n\nbody text\n\nA --> B is the flow\n\nend"
    text, sections, _ = parse.parse_markdown(raw, CFG)
    assert text == "<!-- TODO: fix\n\nSection\n\nbody text\n\nA --> B is the flow\n\nend"
    assert [s.heading_path for s in sections] == [(), ("Section",)]
    # ... and not on such a line inside a code block.
    assert md("<!-- stray\n\nPARA\n\n```\nx -->\n```\n\nEND") == (
        "<!-- stray\n\nPARA\n\nx -->\n\nEND"
    )

    # An opener after other text closes only within its own paragraph.
    raw = "Type <!-- to open a comment.\n\nPARA-A\n\n```text\nstep1 -->\nstep2\n```\n\nPARA-B"
    assert md(raw) == "Type <!-- to open a comment.\n\nPARA-A\n\nstep1 -->\nstep2\n\nPARA-B"
    raw = "A <!-- note\nB\n```\na --> b\n```\nIMPORTANT\n\nlast --> end"
    assert md(raw) == "A <!-- note\nB\na --> b\nIMPORTANT\n\nlast --> end"
    assert md("a <!-- start\nmore\nend --> b\nc") == "a\n b\nc"


def test_inside_a_comment_nothing_is_content_until_the_first_closing_mark() -> None:
    # Another "<!--" inside a comment is comment text; it neither nests nor cancels the comment.
    assert md("<!--\nSECRET note about `<!--` syntax\n-->\nafter") == "after"
    assert md("<!--\nSECRET draft\n<!-- todo -->\n-->\nafter") == "-->\nafter"
    assert md("x <!-- one\ny\n<!-- two -->\nz") == "x\nz"
    # The first "-->" on the closing line ends the comment; the rest of that line is text.
    assert md("<!-- a\nb --> VISIBLE -->\nafter") == " VISIBLE -->\nafter"
    # "<!-->" and "<!--->" are complete, empty comments.
    assert md("<!-->x") == "x" and md("a <!---> b") == "a  b"
    # The info string of a code fence is not searched for comments.
    assert md("```html <!-- x\ncode\n```\nafter") == "code\nafter"


def test_comment_rules_hold_on_generated_documents() -> None:
    """Visible words stay and hidden words go, for documents built from well-formed comments,
    stray inline openers, and code blocks whose lines end with arrows."""
    import random

    rng = random.Random(20261224)
    for _ in range(400):
        blocks: list[str] = []
        visible: list[str] = []
        hidden: list[str] = []

        def word(
            bucket: list[str], prefix: str, v: list[str] = visible, h: list[str] = hidden
        ) -> str:
            bucket.append(f"{prefix}{len(v) + len(h)}x")
            return bucket[-1]

        for _ in range(rng.randint(1, 8)):
            kind = rng.choice(["para", "block", "inline", "fence", "stray", "heading"])
            if kind == "para":
                blocks.append(f"{word(visible, 'V')} plain text\n{word(visible, 'V')} more")
            elif kind == "heading":
                blocks.append(f"## {word(visible, 'V')}")
            elif kind == "block":
                inner = [f"{word(hidden, 'H')} draft"]
                if rng.random() < 0.5:
                    inner += ["", f"# {word(hidden, 'H')}", ""]
                if rng.random() < 0.5:
                    inner += ["```", f"{word(hidden, 'H')} -->", "```"]
                if rng.random() < 0.5:
                    inner.append(f"{word(hidden, 'H')} --> arrow in prose, `<!--` in code")
                blocks.append("<!--\n" + "\n".join(inner) + "\n-->")
            elif kind == "inline":
                blocks.append(
                    f"{word(visible, 'V')} <!-- {word(hidden, 'H')}\n"
                    f"{word(hidden, 'H')} --> {word(visible, 'V')}"
                )
            elif kind == "fence":
                blocks.append(f"```text\n{word(visible, 'V')} -->\n{word(visible, 'V')} <!--\n```")
            else:
                blocks.append(f"{word(visible, 'V')} then a stray <!-- opener {word(visible, 'V')}")
        raw = "\n\n".join(blocks)
        for newline in ("\n", "\r\n"):
            text = md(raw.replace("\n", newline))
            words = set(text.replace("#", " ").split())
            assert not [w for w in visible if w not in words], raw
            assert not [w for w in hidden if w in words], raw


@pytest.mark.parametrize("raw", ["a<b 그리고 c>d", "x < y > z", "<a 값=1>", "</b 그리고>"])
def test_non_tags_survive(raw: str) -> None:
    assert md(raw) == raw


def test_real_tags_are_still_removed() -> None:
    raw = "<a href=\"x>y\" data-a='1' hidden x=2>in</a ><img src=i.png/><hr />"
    assert md(raw) == "in"


@pytest.mark.parametrize("opener", ["```mermaid", "> ```mermaid"])
def test_unclosed_dropped_fence_keeps_its_content(opener: str) -> None:
    quote = "> " if opener.startswith(">") else ""
    raw = f"{opener}\n{quote}# 다음 장\n{quote}아주 중요한 본문"
    for keep_code in (True, False):
        counts: Counter[str] = Counter()
        config = parse.normalize_config({"keep_code": keep_code})
        assert parse.parse_markdown(raw, config, counts)[0] == "# 다음 장\n아주 중요한 본문"
        assert counts == {"n_unclosed_fences": 1}


def test_run_reports_unclosed_fences(tmp_path: Path) -> None:
    write(tmp_path, "a.md", b"```mermaid\nx")
    write(tmp_path, "b.md", b"```mermaid\ny\n```\nz\n```mermaid\nw")
    ctx = make_context(tmp_path, ["a.md", "b.md"])
    parse.run(ctx)
    assert ctx.stats["n_unclosed_fences"] == 2


def test_only_terminated_entities_are_decoded() -> None:
    url = "/api?lang=ko&region=kr&copy=1"
    assert md(url) == url
    assert md("&region; &copy; &amp; &#65; &#x41;") == "&region; © & A A"


def test_break_in_a_table_cell_is_a_space() -> None:
    raw = "| h | v |\n|---|---|\n| 첫줄<br>둘째줄 | 값 |\n\nx<br>y"
    assert md(raw) == "h | v\n첫줄 둘째줄 | 값\n\nx\ny"


def test_carriage_return_references_become_newlines_or_spaces() -> None:
    assert parse.parse_html("<pre>a&#13;b&#13;&#10;c</pre>", CFG)[0] == "a\nb\nc"
    assert "\r" not in parse.parse_html("<title>t&#13;</title><p>a&#13;b</p>", CFG)[0]
    assert md("a&#13;b") == "a b"


@pytest.mark.parametrize(
    "raw",
    ["<h2><div>제목</div></h2>", "<h2>\n <p><span>제목</span></p>\n</h2>"],
)
def test_block_inside_html_heading_keeps_the_heading(raw: str) -> None:
    text, sections, _ = parse.parse_html(raw + "<p>본문</p>", CFG)
    assert text == "제목\n본문"
    assert sections == (Section(("제목",), 2, 0, 5),)


def test_empty_html_heading_does_not_claim_the_next_block() -> None:
    assert parse.parse_html("<h2></h2><p>본문</p>", CFG)[1] == (Section((), 0, 0, 2),)


@pytest.mark.parametrize(
    "unit",
    [
        "**a ",
        " _a",
        " __a",
        "~~a ",
        " *a",
        '{"a_b": "x\\n\\"y\\"", "c": [1, "*d"]}, ',
        '\\" <!-- ',
        "<!-- x --> ",
        "<!--> ",
        "`c` <!-- x --> ",
    ],
)
def test_long_single_line_is_fast(unit: str) -> None:
    line = unit * (40_000 // len(unit))
    started = time.perf_counter()
    md(line)
    assert time.perf_counter() - started < 2.0


def test_document_title_is_nfc_like_the_text(tmp_path: Path) -> None:
    path = tmp_path / "t.md"
    path.write_bytes("# e\u0301t\n\nbody".encode())
    document = parse.parse_source(tmp_path, "t.md", file_sha256(path), CFG)
    assert document is not None and document.title == "\u00e9t"


@pytest.mark.parametrize(
    "raw",
    [
        "``` <!-- `\n-->\n```\nVISIBLE1\n\nVISIBLE2\n\n# H\n\nVISIBLE3\n",
        "# Doc\n\n```js <!-- TODO: replace `foo`\nwith bar -->\nVISIBLE1\n```\n\n## Next\n\n"
        "VISIBLE2\n\nVISIBLE3\n",
        "~~~ <!-- ~\n-->\n~~~\nVISIBLE1\n\nVISIBLE2\n\nVISIBLE3\n",
        "> ``` <!-- `\n> -->\n> ```\nVISIBLE1\n\nVISIBLE2\n\nVISIBLE3\n",
    ],
)
def test_what_a_comment_leaves_of_a_line_never_opens_a_fence(raw: str) -> None:
    """Once did: the fence then took the comment's closing line as code, the comment never
    ended, and everything after it was deleted."""
    for text in (md(raw), md(raw.replace("\n", "\r\n")), md(raw, keep_code=False)):
        assert all(word in text for word in ("VISIBLE1", "VISIBLE2", "VISIBLE3"))


def test_an_inline_comment_does_not_close_on_a_fence_line() -> None:
    assert md("Keep <!-- THIS\n``` -->\ncode line\n") == "Keep <!-- THIS\ncode line"
    assert md("<!--\n``` -->\ntext\n") == "text"  # a block comment may hold a fence line


def test_many_unclosed_fence_openers_are_scanned_once() -> None:
    for raw in ("```x\n" * 20_000, "> ```x\n~~~y\n" * 10_000, "````a\n```b\n" * 10_000):
        started = time.perf_counter()
        md(raw)
        assert time.perf_counter() - started < 5.0  # was 80 s for 20,000 lines


def test_nothing_after_the_last_closing_mark_is_ever_hidden() -> None:
    """Whatever mix of comment marks and fences comes first, a comment cannot outlive the last
    ``-->`` of the document."""
    import random

    pieces = [
        "``` <!-- `", "```", "```js", "~~~", "<!--", "-->", "x -->", "``` -->", "a <!-- b",
        "<!-- c -->", "> ```", "> <!--", "> -->", "", "plain", "# head", "`code` <!--",
    ]  # fmt: skip
    rng = random.Random(7)
    for _ in range(3000):
        head = [rng.choice(pieces) for _ in range(rng.randint(1, 9))]
        tail = [rng.choice(["", "plain", "# head", "```", "> ```", "~~~"]) for _ in range(3)]
        raw = "\n".join([*head, "ok -->", *tail, "LASTWORD", ""])
        for text in (md(raw), md(raw.replace("\n", "\r\n"))):
            assert "LASTWORD" in text, raw
