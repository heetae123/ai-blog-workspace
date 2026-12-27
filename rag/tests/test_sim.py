"""The numbers behind the simulation. The pictures may simplify, the numbers may not: every test
compares what the screen is given with the lab's own search, evaluation or arithmetic."""

from __future__ import annotations

import json
import random
import shutil
import threading
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from fastapi.testclient import TestClient

from aibw_rag import studio
from aibw_rag.api import create_app
from aibw_rag.core.config import load_experiment
from aibw_rag.core.models import METRICS_FILE, load_eval_items
from aibw_rag.core.stage import Lab
from aibw_rag.core.tokenize import Tokenizer
from aibw_rag.pipeline import QuerySession, run_experiment
from aibw_rag.sim import learn, search
from aibw_rag.sim.compare import SETTINGS, SIZES, settings_view

from .conftest import LOCAL, Mini
from .test_studio import ask, make_client, put, refused, state

EXAMPLES = Path(__file__).resolve().parents[1] / "examples"
EASY = EXAMPLES / "easy"
EXAM = EXAMPLES / "eval" / "qa-easy.jsonl"
GUIDE = EXAMPLES.parent / "GUIDE.md"
FIRST_QUESTION = "도서관은 몇 시에 닫아?"  # what the screen shows before anybody has asked
# The questions offered on the screen, with words that a right answer has.
ANSWERED = {
    "소풍은 언제 가?": "10월 16일 금요일",
    "비가 오면 소풍은 어떻게 돼?": "일주일 뒤로",
    FIRST_QUESTION: "저녁 8시",
    "토마토 뿌리가 썩는 이유는?": "물을 너무 자주",
}
NOT_IN_THE_TEXTS = "우주선 요금은 얼마야?"


@pytest.fixture(scope="module")
def easy(tmp_path_factory: pytest.TempPathFactory) -> Iterator[TestClient]:
    """The screen's server with the shipped example texts."""
    root = tmp_path_factory.mktemp("easy")
    with TestClient(create_app(root / "var", root / "experiments", EASY), base_url=LOCAL) as c:
        yield c


def simulate(client: TestClient, query: str) -> dict[str, Any]:
    response = client.post("/studio/simulate/search", json={"query": query})
    assert response.status_code == 200, response.text
    view: dict[str, Any] = response.json()
    return view


# -- scene "신경망이 배우는 과정" ----------------------------------------


def test_the_gradient_is_the_slope_of_the_loss() -> None:
    problem = learn.FIRST
    net = learn.Network.start(3)
    slope = learn.gradient(net, problem)

    def loss() -> float:
        return float(-np.log(net.forward(problem.shown)[1][problem.answer]))

    step = 1e-5
    for name in ("a", "b", "out", "c"):
        numbers, slopes = getattr(net, name), getattr(slope, name)
        for at in np.ndindex(numbers.shape):
            kept = numbers[at]
            numbers[at] = kept + step
            above = loss()
            numbers[at] = kept - step
            below = loss()
            numbers[at] = kept
            assert slopes[at] == pytest.approx((above - below) / (2 * step), abs=1e-8), (name, at)


@pytest.mark.parametrize("seed", [0, 1, 7, 12, 20, 2026])
def test_the_network_learns_from_any_start(seed: int) -> None:
    view = learn.learning_view(seed)
    first, last = view["history"][0], view["history"][-1]
    assert len(view["problems"]) == 105 and view["new"] == 5
    assert first["right"] <= 25  # it only guesses at first
    assert last["right"] == 105 and last["right_new"] == 5
    assert last["loss"] < first["loss"] / 3
    best = view["find"]["passages"][0]
    assert best["text"] == "강아지는 사료를 먹는다."  # found without the word 밥 in it
    assert all(row["same_words"] < 2 for row in view["find"]["passages"])


