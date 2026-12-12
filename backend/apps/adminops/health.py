"""``GET /admin/health`` measurements (MODULE_CONTRACTS 20.2). Nothing here calls an external
service or the Docker socket; a value that cannot be measured is null/UNKNOWN, never 0."""

from __future__ import annotations

import os
import shutil
import threading
import time
from pathlib import Path
from typing import Any

from django.conf import settings
from django.db import Error as DatabaseError
from django.db import connection, transaction

from apps.accounts.interfaces import connection_summary
from apps.adminops import backups, clock, logsink
from apps.jobs.interfaces import list_heartbeats, queue_stats

STALE_SECONDS = 45
DB_TIMEOUT_MS = 2000
DATA_DIR_CACHE_SECONDS = 600
DATA_DIR_BUDGET_SECONDS = 5.0
DEFAULT_EXPECTED = "worker,sync_scheduler,asset_scheduler"
PROCESS_NAMES = ("worker", "sync_scheduler", "asset_scheduler")
CGROUP_DIR = Path("/sys/fs/cgroup")

_lock = threading.Lock()
_cpu_sample: tuple[float, float] | None = None  # (monotonic, usage seconds)
_data_dir_cache: tuple[float, str, int | None] | None = None


def expected_processes() -> list[str]:
    raw = str(getattr(settings, "AIBW_EXPECTED_PROCESSES", DEFAULT_EXPECTED))
    return [p for p in (item.strip() for item in raw.split(",")) if p in PROCESS_NAMES]


# --- database ---------------------------------------------------------------------------------


def probe_db() -> tuple[str, int | None]:
    started = time.perf_counter()
    try:
        with transaction.atomic(), connection.cursor() as cursor:
            if connection.vendor == "postgresql":
                cursor.execute(f"SET LOCAL statement_timeout = {DB_TIMEOUT_MS}")
            cursor.execute("SELECT 1")
            cursor.fetchone()
    except DatabaseError:
        return "FAILED", None
    return "OK", int((time.perf_counter() - started) * 1000)


# --- cpu / memory -----------------------------------------------------------------------------


def _read(path: Path) -> str | None:
    try:
        return path.read_text(encoding="ascii").strip()
    except (OSError, UnicodeDecodeError):
        return None


def _cgroup_usage_seconds() -> float | None:
    text = _read(CGROUP_DIR / "cpu.stat")
    if text is None:
        return None
    for line in text.splitlines():
        key, _, value = line.partition(" ")
        if key == "usage_usec" and value.isdigit():
            return int(value) / 1_000_000
    return None


def _cpu_pct(read_usage: Any) -> float | None:
    """Percent of one CPU between two samples. The baseline is the previous request's sample
    (refreshed once it is 1 s old); the first call waits 0.25 s for a second sample."""
    global _cpu_sample
    with _lock:
        first = read_usage()
        if first is None:
            return None
        point = (time.monotonic(), first)
        base = _cpu_sample
        if base is None:
            time.sleep(0.25)
            second = read_usage()
            if second is None:
                return None
            base, point = point, (time.monotonic(), second)
        if point[0] - base[0] >= 1.0 or _cpu_sample is None:
            _cpu_sample = point
        elapsed = point[0] - base[0]
        if elapsed <= 0:
            return None
        return round(max(0.0, (point[1] - base[1]) / elapsed * 100), 1)


def _int_file(path: Path) -> int | None:
    text = _read(path)
    return int(text) if text is not None and text.isdigit() else None


def measure_resources() -> dict[str, Any]:
    """CONTAINER scope from cgroup v2 when readable; otherwise this process (APP)."""
    cgroup_memory = _int_file(CGROUP_DIR / "memory.current")
    if cgroup_memory is not None and _cgroup_usage_seconds() is not None:
        limit_text = _read(CGROUP_DIR / "memory.max")
        return {
            "scope": "CONTAINER",
            "cpu_pct": _cpu_pct(_cgroup_usage_seconds),
            "memory_bytes": cgroup_memory,
            "memory_limit_bytes": int(limit_text) if limit_text and limit_text.isdigit() else None,
        }
    rss: int | None = None
    status = _read(Path("/proc/self/status"))
    if status:
        for line in status.splitlines():
            if line.startswith("VmRSS:"):
                parts = line.split()
                rss = int(parts[1]) * 1024 if len(parts) >= 2 and parts[1].isdigit() else None
    return {
        "scope": "APP",
        "cpu_pct": _cpu_pct(time.process_time),
        "memory_bytes": rss,
        "memory_limit_bytes": None,
    }


# --- disk -------------------------------------------------------------------------------------


def _dir_size(path: Path, budget: float) -> int | None:
    deadline = time.monotonic() + budget
    total = 0
    for root, _dirs, files in os.walk(path):
        if time.monotonic() > deadline:
            return None
        for name in files:
            try:
                total += os.lstat(os.path.join(root, name)).st_size
            except OSError:
                continue
    return total


