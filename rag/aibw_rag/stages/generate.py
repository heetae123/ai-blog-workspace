"""Generate stage: answer each question from the best chunks, with citations.

- ``extractive`` (default, no model): quote the passage of the best-ranked source that covers
  most of the question, or decline when the materials do not hold the words of the question.
- ``ollama``: send the prompt to a local language model.
- ``none``: the stage is turned off.

Marker ``[n]`` in an answer always refers to the n-th context (from 1). ``Answer.prompt`` holds
the prompt a language model receives, also for the extractive generator, so it can be inspected.
"""

from __future__ import annotations

import math
import re
import unicodedata
from collections import Counter
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from time import perf_counter
from typing import Any

from ..adapters.ollama import DEFAULT_BASE_URL, OllamaClient
from ..core.config import check_keys, opt_float, opt_int, opt_str, table
from ..core.errors import ConfigError, DataError
from ..core.models import (
    ANSWERS_FILE,
    CHUNKS_FILE,
    DOCUMENTS_FILE,
    RESULTS_FILE,
    Answer,
    Chunk,
    Citation,
    Document,
    read_chunks,
    read_documents,
    read_query_results,
    write_jsonl,
)
from ..core.protocols import Generation, Generator
from ..core.stage import StageContext
from ..core.textutil import split_sentences
from ..core.tokenize import Tokenizer, normalize_text, normalize_tokenizer_config
from ..core.wording import NamedWord, ends_in_consonant, read_question, split_words

# 6: declines only when it is sure (nothing the question says is in the material, or a name in
#    Latin letters is missing) and otherwise answers and names the missing words; requests and
#    greetings do not choose the passage; a heading counts for the sentences under it; a
#    question line is not quoted but counts for what follows it; headings of a plain text are
#    found line by line
# 5: weights per sentence, a passage stays inside a paragraph and has to say more than the
#    question, only words whose form shows a noun can be missing (core/wording.py)
# 4: one passage of consecutive sentences from the best-ranked source, weights from the whole
#    material, question words dropped, declines when the question's words are not in the material
# 3: no zero-score sentences, normalized abstain match, truncated_sources in info
VERSION = "6"

ABSTAIN_TEXT = "제공된 자료에서 근거를 찾지 못했습니다."

KINDS = ("extractive", "ollama", "none")
_COMMON_KEYS = {"kind", "max_contexts", "max_context_chars"}
_KIND_KEYS: dict[str, set[str]] = {
    "extractive": {"max_sentences", "min_score", "max_missing", "tokenizer"},
    "ollama": {"model", "base_url", "timeout_s", "temperature", "seed"},
}
_MARKER = re.compile(r"\[(\d+)\]")
_MAX_SHOWN_WORDS = 5
_MAX_SHOWN_WORD_CHARS = 20
_RUN = re.compile(r"[^\W_]+")
_PARTICLE = (
    "에서는|으로는|에서|으로|까지|부터|보다|처럼|이란|이나|에는|에도"
    "|은|는|이|가|을|를|의|에|도|와|과|로|만|란"
)
# What follows a word in Latin letters is not part of it ("RAG는", "kg이에요"); after a number
# only a particle is left out ("4는"), a unit stays ("3월은", "15분").
_FOREIGN_WITH_ENDING = re.compile(
    rf"((?=[^가-힣]*[^\W\d_가-힣])[^가-힣]+)[가-힣]+|([^가-힣]+)(?:{_PARTICLE})"
)
_HANGUL_RUN = re.compile(r"[가-힣]+")
_LATIN_WORD = re.compile(r"[a-z0-9]*[a-z][a-z0-9]*")
_LETTERS = re.compile(r"[a-z]+")
_DIGITS = re.compile(r"\d+")
_BLANK_LINE = re.compile(r"\n[ \t\r]*\n")
_ENDS_AS_SENTENCE = re.compile(r"[.?!…。？！][\"'”’)\]]*$")
_ENDS_AS_QUESTION = re.compile(r"[?？][\"'”’)\]]*$")
_LIST_OR_TABLE = re.compile(r"[-*+>|•·○●■□▶▷◆◇※]")
_NUMBERING = re.compile(r"(?:#+|\d+[.)]|[①-⑳])\s*")
# A line that names a part of a text is short and is not a statement ("먹이", "3. 놀이 시간").
_LABEL_CHARS = 40
_LABEL_WORDS = 7
_NOT_IN_A_LABEL = frozenset("|=;,")
_ENDS_A_STATEMENT = frozenset("다요죠까")
# A passage has to say more than the question does: at least this share of its weight lies on
# words the question does not have. A line that repeats the question (a title, a "Q." line of a
# list of questions) is not an answer to it.
_MIN_NEW = 0.15
_DECORATION = re.compile(r"[\W_]+$")  # "해 주세요 ^^", "나눠 줍니다~"
_TABLE_ROW = re.compile(r"\S[ \t]*\|[ \t]*\S")
_MAX_MISSING = 1.0
_EPS = 1e-12


