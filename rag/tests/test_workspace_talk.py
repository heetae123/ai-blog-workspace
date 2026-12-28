"""Questions in the middle of a talk ("그럼 일요일은?"): understood first, then answered like every
other one. How well a real model understands them: ``python -m aibw_rag.workspace.exam --talks``."""

# ruff: noqa: F401, F811 - the fixtures of test_workspace
from __future__ import annotations

import threading
import time
from collections.abc import Callable

import pytest
from fastapi.testclient import TestClient

from aibw_rag.adapters.ollama import OllamaClient
from aibw_rag.workspace import answers as answering
from aibw_rag.workspace.answers import REFUSAL, Writer
from aibw_rag.workspace.library import Post

from .test_workspace import (
    ALL,
    TTEOK,
    FakeAI,
    ai,
    client,
    filled,
    finished,
    listing,
    quoted,
    send,
    until,
    writer,
)

TALK: list[tuple[str, str | None]] = [
    ("떡볶이에 고추장은 얼마나 넣어?", "두 숟가락 넣습니다."),
    ("언제 만들어?", ""),
]


def go_on(
    writer: Writer,
    question: str,
    before: list[tuple[str, str | None]] = TALK,
    posts: tuple[Post, ...] = ALL,
) -> answering.Answer:
    library = filled(*posts)
    return writer.ask(library.session, library.titles, question, before=before)


def meaning(meant: str, answer: str = "10분입니다 [1].") -> Callable[..., list[str]]:
    """A model that says what is meant when it is shown a talk, and answers everything else."""
    return lambda messages: [meant if "앞의 대화]" in messages[-1]["content"] else answer]


def test_it_is_understood_first(ai: FakeAI, writer: Writer) -> None:
    ai.say = meaning("떡볶이 떡은 물에 몇 분 담가?")
    answer = go_on(writer, "그럼 물에는?")
    view = finished(answer)
    assert view["question"] == "그럼 물에는?"
    assert view["understood_as"] == "떡볶이 떡은 물에 몇 분 담가?"
    assert (view["result"], view["text"]) == ("ANSWERED", "10분입니다.[1]")
    assert view["sources"][0]["post_id"] == "p-tteok"
    talk, reading = ai.questions()
    assert talk == (
        "[그 전의 대화]\n질문: 떡볶이에 고추장은 얼마나 넣어?\n답: 두 숟가락 넣습니다.\n\n"
        f"[바로 앞의 대화]\n질문: 언제 만들어?\n답: {REFUSAL}\n\n[새 질문]\n그럼 물에는?"
    )
    # What was said before is no source: the answer is written from the posts alone.
    assert "떡볶이 떡은 물에 몇 분 담가?" in reading
    assert "그럼" not in reading and "앞의 대화" not in reading
    until(lambda: answer.before == ())  # nor is it held for longer than it is needed


def test_the_last_question_stands_apart_from_those_before(ai: FakeAI, writer: Writer) -> None:
    """With all of them in one list the model took "거기" for something spoken of earlier."""
    finished(go_on(writer, "그럼 물에는?", before=TALK[:1]))
    alone = ai.questions()[0]
    assert alone.startswith("[바로 앞의 대화]\n질문: 떡볶이에") and "[그 전의 대화]" not in alone


def test_nothing_is_shown_as_found_before_it_is_understood(ai: FakeAI, writer: Writer) -> None:
    go = threading.Event()
    ai.say = lambda messages: [go, "콩이는 얼마나 산책해?"]
    answer = go_on(writer, "걔는 얼마나 산책해?")
    until(lambda: answer.view()["state"] == "UNDERSTANDING")
    assert answer.view()["sources"] == [] and answer.view()["understood_as"] is None
    go.set()
    assert [source["post_id"] for source in finished(answer)["sources"]] == ["p-dog"]


def test_a_model_that_sleeps_is_said_to_wake(ai: FakeAI, writer: Writer) -> None:
    go = threading.Event()
    ai.loaded = []
    ai.say = lambda messages: [go, "콩이는 얼마나 산책해?"]
    answer = go_on(writer, "걔는 얼마나 산책해?")
    until(lambda: ai.asked)
    assert answer.view()["state"] == "WAKING"
    go.set()
    finished(answer)


@pytest.mark.parametrize(
    ("written", "meant"),
    [
        ("고친 질문: 콩이는 언제 자?", "콩이는 언제 자?"),
        ("새 질문: 콩이는 언제 자?", "콩이는 언제 자?"),
        ("고친 질문:\n콩이는 언제 자?", "콩이는 언제 자?"),
        ('"콩이는 언제 자?"', "콩이는 언제 자?"),
        ("\n콩이는 언제 자?\n이렇게 고쳤습니다.", "콩이는 언제 자?"),
        ("언제 자", "언제 자?"),  # the same: as it was typed
        ("언제 자?", "언제 자?"),
        ("", "언제 자?"),
        ("...", "언제 자?"),
        ("가" * 200, "가" * 200),
        ("가" * 201, "언제 자?"),
    ],
)
def test_what_is_made_of_the_words_of_the_model(written: str, meant: str) -> None:
    assert answering.alone(written, "언제 자?") == meant


def test_what_stays_as_it_is_is_not_said_twice(ai: FakeAI, writer: Writer) -> None:
    ai.say = meaning("콩이는 얼마나 산책해?", "30분입니다 [1].")
    view = finished(go_on(writer, "콩이는 얼마나 산책해?"))
    assert (view["result"], view["understood_as"]) == ("ANSWERED", None)


