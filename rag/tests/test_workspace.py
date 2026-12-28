"""The RAG behind "내 글에 물어보기" of the workspace (docs/planning/B01_WORKSPACE_LINK.md).

The language model is played by a small HTTP server that speaks like Ollama: what it was told and
when it is left alone can be seen from outside. What a real model answers is measured by
``python -m aibw_rag.workspace.exam`` and written down in the document.
"""

from __future__ import annotations

import json
import logging
import os
import socket
import threading
import time
import urllib.request
from collections.abc import Callable, Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from aibw_rag import studio
from aibw_rag.adapters.ollama import NoModel, NotRunning, OllamaClient, Stopped, TooSlow
from aibw_rag.core.config import load_experiment
from aibw_rag.core.errors import DataError
from aibw_rag.pipeline import build_plan
from aibw_rag.stages.parse import parse_blocks
from aibw_rag.workspace import __main__ as start
from aibw_rag.workspace import answers as answering
from aibw_rag.workspace import library as shelf
from aibw_rag.workspace import service
from aibw_rag.workspace.answers import MODELS, REFUSAL, Writer, refuses, strange_numbers, tidy
from aibw_rag.workspace.library import Library, Post
from aibw_rag.workspace.service import Shelves, create_app

EASY = Path(__file__).resolve().parents[1] / "examples" / "easy"
MODEL = MODELS[0]
LOCAL = "http://127.0.0.1:8591"


# -- a server that speaks like Ollama --------------------------------------------------------------


class FakeAI:
    """``say(messages)`` gives the parts of a reply; an Event among them holds it up until it is
    set. ``asked`` are the bodies it was sent."""

    def __init__(self) -> None:
        self.installed = [MODEL]
        self.loaded = [MODEL]
        self.say: Callable[[list[dict[str, str]]], list[Any]] = lambda messages: ["네. [1]"]
        self.asked: list[dict[str, Any]] = []
        self.status = 200
        self.problem = "model crashed"
        self.ending = {"done": True, "done_reason": "stop"}
        self.left_alone = threading.Event()  # somebody hung up in the middle of a reply
        self.at_once = 0
        self.most_at_once = 0
        fake = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_GET(self) -> None:  # noqa: N802
                names = {"/api/tags": fake.installed, "/api/ps": fake.loaded}[self.path]
                self._whole(200, {"models": [{"name": name} for name in names]})

            def do_POST(self) -> None:  # noqa: N802
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                fake.asked.append(body)
                if fake.status != 200:
                    self._whole(fake.status, {"error": fake.problem})
                    return
                fake.at_once += 1
                fake.most_at_once = max(fake.most_at_once, fake.at_once)
                try:
                    self._stream(body)
                except OSError:
                    fake.left_alone.set()
                finally:
                    fake.at_once -= 1

            def _stream(self, body: dict[str, Any]) -> None:
                parts = fake.say(body["messages"]) if body["messages"] else []
                started = False
                for part in parts:
                    if isinstance(part, threading.Event):
                        part.wait(10)
                        continue
                    if not started:
                        self._begin()
                        started = True
                    self._line({"message": {"content": part}, "done": False})
                if not started:
                    self._begin()
                if fake.ending:
                    self._line({"message": {"content": ""}, **fake.ending})
                self.wfile.write(b"0\r\n\r\n")
                if body["model"] not in fake.loaded:
                    fake.loaded.append(body["model"])

            def _begin(self) -> None:
                self.send_response(200)
                self.send_header("Transfer-Encoding", "chunked")
                self.end_headers()

            def _line(self, one: dict[str, Any]) -> None:
                line = json.dumps(one, ensure_ascii=False).encode() + b"\n"
                self.wfile.write(b"%x\r\n%s\r\n" % (len(line), line))
                self.wfile.flush()

            def _whole(self, status: int, one: dict[str, Any]) -> None:
                payload = json.dumps(one, ensure_ascii=False).encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *args: Any) -> None:
                pass

        class Server(ThreadingHTTPServer):
            daemon_threads = True

            def handle_error(self, *args: Any) -> None:  # hanging up is part of the play
                pass

        self._server = Server(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self._server.server_address[1]}"
        threading.Thread(target=self._server.serve_forever, args=(0.02,), daemon=True).start()

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()

    def questions(self) -> list[str]:
        """What the model was asked, without the system message."""
        return [body["messages"][-1]["content"] for body in self.asked if body["messages"]]


@pytest.fixture
def ai() -> Iterator[FakeAI]:
    fake = FakeAI()
    yield fake
    fake.close()


@pytest.fixture
def writer(ai: FakeAI) -> Writer:
    return Writer(OllamaClient(ai.url, timeout_s=2), limit_s=5)


def slowly(word: str) -> Iterator[str]:
    """A model that goes on for ten seconds."""
    for _ in range(1000):
        yield word
        time.sleep(0.01)


def until(true: Callable[[], Any], seconds: float = 10.0) -> Any:
    ends = time.monotonic() + seconds
    while time.monotonic() < ends:
        if found := true():
            return found
        time.sleep(0.01)
    raise AssertionError("it did not happen in time")


def finished(answer: answering.Answer) -> dict[str, Any]:
    return until(lambda: (view := answer.view())["state"] == "DONE" and view)


# -- some posts ------------------------------------------------------------------------------------

TTEOK = Post(
    "p-tteok",
    "1",
    "떡볶이 만드는 법",
    (
        (0, "일요일 점심에 자주 만든다."),
        (2, "재료"),
        (0, "떡 두 줌, 어묵 세 장, 고추장 두 숟가락을 준비한다."),
        (2, "끓이기"),
        (0, "떡은 찬물에 10분 담가 둔다. 그다음 센 불에서 7분 동안 끓인다."),
    ),
)
DOG = Post(
    "p-dog",
    "1",
    "콩이 돌보기",
    ((0, "콩이는 저녁마다 30분 산책을 한다. 초콜릿과 포도는 절대 주지 않는다."),),
)
SCORES = Post(
    "p-scores",
    "1",
    "",
    ((0, "이상치 하나가 크면 나머지 점수가 모두 0 근처로 눌린다."),),
)
ALL = (TTEOK, DOG, SCORES)


def filled(*posts: Post) -> Library:
    library = Library()
    library.look_over([(post.id, post.version) for post in posts])
    for post in posts:
        library.put(post)
    return library


def ask(writer: Writer, question: str, *posts: Post) -> answering.Answer:
    library = filled(*(posts or ALL))
    return writer.ask(library.session, library.titles, question, headings=library.headings)


# -- the library -----------------------------------------------------------------------------------


def test_it_cuts_and_searches_like_the_keyword_method_of_the_lab(tmp_path: Path) -> None:
    corpus = tmp_path / "texts"
    corpus.mkdir()
    (corpus / "a.txt").write_text("글", encoding="utf-8")
    path = tmp_path / "keyword.toml"
    path.write_text(
        f'name = "keyword"\n[corpus]\ndir = "{corpus.as_posix()}"\n{studio._METHODS["keyword"]}',
        encoding="utf-8",
    )
    plan = build_plan(load_experiment(path))
    assert shelf._CHUNK == plan.chunk
    assert plan.embed == {"bm25": shelf._EMBED}
    assert shelf._RETRIEVE == plan.retrieve
    assert shelf._RERANK == plan.rerank
    assert shelf._GENERATE == plan.generate


def test_a_post_becomes_a_text_with_its_title_over_everything() -> None:
    text, sections, title = parse_blocks(
        " 떡볶이  만드는 법 ",
        [(1, "떡볶이 만드는 법"), (0, "자주 만든다."), (2, "재료"), (0, "떡\n어묵"), (0, " ")],
    )
    assert title == "떡볶이 만드는 법"
    assert text == "떡볶이 만드는 법\n\n자주 만든다.\n\n재료\n\n떡\n어묵"
    assert [(s.heading_path, text[s.start : s.end].strip()) for s in sections] == [
        (("떡볶이 만드는 법",), "떡볶이 만드는 법\n\n자주 만든다."),
        (("떡볶이 만드는 법", "재료"), "재료\n\n떡\n어묵"),
    ]
    # A heading of the first level stands under the title too, and there may be no title at all.
    _, sections, _ = parse_blocks("제목", [(1, "가"), (0, "나"), (1, "다"), (0, "라")])
    assert [s.heading_path for s in sections] == [("제목",), ("제목", "가"), ("제목", "다")]
    text, sections, title = parse_blocks("", [(0, "글만\x00 있다")])
    assert (text, title, [s.heading_path for s in sections]) == ("글만  있다", None, [()])
    assert parse_blocks("", []) == ("", (), None)


