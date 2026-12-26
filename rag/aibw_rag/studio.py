"""The lab screen: one page and the small API behind it (``docs/planning/B00_RAG_LAB.md`` 3.6).

    GET    /  /assets/{name}           the screen (files in ``aibw_rag/web``)
    GET    /studio/state               what is selected and whether it can answer
    GET    /studio/examples            the example texts, to read them
    POST   /studio/settings            {"source": "example"|"mine", "method": "keyword"|...}
    PUT    /studio/files/{name}        raw file content, copied into the library
    DELETE /studio/files/{name}        removes the library copy only
    POST   /studio/prepare             parse -> chunk -> embed -> index; optional body as settings
    POST   /studio/ask                 {"query": "...", "source"?: ..., "method"?: ...}
    POST   /studio/simulate/search     {"query"?: "..."}  how the answer is found (3.7, scene 1)
    GET    /studio/simulate/learning                      a small network learning (scene 2)
    GET    /studio/simulate/settings   the same exam under several settings (scene 3)

``prepare`` and ``ask`` answer 409 ``CHANGED`` when the source or method sent with them is no
longer the selected one (another tab changed it).

The user never sees a setting file: each (source, method) pair is written as an experiment TOML
under ``<data_dir>/studio/experiments`` and run by the same pipeline as every other experiment.
Every error of these routes carries a Korean ``message`` meant to be shown as it is.

The local-only guard of the app (``api.create_app``) covers these routes too.
"""

from __future__ import annotations

import codecs
import json
import logging
import os
import threading
import time
import unicodedata
import uuid
from collections import OrderedDict
from collections.abc import Callable, Coroutine, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from time import monotonic, perf_counter
from typing import Any, Literal

from fastapi import APIRouter, FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.requests import ClientDisconnect

from .core.artifacts import ArtifactRef
from .core.config import ExperimentConfig, load_experiment
from .core.errors import ArtifactError, RagError
from .core.hashing import digest, file_sha256
from .core.models import DOCUMENTS_FILE, load_eval_items, read_jsonl
from .core.stage import Lab
from .pipeline import (
    KnownDigests,
    PipelineRun,
    QuerySession,
    experiment_fingerprint,
    run_experiment,
    scan_sources,
)
from .sim.compare import SETTINGS, SIZES, settings_view
from .sim.learn import learning_view
from .sim.search import search_view
from .stages.parse import SUPPORTED_SUFFIXES

MAX_FILE_BYTES = 20 * 1024 * 1024
MAX_FILES = 300
EXTENSIONS = (".md", ".markdown", ".txt", ".html", ".htm", ".pdf")
WEB_DIR = Path(__file__).resolve().parent / "web"

