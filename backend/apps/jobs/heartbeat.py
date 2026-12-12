"""Process heartbeats (MODULE_CONTRACTS 19.7): ``beat``, ``list_heartbeats`` and a beat thread."""

from __future__ import annotations

import logging
import os
import socket
import threading
from datetime import timedelta

from django.db import Error as DatabaseError
from django.db import IntegrityError, connection, transaction

from apps.jobs import clock
from apps.jobs.interfaces import HeartbeatView
from apps.jobs.models import ProcessHeartbeat

logger = logging.getLogger("apps.jobs.heartbeat")

BEAT_SECONDS = 15.0
HEARTBEAT_RETENTION = timedelta(days=7)
PROCESSES = ("worker", "sync_scheduler", "asset_scheduler")


def default_instance() -> str:
    return f"{socket.gethostname()}:{os.getpid()}"


def beat(process: str, instance: str) -> None:
    if process not in PROCESSES:
        raise ValueError(f"unknown process: {process!r}")
    now = clock.now()
    updated = ProcessHeartbeat.objects.filter(process=process, instance=instance).update(
        last_beat_at=now
    )
    if updated:
        return
    try:
        with transaction.atomic():
            ProcessHeartbeat.objects.create(
                process=process, instance=instance[:128], started_at=now, last_beat_at=now
            )
    except IntegrityError:  # another thread created it first
        ProcessHeartbeat.objects.filter(process=process, instance=instance).update(last_beat_at=now)


def list_heartbeats() -> list[HeartbeatView]:
    rows = ProcessHeartbeat.objects.order_by("process", "instance")
    return [
        HeartbeatView(
            process=r.process,
            instance=r.instance,
            started_at=r.started_at,
            last_beat_at=r.last_beat_at,
        )
        for r in rows
    ]


def purge_stale() -> int:
    deleted, _ = ProcessHeartbeat.objects.filter(
        last_beat_at__lt=clock.now() - HEARTBEAT_RETENTION
    ).delete()
    return deleted


class BeatThread(threading.Thread):
    """Beats every ``interval`` seconds on its own DB connection until ``stop()``."""

    def __init__(self, process: str, instance: str | None = None, interval: float = BEAT_SECONDS):
        super().__init__(daemon=True, name=f"beat-{process}")
        self._process = process
        self._instance = instance or default_instance()
        self._interval = interval
        self._stop_event = threading.Event()

    def run(self) -> None:
        try:
            while not self._stop_event.wait(self._interval):
                try:
                    beat(self._process, self._instance)
                except DatabaseError:
                    logger.warning("heartbeat_failed", extra={"action": "heartbeat_failed"})
                    connection.close()
        finally:
            connection.close()

    def stop(self) -> None:
        self._stop_event.set()
        self.join(timeout=5)


def start_beating(process: str, instance: str | None = None) -> BeatThread:
    """Beat once now, then every 15 s in a thread. Call ``.stop()`` on exit."""
    thread = BeatThread(process, instance)
    try:
        beat(process, thread._instance)
    except DatabaseError:
        logger.warning("heartbeat_failed", extra={"action": "heartbeat_failed"})
    thread.start()
    return thread
