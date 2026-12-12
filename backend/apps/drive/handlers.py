"""Job registration and the ``DRIVE_SYNC`` executor/validator (14.5)."""

from __future__ import annotations

import uuid

from apps.drive import roots
from apps.drive.models import DrivePostFile
from apps.drive.sync import MAX_ATTEMPTS, SyncRun, guarded, save, start_run
from apps.drive.versions import (
    handle_version_preserve,
    handle_version_restore,
    validate_version_preserve,
    validate_version_restore,
)
from apps.jobs import interfaces as jobs
from apps.jobs.interfaces import Done, JobContext, JobKind, JobRequestData, NeedsReview
from apps.posts import interfaces as posts
from shared.errors import AppError

_TERMINAL = ("FAILED", "CANCELLED", "SUCCESS")


def concurrency_key(request: JobRequestData) -> str | None:
    return f"post:{request.post_id}:drive" if request.post_id else None


def validate_drive_sync(request: JobRequestData, owner_id: uuid.UUID) -> None:
    """Intake check (no external call): owner, connection, account, then A03's ``prepare_sync``
    (current revision, pin, schedule mark) and the post's sync state."""
    assert request.post_id is not None and request.revision is not None
    post = posts.authorized_post(owner_id, request.post_id)
    roots.ensure_usable(owner_id)
    posts.prepare_sync(owner_id, post.id, request.revision, request.content_hash)
    pf = roots.post_file(owner_id, post.id)
    fields: dict[str, object] = {
        "pending_revision": max(pf.pending_revision or 0, request.revision)
    }
    last_state = _last_job_state(owner_id, pf)
    if last_state in _TERMINAL:
        fields["last_job_id"] = None  # a finished job no longer describes this post
    if last_state != "REVIEW_REQUIRED":
        fields["sync_state"] = "SYNCING"
    save(pf, **fields)


def _last_job_state(owner_id: uuid.UUID, pf: DrivePostFile) -> str | None:
    if pf.last_job_id is None:
        return None
    try:
        return jobs.get_job(pf.last_job_id, actor_id=owner_id).state
    except AppError:
        return "CANCELLED"  # purged by retention


def handle_drive_sync(ctx: JobContext) -> Done | NeedsReview:
    assert ctx.request.post_id is not None and ctx.request.revision is not None
    post_id, revision = ctx.request.post_id, ctx.request.revision
    start_run(ctx, post_id)
    return guarded(ctx, post_id, lambda: SyncRun(ctx, post_id, revision).run())


def register_handlers() -> None:
    """Register the three Drive executors with A09 (idempotent for repeated ``ready()``)."""
    specs: list[tuple[JobKind, object, object, bool, bool]] = [
        ("DRIVE_SYNC", handle_drive_sync, validate_drive_sync, True, True),
        ("VERSION_PRESERVE", handle_version_preserve, validate_version_preserve, False, False),
        ("VERSION_RESTORE", handle_version_restore, validate_version_restore, False, False),
    ]
    for kind, handler, validate, client_requestable, supersede in specs:
        if jobs.get_registration(kind) is not None:
            continue
        jobs.register_handler(
            kind,
            handler,  # type: ignore[arg-type]
            validate=validate,  # type: ignore[arg-type]
            concurrency_key=concurrency_key,
            client_requestable=client_requestable,
            supersede_pending=supersede,
            max_attempts=MAX_ATTEMPTS,
        )