def test_the_screen_can_repeat_every_number_from_the_wires() -> None:
    """The page computes brightness and chances itself, from the rounded wires it is sent."""
    view = learn.learning_view()
    known = {tuple(triple) for triple in view["known"]}
    for moment in view["history"]:
        a, b, out, c = (np.array(moment[name]) for name in ("a", "b", "out", "c"))

        def guess(shown: list[int], wires: tuple[Any, ...] = (a, b, out, c)) -> int:
            a, b, out, c = wires
            return int((out @ np.tanh(a[shown].mean(axis=0) + b) + c).argmax())

        right = sum(tuple(sorted([x, y, guess([x, y])])) in known for x, y, _ in view["problems"])
        assert right == moment["right"], moment["solved"]


def test_what_the_screen_says_about_the_shipped_network() -> None:
    view = learn.learning_view()
    words = [w["text"] for w in view["words"]]
    group = [w["group"] for w in view["words"]]
    shown, answer = view["first"]["shown"], view["first"]["answer"]
    assert view["problems"][0] == [*shown, answer]  # the one that is solved first
    assert [view["history"][i]["solved"] for i in (0, 1, -1)] == [0, 1, 6300]

    def chances(moment: int) -> Any:
        net = view["history"][moment]
        h = np.tanh(np.array(net["a"])[shown].mean(axis=0) + np.array(net["b"]))
        z = np.array(net["out"]) @ h + np.array(net["c"])
        return np.exp(z) / np.exp(z).sum()

    before, once, after = chances(0), chances(1), chances(-1)
    assert before.argmax() != answer  # "처음에는 아무렇게나 답합니다"
    assert before[answer] < once[answer] < after[answer]  # "맞는 답은 더 밝아지고"
    assert after[answer] > 0.9

    # Where the words stand on the map: the axes are those of the network after the training.
    last = np.array(view["history"][-1]["a"])
    u, s, _ = np.linalg.svd(last - last.mean(axis=0), full_matrices=False)
    on_axes = np.abs(u * s)[:, :3]
    places = np.abs(np.array(view["history"][-1]["places"]))
    assert np.allclose(places, on_axes / on_axes.max(), atol=2e-3)

    long = last / np.linalg.norm(last, axis=1, keepdims=True)
    nearest = (long @ long.T - 3 * np.eye(len(words))).argmax(axis=1)
    odd = [(words[w], words[n]) for w, n in enumerate(nearest) if group[w] != group[n]]
    assert odd == [("잔다", "기차")]  # the mistake the screen points out


def test_the_problems_of_the_network(easy: TestClient) -> None:
    view = easy.get("/studio/simulate/learning").json()
    assert view == json.loads(json.dumps(learn.learning_view(learn.DEFAULT_SEED)))
    # The new ones really are new, in whatever order their words come, and no sentence is there
    # twice, which would count its problems twice.
    practised = [frozenset(sentence) for sentence in learn.PRACTICE]
    new = [frozenset(sentence) for sentence in learn.NEW]
    assert len(set(practised)) == len(practised) == len(view["problems"]) / 3
    assert not set(practised) & set(new)
    # Every count belongs to the moment it stands at.
    for (solved, net), moment in zip(learn.train(learn.DEFAULT_SEED), view["history"], strict=True):
        assert moment["solved"] == solved
        assert moment["right"] == learn.solved(net, learn.problems(learn.PRACTICE))
        assert moment["right_new"] == learn.solved(net, learn.new_problems())
    assert view["history"][0]["right_new"] < view["history"][-1]["right_new"]


# -- scene "답을 찾는 과정" ----------------------------------------


@pytest.mark.parametrize(
    "query", [*ANSWERED, NOT_IN_THE_TEXTS, "콩이 밥은 언제 줘요?", "ㅋㅋㅋ", "???"]
)
def test_the_blocks_are_the_scores_of_the_search(easy: TestClient, query: str) -> None:
    tokenizer = Tokenizer()
    view = simulate(easy, query)
    assert view["n_texts"] == 8 and view["n_pieces"] == len(view["pieces"]) == 16
    for piece in view["pieces"]:
        assert len(piece["parts"]) == len(view["words"])
        assert piece["score"] == pytest.approx(sum(piece["parts"]), abs=0.002 * len(view["words"]))
        assert (piece["rank"] is not None) == (piece["score"] > 0)
    ranked = sorted((p for p in view["pieces"] if p["rank"]), key=lambda p: p["rank"])
    assert [p["rank"] for p in ranked] == list(range(1, len(ranked) + 1))
    assert ranked == sorted(ranked, key=lambda p: -p["score"])
    assert view["n_matched"] == len(ranked)
    # Counted from the texts, not from the scores: a word is in a piece if they share a letter-cut.
    cuts = [set(tokenizer.tokenize(piece["body"])) for piece in view["pieces"]]
    for w, word in enumerate(view["words"]):
        holding = [bool(cut & set(word["cut"])) for cut in cuts]
        assert word["n_pieces"] == sum(holding)
        assert [p["parts"][w] > 0 for p in view["pieces"]] == holding


