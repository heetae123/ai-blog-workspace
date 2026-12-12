"""Shared post logic: owner lookup, meta, revision commits and the read order (13.2-13.4)."""

from __future__ import annotations

import logging
import uuid
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Any

from django.db import transaction

from apps.posts import docs, errors, registry
from apps.posts.docs import DocBundle
from apps.posts.dto import DocumentSnapshotData, PostSummary
from apps.posts.models import (
    Category,
    Post,
    PostReadCache,
    PostSearchText,
    PostSnapshot,
    PostTag,
    Tag,
)
from apps.posts.textutil import body_text, norm
from shared.errors import AppError

logger = logging.getLogger("apps.posts")

_REASONS = {
    "A10_CONNECTION_NOT_CONNECTED": "DRIVE_NOT_CONNECTED",
    "A10_CONNECTION_REAUTH_REQUIRED": "REAUTH_REQUIRED",
    "A05_ORIGINAL_MISSING": "ORIGINAL_MISSING",
    "A05_ORIGINAL_INVALID": "ORIGINAL_MISMATCH",
}


# --- lookup and serialisation --------------------------------------------------------------


def owned_post(owner_id: uuid.UUID, post_id: uuid.UUID, *, lock: bool = False) -> Post:
    """The caller's post; another owner's or a missing one is 404 (AUD-06)."""
    queryset = Post.objects.filter(id=post_id, owner_id=owner_id)
    if lock:
        queryset = queryset.select_for_update()
    post = queryset.first()
    if post is None:
        raise errors.not_found()
    return post


def tag_ids_by_post(post_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, list[uuid.UUID]]:
    rows = (
        PostTag.objects.filter(post_id__in=post_ids)
        .order_by("tag__name_norm", "tag_id")
        .values_list("post_id", "tag_id")
    )
    result: dict[uuid.UUID, list[uuid.UUID]] = {pid: [] for pid in post_ids}
    for post_id, tag_id in rows:
        result[post_id].append(tag_id)
    return result


def summaries(posts: Sequence[Post]) -> list[PostSummary]:
    tags = tag_ids_by_post([p.id for p in posts])
    return [
        PostSummary(
            id=p.id,
            owner_id=p.owner_id,
            title=p.title,
            slug=p.slug,
            category_id=p.category_id,
            tag_ids=tuple(tags[p.id]),
            revision=p.revision,
            content_hash=p.content_hash,
            synced_revision=p.synced_revision,
            published_revision=p.published_revision,
            editing_state=p.editing_state,
            favorite=p.favorite,
            archived=p.archived,
            trashed=p.trashed,
            trashed_at=p.trashed_at,
            created_at=p.created_at,
            updated_at=p.updated_at,
        )
        for p in posts
    ]


def summary(post: Post) -> PostSummary:
    return summaries([post])[0]


# --- meta ----------------------------------------------------------------------------------


def category_path(category: Category | None) -> tuple[str, ...]:
    if category is None:
        return ()
    if category.parent_id is None:
        return (category.name,)
    return (category.parent.name, category.name)  # type: ignore[union-attr]


def tags_of(post: Post) -> list[Tag]:
    return list(
        Tag.objects.filter(post_tags__post_id=post.id).order_by("name_norm", "id").distinct()
    )


def build_meta(post: Post) -> dict[str, Any]:
    """`PostOriginal.meta` of the post's current state (13.4, 14.3)."""
    category: dict[str, Any] | None = None
    if post.category_id is not None:
        cat = Category.objects.select_related("parent").get(id=post.category_id)
        parent = {"id": str(cat.parent.id), "name": cat.parent.name} if cat.parent else None
        category = {"id": str(cat.id), "name": cat.name, "parent": parent}
    return {
        "title": post.title,
        "slug": post.slug,
        "category": category,
        "tags": [{"id": str(t.id), "name": t.name} for t in tags_of(post)],
        "editing_state": post.editing_state,
        "favorite": post.favorite,
        "archived": post.archived,
        "created_at": post.created_at.isoformat(),
        "updated_at": post.updated_at.isoformat(),
    }


