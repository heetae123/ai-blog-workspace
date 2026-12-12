"""State-changing primitives shared by the API services and the worker.

Every state change is a conditional ``UPDATE ... WHERE id = ... AND state = <current>`` (10.3),
checked against the transition table first. Worker-side changes also require the lease token.
"""

from __future__ import annotations

import json
import logging
import secrets
import uuid
from collections.abc import Callable, Mapping
from datetime import datetime, timedelta
from typing import Any

from django.core.serializers.json import DjangoJSONEncoder
from django.db import connection, transaction
from django.db.models import Exists, F, OuterRef, Q

from apps.jobs import clock, retry, states
from apps.jobs.errors import error_dict
from apps.jobs.interfaces import (
    DECISIONS,
    DEFAULT_REVIEW_OPTIONS,
    MAX_JSON_BYTES,
    REVIEW_REASONS,
    JobEvent,
    NeedsReview,
    registered_listeners,
)
from apps.jobs.models import Job, JobStep
from shared.errors import AppError, ErrorCode
from shared.trace import trace_id as trace_var

logger = logging.getLogger("apps.jobs.engine")

LEASE_SECONDS = 60


def log_state(job: Job, action: str, **extra: Any) -> None:
    token = trace_var.set(job.trace_id or trace_var.get())  # log lines carry the job's trace id
    try:
        logger.info(
            action,
            extra={"action": action, "job_id": str(job.id), "retry_count": job.attempt, **extra},
        )
    finally:
        trace_var.reset(token)


def terminal_fields(now: datetime) -> dict[str, Any]:
    return {
        "finished_at": now,
        "cancel_requested": False,
        "lease_token": None,
        "lease_until": None,
        "next_attempt_at": None,
    }


def emit(job: Job, from_state: str | None) -> None:
    """Call the job listeners (19.7) for a transition that was just written.

    Runs inside the caller's transaction. Each listener gets its own savepoint: its exception
    rolls back only its own writes and is logged; the transition itself stays.
    """
    listeners = registered_listeners()
    if not listeners:
        return
    steps = tuple(
        JobStep.objects.filter(job_id=job.id, state="DONE")
        .order_by("finished_at", "id")
        .values_list("name", flat=True)
    )
    event = JobEvent(
        job_id=job.id,
        owner_id=job.owner_id,
        kind=job.kind,  # type: ignore[arg-type]
        from_state=from_state,
        to_state=job.state,
        attempt=job.attempt,
        error_code=(job.error or {}).get("code"),
        review_reason=(job.review or {}).get("reason"),
        post_id=job.post_id,
        asset_id=job.asset_id,
        destination_id=job.destination_id,
        completed_steps=steps,
        trace_id=job.trace_id or None,
        occurred_at=clock.now(),
    )
    for listener in listeners:
        try:
            with transaction.atomic():
                listener(event)
        except Exception:
            logger.exception(
                "job_listener_failed",
                extra={"action": "job_listener_failed", "job_id": str(job.id)},
            )


def apply(
    job_id: uuid.UUID,
    current: str,
    target: str,
    **fields: Any,
) -> bool:
    """Conditional transition ``current -> target``. False when the row was not in ``current``."""
    states.check_transition(current, target)
    fields.setdefault("updated_at", clock.now())
    with transaction.atomic():
        done = Job.objects.filter(id=job_id, state=current).update(state=target, **fields) == 1
        if done and registered_listeners():
            emit(Job.objects.get(id=job_id), current)
    return done


def error_from_app_error(exc: AppError, trace_id: str) -> dict[str, Any]:
    try:
        details = json_safe(exc.details) if exc.details else None
    except ValueError:  # never let odd details break error recording; drop them instead
        logger.warning("app_error_details_dropped", extra={"action": "error_details_dropped"})
        details = None
    return error_dict(exc.code, exc.message, exc.retryable, trace_id, details)


def internal_error(trace_id: str) -> dict[str, Any]:
    code = ErrorCode.INTERNAL_ERROR
    return error_dict(code.name, code.default_message, False, trace_id)


def new_review(
    reason: str,
    options: tuple[str, ...] | list[str],
    message: str,
    details: Mapping[str, Any] | None,
    now: datetime,
) -> dict[str, Any]:
    """Review block (token regenerated on every entry into REVIEW_REQUIRED). ABORT always added."""
    ordered = [o for o in options if o != "ABORT"]
    ordered.append("ABORT")
    return {
        "reason": reason,
        "options": ordered,
        "token": secrets.token_urlsafe(32),
        "message": message,
        "requested_at": now.isoformat(),
        "details": json_safe(dict(details or {})),
    }


