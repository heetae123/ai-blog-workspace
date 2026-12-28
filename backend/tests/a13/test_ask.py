"""A13: questions about the user's own posts (MODULE_CONTRACTS 22, docs/planning/B01)."""

from __future__ import annotations

import logging
import socket
import time
import uuid
from pathlib import Path
from typing import Any

import pytest

from apps.ask import client, service
from apps.posts import interfaces
from apps.posts.models import Post, PostReadCache, PostSnapshot
from shared.errors import AppError
from tests.a03.fake_drive import FakeDrive, sync_like_a05
from tests.a03.helpers import Api, body_of, create_post, doc_of, document, fetch, paragraph, save
from tests.a13.fake_rag import FakeRag
from tests.helpers import assert_error_body, assert_matches

POSTS = "/api/v1/posts"
ASK = "/api/v1/ask"


def write(api: Api, title: str, *texts: str) -> dict[str, Any]:
    post = create_post(api, title)
    if texts:
        save(api, post, doc_of(*texts))
    return post


def ask(api: Api, question: str, **more: Any) -> dict[str, Any]:
    body: dict[str, Any] = assert_matches(
        api.post(ASK, {"question": question, **more}), "AskAnswer.json", 202
    )
    return body


def held(rag: FakeRag, user: Any) -> dict[str, list[str]]:
    """What the RAG service has of a user: title -> texts."""
    return {
        post["title"]: [text for _, text in post["blocks"]]
        for post in rag.shelves[str(user.pk)].values()
    }


# -- L-01: every post, as it is now ----------------------------------------------------------------


def test_every_post_outside_the_trash_is_looked_in(api: Api, rag: FakeRag, user: Any) -> None:
    post = write(api, "떡볶이", "떡은 찬물에 10분 담가 둔다.")
    kept = write(api, "보관한 글", "어묵은 세 장이면 된다.")
    patched = api.patch(
        f"{POSTS}/{kept['id']}", {"archived": True, "base_revision": kept["revision"]}
    )
    assert patched.status_code == 200, patched.content
    write(api, "제목만 있는 새 글")
    gone = write(api, "버린 글", "떡은 버렸다.")
    api.delete(f"{POSTS}/{gone['id']}")

    answer = ask(api, "떡은 몇 분 담가?")
    assert (answer["result"], answer["text"]) == ("ANSWERED", "떡은 찬물에 10분 담가 둔다.[1]")
    assert [source["post_id"] for source in answer["sources"]] == [post["id"]]
    assert held(rag, user) == {
        "떡볶이": ["떡은 찬물에 10분 담가 둔다."],
        "보관한 글": ["어묵은 세 장이면 된다."],
        "제목만 있는 새 글": [],
    }
    assert "버렸다" not in str(rag.requests)
    # The latest post comes first: of equal ones the RAG shows that one before the others.
    listing = rag.requests[-1][2]["posts"]
    order = [p["id"] for p in body_of(api.get(POSTS, archived="false"))["items"]]
    assert [id for id, _ in listing if id != kept["id"]] == order


def test_an_edit_is_known_with_the_next_question(api: Api, rag: FakeRag, user: Any) -> None:
    write(api, "강아지", "콩이는 저녁에 산책한다.")
    post = write(api, "떡볶이", "떡은 10분 담근다.")
    ask(api, "떡은?")
    assert rag.paths() == ["ask", "posts", "ask"]
    ask(api, "떡은?")
    assert rag.paths()[3:] == ["ask"]  # nothing has changed, nothing is sent

    save(api, post, doc_of("떡은 20분 담근다."))
    assert ask(api, "떡은?")["text"] == "떡은 20분 담근다.[1]"
    assert rag.paths()[4:] == ["ask", "posts", "ask"]
    assert [p["title"] for p in rag.requests[5][2]["posts"]] == ["떡볶이"]  # only that one

    changed = {"title": "궁중 떡볶이", "base_revision": post["revision"]}
    assert api.patch(f"{POSTS}/{post['id']}", changed).status_code == 200
    ask(api, "떡은?")
    assert held(rag, user)["궁중 떡볶이"] == ["떡은 20분 담근다."] and "떡볶이" not in held(
        rag, user
    )


