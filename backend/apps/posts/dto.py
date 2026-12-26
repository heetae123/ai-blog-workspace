"""Plain dataclasses returned by interfaces.py (other modules never see ORM rows)."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any
from uuid import UUID


def iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


@dataclass(frozen=True)
class PostSummary:
    """Same fields as the Post schema (without ``match``) plus ``owner_id``."""

    id: UUID
    owner_id: UUID
    title: str
    slug: str
    category_id: UUID | None
    tag_ids: tuple[UUID, ...]
    revision: int
    content_hash: str
    synced_revision: int | None
    published_revision: int | None
    editing_state: str
    favorite: bool
    archived: bool
    trashed: bool
    trashed_at: datetime | None
    created_at: datetime
    updated_at: datetime

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": str(self.id),
            "title": self.title,
            "slug": self.slug,
            "category_id": str(self.category_id) if self.category_id else None,
            "tag_ids": [str(t) for t in self.tag_ids],
            "revision": self.revision,
            "content_hash": self.content_hash,
            "synced_revision": self.synced_revision,
            "published_revision": self.published_revision,
            "editing_state": self.editing_state,
            "favorite": self.favorite,
            "archived": self.archived,
            "trashed": self.trashed,
            "trashed_at": iso(self.trashed_at),
            "created_at": iso(self.created_at),
            "updated_at": iso(self.updated_at),
        }


@dataclass(frozen=True)
class DocumentSnapshotData:
    """Same fields as the DocumentSnapshot schema."""

    post_id: UUID
    revision: int
    content_hash: str
    document: Mapping[str, Any]
    saved_at: datetime
    source: str  # DB | VERIFIED_CACHE | DRIVE
    verified_at: datetime | None = None
    recheck: str | None = None

    def to_dict(self) -> dict[str, Any]:
        body: dict[str, Any] = {
            "post_id": str(self.post_id),
            "revision": self.revision,
            "content_hash": self.content_hash,
            "document": dict(self.document),
            "saved_at": iso(self.saved_at),
            "source": self.source,
        }
        if self.verified_at is not None:
            body["verified_at"] = iso(self.verified_at)
        if self.recheck is not None:
            body["recheck"] = self.recheck
        return body


@dataclass(frozen=True)
class DraftAckData:
    """Same fields as the DraftAck schema."""

    post_id: UUID
    revision: int
    content_hash: str
    saved_at: datetime
    changed: bool

    def to_dict(self) -> dict[str, Any]:
        return {
            "post_id": str(self.post_id),
            "revision": self.revision,
            "content_hash": self.content_hash,
            "saved_at": iso(self.saved_at),
            "changed": self.changed,
        }


@dataclass(frozen=True)
class OriginalFile:
    """One Drive original (PostOriginal) ready to upload."""

    post_id: UUID
    revision: int
    content_hash: str
    file_sha256: str
    content: bytes
    title: str


@dataclass(frozen=True)
class ExternalRef:
    file_id: str
    file_sha256: str
    verified_at: datetime


@dataclass(frozen=True)
class SyncOverview:
    posts: int
    unsynced: int


@dataclass(frozen=True)
class MarkdownImportData:
    filename: str
    markdown: str
    idempotency_key: UUID
    category_id: UUID | None = None
    approved_source_hash: str | None = None
    title: str | None = None
    tag_ids: tuple[UUID, ...] = ()


@dataclass(frozen=True)
class ImportResultData:
    post: PostSummary
    source_hash: str
    converter_version: str
    warnings: tuple[Mapping[str, Any], ...] = field(default_factory=tuple)

    def to_dict(self) -> dict[str, Any]:
        return {
            "post": self.post.to_dict(),
            "source_hash": self.source_hash,
            "converter_version": self.converter_version,
            "warnings": [dict(w) for w in self.warnings],
        }


@dataclass(frozen=True)
class PostTextData:
    """The current title and body of a post as plain text in reading order (A13)."""

    post_id: UUID
    version: str  # the same as in ``post_versions()``
    title: str
    blocks: tuple[tuple[int, str], ...]  # (level of a heading 1 to 6, else 0; text)


@dataclass(frozen=True)
class PostMetaData:
    post_id: UUID
    revision: int
    title: str
    slug: str
    category_path: tuple[str, ...]
    tag_names: tuple[str, ...]
    created_at: datetime
    updated_at: datetime
