"""Post create, patch, trash, restore and duplicate (13.2, 13.3, 13.8)."""

from __future__ import annotations

import copy
import uuid
from collections.abc import Mapping
from typing import Any, Literal

from django.db import transaction
from django.utils import timezone

from apps.posts import core, docs, errors, idempotency, registry, taxonomy
from apps.posts.docs import DocBundle
from apps.posts.models import Post, PostTag
from apps.posts.textutil import SLUG_MAX, clean_title, slugify
from shared.errors import AppError

COPY_SUFFIX = " (복사본)"


def check_title(title: str) -> str:
    cleaned = clean_title(title)
    if len(cleaned) > 250:
        raise errors.invalid("title", "제목은 250자까지 쓸 수 있습니다.")
    return cleaned


def unique_slug(owner_id: uuid.UUID, base: str, *, exclude: uuid.UUID | None = None) -> str:
    """`base`, then `base-2`, `base-3`... until free (case-insensitive, trashed posts included)."""
    rows = Post.objects.filter(owner_id=owner_id, slug__istartswith=base)
    if exclude is not None:
        rows = rows.exclude(id=exclude)
    taken = {s.lower() for s in rows.values_list("slug", flat=True)}
    candidate, n = base, 2
    while candidate.lower() in taken:
        candidate = f"{base}-{n}"
        n += 1
    return candidate


def create_post(
    owner_id: uuid.UUID,
    *,
    title: str,
    category_id: uuid.UUID | None,
    tag_ids: tuple[uuid.UUID, ...],
    key: uuid.UUID,
) -> tuple[int, dict[str, Any]]:
    cleaned = check_title(title)
    payload = {
        "title": cleaned,
        "category_id": str(category_id) if category_id else None,
        "tag_ids": sorted(str(t) for t in tag_ids),
    }

    def produce() -> tuple[int, Any]:
        taxonomy.resolve_refs(owner_id, category_id, tag_ids)
        bundle = docs.empty_bundle()
        now = timezone.now()
        post = core.create_post_row(
            owner_id,
            title=cleaned,
            slug=unique_slug(owner_id, slugify(cleaned)),
            category_id=category_id,
            revision=0,
            bundle=bundle,
            now=now,
        )
        core.finish_new_post(post, bundle, list(dict.fromkeys(tag_ids)))
        return 201, core.summary(post).to_dict()

    status, body = idempotency.run(owner_id, key, "post.create", payload, produce)
    return status, dict(body)


def patch_post(owner_id: uuid.UUID, post_id: uuid.UUID, data: Mapping[str, Any]) -> dict[str, Any]:
    with transaction.atomic():
        post = core.owned_post(owner_id, post_id, lock=True)
        if post.trashed:
            raise errors.post_trashed()
        now = timezone.now()
        new_title, new_slug, new_category = post.title, post.slug, post.category_id
        current_tags = {
            t for t in PostTag.objects.filter(post_id=post.id).values_list("tag_id", flat=True)
        }
        new_tags = set(current_tags)

        if "title" in data:
            new_title = check_title(data["title"])
        if "slug" in data:
            given = str(data["slug"])
            if not 1 <= len(given) <= SLUG_MAX or slugify(given, cut=None, fallback="") != given:
                raise errors.invalid("slug", "slug는 소문자·숫자·한글과 '-'만 쓸 수 있습니다.")
            new_slug = given
            clash = Post.objects.filter(owner_id=owner_id, slug__iexact=new_slug).exclude(
                id=post.id
            )
            if clash.exists():
                raise AppError("A03_SLUG_CONFLICT", 409, "이미 쓰고 있는 slug입니다.")
        if "category_id" in data:
            new_category = data["category_id"]
        if "tag_ids" in data:
            tags = taxonomy.resolve_refs(owner_id, None, list(data["tag_ids"]))
            new_tags = {t.id for t in tags}
        if "category_id" in data:
            taxonomy.resolve_refs(owner_id, new_category, [])

        content_changed = (
            new_title != post.title
            or new_slug != post.slug
            or new_category != post.category_id
            or new_tags != current_tags
        )
        if content_changed:
            base = data.get("base_revision")
            if base is None:
                raise errors.invalid("base_revision", "base_revision이 필요합니다.")
            if base != post.revision:
                raise errors.revision_conflict(post, int(base))
            post.title, post.slug, post.category_id = new_title, new_slug, new_category
            PostTag.objects.filter(post_id=post.id).exclude(tag_id__in=new_tags).delete()
            PostTag.objects.bulk_create(
                [PostTag(post_id=post.id, tag_id=t) for t in new_tags - current_tags]
            )
        for flag in ("favorite", "archived", "editing_state"):
            if flag in data:
                setattr(post, flag, data[flag])
        if content_changed:
            core.commit_revision(post, None, now=now)
        else:
            post.save(update_fields=["favorite", "archived", "editing_state"])
        return core.summary(post).to_dict()


