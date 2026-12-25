"""What the simulation screens say and draw, and how they are used. The panels, the scenes and the
page around them are made by the modules the browser loads (``screen.mjs`` runs them in Node);
everything they claim or show is compared with the texts and with sums made here."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tomllib
from collections.abc import Callable, Iterator, Sequence
from itertools import combinations
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from fastapi.testclient import TestClient

from aibw_rag import studio
from aibw_rag.api import create_app
from aibw_rag.core.models import load_eval_items
from aibw_rag.core.tokenize import Tokenizer
from aibw_rag.sim import learn
from aibw_rag.stages import chunk

from .conftest import LOCAL, Mini
from .test_parse import make_pdf
from .test_sim import ANSWERED, EASY, EXAM, GUIDE, NOT_IN_THE_TEXTS, simulate
from .test_studio import make_client, put

NODE = shutil.which("node")
GREY, OTHERS = "#8a93a6", "#a9825a"  # a word that is nowhere; the ninth word and those after it

Screen = Callable[..., list[dict[str, Any]]]


@pytest.fixture(scope="module")
def screen() -> Screen:
    if NODE is None:
        if os.environ.get("CI"):
            pytest.fail("these tests need Node")
        pytest.skip("these tests need Node")

    def run(*jobs: dict[str, Any]) -> list[dict[str, Any]]:
        done = subprocess.run(
            [NODE, str(Path(__file__).with_name("screen.mjs")), studio.WEB_DIR.as_uri() + "/"],
            input=json.dumps(jobs),
            capture_output=True,
            encoding="utf-8",
            timeout=60,
        )
        assert done.returncode == 0, done.stderr
        results: list[dict[str, Any]] = json.loads(done.stdout)
        return results

    return run


@pytest.fixture(scope="module")
def easy(tmp_path_factory: pytest.TempPathFactory) -> Iterator[TestClient]:
    root = tmp_path_factory.mktemp("easy")
    with TestClient(create_app(root / "var", root / "experiments", EASY), base_url=LOCAL) as c:
        yield c


def said(step: dict[str, Any]) -> str:
    return " ".join(step["lines"])


def cards_of(text: str) -> set[str]:
    """How a text is cut, written once more from what the screen says about it: of Hangul the
    first letter of a word and every two letters side by side; numbers and other words whole."""
    cards: set[str] = set()
    for word in re.findall(r"[가-힣]+|[a-z0-9]+", text.lower()):
        if word[0] < "가":
            cards.add(word)
        else:
            cards |= {word[0], *(word[i : i + 2] for i in range(len(word) - 1))}
    return cards


def follows(panel: Sequence[str], *words: str) -> bool:
    """Whether the panel shows these texts one right after the other."""
    n = len(words)
    return any(tuple(panel[i : i + n]) == words for i in range(len(panel) - n + 1))


# -- words -----------------------------------------------------------------------------------------


def test_particles_and_numbers(screen: Screen) -> None:
    fits = {
        ("밥", "을/를"): "밥을",
        ("소풍은", "은/는"): "소풍은은",
        ("콩이", "은/는"): "콩이는",
        ("서울", "으로/로"): "서울로",
        ("집", "으로/로"): "집으로",
        ("소풍", "이라는/라는"): "소풍이라는",
        ("2026", "은/는"): "2026은",  # 이천이십육
        ("7", "으로/로"): "7로",  # 칠
        ("9", "이/가"): "9가",
        ("10", "과/와"): "10과",
        ("Docker", "은/는"): "Docker은(는)",  # nobody knows how it is read
        ("ㅋㅋ", "을/를"): "ㅋㅋ을(를)",
    }
    points = {
        12.4: "12점",
        9.94: "9.9점",
        0.94: "0.9점",
        0.05: "0.1점",
        0.0123: "0.01점",
        0: "0.0점",
    }
    percent = {1: "100%", 0.9996: "99.9%", 0.98: "98%", 0.042: "4.2%", 0.0001: "0%"}
    (done,) = screen(
        {
            "job": "words",
            "particles": list(fits),
            "points": list(points),
            "percent": list(percent),
        }
    )
    assert done["particles"] == list(fits.values())
    assert done["points"] == list(points.values())
    assert done["percent"] == list(percent.values())


def test_a_line_is_not_broken_inside_a_word(screen: Screen) -> None:
    """A browser may break ‘밥’이라는 after the quote; an invisible joiner (here: |) forbids it."""
    joined = {
        "‘밥’이라는 글자": "‘밥’|이라는 글자",
        "맞는 답은 4.2%밖에 안 됩니다.": "맞는 답은 4.2%|밖에 안 됩니다.",
        "조각을 더 크게(800자쯤) 자릅니다": "조각을 더 크게|(800자쯤) 자릅니다",
        "“강아지 밥”이라고 물으면": "“강아지 밥”|이라고 물으면",
        "‘준비하기’ 화면": "‘준비하기’ 화면",
        "소풍은 언제 가?": "소풍은 언제 가?",
    }
    (done,) = screen({"job": "joined", "texts": list(joined)})
    assert done == list(joined.values())
    # The first page has to work without modules, so it has a copy of its own.
    copies = [
        re.search(
            r"const glued = (\(value\) => \{.*?\n\});", path.read_text(encoding="utf-8"), re.S
        )
        for path in (studio.WEB_DIR / "app.js", studio.WEB_DIR / "sim" / "text.js")
    ]
    assert copies[0] and copies[1] and copies[0][1] == copies[1][1]


# -- scene "답을 찾는 과정" ----------------------------------------

LONG = "비가 많이 오는 날에도 콩이가 아침 저녁으로 산책을 두 번 나가야 하는지 알려 줘"
QUESTIONS = [*ANSWERED, NOT_IN_THE_TEXTS, LONG, "밥", "밥까지 줘?", "뭐 해?", "???", "뷁"]
QUESTIONS += ["숙소에서 고기를 구워 먹어도 돼?", "GPT-4는 몇 시에 자?"]
QUESTIONS += ["빛?", "색?", "돼", "용돈은 언제 받나요?", "멀미약은 누가 챙기나요?"]
QUESTIONS += ["9시에 뭐 해?", "3학년과 4학년은?", "우주선은 몇 시에 닫아?"]
QUESTIONS += ["떡은 물에 몇 분 담가 둬?", "도서관 문 9시에 열어?", "분?", "밥 언제 줘?"]


def test_what_the_search_screen_says(screen: Screen, easy: TestClient) -> None:
    questions = QUESTIONS + [item.query for item in load_eval_items(EXAM)]
    views = [simulate(easy, question) for question in questions]
    bodies = [piece["body"] for piece in views[0]["pieces"]]
    pieces = [cards_of(body) for body in bodies]
    written = {word for body in bodies for word in re.findall("[가-힣]+", body)}
    reasons, overlaps, buried = set(), {}, {}
    done = screen(*({"job": "search", "view": view} for view in views))
    for question, view, screened in zip(questions, views, done, strict=True):
        steps, colors = screened["steps"], screened["colors"]
        cut = {
            word["text"]: cards_of(raw)
            for word, raw in zip(
                view["words"], (w for w in question.split() if cards_of(w)), strict=True
            )
        }
        holding = {text: sum(bool(own & piece) for piece in pieces) for text, own in cut.items()}
        matched = sum(any(own & piece for own in cut.values()) for piece in pieces)

        # 4: every word with its number of pieces and a colour nobody can mix up
        for text, n in holding.items():
            assert follows(steps[3]["panel"], text, *_cut_and_count(view, text, n)), (question, n)
        found = [color for color, n in zip(colors, holding.values(), strict=True) if n]
        assert GREY not in found and len(set(found[:8])) == len(found[:8])
        assert set(found[8:]) <= {OTHERS} and OTHERS not in found[:8]
        nowhere = [text for text, n in holding.items() if not n]
        assert ("회색인" in said(steps[3])) == bool(nowhere)
        assert all(f"‘{text}’" in said(steps[3]) for text in nowhere)
        folded = f"앞의 8개에만 색을 하나씩 줬습니다. 나머지 {len(found) - 8}개는"
        assert (folded in said(steps[3])) == (len(found) > 8)
        # A question of one letter does not find a word that has the letter farther inside, and
        # the reader who can see that word is told; in a longer question nobody looks for it.
        inside = {
            letter: {word for word in written if word.find(letter) > 0}
            for letter in cut
            if len(cut) == 1 and re.fullmatch("[가-힣]", letter)
        }
        told = re.search(r"‘(.)’ 카드로는 글에 있는 ‘([^’]+)’[을를] 찾지 못합니다", said(steps[3]))
        assert bool(told) == any(inside.values())
        if told:
            assert told[2] in inside[told[1]] and told[1] not in cards_of(told[2])
            buried[question] = told[2]

        # 5: how many pieces get the marker
        if matched:
            assert f"조각 {matched}개에 형광펜을 칠합니다" in said(steps[4])
        else:
            assert "똑같은 카드가 하나도 없습니다" in said(steps[4])

        # 6: a remark when all the towers are low
        highest = max(piece["score"] for piece in view["pieces"])
        assert ("점수가 모두 아주 낮습니다" in said(steps[5])) == (0 < highest < 0.1)

        # 7 and 8: the pieces taken out, and the reason for an answer or for none
        answer = view["answer"]
        ranked = sorted((p["rank"], i) for i, p in enumerate(view["pieces"]) if p["rank"])
        assert screened["best"] == [i for _, i in ranked[:5]]
        last = said(steps[7])
        for word in answer["missing_words"]:
            assert f"‘{word}’" in last and not any(word in p["body"] for p in view["pieces"])
        # The marker was used for a word that is nowhere: only some of its letters are there.
        told = re.search(r"‘([^’]+)’(?:이라는|라는) 글자가 겹쳤을 뿐, ‘([^’]+)’", last)
        if told:
            strokes = {p["body"][s:e] for p in view["pieces"] for s, e, _ in p["marks"]}
            assert answer["abstained"] and told[1] in strokes
            assert told[2] in answer["missing_words"] and told[1] not in answer["missing_words"]
            overlaps[question] = told[2]
        if not answer["abstained"]:
            rank = view["pieces"][view["quote"]["piece"]]["rank"]
            assert f"이번에는 {rank}등 조각에서 멈췄습니다" in last
            doubtful = bool(answer["missing_words"])
            assert ("글에 없는 말이라 답이 틀릴 수 있습니다" in last) == doubtful
            assert ("낱말만 맞춰 고른 답이라 틀릴 수 있습니다" in last) == (not doubtful)
            reasons.add("answered with a doubt" if doubtful else "answered")
        elif answer["missing_words"]:
            reasons.add("missing")
        elif matched:
            assert "고르지 못했습니다" in last and "하나도 없습니다" not in last
            reasons.add("nothing to copy")
        else:
            assert "똑같은 카드가 하나도 없었습니다" in last
            reasons.add("nothing shared")
        names = [
            f"{view['texts'][view['pieces'][i]['text']]['name'].rsplit('.', 1)[0]} · "
            + (
                "첫 번째"
                if view["pieces"][i]["number"] == 1
                else f"{view['pieces'][i]['number']}번째"
            )
            for i in screened["best"]
        ]
        assert [f"{name} 조각" in "".join(steps[6]["panel"]) for name in names] == [True] * len(
            names
        )
    assert len(reasons) == 5  # every way to end was seen
    assert overlaps[NOT_IN_THE_TEXTS] == "우주선"  # 우 of 우리, in more pieces than 요 of 요리
    assert {"빛?", "색?", "밥", "돼"} <= set(buried)


def test_where_a_card_of_one_letter_comes_from(screen: Screen, easy: TestClient) -> None:
    """What is said about it, against every stroke of the highlighter that is one letter long."""
    views = [simulate(easy, question) for question in QUESTIONS]
    done = screen(*({"job": "search", "view": view} for view in views))
    told = [line for one in done for line in one["steps"][3]["lines"] if "한 글자 카드는" in line]
    rule = "한 글자 카드는 낱말의 맨 앞 글자나, 숫자·영어 바로 뒤의 글자로만 만듭니다."
    assert told and all(rule in line for line in told)
    before = {
        body[start - 1 : start]
        for view in views
        for body, marks in ((piece["body"], piece["marks"]) for piece in view["pieces"])
        for start, end, _ in marks
        if end - start == 1 and re.fullmatch("[가-힣]", body[start:end])
    }
    assert not any(re.fullmatch("[가-힣]", letter) for letter in before)
    assert " " in before and any(letter.isdigit() for letter in before)  # 10분
    cards = [Tokenizer().tokenize(text) for text in ("아침밥", "10분", "A반", "9시에")]
    assert ["밥" in cards[0], "분" in cards[1], "반" in cards[2]] == [False, True, True]
    assert f"'9시에'는 {', '.join(f"'{card}'" for card in cards[3])}가 됩니다" in (
        GUIDE.read_text(encoding="utf-8")
    )


def _cut_and_count(view: dict[str, Any], text: str, n: int) -> tuple[str, ...]:
    if not n:
        return ("똑같은 카드 없음",)
    cut = next(word["cut"] for word in view["words"] if word["text"] == text)
    return " · ".join(cut), f"{n}조각"


def test_the_marker_is_not_said_to_mix_up_a_word_with_itself(
    screen: Screen, easy: TestClient, mini: Mini
) -> None:
    questions = [*QUESTIONS, *(item.query for item in load_eval_items(EXAM))]
    views = [simulate(easy, question) for question in questions]
    lock = "자전거를 자물쇠로 묶어?"
    with make_client(mini, None) as client:
        put(client, "안전.txt", "자물쇠로 자전거를 묶습니다. 헬멧은 꼭 씁니다.")
        views.append(simulate(client, lock))
    jobs = [{"job": "search", "view": view} for view in views]
    examples = {}
    for question, done in zip([*questions, lock], screen(*jobs), strict=True):
        told = re.search(
            r"‘([^’]+)’[과와] 첫 글자가 같은 ‘([^’]+)’에도 칠했습니다\. 뜻이 같을 때도 있고",
            said(done["steps"][4]),
        )
        if told:
            examples[question] = (told[1], told[2])
            assert told[1][0] == told[2][0] and told[1] not in told[2] and told[2] not in told[1]
            # Nor is it a word that the reader asked for as well.
            assert told[2][:2] not in cards_of(question)
    assert "밥까지 줘?" not in examples  # 밥을 and 밥은 are 밥
    assert lock not in examples  # 자물쇠로 has the first letter of 자전거를, but it was asked for
    # The same verb with another ending: nobody may say that it means something else.
    assert examples["용돈은 언제 받나요?"] == ("받나요", "받습니다")
    assert len(examples) > 5


def test_preparing_can_be_watched_before_there_is_a_question(screen: Screen, mini: Mini) -> None:
    with make_client(mini, EASY) as client:
        put(client, "콩이.txt", "강아지 콩이는 하루에 두 번 산책을 간다. 저녁에는 고구마를 먹는다.")
        client.post("/studio/settings", json={"source": "mine"})
        response = client.post("/studio/simulate/search", json={})
        assert response.status_code == 200, response.text
        waiting = response.json()
        asked = simulate(client, "콩이는 저녁에 뭐 먹어?")
    assert waiting["source"] == "mine" and not waiting["query"] and not waiting["words"]
    assert [p["body"] for p in waiting["pieces"]] == [p["body"] for p in asked["pieces"]]
    assert waiting["cards"] and all(card["pieces"] for card in waiting["cards"])
    assert waiting["n_matched"] == 0 and not any(p["marks"] for p in waiting["pieces"])
    before, after = screen(*({"job": "search", "view": view} for view in (waiting, asked)))
    assert len(before["steps"]) == 3 and len(after["steps"]) == 8
    assert "내 글 1개가" in said(before["steps"][0])
    assert "이제 질문할 차례입니다" in said(before["steps"][2])
    assert "이제 질문할 차례입니다" not in said(after["steps"][2])


# What only the picture shows. A bulb is also what the text calls a cell of the network.
PICTURE = re.compile(
    "그림|책상|블록|탑|핀|선반|전구를 누르|카드를 누르|회색으로|밝게 그립|점을 찍|는 선으로 이|종이"
)


def test_a_computer_without_pictures_is_not_told_about_them(
    screen: Screen, easy: TestClient
) -> None:
    views = [simulate(easy, question) for question in QUESTIONS]
    network = json.loads(json.dumps(learn.learning_view()))
    exam = easy.get("/studio/simulate/settings").json()
    jobs = [{"job": "search", "view": view} for view in views]
    jobs += [{"job": "learn", "view": network}, {"job": "settings", "view": exam}]
    drawn = screen(*jobs)
    plain = screen(*({**job, "picture": False} for job in jobs))
    for one in plain:
        for step in one["steps"]:
            for text in (step["title"], *step["lines"], *step["panel"]):
                assert not PICTURE.search(text), text
    told = [" ".join([said(step), *step["panel"]]) for one in drawn for step in one["steps"]]
    assert sum(bool(PICTURE.search(text)) for text in told) > len(jobs)  # the others are


def test_another_method_is_pointed_out(mini: Mini) -> None:
    """The scene always shows the keyword method: it has to say so when the reader chose another."""
    with make_client(mini, EASY) as client:
        for method in ("meaning", "both", "keyword"):
            client.post("/studio/settings", json={"method": method})
            assert simulate(client, "소풍은 언제 가?")["method"] == method
    script = (studio.WEB_DIR / "sim" / "play-search.js").read_text(encoding="utf-8")
    assert 'if (view.method !== "keyword") notes.push(SEARCH.onlyKeyword);' in script


OWN = {
    "이모지.txt": "🐶🐶🐶🐶 우리 집 강아지는 두부다. 🍚 두부는 밥을 잘 먹는다. 🎉 생일은 3월이다.",
    "우는 얼굴.txt": "오늘 소풍이 취소됐다 ㅠㅅㅠ 그래서 영화를 봤다. 소풍은 다음 주에 다시 간다.",
    "선인장.md": "# 선인장 키우기\n\n" + "물은 아주 적게 줍니다. 햇빛은 많이 쬡니다.\n\n" * 40,
    "받아쓰기.txt": "어 그러니까 다음 주 화요일에 회의가 있는데 준비할 게 좀 많거든 " * 20,
    "server.md": "# Server notes\n\nThe backup runs every night. Restart the server after it.",
}


def in_the_browser(text: str, start: int, end: int) -> str:
    """``text.slice(start, end)`` of JavaScript."""
    return text.encode("utf-16-le")[2 * start : 2 * end].decode("utf-16-le")


def test_ones_own_texts(screen: Screen, mini: Mini) -> None:
    tokenizer = Tokenizer()
    with make_client(mini, None) as client:
        for name, text in OWN.items():
            assert put(client, name, text).status_code == 200
        dog = simulate(client, "두부는 밥을 잘 먹어?")
        crying = simulate(client, "소풍은 언제 다시 가?")
        cactus = simulate(client, "선인장")
        talk = simulate(client, "화요일에 회의가 있어?")
        english = simulate(client, "backup server")
    views = [dog, crying, cactus, talk, english]
    for view in views:
        for piece in view["pieces"]:
            body = piece["body"]
            # Every piece with a score has marks, and each mark is on letters of its word.
            assert bool(piece["marks"]) == (piece["score"] > 0), body
            for start, end, w in piece["marks"]:
                shared = set(tokenizer.tokenize(in_the_browser(body, start, end)))
                assert shared & set(view["words"][w]["cut"]), in_the_browser(body, start, end)
        quoted = view["pieces"][view["quote"]["piece"]]["body"]
        copied = [in_the_browser(quoted, *part).strip() for part in view["quote"]["parts"]]
        assert " ".join(copied).split() == view["answer"]["text"].split()
    marked = [in_the_browser(p["body"], s, e) for p in dog["pieces"] for s, e, _ in p["marks"]]
    assert {"두부는", "밥을", "잘"} <= set(marked)
    assert any("소풍은" in p["body"] and p["marks"] for p in crying["pieces"])

    # The headings above a piece count for its score, so the sheet shows them.
    titled = [p for p in cactus["pieces"] if p["above"] == "title" and p["score"] > 0]
    assert len(titled) > 1 and all(p["body"].startswith("선인장 키우기\n") for p in titled)
    later = next(p for p in titled if p["number"] == 2)
    start, end = later["repeated"]
    earlier = next(p for p in titled if p["number"] == 1)["body"]
    assert end > start and earlier.endswith(in_the_browser(later["body"], start, end).strip())

    done = [one["steps"] for one in screen(*({"job": "search", "view": view} for view in views))]
    for steps in done:
        assert "되도록 문장이 끝나는 곳에서" in said(steps[1])  # the endless sentence is cut inside
        assert "맨 위에 그 제목을" in said(steps[1]) and "쪽 번호" not in said(steps[1])
        assert "예를 들어 ‘backup" not in said(steps[2])  # an example of how Hangul is cut
    name = [text["name"] for text in talk["texts"]].index("받아쓰기.txt")
    endless = [p["body"].rstrip() for p in talk["pieces"] if p["text"] == name]
    assert len(endless) > 1 and all(len(body) <= 400 for body in endless)
    assert english["cards"] and all(card["pieces"] for card in english["cards"])


def test_the_pages_of_a_pdf(screen: Screen, mini: Mini) -> None:
    """Above a piece of a PDF stands the page it begins on, and nobody calls that a title."""
    pytest.importorskip("pypdf")
    text = [" ".join(f"Line {k} stands on page {n}." for k in range(12)) for n in range(1, 5)]
    with make_client(mini, None) as client:
        assert put(client, "notes.pdf", make_pdf(text)).status_code == 200
        view = simulate(client, "which line stands where")
        by_page = [simulate(client, f"{page} stands where") for page in ("p.1", "P.4", "p.9")]
    assert len(view["pieces"]) > 3 and all(p["above"] == "page" for p in view["pieces"])
    for piece in view["pieces"]:
        number, page, *more = re.findall(r"^p\.(\d+)$|on page (\d+)", piece["body"], re.M)
        assert number[0] and number[0] == page[1]
    assert {n for p in view["pieces"] for n in re.findall(r"on page (\d+)", p["body"])} == set(
        "1234"
    )
    (done,) = screen({"job": "search", "view": view})
    begins = "맨 위에 그 조각이 시작하는 쪽을 적어 둡니다. p.1은 1쪽입니다"
    assert begins in said(done["steps"][1]) and "제목" not in said(done["steps"][1])
    assert "쪽 번호로 물어보면 답을 잘 찾지 못합니다" in said(done["steps"][1])
    # The number gets the highlighter where it stands over a piece. So nobody may say that only
    # some of its letters are there, which is true of a page that the text does not have.
    first, last, none = screen(*({"job": "search", "view": one} for one in by_page))
    for one, screened, page in ((by_page[0], first, "p.1"), (by_page[1], last, "p.4")):
        body, marks = next(
            (p["body"], p["marks"]) for p in one["pieces"] if p["body"].startswith(f"{page}\n")
        )
        assert [body[start:end] for start, end, _ in marks[:2]] == page.split(".")
        assert one["answer"]["abstained"] and page in one["answer"]["missing_words"][0].lower()
        assert "겹쳤을 뿐" not in said(screened["steps"][7])
    assert by_page[2]["answer"]["missing_words"] == ["p.9"]
    assert "‘p’이라는(라는) 글자가 겹쳤을 뿐, ‘p.9’" in said(none["steps"][7])


def test_the_note_under_the_question(screen: Screen, mini: Mini) -> None:
    """Which texts the scene is about is what the server answered: they may have been changed in
    another window since this page was opened."""
    question = "두꺼비는 언제 울어?"
    with make_client(mini, EASY) as client:

        def look(query: str | None) -> dict[str, Any]:
            response = client.post("/studio/simulate/search", json={"query": query})
            view: dict[str, Any] = response.json()
            return view

        example = [look(None), look("도서관은 몇 시에 닫아?")]
        client.post("/studio/settings", json={"source": "mine"})
        nothing = [look(question)]
        put(client, "내 글.txt", "두꺼비는 밤에 운다.")
        mine, unasked = [look(question)], [look(None)]
    views = [(example, ""), (nothing, question), (mine, question), (unasked, "")]
    jobs = [{"job": "play", "views": given, "query": query} for given, query in views]
    shown, empty, own, waiting = screen(*jobs)
    # Without a question the example texts get one that fits, one's own texts do not.
    assert shown["asked"] == [None, "도서관은 몇 시에 닫아?"] and waiting["asked"] == [None]
    assert (shown["steps"], waiting["steps"]) == (8, 3)
    assert shown["note"] == "예제 글로 보여 줍니다."
    assert empty["note"] == "내 글이 아직 없어서 예제 글로 보여 줍니다."
    assert own["note"] == "내 글로 보여 줍니다."
    assert waiting["note"] == "내 글로 보여 줍니다. 내 글에서 궁금한 것을 적어 주세요."


def test_a_single_small_text_is_not_made_bigger_than_it_is(screen: Screen, mini: Mini) -> None:
    with make_client(mini, None) as client:
        put(client, "한 줄.txt", "두꺼비는 밤에 운다.")
        views = [simulate(client, question) for question in ("두꺼비는 언제 울어?", "뷁")]
    done = screen(*({"job": "search", "view": view} for view in views))
    found, nothing = (one["steps"] for one in done)
    assert views[1]["cards"]  # there still is something to look up
    assert "점수를 받은 조각을 모두 앞으로 꺼냅니다" in said(found[6])
    assert "나머지 조각" not in said(found[6]) and "0장" not in said(nothing[2])
    assert "꺼낼 조각도 없습니다" in said(nothing[6])


def test_a_word_that_is_everywhere_scores_almost_nothing(screen: Screen, mini: Mini) -> None:
    with make_client(mini, None) as client:
        for n in range(40):
            put(client, f"{n}.txt", f"회의 기록 {n}번. 오늘 회의는 짧았다.")
        view = simulate(client, "회의")
    assert view["n_matched"] == 40 and 0 < max(p["score"] for p in view["pieces"]) < 0.1
    (done,) = screen({"job": "search", "view": view})
    assert "점수가 모두 아주 낮습니다" in said(done["steps"][5])
    assert " 0.0점" not in said(done["steps"][6]) and " 0점" not in said(done["steps"][6])


# -- scene "신경망이 배우는 과정" ----------------------------------------


def nearest(net: learn.Network) -> list[int]:
    """For every word the one whose twelve wires are most alike."""
    long = net.a / np.linalg.norm(net.a, axis=1, keepdims=True)
    others: list[int] = (long @ long.T - 3 * np.eye(len(long))).argmax(axis=1).tolist()
    return others


def test_what_the_learning_screen_says(screen: Screen) -> None:
    view = json.loads(json.dumps(learn.learning_view()))
    words = [word["text"] for word in view["words"]]
    pairs = list(combinations(range(len(words)), 2))
    done, table, before = screen(
        {"job": "learn", "view": view, "pairs": pairs},
        {"job": "learn", "view": view, "picture": False},
        {"job": "learn", "view": view, "map": 0},
    )

    # The browser's own sums against the network itself.
    history = [net for _, net in learn.train(learn.DEFAULT_SEED)]
    practice = learn.problems(learn.PRACTICE)
    assert done["right"] == [learn.solved(net, practice) for net in history]
    chances = [history[i].forward(learn.FIRST.shown)[1] for i in (0, 1, -1)]
    assert np.allclose(done["chances"], chances, atol=2e-4)
    alike = [nearest(net) for net in (history[0], history[-1])]
    assert done["nearest"] == alike[1]

    steps, answer = done["steps"], learn.FIRST.answer
    start, once, end = f"{chances[0][answer]:.1%}", f"{chances[1][answer]:.1%}", "98%"
    assert f"{chances[2][answer]:.0%}" == end
    guess = int(chances[0].argmax())
    assert f"‘{words[guess]}’" in said(steps[3]) and f"{chances[0][guess]:.1%}" in said(steps[3])
    assert start in said(steps[3]) and f"{done['right'][0]}개만" in said(steps[3])
    assert f"{start}에서 {once}로" in said(steps[4])
    # Correcting one problem does not dim every wrong answer.
    assert "틀린 답은 대부분 조금 어두워집니다" in said(steps[4])
    darker = [w for w in range(len(words)) if w != answer and chances[1][w] < chances[0][w]]
    assert (len(words) - 1) / 2 < len(darker) < len(words) - 1
    one, other = (words[w] for w in learn.FIRST.shown)
    asked = f"‘{one}’와 ‘{other}’을 다시 보여 주니 ‘{words[answer]}’가 {end}가 됐습니다"
    assert asked in said(steps[6]) and f"처음에는 {start}였습니다" in said(steps[6])
    new = learn.new_problems()
    assert f"{len(new)}개 중 {learn.solved(history[-1], new)}개를" in said(steps[6])
    group = [word["group"] for word in view["words"]]
    same = [sum(group[w] == group[n] for w, n in enumerate(found)) for found in alike]
    assert f"{len(words)}개 중 {same[1]}개는" in said(steps[7])
    assert f"배우기 전에는 {same[0]}개뿐이었습니다" in said(steps[7])
    ((odd, like),) = [(w, n) for w, n in enumerate(alike[1]) if group[w] != group[n]]
    assert f"‘{words[odd]}’는 배운 뒤에도 엉뚱하게 ‘{words[like]}’와" in said(steps[7])
    # A problem with several right words counts as solved with any of them, and that is said.
    exactly = sum(p.answer == history[-1].guess(p.shown) for p in practice)
    assert exactly < done["right"][-1] == len(practice)
    for shown in (said(steps[3]), " ".join(steps[5]["panel"])):
        assert "맞는 낱말이 여럿인 문제는 그중 하나만 답해도" in shown
    assert "더 가까이에서" not in " ".join(steps[7]["panel"])
    assert "더 가까이에서" in " ".join(before["steps"][7]["panel"])
    columns = ("낱말", "가장 닮은 낱말 (배우기 전)", "가장 닮은 낱말 (배운 뒤)")
    assert follows(table["steps"][7]["panel"], *columns)  # what a PC without the pictures shows
    for word, first, last in zip(words, *alike, strict=True):
        assert follows(table["steps"][7]["panel"], word, words[first], words[last])

    # The bars and columns beside the picture.
    for step, chance in ((3, chances[0]), (6, chances[2])):
        best = sorted(chance, reverse=True)[: 4 if step == 3 else 3]
        long = [*best, chance[answer]] if step == 3 else best
        assert np.allclose(steps[step]["bars"], np.array(long) * 100, atol=0.02)
    right = np.array(done["right"]) / len(practice) * 100
    assert np.allclose(steps[5]["bars"], np.maximum(right, 1))
    assert np.allclose(steps[8]["bars"], [100 * p["score"] for p in view["find"]["passages"]])

    # What is said about a problem the reader makes.
    known = [{*sentence} for sentence in (*learn.PRACTICE, *learn.NEW)]
    practised = [{*sentence} for sentence in learn.PRACTICE]
    notes = {"연습할 때 본 문제입니다.": 0, "연습할 때 본 적이 없는 문제입니다.": 0}
    for (one, other), panel in zip(pairs, done["asked"], strict=True):
        pair = {words[one], words[other]}
        note = (
            "연습할 때 본 문제입니다."
            if any(pair <= sentence for sentence in practised)
            else "연습할 때 본 적이 없는 문제입니다."
            if any(pair <= sentence for sentence in known)
            else "맞는 답을 정해 두지 않았습니다"
        )
        assert any(text.startswith(note) or note in text for text in panel), (pair, panel)
        if note in notes:
            notes[note] += 1
    assert min(notes.values()) > 0


# -- scene "설정을 바꾸면" ----------------------------------------


def test_what_the_settings_screen_says(screen: Screen, easy: TestClient) -> None:
    view = easy.get("/studio/simulate/settings").json()
    rows = {(row["size"], row["method"]): row for row in view["settings"]}
    small, medium, whole = (rows[size, "keyword"] for size in ("small", "medium", "whole"))
    asked = range(len(view["questions"]))
    done = screen(*({"job": "settings", "view": view, "question": q} for q in asked))
    (opened,) = screen({"job": "settings", "view": view})
    opening = opened["opening"]
    found = [row["results"][opening]["rank"] == 1 for row in (small, medium, whole)]
    assert found == [False, True, True]
    for q, screened in zip(asked, done, strict=True):
        question = view["questions"][q]
        ranks = [row["results"][q]["rank"] for row in (small, medium, whole)]
        lines, panel = said(screened["steps"][1]), screened["steps"][1]["panel"]
        assert ("먼저 골라 두었습니다" in lines) == (q == opening)
        assert ("모두 답을 찾았습니다" in lines) == (ranks == [1, 1, 1])
        for name, rank in zip(("작게", "보통", "통째로"), ranks, strict=True):
            place = f"{rank}등 조각에 답이 있음" if rank else "5등 안에 답이 없음"
            assert follows(panel, name, place)
        lost = re.search(r"답이 든 작은 조각에는 ‘(.+)’(?:이라는|라는) 말이 없어서", lines)
        if lost:
            holding = {
                size: [
                    p["body"]
                    for p in view["pieces"][size]
                    if any(quote in p["body"] for quote in question["quotes"])
                ]
                for size in ("small", "medium")
            }
            assert ranks[0] != 1 and ranks[1] == 1 and lost[1] in question["text"]
            assert holding["small"] and not any(lost[1] in body for body in holding["small"])
            assert any(lost[1] in body for body in holding["medium"])
    assert "말이 없어서 점수를 덜 받았습니다" in said(opened["steps"][1])

    steps = opened["steps"]
    for name, row in zip(("작게", "보통", "통째로"), (small, medium, whole), strict=True):
        right, read = f"{row['right']}개", f"{row['read']}자"
        assert follows(steps[2]["panel"], name, right) and follows(steps[3]["panel"], name, read)
        assert follows(steps[5]["panel"], name, right, read)
    n = len(view["questions"])
    assert f"시험 문제 {n}개" in steps[2]["title"]
    assert (
        f"‘작게’는 {small['right']}개, ‘보통’은 {medium['right']}개, ‘통째로’는 {whole['right']}개"
        in said(steps[2])
    )
    assert f"{whole['read'] / medium['read']:.1f}배" in said(steps[3])
    assert f"문제 {n}개에서 1등으로 뽑힌 조각의 길이를 평균" in said(steps[3])
    if whole["right"] == medium["right"]:
        assert "맞힌 문제 수는 똑같습니다" in said(steps[3])
    else:
        assert f"{whole['right']}개로, ‘보통’의 {medium['right']}개보다" in said(steps[3])
    methods = [rows["medium", method]["right"] for method in ("keyword", "meaning", "both")]
    names = ("낱말로 찾기", "비슷한 내용으로 찾기", "두 방법 함께 쓰기")
    for name, right in zip(names, methods, strict=True):
        assert follows(steps[4]["panel"], name, f"{right}개")
    assert (f"세 방법 모두 {methods[0]}개로" in said(steps[4])) == (len(set(methods)) == 1)
    # What the other two methods change besides is told in general here, and exactly in GUIDE.md.
    assert "뒤의 두 방법을 고르면 글을 자르는 방법도 함께 바뀝니다" in said(steps[4])
    cuts = {
        method: chunk.normalize_config(tomllib.loads(settings)["chunk"])
        for method, settings in studio._METHODS.items()
    }
    assert cuts["keyword"]["strategy"] == "sentence" and cuts["meaning"] == cuts["both"]
    told = re.search(
        r"제목이 나오면 새 조각을 시작하고, 한 조각에 (\d+)자쯤까지 담습니다\. "
        r"제목까지 합쳐 (\d+)자가 안 되는 짧은 글은 이웃 조각에 붙입니다",
        GUIDE.read_text(encoding="utf-8"),
    )
    assert told and cuts["both"]["strategy"] == "heading"
    assert [int(told[1]), int(told[2])] == [cuts["both"][k] for k in ("max_chars", "min_chars")]

    # The bars beside the picture.
    rights = [[row["right"] for row in (small, medium, whole)], methods]
    for step, exam in ((2, rights[0]), (4, rights[1])):
        assert np.allclose(steps[step]["bars"], np.array(exam) / n * 100)
    reads = np.array([row["read"] for row in (small, medium, whole)])
    assert np.allclose(steps[3]["bars"], reads / reads.max() * 100)


# -- the pictures ----------------------------------------


def squeezed(text: str) -> str:
    """Without the spaces, which are lost where a sheet begins a new line."""
    return "".join(text.split())


def joined(strokes: Sequence[Sequence[str]]) -> str:
    """The letters under all strokes together."""
    return squeezed("".join(letters for letters, *_ in strokes))


def test_the_picture_of_the_search(screen: Screen, easy: TestClient) -> None:
    questions = [*ANSWERED, NOT_IN_THE_TEXTS, LONG, "밥", "멀미약은 누가 챙기나요?"]
    views = [simulate(easy, question) for question in questions]
    drawn = screen(*({"job": "picture", "scene": "search", "view": view} for view in views))
    beside = screen(*({"job": "search", "view": view} for view in views))
    for view, picture, panel in zip(views, drawn, beside, strict=True):
        pieces, colors = view["pieces"], panel["colors"]
        parts = [{w: part for w, part in enumerate(p["parts"]) if part > 0} for p in pieces]
        (labels,) = screen(
            {"job": "words", "particles": [], "points": [p["score"] for p in pieces], "percent": []}
        )

        # The highlighter lies on the very letters, in the colour of their word.
        for piece, strokes in zip(pieces, picture["marks"], strict=True):
            marks = [[piece["body"][s:e], panel["tints"][w]] for s, e, w in piece["marks"]]
            assert strokes == marks
        for piece, strokes in zip(pieces, picture["repeated"], strict=True):
            assert joined(strokes) == squeezed(piece["body"][slice(*piece["repeated"])])
        # Every word is tied to the pieces that share a card with it, and those stay bright.
        ties = {(w, i) for i, part in enumerate(parts) for w in part}
        assert {tuple(line) for line in picture["lines"]} == ties
        assert [light > 0.9 for light in picture["bright"]] == [bool(part) for part in parts]
        ((card,),) = [{card for card, _ in picture["cards"]}]  # the one whose turn it is
        assert [i for _, i in picture["cards"]] == view["cards"][card]["pieces"]

        # The blocks: one for every word, as high as what it adds to the score.
        blocks = [
            (block["high"], part[block["word"]])
            for part, tower in zip(parts, picture["towers"], strict=True)
            for block in tower
        ]
        for part, tower in zip(parts, picture["towers"], strict=True):
            assert [(b["word"], b["color"]) for b in tower] == [(w, colors[w]) for w in part]
        high, worth = np.array([b for b in blocks if b[1] > 0.02 * max(w for _, w in blocks)]).T
        slope, gap = np.polyfit(worth, high, 1)
        assert slope > 0 and abs(gap) < 0.05  # the gap between two blocks
        assert np.allclose(high, slope * worth + gap, atol=2e-3)
        assert picture["scores"] == [
            label if part else None for label, part in zip(labels["points"], parts, strict=True)
        ]
        ranks = {i: f"{spot}등" for spot, i in enumerate(panel["best"], 1)}
        assert picture["ranks"] == [ranks.get(i) for i in range(len(pieces))]
        # Beside the picture the same blocks lie on their side.
        top = pieces[panel["best"][0]]["score"]
        across = [100 * part / top for i in panel["best"] for part in parts[i].values()]
        assert np.allclose(panel["steps"][5]["bars"], across)

        # The sentence that is copied, on its piece and nowhere else.
        for i, strokes in enumerate(picture["quote"]):
            quoted = view["quote"] is not None and view["quote"]["piece"] == i
            assert joined(strokes) == (squeezed(view["answer"]["text"]) if quoted else "")


def test_the_picture_of_the_network(screen: Screen) -> None:
    view = json.loads(json.dumps(learn.learning_view()))
    drawn, panel = screen(
        {"job": "picture", "scene": "learn", "view": view}, {"job": "learn", "view": view}
    )
    history = [net for _, net in learn.train(learn.DEFAULT_SEED)]
    first, once, last = history[0], history[1], history[-1]
    words, answer = [word["text"] for word in view["words"]], learn.FIRST.answer

    # A bulb is as bright as the network makes it: every step shows the network of its moment.
    moments = {"signal": first, "guess": first, "correct": once, "train": last, "ask": last}
    for step, net in moments.items():
        cells, chances = net.forward(learn.FIRST.shown)
        light = drawn["moments"][step]
        assert np.allclose(light["shown"], [w in learn.FIRST.shown for w in range(len(words))])
        assert np.allclose(light["cell"], (cells + 1) / 2 * 0.9, atol=2e-3), step
        assert np.allclose(light["answer"], np.sqrt(chances), atol=2e-3), step
        assert (np.array(light["answer"]) >= chances - 1e-3).all()  # "늘 실제보다 밝게 그립니다"
    assert "늘 실제보다 밝게" in said(panel["steps"][3])
    start = first.forward(learn.FIRST.shown)[1]
    names = {int(start.argmax()), answer}
    assert drawn["moments"]["guess"]["names"] == [
        f"{word}\n{start[w]:.1%}" if w in names else word for w, word in enumerate(words)
    ]

    # A wire is as thick as its weight is large, orange if it brightens and blue if it dims. One
    # correction is drawn as many times larger as the text says.
    times = re.search(r"바뀐 양을 (\d+)배로 키워", said(panel["steps"][4]))
    assert times
    pushed = [w + int(times[1]) * (n - w) for w, n in zip(wires(first), wires(once), strict=True)]
    for step, weights in {
        "meet": wires(first),
        "guess": wires(first),
        "correct": np.array(pushed),
        "train": wires(last),
        "ask": wires(last),
    }.items():
        thick = np.array(drawn["moments"][step]["wires"])
        slope, least = np.polyfit(np.abs(weights), thick, 1)
        assert slope > 0 and 0 < least < 0.01
        assert np.allclose(thick, slope * np.abs(weights) + least, atol=2e-4), step
        clear = np.abs(weights) > 1e-3
        assert (np.array(drawn["moments"][step]["strong"]) == (weights > 0))[clear].all(), step

    # The map: every word at its place, tied to the word that is most like it, also before the
    # training, when neighbours on the map are not alike at all.
    for net, shown, seen in zip((first, last), (0, -1), drawn["maps"], strict=True):
        places, spots = np.array(view["history"][shown]["places"]), np.array(seen["spots"])
        assert np.allclose(spots / np.abs(spots).max(), places / np.abs(places).max(), atol=1e-3)
        assert seen["links"] == [[w, like] for w, like in enumerate(nearest(net))]
        assert min(seen["seen"]) > 0.5


def wires(net: learn.Network) -> Any:
    """All wires in the order they are drawn: into the middle bulbs, then out of them."""
    return np.concatenate([net.a.ravel(), net.out.ravel()])


def test_the_picture_of_the_settings(screen: Screen, easy: TestClient) -> None:
    view = easy.get("/studio/simulate/settings").json()
    rows = {(row["size"], row["method"]): row for row in view["settings"]}
    by_size = [rows[size, "keyword"] for size in ("small", "medium", "whole")]
    by_method = [rows["medium", method] for method in ("keyword", "meaning", "both")]
    # Nothing is missed altogether in this exam; if something were, the lamp has to stay dark.
    for row in (by_size[0], by_method[2]):
        row["results"][3]["rank"] = None
    (drawn,) = screen({"job": "picture", "scene": "settings", "view": view})

    # The lamps: green for a first place, yellow with its place below, dark for none.
    green, yellow = "#0aac23", "#fbb315"
    for shown, compared in ((drawn["exam"], by_size), (drawn["methods"], by_method)):
        for lamps, row in zip(shown, compared, strict=True):
            for lamp, result in zip(lamps, row["results"], strict=True):
                rank = result["rank"]
                assert (lamp["light"] > 0.5) == (rank is not None) and lamp["light"] >= 0
                assert rank is None or lamp["color"] == (green if rank == 1 else yellow)
                assert lamp["rank"] == (None if rank == 1 else f"{rank}등" if rank else "✕")

    # The piece every setting puts first, with the right sentence marked if it is there.
    for q, pieces in enumerate(drawn["raised"]):
        quotes = view["questions"][q]["quotes"]
        for row, raised in zip(by_size, pieces, strict=True):
            result = row["results"][q]
            body = view["pieces"][row["size"]][result["first"]]["body"]
            lines = squeezed("".join(dict.fromkeys(raised["written"])))  # each is written twice
            assert lines and squeezed(body).startswith(lines)
            there = sorted((body.index(quote), quote) for quote in quotes if quote in body)
            assert squeezed("".join(raised["quoted"])) == squeezed("".join(q for _, q in there))
            assert raised["verdict"].startswith("답이 들어 있음") == (result["rank"] == 1)

    # The stacks: GUIDE.md says how many letters one sheet stands for.
    told = re.search(r"종이 한 장은 글자 (\d+)개", GUIDE.read_text(encoding="utf-8"))
    assert told
    assert drawn["sheets"] == [round(row["read"] / int(told[1])) for row in by_size]


def test_the_legends_explain_the_colours_of_the_picture(screen: Screen, easy: TestClient) -> None:
    """Which wires and lamps have which colour is compared with the sums further above."""
    network, exam, lamps = screen(
        {"job": "learn", "view": json.loads(json.dumps(learn.learning_view()))},
        {"job": "settings", "view": (view := easy.get("/studio/simulate/settings").json())},
        {"job": "picture", "scene": "settings", "view": view},
    )
    sheet = (studio.WEB_DIR / "sim/sim.css").read_text(encoding="utf-8")

    def color(sign: str) -> str:
        found = re.search(rf"\.sim-legend \.{sign} \{{ background: (#\w{{6}}); \}}", sheet)
        assert found, sign
        return found[1]

    def red_and_blue(sign: str) -> tuple[int, int]:
        return int(color(sign)[1:3], 16), int(color(sign)[5:7], 16)

    for step in (0, 2):
        signs = dict(network["steps"][step]["signs"])
        assert signs["strong"].endswith("밝게 하는 전선"), signs
        assert signs["weak"].endswith("어둡게 하는 전선"), signs
    assert red_and_blue("strong")[0] > 2 * red_and_blue("strong")[1]  # orange: a weight above 0
    assert red_and_blue("weak")[1] > 2 * red_and_blue("weak")[0]
    for step in (2, 4):
        signs = dict(exam["steps"][step]["signs"])
        assert "1등으로" in signs["lamp first"] and "2~5등으로" in signs["lamp five"]
        assert "5등 안에 없음" in signs["lamp none"]
    shown = {lamp["rank"]: lamp["color"] for row in lamps["exam"] for lamp in row}
    assert shown[None] == color("first") and shown["2등"] == color("five")


def test_the_same_windows_are_large_and_low_in_every_file() -> None:
    """A big monitor enlarges the page (style.css) and the panel beside the picture (sim.css) at
    the same size. In a low window sim.css writes the names in the picture smaller, and only then
    may learn.js show them where there is less room."""
    page, panel, network = (
        (studio.WEB_DIR / name).read_text(encoding="utf-8")
        for name in ("style.css", "sim/sim.css", "sim/learn.js")
    )

    def rules(sheet: str, window: str) -> str:
        assert sheet.count(f"@media {window} {{") == 1, window
        return sheet.split(f"@media {window} {{")[1].split("\n}\n")[0]

    large = re.search(r"@media ([^{]+) \{\n  :root \{ --big: [\d.]+;", page)
    assert large
    assert "zoom: var(--big)" in rules(page, large[1])
    assert ".sim-panel" in rules(panel, large[1]) and "zoom: var(--big)" in rules(panel, large[1])

    low = re.search(r'LOW_WINDOW = window\.matchMedia\("([^"]+)"\)', network)
    assert low
    names = re.search(r"\.sim-tag\.word \{ font-size: (\d+)px; \}", rules(panel, low[1]))
    usual = re.search(r"\n\.sim-tag \{[^}]*font-size: (\d+)px;", panel)
    room = re.search(r"LOW_WINDOW\.matches \? (\d+) : (\d+)", network)
    assert names and usual and room
    assert int(room[1]) / int(room[2]) >= int(names[1]) / int(usual[1])  # no tighter than before


def test_a_name_is_easy_to_press_and_leaves_the_next_lamp_alone() -> None:
    """The names under the lamps are buttons. 44 pixels to press are more than the name itself; the
    rest lies over its own lamp. Below hangs the lamp of the next shelf, which is another word."""
    sheet = (studio.WEB_DIR / "sim/sim.css").read_text(encoding="utf-8")
    inside = re.search(r"\.sim-tag\.word\.pick \{ padding: (\d+)px", sheet)
    line = re.search(r"\.sim-tag\.word \{[^}]*line-height: ([\d.]+);", sheet)
    extra = re.search(r"\.sim-tag\.word\.pick::after \{[^}]*inset: -(\d+)px -\d+px (\S+);", sheet)
    usual = re.search(r"\n\.sim-tag \{[^}]*font-size: (\d+)px;", sheet)
    low = re.search(r"\.sim-tag\.word \{ font-size: (\d+)px; \}", sheet)
    assert inside and line and extra and usual and low
    assert extra[2] == "0"
    for size in (usual[1], low[1]):
        assert int(size) * float(line[1]) + 2 * int(inside[1]) + int(extra[1]) >= 44


# -- the page itself ----------------------------------------

REDRAW = "그림 다시 그리기"
PUT_BACK = "그림에서 아무 곳이나 누르면 제자리로 돌아갑니다"
Visit = Callable[..., list[dict[str, Any]]]


@pytest.fixture(scope="module")
def visit(screen: Screen, easy: TestClient) -> Visit:
    """What a reader sees after everything that is done (``visit`` in screen.mjs)."""
    questions = ("도서관은 몇 시에 닫아?", "소풍은 언제 가?")
    unasked = easy.post("/studio/simulate/search", json={}).json()
    answers = {
        "/studio/state": {},
        "/studio/simulate/search": {"": unasked, **{q: simulate(easy, q) for q in questions}},
        "/studio/simulate/learning": easy.get("/studio/simulate/learning").json(),
        "/studio/simulate/settings": easy.get("/studio/simulate/settings").json(),
    }
    broken = {"code": "PREPARE_FAILED", "message": "'둘째.pdf'를 읽지 못했습니다."}
    answers["/studio/simulate/search"]["망가졌어?"] = {"error": {**broken, "file": "둘째.pdf"}}

    def run(*acts: Sequence[Any]) -> list[dict[str, Any]]:
        looks: Any = screen({"job": "visit", "acts": acts, "answers": answers})[0]
        assert len(looks) == len(acts)
        return list(looks)

    return run


# Where the reader can pick something, and what to do there: nothing of it may be lost.
PICKS: dict[str, tuple[list[Any], ...]] = {
    "a piece": (["open", "search"], ["step", 2], ["choose", "sim-piece", 3]),
    "a card": (["open", "search"], ["step", 3], ["press", "콩이"]),
    "a question of one's own": (["open", "search"], ["ask", "소풍은 언제 가?"], ["step", 6]),
    "a moment of the training": (["open", "learn"], ["step", 6], ["slide", 4]),
    "two words": (["open", "learn"], ["step", 7], ["press", "버스 + 달린다"]),
    "the map before the training": (["open", "learn"], ["step", 8], ["press", "배우기 전"]),
    "a sentence": (["open", "learn"], ["step", 9], ["press", "버스는 도로를"]),
    "a question of the settings": (
        ["open", "settings"],
        ["step", 2],
        ["choose", "sim-question", 4],
    ),
    "a piece of the settings": (["open", "settings"], ["step", 2], ["press", "보통"]),
    "a lamp": (["open", "settings"], ["step", 3], ["choose", "sim-question", 7]),
    "a lamp of a method": (["open", "settings"], ["step", 5], ["choose", "sim-question", 7]),
}


@pytest.mark.parametrize("what", PICKS)
def test_a_picture_drawn_anew_keeps_what_was_picked(visit: Visit, what: str) -> None:
    """The graphics card gives up and the reader has the picture drawn once more: with a connection
    to the lab, and without one."""
    shows = ("count", "lines", "panel", "pressed", "values", "note")

    def shown(look: dict[str, Any]) -> list[Any]:
        assert look["trouble"] is None and look["most"] == 1
        return [look[one] for one in shows]

    lost = [*PICKS[what], ["lose"]]
    _, entered, picked, _, again, later = visit(*lost, ["press", REDRAW], ["wait", 5])
    assert shown(picked) != shown(entered) and shown(again) == shown(later) == shown(picked)
    assert again["focus"] == "sim-title"  # what had it is gone

    lost += [["connect", False], ["press", REDRAW]]
    without = visit(*lost)[-1]
    if what == "a question of one's own":  # its answer has been told already
        assert shown(without) == shown(picked)
        return
    assert without["trouble"].startswith("실험실 프로그램과 연결이 끊겼습니다")
    assert without["ways"] == ["다시 시도"] and without["count"] is None
    tried = visit(*lost, ["connect", True], ["press", "다시 시도"], ["wait", 5])
    assert shown(tried[-1]) == shown(picked)


def test_turning_the_pages(visit: Visit) -> None:
    looks = visit(
        *(["open", "settings"], ["press", "이전"], *[["press", "다음"]] * 5),
        *(["press", "처음부터 다시"], ["wait", 0.5], ["press", "처음부터 다시"]),
        *(
            ["press", "저절로 넘기기"],
            ["wait", 200],
            ["press", "저절로 넘기기"],
            ["press", "멈추기"],
        ),
    )
    counts = [int(look["count"].split(" / ")[0]) for look in looks]
    # On the last page "다음" becomes "처음부터 다시", which ignores the rest of a double click.
    assert counts == [1, 1, 2, 3, 4, 5, 6, 6, 6, 1, 1, 6, 1, 1]
    assert [look["pressed"] == ["멈추기"] for look in looks[-4:]] == [True, False, True, False]
    assert looks[6]["count"] == "6 / 6"


def test_a_piece_is_put_back(visit: Visit) -> None:
    """How to put it back is said only while something is held up, and only until it was done."""
    looks = visit(
        *(["open", "settings"], ["step", 2], ["wait", 5], ["press", "작게"], ["wait", 5]),
        *(["tap"], ["press", "보통"], ["press", "보통"]),
    )
    held = [any(name.startswith(("작게", "보통")) for name in look["pressed"]) for look in looks]
    assert held == [False, False, False, True, True, False, True, False]
    assert [look["hint"] == PUT_BACK for look in looks] == [*held[:5], False, False, False]


def test_a_text_that_cannot_be_read_is_reported(visit: Visit) -> None:
    """The first page marks it in the list of files, whichever way it was found."""
    here = visit(["open", "search"], ["ask", "망가졌어?"], ["ask", "소풍은 언제 가?"])
    message = "'둘째.pdf'를 읽지 못했습니다."
    assert [look["broken"] for look in here] == [[], ["둘째.pdf"], ["둘째.pdf"]]
    assert (
        here[1]["note"] == message and here[1]["lines"] == here[0]["lines"]
    )  # nothing else changed
    assert here[2]["note"] != message and here[2]["count"] == "4 / 8"
    (there,) = visit(["open", "search", "망가졌어?"])
    assert there["broken"] == ["둘째.pdf"] and there["trouble"] == message
    assert there["ways"] == ["자료 고치러 가기", "다시 시도"]


def test_two_scenes_are_never_in_the_picture_together(visit: Visit) -> None:
    """The reader goes on before a scene is ready, while it is sent to the graphics card."""
    looks = visit(
        *(["open", "settings"], ["glance", "learn"], ["glance", "search"], ["open", "learn"]),
        *(["glance", "settings"], ["open", "search"], ["wait", 1]),
    )
    assert [look["count"] for look in looks] == [
        "1 / 6",
        None,
        None,
        "1 / 9",
        None,
        "1 / 8",
        "1 / 8",
    ]
    assert looks[-1]["most"] == 1


def test_the_shelf_to_pick_from_is_at_the_left(visit: Visit) -> None:
    """As the text says; at the right the same words are the answers."""
    *_, look = visit(["open", "learn"], ["step", 7], ["wait", 5])
    assert "왼쪽 선반에서 전구나 낱말을 두 개 눌러 보세요." in look["panel"]
    to_pick = [name for name in look["names"] if name["button"]]
    others = [name for name in look["names"] if not name["button"] and name["across"] > 0.5]
    assert len(to_pick) == len(learn.WORDS) and max(name["across"] for name in to_pick) < 0.45
    answers = {name["text"].split("\n")[0] for name in others}
    assert {name["text"] for name in to_pick} <= answers


@pytest.mark.parametrize(
    ("step", "names"),
    [
        (3, ("작게", "보통", "통째로")),
        (5, ("낱말로 찾기", "비슷한 내용으로 찾기", "두 방법 함께 쓰기")),
    ],
)
def test_a_picked_lamp_is_explained(
    visit: Visit, easy: TestClient, step: int, names: tuple[str, ...]
) -> None:
    view = easy.get("/studio/simulate/settings").json()
    rows = {(row["size"], row["method"]): row["results"] for row in view["settings"]}
    compared = {
        3: [rows[size, "keyword"] for size in ("small", "medium", "whole")],
        5: [rows["medium", method] for method in ("keyword", "meaning", "both")],
    }[step]
    asked = range(len(view["questions"]))
    looks = visit(
        ["open", "settings"], ["step", step], *(["choose", "sim-question", q] for q in asked)
    )
    for q, look in zip(asked, looks[2:], strict=True):
        ranks = [f"{results[q]['rank']}등" for results in compared]
        told = ", ".join(f"{name} {rank}" for name, rank in zip(names, ranks, strict=True))
        assert told in look["panel"], (q, look["panel"])