def _open(syllable: str) -> str:
    """A Hangul syllable without its final consonant ("깁" -> "기")."""
    return chr(ord(syllable) - (ord(syllable) - 0xAC00) % 28)


def normalize_config(raw: Mapping[str, Any]) -> dict[str, Any]:
    """Fill defaults and validate; settings of another ``kind`` are rejected."""
    where = "[generate]"
    kind = opt_str(raw, "kind", "extractive", where, choices=KINDS)
    allowed = {"kind"} if kind == "none" else _COMMON_KEYS | _KIND_KEYS[kind]
    check_keys(raw, allowed, f"{where} with kind = {kind!r}")
    if kind == "none":
        return {"kind": "none"}
    cfg: dict[str, Any] = {
        "kind": kind,
        "max_contexts": opt_int(raw, "max_contexts", 5, where, minimum=1, maximum=20),
        "max_context_chars": opt_int(raw, "max_context_chars", 1200, where, minimum=100),
    }
    if kind == "extractive":
        cfg["max_sentences"] = opt_int(raw, "max_sentences", 3, where, minimum=1, maximum=10)
        cfg["min_score"] = opt_float(raw, "min_score", 0.1, where, minimum=0.0, maximum=1.0)
        cfg["max_missing"] = opt_float(
            raw, "max_missing", _MAX_MISSING, where, minimum=0.0, maximum=1.0
        )
        cfg["tokenizer"] = normalize_tokenizer_config(table(raw, "tokenizer", where))
        return cfg
    model = opt_str(raw, "model", "", where)
    if not model.strip():
        raise ConfigError(f"{where}: model is required for kind = 'ollama' (e.g. \"llama3.2\")")
    cfg["model"] = model
    cfg["base_url"] = opt_str(raw, "base_url", DEFAULT_BASE_URL, where)
    cfg["timeout_s"] = opt_float(raw, "timeout_s", 120.0, where)
    if cfg["timeout_s"] <= 0:
        raise ConfigError(f"{where}: timeout_s must be greater than 0")
    cfg["temperature"] = opt_float(raw, "temperature", 0.0, where, minimum=0.0)
    cfg["seed"] = opt_int(raw, "seed", 0, where)
    return cfg


def enabled(config: Mapping[str, Any]) -> bool:
    return bool(config["kind"] != "none")


def build_prompt(query: str, contexts: Sequence[Chunk], config: Mapping[str, Any]) -> str:
    """Instructions, then the numbered sources (each cut to ``max_context_chars``), then the
    question."""
    limit = int(config["max_context_chars"])
    lines = [
        "아래에 번호가 붙은 자료만 근거로 삼아 질문에 답하세요.",
        "각 문장 뒤에는 근거 자료의 번호를 [n] 형식으로 표시하세요.",
        f'자료에 답이 없으면 다른 말 없이 정확히 "{ABSTAIN_TEXT}"라고만 답하세요.',
        "",
        "자료:",
    ]
    for number, chunk in enumerate(contexts, start=1):
        header = f"[{number}] {chunk.source_path}"
        if chunk.heading_path:
            header += " > " + " > ".join(chunk.heading_path)
        lines += [header, chunk.text[:limit], ""]
    if not contexts:
        lines += ["(없음)", ""]
    lines += [f"질문: {query}", "답:"]
    return "\n".join(lines)


def _truncated_sources(contexts: Sequence[Chunk], config: Mapping[str, Any]) -> list[int]:
    """Ascending 1-based numbers of the sources longer than ``max_context_chars``."""
    limit = int(config["max_context_chars"])
    return [n for n, chunk in enumerate(contexts, start=1) if len(chunk.text) > limit]


def _normalize_reply(text: str) -> str:
    """``text`` after NFKC, without ``[n]`` markers, whitespace and punctuation (category P*)."""
    text = _MARKER.sub("", unicodedata.normalize("NFKC", text))
    return "".join(
        ch for ch in text if not ch.isspace() and not unicodedata.category(ch).startswith("P")
    )


def _no_context(query: str, config: Mapping[str, Any]) -> Generation:
    """With nothing to quote there is nothing to answer: abstain without using any model."""
    info: dict[str, Any] = {"kind": config["kind"], "model": config.get("model")}
    info["truncated_sources"] = []
    if config["kind"] == "extractive":
        info.update(sentences=[], passage_score=0.0, missing_share=0.0, missing_words=[])
        info["missing_name"] = False
    else:
        info["invalid_markers"] = []
        info["abstain_phrase_in_answer"] = False
    return Generation(ABSTAIN_TEXT, True, (), build_prompt(query, [], config), info)