def test_the_scores_are_those_of_a_normal_question(exams: dict[tuple[str, str], Exam]) -> None:
    session = exams["medium", "keyword"].session
    for query in ANSWERED:
        trace = session.ask(query, log=False)
        view = search.search_view(session, trace)
        shown = {(view["texts"][p["text"]]["name"], p["body"]): p["score"] for p in view["pieces"]}
        for hit in trace["retrieved"]:
            chunk = session.chunks[hit["chunk_id"]]
            assert shown[chunk.source_path, chunk.text] == pytest.approx(hit["score"], abs=1e-3)


def test_the_sheets_carry_the_texts_as_they_are(easy: TestClient) -> None:
    view = simulate(easy, FIRST_QUESTION)
    texts = {p.name: p.read_text(encoding="utf-8") for p in EASY.iterdir()}
    assert [t["name"] for t in view["texts"]] == sorted(texts)
    for text in view["texts"]:
        assert "".join(text["opening"].split()) in "".join(texts[text["name"]].split())
    before: dict[str, Any] | None = None
    for piece in view["pieces"]:
        name = view["texts"][piece["text"]]["name"]
        assert "".join(piece["body"].split()) in "".join(texts[name].split())
        if before is not None and before["text"] == piece["text"]:
            assert piece["number"] == before["number"] + 1
            repeated = piece["body"][slice(*piece["repeated"])]
            assert repeated and before["body"].endswith(repeated.rstrip())
        else:
            assert piece["number"] == 1 and piece["repeated"] == [0, 0]
        assert piece["above"] is None  # these texts have no headings
        before = piece


def test_the_marker_only_touches_what_the_question_shares(easy: TestClient) -> None:
    tokenizer = Tokenizer()
    view = simulate(easy, FIRST_QUESTION)
    for piece in view["pieces"]:
        last = 0
        for start, end, w in piece["marks"]:
            assert last <= start < end <= len(piece["body"])
            last = end
            found = set(tokenizer.tokenize(piece["body"][start:end]))
            assert found & set(view["words"][w]["cut"]), piece["body"][start:end]
        assert {w for *_, w in piece["marks"]} == {w for w, p in enumerate(piece["parts"]) if p > 0}


def test_letters_two_words_share_belong_to_the_first(easy: TestClient) -> None:
    view = simulate(easy, "소풍 소풍은 언제 가?")
    first, second = view["words"][0], view["words"][1]
    assert set(first["cut"]) < set(second["cut"])
    touched = {w for piece in view["pieces"] for *_, w in piece["marks"]}
    marked = {
        piece["body"][start:end]
        for piece in view["pieces"]
        for start, end, w in piece["marks"]
        if w == 0
    }
    assert 0 in touched and "소풍" in marked
    for piece in view["pieces"]:
        for start, end, w in piece["marks"]:
            assert w != 1 or not piece["body"][start:end].startswith("소풍")


def test_looking_leaves_no_trace(mini: Mini) -> None:
    """The history is for questions somebody asked, not for every look at a picture."""
    with make_client(mini, EASY) as client:
        simulate(client, FIRST_QUESTION)
        client.get("/studio/simulate/settings")
        assert Lab(mini.data_dir).registry.list_queries() == []
        assert ask(client, FIRST_QUESTION).status_code == 200
        assert len(Lab(mini.data_dir).registry.list_queries()) == 1


