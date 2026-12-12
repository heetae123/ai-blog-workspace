"""A03 fixtures: real PostgreSQL, the real converter CLI, a CSRF-enforcing client per user."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
from django.db import connections

from apps.jobs import interfaces as jobs_interfaces
from apps.posts import registry
from tests.a03.helpers import Api, make_user


@pytest.fixture(autouse=True)
def _enable_db(db: None) -> Iterator[None]:
    yield
    connections.close_all()


@pytest.fixture(autouse=True)
def _isolated_ports(monkeypatch: pytest.MonkeyPatch) -> None:
    """Other apps may register real handlers/stores; each test starts with none."""
    monkeypatch.setattr(jobs_interfaces, "_HANDLERS", {})
    monkeypatch.setattr(registry, "_original_store", None)
    monkeypatch.setattr(registry, "_asset_sink", None)


@pytest.fixture
def user() -> Any:
    return make_user("owner@example.com")


@pytest.fixture
def other_user() -> Any:
    return make_user("other@example.com")


@pytest.fixture
def api(user: Any) -> Api:
    client = Api()
    client.login(user.email)
    return client


@pytest.fixture
def other_api(other_user: Any) -> Api:
    client = Api()
    client.login(other_user.email)
    return client
