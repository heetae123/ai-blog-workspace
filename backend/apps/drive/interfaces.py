"""Public A05 contract for other modules (C05-STORE, MODULE_CONTRACTS 14.9).

Other modules import only from here, never the models or services of apps.drive.
"""

from __future__ import annotations

import uuid
from typing import Literal

from apps.drive import assets, status, versions
from apps.drive.dto import DriveStatusView, PostDriveFiles, VersionView
from apps.jobs.interfaces import JobView
from apps.posts.interfaces import ExternalRef


def drive_status(
    owner_id: uuid.UUID, post_id: uuid.UUID | None = None, *, probe: bool = False
) -> DriveStatusView:
    """Connection (A10), folder and sync state; Drive is called only when ``probe`` is true."""
    return status.drive_status(owner_id, post_id, probe_live=probe)


def request_preserve_version(
    *,
    owner_id: uuid.UUID,
    post_id: uuid.UUID,
    revision: int,
    label: Literal["IMPORTANT", "PUBLISHED"],
    note: str | None = None,
    idempotency_key: uuid.UUID,
) -> JobView:
    """File a ``VERSION_PRESERVE`` job; the A07 publish flow uses it with ``PUBLISHED`` when a
    publish is accepted (14.9)."""
    return versions.request_preserve(
        owner_id, post_id, revision, label, note or "", idempotency_key
    )


def list_versions(owner_id: uuid.UUID, post_id: uuid.UUID) -> list[VersionView]:
    return versions.list_versions(owner_id, post_id)


def put_verified(
    *,
    owner_id: uuid.UUID,
    logical_id: str,
    content: bytes,
    expected_sha256: str,
    mime_type: str,
    prior_ref: ExternalRef | None = None,
) -> ExternalRef:
    return assets.put_verified(
        owner_id=owner_id,
        logical_id=logical_id,
        content=content,
        expected_sha256=expected_sha256,
        mime_type=mime_type,
        prior_ref=prior_ref,
    )


def get_verified(*, owner_id: uuid.UUID, ref: ExternalRef, max_bytes: int) -> bytes:
    return assets.get_verified(owner_id=owner_id, ref=ref, max_bytes=max_bytes)


def trash_verified(*, owner_id: uuid.UUID, ref: ExternalRef) -> None:
    assets.trash_verified(owner_id=owner_id, ref=ref)


def trash_post_files(*, owner_id: uuid.UUID, post_id: uuid.UUID) -> None:
    assets.trash_post_files(owner_id=owner_id, post_id=post_id)


def forget_post_files(*, owner_id: uuid.UUID, post_id: uuid.UUID) -> int:
    """S5: delete the post's A05 rows only (no Drive call). Returns the number of rows."""
    return assets.forget_post_files(owner_id=owner_id, post_id=post_id)


def post_drive_files(owner_id: uuid.UUID, post_id: uuid.UUID) -> PostDriveFiles:
    """S5 (deletion plan): file mapping present and number of preserved versions; DB only."""
    return assets.post_drive_files(owner_id, post_id)


__all__ = [
    "DriveStatusView",
    "ExternalRef",
    "PostDriveFiles",
    "VersionView",
    "drive_status",
    "forget_post_files",
    "get_verified",
    "list_versions",
    "post_drive_files",
    "put_verified",
    "request_preserve_version",
    "trash_post_files",
    "trash_verified",
]
