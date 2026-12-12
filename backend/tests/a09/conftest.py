from __future__ import annotations

import logging
from collections.abc import Iterator
from typing import Any

import pytest
from django.contrib.auth import get_user_model
from django.db import connections
from django.test import Client

from apps.jobs import clock, interfaces, retry
from tests.a09.support import FakeClock


@pytest.fixture(autouse=True)
def isolated_registry(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Other apps may register real handlers; each test starts from an empty registry."""
    monkeypatch.setattr(interfaces, "_HANDLERS", {})
    yield


@pytest.fixture
def fake_clock() -> Iterator[FakeClock]:
    fake = FakeClock()
    clock.set_clock(fake)
    yield fake
    clock.set_clock(None)


@pytest.fixture
def no_jitter(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(retry, "jitter_source", lambda: 0.0)


@pytest.fixture(autouse=True)
def close_threads_connections() -> Iterator[None]:
    yield
    connections.close_all()


@pytest.fixture
def user() -> Any:
    return get_user_model().objects.create_user(email="owner@example.com", password="pw-for-test-1")


@pytest.fixture
def other() -> Any:
    return get_user_model().objects.create_user(email="other@example.com", password="pw-for-test-2")


@pytest.fixture
def admin() -> Any:
    return get_user_model().objects.create_superuser(
        email="admin@example.com", password="pw-for-test-3"
    )


@pytest.fixture
def api(user: Any) -> Client:
    client = Client()
    client.force_login(user)
    return client


@pytest.fixture
def log_capture() -> Iterator[list[dict[str, Any]]]:
    """JSON log lines (same formatter as production) emitted under the ``apps`` logger."""
    import json

    from shared.logging import JsonFormatter

    lines: list[dict[str, Any]] = []
    formatter = JsonFormatter()

    class _Handler(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            # Formatting here runs in the emitting thread, so the trace id contextvar is correct.
            lines.append(json.loads(formatter.format(record)))

    handler = _Handler(level=logging.INFO)
    logger = logging.getLogger("apps")
    logger.addHandler(handler)
    yield lines
    logger.removeHandler(handler)
