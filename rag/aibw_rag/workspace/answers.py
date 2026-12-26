"""A language model on this computer writes the answer from the pieces that were found.

1. The search of the lab picks the pieces; they can be shown at once.
2. The model reads them and answers, or says that they do not hold the answer.
3. Then it names other words for what was asked, and both steps are done once more with these: the
   search only knows letters, so "이상치" does not lead to a text that says "튀는 값".
4. What it wrote is looked over: the numbers of pieces are told from brackets that belong to the
   text, and figures that stand in none of the pieces are pointed at. (Whether a figure is there,
   not whether it is used rightly; and a small one is easily there by chance.)

Without a model (not installed, switched off, too slow) the best sentence is quoted as it is.
"""

from __future__ import annotations

import logging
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

# The first one that is installed is used. Both were given the exam of docs/planning/B01 6.
MODELS = ("gemma4:e4b-it-qat", "gemma4:e2b-it-qat")
LIMIT_S = 180.0  # for one answer with everything that belongs to it
PIECES = 5
_KEEP_ALIVE = "10m"  # how long the model stays in memory after the last question
_WAKE_S = 2.0  # for each of the two questions to the server while somebody waits for the page
# The same for every request: other ones would make the server load the model again.
_OPTIONS = {"temperature": 0, "seed": 0, "num_ctx": 8192}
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

_TROUBLES: dict[type[Exception], str] = {
    NotRunning: "AI_OFF",
    NoModel: "AI_NO_MODEL",
    TooSlow: "AI_TOO_SLOW",
}

_log = logging.getLogger(__name__)

# -- what the model reads and writes ---------------------------------------------------------------

_A_MARK = r"[\[【]\s*(?:자료\s*)?\d+(?:\s*[,、·]\s*(?:자료\s*)?\d+)*\s*번?\s*[\]】]"
_MARK = re.compile(_A_MARK)
# One or more of them where the number of a piece can stand. Brackets that hang on a word are
# what a post says: "items[0]", "[1]처럼 적는다", "[10, 20]의 합".
_MARKS = re.compile(
    rf"[ \t]*(?<![A-Za-z0-9_\]])(?>({_A_MARK}(?:[ \t]*{_A_MARK})*))(?![^\W_])"
    r"(?:[ \t]*([.!?。]+))?"
)
_HALF_A_MARK = re.compile(r"\s*[\[【][^\]】]{0,24}$")
_SENTENCES = re.compile(r"[^\n]+?(?:[.!?。]+(?:\[\d+\])*(?=\s|$)|$)", re.MULTILINE)
_SENTENCE = re.compile(r".*[.!?。](?:[ \t]*\[\d+\])*", re.DOTALL)
# A sentence that ends with saying that something is not there; "발표 자료가 없어서 미뤘습니다"
# goes on. Whether it means the posts is another question.
_NOT_THERE = re.compile(
    r"(?:(?:정보|내용|자료|기록|언급|설명)(?:은|는|이|가|도)?\s*(?:전혀 |따로 )?없"
    r"|(?<![가-힣])(?:자료|글)에(?:는|도)?\s*없"
    r"|(?:찾을|알) 수 없|찾지 못|(?:나와|적혀) 있지 않|(?:언급|포함)되(?:어 있)?지 않)"
    r"(?:습니다|다|음|어요|아요|네요|합니다|했습니다|했다|했어요)?\W*$"
)
_IN_THE_POSTS = re.compile(r"(?<![가-힣])(?:자료|글)(?:에|만으로)(?!\s*(?:따르면|의하면))")
_KNOWLEDGE = re.compile(r"(?<![가-힣])(?:정보|내용|자료|기록|언급|설명|답)")


def _headline(piece: Chunk, titles: Mapping[str, str]) -> str:
    return " > ".join(dict.fromkeys([titles[piece.source_path], *piece.heading_path]))


def _prompt(question: str, pieces: Sequence[Chunk], titles: Mapping[str, str]) -> str:
    lines = ["[자료]"]
    for n, piece in enumerate(pieces, 1):
        lines += [f"[{n}] {_headline(piece, titles)}", piece.text, ""]
    return "\n".join([*lines, "[질문]", question])


def _plain(text: str) -> str:
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", _MARK.sub("", text)).lower())


