"""A09-Core public port (MODULE_CONTRACTS 10.1).

Other modules import only from this file: ``enqueue``, ``register_handler``, the dataclasses and
Protocols below. A09-Core never imports another app. This module imports no model at import time,
so it is safe to import from ``AppConfig.ready()``.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Literal, Protocol
from uuid import UUID

from django.core.exceptions import ImproperlyConfigured

JsonValue = Any  # JSON-serialisable value (str, int, float, bool, None, list, dict)

JobKind = Literal[
    "DRIVE_SYNC",
    "ASSET_UPLOAD",
    "GITHUB_PUBLISH",
    "VERSION_RESTORE",
    "VERSION_PRESERVE",
    "POST_DELETE",
    "GITHUB_UNPUBLISH",
]
Decision = Literal["KEEP_MINE", "ACCEPT_REMOTE", "RETRY", "ABORT"]
ReviewReason = Literal[
    "EXTERNAL_MODIFIED", "EXTERNAL_DELETED", "CONFLICT", "OUTCOME_UNKNOWN", "PERMISSION_CHANGED"
]

JOB_KINDS: tuple[str, ...] = (
    "DRIVE_SYNC",
    "ASSET_UPLOAD",
    "GITHUB_PUBLISH",
    "VERSION_RESTORE",
    "VERSION_PRESERVE",
    "POST_DELETE",
    "GITHUB_UNPUBLISH",
)
DECISIONS: tuple[str, ...] = ("KEEP_MINE", "ACCEPT_REMOTE", "RETRY", "ABORT")
REVIEW_REASONS: tuple[str, ...] = (
    "EXTERNAL_MODIFIED",
    "EXTERNAL_DELETED",
    "CONFLICT",
    "OUTCOME_UNKNOWN",
    "PERMISSION_CHANGED",
)
# MODULE_CONTRACTS 10.2: kinds that have an HTTP entry point on POST /jobs.
CLIENT_REQUESTABLE_KINDS: frozenset[str] = frozenset(
    {"DRIVE_SYNC", "GITHUB_PUBLISH", "POST_DELETE", "GITHUB_UNPUBLISH"}
)
# Default per-reason options (10.5); handlers may narrow them.
DEFAULT_REVIEW_OPTIONS: dict[str, tuple[str, ...]] = {
    "EXTERNAL_MODIFIED": ("KEEP_MINE", "ACCEPT_REMOTE", "ABORT"),
    "CONFLICT": ("KEEP_MINE", "ACCEPT_REMOTE", "ABORT"),
    "EXTERNAL_DELETED": ("KEEP_MINE", "ABORT"),
    "OUTCOME_UNKNOWN": ("RETRY", "ABORT"),
    "PERMISSION_CHANGED": ("RETRY", "ABORT"),
}
MAX_JSON_BYTES = 8 * 1024


@dataclass(frozen=True)
class JobRequestData:
    """Same fields as the JobRequest schema."""

    kind: JobKind
    idempotency_key: UUID
    post_id: UUID | None = None
    asset_id: UUID | None = None
    revision: int | None = None
    content_hash: str | None = None
    destination_id: str | None = None
    approved_preview_hash: str | None = None
    approved_asset_ids: tuple[UUID, ...] = ()
    approved_paths: tuple[str, ...] = ()
    confirm_token: str | None = None  # POST_DELETE only (19.4). Never stored or returned.


@dataclass(frozen=True)
class Done:
    summary: Mapping[str, JsonValue] = field(default_factory=dict)  # <= 8 KiB, no body/token


@dataclass(frozen=True)
class NeedsReview:
    reason: ReviewReason
    options: tuple[Decision, ...]  # ABORT is always added by Core
    message: str  # Korean sentence for the user
    details: Mapping[str, JsonValue] = field(default_factory=dict)


@dataclass(frozen=True)
class Resolution:
    decision: Decision
    resolved_by: UUID
    resolved_at: datetime


class JobCancelled(Exception):  # noqa: N818 - public name fixed by the contract
    """Raised by ``ctx.check_cancelled()``; let it propagate out of the handler."""


class LeaseLost(Exception):  # noqa: N818
    """This worker no longer owns the job (lease expired and was taken over)."""


class JobContext(Protocol):
    job_id: UUID
    owner_id: UUID
    request: JobRequestData
    attempt: int  # starts at 1
    trace_id: str
    resolution: Resolution | None  # only for runs resumed by resolve

    def completed(self, step: str) -> Mapping[str, JsonValue] | None:
        """Result reference of an already finished step, else None."""
        ...

    def checkpoint(self, step: str, result_ref: Mapping[str, JsonValue]) -> None:
        """Record a finished step (lease-checked). References only, <= 8 KiB."""
        ...

    def set_step(self, step: str) -> None:
        """Name of the step in progress."""
        ...

    def check_cancelled(self) -> None:
        """Raise JobCancelled when cancel was requested. Call only at safe points."""
        ...


class JobHandler(Protocol):
    def __call__(self, ctx: JobContext) -> Done | NeedsReview:
        """Failure is signalled by raising AppError (``retryable`` drives automatic retry)."""
        ...


ValidateFn = Callable[[JobRequestData, UUID], None]
ConcurrencyKeyFn = Callable[[JobRequestData], str | None]


@dataclass(frozen=True)
class Registration:
    kind: str
    handler: JobHandler
    validate: ValidateFn | None
    concurrency_key: ConcurrencyKeyFn | None
    client_requestable: bool
    supersede_pending: bool
    max_attempts: int
    max_runtime_seconds: int | None = None


@dataclass(frozen=True)
class JobView:
    """Same fields as the Job schema. ``to_dict`` gives the exact response body."""

    id: UUID
    kind: str
    state: str
    owner_id: UUID
    attempt: int
    max_attempts: int
    steps: tuple[Mapping[str, Any], ...]
    retryable: bool
    allowed_actions: tuple[str, ...]
    cancel_requested: bool
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None
    next_attempt_at: datetime | None
    updated_at: datetime
    post_id: UUID | None = None
    asset_id: UUID | None = None
    revision: int | None = None
    destination_id: str | None = None
    step: str | None = None
    error: Mapping[str, Any] | None = None
    review: Mapping[str, Any] | None = None
    blocked_by: UUID | None = None
    trace_id: str | None = None

    def to_dict(self) -> dict[str, Any]:
        def iso(value: datetime | None) -> str | None:
            return value.isoformat() if value else None

        body: dict[str, Any] = {
            "id": str(self.id),
            "kind": self.kind,
            "state": self.state,
            "owner_id": str(self.owner_id),
            "attempt": self.attempt,
            "max_attempts": self.max_attempts,
            "steps": [dict(s) for s in self.steps],
            "retryable": self.retryable,
            "allowed_actions": list(self.allowed_actions),
            "cancel_requested": self.cancel_requested,
            "created_at": iso(self.created_at),
            "started_at": iso(self.started_at),
            "finished_at": iso(self.finished_at),
            "next_attempt_at": iso(self.next_attempt_at),
            "updated_at": iso(self.updated_at),
        }
        optional: dict[str, Any] = {
            "post_id": str(self.post_id) if self.post_id else None,
            "asset_id": str(self.asset_id) if self.asset_id else None,
            "revision": self.revision,
            "destination_id": self.destination_id,
            "step": self.step or None,
            "error": dict(self.error) if self.error else None,
            "review": dict(self.review) if self.review else None,
            "blocked_by": str(self.blocked_by) if self.blocked_by else None,
            "trace_id": self.trace_id or None,
        }
        body.update({k: v for k, v in optional.items() if v is not None})
        return body


# --- handler registry -------------------------------------------------------------------------

_HANDLERS: dict[str, Registration] = {}


def register_handler(
    kind: JobKind,
    handler: JobHandler,
    *,
    validate: ValidateFn | None = None,
    concurrency_key: ConcurrencyKeyFn | None = None,
    client_requestable: bool = False,
    supersede_pending: bool = False,
    max_attempts: int = 5,
    max_runtime_seconds: int | None = None,
) -> None:
    """Register the executor of one kind (call from ``AppConfig.ready()``).

    Registering a kind twice is a configuration error (``ImproperlyConfigured``).
    """
    if kind not in JOB_KINDS:
        raise ImproperlyConfigured(f"Unknown job kind: {kind!r}")
    if kind in _HANDLERS:
        raise ImproperlyConfigured(f"A job handler for {kind} is already registered")
    if max_attempts < 1:
        raise ImproperlyConfigured("max_attempts must be >= 1")
    if max_runtime_seconds is not None and max_runtime_seconds < 1:
        raise ImproperlyConfigured("max_runtime_seconds must be >= 1")
    _HANDLERS[kind] = Registration(
        kind=kind,
        handler=handler,
        validate=validate,
        concurrency_key=concurrency_key,
        client_requestable=client_requestable,
        supersede_pending=supersede_pending,
        max_attempts=max_attempts,
        max_runtime_seconds=max_runtime_seconds,
    )


def get_registration(kind: str) -> Registration | None:
    return _HANDLERS.get(kind)


def registered_kinds() -> list[str]:
    return sorted(_HANDLERS)


# --- operations (thin wrappers; logic lives in services) ----------------------------------------


def enqueue(
    request: JobRequestData,
    *,
    owner_id: UUID,
    origin: Literal["client", "internal"] = "internal",
    dedupe_key: str | None = None,
    trace_id: str | None = None,
) -> JobView:
    """Insert a job inside the caller's transaction. Performs no external call."""
    from apps.jobs import services

    return services.enqueue(
        request, owner_id=owner_id, origin=origin, dedupe_key=dedupe_key, trace_id=trace_id
    )