@dataclass(frozen=True)
class _Sentence:
    position: int  # order of the sentence inside its source
    paragraph: int  # order of its paragraph inside its source
    start: int  # offsets inside the source text
    end: int
    text: str
    tokens: frozenset[str]
    above: frozenset[str]  # tokens of the heading it stands under and of the question before it
    # tokens of all the headings above its source ("RAG 개요 › 청킹"), until a heading inside
    # the source takes their place
    path: frozenset[str]


@dataclass(frozen=True)
class _Material:
    """What is known about all the text the question was searched in."""

    n: int  # sentences
    df: Counter[str]  # token -> number of sentences containing it
    # syllable pair, syllable, Latin word, number -> sentences with it; "~" before a pair or a
    # syllable: the same without the final consonant of its last syllable ("~챙기" for "챙깁")
    names: Counter[str]
    latin: frozenset[str]  # every Latin word, lower-cased, and its runs of letters ("4kg": kg)
    headings: Mapping[str, frozenset[str]]  # doc_id -> its heading lines

    def weigh(self, known: int) -> float:
        return math.log(1 + self.n / known) if known else math.log(1 + self.n)

    def has(self, noun: str) -> bool:
        """Whether a Korean noun is written somewhere: one syllable as it is; a longer one when
        every pair of its neighbouring syllables is written somewhere, taken in pieces of two
        or more syllables ("예방접종" from "예방 접종"), with one syllable to spare at the end
        ("요금제" from "요금")."""
        if len(noun) == 1:
            return self.names[noun] > 0
        pairs = [self.names[noun[k : k + 2]] > 0 for k in range(len(noun) - 1)]
        reach = [True] + [False] * len(noun)  # reach[i]: noun[:i] is made of such pieces
        for end in range(2, len(noun) + 1):
            start = end - 2
            while start >= 0 and pairs[start] and not reach[end]:
                reach[end] = reach[start]
                start -= 1
        return reach[-1] or (len(noun) > 2 and reach[-2])

    def starts(self, word: str) -> int:
        """In how many sentences a word that may be a verb begins: its first two syllables, or
        its one syllable; an open last syllable also as the material closes it ("챙기는" is
        known from "챙깁니다", "쉬는" from "쉽니다")."""
        head = word[:2]
        found = self.names[head]
        if not found and not ends_in_consonant(head[-1]):
            found = self.names["~" + head]
        return found

    def latin_forms(self, part: str) -> tuple[str, ...]:
        """How the material writes a Latin word: as it is, as its runs of letters ("gpt4" from
        "GPT-4"), as two words written together ("tfidf" from "TF-IDF"), in the plural, or as
        the longer or shorter form of a word that shares most of it ("rerank" and "reranking",
        "postgres" and "PostgreSQL"). Empty when it does not write it."""
        if part in self.latin:
            return (part,)
        if part + "s" in self.latin:
            return (part + "s",)
        if part.endswith("s") and part[:-1] in self.latin:
            return (part[:-1],)
        letters = [run for run in _LETTERS.findall(part) if len(run) > 1]
        if letters and all(run in self.latin for run in letters) and letters != [part]:
            return tuple(letters)
        for k in range(2, len(part) - 1):
            if part[:k] in self.latin and part[k:] in self.latin:
                return (part[:k], part[k:])
        if len(part) < 4:
            return ()
        forms = []
        for word in sorted(self.latin):
            short, long = sorted((part, word), key=len)
            if len(short) >= max(4, 0.6 * len(long)) and long.startswith(short):
                forms.append(word)
        return tuple(forms)

    def has_latin(self, part: str) -> bool:
        return bool(self.latin_forms(part))


@dataclass(frozen=True)
class _Question:
    tokens: tuple[str, ...]  # sorted, distinct
    weight: Mapping[str, float]
    total: float
    said: frozenset[str]  # every token of the question, also of the words that only ask
    missing_share: float
    missing_words: tuple[str, ...]
    missing_name: bool  # a word in Latin letters that the material never writes
    unknown: bool  # the question says something, and the material has none of it

    def cover(self, tokens: Collection[str]) -> float:
        if self.total <= 0:
            return 0.0
        return math.fsum(self.weight[t] for t in self.tokens if t in tokens) / self.total


def _may_be_label(line: str) -> bool:
    text = line.strip()
    if not text or _LIST_OR_TABLE.match(text):
        return False
    text = _NUMBERING.sub("", text, count=1).strip()
    if text.endswith(":"):
        text = text[:-1].strip()
    bare = _DECORATION.sub("", text)  # without "^^" or "~" after the last word
    return (
        0 < len(text) <= _LABEL_CHARS
        and len(text.split()) <= _LABEL_WORDS
        and bool(bare)
        and not _ENDS_AS_SENTENCE.search(text)
        and bare[-1] not in _ENDS_A_STATEMENT
        and ":" not in text
        and not (_NOT_IN_A_LABEL & set(text))
    )


