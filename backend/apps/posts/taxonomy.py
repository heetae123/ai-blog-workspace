"""Categories and tags (13.7)."""

from __future__ import annotations

import base64
import json
import uuid
from collections.abc import Mapping, Sequence
from typing import Any

from django.db import IntegrityError, transaction
from django.db.models import Count, Q, QuerySet
from django.utils import timezone

from apps.posts import core, errors
from apps.posts.models import Category, Post, PostTag, Tag
from apps.posts.textutil import clean_name, clean_tag_name, norm
from shared.errors import AppError, ErrorCode

MAX_CATEGORIES = 500
MAX_TAGS = 2000
MAX_POST_TAGS = 20
DEFAULT_PAGE = 100


# --- pagination ----------------------------------------------------------------------------


def encode_cursor(payload: Mapping[str, Any]) -> str:
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_cursor(cursor: str) -> dict[str, Any]:
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        data = json.loads(raw)
    except (ValueError, UnicodeDecodeError) as exc:
        raise errors.invalid("cursor", "올바르지 않은 cursor입니다.") from exc
    if not isinstance(data, dict):
        raise errors.invalid("cursor", "올바르지 않은 cursor입니다.")
    return data


def _name_page(
    queryset: QuerySet[Any], cursor: str | None, limit: int
) -> tuple[list[Any], str | None]:
    if cursor:
        data = decode_cursor(cursor)
        try:
            name, ident = str(data["n"]), uuid.UUID(str(data["i"]))
        except (KeyError, ValueError) as exc:
            raise errors.invalid("cursor", "올바르지 않은 cursor입니다.") from exc
        queryset = queryset.filter(Q(name_norm__gt=name) | Q(name_norm=name, id__gt=ident))
    rows = list(queryset.order_by("name_norm", "id")[: limit + 1])
    next_cursor = None
    if len(rows) > limit:
        rows = rows[:limit]
        next_cursor = encode_cursor({"n": rows[-1].name_norm, "i": str(rows[-1].id)})
    return rows, next_cursor


# --- categories ----------------------------------------------------------------------------


def category_dict(cat: Category, post_count: int) -> dict[str, Any]:
    return {
        "id": str(cat.id),
        "name": cat.name,
        "parent_id": str(cat.parent_id) if cat.parent_id else None,
        "post_count": post_count,
        "created_at": cat.created_at.isoformat(),
    }


def _count(cat: Category) -> int:
    return Post.objects.filter(category_id=cat.id, trashed=False).count()


def _category_name(name: str) -> tuple[str, str]:
    cleaned = clean_name(name)
    if not 1 <= len(cleaned) <= 100:
        raise errors.invalid("name", "이름은 1~100자여야 합니다.")
    return cleaned, norm(cleaned)


def _parent(owner_id: uuid.UUID, parent_id: uuid.UUID | None) -> Category | None:
    if parent_id is None:
        return None
    parent = Category.objects.filter(id=parent_id, owner_id=owner_id).first()
    if parent is None:
        raise errors.invalid("parent_id", "존재하지 않는 분류입니다.")
    if parent.parent_id is not None:
        raise AppError(
            "A03_CATEGORY_DEPTH", 422, "분류는 대분류와 소분류 두 단계까지만 만들 수 있습니다."
        )
    return parent


def _check_name_free(
    owner_id: uuid.UUID, parent_id: uuid.UUID | None, name_norm: str, exclude: uuid.UUID | None
) -> None:
    clash = Category.objects.filter(owner_id=owner_id, parent_id=parent_id, name_norm=name_norm)
    if exclude is not None:
        clash = clash.exclude(id=exclude)
    existing = clash.first()
    if existing is not None:
        raise errors.name_conflict(existing.id, "분류")


