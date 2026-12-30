"""What other settings would do to the search (docs/planning/B02_RAG_LAB_2D.md 8).

Nothing here changes how a question of the workspace is answered. :class:`Bench` cuts, scores and
picks with any :class:`Recipe`, and :func:`tried` tells everything the screens of the lab draw:
what is done now next to what would be done. With the recipe :data:`START` it finds the same
pieces in the same order as ``answers.look``.

:class:`Exam` marks a recipe with 90 questions about the example texts of which the right sentence
is known: is it, whole, in one of the pieces that the AI is given?
"""

from __future__ import annotations

import threading
from bisect import bisect_left
from collections import Counter, OrderedDict
from collections.abc import Callable, Hashable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any, Literal, TypeVar

import numpy as np
from pydantic import BaseModel, ConfigDict, Field

from ..core.errors import DataError
from ..core.marks import Page, Places, Word, words_of
from ..core.models import Chunk, Document, EvalItem, Hit, load_eval_items
from ..core.protocols import Embedding, Generator
from ..core.sparse import CSRMatrix, SparseVector
from ..core.tokenize import Tokenizer
from ..pipeline import Session
from ..stages import chunk, embed, generate, index, parse, rerank, retrieve

EXAMPLES = Path(__file__).resolve().parents[2] / "examples"
EXAM_SETS = ("qa-easy", "qa-second", "qa-unseen", "qa")
MOST_TEXTS = 100  # of one person, the latest first: a setting is moved, and somebody waits
MOST_PIECES = 25_000  # that are made ready with settings of one's own: the container has 512 MB
_CANDIDATES = 50  # of each method, before they are mixed: that of the workspace
_LETTERS_PER_STEP = 50  # that two pieces share, when they are cut by letters
_DRAWN_TEXTS = 6
_DRAWN_PIECES = 20
_EXPLAINED = 5  # pieces of which the numbers are told, too
_NAMED_WORDS = 5
_SHEET_CHARS = 3000

T = TypeVar("T")


# -- the settings ----------------------------------------------------------------------------------


class _Part(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True, allow_inf_nan=False)


class Cut(_Part):
    where: Literal["sentence", "heading", "fixed"] = "sentence"
    longest: Annotated[int, Field(ge=100, le=1000)] = 400
    overlap: Annotated[int, Field(ge=0, le=3)] = 1


class Words(_Part):
    repeat: Annotated[float, Field(ge=0, le=3)] = 1.2
    length: Annotated[float, Field(ge=0, le=1)] = 0.75


class Meaning(_Part):
    share: Annotated[int, Field(ge=0, le=100)] = 0
    numbers: Annotated[int, Field(ge=4, le=64)] = 24


class Pick(_Part):
    candidates: Annotated[int, Field(ge=10, le=50)] = 20  # never fewer than ``pieces``
    variety: Annotated[int, Field(ge=0, le=90)] = 0
    pieces: Annotated[int, Field(ge=1, le=8)] = 5


class Tell(_Part):
    freedom: Annotated[float, Field(ge=0, le=1.5)] = 0.0
    reads: Literal[4096, 8192, 16384] = 8192


class Recipe(_Part):
    cut: Cut = Cut()
    words: Words = Words()
    meaning: Meaning = Meaning()
    pick: Pick = Pick()
    answer: Tell = Tell()

    @property
    def search(self) -> tuple[Cut, Words, Meaning, Pick]:
        """What decides which pieces are found."""
        return self.cut, self.words, self.meaning, self.pick

    @property
    def is_basic_search(self) -> bool:
        return self.search == START.search


START = Recipe()  # what "내 글에 물어보기" does


class TooManyPieces(Exception):
    """These texts, cut like this, do not fit into the memory of this service."""


# -- finding pieces with any of them ---------------------------------------------------------------