def test_the_library_asks_for_what_is_new_and_drops_what_is_gone() -> None:
    library = Library()
    assert library.session is None
    listing = [("p-tteok", "1"), ("p-dog", "1")]
    assert library.look_over(listing) == ["p-tteok", "p-dog"]
    library.put(TTEOK)
    assert library.look_over(listing) == ["p-dog"]
    library.put(DOG)
    assert library.look_over(listing) == []
    first = library.session
    assert first is not None and library.session is first  # not made again for every question
    assert {c.source_path for c in first.chunks.values()} == {"p-tteok", "p-dog"}
    assert library.titles == {"p-tteok": "떡볶이 만드는 법", "p-dog": "콩이 돌보기"}

    # Edited: asked for again, and found with its new words only.
    assert library.look_over([("p-tteok", "1"), ("p-dog", "2")]) == ["p-dog"]
    library.put(Post("p-dog", "2", "콩이 돌보기", ((0, "콩이는 아침마다 공원에 간다."),)))
    second = library.session
    assert second is not None and second is not first
    assert [c.text for c in answering.look(second, "초콜릿")] == []
    assert "공원" in answering.look(second, "공원")[0].text
    assert "초콜릿" in answering.look(first, "초콜릿")[0].text  # what was given out stays whole

    # In the trash: gone, also when nothing else changed.
    assert library.look_over([("p-tteok", "1")]) == []
    assert library.session is not None
    assert {c.source_path for c in library.session.chunks.values()} == {"p-tteok"}
    assert len(library) == 1
    assert library.look_over([]) == []
    assert library.session is None


def test_posts_without_a_word_do_no_harm() -> None:
    empty = Post("p-empty", "1", "", ())
    smile = Post("p-smile", "1", "", ((0, "😀😀"),))
    assert filled(empty).session is None
    assert filled(empty, smile).session is None
    library = filled(empty, smile, DOG)
    assert library.session is not None
    assert [c.source_path for c in answering.look(library.session, "산책")] == ["p-dog"]


def test_of_equal_posts_the_latest_comes_first() -> None:
    old, new = (Post(id, "1", "회의", ((0, "회의는 세 시다."),)) for id in ("p-old", "p-new"))
    session = filled(new, old).session
    assert [c.source_path for c in answering.look(session, "회의")] == ["p-new", "p-old"]


# -- what the model reads and writes ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("said", "shown"),
    [
        ("떡은 10분 담급니다 [1]. 7분 끓입니다 [2].", "떡은 10분 담급니다.[1] 7분 끓입니다.[2]"),
        ("둘 다입니다 [1, 2].", "둘 다입니다.[1][2]"),
        ("둘 다입니다. [자료 1, 자료 2]", "둘 다입니다.[1][2]"),
        ("둘 다입니다【2】", "둘 다입니다[2]"),
        ("같은 번호 [1, 1]", "같은 번호[1]"),
        ("**중요한 것**은 물입니다 [1].", "중요한 것은 물입니다.[1]"),
        ("`__init__.py`를 만듭니다 [1].", "__init__.py를 만듭니다.[1]"),
        ("첫 줄 [1].\n둘째 줄 [2].", "첫 줄.[1]\n둘째 줄.[2]"),
        # Not where it was told to put them.
        ("8시[1]에 열고 [2], 9시에 닫습니다 [3]!", "8시[1]에 열고[2], 9시에 닫습니다![3]"),
        ("[3]에서 말한 대로 [2]와 [5]에 있습니다.", "[3]에서 말한 대로[2]와[5]에 있습니다."),
        ("모델은 gemma4:e4b-it-qat[1].", "모델은 gemma4:e4b-it-qat.[1]"),
        ("그렇습니다. [1][7]", "그렇습니다.[1]"),  # there is no such piece
        ("그렇습니다 [7].", "그렇습니다."),
        ("떡을 넣습니다 [1]。5분 끓입니다 [2]。", "떡을 넣습니다.[1] 5분 끓입니다.[2]"),
        ("(떡을 넣습니다。) 끓입니다。", "(떡을 넣습니다.) 끓입니다."),
        ("이것은**중요**합니다 [1].", "이것은중요합니다.[1]"),
        ("**`pip install`**로 깝니다 [1].", "pip install로 깝니다.[1]"),
        ("```python\nif x:\n    go()\n```\n입니다 [1].", "if x:\n    go()\n입니다.[1]"),
        ("```c++\nint a;\n```\n입니다 [1].", "int a;\n입니다.[1]"),
        ("```npm install```\n그다음 켭니다 [1].", "npm install\n그다음 켭니다.[1]"),
        ("설치: ```a[1] = 2```\n그다음 켭니다 [1].", "설치: a\\[1] = 2\n그다음 켭니다.[1]"),
        # "20:00" and "(" are no code that a bracket belongs to.
        ("8시(저녁)[1], 주말은 20:00[2]에 닫습니다.", "8시(저녁)[1], 주말은 20:00[2]에 닫습니다."),
        ("8시에 닫습니다 ([1]).", "8시에 닫습니다 ([1])."),
    ],
)
def test_the_answer_is_tidied(said: str, shown: str) -> None:
    assert tidy(said, 5) == shown


def test_a_model_that_turns_in_circles_costs_no_time() -> None:
    began = time.monotonic()
    assert tidy("끓입니다 " + "[1]" * 1000, 5) == "끓입니다[1]"
    assert time.monotonic() - began < 5  # it was 20 s


def test_the_only_piece_is_the_source_whatever_its_number() -> None:
    """Who has written one post yet: the model counts the headings in it."""
    assert tidy("전화로 물어봅니다 [3]. 아홉 시에 엽니다 [1, 2].", 1) == (
        "전화로 물어봅니다.[1] 아홉 시에 엽니다.[1]"
    )
    assert tidy("정렬하면 [7]입니다 [3].", 1) == "정렬하면 \\[7]입니다.[1]"
    assert tidy("전화로 물어봅니다 [1][2].", 1) == "전화로 물어봅니다.[1]"


_LISTS = "sorted([3, 1, 2])  # 결과: [1, 2, 3]\n값은 arr[1], 표는 matrix[1][2]. 좌표는 [1, 2]"
_FOOTNOTES = "각주는 [1]처럼 적는다. 두 개면 [1, 2]처럼 적는다. 글 끝에 [1] 하고 출처를 적는다 [8]"


@pytest.mark.parametrize(
    ("given", "said", "shown", "sources"),
    [
        ("", "`items[0]`으로 첫 값을 읽습니다 [1].", "items\\[0]으로 첫 값을 읽습니다.[1]", {1}),
        (
            "",
            "`a[1]`, a[2]로 다음 값을 읽습니다 [3].",
            "a\\[1], a\\[2]로 다음 값을 읽습니다.[3]",
            {3},
        ),
        (
            "",
            "```\nx = a[1]\n```\n이렇게 합니다 [2].",
            "x = a\\[1]\n이렇게 합니다.[2]",
            {2},
        ),
        ("", "```\nprint(1)\n``` [2]", "print(1)[2]", {2}),
        (_FOOTNOTES, "```\nx = 1\n``` [1]\n이렇게 합니다.", "x = 1[1]\n이렇게 합니다.", {1}),
        (
            "",
            "이렇게 합니다.\n\n[1] [2]\n\n끝입니다 [3].",
            "이렇게 합니다.[1][2]\n\n끝입니다.[3]",
            {1, 2, 3},
        ),
        ("", "이렇게 합니다.\n[1] 끝입니다.", "이렇게 합니다.\n[1] 끝입니다.", {1}),
        ("", "arr[1][2]를 씁니다 [1][2].", "arr\\[1]\\[2]를 씁니다.[1][2]", {1, 2}),
        ("", "배열은 [10, 20]처럼 적습니다 [2].", "배열은 [10, 20]처럼 적습니다.[2]", {2}),
        ("", "정렬하면 [1, 2, 3]입니다 [2].", "정렬하면 [1, 2, 3]입니다.[2]", {2}),
        ("", "[1, 2]와 [3, 4]를 잇습니다 [2].", "[1, 2]와 [3, 4]를 잇습니다.[2]", {2}),
        ("", "번호를 [1]처럼 적습니다. [3]", "번호를 \\[1]처럼 적습니다.[3]", {3}),
        ("", "없는 번호 [7]. 있는 번호 [1].", "없는 번호 \\[7]. 있는 번호.[1]", {1}),
        ("", "[메모] 물을 줍니다 [1].", "[메모] 물을 줍니다.[1]", {1}),
        # What the pieces say tells what cannot be told from the answer alone.
        (_LISTS, "값은 arr[1].", "값은 arr\\[1].", set()),
        ("", "값은 arr[1].", "값은 arr.[1]", {1}),
        (
            _LISTS,
            "sorted([3, 1, 2])는 [1, 2, 3]입니다. [1]",
            "sorted([3, 1, 2])는 [1, 2, 3]입니다.[1]",
            {1},
        ),
        (_LISTS, "결과: [1, 2, 3] [1]", "결과: [1, 2, 3][1]", {1}),
        (
            _LISTS,
            "좌표는 [1, 2], 값은 3입니다 [1, 2].",
            "좌표는 [1, 2], 값은 3입니다.[1][2]",
            {1, 2},
        ),
        (_FOOTNOTES, "글 끝에 [1] 하고 적습니다 [1].", "글 끝에 \\[1] 하고 적습니다.[1]", {1}),
        (
            _FOOTNOTES,
            "끝에는 [1]과 출처를 적습니다. [2]",
            "끝에는 \\[1]과 출처를 적습니다.[2]",
            {2},
        ),
        (_FOOTNOTES, "출처를 적습니다 [2] [1].", "출처를 적습니다.[2][1]", {1, 2}),
        (_FOOTNOTES, "출처를 적습니다 [8] [1].", "출처를 적습니다 \\[8].[1]", {1}),
        (_FOOTNOTES, "출처를 적습니다 [1] [8].", "출처를 적습니다[1] \\[8].", {1}),
        (_FOOTNOTES, "출처를 적음 [1]", "출처를 적음[1]", {1}),
        # With them a line or a sentence begins.
        (_LISTS, "[1, 2, 3] 배열이 됩니다 [2].", "[1, 2, 3] 배열이 됩니다.[2]", {2}),
        (_LISTS, "이렇게 됩니다.\n[1, 2, 3] [2]", "이렇게 됩니다.\n[1, 2, 3][2]", {2}),
        (_LISTS, "정렬합니다 [2]. [1, 2, 3] 순입니다.", "정렬합니다.[2] [1, 2, 3] 순입니다.", {2}),
        (_LISTS, "정렬합니다. [2] [1, 2, 3] 순입니다.", "정렬합니다.[2] [1, 2, 3] 순입니다.", {2}),
        (_LISTS, "정렬합니다. [1, 2]", "정렬합니다.[1][2]", {1, 2}),
        (_LISTS, "처음 [1, 2, 3] 배열입니다 [2].", "처음 [1, 2, 3] 배열입니다.[2]", {2}),
        (_LISTS, "그다음 [1, 2, 3] 배열입니다 [2].", "그다음 [1, 2, 3] 배열입니다.[2]", {2}),
        (_FOOTNOTES, "[1]과 출처를 적습니다 [2].", "\\[1]과 출처를 적습니다.[2]", {2}),
        (_FOOTNOTES, "[1] 글 끝에 출처를 적습니다.", "[1] 글 끝에 출처를 적습니다.", {1}),
    ],
)
def test_brackets_of_the_text_stay_and_are_no_sources(
    given: str, said: str, shown: str, sources: set[int]
) -> None:
    text = tidy(said, 5, given)
    assert (text, answering.cited(text)) == (shown, sources)