def get_job(job_id: UUID, *, actor_id: UUID) -> JobView:
    from apps.jobs import services

    return services.get_job(job_id, actor_id=actor_id)


def retry(job_id: UUID, *, actor_id: UUID) -> JobView:
    from apps.jobs import services

    return services.retry(job_id, actor_id=actor_id)


def cancel(job_id: UUID, *, actor_id: UUID) -> JobView:
    from apps.jobs import services

    return services.cancel(job_id, actor_id=actor_id)


def resolve(
    job_id: UUID,
    *,
    actor_id: UUID,
    decision: Decision,
    review_token: str,
    idempotency_key: UUID,
) -> JobView:
    from apps.jobs import services

    return services.resolve(
        job_id,
        actor_id=actor_id,
        decision=decision,
        review_token=review_token,
        idempotency_key=idempotency_key,
    )


# --- S5 additions (MODULE_CONTRACTS 19.7) ----------------------------------------------------

ProcessName = Literal["worker", "sync_scheduler", "asset_scheduler"]


@dataclass(frozen=True)
class JobEvent:
    """One state transition (``from_state`` is None for the insert into PENDING)."""

    job_id: UUID
    owner_id: UUID
    kind: JobKind
    from_state: str | None
    to_state: str
    attempt: int
    error_code: str | None
    review_reason: str | None
    post_id: UUID | None
    asset_id: UUID | None
    destination_id: str | None
    completed_steps: tuple[str, ...]
    trace_id: str | None
    occurred_at: datetime


