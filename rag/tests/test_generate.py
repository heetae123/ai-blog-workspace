from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from aibw_rag.core.errors import ConfigError, DataError
from aibw_rag.core.models import (
    ANSWERS_FILE,
    CHUNKS_FILE,
    RESULTS_FILE,
    Chunk,
    Hit,
    QueryResult,
    read_answers,
    read_query_results,
    write_jsonl,
)
from aibw_rag.core.stage import Lab, StageContext
from aibw_rag.stages import generate, rerank


def chunk(cid: str, text: str, headings: tuple[str, ...] = ()) -> Chunk:
    return Chunk(cid, cid, f"{cid}.md", 0, 0, len(text), text, headings)


def config(**raw: Any) -> dict[str, Any]:
    return generate.normalize_config(raw)


class FakeClient:
    def __init__(self, reply: str) -> None:
        self.reply = reply
        self.calls: list[dict[str, Any]] = []

    def chat(
        self,
        model: str,
        messages: Sequence[Mapping[str, str]],
        *,
        options: Mapping[str, Any] | None = None,
    ) -> str:
        self.calls.append({"model": model, "messages": messages, "options": options})
        return self.reply


DOCS = [
    chunk("guide", "청킹은 문서를 나눈다. 임베딩 벡터는 파일에 저장한다.", ("설계", "저장")),
    chunk("weather", "오늘 날씨는 맑다."),
]


def test_prompt_holds_sources_question_and_instruction() -> None:
    prompt = generate.build_prompt("임베딩은 어디에 저장하나요?", DOCS, config())
    assert "[1] guide.md > 설계 > 저장\n" + DOCS[0].text in prompt
    assert "[2] weather.md\n" + DOCS[1].text in prompt
    assert "임베딩은 어디에 저장하나요?" in prompt
    assert generate.ABSTAIN_TEXT in prompt and "[n]" in prompt


def test_prompt_cuts_long_chunks() -> None:
    long = chunk("long", "가" * 150 + "끝")
    prompt = generate.build_prompt("q", [long], config(max_context_chars=100))
    assert "가" * 100 in prompt and "가" * 101 not in prompt


def test_extractive_answers_korean_question_with_citation() -> None:
    generator = generate.make_generator(config(max_sentences=1))
    out = generator.generate("임베딩은 어디에 저장하나요?", DOCS[::-1])
    assert out.answer == "임베딩 벡터는 파일에 저장한다. [2]"
    assert not out.abstained
    assert [(c.marker, c.chunk_id) for c in out.citations] == [(2, "guide")]
    assert out.info["kind"] == "extractive" and out.info["model"] is None
    record = out.info["sentences"][0]
    assert record["marker"] == 2
    assert DOCS[0].text[record["start"] : record["end"]] == "임베딩 벡터는 파일에 저장한다."
    # "어디에" asks and "하나요" ends a word whose start (저장) the material has: nothing missing
    assert out.info["missing_words"] == [] and out.info["missing_share"] == 0.0
    assert out.prompt == generate.build_prompt("임베딩은 어디에 저장하나요?", DOCS[::-1], config())


def test_extractive_abstains_on_unrelated_question() -> None:
    out = generate.make_generator(config()).generate("김치찌개를 끓이는 법", DOCS)
    assert out.abstained and out.answer == generate.ABSTAIN_TEXT
    assert out.citations == () and out.info["sentences"] == []
    assert out.info["missing_words"] == ["김치찌개를"]  # 끓이는 may be a verb: not named
    assert out.info["missing_share"] == 1.0


FRUIT = [chunk("f", "apple pie. apple tart. banana split.")]
# Five sentences; apple is in three, banana and cherry in one each:
# w(apple) = ln(1 + 5/3) = ln(8/3), w(banana) = w(cherry) = ln 6, and ln(8/3) + ln 6 = ln 16
SHELF = [
    chunk("a", "apple pie. apple tart."),
    chunk("b", "banana split. cherry cake."),
    chunk("c", "apple juice."),
]
APPLE = math.log(8 / 3) / math.log(16)  # the share of apple in "apple banana"


def shelf(**raw: Any) -> generate.ExtractiveGenerator:
    return generate.ExtractiveGenerator(config(**raw), SHELF)


def test_the_ranking_picks_the_source_and_the_words_pick_the_passage() -> None:
    out = shelf().generate("apple banana", [SHELF[0], SHELF[1]])
    # the first source has a passage, so the better match in the second one is not used
    assert out.answer == "apple pie. [1]"
    assert out.info["passage_score"] == pytest.approx(APPLE)
    assert [s["score"] for s in out.info["sentences"]] == pytest.approx([APPLE])
    assert [(c.marker, c.chunk_id) for c in out.citations] == [(1, "a")]

    out = shelf().generate("apple banana", [SHELF[1], SHELF[0]])
    assert out.answer == "banana split. [1]"
    assert out.info["passage_score"] == pytest.approx(1 - APPLE)

    # a source without any word of the question is passed over
    out = shelf().generate("banana", [SHELF[0], SHELF[1]])
    assert out.answer == "banana split. [2]"
    assert [(c.marker, c.chunk_id) for c in out.citations] == [(2, "b")]


