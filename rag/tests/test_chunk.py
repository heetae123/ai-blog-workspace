from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from aibw_rag.core.errors import ConfigError, DataError
from aibw_rag.core.hashing import file_sha256
from aibw_rag.core.models import (
    CHUNKS_FILE,
    DOCUMENTS_FILE,
    Chunk,
    Document,
    Section,
    read_chunks,
    read_documents,
)
from aibw_rag.core.stage import Lab
from aibw_rag.stages import chunk, parse


def doc(markdown: str, name: str = "d.md") -> Document:
    text, sections, _ = parse.parse_markdown(markdown, parse.normalize_config({}))
    return Document(name, name, "markdown", name, text, sections, "0" * 64)


def cfg(**values: Any) -> dict[str, Any]:
    return chunk.normalize_config(values)


def texts(document: Document, **values: Any) -> list[str]:
    return [c.text for c in chunk.chunk_document(document, cfg(**values))]


def assert_invariants(document: Document, chunks: list[Chunk]) -> None:
    covered: set[int] = set()
    for index, c in enumerate(chunks):
        assert document.text[c.start : c.end] == c.text
        assert c.text and c.text == c.text.strip()
        assert c.chunk_id == f"{document.doc_id}:{index}"
        assert (c.index, c.doc_id, c.source_path) == (index, document.doc_id, document.source_path)
        covered.update(range(c.start, c.end))
    assert [c.start for c in chunks] == sorted(c.start for c in chunks)
    assert all(ch.isspace() or i in covered for i, ch in enumerate(document.text))


KOREAN = (
    "머리말 문장입니다. 두 번째 문장입니다.\n\n# A00 공통 기반\n## 2. 범위\n### 2.1 포함\n"
    + "이 문서는 블로그 작성 도구의 범위를 설명합니다. " * 12
    + "\n\n### 2.2 제외\n- 결제 기능\n- 모바일 앱\n\n## 3. 긴 낱말\n"
    + "가" * 400
    + "\n## 끝"
)
DOCUMENTS = [
    KOREAN,
    "word " * 500,
    "x" * 1000,
    "짧음",
    "# 제목만\n## 또 제목만",
    "One. Two! Three? " * 30 + "\n\n1. item\n2. item\n",
]


@pytest.mark.parametrize("markdown", DOCUMENTS)
@pytest.mark.parametrize("strategy", ["heading", "sentence", "fixed"])
@pytest.mark.parametrize(
    "sizes",
    [
        {},
        {"max_chars": 50},
        {"max_chars": 120, "overlap_chars": 60, "overlap_sentences": 3, "min_chars": 60},
        {"max_chars": 73, "overlap_chars": 0, "overlap_sentences": 0, "min_chars": 0},
    ],
)
def test_invariants(markdown: str, strategy: str, sizes: dict[str, int]) -> None:
    document = doc(markdown)
    config = cfg(strategy=strategy, **sizes)
    chunks = chunk.chunk_document(document, config)
    assert_invariants(document, chunks)
    # Only merged tails may exceed max_chars, by less than min_chars plus the joining blank line.
    assert all(len(c.text) <= config["max_chars"] + config["min_chars"] + 2 for c in chunks)
    assert chunk.chunk_document(document, config) == chunks


def test_normalize_config() -> None:
    assert cfg() == {
        "strategy": "heading",
        "max_chars": 800,
        "overlap_chars": 100,
        "overlap_sentences": 1,
        "min_chars": 50,
    }
    assert cfg(max_chars=60)["overlap_chars"] == 30
    assert cfg(max_chars=60)["min_chars"] == 30


@pytest.mark.parametrize(
    "raw",
    [
        {"max_char": 100},
        {"strategy": "semantic"},
        {"max_chars": 49},
        {"max_chars": 100, "overlap_chars": 51},
        {"max_chars": 100, "min_chars": 51},
        {"overlap_chars": -1},
        {"overlap_sentences": -1},
        {"max_chars": "800"},
    ],
)
def test_normalize_config_rejects(raw: dict[str, Any]) -> None:
    with pytest.raises(ConfigError):
        chunk.normalize_config(raw)


def test_fixed_windows_without_spaces() -> None:
    document = doc("".join(chr(ord("a") + i % 26) for i in range(130)))
    chunks = chunk.chunk_document(
        document, cfg(strategy="fixed", max_chars=60, overlap_chars=10, min_chars=0)
    )
    assert [(c.start, c.end) for c in chunks] == [(0, 60), (50, 110), (100, 130)]