def measure_disk() -> dict[str, int | None]:
    global _data_dir_cache
    data_dir = Path(str(getattr(settings, "AIBW_DATA_DIR", ".")))
    total: int | None = None
    free: int | None = None
    try:
        usage = shutil.disk_usage(data_dir)
        total, free = usage.total, usage.free
    except OSError:
        pass
    size: int | None = None
    if data_dir.is_dir():
        now = time.monotonic()
        cached = _data_dir_cache
        if cached and cached[1] == str(data_dir) and now - cached[0] < DATA_DIR_CACHE_SECONDS:
            size = cached[2]
        else:
            size = _dir_size(data_dir, DATA_DIR_BUDGET_SECONDS)
            _data_dir_cache = (now, str(data_dir), size)
    return {"disk_total_bytes": total, "disk_free_bytes": free, "data_dir_bytes": size}


# --- processes --------------------------------------------------------------------------------


def process_rows() -> list[dict[str, Any]]:
    now = clock.now()
    rows: list[dict[str, Any]] = []
    for beat in list_heartbeats():
        age = max(0, int((now - beat.last_beat_at).total_seconds()))
        rows.append(
            {
                "name": beat.process,
                "instance": beat.instance,
                "state": "OK" if age <= STALE_SECONDS else "STALE",
                "started_at": beat.started_at.isoformat(),
                "last_beat_at": beat.last_beat_at.isoformat(),
                "age_seconds": age,
            }
        )
    return rows


def worker_state(rows: list[dict[str, Any]]) -> str:
    workers = [r for r in rows if r["name"] == "worker"]
    if not workers:
        return "UNKNOWN"
    return "OK" if any(r["state"] == "OK" for r in workers) else "FAILED"


def stuck_processes(rows: list[dict[str, Any]]) -> list[str]:
    """Processes with no live instance although a stale one exists. An old instance that was
    replaced by a live one (restart, new pid) does not count."""
    live = {r["name"] for r in rows if r["state"] == "OK"}
    return sorted({r["name"] for r in rows if r["state"] == "STALE" and r["name"] not in live})


# --- the whole report -------------------------------------------------------------------------


def collect() -> dict[str, Any]:
    db, latency = probe_db()
    rows: list[dict[str, Any]] = []
    queue = {
        "pending": 0,
        "running": 0,
        "retrying": 0,
        "review_required": 0,
        "failed": 0,
        "oldest_pending_seconds": None,
    }
    connections: list[dict[str, Any]] = []
    backup = {
        "state": "UNKNOWN",
        "last_success_at": None,
        "last_restore_test_at": None,
        "stale": None,
    }
    if db == "OK":
        rows = process_rows()
        stats = queue_stats()
        queue = {
            "pending": stats.pending,
            "running": stats.running,
            "retrying": stats.retrying,
            "review_required": stats.review_required,
            "failed": stats.failed,
            "oldest_pending_seconds": stats.oldest_pending_seconds,
        }
        connections = [
            {
                "provider": c.provider,
                "connected": c.connected,
                "reauth_required": c.reauth_required,
                "error": c.error,
                "not_connected": c.not_connected,
            }
            for c in connection_summary()
            if c.provider in ("GOOGLE_DRIVE", "GITHUB")
        ]
        full = backups.summary()
        backup = {k: full[k] for k in backup}
    present = {r["name"] for r in rows}
    missing = [p for p in expected_processes() if p not in present]
    sink = logsink.sink_state()
    degraded = (
        bool(stuck_processes(rows))
        or bool(missing)
        or backup["state"] == "FAILED"
        or backup["stale"] is True
        or sink["dropped"] > 0
    )
    status = "FAILED" if db == "FAILED" else "DEGRADED" if degraded else "OK"
    return {
        "status": status,
        "environment": settings.APP_ENV,
        "version": settings.APP_VERSION,
        "db": db,
        "db_latency_ms": latency,
        "worker": worker_state(rows),
        "processes": rows,
        "missing_processes": missing,
        "queue": queue,
        "connections": connections,
        **measure_resources(),
        **measure_disk(),
        "backup": backup,
        "log_sink": sink,
        "checked_at": clock.now().isoformat(),
    }


def stale_for(rows: list[dict[str, Any]], seconds: int) -> list[dict[str, Any]]:
    """One representative row per stuck process whose newest beat is older than ``seconds``."""
    stuck = set(stuck_processes(rows))
    newest: dict[str, dict[str, Any]] = {}
    for row in rows:
        if row["name"] in stuck and (
            row["name"] not in newest or row["age_seconds"] < newest[row["name"]]["age_seconds"]
        ):
            newest[row["name"]] = row
    return [r for r in newest.values() if r["age_seconds"] > seconds]


__all__ = ["collect", "expected_processes", "process_rows", "stale_for"]
