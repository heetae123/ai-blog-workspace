"""The 3D scenes as the workspace shows them (docs/planning/B01_WORKSPACE_LINK.md): the same as in
the lab (``test_screen.py``), but with words of their own and with an AI that reads the pieces and
writes the answer. What they are given here comes from the service itself, and it is held against
the contract of the workspace, which hands it on as it is."""

from __future__ import annotations

import json
import re
import threading
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator
from referencing import Registry

from aibw_rag.adapters.ollama import OllamaClient
from aibw_rag.workspace.answers import REFUSAL, Writer
from aibw_rag.workspace.library import Post
from aibw_rag.workspace.service import Shelves, create_app

from .conftest import Screen
from .test_workspace import ALL, LOCAL, FakeAI, listing, send, until

SCHEMAS = Path(__file__).resolve().parents[2] / "docs" / "contracts" / "schemas"
NODE_JS = Post("p-node", "1", "Node.js 20.5 설치", ((0, "압축을 풀고 경로를 적는다."),))
POSTS = (*ALL, NODE_JS)
QUESTION = "떡은 물에 몇 분 담가?"
WRITTEN = "떡은 찬물에 10분 담가 둡니다. [1]"
View = dict[str, Any]


@pytest.fixture
def ai() -> Iterator[FakeAI]:
    fake = FakeAI()
    yield fake
    fake.close()


@pytest.fixture
def client(ai: FakeAI) -> Iterator[TestClient]:
    writer = Writer(OllamaClient(ai.url, timeout_s=2), limit_s=5)
    with TestClient(create_app(writer, Shelves()), base_url=LOCAL) as one:
        send(one, "anna", *POSTS)
        yield one


def fits(name: str, view: Any) -> Any:
    """The view, if it is what the contract says."""
    schemas = [json.loads(path.read_text(encoding="utf-8")) for path in SCHEMAS.glob("Ask*.json")]
    registry: Any = Registry().with_contents((schema["$id"], schema) for schema in schemas)
    address = next(schema["$id"] for schema in schemas if schema["title"] == name)
    Draft202012Validator({"$ref": address}, registry=registry).validate(view)
    return view


def scene(client: TestClient, question: str | None = None, owner: str = "anna") -> View:
    body = {"posts": listing(*POSTS) if owner == "anna" else []}
    asked = body if question is None else {**body, "question": question}
    return fits("AskScene", client.post(f"/v1/{owner}/scene", json=asked).json()["scene"])


def follow(
    client: TestClient, question: str, *moments: tuple[str, Callable[[], Any]]
) -> list[View]:
    """The answer in each of these states and at its end. When it was looked at in one of them, the
    AI may go on."""
    body = {"posts": listing(*POSTS), "question": question}
    where = f"/v1/anna/answers/{client.post('/v1/anna/ask', json=body).json()['answer']['id']}"

    def in_state(state: str) -> View:
        look = lambda: client.get(where).json()["answer"]  # noqa: E731
        view: View = until(lambda: (view := look())["state"] == state and view)
        # Which conversation it belongs to is known to the workspace alone.
        fits("AskAnswer", {**view, "conversation_id": view["id"]})
        return view

    views = []
    for state, go_on in moments:
        views.append(in_state(state))
        go_on()
    return [*views, in_state("DONE")]


@pytest.fixture
def answers(ai: FakeAI, client: TestClient) -> list[View]:
    """While it is read, while it is written, and at the end."""
    read, write = threading.Event(), threading.Event()
    ai.say = lambda messages: [read, "떡은 찬물에 10분", write, " 담가 둡니다 [1]."]
    return follow(client, QUESTION, ("READING", read.set), ("WRITING", write.set))


@pytest.fixture
def by_other_words(ai: FakeAI, client: TestClient) -> list[View]:
    """The pieces of the first search do not have the answer, those of a second one do."""
    waits = threading.Event()

    def say(messages: list[dict[str, str]]) -> list[Any]:
        if "낱말만 쉼표로" in messages[0]["content"]:
            return [waits, "이상치, 점수"]
        found = "이상치 하나가" in messages[1]["content"]
        return ["나머지가 0 근처로 눌립니다 [1]."] if found else [REFUSAL]

    ai.say = say
    return follow(client, OTHER_WORDS, ("SEARCHING", waits.set))


OTHER_WORDS = "떡은 유독 튀는 값에 어떻게 돼?"


def best_of(view: View) -> list[int]:
    ranked = sorted(
        (p["rank"], i) for i, p in enumerate(view["pieces"]) if p["rank"] and p["score"]
    )
    return [i for _, i in ranked[:5]]


def in_line(letters: list[str]) -> str:
    """What stands on a sheet, without the places where its lines were broken."""
    return " ".join(letters)


# -- words -----------------------------------------------------------------------------------------

LAB = re.compile("실험실|준비하기|파일")