def test_the_trash_is_forgotten_and_remembered_again(api: Api, rag: FakeRag, user: Any) -> None:
    post = write(api, "떡볶이", "떡은 10분 담근다.")
    assert ask(api, "떡은?")["result"] == "ANSWERED"
    api.delete(f"{POSTS}/{post['id']}")
    answer = ask(api, "떡은?")
    assert (answer["result"], answer["sources"]) == ("NOT_IN_POSTS", [])
    assert held(rag, user) == {}
    api.post(f"{POSTS}/{post['id']}/restore")
    assert ask(api, "떡은?")["result"] == "ANSWERED"


def test_a_rag_service_that_forgot_everything_is_sent_it_again(api: Api, rag: FakeRag) -> None:
    write(api, "떡볶이", "떡은 10분 담근다.")
    ask(api, "떡은?")
    rag.shelves.clear()  # restarted, or half an hour without a question
    assert ask(api, "떡은?")["result"] == "ANSWERED"


def test_a_restored_backup_does_not_leave_the_old_text(api: Api, user: Any) -> None:
    """The same revision with another text: the time of the change belongs to the version."""
    post = write(api, "떡볶이", "떡은 10분 담근다.")
    before = interfaces.post_versions(user.pk)
    row = Post.objects.get(id=post["id"])
    row.updated_at = row.updated_at.replace(microsecond=(row.updated_at.microsecond + 1) % 10**6)
    row.save(update_fields=["updated_at"])
    after = interfaces.post_versions(user.pk)
    assert before[0][0] == after[0][0] and before[0][1] != after[0][1]


