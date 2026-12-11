"""A11 fixtures: real PostgreSQL, real worker, DB log handler with its own connection."""

from __future__ import annotations

import gc
from collections.abc import Iterator
from typing import Any

import pytest
from django.contrib.auth import get_user_model
from django.db import connections
from django.test import Client

from apps.adminops import clock as a11_clock
from apps.adminops import health, logsink, maintenance
from apps.jobs import clock, interfaces, retry
from tests.a09.support import FakeClock

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture(autouse=True)
def _enable_db(transactional_db: None) -> Iterator[None]:
    yield


@pytest.fixture(autouse=True)
def isolated_state(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Fresh handler registry and health caches; log handlers of a test never leak."""
    monkeypatch.setattr(interfaces, "_HANDLERS", {})
    monkeypatch.setattr(health, "_data_dir_cache", None)
    monkeypatch.setattr(health, "_cpu_sample", None)
    maintenance.reset_watchdog()
    yield
    for handler in list(logsink._handlers):
        handler.close()
    gc.collect()
    a11_clock.set_clock(None)
    clock.set_clock(None)
    connections.close_all()


@pytest.fixture
def no_jitter(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(retry, "jitter_source", lambda: 0.0)


@pytest.fixture
def fake_clock() -> Iterator[FakeClock]:
    """One movable clock for A09 and A11."""
    fake = FakeClock()
    clock.set_clock(fake)
    a11_clock.set_clock(fake)
    yield fake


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
def admin2() -> Any:
    return get_user_model().objects.create_superuser(
        email="admin2@example.com", password="pw-for-test-4"
    )


def client_for(account: Any | None) -> Client:
    client = Client()
    if account is not None:
        client.force_login(account)
    return client


@pytest.fixture
def anon() -> Client:
    return client_for(None)


@pytest.fixture
def user_api(user: Any) -> Client:
    return client_for(user)


@pytest.fixture
def admin_api(admin: Any) -> Client:
    return client_for(admin)


@pytest.fixture
def sink() -> Iterator[logsink.DbLogHandler]:
    """A synchronous DB log handler attached to the ``apps.a11test`` logger."""
    import logging

    handler = logsink.DbLogHandler(mode="sync")
    logger = logging.getLogger("apps.a11test")
    logger.addHandler(handler)
    logger.setLevel(logging.DEBUG)
    logger.propagate = False
    yield handler
    logger.removeHandler(handler)
    handler.close()