def refuses(text: str) -> bool:
    """Whether the model says that the pieces do not hold the answer: in the words it was given,
    or in its own ("...에 대한 정보는 자료에 나와 있지 않습니다. [1]") and nothing else. An answer
    to one half of a question that says so about the other half is an answer."""
    if _plain(text).startswith(_plain(REFUSAL)):
        return True
    sentences = [s for s in _SENTENCES.findall(tidy(text, PIECES)) if _plain(s)]
    return bool(sentences) and all(map(_is_refusal, sentences))


def _is_refusal(sentence: str) -> bool:
    """In doubt it is an answer: "계약서에 환불에 대한 내용이 없습니다.[1]" is what a post says."""
    if _plain(REFUSAL) in _plain(sentence):
        return True
    bare = _MARK.sub("", sentence)
    return _NOT_THERE.search(bare) is not None and (
        _IN_THE_POSTS.search(bare) is not None
        or (bare == sentence and _KNOWLEDGE.search(bare) is not None)
    )


def tidy(text: str, n: int, *, done: bool = True) -> str:
    """The answer as it is shown: ``[1][2]`` after the sentence for the pieces it comes from (of
    the ``n`` there are), and no signs of markup. Brackets like these that belong to the text are
    written ``\\[1]``. Before it is ``done``, without a mark that is only half written."""

    def marks(found: re.Match[str]) -> str:
        numbers = dict.fromkeys(int(number) for number in re.findall(r"\d+", found[1]))
        if not all(1 <= number <= n for number in numbers):
            return found[0]
        return (found[2] or "") + "".join(f"\x00{number}]" for number in numbers)

    text = (text if done else _HALF_A_MARK.sub("", text)).replace("\x00", "")
    text = _MARKS.sub(marks, re.sub(r"\*\*(.+?)\*\*", r"\1", text))
    return re.sub(r"\[(?=\d\])", r"\\[", text).replace("\x00", "[").strip()


_SHOWN_MARK = re.compile(r"(?<!\\)\[(\d)\]")


def cited(text: str) -> set[int]:
    """The numbers of the pieces that a tidied answer names."""
    return {int(number) for number in _SHOWN_MARK.findall(text)}


# -- the figures of an answer ----------------------------------------------------------------------

_UNITS = {"": 1, "백": 100, "천": 1000, "만": 10_000, "억": 100_000_000}
_NUMBER = r"\d+(?:[.,:]\d+)*"
_FIGURE = re.compile(rf"{_NUMBER}(?:\s?[백천만억](?:\s?\d+\s?[백천만])*)?")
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
# Not every "세": "주세요", "세계", "네모" and "열이 난다" are no numbers.
_WORD = re.compile(
    r"(?<![가-힣])(?:"
    rf"({'|'.join(sorted(_IN_WORDS, key=len, reverse=True))})"
    r"(?=\s|$|번|개|명|장|권|시|달|주|잔|컵|살|마리|줄|가지|곳|군데|째|씩)"
    rf"|({'|'.join([*list(_ONES)[:9], *_DAYS, '일주일'])})"
    r"(?=[^가-힣]|이|은|는|을|를|의|도|만|과|와|에|로|간|쯤|마다))"
)
_DIGITS = "일이삼사오육칠팔구"
# "십오 분", "삼십분", "오 분"; but "구분" and "사회" are no numbers.
_SINO = re.compile(
    rf"(?<![가-힣])(?:([{_DIGITS}]?)십([{_DIGITS}]?)\s?|([{_DIGITS}])\s)"
    r"(?=분|초|년|개월|주|일|월|시간|층|원|번|회|명|대|도|점|학년|인분|킬로|미터|센티|그램|퍼센트)"
)


def _in_words(text: str) -> set[int]:
    numbers = {n for a, b in _WORD.findall(text) for n in _IN_WORDS[a or b]}
    for tens, ones, alone in _SINO.findall(text):
        n = _DIGITS.find(ones or alone) + 1 if ones or alone else 0
        numbers.add(n if alone else 10 * (_DIGITS.find(tens) + 1 if tens else 1) + n)
    return numbers