_MAX_NAME_BYTES = 255  # the file name limit of common file systems
_MAX_SESSIONS = 4
# Waits between attempts to replace or remove a file that something is reading (Windows).
_IN_USE_WAITS = (0.05, 0.1, 0.2, 0.4, 0.8)
_ASSET_TYPES = {".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8"}
# The files of the screen by name, listed once: a request is only ever compared with these.
_ASSETS = {
    path.relative_to(WEB_DIR).as_posix(): _ASSET_TYPES[path.suffix]
    for path in sorted(WEB_DIR.rglob("*"))
    if path.suffix in _ASSET_TYPES
}
_PAGE_HEADERS = {
    "Cache-Control": "no-cache",
    "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
}
# Reserved on Windows with any extension. Checked on every OS, so a library stays portable.
_RESERVED = frozenset(
    {"CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "CLOCK$"}
    | {f"{device}{digit}" for device in ("COM", "LPT") for digit in "0123456789¹²³"}
)
_FORBIDDEN_CHARS = frozenset('/\\:*?"<>|')
# Text decoded as CP949 is taken as Korean only if this share of its non-ASCII letters is
# everyday Hangul (the KS X 1001 syllables) ...
_MIN_HANGUL_SHARE = 0.7
# ... and single consonants and vowels ("ㅋㅋ") are fewer than the syllables: Japanese kana
# read as CP949 are such letters, and there they outnumber everything else.

Source = Literal["example", "mine"]
Method = Literal["keyword", "meaning", "both"]

_HEADING_CHUNKS = """[chunk]
strategy = "heading"
max_chars = 800
"""
_SENTENCE_CHUNKS = """[chunk]
strategy = "sentence"
max_chars = {max_chars}
overlap_sentences = 1
"""
_BM25 = """[[retriever]]
name = "bm25"
weight = 1.0
[retriever.embed]
kind = "bm25"
"""
_LSA = """[[retriever]]
name = "lsa"
weight = 1.0
[retriever.embed]
kind = "lsa"
dim = 24
seed = 0
[retriever.index]
kind = "{index}"
"""
# Copied from examples/experiments: bm25-sentence, lsa and hybrid-rrf (without its reranker).
_SEARCH: dict[str, str] = {
    "keyword": f"{_BM25}\n[retrieve]\ntop_k = 20\n",
    "meaning": f"{_LSA.format(index='flat')}\n[retrieve]\ntop_k = 20\n",
    "both": (
        f"{_BM25}\n{_LSA.format(index='auto')}\n"
        '[retrieve]\ntop_k = 20\nfusion = "rrf"\nrrf_k = 60\n'
    ),
}
_METHODS: dict[str, str] = {
    "keyword": f"{_SENTENCE_CHUNKS.format(max_chars=400)}\n{_SEARCH['keyword']}",
    "meaning": f"{_HEADING_CHUNKS}\n{_SEARCH['meaning']}",
    "both": f"{_HEADING_CHUNKS}\n{_SEARCH['both']}",
}

_STEP_LABELS = {
    ("parse", ""): "자료 읽기",
    ("chunk", ""): "글 나누기",
    ("embed", "bm25"): "낱말 세기",
    ("index", "bm25"): "낱말 찾아보기 만들기",
    ("embed", "lsa"): "비슷한 내용 살피기",
    ("index", "lsa"): "내용 찾아보기 만들기",
}

_SIMULATE_WAIT = 60.0  # seconds a simulation waits for a run, or a run for a simulation
_LOOK_AGAIN = 0.02  # seconds between two looks whether it is over
_MAX_MISSING_WORDS = 5
_MAX_MISSING_WORD_CHARS = 20

_log = logging.getLogger(__name__)


def _shown_answer(answer: Mapping[str, Any]) -> dict[str, Any]:
    """What the screen shows of an answer: the quoted passage as plain text, the number of the
    evidence it comes from, and the words of the question that the material does not have."""
    info = answer["generator"]
    sentences = info.get("sentences") or []
    text = ""
    for sentence in sentences:  # lines of a list stay lines
        text += ("\n" if sentence.get("new_line") else " ") + sentence["text"].strip()
    words = [
        word if len(word) <= _MAX_MISSING_WORD_CHARS else word[:_MAX_MISSING_WORD_CHARS] + "…"
        for word in list(info.get("missing_words") or [])[:_MAX_MISSING_WORDS]
    ]
    return {
        "text": text.strip() or answer["text"],
        "abstained": answer["abstained"],
        "from": sentences[0]["marker"] if sentences else None,
        "missing_words": words,
    }


_NO_ANSWER = {"text": "", "abstained": True, "from": None, "missing_words": []}


class StudioError(Exception):
    """``file`` is the user's file that has to go, if it is known which one."""

    def __init__(self, status: int, code: str, message: str, file: str | None = None) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.file = file


def _error(status: int, code: str, message: str, file: str | None = None) -> JSONResponse:
    about = {} if file is None else {"file": file}
    return JSONResponse({"error": {"code": code, "message": message, **about}}, status_code=status)


class _StudioRoute(APIRoute):
    """Turns every failure of a studio route into the error shape with a Korean message."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        original = super().get_route_handler()

        async def handler(request: Request) -> Response:
            try:
                return await original(request)
            except StudioError as exc:
                return _error(exc.status, exc.code, exc.message, exc.file)
            except (RequestValidationError, StarletteHTTPException, ClientDisconnect):
                return _error(422, "INVALID_REQUEST", _invalid_message(request.url.path))
            except OSError:
                _log.warning("studio: file problem", exc_info=True)
                return _error(500, "FILE_PROBLEM", _FILE_MESSAGE)
            except Exception:
                _log.exception("studio: request failed")
                return _error(
                    500,
                    "LAB_PROBLEM",
                    "처리하지 못했습니다. '준비하기'를 다시 누른 뒤 한 번 더 시도해 주세요.",
                )

        return handler


_FILE_MESSAGE = (
    "파일을 읽거나 쓰지 못했습니다. 다른 프로그램에서 열어 둔 파일이 있으면 닫고, "
    "저장 공간을 확인한 뒤 다시 시도해 주세요."
)


def _invalid_message(path: str) -> str:
    if path.endswith("/ask"):
        return "질문을 1자 이상 2000자 이하로 입력해 주세요."
    if path.endswith("/simulate/search"):
        return "질문을 1자 이상 200자 이하로 입력해 주세요."
    return "요청을 이해하지 못했습니다. 화면을 새로 고친 뒤 다시 시도해 주세요."


class SettingsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source: Source | None = None
    method: Method | None = None


class PrepareRequest(SettingsRequest):
    # What the page shows (``revision`` of the state it rendered), so that a page left behind by
    # a change made in another window is told instead of served.
    revision: str | None = Field(default=None, max_length=64)


class StudioAskRequest(PrepareRequest):
    query: str = Field(min_length=1, max_length=2000)


class SimulateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # What fits on the stage. Without a question: only what happens before there is one.
    query: str | None = Field(default=None, min_length=1, max_length=200)


def check_name(raw: str) -> str:
    """The NFC form of ``raw`` if it is a plain, portable file name of a supported type."""
    name = unicodedata.normalize("NFC", raw)
    bad = StudioError(
        400,
        "BAD_NAME",
        '이 파일 이름은 쓸 수 없습니다. 이름에서 / \\ : * ? " < > | 를 빼고, '
        "점이나 빈칸으로 시작하거나 끝나지 않게 바꿔 주세요.",
    )
    if not name or name != name.strip() or name.startswith(".") or name.endswith("."):
        raise bad
    if any(c in _FORBIDDEN_CHARS or unicodedata.category(c) in ("Cc", "Cs") for c in name):
        raise bad
    if name.split(".", 1)[0].rstrip(" ").upper() in _RESERVED:
        raise StudioError(
            400, "BAD_NAME", "Windows에서 쓸 수 없는 파일 이름입니다. 다른 이름으로 바꿔 주세요."
        )
    if len(name.encode("utf-8")) > _MAX_NAME_BYTES:
        raise StudioError(400, "BAD_NAME", "파일 이름이 너무 깁니다. 이름을 줄여 주세요.")
    if Path(name).suffix.lower() not in EXTENSIONS:
        raise StudioError(
            400,
            "UNSUPPORTED_TYPE",
            f"읽을 수 없는 종류의 파일입니다. {', '.join(EXTENSIONS)} 파일만 넣을 수 있습니다.",
        )
    return name


def _name_key(name: str) -> str:
    """Two names with the same key are the same library file."""
    return unicodedata.normalize("NFC", name).casefold()


def _looks_korean(text: str) -> bool:
    """Whether text decoded as CP949 reads as Korean. Files in other encodings often decode
    too, into Hanja, single consonants and vowels, or syllables nobody writes. Punctuation,
    symbols and full-width forms are not counted. A few characters of Chinese can still pass:
    the bytes of common Chinese characters are those of Hangul syllables."""
    letters = [c for c in text if c > "\x7f" and c.isalpha() and not "\uff00" <= c <= "\uffef"]
    jamo = sum(1 for c in letters if "\u3130" <= c <= "\u318f")
    # KS X 1001 syllables are the CP949 byte pairs B0A1-C8FE; the rest are rarely written.
    everyday = sum(
        1
        for c in letters
        if "가" <= c <= "힣" and (b := c.encode("cp949"))[0] >= 0xB0 and b[1] >= 0xA1
    )
    return (
        everyday > 0 and everyday >= _MIN_HANGUL_SHARE * (len(letters) - jamo) and jamo < everyday
    )


def _read_other_encoding(data: bytes) -> str | None:
    """The text of a file that is not UTF-8, when it is plainly text in one of the two other
    encodings Korean Windows programs save: UTF-16 with a byte order mark, or CP949. ``None``
    for anything else: binary data, UTF-8 that is merely damaged, and text that decodes as
    CP949 without being Korean."""
    if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        encoding = "utf-16"
    else:
        # Damaged UTF-8 still reads mostly as UTF-8; CP949 read as UTF-8 is mostly errors.
        as_utf8 = data.decode("utf-8", "replace")
        bad = as_utf8.count("\ufffd")
        if sum(ord(c) > 127 for c in as_utf8) - bad > bad:
            return None
        encoding = "cp949"
    try:
        text = data.decode(encoding)
    except UnicodeDecodeError:
        return None
    if any((c < " " and c not in "\t\n\r\f\v") or c == "\x7f" for c in text):
        return None  # control characters: not a text file
    if encoding == "cp949" and not text.isascii() and not _looks_korean(text):
        return None
    return text


def _retry_in_use(action: Callable[[], None]) -> None:
    """Run ``action``, waiting a little while another reader still has the file open."""
    for wait in _IN_USE_WAITS:
        try:
            return action()
        except PermissionError:
            time.sleep(wait)
    action()


def _changed() -> StudioError:
    return StudioError(
        409,
        "CHANGED",
        "다른 창에서 자료나 찾는 방법이 바뀌었습니다. "
        "화면을 지금 상태에 맞췄으니 이어서 진행해 주세요.",
    )


def _too_large() -> StudioError:
    limit = (
        f"{MAX_FILE_BYTES // (1024 * 1024)}MB"
        if MAX_FILE_BYTES >= 1024 * 1024
        else f"{MAX_FILE_BYTES}바이트"
    )
    return StudioError(
        413, "FILE_TOO_LARGE", f"파일이 너무 큽니다. 파일 하나는 {limit}까지 넣을 수 있습니다."
    )


def _not_ready() -> StudioError:
    return StudioError(409, "NOT_READY", "아직 질문할 수 없습니다. 먼저 '준비하기'를 눌러 주세요.")


def _prepare_problem(cause: BaseException, files: Sequence[str]) -> tuple[str, str | None]:
    """What the user can do about a failed stage, and the file to take out if that helps. The
    English detail stays in the run history."""
    if isinstance(cause, OSError):
        return _FILE_MESSAGE, None
    detail = str(cause)
    name = next((n for n in sorted(files, key=len, reverse=True) if n in detail), None)
    if "changed during the run" in detail:
        return "준비하는 동안 자료가 바뀌었습니다. '준비하기'를 다시 눌러 주세요.", None
    if "needs pypdf" in detail:
        which = f"'{name}' 파일을" if name else "PDF 파일을"
        return f"PDF를 읽는 구성 요소(pypdf)가 설치되어 있지 않습니다. {which} 빼 주세요.", name
    if name and "PDF" in detail:
        return (
            f"'{name}' PDF를 읽지 못했습니다. 암호가 걸렸거나 망가진 파일일 수 있습니다. "
            "'자료' 화면에서 이 파일 옆의 '빼기'를 누른 뒤, 다시 '준비하기'를 눌러 주세요."
        ), name
    if any(k in detail for k in ("no text found", "produced no chunks", "vocabulary is empty")):
        return (
            "자료에서 읽을 글을 찾지 못했습니다. 글이 들어 있는 파일을 넣어 주세요. "
            "그림만 있는 PDF(스캔본)는 읽을 수 없습니다."
        ), None
    if "SVD" in detail:
        return "자료가 너무 적습니다. 글을 더 넣거나 '낱말로 찾기'를 골라 주세요.", None
    if name:
        return (
            f"'{name}' 파일을 읽지 못했습니다. "
            "'자료' 화면에서 이 파일 옆의 '빼기'를 누른 뒤, 다시 '준비하기'를 눌러 주세요."
        ), name
    return (
        "준비하지 못했습니다. '자료' 화면에서 최근에 넣은 파일을 빼고, "
        "다시 '준비하기'를 눌러 주세요."
    ), None


@dataclass
class _Opened:
    session: QuerySession
    n_documents: int
    n_chunks: int
    skipped: list[str]  # source files without any text


class _Studio:
    def __init__(self, lab: Lab, run_lock: threading.Lock, examples_dir: Path | None) -> None:
        self.lab = lab
        self.run_lock = run_lock
        self.examples_dir = None if examples_dir is None else examples_dir.resolve()
        root = lab.data_dir.resolve() / "studio"
        self.library = root / "library"
        self.experiments = root / "experiments"
        self.settings_file = root / "settings.json"
        self.library.mkdir(parents=True, exist_ok=True)
        self.experiments.mkdir(parents=True, exist_ok=True)
        self._sessions: OrderedDict[str, _Opened] = OrderedDict()
        self._sessions_lock = threading.Lock()
        self._files_lock = threading.Lock()  # settings, experiment files and library changes
        # Content digests of unchanged files, so that not every request reads the whole library.
        # The lock is also held while a library file is replaced or removed, so that our own
        # reading never gets in the way. Taken after ``_files_lock``, never before it.
        self._digests: KnownDigests = {}
        self._digests_lock = threading.Lock()
        self._compared: tuple[str, dict[str, Any]] | None = None  # the last settings view
        self._simulating = False  # whether the run that holds ``run_lock`` is a simulation's
        self._door = threading.Lock()  # held for a moment to read or change both together

    # -- sources -----------------------------------------------------------------------------

    def example_files(self) -> list[str]:
        folder = self.examples_dir
        if folder is None or not folder.is_dir():
            return []
        names = (
            p.relative_to(folder).as_posix()
            for p in folder.rglob("*")
            if p.is_file() and p.suffix.lower() in SUPPORTED_SUFFIXES
        )
        return sorted(n for n in names if not n.startswith("."))

    def example_texts(self) -> list[dict[str, str]]:
        folder = self.examples_dir
        return [
            {"name": name, "text": (folder / name).read_text(encoding="utf-8", errors="replace")}
            for name in self.example_files()
            if folder is not None and Path(name).suffix.lower() in (".txt", ".md", ".markdown")
        ]

    def library_files(self) -> list[dict[str, Any]]:
        files: list[dict[str, Any]] = []
        for p in sorted(self.library.glob("*")):
            if p.name.startswith(".") or p.suffix.lower() not in SUPPORTED_SUFFIXES:
                continue
            try:
                if p.is_file():
                    files.append({"name": p.name, "bytes": p.stat().st_size})
            except FileNotFoundError:
                continue  # deleted while listing
        return files

    # -- settings ----------------------------------------------------------------------------

    def settings(self) -> tuple[str, str]:
        """(source, method) in effect. A missing or damaged file means the defaults."""
        try:
            stored = json.loads(self.settings_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            stored = {}
        if not isinstance(stored, dict):
            stored = {}
        source = stored.get("source")
        if source not in ("example", "mine"):
            source = "example"
        if source == "example" and not self.example_files():
            source = "mine"
        method = stored.get("method")
        if not isinstance(method, str) or method not in _METHODS:
            method = "keyword"
        return source, method

    def change_settings(self, body: SettingsRequest) -> None:
        if body.source == "example" and not self.example_files():
            raise StudioError(
                409, "NO_EXAMPLE", "예제 글이 없습니다. '내 글 넣기'를 골라 파일을 넣어 주세요."
            )
        with self._files_lock:
            source, method = self.settings()
            new = {"source": body.source or source, "method": body.method or method}
            self._write(self.settings_file, json.dumps(new))
        self.forget()

    @staticmethod
    def _write(path: Path, text: str) -> None:
        tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
        try:
            tmp.write_text(text, encoding="utf-8")
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)

    # -- experiments and sessions ------------------------------------------------------------

    def experiment(self, source: str, method: str) -> ExperimentConfig:
        return self._write_experiment(f"studio-{source}-{method}", source, _METHODS[method])

    def _write_experiment(self, name: str, source: str, settings: str) -> ExperimentConfig:
        corpus = self.examples_dir if source == "example" else self.library
        assert corpus is not None  # settings() never selects a missing example folder
        # The library has no sub-folders: what the list does not show is not read either.
        exclude = [".*"] if source == "example" else [".*", "*/*"]
        # A JSON string is a valid TOML basic string, so any folder path is quoted correctly.
        text = (
            f'name = "{name}"\n'
            'description = "written by the lab screen"\n\n'
            "[corpus]\n"
            f"dir = {json.dumps(corpus.as_posix(), ensure_ascii=False)}\n"
            'include = ["**/*"]\n'
            f"exclude = {json.dumps(exclude)}\n\n"
            f"{settings}\n"
            '[rerank]\nkind = "none"\ntop_n = 5\n\n'
            '[generate]\nkind = "extractive"\n'
        )
        path = self.experiments / f"{name}.toml"
        with self._files_lock:
            if not path.is_file() or path.read_text(encoding="utf-8") != text:
                self._write(path, text)
            return load_experiment(path)

    def forget(self) -> None:
        with self._sessions_lock:
            self._sessions.clear()

    def _scan(self, cfg: ExperimentConfig) -> list[dict[str, Any]]:
        """``scan_sources`` that reads only files whose size or modification time changed."""
        with self._digests_lock:
            present: set[Path] = set()
            try:
                sources = scan_sources(cfg, self._digests)
                present = {cfg.corpus_dir / s["path"] for s in sources}
            finally:  # forget files that are gone, so the memory does not grow
                for path in [p for p in self._digests if p.is_relative_to(cfg.corpus_dir)]:
                    if path not in present:
                        del self._digests[path]
        return sources

    def revision(self, source: str, method: str) -> str:
        """Names what a page shows: the source, the method and the content of every file.
        Readiness is not part of it, so preparing does not change it."""
        try:
            sources = self._scan(self.experiment(source, method))
        except (RagError, OSError):  # no files yet
            sources = []
        return digest({"source": source, "method": method, "sources": sources})[:32]

    def check_unchanged(self, request: PrepareRequest) -> tuple[str, str]:
        """The current source and method; refuses a request of a page that shows another
        source, method or set of files than the server has now."""
        source, method = self.settings()
        if request.source not in (None, source) or request.method not in (None, method):
            raise _changed()
        if request.revision not in (None, self.revision(source, method)):
            raise _changed()
        return source, method

    def open(self, source: str, method: str) -> _Opened | None:
        """The stored index of the current files, or ``None`` when it must be prepared first.
        Same caching as ``/experiments/{name}/ask``: stale sessions are dropped."""
        try:
            cfg = self.experiment(source, method)
            sources = self._scan(cfg)
            key = experiment_fingerprint(cfg, sources)
            with self._sessions_lock:
                opened = self._sessions.get(key)
                if opened is not None and not opened.session.is_current():
                    del self._sessions[key]
                    opened = None
                if opened is not None:
                    self._sessions.move_to_end(key)
                    return opened
            session = QuerySession(self.lab, cfg, sources)
            opened = _Opened(
                session,
                self._stat(session, "parse", "n_documents"),
                self._stat(session, "chunk", "n_chunks"),
                self._skipped(session, sources),
            )
        except (RagError, OSError):
            return None
        with self._sessions_lock:
            self._sessions[key] = opened
            while len(self._sessions) > _MAX_SESSIONS:
                self._sessions.popitem(last=False)
        return opened

    def _output(self, session: QuerySession, stage: str) -> ArtifactRef:
        key = session.artifacts[stage]
        return ArtifactRef(stage, key, self.lab.store.dir_for(stage, key))

    def _stat(self, session: QuerySession, stage: str, name: str) -> int:
        ref = self._output(session, stage)
        try:
            return int(ref.manifest()["stats"][name])
        except (KeyError, TypeError, ValueError) as exc:
            raise ArtifactError(f"the {stage} output has no {name!r} count") from exc

    def _skipped(self, session: QuerySession, sources: list[dict[str, Any]]) -> list[str]:
        """Source files that produced no document. The stored documents are read only if any."""
        if not self._stat(session, "parse", "n_empty_skipped"):
            return []
        documents = self._output(session, "parse").file(DOCUMENTS_FILE)
        parsed = {row["source_path"] for row in read_jsonl(documents)}
        return sorted(s["path"] for s in sources if s["path"] not in parsed)

    # -- operations --------------------------------------------------------------------------

    def state(self) -> dict[str, Any]:
        source, method = self.settings()
        files = self.library_files()
        examples = self.example_files()
        opened: _Opened | None = None
        if self._preparing():
            status = "busy"
        elif source == "mine" and not files:
            status = "empty"
        else:
            opened = self.open(source, method)
            status = "needs_prepare" if opened is None else "ready"
        state: dict[str, Any] = {
            "source": source,
            "method": method,
            "example": {
                "available": bool(examples),
                "n_files": len(examples),
                "files": examples,
            },
            "files": files,
            "limits": {
                "max_file_bytes": MAX_FILE_BYTES,
                "max_files": MAX_FILES,
                "extensions": list(EXTENSIONS),
            },
            "status": status,
            "revision": self.revision(source, method),
        }
        if opened is not None:
            state["prepared"] = {
                "n_documents": opened.n_documents,
                "n_chunks": opened.n_chunks,
                "skipped": opened.skipped,
            }
        return state

    def _preparing(self) -> bool:
        with self._door:
            return self.run_lock.locked() and not self._simulating

    def _begin(self, simulation: bool) -> bool:
        """Takes the one-run-at-a-time lock if it is free."""
        with self._door:
            begun = self.run_lock.acquire(blocking=False)
            if begun:
                self._simulating = simulation
            return begun

    @contextmanager
    def _alone(self, simulation: bool = False) -> Iterator[None]:
        """Holds the one-run-at-a-time lock. While another run goes on this refuses at once. Only
        a simulation waits and is waited for: opening its page starts it, not a button."""
        until = monotonic() + _SIMULATE_WAIT
        while not self._begin(simulation):
            if monotonic() >= until or (self._preparing() and not simulation):
                raise StudioError(409, "BUSY", "지금 준비하는 중입니다. 끝날 때까지 기다려 주세요.")
            time.sleep(_LOOK_AGAIN)
        try:
            yield
        finally:
            with self._door:
                self._simulating = False
                self.run_lock.release()

    def _build(self, source: str, method: str) -> tuple[PipelineRun, _Opened]:
        """Reads, cuts and indexes the material. The caller holds the run lock."""
        names = (
            self.example_files()
            if source == "example"
            else [f["name"] for f in self.library_files()]
        )
        if not names:
            raise StudioError(409, "NO_FILES", "자료가 없습니다. 먼저 파일을 넣어 주세요.")
        # A run reads every file; the check of its result must not rely on older reads.
        with self._digests_lock:
            self._digests.clear()
        # Stored outputs that pass the store's check and still cannot be opened (a manifest
        # edited by hand, for example) would be reused for ever: build everything once more.
        for force in (None, "parse"):
            run = self._run(self.experiment(source, method), names, force)
            opened = self.open(source, method)
            if opened is not None:
                return run, opened
        _log.warning("studio: prepared outputs cannot be opened")
        raise StudioError(
            409,
            "PREPARE_FAILED",
            "준비한 결과를 열지 못했습니다. 실험실을 닫았다가 다시 실행해 주세요.",
        )

    def _run(
        self, cfg: ExperimentConfig, names: Sequence[str], force: str | None = None
    ) -> PipelineRun:
        try:
            run = run_experiment(self.lab, cfg, until="index", force_from=force)
        except (RagError, OSError) as exc:
            _log.warning("studio: prepare failed: %s", exc)
            raise StudioError(409, "PREPARE_FAILED", *_prepare_problem(exc, names)) from exc
        if run.failure is not None:
            _log.warning("studio: prepare failed: %s", run.failure)
            problem = _prepare_problem(run.failure.cause, names)
            raise StudioError(409, "PREPARE_FAILED", *problem)
        return run

    def prepare(self, expected: PrepareRequest | None = None) -> dict[str, Any]:
        with self._alone():
            run, _ = self._build(*self.check_unchanged(expected or PrepareRequest()))
        steps = [
            {
                "label": _STEP_LABELS[(r.stage, r.label)],
                "reused": r.status == "reused",
                "seconds": round(r.duration_ms / 1000, 2),
            }
            for r in run.results
        ]
        return {"state": self.state(), "steps": steps}

    def ask(self, request: StudioAskRequest) -> dict[str, Any]:
        started = perf_counter()
        query = request.query
        if not query.strip():
            raise StudioError(422, "INVALID_REQUEST", "질문을 입력해 주세요.")
        source, method = self.check_unchanged(request)
        opened = None
        if source != "mine" or self.library_files():
            opened = self.open(source, method)
        if opened is None:
            raise _not_ready()
        try:
            trace = opened.session.ask(query)
        except (RagError, OSError) as exc:
            _log.warning("studio: ask failed: %s", exc)
            raise StudioError(
                409,
                "ASK_FAILED",
                "답을 만들지 못했습니다. '준비하기'를 다시 누른 뒤 질문해 주세요.",
            ) from exc
        answer = trace["answer"]
        cited = set() if answer is None else {c["chunk_id"] for c in answer["citations"]}
        return {
            "answer": None if answer is None else _shown_answer(answer),
            "evidence": [
                {
                    "rank": hit["rank"],
                    "file": hit["source_path"],
                    "section": " › ".join(hit["heading_path"]),
                    "text": hit["text"],
                    "cited": hit["chunk_id"] in cited,
                }
                for hit in trace["reranked"]
            ],
            "seconds": round(perf_counter() - started, 3),
        }

    # -- simulation (3.7) --------------------------------------------------------------------

    def simulate_search(self, request: SimulateRequest) -> dict[str, Any]:
        """How the keyword method answers a question about the selected material, step by step.
        Prepares it when needed; without files of one's own the example texts are used."""
        if request.query is not None and not request.query.strip():
            raise StudioError(422, "INVALID_REQUEST", "질문을 입력해 주세요.")
        chosen, method = self.settings()
        nothing = chosen == "mine" and not self.library_files() and bool(self.example_files())
        source = "example" if nothing else chosen
        opened = self.open(source, "keyword")
        if opened is None:
            with self._alone(simulation=True):
                opened = self.open(source, "keyword") or self._build(source, "keyword")[1]
        try:
            trace = (
                {"query": "", "retrieved": [], "answer": None}
                if request.query is None
                else opened.session.ask(request.query, log=False)
            )
            view = search_view(opened.session, trace)
        except (RagError, OSError) as exc:
            _log.warning("studio: simulation failed: %s", exc)
            raise StudioError(
                409, "SIMULATE_FAILED", "장면을 만들지 못했습니다. 잠시 뒤 다시 시도해 주세요."
            ) from exc
        answer = trace["answer"]
        shown = _NO_ANSWER if answer is None else _shown_answer(answer)
        # What is chosen, for the page to say so when the scene shows something else: it always
        # uses the keyword method, and the example texts while there are none of one's own.
        return {"source": source, "chosen": chosen, "method": method, "answer": shown, **view}

    def simulate_settings(self) -> dict[str, Any]:
        """The exam on the example texts under every setting of ``compare.SETTINGS``."""
        folder = self.examples_dir
        exam = None if folder is None else folder.parent / "eval" / f"qa-{folder.name}.jsonl"
        if folder is None or exam is None or not exam.is_file() or not self.example_files():
            raise StudioError(
                409,
                "NO_EXAM",
                "예제 글과 시험 문제가 없어서 비교할 수 없습니다. 다시 설치해 주세요.",
            )
        configs = {
            (size, method): self._write_experiment(
                f"studio-compare-{size}-{method}",
                "example",
                f"{_SENTENCE_CHUNKS.format(max_chars=SIZES[size])}\n{_SEARCH[method]}",
            )
            for size, method in SETTINGS
        }
        key = digest([file_sha256(exam), [experiment_fingerprint(c) for c in configs.values()]])
        if self._compared is not None and self._compared[0] == key:
            return self._compared[1]
        with self._alone(simulation=True):
            if self._compared is not None and self._compared[0] == key:
                return self._compared[1]  # made while this request waited
            names = self.example_files()
            for cfg in configs.values():
                self._run(cfg, names)
            try:
                sessions = {pair: QuerySession(self.lab, cfg) for pair, cfg in configs.items()}
                view = settings_view(sessions, load_eval_items(exam))
            except (RagError, OSError) as exc:
                _log.warning("studio: comparison failed: %s", exc)
                raise StudioError(
                    409, "SIMULATE_FAILED", "비교하지 못했습니다. 잠시 뒤 다시 시도해 주세요."
                ) from exc
            self._compared = (key, view)
        return view

    async def upload(self, raw_name: str, request: Request) -> None:
        """Stream the body into a temporary file of the library, stopping at the first problem,
        then move it into place."""
        name = check_name(raw_name)
        self._check_room(name)
        declared = request.headers.get("content-length", "")
        if declared.isdecimal() and int(declared) > MAX_FILE_BYTES:
            raise _too_large()

        is_pdf = Path(name).suffix.lower() == ".pdf"
        decoder = codecs.getincrementaldecoder("utf-8")()
        other_encoding = False
        not_text = StudioError(
            400,
            "NOT_UTF8",
            f"'{name}' 파일의 글자를 읽지 못했습니다. 파일을 메모장에서 열어 "
            "‘다른 이름으로 저장’을 누르고, 아래쪽 ‘인코딩’에서 UTF-8을 고른 뒤 "
            "저장해서 다시 넣어 주세요.",
        )
        not_pdf = StudioError(
            400, "NOT_PDF", f"'{name}' 파일은 PDF가 아닙니다. 원래 PDF 파일을 올려 주세요."
        )

        def check_text(data: bytes, *, final: bool = False) -> None:
            """Notes when the text is not UTF-8; what it is instead is decided at the end."""
            nonlocal other_encoding
            if other_encoding:
                return
            try:
                other_encoding = "\0" in decoder.decode(data, final)
            except UnicodeDecodeError:
                other_encoding = True

        def rewrite_as_utf8() -> None:
            text = _read_other_encoding(tmp.read_bytes())
            if text is None:
                raise not_text
            # The size limit is for the file the person has; this copy may be larger.
            tmp.write_bytes(text.encode("utf-8"))

        tmp = self.library / f".upload-{uuid.uuid4().hex}.tmp"
        try:
            size = 0
            head = b""
            try:
                out = tmp.open("wb")
            except OSError as exc:
                raise StudioError(500, "FILE_PROBLEM", _FILE_MESSAGE) from exc
            with out:
                async for chunk in request.stream():
                    size += len(chunk)
                    if size > MAX_FILE_BYTES:
                        raise _too_large()
                    if is_pdf:
                        head = (head + chunk[:5])[:5]
                    else:
                        check_text(chunk)
                    out.write(chunk)
            if is_pdf:
                if head != b"%PDF-":
                    raise not_pdf
            else:
                check_text(b"", final=True)
                if other_encoding:
                    # An older Korean text file: the lab keeps its copy as UTF-8.
                    try:
                        await run_in_threadpool(rewrite_as_utf8)
                    except OSError as exc:
                        raise StudioError(500, "FILE_PROBLEM", _FILE_MESSAGE) from exc
            # In a worker thread: it may have to wait for the file to be free.
            await run_in_threadpool(self._commit, tmp, name)
        finally:
            tmp.unlink(missing_ok=True)
        self.forget()

    def _commit(self, tmp: Path, name: str) -> None:
        with self._files_lock:
            target = self._check_room(name)  # other uploads may have finished meanwhile
            try:
                with self._digests_lock:
                    _retry_in_use(lambda: os.replace(tmp, target))
                    self._digests.pop(target, None)
            except PermissionError as exc:
                raise StudioError(
                    409,
                    "FILE_PROBLEM",
                    f"'{name}' 파일이 사용 중이라 저장하지 못했습니다. "
                    "그 파일을 연 프로그램을 닫고 잠시 뒤 다시 올려 주세요.",
                ) from exc
            except OSError as exc:
                raise StudioError(
                    409,
                    "FILE_PROBLEM",
                    f"'{name}' 파일을 저장하지 못했습니다. 이름이 길면 줄이고, "
                    "잠시 뒤 다시 올려 주세요.",
                ) from exc

    def _entry(self, *spellings: str) -> Path | None:
        """The library entry that a requested name means, taken from the folder listing: the
        file system alone would also accept e.g. the short 8.3 name of another file. An entry
        spelled exactly like one of ``spellings`` wins."""
        wanted = _name_key(spellings[-1])
        found = sorted(p for p in self.library.iterdir() if _name_key(p.name) == wanted)
        exact = (p for spelling in spellings for p in found if p.name == spelling)
        return next(exact, found[0] if found else None)

    def _check_room(self, name: str) -> Path:
        """Where an upload of ``name`` goes. A file that is replaced keeps its spelling."""
        entry = self._entry(name)
        if entry is not None:
            if not entry.is_file():
                raise StudioError(
                    400, "BAD_NAME", "같은 이름의 폴더가 있습니다. 다른 이름으로 바꿔 주세요."
                )
            return entry
        target = self.library / name
        try:
            target.lstat()
        except FileNotFoundError:
            pass
        except OSError as exc:  # e.g. a name the file system cannot hold
            raise StudioError(
                400, "BAD_NAME", "파일 이름이 너무 깁니다. 이름을 줄여 주세요."
            ) from exc
        else:  # it exists, but no file in the list has this name
            raise StudioError(
                400,
                "BAD_NAME",
                f"'{name}' 이름은 Windows가 다른 파일을 부르는 짧은 이름과 겹칩니다. "
                "다른 이름으로 바꿔 올려 주세요.",
            )
        if len(self.library_files()) >= MAX_FILES:
            raise StudioError(
                409,
                "TOO_MANY_FILES",
                f"파일은 {MAX_FILES}개까지 넣을 수 있습니다. 필요 없는 파일을 지워 주세요.",
            )
        return target

    def delete(self, raw_name: str) -> None:
        name = check_name(raw_name)
        with self._files_lock:
            target = self._entry(raw_name, name)
            if target is None or not target.is_file():
                raise StudioError(
                    404,
                    "NOT_FOUND",
                    f"'{name}' 파일이 실험실에 없습니다. 화면을 새로 고쳐 주세요.",
                )
            try:
                with self._digests_lock:
                    _retry_in_use(target.unlink)
                    self._digests.pop(target, None)
            except OSError as exc:
                raise StudioError(
                    409,
                    "FILE_PROBLEM",
                    f"'{name}' 파일을 지우지 못했습니다. 다른 프로그램에서 닫은 뒤 "
                    "다시 시도해 주세요.",
                ) from exc
        self.forget()


def _web_file(name: str, content_type: str) -> Response:
    try:
        content = (WEB_DIR / name).read_bytes()
    except OSError:
        return _error(404, "NOT_FOUND", "화면 파일을 찾을 수 없습니다. 다시 설치해 주세요.")
    return Response(content, media_type=content_type, headers=_PAGE_HEADERS)


def attach(app: FastAPI, lab: Lab, run_lock: threading.Lock, examples_dir: Path | None) -> None:
    """Register the screen and its ``/studio`` routes on ``app``. ``run_lock`` is the app's
    one-pipeline-run-at-a-time lock; ``examples_dir`` is only ever read."""
    studio = _Studio(lab, run_lock, examples_dir)
    router = APIRouter(route_class=_StudioRoute)

    @router.get("/")
    def page() -> Response:
        return _web_file("index.html", "text/html; charset=utf-8")

    @router.get("/favicon.ico")
    def favicon() -> Response:
        return Response(status_code=204)  # no icon; keeps the browser console free of a 404

    @router.get("/assets/{name:path}")
    def asset(name: str) -> Response:
        content_type = _ASSETS.get(name)  # fixed names only: never a path from the request
        if content_type is None:
            return _error(404, "NOT_FOUND", "화면 파일을 찾을 수 없습니다.")
        return _web_file(name, content_type)

    @router.get("/studio/state")
    def state() -> dict[str, Any]:
        return studio.state()

    @router.get("/studio/examples")
    def examples() -> dict[str, Any]:
        return {"files": studio.example_texts()}

    @router.post("/studio/settings")
    def settings(body: SettingsRequest) -> dict[str, Any]:
        studio.change_settings(body)
        return studio.state()

    # ":path" so that a name with an encoded separator reaches the check and is refused by it.
    @router.put("/studio/files/{name:path}")
    async def upload(name: str, request: Request) -> dict[str, Any]:
        await studio.upload(name, request)
        return await run_in_threadpool(studio.state)

    @router.delete("/studio/files/{name:path}")
    def delete(name: str) -> dict[str, Any]:
        studio.delete(name)
        return studio.state()

    @router.post("/studio/prepare")
    def prepare(body: PrepareRequest | None = None) -> dict[str, Any]:
        return studio.prepare(body)

    @router.post("/studio/ask")
    def ask(body: StudioAskRequest) -> dict[str, Any]:
        return studio.ask(body)

    @router.post("/studio/simulate/search")
    def simulate_search(body: SimulateRequest) -> dict[str, Any]:
        return studio.simulate_search(body)

    @router.get("/studio/simulate/learning")
    def simulate_learning() -> dict[str, Any]:
        return learning_view()

    @router.get("/studio/simulate/settings")
    def simulate_settings() -> dict[str, Any]:
        return studio.simulate_settings()

    app.include_router(router)