def test_weights_count_sentences_so_one_chunk_is_material_enough() -> None:
    """In a single chunk a rare word still weighs more than a common one."""
    one = [chunk("o", "apple pie. apple tart. apple juice. banana split.")]
    out = generate.make_generator(config(max_sentences=1)).generate("apple banana", one)
    assert out.answer == "banana split. [1]"  # ln 5 for banana against ln(7/3) for apple
    assert out.info["passage_score"] == pytest.approx(math.log(5) / math.log(35 / 3))
    # the same sentence in two overlapping chunks is one sentence
    text = "apple pie. apple tart. banana split."
    halves = [
        Chunk("d:0", "d", "d.md", 0, 0, 22, text[:22], ()),
        Chunk("d:1", "d", "d.md", 1, 11, len(text), text[11:], ()),
    ]
    out = generate.ExtractiveGenerator(config(), halves).generate("apple banana", halves[:1])
    assert out.info["passage_score"] == pytest.approx(math.log(2.5) / math.log(10))


def test_a_passage_is_consecutive_sentences_and_the_shortest_of_the_best() -> None:
    three = generate.make_generator(config())
    # [tart, split] covers both words like all three sentences do, and is shorter
    assert three.generate("apple banana", FRUIT).answer == "apple tart. [1] banana split. [1]"
    assert three.generate("apple banana", FRUIT).info["passage_score"] == pytest.approx(1.0)
    one = generate.make_generator(config(max_sentences=1))
    assert one.generate("apple banana", FRUIT).answer == "banana split. [1]"  # the rarer word
    assert one.generate("apple", FRUIT).answer == "apple pie. [1]"  # equal: the earlier
    # sentences that add nothing are not put in front of the one that matches
    padded = [chunk("p", "one two. three four. five six. apple pie.")]
    assert three.generate("apple", padded).answer == "apple pie. [1]"
    # a sentence in between that matches nothing stays: the passage is a piece of the text
    between = [chunk("m", "apple pie. one two. banana split.")]
    assert three.generate("apple banana", between).answer == (
        "apple pie. [1] one two. [1] banana split. [1]"
    )
    two = generate.make_generator(config(max_sentences=2))
    assert two.generate("apple banana", between).answer == "apple pie. [1]"
    # of two passages as good and as long, the one that starts with the better sentence
    around = [chunk("r", "one two. apple pie. three four.")]
    assert two.generate("apple pie", around).answer == "apple pie. [1] three four. [1]"


def test_a_passage_stays_inside_a_paragraph() -> None:
    generator = generate.make_generator(config())
    apart = [chunk("b", "apple pie.\n\nbanana split.")]
    assert generator.generate("apple banana", apart).answer == "apple pie. [1]"
    together = [chunk("t", "apple pie.\nbanana split.")]
    assert generator.generate("apple banana", together).answer == (
        "apple pie. [1] banana split. [1]"
    )


def test_a_passage_says_more_than_the_question() -> None:
    """A line that only repeats the question is not an answer to it."""
    generator = generate.make_generator(config())
    assert generator.generate("apple", [chunk("s", "apple.")]).abstained
    assert generator.generate("?!", FRUIT).abstained
    echo = [chunk("e", "환불 규정 안내\n\n환불 규정.\n\n환불은 구매한 날부터 7일 안에 됩니다.")]
    assert generator.generate("환불 규정", echo).answer == (
        "환불은 구매한 날부터 7일 안에 됩니다. [1]"
    )


def test_a_question_in_the_text_is_not_quoted_but_speaks_for_what_follows() -> None:
    generator = generate.make_generator(config())
    answer = "구매한 날부터 7일 안에 됩니다. [1]"
    same_paragraph = [chunk("q", "환불은 언제까지 되나요?\n구매한 날부터 7일 안에 됩니다.")]
    assert generator.generate("환불은 언제까지 되나요?", same_paragraph).answer == answer
    next_paragraph = [
        chunk(
            "a", "환불은 언제까지 되나요?\n\n구매한 날부터 7일 안에 됩니다.\n\n배송은 3일 걸립니다."
        )
    ]
    assert generator.generate("환불은 언제까지 되나요?", next_paragraph).answer == answer
    asked = (
        "Q. 휴관일은 언제인가요?\nA. 매주 월요일에 쉽니다.\n\n"
        "Q. 연체하면 어떻게 되나요?\nA. 연체한 날짜만큼 대출이 정지됩니다.\n"
    )
    for question, quoted in (
        ("휴관일은 언제인가요?", "A. 매주 월요일에 쉽니다. [1]"),  # not the "Q." line itself
        ("연체하면 어떻게 돼?", "A. 연체한 날짜만큼 대출이 정지됩니다. [1]"),
        ("월요일에 문 여나요?", "A. 매주 월요일에 쉽니다. [1]"),
    ):
        assert generator.generate(question, [chunk("f", asked)]).answer == quoted, question
    # a question at the very end has nothing after it
    alone = [chunk("b", "배송은 3일 걸립니다.\n\n환불은 언제까지 되나요?")]
    assert generator.generate("환불은 언제까지 되나요?", alone).abstained


