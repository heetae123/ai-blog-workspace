"""Which words of a question name something (aibw_rag.core.wording)."""

from __future__ import annotations

import pytest

from aibw_rag.core.wording import NamedWord, is_asking, named_words, read_question


def shown(question: str) -> list[str]:
    return [word.typed for word in named_words(question)]


@pytest.mark.parametrize(
    ("question", "named"),
    [
        ("요금제는 얼마인가요?", ["요금제는"]),
        ("병원에서 고양이한테 주사를 놓나요?", ["병원에서", "고양이한테", "주사를"]),
        ("나비는 몇 살이에요?", ["나비는", "살"]),  # the copula is not part of the noun
        ("나비 몸무게는요?", ["몸무게는"]),  # nor is a closing 요
        ("나비 혈액형이요?", ["혈액형이"]),
        ("Pinecone이 뭐야? GPT-4는? 몇 kg이에요?", ["Pinecone", "GPT-4", "kg"]),
        # no ending that shows a noun: left out, whatever it is
        ("강아지 산책 알려줘", []),
        ("자세히 설명해 주세요.", []),
        ("안녕하세요! 혹시 좀 알려 줄래요 ㅎㅎ", []),
        # the predicate a sentence ends on, before any closing mark
        ("고양이가 먹나요? 자나요! 노나요~ 있는가", ["고양이가"]),
        # endings that verbs have too
        ("줘도 돼? 넣고 빼면 하나", []),
        ("먹는 것은 사용하는 값이 되는 때를", []),  # 먹는: 는 after a consonant is a verb
        # words that ask, join, or frame the question
        ("무엇이 어떻게 왜 언제 누가 몇", []),
        ("그리고 가장 자주 다른 모든", []),
        ("이유는 방법을 차이가 날짜가 횟수는 주기는요?", []),
        ("3월은 7시에 15분을 100", []),  # numbers
    ],
)
def test_named_words(question: str, named: list[str]) -> None:
    assert shown(question) == named


def test_readings_and_loose_words() -> None:
    def one(word: str) -> NamedWord:
        (found,) = named_words(word + " 뭐예요")
        return found

    assert one("고양이").readings == ("고양", "고양이")  # 이 may be a particle or the noun's end
    assert one("놀이").readings == ("놀", "놀이")
    assert one("회의").readings == ("회", "회의")
    assert one("병원에서").readings == ("병원",) and not one("병원에서").loose
    assert one("주사를").readings == ("주사",) and not one("주사를").loose
    # 은/는 end verbs and adjectives too ("두는", "좋은"): the start is enough to know them
    assert one("몸무게는").loose and one("좋은").loose and one("두는").loose
    assert one("RAG는").latin == ("rag",) and one("RAG는").readings == ()
    assert one("text-embedding-3-large").latin == ("text", "embedding", "large")


def test_other_words_and_each_word_once() -> None:
    read = read_question("고양이에게 위험한 음식은 뭐야? 3월에 알려 주세요. 음식은 이유는?")
    assert [word.typed for word in read.named] == ["고양이에게", "음식은"]
    assert read.others == ("위험한", "3", "이유")
    assert read.framing == {"3", "이유"}  # a number, and a noun that frames the question
    assert read.quiet == {"뭐야", "알려", "주세요"}
    # the particle of a noun is known where the ending is surely one
    assert read.nouns == {"고양이에게": "고양이", "음식은": "음식", "이유는": "이유"}
    bare = read_question("강아지 산책 방법")
    assert (bare.named, bare.others, bare.framing) == ((), ("강아지", "산책", "방법"), {"방법"})
    # one syllable without an ending says too little
    short = read_question("밥 줘")
    assert (short.named, short.others, short.quiet) == ((), (), {"줘"})
    assert is_asking("무엇인가요") and is_asking("며칠에") and is_asking("왜")
    assert not is_asking("왜곡은")


@pytest.mark.parametrize(
    ("question", "framing"),
    [
        # the predicate a sentence ends on; a noun at the end is not one
        ("나비는 뭘 먹어?", {"먹어"}),
        ("총 얼마나 걸림", {"걸림"}),
        ("서울 날씨", set()),
        # verb forms inside the sentence
        (
            "먹어도 챙겨야 가서 주면 먹다가 늦게 넣는 값",
            {"먹어도", "챙겨야", "가서", "주면", "먹다가", "늦게", "넣는"},
        ),
        ("온도 지도 분야 문서 라면 무게 값", set()),  # nouns that end alike
        ("만들 수 있어?", {"만들"}),
        ("익지 않은 고기", {"익지"}),
        ("누구 차 타고 가?", {"타고"}),
        ("김치찌개 끓이는 법", {"끓이는"}),
        ("먹어서는 안 되는 것은?", {"먹어서는"}),
        # a short word in 은/는 before a noun is more likely a verb; before a word that asks
        # it is the topic
        ("쉬는 날이 언제야?", {"쉬는"}),
        ("많은 간식을 줘도 돼?", {"많은", "줘도"}),
        ("챙기는 사람은 누구야?", {"챙기는", "사람"}),
    ],
)
def test_words_that_only_frame_a_question(question: str, framing: set[str]) -> None:
    read = read_question(question)
    assert read.framing == framing


