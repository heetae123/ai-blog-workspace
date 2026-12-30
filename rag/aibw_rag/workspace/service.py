"""The HTTP API that the backend of the workspace calls, and nobody else.

    GET  /health
    POST /v1/wake                 {}                                the AI alone, without any post
    POST /v1/{owner}/ready        {"posts": [[id, version], ...], "recipe"?}
    POST /v1/{owner}/ask          {"posts", "question", "recipe"?, "before"?, "instead_of"?}
    POST /v1/{owner}/chat         {"question", "before"?, "instead_of"?}   without any post
    GET  /v1/{owner}/answers/{id}                                   the answer as far as it is
    POST /v1/{owner}/posts        {"posts": [{"id", "version", "title", "blocks"}, ...]}
    POST /v1/{owner}/lab/try      {"posts", "question"?, "recipe"}  what other settings would find
    POST /v1/{owner}/lab/answer   {"posts", "question", "recipe"}   an answer to compare settings
    GET  /v1/{owner}/lab/answers/{id}
    POST /v1/lab/exam             {"recipes": [...]}                marks for some settings

A request with the list of the posts is answered with ``{"missing": [id, ...]}`` as long as the
library has not been sent all of them; the backend then sends these and asks again. It is
``{"missing": [], "too_many": true}`` when these settings cut the posts into more pieces than fit
into the memory of the container (``lab.MOST_PIECES``). There is no login here: the service
listens inside of the Compose network only, and refuses a ``Host`` it does not know, so that no
web page can reach it on a developer's computer either.

Posts, questions and answers are held in memory only, for people who asked lately.
"""

from __future__ import annotations

import logging
import threading
from collections import OrderedDict
from collections.abc import Callable, Coroutine, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from time import monotonic
from typing import Annotated, Any

from fastapi import APIRouter, FastAPI, Request, Response
from fastapi import Path as PathParam
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from starlette.exceptions import HTTPException
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .. import __version__
from ..pipeline import Session
from ..stages import generate
from .answers import LONGEST_QUESTION, Answer, Writer
from .lab import (
    MOST_PIECES,
    MOST_TEXTS,
    START,
    Bench,
    Exam,
    Recipe,
    Text,
    TooManyPieces,
    first_question,
    make_session,
    tried,
)
from .library import Library, Listing, Post, read_texts

EXAMPLES = Path(__file__).resolve().parents[2] / "examples" / "easy"
_HOSTS = ["rag", "127.0.0.1", "localhost"]
_FORGET_S = 30 * 60.0  # posts after this long without a question, an answer after this long
_MOST_PEOPLE = 8
_MOST_ANSWERS = 30  # of one person
_MOST_SESSIONS = 2  # of one person, besides the basic one: to go back and forth between two
_FIRST_TRY = "콩이 목욕은 얼마나 자주 시켜?"  # about the example texts

_log = logging.getLogger(__name__)

Id = Annotated[str, StringConstraints(pattern=r"^[0-9A-Za-z-]{1,64}$")]
Owner = Annotated[str, PathParam(pattern=r"^[0-9A-Za-z-]{1,64}$")]
Question = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=LONGEST_QUESTION)
]


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ReadyBody(_Body):
    posts: list[tuple[Id, Annotated[str, Field(max_length=100)]]]


class Said(_Body):
    """A question of the same talk and its answer: empty when the posts had none, null when it has
    not been written yet or was lost."""

    question: Question  # as it was understood
    typed: Question | None = None  # as it was written, if that is something else
    answer: str | None = Field(max_length=4000)


class WakeBody(ReadyBody):
    recipe: Recipe = START


class ChatBody(_Body):
    question: Question
    before: list[Said] = Field(default=[], max_length=5)
    instead_of: Id | None = None  # an answer that nobody waits for any more


class AskBody(ChatBody, WakeBody):
    pass


class TrialBody(ReadyBody):
    question: Question
    recipe: Recipe


