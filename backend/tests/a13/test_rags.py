"""The RAGs that somebody makes in the lab: kept, approved, chosen, switched on and off, and what a
question is answered with (docs/planning/B02_RAG_LAB_2D.md 10, MODULE_CONTRACTS 22.12)."""

from __future__ import annotations

import json
import re
import threading
import uuid
from pathlib import Path
from typing import Any

import pytest
from django.db import connection
from django.db.migrations.executor import MigrationExecutor

from apps.ask import interfaces, rags
from apps.ask.models import AskSetting, RagProfile, Turn
from tests.a03.helpers import Api
from tests.a13.fake_rag import FakeRag
from tests.a13.test_ask import ASK, ask, write
from tests.a13.test_conversations import talk, talks
from tests.a13.test_lab import START, changed
from tests.helpers import assert_error_body, assert_matches

RAGS, SETTING = f"{ASK}/rags", f"{ASK}/setting"
TRIAL = f"{ASK}/lab/answer"
MIXED = changed("meaning", "share", 40)
MISSING = "00000000-0000-4000-8000-000000000000"


def state(api: Api) -> dict[str, Any]:
    body: dict[str, Any] = assert_matches(api.get(RAGS), "AskRags.json")
    return body


def make(api: Api, name: str, *, on: bool, recipe: dict[str, Any] = MIXED) -> str:
    """Returns the id of the new one."""
    body = {"name": name, "recipe": recipe, "turn_on": on}
    found = assert_matches(api.post(RAGS, body), "AskRags.json", 201)
    return str(next(one["id"] for one in found["items"] if one["name"] == name))


def choose(api: Api, chosen: str | None, *, on: bool = True) -> dict[str, Any]:
    body: dict[str, Any] = assert_matches(
        api.put(SETTING, {"with_posts": on, "chosen": chosen}), "AskRags.json"
    )
    return body


# -- TS-41: nothing changes for who does nothing ---------------------------------------------------


def test_at_first_the_basic_rag_answers_as_ever(api: Api, rag: FakeRag) -> None:
    assert state(api) == {
        "with_posts": True,
        "chosen": None,
        "items": [],
        "basic": START,
        "most": 10,
    }
    write(api, "떡볶이", "떡은 10분 담근다.")
    answer = ask(api, "떡은?")
    assert answer["rag"] == {"id": None, "name": "기본 RAG", "recipe": START}
    assert api.post(f"{ASK}/ready").status_code == 200
    for _, path, body in rag.requests:
        assert path.endswith("/posts") or set(body) <= {"posts", "question"}
    assert not AskSetting.objects.exists() and Turn.objects.get().rag is None


@pytest.mark.django_db(transaction=True)
def test_there_and_back_with_what_was_asked_before(user: Any) -> None:
    """A failed release puts the older version back, and the database stays as it is."""
    before = [("ask", "0001_conversations")]
    executor = MigrationExecutor(connection)
    latest = [one for one in executor.loader.graph.leaf_nodes() if one[0] == "ask"]
    old = executor.loader.project_state([*before, ("accounts", "0002_connections_oauth")]).apps

    def asked() -> uuid.UUID:
        """As the older version keeps it."""
        talk = old.get_model("ask", "Conversation").objects.create(owner_id=user.pk, title="떡은?")
        turn = old.get_model("ask", "Turn").objects.create(
            id=uuid.uuid4(), conversation_id=talk.id, question="떡은?", answer={"result": "QUOTED"}
        )
        return uuid.UUID(str(turn.id))

    executor.migrate(before)
    try:
        first = asked()
    finally:
        executor = MigrationExecutor(connection)
        executor.migrate(latest)
    second = asked()
    for id in (first, second):
        turn = Turn.objects.get(id=id)
        assert (turn.with_posts, turn.rag, turn.answer) == (True, None, {"result": "QUOTED"})


def test_an_answer_from_before_opens_as_ever(api: Api) -> None:
    write(api, "떡볶이", "떡은 10분 담근다.")
    first = ask(api, "떡은?")
    turn = Turn.objects.get()
    assert turn.answer is not None
    del turn.answer["looked_at"]  # nothing said so before
    turn.save()
    [kept] = talk(api, first["conversation_id"])["turns"]
    assert kept["answer"] == {**first, "looked_at": None}
    assert kept["rag"]["name"] == "기본 RAG"


