"""Which words of a question name something that the material has to contain.

There is no morphological analyzer here, so a Korean word is only counted when its form shows
that it is a noun. When the form does not tell, the word is left out: wrongly saying "your
material does not have this word" about a verb or a greeting is worse than saying nothing.

Named:

- a word with Latin letters in a Korean question ("Pinecone", "GPT-4는", "kg이에요"): its Latin
  parts; in a question written in Latin letters only the words that look like a name
  ("PostgreSQL", "GPT-4", a capital inside the sentence), not "port" or "backups";
- a Korean word that ends in a particle only nouns take ("요금제는", "병원에서", "밥을"), in the
  form the sound of the noun allows (는/를/가 after a vowel, 은/을/이 after a consonant);
  은/는 also end verbs and adjectives ("두는", "좋은"), so such a word is only ``loose``ly a
  noun: the start of it is enough to know it. Before another noun it is the topic ("밥은
  하루에", "나비는 아침에") or it describes that noun ("쉬는 날", "많은 간식", "챙기는 사람"):
  it is taken for a describing verb, and not named, when its stem is a common verb or
  adjective, or ends as verbs of two syllables do while the next word sets no scene;
- a Korean word followed by the copula ("살이에요", "달인가요").

Not named: words that ask ("무엇", "언제", "며칠"), numbers, a word without such an ending
("강아지", "알려", "자세히"), the predicate a sentence ends on ("되나요", "먹어", "줘"), verbs in
a noun-like form ("사용하는", "먹는", "먹어서는"), endings that verbs share with nouns ("줘도",
"넣고"), adverbs ("구체적으로"), and everyday words that frame a question without being its
subject ("것은", "이유가", "방법을").

Quiet words are left out even when a passage is chosen: they ask, join, greet or request
("언제", "그리고", "우리는", "안녕하세요", "알려주세요", "하나요") and say nothing about the
material. Those that shade a sentence ("먼저", "같이", "매년", "지금은") are never missing
either, but they do help to choose a passage when the material has them.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from .tokenize import normalize_text

_ASKING = re.compile(
    r"(?:무엇|무슨|뭐|뭘|뭔|뭣|어떻|어떤|어때|어떠|어느|어찌|얼마|언제|어디|누구|누가|누군"
    r"|몇|며칠).*|왜"
)
# Words that shade a sentence: how much, how often, when, in what order. A question may use
# one without the material having it, so it is never a missing word; but when the material has
# it too ("먼저 볶기", "매년 3월"), it helps to choose the passage.
_SHADES = frozenset(
    "자주 가장 매우 너무 정말 아주 조금 많이 거의 항상 보통 주로 바로 먼저 나중에 "
    "다시 새로 같이 함께 제일 모두 전부 서로 직접 따로 동안 이상 이하 이내 "
    "지금 요즘 요새 평소 최근 현재 이제 아까 방금 매번 한번 한꺼번 "
    "매일 매주 매달 매월 매년 날마다 가끔 종종 절대 반드시 미리 오래 계속 잠깐".split()
)
# Whole words that join or shade a sentence.
_FUNCTION_WORDS = _SHADES | frozenset(
    "잘 더 덜 좀 꼭 또 혹시 그럼 그냥 "
    "그리고 그런데 그래서 그러면 하지만 또는 혹은 및 "
    "이 그 저 이런 그런 저런 모든 각 여러 다른 같은 안 못 않은 않는 않을 않고 않아 아닌 "
    "위해 대해 대한 통해 따라 때문에 "
    "하는 되는 있는 없는 하면 되면 하고 해서 해야 되어 있다 없다 한다 된다 없이 깨끗이 굳이 "
    "이게 그게 저게 이건 그건 저건 이거 그거 저거 "
    # who is asking: closed classes that a note about something else does not contain
    "나 저 너 내 제 네 우리 저희 당신 여러분 자기 본인 "
    # greetings and thanks
    "안녕 안녕하세요 안녕하십니까 고마워 고마워요 고맙습니다 감사합니다 감사해요 "
    "수고하세요 죄송합니다 죄송한데 실례합니다 실례지만 저기요 "
    # the helping verb of a request
    "주세요 주실 주실래요 주시겠어요 줄래 줄래요 주라 주렴".split()
)
# A request, not something the material would say ("알려줘", "설명해 주세요", "궁금해요").
# Not "알고리즘" or "찾아보기": after the verb only a helping verb or an ending may follow.
_REQUEST = re.compile(
    r"(?:알려|가르쳐|설명해|말해|말씀해|보여|찾아)(?:[줘주줄봐요].*)?|알고|궁금.*|부탁.*|싶.*"
)
# 하다, 되다, 있다, 없다 where a sentence ends: they carry the ending, not the meaning. The
# endings are listed, so that "하루", "할머니" and "한라산" stay words.
_LIGHT_VERB = re.compile(
    r"[하되](?:나요?|니|냐|지요?|죠|는지요?|는가요?|는데요?|자|게|고|면|며)?"
    r"|[해돼](?:요|서|도|야|라)?"
    r"|[합됩](?:니다|니까)"
    r"|[할될](?:까요?|래요?|게요?|지)?"
    r"|[한된](?:다|대요?|가요?|지)?"
    r"|[했됐있없](?:어요?|나요?|니|냐|지요?|죠|다|습니다|습니까|는지요?|는가요?|는데요?|네요?"
    r"|을까요?|음|고)?"
)
# Verb forms that end like a noun with a particle ("먹어서는", "쓰다가", "구체적으로").
_VERB_FORM = re.compile(
    r".+(?:[어아여해]서|하고|으면|하면|다가|지만|는데|은데|니까|려고|도록|면서|적으로)"
    r"(?:는|은|도|요)?"
)
# An adverb says how, not what ("구체적으로", "자세히", "깔끔하게").
_ADVERB = re.compile(r".+(?:적으로|적인|스럽게|하게|히)")
# Nouns that end like a verb form ("라면" like "주면", "무게" like "늦게").
_NOT_VERB_FORMS = frozenset("라면 화면 표면 장면 지면 무게 가게 집게".split())
_AFTER_A_VERB = frozenset("수 때 줄".split())  # "만들 수 있어", "먹을 때"
_NEGATES = re.compile(r"(?:않|못|말|안).*")  # "익지 않은"
# "닦아 줘", "읽어 주세요", "빗겨 봐": the verb before a helping verb ends in one of these.
_HELPING_VERB = re.compile(r"[줘주줄줍봐볼].*")
_BEFORE_A_HELPING_VERB = frozenset("아어여해워와겨려혀져쳐셔꿔내써켜")
# A word in 은/는 before a noun is its topic ("밥은 하루에") or describes it ("많은 간식",
# "쉬는 날"). It describes when its stem is one of these verbs and adjectives.
_CLOSED_STEMS = frozenset(
    "많 작 좋 높 같 깊 짧 넓 늦 젊 낮 얇 굵 맑 밝 싫 옳 먹 받 읽 잡 찾 남 죽 입 씻 닦 놓 넣 "
    "앉 숨 잃 적 굳 늙 붉 볶 섞 깎 꺾 닫 쏟 얻 믿 묻 씹 뽑 좁 맞 낳 쌓 닮 벗 웃 젖 잊 "
    "있 없 괜찮 수많 알맞 똑같".split()
)
# Longer verbs end in one of these ("내놓은", "주고받은"); nouns hardly do. Left out of the
# stems above: syllables that end nouns too ("시작은", "성적은", "수입은").
_CLOSED_STEM_ENDS = frozenset(
    "많 좋 높 같 깊 짧 넓 늦 낮 얇 굵 맑 밝 싫 옳 먹 받 읽 잡 찾 씻 닦 놓 넣 앉 잃 볶 섞 깎 "
    "닫 얻 믿 묻 맞 쌓 닮 벗 웃 젖 잊 있 없".split()
)
_OPEN_STEMS = frozenset(
    "쉬 자 가 주 오 보 타 사 서 쓰 두 끄 켜 노 우 아 드 여 뛰 크 싸 짜 까 따 펴 빼 깨 떼".split()
)
# Verbs of two syllables end in these ("챙기는", "마시는", "다니는"); nouns in others ("나비는").
_VERB_STEM_ENDS = frozenset("기리이히지치시르우추내드니꾸누가오보주")
# A word that says where, when or how often: before it stands a topic, not a describing verb.
_SCENE = re.compile(
    r"(.+?)(?:에서는|에서도|에서|에는|에도|에만|에게|한테|까지|부터|으로|로|마다|에)"
)
_COUNTING = frozenset("한 두 세 네 몇".split())
# Particles that verbs share ("줘도", "하나"): taken off only for looking a word up.
_SHARED_PARTICLES = ("마다", "이랑", "하고", "랑", "도", "만", "와", "과", "로")
_PREDICATE_ENDS = frozenset("요다까죠니나지래네냐게데군걸자야")
_A_EO_VOWELS = frozenset({0, 1, 4, 6, 9, 10, 14})  # ㅏ ㅐ ㅓ ㅕ ㅘ ㅙ ㅝ: "가도", "해야", "줘서"
_ENGLISH_FUNCTION_WORDS = frozenset(
    "a an the this that these those it its is are was were be been am do does did done "
    "can could should would will shall may might must have has had "
    "what which when where who whom whose why how "
    "of in on at to for from by with about into over under than as and or but if not no "
    "i me my we our you your he she they them their there here "
    "many much long often far please tell show explain me us".split()
)
# Nouns that frame a question ("X의 이유는", "X하는 방법을"): what is asked about X, not X.
_FRAME_NOUNS = frozenset(
    "것 거 건 게 때 수 줄 등 중 곳 데 점 쪽 번 개 말 답 예 날 달 해 일 값 양 법 "
    "이것 그것 저것 여기 거기 무엇 누구 하나 "
    "경우 정도 때문 이유 까닭 방법 방식 역할 뜻 의미 정의 종류 차이 차이점 공통점 목적 "
    "문제 문제점 장점 단점 특징 기능 개념 원리 과정 순서 단계 예시 결과 영향 조건 기준 "
    "시간 날짜 요일 기간 주기 횟수 개수 수치 숫자 크기 비율 위치 장소 이름 사람 "
    "내용 부분 관계 필요 사용 이용 다음 이전 이후 사이 처음 마지막 나중 "
    "형태 상태 상황 현상 용어 설명 요약 질문 이야기 얘기".split()
)
# Those that mean nothing alone ("위험한 건", "먹는 것은", "무슨 일을 해요"): no passage is
# chosen for them.
_EMPTY_NOUNS = frozenset("것 거 건 게 수 줄 데 등 중 때 번 개 점 쪽 일 말".split())
# Particles that only a noun takes, longest first. Those in _AFTER_VOWEL / _AFTER_CONSONANT also
# have to fit the last sound of the noun. 도, 만, 로, 고, 나, 와, 과, 랑 are left out: verbs end
# in the same syllables ("줘도", "넣고", "하나").
_PARTICLES = (
    "에서는 에서도 에게는 에게도 한테는 한테도 으로는 으로도 부터는 까지는 까지도 보다는 "
    "에서 에게 한테 으로 부터 까지 보다 처럼 이랑 이란 에는 에도 은 는 을 를 이 가 의 에"
).split()
_AFTER_VOWEL = frozenset({"는", "를", "가"})
_AFTER_CONSONANT = frozenset({"은", "을", "이", "이랑", "이란", "으로", "으로는", "으로도"})
# After these the word as typed is a likely noun too ("고양이", "놀이", "회의", "휴가", "가을").
_AMBIGUOUS = frozenset({"이", "가", "을", "의", "에"})
# Verbs and adjectives end in these too ("두는", "좋은", "먹을", "높이"): such a word is only
# loosely a noun.
_ALSO_VERB_ENDINGS = frozenset("은는을이")
_COPULA = re.compile(
    r"(.+?)(이에요|이예요|예요|인가요|인가|인지요|인지|입니까|입니다|이야|일까요|일까|이죠"
    r"|이지요|인데요)"
)
_COPULA_AFTER_CONSONANT = frozenset({"이에요", "이예요", "이야"})
_COPULA_AFTER_VOWEL = frozenset({"예요"})
_POLITE_NOUN = re.compile(r"(.+[은는이])요")  # "몸무게는요", "이름이요"
_ENDS_SENTENCE = frozenset("?!.~…。？！")
_EDGES = re.compile(r"^[\W_]+|[\W_]+$")
_HANGUL = re.compile(r"[가-힣]+")
_JAMO = re.compile(r"[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\ud7b0-\ud7ff]+")  # "ㅎㅎ"
_NUMBER = re.compile(r"\d+")
_LATIN_ONLY = re.compile(r"[A-Za-z]+")
_LATIN_PART = re.compile(r"[A-Za-z0-9]*[A-Za-z][A-Za-z0-9]*")
_THROUGH_LATIN = re.compile(r".*[A-Za-z0-9]")


@dataclass(frozen=True)
class NamedWord:
    """A word of the question that names something."""

    typed: str  # as written, for showing; without a copula or a closing "요" ("살", "생일은")
    latin: tuple[str, ...] = ()  # lower-cased Latin parts; empty for a Korean word
    readings: tuple[str, ...] = ()  # Korean nouns it may be; it is known when one of them is
    loose: bool = False  # may be a verb as well: the start of it is enough to know it


def is_asking(word: str) -> bool:
    """Whether a word only asks ("무엇인가요", "어떻게", "몇")."""
    return _ASKING.fullmatch(word) is not None


def ends_in_consonant(syllable: str) -> bool:
    """Whether a Hangul syllable has a final consonant (받침)."""
    return (ord(syllable) - 0xAC00) % 28 != 0


def _conjugated(word: str, following: str, before_the_end: bool) -> bool:
    """Whether a word without a noun's ending has the ending of a verb or an adverb: "먹어도",
    "챙겨야", "가서", "주면", "먹다가", "늦게", "넣는", "만들 (수)", "익지 (않은)", and "타고"
    right before the predicate a sentence ends on ("타고 가?")."""
    if len(word) < 2 or word in _NOT_VERB_FORMS:
        return False
    if word[-1] == "고" and before_the_end:
        return True
    if word[-1] in _BEFORE_A_HELPING_VERB and _HELPING_VERB.fullmatch(following):
        return True
    if following in _AFTER_A_VERB or (word[-1] == "지" and _NEGATES.fullmatch(following)):
        return True
    last, before = word[-1], word[-2]
    open_before = not ends_in_consonant(before)
    if last in "도야서":
        return open_before and ((ord(before) - 0xAC00) // 28) % 21 in _A_EO_VOWELS
    if last == "면":
        return open_before
    if last == "는":
        return not open_before
    return last == "게" or (word.endswith("다가") and len(word) > 2)


def _ends_like_a_predicate(word: str) -> bool:
    """Whether the last word of a sentence may be its predicate ("먹어", "되나요", "걸림") and
    not a noun without an ending ("서울 날씨", "강아지 사료")."""
    last = word[-1]
    code = ord(last) - 0xAC00
    if last in _PREDICATE_ENDS or code % 28 == 16:  # a closing ㅁ: "걸림", "넣음"
        return True
    return code % 28 == 0 and (code // 28) % 21 in _A_EO_VOWELS  # "마셔", "보내", "놀아"


def _describes(word: str, stem: str, following: str) -> bool:
    """Whether a word in 은/는 that stands before a noun describes it ("많은 간식", "쉬는 날",
    "챙기는 사람") and is not the topic of the sentence ("밥은 하루에", "나비는 아침에")."""
    if word[-1] != "는":  # 은 follows a consonant
        return stem in _CLOSED_STEMS or (len(stem) > 1 and stem[-1] in _CLOSED_STEM_ENDS)
    if len(stem) == 1:
        return stem in _OPEN_STEMS
    if len(stem) > 2:
        return False
    scene = _SCENE.fullmatch(following)
    after = scene.group(1) if scene else _noun_before_particle(following)[:1]
    if following in _FRAME_NOUNS or (after and (after if scene else after[0]) in _FRAME_NOUNS):
        return True  # "시키는 게", "챙기는 사람은", "쉬는 날에": a noun that needs describing
    if stem[-1] not in _VERB_STEM_ENDS or following[0].isdigit() or following in _COUNTING:
        return False
    return scene is None


def _without_shared_particle(word: str) -> str | None:
    """ "캔" of "캔만", "달" of "달마다", "나비" of "나비도"; None when no such particle fits."""
    for particle in _SHARED_PARTICLES:
        if not word.endswith(particle) or len(word) == len(particle):
            continue
        stem = word[: -len(particle)]
        closed = ends_in_consonant(stem[-1])
        if (particle in ("랑", "와") and closed) or (particle in ("이랑", "과") and not closed):
            continue
        if particle == "로" and closed and (ord(stem[-1]) - 0xAC00) % 28 != 8:  # but "발로"
            continue
        return stem
    return None


def split_words(question: str) -> list[tuple[str, str]]:
    """The words of a question: each without the punctuation around it, and as written. Words
    of bare consonants ("ㅎㅎ") are left out."""
    raw = normalize_text(question, lowercase=False).split()
    words = [(_EDGES.sub("", w), w) for w in raw]
    return [(core, w) for core, w in words if core and not _JAMO.fullmatch(core)]


def _noun_before_particle(word: str) -> tuple[str, ...]:
    if _VERB_FORM.fullmatch(word):
        return ()
    for particle in _PARTICLES:
        if not word.endswith(particle) or len(word) == len(particle):
            continue
        noun = word[: -len(particle)]
        closed = ends_in_consonant(noun[-1])
        if (particle in _AFTER_VOWEL and closed) or (particle in _AFTER_CONSONANT and not closed):
            continue  # "먹는", "있는": a verb
        if particle == "는" and noun[-1] in "하되":
            return ()  # "사용하는", "포함되는"
        if particle in _AMBIGUOUS:
            return (noun, word)
        return (noun,)
    return ()


def _read_korean(word: str, *, final: bool) -> tuple[str, tuple[str, ...]]:
    """A Korean word as it is shown, and the nouns it may be (none: its form shows no noun)."""
    copula = _COPULA.fullmatch(word)
    if copula:
        noun, ending = copula.groups()
        closed = ends_in_consonant(noun[-1])
        fits = not (ending in _COPULA_AFTER_CONSONANT and not closed) and not (
            ending in _COPULA_AFTER_VOWEL and closed
        )
        return noun, ((noun,) if fits else ())
    if final:
        polite = _POLITE_NOUN.fullmatch(word)
        if polite:
            word = polite.group(1)
        elif word[-1] not in "은는를":  # the predicate: "되나요", "먹어", "있는가"
            return word, ()
    return word, _noun_before_particle(word)


@dataclass(frozen=True)
class Reading:
    """A question, read word by word."""

    named: tuple[NamedWord, ...]  # words that name something, in order, each once
    # the other words that say something: Korean words of two or more syllables ("위험한",
    # "이유" of "이유는"), plain English words ("port") and numbers ("3" of "3월은")
    others: tuple[str, ...]
    # those of ``others`` that only frame the question: a noun like "이유", a number, the
    # predicate a sentence ends on, a verb form ("먹어도", "주면"), a word that may be a verb
    # before a noun ("쉬는")
    framing: frozenset[str]
    quiet: frozenset[str]  # words (see :func:`split_words`) that say nothing about the material
    # word -> its noun, where the ending is surely a particle ("시간은"), or likely one of
    # those that verbs share ("캔만", "달마다")
    nouns: dict[str, str]
    # those of ``quiet`` that shade the sentence ("먼저", "매년", "지금은"): never missing, but
    # worth a look when a passage is chosen
    shades: frozenset[str] = frozenset()


def _quiet(core: str, final: bool) -> bool:
    if is_asking(core) or core in _FUNCTION_WORDS or core.lower() in _ENGLISH_FUNCTION_WORDS:
        return True
    if not _HANGUL.fullmatch(core):
        return False
    if _REQUEST.fullmatch(core) or _ADVERB.fullmatch(core):
        return True
    light = _LIGHT_VERB.fullmatch(core) is not None  # "언제 해?" is not the year
    if not final or (core in _FRAME_NOUNS and not light):
        return False  # "끓이는 법": a noun at the end, not a predicate
    return len(core) == 1 or light


def read_question(question: str) -> Reading:
    """Read ``question``; see :class:`Reading` and the rules at the top of this module."""
    words = split_words(question)
    korean = any(_HANGUL.search(core) for core, _ in words)
    finals = [
        position == len(words) - 1 or written[-1] in _ENDS_SENTENCE
        for position, (_, written) in enumerate(words)
    ]
    quiet = {core for (core, _), final in zip(words, finals, strict=True) if _quiet(core, final)}

    def noun_like(position: int) -> bool:
        """Whether the word at ``position`` may be a noun that the word before it describes."""
        if position >= len(words):
            return False
        core = words[position][0]
        if core in quiet:
            return False
        if not _HANGUL.fullmatch(core) or not finals[position] or core in _FRAME_NOUNS:
            return True
        return bool(_read_korean(core, final=True)[1])

    named: dict[str, NamedWord] = {}
    others: dict[str, None] = {}
    framing: set[str] = set()
    stems: dict[str, str] = {}
    shades = {core for core in quiet if core in _SHADES}
    empty: set[str] = set()
    for position, (core, _) in enumerate(words):
        if core in quiet:
            continue
        latin = tuple(part.lower() for part in _LATIN_PART.findall(core))
        if latin:
            # In an English question only what looks like a name is one: a digit, a capital
            # inside the word, or a capital inside the sentence.
            plain = _LATIN_ONLY.fullmatch(core) and core[1:].islower() or len(core) == 1
            if korean or not plain or (position > 0 and core[0].isupper()):
                through = _THROUGH_LATIN.match(core)
                typed = through.group() if through else core
                named.setdefault(typed, NamedWord(typed, latin=latin))
            elif len(core) > 1:
                others.setdefault(core.lower())
            continue
        number = _NUMBER.match(core)
        if number:
            others.setdefault(number.group())
            framing.add(number.group())
            continue
        if not _HANGUL.fullmatch(core):
            continue  # another script
        shown, nouns = _read_korean(core, final=finals[position])
        if core in _EMPTY_NOUNS or set(nouns) & _EMPTY_NOUNS:
            empty.add(core)  # after the loop: until then it is a noun that a verb may describe
        if set(nouns) & _FUNCTION_WORDS:
            quiet.add(core)  # "우리는", "지금은"
            if set(nouns) & _SHADES:
                shades.add(core)
                stems[core] = next(noun for noun in nouns if noun in _SHADES)
            continue
        frames = bool(set(nouns) & _FRAME_NOUNS)
        if len(nouns) == 1:
            stems[shown] = nouns[0]
        loose = (
            bool(nouns)
            and shown[-1] in _ALSO_VERB_ENDINGS
            and len(nouns) == 1
            and shown != nouns[0]
        )
        following = words[position + 1][0] if position + 1 < len(words) else ""
        if loose and noun_like(position + 1) and _describes(shown, nouns[0], following):
            others.setdefault(shown)  # "쉬는 날", "많은 간식": more likely a verb
            framing.add(shown)
        elif nouns and not frames:
            named.setdefault(core, NamedWord(shown, readings=nouns, loose=loose))
        elif len(nouns[0] if nouns else core) > 1:
            other = nouns[0] if nouns else core
            before_the_end = position + 1 < len(words) and finals[position + 1]
            others.setdefault(other)
            if (
                nouns
                or core in _FRAME_NOUNS
                or (finals[position] and _ends_like_a_predicate(core))
                or _VERB_FORM.fullmatch(core)
                or _conjugated(core, following, before_the_end)
            ):
                framing.add(other)
            else:
                stem = _without_shared_particle(core)
                if stem:
                    stems[core] = stem
    quiet |= empty
    rest = tuple(word for word in others if word not in named)
    kept = frozenset(framing & set(rest))
    return Reading(tuple(named.values()), rest, kept, frozenset(quiet), stems, frozenset(shades))


def named_words(question: str) -> list[NamedWord]:
    """The words of ``question`` that name something, in order, each once."""
    return list(read_question(question).named)
