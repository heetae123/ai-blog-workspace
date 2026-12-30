"""The 2D lab of the workspace (docs/planning/B02_RAG_LAB_2D.md 9): what other settings would find,
and the marks of the exam."""

from __future__ import annotations

import math
import re
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from aibw_rag.adapters.ollama import OllamaClient
from aibw_rag.core.models import load_eval_items
from aibw_rag.workspace.answers import Writer, look
from aibw_rag.workspace.lab import (
    EXAM_SETS,
    EXAMPLES,
    MOST_TEXTS,
    START,
    Bench,
    Cut,
    Exam,
    Meaning,
    Pick,
    Recipe,
    Tell,
    Text,
    Words,
    example_documents,
    tried,
)
from aibw_rag.workspace.library import Post, make_session
from aibw_rag.workspace.service import Shelves, create_app

LOCAL = "http://127.0.0.1:8591"
BATH = "콩이 목욕은 얼마나 자주 시켜?"
View = dict[str, Any]


@pytest.fixture(scope="module")
def documents() -> list[Any]:
    return list(example_documents())


@pytest.fixture(scope="module")
def bench(documents: list[Any]) -> Bench:
    return Bench(documents)


@pytest.fixture(scope="module")
def texts(documents: list[Any]) -> list[Text]:
    return [Text(d, d.title, None) for d in documents]


@pytest.fixture(scope="module")
def exam() -> Exam:
    return Exam()


@pytest.fixture
def client() -> Iterator[TestClient]:
    writer = Writer(OllamaClient("http://127.0.0.1:9", timeout_s=1), limit_s=1)
    with TestClient(create_app(writer, Shelves()), base_url=LOCAL) as client:
        yield client


def post(id: str, title: str, *lines: str, version: str = "1") -> Post:
    return Post(id, version, title, tuple((0, line) for line in lines))


DOG = post("p-dog", "콩이 돌보기", "콩이 목욕은 2주에 한 번 시킨다. 산책은 매일 저녁에 나간다.")
RICE = post("p-rice", "밥 짓기", "쌀을 세 번 씻고 물에 30분 불린다.")


def listing(*posts: Post) -> list[list[str]]:
    return [[one.id, one.version] for one in posts]


def lab(client: TestClient, owner: str, *posts: Post, **more: Any) -> View:
    """Sends the posts that are missing, as the backend does."""
    body = {"posts": listing(*posts), "recipe": START.model_dump(), **more}
    reply = client.post(f"/v1/{owner}/lab/try", json=body)
    if reply.status_code == 200 and reply.json()["missing"]:
        sent = [
            {"id": p.id, "version": p.version, "title": p.title, "blocks": p.blocks} for p in posts
        ]
        client.post(f"/v1/{owner}/posts", json={"posts": sent})
        reply = client.post(f"/v1/{owner}/lab/try", json=body)
    assert reply.status_code == 200, reply.text
    view: View = reply.json()["try"]
    return view


# -- the same as the workspace (TS-21) -------------------------------------------------------------


def test_the_first_settings_find_what_the_workspace_finds(
    documents: list[Any], bench: Bench
) -> None:
    session = make_session(documents)
    questions = [
        item.query
        for name in EXAM_SETS
        for item in load_eval_items(EXAMPLES / "eval" / f"{name}.jsonl")
    ]
    assert len(questions) >= 90
    for question in questions:
        found = bench.found(START, question)
        assert found is not None
        assert [h.chunk_id for h in found.given] == [p.chunk_id for p in look(session, question)]


# -- the numbers can be followed (TS-22, TS-23) ----------------------------------------------------

MANY = [
    Recipe(),
    Recipe(words=Words(repeat=0.4, length=0.2)),
    Recipe(cut=Cut(longest=150, overlap=2), meaning=Meaning(share=20, numbers=8)),
    Recipe(cut=Cut(where="fixed", longest=200, overlap=3), meaning=Meaning(share=60)),
    Recipe(cut=Cut(where="heading"), meaning=Meaning(share=100, numbers=40)),
    Recipe(pick=Pick(candidates=10, variety=50, pieces=4)),
    Recipe(pick=Pick(candidates=50, variety=90, pieces=8), meaning=Meaning(share=40)),
]


