"""Shared helpers for the A09-Core tests (real PostgreSQL, real worker loop)."""

from __future__ import annotations

import threading
import uuid
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any

from django.db import connection
from django.utils import timezone

from apps.jobs import interfaces
from apps.jobs.interfaces import (
    JobHandler,
    JobKind,
    JobRequestData,
    JobView,
)
from apps.jobs.models import Job
from apps.jobs.worker import Worker, WorkerConfig
from shared.errors import AppError


class FakeClock:
    """Real time plus a movable offset: lease expiry and backoff tests jump forward at will."""

    def __init__(self) -> None:
        self.offset = timedelta(0)

    def __call__(self) -> datetime:
        return timezone.now() + self.offset

    def advance(self, seconds: float = 0, days: float = 0) -> None:
        self.offset += timedelta(seconds=seconds, days=days)


class WorkerKilled(BaseException):  # noqa: N818 - BaseException: simulates kill -9 mid-step
    """Raised by a handler to simulate the worker process dying (nothing is recorded)."""


def make_worker(**overrides: Any) -> Worker:
    config = WorkerConfig(
        poll_interval=0.01, heartbeat_seconds=3600, lease_seconds=60, shutdown_grace=5
    )
    for key, value in overrides.items():
        setattr(config, key, value)
    return Worker(config)


def run_once(worker: Worker | None = None) -> int:
    """``run_worker --once``: execute everything runnable now."""
    return (worker or make_worker()).run(once=True)


def drive_request(
    post_id: uuid.UUID | None = None,
    *,
    revision: int = 1,
    key: uuid.UUID | None = None,
    kind: JobKind = "DRIVE_SYNC",
) -> JobRequestData:
    return JobRequestData(
        kind=kind,
        idempotency_key=key or uuid.uuid4(),
        post_id=post_id or uuid.uuid4(),
        revision=revision,
    )


def asset_request(key: uuid.UUID | None = None) -> JobRequestData:
    return JobRequestData(
        kind="ASSET_UPLOAD", idempotency_key=key or uuid.uuid4(), asset_id=uuid.uuid4()
    )


def post_key(request: JobRequestData) -> str:
    return f"post:{request.post_id}:drive"


def register(
    kind: JobKind,
    handler: JobHandler,
    **kwargs: Any,
) -> None:
    """Register a test handler. DRIVE_SYNC-like kinds serialise per post like the real modules."""
    if kind in ("DRIVE_SYNC", "POST_DELETE", "VERSION_RESTORE", "VERSION_PRESERVE"):
        kwargs.setdefault("concurrency_key", post_key)
    if kind in ("DRIVE_SYNC", "POST_DELETE", "GITHUB_PUBLISH", "GITHUB_UNPUBLISH"):
        kwargs.setdefault("client_requestable", True)
    interfaces.register_handler(kind, handler, **kwargs)


def enqueue(owner: Any, request: JobRequestData, **kwargs: Any) -> JobView:
    return interfaces.enqueue(request, owner_id=owner.pk, **kwargs)


def row(job_id: uuid.UUID) -> Job:
    return Job.objects.get(id=job_id)


class Gate:
    """Lets a test hold a handler mid-run and release it."""

    def __init__(self) -> None:
        self.entered = threading.Event()
        self.release = threading.Event()

    def wait_inside(self, timeout: float = 10) -> None:
        assert self.entered.wait(timeout), "handler never started"

    def block(self, timeout: float = 20) -> None:
        self.entered.set()
        assert self.release.wait(timeout), "gate never released"


def run_in_thread(fn: Callable[[], Any]) -> threading.Thread:
    def target() -> None:
        try:
            fn()
        finally:
            connection.close()  # threads own their DB connections

    thread = threading.Thread(target=target, daemon=True)
    thread.start()
    return thread


def app_error(code: str, status: int, retryable: bool, **details: Any) -> AppError:
    return AppError(code, status, "테스트 오류", retryable, details or None)
