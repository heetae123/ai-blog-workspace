"""A language model on this computer writes the answer from the pieces that were found.

1. The search of the lab picks the pieces; they can be shown at once.
2. The model reads them and answers, or says that they do not hold the answer.
3. Then it names other words for what was asked, and both steps are done once more with these: the
   search only knows letters, so "이상치" does not lead to a text that says "튀는 값".
4. In the middle of a talk ("그럼 일요일은?") it first writes the question so that it can be
   understood alone; everything else is done with that one.
5. How many pieces it reads, how freely it writes and how much it can hold are settings of the lab
   (``lab.Recipe``). Without any, all of this is as it always was.
6. What it wrote is looked over: the numbers of pieces are told from brackets that belong to the
   text, and figures that stand in none of the pieces are pointed at. (Whether a figure is there,
   not whether it is used rightly; and a small one is easily there by chance.)

Without a model (not installed, switched off, too slow) the best sentence is quoted as it is.

Somebody may also ask without the posts: then nothing is looked for, and the model answers from
what it knows (:meth:`Writer.ask_without_posts`).
"""

from __future__ import annotations

import logging
import random
import re
import threading
import unicodedata
import uuid
from collections import deque
from collections.abc import Callable, Collection, Mapping, Sequence
from time import monotonic
from typing import Any

from ..adapters.ollama import NoModel, NotRunning, OllamaClient, Reply, Stopped, TooSlow
from ..core.models import Chunk
from ..pipeline import Session
from ..stages.generate import shown_answer
from .lab import START, Recipe

# The first one that is installed is used. Both were given the exam of docs/planning/B01 6.
MODELS = ("gemma4:e4b-it-qat", "gemma4:e2b-it-qat")
LIMIT_S = 180.0  # for one answer with everything that belongs to it
PIECES = START.pick.pieces
_KEEP_ALIVE = "10m"  # how long the model stays in memory after the last question
_WAKE_S = 2.0  # for each of the two questions to the server while somebody waits for the page
# Another "num_ctx" makes the server load the model again, so it is the same for everything that
# belongs to one answer.
_OPTIONS = {"temperature": 0, "seed": 0, "num_ctx": START.answer.reads}
# What is too long for the model is cut off at its beginning without a word, and there the best
# piece stands. So pieces are left out as long as it could be: a token has 1.6 letters of Korean,
# but fewer of numbers and names.
_LETTERS_PER_TOKEN = 1.2
_ROOM_FOR_THE_REST = 1000  # tokens: what it is told, the question and the answer
_MOST_WAITING = 4  # of one person
_LOOK_ROUND_S = 60.0

REFUSAL = "내 글에서 답을 찾지 못했습니다."
_ANSWER = f"""당신은 글쓴이가 전에 써 둔 글을 찾아보고 대신 답해 주는 도우미입니다.

지킬 것:
1. [자료]에 적힌 내용만 씁니다. 자료에 없는 것은 짐작하거나 덧붙이지 않습니다.
2. 질문에 바로 답합니다. 쉬운 한국어 존댓말로 한 문장에서 네 문장까지만 씁니다.
3. 문장마다 끝에 근거가 된 자료의 번호를 [1]처럼 붙입니다.
4. 자료에 질문의 답이 없으면 다른 말 없이 이렇게만 씁니다: {REFUSAL}"""
_OTHER_WORDS = """당신은 글 찾기를 돕습니다. 글쓴이의 글에서 질문의 답을 찾으려는데, \
질문에 쓴 말이 글에 적힌 말과 다를 수 있습니다.
글에 적혀 있을 만한 다른 낱말(비슷한 말, 전문 용어, 영어 이름)을 여덟 개까지 쓰세요.
낱말만 쉼표로 이어서 한 줄로 쓰고, 설명은 쓰지 마세요."""
_ALONE = """당신은 대화를 읽고 [새 질문]을 앞의 대화 없이도 알아들을 수 있는 \
질문 하나로 고쳐 씁니다.

지킬 것:
1. "그럼", "거기", "그거", "걔"처럼 앞을 가리키는 말이나 빠진 말은 \
[바로 앞의 대화]에 나온 이름으로 바꿉니다. 거기에 맞는 것이 없을 때만 [그 전의 대화]를 봅니다. \
"거기"는 장소, "걔"는 사람이나 동물입니다.
2. 새 질문이 앞의 대화와 다른 것을 물으면 그대로 옮겨 적습니다.
3. 새 질문에 답하지 않습니다. 앞의 대화에 없는 것을 덧붙이지 않습니다.
4. 고친 질문 한 줄만 씁니다.

보기:
질문: 김치찌개에 물은 얼마나 넣어?
답: 물은 세 컵 넣습니다.
새 질문: 두부는?
고친 질문: 김치찌개에 두부는 얼마나 넣어?

보기:
질문: 김치찌개에 물은 얼마나 넣어?
답: 물은 세 컵 넣습니다.
새 질문: 우리 집 와이파이 비밀번호가 뭐야?
고친 질문: 우리 집 와이파이 비밀번호가 뭐야?"""
_WITHOUT_POSTS = """당신은 친절한 도우미입니다. 지금은 글쓴이가 써 둔 글을 볼 수 없습니다.

지킬 것:
1. 원래 아는 것만으로 답합니다. 쉬운 한국어 존댓말로 한 문장에서 다섯 문장까지만 씁니다.
2. 잘 모르거나 확실하지 않으면 모른다고 말합니다. 지어내지 않습니다.
3. 글쓴이의 글, 일정, 가족, 반려동물처럼 글쓴이만 아는 것을 물으면, \
지금은 글을 보지 않아서 알 수 없다고 말합니다.
4. 앞의 대화가 있으면 이어서 답합니다. 표나 제목 없이 문장으로만 씁니다."""
LONGEST_QUESTION = 200
_ITS_NAME = re.compile(r"^(?:고친|새)?\s*질문\s*:\s*")

