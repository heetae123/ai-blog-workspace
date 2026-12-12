"""``GET /posts/{id}/drive/remote`` (14.7): the Drive original, read live, nothing changed."""

from __future__ import annotations

import uuid
from typing import Any

from django.utils import timezone

from apps.drive import errors, roots
from apps.drive.adapters import get_adapter
from apps.drive.adapters.base import DriveError, DriveNotFound
from apps.drive.models import DrivePostFile
from apps.drive.sync import read_remote, remote_sha256
from apps.posts import interfaces as posts

MAX_DRIVE_REVISIONS = 20


def read_drive_remote(owner_id: uuid.UUID, post_id: uuid.UUID) -> dict[str, Any]:
    posts.authorized_post(owner_id, post_id)
    roots.ensure_usable(owner_id)
    pf = DrivePostFile.objects.filter(owner_id=owner_id, post_id=post_id).first()
    body: dict[str, Any] = {
        "post_id": str(post_id),
        "state": "NOT_CREATED",
        "file_id": None,
        "modified_at": None,
        "size_bytes": None,
        "matches_synced": False,
        "revision": None,
        "content_hash": None,
        "title": None,
        "drive_revisions": [],
        "fetched_at": timezone.now().isoformat(),
    }
    if pf is None or not pf.file_created or not pf.file_id:
        return body
    adapter = get_adapter(owner_id)
    body["file_id"] = pf.file_id
    try:
        try:
            remote = adapter.get_file(pf.file_id)
        except DriveNotFound:
            body["state"] = "MISSING"
            return body
        body["modified_at"] = remote.modified_time.isoformat()
        body["size_bytes"] = remote.size
        if remote.trashed:
            body["state"] = "TRASHED"
            return body
        body["matches_synced"] = bool(pf.file_sha256) and (
            remote_sha256(adapter, remote) == pf.file_sha256
        )
        info = read_remote(adapter, remote, post_id)
        if info.parseable and info.parsed is not None:
            body.update(
                state="PRESENT",
                revision=info.parsed.revision,
                content_hash=info.parsed.content_hash,
                title=info.parsed.title[:250],
                document=dict(info.parsed.document),
            )
        else:
            body["state"] = "UNREADABLE"
        body["drive_revisions"] = _revisions(adapter, pf.file_id)
    except DriveError as exc:
        raise errors.to_app_error(exc, owner_id) from exc
    return body


def _revisions(adapter: Any, file_id: str) -> list[dict[str, Any]]:
    try:
        revisions, _ = adapter.list_revisions(file_id)
    except DriveError:
        return []  # informational only
    newest = sorted(revisions, key=lambda r: r.modified_time, reverse=True)
    return [
        {"id": r.id, "modified_at": r.modified_time.isoformat(), "size_bytes": r.size}
        for r in newest[:MAX_DRIVE_REVISIONS]
    ]