def test_headings_and_tiny_sentences_are_not_quoted_and_end_a_passage() -> None:
    generator = generate.make_generator(config())
    titled = chunk(
        "t", "저장 위치\n임베딩 벡터는 파일에 저장한다. 색인도 파일에 둔다.", ("설계", "저장 위치")
    )
    out = generator.generate("저장 위치", [titled])
    # not the heading that matches best, but what stands first under it
    assert out.answer == "임베딩 벡터는 파일에 저장한다. [1]"
    assert out.info["missing_words"] == []  # the heading still counts as part of the material
    # the heading and the words of a sentence together choose the sentence
    assert generator.generate("색인 저장 위치", [titled]).answer == "색인도 파일에 둔다. [1]"

    split = chunk("s", "alpha one two.\n중간 제목.\nbeta three four.", ("중간 제목.",))
    assert generator.generate("alpha beta", [split]).answer == "alpha one two. [1]"
    joined = chunk("j", "alpha one two.\nbeta three four.")
    assert generator.generate("alpha beta", [joined]).answer == (
        "alpha one two. [1] beta three four. [1]"
    )
    # a heading inside a chunk is not above any chunk: only the documents know it
    inside = chunk("i", "alpha one two.\n중간 제목. 둘째 줄.\nbeta three four.")
    assert generator.generate("중간 제목 alpha", [inside]).answer == (
        "alpha one two. [1] 중간 제목. [1]"
    )
    told = generate.make_generator(config(), headings={"i": {"중간 제목. 둘째 줄."}})
    # every sentence of a heading line is left out; the heading speaks for what is under it
    assert told.generate("중간 제목", [inside]).answer == "beta three four. [1]"
    assert told.generate("둘째 줄 beta", [inside]).answer == "beta three four. [1]"
    assert told.generate("alpha", [inside]).answer == "alpha one two. [1]"
    other = generate.make_generator(config(), headings={"x": {"alpha one two."}})
    assert other.generate("alpha", [inside]).answer == "alpha one two. [1]"  # another document
    tiny = chunk("y", "alpha one two. 예. beta three four.")  # "예." has one token
    assert generator.generate("alpha beta", [tiny]).answer == "alpha one two. [1]"


NOTE = (
    "우리 집 고양이 나비 이야기\n\n"
    "먹이\n나비는 아침 7시에 참치 캔을 먹는다. 저녁 6시에는 건식 사료를 먹는다.\n\n"
    "병원\n예방 접종은 매년 3월에 한다. 동물 병원은 망원동에 있다.\n"
)


def answer_from(text: str, question: str) -> str:
    source = [chunk("x", text)]
    return generate.ExtractiveGenerator(config(), source).generate(question, source).answer


def test_labels_of_a_plain_text_are_not_quoted() -> None:
    """A short line that is not a statement, with the text going on below it, names a part."""
    generator = generate.make_generator(config())
    note = [chunk("n", NOTE)]
    assert generator.generate("병원은 어디에 있어요?", note).answer == (
        "동물 병원은 망원동에 있다. [1]"
    )
    # asked by the label alone: what stands under it
    assert generator.generate("먹이는 뭐예요?", note).answer == (
        "나비는 아침 7시에 참치 캔을 먹는다. [1]"
    )
    out = generator.generate("병원", note)
    assert out.answer == "동물 병원은 망원동에 있다. [1]" and out.info["missing_words"] == []
    numbered = (
        "고양이 노트\n\n1. 먹이\n나비는 참치 캔을 먹는다.\n\n2. 놀이 시간\n저녁에 15분 논다.\n"
    )
    assert answer_from(numbered, "먹이는 뭐예요?") == "나비는 참치 캔을 먹는다. [1]"
    assert answer_from(numbered, "놀이 시간은 얼마나 돼요?") == "저녁에 15분 논다. [1]"


def test_lines_that_say_something_are_quoted_whatever_their_ending() -> None:
    # a memo without punctuation: only its first line is a title
    memo = "장보기 목록\n우유 두 통\n달걀 한 판\n병원 예약 3월"
    assert answer_from(memo, "병원 예약") == "병원 예약 3월 [1]"
    assert answer_from(memo, "장보기 목록") == "우유 두 통 [1]"
    listed = "준비물은 다음과 같다.\n- 우유 두 통\n- 달걀 한 판\n끝으로 정리한다."
    assert answer_from(listed, "우유") == "- 우유 두 통 [1]"
    # a notice: sentences, "name: value" lines, a statement without a period, a "※" line
    notice = (
        "가을 운동회 안내\n\n아이들이 열심히 준비했습니다.\n"
        "일시: 10월 12일 오전 9시\n장소: 학교 운동장\n"
        "점심은 학교에서 도시락을 제공합니다\n※ 주차장이 좁습니다\n"
        "궁금한 점은 교무실로 물어보세요.\n"
    )
    for question, quoted in (
        ("운동회 장소는 어디인가요?", "장소: 학교 운동장 [1]"),
        ("운동회 일시", "일시: 10월 12일 오전 9시 [1]"),
        ("점심은 어떻게 해요?", "점심은 학교에서 도시락을 제공합니다 [1]"),
        ("주차는요?", "※ 주차장이 좁습니다 [1]"),
    ):
        assert answer_from(notice, question) == quoted, question


def test_a_short_line_right_under_text_is_part_of_the_text() -> None:
    """Without a blank line above it only a plain name is a label: not a line with a topic, a
    number or a command, and not a statement that ends in "^^" or "~"."""
    diary = "3월 2일 일기\n\n아침에 도서관에 갔다.\n저녁은 떡볶이\n맛있었다.\n"
    assert answer_from(diary, "저녁은 뭐 먹었어?") == "저녁은 떡볶이 [1]"
    prices = "미용실 안내\n\n예약은 전화로 받습니다.\n뿌리 염색 5만 원\n현금만 받습니다.\n"
    assert answer_from(prices, "뿌리 염색 얼마야?") == "뿌리 염색 5만 원 [1]"
    readme = (
        "설치 안내\n\n아래 명령으로 설치합니다.\npip install mylib\n문제가 생기면 알려 주세요.\n"
    )
    assert answer_from(readme, "pip로 어떻게 설치해?") == "pip install mylib [1]"
    notice = (
        "운동회 안내\n\n비가 오면 체육관에서 합니다.\n"
        "문의는 교무실(02-123-4567)로 해 주세요 ^^\n끝나면 교실에서 간식을 나눠 줍니다~\n"
        "신청은 9월 30일까지 내 주세요!\n"
    )
    assert answer_from(notice, "문의는 어디로 해요?") == (
        "문의는 교무실(02-123-4567)로 해 주세요 ^^ [1]"
    )
    assert answer_from(notice, "간식은 어디서 나눠 줘?") == (
        "끝나면 교실에서 간식을 나눠 줍니다~ [1]"
    )
    # a plain name is still a label there
    note = "고양이 노트\n\n나비는 참치 캔을 먹는다.\n병원\n동물 병원은 망원동에 있다.\n"
    assert answer_from(note, "병원") == "동물 병원은 망원동에 있다. [1]"