def test_the_cards_lead_to_the_pieces_with_their_letters(easy: TestClient) -> None:
    tokenizer = Tokenizer()
    view = simulate(easy, FIRST_QUESTION)
    assert 2 <= len(view["cards"]) <= search.MAX_CARDS < view["n_entries"]
    assert len({card["text"] for card in view["cards"]}) == len(view["cards"])
    for card in view["cards"]:
        holding = [
            i for i, p in enumerate(view["pieces"]) if card["text"] in tokenizer.tokenize(p["body"])
        ]
        assert card["pieces"] == holding and card["n_pieces"] == len(holding)
    asked = [card["word"] for card in view["cards"] if card["word"] is not None]
    assert asked == [w for w, word in enumerate(view["words"]) if word["n_pieces"]]


@pytest.mark.parametrize("query", ANSWERED)
def test_the_answer_is_copied_from_the_quoted_piece(easy: TestClient, query: str) -> None:
    view = simulate(easy, query)
    body = view["pieces"][view["quote"]["piece"]]["body"]
    copied = [body[start:end].strip() for start, end in view["quote"]["parts"]]
    assert " ".join(copied).split() == view["answer"]["text"].split()
    assert not view["answer"]["abstained"] and view["answer"]["missing_words"] == []


def test_a_word_that_is_nowhere_ends_in_a_refusal(easy: TestClient) -> None:
    view = simulate(easy, NOT_IN_THE_TEXTS)
    assert view["answer"]["abstained"] and view["quote"] is None
    assert sorted(view["answer"]["missing_words"]) == ["요금은", "우주선"]
    nothing = simulate(easy, "???")
    assert nothing["words"] == [] and nothing["quote"] is None and nothing["answer"]["abstained"]


def test_positions_belong_to_the_tokens() -> None:
    """``spans`` is ``tokenize`` with places, also for odd text."""
    tokenizer = Tokenizer()
    texts = [p.read_text(encoding="utf-8") for p in EASY.iterdir()]
    texts += [
        "",
        "ＦＵＬＬ 폭 ①②",
        "가\u0301 나",
        "각",
        "e\u0301clair 카페",
        "a\u200bb 도서관은\n\n도서관",
        "소풍이 취소됐다 ㅠㅅㅠ 그래서 영화를 봤다",
        "🐶🐶 두부는 밥을 🍚 먹는다",
    ]
    pick = random.Random(5)
    letters = "가나다 도서관은abC1２ㅋ.\n①é\u0301각-_"
    texts += ["".join(pick.choices(letters, k=30)) for _ in range(300)]
    for text in texts:
        spans = tokenizer.spans(text)
        # A word whose letters change places when they are put in order has no places rather than
        # wrong ones; nothing else is left out.
        expected = [
            token
            for word in text.split()
            if len(tokenizer.spans(word)) == len(tokenizer.tokenize(word))
            for token in tokenizer.tokenize(word)
        ]
        assert [token for token, *_ in spans] == expected, repr(text)
        for token, start, end in spans:
            assert token in tokenizer.tokenize(text[start:end]), (token, repr(text[start:end]))
            assert not text[start].isspace() and not text[end - 1].isspace()
    whole = [p.read_text(encoding="utf-8") for p in EASY.iterdir()]
    for text in [*whole, "소풍이 취소됐다 ㅠㅅㅠ 그래서 영화를 봤다", "🐶🐶 두부는 밥을 🍚 먹는다"]:
        assert len(tokenizer.spans(text)) >= len(tokenizer.tokenize(text)) - 3, text


def test_a_long_library_is_drawn_in_part_but_counted_whole(mini: Mini) -> None:
    with make_client(mini, None) as client:
        for n in range(30):
            text = "\n\n".join(
                f"{n}번 글의 {k}번째 문단입니다. 선인장은 물을 적게 줍니다." * 6 for k in range(12)
            )
            assert put(client, f"글 {n:02}.txt", text).status_code == 200
        assert put(client, "정답.txt", "두꺼비는 밤에 운다.").status_code == 200
        view = simulate(client, "두꺼비는 언제 울어?")
        common = simulate(client, "선인장은 물을 얼마나 주나요?")
    assert view["source"] == "mine" and view["n_texts"] == 31 and view["n_pieces"] > 31
    assert len(view["texts"]) == search.MAX_TEXTS and len(view["pieces"]) == search.MAX_PIECES
    best = next(p for p in view["pieces"] if p["rank"] == 1)
    assert view["texts"][best["text"]]["name"] == "정답.txt"  # what is found is always drawn
    assert view["quote"] is not None and view["pieces"][view["quote"]["piece"]] == best
    assert common["n_matched"] == max(word["n_pieces"] for word in common["words"])
    assert common["n_matched"] > len(common["pieces"])  # counted in the library, not the picture
    # The same for a card: only the text about the toad does not have it.
    (card,) = [card for card in common["cards"] if card["text"] == "선인"]
    assert card["n_pieces"] == common["n_pieces"] - 1 > len(card["pieces"])