def test_fixed_window_ends_at_whitespace_in_last_fifth() -> None:
    # The space at offset 45 lies in the last 10 characters (40..49) of the first window.
    document = doc("a" * 45 + " " + "b" * 40)
    chunks = chunk.chunk_document(
        document, cfg(strategy="fixed", max_chars=50, overlap_chars=0, min_chars=0)
    )
    assert [c.text for c in chunks] == ["a" * 45, "b" * 40]
    # A space before the last fifth is ignored and the word is cut.
    early = doc("a" * 20 + " " + "b" * 60)
    assert texts(early, strategy="fixed", max_chars=50, overlap_chars=0, min_chars=0) == [
        "a" * 20 + " " + "b" * 29,
        "b" * 31,
    ]


def test_short_final_fragment_is_merged() -> None:
    document = doc("x" * 110)
    assert [len(t) for t in texts(document, strategy="fixed", max_chars=100, overlap_chars=0)] == [
        110
    ]
    assert [
        len(t)
        for t in texts(document, strategy="fixed", max_chars=100, overlap_chars=0, min_chars=10)
    ] == [100, 10]


S1, S2, S3, S4 = (c * 19 + "." for c in "abcd")


def test_sentence_packing_and_overlap() -> None:
    document = doc(" ".join([S1, S2, S3, S4]))  # 20 characters each, 41 for a pair
    common: dict[str, Any] = {"strategy": "sentence", "max_chars": 50, "min_chars": 0}
    assert texts(document, overlap_sentences=1, **common) == [
        f"{S1} {S2}",
        f"{S2} {S3}",
        f"{S3} {S4}",
    ]
    assert texts(document, overlap_sentences=0, **common) == [f"{S1} {S2}", f"{S3} {S4}"]
    # A huge overlap still advances one sentence per chunk.
    assert texts(document, overlap_sentences=9, **common) == texts(
        document, overlap_sentences=1, **common
    )


def test_overlap_that_leaves_no_room_is_dropped() -> None:
    long = "z" * 44 + "."
    document = doc(f"{S1} {S2} {long}")
    assert texts(document, strategy="sentence", max_chars=50, min_chars=0) == [
        f"{S1} {S2}",
        long,
    ]


def test_oversized_sentence_is_cut() -> None:
    document = doc(f"{S1}\n{'q' * 120}\n{S2}")
    assert texts(document, strategy="sentence", max_chars=50, min_chars=0) == [
        S1,
        "q" * 50,
        "q" * 50,
        "q" * 20,
        S2,
    ]


def test_sentence_heading_path_is_that_of_first_character() -> None:
    document = doc(f"# A\n{S1}\n## B\n{S2}")
    chunks = chunk.chunk_document(document, cfg(strategy="sentence", max_chars=800))
    assert [c.heading_path for c in chunks] == [("A",)]


def test_heading_merges_empty_headings_forward() -> None:
    body = "범위에 포함되는 내용을 자세히 설명하는 문장입니다. 충분히 긴 본문입니다."
    document = doc(f"# 문서\n## 2. 범위\n### 2.1 포함\n{body}\n## 3. 일정\n{body}")
    chunks = chunk.chunk_document(document, cfg(min_chars=30))
    assert [(c.text, c.heading_path) for c in chunks] == [
        (f"문서\n2. 범위\n2.1 포함\n{body}", ("문서", "2. 범위", "2.1 포함")),
        (f"3. 일정\n{body}", ("문서", "3. 일정")),
    ]


def test_heading_short_last_section_joins_previous_chunk() -> None:
    body = "a" * 60
    chunks = chunk.chunk_document(doc(f"# One\n{body}\n# Tail\nx"), cfg())
    assert [(c.text, c.heading_path) for c in chunks] == [(f"One\n{body}\nTail\nx", ("One",))]
    # With nothing before it, a short unit is a chunk of its own.
    only = chunk.chunk_document(doc("# A\n## B"), cfg())
    assert [(c.text, c.heading_path) for c in only] == [("A\nB", ("A", "B"))]