def test_the_first_row_of_a_table_is_not_quoted() -> None:
    table = (
        "대여 안내\n\n장비는 아래 표와 같이 빌려 줍니다.\n\n"
        "장비 | 대여 기간 | 보증금\n카메라 | 3일 | 5만 원\n삼각대 | 7일 | 없음\n"
    )
    assert answer_from(table, "카메라 보증금은 얼마인가요?") == "카메라 | 3일 | 5만 원 [1]"
    assert answer_from(table, "삼각대 대여 기간") == "삼각대 | 7일 | 없음 [1]"


def test_a_question_of_the_material_is_quoted_when_nothing_else_answers() -> None:
    message = "민수에게\n\n자료는 제가 가져가겠습니다. 참, 비밀번호는 1234인 거 알죠?\n"
    assert answer_from(message, "비밀번호는 뭐야?") == "참, 비밀번호는 1234인 거 알죠? [1]"
    assert answer_from(message, "자료는 누가 가져와?") == "자료는 제가 가져가겠습니다. [1]"


def test_words_that_shade_help_to_choose_and_are_never_missing() -> None:
    recipe = (
        "김치찌개 끓이는 법\n\n돼지고기 200g 먼저 볶기\n신김치 한 줌 넣고 같이 볶기\n"
        "물 붓고 20분 끓이기\n"
    )
    for question, quoted in (
        ("제일 먼저 뭘 해야 돼?", "돼지고기 200g 먼저 볶기 [1]"),
        ("같이 볶는 건 뭐야?", "신김치 한 줌 넣고 같이 볶기 [1]"),
    ):
        source = [chunk("r", recipe)]
        out = generate.ExtractiveGenerator(config(), source).generate(question, source)
        assert out.answer == quoted and out.info["missing_words"] == [], question
    source = [chunk("n", NOTE)]
    out = generate.ExtractiveGenerator(config(), source).generate("제일 먼저 뭘 해야 돼?", source)
    assert out.abstained and out.info["missing_words"] == []  # the note has no such word


def test_a_far_heading_does_not_make_an_answer_of_its_own() -> None:
    """The title of the document stands above every source of it: it counts for a sentence
    that has a word of the question, not for one that has none."""
    generator = generate.make_generator(config())
    far = chunk("a", "단계를 나누면 한 단계만 바꿔 볼 수 있다.", ("RAG 개요", "단계를 나누는 이유"))
    near = chunk("b", "RAG는 자료를 먼저 찾아 함께 건네는 방식이다.", ("RAG 개요",))
    assert generator.generate("RAG가 무엇인가요?", [far, near]).answer == (
        "RAG는 자료를 먼저 찾아 함께 건네는 방식이다. [2]"
    )
    params = chunk(
        "p",
        "BM25도 단어 일치 방식이라 다른 표현은 놓친다. k1을 바꾸면 가중치를 다시 만든다.",
        ("BM25", "한계"),
    )
    assert generator.generate("BM25의 k1은 무엇인가요?", [params]).answer == (
        "k1을 바꾸면 가중치를 다시 만든다. [1]"
    )


def test_a_name_in_latin_letters_is_looked_for_as_the_material_spells_it() -> None:
    source = [chunk("e", "패키지는 uv로 설치합니다. 데이터베이스는 PostgreSQL 16을 씁니다.")]
    out = generate.ExtractiveGenerator(config(), source).generate("postgres 버전은?", source)
    assert out.answer == "데이터베이스는 PostgreSQL 16을 씁니다. [1]"
    assert out.info["missing_words"] == ["버전은"]


def test_a_chunk_cut_inside_a_line_makes_no_label() -> None:
    whole = "먹이\n나비는 아침에 참치 캔을 먹는다. 저녁에는 사료를 먹는다.\n"
    head = chunk("d", whole[:10])  # ends with "나비는 아침에": half a line, not a label
    tail = replace(chunk("d", whole[10:]), chunk_id="t", start=10, end=len(whole))
    cut = generate.ExtractiveGenerator(config(), [head, tail])
    assert cut.generate("아침", [head, tail]).answer == "나비는 아침에 [1]"
    assert cut.generate("사료", [head, tail]).answer == "저녁에는 사료를 먹는다. [2]"
    # the label of the first chunk is known, and is not quoted
    assert cut.generate("먹이", [head]).answer == "나비는 아침에 [1]"


def material(**raw: Any) -> generate.ExtractiveGenerator:
    return generate.ExtractiveGenerator(config(**raw), [chunk("n", NOTE)])


@pytest.mark.parametrize(
    ("question", "missing"),
    [
        ("산책은 언제 해?", ["산책은"]),
        ("밥은 언제 줘요?", ["밥은"]),
        ("예방주사를 언제 맞아요?", ["예방주사를"]),  # written "예방 접종": 주사 is nowhere
        ("오늘 날씨 어때?", ["오늘", "날씨"]),
        ("서울 날씨 알려줘", ["서울", "날씨"]),
        ("강아지 산책 시간", ["강아지", "산책"]),  # 시간 is in the note, but only frames this
        ("6시 강아지 산책 알려줘", ["강아지", "산책"]),  # so is 6: a number is no subject
        ("점심 메뉴 추천해줘", ["점심", "메뉴"]),
        ("weather today?", ["weather", "today"]),
    ],
)
def test_declines_when_the_material_has_nothing_of_what_the_question_says(
    question: str, missing: list[str]
) -> None:
    out = material().generate(question, [chunk("n", NOTE)])
    assert out.abstained and out.info["sentences"] == []
    assert out.info["missing_words"] == missing and out.info["missing_share"] == 1.0
    assert not out.info["missing_name"]


