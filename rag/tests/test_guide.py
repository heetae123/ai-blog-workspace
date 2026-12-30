"""The numbers that GUIDE.md tells a beginner, and the exam on the example texts behind them."""

from __future__ import annotations

import json
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from aibw_rag import studio
from aibw_rag.api import create_app
from aibw_rag.core.config import load_experiment
from aibw_rag.core.models import METRICS_FILE, load_eval_items
from aibw_rag.core.stage import Lab
from aibw_rag.pipeline import QuerySession, run_experiment

from .conftest import LOCAL, Mini
from .test_studio import ask, make_client

EXAMPLES = Path(__file__).resolve().parents[1] / "examples"
EASY = EXAMPLES / "easy"
EXAM = EXAMPLES / "eval" / "qa-easy.jsonl"
GUIDE = EXAMPLES.parent / "GUIDE.md"
# The questions offered on the screen, with words that a right answer has.
ANSWERED = {
    "소풍은 언제 가?": "10월 16일 금요일",
    "비가 오면 소풍은 어떻게 돼?": "일주일 뒤로",
    "도서관은 몇 시에 닫아?": "저녁 8시",
    "토마토 뿌리가 썩는 이유는?": "물을 너무 자주",
}
NOT_IN_THE_TEXTS = "우주선 요금은 얼마야?"
SIZES = {"small": 100, "medium": 400, "whole": 10_000_000}  # "whole": longer than any text
SETTINGS = [
    ("small", "keyword"),
    ("medium", "keyword"),
    ("whole", "keyword"),
    ("medium", "meaning"),
    ("medium", "both"),
]


@pytest.fixture(scope="module")
def easy(tmp_path_factory: pytest.TempPathFactory) -> Iterator[TestClient]:
    root = tmp_path_factory.mktemp("easy")
    with TestClient(create_app(root / "var", root / "x", EASY), base_url=LOCAL) as client:
        yield client


@dataclass
class Exam:
    pieces: int
    right: int  # questions whose first piece has the answer
    in_five: int  # ... and those with the answer in one of the five
    read: int  # letters of the first piece, mean of all questions


@pytest.fixture(scope="module")
def exams(tmp_path_factory: pytest.TempPathFactory) -> dict[tuple[str, str], Exam]:
    """Every compared setting, run through the whole pipeline with its evaluation."""
    root = tmp_path_factory.mktemp("exams")
    lab = Lab(root / "var")
    items = load_eval_items(EXAM)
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
        found = json.loads(result.artifact.file(METRICS_FILE).read_text("utf-8"))["rerank"]
        session = QuerySession(lab, cfg)
        first = [session.ask(item.query, log=False)["reranked"][0]["text"] for item in items]
        done[size, method] = Exam(
            pieces=len(session.chunks),
            right=round(found["hit@1"] * len(items)),
            in_five=round(found["hit@5"] * len(items)),
            read=round(sum(map(len, first)) / len(items)),
        )
    return done


def in_the_guide(beginning: str) -> list[str]:
    """The other cells of the first table row of GUIDE.md that begins like this."""
    lines = GUIDE.read_text(encoding="utf-8").replace("**", "").splitlines()
    row = next(line for line in lines if line.startswith(f"| {beginning}"))
    return [cell.strip() for cell in row.strip("| ").split("|")][1:]


def test_the_table_of_the_guide(exams: dict[tuple[str, str], Exam]) -> None:
    """Chapter 7 tells why nobody has to choose a setting."""
    for size, name in (("small", "작게 (100자"), ("medium", "보통 (400자"), ("whole", "통째로 (")):
        exam = exams[size, "keyword"]
        assert in_the_guide(name) == [
            str(exam.pieces),
            f"20개 중 {exam.right}개",
            f"20개 중 {exam.in_five}개",
            f"{exam.read}자",
        ]
    # "세 방법의 성적이 똑같았습니다(셋 다 20개 중 19개)"
    assert {exam.right for (size, _), exam in exams.items() if size == "medium"} == {19}


def test_the_easy_report_card_of_the_guide(
    easy: TestClient, exams: dict[tuple[str, str], Exam]
) -> None:
    """Chapter 11: how often the blue box shows the answer, and where it is otherwise."""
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
    usual = exams["medium", "keyword"]
    assert in_the_guide("1번 조각에 답이 있음") == [f"20개 중 {usual.right}개"]
    assert in_the_guide("화면의 조각 5개 안에 답이 있음") == [f"20개 중 {usual.in_five}개"]
    assert set(elsewhere.values()) == {1, 2}  # "답은 모두 오른쪽 1번이나 2번 조각에"
    assert elsewhere["도서관은 무슨 요일에 쉬어?"] == 1  # the guide sends the reader to look


def test_every_picture_of_the_guide_is_there_and_every_picture_is_used() -> None:
    text = GUIDE.read_text(encoding="utf-8")
    folder = GUIDE.parent / "guide-images"
    used = {part.split(")")[0] for part in text.split("](guide-images/")[1:]}
    assert used == {path.name for path in folder.iterdir()}


# -- the exam --------------------------------------------------------------------------------------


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