def _figures(text: str) -> list[tuple[str, list[str]]]:
    """Every figure of a text as it is written, and the numbers it stands for: "3만 5천" is
    35000, "8:30" is 8 and 30."""
    figures = []
    for found in _FIGURE.finditer(unicodedata.normalize("NFKC", text)):
        parts = re.findall(rf"({_NUMBER})\s?([백천만억]?)", found[0].replace(",", ""))
        if any(unit for _, unit in parts) and all(
            n.count(".") < 2 and ":" not in n for n, _ in parts
        ):
            numbers = [f"{sum(float(n) * _UNITS[unit] for n, unit in parts):.10g}"]
        else:
            numbers = [parts[0][0]]
        figures.append((found[0], numbers))
    return figures


def strange_numbers(text: str, given: str) -> list[str]:
    """The figures of a tidied answer that the texts and the question do not have, not even in
    words."""
    known = {number for _, numbers in _figures(given) for number in numbers}
    known |= {part for number in known for part in re.split(r"[.:]", number)}
    known = {_no_zeros(number) for number in known} | {str(n) for n in _in_words(given)}

    def is_known(number: str) -> bool:
        return _no_zeros(number) in known

    return list(
        dict.fromkeys(
            written
            for written, numbers in _figures(_LIST_NUMBER.sub("", _SHOWN_MARK.sub("", text)))
            for number in numbers
            if not is_known(number) and not all(map(is_known, re.split(r"[.:]", number)))
        )
    )


def _no_zeros(number: str) -> str:
    """The 5 of "2026-01-05"."""
    return re.sub(r"^0+(?=\d)", "", number)


# -- one answer ------------------------------------------------------------------------------------