@pytest.mark.parametrize(
    "code",
    [
        "2**10은 1024이고 2**20은 1048576입니다.",
        "`2**10`과 `2**20`입니다.",
        "**kwargs는 이름 붙은 인자를 모두 받습니다. **options라고 써도 됩니다.",
        "`**kwargs`와 `**options`입니다.",
        "f(*args, **kwargs)와 g(**options)입니다.",
    ],
)
def test_code_is_no_markup(code: str) -> None:
    assert tidy(code, 5) == code.replace("`", "")


@pytest.mark.parametrize(
    ("given", "said", "shown"),
    [
        # As the model has written it (2026-12-27).
        ("모두 받으려면 **kwargs다", "**kwargs라고 적습니다 [1]**.", "**kwargs라고 적습니다.[1]"),
        ("모두 받으려면 **kwargs다", "**kwargs**라고 적습니다.", "**kwargs라고 적습니다."),
        ("굵게는 **굵게**라고 적는다", "**굵게**라고 적습니다.", "**굵게**라고 적습니다."),
        ("2**10은 1024다", "**10**분입니다.", "10분입니다."),
        ("그대로。 둔다", "그대로。 둡니다。", "그대로。 둡니다。"),
        (
            "코드는 `로 감싼다",
            "코드는 `print`처럼 감쌉니다 [1].",
            "코드는 `print`처럼 감쌉니다.[1]",
        ),
        (
            "코드는 ```로 감싸고 낱말은 `로 감싼다",
            "코드는 ```로 감쌉니다 [1]. 낱말은 `로 감쌉니다 [2].",
            "코드는 ```로 감쌉니다.[1] 낱말은 `로 감쌉니다.[2]",
        ),
    ],
)
def test_signs_that_a_post_has_stay(given: str, said: str, shown: str) -> None:
    assert tidy(said, 5, given) == shown


def test_a_mark_that_is_half_written_is_not_shown_yet() -> None:
    assert tidy("값은 `items[0", 5, done=False) == "값은 items"
    assert tidy("값은 `[1, 2]", 5, done=False) == "값은 [1, 2]"
    assert tidy("떡은 10분 담급니다 [1", 5, done=False) == "떡은 10분 담급니다"
    assert tidy("떡은 10분 담급니다 [", 5, done=False) == "떡은 10분 담급니다"
    assert tidy("떡은 10분 담급니다 [1][", 5, done=False) == "떡은 10분 담급니다[1]"


@pytest.mark.parametrize(
    "text",
    [
        REFUSAL,
        "내 글에서 답을 찾지 못했습니다",
        # What the smaller model says instead (exam of 2026-12-26).
        "콩이의 생일에 대한 정보는 자료에서 찾을 수 없습니다.",
        "제공된 자료에는 이번 주말 서울의 날씨에 대한 정보가 없습니다. [1]",
        "제주도에서 빌린 자동차의 색깔에 대한 정보는 자료에 나와 있지 않습니다. [1]",
        "제 글에서 우리 집 고양이 이름에 대한 정보는 없습니다 [1].",
        "제공된 자료에는 그 크기에 대한 정보가 없습니다. 내 글에서 답을 찾지 못했습니다.",
        "부족한 이유에 대한 자료는 없습니다.",
        "색깔에 대한 정보는 자료에 없습니다. 내 글에서 답을 찾지 못했습니다.",
        "제공된 자료만으로는 알 수 없습니다. [1][2]",
        "떡볶이 칼로리 정보를 찾을 수 없습니다.",
        # With an "if" of the question.
        "튀는 값이 하나 끼면 어떤 일이 생기는지에 대한 구체적인 내용은 자료에서 찾을 수 없습니다.",
        "표가 무너지면 무엇이 곤란해지는지 자료에서 직접적으로 언급된 내용은 없습니다.",
        "비가 오면 산책을 어떻게 하는지 자료에 나와 있지 않습니다. [1]",
        "제공된 자료에는 비가 오면 산책을 어떻게 하는지 나와 있지 않습니다. [1]",
        # No "if" at all.
        "화면 크기는 자료에 나와 있지 않습니다. [1]",
        "라면 끓이는 시간은 자료에서 찾을 수 없습니다. [1]",
        "컵라면 값은 자료에 나와 있지 않습니다. [1]",
        "제공된 자료에는 서울 본사의 주소가 언급되지 않았습니다. [1]",
        "콩이의 생일은 자료에서 찾을 수 없었습니다.",
        "자료에는 관련 정보가 없어 답변할 수 없습니다.",
        "내 글에서는 답을 찾지 못했습니다.",
        f"{REFUSAL} 다른 글에는 있을 수 있습니다.",
        # What another model may say.
        "죄송합니다. 제공해 주신 자료에는 콩이의 생일이 적혀 있지 않습니다. [1]",
        "제공된 정보가 부족하여 답변할 수 없습니다.",
        "제공하신 자료에는 콩이의 생일이 나오지 않습니다. [1]",
        "콩이의 생일에 대해 언급된 내용이 없습니다.",
        "콩이의 생일에 관한 정보는 나와 있지 않습니다.",
        "콩이의 생일에 대한 정보는 제공되지 않았습니다.",
    ],
)
def test_a_refusal_is_known_in_other_words_too(text: str) -> None:
    assert refuses(text)
    # Also when a post has some of these words.
    assert refuses(text, "자료에 날짜를 적는다. 정보를 모은다. 발표 자료에 표지가 없다.")


def test_a_refusal_with_the_very_words_of_a_post_is_one_too() -> None:
    text = "지갑에 돈이 얼마나 있었는지에 대한 정보는 자료에서 찾을 수 없습니다."
    assert refuses(text, "지갑을 어디에서도 찾을 수 없었다.")
    assert not refuses(text, "지갑에 대한 정보는 자료에서 찾을 수 없었다.")
    text = "콩이의 생일에 대한 자세한 내용은 자료에서 찾을 수 없습니다. [1]"
    assert refuses(text, "지갑을 어디에서도 찾을 수 없었다.")


def test_the_words_of_the_question_are_no_words_of_a_post() -> None:
    question = "내 글에 콩이의 생일이 있어?"
    text = "내 글에는 콩이의 생일이 나와 있지 않습니다. [1]"
    assert refuses(text, f"{question}\n콩이 돌보기", question)
    assert not refuses(text, f"{question}\n내 글에 콩이의 생일은 안 적었다", question)
    # But they tell of what it speaks.
    question = "거래처에서 받은 자료에 단가가 있었어?"
    text = "받은 자료에는 단가가 적혀 있지 않았습니다. [1]"
    assert refuses(text) and not refuses(text, f"{question}\n단가는 전화로 물었다", question)
    for place in ("자료", "내 글"):
        question = f"{place}에 누가 이름을 적었는지 알 수 있어?"
        text = f"{place}에 누가 이름을 적었는지는 알 수 없습니다. [1]"
        assert refuses(text) and not refuses(text, f"{question}\n이름은 가렸다", question)


