"""Minimal client for a local Ollama server (https://ollama.com), standard library only.

Optional: the lab runs fully without it. It exists so a neural embedding model or a language
model can be swapped in behind the ``Embedder`` / ``Generator`` interfaces.

Endpoints used:
- ``POST /api/embed``  {"model", "input": [text, ...]}            -> {"embeddings": [[...], ...]}
- ``POST /api/chat``   {"model", "messages", "stream": false, "options"} -> {"message": {"content"}}
- ``POST /api/chat``   with "stream": true -> one JSON object per line, each with a few letters
- ``GET  /api/tags``   the models that are installed, ``GET /api/ps`` those in memory
"""

from __future__ import annotations

import http.client
import json
import socket
import urllib.error
import urllib.request
from collections.abc import Iterator, Mapping, Sequence
from time import monotonic
from typing import Any
from urllib.parse import urlsplit

from ..core.errors import ConfigError, DataError

DEFAULT_BASE_URL = "http://127.0.0.1:11434"
_CONNECT_S = 3.0
# Never through a proxy that the environment names: the server is on this computer.
_DIRECT = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class NotRunning(DataError):
    """Nothing answers at the address of the server."""


class NoModel(DataError):
    """The server does not have the model."""


class TooSlow(DataError):
    """The reply was not finished in the time it was given."""


class Stopped(Exception):
    """The reply was given up with :meth:`Reply.stop`."""


class Reply:
    """What a model writes, a few letters at a time. One thread reads it (once); any other may
    ``stop`` it: the reading ends at once with :class:`Stopped`, and the server, which finds
    nobody listening, stops the model."""

    def __init__(self, base_url: str, payload: Mapping[str, Any], limit_s: float) -> None:
        parts = urlsplit(base_url)
        kind = (
            http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
        )
        self._connection = kind(parts.netloc, timeout=min(_CONNECT_S, limit_s))
        self._path = parts.path.rstrip("/") + "/api/chat"
        self._payload = payload
        self._ends = monotonic() + limit_s
        self._socket: socket.socket | None = None
        self._stopped = False
        self.cut_short = False  # known at the end: the model had more to say than it may

    def stop(self) -> None:
        self._stopped = True
        if self._socket is not None:
            try:
                self._socket.shutdown(socket.SHUT_RDWR)  # wakes the thread that waits for letters
            except OSError:
                pass  # it is closed already

    def __iter__(self) -> Iterator[str]:
        try:
            self._connection.connect()
        except OSError as exc:
            raise NotRunning(f"cannot reach ollama ({exc}); is the server running?") from exc
        self._socket = self._connection.sock
        try:
            yield from self._read()
        except (OSError, http.client.HTTPException, ValueError) as exc:
            if self._stopped:
                raise Stopped from exc
            if isinstance(exc, TimeoutError):
                raise TooSlow("ollama did not finish in time") from exc
            raise DataError(f"ollama broke off its reply ({type(exc).__name__})") from exc
        finally:
            self._connection.close()
            self._socket.close()

    def _read(self) -> Iterator[str]:
        self._wait()
        self._connection.request(
            "POST",
            self._path,
            json.dumps(self._payload, ensure_ascii=False).encode("utf-8"),
            {"Content-Type": "application/json"},
        )
        response = self._connection.getresponse()  # comes when the model is loaded
        if response.status != 200:
            detail = response.read(300).decode("utf-8", errors="replace")
            kind = NoModel if response.status == 404 else DataError
            raise kind(f"ollama /api/chat failed with HTTP {response.status}: {detail}")
        while True:
            self._wait()
            line = response.readline()
            if self._stopped:
                raise Stopped
            if not line:
                raise DataError("ollama ended its reply without saying that it was done")
            part = json.loads(line)
            if not isinstance(part, dict) or isinstance(part.get("error"), str):
                raise DataError("ollama reported a problem while writing")
            letters = (part.get("message") or {}).get("content")
            if letters:
                yield str(letters)
            if part.get("done"):
                self.cut_short = part.get("done_reason") == "length"
                return

    def _wait(self) -> None:
        """Let the next step take no longer than what is left of the time."""
        if self._stopped:
            raise Stopped
        left = self._ends - monotonic()
        if left <= 0:
            raise TimeoutError
        assert self._socket is not None
        self._socket.settimeout(left)