def look(session: Session | None, question: str) -> list[Chunk]:
    """The pieces that have most in common with the question."""
    if session is None:
        return []
    hits = session.ask(question, answer=False)["reranked"]
    return [session.chunks[hit["chunk_id"]] for hit in hits[:PIECES]]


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
    ) -> None:
        self.id = str(uuid.uuid4())
        self.question = question
        self.session = session
        self.titles = titles
        self.headings = headings or {}  # the lines of each post that are one
        self.who = who
        self.given_up = False
        self.began = monotonic()
        self.pieces: Sequence[Chunk] = ()
        self._lock = threading.Lock()
        self._sources: Sequence[dict[str, Any]] = ()
        self._now: dict[str, Any] = {
            "state": "WAITING",  # WAKING, READING, WRITING, SEARCHING, DONE
            "result": None,  # ANSWERED, NOT_IN_POSTS, QUOTED
            "text": "",
            "trouble": None,  # AI_OFF, AI_NO_MODEL, AI_FAILED, AI_TOO_SLOW
            "missing_words": [],
            "unsupported_numbers": [],
            "other_words": False,  # the sources were found with words that the model thought of
            "model": None,
            "seconds": None,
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
        self._waiting: deque[Answer | None] = deque()  # None: only wake the model
        self._change = threading.Condition()
        self._writing: Answer | None = None
        self._loading = False
        self._no_load_before = 0.0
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
    ) -> Answer:
        """The answer, to be read while it is written. The pieces found are in it already. Who
        asks too much loses the oldest of the own questions, never one of somebody else."""
        answer = Answer(question, session, titles, who, headings)
        answer.change(look(session, question))
        with self._change:
            if self._loading:
                answer.change(state="WAKING")
            self._waiting.append(answer)
            own = [one for one in self._waiting if one is not None and one.who == who]
            self._change.notify()
        if len(own) > _MOST_WAITING:
            self.give_up(own[0])
        return answer

    def give_up(self, answer: Answer) -> None:
        """Nobody waits for this answer any more."""
        with self._change:
            answer.given_up = True
            if answer in self._waiting:
                self._waiting.remove(answer)
                answer.let_go()
            elif answer is self._writing and self._reply is not None:
                self._reply.stop()

    def wake(self) -> str:
        """Have the model loaded for a question that is about to come. Returns how it is now:
        READY, WAKING, OFF (no server) or NO_MODEL."""
        try:
            model = self._model(_WAKE_S)
            if model in self._ai.loaded(_WAKE_S):
                return "READY"
        except NoModel:
            return "NO_MODEL"
        except Exception:
            return "OFF"
        with self._change:
            busy = self._loading or self._writing is not None or None in self._waiting
            if not busy and monotonic() >= self._no_load_before:
                self._waiting.append(None)
                self._change.notify()
        return "WAKING"

    # -- on its own thread -------------------------------------------------------------------

    def _run(self) -> None:
        while True:
            with self._change:
                if not self._waiting:
                    self._change.wait(_LOOK_ROUND_S)
                something = bool(self._waiting)
                answer = self._writing = self._waiting.popleft() if something else None
                self._loading = something and answer is None
            try:
                if answer is not None:
                    self._write(answer)
                elif something:
                    self._load()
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

    def _load(self) -> None:
        # The page looks every few seconds how far it is. A model that this computer cannot load
        # must not be tried as often.
        self._no_load_before = monotonic() + _LOOK_ROUND_S
        options = {**_OPTIONS, "num_predict": 1}
        reply = self._ai.write(
            self._model(), [], options=options, keep_alive=_KEEP_ALIVE, limit_s=self._limit_s
        )
        for _ in reply:
            pass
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

    def _answer(self, answer: Answer) -> dict[str, Any]:
        """What is left to be told when the model has written it."""
        model = self._model()
        answer.change(model=model)
        found = pieces = answer.pieces
        text = self._read(answer, model, pieces) if pieces else REFUSAL
        if refuses(text) and answer.session is not None:
            answer.change(state="SEARCHING", text="")
            words = " ".join(self._say(answer, model, _OTHER_WORDS, answer.question, 80).split())
            pieces = look(answer.session, f"{answer.question} {words}")
            if {p.chunk_id for p in pieces} != {p.chunk_id for p in found}:
                text = self._read(answer, model, pieces, other_words=True)
        if refuses(text):
            nothing = {"result": "NOT_IN_POSTS", "text": "", "missing_words": self._missing(answer)}
            return {**nothing, "pieces": found, "other_words": False}
        text = tidy(text, len(pieces))
        # Without the numbers that the prompt gives the pieces: they are in no post.
        texts = [t for p in pieces for t in (_headline(p, answer.titles), p.text)]
        strange = strange_numbers(text, "\n".join([answer.question, *texts]))
        return {"result": "ANSWERED", "text": text, "unsupported_numbers": strange}

    def _read(
        self, answer: Answer, model: str, pieces: Sequence[Chunk], *, other_words: bool = False
    ) -> str:
        """Let the model answer from these pieces; the answer grows while it writes."""
        state = "READING" if model in self._ai.loaded() else "WAKING"
        answer.change(pieces, state=state, text="", other_words=other_words)

        def show(text: str) -> None:
            shown = tidy(text, len(pieces), done=False)
            if not _plain(REFUSAL).startswith(_plain(shown)) and not refuses(shown):
                answer.change(state="WRITING", text=shown)

        prompt = _prompt(answer.question, pieces, answer.titles)
        text = self._say(answer, model, _ANSWER, prompt, 400, show)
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
    ) -> str:
        left = self._limit_s - (monotonic() - answer.began)
        if left <= 0:
            raise TooSlow("no time left")
        reply = self._ai.write(
            model,
            [{"role": "system", "content": system}, {"role": "user", "content": user}],
            options={**_OPTIONS, "num_predict": most},
            keep_alive=_KEEP_ALIVE,
            limit_s=left,
        )
        with self._change:
            if answer.given_up:
                raise Stopped
            self._reply = reply
        text = ""
        for letters in reply:
            text += letters
            show(text)
        whole = _SENTENCE.match(text) if reply.cut_short else None
        return whole[0] if whole else text

    def _quote(self, answer: Answer) -> dict[str, Any]:
        """The best sentence as it is written, without the model."""
        shown = self._quoted(answer)
        if shown is None or shown["abstained"]:
            missing = shown["missing_words"] if shown else []
            return {"result": "NOT_IN_POSTS", "text": "", "missing_words": missing}
        return {
            "result": "QUOTED",
            "text": shown["text"],
            "quoted": shown["from"],
            "missing_words": shown["missing_words"],
            "pieces": look(answer.session, answer.question),
            "other_words": False,
        }

    def _missing(self, answer: Answer) -> list[str]:
        """The words of the question that no post has."""
        shown = self._quoted(answer)
        return shown["missing_words"] if shown else []

    @staticmethod
    def _quoted(answer: Answer) -> dict[str, Any] | None:
        if answer.session is None:
            return None
        found = answer.session.ask(answer.question)["answer"]
        return None if found is None else shown_answer(found)
