"""A13: the conversations that are kept (MODULE_CONTRACTS 22.10)."""

from __future__ import annotations

import threading
import time
import uuid
from datetime import timedelta
from typing import Any

import pytest
from django.db import connection, transaction

from apps.ask import conversations, interfaces, rags
from apps.ask.models import Conversation, Turn
from tests.a03.helpers import Api, doc_of, save
from tests.a13.fake_rag import FakeRag
from tests.a13.test_ask import ASK, POSTS, ask, closed_port, write
from tests.helpers import assert_error_body, assert_matches

TALKS = f"{ASK}/conversations"


def talk(api: Api, id: str, **params: Any) -> dict[str, Any]:
    body: dict[str, Any] = assert_matches(
        api.get(f"{TALKS}/{id}", **params), "AskConversationDetail.json"
    )
    return body


def talks(api: Api, **params: Any) -> dict[str, Any]:
    body: dict[str, Any] = assert_matches(api.get(TALKS, **params), "AskConversationPage.json")
    return body


def questions(body: dict[str, Any]) -> list[str]:
    return [turn["question"] for turn in body["turns"]]


# -- L-09: it goes on ------------------------------------------------------------------------------


def test_the_first_question_begins_one_and_the_next_goes_on(api: Api, rag: FakeRag) -> None:
    write(api, "떡볶이", "떡은 찬물에 10분 담근다.")
    first = ask(api, "떡은 몇 분?")
    assert "before" not in rag.requests[-1][2]
    rag.meant = "떡은 어디에 담가?"
    second = ask(api, "그럼 어디에?", conversation_id=first["conversation_id"])
    assert second["conversation_id"] == first["conversation_id"]
    assert second["understood_as"] == "떡은 어디에 담가?"
    # The numbers of the sources are of no use to the AI.
    said = [{"question": "떡은 몇 분?", "answer": "떡은 찬물에 10분 담근다."}]
    assert rag.requests[-1][2]["before"] == said

    ask(api, "그리고?", conversation_id=first["conversation_id"])
    # What was meant, not what was typed; and "nothing found" is an empty answer.
    assert rag.requests[-1][2]["before"] == [
        *said,
        {"question": "떡은 어디에 담가?", "typed": "그럼 어디에?", "answer": ""},
    ]
    body = talk(api, first["conversation_id"])
    assert body["title"] == "떡은 몇 분?" and not body["has_earlier"]
    assert questions(body) == ["떡은 몇 분?", "그럼 어디에?", "그리고?"]
    assert [turn["answer"] for turn in body["turns"]][:2] == [first, second]


def test_the_ai_is_told_the_last_three_only(api: Api, rag: FakeRag) -> None:
    id = ask(api, "질문 0")["conversation_id"]
    for n in range(1, 5):
        ask(api, f"질문 {n}", conversation_id=id)
    before = rag.requests[-1][2]["before"]
    assert [said["question"] for said in before] == ["질문 1", "질문 2", "질문 3"]


def test_brackets_of_a_post_are_no_numbers_of_sources(api: Api, rag: FakeRag) -> None:
    write(api, "코드", "값은 items\\[0]이다. " + "가" * 1500)
    id = ask(api, "값은?")["conversation_id"]
    ask(api, "그럼?", conversation_id=id)
    answer = rag.requests[-1][2]["before"][0]["answer"]
    assert answer.startswith("값은 items[0]이다.") and len(answer) == 1000


def test_a_conversation_of_somebody_else_does_not_exist(
    api: Api, other_api: Api, rag: FakeRag
) -> None:
    write(api, "떡볶이", "떡은 10분 담근다.")
    first = ask(api, "떡은?")
    id = first["conversation_id"]
    sent = len(rag.requests)
    for there in (id, str(uuid.uuid4())):
        body = {"question": "그럼?", "conversation_id": there}
        assert_error_body(other_api.post(ASK, body), "NOT_FOUND", 404)
        assert_error_body(other_api.get(f"{TALKS}/{there}"), "NOT_FOUND", 404)
        assert_error_body(other_api.delete(f"{TALKS}/{there}"), "NOT_FOUND", 404)
    assert len(rag.requests) == sent and talks(other_api)["items"] == []
    # Nor can an answer of somebody else be given up or replaced, or one of another conversation.
    ask(other_api, "떡은?", instead_of=first["id"])
    ask(api, "떡은?", instead_of=first["id"])
    assert [turn["id"] for turn in talk(api, id)["turns"]] == [first["id"]]


# -- L-10: it stays --------------------------------------------------------------------------------