@dataclass(frozen=True)
class HeartbeatView:
    process: str
    instance: str
    started_at: datetime
    last_beat_at: datetime


@dataclass(frozen=True)
class QueueStats:
    """Job counts over all owners. No job content."""

    pending: int
    running: int
    retrying: int
    review_required: int
    failed: int
    oldest_pending_seconds: int | None


JobListener = Callable[[JobEvent], None]
_LISTENERS: list[JobListener] = []
_PERIODIC: dict[str, tuple[Callable[[], None], int]] = {}


def register_job_listener(listener: JobListener) -> None:
    """Call ``listener`` on every state transition, inside the transition's transaction.

    Listeners run in registration order, each in a savepoint: an exception rolls back only that
    listener's writes (logged as ``job_listener_failed``); the transition stays. Listeners write
    to the DB only and make no external call. Registering the same callable twice is a no-op.
    """
    if listener not in _LISTENERS:
        _LISTENERS.append(listener)


def registered_listeners() -> tuple[JobListener, ...]:
    return tuple(_LISTENERS)


def register_periodic(name: str, fn: Callable[[], None], *, every_seconds: int) -> None:
    """Have the worker call ``fn`` every ``every_seconds`` (at most once across processes)."""
    if every_seconds < 1:
        raise ImproperlyConfigured("every_seconds must be >= 1")
    _PERIODIC[name] = (fn, every_seconds)


def registered_periodic() -> dict[str, tuple[Callable[[], None], int]]:
    return dict(_PERIODIC)


def list_active_jobs(
    owner_id: UUID, *, post_id: UUID, kinds: Sequence[JobKind] | None = None
) -> list[JobView]:
    """PENDING, RUNNING, RETRYING and REVIEW_REQUIRED jobs of the owner for one post."""
    from apps.jobs import services

    return services.list_active_jobs(owner_id, post_id=post_id, kinds=kinds)


def beat(process: ProcessName, instance: str) -> None:
    """Record that a process instance is alive (upsert of ``last_beat_at``)."""
    from apps.jobs import heartbeat

    heartbeat.beat(process, instance)


class Beater(Protocol):
    def stop(self) -> None: ...


def start_beating(process: ProcessName) -> Beater:
    """Beat once now, then every 15 s from a daemon thread, so a long tick never looks dead (19.7).

    For long-running processes other than the worker (schedulers). Call ``.stop()`` on exit.
    """
    from apps.jobs import heartbeat

    return heartbeat.start_beating(process)


def list_heartbeats() -> list[HeartbeatView]:
    from apps.jobs import heartbeat

    return heartbeat.list_heartbeats()


def queue_stats() -> QueueStats:
    from apps.jobs import services

    return services.queue_stats()


def recover_expired_jobs() -> int:
    """One recovery pass over RUNNING jobs whose lease expired; returns rows handled."""
    from apps.jobs import engine

    return engine.recover_expired()
