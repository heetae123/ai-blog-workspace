"""Draft autosave, snapshots, the read cache and the Drive-facing operations (13.3-13.5)."""

from __future__ import annotations

import json
import uuid
from collections.abc import Mapping
from datetime import UTC, datetime
from hashlib import sha256
from typing import Any

from django.conf import settings
from django.db import transaction
from django.db.models import F
from django.db.models.functions import Coalesce
from django.utils import timezone

from apps.accounts.interfaces import connection_status
from apps.posts import core, docs, errors, idempotency, posts, registry
from apps.posts.dto import (
    DocumentSnapshotData,
    DraftAckData,
    ExternalRef,
    OriginalFile,
    PostSummary,
    SyncOverview,
)
from apps.posts.models import (
    Category,
    Post,
    PostReadCache,
    PostSnapshot,
    PostTag,
    Tag,
)
from apps.posts.textutil import clean_name, clean_tag_name, clean_title, norm, slugify
from shared.errors import AppError


def _ack(post: Post, *, changed: bool) -> DraftAckData:
    return DraftAckData(
        post_id=post.id,
        revision=post.revision,
        content_hash=post.content_hash,
        saved_at=post.updated_at,
        changed=changed,
    )


def _ack_from_body(body: Mapping[str, Any]) -> DraftAckData:
    return DraftAckData(
        post_id=uuid.UUID(body["post_id"]),
        revision=int(body["revision"]),
        content_hash=str(body["content_hash"]),
        saved_at=datetime.fromisoformat(body["saved_at"]),
        changed=bool(body["changed"]),
    )


def _write(
    owner_id: uuid.UUID,
    post_id: uuid.UUID,
    *,
    base_revision: int,
    document: Mapping[str, Any],
    key: uuid.UUID,
    operation: str,
    origin: str,
) -> DraftAckData:
    # 13.4 order: owner/trash check -> key lookup -> convert -> hash -> base_revision -> commit
    if core.owned_post(owner_id, post_id).trashed:
        raise errors.post_trashed()
    payload = {
        "post_id": str(post_id),
        "base_revision": base_revision,
        "origin": origin,
        "document": document,
    }

    def produce() -> tuple[int, Any]:
        bundle = docs.normalize(document)
        post = core.owned_post(owner_id, post_id, lock=True)
        if post.trashed:
            raise errors.post_trashed()
        if bundle.content_hash == post.content_hash:
            return 200, _ack(post, changed=False).to_dict()
        if base_revision != post.revision:
            raise errors.revision_conflict(post, base_revision)
        core.commit_revision(post, bundle, now=timezone.now(), usage_origin=origin)
        return 200, _ack(post, changed=True).to_dict()

    _, body = idempotency.run(owner_id, key, operation, payload, produce)
    return _ack_from_body(body)


def write_draft(
    owner_id: uuid.UUID,
    post_id: uuid.UUID,
    *,
    base_revision: int,
    document: Mapping[str, Any],
    idempotency_key: uuid.UUID,
) -> DraftAckData:
    return _write(
        owner_id,
        post_id,
        base_revision=base_revision,
        document=document,
        key=idempotency_key,
        operation="draft.write",
        origin="DRAFT",
    )


def apply_external_document(
    owner_id: uuid.UUID,
    post_id: uuid.UUID,
    *,
    base_revision: int,
    document: Mapping[str, Any],
    origin: str,
    idempotency_key: uuid.UUID,
) -> DraftAckData:
    if origin not in ("VERSION_RESTORE", "ACCEPT_REMOTE"):
        raise errors.invalid("origin", "origin은 VERSION_RESTORE 또는 ACCEPT_REMOTE여야 합니다.")
    return _write(
        owner_id,
        post_id,
        base_revision=base_revision,
        document=document,
        key=idempotency_key,
        operation="draft.apply_external",
        origin=origin,
    )


# --- reading -------------------------------------------------------------------------------


def read_document(
    owner_id: uuid.UUID, post_id: uuid.UUID, *, recheck: bool = False
) -> DocumentSnapshotData:
    return core.read_current(core.owned_post(owner_id, post_id), recheck=recheck)


def read_snapshot(
    owner_id: uuid.UUID, post_id: uuid.UUID, revision: int
) -> DocumentSnapshotData | None:
    post = core.owned_post(owner_id, post_id)
    snapshot = PostSnapshot.objects.filter(post_id=post.id, revision=revision).first()
    if snapshot is not None:
        return DocumentSnapshotData(
            post_id=post.id,
            revision=revision,
            content_hash=snapshot.content_hash,
            document=snapshot.document,
            saved_at=snapshot.saved_at,
            source="DB",
        )
    cache = PostReadCache.objects.filter(post_id=post.id, revision=revision).first()
    if cache is None:
        return None
    return DocumentSnapshotData(
        post_id=post.id,
        revision=revision,
        content_hash=cache.content_hash,
        document=cache.document,
        saved_at=cache.saved_at,
        source="VERIFIED_CACHE",
        verified_at=cache.verified_at,
        recheck="NOT_RECHECKED",
    )