_TROUBLES: dict[type[Exception], str] = {
    NotRunning: "AI_OFF",
    NoModel: "AI_NO_MODEL",
    TooSlow: "AI_TOO_SLOW",
}

_log = logging.getLogger(__name__)

# -- what the model reads and writes ---------------------------------------------------------------

_A_MARK = r"[\[【]\s*(?:자료\s*)?\d+(?:\s*[,、·]\s*(?:자료\s*)?\d+)*\s*번?\s*[\]】]"
_MARK = re.compile(_A_MARK)
_MARKS = re.compile(rf"((?:[ \t]*{_A_MARK})+)([ \t]*[.!?。]+)?")
_ONE_OF_THEM = re.compile(rf"[ \t]*({_A_MARK})")
_MARKS_AT_THE_END = re.compile(rf"(?:[ \t]*{_A_MARK})+[ \t]*$")
_STANDS_FREE = re.compile(rf"(?<![A-Za-z0-9_)\]]){_A_MARK}")
_HALF_A_MARK = re.compile(r"\s*[\[【][^\]】]{0,24}$")
# The code that a bracket hangs on: "items", "sorted(", "x=". Without a full stop at its end; and
# "20:00" or "(" alone is none.
_HANGS_ON = re.compile(
    r"(?<![\w.()\[\]{}=])(?=[\d.()\[\]{}=]*[A-Za-z_])[\w.()\[\]{}=]*[\w()\[\]{}=]$", re.ASCII
)
_SENTENCE_IS_OVER = re.compile(r"(?:^|[.!?。\n]|```|[다요죠까함임됨]|(?<![다처])음)[\"'”’)]*\s*$")
# Where a line or a sentence begins. The marks after a full stop belong to the sentence before.
_BEGINS = re.compile(rf"(?:^|\n|{_A_MARK}[ \t]*[.!?]|[.!?](?:[ \t]*{_A_MARK})+)[ \t]*$")
_STARS = r"(?<![A-Za-z0-9_)\]*])\*\*"
_BOLD = re.compile(rf"(`[^`\n]*`)|{_STARS}(?=\S)(.+?)(?<=[^\s(\[{{,])\*\*")
# A block, also one in a single line, or what stands between ` and `. "코드는 ```로 감쌉니다" only
# speaks of the sign.
_CODE = r"```[^`\n]+```(?=[ \t]*(?:\n|\Z))|```[\w+#.-]*[ \t]*(?:\n.*?(?:```|\Z)|\Z)|```|`[^`\n]*`"
# With the name of the language, if nothing else stands in the line.
_CODE_SIGNS = re.compile(r"^[ \t]*```(?:[\w+#.-]*[ \t]*(?:\n|\Z))?|`", re.MULTILINE)
_SOURCES_ALONE = re.compile(r"\s*\n[ \t]*((?:\x00\d\])+)[ \t]*(?=\n|\Z)")  # on a line of their own
_SENTENCES = re.compile(r"[^\n]+?(?:[.!?。]+(?:\[\d+\])*(?=\s|$)|$)", re.MULTILINE)
_SENTENCE = re.compile(r".*(?<!\d)[.!?。](?=[\s\[【]|$)(?:[ \t]*\[\d+\])*", re.DOTALL)

# How a sentence ends that says of something that it is not there. "발표 자료가 없어서 미뤘습니다"
# goes on after it.
_NOT_THERE = re.compile(
    r"((?:정보|내용|자료|기록|언급|설명|답변?)(?:은|는|이|가|도)?\s*(?:전혀 |따로 )?없"
    r"|자료에(?:는|도)?\s*없|(?:찾을|알|확인할|답할|답변할) 수(?:는|가)?\s*없|찾지 못"
    r"|(?:나와|적혀|나타나) ?있지 않|(?:언급|포함|제공)되(?:어 있)?지 않|존재하지 않)"
    r"(?:(?:었|았|했)?(?:습니다|다|음|어요|아요|네요)|합니다|해요)$"
)
# "글에 태그를 달지 않으면 찾을 수 없습니다" says what happens then, "자료에 따르면 ..." what a post
# says. But "오타가 있으면 어떻게 하는지에 대한 내용은 자료에 없습니다" only repeats the question,
# and "화면" and "라면" are no "if" ("글이라면" is).
_WITH_AN_IF = re.compile(
    r"(?:따르|의하)면,? "
    r"|(?<![화냉쫄정측표장수전후양평단도벽])(?<!(?<![가-힣])라)(?<!컵라)면,? "
    r"(?!.*(?:[대관]한 |지\S* (?:자료에|[내제] 글에|(?:나와|적혀) ?있지)))"
)
# What the model calls the pieces; and "제공된 자료에는 ..." with any kind of no at the end.
_THE_GIVEN = re.compile(
    r"((?:제공(?:된|하신|해 ?주신)|제시된|주어진) (?:자료|글|정보|내용)"
    r"|(?:대한|관한) (?:\S+ )?(?:정보|내용)\S? 자료(?=에))(?![을를] 보면 )"
    r"(?P<not_in>(?:에|로는|만으로).*(?:없|(?:[있되]|나오|나타나|보이)지 않|못)\S*$)?"
)
# The same with what comes next, because a post may say it too: "내 글에 광고를 넣지 않는다".
# "발표 자료에" is something else, and so is "받은 자료에" when a post speaks of one.
_THE_POSTS = re.compile(
    r"(?:(?:^|(?P<word>\S*[,은는이가을를도지]) )(?:해당 )?(?=자료)|(?:^|\s)(?:내|제) (?=글))"
    r"(?P<place>(?:자료|글)(?:에|만으로|로)\S* \S\S?)"
)
_WHERE = re.compile(r"((?:자료|글)(?:에|만으로|로))서?[는도]?")
# "계약서에는 환불에 대한 내용이 없습니다" is about the contract.
_ABOUT_ONE = re.compile(r"[가-힣]에(?:서)?는 ")
_NO_KNOWLEDGE = re.compile(
    r"(?:대한|대해|관한|관련(?:된|한)?) (?:\S+ )?(?:정보|내용|자료|기록|언급|설명)\S? "
    r"(?:\S+ ){0,2}(?:없|않|못)\S*$"
    r"|(?<![가-힣])(?:정보|답변?)\S? 찾(?:을 수 없|지 못)\S*$"
)