def _plainly_a_label(line: str) -> bool:
    """Whether a line is a label even right under another line of text: numbered ("1. 놀이
    시간"), or a name of one or two words without a number or a topic ("병원", "영업 시간" —
    not "저녁은 떡볶이", "뿌리 염색 5만 원", "100도" or "pip install mylib")."""
    text = line.strip()
    if _NUMBERING.match(text):
        return True
    words = text.rstrip(":").split()
    return (
        len(words) <= 2
        and len(text) <= 12
        and not any(ch.isdigit() for ch in text)
        and not any(len(word) > 1 and word[-1] in "은는" for word in words)
        and (_HANGUL_RUN.search(text) is not None or text[:1].isupper())
    )


def _labels(text: str, *, from_the_top: bool) -> set[str]:
    """Lines of a plain text that name the text or a part of it, without any markup.

    Such a line is short and is not a statement (no "." "?" "!" at its end, no "다" or "요",
    no ":" with something after it, not a list item or a table row), and the text goes on
    below it with a line that is not such a line: "먹이" above "나비는 아침 7시에 ...". Two such
    lines in a row are the items of a list, not labels; only the first line of the text is its
    title whatever follows, when there are three lines or more. Right under another line,
    without a blank line between, only a plain label counts (:func:`_plainly_a_label`): a short
    line there is more often part of the text ("저녁은 떡볶이" in a diary, a price, a command).
    ``from_the_top``: the text starts where its document starts; otherwise its first line may
    be cut and is no label."""
    lines, spaced = [], []
    blank = True
    for line in text.splitlines():
        if line.strip():
            lines.append(line)
            spaced.append(blank)
        blank = not line.strip()
    may = [_may_be_label(line) for line in lines]
    if not text.endswith("\n") and lines:
        may[-1] = False  # the end of a cut, perhaps half a line
    if not from_the_top and lines:
        may[0] = False
    labels: set[str] = set()
    title = from_the_top and len(lines) >= 3 and may[0]
    if title:
        labels.add(lines[0].strip())
    for k in range(len(lines) - 1):
        after_text = k == 0 or not may[k - 1] or (k == 1 and title)
        if may[k] and not may[k + 1] and after_text and (spaced[k] or _plainly_a_label(lines[k])):
            labels.add(lines[k].strip())
    return labels


def heading_titles(documents: Iterable[Document]) -> dict[str, frozenset[str]]:
    """The headings of each document, as the lines they are in its text, by ``doc_id``."""
    return {
        document.doc_id: frozenset(
            section.heading_path[-1].strip()
            for section in document.sections
            if section.heading_path
        )
        for document in documents
    }