def shown(view: View) -> View:
    return view["changed"] or view["now"]


@pytest.mark.parametrize("recipe", MANY)
def test_the_score_of_the_words_is_the_sum_that_is_shown(
    bench: Bench, texts: list[Text], recipe: Recipe
) -> None:
    view = shown(tried(bench, texts, BATH, recipe, source="example"))
    k1, b = recipe.words.repeat, recipe.words.length
    n, mean = view["n_pieces"], view["mean_tokens"]
    explained = 0
    for piece in view["ranked"]:
        assert sum(piece["parts"]) == pytest.approx(piece["words_raw"], abs=1e-5)
        for term in piece["terms"]:
            rarity = math.log(1 + (n - term["in_pieces"] + 0.5) / (term["in_pieces"] + 0.5))
            assert term["rarity"] == pytest.approx(rarity, abs=1e-6)
            long = 1 - b + b * piece["tokens"] / mean
            tf = term["times"]
            score = term["asked"] * rarity * tf * (k1 + 1) / (tf + k1 * long)
            assert term["score"] == pytest.approx(score, abs=1e-5)
            explained += 1
        if piece["terms"]:
            total = sum(term["score"] for term in piece["terms"])
            assert total == pytest.approx(piece["words_raw"], abs=1e-4)
    assert explained


@pytest.mark.parametrize("recipe", MANY)
def test_the_meaning_is_the_angle_between_the_numbers(
    bench: Bench, texts: list[Text], recipe: Recipe
) -> None:
    view = shown(tried(bench, texts, BATH, recipe, source="example"))
    asked = view["question_numbers"]
    assert 0 < len(asked) <= recipe.meaning.numbers
    assert sum(x * x for x in asked) == pytest.approx(1, abs=1e-4)
    in_pool = {one["id"]: one for one in view["pool"]}
    for piece in view["ranked"][:5]:
        angle = sum(x * y for x, y in zip(asked, piece["numbers"], strict=True))
        if in_pool[piece["id"]]["meaning"] is not None:
            assert piece["meaning_raw"] == pytest.approx(angle, abs=1e-4)
    assert len(view["axes"]) == 3 and all(axis["words"] for axis in view["axes"])


@pytest.mark.parametrize("share", [0, 20, 60, 100])
@pytest.mark.parametrize("question", [BATH, "RAG에서 검색은 왜 해?", "떡볶이 물"])
def test_the_ranks_follow_from_the_pool(
    bench: Bench, texts: list[Text], share: int, question: str
) -> None:
    """The screen moves the weight without asking the server."""
    recipe = Recipe(meaning=Meaning(share=share))
    view = shown(tried(bench, texts, question, recipe, source="example"))
    s = share / 100
    # A piece that no method in use has found is not in the running.
    running = [
        one
        for one in view["pool"]
        if (s < 1 and one["words"] is not None) or (s > 0 and one["meaning"] is not None)
    ]
    order = sorted(
        range(len(running)),
        key=lambda i: (
            -((1 - s) * (running[i]["words"] or 0) + s * (running[i]["meaning"] or 0)),
            i,
        ),
    )
    mine = [running[i]["id"] for i in order][: recipe.pick.candidates]
    assert mine[:10] == [piece["id"] for piece in view["ranked"]][:10]


@pytest.mark.parametrize("variety", [0, 30, 60, 90])
def test_the_choice_can_be_followed(bench: Bench, texts: list[Text], variety: int) -> None:
    view = shown(
        tried(bench, texts, BATH, Recipe(pick=Pick(variety=variety, pieces=6)), source="example")
    )
    ranked, same, weight = view["ranked"], view["same"], 1 - variety / 100
    chosen: list[int] = []
    while len(chosen) < 6:
        rest = [i for i in range(len(ranked)) if i not in chosen]

        def value(i: int) -> float:
            alike = max((same[i][j] for j in chosen), default=0.0)
            return weight * ranked[i]["fit"] - (1 - weight) * alike

        chosen.append(max(rest, key=lambda i: (round(value(i), 5), -i)))
    given = sorted((p for p in ranked if p["given"]), key=lambda p: p["given"])
    assert [ranked[i]["id"] for i in chosen] == [piece["id"] for piece in given]
    assert view["letters"] == sum(len(p["body"]) - (p["head"] and p["head"] + 1) for p in given)


