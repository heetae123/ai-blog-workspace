"""A07 fixtures: real PostgreSQL, the real converter CLI, the real worker loop, the fake Drive and
the fake GitHub adapters (state in a per-test temporary directory). A03, A05, A06 and A07 are
wired together exactly as their ``ready()`` hooks do it."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from django.db import connections

from apps.assets.handlers import register_handlers as register_asset_handlers
from apps.assets.usage import SINK
from apps.drive.handlers import register_handlers as register_drive_handlers
from apps.drive.store import STORE
from apps.jobs import interfaces as jobs_interfaces
from apps.posts import registry
from apps.posts.interfaces import register_asset_usage_sink, register_original_store
from apps.publish.handlers import register_handlers as register_publish_handlers
from tests.a03.helpers import Api, make_user
from tests.a07.helpers import connect_github, seed_default_repo

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture(autouse=True)
def _db(transactional_db: None) -> Iterator[None]:
    yield
    connections.close_all()


@pytest.fixture(autouse=True)
def _ports(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, settings: Any) -> None:
    """Fresh registries per test, then the real registrations of A05, A06 and A07."""
    settings.AIBW_DATA_DIR = tmp_path
    settings.AIBW_EXTERNAL_MODE = "fake"
    monkeypatch.setattr(jobs_interfaces, "_HANDLERS", {})
    monkeypatch.setattr(registry, "_original_store", None)
    monkeypatch.setattr(registry, "_asset_sink", None)
    register_drive_handlers()
    register_asset_handlers()
    register_publish_handlers()
    register_original_store(STORE)
    register_asset_usage_sink(SINK)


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
def gh(api: Api, user: Any) -> Api:
    """The user with GitHub connected and the default fake repository ``tester/blog`` seeded."""
    connect_github(api)
    seed_default_repo(user.pk)
    return api
