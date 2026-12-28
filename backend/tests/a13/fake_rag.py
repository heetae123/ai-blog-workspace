"""A small HTTP server that speaks like the RAG service (rag/aibw_rag/workspace/service.py): it
keeps the posts it is sent, names the ones it does not have, and "answers" with a post that has a
word of the question. That the real one speaks like this is checked by rag/tests and the E2E."""

from __future__ import annotations

import json
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any


class FakeRag:
    def __init__(self) -> None:
        self.shelves: dict[str, dict[str, dict[str, Any]]] = {}  # owner -> post id -> post
        self.answers: dict[tuple[str, str], dict[str, Any]] = {}
        self.unfinished: dict[str, dict[str, Any]] = {}  # what they are going to be
        self.requests: list[tuple[str, str, dict[str, Any]]] = []
        self.reply: tuple[int, bytes] | None = None  # say this to everything
        self.sleep = 0.0  # before every answer, but for /health
        self.hangs = False  # takes calls and says nothing
        self.writes = False  # answers are not finished before finish()
        self.meant: str | None = None  # what a question in a talk is understood as
        self.probes = 0  # how often /health was asked; these are not among the requests
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                self._answer("GET", {})

            def do_POST(self) -> None:  # noqa: N802
                raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                self._answer("POST", json.loads(raw))

            def _answer(self, method: str, body: dict[str, Any]) -> None:
                if fake.hangs:
                    time.sleep(3)
                    return
                if self.path == "/health":
                    fake.probes += 1
                    status, payload = _json(200, {"status": "ok"})
                else:
                    fake.requests.append((method, self.path, body))
                    time.sleep(fake.sleep)
                    status, payload = fake.reply or fake.handle(method, self.path, body)
                self.send_response(status)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *args: Any) -> None:
                pass

        class Server(ThreadingHTTPServer):
            daemon_threads = True

            def handle_error(self, *args: Any) -> None:  # somebody did not wait
                pass

        self._server = Server(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self._server.server_address[1]}"
        threading.Thread(target=self._server.serve_forever, args=(0.02,), daemon=True).start()

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()

    def paths(self) -> list[str]:
        """The last part of every address that was called."""
        return [path.rsplit("/", 1)[1] for _, path, _ in self.requests]

    def handle(self, method: str, path: str, body: dict[str, Any]) -> tuple[int, bytes]:
        _, _, owner, *rest = path.split("/")
        if owner == "scenes":
            return _json(200, {"scene": rest[0]})
        shelf = self.shelves.setdefault(owner, {})
        if rest[0] == "answers":
            view = self.answers.get((owner, rest[1]))
            if view is None:
                return _json(404, {"error": {"code": "GONE", "message": ""}})
            return _json(200, {"answer": view})
        if rest[0] == "posts":
            shelf.update({post["id"]: post for post in body["posts"]})
            return _json(200, {})
        listing = dict(body["posts"])
        for gone in [id for id in shelf if id not in listing]:
            del shelf[gone]
        missing = [id for id, v in body["posts"] if id not in shelf or shelf[id]["version"] != v]
        if missing:
            return _json(200, {"missing": missing})
        if rest[0] == "ready":
            ai = {"posts": len(listing), "ai": "READY", "model": "some-model"}
            return _json(200, {"missing": [], "ready": ai})
        if rest[0] == "scene":
            return _json(200, {"missing": [], "scene": _scene(body.get("question"))})
        view = self._view(body["question"], [shelf[id] for id in listing])
        if body.get("before"):
            view["understood_as"] = self.meant
        self.answers.pop((owner, body.get("instead_of", "")), None)
        self.answers[owner, view["id"]] = view
        if self.writes:
            self.unfinished[view["id"]] = dict(view)
            view.update(state="READING", result=None, text="", seconds=None)
        return _json(200, {"missing": [], "answer": view})

    def finish(self) -> None:
        for view in self.answers.values():
            view.update(self.unfinished.pop(view["id"], {}))

    @staticmethod
    def _view(question: str, posts: list[dict[str, Any]]) -> dict[str, Any]:
        words = question.rstrip("?").split()
        found = [
            (post, text)
            for post in posts
            for _, text in [(0, post["title"]), *post["blocks"]]
            if any(word in text for word in words)
        ][:5]
        return {
            "id": str(uuid.uuid4()),
            "question": question,
            "understood_as": None,
            "state": "DONE",
            "result": "ANSWERED" if found else "NOT_IN_POSTS",
            "text": f"{found[0][1]}[1]" if found else "",
            "trouble": None,
            "missing_words": [] if found else words,
            "unsupported_numbers": [],
            "other_words": False,
            "model": "some-model",
            "seconds": 0.1,
            "sources": [
                {
                    "n": n,
                    "cited": n == 1,
                    "post_id": post["id"],
                    "title": post["title"] or "제목 없는 글",
                    "section": "",
                    "text": text,
                    "headings": [],
                }
                for n, (post, text) in enumerate(found, 1)
            ],
        }


def _scene(question: str | None) -> dict[str, Any]:
    nothing: dict[str, Any] = {key: 0 for key in ("n_texts", "n_pieces", "n_matched", "n_entries")}
    lists: dict[str, Any] = {key: [] for key in ("texts", "pieces", "words", "cards")}
    answer = {"text": "", "abstained": True, "from": None, "missing_words": []}
    about = {"source": "mine", "chosen": "mine", "method": "keyword", "query": question or ""}
    return {**about, "answer": answer, **nothing, **lists, "quote": None}


def _json(status: int, body: dict[str, Any]) -> tuple[int, bytes]:
    return status, json.dumps(body).encode()
