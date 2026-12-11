import json

import pytest
from django.db import OperationalError
from django.test import Client

from tests.helpers import validator

pytestmark = pytest.mark.django_db


def test_health_ok(client: Client) -> None:
    response = client.get("/api/v1/health")
    body = json.loads(response.content)
    assert response.status_code == 200
    validator("ServiceHealth.json").validate(body)
    assert body["status"] == "OK" and body["db"] == "OK"
    assert body["environment"] == "TEST"


def test_health_db_failure(client: Client, monkeypatch: pytest.MonkeyPatch) -> None:
    # The view catches DB errors inside check_db; simulate the failure at the cursor level.
    from django.db.backends.base.base import BaseDatabaseWrapper

    def fail_cursor(self: BaseDatabaseWrapper) -> None:
        raise OperationalError("password=hunter2 host=internal")

    monkeypatch.setattr(BaseDatabaseWrapper, "cursor", fail_cursor)
    response = client.get("/api/v1/health")
    body = json.loads(response.content)
    assert response.status_code == 503
    validator("ServiceHealth.json").validate(body)
    assert body["status"] == "DEGRADED" and body["db"] == "FAILED"
    assert "hunter2" not in response.content.decode()