def test_the_basic_settings_are_those_of_the_service() -> None:
    """What it does without a recipe is written there, and this is what the page shows."""
    lab = Path(__file__).resolve().parents[3] / "rag" / "aibw_rag" / "workspace" / "lab.py"
    fields = re.findall(
        r"^    (\w+): (?:Annotated|Literal)\[.*\] = (.+?)(?:  #.*)?$", lab.read_text("utf-8"), re.M
    )
    assert {name: json.loads(value) for name, value in fields} == {
        name: value for part in rags.BASIC.values() for name, value in part.items()
    }


# -- making and approving --------------------------------------------------------------------------


def test_one_that_is_only_kept_answers_nothing(api: Api, rag: FakeRag) -> None:
    body = {"name": "  뜻도   보는\u200b RAG ", "recipe": MIXED, "turn_on": False}
    found = assert_matches(api.post(RAGS, body), "AskRags.json", 201)
    [one] = found["items"]
    assert (one["name"], one["recipe"], one["approved_at"]) == ("뜻도 보는 RAG", MIXED, None)
    assert found["chosen"] is None
    # TS-43: it cannot be chosen before it is approved, whatever a page sends.
    assert_error_body(
        api.put(SETTING, {"with_posts": True, "chosen": one["id"]}), "A13_RAG_NOT_APPROVED", 409
    )
    ask(api, "떡은?")
    assert "recipe" not in rag.requests[-1][2]


def test_turning_it_on_approves_and_chooses_it(api: Api, rag: FakeRag) -> None:
    write(api, "떡볶이", "떡은 10분 담근다.")
    id = make(api, "뜻도 보는 RAG", on=True)
    now = state(api)
    assert now["with_posts"] and now["chosen"] == id and now["items"][0]["approved_at"]
    answer = ask(api, "떡은?")
    assert rag.requests[-1][2]["recipe"] == MIXED
    assert answer["rag"] == {"id": id, "name": "뜻도 보는 RAG", "recipe": MIXED}
    api.post(f"{ASK}/ready")
    assert rag.requests[-1][2]["recipe"] == MIXED  # so that its search is ready, too


def test_one_that_was_kept_is_turned_on_later(api: Api) -> None:
    id = make(api, "나중에", on=False)
    choose(api, None, on=False)
    now = assert_matches(api.patch(f"{RAGS}/{id}", {"turn_on": True}), "AskRags.json")
    assert (now["with_posts"], now["chosen"]) == (True, id)
    approved = now["items"][0]["approved_at"]
    again = assert_matches(api.patch(f"{RAGS}/{id}", {"turn_on": True}), "AskRags.json")
    assert again["items"][0]["approved_at"] == approved


def test_back_and_forth(api: Api, rag: FakeRag) -> None:
    first, second = make(api, "하나", on=True), make(api, "둘", on=True)
    assert state(api)["chosen"] == second
    assert [one["name"] for one in state(api)["items"]] == ["둘", "하나"]
    choose(api, first)
    assert ask(api, "떡은?")["rag"]["name"] == "하나"
    choose(api, None)
    assert ask(api, "떡은?")["rag"]["name"] == "기본 RAG"
    assert "recipe" not in rag.requests[-1][2]


def test_all_or_nothing(api: Api, monkeypatch: pytest.MonkeyPatch) -> None:
    def fails(one: RagProfile) -> None:
        raise RuntimeError("in the middle")

    monkeypatch.setattr(rags, "_turn_on", fails)
    reply = api.post(RAGS, {"name": "반쪽", "recipe": MIXED, "turn_on": True})
    assert_error_body(reply, "INTERNAL_ERROR", 500)
    assert not RagProfile.objects.exists()


# -- TS-44: what is refused ------------------------------------------------------------------------


@pytest.mark.parametrize(
    "name",
    [
        "",
        "   ",
        "\u200b",
        "\u3164",  # a letter without a shape
        "가" * 31,
        "기본 RAG",
        "기본rag",
        " 기본  RAG ",
        "기본 ＲＡＧ",  # wide letters
        "기본 RAG\ufe0f",
        "\u1100\u200d\u1175\u1107\u1169\u11ab RAG",  # the same two syllables, in parts
        "있는 이름",
        "있는\u3164 이름",
        "\ud800",
    ],
)
def test_names_that_cannot_be_used(api: Api, name: str) -> None:
    other = make(api, "다른 이름", on=False)
    make(api, "있는 이름", on=False)
    body = {"name": name, "recipe": MIXED, "turn_on": True}
    error = assert_error_body(api.post(RAGS, body), "VALIDATION_FAILED", 422)
    assert error["details"]["fields"]["name"]
    assert_error_body(api.patch(f"{RAGS}/{other}", {"name": name}), "VALIDATION_FAILED", 422)
    now = state(api)
    assert (len(now["items"]), now["chosen"]) == (2, None)


