"""Answers with the settings that somebody has made in the lab, and answers without any post
(docs/planning/B02_RAG_LAB_2D.md 10)."""

from __future__ import annotations

import time
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from aibw_rag.workspace import answers, service
from aibw_rag.workspace.answers import REFUSAL, Writer, look
from aibw_rag.workspace.lab import (
    START,
    Bench,
    Cut,
    Meaning,
    Pick,
    Recipe,
    Tell,
    Words,
    example_documents,
    make_session,
)
from aibw_rag.workspace.service import Shelves, create_app
from tests.test_workspace import ALL, DOG, FakeAI, ai, slowly, until, writer  # noqa: F401
from tests.test_workspace_lab import LOCAL, listing, post

View = dict[str, Any]
MIXED = Recipe(
    cut=Cut(longest=150, overlap=0),
    meaning=Meaning(share=40, numbers=16),
    pick=Pick(candidates=30, variety=30, pieces=3),
    answer=Tell(freedom=0.7, reads=16384),
)


@pytest.fixture
def client(writer: Writer) -> Iterator[TestClient]:  # noqa: F811
    with TestClient(create_app(writer, Shelves()), base_url=LOCAL) as client:
        yield client


def send(client: TestClient, path: str, body: View, *posts: Any) -> View:
    """With the posts that are missing, as the backend does."""
    body = {"posts": listing(*posts), **body}
    reply = client.post(path, json=body)
    if reply.status_code == 200 and reply.json()["missing"]:
        sent = [
            {"id": p.id, "version": p.version, "title": p.title, "blocks": p.blocks} for p in posts
        ]
        client.post(f"/v1/{path.split('/')[2]}/posts", json={"posts": sent})
        reply = client.post(path, json=body)
    assert reply.status_code == 200, reply.text
    found: View = reply.json()
    return found


def done(client: TestClient, path: str) -> View:
    def look() -> Any:
        view = client.get(path).json()["answer"]
        return view["state"] == "DONE" and view

    view: View = until(look)
    return view


def ask(client: TestClient, question: str, *posts: Any, owner: str = "me", **more: Any) -> View:
    view = send(client, f"/v1/{owner}/ask", {"question": question, **more}, *(posts or ALL))
    return done(client, f"/v1/{owner}/answers/{view['answer']['id']}")


# -- what is found (TS-42) -------------------------------------------------------------------------


@pytest.mark.parametrize(
    "recipe",
    [
        START,
        MIXED,
        Recipe(words=Words(repeat=0, length=1)),
        Recipe(meaning=Meaning(share=100, numbers=64)),
        Recipe(cut=Cut(where="heading", longest=1000), pick=Pick(pieces=8)),
        Recipe(cut=Cut(where="fixed", longest=200, overlap=3), pick=Pick(variety=90, pieces=1)),
    ],
)
def test_an_answer_reads_what_the_lab_has_shown(recipe: Recipe) -> None:
    documents = list(example_documents())
    session, bench = make_session(Bench(documents), recipe), Bench(documents)
    assert session is not None
    for question in ("콩이 목욕은 얼마나 자주 시켜?", "비 오는 날에는 무엇을 해?", "떡은?"):
        found = bench.found(recipe, question)
        assert found is not None
        shown = [found.pieces.by_id[hit.chunk_id] for hit in found.given]
        assert look(session, question, recipe) == shown
        assert 1 <= len(shown) <= recipe.pick.pieces


def test_the_settings_reach_the_model(client: TestClient, ai: FakeAI) -> None:  # noqa: F811
    question = "콩이 산책은?"
    tried = send(
        client, "/v1/me/lab/try", {"question": question, "recipe": MIXED.model_dump()}, *ALL
    )
    given = [piece for piece in tried["try"]["changed"]["ranked"] if piece["given"]]
    given.sort(key=lambda piece: piece["given"])
    view = ask(client, question, recipe=MIXED.model_dump())
    assert [source["title"] for source in view["sources"]] == [piece["name"] for piece in given]
    assert len(view["sources"]) == 3
    assert view["looked_at"] == {"posts": 3, "pieces": tried["try"]["changed"]["n_pieces"]}
    options = ai.asked[-1]["options"]
    assert (options["temperature"], options["num_ctx"]) == (0.7, 16384)
    ask(client, question, recipe=MIXED.model_dump())
    assert ai.asked[-1]["options"]["seed"] != options["seed"]  # not the same words each time