def post_asset_ids(owner_id: uuid.UUID, post_id: uuid.UUID) -> tuple[uuid.UUID, ...]:
    snap = read_document(owner_id, post_id)
    return tuple(uuid.UUID(a) for a in docs.asset_ids_of(snap.document))


def sync_overview(owner_id: uuid.UUID) -> SyncOverview:
    rows = Post.objects.filter(owner_id=owner_id, revision__gte=1)
    unsynced = rows.annotate(done=Coalesce("synced_revision", 0)).filter(revision__gt=F("done"))
    return SyncOverview(posts=rows.count(), unsynced=unsynced.count())


def set_published_revision(owner_id: uuid.UUID, post_id: uuid.UUID, revision: int | None) -> None:
    with transaction.atomic():
        post = core.owned_post(owner_id, post_id, lock=True)
        if revision is not None and not 0 <= revision <= post.revision:
            raise errors.invalid("revision", "발행 revision이 글의 revision보다 클 수 없습니다.")
        post.published_revision = revision
        post.save(update_fields=["published_revision"])


# --- Drive sync (13.4, 13.5) ---------------------------------------------------------------


def pin_snapshot(owner_id: uuid.UUID, post_id: uuid.UUID, revision: int) -> None:
    with transaction.atomic():
        post = core.owned_post(owner_id, post_id, lock=True)
        updated = PostSnapshot.objects.filter(post_id=post.id, revision=revision).update(
            pinned=True
        )
        if not updated:
            raise errors.revision_conflict(post, revision)


def prepare_sync(
    owner_id: uuid.UUID, post_id: uuid.UUID, revision: int, content_hash: str | None = None
) -> None:
    with transaction.atomic():
        post = core.owned_post(owner_id, post_id, lock=True)
        if revision != post.revision or (content_hash and content_hash != post.content_hash):
            raise errors.revision_conflict(post, revision)
        if revision < 1:
            raise errors.invalid("revision", "빈 새 글은 동기화하지 않습니다.")
        if post.synced_revision is not None and post.synced_revision >= revision:
            return  # already verified: nothing to pin or schedule
        if not PostSnapshot.objects.filter(post_id=post.id, revision=revision).update(pinned=True):
            raise errors.revision_conflict(post, revision)
        post.sync_enqueued_revision = revision
        post.sync_enqueued_at = timezone.now()
        post.sync_dirty_since = None
        post.save(update_fields=["sync_enqueued_revision", "sync_enqueued_at", "sync_dirty_since"])