@pytest.mark.parametrize(
    "body",
    [
        {"name": "가", "recipe": changed("pick", "pieces", 9), "turn_on": True},
        {"name": "가", "recipe": {"cut": START["cut"]}, "turn_on": True},
        {"name": "가", "recipe": MIXED},
        {"name": "가", "recipe": MIXED, "turn_on": "no"},
        {"name": "가", "recipe": MIXED, "turn_on": 1},
        {"name": "가", "recipe": MIXED, "turn_on": True, "approved_at": "2026-01-01T00:00:00Z"},
        {"name": "가", "recipe": MIXED, "turn_on": True, "owner": MISSING},
    ],
)
def test_other_settings_are_refused(api: Api, body: dict[str, Any]) -> None:
    assert_error_body(api.post(RAGS, body), "VALIDATION_FAILED", 422)
    assert state(api)["items"] == []


def test_the_settings_of_a_rag_never_change(api: Api) -> None:
    id = make(api, "하나", on=True)
    for body in ({"recipe": START}, {}, {"turn_on": False}, {"approved_at": None}):
        assert_error_body(api.patch(f"{RAGS}/{id}", body), "VALIDATION_FAILED", 422)
    assert state(api)["items"][0]["recipe"] == MIXED


def test_a_question_cannot_say_which_rag(api: Api, rag: FakeRag) -> None:
    id = make(api, "승인 전", on=False)
    for more in ({"recipe": MIXED}, {"rag": id}, {"with_posts": False}):
        assert_error_body(api.post(ASK, {"question": "떡?", **more}), "VALIDATION_FAILED", 422)
    assert rag.requests == []


def test_there_is_a_limit(api: Api) -> None:
    for n in range(10):
        make(api, f"{n}번", on=False)
    error = assert_error_body(
        api.post(RAGS, {"name": "하나 더", "recipe": MIXED, "turn_on": True}), "A13_RAG_LIMIT", 409
    )
    assert error["details"] == {"limit": 10}
    now = state(api)
    assert (len(now["items"]), now["chosen"]) == (10, None)
    assert api.delete(f"{RAGS}/{now['items'][0]['id']}").status_code == 204
    make(api, "하나 더", on=True)


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize(
    ("before", "names", "code", "after"),
    [
        (0, ["하나", "하나"], "VALIDATION_FAILED", 1),
        (9, ["하나", "둘"], "A13_RAG_LIMIT", 10),
    ],
)
def test_two_requests_at_once_make_one(
    user: Any, before: int, names: list[str], code: str, after: int
) -> None:
    for n in range(before):
        rags.add(user.pk, f"{n}번", MIXED, False)
    met = threading.Barrier(2)
    errors: list[str] = []

    def add(name: str) -> None:
        try:
            met.wait(5)
            rags.add(user.pk, name, MIXED, True)
        except Exception as exc:
            errors.append(getattr(exc, "code", type(exc).__name__))
        finally:
            connection.close()

    threads = [threading.Thread(target=add, args=[name]) for name in names]
    for one in threads:
        one.start()
    for one in threads:
        one.join(20)
    assert errors == [code]
    assert RagProfile.objects.count() == after


# -- TS-43: those of somebody else -----------------------------------------------------------------


def test_the_rag_of_somebody_else_does_not_exist(api: Api, other_api: Api) -> None:
    theirs = make(other_api, "남의 RAG", on=True)
    for id in (theirs, MISSING):
        for reply in (
            api.patch(f"{RAGS}/{id}", {"name": "내 것"}),
            api.patch(f"{RAGS}/{id}", {"turn_on": True}),
            api.delete(f"{RAGS}/{id}"),
            api.put(SETTING, {"with_posts": True, "chosen": id}),
        ):
            assert_error_body(reply, "NOT_FOUND", 404)
    assert state(api)["items"] == [] and state(api)["chosen"] is None
    assert not AskSetting.objects.filter(chosen=None).exists()
    now = state(other_api)
    assert now["chosen"] == theirs and now["items"][0]["name"] == "남의 RAG"
    # The same name is free for somebody else, and what one chooses is nothing to the other.
    make(api, "남의 RAG", on=True)
    choose(api, None, on=False)
    assert state(other_api)["with_posts"] is True
    assert ask(other_api, "떡은?")["rag"]["id"] == theirs