@pytest.mark.parametrize(
    ("question", "missing"),
    [
        ("나비는 몇 kg이에요?", ["kg"]),  # the note has 나비, and still
        ("Pinecone 요금제는 얼마인가?", ["Pinecone", "요금제는"]),
        ("GPT-4는 뭐예요?", ["GPT-4"]),
        ("고양이 사료와 참치 캔은 Royal 것을 먹나요?", ["Royal"]),
    ],
)
def test_declines_when_a_name_in_latin_letters_is_missing(
    question: str, missing: list[str]
) -> None:
    out = material().generate(question, [chunk("n", NOTE)])
    assert out.abstained and out.info["missing_name"]
    assert out.info["missing_words"] == missing


@pytest.mark.parametrize(
    ("question", "missing"),
    [
        ("나비 몸무게는 얼마인가요?", ["몸무게는"]),
        ("나비 몸무게는요?", ["몸무게는"]),  # the closing 요 is not part of the word
        ("나비는 몇 살이에요?", ["살"]),  # 이에요 after a noun
        ("나비는 무슨 품종이야?", ["품종"]),
        ("저는 초보인데요 나비는 뭘 먹는지 알려주세요", ["초보"]),
    ],
)
def test_answers_with_what_it_has_and_names_the_missing_word(
    question: str, missing: list[str]
) -> None:
    """One word is not there, another is: the nearest passage is shown, with the word named."""
    out = material().generate(question, [chunk("n", NOTE)])
    assert out.answer == "나비는 아침 7시에 참치 캔을 먹는다. [1]"
    assert out.info["missing_words"] == missing and 0 < out.info["missing_share"] < 1


@pytest.mark.parametrize(
    ("question", "quoted"),
    [
        ("예방접종은 언제 해?", "예방 접종은 매년 3월에 한다."),  # written "예방 접종"
        ("예방 접종은 언제 해요?", "예방 접종은 매년 3월에 한다."),
        ("예방 접종 언제 함?", "예방 접종은 매년 3월에 한다."),
        ("접종은 며칠에 해?", "예방 접종은 매년 3월에 한다."),
        ("예방 접종 날짜가 언제인지 알고 싶습니다", "예방 접종은 매년 3월에 한다."),
        ("병원은 어디 있어?", "동물 병원은 망원동에 있다."),
        ("병원은 어디에 있습니까?", "동물 병원은 망원동에 있다."),
        ("병원 위치 좀 알려 주세요.", "동물 병원은 망원동에 있다."),
        ("병원이 어디에 있는지 자세히 설명해 주세요.", "동물 병원은 망원동에 있다."),
        ("안녕하세요. 병원은 어디에 있나요?", "동물 병원은 망원동에 있다."),
        ("혹시 병원이 어디예요 ㅎㅎ", "동물 병원은 망원동에 있다."),
        ("우리는 언제 병원에 가?", "동물 병원은 망원동에 있다."),
        ("나비는 아침에 뭘 먹나요!", "나비는 아침 7시에 참치 캔을 먹는다."),
        ("나비는 아침에 뭐 먹어?", "나비는 아침 7시에 참치 캔을 먹는다."),
        ("뭐 먹어?", "나비는 아침 7시에 참치 캔을 먹는다."),  # only a predicate
        ("지금은 뭘 먹어?", "나비는 아침 7시에 참치 캔을 먹는다."),
        ("참치캔은 언제 먹어요?", "나비는 아침 7시에 참치 캔을 먹는다."),  # written "참치 캔"
        ("사료는 몇 시에 주나요?", "저녁 6시에는 건식 사료를 먹는다."),
        ("구체적으로 사료는 언제 먹나요?", "저녁 6시에는 건식 사료를 먹는다."),
        ("많은 사료를 줘도 돼?", "저녁 6시에는 건식 사료를 먹는다."),  # 많은: no noun
        ("사료 없이 지내도 돼?", "저녁 6시에는 건식 사료를 먹는다."),
        ("9시에는 사료를 먹나요?", "저녁 6시에는 건식 사료를 먹는다."),  # a number is not named
        ("6시 알려줘", "저녁 6시에는 건식 사료를 먹는다."),
    ],
)
def test_everyday_wording_names_no_missing_word(question: str, quoted: str) -> None:
    """Endings, greetings, pronouns, adverbs, verbs and words that only ask are not words that
    the material has to have."""
    out = material().generate(question, [chunk("n", NOTE)])
    assert out.info["missing_words"] == [] and out.info["missing_share"] == 0.0
    assert out.answer == quoted + " [1]"


@pytest.mark.parametrize(
    "question", ["안녕하세요", "고마워", "밥 줘", "어디서 자?", "쉬는 날이 언제야?"]
)
def test_nothing_to_go_by_is_declined_without_blaming_a_word(question: str) -> None:
    """A greeting, or verbs the material writes another way: no passage, and no word named."""
    out = material().generate(question, [chunk("n", NOTE)])
    assert out.abstained and out.info["missing_words"] == []
    assert out.info["missing_share"] == 0.0