# -- scene "설정을 바꾸면" ----------------------------------------


@dataclass
class Exam:
    session: QuerySession
    metrics: dict[str, Any]  # of the official evaluation stage


@pytest.fixture(scope="module")
def exams(tmp_path_factory: pytest.TempPathFactory) -> dict[tuple[str, str], Exam]:
    """Every compared setting, run through the whole pipeline with its evaluation."""
    root = tmp_path_factory.mktemp("exams")
    lab = Lab(root / "var")
    done = {}
    for size, method in SETTINGS:
        name = f"{size}-{method}"
        path = root / f"{name}.toml"
        path.write_text(
            f'name = "{name}"\ndescription = "{name}"\n\n'
            f'[corpus]\ndir = "{EASY.as_posix()}"\ninclude = ["**/*"]\n\n'
            f'[eval]\npath = "{EXAM.as_posix()}"\n\n'
            f"{studio._SENTENCE_CHUNKS.format(max_chars=SIZES[size])}\n{studio._SEARCH[method]}\n"
            '[rerank]\nkind = "none"\ntop_n = 5\n\n[generate]\nkind = "extractive"\n\n'
            "[evaluate]\nks = [1, 5]\n",
            encoding="utf-8",
        )
        cfg = load_experiment(path)
        run = run_experiment(lab, cfg)
        result = run.result("evaluate")
        assert run.ok and result is not None and result.artifact is not None
        metrics = json.loads(result.artifact.file(METRICS_FILE).read_text("utf-8"))
        done[size, method] = Exam(QuerySession(lab, cfg), metrics)
    return done


def test_the_exam_agrees_with_the_official_evaluation(
    exams: dict[tuple[str, str], Exam], easy: TestClient
) -> None:
    items = load_eval_items(EXAM)
    view = settings_view({pair: exam.session for pair, exam in exams.items()}, items)
    for row in view["settings"]:
        official = exams[row["size"], row["method"]].metrics["rerank"]
        assert row["right"] / len(items) == pytest.approx(official["hit@1"])
        assert row["in_five"] / len(items) == pytest.approx(official["hit@5"])
    assert easy.get("/studio/simulate/settings").json() == json.loads(json.dumps(view))


def test_what_the_screen_says_about_the_settings(easy: TestClient) -> None:
    view = easy.get("/studio/simulate/settings").json()
    rows = {(row["size"], row["method"]): row for row in view["settings"]}
    assert (SIZES["small"], SIZES["medium"]) == (100, 400)  # "100자쯤", "400자쯤"
    assert len(view["pieces"]["whole"]) == len(view["texts"]) == 8  # "자르지 않았습니다"
    assert all(len(p["body"]) <= 400 for p in view["pieces"]["medium"])
    small, medium, whole = (rows[size, "keyword"] for size in ("small", "medium", "whole"))
    # "그래서 ‘보통’": fewer found with small pieces, nothing gained by reading whole texts.
    assert small["right"] < medium["right"] and whole["right"] <= medium["right"]
    assert small["read"] < medium["read"] and whole["read"] > 1.5 * medium["read"]
    # Every method finds as many; if that changes, the last sentence of the step has to change.
    assert len({row["right"] for (size, _), row in rows.items() if size == "medium"}) == 1
    # The question the scene opens with: the small piece with the answer lost the word for it.
    q = next(
        i
        for i, one in enumerate(view["questions"])
        if one["text"] == "떡볶이 양념은 어떻게 만들어?"
    )
    assert [row["results"][q]["rank"] for row in (small, medium, whole)] == [3, 1, 1]
    (quote,) = view["questions"][q]["quotes"]
    holding = [p["body"] for p in view["pieces"]["small"] if quote in p["body"]]
    assert holding and not any("떡볶이" in body for body in holding)
    for row in rows.values():
        read = []
        for question, result in zip(view["questions"], row["results"], strict=True):
            first = view["pieces"][row["size"]][result["first"]]["body"]
            read.append(len(first))
            assert (result["rank"] == 1) == any(quote in first for quote in question["quotes"])
        assert row["read"] == round(sum(read) / len(read))  # of the piece that came first