def test_the_workspace_does_not_speak_of_the_lab(screen: Screen, client: TestClient) -> None:
    """The same steps in the same order, and nothing about a program that is not there."""
    views = [
        *(("search", scene(client, question)) for question in (QUESTION, "우주선은?", None)),
        ("search", scene(client, owner="clara")),  # who has no post sees the examples
        *((job, client.get(f"/v1/scenes/{name}").json()) for job, name in OTHERS.items()),
    ]
    jobs = [{"job": job, "view": v, "picture": p} for job, v in views for p in (True, False)]
    here = screen(*({**job, "lab": False} for job in jobs))
    for job, one, other in zip(jobs, here, screen(*jobs), strict=True):
        told = [
            " ".join([text for step in done["steps"] for text in (step["title"], *step["lines"])])
            for done in (one, other)
        ]
        assert len(one["steps"]) == len(other["steps"])
        assert [bool(LAB.search(text)) for text in told] == [False, True], (job["job"], told[0])
        assert not any(LAB.search(text) for step in one["steps"] for text in step["panel"])
    # The title of a post is shown as it was written; in the lab it is the name of a file.
    names = [done["steps"][0]["panel"] for done in (here[0], screen(jobs[0])[0])]
    assert "Node.js 20.5 설치" in names[0] and "Node.js 20" in names[1]


OTHERS = {"learn": "learning", "settings": "settings"}


def test_the_other_views_are_what_the_contract_says(client: TestClient) -> None:
    ready = client.post("/v1/anna/ready", json={"posts": listing(*POSTS)}).json()["ready"]
    assert fits("AskReady", ready)["posts"] == len(POSTS)
    for name in OTHERS.values():
        fits("AskFixedScene", client.get(f"/v1/scenes/{name}").json())


# -- the picture -----------------------------------------------------------------------------------


def test_the_picture_of_an_ai_that_reads_and_writes(
    screen: Screen, client: TestClient, answers: list[View]
) -> None:
    view = scene(client, QUESTION)
    best = best_of(view)
    assert len(best) > 1 and answers[-1]["text"] == WRITTEN.replace(" [", "[")
    looks = screen({"job": "writing", "view": view, "answers": [None, *answers]})[0]
    unknown, reading, writing, done = looks
    everywhere = range(len(view["pieces"]))
    for look in looks:
        # The best pieces lie before the AI, under the numbers that stand in its answer.
        assert look["ai"] == "AI" and look["numbers"] == [
            f"{best.index(i) + 1}번" if i in best else None for i in everywhere
        ]
        assert not any(look["quote"])  # nothing is copied
    assert {**unknown, "light": None} == {**reading, "light": None}  # it flickers
    assert reading["letter"] == ["AI의 답", "AI가 읽고 있습니다…"]
    assert in_line(writing["letter"]) == "AI의 답 떡은 찬물에 10분"
    assert in_line(done["letter"]) == f"AI의 답 {WRITTEN}"
    for look in (reading, writing):
        assert look["bright"] == [i in best for i in everywhere] and not look["settled"]
    # At the end only the piece that the answer names stays bright, and the pages may be turned.
    assert done["bright"] == [i == best[0] for i in everywhere] and done["settled"]
    assert all(0 < look["light"] < writing["light"] for look in (unknown, reading, done))


def test_the_picture_when_other_words_led_to_the_answer(
    screen: Screen, client: TestClient, by_other_words: list[View]
) -> None:
    view = scene(client, OTHER_WORDS)
    searching, done = by_other_words
    assert done["result"] == "ANSWERED"
    looks = screen({"job": "writing", "view": view, "answers": [searching, done]})[0]
    assert looks[0]["letter"] == ["AI의 답", "다른 낱말로 한 번 더 찾고 있습니다…"]
    # Those pieces are not in the picture, so none of it may look like the source.
    assert not any(looks[1]["numbers"]) and not any(looks[1]["bright"])
    assert in_line(looks[1]["letter"]) == "AI의 답 나머지가 0 근처로 눌립니다. [1]"


def test_the_picture_when_no_post_has_the_answer(
    screen: Screen, ai: FakeAI, client: TestClient
) -> None:
    ai.say = lambda messages: ["공원"] if "낱말만" in messages[0]["content"] else [REFUSAL]
    (done,) = follow(client, "떡은 누가 샀어?")
    assert done["result"] == "NOT_IN_POSTS"
    view = scene(client, "떡은 누가 샀어?")
    ((look,),) = screen({"job": "writing", "view": view, "answers": [done]})
    assert look["letter"] == ["찾지 못했습니다", "글에서 답을 찾지 못했습니다."]


def test_without_the_ai_the_sentence_is_copied_as_in_the_lab(
    screen: Screen, ai: FakeAI, client: TestClient
) -> None:
    """Also when that turns out while the reader is watching."""
    ai.status = 500
    (done,) = follow(client, QUESTION)
    assert (done["result"], done["trouble"]) == ("QUOTED", "AI_FAILED")
    view = scene(client, QUESTION)
    ((_, look),) = screen({"job": "writing", "view": view, "answers": [None, done]})
    assert look["letter"] is None and look["ai"] is None and look["settled"]
    quoted = ["".join(letters for letters, _ in strokes) for strokes in look["quote"]]
    piece = view["quote"]["piece"]
    assert "".join(quoted[piece].split()) == "".join(view["answer"]["text"].split())
    assert [bool(text) for text in quoted] == [i == piece for i in range(len(quoted))]