def test_max_missing_makes_it_decline_sooner() -> None:
    generator = material()
    note = [chunk("n", NOTE)]
    # missing = w(간식) / (w(고양이) + w(사료) + w(간식)) = ln 5 / (3 ln 5): each of the two
    # others is in one of the four sentences (ln(1 + 4/1)), 간식 in none (ln(1 + 4))
    out = generator.generate("고양이에게 사료와 간식은 언제 주나요?", note)
    assert out.answer == "저녁 6시에는 건식 사료를 먹는다. [1]"
    assert out.info["missing_words"] == ["간식은"]
    assert out.info["missing_share"] == pytest.approx(1 / 3)
    # a verb or a greeting the material lacks counts on neither side
    same = generator.generate("안녕하세요, 고양이에게 사료와 간식은 언제 주나요?", note)
    assert same.info["missing_share"] == pytest.approx(1 / 3)
    strict = material(max_missing=0.3).generate("고양이에게 사료와 간식은 언제 주나요?", note)
    assert strict.abstained and strict.info["missing_words"] == ["간식은"]
    assert (
        not material(max_missing=0.34)
        .generate("고양이에게 사료와 간식은 언제 주나요?", note)
        .abstained
    )


def test_missing_words_are_measured_against_the_whole_material() -> None:
    # Zebra-9 is in no sentence: missing = ln 6 / (ln(8/3) + ln 6)
    out = shelf().generate("apple Zebra-9", [SHELF[0]])
    assert out.abstained and out.info["sentences"] == []
    assert out.info["missing_words"] == ["Zebra-9"] and out.info["missing_name"]
    assert out.info["missing_share"] == pytest.approx(1 - APPLE)
    # a plain English word is no name: the question is answered with what it shares
    plain = shelf().generate("apple zebra", [SHELF[0]])
    assert plain.answer == "apple pie. [1]" and plain.info["missing_words"] == []
    assert plain.info["passage_score"] == pytest.approx(1.0)  # zebra cannot choose a passage

    # nothing was found at all: declined, and the missing words are still named
    nothing = shelf().generate("apple Zebra-9", [])
    assert nothing.abstained and nothing.citations == ()
    assert nothing.info["missing_words"] == ["Zebra-9"] and nothing.info["sentences"] == []
    assert generate.make_generator(config()).generate("zebra", []).info["missing_words"] == []

    # cherry is in the material but not in the source at hand: not missing
    known = shelf().generate("apple cherry", [SHELF[0]])
    assert known.answer == "apple pie. [1]" and known.info["missing_words"] == []
    # without the material the sources stand in for it
    alone = generate.make_generator(config()).generate("Cherry-9는 뭐야?", [SHELF[0]])
    assert alone.abstained and alone.info["missing_words"] == ["Cherry-9"]


def test_latin_words_are_compared_as_names() -> None:
    made = [
        chunk(
            "v",
            "무작위 SVD는 행렬을 나눈다. GPT-4 모델은 4kg 무게다. top-k 값을 정한다. "
            "TF-IDF와 reranking도 쓴다.",
        )
    ]
    generator = generate.ExtractiveGenerator(config(), made)
    # the particle of "RAG는" is not a word: it must not match the 는 of "SVD는"
    out = generator.generate("RAG는?", made)
    assert out.abstained and out.info["missing_words"] == ["RAG"]
    assert generator.generate("SVD는?", made).answer == "무작위 SVD는 행렬을 나눈다. [1]"
    for known in (
        "gpt4는 뭐예요?",
        "GPT-4가 뭐예요?",
        "몇 kg이에요?",
        "top-k는 뭐예요?",
        "tfidf가 뭐야?",  # written "TF-IDF"
        "rerank는 뭐야?",  # the shorter form of "reranking"
        "TF는 뭐야?",
    ):
        assert generator.generate(known, made).info["missing_words"] == [], known
    # every part of a name has to be there, and a part is a whole word
    assert generator.generate("GPT-5는 뭐예요?", made).info["missing_words"] == []  # a number
    assert generator.generate("top-p는 뭐예요?", made).info["missing_words"] == ["top-p"]
    assert generator.generate("SV는 뭐예요?", made).info["missing_words"] == ["SV"]
    assert generator.generate("rerankers는?", made).info["missing_words"] == ["rerankers"]


def test_a_question_in_english() -> None:
    """Only what looks like a name can be missing; "which", "does" and "port" are not names."""
    notes = [
        chunk("e", "The server uses PostgreSQL 16 on port 5432. Backups run every night at 2 AM.")
    ]
    generator = generate.ExtractiveGenerator(config(), notes)
    for question, quoted in (
        ("Which port does PostgreSQL use?", "The server uses PostgreSQL 16 on port 5432. [1]"),
        ("postgres port?", "The server uses PostgreSQL 16 on port 5432. [1]"),
        ("When do backups run?", "Backups run every night at 2 AM. [1]"),
    ):
        out = generator.generate(question, notes)
        assert out.answer == quoted and out.info["missing_words"] == [], question
    out = generator.generate("What is Kubernetes?", notes)
    assert out.abstained and out.info["missing_words"] == ["Kubernetes"]
    assert generator.generate("Does it use Redis?", notes).info["missing_words"] == ["Redis"]


def test_min_score() -> None:
    assert shelf(min_score=0.35).generate("apple banana", [SHELF[0]]).answer == "apple pie. [1]"
    low = shelf(min_score=0.36).generate("apple banana", [SHELF[0], SHELF[2]])
    assert low.abstained and low.info["passage_score"] == 0.0  # APPLE = 0.354 in both
    assert shelf(min_score=0.36).generate("apple banana", [SHELF[0], SHELF[1]]).answer == (
        "banana split. [2]"
    )


