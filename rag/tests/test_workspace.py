"""The RAG behind "내 글에 물어보기" of the workspace (docs/planning/B01_WORKSPACE_LINK.md).

The language model is played by a small HTTP server that speaks like Ollama: what it was told and
when it is left alone can be seen from outside. What a real model answers is measured by
``python -m aibw_rag.workspace.exam`` and written down in the document.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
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
from aibw_rag.workspace import answers as answering
from aibw_rag.workspace import library as shelf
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
                    self._whole(fake.status, {"error": "model crashed"})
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
                payload = json.dumps(one).encode()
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
    return writer.ask(library.session, library.titles, question)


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
        ("없는 번호 [7]. 같은 번호 [1, 1]", "없는 번호 . 같은 번호[1]"),
        ("**중요한 것**은 물입니다 [1].", "중요한 것은 물입니다.[1]"),
        ("`__init__.py`를 만듭니다 [1].", "`__init__.py`를 만듭니다.[1]"),
        ("첫 줄 [1].\n둘째 줄 [2].", "첫 줄.[1]\n둘째 줄.[2]"),
    ],
)
def test_the_answer_is_tidied(said: str, shown: str) -> None:
    assert tidy(said, 5) == shown


def test_a_mark_that_is_half_written_is_not_shown_yet() -> None:
    assert tidy("떡은 10분 담급니다 [1", 5, done=False) == "떡은 10분 담급니다"
    assert tidy("떡은 10분 담급니다 [", 5, done=False) == "떡은 10분 담급니다"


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
    ],
)
def test_a_refusal_is_known_in_other_words_too(text: str) -> None:
    assert refuses(text)


@pytest.mark.parametrize(
    "text",
    [
        "",
        "도서관에는 주차장이 없습니다 [1].",
        "연결이 끊기면 글을 저장할 수 없습니다 [2].",
        "원인을 찾지 못해서 다시 시작했습니다 [1].",
        "8시에 닫습니다 [1]. 주차장에 대한 내용은 자료에 나와 있지 않습니다.",  # half an answer
    ],
)
def test_an_answer_with_a_no_in_it_is_an_answer(text: str) -> None:
    assert not refuses(text)


@pytest.mark.parametrize(
    ("text", "given", "strange"),
    [
        ("7분 끓입니다 [1].", "센 불에서 7분 끓인다", []),
        ("8분 끓입니다 [1].", "센 불에서 7분 끓인다", ["8"]),
        ("근거 번호는 숫자가 아닙니다 [3].", "", []),
        ("5,000원입니다.", "용돈은 5천 원까지", []),
        ("5천 원입니다.", "용돈은 5,000원까지", []),
        ("35,000원입니다.", "모두 3만 5천 원이다", []),
        ("36,000원입니다.", "모두 3만 5천 원이다", ["36,000"]),
        ("8:30에 만납니다.", "아침 8시 30분", []),
        ("2숟가락, 30개입니다.", "고추장 두 숟가락, 보물 서른 개", []),
        ("2.5배입니다.", "2배가 넘는다", ["2.5"]),
        ("10월 16일 15시, 다시 15시", "10월 16일", ["15"]),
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
    early = until(lambda: (v := answer.view())["state"] == "WRITING" and v)
    assert early["text"] == "떡은 찬물에 10분 담가" and early["result"] is None
    assert not any(source["cited"] for source in early["sources"])
    go.set()

    view = finished(answer)
    assert view["text"] == "떡은 찬물에 10분 담가 둡니다.[1]"
    assert (view["result"], view["trouble"], view["model"]) == ("ANSWERED", None, MODEL)
    assert view["unsupported_numbers"] == [] and view["missing_words"] == []
    assert view["seconds"] >= 0
    source = view["sources"][0]
    assert (source["n"], source["cited"], source["post_id"]) == (1, True, "p-tteok")
    assert "떡은 찬물에 10분 담가 둔다." in source["text"]
    assert not source["text"].startswith("떡볶이 만드는 법")  # that is shown as the title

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


def test_figures_from_nowhere_are_pointed_at(ai: FakeAI, writer: Writer) -> None:
    ai.say = lambda messages: ["떡은 25분 담가 둡니다 [1]."]
    view = finished(ask(writer, "떡은 물에 몇 분 담가?"))
    assert view["result"] == "ANSWERED" and view["unsupported_numbers"] == ["25"]


def test_an_answer_that_was_cut_short_ends_with_a_whole_sentence(
    ai: FakeAI, writer: Writer
) -> None:
    ai.say = lambda messages: ["10분 담급니다 [1]. 그다음에는 센 불에서"]
    ai.ending = {"done": True, "done_reason": "length"}
    assert finished(ask(writer, "떡은 물에 몇 분 담가?"))["text"] == "10분 담급니다.[1]"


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
    go.set()
    assert all(finished(one) for one in (first, *line[1:]))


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
        "unsupported_numbers", "model", "seconds",
    }  # fmt: skip
    assert set(view["sources"][0]) == {"n", "cited", "post_id", "title", "section", "text"}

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


def test_the_two_other_scenes_are_those_of_the_lab(client: TestClient, tmp_path: Path) -> None:
    assert client.get("/v1/scenes/learning").json()["words"]
    view = client.get("/v1/scenes/settings").json()
    assert view == studio.compare_settings(tmp_path, EASY)
    assert client.get("/v1/scenes/settings").json() == view


@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("ask", {"posts": []}),
        ("ask", {"posts": [], "question": " \n "}),
        ("ask", {"posts": [], "question": "비밀" * 101}),
        ("ask", {"posts": [["../x", "1"]], "question": "비밀?"}),
        ("ask", {"posts": [], "question": "비밀?", "more": 1}),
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


def test_nothing_that_was_written_or_asked_goes_to_the_log(
    ai: FakeAI, client: TestClient, caplog: pytest.LogCaptureFixture, monkeypatch: Any
) -> None:
    caplog.set_level(logging.DEBUG)
    send(client, "anna", TTEOK)
    ai.status = 500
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


def test_the_writer_looks_round_when_there_is_nothing_to_do(monkeypatch: Any) -> None:
    monkeypatch.setattr(answering, "_LOOK_ROUND_S", 0.02)
    looked = threading.Event()
    Writer(OllamaClient("http://127.0.0.1:9"), now_and_then=looked.set)
    assert looked.wait(5)
