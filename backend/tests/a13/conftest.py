"""A13 fixtures: real PostgreSQL, posts written through the real API, a fake RAG service."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest

from apps.ask import client
from tests.a03.conftest import (  # noqa: F401
    _enable_db,
    _isolated_ports,
    api,
    other_api,
    other_user,
    user,
)
from tests.a13.fake_rag import FakeRag


@pytest.fixture(autouse=True)
def rag(settings: Any) -> Iterator[FakeRag]:
    fake = FakeRag()
    settings.AIBW_RAG_URL = fake.url
    client.pause.end()
    yield fake
    client.pause.end()
    fake.close()
