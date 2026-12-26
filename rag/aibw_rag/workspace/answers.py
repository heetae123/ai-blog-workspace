"""A language model on this computer writes the answer from the pieces that were found.

1. The search of the lab picks the pieces; they can be shown at once.
2. The model reads them and answers, or says that they do not hold the answer.
3. Then it names other words for what was asked, and both steps are done once more with these: the
   search only knows letters, so "이상치" does not lead to a text that says "튀는 값".
4. What it wrote is looked over: numbers of pieces that do not exist are taken out, and figures
   that stand in none of the pieces are pointed at.

Without a model (not installed, switched off, too slow) the best sentence is quoted as it is.
"""

from __future__ import annotations

import logging
import re
import threading
import unicodedata
import uuid
from collections import deque
from collections.abc import Callable, Mapping, Sequence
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
# The same for every request: other ones would make the server load the model again.
_OPTIONS = {"temperature": 0, "seed": 0, "num_ctx": 8192}
_MOST_WAITING = 4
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

_MARK = re.compile(r"[\[【]\s*(?:자료\s*)?(\d+(?:\s*[,、·]\s*(?:자료\s*)?\d+)*)\s*번?\s*[\]】]")
_HALF_A_MARK = re.compile(r"\s*[\[【][^\]】]*$")
_MARKS_BEFORE_THE_END = re.compile(r"[ \t]*((?:\[\d+\])+)[ \t]*([.!?。]+)")
_NOTHING_THERE = re.compile(
    r"(?:정보|내용|자료|기록|언급)(?:은|는|이|가|도)?\s*(?:전혀 |따로 )?없"
    r"|(?:자료|글|내용|정보|답)[^.\n]*"
    r"(?:찾을 수 없|찾지 못|나와 있지 않|적혀 있지 않|(?:언급|포함)되(?:어 있)?지 않)"
)
_BETWEEN_SENTENCES = re.compile(r"(?<=[.!?。])\s+|\n")
_SENTENCE = re.compile(r".*[.!?。](?:\[\d+\])*", re.DOTALL)
_UNITS = {"": 1, "백": 100, "천": 1000, "만": 10_000, "억": 100_000_000}
_NUMBER = r"\d+(?:[.,:]\d+)*"
_FIGURE = re.compile(rf"{_NUMBER}(?:\s?[백천만억](?:\s?\d+\s?[백천만])*)?")
# How a text may write a number that the answer writes with digits.
_IN_WORDS = {
    "1": "한 하나 첫 하루",
    "2": "두 둘 이틀",
    "3": "세 셋 석 사흘",
    "4": "네 넷 넉 나흘",
    "5": "다섯 닷새",
    "6": "여섯 엿새",
    "7": "일곱 이레",
    "8": "여덟 여드레",
    "9": "아홉 아흐레",
    "10": "열 열흘",
    "20": "스무 스물",
    "30": "서른",
    "40": "마흔",
    "50": "쉰",
}


def _prompt(question: str, pieces: Sequence[Chunk], titles: Mapping[str, str]) -> str:
    lines = ["[자료]"]
    for n, piece in enumerate(pieces, 1):
        path = dict.fromkeys([titles[piece.source_path], *piece.heading_path])
        lines += [f"[{n}] {' > '.join(path)}", piece.text, ""]
    return "\n".join([*lines, "[질문]", question])


def _plain(text: str) -> str:
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", _MARK.sub("", text)).lower())


def refuses(text: str) -> bool:
    """Whether the model says that the pieces do not hold the answer: in the words it was given,
    or in its own ("...에 대한 정보는 자료에 나와 있지 않습니다. [1]") and nothing else. An answer
    to one half of a question that says so about the other half is an answer."""
    if _plain(text).startswith(_plain(REFUSAL)):
        return True
    sentences = [s for s in _BETWEEN_SENTENCES.split(_MARK.sub("", text)) if _plain(s)]
    return bool(sentences) and all(
        _plain(REFUSAL) in _plain(sentence) or _NOTHING_THERE.search(sentence)
        for sentence in sentences
    )