def test_only_the_answer_itself_is_written_freely(
    client: TestClient,
    ai: FakeAI,  # noqa: F811
) -> None:
    ai.say = lambda messages: ["산책"] if "낱말" in messages[0]["content"] else [REFUSAL]
    said = [{"question": "콩이는 누구야?", "answer": "강아지입니다."}]
    ask(client, "걔 취미는?", before=said, recipe=MIXED.model_dump())
    assert len(ai.asked) >= 3
    kinds = [(body["options"]["num_ctx"], body["options"]["temperature"]) for body in ai.asked]
    # One size for all of it: another one makes the server load the model again.
    assert {reads for reads, _ in kinds} == {16384}
    assert [free for _, free in kinds][:3] == [0, 0.7, 0]  # understood, answered, other words


def test_nobody_who_has_not_chosen_anything_sees_a_change(
    client: TestClient,
    ai: FakeAI,  # noqa: F811
) -> None:
    plain = ask(client, "콩이 산책은?")
    same = ask(client, "콩이 산책은?", recipe=START.model_dump())
    for view in (plain, same):
        del view["id"], view["seconds"]
    assert plain == same
    first, second = ai.asked
    assert first == second
    assert first["options"] == {"temperature": 0, "seed": 0, "num_ctx": 8192, "num_predict": 400}


def test_what_is_too_long_for_the_model_is_left_out_from_the_end() -> None:
    long = [
        post(f"p-{n}", f"긴 글 {n}", f"산책 이야기 {n}. " + "가나다라 마바사 아자차. " * 60)
        for n in range(9)
    ]
    from tests.test_workspace import filled

    documents = filled(*long).documents
    wide = Recipe(cut=Cut(longest=1000), pick=Pick(pieces=8), answer=Tell(reads=16384))
    narrow = Recipe(cut=Cut(longest=1000), pick=Pick(pieces=8), answer=Tell(reads=4096))
    session = make_session(Bench(documents), wide)
    all_of_them = look(session, "산책 이야기", wide)
    assert len(all_of_them) == 8
    few = look(session, "산책 이야기", narrow)
    assert 1 <= len(few) < 8 and few == all_of_them[: len(few)]  # the best ones stay
    assert sum(len(piece.text) for piece in few) <= 4096


