"""A09-Core operations: enqueue, read, retry, cancel, resolve, list, summary, retention."""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import uuid
from collections.abc import Sequence
from datetime import datetime, timedelta
from typing import Any

from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from django.db.models import Count, OuterRef, Q, QuerySet, Subquery

from apps.jobs import clock, engine, states
from apps.jobs.errors import (
    decision_not_allowed,
    error_dict,
    invalid_state,
    kind_not_available,
    kind_not_client_requestable,
    review_stale,
    validation_failed,
)
from apps.jobs.interfaces import (
    CLIENT_REQUESTABLE_KINDS,
    Decision,
    JobKind,
    JobRequestData,
    JobView,
    QueueStats,
    Registration,
    get_registration,
    registered_periodic,
)
from apps.jobs.models import Job, PeriodicRun
from shared.errors import AppError, ErrorCode
from shared.trace import trace_id as trace_var

logger = logging.getLogger("apps.jobs.services")

SUCCESS_RETENTION = timedelta(days=30)  # SUCCESS, CANCELLED
FAILED_RETENTION = timedelta(days=90)
DEFAULT_PAGE_SIZE = 20
MAX_PAGE_SIZE = 100


def _not_found() -> AppError:
    return AppError.from_code(ErrorCode.NOT_FOUND)


# --- request normalisation ------------------------------------------------------------------


def normalize_request(request: JobRequestData) -> dict[str, Any]:
    """Canonical JSON of a request without its idempotency key (input of the replay hash)."""
    body: dict[str, Any] = {"kind": request.kind}
    if request.post_id is not None:
        body["post_id"] = str(request.post_id)
    if request.asset_id is not None:
        body["asset_id"] = str(request.asset_id)
    if request.revision is not None:
        body["revision"] = request.revision
    if request.content_hash is not None:
        body["content_hash"] = request.content_hash
    if request.destination_id is not None:
        body["destination_id"] = request.destination_id
    if request.approved_preview_hash is not None:
        body["approved_preview_hash"] = request.approved_preview_hash
    if request.approved_asset_ids:
        body["approved_asset_ids"] = sorted(str(a) for a in request.approved_asset_ids)
    if request.approved_paths:
        body["approved_paths"] = sorted(request.approved_paths)
    return body