class TryBody(ReadyBody):
    question: Question | None = None
    recipe: Recipe
    meaning: bool = False  # also when it has no weight


class ExamBody(_Body):
    recipes: Annotated[list[Recipe], Field(min_length=1, max_length=12)]


class PostBody(_Body):
    id: Id
    version: str = Field(max_length=100)
    title: str
    blocks: list[tuple[Annotated[int, Field(ge=0, le=6)], str]]


class PostsBody(_Body):
    posts: list[PostBody]


@dataclass(frozen=True)
class _Latest:
    """The latest posts of one person, and how many older ones are left out."""

    listed: Listing
    texts: list[Text]
    left_out: int


class _Shelf:
    """What is held for one person."""

    def __init__(self) -> None:
        self.lock = threading.Lock()  # of the library, held while many posts are made ready
        self.library = Library()
        self.used = monotonic()
        self.lab_lock = threading.Lock()  # of the bench, so that a question need not wait for it
        self._bench: tuple[Listing, Bench] | None = None
        self._sessions: OrderedDict[object, Session | None] = OrderedDict()
        self._sessions_of: Listing = ()
        self._answers: OrderedDict[str, Answer] = OrderedDict()
        self._answers_lock = threading.Lock()  # so that an answer can be read in the meantime

    def look_over(self, listing: Listing) -> list[str]:
        """The ids of the posts that have to be sent first. Whatever was made of the posts is
        forgotten with the first change: a post that is gone would still be in it. Under the
        ``lock``."""
        missing = self.library.look_over(listing)
        listed = self.library.listed
        if self._sessions_of != listed:
            self._sessions.clear()
            self._sessions_of = listed
        bench = self._bench
        if bench is not None and bench[0] != listed:
            self._bench = None
        return missing

    def session(self, recipe: Recipe) -> Session | None:
        """The posts as they are now, to be asked with these settings. Under the ``lock``."""
        if recipe.is_basic_search:
            return self.library.session
        if recipe.search not in self._sessions:
            bench = Bench(self.library.documents)
            n = len(bench.pieces(recipe.cut).all)
            while self._sessions and (
                len(self._sessions) >= _MOST_SESSIONS or n + self._n_held > MOST_PIECES
            ):
                self._sessions.popitem(last=False)
            self._sessions[recipe.search] = make_session(bench, recipe)
        self._sessions.move_to_end(recipe.search)
        return self._sessions[recipe.search]

    @property
    def _n_held(self) -> int:
        return sum(len(one.chunks) for one in self._sessions.values() if one is not None)

    def latest(self) -> _Latest | None:
        """What the lab tries its settings with. None when there is not a word in any post. Under
        the ``lock``, and only when no post is missing."""
        if self.library.session is None:
            return None
        documents, names = self.library.documents, self.library.titles
        texts = [Text(d, names[d.doc_id], d.doc_id) for d in documents[:MOST_TEXTS]]
        return _Latest(self.library.listed, texts, len(documents) - len(texts))

    def bench(self, latest: _Latest) -> Bench:
        """These posts, ready to be cut and searched in any way. Under the ``lab_lock``."""
        kept = self._bench
        if kept is None or kept[0] != latest.listed:
            kept = latest.listed, Bench([text.document for text in latest.texts])
            self._bench = kept
        return kept[1]

    def keep(self, answer: Answer) -> None:
        with self._answers_lock:
            self._answers[answer.id] = answer
            while len(self._answers) > _MOST_ANSWERS:
                self._answers.popitem(last=False)

    def answer(self, id: str | None) -> Answer | None:
        with self._answers_lock:
            return self._answers.get(id or "")

    def forget_answers(self, older_than: float) -> None:
        """Also when somebody goes on asking: the text of a post that is gone is in them."""
        with self._answers_lock:
            for id in [i for i, one in self._answers.items() if one.began < older_than]:
                del self._answers[id]