def test_a_login_and_the_csrf_token_are_needed(api: Api) -> None:
    assert_error_body(Api().get(RAGS), "AUTH_REQUIRED", 401)
    id = make(api, "하나", on=False)
    kept = {"name": "가", "recipe": MIXED, "turn_on": False}
    setting = {"with_posts": False, "chosen": None}
    trial = {"question": "떡?", "recipe": MIXED}
    for method, path, body in (
        ("post", RAGS, kept),
        ("patch", f"{RAGS}/{id}", {"turn_on": True}),
        ("delete", f"{RAGS}/{id}", None),
        ("put", SETTING, setting),
        ("post", TRIAL, trial),
    ):
        assert_error_body(Api().send(method, path, body), "AUTH_REQUIRED", 401)
        assert_error_body(api.send(method, path, body, csrf=False), "CSRF_FAILED", 403)
    assert state(api)["with_posts"] is True and len(state(api)["items"]) == 1


# -- TS-45: renamed or deleted afterwards ----------------------------------------------------------


def test_an_answer_says_what_it_was_written_with(api: Api) -> None:
    write(api, "떡볶이", "떡은 10분 담근다.")
    id = make(api, "옛 이름", on=True)
    first = ask(api, "떡은?")
    assert api.patch(f"{RAGS}/{id}", {"name": "새 이름"}).status_code == 200
    second = ask(api, "떡은?", conversation_id=first["conversation_id"])
    assert api.delete(f"{RAGS}/{id}").status_code == 204
    now = state(api)
    assert (now["with_posts"], now["chosen"], now["items"]) == (True, None, [])
    third = ask(api, "떡은?", conversation_id=first["conversation_id"])
    assert third["rag"]["id"] is None
    turns = talk(api, first["conversation_id"])["turns"]
    assert [turn["rag"]["name"] for turn in turns] == ["옛 이름", "새 이름", "기본 RAG"]
    assert [turn["answer"]["rag"]["name"] for turn in turns] == ["옛 이름", "새 이름", "기본 RAG"]
    assert turns[0]["rag"]["recipe"] == MIXED and second["rag"]["id"] == id


def test_a_change_while_the_answer_is_written(api: Api, rag: FakeRag) -> None:
    write(api, "떡볶이", "떡은 10분 담근다.")
    id = make(api, "하나", on=True)
    rag.writes = True
    answer = ask(api, "떡은?")
    choose(api, None, on=False)
    assert api.delete(f"{RAGS}/{id}").status_code == 204
    rag.finish()
    done = assert_matches(api.get(f"{ASK}/answers/{answer['id']}"), "AskAnswer.json")
    assert (done["state"], done["rag"]["name"]) == ("DONE", "하나")
    assert talk(api, answer["conversation_id"])["turns"][0]["answer"] == done


# -- TS-46: without the posts ----------------------------------------------------------------------


def test_switched_off_no_post_leaves_the_backend(api: Api, rag: FakeRag, user: Any) -> None:
    write(api, "떡볶이", "떡은 10분 담근다.")
    id = make(api, "하나", on=True)
    now = choose(api, id, on=False)
    assert (now["with_posts"], now["chosen"]) == (False, id)  # to be there when it is on again
    # The page asks for this as soon as it is opened.
    ready = assert_matches(api.post(f"{ASK}/ready"), "AskReady.json")
    assert ready == {"posts": 1, "ai": "WAKING", "model": "some-model"}
    answer = ask(api, "떡은?")
    assert (answer["result"], answer["rag"], answer["sources"]) == ("WITHOUT_POSTS", None, [])
    assert [(path, body) for _, path, body in rag.requests] == [
        ("/v1/wake", {}),
        (f"/v1/{user.pk}/chat", {"question": "떡은?"}),
    ]
    choose(api, id)
    again = ask(api, "떡은?", conversation_id=answer["conversation_id"])
    assert (again["result"], again["rag"]["name"]) == ("ANSWERED", "하나")
    turns = talk(api, answer["conversation_id"])["turns"]
    assert [turn["rag"] and turn["rag"]["name"] for turn in turns] == [None, "하나"]