@pytest.mark.parametrize(
    "text",
    [
        "",
        "도서관에는 주차장이 없습니다 [1].",
        "연결이 끊기면 글을 저장할 수 없습니다 [2].",
        "원인을 찾지 못해서 다시 시작했습니다 [1].",
        "8시에 닫습니다 [1]. 주차장에 대한 내용은 자료에 나와 있지 않습니다.",  # half an answer
        # Something is not there, but not the answer.
        "발표 자료가 없어서 회의를 금요일로 미뤘습니다. [1]",
        "로그에 기록이 없어서 원인을 알 수 없었습니다. [2]",
        "정보 없음이라고 표시됩니다. [1]",
        "의사는 별다른 언급 없이 약만 바꿔 주었습니다. [1]",
        "안내문에 주차 안내가 적혀 있지 않아서 전화로 물어봤습니다. [1]",
        "구글 서치 콘솔에서 '사이트맵을 찾을 수 없습니다'라는 오류가 났습니다. [1]",
        "블로그 글에서 이미지를 찾을 수 없다는 404 오류였습니다. [1]",
        "구글에서 내 블로그를 찾을 수 없었던 까닭은 robots.txt 때문입니다. [1]",
        "내 글에는 '사진을 찾을 수 없습니다'라는 오류가 나와 있습니다. [1]",
        "댓글을 찾을 수 없습니다 [1].",
        "답장을 보냈지만 주소를 찾지 못했습니다 [1].",
        "계약서에 환불에 대한 내용이 없습니다. [1]",
        "자료에 따르면 주차장에 대한 언급은 없습니다 [1]. 버스를 타야 합니다 [1].",
        "자료에 따르면 지갑을 찾지 못했습니다. [1]",
        "제공된 자료에 따르면 주차장이 없습니다. [1]",
        "주어진 자료를 보면 물은 필요하지 않습니다. [1]",
        "제공된 자료를 바탕으로 하면 주차장이 없습니다. [1]",
        "제공된 글에서 도서관은 월요일에 문을 열지 않습니다. [1]",
        "제공된 글에서 도서관에는 주차장이 없습니다. [1]",
        "주어진 정보가 모자라면 풀 수 없습니다. [1]",
        "제공된 자료로 보면 주차장은 없습니다. [1]",
        "제공된 자료로 볼 때 주차장은 없습니다. [1]",
        "제공된 자료를 보면 계약서에 환불에 대한 내용은 없습니다. [1]",
        "자료에 넣은 글이라면 다시 찾을 수 없습니다. [1]",
        # It tells what happens then, or what a post says.
        "내 글에 태그를 달지 않으면 나중에 찾을 수 없습니다. [1]",
        "자료에 날짜를 적지 않으면, 언제 것인지 알 수 없습니다. [1]",
        "비밀번호를 걸면 내 글에서 찾을 수 없습니다. [1]",
        "자료에 따르면 주차장에 대한 언급은 없습니다.",
        # What the model said to posts like these (2026-12-27).
        "글에 태그를 달지 않으면 나중에 찾을 수 없습니다 [1].",
        "발표 자료에 출처를 적지 않으면 어디서 가져왔는지 알 수 없습니다 [1].",
        "회의 자료에는 예산이 포함되지 않습니다 [1].",
        "협찬받은 글에는 가격이 나와 있지 않습니다 [2].",
        "비밀번호를 잊으면 백업한 내용을 다시 찾을 수 없습니다 [1].",
        f'글에 없는 것을 물으면 "{REFUSAL}"라고 나옵니다 [1].',
        # Without a number.
        "안내문에는 주차에 대한 설명이 없습니다.",
        "영수증이 없으면 거래 기록을 찾을 수 없습니다.",
    ],
)
def test_an_answer_with_a_no_in_it_is_an_answer(text: str) -> None:
    assert not refuses(text)


@pytest.mark.parametrize(
    ("text", "given"),
    [
        ("자료에 적은 날짜는 알 수 없습니다 [1].", "자료에 적은 날짜가 지워졌다"),
        ("평가 자료에는 점수가 적혀 있지 않습니다 [1].", "점수가 없는 평가 자료를 받았다"),
        ("제 글에는 가격이 나와 있지 않습니다 [1].", "내 글에 가격을 적지 않는다"),
        ("제 글에서는 가격을 찾을 수 없습니다 [1].", "가격이 없으니 찾을 수 없다"),
        ("제공된 자료에는 가격이 없습니다 [1].", "제공된 자료에 가격이 없었다"),
        ("지은이에 대한 정보는 없습니다.", "지은이에 대한 정보는 없다"),
    ],
)
def test_what_a_post_says_is_an_answer(text: str, given: str) -> None:
    assert refuses(text) and not refuses(text, given)


@pytest.mark.parametrize(
    ("text", "given", "strange"),
    [
        ("7분 끓입니다 [1].", "센 불에서 7분 끓인다", []),
        ("8분 끓입니다 [1].", "센 불에서 7분 끓인다", ["8"]),
        ("근거 번호는 숫자가 아닙니다 [3].", "", []),
        ("값은 `[10, 20]`입니다 [1].", "값은 [10]이다", ["20"]),  # but these are
        ("5,000원입니다.", "용돈은 5천 원까지", []),
        ("5천 원입니다.", "용돈은 5,000원까지", []),
        ("35,000원입니다.", "모두 3만 5천 원이다", []),
        ("36,000원입니다.", "모두 3만 5천 원이다", ["36,000"]),
        ("1억 2,000만 원, 3천6백만 원입니다.", "보증금 1억 2천만 원, 연봉 3,600만원", []),
        ("1억 3천만 원, 12,000원입니다.", "보증금 1억 2천만 원", ["1억 3천만", "12,000"]),
        ("1억 5천만 원, 2천만 원입니다.", "전세 1억 5천, 보증금 2천 만원", []),
        ("35,000원, 2만 5백 명, 1만 5백 원입니다.", "3만 5000원, 20,500명, 1만 500원", []),
        ("35,000원입니다.", "3만 5,000원", []),
        ("15,000보, 3만 원, 10명, 1만 명, 2024년입니다.", "1만 5000보. 3만 10명. 1만 2024년", []),
        ("5만 원, 2023년입니다.", "가격 5만\n2023-05-01", []),
        ("5만 원, 2023년, 1000번입니다.", "가격 5만 2023-05-01, 2만\n1000번", []),
        ("2만큼 늘리고 500 백엔드 오류를 봅니다.", "2씩 늘린다. 백엔드 오류 500", []),
        ("1만큼 늘립니다.", "2씩 늘린다", ["1"]),
        ("1억에서 2억입니다.", "1억 2억 하는 동네", []),
        ("3억, 8천입니다.", "1억 2억 하는 동네, 3천 5천 하는 커피", ["3억", "8천"]),
        ("10,000원, 100명, 3시 30분입니다.", "만 원씩 백 명이 냈고, 세 시 반까지 했다", []),
        ("1만 원, 30개입니다.", "5만 원과 2 만 원. 다시 반장이 됐다", ["1만", "30"]),
        ("1만 원, 30개입니다.", "2천 만 원과 몇 만 원. 다시 반 컵, 2시 반복", ["1만", "30"]),
        ("8:30에 만납니다.", "아침 8시 30분", []),
        ("2숟가락, 30개입니다.", "고추장 두 숟가락, 보물 서른 개", []),
        ("2배, 3알, 5병, 2큰술입니다.", "두배로 하고 세알, 다섯병, 두큰술", []),
        ("2번, 3번입니다.", "가슴이 두근두근한다. 젊은 세대를 세분화한다.", ["2", "3"]),
        ("2.5배입니다.", "2배가 넘는다", ["2.5"]),
        ("10월 16일 15시, 다시 15시", "10월 16일", ["15"]),
        ("1월 5일 9시입니다.", "2026-01-05 09:30", []),
        ("1. 씻습니다.\n2. 끓입니다.", "씻어서 끓인다", []),  # these only number the lines
        # In words, as whole words only.
        ("12시, 4번, 3일, 1주일입니다.", "열두 시에 네번씩 사흘, 일주일에 하루는 쉰다", []),
        ("1~2번, 3명입니다.", "한두 번, 셋이서", []),
        ("15분, 30분, 5년입니다.", "십오 분이나 삼십분, 오 년 전", []),
        (
            "3번, 4번, 5번, 9번, 10번입니다.",
            "물을 자주 주세요. 네모난 화분은 열이 빠진다. 사회와 오일을 구분한다. 넷플릭스",
            ["3", "4", "5", "9", "10"],
        ),
    ],
)
def test_figures_that_the_posts_do_not_have_are_noticed(
    text: str, given: str, strange: list[str]
) -> None:
    assert strange_numbers(text, given) == strange


# -- one answer ------------------------------------------------------------------------------------


