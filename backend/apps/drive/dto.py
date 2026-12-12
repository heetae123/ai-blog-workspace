"""Plain dataclasses returned by ``interfaces.py`` (other modules never see ORM rows)."""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any


def iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


@dataclass(frozen=True)
class DriveStatusView:
    """Same fields as the DriveStatus schema; ``post_id`` set means a post-level status."""

    connected: bool
    connection_status: str
    error_code: str | None
    account_label: str | None
    folder: dict[str, Any]
    state: str
    last_checked_at: datetime | None
    last_synced_at: datetime | None
    counts: dict[str, int] | None = None
    post_id: uuid.UUID | None = None
    current_revision: int | None = None
    synced_revision: int | None = None
    job_id: uuid.UUID | None = None

    def to_dict(self) -> dict[str, Any]:
        body: dict[str, Any] = {
            "connected": self.connected,
            "connection_status": self.connection_status,
            "error_code": self.error_code,
            "account_label": self.account_label,
            "folder": dict(self.folder),
            "state": self.state,
            "last_checked_at": iso(self.last_checked_at),
            "last_synced_at": iso(self.last_synced_at),
        }
        if self.post_id is None:
            body["counts"] = dict(self.counts or {})
        else:
            body["post_id"] = str(self.post_id)
            body["current_revision"] = self.current_revision
            body["synced_revision"] = self.synced_revision
            body["job_id"] = str(self.job_id) if self.job_id else None
        return body


@dataclass(frozen=True)
class VersionView:
    """Same fields as the Version schema."""

    revision: int
    content_hash: str
    labels: tuple[str, ...]
    title: str
    size_bytes: int
    created_at: datetime
    note: str = ""

    def to_dict(self) -> dict[str, Any]:
        body: dict[str, Any] = {
            "revision": self.revision,
            "content_hash": self.content_hash,
            "labels": list(self.labels),
            "title": self.title,
            "size_bytes": self.size_bytes,
            "created_at": iso(self.created_at),
        }
        if self.note:
            body["note"] = self.note
        return body


@dataclass(frozen=True)
class JobIntentData:
    label: str = ""
    note: str = ""
    base_revision: int | None = None
    preserve_current: bool = True
    extra: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class PostDriveFiles:
    """What A05 keeps for one post (S5 deletion plan): a file mapping and preserved versions."""

    present: bool
    version_count: int
