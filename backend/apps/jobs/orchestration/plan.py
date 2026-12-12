"""``POST /posts/{id}/deletion-plan`` and the confirmation token (19.4). No external call."""

from __future__ import annotations

import hashlib
import secrets
import uuid
from datetime import timedelta
from typing import Any

from django.db import transaction

from apps.accounts.interfaces import connection_status
from apps.assets import interfaces as assets
from apps.drive import interfaces as drive
from apps.graph import interfaces as graph
from apps.jobs import clock
from apps.jobs import interfaces as jobs
from apps.jobs.orchestration.models import PostDeletionConfirm
from apps.posts import interfaces as posts
from apps.publish import interfaces as publish

TOKEN_TTL = timedelta(minutes=10)
_CONNECTION_STATES = {"NOT_CONNECTED", "CONNECTED", "REAUTH_REQUIRED", "ERROR"}


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _blocker(code: str, message: str, job_id: uuid.UUID | None) -> dict[str, Any]:
    return {"code": code, "message": message, "job_id": str(job_id) if job_id else None}


def _issue_token(owner_id: uuid.UUID, post_id: uuid.UUID, revision: int) -> tuple[str, str]:
    now = clock.now()
    token = secrets.token_urlsafe(32)
    expires = now + TOKEN_TTL
    with transaction.atomic():
        # A new plan invalidates every earlier token of the post; old rows are swept as well.
        PostDeletionConfirm.objects.filter(owner_id=owner_id, post_id=post_id).delete()
        PostDeletionConfirm.objects.filter(expires_at__lt=now - timedelta(days=1)).delete()
        PostDeletionConfirm.objects.create(
            owner_id=owner_id,
            post_id=post_id,
            revision=revision,
            token_hash=token_hash(token),
            expires_at=expires,
            created_at=now,
        )
    return token, expires.isoformat()


def build_plan(owner_id: uuid.UUID, post_id: uuid.UUID) -> dict[str, Any]:
    post = posts.authorized_post(owner_id, post_id, allow_trashed=True)  # 404 for foreign posts
    blockers: list[dict[str, Any]] = []
    if not post.trashed:
        blockers.append(
            _blocker("NOT_TRASHED", "휴지통에 있는 글만 영구 삭제할 수 있습니다.", None)
        )
    publishing = jobs.list_active_jobs(owner_id, post_id=post_id, kinds=["GITHUB_PUBLISH"])
    if publishing:
        blockers.append(
            _blocker("PUBLISH_ACTIVE", "이 글을 발행하는 작업이 진행 중입니다.", publishing[0].id)
        )
    deleting = jobs.list_active_jobs(owner_id, post_id=post_id, kinds=["POST_DELETE"])
    if deleting:
        blockers.append(
            _blocker("DELETE_ACTIVE", "이 글의 삭제 작업이 이미 진행 중입니다.", deleting[0].id)
        )

    # "resume": the deletion mark is set and no delete job is running; the mark only survives
    # past a failed job when the commit point was reached (19.5).
    resume = posts.post_purge_state(owner_id, post_id) is not None and not deleting
    files = drive.post_drive_files(owner_id, post_id)
    conn = connection_status(owner_id, "GOOGLE_DRIVE").status
    usage = assets.post_usage_summary(owner_id, post_id)
    synced = post.synced_revision is not None and post.synced_revision >= post.revision

    token: str | None = None
    expires_at: str | None = None
    if not blockers:
        token, expires_at = _issue_token(owner_id, post_id, post.revision)
    return {
        "post_id": str(post.id),
        "title": post.title,
        "revision": post.revision,
        "trashed": post.trashed,
        "unsynced": not synced and post.revision > 0,
        "resume": resume,
        "drive": {
            "files": "PRESENT" if files.present else "NONE",
            "connection_status": conn if conn in _CONNECTION_STATES else "ERROR",
            "version_count": files.version_count,
        },
        "publications": [p.to_dict() for p in publish.post_publications(owner_id, post_id)],
        "counts": {
            "relations": graph.post_relation_count(owner_id, post_id),
            "asset_usages": usage.asset_usages,
            "exclusive_assets": usage.exclusive_assets,
            "reference_links": usage.reference_links,
        },
        "blockers": blockers,
        "confirm_token": token,
        "expires_at": expires_at,
    }
