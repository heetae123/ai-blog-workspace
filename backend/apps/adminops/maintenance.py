"""Periodic A11 tasks and the heartbeat watchdog (MODULE_CONTRACTS 20.3, 20.6)."""

from __future__ import annotations

import logging
import threading
import time
from datetime import timedelta
from zoneinfo import ZoneInfo

from apps.adminops import backups, clock, health, notifications
from apps.adminops.models import EventLog

logger = logging.getLogger("apps.adminops.maintenance")

EVENT_RETENTION = timedelta(days=30)
EVENT_MAX_ROWS = 200_000
AUDIT_RETENTION = timedelta(days=180)
PROCESS_STALE_SECONDS = 300
WATCHDOG_INTERVAL = 60.0
KST = ZoneInfo("Asia/Seoul")

_watchdog_lock = threading.Lock()
_last_watchdog = 0.0


def prune_logs() -> int:
    now = clock.now()
    deleted, _ = EventLog.objects.filter(kind="EVENT", timestamp__lt=now - EVENT_RETENTION).delete()
    count = EventLog.objects.filter(kind="EVENT").count()
    if count > EVENT_MAX_ROWS:
        cutoff = (
            EventLog.objects.filter(kind="EVENT")
            .order_by("-timestamp", "-id")
            .values_list("id", flat=True)[EVENT_MAX_ROWS : EVENT_MAX_ROWS + 1]
            .first()
        )
        if cutoff is not None:
            gone, _ = EventLog.objects.filter(kind="EVENT", id__lte=cutoff).delete()
            deleted += gone
    gone, _ = EventLog.objects.filter(kind="AUDIT", timestamp__lt=now - AUDIT_RETENTION).delete()
    return deleted + gone


def prune() -> None:
    """``a11.prune`` (daily): logs, audit rows and notifications."""
    logs = prune_logs()
    notes = notifications.prune()
    logger.info("a11_pruned", extra={"action": "a11_pruned", "retry_count": logs + notes})


def check_backup_stale() -> int:
    """``a11.backup_stale`` (hourly): notify the admins once per UTC day while stale."""
    summary = backups.summary()
    if summary["stale"] is not True:
        return 0
    last = summary["last_success_at"]
    body = f"마지막 성공: {_kst(last)}" if last else "성공한 백업이 한 번도 기록되지 않았습니다."
    return notifications.create_for_admins(
        kind="BACKUP",
        severity="WARNING",
        title="최근 백업 없음",
        body=body,
        target="/admin/backups",
        dedupe_key=f"backup-stale:{clock.now().astimezone(ZoneInfo('UTC')).date().isoformat()}",
    )


def backup_stale_task() -> None:
    check_backup_stale()


def _kst(iso_text: str) -> str:
    from datetime import datetime

    return datetime.fromisoformat(iso_text).astimezone(KST).strftime("%Y-%m-%d %H:%M KST")


def check_process_stale(*, force: bool = False) -> int:
    """Notify the admins once per UTC day for each process that has had no live instance for over
    5 minutes. Called from the request handlers (a dead worker cannot run periodic tasks), at
    most once a minute per process."""
    global _last_watchdog
    with _watchdog_lock:
        now = time.monotonic()
        if not force and now - _last_watchdog < WATCHDOG_INTERVAL:
            return 0
        _last_watchdog = now
    created = 0
    today = clock.now().astimezone(ZoneInfo("UTC")).date().isoformat()
    for row in health.stale_for(health.process_rows(), PROCESS_STALE_SECONDS):
        created += notifications.create_for_admins(
            kind="SYSTEM",
            severity="ERROR",
            title="작업 처리기가 멈춤",
            body=f"{row['name']} 마지막 신호: {_kst(row['last_beat_at'])}",
            target="/admin/health",
            dedupe_key=f"process-stale:{row['name']}:{today}",
        )
    return created


def reset_watchdog() -> None:
    global _last_watchdog
    _last_watchdog = 0.0


__all__ = ["check_backup_stale", "check_process_stale", "prune", "prune_logs"]