def test_the_model_answers_from_the_pieces_that_were_found(ai: FakeAI, writer: Writer) -> None:
    go = threading.Event()
    ai.say = lambda messages: ["떡은 찬물에 ", "10분 담가 ", go, "둡니다 [1", "]."]
    answer = ask(writer, "떡은 물에 몇 분 담가?")

    # The pieces are there before the model has said a word, and its words as they come.
    first = answer.view()
    assert first["sources"][0]["title"] == "떡볶이 만드는 법"
    early = until(lambda: (v := answer.view())["text"] == "떡은 찬물에 10분 담가" and v)
    assert early["state"] == "WRITING" and early["result"] is None
    assert not any(source["cited"] for source in early["sources"])
    assert early["other_words"] is False
    go.set()

    view = finished(answer)
    assert view["text"] == "떡은 찬물에 10분 담가 둡니다.[1]"
    assert (view["result"], view["trouble"], view["model"]) == ("ANSWERED", None, MODEL)
    assert view["unsupported_numbers"] == [] and view["missing_words"] == []
    assert view["other_words"] is False and view["seconds"] >= 0
    source = view["sources"][0]
    assert (source["n"], source["cited"], source["post_id"]) == (1, True, "p-tteok")
    assert "떡은 찬물에 10분 담가 둔다." in source["text"]
    assert not source["text"].startswith("떡볶이 만드는 법")  # that is shown as the title
    assert source["headings"] == ["재료", "끓이기"]
    assert set(source["headings"]) < set(source["text"].split("\n"))

    (body,) = ai.asked
    assert body["model"] == MODEL and body["stream"] is True and body["think"] is False
    assert body["options"]["temperature"] == 0
    system, user = body["messages"]
    assert REFUSAL in system["content"]
    assert user["content"].endswith("[질문]\n떡은 물에 몇 분 담가?")
    assert "[1] 떡볶이 만드는 법" in user["content"] and "10분 담가 둔다" in user["content"]


def test_other_words_are_tried_when_the_answer_is_not_found(ai: FakeAI, writer: Writer) -> None:
    def say(messages: list[dict[str, str]]) -> list[Any]:
        if "낱말만 쉼표로" in messages[0]["content"]:
            assert messages[1]["content"] == "유독 튀는 값이 끼면 어떻게 돼?"
            return ["이상치, ", "아웃라이어, 점수"]
        if "이상치 하나가" in messages[1]["content"]:
            return ["나머지가 0 근처로 눌립니다 [1]."]
        return [REFUSAL]

    ai.say = say
    answer = ask(writer, "유독 튀는 값이 끼면 어떻게 돼?")
    view = finished(answer)
    assert (view["result"], view["text"]) == ("ANSWERED", "나머지가 0 근처로 눌립니다.[1]")
    assert view["other_words"] is True and view["sources"][0]["headings"] == []
    assert view["sources"][0]["title"] == shelf.UNTITLED
    assert view["sources"][0]["post_id"] == "p-scores"


def test_a_refusal_stays_one_and_names_the_words_no_post_has(ai: FakeAI, writer: Writer) -> None:
    seen: list[dict[str, Any]] = []
    answer: list[answering.Answer] = []

    def say(messages: list[dict[str, str]]) -> list[Any]:
        until(lambda: answer)
        seen.append(answer[0].view())
        return ["산책, 공원"] if "낱말만 쉼표로" in messages[0]["content"] else [REFUSAL]

    ai.say = say
    answer.append(ask(writer, "우주선은 산책을 언제 해?"))
    view = finished(answer[0])
    assert (view["result"], view["text"], view["trouble"]) == ("NOT_IN_POSTS", "", None)
    assert view["missing_words"] == ["우주선은"]  # as it was typed
    assert view["sources"][0]["title"] == "콩이 돌보기"  # the nearest ones, for a look
    assert not any(source["cited"] for source in view["sources"])
    assert view["other_words"] is False  # the sources are those of the question itself again
    # The refusal itself is never shown as if it were an answer.
    assert all(one["text"] == "" for one in seen)
    assert [one["state"] for one in seen][:2] == ["READING", "SEARCHING"]


def test_a_question_that_shares_no_letter_with_the_posts(ai: FakeAI, writer: Writer) -> None:
    ai.say = lambda messages: (
        ["강아지, 산책"] if "낱말만" in messages[0]["content"] else ["저녁마다 합니다 [1]."]
    )
    view = finished(ask(writer, "puppy?"))
    assert view["text"] == "저녁마다 합니다.[1]" and view["sources"][0]["title"] == "콩이 돌보기"
    ai.say = lambda messages: ["zebra"]
    ai.asked.clear()
    view = finished(ask(writer, "puppy?"))
    assert (view["result"], view["sources"]) == ("NOT_IN_POSTS", [])
    assert len(ai.asked) == 1  # nothing was found, so there was nothing to read


@pytest.mark.parametrize("said", ["평가 자료에는 점수가 적혀 있지 않습니다", "좌표는 [1, 2]"])
def test_the_pieces_tell_what_the_model_means(ai: FakeAI, writer: Writer, said: str) -> None:
    """Words and brackets that a post has are no refusal and no numbers of pieces, not even for
    the moment in which they are written."""
    scores = Post("p-1", "1", "", ((0, "점수가 없는 평가 자료를 받았다."),))
    places = Post("p-2", "1", "", ((0, "좌표는 [1, 2]라고 적는다."),))
    goes_on = threading.Event()
    ai.say = lambda messages: [said, goes_on, " [1]."]
    answer = ask(writer, "점수와 좌표를 어떻게 적어?", scores, places)
    assert len(answer.view()["sources"]) == 2
    until(lambda: answer.view()["text"])
    assert answer.view()["text"] == said
    goes_on.set()
    view = finished(answer)
    assert (view["result"], view["text"]) == ("ANSWERED", f"{said}.[1]")
    assert len(ai.asked) == 1  # not looked for once more


def test_figures_from_nowhere_are_pointed_at(ai: FakeAI, writer: Writer) -> None:
    ai.say = lambda messages: ["떡은 25분, 어묵은 2분 담가 둡니다 [1]."]
    view = finished(ask(writer, "떡은 물에 몇 분 담가?"))
    assert view["result"] == "ANSWERED" and view["unsupported_numbers"] == ["25"]  # "두 숟가락"
    # The numbers that the prompt gives the pieces, [1] to [3] here, are in no post.
    ai.say = lambda messages: ["콩이는 1시간, 또는 2시간 산책합니다 [1]."]
    view = finished(
        ask(writer, "콩이는 얼마나 산책해?", DOG, SCORES, Post("p", "1", "콩이 옷", ()))
    )
    assert view["unsupported_numbers"] == ["1", "2"]


def test_what_is_known_is_known_at_once(ai: FakeAI, writer: Writer, monkeypatch: Any) -> None:
    """Nobody sees a result of an answer that is not done."""
    seen: list[dict[str, Any]] = []
    change = answering.Answer.change

    def watched(self: answering.Answer, *args: Any, **now: Any) -> None:
        change(self, *args, **now)
        seen.append(self.view())

    monkeypatch.setattr(answering.Answer, "change", watched)
    ai.say = lambda messages: ["10분입니다 [1]."]
    finished(ask(writer, "떡은 물에 몇 분 담가?"))
    ai.say = lambda messages: [REFUSAL]
    finished(ask(writer, "떡은 물에 몇 분 담가?"))
    ai.status = 500
    finished(ask(writer, "떡은 물에 몇 분 담가?"))
    assert {view["result"] for view in seen} == {None, "ANSWERED", "NOT_IN_POSTS", "QUOTED"}
    assert all((view["result"] is None) == (view["state"] != "DONE") for view in seen)
    # And no refusal is taken for the beginning of an answer while its number is written.
    ai.status = 200
    ai.say = lambda messages: ["콩이의 생일은 자료에서 찾을 수 없습니다 [1", "]."]
    seen.clear()
    assert finished(ask(writer, "콩이의 생일은 언제야?"))["result"] == "NOT_IN_POSTS"
    assert {view["text"] for view in seen} == {""}


def test_an_answer_that_was_cut_short_ends_with_a_whole_sentence(
    ai: FakeAI, writer: Writer
) -> None:
    ai.ending = {"done": True, "done_reason": "length"}
    for said, left in (
        ("10분 담급니다 [1]. 그다음에는 센 불에서", "10분 담급니다.[1]"),
        ("10분 담급니다 [1]. 무게는 1.5", "10분 담급니다.[1]"),
        ("10분 담급니다 [1]. \n3.", "10분 담급니다.[1]"),
        # Lines without a full stop: a list, or code.
        ("순서입니다 [1].\n- 떡 담그기 [1]\n- 물 끓", "순서입니다.[1]\n- 떡 담그기[1]"),
        ("찬물에 10분", "찬물에 10분"),
    ):
        ai.say = lambda messages, said=said: [said]
        assert finished(ask(writer, "떡은 물에 몇 분 담가?"))["text"] == left


# -- without the model -----------------------------------------------------------------------------