class _Last:
    """The last few results, so that going back to a setting costs nothing."""

    def __init__(self, most: int) -> None:
        self._most = most
        self._kept: OrderedDict[Hashable, Any] = OrderedDict()

    def get(self, key: Hashable, make: Callable[[], T]) -> T:
        if key not in self._kept:
            self._kept[key] = make()
            while len(self._kept) > self._most:
                self._kept.popitem(last=False)
        self._kept.move_to_end(key)
        found: T = self._kept[key]
        return found


class _Remembering(Tokenizer):
    """Splitting the texts takes longer than all the rest, and is the same for every weight."""

    def __init__(self, config: Mapping[str, Any]) -> None:
        super().__init__(config)
        self._known: dict[str, list[str]] = {}

    def learn(self, texts: Sequence[str]) -> None:
        once: dict[str, str] = {}
        for text in texts:
            self._known[text] = [once.setdefault(t, t) for t in super().tokenize(text)]

    def tokenize(self, text: str) -> list[str]:
        known = self._known.get(text)
        return super().tokenize(text) if known is None else known

    def forget(self) -> None:
        self._known = {}


@dataclass(frozen=True)
class _Pieces:
    all: list[Chunk]
    by_id: dict[str, Chunk]
    read: list[str]  # what is scored of each: its headings and its text
    row: dict[str, int]
    tokenizer: _Remembering
    by_text: dict[str, list[Chunk]]


@dataclass(frozen=True)
class _Leg:
    leg: retrieve.Leg
    embedding: Embedding


@dataclass(frozen=True)
class Found:
    """What one recipe does with one question. ``words`` and ``meaning``: the candidates of both
    methods with their own score and the one between 0 and 1, by piece."""

    pieces: _Pieces
    by_words: _Leg
    by_meaning: _Leg | None
    words: dict[str, tuple[float, float]]
    meaning: dict[str, tuple[float, float]]
    candidates: list[Hit]
    given: list[Hit]


class Bench:
    """Some texts, ready to be searched with any recipe. Not for several threads at once."""

    def __init__(self, documents: Sequence[Document]) -> None:
        self.documents = list(documents)
        self._cuts = _Last(2)
        self._by_words = _Last(3)
        self._by_meaning = _Last(3)
        self._quoting = _Last(1)

    def quoting(self) -> Generator:
        """Answers with a sentence as it is written, from pieces cut as they are now."""
        return self._quoting.get(
            None,
            lambda: generate.make_generator(
                generate.normalize_config({}),
                corpus=self.pieces(START.cut).all,
                headings=generate.heading_titles(self.documents),
            ),
        )

    def pieces(self, cut: Cut) -> _Pieces:
        def make() -> _Pieces:
            config = _cut_config(cut)
            found: list[Chunk] = []
            for document in self.documents:
                found += chunk.chunk_document(document, config)
                if len(found) > MOST_PIECES:
                    raise TooManyPieces
            read = [embed.embed_text(piece, True) for piece in found]
            tokenizer = _Remembering(embed.normalize_config({"kind": "bm25"})["tokenizer"])
            tokenizer.learn(read)
            by_text: dict[str, list[Chunk]] = {}
            for piece in found:
                by_text.setdefault(piece.doc_id, []).append(piece)
            by_id = {piece.chunk_id: piece for piece in found}
            row = {id: i for i, id in enumerate(by_id)}
            return _Pieces(found, by_id, read, row, tokenizer, by_text)

        return self._cuts.get(cut, make)

    def _leg(self, pieces: _Pieces, config: dict[str, Any]) -> _Leg:
        embedder = embed.build_embedder(embed.normalize_config(config))
        assert isinstance(embedder, embed.BM25Embedder | embed.LsaEmbedder)
        embedder.tokenizer = pieces.tokenizer
        vectors = embedder.fit(pieces.read)
        store: index.InvertedIndex | index.FlatIndex = (
            index.InvertedIndex.build(vectors, embedder.metric)
            if isinstance(vectors, CSRMatrix)
            else index.FlatIndex.build(vectors, embedder.metric)
        )
        ids = tuple(pieces.by_id)
        leg = retrieve.Leg(embedder.kind, embedder, store, ids)
        return _Leg(leg, Embedding(embedder, vectors, ids))

    def by_words(self, cut: Cut, words: Words) -> _Leg:
        config = {"kind": "bm25", "k1": words.repeat, "b": words.length}
        return self._by_words.get((cut, words), lambda: self._leg(self.pieces(cut), config))

    def by_meaning(self, cut: Cut, numbers: int) -> _Leg:
        config = {"kind": "lsa", "dim": numbers}
        return self._by_meaning.get((cut, numbers), lambda: self._leg(self.pieces(cut), config))

    def found(self, recipe: Recipe, question: str, *, both: bool = True) -> Found | None:
        """None when there is not a word in the texts. Without ``both`` the meaning is left out
        when it has no weight."""
        pieces = self.pieces(recipe.cut)
        share = recipe.meaning.share
        try:
            by_words = self.by_words(recipe.cut, recipe.words)
            by_meaning = (
                self.by_meaning(recipe.cut, recipe.meaning.numbers) if both or share else None
            )
        except DataError:
            return None
        legs, config = _search(recipe, by_words, by_meaning)
        candidates, _ = retrieve.search(question, legs, config)
        given = rerank.rerank(
            question, candidates, pieces.by_id, _pick_config(recipe.pick), by_words.embedding
        )
        return Found(
            pieces,
            by_words,
            by_meaning,
            _scores(question, by_words),
            _scores(question, by_meaning) if by_meaning else {},
            candidates,
            given,
        )

    def session(self, recipe: Recipe) -> Session | None:
        """The same search as :meth:`found`, for the writer of the answers."""
        pieces, meaning = self.pieces(recipe.cut), recipe.meaning
        try:
            by_words = self.by_words(recipe.cut, recipe.words)
            by_meaning = self.by_meaning(recipe.cut, meaning.numbers) if meaning.share else None
        except DataError:
            return None
        legs, config = _search(recipe, by_words, by_meaning)
        return Session(
            "workspace",
            pieces.all,
            legs,
            retrieve_cfg=config,
            rerank_cfg=_pick_config(recipe.pick),
            generator=generate.make_generator(
                generate.normalize_config({}),
                corpus=pieces.all,
                headings=generate.heading_titles(self.documents),
            ),
            embedding=by_words.embedding,
        )