def test_heading_long_section_never_crosses_boundary() -> None:
    document = doc(f"# A\n{S1} {S2} {S3}\n# B\n{S4}")
    chunks = chunk.chunk_document(document, cfg(max_chars=50, min_chars=0))
    assert [(c.text, c.heading_path) for c in chunks] == [
        (f"A\n{S1} {S2}", ("A",)),
        (f"{S2} {S3}", ("A",)),
        (f"B\n{S4}", ("B",)),
    ]


def test_document_without_sections_is_rejected() -> None:
    bad = Document("d", "d.md", "markdown", "d", "text", (), "0" * 64)
    with pytest.raises(DataError, match="no sections"):
        chunk.chunk_document(bad, cfg())
    empty = Document("d", "d.md", "markdown", "d", "", (Section((), 0, 0, 0),), "0" * 64)
    assert chunk.chunk_document(empty, cfg()) == []


def test_parse_and_chunk_through_lab(tmp_path: Path) -> None:
    corpus = tmp_path / "corpus"
    corpus.mkdir()
    (corpus / "가이드.md").write_text(KOREAN, encoding="utf-8")
    (corpus / "page.html").write_text(
        "<title>안내</title><h1>안내</h1><p>" + "설치 방법입니다. " * 30 + "</p>", encoding="utf-8"
    )
    (corpus / "memo.txt").write_text("메모입니다.\n" * 10, encoding="utf-8")
    # Same shape as pipeline.scan_sources.
    sources = [
        {"path": p.name, "sha256": file_sha256(p), "bytes": p.stat().st_size}
        for p in sorted(corpus.iterdir())
    ]
    lab = Lab(tmp_path / "var")
    try:

        def run_both(force: bool = False) -> tuple[bytes, bytes, dict[str, Any], str]:
            parsed = lab.run_stage(
                stage="parse",
                version=parse.VERSION,
                config={**parse.normalize_config({}), "sources": sources},
                fn=parse.run,
                params={"corpus_dir": str(corpus)},
                force=force,
            )
            chunked = lab.run_stage(
                stage="chunk",
                version=chunk.VERSION,
                config=cfg(max_chars=200),
                inputs={"documents": parsed.artifact},
                fn=chunk.run,
                force=force,
            )
            return (
                parsed.artifact.file(DOCUMENTS_FILE).read_bytes(),
                chunked.artifact.file(CHUNKS_FILE).read_bytes(),
                chunked.stats,
                chunked.status,
            )

        first_docs, first_chunks, stats, status = run_both()
        assert status == "succeeded"
        assert run_both()[3] == "reused"
        assert run_both(force=True)[:2] == (first_docs, first_chunks)

        out = tmp_path / "documents.jsonl"
        out.write_bytes(first_docs)
        documents = read_documents(out)
        (tmp_path / "chunks.jsonl").write_bytes(first_chunks)
        chunks = read_chunks(tmp_path / "chunks.jsonl")
    finally:
        lab.close()

    assert [d.source_path for d in documents] == ["memo.txt", "page.html", "가이드.md"]
    for d in documents:
        assert_invariants(d, [c for c in chunks if c.doc_id == d.doc_id])
    assert [c.doc_id for c in chunks] == sorted(
        (c.doc_id for c in chunks), key=[d.doc_id for d in documents].index
    )
    assert stats["n_documents"] == 3
    assert stats["n_chunks"] == len(chunks)
    assert stats["strategy"] == "heading"
    assert stats["max_chars_seen"] == max(len(c.text) for c in chunks)


def test_heading_long_section_short_last_piece_joins_the_piece_before() -> None:
    # Two sentences fill the first piece; the leftover "끝." is too short to be found on its own.
    first, second = "가" * 28 + ".", "나" * 28 + "."
    document = doc(f"# A\n{first} {second} 끝.\n# B\n{'다' * 40}")
    without = chunk.chunk_document(document, cfg(max_chars=62, min_chars=0, overlap_sentences=0))
    assert [c.text for c in without] == [f"A\n{first} {second}", "끝.", "B\n" + "다" * 40]
    merged = chunk.chunk_document(document, cfg(max_chars=62, min_chars=10, overlap_sentences=0))
    assert [(c.text, c.heading_path) for c in merged] == [
        (f"A\n{first} {second} 끝.", ("A",)),
        ("B\n" + "다" * 40, ("B",)),
    ]
    assert_invariants(document, merged)