def _headline(piece: Chunk, titles: Mapping[str, str]) -> str:
    return " > ".join(dict.fromkeys([titles[piece.source_path], *piece.heading_path]))


def _prompt(question: str, pieces: Sequence[Chunk], titles: Mapping[str, str]) -> str:
    lines = ["[자료]"]
    for n, piece in enumerate(pieces, 1):
        lines += [f"[{n}] {_headline(piece, titles)}", piece.text, ""]
    return "\n".join([*lines, "[질문]", question])


def _given(question: str, pieces: Sequence[Chunk], titles: Mapping[str, str]) -> str:
    """The same without the numbers of the pieces: they are in no post."""
    texts = [text for piece in pieces for text in (_headline(piece, titles), piece.text)]
    return "\n".join([question, *texts])


def _talk(before: Sequence[tuple[str, str | None]], question: str) -> str:
    """What was said last stands apart: "거기" is the dentist of the last question, not the library
    that was spoken of before."""
    said = [
        f"질문: {asked}" if answer is None else f"질문: {asked}\n답: {answer or REFUSAL}"
        for asked, answer in before
    ]
    parts = [("그 전의 대화", said[:-1]), ("바로 앞의 대화", said[-1:]), ("새 질문", [question])]
    return "\n\n".join("\n".join([f"[{name}]", *lines]) for name, lines in parts if lines)


def alone(text: str, question: str) -> str:
    """The question as the model wrote it to be understood alone; the one that was typed when
    there is nothing usable or it means the same."""
    lines = [_ITS_NAME.sub("", line.strip()) for line in text.splitlines()]
    written = next((line for line in lines if line), "")
    written = written.strip("\"'“”‘’ ")
    usable = _plain(written) and len(written) <= LONGEST_QUESTION
    return written if usable and _plain(written) != _plain(question) else question


def _plain(text: str) -> str:
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", _MARK.sub("", text)).lower())


def _no_blanks(text: str) -> str:
    return re.sub(r"\s+", "", text)


def refuses(text: str, given: str = "", question: str = "", n: int = PIECES) -> bool:
    """Whether the model says that what it was ``given``, the ``question`` and the pieces, does not
    hold the answer: in the words it was told to use, or in its own ("...에 대한 정보는 자료에 나와
    있지 않습니다. [1]") and nothing else. An answer to one half of a question that says so about
    the other half is an answer."""
    sentences = [
        sentence
        for sentence in _SENTENCES.findall(tidy(text, max(n, PIECES), given))
        if _plain(sentence) not in ("", "죄송합니다")
    ]
    posts = _no_blanks(given.removeprefix(question))
    return bool(sentences) and (
        _plain(sentences[0]) == _plain(REFUSAL)
        or all(_is_refusal(sentence, _no_blanks(given), posts) for sentence in sentences)
    )


def _is_refusal(sentence: str, given: str, posts: str) -> bool:
    """In doubt it is an answer. To throw one away is much worse than to show a refusal in the
    words of the model."""
    if _plain(sentence).endswith(_plain(REFUSAL)):
        return True
    bare = re.sub(r"\W+$", "", _MARK.sub("", sentence)).strip()
    if _WITH_AN_IF.search(bare):
        return False
    not_there = _NOT_THERE.search(bare)
    named = _THE_GIVEN.search(bare)
    if named and _no_blanks(named[1]) not in given and not _ABOUT_ONE.search(bare, named.end(1)):
        return not_there is not None or named["not_in"] is not None
    if not_there is None or _no_blanks(not_there[1]) in given:
        return False
    if named := _THE_POSTS.search(bare):
        if named["word"] and f"{named['word']}자료" in given:
            return False
        # "내 글에 ...가 있어?" is how one asks here: only a post can tell what is not in it. But
        # "내 글에 누가 댓글을 달았는지는 알 수 없습니다" repeats what was asked.
        theirs = posts if re.match(r"글에[는서]", named["place"]) else given
        return _WHERE.sub(r"\1", _no_blanks(named["place"])) not in _WHERE.sub(r"\1", theirs)
    if _SHOWN_MARK.search(sentence) or _ABOUT_ONE.search(bare):
        return False
    return _NO_KNOWLEDGE.search(bare) is not None