def quoted(view: dict[str, Any], trouble: str) -> None:
    assert (view["result"], view["trouble"]) == ("QUOTED", trouble)
    assert view["text"].startswith("떡은 찬물에 10분 담가 둔다.")
    assert [source["n"] for source in view["sources"] if source["cited"]] == [1]


def test_without_the_program_the_sentence_is_quoted() -> None:
    writer = Writer(OllamaClient("http://127.0.0.1:9", timeout_s=2))
    quoted(finished(ask(writer, "떡은 물에 몇 분 담가?")), "AI_OFF")
    view = finished(ask(writer, "우주선은 언제 떠나?"))
    assert (view["result"], view["trouble"]) == ("NOT_IN_POSTS", "AI_OFF")
    assert "우주선은" in view["missing_words"]
    assert writer.wake() == "OFF"


def test_without_a_model_the_sentence_is_quoted(ai: FakeAI, writer: Writer) -> None:
    ai.installed = ["llama3.2:latest"]
    quoted(finished(ask(writer, "떡은 물에 몇 분 담가?")), "AI_NO_MODEL")
    assert writer.wake() == "NO_MODEL" and ai.asked == []


def test_the_smaller_model_is_used_when_it_is_the_only_one(ai: FakeAI, writer: Writer) -> None:
    ai.installed = [MODELS[1], "llama3.2:latest"]
    ai.loaded = []
    ai.say = lambda messages: ["10분입니다 [1]."]
    assert finished(ask(writer, "떡은 물에 몇 분 담가?"))["model"] == MODELS[1]
    assert ai.asked[0]["model"] == MODELS[1]


@pytest.mark.parametrize("way", ["error", "gone", "no end", "nothing"])
def test_a_model_that_fails_does_not_take_the_answer_with_it(
    ai: FakeAI, writer: Writer, way: str
) -> None:
    if way == "error":
        ai.status = 500
    elif way == "gone":
        ai.status = 404  # removed between the list and the question
    elif way == "no end":
        ai.say = lambda messages: ["떡은 "]
        ai.ending = {}
    else:
        ai.say = lambda messages: []
    view = finished(ask(writer, "떡은 물에 몇 분 담가?"))
    quoted(view, "AI_NO_MODEL" if way == "gone" else "AI_FAILED")


def test_a_model_that_is_too_slow_is_not_waited_for(ai: FakeAI) -> None:
    never = threading.Event()
    ai.say = lambda messages: ["떡은 ", never]
    writer = Writer(OllamaClient(ai.url, timeout_s=2), limit_s=0.5)
    view = finished(ask(writer, "떡은 물에 몇 분 담가?"))
    quoted(view, "AI_TOO_SLOW")
    never.set()
    # The next question gets its own time.
    ai.say = lambda messages: ["10분입니다 [1]."]
    assert finished(ask(writer, "떡은 물에 몇 분 담가?"))["result"] == "ANSWERED"


def test_the_time_begins_with_the_question(ai: FakeAI) -> None:
    """Who has waited behind somebody else does not wait as long again."""
    go = threading.Event()
    ai.say = lambda messages: [go, "10분입니다 [1]."] if len(ai.asked) == 1 else ["네 [1]."]
    writer = Writer(OllamaClient(ai.url, timeout_s=2), limit_s=1.0)
    first = ask(writer, "떡은 물에 몇 분 담가?")
    until(lambda: ai.asked)
    library = filled(*ALL)
    second = writer.ask(library.session, library.titles, "떡은 물에 몇 분 담가?", "somebody else")
    second.counted_from -= 1.0  # it was asked a second ago
    go.set()
    assert finished(first)["result"] == "ANSWERED"
    quoted(finished(second), "AI_TOO_SLOW")
    assert len(ai.asked) == 1


def test_an_error_nobody_thought_of_ends_one_answer_only(
    ai: FakeAI, writer: Writer, monkeypatch: Any, caplog: pytest.LogCaptureFixture
) -> None:
    def broken(answer: answering.Answer) -> None:
        raise RuntimeError(answer.question)

    with monkeypatch.context() as patch:
        patch.setattr(Writer, "_quoted", staticmethod(broken))
        ai.status = 500
        lost = ask(writer, "떡은 물에 몇 분 담가?")
        until(lambda: lost.given_up)  # so that the page is told to ask again
    assert lost.view()["state"] != "DONE"
    ai.status = 200
    assert finished(ask(writer, "떡은 물에 몇 분 담가?"))["result"] == "ANSWERED"
    until(lambda: any("RuntimeError" in one.getMessage() for one in caplog.records))
    assert "떡" not in caplog.text


# -- what is held ----------------------------------------------------------------------------------


def test_a_finished_answer_does_not_hold_the_posts(ai: FakeAI, writer: Writer) -> None:
    """Thirty answers with a search of their own each would fill the memory."""
    go = threading.Event()
    ai.say = lambda messages: (
        ["네", go, " [1]."] if "처음" in messages[-1]["content"] else [REFUSAL]
    )
    written = ask(writer, "떡은 처음에 몇 분 담가?")
    until(lambda: written.view()["state"] == "WRITING")
    refused, waiting = ask(writer, "떡은 몇 분 끓여?"), ask(writer, "떡은 물에 몇 분 담가?")
    assert waiting.session is not None and waiting.titles
    writer.give_up(waiting)
    assert waiting.session is None and not waiting.titles
    go.set()
    for one in (written, refused):
        assert finished(one)["sources"][0]["title"] == "떡볶이 만드는 법"
        until(lambda one=one: one.session is None and not one.titles)
    stopped = ask(writer, "떡은 처음에 몇 분 담가?")
    go.clear()
    writer.give_up(stopped)
    go.set()
    until(lambda: stopped.session is None)


# -- several questions -----------------------------------------------------------------------------


def test_one_answer_is_written_at_a_time(ai: FakeAI, writer: Writer) -> None:
    ai.say = lambda messages: [messages[-1]["content"].rsplit("\n", 1)[1], " [1]"]
    questions = [f"떡은 {n}분 담가?" for n in range(4)]
    answers = [ask(writer, question) for question in questions]
    assert [finished(one)["text"] for one in answers] == [f"{q}[1]" for q in questions]
    assert ai.most_at_once == 1


def test_an_answer_nobody_waits_for_is_stopped(ai: FakeAI, writer: Writer) -> None:
    ai.say = lambda messages: slowly("음") if "처음" in messages[-1]["content"] else ["네 [1]"]
    first = ask(writer, "떡은 처음에 몇 분 담가?")
    until(lambda: first.view()["state"] == "WRITING")
    waiting = ask(writer, "떡은 몇 분 끓여?")
    second = ask(writer, "떡은 물에 몇 분 담가?")
    writer.give_up(waiting)
    writer.give_up(first)
    assert ai.left_alone.wait(5)  # the model is not kept busy with it
    assert finished(second)["result"] == "ANSWERED"
    assert first.given_up and first.view()["state"] != "DONE"
    assert not any("끓여" in question for question in ai.questions())


def test_a_long_line_drops_the_oldest(ai: FakeAI, writer: Writer) -> None:
    go = threading.Event()
    ai.say = lambda messages: ["네", go, " [1]"]
    first = ask(writer, "떡은 처음에 몇 분 담가?")
    until(lambda: first.view()["state"] == "WRITING")
    line = [ask(writer, f"떡은 {n}분 담가?") for n in range(answering._MOST_WAITING + 1)]
    assert [one.given_up for one in line] == [True] + [False] * answering._MOST_WAITING
    # Somebody else does not lose a question by that.
    library = filled(TTEOK)
    other = writer.ask(library.session, library.titles, "떡은 언제 만들어?", "berta")
    more = ask(writer, "떡은 또 몇 분 담가?")
    assert line[1].given_up and not other.given_up
    go.set()
    assert all(finished(one) for one in (first, *line[2:], other, more))


def test_the_model_is_woken_before_the_question(ai: FakeAI, writer: Writer) -> None:
    ai.loaded = []
    assert writer.wake() == "WAKING"
    until(lambda: ai.loaded == [MODEL])
    until(lambda: writer.wake() == "READY")
    (body,) = ai.asked
    assert body["messages"] == [] and body["options"]["num_ctx"] == 8192
    # With the same settings, or the server would load it once more for the question.
    ai.say = lambda messages: ["네 [1]."]
    finished(ask(writer, "떡은 물에 몇 분 담가?"))
    settings = [
        {k: v for k, v in body["options"].items() if k != "num_predict"} for body in ai.asked
    ]
    assert settings[0] == settings[1]


def test_waking_goes_on_once_however_often_somebody_looks(ai: FakeAI, writer: Writer) -> None:
    ai.loaded, ai.status, ai.problem = [], 500, "not enough memory"
    assert writer.wake() == "WAKING"
    until(lambda: ai.asked)
    # The page looks again and again. What this computer cannot load is not tried every time.
    until(lambda: not writer._loading)
    assert [writer.wake() for _ in range(5)] == ["WAKING"] * 5
    # Whoever asks is answered all the same.
    ai.status = 200
    ai.say = lambda messages: ["10분입니다 [1]."]
    assert finished(ask(writer, "떡은 물에 몇 분 담가?"))["result"] == "ANSWERED"
    assert [bool(body["messages"]) for body in ai.asked] == [False, True]
    assert writer.wake() == "READY"
    # Loaded, and put to sleep since: once more.
    ai.loaded = []
    writer._no_load_before = 0.0
    assert writer.wake() == "WAKING"
    until(lambda: ai.loaded == [MODEL])
    assert writer.wake() == "READY" and len(ai.asked) == 3
    until(lambda: writer._no_load_before == 0.0)