def json_safe(value: Any) -> Any:
    """Round-trip through ``DjangoJSONEncoder`` (datetime/UUID/Decimal -> str) and size-check.

    Raises ``ValueError`` for values JSON cannot hold or that exceed 8 KiB (never ``TypeError``).
    """
    try:
        text = json.dumps(value, cls=DjangoJSONEncoder)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"value is not JSON serialisable: {exc}") from exc
    if len(text.encode("utf-8")) > MAX_JSON_BYTES:
        raise ValueError("JSON value exceeds 8 KiB")
    return json.loads(text)


def validate_review(result: NeedsReview) -> None:
    if result.reason not in REVIEW_REASONS:
        raise ValueError(f"invalid review reason: {result.reason!r}")
    bad = [o for o in result.options if o not in DECISIONS]
    if bad:
        raise ValueError(f"invalid review options: {bad!r}")
    if not isinstance(result.message, str) or not result.message:
        raise ValueError("review message is required")
    json_safe(result.details)  # raises ValueError when not JSON-representable or over 8 KiB


# --- claim ----------------------------------------------------------------------------------


def _earlier_active() -> Any:
    return Job.objects.filter(
        concurrency_key=OuterRef("concurrency_key"), state__in=states.ACTIVE_STATES
    ).filter(
        Q(created_at__lt=OuterRef("created_at"))
        | Q(created_at=OuterRef("created_at"), id__lt=OuterRef("id"))
    )


def _lock_concurrency_key(key: str) -> None:
    """Transaction-scoped advisory lock: claims of one concurrency_key run one at a time."""
    if connection.vendor == "postgresql":
        with connection.cursor() as cur:
            cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", [f"aibw-job:{key}"])


def claim_next(worker_id: str, kinds: list[str], lease_seconds: int = LEASE_SECONDS) -> Job | None:
    """Take the oldest runnable job (``FOR UPDATE SKIP LOCKED``): PENDING/RETRYING -> RUNNING."""
    if not kinds:
        return None
    now = clock.now()
    running_same = Job.objects.filter(
        concurrency_key=OuterRef("concurrency_key"), state=states.RUNNING
    ).exclude(id=OuterRef("id"))
    with transaction.atomic():
        rows = list(
            Job.objects.select_for_update(skip_locked=True, of=("self",))
            .filter(state__in=[states.PENDING, states.RETRYING], kind__in=kinds)
            .filter(Q(next_attempt_at__isnull=True) | Q(next_attempt_at__lte=now))
            .filter(~Exists(_earlier_active()) & ~Exists(running_same))
            .order_by("created_at", "id")[:1]
        )
        if not rows:
            return None
        job = rows[0]
        if job.concurrency_key:
            _lock_concurrency_key(job.concurrency_key)
            still_free = (
                Job.objects.filter(id=job.id)
                .filter(~Exists(_earlier_active()) & ~Exists(running_same))
                .exists()
            )
            if not still_free:  # a retry/claim of the same key committed meanwhile (S1 review L-5)
                return None
        previous = job.state
        states.check_transition(previous, states.RUNNING)
        updated = Job.objects.filter(id=job.id, state=previous).update(
            state=states.RUNNING,
            attempt=F("attempt") + 1,
            lease_token=uuid.uuid4(),
            lease_until=now + timedelta(seconds=lease_seconds),
            started_at=job.started_at or now,
            worker_id=worker_id,
            next_attempt_at=None,
            updated_at=now,
        )
        if updated != 1:  # cannot happen while the row lock is held
            return None
        job.refresh_from_db()
        emit(job, previous)
    log_state(job, "job_claimed", worker_id=worker_id)
    return job


# --- finishing a running job (lease-checked, row-locked) ------------------------------------

Decide = Callable[[Job, datetime], tuple[str, dict[str, Any]]]


