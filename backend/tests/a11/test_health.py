"""A11-R03: health aggregates real heartbeats, queue stats, connections, resources."""

from __future__ import annotations

from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from django.core.management import call_command
from django.test import Client
from django.utils import timezone

from apps.accounts.models import ExternalConnection
from apps.adminops import health, logsink
from apps.jobs.interfaces import Done, NeedsReview, beat, list_heartbeats
from apps.jobs.models import ProcessHeartbeat
from shared.errors import AppError
from tests.a09.support import drive_request, enqueue, register
from tests.helpers import assert_matches

pytestmark = pytest.mark.django_db(transaction=True)
URL = "/api/v1/admin/health"


def _health(client: Client) -> dict[str, Any]:
    return assert_matches(client.get(URL), "Health.json")


def test_a11_r03_without_heartbeats_everything_is_unknown_not_zero(
    admin_api: Client, settings: Any
) -> None:
    body = _health(admin_api)
    assert body["db"] == "OK"
    assert isinstance(body["db_latency_ms"], int)
    assert body["worker"] == "UNKNOWN"
    assert body["processes"] == []
    assert body["missing_processes"] == ["worker", "sync_scheduler", "asset_scheduler"]
    assert body["status"] == "DEGRADED"
    assert body["backup"] == {
        "state": "UNKNOWN",
        "last_success_at": None,
        "last_restore_test_at": None,
        "stale": None,
    }
    assert body["queue"]["oldest_pending_seconds"] is None
    assert body["environment"] == "TEST"


def test_a11_r03_real_worker_and_scheduler_heartbeats(admin_api: Client, settings: Any) -> None:
    call_command("run_worker", once=True)
    call_command("run_sync_scheduler", once=True)
    body = _health(admin_api)
    names = {p["name"]: p for p in body["processes"]}
    assert set(names) == {"worker", "sync_scheduler"}
    assert all(p["state"] == "OK" and p["age_seconds"] <= 5 for p in names.values())
    assert body["worker"] == "OK"
    assert body["missing_processes"] == ["asset_scheduler"]
    assert body["status"] == "DEGRADED"
    settings.AIBW_EXPECTED_PROCESSES = "worker,sync_scheduler"
    assert _health(admin_api)["status"] == "OK"
    assert _health(admin_api)["missing_processes"] == []


def test_a11_r03_stale_heartbeats(admin_api: Client, settings: Any) -> None:
    settings.AIBW_EXPECTED_PROCESSES = "worker"
    beat("worker", "old-host:1")
    ProcessHeartbeat.objects.update(last_beat_at=timezone.now() - timedelta(seconds=100))
    body = _health(admin_api)
    assert body["worker"] == "FAILED"
    assert body["processes"][0]["state"] == "STALE"
    assert body["processes"][0]["age_seconds"] >= 100
    assert body["status"] == "DEGRADED"
    # A restart (new instance) makes the worker OK; the replaced old row no longer degrades.
    beat("worker", "new-host:2")
    body = _health(admin_api)
    assert body["worker"] == "OK"
    assert {p["state"] for p in body["processes"]} == {"OK", "STALE"}
    assert body["status"] == "OK"


def test_a11_r03_queue_stats_from_real_jobs(admin_api: Client, user: Any, fake_clock: Any) -> None:
    register("DRIVE_SYNC", lambda ctx: NeedsReview("CONFLICT", ("KEEP_MINE",), "충돌"))

    def fail(ctx: Any) -> Done:
        raise AppError("A05_BROKEN", 502, "실패", False)

    register("POST_DELETE", fail)
    enqueue(user, drive_request())
    enqueue(user, drive_request(kind="POST_DELETE"))
    call_command("run_worker", once=True)
    register("VERSION_PRESERVE", lambda ctx: Done())
    enqueue(user, drive_request(kind="VERSION_PRESERVE"))
    enqueue(user, drive_request(kind="VERSION_PRESERVE"))
    fake_clock.advance(seconds=120)
    queue = _health(admin_api)["queue"]
    assert queue["pending"] == 2
    assert queue["review_required"] == 1
    assert queue["failed"] == 1
    assert queue["running"] == 0
    assert queue["oldest_pending_seconds"] >= 120