def test_an_answer_stays_when_the_service_has_forgotten_it(
    api: Api, rag: FakeRag, settings: Any
) -> None:
    write(api, "떡볶이", "떡은 10분 담근다.")
    rag.writes = True
    begun = ask(api, "떡은?")
    where = f"{ASK}/answers/{begun['id']}"
    assert (begun["state"], begun["result"]) == ("READING", None)
    assert assert_matches(api.get(where), "AskAnswer.json") == begun
    (turn,) = talk(api, begun["conversation_id"])["turns"]
    assert (turn["id"], turn["answer"], turn["forgotten"]) == (begun["id"], None, False)

    rag.finish()
    done = assert_matches(api.get(where), "AskAnswer.json")
    assert (done["state"], done["text"]) == ("DONE", "떡은 10분 담근다.[1]")
    rag.answers.clear()
    settings.AIBW_RAG_URL = closed_port()
    assert assert_matches(api.get(where), "AskAnswer.json") == done
    assert talk(api, begun["conversation_id"])["turns"][0]["answer"] == done
    assert len(talks(api)["items"]) == 1


def test_an_answer_that_was_never_finished(api: Api, rag: FakeRag) -> None:
    write(api, "떡볶이", "떡은 10분 담근다.")
    rag.writes = True
    lost = ask(api, "떡은?")
    id = lost["conversation_id"]
    rag.answers.clear()  # restarted
    assert_error_body(api.get(f"{ASK}/answers/{lost['id']}"), "A13_ANSWER_GONE", 404)
    rag.writes = False
    other = ask(api, "떡은 어디에?", conversation_id=id, instead_of=lost["id"])
    # What was asked is known all the same.
    assert rag.requests[-1][2]["before"] == [{"question": "떡은?", "answer": None}]
    assert questions(talk(api, id)) == ["떡은?", "떡은 어디에?"]  # another question: both stay
    again = ask(api, "떡은?", conversation_id=id, instead_of=lost["id"])
    assert [turn["id"] for turn in talk(api, id)["turns"]] == [again["id"], other["id"]]


def test_the_same_question_again_is_not_told_its_old_answer(api: Api, rag: FakeRag) -> None:
    write(api, "떡볶이", "떡은 10분 담근다.")
    first = ask(api, "떡은?")
    id = first["conversation_id"]
    ask(api, "떡은?", conversation_id=id, instead_of=first["id"])
    assert rag.requests[-1][2]["before"] == []
    assert len(talk(api, id)["turns"]) == 1


def test_an_older_question_again_is_told_what_was_said_before_it(api: Api, rag: FakeRag) -> None:
    write(api, "도서관", "도서관은 8시에 닫는다.")
    id = ask(api, "도서관은?")["conversation_id"]
    old = ask(api, "그럼 주말에는?", conversation_id=id)
    for n in range(3):
        ask(api, f"콩이 {n}", conversation_id=id)
    # Also when it is asked a third time.
    for _ in range(2):
        new = ask(api, "그럼 주말에는?", conversation_id=id, instead_of=old["id"])
        said = [{"question": "도서관은?", "answer": "도서관은 8시에 닫는다."}]
        assert rag.requests[-1][2]["before"] == said
        turns = talk(api, id)["turns"]
        assert [turn["question"] for turn in turns][:2] == ["도서관은?", "그럼 주말에는?"]
        assert (len(turns), turns[1]["id"]) == (5, new["id"])
        old = new


def test_nothing_is_kept_of_a_question_that_was_not_taken(api: Api, settings: Any) -> None:
    settings.AIBW_RAG_URL = closed_port()
    assert_error_body(api.post(ASK, {"question": "떡은?"}), "A13_UNAVAILABLE", 503)
    assert talks(api) == {"items": [], "next_cursor": None}


def test_the_list_in_parts(api: Api, rag: FakeRag) -> None:
    ids = [ask(api, f"질문 {n}")["conversation_id"] for n in range(5)]
    ask(api, "하나 더", conversation_id=ids[1])
    order = [ids[1], ids[4], ids[3], ids[2], ids[0]]
    # Two of the same moment do not get lost between two parts.
    same = Conversation.objects.get(id=ids[3]).updated_at
    Conversation.objects.filter(id=ids[2]).update(updated_at=same)
    order[2:4] = sorted(order[2:4], reverse=True)

    seen, cursor = [], None
    for expected in (2, 2, 1):
        page = talks(api, limit=2, **({"cursor": cursor} if cursor else {}))
        assert len(page["items"]) == expected
        seen += [item["id"] for item in page["items"]]
        cursor = page["next_cursor"]
    assert seen == order and cursor is None
    assert talks(api)["items"][0]["title"] == "질문 1"


@pytest.mark.parametrize(
    "params",
    [{"limit": 0}, {"limit": 101}, {"cursor": "가"}, {"cursor": "W10"}, {"cursor": "MQ"}, {"x": 1}],
)
def test_a_wrong_part_of_the_list(api: Api, params: dict[str, Any]) -> None:
    assert_error_body(api.get(TALKS, **params), "VALIDATION_FAILED", 422)