def tidy(text: str, n: int, given: str = "", *, done: bool = True) -> str:
    """The answer as it is shown: ``[1][2]`` after the sentence for the pieces it comes from (of
    the ``n`` there are), and no signs of markup. Brackets like these that belong to the text are
    written ``\\[1]``; what the model was ``given`` helps to tell them apart. Before it is
    ``done``, without a mark that is only half written."""
    theirs = _no_blanks(given)
    free = {_no_blanks(bracket) for bracket in _STANDS_FREE.findall(given)}

    def is_mark(bracket: str, numbers: Collection[int], before: str, after: str) -> bool:
        if any(start <= len(before) < end for start, end in code):
            return False
        is_over = _SENTENCE_IS_OVER.search(_MARKS_AT_THE_END.sub("", before)) is not None
        if not all(1 <= number <= n for number in numbers):
            return is_over and _no_blanks(bracket) not in free
        if name := _HANGS_ON.search(before):  # "items[1]은"; but "... gemma4[1]."
            is_at_the_end = re.match(r"[ \t]*(?:[.!?\n]|$)", after) is not None
            return is_at_the_end and _no_blanks(name[0] + bracket) not in theirs
        goes_on = re.match(r"[^\W_]", after) is not None
        if _no_blanks(bracket) in free:  # "[1, 2, 3] 배열은 ...", "[1]을 누르면 ..."
            begins = (goes_on or len(numbers) > 1) and _BEGINS.search(before) is not None
            if begins or not is_over:
                return False
        # "[1, 2]를 더한다"; but "[2]와 [5]에 따르면"
        return not goes_on or (len(numbers) == 1 and after[0] in "에와과")

    def shown(sources: Collection[int]) -> str:
        return "".join(f"\x00{number}]" for number in sources)

    def marks(found: re.Match[str]) -> str:
        """The sources go behind the full stop, the brackets of the text stay where they are."""
        words = ""
        sources: dict[int, None] = {}
        is_marked = False
        for one in _ONE_OF_THEM.finditer(found[1]):
            numbers = dict.fromkeys(map(int, re.findall(r"\d+", one[1])))
            before = found.string[: found.start() + one.start(1)]
            if is_mark(one[1], numbers, before, found.string[found.end(1) :]):
                is_marked = True
                if n == 1:  # the model has counted the parts of the only piece
                    numbers = {1: None}
                sources |= {number: None for number in numbers if 1 <= number <= n}
            else:
                words += shown(sources) + one[0]
                sources = {}
        return words + (found[2] or "").strip() + shown(sources) if is_marked else found[0]

    def without_stars(found: re.Match[str]) -> str:
        """Unless a post has them. The model takes those of "**kwargs" for the beginning of bold
        letters and writes the end as well."""
        if found[1] or found[0] in given:
            return found[0]
        word = re.match(r"[A-Za-z0-9_]+", found[2])
        theirs = word and re.search(_STARS + word[0], given)
        return f"**{found[2]}" if theirs else found[2]

    text = (text if done else _HALF_A_MARK.sub("", text)).replace("\x00", "")
    if "。" not in given:  # now and then the model ends a sentence like a Chinese one
        text = re.sub(r"。(?![\s\"'”’)]|$)", ". ", text).replace("。", ".")
    text = _BOLD.sub(without_stars, text)
    # What is not closed yet counts as well while it is written.
    in_code = _CODE if done else _CODE + r"|`[^`\n]*\Z"
    code = [found.span() for found in re.finditer(in_code, text, re.DOTALL)]
    text = _MARKS.sub(marks, text)
    if "`" not in given:  # they have shown what is code
        text = _CODE_SIGNS.sub("", text)
    text = _SOURCES_ALONE.sub(r"\1", text)
    return re.sub(r"\[(?=\d\])", r"\\[", text).replace("\x00", "[").strip()


_SHOWN_MARK = re.compile(r"(?<!\\)\[(\d)\]")


def cited(text: str) -> set[int]:
    """The numbers of the pieces that a tidied answer names."""
    return {int(number) for number in _SHOWN_MARK.findall(text)}


# -- the figures of an answer ----------------------------------------------------------------------