# --- reading the current body (13.4) -------------------------------------------------------


def store_reason(exc: Exception) -> str:
    return _REASONS.get(exc.code, "DRIVE_ERROR") if isinstance(exc, AppError) else "DRIVE_ERROR"


def _parse_time(value: Any, fallback: datetime) -> datetime:
    try:
        parsed = datetime.fromisoformat(str(value))
    except ValueError:
        return fallback
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def _fetch_from_drive(post: Post) -> DocumentSnapshotData:
    store = registry.original_store()
    if store is None:
        raise errors.document_unavailable("DRIVE_ERROR")
    try:
        original, ref = store.fetch_original(post.owner_id, post.id)
    except AppError as exc:
        raise errors.document_unavailable(store_reason(exc)) from exc
    except Exception as exc:  # the store is foreign code: never leak its failure
        logger.warning("original store failed", extra={"action": "a03_fetch_original"})
        raise errors.document_unavailable("DRIVE_ERROR") from exc
    mismatch = errors.document_unavailable("ORIGINAL_MISMATCH")
    try:
        bundle = docs.normalize(original["document"])
        valid = (
            original.get("format") == "aibw.post-original"
            and original.get("format_version") == 1
            and str(original.get("post_id")) == str(post.id)
            and original.get("revision") == post.revision
            and original.get("content_hash") == bundle.content_hash == post.content_hash
        )
        meta = dict(original["meta"])
    except (AppError, KeyError, TypeError) as exc:
        raise mismatch from exc
    if not valid:
        raise mismatch
    saved_at = _parse_time(original.get("saved_at"), post.updated_at)
    with transaction.atomic():
        PostReadCache.objects.update_or_create(
            post_id=post.id,
            defaults={
                "revision": post.revision,
                "content_hash": bundle.content_hash,
                "converter_version": bundle.converter_version,
                "document": bundle.document,
                "meta": meta,
                "external_ref": {"file_id": ref.file_id, "file_sha256": ref.file_sha256},
                "saved_at": saved_at,
                "verified_at": ref.verified_at,
            },
        )
    return DocumentSnapshotData(
        post_id=post.id,
        revision=post.revision,
        content_hash=bundle.content_hash,
        document=bundle.document,
        saved_at=saved_at,
        source="DRIVE",
    )


def _recheck(post: Post, cache: PostReadCache) -> str:
    store = registry.original_store()
    if store is None:
        return "RECHECK_FAILED"
    try:
        outcome = store.check_original(
            post.owner_id, post.id, str(cache.external_ref.get("file_sha256", ""))
        )
    except Exception:
        return "RECHECK_FAILED"
    return {"SAME": "RECHECKED", "CHANGED": "REMOTE_CHANGED"}.get(outcome, "RECHECK_FAILED")


def read_current(post: Post, *, recheck: bool = False) -> DocumentSnapshotData:
    """Unsynced snapshot -> read cache -> Drive original (13.4)."""
    snapshot = PostSnapshot.objects.filter(post_id=post.id, revision=post.revision).first()
    if snapshot is not None:
        return DocumentSnapshotData(
            post_id=post.id,
            revision=snapshot.revision,
            content_hash=snapshot.content_hash,
            document=snapshot.document,
            saved_at=snapshot.saved_at,
            source="DB",
        )
    cache = PostReadCache.objects.filter(post_id=post.id, revision=post.revision).first()
    if cache is not None:
        return DocumentSnapshotData(
            post_id=post.id,
            revision=cache.revision,
            content_hash=cache.content_hash,
            document=cache.document,
            saved_at=cache.saved_at,
            source="VERIFIED_CACHE",
            verified_at=cache.verified_at,
            recheck=_recheck(post, cache) if recheck else "NOT_RECHECKED",
        )
    return _fetch_from_drive(post)