def make_session(bench: Bench, recipe: Recipe) -> Session | None:
    """All that is needed to ask these texts for a long time, without the bench. None when there
    is not a word in them."""
    session = bench.session(recipe)
    bench.pieces(recipe.cut).tokenizer.forget()  # only questions come from now on
    return session


def _search(
    recipe: Recipe, by_words: _Leg, by_meaning: _Leg | None
) -> tuple[list[retrieve.Leg], dict[str, Any]]:
    share = recipe.meaning.share
    used = [(by_words, 100 - share)] + ([(by_meaning, share)] if by_meaning else [])
    return [one.leg for one, weight in used if weight > 0], {
        "top_k": recipe.pick.candidates,
        "candidate_k": _CANDIDATES,
        "fusion": "weighted",
        "rrf_k": 60,
        "weights": {one.leg.name: weight / 100 for one, weight in used if weight > 0},
    }


def _cut_config(cut: Cut) -> dict[str, Any]:
    raw: dict[str, Any] = {"strategy": cut.where, "max_chars": cut.longest}
    if cut.where == "fixed":
        raw["overlap_chars"] = min(cut.overlap * _LETTERS_PER_STEP, cut.longest // 2)
    else:
        raw["overlap_sentences"] = cut.overlap
    return chunk.normalize_config(raw)


def _pick_config(pick: Pick) -> dict[str, Any]:
    if pick.variety == 0:
        return rerank.normalize_config({"top_n": pick.pieces})
    return rerank.normalize_config(
        {"kind": "mmr", "top_n": pick.pieces, "lambda": (100 - pick.variety) / 100}
    )


def _scores(question: str, by: _Leg) -> dict[str, tuple[float, float]]:
    """The candidates of one method alone: their own scores, and these between 0 and 1."""
    config = {"top_k": _CANDIDATES, "candidate_k": _CANDIDATES, "fusion": "weighted", "rrf_k": 60}
    hits, _ = retrieve.search(question, [by.leg], config)
    if not hits:
        return {}
    scores = [hit.score for hit in hits]
    low, high = min(scores), max(scores)
    return {
        hit.chunk_id: (hit.score, 1.0 if high == low else (hit.score - low) / (high - low))
        for hit in hits
    }


# -- what the screens draw -------------------------------------------------------------------------


@dataclass(frozen=True)
class Text:
    """A text and what to call it. ``id``: that of the post, if it is one."""

    document: Document
    name: str
    id: str | None


def tried(
    bench: Bench,
    texts: Sequence[Text],
    question: str,
    recipe: Recipe,
    *,
    source: str,
    left_out: int = 0,
    meaning: bool = True,
) -> dict[str, Any]:
    """``LabTry`` of docs/planning/B02 8.2. ``texts`` are those of the bench, the latest first.
    Without ``meaning`` it is not computed as long as it has no weight: that takes longest."""
    question = question.strip()
    tokenizer = bench.pieces(START.cut).tokenizer
    words = words_of(question, tokenizer)
    now = bench.found(START, question, both=meaning)
    changed = None if recipe.search == START.search else bench.found(recipe, question, both=meaning)
    names = {text.document.doc_id: text.name for text in texts}
    drawn = _drawn(texts, now)
    place = {text.document.doc_id: i for i, text in enumerate(drawn)}

    def view(found: Found | None, used: Recipe) -> dict[str, Any]:
        return _view(found, bench.pieces(used.cut), used, question, words, names, drawn, place)

    return {
        "source": source,
        "question": question,
        "n_texts": len(texts),
        "left_out": left_out,
        "words": [{"text": word.text, "cut": list(word.tokens)} for word in words],
        "texts": [
            {"id": text.id, "name": text.name, "letters": _js_len(text.document.text)}
            for text in drawn
        ],
        "sheet": drawn[0].document.text[:_SHEET_CHARS] if drawn else "",
        "best": _best(now, question, bench.quoting, names),
        "now": view(now, START),
        "changed": None if recipe.search == START.search else view(changed, recipe),
    }


def first_question(text: Text) -> str:
    """What to ask when nothing was asked: what the text is about."""
    return text.name if text.document.title else " ".join(text.document.text.split())[:40]


def _js_len(text: str) -> int:
    return Places(text).at(len(text))


def _drawn(texts: Sequence[Text], now: Found | None) -> list[Text]:
    """The texts to draw: those of the best pieces as it is now, then the latest ones. So they
    stay the same while a setting is moved."""
    by_doc = {text.document.doc_id: text for text in texts}
    best = [now.pieces.by_id[hit.chunk_id].doc_id for hit in now.candidates] if now else []
    return [by_doc[id] for id in dict.fromkeys([*best, *by_doc])][:_DRAWN_TEXTS]


def _best(
    now: Found | None, question: str, quoting: Callable[[], Generator], names: Mapping[str, str]
) -> dict[str, str] | None:
    """The sentence that answers best, as it is written: no AI is asked."""
    if now is None or not now.given:
        return None
    said = quoting().generate(question, [now.pieces.by_id[hit.chunk_id] for hit in now.given])
    if said.abstained or not said.citations:
        return None
    shown = generate.shown_answer(
        {"text": said.answer, "abstained": False, "generator": dict(said.info)}
    )
    cited = {c.marker: c.chunk_id for c in said.citations}
    marker = shown["from"] if shown["from"] in cited else said.citations[0].marker
    return {"text": shown["text"], "name": names[now.pieces.by_id[cited[marker]].doc_id]}


def _view(
    found: Found | None,
    pieces: _Pieces,
    recipe: Recipe,
    question: str,
    words: Sequence[Word],
    names: Mapping[str, str],
    drawn: Sequence[Text],
    place: Mapping[str, int],
) -> dict[str, Any]:
    cuts = []
    for text in drawn:
        of_it = pieces.by_text.get(text.document.doc_id, [])
        at = Places(text.document.text).at
        cuts.append({"n_pieces": len(of_it), "pieces": [[at(p.start), at(p.end)] for p in of_it]})
    view: dict[str, Any] = {
        "recipe": recipe.model_dump(),
        "n_pieces": len(pieces.all),
        "n_found": 0,
        "letters": 0,
        "mean_tokens": 0.0,
        "cuts": cuts,
        "ranked": [],
        "same": [],
        "pool": [],
        "question_numbers": [],
        "axes": [],
    }
    if found is None:
        return view

    embedder = found.by_words.leg.embedder
    assert isinstance(embedder, embed.BM25Embedder)
    pool = [
        id for id in pieces.by_id if id in found.words or id in found.meaning
    ]  # in the order of the texts, which decides between equal scores
    given = {hit.chunk_id: rank for rank, hit in enumerate(found.given, start=1)}
    shown = found.candidates[:_DRAWN_PIECES]
    shown += [hit for hit in found.candidates[_DRAWN_PIECES:] if hit.chunk_id in given]
    mixed = _between_0_and_1(found.candidates)
    share = recipe.meaning.share / 100
    owner = {token: w for w in reversed(range(len(words))) for token in words[w].tokens}
    parts = [_terms(found.by_words, pieces, words, pieces.row[hit.chunk_id]) for hit in shown]
    of_question, axes = _numbers(found, question, [pieces.by_id[hit.chunk_id] for hit in shown])

    def described(at: int, hit: Hit) -> dict[str, Any]:
        id, piece = hit.chunk_id, pieces.by_id[hit.chunk_id]
        page = Page(piece)
        own_words = found.words.get(id)
        own_meaning = found.meaning.get(id)
        terms = parts[at]
        scores = [0.0] * len(words)
        for term in terms:
            scores[term["word"]] += term["score"]
        return {
            "id": id,
            "text": place.get(piece.doc_id),
            "name": names[piece.doc_id],
            "number": piece.index + 1,
            "body": page.text,
            "head": page.in_piece(0) - 1 if page.above else 0,
            "marks": page.marks(owner, pieces.tokenizer),
            "words_raw": _short(sum(scores)),
            "meaning_raw": _short(own_meaning[0] if own_meaning else 0.0),
            "words": _short(own_words[1] if own_words else 0.0),
            "meaning": _short(own_meaning[1] if own_meaning else 0.0),
            "mixed": _short(
                (1 - share) * (own_words[1] if own_words else 0.0)
                + share * (own_meaning[1] if own_meaning else 0.0)
            ),
            "fit": _short(mixed[id]),
            "rank": hit.rank,
            "given": given.get(id),
            "parts": [_short(score) for score in scores],
            "tokens": len(pieces.tokenizer.tokenize(pieces.read[pieces.row[id]])),
            "terms": [{**term, "score": _short(term["score"])} for term in terms]
            if at < _EXPLAINED
            else [],
            "numbers": _place(found.by_meaning, pieces.row[id]) if at < _EXPLAINED else [],
        }

    same = rerank.similarities(shown, found.by_words.embedding) if shown else np.zeros((0, 0))
    return {
        **view,
        "n_found": _n_found(question, found, recipe),
        "letters": sum(_js_len(pieces.by_id[hit.chunk_id].text) for hit in found.given),
        "mean_tokens": _short(embedder.avg_len),
        "ranked": [described(at, hit) for at, hit in enumerate(shown)],
        "same": [[round(float(x), 4) for x in row] for row in same],
        "pool": [
            {
                "id": id,
                "name": names[pieces.by_id[id].doc_id],
                "number": pieces.by_id[id].index + 1,
                "start": " ".join(pieces.by_id[id].text.split())[:40],
                "words": _short(found.words[id][1]) if id in found.words else None,
                "meaning": _short(found.meaning[id][1]) if id in found.meaning else None,
            }
            for id in pool
        ],
        "question_numbers": of_question,
        "axes": axes,
    }


def _short(number: float) -> float:
    return round(float(number), 6)


def _between_0_and_1(hits: Sequence[Hit]) -> dict[str, float]:
    if not hits:
        return {}
    scores = [hit.score for hit in hits]
    low, high = min(scores), max(scores)
    return {hit.chunk_id: 1.0 if high == low else (hit.score - low) / (high - low) for hit in hits}


def _n_found(question: str, found: Found, recipe: Recipe) -> int:
    """How many pieces have something in common with the question, by the methods in use."""
    has = np.zeros(len(found.pieces.all), dtype=bool)
    if recipe.meaning.share < 100:
        embedder, store = found.by_words.leg.embedder, found.by_words.leg.index
        assert isinstance(store, index.InvertedIndex)
        vector = embedder.embed_query(question)
        assert isinstance(vector, SparseVector)
        has |= store.postings.dot_sparse(vector) != 0
    if recipe.meaning.share > 0 and found.by_meaning is not None:
        asked = found.by_meaning.leg.embedder.embed_query(question)
        assert not isinstance(asked, SparseVector)
        vectors = found.by_meaning.embedding.vectors
        assert not isinstance(vectors, CSRMatrix)
        has |= np.asarray(vectors @ asked) != 0
    return int(has.sum())


def _terms(
    by_words: _Leg, pieces: _Pieces, words: Sequence[Word], row: int
) -> list[dict[str, Any]]:
    """What every token of the question adds to the score of this piece. A BM25 score is the sum
    of them, so it splits exactly by word."""
    embedder, vectors = by_words.leg.embedder, by_words.embedding.vectors
    store = by_words.leg.index
    assert isinstance(embedder, embed.BM25Embedder) and isinstance(store, index.InvertedIndex)
    assert isinstance(vectors, CSRMatrix)
    own = vectors.row(row)
    weights = dict(zip(own.indices.tolist(), own.values.tolist(), strict=True))
    times = Counter(pieces.tokenizer.tokenize(pieces.read[row]))
    out = []
    for w, word in enumerate(words):
        for token, asked in Counter(word.tokens).items():
            column = bisect_left(embedder.terms, token)  # they are in this order
            if token in times and column in weights:
                in_pieces = len(store.postings.column(column)[0])
                out.append(
                    {
                        "token": token,
                        "word": w,
                        "asked": asked,
                        "times": times[token],
                        "in_pieces": in_pieces,
                        "rarity": _short(embedder.idf[column]),
                        "score": asked * float(weights[column]),
                    }
                )
    return out


def _place(by_meaning: _Leg | None, row: int) -> list[float]:
    if by_meaning is None:
        return []
    vectors = by_meaning.embedding.vectors
    assert not isinstance(vectors, CSRMatrix)
    return [_short(x) for x in vectors[row]]


def _numbers(
    found: Found, question: str, pieces: Sequence[Chunk]
) -> tuple[list[float], list[dict[str, Any]]]:
    """The question written as numbers, and the words that three of them stand for most: those of
    the largest numbers. Only beginnings of words in ``pieces`` are named, so that they can be
    read."""
    if found.by_meaning is None:
        return [], []
    embedder = found.by_meaning.leg.embedder
    assert isinstance(embedder, embed.LsaEmbedder)
    vector = embedder.embed_query(question)
    if not np.any(vector):
        return [_short(x) for x in vector], []
    names = [t for t in _beginnings(pieces, embedder.tokenizer) if t in set(embedder.terms)]
    columns = [bisect_left(embedder.terms, name) for name in names]
    axes = []
    for number in np.argsort(-np.abs(vector), kind="stable")[:3].tolist():
        strength = embedder.components[columns, number] * np.sign(vector[number])
        order = np.argsort(-strength, kind="stable")[:_NAMED_WORDS].tolist()
        named = [names[i] for i in order if strength[i] > 0]
        axes.append({"number": number, "words": named})
    return [_short(x) for x in vector], axes


def _beginnings(pieces: Sequence[Chunk], tokenizer: Tokenizer) -> list[str]:
    """The first two letters of every word in them, or the whole word of another script."""
    found: dict[str, None] = {}
    for piece in pieces:
        spans = tokenizer.spans(piece.text)
        starts = {s for t, s, _ in spans if len(t) == 1}
        for token, start, end in spans:
            before = piece.text[start - 1 : start]
            alone = not before or not before.isalnum()
            if len(token) >= 2 and alone and (start in starts or end - start > 2):
                found.setdefault(token)
    return list(found)


# -- the exam --------------------------------------------------------------------------------------


@dataclass(frozen=True)
class _Marked:
    """``places``: which of the given pieces holds the right sentence, by question."""

    places: tuple[int | None, ...]
    letters: float

    def score(self) -> dict[str, Any]:
        return {
            "right": sum(place is not None for place in self.places),
            "first": sum(place == 1 for place in self.places),
            "letters": round(self.letters),
        }


class Exam:
    """90 questions about the example texts. For several threads, one after the other."""

    def __init__(self, examples: Path = EXAMPLES) -> None:
        self._examples = examples
        self._lock = threading.Lock()
        self._marked = _Last(64)
        self._made: tuple[Bench, list[EvalItem], dict[str, str]] | None = None

    def _things(self) -> tuple[Bench, list[EvalItem], dict[str, str]]:
        if self._made is None:
            documents = list(example_documents(self._examples))
            items = [
                item
                for name in EXAM_SETS
                for item in load_eval_items(self._examples / "eval" / f"{name}.jsonl")
                if item.answerable
            ]
            titles = {document.source_path: document.title for document in documents}
            self._made = Bench(documents), items, titles
        return self._made

    def mark(self, recipes: Sequence[Recipe]) -> dict[str, Any]:
        """``LabExam`` of docs/planning/B02 8.2."""
        with self._lock:
            bench, items, titles = self._things()
            base = self._mark(START)
            marked = [self._mark(recipe) for recipe in recipes]
        pairs = zip(items, base.places, marked[0].places, strict=True)
        return {
            "n_questions": len(items),
            "n_texts": len(bench.documents),
            "base": base.score(),
            "scores": [one.score() for one in marked],
            "moved": [
                {
                    "question": item.query,
                    "name": titles[item.evidence[0].source_path],
                    "sentence": item.evidence[0].quote,
                    "was": was,
                    "is": now,
                }
                for item, was, now in pairs
                if (was is None) != (now is None)
            ],
        }

    def _mark(self, recipe: Recipe) -> _Marked:
        def make() -> _Marked:
            bench, items, _ = self._things()
            places, letters = [], 0
            for item in items:
                found = bench.found(recipe, item.query, both=False)
                given = [found.pieces.by_id[hit.chunk_id] for hit in found.given] if found else []
                letters += sum(len(piece.text) for piece in given)
                places.append(_place_of(item, given))
            return _Marked(tuple(places), letters / len(items))

        return self._marked.get(recipe.search, make)


def _place_of(item: EvalItem, given: Sequence[Chunk]) -> int | None:
    for place, piece in enumerate(given, start=1):
        for wanted in item.evidence:
            if piece.source_path == wanted.source_path and _bare(wanted.quote) in _bare(piece.text):
                return place
    return None


def _bare(text: str) -> str:
    return "".join(text.split())


def example_documents(examples: Path = EXAMPLES) -> Iterator[Document]:
    """The example texts of the lab: easy ones, and those about how a RAG works."""
    for path in sorted([*(examples / "easy").glob("*.txt"), *(examples / "corpus").glob("*.md")]):
        raw = path.read_text(encoding="utf-8")
        if path.suffix == ".md":
            text, sections, title = parse.parse_markdown(raw, parse.normalize_config({}))
        else:
            text, sections, title = parse.parse_text(raw)
        yield Document(path.name, path.name, "text", title or path.stem, text, sections, "")