def test_a_topic_before_a_word_that_asks_is_named() -> None:
    assert shown("밥은 언제 줘?") == ["밥은"]
    assert shown("몸무게는 지금 얼마야?") == ["몸무게는"]
    assert shown("밥은 하루에 몇 번 줘?") == ["밥은", "하루에"]  # a topic, not "많은" or "쉬는"


@pytest.mark.parametrize(
    "question",
    [
        "안녕하세요 고마워 감사합니다",
        "우리는 지금은 저희가 평소에 뭘 해?",
        "구체적으로 자세히 깔끔하게 어떻게 하나요?",
        "설명해 주세요",
        "좀 알려주실 수 있나요?",
        "궁금해요 알고 싶어요",
    ],
)
def test_quiet_words_say_nothing_about_the_material(question: str) -> None:
    read = read_question(question)
    assert read.named == () and set(read.others) <= read.framing


def test_a_question_in_latin_letters() -> None:
    read = read_question("Which port does PostgreSQL use on GPT-4?")
    assert [word.typed for word in read.named] == ["PostgreSQL", "GPT-4"]
    assert read.others == ("port", "use") and read.quiet == {"Which", "does", "on"}
    # the first word has a capital whatever it is; inside the sentence a capital shows a name
    assert shown("Backups run when?") == [] and shown("Does it use Redis?") == ["Redis"]
    # in a Korean question every word in Latin letters is a name
    assert shown("pinecone 가격은?") == ["pinecone", "가격은"]


@pytest.mark.parametrize(
    ("question", "named"),
    [
        # a topic in 은/는 before a word that says when, where or how often
        ("목욕은 한 달에 몇 번 해?", ["목욕은"]),
        ("물은 하루에 몇 번 줘?", ["물은", "하루에"]),
        ("병원은 토요일에도 열어?", ["병원은", "토요일에도"]),
        ("나비는 아침에 무엇을 먹나요?", ["나비는", "아침에", "무엇을"][:2]),
        ("두부는 간식으로 줘도 돼?", ["두부는", "간식으로"]),
        # a verb or an adjective describing the noun after it
        ("내놓은 숫자의 크기", []),
        ("시키는 게 좋은가요?", []),
        ("쉬는 날에 뭐 해?", []),
        ("마시는 물을 바꿔?", ["물을"]),
        # nouns that end like those verbs do
        ("시작은 언제야?", ["시작은"]),
        ("성적은 과목마다 달라?", ["성적은"]),
    ],
)
def test_a_topic_or_a_word_that_describes(question: str, named: list[str]) -> None:
    assert shown(question) == named


def test_a_verb_before_a_helping_verb_and_a_shared_particle() -> None:
    assert read_question("이빨은 언제 닦아 줘?").framing == {"닦아"}
    assert read_question("책 읽어 주세요").framing == {"읽어"}
    assert read_question("과자 줘").framing == set()  # a noun: 자 does not end such a verb
    # 만, 도, 마다 end verbs too, so the word is not named; its noun is known for looking up
    read = read_question("캔만 먹어? 달마다 뭐 해? 나비도 가?")
    assert [word.typed for word in read.named] == []
    assert {word: read.nouns[word] for word in ("캔만", "달마다", "나비도")} == {
        "캔만": "캔",
        "달마다": "달",
        "나비도": "나비",
    }


def test_words_that_shade_and_words_that_stay() -> None:
    read = read_question("제일 먼저 뭘 해야 돼?")
    assert read.shades == {"제일", "먼저"} and read.shades <= read.quiet
    assert read_question("매년 뭐 해요?").shades == {"매년"}
    assert read_question("지금은 뭘 먹어?").shades == {"지금은"}
    assert not read_question("안녕하세요 알려 주세요").shades
    # a request is a verb with a helping verb or an ending, not every word that starts alike
    assert shown("알고리즘이 뭐야?") == ["알고리즘이"]
    assert shown("찾아보기는 어떻게 만들어?") == ["찾아보기는"]
    assert {"알려줘", "찾아줘", "설명해", "알고", "궁금해요"} <= read_question(
        "알려줘 찾아줘 설명해 알고 싶어 궁금해요"
    ).quiet
    # 하다 where a sentence ends is quiet; a noun that starts with the same syllable is not
    for noun in ("하루", "할머니", "한라산"):
        assert noun not in read_question(noun).quiet, noun
    for ending in ("하나요", "해요", "합니다", "있는가", "없어요", "돼"):
        assert ending in read_question(f"고양이가 {ending}").quiet, ending
    assert "해" in read_question("운동회 언제 해?").quiet  # the verb, not the year
    # nouns that mean nothing alone choose no passage
    assert {"건", "일을"} <= read_question("위험한 건 뭐야? 무슨 일을 해요?").quiet