def test_sentence_offsets_are_positions_in_the_document() -> None:
    text = "apple pie. banana split."
    moved = Chunk("d:3", "d", "d.md", 3, 100, 100 + len(text), text, ())
    out = generate.make_generator(config()).generate("banana", [moved])
    assert [(s["start"], s["end"]) for s in out.info["sentences"]] == [(111, 124)]


def test_max_contexts_limits_generator_and_prompt() -> None:
    generator = generate.make_generator(config(max_contexts=1))
    out = generator.generate("임베딩 벡터 저장", DOCS[::-1])
    assert out.abstained
    assert "guide.md" not in out.prompt


def test_ollama_parses_citations_and_passes_options() -> None:
    client = FakeClient("  파일에 저장합니다 [2][1]. 또 [2] 그리고 [7], [0].\n")
    cfg = config(kind="ollama", model="m", temperature=0.5, seed=3)
    out = generate.make_generator(cfg, client=client).generate("어디?", DOCS)
    assert out.answer == "파일에 저장합니다 [2][1]. 또 [2] 그리고 [7], [0]."
    assert [(c.marker, c.chunk_id) for c in out.citations] == [(1, "guide"), (2, "weather")]
    assert out.info == {
        "kind": "ollama",
        "model": "m",
        "truncated_sources": [],
        "invalid_markers": [0, 7],
        "abstain_phrase_in_answer": False,
    }
    assert not out.abstained
    assert client.calls[0]["model"] == "m"
    assert client.calls[0]["options"] == {"temperature": 0.5, "seed": 3}
    assert client.calls[0]["messages"] == [{"role": "user", "content": out.prompt}]


def test_ollama_abstain_and_empty_contexts() -> None:
    client = FakeClient(generate.ABSTAIN_TEXT)
    generator = generate.make_generator(config(kind="ollama", model="m"), client=client)
    assert generator.generate("q", DOCS).abstained
    assert generator.generate("q", []).abstained
    assert len(client.calls) == 1  # no model call without contexts


def test_settings_and_enabled() -> None:
    assert config()["kind"] == "extractive"
    assert config()["max_contexts"] == 5 and config()["min_score"] == 0.1
    assert generate.normalize_config(config()) == config()
    assert config(kind="ollama", model="m")["base_url"] == "http://127.0.0.1:11434"
    assert config(kind="none") == {"kind": "none"}
    assert not generate.enabled(config(kind="none"))
    assert generate.enabled(config())
    with pytest.raises(ConfigError):
        generate.make_generator(config(kind="none"))


@pytest.mark.parametrize(
    "raw",
    [
        {"kind": "gpt"},
        {"kind": "none", "max_contexts": 3},
        {"max_contexts": 0},
        {"max_contexts": 21},
        {"max_context_chars": 99},
        {"max_sentences": 11},
        {"min_score": 1.1},
        {"model": "m"},
        {"kind": "ollama"},
        {"kind": "ollama", "model": "m", "max_sentences": 2},
        {"kind": "ollama", "model": "m", "temperature": -1},
        {"kind": "ollama", "model": "m", "timeout_s": 0},
    ],
)
def test_bad_settings(raw: dict[str, Any]) -> None:
    with pytest.raises(ConfigError):
        generate.normalize_config(raw)


def test_rerank_then_generate_through_the_lab(tmp_path: Path) -> None:
    results = [
        QueryResult(
            "q1", "임베딩 벡터는 어디에 저장하나요?", (Hit("weather", 1, 2.0), Hit("guide", 2, 1.0))
        ),
        QueryResult("q2", "아무 결과도 없는 질문", ()),
    ]

    def chunking(ctx: StageContext) -> None:
        write_jsonl(ctx.out_dir / CHUNKS_FILE, (c.to_dict() for c in DOCS))

    def retrieval(ctx: StageContext) -> None:
        write_jsonl(ctx.out_dir / RESULTS_FILE, (r.to_dict() for r in results))

    lab = Lab(tmp_path)
    try:
        chunks = lab.run_stage(stage="chunk", version="t", config={}, fn=chunking).artifact
        retrieved = lab.run_stage(stage="retrieve", version="t", config={}, fn=retrieval).artifact
        ranking = lab.run_stage(
            stage="rerank",
            version=rerank.VERSION,
            config=rerank.normalize_config({"kind": "lexical", "weight": 1.0}),
            inputs={"retrieval": retrieved, "chunks": chunks},
            fn=rerank.run,
        )
        answered = lab.run_stage(
            stage="generate",
            version=generate.VERSION,
            config=config(max_contexts=1),
            inputs={"ranking": ranking.artifact, "chunks": chunks},
            fn=generate.run,
        )
        ranked = read_query_results(ranking.artifact.file(RESULTS_FILE))
        answers = read_answers(answered.artifact.file(ANSWERS_FILE))
    finally:
        lab.close()

    assert [h.chunk_id for h in ranked[0].hits] == ["guide", "weather"]
    assert ranked[1].hits == () and set(ranked[0].timing_ms) == {"rerank"}
    assert ranking.stats == {
        "kind": "lexical",
        "n_queries": 2,
        "top_n": 5,
        "avg_rank_shift": 1.0,
        "n_top1_changed": 1,
    }
    assert [a.query_id for a in answers] == ["q1", "q2"]
    assert answers[0].context_chunk_ids == ("guide",)
    assert [c.chunk_id for c in answers[0].citations] == ["guide"]
    assert answers[1].abstained and answers[1].context_chunk_ids == ()
    assert "아무 결과도 없는 질문" in answers[1].prompt
    assert set(answers[0].timing_ms) == {"generate"}
    assert answered.stats == {
        "kind": "extractive",
        "model": None,
        "n_queries": 2,
        "n_abstained": 1,
        "avg_citations": 0.5,
    }


