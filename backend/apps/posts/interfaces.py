"""Public A03 contract for other modules (C03-DRAFT, C03-POST, C03-IMPORT; MODULE_CONTRACTS 13.10).

Other modules import only from here, never the models or services of apps.posts.
"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any, Literal

from apps.posts import core, drafts, imports, listing, sync, taxonomy, texts
from apps.posts import posts as post_ops
from apps.posts.dto import (
    DocumentSnapshotData,
    DraftAckData,
    ExternalRef,
    ImportResultData,
    MarkdownImportData,
    OriginalFile,
    PostMetaData,
    PostSummary,
    PostTextData,
    SyncOverview,
)
from apps.posts.errors import post_trashed
from apps.posts.models import Category, Post
from apps.posts.registry import (
    AssetUsageSink,
    OriginalStore,
    UsageOrigin,
    register_asset_usage_sink,
    register_original_store,
)

# --- queries ---------------------------------------------------------------------------------


def authorized_post(
    owner_id: uuid.UUID, post_id: uuid.UUID, *, allow_trashed: bool = True
) -> PostSummary:
    """NOT_FOUND for a missing or foreign post; A03_POST_TRASHED when trash is not allowed."""
    post = core.owned_post(owner_id, post_id)
    if post.trashed and not allow_trashed:
        raise post_trashed()
    return core.summary(post)


def list_post_summaries(
    owner_id: uuid.UUID,
    *,
    post_ids: Sequence[uuid.UUID] | None = None,
    include_trashed: bool = False,
) -> list[PostSummary]:
    queryset = Post.objects.filter(owner_id=owner_id)
    if post_ids is not None:
        queryset = queryset.filter(id__in=list(post_ids))
    if not include_trashed:
        queryset = queryset.filter(trashed=False)
    return core.summaries(list(queryset.order_by("-updated_at", "-id")))


def search_posts(owner_id: uuid.UUID, q: str, *, limit: int = 20) -> list[PostSummary]:
    return listing.search_summaries(owner_id, q, limit)


def read_document(
    owner_id: uuid.UUID, post_id: uuid.UUID, *, recheck: bool = False
) -> DocumentSnapshotData:
    return drafts.read_document(owner_id, post_id, recheck=recheck)


def read_snapshot(
    owner_id: uuid.UUID, post_id: uuid.UUID, revision: int
) -> DocumentSnapshotData | None:
    return drafts.read_snapshot(owner_id, post_id, revision)


def post_asset_ids(owner_id: uuid.UUID, post_id: uuid.UUID) -> tuple[uuid.UUID, ...]:
    return drafts.post_asset_ids(owner_id, post_id)


def sync_overview(owner_id: uuid.UUID) -> SyncOverview:
    return drafts.sync_overview(owner_id)


def read_post_meta(owner_id: uuid.UUID, post_id: uuid.UUID) -> PostMetaData:
    post = core.owned_post(owner_id, post_id)
    category = None
    if post.category_id is not None:
        category = Category.objects.select_related("parent").get(id=post.category_id)
    return PostMetaData(
        post_id=post.id,
        revision=post.revision,
        title=post.title,
        slug=post.slug,
        category_path=core.category_path(category),
        tag_names=tuple(t.name for t in core.tags_of(post)),
        created_at=post.created_at,
        updated_at=post.updated_at,
    )


def category_scope(owner_id: uuid.UUID, category_id: uuid.UUID) -> tuple[uuid.UUID, ...]:
    return taxonomy.category_scope(owner_id, category_id)


def post_versions(owner_id: uuid.UUID) -> list[tuple[uuid.UUID, str]]:
    """Every post outside the trash, the latest first, with a mark that is another one whenever
    its title or body has changed (A13)."""
    return texts.versions(owner_id)


def read_post_texts(owner_id: uuid.UUID, post_ids: Sequence[uuid.UUID]) -> list[PostTextData]:
    """Title and body of these posts as they are now, as plain text (A13). Without those that are
    in the trash, gone or foreign. Never asks Drive."""
    return texts.read(owner_id, post_ids)


# --- changes ---------------------------------------------------------------------------------


def write_draft(
    owner_id: uuid.UUID,
    post_id: uuid.UUID,
    *,
    base_revision: int,
    document: Mapping[str, Any],
    idempotency_key: uuid.UUID,
) -> DraftAckData:
    return drafts.write_draft(
        owner_id,
        post_id,
        base_revision=base_revision,
        document=document,
        idempotency_key=idempotency_key,
    )


def import_markdown(owner_id: uuid.UUID, request: MarkdownImportData) -> ImportResultData:
    return imports.import_markdown(owner_id, request)


def apply_external_document(
    owner_id: uuid.UUID,
    post_id: uuid.UUID,
    *,
    base_revision: int,
    document: Mapping[str, Any],
    origin: Literal["VERSION_RESTORE", "ACCEPT_REMOTE"],
    idempotency_key: uuid.UUID,
) -> DraftAckData:
    return drafts.apply_external_document(
        owner_id,
        post_id,
        base_revision=base_revision,
        document=document,
        origin=origin,
        idempotency_key=idempotency_key,
    )


def set_published_revision(owner_id: uuid.UUID, post_id: uuid.UUID, revision: int | None) -> None:
    drafts.set_published_revision(owner_id, post_id, revision)


# --- Drive sync (A05 executor) ---------------------------------------------------------------


def pin_snapshot(owner_id: uuid.UUID, post_id: uuid.UUID, revision: int) -> None:
    drafts.pin_snapshot(owner_id, post_id, revision)


def prepare_sync(
    owner_id: uuid.UUID, post_id: uuid.UUID, revision: int, content_hash: str | None = None
) -> None:
    drafts.prepare_sync(owner_id, post_id, revision, content_hash)


def build_original(owner_id: uuid.UUID, post_id: uuid.UUID, revision: int) -> OriginalFile | None:
    return drafts.build_original(owner_id, post_id, revision)


def reconcile_verified(
    owner_id: uuid.UUID,
    post_id: uuid.UUID,
    revision: int,
    content_hash: str,
    external_ref: ExternalRef,
) -> None:
    drafts.reconcile_verified(owner_id, post_id, revision, content_hash, external_ref)


def restore_from_original(
    owner_id: uuid.UUID, original: Mapping[str, Any], external_ref: ExternalRef
) -> PostSummary | None:
    return drafts.restore_from_original(owner_id, original, external_ref)


def enqueue_due_syncs(now: datetime | None = None) -> int:
    return sync.enqueue_due_syncs(now)


def ensure_drive_connected(owner_id: uuid.UUID) -> None:
    """409 A10_CONNECTION_* unless Drive is CONNECTED; for the DRIVE_SYNC validator (13.5)."""
    drafts.ensure_drive_connected(owner_id)


# --- S5: permanent delete (A09-Orchestration, 19.7) -----------------------------------------------


def begin_post_purge(
    owner_id: uuid.UUID, post_id: uuid.UUID, *, revision: int, job_id: uuid.UUID
) -> Literal["MARKED", "GONE", "NOT_TRASHED", "REVISION_CHANGED"]:
    """Mark a trashed post "deletion in progress" (restore refused, no sync). Returns a result
    instead of raising; overwrites a mark of another job."""
    return post_ops.begin_post_purge(owner_id, post_id, revision=revision, job_id=job_id)


def cancel_post_purge(owner_id: uuid.UUID, post_id: uuid.UUID, *, job_id: uuid.UUID) -> None:
    """Remove the mark if it is ``job_id``'s."""
    post_ops.cancel_post_purge(owner_id, post_id, job_id=job_id)