class OllamaClient:
    def __init__(self, base_url: str = DEFAULT_BASE_URL, *, timeout_s: float = 120.0) -> None:
        parts = urlsplit(base_url)
        if parts.scheme not in ("http", "https") or not parts.netloc:
            raise ConfigError(f"ollama base_url must be an http(s) URL, got {base_url!r}")
        self.base_url = base_url.rstrip("/")
        self.timeout_s = timeout_s

    def embed(self, model: str, inputs: Sequence[str]) -> list[list[float]]:
        """One embedding per input text, in order."""
        if not inputs:
            return []
        body = self._post("/api/embed", {"model": model, "input": list(inputs)})
        embeddings = body.get("embeddings")
        if (
            not isinstance(embeddings, list)
            or len(embeddings) != len(inputs)
            or not all(isinstance(e, list) and e for e in embeddings)
        ):
            raise DataError(
                f"ollama /api/embed returned an unexpected body for model {model!r} "
                f"({len(inputs)} inputs)"
            )
        dims = {len(e) for e in embeddings}
        if len(dims) != 1:
            raise DataError("ollama /api/embed returned embeddings of different lengths")
        return [[float(x) for x in e] for e in embeddings]

    def chat(
        self,
        model: str,
        messages: Sequence[Mapping[str, str]],
        *,
        options: Mapping[str, Any] | None = None,
    ) -> str:
        """The assistant's reply text for a non-streaming chat request."""
        payload: dict[str, Any] = {"model": model, "messages": list(messages), "stream": False}
        if options:
            payload["options"] = dict(options)
        body = self._post("/api/chat", payload)
        message = body.get("message")
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, str):
            raise DataError(f"ollama /api/chat returned no message content for model {model!r}")
        return content

    def write(
        self,
        model: str,
        messages: Sequence[Mapping[str, str]],
        *,
        options: Mapping[str, Any] | None = None,
        keep_alive: str = "5m",
        limit_s: float | None = None,
    ) -> Reply:
        """The reply of the model while it is being written, all of it within ``limit_s``.
        Without messages the model is only loaded. Models that can think aloud first are asked
        not to."""
        payload = {
            "model": model,
            "messages": list(messages),
            "stream": True,
            "think": False,
            "keep_alive": keep_alive,
            "options": dict(options or {}),
        }
        return Reply(self.base_url, payload, self.timeout_s if limit_s is None else limit_s)

    def installed(self, within_s: float | None = None) -> list[str]:
        """The names of the models on this computer, such as ``gemma3:4b``."""
        return self._names("/api/tags", within_s)

    def loaded(self, within_s: float | None = None) -> list[str]:
        """The names of the models in memory now."""
        return self._names("/api/ps", within_s)

    def _names(self, path: str, within_s: float | None) -> list[str]:
        request = urllib.request.Request(self.base_url + path)  # noqa: S310
        models = self._send(request, path, within_s).get("models")
        if not isinstance(models, list):
            raise DataError(f"ollama {path} returned an unexpected body")
        return [str(m["name"]) for m in models if isinstance(m, dict) and "name" in m]

    def _post(self, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        request = urllib.request.Request(  # noqa: S310 - scheme checked in __init__
            self.base_url + path,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        return self._send(request, path)

    def _send(
        self, request: urllib.request.Request, path: str, within_s: float | None = None
    ) -> dict[str, Any]:
        limit = self.timeout_s if within_s is None else within_s
        try:
            with _DIRECT.open(request, timeout=limit) as response:
                raw = response.read()
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:300]
            raise DataError(f"ollama {path} failed with HTTP {exc.code}: {detail}") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise NotRunning(
                f"cannot reach ollama at {self.base_url} ({exc}); is the server running?"
            ) from exc
        try:
            body = json.loads(raw)
        except ValueError as exc:
            raise DataError(f"ollama {path} returned a body that is not JSON") from exc
        if not isinstance(body, dict):
            raise DataError(f"ollama {path} returned a body that is not a JSON object")
        if isinstance(body.get("error"), str):
            raise DataError(f"ollama {path} error: {body['error']}")
        return body