def test_many_posts_are_sent_in_parts(
    api: Api, rag: FakeRag, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(service, "POSTS_AT_ONCE", 3)
    for n in range(7):
        write(api, f"글 {n}", f"{n}번 글이다.")
    ask(api, "글이다")
    assert [len(body["posts"]) for _, path, body in rag.requests if path.endswith("/posts")] == [
        3,
        3,
        1,
    ]


def test_posts_that_change_while_they_are_sent(
    api: Api, rag: FakeRag, monkeypatch: pytest.MonkeyPatch
) -> None:
    post = write(api, "떡볶이", "떡은 0분 담근다.")
    times = 1
    call = client.call

    def saving(method: str, path: str, body: Any = None, **limits: Any) -> Any:
        nonlocal times
        reply = call(method, path, body, **limits)
        if path.endswith("/posts") and times > 0:
            times -= 1
            save(api, post, doc_of(f"떡은 {times + 1}분 담근다. {uuid.uuid4()}"))
        return reply

    monkeypatch.setattr(client, "call", saving)
    assert ask(api, "떡은?")["text"].startswith("떡은 1분")  # not the text of a moment ago
    times = 100  # somebody types without end
    save(api, post, doc_of("떡은 5분 담근다."))
    rag.requests.clear()
    assert_error_body(api.post(ASK, {"question": "떡은?"}), "A13_UNAVAILABLE", 503)
    assert rag.paths() == [*["ask", "posts"] * service.ROUNDS, "ask"]


# -- the text of a post ----------------------------------------------------------------------------


def text(value: str) -> dict[str, Any]:
    return {"type": "text", "text": value}


def cell(kind: str, value: str) -> dict[str, Any]:
    return {"type": kind, "attrs": {"align": None}, "content": [paragraph(value)]}


def test_a_post_is_sent_as_it_is_read(api: Api, rag: FakeRag, user: Any) -> None:
    heading = {"type": "heading", "attrs": {"level": 2}, "content": [text("재료")]}
    inner = {
        "type": "bulletList",
        "content": [{"type": "listItem", "content": [paragraph("고운 것")]}],
    }
    blocks: list[dict[str, Any]] = [
        heading,
        {
            "type": "bulletList",
            "content": [
                {"type": "listItem", "content": [paragraph("고춧가루"), inner]},
                {"type": "listItem", "content": [paragraph("설탕")]},
            ],
        },
        {
            "type": "orderedList",
            "attrs": {"start": 3},
            "content": [
                {"type": "listItem", "content": [paragraph("씻는다"), paragraph("두 번")]},
                {"type": "listItem", "content": [paragraph("끓인다")]},
            ],
        },
        {
            "type": "taskList",
            "content": [
                {"type": "taskItem", "attrs": {"checked": True}, "content": [paragraph("장보기")]},
                {"type": "taskItem", "attrs": {"checked": False}, "content": [paragraph("청소")]},
            ],
        },
        {
            "type": "table",
            "content": [
                {
                    "type": "tableRow",
                    "content": [cell("tableHeader", "재료"), cell("tableHeader", "양")],
                },
                {
                    "type": "tableRow",
                    "content": [cell("tableCell", "떡"), cell("tableCell", "두 줌")],
                },
            ],
        },
        {
            "type": "callout",
            "attrs": {"kind": "WARNING"},
            "content": [{**heading, "content": [text("조심")]}, paragraph("뜨겁다.")],
        },
        {
            "type": "codeBlock",
            "attrs": {"language": "python"},
            "content": [text("def boil():\n\n    return 7")],
        },
        {"type": "horizontalRule"},
        {
            "type": "paragraph",
            "content": [
                text("넓이는 "),
                {"type": "mathInline", "attrs": {"latex": "a^2"}},
                {"type": "hardBreak"},
                text("이다."),
            ],
        },
        {"type": "mathBlock", "attrs": {"latex": "E=mc^2"}},
        {"type": "mermaid", "attrs": {"code": "graph LR\n  떡 --> 그릇"}},
        {
            "type": "image",
            "attrs": {
                "asset_id": None,
                "src": "https://x.test/a.png",
                "alt": "완성",
                "title": None,
            },
        },
        {"type": "paragraph"},
    ]
    post = create_post(api, "떡볶이")
    save(api, post, document(*blocks))
    ask(api, "떡은?")
    assert rag.shelves[str(user.pk)][post["id"]]["blocks"] == [
        [2, "재료"],
        [0, "- 고춧가루\n  - 고운 것\n- 설탕"],
        [0, "3. 씻는다\n  두 번\n4. 끓인다"],
        [0, "☑ 장보기\n☐ 청소"],
        [0, "재료 | 양\n떡 | 두 줌"],
        [0, "조심"],
        [0, "뜨겁다."],
        [0, "def boil():\n\n    return 7"],
        [0, "넓이는 a^2\n이다."],
        [0, "E=mc^2"],
        [0, "graph LR\n  떡 --> 그릇"],
        [0, "완성"],
    ]


def test_a_post_whose_body_is_not_in_the_draft_any_more(api: Api, rag: FakeRag, user: Any) -> None:
    drive = FakeDrive()
    post = write(api, "떡볶이", "떡은 10분 담근다.")
    sync_like_a05(user.pk, uuid.UUID(post["id"]), drive)
    assert not PostSnapshot.objects.filter(post_id=post["id"]).exists()
    assert ask(api, "떡은?")["result"] == "ANSWERED"  # from the read cache

    # Only Drive has the body, and Drive is not asked: the text for the search is still there.
    PostReadCache.objects.all().delete()
    rag.shelves.clear()
    interfaces.register_original_store(_NoDrive())
    assert ask(api, "떡은?")["text"] == "떡은 10분 담근다.[1]"


def test_an_old_text_is_not_sent_as_the_new_one(api: Api, rag: FakeRag, user: Any) -> None:
    post = write(api, "떡볶이", "떡은 10분 담근다.")
    interfaces.pin_snapshot(user.pk, uuid.UUID(post["id"]), post["revision"])  # goes to Drive
    save(api, post, doc_of("떡은 20분 담근다."))
    both = PostSnapshot.objects.filter(post_id=post["id"])
    assert both.count() == 2
    both.filter(pinned=True).update(pinned=True)  # what was changed last is usually read last
    assert ask(api, "떡은?")["text"] == "떡은 20분 담근다.[1]"


def test_a_post_in_the_trash_is_not_read_either(api: Api, user: Any) -> None:
    """It went there after the list was made."""
    post = write(api, "떡볶이", "떡은 10분 담근다.")
    assert len(interfaces.read_post_texts(user.pk, [uuid.UUID(post["id"])])) == 1
    api.delete(f"{POSTS}/{post['id']}")
    assert interfaces.read_post_texts(user.pk, [uuid.UUID(post["id"])]) == []


class _NoDrive:
    def fetch_original(self, *args: Any) -> Any:
        raise AssertionError("Drive was asked")

    def check_original(self, *args: Any) -> Any:
        raise AssertionError("Drive was asked")


# -- L-02: only one's own --------------------------------------------------------------------------


def test_nobody_gets_at_the_posts_or_answers_of_others(
    api: Api, other_api: Api, rag: FakeRag, user: Any, other_user: Any
) -> None:
    mine = write(api, "내 글", "떡은 10분 담근다.")
    write(other_api, "남의 글", "떡은 99분 담근다.")
    answer = ask(api, "떡은?")
    assert [source["post_id"] for source in answer["sources"]] == [mine["id"]]
    assert set(held(rag, user)) == {"내 글"}
    assert ask(other_api, "떡은?")["text"] == "떡은 99분 담근다.[1]"
    assert set(held(rag, other_user)) == {"남의 글"}

    where = f"{ASK}/answers/{answer['id']}"
    assert assert_matches(api.get(where), "AskAnswer.json") == answer
    assert_error_body(other_api.get(where), "A13_ANSWER_GONE", 404)
    assert_error_body(api.get(f"{ASK}/answers/{uuid.uuid4()}"), "A13_ANSWER_GONE", 404)
    # Not even when it is asked for them by name.
    texts = interfaces.read_post_texts(other_user.pk, [uuid.UUID(mine["id"])])
    assert texts == []


def test_a_login_and_the_csrf_token_are_needed(api: Api) -> None:
    stranger = Api()
    for path in (ASK, f"{ASK}/ready", f"{ASK}/scene"):
        assert_error_body(stranger.post(path, {"question": "떡은?"}), "AUTH_REQUIRED", 401)
        assert_error_body(api.post(path, {}, csrf=False), "CSRF_FAILED", 403)
    talk = f"{ASK}/conversations/{uuid.uuid4()}"
    answer = f"{ASK}/answers/{uuid.uuid4()}"
    for path in (answer, f"{ASK}/scenes/learning", f"{ASK}/conversations", talk):
        assert_error_body(stranger.get(path), "AUTH_REQUIRED", 401)
    assert_error_body(stranger.delete(talk), "AUTH_REQUIRED", 401)
    assert_error_body(api.delete(talk, csrf=False), "CSRF_FAILED", 403)


# -- L-03: without the RAG service -----------------------------------------------------------------


def closed_port() -> str:
    with socket.socket() as one:
        one.bind(("127.0.0.1", 0))
        return f"http://127.0.0.1:{one.getsockname()[1]}"


def test_writing_goes_on_without_it(api: Api, settings: Any) -> None:
    settings.AIBW_RAG_URL = closed_port()
    post = write(api, "떡볶이", "떡은 10분 담근다.")
    body = assert_error_body(api.post(ASK, {"question": "떡은?"}), "A13_UNAVAILABLE", 503)
    assert body["retryable"] is True and "그대로" in body["message"]
    save(api, post, doc_of("떡은 20분 담근다."))
    assert fetch(api, post["id"])["revision"] == 2
    assert api.delete(f"{POSTS}/{post['id']}").status_code == 204


def test_after_one_failure_nobody_waits_for_the_next(
    api: Api, rag: FakeRag, settings: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    works = settings.AIBW_RAG_URL
    settings.AIBW_RAG_URL = closed_port()
    assert_error_body(api.post(f"{ASK}/ready"), "A13_UNAVAILABLE", 503)
    settings.AIBW_RAG_URL = works
    assert_error_body(api.post(f"{ASK}/ready"), "A13_UNAVAILABLE", 503)
    assert rag.requests == []  # it was not even tried
    monkeypatch.setattr(client, "PAUSE_SECONDS", 0.0)
    client.pause.begin()  # the pause is over
    assert assert_matches(api.post(f"{ASK}/ready"), "AskReady.json")["ai"] == "READY"


def test_the_name_is_not_looked_for_without_end(
    api: Api, settings: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    find = socket.getaddrinfo

    def slow(host: Any, *args: Any, **kwargs: Any) -> Any:
        if host != "rag.invalid":
            return find(host, *args, **kwargs)
        time.sleep(1.5)
        raise socket.gaierror(-2, "Name or service not known")

    monkeypatch.setattr(socket, "getaddrinfo", slow)
    monkeypatch.setattr(client, "CONNECT_SECONDS", 0.2)
    settings.AIBW_RAG_URL = "http://rag.invalid:8591"
    began = time.perf_counter()
    assert_error_body(api.post(f"{ASK}/ready"), "A13_UNAVAILABLE", 503)
    assert time.perf_counter() - began < 1.2
    assert client.pause.is_on


def test_it_can_be_switched_off(api: Api, rag: FakeRag, settings: Any) -> None:
    settings.AIBW_RAG_URL = ""
    assert_error_body(api.post(ASK, {"question": "떡은?"}), "A13_UNAVAILABLE", 503)
    assert rag.requests == []


@pytest.mark.parametrize(
    "reply",
    [
        (500, b"{}"),
        (404, b"{}"),
        (422, b"{}"),
        (302, b""),
        (200, b"no json"),
        (200, b"[]"),
        pytest.param((200, b'{"missing": "%s"}' % (b"x" * 9_000_000)), id="without an end"),
    ],
)
def test_a_reply_that_makes_no_sense(api: Api, rag: FakeRag, reply: tuple[int, bytes]) -> None:
    rag.reply = reply
    assert_error_body(api.post(ASK, {"question": "떡은?"}), "A13_UNAVAILABLE", 503)


def test_a_service_that_hangs_holds_nobody_up(
    api: Api, rag: FakeRag, monkeypatch: pytest.MonkeyPatch
) -> None:
    """It takes the call and never answers. Two workers that wait for it cannot save a post."""
    monkeypatch.setattr(client, "CONNECT_SECONDS", 0.3)
    monkeypatch.setattr(client, "LOOK_SECONDS", 0.3)
    write(api, "떡볶이", "떡은 10분 담근다.")
    rag.writes = True
    look = f"{ASK}/answers/{ask(api, '떡은?')['id']}"
    rag.hangs = True
    for first in (lambda: api.post(f"{ASK}/ready"), lambda: api.get(look)):
        client.pause.end()
        began = time.monotonic()
        assert_error_body(first(), "A13_UNAVAILABLE", 503)
        assert 0.2 < time.monotonic() - began < 1.5
        began = time.monotonic()  # and the next ones do not even try
        assert_error_body(api.post(ASK, {"question": "떡은?"}), "A13_UNAVAILABLE", 503)
        assert_error_body(api.get(f"{ASK}/scenes/learning"), "A13_UNAVAILABLE", 503)
        assert_error_body(api.get(look), "A13_UNAVAILABLE", 503)
        assert time.monotonic() - began < 0.2


def test_all_of_a_request_together_has_an_end(
    api: Api, rag: FakeRag, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every call by itself is quick enough. What was sent is kept, so the next request gets on;
    and it may come at once, because the service is not taken for one that hangs."""
    monkeypatch.setattr(client, "ANSWER_SECONDS", 0.8)
    monkeypatch.setattr(service, "POSTS_AT_ONCE", 1)
    for n in range(6):
        write(api, f"글 {n}", f"{n}번 글이다.")
    rag.sleep = 0.2
    began = time.monotonic()
    assert_error_body(api.post(ASK, {"question": "글이다"}), "A13_UNAVAILABLE", 503)
    assert time.monotonic() - began < 2
    assert 0 < len(rag.paths()) < 6
    tries = [api.post(ASK, {"question": "글이다"}).status_code for _ in range(4)]
    assert tries[-1] == 202


def test_nothing_is_begun_when_the_time_is_over(rag: FakeRag) -> None:
    with pytest.raises(AppError) as caught:
        client.call("GET", "/v1/scenes/learning", until=time.monotonic())
    assert caught.value.code == "A13_UNAVAILABLE"
    assert rag.requests == [] and not client.pause.is_on  # it is not the fault of the service


def test_a_worker_is_not_ended_while_it_waits() -> None:
    """gunicorn ends one after 30 seconds, and then the answer is a 500 (backend/Dockerfile)."""
    assert 2 * client.CONNECT_SECONDS + client.ANSWER_SECONDS < 30
    dockerfile = (Path(__file__).parents[2] / "Dockerfile").read_text(encoding="utf-8")
    start = dockerfile.strip().splitlines()[-1]
    assert start.startswith('CMD ["gunicorn"') and "--timeout" not in start


# -- the requests ----------------------------------------------------------------------------------


def test_getting_ready(api: Api, rag: FakeRag, user: Any) -> None:
    write(api, "떡볶이", "떡은 10분 담근다.")
    body = assert_matches(api.post(f"{ASK}/ready"), "AskReady.json")
    assert body == {"posts": 1, "ai": "READY", "model": "some-model"}
    assert held(rag, user) == {"떡볶이": ["떡은 10분 담근다."]}


def test_an_answer_that_nobody_waits_for_is_named(api: Api, rag: FakeRag) -> None:
    write(api, "떡볶이", "떡은 10분 담근다.")
    rag.writes = True
    old = ask(api, "떡은?")["id"]
    ask(api, "떡은 몇 분?", instead_of=old)
    assert rag.requests[-1][2]["instead_of"] == old
    assert_error_body(api.get(f"{ASK}/answers/{old}"), "A13_ANSWER_GONE", 404)


def test_the_scenes(api: Api, rag: FakeRag) -> None:
    write(api, "떡볶이", "떡은 10분 담근다.")
    scene = assert_matches(api.post(f"{ASK}/scene", {"question": " 떡은? "}), "AskScene.json")
    assert scene["query"] == "떡은?"
    assert assert_matches(api.post(f"{ASK}/scene"), "AskScene.json")["query"] == ""
    for name in ("learning", "settings"):
        body = assert_matches(api.get(f"{ASK}/scenes/{name}"), "AskFixedScene.json")
        assert body == {"scene": name}
    before = len(rag.requests)
    assert_error_body(api.get(f"{ASK}/scenes/other"), "NOT_FOUND", 404)
    assert len(rag.requests) == before


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({}, "question"),
        ({"question": " \n "}, "question"),
        ({"question": "가" * 201}, "question"),
        ({"question": "가\x00나"}, "question"),
        ({"question": "\ud83d"}, "question"),
        ({"question": ["떡은?"]}, "question"),
        ({"question": "떡은?", "instead_of": "../posts"}, "instead_of"),
        ({"question": "떡은?", "conversation_id": "1"}, "conversation_id"),
        ({"question": "떡은?", "before": []}, "before"),
        ({"question": "떡은?", "model": "other"}, "model"),
    ],
)
def test_a_wrong_question_is_refused(
    api: Api, rag: FakeRag, body: dict[str, Any], field: str
) -> None:
    error = assert_error_body(api.post(ASK, body), "VALIDATION_FAILED", 422)
    assert field in error["details"]["fields"]
    assert rag.requests == []


def test_a_question_may_be_long(api: Api) -> None:
    assert ask(api, f" {'가' * 200} ")["question"] == "가" * 200


# -- L-05: nothing of it goes to the log -----------------------------------------------------------


def test_no_question_or_text_goes_to_the_log(
    api: Api, rag: FakeRag, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Not even when something goes wrong with it. "zebra" is found in any way of writing bytes."""
    caplog.set_level(logging.DEBUG)
    write(api, "zebra 제목", "zebra 본문")
    talk = ask(api, "zebra 질문")["conversation_id"]
    ask(api, "zebra 그럼?", conversation_id=talk)
    assert api.get(f"{ASK}/conversations/{talk}").json()["title"] == "zebra 질문"
    api.post(ASK, {"question": "zebra" * 101})
    for reply in [(500, b'{"error": {"message": "zebra"}}'), (200, b"zebra"), (200, b'["zebra"]')]:
        rag.reply = reply
        assert api.post(ASK, {"question": "zebra 질문"}).status_code == 503
    monkeypatch.setattr(client, "ANSWER_SECONDS", 0.2)
    rag.sleep = 0.5
    assert api.post(ASK, {"question": "zebra 질문"}).status_code == 503
    said = [f"{r.getMessage()} {r.__dict__}" for r in caplog.records if r.name != "django.db"]
    for trouble in ("HTTP 500", "JSONDecodeError", "not an object", "TimeoutError"):
        assert any(f"rag service: {trouble}" in line for line in said), trouble
    lines = [line for line in said if "zebra" in line and "django.db.backends" not in line]
    assert lines == []