def test_a_long_conversation_in_parts(api: Api, rag: FakeRag) -> None:
    id = ask(api, "질문 0")["conversation_id"]
    start = Turn.objects.get(conversation_id=id).asked_at
    Turn.objects.bulk_create(
        Turn(
            id=uuid.uuid4(),
            conversation_id=id,
            question=f"질문 {n}",
            asked_at=start + timedelta(seconds=n),
        )
        for n in range(1, 40)
    )
    last = talk(api, id)
    assert questions(last) == [f"질문 {n}" for n in range(10, 40)] and last["has_earlier"]
    first = talk(api, id, before=last["turns"][0]["id"])
    assert questions(first) == [f"질문 {n}" for n in range(10)] and not first["has_earlier"]
    assert_error_body(api.get(f"{TALKS}/{id}", before=str(uuid.uuid4())), "NOT_FOUND", 404)


def test_it_can_be_deleted(api: Api, rag: FakeRag) -> None:
    post = write(api, "떡볶이", "떡은 10분 담근다.")
    first = ask(api, "떡은?")
    where = f"{TALKS}/{first['conversation_id']}"
    assert api.delete(where).status_code == 204
    assert not Turn.objects.exists() and talks(api)["items"] == []
    assert_error_body(api.get(where), "NOT_FOUND", 404)
    assert_error_body(api.delete(where), "NOT_FOUND", 404)
    assert_error_body(api.get(f"{ASK}/answers/{first['id']}"), "A13_ANSWER_GONE", 404)
    assert api.get(f"{POSTS}/{post['id']}").status_code == 200


def test_one_that_is_deleted_while_something_is_asked(
    api: Api, rag: FakeRag, monkeypatch: pytest.MonkeyPatch
) -> None:
    id = ask(api, "떡은?")["conversation_id"]
    add = conversations.add

    def late(*args: Any) -> Any:
        Conversation.objects.all().delete()
        return add(*args)

    monkeypatch.setattr(conversations, "add", late)
    body = {"question": "그럼?", "conversation_id": id}
    assert_error_body(api.post(ASK, body), "NOT_FOUND", 404)
    assert not Turn.objects.exists()


@pytest.mark.django_db(transaction=True)
def test_one_that_is_deleted_at_the_moment_something_is_added(
    api: Api, rag: FakeRag, user: Any
) -> None:
    first = ask(api, "떡은?")
    conversation = Conversation.objects.get(id=first["conversation_id"])
    adding = threading.Event()

    def add() -> None:
        try:
            with transaction.atomic():
                answer = {**first, "id": str(uuid.uuid4()), "question": "그럼?"}
                conversations.add(user.pk, conversation, answer, None, rags.InUse(True, None))
                adding.set()
                time.sleep(0.5)
        finally:
            connection.close()

    other = threading.Thread(target=add)
    other.start()
    assert adding.wait(5)
    status = api.delete(f"{TALKS}/{first['conversation_id']}").status_code
    other.join()
    assert status == 204
    assert not Conversation.objects.exists() and not Turn.objects.exists()