def test_the_exam_is_fair() -> None:
    """Every sentence of the key is in its text word for word, and stands in no other text."""
    texts = {p.name: p.read_text(encoding="utf-8") for p in EASY.iterdir()}
    items = load_eval_items(EXAM)
    assert len({item.query for item in items}) == len(items) == 20
    asked = {spec.source_path for item in items for spec in item.evidence}
    assert asked == set(texts)  # about every one of the texts
    for item in items:
        assert item.answerable and item.evidence
        # Several sentences are several right answers to one question, not several to find.
        assert len({spec.group for spec in item.evidence}) == 1
        for spec in item.evidence:
            holding = [name for name, text in texts.items() if spec.quote in text]
            assert holding == [spec.source_path]


def test_the_questions_with_several_right_sentences() -> None:
    """A wrong sentence in the key would go unnoticed: it only makes a setting look better."""
    several = {
        item.query: [spec.quote for spec in item.evidence]
        for item in load_eval_items(EXAM)
        if len(item.evidence) > 1
    }
    assert several == {
        "떡볶이를 덜 맵게 하려면?": [
            "매운 것을 못 먹으면 고추장을 한 숟가락으로 줄이고 케첩을 넣습니다.",
            "우유나 달걀을 함께 먹으면 덜 맵습니다.",
        ],
        "도서관은 몇 시에 닫아?": [
            "도서관은 아침 9시에 열고 저녁 8시에 닫습니다.",
            "토요일과 일요일에는 저녁 5시에 닫습니다.",
        ],
        "비행기는 몇 시에 떠나?": [
            "비행기는 김포공항에서 아침 10시에 떠난다.",
            "집에 오는 비행기는 오후 5시에 떠난다.",
        ],
    }


def test_the_comparison_is_made_anew_when_something_changed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder, exam = tmp_path / "easy", tmp_path / "eval" / "qa-easy.jsonl"
    shutil.copytree(EASY, folder)
    exam.parent.mkdir()
    shutil.copyfile(EXAM, exam)
    counted: list[int] = []
    real = studio.settings_view

    def counting(*args: Any, **kwargs: Any) -> Any:
        counted.append(1)
        return real(*args, **kwargs)

    monkeypatch.setattr(studio, "settings_view", counting)
    with TestClient(create_app(tmp_path / "var", tmp_path / "x", folder), base_url=LOCAL) as client:

        def compared() -> dict[str, Any]:
            response = client.get("/studio/simulate/settings")
            assert response.status_code == 200, response.text
            view: dict[str, Any] = response.json()
            return view

        first = compared()
        assert compared() == first and len(counted) == 1  # kept, because nothing changed
        lines = exam.read_text(encoding="utf-8").splitlines()
        exam.write_text("\n".join(lines[:-1]) + "\n", encoding="utf-8")
        shorter = compared()
        assert len(shorter["questions"]) == len(first["questions"]) - 1 and len(counted) == 2
        with min(folder.iterdir()).open("a", encoding="utf-8") as text:
            text.write("\n\n덧붙인 문장입니다.\n")
        longer = compared()
        assert len(counted) == 3
        assert any("덧붙인 문장입니다." in p["body"] for p in longer["pieces"]["whole"])


def in_the_guide(beginning: str) -> list[str]:
    """The other cells of the first table row of GUIDE.md that begins like this."""
    lines = GUIDE.read_text(encoding="utf-8").replace("**", "").splitlines()
    row = next(line for line in lines if line.startswith(f"| {beginning}"))
    return [cell.strip() for cell in row.strip("| ").split("|")][1:]