def create_category(owner_id: uuid.UUID, name: str, parent_id: uuid.UUID | None) -> dict[str, Any]:
    cleaned, name_norm = _category_name(name)
    parent = _parent(owner_id, parent_id)
    if Category.objects.filter(owner_id=owner_id).count() >= MAX_CATEGORIES:
        raise errors.limit_exceeded(MAX_CATEGORIES, "분류")
    _check_name_free(owner_id, parent_id, name_norm, None)
    try:
        with transaction.atomic():
            cat = Category.objects.create(
                owner_id=owner_id, name=cleaned, name_norm=name_norm, parent=parent
            )
    except IntegrityError:
        _check_name_free(owner_id, parent_id, name_norm, None)
        raise
    return category_dict(cat, 0)


def patch_category(
    owner_id: uuid.UUID, category_id: uuid.UUID, data: Mapping[str, Any]
) -> dict[str, Any]:
    with transaction.atomic():
        cat = Category.objects.select_for_update().filter(id=category_id, owner_id=owner_id).first()
        if cat is None:
            raise errors.not_found()
        name, name_norm = cat.name, cat.name_norm
        parent_id = cat.parent_id
        if "name" in data:
            name, name_norm = _category_name(data["name"])
        if "parent_id" in data:
            parent_id = data["parent_id"]
            if parent_id == cat.id:
                raise errors.invalid("parent_id", "자기 자신을 상위 분류로 지정할 수 없습니다.")
            if parent_id is not None and Category.objects.filter(parent_id=cat.id).exists():
                raise AppError(
                    "A03_CATEGORY_DEPTH",
                    422,
                    "소분류가 있는 분류는 다른 분류 아래로 옮길 수 없습니다.",
                )
        parent = _parent(owner_id, parent_id)
        _check_name_free(owner_id, parent_id, name_norm, cat.id)
        cat.name, cat.name_norm, cat.parent = name, name_norm, parent
        try:
            with transaction.atomic():
                cat.save()
        except IntegrityError:
            _check_name_free(owner_id, parent_id, name_norm, cat.id)
            raise
    return category_dict(cat, _count(cat))


def delete_category(owner_id: uuid.UUID, category_id: uuid.UUID) -> None:
    now = timezone.now()
    with transaction.atomic():
        cat = Category.objects.select_for_update().filter(id=category_id, owner_id=owner_id).first()
        if cat is None:
            raise errors.not_found()
        children = Category.objects.filter(parent_id=cat.id).count()
        if children:
            raise AppError(
                "A03_CATEGORY_NOT_EMPTY",
                409,
                "소분류가 있는 분류는 지울 수 없습니다. 소분류를 먼저 정리해 주세요.",
                False,
                {"child_count": children},
            )
        for post in list(Post.objects.select_for_update().filter(category_id=cat.id)):
            post.category = None
            if post.trashed:  # reflected without a revision; the trash is read-only (13.2)
                post.save(update_fields=["category"])
            else:
                core.commit_revision(post, None, now=now)
        cat.delete()


def list_categories(
    owner_id: uuid.UUID, cursor: str | None, limit: int
) -> tuple[list[dict[str, Any]], str | None]:
    queryset = Category.objects.filter(owner_id=owner_id).annotate(
        n_posts=Count("posts", filter=Q(posts__trashed=False))
    )
    rows, next_cursor = _name_page(queryset, cursor, limit)
    return [category_dict(c, c.n_posts) for c in rows], next_cursor


# --- tags ----------------------------------------------------------------------------------


def tag_dict(tag: Tag, post_count: int) -> dict[str, Any]:
    return {
        "id": str(tag.id),
        "name": tag.name,
        "post_count": post_count,
        "created_at": tag.created_at.isoformat(),
    }


def _tag_name(name: str) -> tuple[str, str]:
    cleaned = clean_tag_name(name)
    if not 1 <= len(cleaned) <= 100:
        raise errors.invalid("name", "태그 이름은 1~100자여야 합니다.")
    if "," in cleaned:
        raise errors.invalid("name", "태그 이름에는 쉼표를 쓸 수 없습니다.")
    return cleaned, norm(cleaned)


def _check_tag_free(owner_id: uuid.UUID, name_norm: str, exclude: uuid.UUID | None) -> None:
    clash = Tag.objects.filter(owner_id=owner_id, name_norm=name_norm)
    if exclude is not None:
        clash = clash.exclude(id=exclude)
    existing = clash.first()
    if existing is not None:
        raise errors.name_conflict(existing.id, "태그")