def tidy(text: str, n: int, *, done: bool = True) -> str:
    """The answer as it is shown: ``[1][2]`` after the sentence for the pieces it comes from (of
    the ``n`` there are), and no signs of markup. Before it is ``done``, without a mark that is
    only half written."""

    def marks(found: re.Match[str]) -> str:
        numbers = dict.fromkeys(int(number) for number in re.findall(r"\d+", found[1]))
        return "".join(f"[{number}]" for number in numbers if 1 <= number <= n)

    text = _MARK.sub(marks, text if done else _HALF_A_MARK.sub("", text))
    text = re.sub(r"\*\*(.+?)\*\*", r"\1", text)
    text = _MARKS_BEFORE_THE_END.sub(r"\2\1", text)
    return re.sub(r"[ \t]+(?=\[\d+\])", "", text).strip()


def cited(text: str) -> set[int]:
    return {int(number) for number in re.findall(r"\[(\d+)\]", text)}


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
    """The figures of the answer that nothing the model was given has, not even in words."""
    known = {number for _, numbers in _figures(given) for number in numbers}
    known |= {part for number in known for part in re.split(r"[.:]", number)}

    def is_known(number: str) -> bool:
        return number in known or any(word in given for word in _IN_WORDS.get(number, "").split())

    return list(
        dict.fromkeys(
            written
            for written, numbers in _figures(_MARK.sub("", text))
            for number in numbers
            if not is_known(number) and not all(map(is_known, re.split(r"[.:]", number)))
        )
    )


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

    def __init__(self, question: str, session: Session | None, titles: Mapping[str, str]) -> None:
        self.id = str(uuid.uuid4())
        self.question = question
        self.session = session
        self.titles = titles
        self.given_up = False
        self.began = monotonic()
        self._lock = threading.Lock()
        self._pieces: Sequence[Chunk] = ()
        self._now: dict[str, Any] = {
            "state": "WAITING",  # WAKING, READING, WRITING, SEARCHING, DONE
            "result": None,  # ANSWERED, NOT_IN_POSTS, QUOTED
            "text": "",
            "trouble": None,  # AI_OFF, AI_NO_MODEL, AI_FAILED, AI_TOO_SLOW
            "missing_words": [],
            "unsupported_numbers": [],
            "model": None,
            "seconds": None,
        }

    def change(self, pieces: Sequence[Chunk] | None = None, **now: Any) -> None:
        with self._lock:
            self._now.update(now)
            if pieces is not None:
                self._pieces = pieces

    @property
    def pieces(self) -> Sequence[Chunk]:
        return self._pieces

    def view(self) -> dict[str, Any]:
        with self._lock:
            now, pieces = dict(self._now), self._pieces
        numbers = cited(now["text"]) if now["state"] == "DONE" else set()
        if now["result"] == "QUOTED":
            numbers = {now.pop("quoted")}
        now.pop("quoted", None)
        sources = [
            {**self._source(piece), "n": n, "cited": n in numbers}
            for n, piece in enumerate(pieces, 1)
        ]
        return {"id": self.id, "question": self.question, **now, "sources": sources}

    def _source(self, piece: Chunk) -> dict[str, Any]:
        title = self.titles[piece.source_path]
        path = [name for name in piece.heading_path if name != title]
        lines = piece.text.split("\n")
        # The headings over the piece are shown over it already.
        while len(lines) > 1 and (not lines[0].strip() or lines[0].strip() in (title, *path)):
            lines.pop(0)
        return {
            "post_id": piece.source_path,
            "title": title,
            "section": " › ".join(path),
            "text": "\n".join(lines),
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
        self._reply: Reply | None = None
        threading.Thread(target=self._run, name="writer", daemon=True).start()

    # -- for everybody -----------------------------------------------------------------------

    @property
    def first_model(self) -> str:
        """The one to install when there is none."""
        return self._models[0]

    def ask(self, session: Session | None, titles: Mapping[str, str], question: str) -> Answer:
        """The answer, to be read while it is written. The pieces found are in it already."""
        answer = Answer(question, session, titles)
        answer.change(look(session, question))
        dropped = None
        with self._change:
            if self._loading:
                answer.change(state="WAKING")
            self._waiting.append(answer)
            if sum(one is not None for one in self._waiting) > _MOST_WAITING:
                dropped = next(one for one in self._waiting if one is not None)
            self._change.notify()
        if dropped is not None:
            self.give_up(dropped)
        return answer

    def give_up(self, answer: Answer) -> None:
        """Nobody waits for this answer any more."""
        with self._change:
            answer.given_up = True
            if answer in self._waiting:
                self._waiting.remove(answer)
            elif answer is self._writing and self._reply is not None:
                self._reply.stop()

    def wake(self) -> str:
        """Have the model loaded for a question that is about to come. Returns how it is now:
        READY, WAKING, OFF (no server) or NO_MODEL."""
        try:
            model = self._model()
            if model in self._ai.loaded():
                return "READY"
        except NoModel:
            return "NO_MODEL"
        except Exception:
            return "OFF"
        with self._change:
            if None not in self._waiting and self._writing is None:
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

    def _model(self) -> str:
        installed = self._ai.installed()
        for model in self._models:
            if model in installed:
                return model
        raise NoModel("none of the models is installed")

    def _load(self) -> None:
        options = {**_OPTIONS, "num_predict": 1}
        reply = self._ai.write(
            self._model(), [], options=options, keep_alive=_KEEP_ALIVE, limit_s=self._limit_s
        )
        for _ in reply:
            pass

    def _write(self, answer: Answer) -> None:
        try:
            self._answer(answer)
        except Stopped:
            return  # nobody reads it
        except Exception as exc:
            trouble = _TROUBLES.get(type(exc), "AI_FAILED")
            if trouble == "AI_FAILED":
                _log.warning("writer: %s", type(exc).__name__)
            answer.change(trouble=trouble)
            self._quote(answer)
        answer.change(state="DONE", seconds=round(monotonic() - answer.began, 1))

    def _answer(self, answer: Answer) -> None:
        model = self._model()
        answer.change(model=model)
        found = pieces = answer.pieces
        text = self._read(answer, model, pieces) if pieces else REFUSAL
        if refuses(text) and answer.session is not None:
            answer.change(state="SEARCHING", text="")
            words = " ".join(self._say(answer, model, _OTHER_WORDS, answer.question, 80).split())
            pieces = look(answer.session, f"{answer.question} {words}")
            if {p.chunk_id for p in pieces} != {p.chunk_id for p in found}:
                text = self._read(answer, model, pieces)
        if refuses(text):
            answer.change(found, result="NOT_IN_POSTS", text="", **self._missing(answer))
            return
        text = tidy(text, len(pieces))
        given = _prompt(answer.question, pieces, answer.titles)
        answer.change(
            result="ANSWERED", text=text, unsupported_numbers=strange_numbers(text, given)
        )

    def _read(self, answer: Answer, model: str, pieces: Sequence[Chunk]) -> str:
        """Let the model answer from these pieces; the answer grows while it writes."""
        awake = model in self._ai.loaded()
        answer.change(pieces, state="READING" if awake else "WAKING", text="")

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

    def _quote(self, answer: Answer) -> None:
        """The best sentence as it is written, without the model."""
        answer.change(text="", unsupported_numbers=[])
        shown = self._quoted(answer)
        if shown is None or shown["abstained"]:
            words = shown["missing_words"] if shown else []
            answer.change(result="NOT_IN_POSTS", missing_words=words)
            return
        answer.change(
            look(answer.session, answer.question),
            result="QUOTED",
            text=shown["text"],
            quoted=shown["from"],
            missing_words=shown["missing_words"],
        )

    def _missing(self, answer: Answer) -> dict[str, Any]:
        """The words of the question that no post has."""
        shown = self._quoted(answer)
        return {"missing_words": shown["missing_words"] if shown else []}

    @staticmethod
    def _quoted(answer: Answer) -> dict[str, Any] | None:
        if answer.session is None:
            return None
        found = answer.session.ask(answer.question)["answer"]
        return None if found is None else shown_answer(found)