def current_bundle(post: Post) -> DocBundle:
    snap = read_current(post)
    version = (
        PostSnapshot.objects.filter(post_id=post.id, revision=post.revision)
        .values_list("converter_version", flat=True)
        .first()
        or PostReadCache.objects.filter(post_id=post.id, revision=post.revision)
        .values_list("converter_version", flat=True)
        .first()
        or docs.empty_bundle().converter_version
    )
    return DocBundle(dict(snap.document), snap.content_hash, str(version))


# --- committing a revision (13.3) ----------------------------------------------------------


def upsert_search_text(post_id: uuid.UUID, document: Mapping[str, Any]) -> None:
    text = body_text(document)
    PostSearchText.objects.update_or_create(
        post_id=post_id, defaults={"body_text": text, "body_norm": norm(text)}
    )


def commit_revision(
    post: Post,
    bundle: DocBundle | None,
    *,
    now: datetime,
    usage_origin: str | None = None,
) -> None:
    """Raise the revision by one; the caller holds the row lock and already changed the fields.

    `bundle` is the new body; None means "metadata only" and the body is copied from the current
    revision. Writes the snapshot, drops older unpinned snapshots, refreshes the search text and
    marks the post dirty for the Drive scheduler. Runs in the caller's transaction.
    """
    changed = bundle is not None
    if bundle is None:
        bundle = current_bundle(post)
    sink = registry.asset_sink()
    asset_ids = [uuid.UUID(a) for a in docs.asset_ids_of(bundle.document)]
    if changed and sink is not None and usage_origin is not None:
        sink.check_assets(
            post.owner_id,
            asset_ids,
            origin=usage_origin,  # type: ignore[arg-type]
            node_kinds=docs.asset_node_kinds(bundle.document),
        )
    post.revision += 1
    post.updated_at = now
    post.content_hash = bundle.content_hash
    post.title_norm = norm(post.title)
    if post.sync_dirty_since is None:
        post.sync_dirty_since = now
    post.sync_auto_attempts = 0
    post.save()
    PostSnapshot.objects.create(
        post_id=post.id,
        revision=post.revision,
        content_hash=bundle.content_hash,
        converter_version=bundle.converter_version,
        document=bundle.document,
        meta=build_meta(post),
        saved_at=now,
    )
    PostSnapshot.objects.filter(post_id=post.id, revision__lt=post.revision, pinned=False).delete()
    if changed:
        upsert_search_text(post.id, bundle.document)
        if sink is not None and usage_origin is not None:
            sink.record_usage(post.owner_id, post.id, post.revision, asset_ids)


def create_post_row(
    owner_id: uuid.UUID,
    *,
    title: str,
    slug: str,
    category_id: uuid.UUID | None,
    revision: int,
    bundle: DocBundle,
    now: datetime,
    saved_at: datetime | None = None,
) -> Post:
    """Insert a post and its first snapshot (revision 0 = empty draft, 1 = copy or import)."""
    post = Post.objects.create(
        owner_id=owner_id,
        title=title,
        title_norm=norm(title),
        slug=slug,
        category_id=category_id,
        revision=revision,
        content_hash=bundle.content_hash,
        created_at=now,
        updated_at=now,
        sync_dirty_since=now if revision >= 1 else None,
    )
    PostSnapshot.objects.create(
        post_id=post.id,
        revision=revision,
        content_hash=bundle.content_hash,
        converter_version=bundle.converter_version,
        document=bundle.document,
        meta={},
        saved_at=saved_at or now,
    )
    return post


def finish_new_post(post: Post, bundle: DocBundle, tag_ids: Sequence[uuid.UUID]) -> None:
    """Attach tags, fill the snapshot meta and the search text of a freshly created post."""
    PostTag.objects.bulk_create([PostTag(post_id=post.id, tag_id=t) for t in tag_ids])
    PostSnapshot.objects.filter(post_id=post.id, revision=post.revision).update(
        meta=build_meta(post)
    )
    upsert_search_text(post.id, bundle.document)