_UNITS = {"": 1, "백": 100, "천": 1000, "만": 10_000, "억": 100_000_000}
_COUNT = r"\d+(?:,\d{3})*(?:\.\d+)?"
_NO_WORD = r"(?!큼|들|약|업|엔드|천히|지로|분율)"  # "하나를 1만큼 늘린다", "500 백엔드"
_THOUSANDS = rf"{_COUNT}[ \t]?(?:천(?:[ \t]?\d[ \t]?백)?|백){_NO_WORD}"  # "3천", "3천5백"
# "3만 5000원"; but not "3만 10명", "3만 2026-05-01"
_REST = r"(?:[1-9],\d{3}|[1-9]\d{2,3})(?![\d.,:/-]*\d|[ \t]?[년%])"
# How many 억, how many 만, and the rest: "1억 2천만", "3만 5천". Or a number like "8:30".
_FIGURE = re.compile(
    rf"(?={_COUNT}[ \t]?[백천만억]{_NO_WORD})(?:({_THOUSANDS}|{_COUNT})[ \t]?억)?"
    rf"(?:[ \t]?({_THOUSANDS}|{_COUNT})[ \t]?만)?(?:[ \t]?({_THOUSANDS}|{_REST}))?"
    r"|\d+(?:[.,:]\d+)*"
)
_LIST_NUMBER = re.compile(r"^\s*\d+[.)]\s", re.MULTILINE)
# A text may write in words what the answer writes with digits: "세 장", "열두 시", "사흘".
_ONES = {
    **dict(zip("하나 둘 셋 넷 다섯 여섯 일곱 여덟 아홉".split(), range(1, 10), strict=True)),
    **{"한": 1, "첫": 1, "두": 2, "세": 3, "석": 3, "네": 4, "넉": 4},
}
_TENS = dict(
    zip("열 스물 서른 마흔 쉰 예순 일흔 여든 아흔".split(), range(10, 100, 10), strict=True)
)
_DAYS = {"하루": 1, "이틀": 2, "사흘": 3, "나흘": 4, "닷새": 5, "엿새": 6, "열흘": 10, "보름": 15}
_IN_WORDS: dict[str, tuple[int, ...]] = {
    **{word: (n,) for word, n in {**_ONES, **_TENS, **_DAYS, "스무": 20, "일주일": 1}.items()},
    **{ten + one: (t + o,) for ten, t in _TENS.items() for one, o in _ONES.items()},
    **{"한두": (1, 2), "두세": (2, 3), "서너": (3, 4)},
}
# As a word of its own, or with what is counted ("세번"); some also with an ending ("하루에").
# Not every "세": "주세요", "세계", "세대", "세분화", "네모" and "열이 난다" are no numbers.
_WORD = re.compile(
    r"(?<![가-힣])(?:"
    rf"({'|'.join(sorted(_IN_WORDS, key=len, reverse=True))})"
    r"(?=\s|$|번|개|명|장|권|시|달|주|잔|컵|살|마리|줄|가지|곳|군데|째|씩|배|알|편|단계|끼|병|칸|건|쪽|벌"
    r"|사람|분(?![화하])|근(?![두거대])|켤레|그루|송이|종류|차례|자리|그릇|접시|봉지|숟가락|큰술|작은술)"
    rf"|({'|'.join([*list(_ONES)[:9], *_DAYS, '일주일'])})"
    r"(?=[^가-힣]|이|은|는|을|를|의|도|만|과|와|에|로|간|쯤|마다))"
)
_DIGITS = "일이삼사오육칠팔구"
# "십오 분", "삼십분", "오 분"; but "구분" and "사회" are no numbers.
_SINO = re.compile(
    rf"(?<![가-힣])(?:([{_DIGITS}]?)십([{_DIGITS}]?)\s?|([{_DIGITS}])\s)"
    r"(?=분|초|년|개월|주|일|월|시간|층|원|번|회|명|대|도|점|학년|인분|킬로|미터|센티|그램|퍼센트)"
)
_UNIT_ALONE = re.compile(  # "만 원"; but not "2 만 원" or "몇 만 원"
    r"(?<![가-힣\d])(?<![\d십백천몇수일이삼사오육칠팔구]\s)([백천만])\s?(?=원|명|번|개|년)"
)
_HALF_PAST = re.compile(  # "세 시 반"; but not "다시 반 컵"
    r"(?:\d|[한두세네섯곱덟홉열])\s?시\s?반(?=[^가-힣]|$|에|이|은|까지|부터|쯤)"
)


def _in_words(text: str) -> set[int]:
    numbers = {n for a, b in _WORD.findall(text) for n in _IN_WORDS[a or b]}
    numbers |= {_UNITS[unit] for unit in _UNIT_ALONE.findall(text)}
    if _HALF_PAST.search(text):
        numbers.add(30)
    for tens, ones, alone in _SINO.findall(text):
        n = _DIGITS.find(ones or alone) + 1 if ones or alone else 0
        numbers.add(n if alone else 10 * (_DIGITS.find(tens) + 1 if tens else 1) + n)
    return numbers


def _count(thousands: str | None) -> float:
    """The 3500 of "3천5백" and of "3,500"."""
    parts = re.findall(r"([\d.]+)\s?([백천]?)", (thousands or "").replace(",", ""))
    return sum(float(number) * _UNITS[unit] for number, unit in parts)


def _figures(text: str) -> list[tuple[str, str]]:
    """Every figure of a text as it is written, and the number it stands for: "3만 5천" is 35000,
    "1억 2천만" is 120000000."""
    figures = []
    for found in _FIGURE.finditer(unicodedata.normalize("NFKC", text)):
        number = found[0].replace(",", "")
        if any(found.groups()):
            most, many, rest = map(_count, found.groups())
            if most and not many:  # "1억 5천" is 1억 5천만
                many, rest = rest, 0.0
            number = f"{most * _UNITS['억'] + many * _UNITS['만'] + rest:.12g}"
        figures.append((found[0], number))
    return figures


def strange_numbers(text: str, given: str) -> list[str]:
    """The figures of a tidied answer that the texts and the question do not have, not even in
    words."""
    known = {number for _, number in _figures(given)}
    known |= {part for number in known for part in re.split(r"[.:]", number)}
    known = {_no_zeros(number) for number in known} | {str(n) for n in _in_words(given)}

    def is_known(number: str) -> bool:
        return _no_zeros(number) in known

    return list(
        dict.fromkeys(
            written
            for written, number in _figures(_LIST_NUMBER.sub("", _SHOWN_MARK.sub("", text)))
            if not is_known(number) and not all(map(is_known, re.split(r"[.:]", number)))
        )
    )


def _no_zeros(number: str) -> str:
    """The 5 of "2026-01-05"."""
    return re.sub(r"^0+(?=\d)", "", number)


# -- one answer ------------------------------------------------------------------------------------


def look(session: Session | None, question: str, recipe: Recipe = START) -> list[Chunk]:
    """The pieces that have most in common with the question, as many as the model can hold."""
    if session is None:
        return []
    hits = session.ask(question, answer=False)["reranked"]
    pieces = [session.chunks[hit["chunk_id"]] for hit in hits[: recipe.pick.pieces]]
    left = (recipe.answer.reads - _ROOM_FOR_THE_REST) * _LETTERS_PER_TOKEN
    for n, piece in enumerate(pieces):
        left -= len(piece.text)
        if left < 0 and n > 0:
            return pieces[:n]
    return pieces


