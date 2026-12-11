"""A10 fixtures. DB access is enabled for every test in this package."""

from collections.abc import Iterator

import pytest

from apps.accounts.oauth.fake_provider import FakeAdapter


@pytest.fixture(autouse=True)
def _enable_db(db: None) -> Iterator[None]:
    FakeAdapter.revoked.clear()
    yield