def test_what_was_said_from_a_post_is_not_told(api: Api, rag: FakeRag) -> None:
    write(api, "떡볶이", "떡은 10분 담근다.")
    id = ask(api, "떡은?")["conversation_id"]
    rag.meant = "떡은 10분보다 길게?"
    ask(api, "더 길게?", conversation_id=id)
    choose(api, None, on=False)
    ask(api, "하늘은 왜 파래?", conversation_id=id)
    ask(api, "그럼 밤에는?", conversation_id=id)
    _, path, body = rag.requests[-1]
    assert path.endswith("/chat") and body["before"] == [
        {"question": "떡은?", "answer": None},
        {"question": "더 길게?", "answer": None},  # as it was typed, not as it was understood
        {"question": "하늘은 왜 파래?", "answer": "원래 아는 답입니다."},
    ]
    assert "10분" not in str(body)
    # The other way round it may be told: these words are from no post.
    choose(api, None)
    ask(api, "정리해 줘", conversation_id=id)
    assert rag.requests[-1][2]["before"][-1]["answer"] == "원래 아는 답입니다."


def test_a_post_that_is_deleted_for_good_takes_nothing_of_it(
    api: Api, rag: FakeRag, user: Any
) -> None:
    post = write(api, "떡볶이", "떡은 10분 담근다.")
    first = ask(api, "떡은?")
    choose(api, None, on=False)
    kept = ask(api, "하늘은?", conversation_id=first["conversation_id"])
    rag.writes = True
    late = ask(api, "바다는?", conversation_id=first["conversation_id"])
    assert interfaces.forget_post(user.pk, uuid.UUID(post["id"])) == 1
    rag.finish()
    done = assert_matches(api.get(f"{ASK}/answers/{late['id']}"), "AskAnswer.json")
    turns = talk(api, first["conversation_id"])["turns"]
    assert [turn["forgotten"] for turn in turns] == [True, False, False]
    assert [turn["answer"] for turn in turns] == [None, kept, done]


def test_when_the_service_is_away(api: Api, rag: FakeRag) -> None:
    choose(api, None, on=False)
    id = make(api, "하나", on=False)
    rag.reply = (500, b"{}")
    assert_error_body(api.post(ASK, {"question": "하늘은?"}), "A13_UNAVAILABLE", 503)
    assert talks(api)["items"] == []
    # What is kept and set needs no RAG service.
    assert_matches(api.patch(f"{RAGS}/{id}", {"turn_on": True}), "AskRags.json")
    assert choose(api, None)["with_posts"] is True


def test_too_many_pieces_are_said_to_be_so(api: Api, rag: FakeRag) -> None:
    """The service would run out of memory. Another RAG can be chosen, so that is what is said."""
    write(api, "떡볶이", "떡은 10분 담근다.")
    make(api, "아주 잘게", on=True)
    rag.too_many = True
    for path, body in (
        (ASK, {"question": "떡은?"}),
        (f"{ASK}/ready", None),
        (TRIAL, {"question": "떡은?", "recipe": MIXED}),
    ):
        assert_error_body(api.post(path, body), "A13_RAG_TOO_FINE", 409)
    assert talks(api)["items"] == []
    rag.too_many = False
    choose(api, None)
    assert ask(api, "떡은?")["result"] == "ANSWERED"


# -- TS-48: answers that are only compared ---------------------------------------------------------


def test_a_trial_is_kept_nowhere(api: Api, other_api: Api, rag: FakeRag) -> None:
    write(api, "떡볶이", "떡은 10분 담근다.")
    body = {"question": " 떡은? ", "recipe": MIXED}
    trial = assert_matches(api.post(TRIAL, body), "LabAnswer.json", 202)
    assert (trial["question"], trial["source"]) == ("떡은?", "mine")
    assert rag.requests[-1][2]["recipe"] == MIXED
    where = f"{ASK}/lab/answers/{trial['id']}"
    assert assert_matches(api.get(where), "LabAnswer.json") == trial
    assert_error_body(other_api.get(where), "A13_ANSWER_GONE", 404)
    assert_error_body(Api().get(where), "AUTH_REQUIRED", 401)
    assert_error_body(api.get(f"{ASK}/answers/{trial['id']}"), "A13_ANSWER_GONE", 404)
    assert talks(api)["items"] == [] and not Turn.objects.exists()


@pytest.mark.parametrize(
    "body",
    [
        {"recipe": MIXED},
        {"question": " ", "recipe": MIXED},
        {"question": "떡?"},
        {"question": "떡?", "recipe": changed("answer", "reads", 1)},
        {"question": "떡?", "recipe": MIXED, "conversation_id": MISSING},
    ],
)
def test_other_trials_are_refused(api: Api, rag: FakeRag, body: dict[str, Any]) -> None:
    assert_error_body(api.post(TRIAL, body), "VALIDATION_FAILED", 422)
    assert rag.requests == []
