"""List, search and the home dashboard (13.6, 13.9)."""

from __future__ import annotations

import hashlib
import json
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from django.db.models import (
    Case,
    Exists,
    F,
    IntegerField,
    OuterRef,
    Q,
    QuerySet,
    Value,
    When,
)

from apps.posts import core, errors, taxonomy
from apps.posts.dto import PostSummary
from apps.posts.models import Category, Post, PostSearchText, PostTag
from apps.posts.textutil import norm, snippet_segments, split_terms, title_segments

SORTS = ("UPDATED_DESC", "CREATED_DESC", "TITLE_ASC", "RELEVANCE")
DEFAULT_LIMIT = 20
MAX_LIMIT = 100
W_TITLE, W_TAG, W_CATEGORY, W_BODY = 8, 4, 2, 1


@dataclass(frozen=True)
class ListParams:
    q: str | None = None
    category_id: uuid.UUID | None = None
    tag_id: uuid.UUID | None = None
    favorite: bool | None = None
    archived: bool | None = None
    trashed: bool | None = None
    editing_state: str | None = None
    sort: str | None = None
    limit: int = DEFAULT_LIMIT
    cursor: str | None = None


def clean_query(q: str | None) -> str | None:
    if q is None:
        return None
    text = q.strip()
    if not 1 <= len(text) <= 100:
        raise errors.invalid("q", "검색어는 1~100자여야 합니다.")
    return text


def _term_conditions(term: str) -> tuple[Q, Exists, Q, Q]:
    tag = Exists(PostTag.objects.filter(post_id=OuterRef("pk"), tag__name_norm__contains=term))
    return (
        Q(title_norm__contains=term),
        tag,
        Q(category__name_norm__contains=term) | Q(category__parent__name_norm__contains=term),
        Q(search_text__body_norm__contains=term),
    )


def _apply_search(queryset: QuerySet[Post], terms: list[str]) -> QuerySet[Post]:
    score: Any = Value(0, output_field=IntegerField())
    for term in terms:
        title, tag, category, body = _term_conditions(term)
        queryset = queryset.filter(title | tag | category | body)
        for cond, weight in (
            (title, W_TITLE),
            (tag, W_TAG),
            (category, W_CATEGORY),
            (body, W_BODY),
        ):
            score = score + Case(
                When(cond, then=Value(weight)), default=Value(0), output_field=IntegerField()
            )
    return queryset.annotate(score=score)


def _filtered(owner_id: uuid.UUID, params: ListParams, terms: list[str]) -> QuerySet[Post]:
    queryset = Post.objects.filter(owner_id=owner_id, trashed=bool(params.trashed))
    if params.archived is not None:
        queryset = queryset.filter(archived=params.archived)
    elif not terms:
        queryset = queryset.filter(archived=False)
    if params.favorite is not None:
        queryset = queryset.filter(favorite=params.favorite)
    if params.editing_state is not None:
        queryset = queryset.filter(editing_state=params.editing_state)
    if params.category_id is not None:
        ids = list(
            Category.objects.filter(owner_id=owner_id)
            .filter(Q(id=params.category_id) | Q(parent_id=params.category_id))
            .values_list("id", flat=True)
        )
        queryset = queryset.filter(category_id__in=ids)
    if params.tag_id is not None:
        queryset = queryset.filter(
            Exists(
                PostTag.objects.filter(
                    post_id=OuterRef("pk"), tag_id=params.tag_id, tag__owner_id=owner_id
                )
            )
        )
    if terms:
        queryset = _apply_search(queryset, terms)
    return queryset


# --- cursor --------------------------------------------------------------------------------


def _filter_hash(params: ListParams, sort: str, q: str | None) -> str:
    data = {
        "q": norm(q) if q else None,
        "category_id": str(params.category_id) if params.category_id else None,
        "tag_id": str(params.tag_id) if params.tag_id else None,
        "favorite": params.favorite,
        "archived": params.archived,
        "trashed": bool(params.trashed),
        "editing_state": params.editing_state,
        "sort": sort,
    }
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()[:16]


def _key_of(row: Post, sort: str) -> list[Any]:
    if sort == "CREATED_DESC":
        return [row.created_at.isoformat(), str(row.id)]
    if sort == "TITLE_ASC":
        return [row.title_norm, str(row.id)]
    if sort == "RELEVANCE":
        return [int(row.score), row.updated_at.isoformat(), str(row.id)]  # type: ignore[attr-defined]
    return [row.updated_at.isoformat(), str(row.id)]


def _after(queryset: QuerySet[Post], sort: str, key: list[Any]) -> QuerySet[Post]:
    try:
        if sort == "TITLE_ASC":
            title, ident = str(key[0]), uuid.UUID(str(key[1]))
            return queryset.filter(Q(title_norm__gt=title) | Q(title_norm=title, id__gt=ident))
        if sort == "RELEVANCE":
            score, when, ident = int(key[0]), datetime.fromisoformat(key[1]), uuid.UUID(str(key[2]))
            return queryset.filter(
                Q(score__lt=score)
                | Q(score=score, updated_at__lt=when)
                | Q(score=score, updated_at=when, id__lt=ident)
            )
        field = "created_at" if sort == "CREATED_DESC" else "updated_at"
        when, ident = datetime.fromisoformat(key[0]), uuid.UUID(str(key[1]))
        return queryset.filter(Q(**{f"{field}__lt": when}) | Q(**{field: when, "id__lt": ident}))
    except (IndexError, ValueError, TypeError) as exc:
        raise errors.invalid("cursor", "올바르지 않은 cursor입니다.") from exc


