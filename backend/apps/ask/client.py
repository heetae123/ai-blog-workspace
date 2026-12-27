"""HTTP client of the RAG service (rag/aibw_rag/workspace/service.py), inside of Compose only.

Neither what is sent nor what comes back is ever logged or put into an error."""

from __future__ import annotations

import http.client
import json
import logging
import threading
from concurrent.futures import ThreadPoolExecutor
from time import monotonic
from typing import Any
from urllib.parse import urlsplit

from django.conf import settings

from apps.ask import errors

logger = logging.getLogger("apps.ask")

# There are two workers. While both of them wait for this service nothing can be saved, so nobody
# waits longer than it takes to see that it does not react.
CONNECT_SECONDS = 2.0
# For everything one request needs of it: below the 30 seconds after which gunicorn ends a worker.
ANSWER_SECONDS = 24.0
# For a look at how far an answer is. The browser comes again anyway.
LOOK_SECONDS = 4.0
# After it did not react, how long nobody else has to wait to learn the same.
PAUSE_SECONDS = 5.0
_MAX_BYTES = 8 * 1024 * 1024


class _Pause:
    """Shared by the threads of one process."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._until = 0.0

    def begin(self) -> None:
        with self._lock:
            self._until = monotonic() + PAUSE_SECONDS

    def end(self) -> None:
        with self._lock:
            self._until = 0.0

    @property
    def is_on(self) -> bool:
        with self._lock:
            return monotonic() < self._until


pause = _Pause()
_connecting = ThreadPoolExecutor(max_workers=4, thread_name_prefix="ask-connect")


def begin() -> float:
    """Before anything that may take long. A service that takes calls and does not react (it is
    out of memory, say) is found out here. Returns the time by which everything has to be done."""
    call("GET", "/health", until=monotonic() + CONNECT_SECONDS, at_once=True)
    return monotonic() + ANSWER_SECONDS


def call(
    method: str,
    path: str,
    body: dict[str, Any] | None = None,
    *,
    until: float,
    at_once: bool = False,
) -> dict[str, Any] | None:
    """The answer of the service; None for a 404. A13_UNAVAILABLE for everything else. When it is
    late with something that it answers ``at_once``, it does not react any more. With thousands of
    posts to read it may be late, and goes on with them: then it is worth asking again."""
    address = urlsplit(settings.AIBW_RAG_URL)
    if not address.hostname or pause.is_on:
        raise errors.unavailable()
    if monotonic() >= until:
        raise _trouble("no time left")
    connection = http.client.HTTPConnection(
        address.hostname, address.port or 80, timeout=CONNECT_SECONDS
    )
    try:
        try:
            # The timeout of a connection leaves out the looking up of the name. For a service that
            # is stopped, Docker asks the world outside: a worker would do nothing for 4 seconds.
            _connecting.submit(connection.connect).result(CONNECT_SECONDS)
        except OSError as exc:
            pause.begin()
            raise _trouble(type(exc).__name__) from exc
        if connection.sock is not None:
            connection.sock.settimeout(max(until - monotonic(), 0.01))
        payload = None if body is None else json.dumps(body).encode()
        connection.request(method, path, payload, {"Content-Type": "application/json"})
        response = connection.getresponse()
        raw = response.read(_MAX_BYTES)
        if response.status == 404:
            return None
        if response.status != 200:
            raise _trouble(f"HTTP {response.status}")
        answer = json.loads(raw)
    except (OSError, http.client.HTTPException, ValueError) as exc:
        if at_once and isinstance(exc, TimeoutError):
            pause.begin()
        raise _trouble(type(exc).__name__) from exc
    finally:
        connection.close()
    if not isinstance(answer, dict):
        raise _trouble("not an object")
    return answer


def _trouble(what: str) -> Exception:
    logger.warning(
        "rag service: %s",
        what,
        extra={"action": "ask.unavailable", "error_code": "A13_UNAVAILABLE"},
    )
    return errors.unavailable()