class Shelves:
    def __init__(self, forget_s: float = _FORGET_S) -> None:
        self._forget_s = forget_s
        self._lock = threading.Lock()
        self._shelves: OrderedDict[str, _Shelf] = OrderedDict()

    def of(self, owner: str) -> _Shelf:
        with self._lock:
            shelf = self._shelves.setdefault(owner, _Shelf())
            self._shelves.move_to_end(owner)
            shelf.used = monotonic()
            while len(self._shelves) > _MOST_PEOPLE:
                self._shelves.popitem(last=False)
            return shelf

    def tidy(self) -> None:
        """Forget everybody who has not asked for a while, and every old answer."""
        with self._lock:
            old = monotonic() - self._forget_s
            for owner in [o for o, shelf in self._shelves.items() if shelf.used < old]:
                del self._shelves[owner]
            for shelf in self._shelves.values():
                shelf.forget_answers(old)


class _Route(APIRoute):
    """Errors without a word of what was sent: neither to the caller nor to the log."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        original = super().get_route_handler()

        async def handler(request: Request) -> Response:
            try:
                return await original(request)
            except RequestValidationError as exc:
                places = {".".join(map(str, error["loc"][:2])) for error in exc.errors()}
                return _error(422, "INVALID_REQUEST", ", ".join(sorted(places)))
            except HTTPException as exc:
                return _error(exc.status_code, "BAD_REQUEST", "")
            except TooManyPieces:
                return JSONResponse({"missing": [], "too_many": True})
            except Exception as exc:
                _log.warning("%s: %s", self.path_format, type(exc).__name__)
                return _error(500, "PROBLEM", type(exc).__name__)

        return handler


def _error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status)


def _trial(answer: Answer) -> dict[str, Any]:
    """``LabAnswer``: what is shown of an answer that is only there to be compared."""
    view = answer.view()
    sources = view["sources"]
    best = next((source for source in sources if source["cited"]), sources[0] if sources else None)
    told = ("id", "question", "state", "result", "text", "trouble", "seconds")
    return {
        **{name: view[name] for name in told},
        "source": answer.source,
        "left_out": answer.left_out,
        "read": len(sources),
        "best": best and {"name": best["title"], "text": best["text"]},
    }


def create_app(writer: Writer, shelves: Shelves, examples: Path = EXAMPLES) -> FastAPI:
    app = FastAPI(
        title="AI Blog Workspace RAG",
        version=__version__,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=_HOSTS)
    router = APIRouter(route_class=_Route)
    exam = Exam()
    practice: list[tuple[Bench, list[Text]]] = []
    practicing = threading.Lock()

    @router.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "version": __version__}

    @router.post("/v1/wake")
    def wake() -> dict[str, str]:
        """For a question that will be answered without the posts."""
        return {"ai": writer.wake(), "model": writer.first_model}

    @router.post("/v1/{owner}/posts")
    def put_posts(owner: Owner, body: PostsBody) -> dict[str, Any]:
        shelf = shelves.of(owner)
        with shelf.lock:
            for post in body.posts:
                shelf.library.put(Post(post.id, post.version, post.title, tuple(post.blocks)))
        return {}

    @router.post("/v1/{owner}/ready")
    def ready(owner: Owner, body: WakeBody) -> dict[str, Any]:
        shelf = shelves.of(owner)
        with shelf.lock:
            missing = shelf.look_over(body.posts)
            if missing:
                return {"missing": missing}
            session = shelf.session(body.recipe)
        posts = len(body.posts)
        ai = writer.wake(body.recipe.answer.reads) if session is not None else "ASLEEP"
        return {"missing": [], "ready": {"posts": posts, "ai": ai, "model": writer.first_model}}

    @router.post("/v1/{owner}/ask")
    def ask(owner: Owner, body: AskBody) -> dict[str, Any]:
        shelf = shelves.of(owner)
        with shelf.lock:
            missing = shelf.look_over(body.posts)
            if missing:
                return {"missing": missing}
            library, session = shelf.library, shelf.session(body.recipe)
            titles, headings = library.titles, library.headings
        leave(shelf, body.instead_of)
        before = [(said.question, said.answer) for said in body.before]
        typed = [said.typed or said.question for said in body.before]
        answer = writer.ask(
            session, titles, body.question, owner, headings, before, typed, body.recipe
        )
        shelf.keep(answer)
        return {"missing": [], "answer": answer.view()}

    def leave(shelf: _Shelf, id: str | None) -> None:
        left = shelf.answer(id)
        if left is not None:
            writer.give_up(left)

    @router.post("/v1/{owner}/chat")
    def chat(owner: Owner, body: ChatBody) -> dict[str, Any]:
        """There is no place in the request for a post, and none of those held is looked at."""
        shelf = shelves.of(owner)
        leave(shelf, body.instead_of)
        before = [(said.question, said.answer) for said in body.before]
        answer = writer.ask_without_posts(body.question, owner, before)
        shelf.keep(answer)
        return {"answer": answer.view()}

    @router.get("/v1/{owner}/answers/{answer_id}")
    def answer(owner: Owner, answer_id: str) -> Any:
        found = shelves.of(owner).answer(answer_id)
        if found is None or found.given_up or found.is_trial:
            return _error(404, "GONE", "")
        return {"answer": found.view()}

    @contextmanager
    def tried_with(shelf: _Shelf, latest: _Latest | None) -> Iterator[tuple[Bench, list[Text]]]:
        """The latest posts of the person, or the example texts as long as there are none. A
        question that is asked meanwhile does not wait."""
        if latest is not None:
            with shelf.lab_lock:
                yield shelf.bench(latest), latest.texts
            return
        with practicing:
            if not practice:
                texts = read_texts(examples)
                practice.append((Bench(texts), [Text(d, d.title, None) for d in texts]))
            yield practice[0]

    @router.post("/v1/{owner}/lab/try")
    def lab_try(owner: Owner, body: TryBody) -> dict[str, Any]:
        shelf = shelves.of(owner)
        with shelf.lock:
            missing = shelf.look_over(body.posts)
            if missing:
                return {"missing": missing}
            latest = shelf.latest()
        with tried_with(shelf, latest) as (bench, texts):
            question = body.question or (first_question(texts[0]) if latest else _FIRST_TRY)
            view = tried(
                bench,
                texts,
                question,
                body.recipe,
                source="mine" if latest else "example",
                left_out=latest.left_out if latest else 0,
                meaning=body.meaning,
            )
        return {"missing": [], "try": view}

    @router.post("/v1/{owner}/lab/answer")
    def lab_answer(owner: Owner, body: TrialBody) -> dict[str, Any]:
        """What the AI says with these settings, to be compared. It reads the same texts that
        ``lab/try`` shows."""
        shelf = shelves.of(owner)
        with shelf.lock:
            missing = shelf.look_over(body.posts)
            if missing:
                return {"missing": missing}
            latest = shelf.latest()
        with tried_with(shelf, latest) as (bench, texts):
            session = bench.session(body.recipe)
        answer = writer.ask(
            session,
            {text.document.doc_id: text.name for text in texts},
            body.question,
            owner,
            generate.heading_titles([text.document for text in texts]),
            recipe=body.recipe,
            is_trial=True,
        )
        if latest is None:
            answer.source = "example"
        else:
            answer.left_out = latest.left_out
        shelf.keep(answer)
        return {"missing": [], "answer": _trial(answer)}

    @router.get("/v1/{owner}/lab/answers/{answer_id}")
    def lab_answer_again(owner: Owner, answer_id: str) -> Any:
        found = shelves.of(owner).answer(answer_id)
        if found is None or found.given_up or not found.is_trial:
            return _error(404, "GONE", "")
        return {"answer": _trial(found)}

    @router.post("/v1/lab/exam")
    def lab_exam(body: ExamBody) -> dict[str, Any]:
        return {"exam": exam.mark(body.recipes)}

    app.include_router(router)
    return app
