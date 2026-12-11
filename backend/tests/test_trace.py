import re

import pytest
from django.test import Client

pytestmark = [pytest.mark.django_db]


def test_valid_incoming_trace_id_is_echoed(client: Client) -> None:
    response = client.get("/api/v1/health", headers={"X-Trace-Id": "abc-123_XYZ"})
    assert response["X-Trace-Id"] == "abc-123_XYZ"


@pytest.mark.parametrize("bad", ["has space here", "short", "x" * 100, "bad!chars#here"])
def test_invalid_incoming_trace_id_is_replaced(client: Client, bad: str) -> None:
    response = client.get("/api/v1/health", headers={"X-Trace-Id": bad})
    assert re.fullmatch(r"[0-9a-f]{32}", response["X-Trace-Id"])


def test_missing_trace_id_generated(client: Client) -> None:
    assert re.fullmatch(r"[0-9a-f]{32}", client.get("/api/v1/health")["X-Trace-Id"])