def test_the_table_of_the_guide(easy: TestClient) -> None:
    """GUIDE.md chapter 7 tells why nobody has to choose a setting."""
    view = easy.get("/studio/simulate/settings").json()
    for size, name in (("small", "작게 (100자"), ("medium", "보통 (400자"), ("whole", "통째로 (")):
        (row,) = [r for r in view["settings"] if (r["size"], r["method"]) == (size, "keyword")]
        assert in_the_guide(name) == [
            str(len(view["pieces"][size])),
            f"20개 중 {row['right']}개",
            f"20개 중 {row['in_five']}개",
            f"{row['read']}자",
        ]


def test_the_easy_report_card_of_the_guide(easy: TestClient) -> None:
    """GUIDE.md chapter 11: how often the blue box shows the answer, and where it is otherwise."""
    assert easy.post("/studio/prepare", json={}).status_code == 200
    right, elsewhere = 0, {}
    for item in load_eval_items(EXAM):
        quotes = [spec.quote for spec in item.evidence]
        shown = easy.post("/studio/ask", json={"query": item.query}).json()
        if any(quote in shown["answer"]["text"] for quote in quotes):
            right += 1
        else:
            elsewhere[item.query] = next(
                piece["rank"]
                for piece in shown["evidence"]
                if any(quote in piece["text"] for quote in quotes)
            )
    assert (right, len(elsewhere)) == (14, 6)
    assert in_the_guide("파란 칸에 바로 답이 되는 문장이 나옴") == [f"20개 중 {right}개"]
    settings = easy.get("/studio/simulate/settings").json()["settings"]
    (usual,) = [row for row in settings if (row["size"], row["method"]) == ("medium", "keyword")]
    assert in_the_guide("1번 조각에 답이 있음") == [f"20개 중 {usual['right']}개"]
    assert in_the_guide("화면의 조각 5개 안에 답이 있음") == [f"20개 중 {usual['in_five']}개"]
    assert set(elsewhere.values()) == {1, 2}  # "답은 모두 오른쪽 1번이나 2번 조각에"
    assert elsewhere["도서관은 무슨 요일에 쉬어?"] == 1  # the guide sends the reader to look


def test_without_an_exam_there_is_nothing_to_compare(mini: Mini) -> None:
    with make_client(mini, mini.experiments_dir / "corpus") as client:
        refused(client.get("/studio/simulate/settings"), 409, "NO_EXAM")
    with make_client(mini, None) as client:
        refused(client.get("/studio/simulate/settings"), 409, "NO_EXAM")


# -- the questions offered on the screen ---------------------------------------------------------


@pytest.mark.parametrize("method", ["keyword", "meaning", "both"])
def test_the_example_questions_keep_their_promise(mini: Mini, method: str) -> None:
    script = (studio.WEB_DIR / "app.js").read_text(encoding="utf-8")
    assert all(f'"{question}"' in script for question in (*ANSWERED, NOT_IN_THE_TEXTS))
    with make_client(mini, EASY) as client:
        client.post("/studio/settings", json={"method": method})
        assert client.post("/studio/prepare").status_code == 200
        for question, words in ANSWERED.items():
            answer = ask(client, question).json()["answer"]
            assert words in answer["text"] and not answer["abstained"], answer
        assert ask(client, NOT_IN_THE_TEXTS).json()["answer"]["abstained"]


# -- the routes ------------------------------------------------------------------------------------


def test_the_first_look_needs_no_preparation(mini: Mini) -> None:
    with make_client(mini, EASY) as client:
        assert state(client)["status"] == "needs_prepare"
        view = simulate(client, FIRST_QUESTION)
        assert view["source"] == view["chosen"] == "example"
        assert state(client)["status"] == "ready"  # it was really prepared
        assert ask(client, FIRST_QUESTION).json()["answer"] == view["answer"]
        client.post("/studio/settings", json={"source": "mine"})
        # Nothing of one's own yet: the examples, and the screen can say why.
        assert simulate(client, FIRST_QUESTION) == {**view, "chosen": "mine"}
        put(client, "내 글.txt", "두꺼비는 밤에 운다.")
        own = simulate(client, "두꺼비는 언제 울어?")
        assert own["source"] == own["chosen"] == "mine"
        assert own["answer"]["text"] == "두꺼비는 밤에 운다."


