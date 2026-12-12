"""References and post links (MODULE_CONTRACTS 15.6). The server never requests a URL or a
Drive file."""

from __future__ import annotations

import re
import uuid
from collections.abc import Mapping
from datetime import datetime
from typing import Any

from django.db import IntegrityError, transaction
from django.db.models import Count, IntegerField, OuterRef, Q, QuerySet, Subquery
from django.db.models.functions import Coalesce
from django.utils import timezone

from apps.assets import conf, errors
from apps.assets.dto import ReferenceView
from apps.assets.models import Asset, PostReference, Reference
from apps.assets.textutil import decode_cursor, encode_cursor, norm, terms
from apps.posts import interfaces as posts

DRIVE_OPEN = "https://drive.google.com/open?id="
_DRIVE_ID = re.compile(r"^[A-Za-z0-9_-]{10,128}$")
_HOST = re.compile(r"(\[[0-9A-Fa-f:.]+\]|[^:\[\]]+)(:\d{1,5})?")
_BAD_CHARS = re.compile(r"[\s\x00-\x1f\x7f-\x9f]")


def validate_url(raw: str) -> tuple[str, str]:
    """Returns (stored url, duplicate-check key); 422 ``details.fields.url`` on any violation."""
    text = raw.strip()
    if not text or len(text) > 2000:
        raise errors.invalid("url", "URL은 1~2,000자여야 합니다.")
    if _BAD_CHARS.search(text):
        raise errors.invalid("url", "URL에 공백이나 제어 문자를 넣을 수 없습니다.")
    scheme, sep, rest = text.partition("://")
    if not sep or scheme.lower() not in ("http", "https"):
        raise errors.invalid("url", "http 또는 https 주소만 등록할 수 있습니다.")
    end = min((i for i in (rest.find(c) for c in "/?#") if i >= 0), default=len(rest))
    authority, tail = rest[:end], rest[end:]
    if "@" in authority:
        raise errors.invalid(
            "url", "사용자 이름이나 비밀번호가 들어 있는 주소는 등록할 수 없습니다."
        )
    if _HOST.fullmatch(authority) is None:
        raise errors.invalid("url", "주소에 올바른 호스트가 필요합니다.")
    stored = f"{scheme.lower()}://{authority.lower()}{tail}"
    path_and_query = tail.split("#", 1)[0]
    path, _, query = path_and_query.partition("?")
    key = f"{scheme.lower()}://{authority.lower()}{'' if path == '/' else path}"
    if query:
        key += f"?{query}"
    return stored, key


def _post_count() -> Coalesce:
    links = (
        PostReference.objects.filter(reference=OuterRef("pk"))
        .order_by()
        .values("reference")
        .annotate(c=Count("pk"))
        .values("c")
    )
    return Coalesce(Subquery(links, output_field=IntegerField()), 0)


def with_counts(queryset: QuerySet[Reference]) -> QuerySet[Reference]:
    return queryset.annotate(post_n=_post_count())


def to_view(
    row: Reference, linked_at: datetime | None = None, post_count: int | None = None
) -> ReferenceView:
    return ReferenceView(
        id=row.id,
        owner_id=row.owner_id,
        type=row.type,
        title=row.title,
        url=row.url,
        asset_id=row.asset_id,
        drive_file_id=row.drive_file_id,
        source=row.source,
        author=row.author,
        note=row.note,
        post_count=getattr(row, "post_n", 0) if post_count is None else post_count,
        created_at=row.created_at,
        updated_at=row.updated_at,
        linked_at=linked_at,
    )


def owned(owner_id: uuid.UUID, reference_id: uuid.UUID) -> Reference:
    row = with_counts(Reference.objects.filter(owner_id=owner_id, id=reference_id)).first()
    if row is None:
        raise errors.not_found()
    return row


def _text_norm(row: Reference) -> str:
    return norm(
        " ".join(
            [row.title, row.source, row.author, row.note, row.url or "", row.drive_file_id or ""]
        )
    )


def get(owner_id: uuid.UUID, reference_id: uuid.UUID) -> ReferenceView:
    return to_view(owned(owner_id, reference_id))


def create(owner_id: uuid.UUID, data: Mapping[str, Any]) -> ReferenceView:
    if Reference.objects.filter(owner_id=owner_id).count() >= conf.reference_max_count():
        raise errors.limit_exceeded(conf.reference_max_count(), "참고 자료 개수")
    kind = data["type"]
    now = timezone.now()
    row = Reference(
        owner_id=owner_id,
        type=kind,
        title=data["title"],
        source=data.get("source", ""),
        author=data.get("author", ""),
        note=data.get("note", ""),
        created_at=now,
        updated_at=now,
    )
    lookup: Q
    if kind == "FILE":
        asset = Asset.objects.filter(owner_id=owner_id, id=data["asset_id"]).first()
        if asset is None:
            raise errors.not_found()
        if asset.trashed:
            raise errors.asset_not_usable({asset.id: "TRASHED"})
        row.asset = asset
        lookup = Q(asset=asset)
    elif kind == "URL":
        row.url, row.url_norm = validate_url(data["url"])
        lookup = Q(url_norm=row.url_norm)
    else:
        row.drive_file_id = data["drive_file_id"]
        row.url = f"{DRIVE_OPEN}{row.drive_file_id}"
        lookup = Q(drive_file_id=row.drive_file_id)
    row.text_norm = _text_norm(row)
    _raise_if_duplicate(owner_id, lookup)
    try:
        with transaction.atomic():
            row.save(force_insert=True)
    except IntegrityError:
        _raise_if_duplicate(owner_id, lookup)
        raise
    return get(owner_id, row.id)