_ORDER = {
    "UPDATED_DESC": ("-updated_at", "-id"),
    "CREATED_DESC": ("-created_at", "-id"),
    "TITLE_ASC": ("title_norm", "id"),
    "RELEVANCE": ("-score", "-updated_at", "-id"),
}


# --- match display -------------------------------------------------------------------------


def _matches(rows: list[Post], terms: list[str]) -> dict[uuid.UUID, dict[str, Any]]:
    ids = [p.id for p in rows]
    tag_norms: dict[uuid.UUID, list[str]] = {i: [] for i in ids}
    for post_id, name in PostTag.objects.filter(post_id__in=ids).values_list(
        "post_id", "tag__name_norm"
    ):
        tag_norms[post_id].append(name)
    categories = {
        c.id: c
        for c in Category.objects.filter(
            id__in=[p.category_id for p in rows if p.category_id]
        ).select_related("parent")
    }
    bodies = {
        pid: (text, text_norm)
        for pid, text, text_norm in PostSearchText.objects.filter(post_id__in=ids).values_list(
            "post_id", "body_text", "body_norm"
        )
    }

    def any_term(text: str) -> bool:
        return any(t in text for t in terms)

    result: dict[uuid.UUID, dict[str, Any]] = {}
    for post in rows:
        cat = categories.get(post.category_id) if post.category_id else None
        cat_norms = [cat.name_norm, *([cat.parent.name_norm] if cat.parent else [])] if cat else []
        text, text_norm = bodies.get(post.id, ("", ""))
        flags = {
            "TITLE": any_term(post.title_norm),
            "TAG": any(any_term(n) for n in tag_norms[post.id]),
            "CATEGORY": any(any_term(n) for n in cat_norms),
            "BODY": any_term(text_norm),
        }
        result[post.id] = {
            "fields": [name for name, hit in flags.items() if hit],
            "title": title_segments(post.title, terms),
            "snippet": snippet_segments(text, terms) if flags["BODY"] else [],
        }
    return result


# --- public --------------------------------------------------------------------------------


def list_posts(owner_id: uuid.UUID, params: ListParams) -> tuple[list[dict[str, Any]], str | None]:
    q = clean_query(params.q)
    terms = split_terms(q) if q else []
    if params.sort is not None and params.sort not in SORTS:
        raise errors.invalid("sort", "알 수 없는 정렬입니다.")
    sort = params.sort or ("RELEVANCE" if q else "UPDATED_DESC")
    if sort == "RELEVANCE" and not q:
        raise errors.invalid("sort", "RELEVANCE는 검색어가 있을 때만 쓸 수 있습니다.")
    if not 1 <= params.limit <= MAX_LIMIT:
        raise errors.invalid("limit", "limit은 1~100이어야 합니다.")
    fingerprint = _filter_hash(params, sort, q)

    queryset = _filtered(owner_id, params, terms)
    if params.cursor:
        data = taxonomy.decode_cursor(params.cursor)
        if data.get("h") != fingerprint or not isinstance(data.get("k"), list):
            raise errors.invalid("cursor", "이 cursor는 다른 조건의 목록에서 만든 것입니다.")
        queryset = _after(queryset, sort, data["k"])
    rows = list(queryset.order_by(*_ORDER[sort])[: params.limit + 1])
    next_cursor = None
    if len(rows) > params.limit:
        rows = rows[: params.limit]
        next_cursor = taxonomy.encode_cursor({"h": fingerprint, "k": _key_of(rows[-1], sort)})
    items = [s.to_dict() for s in core.summaries(rows)]
    if terms:
        matches = _matches(rows, terms)
        for item, row in zip(items, rows, strict=True):
            item["match"] = matches[row.id]
    return items, next_cursor


def search_summaries(owner_id: uuid.UUID, q: str, limit: int) -> list[PostSummary]:
    """Search for other modules: not trashed, archived included, best match first."""
    text = clean_query(q)
    terms = split_terms(text) if text else []
    queryset = _filtered(owner_id, ListParams(q=text), terms)
    return core.summaries(list(queryset.order_by(*_ORDER["RELEVANCE"])[: max(1, limit)]))


def dashboard(owner_id: uuid.UUID) -> dict[str, Any]:
    live = Post.objects.filter(owner_id=owner_id, trashed=False)
    drafts = live.filter(editing_state="DRAFT", archived=False)
    order = ("-updated_at", "-id")
    return {
        "total": live.count(),
        "draft": drafts.count(),
        "published_current": live.filter(published_revision=F("revision")).count(),
        "recent": [s.to_dict() for s in core.summaries(list(live.order_by(*order)[:5]))],
        "drafts": [s.to_dict() for s in core.summaries(list(drafts.order_by(*order)[:5]))],
    }
