"""A05 fixtures: real PostgreSQL, the real converter CLI, the real worker loop and the fake Drive
adapter (state in a per-test temporary directory)."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from django.db import connections

from apps.drive.handlers import register_handlers
from apps.drive.store import STORE
from apps.jobs import interfaces as jobs_interfaces
from apps.posts import registry
from apps.posts.interfaces import register_original_store
from tests.a03.helpers import Api, make_user
from tests.a05.helpers import connect_drive

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture(autouse=True)
def _db(transactional_db: None) -> Iterator[None]:
    yield
    connections.close_all()


@pytest.fixture(autouse=True)
def _drive_ports(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, settings: Any) -> None:
    """A fresh job registry and original-store slot per test, then the real A05 registration."""
    settings.AIBW_DATA_DIR = tmp_path
    settings.AIBW_EXTERNAL_MODE = "fake"
    monkeypatch.setattr(jobs_interfaces, "_HANDLERS", {})
    monkeypatch.setattr(registry, "_original_store", None)
    monkeypatch.setattr(registry, "_asset_sink", None)
    register_handlers()
    register_original_store(STORE)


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


@pytest.fixture
def connected(api: Api) -> Api:
    connect_drive(api)
    return api
