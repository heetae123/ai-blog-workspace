"""A11-R02: DB log handler, GET /admin/logs filters/paging/audit, retention, no secrets."""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from django.db import transaction
from django.test import Client

from apps.adminops import logsink, maintenance, records
from apps.adminops.models import EventLog
from tests.helpers import assert_error_body, assert_matches

pytestmark = pytest.mark.django_db(transaction=True)
URL = "/api/v1/admin/logs"
log = logging.getLogger("apps.a11test")


def _get(client: Client, query: str = "") -> dict[str, Any]:
    return assert_matches(client.get(f"{URL}?{query}"), "LogPage.json")


def _rows(**filters: Any) -> list[EventLog]:
    return list(EventLog.objects.filter(**filters).order_by("id"))


# --- handler: what is stored ------------------------------------------------------------------


def test_a11_r02_handler_storage_conditions(sink: logsink.DbLogHandler) -> None:
    log.debug("debug line", extra={"action": "dbg"})
    log.info("plain info")
    log.info("with action", extra={"action": "thing_done"})
    log.info("ok request", extra={"action": "http_request", "status": 200, "path": "/x"})
    log.info("bad request", extra={"action": "http_request", "status": 404, "path": "/y"})
    log.warning("a warning")
    log.error("an error", extra={"error_code": "A05_X"})
    assert [r.message for r in _rows()] == [
        "with action",
        "bad request",
        "a warning",
        "an error",
    ]
    assert _rows(action="http_request")[0].status == 404


def test_a11_r02_record_fields_trace_and_no_query_string(sink: logsink.DbLogHandler) -> None:
    from shared.trace import trace_id

    job = uuid.uuid4()
    token = trace_id.set("trace-abc-12345")
    try:
        log.warning(
            "slow",
            extra={
                "action": "slow_call",
                "job_id": str(job),
                "post_id": "not-a-uuid",
                "error_code": "A05_SLOW",
                "duration_ms": 12.7,
                "retry_count": 2,
                "method": "GET",
                "path": "/api/v1/posts?token=SECRETQUERY",
                "status": 502,
            },
        )
    finally:
        trace_id.reset(token)
    row = _rows()[0]
    assert (row.trace_id, row.job_id, row.post_id) == ("trace-abc-12345", job, None)
    assert (row.error_code, row.duration_ms, row.retry_count, row.status) == (
        "A05_SLOW",
        12,
        2,
        502,
    )
    assert row.module == "apps.a11test"
    assert row.process in {"backend", "command"}
    assert row.details == {"method": "GET", "path": "/api/v1/posts"}
    assert row.timestamp.tzinfo is not None


def test_a11_r02_secrets_are_redacted_everywhere(
    sink: logsink.DbLogHandler, admin_api: Client
) -> None:
    try:
        raise RuntimeError("db password=hunter2 failed")
    except RuntimeError:
        log.exception(
            "login failed password=hunter2 Authorization: Bearer abc.def.ghi",
            extra={"action": "oops", "token": "tok-123", "cookie": "sessionid=zzz"},
        )
    row = _rows()[0]
    dump = f"{row.message} {row.details} {row.action}"
    assert "hunter2" not in dump and "abc.def.ghi" not in dump and "tok-123" not in dump
    assert "[REDACTED]" in row.message
    assert row.details is not None and row.details["exc_type"] == "RuntimeError"
    body = _get(admin_api)
    assert "hunter2" not in str(body) and "tok-123" not in str(body)


def test_a11_r02_length_limits(sink: logsink.DbLogHandler) -> None:
    try:
        raise ValueError("x" * 20000)
    except ValueError:
        log.exception("y" * 5000, extra={"action": "a" * 300})
    row = _rows()[0]
    assert len(row.message) == 2000
    assert len(row.action) == 100
    assert row.details is not None and len(row.details["exc"]) <= 4096
    assert len(str(row.details)) <= 8 * 1024
    big = records.limit_details({f"k{i}": "v" * 400 for i in range(100)})
    assert big is not None and len(str(big).encode()) <= 8 * 1024 + 512


def test_a11_r02_log_survives_a_rolled_back_transaction(sink: logsink.DbLogHandler) -> None:
    class Boom(Exception):
        pass

    with pytest.raises(Boom), transaction.atomic():
        log.error("request failed", extra={"action": "http_request", "status": 500})
        raise Boom
    assert [r.message for r in _rows()] == ["request failed"]