def test_the_posts_are_made_ready_once_for_a_setting(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    made: list[Recipe] = []
    original = service.make_session

    def counted(bench: Bench, recipe: Recipe) -> Any:
        made.append(recipe)
        return original(bench, recipe)

    monkeypatch.setattr(service, "make_session", counted)
    send(client, "/v1/me/ready", {"recipe": MIXED.model_dump()}, *ALL)
    ask(client, "산책은?", recipe=MIXED.model_dump())
    # How the AI writes has no part in the search.
    ask(client, "산책은?", recipe={**MIXED.model_dump(), "answer": {"freedom": 0, "reads": 4096}})
    assert made == [MIXED]
    ask(client, "산책은?")
    assert made == [MIXED]  # the basic one is that of the library
    # A post that has changed is found as it is now.
    new = post("p-dog", "콩이 돌보기", "콩이는 아침에 수영을 한다.", version="2")
    view = ask(client, "콩이 수영은?", ALL[0], new, ALL[2], recipe=MIXED.model_dump())
    assert "수영" in view["sources"][0]["text"] and len(made) == 2
    assert not any("초콜릿" in source["text"] for source in view["sources"])


def test_nothing_is_kept_of_a_post_that_is_gone(
    writer: Writer,  # noqa: F811
) -> None:
    """Also when nobody asks with the settings again with which it was held last."""
    shelves = Shelves()
    with TestClient(create_app(writer, shelves), base_url=LOCAL) as client:
        ask(client, "산책은?")
        ask(client, "산책은?", recipe=MIXED.model_dump())
        body = {"question": "산책은?", "recipe": MIXED.model_dump()}
        send(client, "/v1/me/lab/try", body, *ALL)
        shelf = shelves.of("me")
        assert "초콜릿" in held(shelf)
        send(client, "/v1/me/ready", {"recipe": MIXED.model_dump()}, ALL[0], ALL[2])
        assert "초콜릿" not in held(shelf)


def held(shelf: Any) -> str:
    """The text of everything that is there to be searched."""
    library = shelf.library
    sessions = [library._session, *shelf._sessions.values()]
    texts = [piece.text for one in sessions if one is not None for piece in one.chunks.values()]
    texts += [document.text for document in library.documents]
    if shelf._bench is not None:
        texts += [document.text for document in shelf._bench[1].documents]
    return "\n".join(texts)


def many(n: int) -> list[Any]:
    """Posts that are cut into ten pieces each by :data:`FINE`."""
    line = "가나다라 마바사 아자차 카타파하 " * 6
    return [
        post(f"p-{i}", f"글 {i}", *[f"산책 {i} {j} {line}." for j in range(10)]) for i in range(n)
    ]


FINE = Recipe(cut=Cut(longest=100, overlap=0))


def test_more_pieces_than_there_is_room_for(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The container would be stopped for want of memory, and again with the next question."""
    posts = many(6)
    fine = {"question": "산책은?", "recipe": FINE.model_dump()}
    n = send(client, "/v1/me/lab/try", fine, *posts)["try"]["changed"]["n_pieces"]
    monkeypatch.setattr("aibw_rag.workspace.lab.MOST_PIECES", n)
    assert ask(client, "산책은?", *posts, recipe=FINE.model_dump())["result"] == "ANSWERED"
    posts = many(7)
    for path in ("ask", "ready", "lab/try", "lab/answer"):
        body = {"recipe": FINE.model_dump()} if path == "ready" else fine
        assert send(client, f"/v1/me/{path}", body, *posts) == {"missing": [], "too_many": True}
    # The basic RAG goes on answering, and so does one that cuts longer pieces.
    assert ask(client, "산책은?", *posts)["result"] == "ANSWERED"
    longer = Recipe(cut=Cut(longest=1000))
    assert ask(client, "산책은?", *posts, recipe=longer.model_dump())["result"] == "ANSWERED"


def test_two_rags_are_held_only_when_there_is_room(
    writer: Writer,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    shelves, posts = Shelves(), many(6)
    other = Recipe(cut=Cut(longest=110, overlap=0))
    with TestClient(create_app(writer, shelves), base_url=LOCAL) as client:
        for recipe in (FINE, other):
            ask(client, "산책은?", *posts, recipe=recipe.model_dump())
        shelf = shelves.of("me")
        assert list(shelf._sessions) == [FINE.search, other.search]
        monkeypatch.setattr(service, "MOST_PIECES", shelf._n_held - 1)
        ask(client, "산책은?", *posts, ALL[0], recipe=FINE.model_dump())
        ask(client, "산책은?", *posts, ALL[0], recipe=other.model_dump())
        assert list(shelf._sessions) == [other.search]


def test_no_word_in_any_post(client: TestClient) -> None:
    view = ask(client, "산책은?", post("p", "...", "!!"), recipe=MIXED.model_dump())
    assert (view["result"], view["sources"], view["looked_at"]) == ("NOT_IN_POSTS", [], None)


def test_the_model_is_woken_with_the_room_that_is_needed(
    client: TestClient,
    ai: FakeAI,  # noqa: F811
) -> None:
    def ready(recipe: Recipe) -> str:
        reply = send(client, "/v1/me/ready", {"recipe": recipe.model_dump()}, *ALL)
        said: str = reply["ready"]["ai"]
        return said

    assert ready(START) == "READY"  # loaded before this service was started
    ask(client, "산책은?")
    assert ready(MIXED) == "WAKING"
    until(lambda: ready(MIXED) == "READY")
    assert ai.asked[-1]["messages"] == [] and ai.asked[-1]["options"]["num_ctx"] == 16384


# -- without the posts (TS-46) ---------------------------------------------------------------------


def test_the_model_is_woken_without_the_posts(client: TestClient, ai: FakeAI) -> None:  # noqa: F811
    def wake() -> str:
        reply = client.post("/v1/wake")
        assert reply.status_code == 200 and set(reply.json()) == {"ai", "model"}
        said: str = reply.json()["ai"]
        return said

    ai.loaded = []
    assert wake() == "WAKING"
    until(lambda: wake() == "READY")
    assert ai.asked[-1]["messages"] == [] and ai.asked[-1]["options"]["num_ctx"] == 8192
    ai.installed = []
    assert wake() == "NO_MODEL"


def chat(client: TestClient, question: str, **more: Any) -> View:
    reply = client.post("/v1/me/chat", json={"question": question, **more})
    assert reply.status_code == 200, reply.text
    return done(client, f"/v1/me/answers/{reply.json()['answer']['id']}")


def test_an_answer_without_the_posts(client: TestClient, ai: FakeAI) -> None:  # noqa: F811
    ask(client, "초콜릿은?")  # the posts are here
    ai.say = lambda messages: ["강아지는 **보통** 한 달에 ", "한 번 씻깁니다. [1]"]
    view = chat(client, "초콜릿 먹은 강아지는?")
    assert view["result"] == "WITHOUT_POSTS"
    assert view["text"] == "강아지는 보통 한 달에 한 번 씻깁니다."
    assert (view["sources"], view["looked_at"], view["unsupported_numbers"]) == ([], None, [])
    told = ai.asked[-1]["messages"]
    assert told[-1]["content"] == "초콜릿 먹은 강아지는?"
    assert not any(word in str(told) for word in ("포도", "콩이", "떡"))
    assert ai.asked[-1]["options"]["num_ctx"] == 8192


def test_it_goes_on_with_what_was_said(client: TestClient, ai: FakeAI) -> None:  # noqa: F811
    said = [
        {"question": "콩이는?", "answer": None},
        {"question": "세종은 누구야?", "answer": "조선의 임금입니다."},
    ]
    view = chat(client, "언제 태어났어?", before=said)
    assert len(ai.asked) == 1 and view["understood_as"] is None
    told = ai.questions()[-1]
    assert told.index("콩이는?") < told.index("조선의 임금입니다.") < told.index("언제 태어났어?")


def test_there_is_no_place_for_a_post(client: TestClient) -> None:
    for more in ({"posts": []}, {"recipe": START.model_dump()}):
        reply = client.post("/v1/me/chat", json={"question": "네?", **more})
        assert reply.status_code == 422


def test_a_sentence_is_only_quoted_from_what_is_named(
    client: TestClient,
    ai: FakeAI,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """There is not always room for every piece. When a post is deleted for good, the named ones
    say which answers have something of it."""
    ai.installed = []
    question = "산책은 언제 해?"
    first = post("p-1", "산책", "산책은 아침에 한다.")
    second = post("p-2", "강아지", "산책은 저녁에도 한다. 밥은 두 번 준다.")
    view = ask(client, question, first, second, recipe=MIXED.model_dump())
    assert (view["result"], view["text"]) == ("QUOTED", "산책은 아침에 한다.")
    original = answers.look
    monkeypatch.setattr(answers, "look", lambda *of: original(*of)[1:])
    view = ask(client, question, first, second, recipe=MIXED.model_dump())
    assert [source["title"] for source in view["sources"]] == ["강아지"]
    assert (view["result"], view["text"]) == ("QUOTED", "산책은 저녁에도 한다.")


def test_without_posts_and_without_a_model(client: TestClient, ai: FakeAI) -> None:  # noqa: F811
    ai.installed = []
    view = chat(client, "강아지는?")
    assert (view["result"], view["text"], view["trouble"]) == ("WITHOUT_POSTS", "", "AI_NO_MODEL")
    ai.installed, ai.say = ai.loaded, lambda messages: [" "]
    assert chat(client, "강아지는?")["trouble"] == "AI_FAILED"


def test_it_can_be_given_up(client: TestClient, ai: FakeAI) -> None:  # noqa: F811
    ai.say = lambda messages: slowly("음 ")
    first = client.post("/v1/me/chat", json={"question": "하나?"}).json()["answer"]["id"]
    until(lambda: client.get(f"/v1/me/answers/{first}").json()["answer"]["state"] == "WRITING")
    ai.say = lambda messages: ["둘입니다."]
    started = time.monotonic()
    assert chat(client, "둘?", instead_of=first)["text"] == "둘입니다."
    assert time.monotonic() - started < 5
    assert client.get(f"/v1/me/answers/{first}").status_code == 404


# -- answers that are only compared (TS-48) --------------------------------------------------------


def test_a_trial_is_no_answer_of_a_talk(client: TestClient) -> None:
    body = {"question": "콩이 산책은?", "recipe": MIXED.model_dump()}
    sent = send(client, "/v1/me/lab/answer", body, *ALL)["answer"]
    view = done(client, f"/v1/me/lab/answers/{sent['id']}")
    assert (view["result"], view["source"], view["read"]) == ("ANSWERED", "mine", 3)
    assert view["best"]["name"] == "콩이 돌보기" and "산책" in view["best"]["text"]
    assert client.get(f"/v1/me/answers/{sent['id']}").status_code == 404
    assert client.get(f"/v1/other/lab/answers/{sent['id']}").status_code == 404
    kept = ask(client, "산책은?")["id"]
    assert client.get(f"/v1/me/lab/answers/{kept}").status_code == 404


def test_a_trial_reads_the_posts_that_the_lab_has_shown(
    client: TestClient,
    ai: FakeAI,  # noqa: F811
) -> None:
    """The latest hundred: with all of them somebody would wait for half a minute."""
    posts = [post(f"p-{n}", f"글 {n}", f"산책 이야기 {n}.") for n in range(103)]
    old = post("p-old", "옛 글", "수영은 일요일에 한다.")
    body = {"question": "수영은 언제 해?", "recipe": MIXED.model_dump()}
    tried = send(client, "/v1/me/lab/try", body, *posts, old)["try"]
    sent = send(client, "/v1/me/lab/answer", body, *posts, old)["answer"]
    view = done(client, f"/v1/me/lab/answers/{sent['id']}")
    assert (tried["n_texts"], tried["left_out"]) == (100, 4) and view["left_out"] == 4
    assert view["best"]["name"] != "옛 글" and "일요일" not in str(ai.asked[-1]["messages"])
    # An answer reads all of them.
    kept = ask(client, "수영은 언제 해?", *posts, old, recipe=MIXED.model_dump())
    assert kept["sources"][0]["title"] == "옛 글"


def test_a_question_does_not_wait_for_a_trial(writer: Writer) -> None:  # noqa: F811
    shelves = Shelves()
    with TestClient(create_app(writer, shelves), base_url=LOCAL) as client:
        ask(client, "산책은?")
        with shelves.of("me").lab_lock:  # something is made ready to be compared
            assert ask(client, "산책은?")["result"] == "ANSWERED"


def test_without_posts_the_examples_are_compared(client: TestClient) -> None:
    body = {"question": "콩이 목욕은 얼마나 자주 시켜?", "recipe": MIXED.model_dump()}
    sent = send(client, "/v1/me/lab/answer", body)["answer"]
    view = done(client, f"/v1/me/lab/answers/{sent['id']}")
    assert view["source"] == "example" and "목욕" in view["best"]["text"]


def test_settings_out_of_range_are_refused(client: TestClient) -> None:
    recipe = {**MIXED.model_dump(), "pick": {"candidates": 20, "variety": 0, "pieces": 9}}
    for path in ("ready", "ask", "lab/answer"):
        body = {"posts": [], "recipe": recipe, **({} if path == "ready" else {"question": "네?"})}
        assert client.post(f"/v1/me/{path}", json=body).status_code == 422


def test_the_posts_of_somebody_else(client: TestClient) -> None:
    ask(client, "산책은?", DOG, recipe=MIXED.model_dump())
    rice = post("p-rice", "밥 짓기", "산책 뒤에 쌀을 씻는다.")
    view = ask(client, "산책은?", rice, owner="other", recipe=MIXED.model_dump())
    assert [source["title"] for source in view["sources"]] == ["밥 짓기"]