def test_a11_r03_db_failure_is_reported_not_hidden(
    admin_api: Client, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(health, "probe_db", lambda: ("FAILED", None))
    body = _health(admin_api)
    assert body["db"] == "FAILED"
    assert body["db_latency_ms"] is None
    assert body["status"] == "FAILED"
    assert body["worker"] == "UNKNOWN"


def test_a11_r03_container_cgroup_values(
    admin_api: Client, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "cpu.stat").write_text("usage_usec 5000000\nuser_usec 1\n")
    (tmp_path / "memory.current").write_text("123456\n")
    (tmp_path / "memory.max").write_text("max\n")
    monkeypatch.setattr(health, "CGROUP_DIR", tmp_path)
    body = _health(admin_api)
    assert body["scope"] == "CONTAINER"
    assert body["memory_bytes"] == 123456
    assert body["memory_limit_bytes"] is None  # "max" = no limit, not 0
    assert body["cpu_pct"] == 0.0  # the file really did not move between the two samples
    (tmp_path / "memory.max").write_text("268435456\n")
    assert _health(admin_api)["memory_limit_bytes"] == 268435456


def test_a11_r03_unreadable_cgroup_falls_back_to_app_scope(
    admin_api: Client, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(health, "CGROUP_DIR", tmp_path / "missing")
    body = _health(admin_api)
    assert body["scope"] == "APP"
    assert body["memory_limit_bytes"] is None
    assert body["cpu_pct"] is None or body["cpu_pct"] >= 0
    assert body["memory_bytes"] is None or body["memory_bytes"] > 0


def test_a11_r03_disk_figures_and_missing_data_dir(
    admin_api: Client, tmp_path: Path, settings: Any
) -> None:
    (tmp_path / "a.bin").write_bytes(b"x" * 1000)
    (tmp_path / "sub").mkdir()
    (tmp_path / "sub" / "b.bin").write_bytes(b"y" * 234)
    settings.AIBW_DATA_DIR = tmp_path
    body = _health(admin_api)
    assert body["data_dir_bytes"] == 1234
    assert body["disk_total_bytes"] > body["disk_free_bytes"] > 0
    settings.AIBW_DATA_DIR = tmp_path / "does-not-exist"
    missing = _health(admin_api)
    assert missing["data_dir_bytes"] is None
    assert missing["disk_total_bytes"] is None
    assert missing["disk_free_bytes"] is None


def test_a11_r03_connection_counts_come_from_a10(
    admin_api: Client, admin: Any, user: Any, other: Any
) -> None:
    now = timezone.now()
    ExternalConnection.objects.create(user=user, provider="GITHUB", connected_at=now)
    ExternalConnection.objects.create(
        user=other, provider="GITHUB", status="REAUTH_REQUIRED", connected_at=now
    )
    ExternalConnection.objects.create(
        user=user, provider="GOOGLE_DRIVE", status="ERROR", connected_at=now
    )
    by_provider = {c["provider"]: c for c in _health(admin_api)["connections"]}
    assert set(by_provider) == {"GOOGLE_DRIVE", "GITHUB"}
    assert by_provider["GITHUB"] == {
        "provider": "GITHUB",
        "connected": 1,
        "reauth_required": 1,
        "error": 0,
        "not_connected": 1,
    }
    assert by_provider["GOOGLE_DRIVE"]["error"] == 1
    assert by_provider["GOOGLE_DRIVE"]["not_connected"] == 2


def test_a11_r03_dropped_log_records_degrade_status(
    admin_api: Client, settings: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    import logging

    settings.AIBW_EXPECTED_PROCESSES = "worker"
    settings.AIBW_LOG_DB_MODE = "thread"  # the deployed default (tests run with "off")
    beat("worker", "h:1")
    assert _health(admin_api)["status"] == "OK"
    handler = logsink.DbLogHandler(mode="thread")
    monkeypatch.setattr(handler, "_ensure_thread", lambda: None)  # nothing drains the queue
    record = logging.LogRecord("apps.x", logging.WARNING, __file__, 1, "boom", None, None)
    for _ in range(logsink.QUEUE_SIZE + 3):
        handler.emit(record)
    body = _health(admin_api)
    assert body["log_sink"] == {"mode": "thread", "dropped": 3}
    assert body["status"] == "DEGRADED"
    handler.close()


def test_a11_r03_heartbeat_interface_upserts_one_row(fake_clock: Any) -> None:
    beat("worker", "h:1")
    first = list_heartbeats()[0]
    fake_clock.advance(seconds=20)
    beat("worker", "h:1")
    rows = list_heartbeats()
    assert len(rows) == 1
    assert rows[0].started_at == first.started_at
    assert (rows[0].last_beat_at - first.last_beat_at).total_seconds() >= 20