@pytest.mark.django_db(transaction=True)
def test_one_that_is_deleted_while_a_post_is_deleted_for_good(
    api: Api, rag: FakeRag, user: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    post = write(api, "떡볶이", "떡은 10분 담근다.")
    first = ask(api, "떡은?")
    id = first["conversation_id"]
    ask(api, "떡은 몇 분?", conversation_id=id)
    ask(api, "떡은?", conversation_id=id, instead_of=first["id"])  # the last row, an early time
    forgetting, forget = threading.Event(), conversations._forget
    statuses: list[Any] = []

    def slowly(*args: Any) -> None:
        forgetting.set()
        time.sleep(0.4)
        forget(*args)

    def purge() -> None:
        try:
            statuses.append(interfaces.forget_post(user.pk, uuid.UUID(post["id"])))
        except Exception as error:
            statuses.append(error)
        finally:
            connection.close()

    monkeypatch.setattr(conversations, "_forget", slowly)
    other = threading.Thread(target=purge)
    other.start()
    assert forgetting.wait(5)
    assert api.delete(f"{TALKS}/{id}").status_code == 204
    other.join()
    assert statuses == [2]
    assert not Turn.objects.exists()


# -- L-11: posts that are deleted ------------------------------------------------------------------


def test_the_trash_takes_nothing_away(api: Api, rag: FakeRag) -> None:
    post = write(api, "떡볶이", "떡은 10분 담근다.")
    first = ask(api, "떡은?")
    api.delete(f"{POSTS}/{post['id']}")
    assert talk(api, first["conversation_id"])["turns"][0]["answer"] == first


def test_a_post_that_is_deleted_for_good_leaves_nothing(
    api: Api, rag: FakeRag, user: Any, other_user: Any
) -> None:
    gone = write(api, "떡볶이", "떡은 99분 담근다.")
    first = ask(api, "떡은?")
    id = first["conversation_id"]
    write(api, "떡국", "떡은 10분 담근다.")  # the newer one is the one that is named
    second = ask(api, "떡은?", conversation_id=id)
    assert [source["cited"] for source in second["sources"]] == [True, False]
    unnamed = ask(api, "떡은", conversation_id=id)
    row = Turn.objects.get(id=unnamed["id"])
    for source in (row.answer or {})["sources"]:
        source["cited"] = False
    row.save()

    assert interfaces.forget_post(other_user.pk, uuid.UUID(gone["id"])) == 0
    assert interfaces.forget_post(user.pk, uuid.UUID(gone["id"])) == 3
    assert interfaces.forget_post(user.pk, uuid.UUID(gone["id"])) == 0
    turns = talk(api, id)["turns"]
    assert [(turn["answer"] is None, turn["forgotten"]) for turn in turns] == [
        (True, True),  # it was written from this post
        (False, False),  # another post was named
        (True, True),  # it may have been this one
    ]
    assert [source["title"] for source in turns[1]["answer"]["sources"]] == ["떡국"]
    assert "99분" not in str([turn.answer for turn in Turn.objects.all()])
    # And the service, which may still have it, is not asked for it.
    assert_error_body(api.get(f"{ASK}/answers/{first['id']}"), "A13_ANSWER_GONE", 404)


def test_its_words_do_not_stay_in_how_a_later_question_was_understood(
    api: Api, rag: FakeRag, user: Any
) -> None:
    gone = write(api, "비밀", "이름은 노란자전거이다.")
    write(api, "가게", "가게는 시장에 있다.")
    first = ask(api, "이름은?")
    id = first["conversation_id"]
    rag.meant = "노란자전거 가게는?"
    later = ask(api, "가게는?", conversation_id=id)
    elsewhere = ask(api, "가게는?", conversation_id=ask(api, "시장은?")["conversation_id"])
    rag.writes = True
    writing = ask(api, "가게는 언제?", conversation_id=id)
    interfaces.forget_post(user.pk, uuid.UUID(gone["id"]))
    rag.finish()
    assert_error_body(api.get(f"{ASK}/answers/{writing['id']}"), "A13_ANSWER_GONE", 404)
    turns = talk(api, id)["turns"]
    assert [turn["forgotten"] for turn in turns] == [True, False, True]
    assert turns[1]["answer"] == {**later, "understood_as": None}
    assert "노란자전거" not in str(
        [turn.answer for turn in Turn.objects.filter(conversation_id=id)]
    )
    assert talk(api, elsewhere["conversation_id"])["turns"][1]["answer"] == elsewhere


def test_a_post_that_is_deleted_while_the_answer_is_written(
    api: Api, rag: FakeRag, user: Any
) -> None:
    from apps.posts.models import Post

    post = write(api, "떡볶이", "떡은 99분 담근다.")
    rag.writes = True
    begun = ask(api, "떡은?")
    interfaces.forget_post(user.pk, uuid.UUID(post["id"]))
    Post.objects.filter(id=post["id"]).delete()
    rag.finish()
    assert_error_body(api.get(f"{ASK}/answers/{begun['id']}"), "A13_ANSWER_GONE", 404)
    (turn,) = talk(api, begun["conversation_id"])["turns"]
    assert (turn["answer"], turn["forgotten"]) == (None, True)


@pytest.mark.django_db(transaction=True)
def test_an_answer_and_the_end_of_its_post_at_the_same_moment(
    api: Api, rag: FakeRag, user: Any
) -> None:
    from apps.posts.models import Post

    post = write(api, "떡볶이", "떡은 99분 담근다.")
    rag.writes = True
    begun = ask(api, "떡은?")
    rag.finish()
    deleting = threading.Event()

    def purge() -> None:
        try:
            with transaction.atomic():
                interfaces.forget_post(user.pk, uuid.UUID(post["id"]))
                deleting.set()
                time.sleep(0.5)
                Post.objects.filter(id=post["id"]).delete()
        finally:
            connection.close()

    other = threading.Thread(target=purge)
    other.start()
    assert deleting.wait(5)
    status = api.get(f"{ASK}/answers/{begun['id']}").status_code
    other.join()
    assert status == 404
    assert Turn.objects.get(id=begun["id"]).answer is None


def test_an_edit_changes_no_answer(api: Api, rag: FakeRag) -> None:
    post = write(api, "떡볶이", "떡은 10분 담근다.")
    first = ask(api, "떡은?")
    save(api, post, doc_of("떡은 20분 담근다."))
    assert talk(api, first["conversation_id"])["turns"][0]["answer"] == first