# -- the client ------------------------------------------------------------------------------------


def test_a_reply_can_be_stopped_from_another_thread(ai: FakeAI) -> None:
    ai.say = lambda messages: slowly("음")
    reply = OllamaClient(ai.url).write(MODEL, [{"role": "user", "content": "?"}])
    letters = iter(reply)
    assert next(letters) == "음"
    threading.Timer(0.1, reply.stop).start()
    with pytest.raises(Stopped):
        list(letters)
    assert ai.left_alone.wait(5)
    reply = OllamaClient(ai.url).write(MODEL, [])
    reply.stop()  # before it began
    with pytest.raises(Stopped):
        list(reply)


@pytest.mark.skipif(os.name == "nt", reason="on Windows the reading ends with the next letter")
def test_a_reply_can_be_stopped_while_the_model_is_silent(ai: FakeAI) -> None:
    never = threading.Event()
    ai.say = lambda messages: [never]  # it is being loaded, say
    reply = OllamaClient(ai.url).write(MODEL, [{"role": "user", "content": "?"}])
    threading.Timer(0.1, reply.stop).start()
    began = time.monotonic()
    with pytest.raises(Stopped):
        list(reply)
    assert time.monotonic() - began < 3
    never.set()


def test_a_proxy_of_the_environment_is_not_asked(ai: FakeAI, monkeypatch: Any) -> None:
    for name in ("http_proxy", "HTTP_PROXY"):
        monkeypatch.setenv(name, "http://127.0.0.1:9")
    monkeypatch.delenv("no_proxy", raising=False)
    monkeypatch.delenv("NO_PROXY", raising=False)
    monkeypatch.setattr(urllib.request, "_opener", None)  # it remembers how it was before
    assert OllamaClient(ai.url, timeout_s=2).installed() == [MODEL]


def test_a_server_that_says_nothing_is_not_waited_for_when_waking(monkeypatch: Any) -> None:
    monkeypatch.setattr(answering, "_WAKE_S", 0.2)
    with socket.create_server(("127.0.0.1", 0)) as silent:
        writer = Writer(OllamaClient(f"http://127.0.0.1:{silent.getsockname()[1]}", timeout_s=30))
        began = time.monotonic()
        assert writer.wake() == "OFF"
        assert time.monotonic() - began < 5


def test_what_can_go_wrong_has_a_name(ai: FakeAI) -> None:
    hello = [{"role": "user", "content": "?"}]
    with pytest.raises(NotRunning):
        list(OllamaClient("http://127.0.0.1:9").write(MODEL, hello))
    with pytest.raises(NotRunning):
        OllamaClient("http://127.0.0.1:9", timeout_s=2).installed()
    ai.status = 404
    with pytest.raises(NoModel):
        list(OllamaClient(ai.url).write("other", hello))
    ai.status = 500
    with pytest.raises(DataError, match="HTTP 500"):
        list(OllamaClient(ai.url).write(MODEL, hello))
    ai.status = 200
    never = threading.Event()
    ai.say = lambda messages: [never]
    with pytest.raises(TooSlow):
        list(OllamaClient(ai.url).write(MODEL, hello, limit_s=0.3))
    never.set()
    ai.ending = {"error": "out of memory"}
    ai.say = lambda messages: ["가"]
    with pytest.raises(DataError, match="problem"):
        list(OllamaClient(ai.url).write(MODEL, hello))


# -- the service -----------------------------------------------------------------------------------


@pytest.fixture
def client(writer: Writer) -> Iterator[TestClient]:
    with TestClient(create_app(writer, Shelves()), base_url=LOCAL) as one:
        yield one


def listing(*posts: Post) -> list[list[str]]:
    return [[post.id, post.version] for post in posts]


def sent(*posts: Post) -> dict[str, Any]:
    keys = ("id", "version", "title", "blocks")
    return {"posts": [{key: getattr(post, key) for key in keys} for post in posts]}


def send(client: TestClient, owner: str, *posts: Post) -> None:
    response = client.post(f"/v1/{owner}/posts", json=sent(*posts))
    assert (response.status_code, response.json()) == (200, {})


def test_the_way_from_a_question_to_its_answer(ai: FakeAI, client: TestClient) -> None:
    ai.say = lambda messages: ["10분 담가 둡니다 [1]."]
    question = {"posts": listing(*ALL), "question": "  떡은 물에 몇 분 담가?  "}
    response = client.post("/v1/anna/ask", json=question)
    assert response.json() == {"missing": ["p-tteok", "p-dog", "p-scores"]}
    send(client, "anna", TTEOK, DOG)
    assert client.post("/v1/anna/ask", json=question).json() == {"missing": ["p-scores"]}
    send(client, "anna", SCORES)
    got = client.post("/v1/anna/ask", json=question).json()
    assert got["missing"] == [] and got["answer"]["question"] == "떡은 물에 몇 분 담가?"
    where = f"/v1/anna/answers/{got['answer']['id']}"
    view = until(lambda: (a := client.get(where).json()["answer"])["state"] == "DONE" and a)
    assert view["text"] == "10분 담가 둡니다.[1]"
    assert set(view) == {
        "id", "question", "state", "result", "text", "trouble", "sources", "missing_words",
        "unsupported_numbers", "other_words", "model", "seconds", "understood_as",
    }  # fmt: skip
    source = view["sources"][0]
    assert set(source) == {"n", "cited", "post_id", "title", "section", "text", "headings"}
    assert source["headings"] == ["재료", "끓이기"]

    # Nobody else gets at it, and what does not exist is gone.
    for other in (where.replace("anna", "berta"), "/v1/anna/answers/none"):
        response = client.get(other)
        assert (response.status_code, response.json()["error"]["code"]) == (404, "GONE")


def test_everybody_has_a_library_of_their_own(ai: FakeAI, client: TestClient) -> None:
    send(client, "anna", TTEOK)
    ready = client.post("/v1/anna/ready", json={"posts": listing(TTEOK)}).json()
    assert ready == {"missing": [], "ready": {"posts": 1, "ai": "READY", "model": MODEL}}
    assert client.post("/v1/berta/ready", json={"posts": listing(TTEOK)}).json() == {
        "missing": ["p-tteok"]
    }
    nothing = client.post("/v1/clara/ready", json={"posts": []}).json()
    assert nothing["ready"]["posts"] == 0 and ai.asked == []


def test_an_edited_post_is_read_again(ai: FakeAI, client: TestClient) -> None:
    send(client, "anna", DOG)
    ai.say = lambda messages: ["네 [1]."]
    body = {"posts": [["p-dog", "2"]], "question": "콩이는 언제 산책해?"}
    assert client.post("/v1/anna/ask", json=body).json() == {"missing": ["p-dog"]}
    send(client, "anna", Post("p-dog", "2", "콩이", ((0, "콩이는 새벽 6시에 산책을 한다."),)))
    view = client.post("/v1/anna/ask", json=body).json()["answer"]
    assert view["sources"][0]["text"] == "콩이는 새벽 6시에 산책을 한다."


def test_the_page_that_asks_again_gives_up_its_old_answer(ai: FakeAI, client: TestClient) -> None:
    never = threading.Event()
    ai.say = lambda messages: [
        "네",
        *([never] if "처음" in messages[-1]["content"] else []),
        " [1]",
    ]
    send(client, "anna", TTEOK)
    body = {"posts": listing(TTEOK), "question": "떡은 처음에 몇 분 담가?"}
    old = client.post("/v1/anna/ask", json=body).json()["answer"]["id"]
    until(lambda: ai.asked)
    body = {**body, "question": "떡은 물에 몇 분 담가?", "instead_of": old}
    new = client.post("/v1/anna/ask", json=body).json()["answer"]["id"]
    assert client.get(f"/v1/anna/answers/{old}").status_code == 404
    until(lambda: client.get(f"/v1/anna/answers/{new}").json()["answer"]["state"] == "DONE")


def test_the_scene_shows_the_posts_by_their_titles(client: TestClient) -> None:
    body = {"posts": listing(*ALL), "question": "떡은 물에 몇 분 담가?"}
    assert client.post("/v1/anna/scene", json=body).json()["missing"]
    send(client, "anna", *ALL)
    view = client.post("/v1/anna/scene", json=body).json()["scene"]
    assert (view["source"], view["query"], view["n_texts"]) == ("mine", body["question"], 3)
    assert {text["name"] for text in view["texts"]} == {
        "떡볶이 만드는 법", "콩이 돌보기", shelf.UNTITLED,
    }  # fmt: skip
    best = next(piece for piece in view["pieces"] if piece["rank"] == 1)
    assert "10분 담가 둔다" in best["body"] and best["score"] == pytest.approx(sum(best["parts"]))
    assert view["answer"]["text"].startswith("떡은 찬물에 10분") and view["quote"] is not None
    # Without a question: only what happens before there is one.
    view = client.post("/v1/anna/scene", json={"posts": listing(*ALL)}).json()["scene"]
    assert view["query"] == "" and view["words"] == [] and view["n_pieces"] >= 3