class Answer:
    """One question and what is known about its answer so far. The writer fills it in while others
    read it with :meth:`view`."""

    def __init__(
        self,
        question: str,
        session: Session | None,
        titles: Mapping[str, str],
        who: str = "",
        headings: Mapping[str, Collection[str]] | None = None,
        before: Sequence[tuple[str, str | None]] = (),
        typed: Sequence[str] | None = None,
        recipe: Recipe = START,
        *,
        with_posts: bool = True,
        is_trial: bool = False,
    ) -> None:
        self.id = str(uuid.uuid4())
        self.recipe = recipe
        self.with_posts = with_posts
        self.is_trial = is_trial  # to compare settings in the lab: it is in no conversation
        self.source = "mine"  # or "example"
        self.left_out = 0  # posts that a trial did not look at
        self.question = question
        self.meant = question  # what is looked for, once the talk before it has been read
        self.before = before  # questions and answers of the same talk, the oldest first
        # The same questions as somebody has written them, without what a model has made of them.
        self.typed = tuple(asked for asked, _ in before) if typed is None else tuple(typed)
        self.session = session
        self.titles = titles
        self.headings = headings or {}  # the lines of each post that are one
        self.who = who
        self.given_up = False
        self.began = monotonic()
        self.counted_from = self.began  # for the limit, see Writer._write
        self.pieces: Sequence[Chunk] = ()
        self._lock = threading.Lock()
        self._sources: Sequence[dict[str, Any]] = ()
        self._now: dict[str, Any] = {
            "state": "WAITING",  # WAKING, UNDERSTANDING, READING, WRITING, SEARCHING, DONE
            "result": None,  # ANSWERED, NOT_IN_POSTS, QUOTED, WITHOUT_POSTS
            "text": "",
            "understood_as": None,  # the question as it was looked for, if that is another one
            "trouble": None,  # AI_OFF, AI_NO_MODEL, AI_FAILED, AI_TOO_SLOW
            "missing_words": [],
            "unsupported_numbers": [],
            "other_words": False,  # the sources were found with words that the model thought of
            "model": None,
            "seconds": None,
            "looked_at": session and {"posts": len(titles), "pieces": len(session.chunks)},
        }

    def change(self, pieces: Sequence[Chunk] | None = None, **now: Any) -> None:
        sources = None if pieces is None else [self._source(piece) for piece in pieces]
        with self._lock:
            self._now.update(now)
            if pieces is not None and sources is not None:
                self.pieces, self._sources = pieces, sources

    def finish(self, **last: Any) -> None:
        self.change(state="DONE", seconds=round(monotonic() - self.began, 1), **last)

    def let_go(self) -> None:
        """Of the posts as they were when it was asked. It is kept for much longer than it takes
        to write it, and each time a post is changed there is another whole search."""
        self.session, self.titles, self.headings = None, {}, {}
        self.before = self.typed = ()

    @property
    def is_done(self) -> bool:
        with self._lock:
            return bool(self._now["state"] == "DONE")

    def view(self) -> dict[str, Any]:
        with self._lock:
            now, sources = dict(self._now), self._sources
        numbers = cited(now["text"]) if now["state"] == "DONE" else set()
        quoted = now.pop("quoted", None)
        if quoted is not None:
            numbers = {quoted}
        shown = [{**source, "n": n, "cited": n in numbers} for n, source in enumerate(sources, 1)]
        return {"id": self.id, "question": self.question, **now, "sources": shown}

    def _source(self, piece: Chunk) -> dict[str, Any]:
        title = self.titles[piece.source_path]
        path = [name for name in piece.heading_path if name != title]
        lines = piece.text.split("\n")
        # The headings over the piece are shown over it already.
        while len(lines) > 1 and (not lines[0].strip() or lines[0].strip() in (title, *path)):
            lines.pop(0)
        headings = self.headings.get(piece.source_path, ())
        return {
            "post_id": piece.source_path,
            "title": title,
            "section": " › ".join(path),
            "text": "\n".join(lines),
            "headings": [line for line in lines if line in headings],
        }


# -- the writer ------------------------------------------------------------------------------------