def _tag_count(tag: Tag) -> int:
    return PostTag.objects.filter(tag_id=tag.id, post__trashed=False).count()


def create_tag(owner_id: uuid.UUID, name: str) -> dict[str, Any]:
    cleaned, name_norm = _tag_name(name)
    if Tag.objects.filter(owner_id=owner_id).count() >= MAX_TAGS:
        raise errors.limit_exceeded(MAX_TAGS, "태그")
    _check_tag_free(owner_id, name_norm, None)
    try:
        with transaction.atomic():
            tag = Tag.objects.create(owner_id=owner_id, name=cleaned, name_norm=name_norm)
    except IntegrityError:
        _check_tag_free(owner_id, name_norm, None)
        raise
    return tag_dict(tag, 0)


def rename_tag(owner_id: uuid.UUID, tag_id: uuid.UUID, name: str) -> dict[str, Any]:
    cleaned, name_norm = _tag_name(name)
    with transaction.atomic():
        tag = Tag.objects.select_for_update().filter(id=tag_id, owner_id=owner_id).first()
        if tag is None:
            raise errors.not_found()
        _check_tag_free(owner_id, name_norm, tag.id)
        tag.name, tag.name_norm = cleaned, name_norm
        try:
            with transaction.atomic():
                tag.save()
        except IntegrityError:
            _check_tag_free(owner_id, name_norm, tag.id)
            raise
    return tag_dict(tag, _tag_count(tag))


def delete_tag(owner_id: uuid.UUID, tag_id: uuid.UUID) -> None:
    now = timezone.now()
    with transaction.atomic():
        tag = Tag.objects.select_for_update().filter(id=tag_id, owner_id=owner_id).first()
        if tag is None:
            raise errors.not_found()
        post_ids = list(PostTag.objects.filter(tag_id=tag.id).values_list("post_id", flat=True))
        for post in list(Post.objects.select_for_update().filter(id__in=post_ids)):
            PostTag.objects.filter(post_id=post.id, tag_id=tag.id).delete()
            if not post.trashed:
                core.commit_revision(post, None, now=now)
        tag.delete()


def list_tags(
    owner_id: uuid.UUID, cursor: str | None, limit: int
) -> tuple[list[dict[str, Any]], str | None]:
    queryset = Tag.objects.filter(owner_id=owner_id).annotate(
        n_posts=Count("post_tags", filter=Q(post_tags__post__trashed=False))
    )
    rows, next_cursor = _name_page(queryset, cursor, limit)
    return [tag_dict(t, t.n_posts) for t in rows], next_cursor


# --- references from posts -----------------------------------------------------------------


def resolve_refs(
    owner_id: uuid.UUID, category_id: uuid.UUID | None, tag_ids: Sequence[uuid.UUID]
) -> list[Tag]:
    """The caller's tags; another owner's or unknown ids are 422 (13.7). Checks the category too."""
    if (
        category_id is not None
        and not Category.objects.filter(id=category_id, owner_id=owner_id).exists()
    ):
        raise errors.invalid("category_id", "존재하지 않는 분류입니다.")
    unique = list(dict.fromkeys(tag_ids))
    if len(unique) > MAX_POST_TAGS:
        raise errors.invalid("tag_ids", f"태그는 글마다 {MAX_POST_TAGS}개까지 붙일 수 있습니다.")
    tags = list(Tag.objects.filter(owner_id=owner_id, id__in=unique))
    if len(tags) != len(unique):
        raise errors.invalid("tag_ids", "존재하지 않는 태그가 있습니다.")
    return tags


def category_scope(owner_id: uuid.UUID, category_id: uuid.UUID) -> tuple[uuid.UUID, ...]:
    cat = Category.objects.filter(id=category_id, owner_id=owner_id).first()
    if cat is None:
        raise AppError.from_code(ErrorCode.NOT_FOUND)
    children = Category.objects.filter(parent_id=cat.id, owner_id=owner_id).order_by(
        "name_norm", "id"
    )
    return (cat.id, *[c.id for c in children])