def test_the_scene_without_posts_shows_the_examples(client: TestClient) -> None:
    view = client.post("/v1/anna/scene", json={"posts": []}).json()["scene"]
    assert (view["source"], view["chosen"]) == ("example", "mine")
    assert view["n_texts"] == len(list(EASY.glob("*.txt"))) and view["query"]
    assert "마을 도서관 안내" in {text["name"] for text in view["texts"]}
    assert "8시" in view["answer"]["text"]


def test_the_two_other_scenes_are_those_of_the_lab(
    client: TestClient, tmp_path: Path, monkeypatch: Any
) -> None:
    assert client.get("/v1/scenes/learning").json()["words"]
    view = client.get("/v1/scenes/settings").json()
    assert view == studio.compare_settings(tmp_path, EASY)
    monkeypatch.setattr(service, "compare_settings", None)  # it is made once
    assert client.get("/v1/scenes/settings").json() == view


@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("ask", {"posts": []}),
        ("ask", {"posts": [], "question": " \n "}),
        ("ask", {"posts": [], "question": "비밀" * 101}),
        ("ask", {"posts": [["../x", "1"]], "question": "비밀?"}),
        ("ask", {"posts": [], "question": "비밀?", "more": 1}),
        ("ask", {"posts": [], "question": "네?", "before": [{"question": "비밀", "more": 1}]}),
        (
            "ask",
            {"posts": [], "question": "네?", "before": [{"question": "비밀", "answer": ""}] * 6},
        ),
        ("posts", {"posts": [{"id": "a", "version": "1", "title": "비밀", "blocks": [[7, "a"]]}]}),
    ],
)
def test_a_wrong_request_is_refused_without_repeating_it(
    client: TestClient, path: str, body: dict[str, Any]
) -> None:
    response = client.post(f"/v1/anna/{path}", json=body)
    assert (response.status_code, response.json()["error"]["code"]) == (422, "INVALID_REQUEST")
    assert "비밀" not in response.text


def test_only_the_workspace_reaches_it(writer: Writer) -> None:
    app = create_app(writer, Shelves())
    for host, status in {"rag:8591": 200, "127.0.0.1:8591": 200, "evil.example": 400}.items():
        with TestClient(app, base_url=f"http://{host}") as one:
            assert one.get("/health").status_code == status


def test_an_answer_can_be_read_while_the_posts_are_made_ready(ai: FakeAI, writer: Writer) -> None:
    ai.say = lambda messages: ["네 [1]."]
    shelves = Shelves()
    with TestClient(create_app(writer, shelves), base_url=LOCAL) as client:
        send(client, "anna", TTEOK)
        body = {"posts": listing(TTEOK), "question": "떡은 물에 몇 분 담가?"}
        id = client.post("/v1/anna/ask", json=body).json()["answer"]["id"]
        with shelves.of("anna").lock:
            read = until(lambda: client.get(f"/v1/anna/answers/{id}").json()["answer"])
        assert read["id"] == id


def test_only_one_request_at_a_time_is_at_the_library(client: TestClient, monkeypatch: Any) -> None:
    at_once, most = [0], [0]
    look_over = Library.look_over

    def slow(self: Library, posts: shelf.Listing) -> list[str]:
        at_once[0] += 1
        most[0] = max(most[0], at_once[0])
        time.sleep(0.05)
        at_once[0] -= 1
        return look_over(self, posts)

    monkeypatch.setattr(Library, "look_over", slow)
    body = {"posts": listing(TTEOK), "question": "떡은?"}
    ways = [("ready", {"posts": body["posts"]}), ("ask", body), ("scene", body), ("ask", body)]
    threads = [
        threading.Thread(target=client.post, args=(f"/v1/anna/{way}",), kwargs={"json": what})
        for way, what in ways
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert most == [1]


def test_nothing_that_was_written_or_asked_goes_to_the_log(
    ai: FakeAI, client: TestClient, caplog: pytest.LogCaptureFixture, monkeypatch: Any
) -> None:
    caplog.set_level(logging.DEBUG)
    send(client, "anna", TTEOK)
    ai.status, ai.problem = 500, "I cannot read 떡은 물에 몇 분 담가?"
    body = {"posts": listing(TTEOK), "question": "떡은 물에 몇 분 담가?"}
    view = client.post("/v1/anna/ask", json=body).json()["answer"]
    where = f"/v1/anna/answers/{view['id']}"
    until(lambda: client.get(where).json()["answer"]["state"] == "DONE")

    def broken(*args: Any) -> None:
        raise ValueError("떡볶이 만드는 법")

    monkeypatch.setattr("aibw_rag.workspace.service.search_view", broken)
    response = client.post("/v1/anna/scene", json=body)
    assert (response.status_code, response.json()["error"]["code"]) == (500, "PROBLEM")
    said = [record.getMessage() + str(record.exc_info or "") for record in caplog.records]
    assert any("DataError" in line for line in said) and any("ValueError" in line for line in said)
    assert not any("떡" in line for line in said)


def test_who_does_not_ask_any_more_is_forgotten(writer: Writer) -> None:
    shelves = Shelves(forget_s=0.05)
    with TestClient(create_app(writer, shelves), base_url=LOCAL) as client:
        send(client, "anna", TTEOK)
        body = {"posts": listing(TTEOK)}
        shelves.tidy()
        assert client.post("/v1/anna/ready", json=body).json()["missing"] == []
        time.sleep(0.1)
        shelves.tidy()
        assert client.post("/v1/anna/ready", json=body).json() == {"missing": ["p-tteok"]}
        # And of many people only the last ones are held.
        shelves = Shelves()
        for n in range(20):
            shelves.of(f"person-{n}")
        assert len(shelves._shelves) == 8 and "person-19" in shelves._shelves


def test_who_goes_on_asking_keeps_the_posts_but_not_the_old_answers(
    ai: FakeAI, writer: Writer
) -> None:
    """What was in a post that is gone for good is not to be found in an answer for days."""
    shelves = Shelves(forget_s=0.5)
    with TestClient(create_app(writer, shelves), base_url=LOCAL) as client:
        send(client, "anna", TTEOK)
        body = {"posts": listing(TTEOK), "question": "떡은 물에 몇 분 담가?"}
        old = client.post("/v1/anna/ask", json=body).json()["answer"]["id"]
        until(lambda: client.get(f"/v1/anna/answers/{old}").json()["answer"]["state"] == "DONE")
        for _ in range(7):
            time.sleep(0.1)
            assert client.post("/v1/anna/ready", json={"posts": body["posts"]}).json()["ready"]
            shelves.tidy()
        new = client.post("/v1/anna/ask", json=body).json()["answer"]["id"]
        shelves.tidy()
        assert client.get(f"/v1/anna/answers/{old}").status_code == 404
        assert client.get(f"/v1/anna/answers/{new}").status_code == 200


def test_of_many_answers_the_last_ones_are_kept(ai: FakeAI, writer: Writer) -> None:
    kept = service._Shelf()
    answers = [answering.Answer(str(n), None, {}) for n in range(service._MOST_ANSWERS + 1)]
    for answer in answers:
        kept.keep(answer)
    assert kept.answer(answers[0].id) is None
    assert all(kept.answer(answer.id) is answer for answer in answers[1:])


def test_the_program_puts_it_all_together(ai: FakeAI, monkeypatch: Any) -> None:
    """The start of the service: where the AI is, that old things are forgotten, and no log of
    what is asked for."""
    ran: dict[str, Any] = {}
    monkeypatch.setattr(start, "Shelves", lambda: Shelves(forget_s=0.3))
    monkeypatch.setattr(answering, "_LOOK_ROUND_S", 0.02)
    monkeypatch.setattr("sys.argv", ["workspace", "--port", "1234"])
    monkeypatch.setenv("AIBW_OLLAMA_URL", ai.url)
    monkeypatch.setenv("AIBW_AI_MODELS", f"none, {MODEL}")
    monkeypatch.setattr(start.uvicorn, "run", lambda app, **how: ran.update(how, app=app))
    start.main()
    assert (ran["host"], ran["port"], ran["access_log"]) == ("127.0.0.1", 1234, False)
    with TestClient(ran["app"], base_url=LOCAL) as client:
        send(client, "anna", TTEOK)
        body = {"posts": listing(TTEOK)}
        ready = client.post("/v1/anna/ready", json=body).json()["ready"]
        assert (ready["ai"], ready["model"]) == ("READY", "none")  # the first, to be installed
        time.sleep(0.6)
        assert client.post("/v1/anna/ready", json=body).json() == {"missing": ["p-tteok"]}