# -- the page --------------------------------------------------------------------------------------

Visit = Callable[..., list[View]]


@pytest.fixture
def visit(screen: Screen, client: TestClient) -> Visit:
    questions = (None, QUESTION, OTHER_WORDS)
    served = {
        "/studio/simulate/search": {
            question or "": scene(client, question) for question in questions
        },
        "/studio/simulate/learning": client.get("/v1/scenes/learning").json(),
        "/studio/simulate/settings": client.get("/v1/scenes/settings").json(),
    }
    return lambda *acts: screen(
        {"job": "visit", "acts": acts, "answers": served, "workspace": True}
    )[0]


def test_the_answer_of_the_ai_grows_beside_the_picture(visit: Visit, answers: list[View]) -> None:
    reading, writing, done = answers
    opened, *_, first, second, third, held, earlier, back, _ = visit(
        *(["open", "search", QUESTION], ["tell", reading], ["step", 8]),
        *(["tell", writing], ["tell", done], ["press", "1번"]),
        *(["step", 7], ["step", 8], ["press", "답으로"]),
    )
    assert opened["links"] == [f"/ask/how/{name}" for name in ("search", "learn", "settings")]
    assert opened["note"] == "내 글로 보여 줍니다."
    assert first["panel"][:2] == ["AI의 답", "AI가 읽고 있습니다…"] and first["busy"]
    assert "이 조각에 적힌 것만 보고" in " ".join(first["lines"])
    assert second["panel"][:2] == ["AI의 답", "떡은 찬물에 10분"] and second["busy"]
    assert third["panel"][:2] == ["AI의 답", WRITTEN] and not third["busy"]
    assert "문장 끝의 번호는" in " ".join(third["lines"])
    # The piece it names can be read, and nothing else is offered as its source.
    sources = [name for name in third["buttons"] if re.match(r"\d번", name)]
    assert sources == ["1번: 떡볶이 만드는 법 · 첫 번째 조각"]
    assert third["pressed"] == [] and held["pressed"] == sources
    assert "AI의 답" not in earlier["panel"] and back["panel"] == third["panel"]


def test_the_last_button_leads_back_to_the_answer(visit: Visit, answers: list[View]) -> None:
    looks = visit(
        *(["tell", answers[-1]], ["open", "search", QUESTION], ["step", 8]),
        *(["wait", 1], ["press", "답으로"]),
    )
    assert [look["gone"] for look in looks] == [0, 0, 0, 0, 1]
    # Without a question there is no answer to go back to; the reader is asked for one.
    *_, look = visit(["open", "search"], ["step", 3])
    assert "질문 적기" in look["buttons"] and "답으로" not in look["buttons"]


def test_an_answer_from_other_pieces_is_told(visit: Visit, by_other_words: list[View]) -> None:
    searching, done = by_other_words
    *_, first, second = visit(
        ["tell", searching], ["open", "search", OTHER_WORDS], ["step", 8], ["tell", done]
    )
    assert "한 번 더 찾습니다" in " ".join(first["lines"])
    assert "그 조각은 그림에 없습니다" in " ".join(second["lines"])
    assert not [name for name in second["buttons"] if re.match(r"\d번", name)]


def test_the_quoted_sentence_is_shown_when_the_ai_fails(
    visit: Visit, ai: FakeAI, client: TestClient
) -> None:
    ai.status = 500
    (done,) = follow(client, QUESTION)
    *_, before, after = visit(["open", "search", QUESTION], ["step", 8], ["tell", done])
    assert before["panel"][0] == "AI의 답"
    assert after["panel"][:2] == ["찾은 답", done["text"]] and not after["busy"]
    assert "지금은 AI가 답을 쓰지 못해서" in " ".join(after["lines"])


def test_another_question_is_told_to_the_page_around_it(visit: Visit) -> None:
    *_, look = visit(["open", "search", QUESTION], ["ask", OTHER_WORDS])
    assert look["asked"] == [OTHER_WORDS] and look["count"] == "4 / 8"


def test_leaving_takes_everything_away(visit: Visit, answers: list[View]) -> None:
    """The workspace goes on to other pages: nothing may stay behind, whenever that happens."""
    nothing = {"nodes": 0, "listening": 0, "pictures": 0, "keys": 0}
    looks = visit(
        *(["tell", answers[0]], ["open", "search", QUESTION], ["step", 8], ["leave"]),
        *(["tell", answers[-1]], ["wait", 5], ["open", "search", QUESTION], ["step", 8]),
        *(["glance", "learn"], ["leave"], ["wait", 5]),
    )
    there, left, told, later = looks[2:6]
    assert there["left"]["listening"] == 1 and there["left"]["nodes"] == 1
    assert left["left"] == told["left"] == later["left"] == nothing
    again = looks[7]
    assert again["count"] == "8 / 8" and again["panel"][:2] == ["AI의 답", WRITTEN]
    assert again["left"] == there["left"]
    assert looks[-1]["left"] == nothing and looks[-1]["count"] is None
