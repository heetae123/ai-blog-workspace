import io
import json
import logging

import pytest
from django.test import Client

from shared.logging import JsonFormatter
from shared.trace import trace_id


def _format(**extra: object) -> dict[str, object]:
    record = logging.LogRecord("x.y", logging.INFO, __file__, 1, "hello %s", ("w",), None)
    for key, value in extra.items():
        setattr(record, key, value)
    return json.loads(JsonFormatter().format(record))


def test_required_keys_and_timezone() -> None:
    data = _format(job_id="j1")
    assert {"timestamp", "level", "module", "trace_id", "message"} <= data.keys()
    assert str(data["timestamp"]).endswith("+09:00")
    assert data["message"] == "hello w" and data["module"] == "x.y"
    assert data["trace_id"] is None and data["job_id"] == "j1"


def test_module_id_and_trace_id() -> None:
    token = trace_id.set("tid-12345678")
    try:
        data = _format(module_id="A05")
    finally:
        trace_id.reset(token)
    assert data["module"] == "A05" and data["trace_id"] == "tid-12345678"


def test_secret_extras_redacted() -> None:
    data = _format(password="p", Authorization="Bearer x", session_key="s", my_cookie="c")
    for key in ("password", "Authorization", "session_key", "my_cookie"):
        assert data[key] == "[REDACTED]"
    assert "Bearer" not in json.dumps(data)


def test_exception_fields() -> None:
    try:
        raise ValueError("boom")
    except ValueError:
        import sys

        record = logging.LogRecord("a", logging.ERROR, __file__, 1, "m", (), sys.exc_info())
    data = json.loads(JsonFormatter().format(record))
    assert data["exc_type"] == "ValueError" and "Traceback" in data["exc"]


@pytest.mark.django_db
def test_request_log_line(client: Client) -> None:
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.setFormatter(JsonFormatter())
    logger = logging.getLogger("shared.request")
    logger.addHandler(handler)
    try:
        client.get("/api/v1/health?secret=1", headers={"X-Trace-Id": "trace-abcdef12"})
    finally:
        logger.removeHandler(handler)
    line = json.loads(stream.getvalue().strip().splitlines()[-1])
    assert line["action"] == "http_request" and line["status"] == 200
    assert line["path"] == "/api/v1/health" and line["method"] == "GET"
    assert isinstance(line["duration_ms"], float) and line["trace_id"] == "trace-abcdef12"


def test_trace_id_falls_back_to_request_attribute() -> None:
    """django.request logs outside the middleware scope; the request still carries the id."""
    import json
    import logging

    from shared.logging import JsonFormatter

    class _Req:
        trace_id = "fallback-trace-01"

    record = logging.LogRecord("django.request", logging.ERROR, __file__, 1, "x", None, None)
    record.request = _Req()
    assert json.loads(JsonFormatter().format(record))["trace_id"] == "fallback-trace-01"


def test_message_and_exception_text_redacted() -> None:
    import sys

    raw = "login password=hunter2 token: abc123 Authorization: Bearer eyJxyz api_key=K9"
    record = logging.LogRecord("a", logging.ERROR, __file__, 1, raw, (), None)
    data = json.loads(JsonFormatter().format(record))
    for leaked in ("hunter2", "abc123", "eyJxyz", "K9"):
        assert leaked not in data["message"]
    assert "password=[REDACTED]" in data["message"]
    try:
        raise ValueError("connect failed password=hunter2 Bearer eyJxyz")
    except ValueError:
        record = logging.LogRecord("a", logging.ERROR, __file__, 1, "m", (), sys.exc_info())
    exc = json.loads(JsonFormatter().format(record))["exc"]
    assert "hunter2" not in exc and "eyJxyz" not in exc
    assert "password=[REDACTED]" in exc and "Bearer [REDACTED]" in exc


def test_redact_text_misses_closed_a_logging_r01() -> None:
    """A10/§20.3 regression: token-scheme headers, JSON secrets, bare tokens and cookies."""
    from shared.logging import redact_text

    cases = [
        "Authorization: token ghp_abcdefghijklmnop1234",
        'payload {"access_token": "gho_secretvalue12345", "ok": 1}',
        "{'refresh_token': 'r-secret-value'}",
        "clone failed github_pat_11ABCDEFG0abcdefghij_klmno for repo",
        "bare ghs_abcdefghijkl1234 here",
        "Set-Cookie: sessionid=abc123def; Path=/; HttpOnly",
        "Cookie: sessionid=abc123def; csrftoken=zzz999",
    ]
    secrets = [
        "ghp_abcdefghijklmnop1234",
        "gho_secretvalue12345",
        "r-secret-value",
        "github_pat_11ABCDEFG0abcdefghij_klmno",
        "ghs_abcdefghijkl1234",
        "abc123def",
        "zzz999",
    ]
    for text, secret in zip(cases, secrets, strict=True):
        out = redact_text(text)
        assert secret not in out, (text, out)
        assert "[REDACTED]" in out
    assert redact_text("plain message about posts") == "plain message about posts"
