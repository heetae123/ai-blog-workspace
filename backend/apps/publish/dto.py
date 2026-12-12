"""Plain data of the public A07 contract (MODULE_CONTRACTS 17.8) and response bodies."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any
from uuid import UUID

from apps.publish import content
from apps.publish.models import PublishDestination, PublishEvent


def iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def destination_dict(d: PublishDestination) -> dict[str, Any]:
    return {
        "id": str(d.id),
        "owner": d.gh_owner,
        "repo": d.repo,
        "branch": d.branch,
        "posts_dir": d.posts_dir,
        "assets_dir": d.assets_dir,
        "mode": d.mode,
        "profile": d.profile,
        "active": d.active,
        "private": d.private,
        "html_url": content.repo_url(d),
        "verified_at": iso(d.verified_at),
        "created_at": iso(d.created_at),
    }


def event_dict(e: PublishEvent) -> dict[str, Any]:
    destination = e.destination
    return {
        "id": str(e.id),
        "post_id": str(e.post_id),
        "title": e.title,
        "destination_id": str(e.destination_id),
        "destination_label": e.destination_label,
        "operation": e.operation,
        "mode": e.mode,
        "outcome": e.outcome,
        "revision": e.revision,
        "path": e.path,
        "commit_sha": e.commit_sha or None,
        "pr_number": e.pr_number,
        "pr_url": content.pr_url(destination, e.pr_number),
        "file_url": content.file_url(destination, e.path),
        "job_id": str(e.job_id) if e.job_id else None,
        "error_code": e.error_code or None,
        "created_at": iso(e.created_at),
    }


@dataclass(frozen=True)
class PublishStatusView:
    """Same fields as the PublishStatus schema."""

    post_id: UUID
    title: str
    post_exists: bool
    destination_id: UUID | None
    state: str
    operation: str | None
    revision: int | None
    published_revision: int | None
    outdated: bool
    path: str | None
    file_url: str | None
    commit_sha: str | None
    pr_number: int | None
    pr_url: str | None
    pr_state: str | None
    job_id: UUID | None
    remote_state: str
    last_checked_at: datetime | None
    version_preserved: bool | None
    removable_paths: tuple[str, ...]
    other_destination_ids: tuple[UUID, ...]
    updated_at: datetime | None
    deployment_state: str = "NOT_APPLICABLE"

    def to_dict(self) -> dict[str, Any]:
        return {
            "post_id": str(self.post_id),
            "title": self.title,
            "post_exists": self.post_exists,
            "destination_id": str(self.destination_id) if self.destination_id else None,
            "state": self.state,
            "operation": self.operation,
            "revision": self.revision,
            "published_revision": self.published_revision,
            "outdated": self.outdated,
            "path": self.path,
            "file_url": self.file_url,
            "commit_sha": self.commit_sha,
            "pr_number": self.pr_number,
            "pr_url": self.pr_url,
            "pr_state": self.pr_state,
            "job_id": str(self.job_id) if self.job_id else None,
            "remote_state": self.remote_state,
            "last_checked_at": iso(self.last_checked_at),
            "version_preserved": self.version_preserved,
            "removable_paths": sorted(self.removable_paths),
            "other_destination_ids": sorted(str(i) for i in self.other_destination_ids),
            "deployment_state": self.deployment_state,
            "updated_at": iso(self.updated_at),
        }


@dataclass(frozen=True)
class PublishSummaryView:
    """Same fields as the PublishSummary schema."""

    connection_status: str
    destination: Mapping[str, Any] | None
    counts: Mapping[str, int]
    recent: tuple[Mapping[str, Any], ...] = field(default_factory=tuple)

    def to_dict(self) -> dict[str, Any]:
        return {
            "connection_status": self.connection_status,
            "destination": dict(self.destination) if self.destination else None,
            "counts": dict(self.counts),
            "recent": [dict(r) for r in self.recent],
        }