def trash_post(owner_id: uuid.UUID, post_id: uuid.UUID) -> None:
    with transaction.atomic():
        post = core.owned_post(owner_id, post_id, lock=True)
        if not post.trashed:
            post.trashed, post.trashed_at = True, timezone.now()
            post.save(update_fields=["trashed", "trashed_at"])


def restore_post(owner_id: uuid.UUID, post_id: uuid.UUID) -> dict[str, Any]:
    with transaction.atomic():
        post = core.owned_post(owner_id, post_id, lock=True)
        if post.purge_job_id is not None:
            raise errors.post_purging(post.purge_job_id)
        if post.trashed:
            post.trashed, post.trashed_at = False, None
            post.save(update_fields=["trashed", "trashed_at"])
        return core.summary(post).to_dict()


def duplicate_post(
    owner_id: uuid.UUID, post_id: uuid.UUID, key: uuid.UUID
) -> tuple[int, dict[str, Any]]:
    source = core.owned_post(owner_id, post_id)
    if source.trashed:
        raise errors.post_trashed()

    def produce() -> tuple[int, Any]:
        src = core.owned_post(owner_id, post_id, lock=True)
        if src.trashed:
            raise errors.post_trashed()
        loaded = core.current_bundle(src)
        bundle = DocBundle(
            copy.deepcopy(loaded.document), loaded.content_hash, loaded.converter_version
        )
        title = (src.title + COPY_SUFFIX)[:250]
        tag_ids = list(core.tag_ids_by_post([src.id])[src.id])
        asset_ids = [uuid.UUID(a) for a in docs.asset_ids_of(bundle.document)]
        sink = registry.asset_sink()
        if sink is not None:
            sink.check_assets(
                owner_id,
                asset_ids,
                origin="DUPLICATE",
                node_kinds=docs.asset_node_kinds(bundle.document),
            )
        now = timezone.now()
        post = core.create_post_row(
            owner_id,
            title=title,
            slug=unique_slug(owner_id, slugify(title)),
            category_id=src.category_id,
            revision=1,
            bundle=bundle,
            now=now,
        )
        core.finish_new_post(post, bundle, tag_ids)
        if sink is not None:
            sink.record_usage(owner_id, post.id, post.revision, asset_ids)
        return 201, core.summary(post).to_dict()

    status, body = idempotency.run(
        owner_id, key, "post.duplicate", {"post_id": str(post_id)}, produce
    )
    return status, dict(body)


# --- S5 permanent delete (19.7): mark, cancel, purge ---------------------------------------------


def begin_post_purge(
    owner_id: uuid.UUID, post_id: uuid.UUID, *, revision: int, job_id: uuid.UUID
) -> Literal["MARKED", "GONE", "NOT_TRASHED", "REVISION_CHANGED"]:
    with transaction.atomic():
        post = Post.objects.select_for_update().filter(id=post_id, owner_id=owner_id).first()
        if post is None:
            return "GONE"
        if not post.trashed:
            return "NOT_TRASHED"
        if post.revision != revision:
            return "REVISION_CHANGED"
        if post.purge_job_id != job_id:
            post.purge_job_id = job_id
            post.save(update_fields=["purge_job_id"])
        return "MARKED"


def cancel_post_purge(owner_id: uuid.UUID, post_id: uuid.UUID, *, job_id: uuid.UUID) -> None:
    Post.objects.filter(id=post_id, owner_id=owner_id, purge_job_id=job_id).update(
        purge_job_id=None
    )


def purge_post(owner_id: uuid.UUID, post_id: uuid.UUID, *, job_id: uuid.UUID) -> bool:
    """Delete the row and everything that hangs off it (snapshots, read cache, search text, tag
    links). Only a post marked by ``job_id``; no external call, no commit of its own."""
    deleted, _ = Post.objects.filter(id=post_id, owner_id=owner_id, purge_job_id=job_id).delete()
    return deleted > 0


def post_purge_state(owner_id: uuid.UUID, post_id: uuid.UUID) -> uuid.UUID | None:
    value = (
        Post.objects.filter(id=post_id, owner_id=owner_id)
        .values_list("purge_job_id", flat=True)
        .first()
    )
    return value if isinstance(value, uuid.UUID) else None