def test_the_marks_are_places_in_the_text(client: TestClient) -> None:
    title, line = "콩이 😀 돌보기", "🐶🐶 콩이 목욕은 2주에 한 번 시킨다."
    view = lab(client, "anna", post("p", title, line), question="목욕 콩이?")
    (piece,) = view["now"]["ranked"]
    wide = piece["body"].encode("utf-16-le")
    colored = {wide[2 * s : 2 * e].decode("utf-16-le") for s, e, _ in piece["marks"]}
    assert {"콩이", "목욕"} <= colored
    assert wide[: 2 * piece["head"]].decode("utf-16-le") == title
    (cut,) = view["now"]["cuts"]
    assert cut["pieces"] == [[0, view["texts"][0]["letters"]]]
    assert view["texts"][0]["letters"] == len(view["sheet"].encode("utf-16-le")) // 2


# -- the exam (TS-24) ------------------------------------------------------------------------------


def test_the_marks_of_the_exam(exam: Exam) -> None:
    recipes = [
        Recipe(cut=Cut(longest=150)),
        Recipe(meaning=Meaning(share=40)),
        Recipe(meaning=Meaning(share=100)),
        Recipe(pick=Pick(pieces=3)),
        Recipe(answer=Tell(freedom=1.0)),
    ]
    view = exam.mark(recipes)
    assert (view["n_questions"], view["n_texts"]) == (90, 22)
    assert view["base"]["right"] == 80
    # The numbers of B02 7: of another processor one question may be on the other side.
    assert [s["right"] for s in view["scores"]] == pytest.approx([67, 78, 73, 75, 80], abs=1)
    assert view["scores"][-1] == view["base"]  # what the AI does with them changes no piece
    was, now = (sum(bool(one[k]) for one in view["moved"]) for k in ("was", "is"))
    assert view["base"]["right"] - was + now == view["scores"][0]["right"]
    for one in view["moved"]:
        assert (one["was"] is None) != (one["is"] is None)
        assert one["question"] and one["name"] and one["sentence"]
    assert exam.mark([START])["moved"] == []


# -- the service (TS-26, TS-27) --------------------------------------------------------------------


def test_it_uses_the_posts_of_the_caller_only(client: TestClient) -> None:
    mine = lab(client, "anna", DOG, question=BATH)
    other = lab(client, "ben", RICE, question=BATH)
    assert (mine["source"], other["source"]) == ("mine", "mine")
    assert [text["id"] for text in mine["texts"]] == ["p-dog"]
    assert [text["id"] for text in other["texts"]] == ["p-rice"]
    assert mine["best"] == {"text": "콩이 목욕은 2주에 한 번 시킨다.", "name": "콩이 돌보기"}
    # A changed post counts at once, a deleted one no longer.
    again = post("p-dog", "콩이 돌보기", "콩이 목욕은 이제 매주 시킨다.", version="2")
    assert "매주" in lab(client, "anna", again, question=BATH)["best"]["text"]
    assert lab(client, "anna", RICE, question=BATH)["n_texts"] == 1


def test_without_posts_it_shows_the_examples(client: TestClient) -> None:
    for posts in ([], [post("p-empty", "", " ")]):
        view = lab(client, "anna", *posts)
        assert (view["source"], view["n_texts"], view["question"]) == ("example", 8, BATH)
        assert view["best"]["name"] == "강아지 콩이 돌보기"
        assert all(text["id"] is None for text in view["texts"])


def test_without_a_question_it_asks_about_the_latest_post(client: TestClient) -> None:
    assert lab(client, "anna", DOG, RICE)["question"] == "콩이 돌보기"
    untitled = post("p-x", "", "이상치 하나가 크면 나머지 점수가 모두 0 근처로 눌린다.")
    view = lab(client, "ben", untitled, DOG)
    assert view["question"].startswith("이상치 하나가") and len(view["question"]) <= 40


