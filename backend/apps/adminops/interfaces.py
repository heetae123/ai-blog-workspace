"""A11 public port (C11-OBS, MODULE_CONTRACTS 20.6). Other modules import only from here."""

from __future__ import annotations

from typing import Literal
from uuid import UUID

Severity = Literal["INFO", "WARNING", "ERROR"]
NotificationKind = Literal["JOB_FAILED", "JOB_REVIEW", "JOB_DONE", "BACKUP", "SYSTEM"]


def notify(
    owner_id: UUID,
    *,
    kind: NotificationKind,
    severity: Severity,
    title: str,
    body: str,
    target: str | None = None,
    job_id: UUID | None = None,
    dedupe_key: str | None = None,
) -> UUID | None:
    """Create a notification. Returns None (nothing created) when the same
    ``(owner, dedupe_key)`` exists. ``target`` must be a same-origin path starting with ``/``
    (otherwise ``ValueError``). Joins the caller's transaction."""
    from apps.adminops import notifications

    return notifications.create(
        owner_id,
        kind=kind,
        severity=severity,
        title=title,
        body=body,
        target=target,
        job_id=job_id,
        dedupe_key=dedupe_key,
    )


def notify_admins(
    *,
    kind: NotificationKind,
    severity: Severity,
    title: str,
    body: str,
    target: str | None = None,
    dedupe_key: str | None = None,
) -> int:
    """``notify`` for every active ADMIN. Returns how many notifications were created."""
    from apps.adminops import notifications

    return notifications.create_for_admins(
        kind=kind,
        severity=severity,
        title=title,
        body=body,
        target=target,
        dedupe_key=dedupe_key,
    )


def unread_count(owner_id: UUID) -> int:
    from apps.adminops import notifications

    return notifications.unread_count(owner_id)