def finish_running(job_id: uuid.UUID, lease_token: uuid.UUID | None, decide: Decide) -> Job | None:
    """Lock the RUNNING row (lease token must match), let ``decide`` pick the transition, apply it.

    Returns the updated job, or None when this worker no longer owns the job (result discarded).
    Locking the row also serialises against a concurrent cancel request, so ``cancel_requested``
    read here cannot go stale.
    """
    now = clock.now()
    with transaction.atomic():
        qs = Job.objects.select_for_update().filter(id=job_id, state=states.RUNNING)
        if lease_token is not None:
            qs = qs.filter(lease_token=lease_token)
        job = qs.first()
        if job is None:
            return None
        target, fields = decide(job, now)
        if not apply(job.id, states.RUNNING, target, **fields):
            return None
        job.refresh_from_db()
    log_state(job, f"job_{job.state.lower()}", error_code=(job.error or {}).get("code"))
    return job


def decide_success(summary: Mapping[str, Any]) -> Decide:
    def decide(job: Job, now: datetime) -> tuple[str, dict[str, Any]]:
        return states.SUCCESS, {
            **terminal_fields(now),
            "error": None,
            "review": None,
            "result_summary": dict(summary),
        }

    return decide


def decide_cancelled() -> Decide:
    def decide(job: Job, now: datetime) -> tuple[str, dict[str, Any]]:
        return states.CANCELLED, {**terminal_fields(now), "review": None}

    return decide


def decide_error(error: dict[str, Any], retryable: bool, retry_after: float = 0.0) -> Decide:
    """RETRYING while attempts remain (retryable only), else FAILED. A cancel request wins."""

    def decide(job: Job, now: datetime) -> tuple[str, dict[str, Any]]:
        if retryable and job.cancel_requested:
            return states.CANCELLED, {**terminal_fields(now), "error": error}
        if retryable and job.attempt < job.max_attempts:
            delay = max(retry.backoff_seconds(job.attempt), retry_after)
            return states.RETRYING, {
                "error": error,
                "next_attempt_at": now + timedelta(seconds=delay),
                "lease_token": None,
                "lease_until": None,
            }
        return states.FAILED, {**terminal_fields(now), "error": error}

    return decide


def decide_review(review: dict[str, Any]) -> Decide:
    def decide(job: Job, now: datetime) -> tuple[str, dict[str, Any]]:
        if job.cancel_requested:
            return states.CANCELLED, terminal_fields(now)
        return states.REVIEW_REQUIRED, {
            "review": review,
            "resolution": None,
            "cancel_requested": False,
            "lease_token": None,
            "lease_until": None,
            "next_attempt_at": None,
        }

    return decide


# --- stale lease recovery -------------------------------------------------------------------


def recover_expired() -> int:
    """Move ``RUNNING AND lease_until < now`` rows on (10.3 lease rules). Returns rows handled."""
    now = clock.now()
    ids = list(
        Job.objects.filter(state=states.RUNNING, lease_until__lt=now).values_list("id", flat=True)[
            :100
        ]
    )
    handled = 0
    for job_id in ids:
        with transaction.atomic():
            job = (
                Job.objects.select_for_update(skip_locked=True)
                .filter(id=job_id, state=states.RUNNING, lease_until__lt=now)
                .first()
            )
            if job is None:
                continue
            trace = job.trace_id
            error = error_dict(
                "A09_LEASE_EXPIRED",
                "작업을 실행하던 프로세스가 응답하지 않아 다시 시도합니다.",
                True,
                trace,
            )
            if job.cancel_requested:
                target, fields = states.CANCELLED, {**terminal_fields(now), "error": error}
            elif job.attempt < job.max_attempts:
                delay = retry.backoff_seconds(job.attempt)
                target, fields = (
                    states.RETRYING,
                    {
                        "error": error,
                        "next_attempt_at": now + timedelta(seconds=delay),
                        "lease_token": None,
                        "lease_until": None,
                    },
                )
            else:
                review = new_review(
                    "OUTCOME_UNKNOWN",
                    DEFAULT_REVIEW_OPTIONS["OUTCOME_UNKNOWN"],
                    "작업 결과를 확인할 수 없습니다. 다시 시도하거나 중단해 주세요.",
                    {},
                    now,
                )
                target, fields = (
                    states.REVIEW_REQUIRED,
                    {
                        "error": error,
                        "review": review,
                        "resolution": None,
                        "lease_token": None,
                        "lease_until": None,
                        "next_attempt_at": None,
                    },
                )
            if apply(job.id, states.RUNNING, target, **fields):
                handled += 1
                log_state(job, "job_lease_expired", error_code="A09_LEASE_EXPIRED", to=target)
    return handled