def test_a11_r02_thread_mode_flushes_batches() -> None:
    handler = logsink.DbLogHandler(mode="thread")
    logger = logging.getLogger("apps.a11thread")
    logger.addHandler(handler)
    try:
        for i in range(5):
            logger.warning("queued %s", i)
        assert handler.dropped == 0
        handler.flush()
        assert EventLog.objects.filter(module="apps.a11thread").count() == 5
    finally:
        logger.removeHandler(handler)
        handler.close()


def test_a11_r02_overflow_counts_dropped_and_never_raises(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler = logsink.DbLogHandler(mode="thread")
    monkeypatch.setattr(handler, "_ensure_thread", lambda: None)
    record = logging.LogRecord("apps.q", logging.ERROR, __file__, 1, "full", None, None)
    for _ in range(logsink.QUEUE_SIZE + 10):
        handler.emit(record)
    assert handler.dropped == 10
    monkeypatch.setattr(handler, "_connection", lambda: (_ for _ in ()).throw(OSError("down")))
    handler.flush()  # DB unavailable: the batch is dropped and counted, nothing is raised
    assert handler.dropped >= 10 + 200
    assert logsink.sink_state()["dropped"] >= handler.dropped
    handler.close()


def test_a11_r02_off_mode_stores_nothing() -> None:
    handler = logsink.DbLogHandler(mode="off")
    handler.emit(logging.LogRecord("apps.x", logging.ERROR, __file__, 1, "x", None, None))
    handler.close()
    assert EventLog.objects.count() == 0


# --- GET /admin/logs ----------------------------------------------------------------------------


def _seed() -> dict[str, Any]:
    job = uuid.uuid4()
    base = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)
    specs = [
        ("EVENT", "INFO", "a03", "post.saved", None, None, "t-1"),
        ("EVENT", "WARNING", "a05", "drive.slow", None, None, "t-2"),
        ("EVENT", "ERROR", "a05", "drive.failed", "A05_DRIVE_X", job, "t-2"),
        ("EVENT", "CRITICAL", "a07", "publish.crash", "A07_Y", None, "t-3"),
        ("AUDIT", "INFO", "a11", "admin.users.update", None, None, None),
    ]
    for i, (kind, level, module, action, code, job_id, trace) in enumerate(specs):
        EventLog.objects.create(
            kind=kind,
            timestamp=base + timedelta(minutes=i),
            level=level,
            level_no={"INFO": 20, "WARNING": 30, "ERROR": 40, "CRITICAL": 50}[level],
            module=module,
            process="backend",
            action=action,
            message=f"msg {i}",
            error_code=code,
            job_id=job_id,
            trace_id=trace,
        )
    return {"job": job, "base": base}


def test_a11_r02_filters_each(admin_api: Client) -> None:
    seed = _seed()

    def actions(query: str) -> list[str]:
        return [i["action"] for i in _get(admin_api, query)["items"]]

    assert actions("kind=AUDIT") == ["admin.users.update"]
    assert actions("kind=EVENT&module=a05") == ["drive.failed", "drive.slow"]
    assert actions("level=ERROR&kind=EVENT") == ["publish.crash", "drive.failed"]
    assert actions("trace_id=t-2") == ["drive.failed", "drive.slow"]
    assert actions(f"job_id={seed['job']}") == ["drive.failed"]
    assert actions("error_code=A07_Y") == ["publish.crash"]
    assert actions("action=drive.") == ["drive.failed", "drive.slow"]
    assert actions("action=drive") == ["drive.failed", "drive.slow"]
    base = seed["base"]
    frm, to = (base + timedelta(minutes=1)).isoformat(), (base + timedelta(minutes=3)).isoformat()
    assert actions(f"from={frm.replace('+', '%2B')}&to={to.replace('+', '%2B')}") == [
        "drive.failed",
        "drive.slow",
    ]  # from inclusive, to exclusive
    assert _get(admin_api, "module=nothing")["items"] == []