def test_other_words_are_thought_of_for_what_was_meant(ai: FakeAI, writer: Writer) -> None:
    ai.say = meaning("우주선은 언제 떠나?", REFUSAL)
    view = finished(go_on(writer, "그건 어떻게 돼?"))
    assert (view["result"], view["understood_as"]) == ("NOT_IN_POSTS", "우주선은 언제 떠나?")
    assert "우주선은 언제 떠나?" in ai.questions()
    assert "우주선은" in view["missing_words"] and "그건" not in view["missing_words"]


def test_a_question_without_an_answer_yet_is_told_as_one(ai: FakeAI, writer: Writer) -> None:
    ai.say = meaning("떡은 물에 몇 분 담가?")
    finished(go_on(writer, "그럼 물에는?", [("떡볶이는 언제 만들어?", None)]))
    assert "질문: 떡볶이는 언제 만들어?\n\n[새 질문]" in ai.questions()[0]


@pytest.mark.parametrize("meant", ["떡은 물에 몇 분 담가?", "45분 둔 떡은 물에 몇 분 담가?"])
def test_a_number_of_an_earlier_answer_is_in_no_post(
    ai: FakeAI, writer: Writer, meant: str
) -> None:
    ai.say = meaning(meant, "45분입니다 [1].")
    view = finished(go_on(writer, "그럼 떡은?", [("오븐에는 얼마나 둬?", "45분 둡니다.")]))
    assert view["unsupported_numbers"] == ["45"]
    # Somebody has typed it: then it is known.
    view = finished(go_on(writer, "그럼 떡은?", [("오븐에 45분 두면?", "좋습니다.")]))
    assert view["unsupported_numbers"] == []


@pytest.mark.parametrize(
    "question",
    ["우주선은 언제 떠나?", "내 통장 비밀번호는?", "고마워", "김치찌개 레시피", "그럼 저거는?"],
)
def test_without_the_model_nothing_of_the_talk_is_taken_for_the_answer(question: str) -> None:
    writer = Writer(OllamaClient("http://127.0.0.1:9", timeout_s=2))
    quoted(finished(go_on(writer, "떡은 물에 몇 분 담가?")), "AI_OFF")  # clear enough by itself
    view = finished(go_on(writer, question, [("콩이는 초콜릿 먹어도 돼?", "안 됩니다.")]))
    assert (view["result"], view["trouble"]) == ("NOT_IN_POSTS", "AI_OFF")
    assert view["understood_as"] is None


def test_what_a_model_has_made_of_an_earlier_question_is_not_known(
    ai: FakeAI, client: TestClient
) -> None:
    send(client, "anna", TTEOK)
    ai.say = meaning("떡은 물에 몇 분 담가?", "45분입니다 [1].")
    before = {"question": "45분 둔 떡은 어때?", "typed": "그럼 떡은?", "answer": "좋습니다."}
    body = {"posts": listing(TTEOK), "question": "그럼 물에는?", "before": [before]}
    got = client.post("/v1/anna/ask", json=body).json()["answer"]
    where = f"/v1/anna/answers/{got['id']}"
    view = until(lambda: (a := client.get(where).json()["answer"])["state"] == "DONE" and a)
    assert view["unsupported_numbers"] == ["45"]


def test_waiting_for_the_own_answers_before_costs_no_time(ai: FakeAI) -> None:
    writer = Writer(OllamaClient(ai.url), limit_s=1.5)
    library = filled(TTEOK)

    def slowly(messages: list[dict[str, str]]) -> list[str]:
        time.sleep(0.8)
        return ["10분입니다 [1]."]

    ai.say = slowly
    question = "떡은 물에 몇 분 담가?"
    asked = [writer.ask(library.session, library.titles, question) for _ in range(3)]
    assert [finished(answer)["result"] for answer in asked] == ["ANSWERED"] * 3


def test_an_answer_that_is_finished_is_not_given_up(ai: FakeAI, client: TestClient) -> None:
    send(client, "anna", TTEOK)
    body = {"posts": listing(TTEOK), "question": "떡은 물에 몇 분 담가?"}
    got = client.post("/v1/anna/ask", json=body).json()["answer"]
    where = f"/v1/anna/answers/{got['id']}"
    until(lambda: client.get(where).json()["answer"]["state"] == "DONE")
    client.post("/v1/anna/ask", json={**body, "instead_of": got["id"]})
    assert client.get(where).status_code == 200


def test_a_model_that_fails_after_it_has_understood(ai: FakeAI, writer: Writer) -> None:
    ai.say = lambda messages: ["떡은 물에 몇 분 담가?"] if len(ai.asked) == 1 else []
    view = finished(go_on(writer, "그럼 물에는?"))
    quoted(view, "AI_FAILED")
    assert view["understood_as"] == "떡은 물에 몇 분 담가?"


def test_without_a_post_nobody_has_to_understand(ai: FakeAI, writer: Writer) -> None:
    view = finished(writer.ask(None, {}, "그럼 저거는?", before=TALK))
    assert (view["result"], ai.asked) == ("NOT_IN_POSTS", [])


def test_the_workspace_sends_the_talk_along(ai: FakeAI, client: TestClient) -> None:
    send(client, "anna", TTEOK)
    ai.say = meaning("떡은 물에 몇 분 담가?")
    before = [{"question": "떡볶이는 언제 만들어?", "answer": "일요일에 만듭니다."}]
    body = {"posts": listing(TTEOK), "question": "그럼 물에는?", "before": before}
    got = client.post("/v1/anna/ask", json=body).json()["answer"]
    where = f"/v1/anna/answers/{got['id']}"
    view = until(lambda: (a := client.get(where).json()["answer"])["state"] == "DONE" and a)
    assert view["understood_as"] == "떡은 물에 몇 분 담가?"
    assert "답: 일요일에 만듭니다." in ai.questions()[0]