def _raise_if_duplicate(owner_id: uuid.UUID, lookup: Q, exclude: uuid.UUID | None = None) -> None:
    query = Reference.objects.filter(lookup, owner_id=owner_id)
    if exclude is not None:
        query = query.exclude(id=exclude)
    existing = query.first()
    if existing is not None:
        raise errors.reference_duplicate(existing.id)


def patch(owner_id: uuid.UUID, reference_id: uuid.UUID, data: Mapping[str, Any]) -> ReferenceView:
    with transaction.atomic():
        row = (
            Reference.objects.select_for_update().filter(owner_id=owner_id, id=reference_id).first()
        )
        if row is None:
            raise errors.not_found()
        for name in ("title", "source", "author", "note"):
            if name in data:
                setattr(row, name, data[name])
        if "url" in data:
            if row.type != "URL":
                raise errors.invalid("url", "URL 자료만 주소를 바꿀 수 있습니다.")
            row.url, row.url_norm = validate_url(data["url"])
            _raise_if_duplicate(owner_id, Q(url_norm=row.url_norm), exclude=row.id)
        row.text_norm = _text_norm(row)
        row.updated_at = timezone.now()
        row.save()
    return get(owner_id, reference_id)


def delete(owner_id: uuid.UUID, reference_id: uuid.UUID) -> None:
    with transaction.atomic():
        row = (
            Reference.objects.select_for_update().filter(owner_id=owner_id, id=reference_id).first()
        )
        if row is None:
            raise errors.not_found()
        linked = PostReference.objects.filter(reference=row).count()
        if linked:
            raise errors.reference_in_use(linked)
        row.delete()


# --- lists ------------------------------------------------------------------------------------


def _page(
    queryset: QuerySet[Any],
    *,
    when_field: str,
    fingerprint: str,
    limit: int,
    cursor: str | None,
    key_of: Any,
) -> tuple[list[Any], str | None]:
    if cursor:
        key = decode_cursor(cursor, fingerprint)
        try:
            when, ident = datetime.fromisoformat(key[0]), uuid.UUID(str(key[1]))
        except (ValueError, TypeError) as exc:
            raise errors.invalid("cursor", "올바르지 않은 cursor입니다.") from exc
        id_field = "reference_id" if when_field == "linked_at" else "id"
        queryset = queryset.filter(
            Q(**{f"{when_field}__lt": when}) | Q(**{when_field: when, f"{id_field}__lt": ident})
        )
    order = ("-linked_at", "-reference_id") if when_field == "linked_at" else ("-updated_at", "-id")
    rows = list(queryset.order_by(*order)[: limit + 1])
    page = rows[:limit]
    next_cursor = None
    if len(rows) > limit:
        next_cursor = encode_cursor({"h": fingerprint, "k": key_of(page[-1])})
    return page, next_cursor


def list_page(
    owner_id: uuid.UUID, *, q: str | None, type_: str | None, limit: int, cursor: str | None
) -> dict[str, Any]:
    queryset = with_counts(Reference.objects.filter(owner_id=owner_id))
    if type_:
        queryset = queryset.filter(type=type_)
    for term in terms(q or ""):
        queryset = queryset.filter(text_norm__contains=term)
    page, next_cursor = _page(
        queryset,
        when_field="updated_at",
        fingerprint=f"{q}|{type_}",
        limit=limit,
        cursor=cursor,
        key_of=lambda r: [r.updated_at.isoformat(), str(r.id)],
    )
    return {"items": [to_view(r).to_dict() for r in page], "next_cursor": next_cursor}


def post_page(
    owner_id: uuid.UUID, post_id: uuid.UUID, *, limit: int, cursor: str | None
) -> dict[str, Any]:
    posts.authorized_post(owner_id, post_id)
    queryset = PostReference.objects.filter(post_id=post_id, reference__owner_id=owner_id)
    page, next_cursor = _page(
        queryset.select_related("reference"),
        when_field="linked_at",
        fingerprint=f"post:{post_id}",
        limit=limit,
        cursor=cursor,
        key_of=lambda link: [link.linked_at.isoformat(), str(link.reference_id)],
    )
    counts = {
        r.id: getattr(r, "post_n", 0)
        for r in with_counts(Reference.objects.filter(id__in=[link.reference_id for link in page]))
    }
    items = []
    for link in page:
        view = to_view(link.reference, link.linked_at, counts.get(link.reference_id, 0))
        items.append(view.to_dict())
    return {"items": items, "next_cursor": next_cursor}


def link(owner_id: uuid.UUID, post_id: uuid.UUID, reference_id: uuid.UUID) -> None:
    posts.authorized_post(owner_id, post_id, allow_trashed=False)
    with transaction.atomic():
        row = (
            Reference.objects.select_for_update().filter(owner_id=owner_id, id=reference_id).first()
        )
        if row is None:
            raise errors.not_found()
        if PostReference.objects.filter(post_id=post_id, reference=row).exists():
            return
        if PostReference.objects.filter(post_id=post_id).count() >= conf.post_reference_max():
            raise errors.limit_exceeded(conf.post_reference_max(), "글당 참고 자료 연결")
        PostReference.objects.get_or_create(post_id=post_id, reference=row)


def unlink(owner_id: uuid.UUID, post_id: uuid.UUID, reference_id: uuid.UUID) -> None:
    posts.authorized_post(owner_id, post_id)
    PostReference.objects.filter(
        post_id=post_id, reference_id=reference_id, reference__owner_id=owner_id
    ).delete()
