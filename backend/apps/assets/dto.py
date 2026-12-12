"""Plain data of the public A06 contract (MODULE_CONTRACTS 15.7)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal
from uuid import UUID


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


@dataclass(frozen=True)
class AssetView:
    """Same fields as the Asset schema plus ``owner_id``."""

    id: UUID
    owner_id: UUID
    title: str
    file_name: str
    kind: Literal["IMAGE", "FILE"]
    mime: str
    size: int
    hash: str
    width: int | None
    height: int | None
    state: str
    job_id: UUID | None
    inline: bool
    publishable: bool
    usage_count: int
    reference_count: int
    trashed: bool
    trashed_at: datetime | None
    created_at: datetime
    updated_at: datetime

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": str(self.id),
            "title": self.title,
            "file_name": self.file_name,
            "kind": self.kind,
            "mime": self.mime,
            "size": self.size,
            "hash": self.hash,
            "width": self.width,
            "height": self.height,
            "state": self.state,
            "job_id": str(self.job_id) if self.job_id else None,
            "inline": self.inline,
            "publishable": self.publishable,
            "usage_count": self.usage_count,
            "reference_count": self.reference_count,
            "trashed": self.trashed,
            "trashed_at": _iso(self.trashed_at),
            "created_at": _iso(self.created_at),
            "updated_at": _iso(self.updated_at),
        }


@dataclass(frozen=True)
class PublishAsset:
    asset_id: UUID
    kind: Literal["IMAGE", "FILE"]
    mime: str
    size: int
    sha256: str
    publish_name: str


@dataclass(frozen=True)
class ReferenceView:
    """Same fields as the Reference schema plus ``owner_id``."""

    id: UUID
    owner_id: UUID
    type: str
    title: str
    url: str | None
    asset_id: UUID | None
    drive_file_id: str | None
    source: str
    author: str
    note: str
    post_count: int
    created_at: datetime
    updated_at: datetime
    linked_at: datetime | None = None

    def to_dict(self) -> dict[str, Any]:
        body: dict[str, Any] = {
            "id": str(self.id),
            "type": self.type,
            "title": self.title,
            "url": self.url,
            "asset_id": str(self.asset_id) if self.asset_id else None,
            "drive_file_id": self.drive_file_id,
            "source": self.source,
            "author": self.author,
            "note": self.note,
            "post_count": self.post_count,
            "created_at": _iso(self.created_at),
            "updated_at": _iso(self.updated_at),
        }
        if self.linked_at is not None:
            body["linked_at"] = _iso(self.linked_at)
        return body


@dataclass(frozen=True)
class PostUsageSummary:
    asset_usages: int
    exclusive_assets: int
    reference_links: int