@pytest.mark.parametrize(
    "body",
    [
        {"query": ""},
        {"query": "  "},
        {"query": 3},
        {"query": "가" * 201},
        {"query": "가", "top_k": 3},
    ],
)
def test_bad_simulation_requests(easy: TestClient, body: dict[str, Any]) -> None:
    refused(easy.post("/studio/simulate/search", json=body), 422, "INVALID_REQUEST")


def test_another_page_cannot_make_the_lab_work(easy: TestClient) -> None:
    """A page on the web could not read the answer, but it could keep the computer busy."""
    for path in ("learning", "settings"):
        for site, status in (("cross-site", 403), ("same-origin", 200), ("none", 200)):
            answer = easy.get(f"/studio/simulate/{path}", headers={"Sec-Fetch-Site": site})
            assert answer.status_code == status, (path, site)
    # A link to the screen from elsewhere still opens it.
    assert easy.get("/", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 200


def test_simulations_are_as_local_as_the_rest(easy: TestClient) -> None:
    body = {"query": FIRST_QUESTION}
    for headers in ({"Origin": "https://evil.example"}, {"Host": "evil.example"}):
        response = easy.post("/studio/simulate/search", json=body, headers=headers)
        assert response.status_code in (400, 403, 421), response.text
    assert (
        easy.get("/studio/simulate/settings", headers={"Host": "evil.example"}).status_code >= 400
    )


@pytest.fixture
def held(monkeypatch: pytest.MonkeyPatch) -> Iterator[tuple[threading.Event, threading.Event]]:
    """Every run stops when it starts until it is released: (started, release)."""
    started, release = threading.Event(), threading.Event()
    real = studio.run_experiment

    def slow(*args: Any, **kwargs: Any) -> Any:
        started.set()
        assert release.wait(30)
        return real(*args, **kwargs)

    monkeypatch.setattr(studio, "run_experiment", slow)
    yield started, release
    release.set()


def in_background(client: TestClient, method: str, path: str) -> tuple[threading.Thread, list[int]]:
    codes: list[int] = []
    worker = threading.Thread(target=lambda: codes.append(client.request(method, path).status_code))
    worker.start()
    return worker, codes


def test_a_simulation_and_a_preparation_take_turns(
    mini: Mini, held: tuple[threading.Event, threading.Event]
) -> None:
    """Nobody asked for the run behind the page, so it must not look like a preparation: the
    wizard stays as it was, and a preparation started meanwhile waits instead of failing."""
    started, release = held
    with make_client(mini, EASY) as client:
        first = in_background(client, "GET", "/studio/simulate/settings")
        assert started.wait(30)
        assert state(client)["status"] == "needs_prepare"  # not "busy"
        second = in_background(client, "GET", "/studio/simulate/settings")
        prepare = in_background(client, "POST", "/studio/prepare")
        prepare[0].join(0.5)
        assert not first[1] and not second[1] and not prepare[1]
        release.set()
        for worker, codes in (first, second, prepare):
            worker.join(60)
            assert codes == [200]
        assert state(client)["status"] == "ready"


def test_a_simulation_gives_up_when_a_preparation_takes_long(
    mini: Mini, held: tuple[threading.Event, threading.Event], monkeypatch: pytest.MonkeyPatch
) -> None:
    started, release = held
    monkeypatch.setattr(studio, "_SIMULATE_WAIT", 0.05)
    with make_client(mini, EASY) as client:
        worker, codes = in_background(client, "POST", "/studio/prepare")
        assert started.wait(30)
        assert state(client)["status"] == "busy"
        refused(client.get("/studio/simulate/settings"), 409, "BUSY")
        refused(client.post("/studio/simulate/search", json={"query": FIRST_QUESTION}), 409, "BUSY")
        assert client.get("/studio/simulate/learning").status_code == 200  # needs no turn
        release.set()
        worker.join(60)
        assert codes == [200]