def test_heading_short_section_is_not_attributed_to_the_next_chapter() -> None:
    first = "첫째 장의 본문입니다. " * 6
    second = "둘째 장의 본문입니다. " * 6
    document = doc(f"# 1장\n{first}\n## 1.3 요약\n짧은 요약.\n# 2장\n{second}")
    chunks = chunk.chunk_document(document, cfg(min_chars=30))
    assert [(c.text, c.heading_path) for c in chunks] == [
        (f"1장\n{first.strip()}\n1.3 요약\n짧은 요약.", ("1장",)),
        (f"2장\n{second.strip()}", ("2장",)),
    ]


def test_heading_short_section_without_a_previous_chunk_stays_alone() -> None:
    body = "a" * 60
    chunks = chunk.chunk_document(doc(f"# One\nx\n# Two\n{body}"), cfg())
    assert [(c.text, c.heading_path) for c in chunks] == [
        ("One\nx", ("One",)),
        (f"Two\n{body}", ("Two",)),
    ]


def test_heading_short_preamble_merges_into_the_first_heading() -> None:
    body = "a" * 60
    chunks = chunk.chunk_document(doc(f"머리말.\n\n# One\n{body}"), cfg())
    assert [(c.text, c.heading_path) for c in chunks] == [(f"머리말.\n\nOne\n{body}", ("One",))]


def test_heading_short_unit_does_not_extend_a_merged_tail_past_the_bound() -> None:
    a, b, c, d = (ch * 46 + "." for ch in "abcd")
    e, f = "e" * 39 + ".", "f" * 39 + "."
    document = doc(f"# A\n{a} {b} {c} {d} {e}\n## 끝\n{f}")
    chunks = chunk.chunk_document(document, cfg(max_chars=100, min_chars=50, overlap_sentences=0))
    assert [(x.text, x.heading_path) for x in chunks] == [
        (f"A\n{a} {b}", ("A",)),
        (f"{c} {d} {e}", ("A",)),
        (f"끝\n{f}", ("A", "끝")),
    ]
    assert_invariants(document, chunks)


def test_short_tail_behind_a_wide_gap_stays_alone() -> None:
    # Joined, the two sentences would span 40 + 30 + 3 = 73 > 50 + 10 + 2 characters.
    head, tail = "a" * 39 + ".", "bb."
    text = head + " " * 30 + tail
    section = Section((), 0, 0, len(text))
    document = Document("d", "d.txt", "text", "d", text, (section,), "0" * 64)
    assert texts(document, strategy="sentence", max_chars=50, min_chars=10) == [head, tail]


@pytest.mark.parametrize("overlap", [0, 1])
@pytest.mark.parametrize(("max_chars", "min_chars"), [(50, 25), (73, 36), (100, 50)])
def test_heading_size_bound_over_many_section_lengths(
    max_chars: int, min_chars: int, overlap: int
) -> None:
    config = cfg(max_chars=max_chars, min_chars=min_chars, overlap_sentences=overlap)
    levels = (1, 2, 2, 1, 3, 1)
    for seed in range(200):
        parts = []
        for i, level in enumerate(levels):
            count = (seed + i * 3) % 7  # number of sentences, possibly none
            body = " ".join(
                "가" * (1 + (seed * 7 + i * 13 + j * 29) % 60) + "." for j in range(count)
            )
            parts.append(f"{'#' * level} h{i}\n{body}")
        document = doc("\n".join(parts))
        chunks = chunk.chunk_document(document, config)
        assert_invariants(document, chunks)
        assert max(len(c.text) for c in chunks) <= max_chars + min_chars + 2, seed


def test_fixed_windows_around_a_long_whitespace_run_do_not_nest() -> None:
    # Trimming used to leave (24, 30) inside (0, 30) and (70, 94) inside (70, 100): the same text
    # twice, each taking a rank.
    document = doc("a" * 30 + " " * 40 + "b" * 30, "d.txt")
    spans = [
        (c.start, c.end)
        for c in chunk.chunk_document(
            document, cfg(strategy="fixed", max_chars=50, overlap_chars=25, min_chars=0)
        )
    ]
    for (s1, e1), (s2, e2) in zip(spans, spans[1:], strict=False):
        assert not (s1 <= s2 and e2 <= e1) and not (s2 <= s1 and e1 <= e2), spans
    assert_invariants(
        document,
        chunk.chunk_document(
            document, cfg(strategy="fixed", max_chars=50, overlap_chars=25, min_chars=0)
        ),
    )
