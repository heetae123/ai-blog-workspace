"""``GET /storage/drive/status`` (14.6): stored facts, reconciled with the job table per post."""

from __future__ import annotations

import uuid
from typing import Any

from django.db.models import Max

from apps.accounts.interfaces import connection_status, report_connection_result
from apps.drive import errors, roots
from apps.drive.adapters import get_adapter
from apps.drive.adapters.base import DriveError
from apps.drive.dto import DriveStatusView
from apps.drive.models import DrivePostFile, DriveRoot
from apps.jobs import interfaces as jobs
from apps.posts import interfaces as posts
from shared.errors import AppError

ACTIVE = ("PENDING", "RUNNING", "RETRYING")


def _folder(root: DriveRoot | None, label: str | None) -> dict[str, Any]:
    state = roots.folder_state(root, label)
    shown = roots.root_details(root)
    return {"state": state, **shown}


def probe(owner_id: uuid.UUID) -> None:
    """One live Drive call: account and root folder; updates folder state and connection state."""
    if connection_status(owner_id, "GOOGLE_DRIVE").status != "CONNECTED":
        return  # nothing to ask Drive with
    roots.check_account(owner_id)
    adapter = get_adapter(owner_id)
    try:
        account = adapter.about()
        root = DriveRoot.objects.filter(owner_id=owner_id).first()
        if root is not None and root.permission_id and root.permission_id != account.permission_id:
            raise errors.account_mismatch()
        if root is not None and root.folders_created:
            roots.live_root_state(adapter, root)
    except DriveError as exc:
        raise errors.to_app_error(exc, owner_id) from exc
    report_connection_result(owner_id, "GOOGLE_DRIVE", "OK")


def _job_state(owner_id: uuid.UUID, pf: DrivePostFile | None) -> jobs.JobView | None:
    if pf is None or pf.last_job_id is None:
        return None
    try:
        return jobs.get_job(pf.last_job_id, actor_id=owner_id)
    except AppError:
        return None


def post_state(post: posts.PostSummary, pf: DrivePostFile | None, job: jobs.JobView | None) -> str:
    """14.6 table, first match wins."""
    if post.revision == 0 or post.synced_revision == post.revision:
        return "SYNCED"
    if job is not None and job.state == "REVIEW_REQUIRED":
        return "REVIEW_REQUIRED"
    pending = (pf.pending_revision or 0) if pf else 0
    if pending > (post.synced_revision or 0) and (job is None or job.state in ACTIVE):
        return "SYNCING"
    if job is not None and job.state == "FAILED":
        return "FAILED"
    return "NOT_SYNCED"


def drive_status(
    owner_id: uuid.UUID, post_id: uuid.UUID | None = None, *, probe_live: bool = False
) -> DriveStatusView:
    post = posts.authorized_post(owner_id, post_id) if post_id else None
    if probe_live:
        probe(owner_id)
    connection = connection_status(owner_id, "GOOGLE_DRIVE")
    root = DriveRoot.objects.filter(owner_id=owner_id).first()
    mine = DrivePostFile.objects.filter(owner_id=owner_id)
    last_synced = mine.aggregate(latest=Max("verified_at"))["latest"]
    common: dict[str, Any] = {
        "connected": connection.connected,
        "connection_status": connection.status,
        "account_label": connection.account_label,
        "folder": _folder(root, connection.account_label),
        "last_checked_at": root.last_checked_at if root else None,
    }
    if post is None:
        overview = posts.sync_overview(owner_id)
        counts = {
            "posts": overview.posts,
            "synced": overview.posts - overview.unsynced,
            "unsynced": overview.unsynced,
            "syncing": mine.filter(sync_state="SYNCING").count(),
            "failed": mine.filter(sync_state="FAILED").count(),
            "review_required": mine.filter(sync_state="REVIEW_REQUIRED").count(),
        }
        if counts["review_required"]:
            state = "REVIEW_REQUIRED"
        elif counts["failed"]:
            state = "FAILED"
        elif counts["syncing"]:
            state = "SYNCING"
        elif counts["unsynced"]:
            state = "NOT_SYNCED"
        else:
            state = "SYNCED"
        return DriveStatusView(
            error_code=connection.error_code,
            state=state,
            last_synced_at=last_synced,
            counts=counts,
            **common,
        )
    pf = mine.filter(post_id=post.id).first()
    job = _job_state(owner_id, pf)
    state = post_state(post, pf, job)
    error_code = connection.error_code
    if error_code is None and state in ("FAILED", "REVIEW_REQUIRED"):
        failure = (job.error or {}).get("code") if job is not None else None
        error_code = str(failure) if failure else (pf.last_error_code if pf else "") or None
    return DriveStatusView(
        error_code=error_code,
        state=state,
        last_synced_at=pf.verified_at if pf else None,
        post_id=post.id,
        current_revision=post.revision,
        synced_revision=post.synced_revision,
        job_id=pf.last_job_id if pf else None,
        **common,
    )