class Writer:
    """Writes one answer at a time, because there is one graphics card, on a thread of its own.
    ``now_and_then`` is called about once a minute."""

    def __init__(
        self,
        ai: OllamaClient,
        models: Sequence[str] = MODELS,
        now_and_then: Callable[[], None] = lambda: None,
        limit_s: float = LIMIT_S,
    ) -> None:
        self._ai = ai
        self._models = tuple(models)
        self._now_and_then = now_and_then
        self._limit_s = limit_s
        # A number: only wake the model, to hold so many tokens.
        self._waiting: deque[Answer | int] = deque()
        self._change = threading.Condition()
        self._writing: Answer | None = None
        self._loading = False
        self._no_load_before = 0.0
        self._holds: int | None = None  # tokens, as it was loaded last; None: not by this writer
        self._reply: Reply | None = None
        threading.Thread(target=self._run, name="writer", daemon=True).start()

    # -- for everybody -----------------------------------------------------------------------

    @property
    def first_model(self) -> str:
        """The one to install when there is none."""
        return self._models[0]

    def ask(
        self,
        session: Session | None,
        titles: Mapping[str, str],
        question: str,
        who: str = "",
        headings: Mapping[str, Collection[str]] | None = None,
        before: Sequence[tuple[str, str | None]] = (),
        typed: Sequence[str] | None = None,
        recipe: Recipe = START,
        *,
        is_trial: bool = False,
    ) -> Answer:
        """The answer, to be read while it is written. The pieces found are in it already, but
        for a question in the middle of a talk (``before``), which has to be understood first. Who
        asks too much loses the oldest of the own questions, never one of somebody else.
        ``session`` has to be one of the ``recipe``."""
        if session is None:
            before = ()
        answer = Answer(
            question, session, titles, who, headings, before, typed, recipe, is_trial=is_trial
        )
        if not answer.before:
            answer.change(look(session, question, recipe))
        return self._take(answer)

    def ask_without_posts(
        self, question: str, who: str = "", before: Sequence[tuple[str, str | None]] = ()
    ) -> Answer:
        """Nothing is looked for. Whoever calls this tells no answer in ``before`` that was
        written from a post."""
        return self._take(Answer(question, None, {}, who, None, before, with_posts=False))

    def _take(self, answer: Answer) -> Answer:
        with self._change:
            if self._loading:
                answer.change(state="WAKING")
            self._waiting.append(answer)
            own = [a for a in self._waiting if isinstance(a, Answer) and a.who == answer.who]
            self._change.notify()
        if len(own) > _MOST_WAITING:
            self.give_up(own[0])
        return answer

    def give_up(self, answer: Answer) -> None:
        """Nobody waits for this answer any more. One that is finished already stays."""
        with self._change:
            if answer.is_done:
                return
            answer.given_up = True
            if answer in self._waiting:
                self._waiting.remove(answer)
                answer.let_go()
            elif answer is self._writing and self._reply is not None:
                self._reply.stop()

    def wake(self, reads: int = START.answer.reads) -> str:
        """Have the model loaded for a question that is about to come. Returns how it is now:
        READY, WAKING, OFF (no server) or NO_MODEL."""
        try:
            if self._is_awake(self._model(_WAKE_S), reads, _WAKE_S):
                return "READY"
        except NoModel:
            return "NO_MODEL"
        except Exception:
            return "OFF"
        with self._change:
            is_asked = any(not isinstance(one, Answer) for one in self._waiting)
            busy = self._loading or self._writing is not None or is_asked
            if not busy and monotonic() >= self._no_load_before:
                self._waiting.append(reads)
                self._change.notify()
        return "WAKING"

    # -- on its own thread -------------------------------------------------------------------

    def _run(self) -> None:
        while True:
            with self._change:
                if not self._waiting:
                    self._change.wait(_LOOK_ROUND_S)
                next = self._waiting.popleft() if self._waiting else None
                self._writing = next if isinstance(next, Answer) else None
                self._loading = isinstance(next, int)
            try:
                if isinstance(next, Answer):
                    self._write(next)
                elif next is not None:
                    self._load(next)
                self._now_and_then()
            except Exception as exc:  # nothing of a text or a question goes to the log
                _log.warning("writer: %s", type(exc).__name__)
            with self._change:
                self._writing = self._reply = None
                self._loading = False

    def _model(self, within_s: float | None = None) -> str:
        installed = self._ai.installed(within_s)
        for model in self._models:
            if model in installed:
                return model
        raise NoModel("none of the models is installed")

    def _is_awake(self, model: str, reads: int, within_s: float | None = None) -> bool:
        """Whether the next word comes at once: with room for so many tokens, too."""
        return self._holds in (None, reads) and model in self._ai.loaded(within_s)

    def _load(self, reads: int) -> None:
        # The page looks every few seconds how far it is. A model that this computer cannot load
        # must not be tried as often.
        self._no_load_before = monotonic() + _LOOK_ROUND_S
        options = {**_OPTIONS, "num_ctx": reads, "num_predict": 1}
        reply = self._ai.write(
            self._model(), [], options=options, keep_alive=_KEEP_ALIVE, limit_s=self._limit_s
        )
        for _ in reply:
            pass
        self._holds = reads
        self._no_load_before = 0.0

    def _write(self, answer: Answer) -> None:
        try:
            answer.finish(**self._answer(answer))
        except Stopped:
            pass  # nobody reads it
        except Exception as exc:
            trouble = _TROUBLES.get(type(exc), "AI_FAILED")
            if trouble == "AI_FAILED":
                _log.warning("writer: %s", type(exc).__name__)
            answer.finish(trouble=trouble, **self._quote(answer))
        finally:
            if not answer.is_done:
                answer.given_up = True  # it will not come: whoever waits can ask again
            answer.let_go()
            # Who asks on before the answer is finished waits for nobody else: only from now on it
            # is the time of the next one.
            with self._change:
                for one in self._waiting:
                    if isinstance(one, Answer) and one.who == answer.who:
                        one.counted_from = monotonic()

    def _answer(self, answer: Answer) -> dict[str, Any]:
        """What is left to be told when the model has written it."""
        model = self._model()
        answer.change(model=model)
        if not answer.with_posts:
            return self._from_memory(answer, model)
        if answer.before:
            self._understand(answer, model)
        question = answer.meant
        found = pieces = answer.pieces
        given = _given(question, pieces, answer.titles)
        text = self._read(answer, model, pieces, given) if pieces else REFUSAL
        if refuses(text, given, question, len(pieces)) and answer.session is not None:
            answer.change(state="SEARCHING", text="")
            words = " ".join(self._say(answer, model, _OTHER_WORDS, question, 80).split())
            pieces = look(answer.session, f"{question} {words}", answer.recipe)
            if {p.chunk_id for p in pieces} != {p.chunk_id for p in found}:
                given = _given(question, pieces, answer.titles)
                text = self._read(answer, model, pieces, given, other_words=True)
        if refuses(text, given, question, len(pieces)):
            nothing = {"result": "NOT_IN_POSTS", "text": "", "missing_words": self._missing(answer)}
            return {**nothing, "pieces": found, "other_words": False}
        text = tidy(text, len(pieces), given)
        # What a model has made of a question may have a number of an earlier answer in it, and that
        # one may have been wrong.
        asked = " ".join([*answer.typed, answer.question])
        strange = strange_numbers(text, _given(asked, pieces, answer.titles))
        return {"result": "ANSWERED", "text": text, "unsupported_numbers": strange}

    def _from_memory(self, answer: Answer, model: str) -> dict[str, Any]:
        answer.change(state="READING" if self._holds_enough(answer, model) else "WAKING")
        asked = _talk(answer.before, answer.question) if answer.before else answer.question

        def show(text: str) -> None:
            answer.change(state="WRITING", text=tidy(text, 0, asked, done=False))

        text = tidy(self._say(answer, model, _WITHOUT_POSTS, asked, 500, show, free=True), 0, asked)
        if not text:
            raise ValueError("the model wrote nothing")
        return {"result": "WITHOUT_POSTS", "text": text}

    def _holds_enough(self, answer: Answer, model: str) -> bool:
        return self._is_awake(model, answer.recipe.answer.reads)

    def _understand(self, answer: Answer, model: str) -> None:
        """Read the talk before the question, and look for what is meant."""
        answer.change(state="UNDERSTANDING" if self._holds_enough(answer, model) else "WAKING")
        talk = _talk(answer.before, answer.question)
        answer.meant = alone(self._say(answer, model, _ALONE, talk, 120), answer.question)
        other = answer.meant if answer.meant != answer.question else None
        pieces = look(answer.session, answer.meant, answer.recipe)
        answer.change(pieces, understood_as=other)

    def _read(
        self,
        answer: Answer,
        model: str,
        pieces: Sequence[Chunk],
        given: str,
        *,
        other_words: bool = False,
    ) -> str:
        """Let the model answer from these pieces; the answer grows while it writes."""
        state = "READING" if self._holds_enough(answer, model) else "WAKING"
        answer.change(pieces, state=state, text="", other_words=other_words)

        def show(text: str) -> None:
            shown = tidy(text, len(pieces), given, done=False)
            is_refusal = refuses(_HALF_A_MARK.sub("", text), given, answer.meant, len(pieces))
            if not is_refusal and not _plain(REFUSAL).startswith(_plain(shown)):
                answer.change(state="WRITING", text=shown)

        prompt = _prompt(answer.meant, pieces, answer.titles)
        text = self._say(answer, model, _ANSWER, prompt, 400, show, free=True)
        if not text.strip():
            raise ValueError("the model wrote nothing")
        return text

    def _say(
        self,
        answer: Answer,
        model: str,
        system: str,
        user: str,
        most: int,
        show: Callable[[str], None] = lambda text: None,
        *,
        free: bool = False,
    ) -> str:
        """``free``: as freely as the settings say. What only helps to find a piece is not."""
        left = self._limit_s - (monotonic() - answer.counted_from)
        if left <= 0:
            raise TooSlow("no time left")
        tell = answer.recipe.answer
        options: dict[str, Any] = {**_OPTIONS, "num_ctx": tell.reads, "num_predict": most}
        if free and tell.freedom > 0:  # and not the same words each time
            options |= {"temperature": tell.freedom, "seed": random.randrange(2**31)}
        reply = self._ai.write(
            model,
            [{"role": "system", "content": system}, {"role": "user", "content": user}],
            options=options,
            keep_alive=_KEEP_ALIVE,
            limit_s=left,
        )
        with self._change:
            if answer.given_up:
                raise Stopped
            self._reply = reply
        text = ""
        for letters in reply:
            self._holds = tell.reads
            text += letters
            show(text)
        if reply.cut_short:  # up to the last whole sentence or line
            whole = _SENTENCE.match(text)
            text = text[: max(whole.end() if whole else 0, text.rfind("\n"))] or text
        return text

    def _quote(self, answer: Answer) -> dict[str, Any]:
        """The best sentence as it is written, without the model."""
        if not answer.with_posts:
            return {"result": "WITHOUT_POSTS", "text": ""}
        pieces = look(answer.session, answer.meant, answer.recipe)
        shown = self._quoted(answer, pieces)
        if shown is None or shown["abstained"]:
            missing = shown["missing_words"] if shown else []
            nothing = {"result": "NOT_IN_POSTS", "text": "", "missing_words": missing}
            return {**nothing, "pieces": answer.pieces or pieces}
        return {
            "result": "QUOTED",
            "text": shown["text"],
            "quoted": shown["from"],
            "missing_words": shown["missing_words"],
            "pieces": pieces,
            "other_words": False,
        }

    def _missing(self, answer: Answer) -> list[str]:
        """The words of the question that no post has."""
        shown = self._quoted(answer, look(answer.session, answer.meant, answer.recipe))
        return shown["missing_words"] if shown else []

    @staticmethod
    def _quoted(answer: Answer, pieces: Sequence[Chunk]) -> dict[str, Any] | None:
        """Only from the pieces that are named with the answer: when a post is deleted for good,
        these say which answers have something of it."""
        if answer.session is None:
            return None
        found = answer.session.answer_from(answer.meant, pieces)
        return None if found is None else shown_answer(found)