def test_a_question_that_nothing_answers(client: TestClient) -> None:
    for question in ("zzz qqq", "?!"):
        view = lab(client, "anna", DOG, RICE, question=question, meaning=True)
        now = view["now"]
        assert (now["n_found"], now["ranked"], now["letters"]) == (0, [], 0)
        assert view["best"] is None and now["cuts"] and view["texts"]


def test_the_meaning_is_only_computed_when_it_is_needed(client: TestClient) -> None:
    quick = lab(client, "anna", DOG, RICE, question=BATH)
    assert not quick["now"]["axes"] and all(p["meaning"] is None for p in quick["now"]["pool"])
    full = lab(client, "anna", DOG, RICE, question=BATH, meaning=True)
    assert full["now"]["axes"] and any(p["meaning"] is not None for p in full["now"]["pool"])
    same = ("words_raw", "rank", "given", "parts")
    assert [[p[k] for k in same] for p in quick["now"]["ranked"]] == [
        [p[k] for k in same] for p in full["now"]["ranked"]
    ]


def test_nothing_changed_is_said_so(client: TestClient) -> None:
    only_the_answer = Recipe(answer=Tell(freedom=0.7)).model_dump()
    assert lab(client, "anna", DOG, recipe=only_the_answer)["changed"] is None
    other = Recipe(pick=Pick(pieces=1)).model_dump()
    assert lab(client, "anna", DOG, recipe=other)["changed"]["recipe"] == other


def test_only_the_latest_posts_are_used(client: TestClient) -> None:
    posts = [post(f"p-{n}", f"글 {n}", f"{n}번째 글에 적은 말이다.") for n in range(MOST_TEXTS + 5)]
    view = lab(client, "anna", *posts, post("p-empty", "", " "), question="글에 적은 말")
    assert (view["n_texts"], view["left_out"]) == (MOST_TEXTS, 5)


@pytest.mark.parametrize(
    ("part", "name", "value"),
    [
        ("cut", "longest", 99),
        ("cut", "longest", 400.5),
        ("cut", "where", "page"),
        ("cut", "overlap", 4),
        ("words", "repeat", 3.1),
        ("words", "length", -0.1),
        ("meaning", "share", 101),
        ("meaning", "numbers", 65),
        ("pick", "candidates", 9),
        ("pick", "pieces", 9),
        ("pick", "variety", "50"),
        ("answer", "reads", 5000),
        ("answer", "freedom", 1.6),
        ("answer", "model", "gemma"),
    ],
)
def test_other_values_are_refused(client: TestClient, part: str, name: str, value: Any) -> None:
    recipe = START.model_dump()
    recipe[part][name] = value
    for where, body in (
        ("/v1/anna/lab/try", {"posts": [], "recipe": recipe}),
        ("/v1/lab/exam", {"recipes": [recipe]}),
    ):
        reply = client.post(where, json=body)
        assert reply.status_code == 422 and str(value) not in re.sub(r"\d+$", "", reply.text)


def test_the_exam_takes_a_few_settings_at_once(client: TestClient) -> None:
    for recipes in ([], [START.model_dump()] * 13):
        assert client.post("/v1/lab/exam", json={"recipes": recipes}).status_code == 422
    view = client.post("/v1/lab/exam", json={"recipes": [START.model_dump()]}).json()["exam"]
    assert view["scores"] == [view["base"]]


def test_an_error_does_not_say_what_was_asked(
    client: TestClient, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(*args: Any, **more: Any) -> None:
        raise ValueError("콩이 목욕")

    monkeypatch.setattr("aibw_rag.workspace.service.tried", broken)
    body = {"posts": [], "question": BATH, "recipe": START.model_dump()}
    reply = client.post("/v1/anna/lab/try", json=body)
    assert reply.status_code == 500 and "콩이" not in reply.text
    assert not any("콩이" in record.getMessage() for record in caplog.records)