def request_hash(normalized: dict[str, Any]) -> str:
    raw = json.dumps(normalized, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def request_from_job(job: Job) -> JobRequestData:
    body = job.request
    return JobRequestData(
        kind=body["kind"],
        idempotency_key=job.idempotency_key,
        post_id=uuid.UUID(body["post_id"]) if "post_id" in body else None,
        asset_id=uuid.UUID(body["asset_id"]) if "asset_id" in body else None,
        revision=body.get("revision"),
        content_hash=body.get("content_hash"),
        destination_id=body.get("destination_id"),
        approved_preview_hash=body.get("approved_preview_hash"),
        approved_asset_ids=tuple(uuid.UUID(a) for a in body.get("approved_asset_ids", [])),
        approved_paths=tuple(body.get("approved_paths", [])),
    )


def validate_shape(request: JobRequestData) -> None:
    """Required field combinations per kind (MODULE_CONTRACTS 4). Ownership checks are the
    registered validator's job."""
    missing: list[str] = []
    kind = request.kind
    if kind in (
        "DRIVE_SYNC",
        "GITHUB_PUBLISH",
        "VERSION_RESTORE",
        "VERSION_PRESERVE",
        "POST_DELETE",
    ):
        if request.post_id is None:
            missing.append("post_id")
        if request.revision is None:
            missing.append("revision")
    if kind == "ASSET_UPLOAD" and request.asset_id is None:
        missing.append("asset_id")
    if kind == "GITHUB_PUBLISH":
        if not request.destination_id:
            missing.append("destination_id")
        if not request.approved_preview_hash:
            missing.append("approved_preview_hash")
    if kind == "GITHUB_UNPUBLISH":
        if request.post_id is None:
            missing.append("post_id")
        if not request.destination_id:
            missing.append("destination_id")
        if not request.approved_paths:
            missing.append("approved_paths")
    if missing:
        raise validation_failed({name: ["이 종류의 작업에는 필수입니다."] for name in missing})


# --- views ----------------------------------------------------------------------------------


def _earlier_active_id() -> Subquery:
    earlier = (
        Job.objects.filter(
            concurrency_key=OuterRef("concurrency_key"), state__in=states.ACTIVE_STATES
        )
        .filter(
            Q(created_at__lt=OuterRef("created_at"))
            | Q(created_at=OuterRef("created_at"), id__lt=OuterRef("id"))
        )
        .order_by("created_at", "id")
        .values("id")[:1]
    )
    return Subquery(earlier)


def _queryset() -> QuerySet[Job]:
    return Job.objects.annotate(blocked_by_id=_earlier_active_id()).prefetch_related("step_records")


def _is_admin(user_id: uuid.UUID) -> bool:
    role = get_user_model().objects.filter(pk=user_id).values_list("role", flat=True).first()
    return role == "ADMIN"


def build_view(job: Job, *, viewer_id: uuid.UUID) -> JobView:
    is_owner = job.owner_id == viewer_id
    actions = tuple(states.allowed_actions(job.state)) if is_owner else ()
    steps = tuple(
        {
            "name": s.name,
            "state": s.state,
            "attempt": s.attempt,
            "finished_at": s.finished_at.isoformat(),
        }
        for s in sorted(job.step_records.all(), key=lambda s: (s.finished_at, s.pk))
    )
    blocked = getattr(job, "blocked_by_id", None) if job.state == states.PENDING else None
    return JobView(
        id=job.id,
        kind=job.kind,
        state=job.state,
        owner_id=job.owner_id,
        attempt=job.attempt,
        max_attempts=job.max_attempts,
        steps=steps,
        retryable="RETRY" in actions,
        allowed_actions=actions,
        cancel_requested=job.cancel_requested,
        created_at=job.created_at,
        started_at=job.started_at,
        finished_at=job.finished_at,
        next_attempt_at=job.next_attempt_at,
        updated_at=job.updated_at,
        post_id=job.post_id,
        asset_id=job.asset_id,
        revision=job.revision,
        destination_id=job.destination_id,
        step=job.step or None,
        error=job.error,
        review=job.review if job.state == states.REVIEW_REQUIRED else None,
        blocked_by=blocked,
        trace_id=job.trace_id or None,
    )


def _reload(job_id: uuid.UUID) -> Job:
    return _queryset().get(id=job_id)


def _load(job_id: uuid.UUID, actor_id: uuid.UUID, *, act: bool) -> Job:
    """Job visible to the actor. Others' jobs are 404 (no existence leak); an ADMIN may read any
    job but not act on it (403)."""
    job = _queryset().filter(id=job_id).first()
    if job is None:
        raise _not_found()
    if job.owner_id != actor_id:
        if not _is_admin(actor_id):
            raise _not_found()
        if act:
            logger.warning(
                "job.admin_action",
                extra={"action": "job.admin_action", "job_id": str(job_id), "path": "denied"},
            )
            raise AppError.from_code(ErrorCode.PERMISSION_DENIED)
    return job


def get_job(job_id: uuid.UUID, *, actor_id: uuid.UUID) -> JobView:
    return build_view(_load(job_id, actor_id, act=False), viewer_id=actor_id)


# --- enqueue --------------------------------------------------------------------------------


def _check_kind(kind: str, origin: str) -> Registration:
    if origin == "client" and kind not in CLIENT_REQUESTABLE_KINDS:
        raise kind_not_client_requestable(kind)
    reg = get_registration(kind)
    if reg is None:
        raise kind_not_available(kind)
    if origin == "client" and not reg.client_requestable:
        raise kind_not_client_requestable(kind)
    return reg


def _replay(existing: Job, digest: str, viewer_id: uuid.UUID) -> JobView:
    if existing.request_hash != digest:
        raise AppError.from_code(ErrorCode.DUPLICATE_REQUEST)
    return build_view(_reload(existing.id), viewer_id=viewer_id)


def _supersede(reg: Registration, ckey: str, trace: str) -> None:
    now = clock.now()
    error = error_dict(
        "A09_SUPERSEDED", "같은 대상의 더 새 작업으로 대체되어 취소되었습니다.", False, trace
    )
    for state in (states.PENDING, states.RETRYING):
        ids = list(
            Job.objects.filter(concurrency_key=ckey, kind=reg.kind, state=state).values_list(
                "id", flat=True
            )
        )
        for job_id in ids:
            engine.apply(
                job_id,
                state,
                states.CANCELLED,
                error=error,
                updated_at=now,
                **engine.terminal_fields(now),
            )


def enqueue(
    request: JobRequestData,
    *,
    owner_id: uuid.UUID,
    origin: str = "internal",
    dedupe_key: str | None = None,
    trace_id: str | None = None,
) -> JobView:
    reg = _check_kind(request.kind, origin)
    normalized = normalize_request(request)
    digest = request_hash(normalized)
    trace = (trace_id or trace_var.get() or uuid.uuid4().hex)[:64]

    with transaction.atomic():
        existing = Job.objects.filter(
            owner_id=owner_id, idempotency_key=request.idempotency_key
        ).first()
        if existing is not None:
            return _replay(existing, digest, owner_id)
        validate_shape(request)
        if reg.validate is not None:
            reg.validate(request, owner_id)
        if dedupe_key:
            dup = Job.objects.filter(
                owner_id=owner_id, dedupe_key=dedupe_key, state__in=states.ACTIVE_STATES
            ).first()
            if dup is not None:
                return build_view(_reload(dup.id), viewer_id=owner_id)
        ckey = reg.concurrency_key(request) if reg.concurrency_key else None
        if reg.supersede_pending and ckey:
            _supersede(reg, ckey, trace)
        try:
            with transaction.atomic():
                job = Job.objects.create(
                    owner_id=owner_id,
                    kind=request.kind,
                    state=states.PENDING,
                    request=normalized,
                    request_hash=digest,
                    idempotency_key=request.idempotency_key,
                    dedupe_key=dedupe_key or None,
                    concurrency_key=ckey,
                    post_id=request.post_id,
                    asset_id=request.asset_id,
                    revision=request.revision,
                    destination_id=request.destination_id,
                    max_attempts=reg.max_attempts,
                    trace_id=trace,
                )
                engine.emit(job, None)
        except IntegrityError:
            # A concurrent enqueue won the unique index: return what it created.
            winner = Job.objects.filter(
                owner_id=owner_id, idempotency_key=request.idempotency_key
            ).first()
            if winner is not None:
                return _replay(winner, digest, owner_id)
            if dedupe_key:
                dup = Job.objects.filter(
                    owner_id=owner_id, dedupe_key=dedupe_key, state__in=states.ACTIVE_STATES
                ).first()
                if dup is not None:
                    return build_view(_reload(dup.id), viewer_id=owner_id)
            raise
    return build_view(_reload(job.id), viewer_id=owner_id)


# --- retry / cancel / resolve ---------------------------------------------------------------


def retry(job_id: uuid.UUID, *, actor_id: uuid.UUID) -> JobView:
    job = _load(job_id, actor_id, act=True)
    if job.state != states.FAILED:
        raise invalid_state(job.state)
    try:
        with transaction.atomic():
            done = engine.apply(
                job.id,
                states.FAILED,
                states.PENDING,
                attempt=0,
                finished_at=None,
                next_attempt_at=None,
                resolution=None,
                cancel_requested=False,
            )
    except IntegrityError as exc:  # an active job already holds this dedupe key
        raise AppError.from_code(ErrorCode.DUPLICATE_REQUEST) from exc
    if not done:
        raise invalid_state(_reload(job_id).state)
    return build_view(_reload(job_id), viewer_id=actor_id)


def cancel(job_id: uuid.UUID, *, actor_id: uuid.UUID) -> JobView:
    job = _load(job_id, actor_id, act=True)
    for _ in range(5):
        now = clock.now()
        if job.state in (states.PENDING, states.RETRYING, states.REVIEW_REQUIRED):
            if engine.apply(
                job.id,
                job.state,
                states.CANCELLED,
                review=None,
                **engine.terminal_fields(now),
            ):
                return build_view(_reload(job_id), viewer_id=actor_id)
        elif job.state == states.RUNNING:
            # Locked rows are re-evaluated by Postgres: a finishing worker wins, we re-read.
            if Job.objects.filter(id=job.id, state=states.RUNNING).update(
                cancel_requested=True, updated_at=now
            ):
                return build_view(_reload(job_id), viewer_id=actor_id)
        else:
            raise invalid_state(job.state)
        job = _reload(job_id)
    raise invalid_state(job.state)


def _resolve_digest(decision: str, token: str) -> str:
    return hashlib.sha256(f"{decision}\n{token}".encode()).hexdigest()


def resolve(
    job_id: uuid.UUID,
    *,
    actor_id: uuid.UUID,
    decision: Decision,
    review_token: str,
    idempotency_key: uuid.UUID,
) -> JobView:
    job = _load(job_id, actor_id, act=True)
    digest = _resolve_digest(decision, review_token)
    if job.resolve_key == idempotency_key:
        if job.resolve_hash == digest:
            return build_view(job, viewer_id=actor_id)
        raise AppError.from_code(ErrorCode.DUPLICATE_REQUEST)
    if job.state != states.REVIEW_REQUIRED or not job.review:
        raise invalid_state(job.state)
    if job.review.get("token") != review_token:
        raise review_stale()
    options: list[str] = list(job.review.get("options", []))
    if decision not in options:
        raise decision_not_allowed(decision, options)

    now = clock.now()
    resolution = {
        "decision": decision,
        "resolved_by": str(actor_id),
        "resolved_at": now.isoformat(),
    }
    common: dict[str, Any] = {
        "review": None,
        "resolution": resolution,
        "resolve_key": idempotency_key,
        "resolve_hash": digest,
    }
    with transaction.atomic():
        locked = Job.objects.select_for_update().filter(id=job.id).first()
        if locked is None or locked.state != states.REVIEW_REQUIRED:
            raise invalid_state(locked.state if locked else states.CANCELLED)
        if (locked.review or {}).get("token") != review_token:
            raise review_stale()
        if decision == "ABORT":
            engine.apply(
                job.id,
                states.REVIEW_REQUIRED,
                states.CANCELLED,
                **common,
                **engine.terminal_fields(now),
            )
        else:
            engine.apply(
                job.id,
                states.REVIEW_REQUIRED,
                states.PENDING,
                attempt=0,
                next_attempt_at=None,
                cancel_requested=False,
                **common,
            )
    return build_view(_reload(job_id), viewer_id=actor_id)


# --- listing and summary --------------------------------------------------------------------


def _encode_cursor(job: Job) -> str:
    raw = f"{job.created_at.isoformat()}|{job.id}"
    return base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")


def _decode_cursor(cursor: str) -> tuple[datetime, uuid.UUID]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        stamp, ident = base64.urlsafe_b64decode(padded.encode()).decode().split("|")
        return datetime.fromisoformat(stamp), uuid.UUID(ident)
    except (ValueError, UnicodeDecodeError) as exc:
        raise validation_failed({"cursor": ["올바르지 않은 cursor입니다."]}) from exc


def _scoped_jobs(actor_id: uuid.UUID, scope: str, post_id: uuid.UUID | None) -> QuerySet[Job]:
    qs = _queryset()
    if scope == "all":
        if not _is_admin(actor_id):
            raise AppError.from_code(ErrorCode.PERMISSION_DENIED)
    else:
        qs = qs.filter(owner_id=actor_id)
    if post_id:
        qs = qs.filter(post_id=post_id)
    return qs


def job_breakdown(
    *, actor_id: uuid.UUID, scope: str, post_id: uuid.UUID | None
) -> list[dict[str, Any]]:
    """Unpaged cross-tab for the visible owner/post scope, before interactive filters."""
    qs = _scoped_jobs(actor_id, scope, post_id)
    rows = qs.order_by().values("state", "kind").annotate(count=Count("id"))
    return [dict(r) for r in rows]


def list_jobs(
    *,
    actor_id: uuid.UUID,
    scope: str = "mine",
    state: str | None = None,
    kind: str | None = None,
    post_id: uuid.UUID | None = None,
    cursor: str | None = None,
    limit: int = DEFAULT_PAGE_SIZE,
) -> tuple[list[JobView], str | None]:
    qs = _scoped_jobs(actor_id, scope, post_id)
    if state:
        qs = qs.filter(state=state)
    if kind:
        qs = qs.filter(kind=kind)
    if cursor:
        created, ident = _decode_cursor(cursor)
        qs = qs.filter(Q(created_at__lt=created) | Q(created_at=created, id__lt=ident))
    rows = list(qs.order_by("-created_at", "-id")[: limit + 1])
    page = rows[:limit]
    next_cursor = _encode_cursor(page[-1]) if len(rows) > limit and page else None
    return [build_view(j, viewer_id=actor_id) for j in page], next_cursor


def summary(*, actor_id: uuid.UUID) -> dict[str, Any]:
    now = clock.now()
    mine = Job.objects.filter(owner_id=actor_id)
    return {
        "active": mine.filter(state__in=[states.PENDING, states.RUNNING, states.RETRYING]).count(),
        "failed": mine.filter(state=states.FAILED, finished_at__gte=now - FAILED_RETENTION).count(),
        "review_required": mine.filter(state=states.REVIEW_REQUIRED).count(),
        "generated_at": now.isoformat(),
    }


# --- retention ------------------------------------------------------------------------------


def purge_expired() -> int:
    """Delete SUCCESS/CANCELLED older than 30 days and FAILED older than 90 days (with steps).
    REVIEW_REQUIRED and active jobs are never deleted."""
    now = clock.now()
    _, per_model = Job.objects.filter(
        Q(
            state__in=[states.SUCCESS, states.CANCELLED],
            finished_at__lt=now - SUCCESS_RETENTION,
        )
        | Q(state=states.FAILED, finished_at__lt=now - FAILED_RETENTION)
    ).delete()
    return per_model.get("jobs.Job", 0)


# --- S5 additions (19.7) --------------------------------------------------------------------


def list_active_jobs(
    owner_id: uuid.UUID, *, post_id: uuid.UUID, kinds: Sequence[JobKind] | None = None
) -> list[JobView]:
    qs = _queryset().filter(owner_id=owner_id, post_id=post_id, state__in=states.ACTIVE_STATES)
    if kinds:
        qs = qs.filter(kind__in=list(kinds))
    return [build_view(j, viewer_id=owner_id) for j in qs.order_by("created_at", "id")]


def queue_stats() -> QueueStats:
    counts = {row["state"]: row["n"] for row in Job.objects.values("state").annotate(n=Count("id"))}
    oldest = (
        Job.objects.filter(state=states.PENDING)
        .order_by("created_at")
        .values_list("created_at", flat=True)
    ).first()
    waited = max(0, int((clock.now() - oldest).total_seconds())) if oldest else None
    return QueueStats(
        pending=counts.get(states.PENDING, 0),
        running=counts.get(states.RUNNING, 0),
        retrying=counts.get(states.RETRYING, 0),
        review_required=counts.get(states.REVIEW_REQUIRED, 0),
        failed=counts.get(states.FAILED, 0),
        oldest_pending_seconds=waited,
    )


def run_due_periodic(limit: int = 1) -> list[str]:
    """Run up to ``limit`` due periodic tasks. The last-run time is claimed with a conditional
    UPDATE, so concurrent workers never run the same period twice. Exceptions are logged."""
    ran: list[str] = []
    for name, (fn, every) in sorted(registered_periodic().items()):
        if len(ran) >= limit:
            break
        now = clock.now()
        PeriodicRun.objects.get_or_create(
            name=name, defaults={"last_run_at": now - timedelta(seconds=every + 1)}
        )
        claimed = PeriodicRun.objects.filter(
            name=name, last_run_at__lte=now - timedelta(seconds=every)
        ).update(last_run_at=now)
        if not claimed:
            continue
        ran.append(name)
        try:
            fn()
        except Exception:
            logger.exception("periodic_failed", extra={"action": "periodic_failed", "path": name})
    return ran


__all__ = [
    "build_view",
    "cancel",
    "enqueue",
    "get_job",
    "list_active_jobs",
    "list_jobs",
    "purge_expired",
    "queue_stats",
    "request_from_job",
    "resolve",
    "retry",
    "run_due_periodic",
    "summary",
]
