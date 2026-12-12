"""Relation CRUD and list (MODULE_CONTRACTS 18.1, 18.2)."""

from __future__ import annotations

import uuid
from collections.abc import Iterable, Mapping
from datetime import datetime
from typing import Any

from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone

from apps.graph import errors
from apps.graph.constants import DIRECTED, OWNER_LIMIT, POST_LIMIT, TYPES
from apps.graph.models import Relation
from apps.posts import interfaces as posts_api
from apps.posts.interfaces import PostSummary


def normalize(type_: str, source: uuid.UUID, target: uuid.UUID) -> tuple[uuid.UUID, uuid.UUID]:
    """RELATED is undirected: the smaller lowercase UUID string is the source."""
    if type_ == "RELATED" and str(source).lower() > str(target).lower():
        return target, source
    return source, target


def _clean(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    return value or None


def titles_of(
    owner_id: uuid.UUID, ids: Iterable[uuid.UUID], *, trashed: bool
) -> dict[uuid.UUID, str]:
    wanted = list(set(ids))
    if not wanted:
        return {}
    rows = posts_api.list_post_summaries(owner_id, post_ids=wanted, include_trashed=trashed)
    return {p.id: p.title for p in rows}


def to_dict(row: Any, titles: Mapping[uuid.UUID, str]) -> dict[str, Any]:
    return {
        "id": str(row.id),
        "source_id": str(row.source_id),
        "target_id": str(row.target_id),
        "type": row.type,
        "directed": row.type in DIRECTED,
        "label": row.label,
        "note": row.note,
        "source_title": titles.get(row.source_id, ""),
        "target_title": titles.get(row.target_id, ""),
        "created_at": row.created_at.isoformat(),
        "updated_at": row.updated_at.isoformat(),
    }


def _render(owner_id: uuid.UUID, row: Any) -> dict[str, Any]:
    titles = titles_of(owner_id, [row.source_id, row.target_id], trashed=True)
    return to_dict(row, titles)


def _existing(owner_id: uuid.UUID, type_: str, source: uuid.UUID, target: uuid.UUID) -> Any:
    return Relation.objects.filter(
        owner_id=owner_id, type=type_, source_id=source, target_id=target
    ).first()


def _check_limits(owner_id: uuid.UUID, endpoints: tuple[uuid.UUID, uuid.UUID]) -> None:
    if Relation.objects.filter(owner_id=owner_id).count() >= OWNER_LIMIT:
        raise errors.limit_exceeded(OWNER_LIMIT, "전체")
    for post_id in endpoints:
        count = Relation.objects.filter(
            Q(source_id=post_id) | Q(target_id=post_id), owner_id=owner_id
        ).count()
        if count >= POST_LIMIT:
            raise errors.limit_exceeded(POST_LIMIT, "글 하나의")


def create(owner_id: uuid.UUID, data: Mapping[str, Any]) -> dict[str, Any]:
    type_: str = data["type"]
    if data["source_id"] == data["target_id"]:
        raise errors.self_relation()
    posts_api.authorized_post(owner_id, data["source_id"], allow_trashed=False)
    posts_api.authorized_post(owner_id, data["target_id"], allow_trashed=False)
    source, target = normalize(type_, data["source_id"], data["target_id"])
    with transaction.atomic():
        found = _existing(owner_id, type_, source, target)
        if found is not None:
            raise errors.duplicate(found.id)
        _check_limits(owner_id, (source, target))
        try:
            with transaction.atomic():
                row = Relation.objects.create(
                    owner_id=owner_id,
                    type=type_,
                    source_id=source,
                    target_id=target,
                    label=_clean(data.get("label")),
                    note=_clean(data.get("note")),
                )
        except IntegrityError as exc:  # a concurrent request won the unique constraint
            winner = _existing(owner_id, type_, source, target)
            if winner is None:
                raise
            raise errors.duplicate(winner.id) from exc
    return _render(owner_id, row)


def _owned(owner_id: uuid.UUID, relation_id: uuid.UUID, *, lock: bool = False) -> Any:
    queryset = Relation.objects.filter(owner_id=owner_id, id=relation_id)
    if lock:
        queryset = queryset.select_for_update()
    row = queryset.first()
    if row is None:
        raise errors.not_found()
    return row


def patch(owner_id: uuid.UUID, relation_id: uuid.UUID, data: Mapping[str, Any]) -> dict[str, Any]:
    with transaction.atomic():
        row = _owned(owner_id, relation_id, lock=True)
        new_type: str = data.get("type", row.type)
        source, target = row.source_id, row.target_id
        if data.get("reverse"):
            if new_type not in DIRECTED:
                raise errors.invalid(
                    "reverse", "관련(RELATED) 관계는 방향이 없어 뒤집을 수 없습니다."
                )
            source, target = target, source
        source, target = normalize(new_type, source, target)
        if (new_type, source, target) != (row.type, row.source_id, row.target_id):
            clash = _existing(owner_id, new_type, source, target)
            if clash is not None and clash.id != row.id:
                raise errors.duplicate(clash.id)
        row.type, row.source_id, row.target_id = new_type, source, target
        if "label" in data:
            row.label = _clean(data["label"])
        if "note" in data:
            row.note = _clean(data["note"])
        row.updated_at = timezone.now()
        try:
            with transaction.atomic():
                row.save()
        except IntegrityError as exc:
            clash = _existing(owner_id, new_type, source, target)
            if clash is None:
                raise
            raise errors.duplicate(clash.id) from exc
    return _render(owner_id, row)


def delete(owner_id: uuid.UUID, relation_id: uuid.UUID) -> None:
    with transaction.atomic():
        _owned(owner_id, relation_id, lock=True).delete()


# --- list (cursor over (updated_at desc, id desc)) ---------------------------------------------


def _cursor_key(row: Any) -> list[str]:
    return [row.updated_at.isoformat(), str(row.id)]


def _decode(cursor: str, fingerprint: str) -> tuple[datetime, uuid.UUID]:
    from apps.posts.taxonomy import decode_cursor

    data = decode_cursor(cursor)
    try:
        if data["h"] != fingerprint:
            raise errors.invalid("cursor", "이 cursor는 다른 조건의 목록에서 만든 것입니다.")
        return datetime.fromisoformat(data["k"][0]), uuid.UUID(str(data["k"][1]))
    except (KeyError, IndexError, ValueError, TypeError) as exc:
        raise errors.invalid("cursor", "올바르지 않은 cursor입니다.") from exc


def list_relations(
    owner_id: uuid.UUID,
    *,
    post_id: uuid.UUID | None,
    type_: str | None,
    limit: int,
    cursor: str | None,
) -> dict[str, Any]:
    from apps.posts.taxonomy import encode_cursor

    if type_ is not None and type_ not in TYPES:
        raise errors.invalid("type", "알 수 없는 관계 종류입니다.")
    if post_id is not None:
        posts_api.authorized_post(owner_id, post_id)  # 404 for a foreign or missing post
    fingerprint = f"{post_id}|{type_}"
    queryset = Relation.objects.filter(owner_id=owner_id)
    if post_id is not None:
        queryset = queryset.filter(Q(source_id=post_id) | Q(target_id=post_id))
    if type_ is not None:
        queryset = queryset.filter(type=type_)
    if cursor:
        when, ident = _decode(cursor, fingerprint)
        queryset = queryset.filter(Q(updated_at__lt=when) | Q(updated_at=when, id__lt=ident))
    queryset = queryset.order_by("-updated_at", "-id")

    batch = max(limit * 2, 100)
    kept: list[Any] = []
    offset = 0
    exhausted = False
    while len(kept) <= limit and not exhausted:
        rows = list(queryset[offset : offset + batch])
        offset += batch
        exhausted = len(rows) < batch
        visible = _visible_ids(owner_id, rows)
        kept.extend(r for r in rows if r.source_id in visible and r.target_id in visible)
    page = kept[:limit]
    next_cursor = None
    if len(kept) > limit:
        next_cursor = encode_cursor({"h": fingerprint, "k": _cursor_key(page[-1])})
    titles = titles_of(
        owner_id, [i for r in page for i in (r.source_id, r.target_id)], trashed=False
    )
    return {"items": [to_dict(r, titles) for r in page], "next_cursor": next_cursor}


def _visible_ids(owner_id: uuid.UUID, rows: Iterable[Any]) -> set[uuid.UUID]:
    ids = {i for r in rows for i in (r.source_id, r.target_id)}
    if not ids:
        return set()
    return set(titles_of(owner_id, ids, trashed=False))


def visible_posts(owner_id: uuid.UUID) -> dict[uuid.UUID, PostSummary]:
    return {p.id: p for p in posts_api.list_post_summaries(owner_id)}
