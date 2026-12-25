"""What the simulation screens say next to the numbers. The panels are filled by the modules the
browser loads (``screen.mjs`` runs them in Node); everything they claim is compared with the texts
and with sums made here."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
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

from .conftest import LOCAL, Mini
from .test_sim import ANSWERED, EASY, EXAM, NOT_IN_THE_TEXTS, simulate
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


def test_what_the_search_screen_says(screen: Screen, easy: TestClient) -> None:
    tokenizer = Tokenizer()
    questions = QUESTIONS + [item.query for item in load_eval_items(EXAM)]
    views = [simulate(easy, question) for question in questions]
    pieces = [set(tokenizer.tokenize(piece["body"])) for piece in views[0]["pieces"]]
    reasons, overlaps = set(), []
    done = screen(*({"job": "search", "view": view} for view in views))
    for question, view, screened in zip(questions, views, done, strict=True):
        steps, colors = screened["steps"], screened["colors"]
        cut = {
            word["text"]: set(tokenizer.tokenize(raw))
            for word, raw in zip(
                view["words"], (w for w in question.split() if tokenizer.tokenize(w)), strict=True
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

        # 5: how many pieces get the marker
        if matched:
            assert f"조각 {matched}개에 형광펜을 칠합니다" in said(steps[4])
        else:
            assert "같은 글자가 하나도 없습니다" in said(steps[4])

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
            overlaps.append(question)
        if not answer["abstained"]:
            rank = view["pieces"][view["quote"]["piece"]]["rank"]
            assert f"이번에는 {rank}등 조각에서 멈췄습니다" in last
            reasons.add("answered")
        elif answer["missing_words"]:
            reasons.add("missing")
        elif matched:
            assert "고르지 못했습니다" in last and "하나도 없습니다" not in last
            reasons.add("nothing to copy")
        else:
            assert "글자가 글에 하나도 없습니다" in last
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
    assert len(reasons) == 4  # every way to end was seen
    assert NOT_IN_THE_TEXTS in overlaps  # 우 of 우리 for 우주선


def _cut_and_count(view: dict[str, Any], text: str, n: int) -> tuple[str, ...]:
    if not n:
        return ("어디에도 없음",)
    cut = next(word["cut"] for word in view["words"] if word["text"] == text)
    return " · ".join(cut), f"{n}조각"


def test_the_marker_is_not_said_to_mix_up_a_word_with_itself(
    screen: Screen, easy: TestClient
) -> None:
    questions = [*QUESTIONS, *(item.query for item in load_eval_items(EXAM))]
    jobs = [{"job": "search", "view": simulate(easy, question)} for question in questions]
    examples = {}
    for question, done in zip(questions, screen(*jobs), strict=True):
        told = re.search(r"그래서 ‘(.+)’[을를] 찾다가 ‘(.+)’에도", said(done["steps"][4]))
        if told:
            examples[question] = (told[1], told[2])
            assert told[1][0] == told[2][0] and told[1] not in told[2] and told[2] not in told[1]
    assert "밥까지 줘?" not in examples  # 밥을 and 밥은 are 밥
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
PICTURE = re.compile("그림|책상|블록|탑|핀|왼쪽 벽|전구를 누르|카드를 누르|회색으로|밝게 그렸")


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
    titled = [p for p in cactus["pieces"] if p["titled"] and p["score"] > 0]
    assert len(titled) > 1 and all(p["body"].startswith("선인장 키우기\n") for p in titled)
    later = next(p for p in titled if p["number"] == 2)
    start, end = later["repeated"]
    earlier = next(p for p in titled if p["number"] == 1)["body"]
    assert end > start and earlier.endswith(in_the_browser(later["body"], start, end).strip())

    done = [one["steps"] for one in screen(*({"job": "search", "view": view} for view in views))]
    for steps in done:
        assert "되도록 문장이 끝나는 곳에서" in said(steps[1])  # the endless sentence is cut inside
        assert "맨 위에 그 제목을" in said(steps[1])
        assert "예를 들어 ‘backup" not in said(steps[2])  # an example of how Hangul is cut
    name = [text["name"] for text in talk["texts"]].index("받아쓰기.txt")
    endless = [p["body"].rstrip() for p in talk["pieces"] if p["text"] == name]
    assert len(endless) > 1 and all(len(body) <= 400 for body in endless)
    assert english["cards"] and all(card["pieces"] for card in english["cards"])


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
    alike = learn.likeness(history[-1]) - 3 * np.eye(len(words))
    assert done["nearest"] == alike.argmax(axis=1).tolist()

    steps, answer = done["steps"], learn.FIRST.answer
    start, once, end = f"{chances[0][answer]:.1%}", f"{chances[1][answer]:.1%}", "98%"
    assert f"{chances[2][answer]:.0%}" == end
    guess = int(chances[0].argmax())
    assert f"‘{words[guess]}’" in said(steps[3]) and f"{chances[0][guess]:.1%}" in said(steps[3])
    assert start in said(steps[3]) and f"{done['right'][0]}개만" in said(steps[3])
    assert f"{start}에서 {once}로" in said(steps[4])
    # Correcting one problem brightens some wrong answers a little; only their sum goes down.
    assert "틀린 답들은 모두 합쳐서" in said(steps[4])
    assert (chances[1] > chances[0]).sum() > 1
    assert f"{end}입니다. 처음에는 {start}였습니다" in said(steps[6])
    new = learn.new_problems()
    assert f"{len(new)}개 중 {learn.solved(history[-1], new)}개를" in said(steps[6])
    group = [word["group"] for word in view["words"]]
    same_kind = sum(group[w] == group[n] for w, n in enumerate(done["nearest"]))
    assert f"{len(words)}개 중 {same_kind}개는" in said(steps[7])
    # A problem with several right words counts as solved with any of them, and that is said.
    exactly = sum(p.answer == history[-1].guess(p.shown) for p in practice)
    assert exactly < done["right"][-1] == len(practice)
    for shown in (said(steps[3]), " ".join(steps[5]["panel"])):
        assert "맞는 낱말이 여럿인 문제는 그중 하나만 답해도" in shown
    map_notes = " ".join(steps[7]["panel"])
    assert f"원래 차이의 {view['places_share']:.0%}만" in map_notes
    assert "더 가까이에서" not in map_notes
    assert "더 가까이에서" in " ".join(before["steps"][7]["panel"])
    columns = ("낱말", "가장 닮은 낱말 (배우기 전)", "가장 닮은 낱말 (배운 뒤)")
    assert follows(table["steps"][7]["panel"], *columns)  # what a PC without the pictures shows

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
        lost = re.search(r"답이 든 작은 조각에 ‘(.+)’(?:이라는|라는) 말이 없는 것도", lines)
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
    assert re.search("말이 없는 것도 한 까닭", said(opened["steps"][1]))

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
    assert "800자쯤" in said(steps[4])  # what the lab itself uses for the other two methods
    assert studio._HEADING_CHUNKS.count("800") == 1