class ExtractiveGenerator:
    """Answers by quoting one passage. ``corpus`` is every chunk of the material; without it the
    sources of the question stand in for the material. ``headings`` are the heading lines of
    each document (:func:`heading_titles`); the headings above each chunk are known without
    them, and the labels of a plain text are found from its lines (:func:`_labels`).

    The question is its words, tokenized, without the words that only ask, join, greet or
    request ("언제", "그리고", "안녕하세요", "알려주세요": ``Reading.quiet`` but for its
    ``shades`` such as "먼저" and "매년") and without the particle of a noun ("시간은" is 시간).
    A name in Latin letters also counts in the spelling of the material ("reranking" for
    "rerank"). With N sentences in the material and df(t) of them
    containing t::

        w(t)     = ln(1 + N / df(t))
        cover(S) = sum_{t in Q and S} w(t) / sum_{t in Q, df(t) > 0} w(t)

    A token that no sentence has is left out of the sum below: it cannot choose a passage and
    does not lower the score of one (``cover`` is 0 when the sum is empty).

    A passage is up to ``max_sentences`` consecutive sentences of one paragraph of one source.
    Not quoted, and ending a passage: a heading line, and a sentence that is a question (a
    "Q." line, a title that asks), and the first row of a table. But they speak for what
    follows: the tokens of the nearest heading count for every sentence under it (those of
    the headings further up, above the source, only for a sentence that has a word of the
    question itself), the
    tokens of a question for the sentences after it in its paragraph (in the next paragraph
    when the question ends its own). The score of a passage is the ``cover`` of its tokens
    and of those above its first sentence; a passage that only repeats the question (less
    than ``_MIN_NEW`` of the weight of its own tokens on other words) is not a candidate. A
    question of the material is quoted after all when no source has a statement for the
    question. The answer
    is the best passage of the first
    source, in ranking order, that has one scoring above 0 and at least ``min_score``; of equal
    passages one that covers something by its own words, then the shorter, then the one whose
    first sentence covers more, then the earlier one. So the ranking decides which source is
    quoted and the words decide which part of it.

    What the material lacks is judged from the words of the question that name something
    (:func:`aibw_rag.core.wording.read_question`: names in Latin letters and Korean words
    whose ending shows a noun). Such a word is missing when the material does not write it
    anywhere; ``info["missing_words"]`` has the missing words as they were typed. With w taken
    for the first syllable pair of a word (or its syllable, or its Latin part)::

        missing = sum_{missing named words} w / (sum_{named words} w + sum_{shared words} w)

    where the shared words are the other words of the question that the material has too.

    The generator declines only when it is sure:

    - the question says something, and the material has none of it ("오늘 날씨 어때?"). What
      it says are its named words and its other words that do not only frame it (not "방법",
      a number, or the predicate it ends on); ``missing`` is 1 then and the other words are
      listed with the missing ones;
    - a name in Latin letters is missing (``info["missing_name"]``: "Pinecone" or "kg" is not
      written another way, so material without it does not answer);
    - ``missing > max_missing`` (1 by default: never by this alone);
    - no source has a passage.

    In every other case it answers and leaves the missing words in ``info``: a wrong "your
    material does not have this" costs more than showing the nearest passage with a note.
    """

    kind = "extractive"

    def __init__(
        self,
        config: Mapping[str, Any],
        corpus: Sequence[Chunk] | None = None,
        headings: Mapping[str, Collection[str]] | None = None,
    ) -> None:
        self._config = dict(config)
        self._tokenizer = Tokenizer(config["tokenizer"])
        self._corpus = corpus
        self._headings = {
            doc: frozenset(h.strip() for h in hs) for doc, hs in (headings or {}).items()
        }
        self._material: _Material | None = None

    def _measure(self, chunks: Sequence[Chunk]) -> _Material:
        df: Counter[str] = Counter()
        names: Counter[str] = Counter()
        latin: set[str] = set()
        headings: dict[str, set[str]] = {doc: set(hs) for doc, hs in self._headings.items()}
        seen: set[tuple[str, int, int]] = set()  # chunks may overlap
        cuts: dict[str, list[tuple[int, str]]] = {}  # doc_id -> where a chunk starts, its text
        for chunk in chunks:
            headings.setdefault(chunk.doc_id, set()).update(h.strip() for h in chunk.heading_path)
            cuts.setdefault(chunk.doc_id, []).append((chunk.start, chunk.text))
            for start, end in split_sentences(chunk.text):
                place = (chunk.doc_id, chunk.start + start, chunk.start + end)
                if place in seen:
                    continue
                seen.add(place)
                sentence = chunk.text[start:end]
                df.update(set(self._tokenizer.tokenize(sentence)))
                plain = normalize_text(sentence)
                written: set[str] = set(_LATIN_WORD.findall(plain))
                written.update(run for word in tuple(written) for run in _LETTERS.findall(word))
                latin |= written
                written.update(_DIGITS.findall(plain))
                for run in _HANGUL_RUN.findall(plain):
                    written.update(run)
                    written.update(run[k : k + 2] for k in range(len(run) - 1))
                    written.update("~" + _open(run[k]) for k in range(len(run)))
                    written.update("~" + run[k] + _open(run[k + 1]) for k in range(len(run) - 1))
                names.update(written)
        for doc, of_doc in cuts.items():
            # Chunks overlap or follow each other: put together what they show of the document.
            begin, text = -1, ""
            for start, piece in [*sorted(of_doc), (-1, "")]:
                if begin >= 0 and 0 <= start <= begin + len(text):
                    text += piece[begin + len(text) - start :]
                    continue
                if begin >= 0:
                    headings[doc] |= _labels(text, from_the_top=begin == 0)
                begin, text = start, piece
        return _Material(
            len(seen), df, names, frozenset(latin), {d: frozenset(h) for d, h in headings.items()}
        )

    def prepare(self) -> None:
        """Read the material now instead of at the first question."""
        if self._corpus is not None:
            self._known(())

    def _known(self, contexts: Sequence[Chunk]) -> _Material:
        if self._corpus is None:
            return self._measure(contexts)
        if self._material is None:  # once: the corpus of a generator does not change
            self._material = self._measure(self._corpus)
        return self._material

    def _question(self, query: str, material: _Material) -> _Question:
        tokens: set[str] = set()
        said: set[str] = set()
        reading = read_question(query)
        named, others = reading.named, reading.others
        nouns = reading.nouns
        for core, _ in split_words(query):
            said.update(self._tokenizer.tokenize(core))
            if core in reading.quiet and core not in reading.shades:
                continue  # it asks, joins, greets or requests: no passage is chosen for it
            for found in _RUN.finditer(core):
                word = found.group()
                foreign = _FOREIGN_WITH_ENDING.fullmatch(word)
                # A particle is not part of the word it follows: "RAG는" is rag, "먹이는" is 먹이.
                of_word = self._tokenizer.tokenize(
                    (foreign.group(1) or foreign.group(2)) if foreign else nouns.get(word, word)
                )
                said.update(of_word)
                tokens.update(of_word)
            for part in _LATIN_WORD.findall(normalize_text(core)):
                # The material's spelling of the same name: "reranking" for "rerank".
                for form in material.latin_forms(part):
                    tokens.update(self._tokenizer.tokenize(form))
        question = tuple(sorted(tokens))
        weight = {t: material.weigh(material.df[t]) for t in question}

        def judge(word: NamedWord) -> tuple[bool, float]:
            """Whether the material writes the word, and how much the word weighs."""
            if word.latin:  # a name of several parts ("text-embedding-3-large") needs them all
                known = all(material.has_latin(part) for part in word.latin)
                rarest = min(material.names[part] for part in word.latin)
                return known, material.weigh(rarest if known else 0)
            noun = word.readings[0]
            if word.loose:
                found = material.starts(noun)
                return found > 0, material.weigh(found)
            known = any(material.has(reading) for reading in word.readings)
            return known, material.weigh(material.names[noun[:2]] if known else 0)

        def shares(word: str) -> int:
            """In how many sentences the material has a word that is not named."""
            if word.isdigit():
                return material.names[word]
            if _HANGUL_RUN.fullmatch(word):
                if word in reading.framing:
                    return material.starts(word)
                stem = nouns.get(word, word)  # "캔" of "캔만"
                return max(material.names[word[:2]], material.names[stem[:2]])
            return max(material.names[word], 1) if material.has_latin(word) else 0

        judged = [(word, *judge(word)) for word in named]
        # Another word tells nothing when the material lacks it (a verb, an adverb); when the
        # material has it, the question is that much more about the material.
        shared = [shares(word) for word in others]
        total = math.fsum(w for _, _, w in judged) + math.fsum(
            material.weigh(count) for count in shared if count
        )
        missing = math.fsum(w for _, known, w in judged if not known)
        missing_words = [word.typed for word, known, _ in judged if not known]
        # What the question says, apart from the words that only frame it ("방법", a number,
        # the predicate): when the material has none of it, the question is about something else.
        told = [(w, n) for w, n in zip(others, shared, strict=True) if w not in reading.framing]
        unknown = bool(judged or told) and not any(known for _, known, _ in judged)
        unknown = unknown and not any(count for _, count in told)
        if unknown:
            missing_words += [word for word, _ in told]
        return _Question(
            question,
            weight,
            # A token that no sentence has cannot choose a passage, and does not lower its score.
            math.fsum(w for t, w in weight.items() if material.df[t]),
            frozenset(said),
            1.0 if unknown else (missing / total if total > 0 else 0.0),
            tuple(missing_words),
            any(word.latin and not known for word, known, _ in judged),
            unknown,
        )

    def _sentences(
        self, chunk: Chunk, material: _Material, *, questions: bool = False
    ) -> list[_Sentence]:
        """Sentences of a source that may be quoted, read from the same cut of its text that the
        prompt shows. Left out: heading lines, the first row of a table, questions (unless
        ``questions``) and sentences of fewer than two tokens. A sentence carries the tokens of
        the nearest heading above it, and of a question before it in its paragraph (or, when
        the question ends its paragraph, in the paragraph after)."""
        shown = chunk.text[: int(self._config["max_context_chars"])]
        headings = material.headings.get(chunk.doc_id, frozenset())
        out: list[_Sentence] = []
        paragraph, before = 0, 0
        heading = frozenset(self._tokenizer.tokenize(" ".join(chunk.heading_path[-1:])))
        path = frozenset(self._tokenizer.tokenize(" ".join(chunk.heading_path)))
        asked: frozenset[str] = frozenset()
        asked_in: int | None = None  # the paragraph that the question before is about
        for position, (start, end) in enumerate(split_sentences(shown)):
            if _BLANK_LINE.search(shown, before, start):
                paragraph += 1
            before = end
            line_start = shown.rfind("\n", 0, start) + 1
            line_end = shown.find("\n", end)
            line = shown[line_start : len(shown) if line_end < 0 else line_end]
            text = shown[start:end]
            tokens = frozenset(self._tokenizer.tokenize(text))
            if line.strip() in headings:
                heading, asked = frozenset(self._tokenizer.tokenize(line)), frozenset()
                path = heading  # a new part of the text: what stood above the source is far
                continue
            if _TABLE_ROW.search(line):
                above_it = shown[shown.rfind("\n", 0, max(line_start - 1, 0)) + 1 : line_start]
                if not _TABLE_ROW.search(above_it):
                    continue  # the names of the columns, not what the table says
            if _ENDS_AS_QUESTION.search(text.strip()) and not questions:
                asked, asked_in = tokens, None
                continue
            if asked and asked_in is None:
                asked_in = paragraph
            if asked and asked_in != paragraph:
                asked = frozenset()
            if len(tokens) >= 2:
                above = heading | asked
                out.append(_Sentence(position, paragraph, start, end, text, tokens, above, path))
        return out

    def _best_passage(
        self, sentences: Sequence[_Sentence], question: _Question, material: _Material
    ) -> tuple[float, Sequence[_Sentence]]:
        """The passage that covers most of the question, together with what stands above it; of
        equal ones one that covers something by its own words, then the shorter, then the one
        whose first sentence covers more (an answer follows what it answers), then the earlier.
        A passage has to say more than the question does."""
        best_score, best = 0.0, sentences[:0]
        best_key: tuple[float, bool, int, float, int] | None = None
        longest = int(self._config["max_sentences"])
        for first in range(len(sentences)):
            above = sentences[first].above
            tokens: set[str] = set()
            for last in range(first, min(first + longest, len(sentences))):
                if last > first and (
                    sentences[last].position != sentences[last - 1].position + 1
                    or sentences[last].paragraph != sentences[first].paragraph
                ):
                    break  # a heading, a question, a skipped sentence or a blank line between
                tokens |= sentences[last].tokens
                own = question.cover(tokens) > 0
                # The headings further up tell what a sentence is about, but only the nearest
                # one makes a sentence an answer that has no word of the question itself.
                context = above | sentences[first].path if own else above
                score = question.cover(tokens | context)
                opening = question.cover(sentences[first].tokens)
                # When only the heading speaks of the question, what follows it first answers.
                length = last - first + 1 if own else 0
                key = (-round(score, 9), not own, length, -round(opening, 9), first)
                if score <= 0 or (best_key is not None and key >= best_key):
                    continue
                whole = math.fsum(material.weigh(material.df[t]) for t in tokens)
                new = math.fsum(material.weigh(material.df[t]) for t in tokens - question.said)
                if new >= _MIN_NEW * whole:
                    best_key, best_score, best = key, score, sentences[first : last + 1]
        return best_score, best

    def generate(self, query: str, contexts: Sequence[Chunk]) -> Generation:
        contexts = list(contexts)[: self._config["max_contexts"]]
        if not contexts and self._corpus is None:
            return _no_context(query, self._config)
        # Without sources the answer is declined all the same, but the words of the question
        # that the material does not have are still named.
        prompt = build_prompt(query, contexts, self._config)
        material = self._known(contexts)
        question = self._question(query, material)
        info: dict[str, Any] = {
            "kind": self.kind,
            "model": None,
            "truncated_sources": _truncated_sources(contexts, self._config),
            "sentences": [],
            "passage_score": 0.0,
            "missing_share": question.missing_share,
            "missing_words": list(question.missing_words),
            "missing_name": question.missing_name,
        }
        numbered = list(enumerate(contexts, start=1))
        too_much_missing = question.missing_share > self._config["max_missing"] + _EPS
        if question.unknown or question.missing_name or too_much_missing:
            return Generation(ABSTAIN_TEXT, True, (), prompt, info)
        # First the statements of each source; a question written in the material ("내일 3시에
        # 볼까요?") is quoted only when no source has a statement for the question.
        order = [(number, chunk, asks) for asks in (False, True) for number, chunk in numbered]
        for number, chunk, asks in order:
            score, passage = self._best_passage(
                self._sentences(chunk, material, questions=asks), question, material
            )
            if score <= 0 or score < self._config["min_score"]:
                continue
            info["passage_score"] = score
            info["sentences"] = [
                {
                    "marker": number,
                    "score": question.cover(s.tokens),
                    "text": s.text,
                    "start": chunk.start + s.start,
                    "end": chunk.start + s.end,
                }
                for s in passage
            ]
            info["sentences"][0]["new_line"] = False
            for record, before_it, sentence in zip(
                info["sentences"][1:], passage[:-1], passage[1:], strict=True
            ):
                between = chunk.text[before_it.end : sentence.start]
                record["new_line"] = "\n" in between  # written on a line of its own
            answer = " ".join(f"{s.text} [{number}]" for s in passage)
            citations = (Citation(marker=number, chunk_id=chunk.chunk_id),)
            return Generation(answer, False, citations, prompt, info)
        return Generation(ABSTAIN_TEXT, True, (), prompt, info)


