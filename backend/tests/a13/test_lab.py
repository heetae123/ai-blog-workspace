"""The 2D lab (docs/planning/B02_RAG_LAB_2D.md 9): what is let through to the RAG service, and what
comes back. That its numbers are right is checked by rag/tests/test_workspace_lab.py."""

from __future__ import annotations

import copy
import logging
from typing import Any

import pytest

from tests.a03.helpers import Api
from tests.a13.fake_rag import FakeRag
from tests.a13.test_ask import ASK, write
from tests.helpers import assert_error_body, assert_matches

TRY, EXAM = f"{ASK}/lab/try", f"{ASK}/lab/exam"
START: dict[str, Any] = {
    "cut": {"where": "sentence", "longest": 400, "overlap": 1},
    "words": {"repeat": 1.2, "length": 0.75},
    "meaning": {"share": 0, "numbers": 24},
    "pick": {"candidates": 20, "variety": 0, "pieces": 5},
    "answer": {"freedom": 0, "reads": 8192},
}


def changed(part: str, name: str, value: Any) -> dict[str, Any]:
    recipe = copy.deepcopy(START)
    recipe[part][name] = value
    return recipe


def test_settings_are_tried_with_the_posts_of_the_caller(
    api: Api, other_api: Api, rag: FakeRag, user: Any
) -> None:
    mine = write(api, "떡볶이", "떡은 10분 담근다.")
    write(other_api, "비밀", "남의 글이다.")
    recipe = changed("meaning", "share", 40)
    body = {"question": " 떡은? ", "recipe": recipe, "meaning": True}
    view = assert_matches(api.post(TRY, body), "LabTry.json")
    assert [text["id"] for text in view["texts"]] == [mine["id"]]
    _, path, sent = rag.requests[-1]
    assert path == f"/v1/{user.pk}/lab/try"
    assert (sent["question"], sent["recipe"], sent["meaning"]) == ("떡은?", recipe, True)
    # Without a question the service has one of its own.
    assert_matches(api.post(TRY, {"recipe": START}), "LabTry.json")
    assert "question" not in rag.requests[-1][2] and rag.requests[-1][2]["meaning"] is False


def test_no_post_is_needed(api: Api) -> None:
    assert assert_matches(api.post(TRY, {"recipe": START}), "LabTry.json")["source"] == "example"


def test_settings_are_marked(api: Api, rag: FakeRag) -> None:
    write(api, "떡볶이", "떡은 10분 담근다.")
    recipes = [START, changed("cut", "longest", 150)]
    view = assert_matches(api.post(EXAM, {"recipes": recipes}), "LabExam.json")
    assert len(view["scores"]) == 2
    # No post has a part in it: none is sent.
    assert [(path, body) for _, path, body in rag.requests] == [
        ("/v1/lab/exam", {"recipes": recipes})
    ]


@pytest.mark.parametrize(
    ("part", "name", "value"),
    [
        ("cut", "where", "page"),
        ("cut", "longest", 99),
        ("cut", "longest", 1001),
        ("cut", "longest", "400"),
        ("cut", "overlap", 1.5),
        ("cut", "overlap", True),
        ("words", "repeat", 3.01),
        ("words", "repeat", "nan"),
        ("words", "repeat", 10**400),
        ("pick", "pieces", 10**400),
        ("words", "length", -0.01),
        ("words", "length", None),
        ("meaning", "share", 101),
        ("meaning", "numbers", 3),
        ("pick", "candidates", 51),
        ("pick", "candidates", 9),
        ("pick", "variety", 91),
        ("pick", "pieces", 0),
        ("answer", "freedom", 1.6),
        ("answer", "reads", 9000),
        ("answer", "model", "other"),
    ],
)
def test_other_values_are_refused(api: Api, rag: FakeRag, part: str, name: str, value: Any) -> None:
    recipe = changed(part, name, value)
    for path, body in ((TRY, {"recipe": recipe}), (EXAM, {"recipes": [recipe]})):
        assert_error_body(api.post(path, body), "VALIDATION_FAILED", 422)
    assert rag.requests == []


@pytest.mark.parametrize(
    ("path", "body"),
    [
        (TRY, {}),
        (TRY, {"recipe": {"cut": START["cut"]}}),
        (TRY, {"recipe": START, "question": "가" * 201}),
        (TRY, {"recipe": START, "posts": []}),
        (TRY, {"recipe": START, "meaning": "yes"}),
        (EXAM, {}),
        (EXAM, {"recipes": []}),
        (EXAM, {"recipes": [START] * 13}),
    ],
)
def test_other_requests_are_refused(
    api: Api, rag: FakeRag, path: str, body: dict[str, Any]
) -> None:
    assert_error_body(api.post(path, body), "VALIDATION_FAILED", 422)
    assert rag.requests == []


def test_a_login_and_the_csrf_token_are_needed(api: Api) -> None:
    for path, body in ((TRY, {"recipe": START}), (EXAM, {"recipes": [START]})):
        assert_error_body(Api().post(path, body), "AUTH_REQUIRED", 401)
        assert_error_body(api.post(path, body, csrf=False), "CSRF_FAILED", 403)


def test_without_the_service(api: Api, rag: FakeRag, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    rag.reply = (500, b'{"error": {"message": "zebra"}}')
    body = {"question": "zebra?", "recipe": START}
    assert_error_body(api.post(TRY, body), "A13_UNAVAILABLE", 503)
    assert_error_body(api.post(EXAM, {"recipes": [START]}), "A13_UNAVAILABLE", 503)
    said = [f"{r.getMessage()} {r.__dict__}" for r in caplog.records if "django.db" not in r.name]
    assert not any("zebra" in line for line in said)