def test_a11_r02_process_filter(admin_api: Client) -> None:
    """The ``process`` filter narrows to one OS-level process; unknown names are 422."""
    _seed()
    EventLog.objects.filter(action="drive.slow").update(process="worker")
    EventLog.objects.filter(action="publish.crash").update(process="worker")

    def actions(query: str) -> list[str]:
        return [i["action"] for i in _get(admin_api, query)["items"]]

    assert actions("process=worker") == ["publish.crash", "drive.slow"]
    assert actions("process=backend&kind=EVENT") == ["drive.failed", "post.saved"]
    assert actions("process=sync_scheduler") == []
    assert_error_body(admin_api.get(f"{URL}?process=nope"), "VALIDATION_FAILED", 422)
    assert_error_body(admin_api.get(f"{URL}?process=worker&cursor=x"), "VALIDATION_FAILED", 422)


def test_a11_r02_paging_is_stable_and_complete(admin_api: Client) -> None:
    _seed()
    seen: list[str] = []
    cursor = ""
    for _ in range(10):
        page = _get(admin_api, f"kind=EVENT&limit=2{cursor}")
        seen += [i["id"] for i in page["items"]]
        if not page["next_cursor"]:
            break
        cursor = f"&cursor={page['next_cursor']}"
    assert len(seen) == len(set(seen)) == 4
    assert seen == [str(i) for i in sorted((int(s) for s in seen), reverse=True)]


def test_a11_r02_cursor_with_other_filters_is_422(admin_api: Client) -> None:
    _seed()
    page = _get(admin_api, "kind=EVENT&limit=1")
    assert page["next_cursor"]
    resp = admin_api.get(f"{URL}?kind=EVENT&module=a05&limit=1&cursor={page['next_cursor']}")
    assert_error_body(resp, "VALIDATION_FAILED", 422)
    assert_error_body(admin_api.get(f"{URL}?cursor=garbage"), "VALIDATION_FAILED", 422)


@pytest.mark.parametrize(
    "query",
    ["limit=0", "limit=101", "limit=x", "kind=OTHER", "level=LOUD", "job_id=1", "from=yesterday"],
)
def test_a11_r02_bad_query_is_422(admin_api: Client, query: str) -> None:
    assert_error_body(admin_api.get(f"{URL}?{query}"), "VALIDATION_FAILED", 422)


def test_a11_r02_first_page_writes_one_audit_record_and_cursor_pages_do_not(
    admin_api: Client, admin: Any
) -> None:
    _seed()
    page = _get(admin_api, "kind=EVENT&limit=1")
    audits = _rows(kind="AUDIT", action="admin.logs.read")
    assert len(audits) == 1
    assert audits[0].actor_id == admin.pk
    assert audits[0].details == {"filters": {"kind": "EVENT"}}
    _get(admin_api, f"kind=EVENT&limit=1&cursor={page['next_cursor']}")
    assert len(_rows(kind="AUDIT", action="admin.logs.read")) == 1
    audit_item = _get(admin_api, "kind=AUDIT&action=admin.logs")["items"][0]
    assert audit_item["actor_id"] == str(admin.pk)
    assert audit_item["level"] == "INFO"


# --- retention ----------------------------------------------------------------------------------


def test_a11_r02_retention_event_30_days_audit_180_days() -> None:
    now = datetime.now(UTC)

    def make(kind: str, age_days: int) -> None:
        EventLog.objects.create(
            kind=kind,
            timestamp=now - timedelta(days=age_days),
            level="INFO",
            level_no=20,
            module="m",
            process="backend",
            action=f"{kind}-{age_days}",
        )

    for kind, age in [("EVENT", 29), ("EVENT", 31), ("AUDIT", 31), ("AUDIT", 179), ("AUDIT", 181)]:
        make(kind, age)
    assert maintenance.prune_logs() == 2
    assert sorted(EventLog.objects.values_list("action", flat=True)) == [
        "AUDIT-179",
        "AUDIT-31",
        "EVENT-29",
    ]


def test_a11_r02_retention_row_cap_removes_oldest_events(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(maintenance, "EVENT_MAX_ROWS", 3)
    now = datetime.now(UTC)
    for i in range(6):
        EventLog.objects.create(
            kind="EVENT",
            timestamp=now - timedelta(minutes=10 - i),
            level="INFO",
            level_no=20,
            module="m",
            process="backend",
            action=f"e{i}",
        )
    maintenance.prune_logs()
    assert sorted(EventLog.objects.values_list("action", flat=True)) == ["e3", "e4", "e5"]