def shown_answer(answer: Mapping[str, Any]) -> dict[str, Any]:
    """What a screen shows of a quoted answer (``answer`` of the trace of ``Session.ask``): the
    passage as plain text, the number of the source it comes from, and the words of the question
    that the material does not have."""
    info = answer["generator"]
    sentences = info.get("sentences") or []
    text = ""
    for sentence in sentences:  # lines of a list stay lines
        text += ("\n" if sentence.get("new_line") else " ") + sentence["text"].strip()
    words = [
        word if len(word) <= _MAX_SHOWN_WORD_CHARS else word[:_MAX_SHOWN_WORD_CHARS] + "…"
        for word in list(info.get("missing_words") or [])[:_MAX_SHOWN_WORDS]
    ]
    return {
        "text": text.strip() or answer["text"],
        "abstained": answer["abstained"],
        "from": sentences[0]["marker"] if sentences else None,
        "missing_words": words,
    }


class OllamaGenerator:
    """Sends the prompt to a language model and reads the ``[n]`` markers out of the reply.

    The reply abstains when, after ``_normalize_reply``, it equals the normalized
    ``ABSTAIN_TEXT``; an abstaining reply has no citations. A longer reply that contains the
    phrase is an answer and sets ``info["abstain_phrase_in_answer"]``. A paraphrase (for example
    "제공된 자료에서는 근거를 ...") is deliberately treated as an answer.
    """

    kind = "ollama"

    def __init__(self, config: Mapping[str, Any], client: Any) -> None:
        self._config = dict(config)
        self._client = client

    def generate(self, query: str, contexts: Sequence[Chunk]) -> Generation:
        contexts = list(contexts)[: self._config["max_contexts"]]
        if not contexts:
            return _no_context(query, self._config)
        prompt = build_prompt(query, contexts, self._config)
        model = self._config["model"]
        reply = self._client.chat(
            model,
            [{"role": "user", "content": prompt}],
            options={
                "temperature": self._config["temperature"],
                "seed": self._config["seed"],
            },
        ).strip()
        markers = sorted({int(m) for m in _MARKER.findall(reply)})
        valid = [n for n in markers if 1 <= n <= len(contexts)]
        normalized, abstain = _normalize_reply(reply), _normalize_reply(ABSTAIN_TEXT)
        abstained = normalized == abstain
        info: dict[str, Any] = {
            "kind": self.kind,
            "model": model,
            "truncated_sources": _truncated_sources(contexts, self._config),
            "invalid_markers": [n for n in markers if n not in valid],
            "abstain_phrase_in_answer": not abstained and abstain in normalized,
        }
        cited = [] if abstained else valid
        citations = tuple(Citation(marker=n, chunk_id=contexts[n - 1].chunk_id) for n in cited)
        return Generation(reply, abstained, citations, prompt, info)


