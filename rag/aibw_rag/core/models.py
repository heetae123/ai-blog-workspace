"""Records passed between stages and the JSONL files that hold them.

File names are part of the contract between stages:

- parse    -> ``documents.jsonl`` (one ``Document`` per line)
- chunk    -> ``chunks.jsonl``    (one ``Chunk`` per line, in corpus order)
- retrieve -> ``results.jsonl``   (one ``QueryResult`` per question)
- rerank   -> ``results.jsonl``   (same shape, re-ordered and cut to ``top_n``)
- generate -> ``answers.jsonl``   (one ``Answer`` per question)
- evaluate -> ``metrics.json`` and ``per_query.jsonl``

Offsets are character offsets into ``Document.text``. For every chunk,
``document.text[chunk.start:chunk.end] == chunk.text`` holds; evaluation relies on it to decide
whether a chunk covers a gold evidence span, independent of the chunking strategy.
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .errors import DataError

DOCUMENTS_FILE = "documents.jsonl"
CHUNKS_FILE = "chunks.jsonl"
RESULTS_FILE = "results.jsonl"
ANSWERS_FILE = "answers.jsonl"
METRICS_FILE = "metrics.json"
PER_QUERY_FILE = "per_query.jsonl"


@dataclass(frozen=True)
class Section:
    """A heading and the text under it, up to the next heading of any level.

    ``level`` 0 with an empty ``heading_path`` is text before the first heading.
    """

    heading_path: tuple[str, ...]
    level: int
    start: int
    end: int

    def to_dict(self) -> dict[str, Any]:
        return {
            "heading_path": list(self.heading_path),
            "level": self.level,
            "start": self.start,
            "end": self.end,
        }

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> Section:
        return cls(tuple(d["heading_path"]), int(d["level"]), int(d["start"]), int(d["end"]))


@dataclass(frozen=True)
class Document:
    doc_id: str  # stable id derived from source_path
    source_path: str  # POSIX path relative to the corpus folder
    format: str  # "markdown" | "text" | "html" | "pdf"
    title: str
    text: str  # normalized plain text; all offsets refer to this string
    sections: tuple[Section, ...]  # ordered, non-overlapping, covering the whole text
    content_sha256: str  # digest of the source file bytes

    def to_dict(self) -> dict[str, Any]:
        return {
            "doc_id": self.doc_id,
            "source_path": self.source_path,
            "format": self.format,
            "title": self.title,
            "text": self.text,
            "sections": [s.to_dict() for s in self.sections],
            "content_sha256": self.content_sha256,
        }

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> Document:
        return cls(
            doc_id=d["doc_id"],
            source_path=d["source_path"],
            format=d["format"],
            title=d["title"],
            text=d["text"],
            sections=tuple(Section.from_dict(s) for s in d["sections"]),
            content_sha256=d["content_sha256"],
        )


@dataclass(frozen=True)
class Chunk:
    chunk_id: str  # "<doc_id>:<index>"
    doc_id: str
    source_path: str
    index: int  # position of the chunk inside its document, from 0
    start: int
    end: int
    text: str  # exactly document.text[start:end]
    heading_path: tuple[str, ...]  # headings above the chunk's first character

    def to_dict(self) -> dict[str, Any]:
        return {
            "chunk_id": self.chunk_id,
            "doc_id": self.doc_id,
            "source_path": self.source_path,
            "index": self.index,
            "start": self.start,
            "end": self.end,
            "text": self.text,
            "heading_path": list(self.heading_path),
        }

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> Chunk:
        return cls(
            chunk_id=d["chunk_id"],
            doc_id=d["doc_id"],
            source_path=d["source_path"],
            index=int(d["index"]),
            start=int(d["start"]),
            end=int(d["end"]),
            text=d["text"],
            heading_path=tuple(d["heading_path"]),
        )


@dataclass(frozen=True)
class Hit:
    """One retrieved chunk. ``rank`` starts at 1. ``detail`` explains the score: per-retriever
    rank and score after retrieval, previous rank and rerank parts after reranking."""

    chunk_id: str
    rank: int
    score: float
    detail: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "chunk_id": self.chunk_id,
            "rank": self.rank,
            "score": self.score,
            "detail": self.detail,
        }

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> Hit:
        return cls(d["chunk_id"], int(d["rank"]), float(d["score"]), dict(d.get("detail") or {}))


@dataclass(frozen=True)
class QueryResult:
    query_id: str
    query: str
    hits: tuple[Hit, ...]
    timing_ms: dict[str, float] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "query_id": self.query_id,
            "query": self.query,
            "hits": [h.to_dict() for h in self.hits],
            "timing_ms": self.timing_ms,
        }

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> QueryResult:
        return cls(
            query_id=d["query_id"],
            query=d["query"],
            hits=tuple(Hit.from_dict(h) for h in d["hits"]),
            timing_ms=dict(d.get("timing_ms") or {}),
        )


@dataclass(frozen=True)
class Citation:
    """``marker`` is the number shown in the answer text as ``[marker]``."""

    marker: int
    chunk_id: str

    def to_dict(self) -> dict[str, Any]:
        return {"marker": self.marker, "chunk_id": self.chunk_id}

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> Citation:
        return cls(int(d["marker"]), d["chunk_id"])


@dataclass(frozen=True)
class Answer:
    query_id: str
    query: str
    answer: str
    abstained: bool  # the generator found no usable evidence and declined to answer
    citations: tuple[Citation, ...]
    context_chunk_ids: tuple[str, ...]  # chunks given to the generator, in prompt order
    prompt: str  # the full text given (or that would be given) to a language model
    generator: dict[str, Any]  # {"kind": ..., "model": ...}
    timing_ms: dict[str, float] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "query_id": self.query_id,
            "query": self.query,
            "answer": self.answer,
            "abstained": self.abstained,
            "citations": [c.to_dict() for c in self.citations],
            "context_chunk_ids": list(self.context_chunk_ids),
            "prompt": self.prompt,
            "generator": self.generator,
            "timing_ms": self.timing_ms,
        }

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> Answer:
        return cls(
            query_id=d["query_id"],
            query=d["query"],
            answer=d["answer"],
            abstained=bool(d["abstained"]),
            citations=tuple(Citation.from_dict(c) for c in d["citations"]),
            context_chunk_ids=tuple(d["context_chunk_ids"]),
            prompt=d["prompt"],
            generator=dict(d["generator"]),
            timing_ms=dict(d.get("timing_ms") or {}),
        )


@dataclass(frozen=True)
class Evidence:
    """A gold passage: ``quote`` must occur in the parsed text of ``source_path``.

    Entries of one question with the same ``group`` are alternatives: finding any of them is
    enough. An entry without a group stands for itself.
    """

    source_path: str
    quote: str
    group: str | None = None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"source_path": self.source_path, "quote": self.quote}
        if self.group is not None:
            out["group"] = self.group
        return out

    @classmethod
    def from_dict(cls, d: Any) -> Evidence:
        """Strict: unknown keys and empty or non-string values raise ``DataError``."""
        ok = (
            isinstance(d, dict)
            and {"source_path", "quote"} <= set(d) <= {"source_path", "quote", "group"}
            and all(isinstance(v, str) and v.strip() for v in d.values())
        )
        if not ok:
            raise DataError(
                "each evidence needs non-empty 'source_path' and 'quote', optionally a "
                "non-empty string 'group', and nothing else"
            )
        return cls(d["source_path"], d["quote"], d.get("group"))


def _parse_evidence(raw: Iterable[Any], where: str) -> tuple[Evidence, ...]:
    """The evidence of one question; the same ``(source_path, quote)`` twice is an error."""
    out: list[Evidence] = []
    seen: set[tuple[str, str]] = set()
    for entry in raw:
        try:
            evidence = Evidence.from_dict(entry)
        except DataError as exc:
            raise DataError(f"{where}: {exc}") from exc
        key = (evidence.source_path, evidence.quote)
        if key in seen:
            raise DataError(f"{where}: duplicate evidence {key}")
        seen.add(key)
        out.append(evidence)
    return tuple(out)


@dataclass(frozen=True)
class EvalItem:
    """One evaluation question. ``answerable=False`` means the corpus holds no answer and the
    right behaviour is to decline; such items have no evidence."""

    id: str
    query: str
    evidence: tuple[Evidence, ...]
    answer: str | None = None
    answerable: bool = True

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "query": self.query,
            "evidence": [e.to_dict() for e in self.evidence],
            "answer": self.answer,
            "answerable": self.answerable,
        }

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> EvalItem:
        return cls(
            id=d["id"],
            query=d["query"],
            evidence=_parse_evidence(d.get("evidence", []), f"question {d['id']!r}"),
            answer=d.get("answer"),
            answerable=bool(d.get("answerable", True)),
        )


# -- JSONL ---------------------------------------------------------------------------------------


def write_jsonl(path: Path, rows: Iterable[dict[str, Any]]) -> int:
    n = 0
    with path.open("w", encoding="utf-8", newline="\n") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False, allow_nan=False))
            f.write("\n")
            n += 1
    return n


def read_jsonl(path: Path) -> Iterator[dict[str, Any]]:
    with path.open("r", encoding="utf-8") as f:
        lines = enumerate(f, start=1)
        while True:
            try:
                number, line = next(lines)
            except StopIteration:
                return
            except UnicodeDecodeError as exc:
                raise DataError(f"{path.name} is not UTF-8 text ({exc})") from exc
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except ValueError as exc:
                raise DataError(f"{path.name} line {number}: not valid JSON ({exc})") from exc
            if not isinstance(row, dict):
                raise DataError(f"{path.name} line {number}: expected a JSON object")
            yield row


def read_documents(path: Path) -> list[Document]:
    return [Document.from_dict(d) for d in read_jsonl(path)]


def read_chunks(path: Path) -> list[Chunk]:
    return [Chunk.from_dict(d) for d in read_jsonl(path)]


def read_query_results(path: Path) -> list[QueryResult]:
    return [QueryResult.from_dict(d) for d in read_jsonl(path)]


def read_answers(path: Path) -> list[Answer]:
    return [Answer.from_dict(d) for d in read_jsonl(path)]


def load_eval_items(path: Path) -> list[EvalItem]:
    """Read an evaluation set and reject anything that would silently distort the scores."""
    if not path.is_file():
        raise DataError(f"evaluation file not found: {path}")
    items: list[EvalItem] = []
    seen: set[str] = set()
    for number, row in enumerate(read_jsonl(path), start=1):
        where = f"{path.name} item {number}"
        unknown = set(row) - {"id", "query", "evidence", "answer", "answerable"}
        if unknown:
            raise DataError(f"{where}: unknown field(s) {sorted(unknown)}")
        item_id, query = row.get("id"), row.get("query")
        if not isinstance(item_id, str) or not item_id.strip():
            raise DataError(f"{where}: 'id' must be a non-empty string")
        if item_id in seen:
            raise DataError(f"{where}: duplicate id {item_id!r}")
        seen.add(item_id)
        if not isinstance(query, str) or not query.strip():
            raise DataError(f"{where}: 'query' must be a non-empty string")
        answer = row.get("answer")
        if answer is not None and (not isinstance(answer, str) or not answer.strip()):
            raise DataError(f"{where}: 'answer' must be a non-empty string when given")
        answerable = row.get("answerable", True)
        if not isinstance(answerable, bool):
            raise DataError(f"{where}: 'answerable' must be true or false")
        raw_evidence = row.get("evidence", [])
        if not isinstance(raw_evidence, list):
            raise DataError(f"{where}: 'evidence' must be a list")
        evidence = _parse_evidence(raw_evidence, f"{where} (id {item_id!r})")
        if answerable and not evidence:
            raise DataError(f"{where}: an answerable question needs at least one evidence")
        if not answerable and (evidence or answer is not None):
            raise DataError(f"{where}: an unanswerable question must not have evidence or answer")
        items.append(EvalItem(item_id, query, evidence, answer, answerable))
    if not items:
        raise DataError(f"evaluation file is empty: {path}")
    return items