def build_original(owner_id: uuid.UUID, post_id: uuid.UUID, revision: int) -> OriginalFile | None:
    post = core.owned_post(owner_id, post_id)
    snap = PostSnapshot.objects.filter(post_id=post.id, revision=revision).first()
    if snap is None:
        return None
    original = {
        "format": "aibw.post-original",
        "format_version": 1,
        "post_id": str(post.id),
        "revision": snap.revision,
        "content_hash": snap.content_hash,
        "converter_version": snap.converter_version,
        "saved_at": snap.saved_at.isoformat(),
        "document": snap.document,
        "meta": snap.meta,
        "app": {"env": settings.APP_ENV, "version": settings.APP_VERSION},
    }
    content = json.dumps(original, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    data = content.encode("utf-8")
    return OriginalFile(
        post_id=post.id,
        revision=snap.revision,
        content_hash=snap.content_hash,
        file_sha256=sha256(data).hexdigest(),
        content=data,
        title=str(snap.meta.get("title", "")),
    )


def reconcile_verified(
    owner_id: uuid.UUID,
    post_id: uuid.UUID,
    revision: int,
    content_hash: str,
    external_ref: ExternalRef,
) -> None:
    with transaction.atomic():
        post = core.owned_post(owner_id, post_id, lock=True)
        if post.synced_revision is not None and post.synced_revision >= revision:
            return
        snap = PostSnapshot.objects.filter(post_id=post.id, revision=revision).first()
        if snap is None or snap.content_hash != content_hash:
            raise errors.revision_conflict(post, revision)
        PostReadCache.objects.update_or_create(
            post_id=post.id,
            defaults={
                "revision": revision,
                "content_hash": snap.content_hash,
                "converter_version": snap.converter_version,
                "document": snap.document,
                "meta": snap.meta,
                "external_ref": {
                    "file_id": external_ref.file_id,
                    "file_sha256": external_ref.file_sha256,
                },
                "saved_at": snap.saved_at,
                "verified_at": external_ref.verified_at,
            },
        )
        post.synced_revision = revision
        post.sync_auto_attempts = 0
        post.save(update_fields=["synced_revision", "sync_auto_attempts"])
        PostSnapshot.objects.filter(post_id=post.id, revision__lte=revision).delete()


def _meta_time(value: Any, fallback: datetime) -> datetime:
    try:
        parsed = datetime.fromisoformat(str(value))
    except ValueError:
        return fallback
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def _category_from_meta(owner_id: uuid.UUID, meta: Mapping[str, Any]) -> uuid.UUID | None:
    """Reuse a category of the same name, or create it (keeping its old id when free)."""
    info = meta.get("category")
    if not info:
        return None

    def ensure(name: str, wanted: str | None, parent: Category | None) -> Category:
        name_norm = norm(clean_name(name))
        found = Category.objects.filter(
            owner_id=owner_id, parent=parent, name_norm=name_norm
        ).first()
        if found:
            return found
        ident = uuid.UUID(wanted) if wanted else uuid.uuid4()
        if Category.objects.filter(id=ident).exists():
            ident = uuid.uuid4()
        return Category.objects.create(
            id=ident, owner_id=owner_id, name=clean_name(name), name_norm=name_norm, parent=parent
        )

    parent_info = info.get("parent")
    parent = ensure(parent_info["name"], parent_info.get("id"), None) if parent_info else None
    return ensure(info["name"], info.get("id"), parent).id


def _tags_from_meta(owner_id: uuid.UUID, meta: Mapping[str, Any]) -> list[uuid.UUID]:
    result: list[uuid.UUID] = []
    for item in list(meta.get("tags") or [])[:20]:
        name = clean_tag_name(str(item["name"]))
        if not name:
            continue
        found = Tag.objects.filter(owner_id=owner_id, name_norm=norm(name)).first()
        if found is None:
            ident = uuid.UUID(str(item["id"])) if item.get("id") else uuid.uuid4()
            if Tag.objects.filter(id=ident).exists():
                ident = uuid.uuid4()
            found = Tag.objects.create(id=ident, owner_id=owner_id, name=name, name_norm=norm(name))
        if found.id not in result:
            result.append(found.id)
    return result


def restore_from_original(
    owner_id: uuid.UUID, original: Mapping[str, Any], external_ref: ExternalRef
) -> PostSummary | None:
    """Rebuild a post from its Drive original (DB loss, 13.4). An existing post is left alone."""
    try:
        post_id = uuid.UUID(str(original["post_id"]))
        revision = int(original["revision"])
        meta = dict(original["meta"])
        if original.get("format") != "aibw.post-original" or original.get("format_version") != 1:
            raise ValueError("format")
        title = clean_title(str(meta["title"]))[:250]
        bundle = docs.normalize(original["document"])
        if bundle.content_hash != original.get("content_hash"):
            raise ValueError("hash")
    except (KeyError, TypeError, ValueError) as exc:
        raise errors.invalid("original", "Drive 원본의 형식이 올바르지 않습니다.") from exc
    if Post.objects.filter(id=post_id).exists():
        return None
    saved_at = _meta_time(original.get("saved_at"), timezone.now())
    with transaction.atomic():
        asset_ids = [uuid.UUID(a) for a in docs.asset_ids_of(bundle.document)]
        sink = registry.asset_sink()
        if sink is not None:
            sink.check_assets(
                owner_id,
                asset_ids,
                origin="REBUILD",
                node_kinds=docs.asset_node_kinds(bundle.document),
            )
        wanted = str(meta.get("slug") or "")
        base = (
            wanted
            if wanted and slugify(wanted, cut=None, fallback="") == wanted
            else slugify(title)
        )
        post = Post.objects.create(
            id=post_id,
            owner_id=owner_id,
            title=title,
            title_norm=norm(title),
            slug=posts.unique_slug(owner_id, base[:80]),
            category_id=_category_from_meta(owner_id, meta),
            revision=revision,
            content_hash=bundle.content_hash,
            synced_revision=revision,
            editing_state="ACTIVE" if meta.get("editing_state") == "ACTIVE" else "DRAFT",
            favorite=bool(meta.get("favorite")),
            archived=bool(meta.get("archived")),
            created_at=_meta_time(meta.get("created_at"), saved_at),
            updated_at=_meta_time(meta.get("updated_at"), saved_at),
        )
        PostTag.objects.bulk_create(
            [PostTag(post_id=post.id, tag_id=t) for t in _tags_from_meta(owner_id, meta)]
        )
        PostReadCache.objects.create(
            post_id=post.id,
            revision=revision,
            content_hash=bundle.content_hash,
            converter_version=bundle.converter_version,
            document=bundle.document,
            meta=meta,
            external_ref={"file_id": external_ref.file_id, "file_sha256": external_ref.file_sha256},
            saved_at=saved_at,
            verified_at=external_ref.verified_at,
        )
        core.upsert_search_text(post.id, bundle.document)
        if sink is not None:
            sink.record_usage(owner_id, post.id, revision, asset_ids)
        return core.summary(post)


def ensure_drive_connected(owner_id: uuid.UUID) -> None:
    """409 A10_CONNECTION_* unless the Drive connection is CONNECTED (13.5, immediate sync)."""
    view = connection_status(owner_id, "GOOGLE_DRIVE")
    if view.status == "CONNECTED":
        return
    code = (
        "A10_CONNECTION_REAUTH_REQUIRED"
        if view.status == "REAUTH_REQUIRED"
        else "A10_CONNECTION_NOT_CONNECTED"
    )
    raise AppError(code, 409, "Google Drive 연결을 확인해 주세요.")