def make_generator(
    config: Mapping[str, Any],
    *,
    client: Any = None,
    corpus: Sequence[Chunk] | None = None,
    headings: Mapping[str, Collection[str]] | None = None,
) -> Generator:
    """The generator for a normalized config. ``client`` replaces the Ollama client; ``corpus``
    is every chunk of the material and ``headings`` the heading lines of each document (both
    used by the extractive generator)."""
    kind = config["kind"]
    if kind == "extractive":
        return ExtractiveGenerator(config, corpus, headings)
    if kind == "ollama":
        if client is None:
            client = OllamaClient(config["base_url"], timeout_s=config["timeout_s"])
        return OllamaGenerator(config, client)
    raise ConfigError(f"[generate]: kind {kind!r} has no generator")


def run(ctx: StageContext) -> None:
    """Answer every question of the ranking and write ``answers.jsonl``."""
    queries = read_query_results(ctx.inputs["ranking"].file(RESULTS_FILE))
    chunks = {c.chunk_id: c for c in read_chunks(ctx.inputs["chunks"].file(CHUNKS_FILE))}
    headings: Mapping[str, Collection[str]] = {}
    if "documents" in ctx.inputs:
        headings = heading_titles(read_documents(ctx.inputs["documents"].file(DOCUMENTS_FILE)))
    generator = make_generator(ctx.config, corpus=list(chunks.values()), headings=headings)

    answers: list[Answer] = []
    for q in queries:
        ids = [h.chunk_id for h in q.hits[: ctx.config["max_contexts"]]]
        missing = [i for i in ids if i not in chunks]
        if missing:
            raise DataError(
                f"generate: ranked chunk {missing[0]!r} is not among the chunks; "
                "the ranking and the chunks come from different runs"
            )
        started = perf_counter()
        result = generator.generate(q.query, [chunks[i] for i in ids])
        elapsed = (perf_counter() - started) * 1000
        answers.append(
            Answer(
                query_id=q.query_id,
                query=q.query,
                answer=result.answer,
                abstained=result.abstained,
                citations=result.citations,
                context_chunk_ids=tuple(ids),
                prompt=result.prompt,
                generator=result.info,
                timing_ms={"generate": elapsed},
            )
        )

    write_jsonl(ctx.out_dir / ANSWERS_FILE, (a.to_dict() for a in answers))
    n_citations = sum(len(a.citations) for a in answers)
    ctx.stats.update(
        kind=ctx.config["kind"],
        model=ctx.config.get("model"),
        n_queries=len(answers),
        n_abstained=sum(a.abstained for a in answers),
        avg_citations=n_citations / len(answers) if answers else 0.0,
    )