def purge_post(owner_id: uuid.UUID, post_id: uuid.UUID, *, job_id: uuid.UUID) -> bool:
    """Delete a post marked by ``job_id`` (row, snapshots, read cache, search text, tag links)."""
    return post_ops.purge_post(owner_id, post_id, job_id=job_id)


def post_purge_state(owner_id: uuid.UUID, post_id: uuid.UUID) -> uuid.UUID | None:
    """The job ID of the deletion mark, else None."""
    return post_ops.post_purge_state(owner_id, post_id)


__all__ = [
    "AssetUsageSink",
    "DocumentSnapshotData",
    "DraftAckData",
    "ExternalRef",
    "ImportResultData",
    "MarkdownImportData",
    "OriginalFile",
    "OriginalStore",
    "PostMetaData",
    "PostSummary",
    "PostTextData",
    "SyncOverview",
    "UsageOrigin",
    "apply_external_document",
    "authorized_post",
    "begin_post_purge",
    "cancel_post_purge",
    "build_original",
    "category_scope",
    "enqueue_due_syncs",
    "ensure_drive_connected",
    "import_markdown",
    "list_post_summaries",
    "pin_snapshot",
    "post_asset_ids",
    "post_purge_state",
    "post_versions",
    "prepare_sync",
    "purge_post",
    "read_document",
    "read_post_meta",
    "read_post_texts",
    "read_snapshot",
    "reconcile_verified",
    "register_asset_usage_sink",
    "register_original_store",
    "restore_from_original",
    "search_posts",
    "set_published_revision",
    "sync_overview",
    "write_draft",
]