def test_run_rejects_a_ranking_of_other_chunks(tmp_path: Path) -> None:
    def chunking(ctx: StageContext) -> None:
        write_jsonl(ctx.out_dir / CHUNKS_FILE, [DOCS[0].to_dict()])

    def ranked(ctx: StageContext) -> None:
        result = QueryResult("q", "q", (Hit("gone", 1, 1.0),))
        write_jsonl(ctx.out_dir / RESULTS_FILE, [result.to_dict()])

    lab = Lab(tmp_path)
    try:
        inputs = {
            "chunks": lab.run_stage(stage="chunk", version="t", config={}, fn=chunking).artifact,
            "ranking": lab.run_stage(stage="rerank", version="t", config={}, fn=ranked).artifact,
        }
        with pytest.raises(Exception) as failure:
            lab.run_stage(
                stage="generate",
                version=generate.VERSION,
                config=config(),
                inputs=inputs,
                fn=generate.run,
            )
    finally:
        lab.close()
    assert isinstance(failure.value.__cause__, DataError)


def test_extractive_reads_only_the_part_of_a_source_that_the_prompt_shows() -> None:
    hidden = "임베딩 벡터는 파일에 저장한다."
    long = chunk("long", "가나다 라마바 사아자. " * 10 + hidden)
    cut = config(max_context_chars=100)
    assert hidden not in generate.build_prompt("임베딩 벡터는 어디에 저장하나요?", [long], cut)
    answer = generate.ExtractiveGenerator(cut).generate("임베딩 벡터는 어디에 저장하나요?", [long])
    assert answer.abstained and hidden not in answer.answer

    whole = config(max_context_chars=2000)
    answer = generate.ExtractiveGenerator(whole).generate(
        "임베딩 벡터는 어디에 저장하나요?", [long]
    )
    assert answer.answer == f"{hidden} [1]"


# The first question shares no token with the sources; the second has no token at all.
@pytest.mark.parametrize("question", ["Pinecone pricing plan", "???"])
def test_extractive_never_takes_a_zero_score_sentence(question: str) -> None:
    out = generate.make_generator(config(min_score=0.0)).generate(question, DOCS)
    assert out.abstained and out.answer == generate.ABSTAIN_TEXT
    assert out.citations == () and out.info["sentences"] == []


def test_extractive_min_score_zero_keeps_only_matching_sentences() -> None:
    out = generate.make_generator(config(min_score=0.0)).generate("banana", FRUIT)
    assert out.answer == "banana split. [1]"


def test_the_stage_gives_the_generator_the_whole_material(tmp_path: Path) -> None:
    """A word that only an unranked chunk holds is known to the generator of the stage."""
    result = QueryResult("q", "apple cherry", (Hit("a", 1, 1.0),))

    def chunking(ctx: StageContext) -> None:
        write_jsonl(ctx.out_dir / CHUNKS_FILE, (c.to_dict() for c in SHELF))

    def ranking(ctx: StageContext) -> None:
        write_jsonl(ctx.out_dir / RESULTS_FILE, [result.to_dict()])

    lab = Lab(tmp_path)
    try:
        chunks = lab.run_stage(stage="chunk", version="t", config={}, fn=chunking).artifact
        ranked = lab.run_stage(stage="rerank", version="t", config={}, fn=ranking).artifact
        answered = lab.run_stage(
            stage="generate",
            version=generate.VERSION,
            config=config(),
            inputs={"ranking": ranked, "chunks": chunks},
            fn=generate.run,
        )
        (answer,) = read_answers(answered.artifact.file(ANSWERS_FILE))
    finally:
        lab.close()
    assert answer.answer == "apple pie. [1]" and answer.generator["missing_words"] == []


@pytest.mark.parametrize(
    ("reply", "abstained", "phrase_inside"),
    [
        ("제공된 자료에서 근거를 찾지 못했습니다.", True, False),
        ("제공된 자료에서 근거를 찾지 못했습니다", True, False),
        ('"제공된 자료에서  근거를\n찾지 못했습니다。" [1]', True, False),
        (
            "RRF는 순위를 쓴다 [1]. 다만 가격은 제공된 자료에서 근거를 찾지 못했습니다.",
            False,
            True,
        ),
        ("제공된 자료에서는 근거를 찾지 못했습니다.", False, False),
    ],
)
def test_ollama_abstain_is_an_exact_match_after_normalization(
    reply: str, abstained: bool, phrase_inside: bool
) -> None:
    generator = generate.make_generator(config(kind="ollama", model="m"), client=FakeClient(reply))
    out = generator.generate("q", DOCS)
    assert out.abstained is abstained
    assert out.info["abstain_phrase_in_answer"] is phrase_inside
    if abstained:
        assert out.citations == ()


@pytest.mark.parametrize("kind", ["extractive", "ollama"])
def test_truncated_sources_are_recorded(kind: str) -> None:
    extra = {"model": "m"} if kind == "ollama" else {}
    generator = generate.make_generator(
        config(kind=kind, max_context_chars=100, **extra), client=FakeClient("답 [1]")
    )
    # 100 characters fit exactly; 101 are cut.
    contexts = [chunk("a", "가" * 101), chunk("b", "나" * 100), chunk("c", "다" * 150)]
    assert generator.generate("q", contexts).info["truncated_sources"] == [1, 3]
    assert generator.generate("q", DOCS).info["truncated_sources"] == []
    assert generator.generate("q", []).info["truncated_sources"] == []
