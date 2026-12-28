"""The HTTP API that the backend of the workspace calls, and nobody else.

    GET  /health
    POST /v1/{owner}/ready        {"posts": [[id, version], ...]}   get ready for a question
    POST /v1/{owner}/ask          {"posts", "question", "before"?, "instead_of"?}
    GET  /v1/{owner}/answers/{id}                                   the answer as far as it is
    POST /v1/{owner}/scene        {"posts", "question"?}            how the pieces are found, in 3D
    POST /v1/{owner}/posts        {"posts": [{"id", "version", "title", "blocks"}, ...]}
    GET  /v1/scenes/learning  /v1/scenes/settings                   the two scenes of the lab

A request with the list of the posts is answered with ``{"missing": [id, ...]}`` as long as the
library has not been sent all of them; the backend then sends these and asks again. There is no
login here: the service listens inside of the Compose network only, and refuses a ``Host`` it
does not know, so that no web page can reach it on a developer's computer either.

Posts, questions and answers are held in memory only, for people who asked lately.
"""

from __future__ import annotations

import logging
import tempfile
import threading
from collections import OrderedDict
from collections.abc import Callable, Coroutine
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
from ..sim.learn import learning_view
from ..sim.search import search_view
from ..stages.generate import shown_answer
from ..studio import compare_settings
from .answers import LONGEST_QUESTION, Answer, Writer
from .library import Library, Post, read_folder

EXAMPLES = Path(__file__).resolve().parents[2] / "examples" / "easy"
_HOSTS = ["rag", "127.0.0.1", "localhost"]
_FORGET_S = 30 * 60.0  # posts after this long without a question, an answer after this long
_MOST_PEOPLE = 8
_MOST_ANSWERS = 30  # of one person
_FIRST_QUESTION = "도서관은 몇 시에 닫아?"  # about the example texts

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


class AskBody(ReadyBody):
    question: Question
    before: list[Said] = Field(default=[], max_length=5)
    instead_of: Id | None = None  # an answer that nobody waits for any more


class SceneBody(ReadyBody):
    question: Question | None = None


class PostBody(_Body):
    id: Id
    version: str = Field(max_length=100)
    title: str
    blocks: list[tuple[Annotated[int, Field(ge=0, le=6)], str]]


class PostsBody(_Body):
    posts: list[PostBody]


class _Shelf:
    """What is held for one person."""

    def __init__(self) -> None:
        self.lock = threading.Lock()  # of the library, held while many posts are made ready
        self.library = Library()
        self.used = monotonic()
        self._answers: OrderedDict[str, Answer] = OrderedDict()
        self._answers_lock = threading.Lock()  # so that an answer can be read in the meantime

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
            except Exception as exc:
                _log.warning("%s: %s", self.path_format, type(exc).__name__)
                return _error(500, "PROBLEM", type(exc).__name__)

        return handler


def _error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status)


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
    settings: dict[str, Any] = {}
    making_settings = threading.Lock()

    @router.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "version": __version__}

    @router.post("/v1/{owner}/posts")
    def put_posts(owner: Owner, body: PostsBody) -> dict[str, Any]:
        shelf = shelves.of(owner)
        with shelf.lock:
            for post in body.posts:
                shelf.library.put(Post(post.id, post.version, post.title, tuple(post.blocks)))
        return {}

    @router.post("/v1/{owner}/ready")
    def ready(owner: Owner, body: ReadyBody) -> dict[str, Any]:
        shelf = shelves.of(owner)
        with shelf.lock:
            missing = shelf.library.look_over(body.posts)
            if missing:
                return {"missing": missing}
            session = shelf.library.session
        posts = len(body.posts)
        ai = writer.wake() if session is not None else "ASLEEP"
        return {"missing": [], "ready": {"posts": posts, "ai": ai, "model": writer.first_model}}

    @router.post("/v1/{owner}/ask")
    def ask(owner: Owner, body: AskBody) -> dict[str, Any]:
        shelf = shelves.of(owner)
        with shelf.lock:
            missing = shelf.library.look_over(body.posts)
            if missing:
                return {"missing": missing}
            library = shelf.library
            session, titles, headings = library.session, library.titles, library.headings
        left = shelf.answer(body.instead_of)
        if left is not None:
            writer.give_up(left)
        before = [(said.question, said.answer) for said in body.before]
        typed = [said.typed or said.question for said in body.before]
        answer = writer.ask(session, titles, body.question, owner, headings, before, typed)
        shelf.keep(answer)
        return {"missing": [], "answer": answer.view()}

    @router.get("/v1/{owner}/answers/{answer_id}")
    def answer(owner: Owner, answer_id: str) -> Any:
        found = shelves.of(owner).answer(answer_id)
        if found is None or found.given_up:
            return _error(404, "GONE", "")
        return {"answer": found.view()}

    @router.post("/v1/{owner}/scene")
    def scene(owner: Owner, body: SceneBody) -> dict[str, Any]:
        """The first scene with the person's own posts; as long as there are none, with the
        example texts and a question that fits them."""
        shelf = shelves.of(owner)
        with shelf.lock:
            missing = shelf.library.look_over(body.posts)
            if missing:
                return {"missing": missing}
            session, titles, source = shelf.library.session, shelf.library.titles, "mine"
        question = body.question
        if session is None:
            (session, titles), source = read_folder(examples), "example"
            question = question or _FIRST_QUESTION
        if session is None:
            raise FileNotFoundError(examples)
        trace = (
            {"query": "", "retrieved": [], "answer": None}
            if question is None
            else session.ask(question)
        )
        found = trace["answer"]
        shown = (
            {"text": "", "abstained": True, "from": None, "missing_words": []}
            if found is None
            else shown_answer(found)
        )
        about = {"source": source, "chosen": "mine", "method": "keyword", "answer": shown}
        return {"missing": [], "scene": {**about, **search_view(session, trace, titles)}}

    @router.get("/v1/scenes/learning")
    def learning() -> dict[str, Any]:
        return learning_view()

    @router.get("/v1/scenes/settings")
    def compared() -> dict[str, Any]:
        """The lab itself compares, in a folder that is gone afterwards; once, because the
        example texts do not change."""
        with making_settings:
            if not settings:
                with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
                    settings.update(compare_settings(Path(folder), examples))
            return settings

    app.include_router(router)
    return app
