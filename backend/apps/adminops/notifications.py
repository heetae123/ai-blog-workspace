"""Notification creation, listing, read state and retention (MODULE_CONTRACTS 20.6)."""

from __future__ import annotations

import base64
import binascii
import json
import uuid
from datetime import datetime, timedelta
from typing import Any

from django.db import IntegrityError, transaction
from django.db.models import Count, Q

from apps.accounts.interfaces import list_admin_ids
from apps.adminops import clock
from apps.adminops.models import NOTIFICATION_KINDS, SEVERITIES, Notification
from shared.errors import AppError, ErrorCode
from shared.logging import redact_text

TITLE_MAX = 120
MESSAGE_MAX = 1000
DEFAULT_LIMIT = 20
MAX_LIMIT = 100
READ_RETENTION = timedelta(days=30)
UNREAD_RETENTION = timedelta(days=90)
PER_USER_CAP = 500


def _check_target(target: str | None) -> str | None:
    if target is None:
        return None
    if not target.startswith("/") or target.startswith("//") or len(target) > 512:
        raise ValueError(f"target must be a same-origin path starting with '/': {target!r}")
    if "\\" in target or any(ch in target for ch in "\r\n\t "):
        raise ValueError("target contains forbidden characters")
    return target


def create(
    owner_id: uuid.UUID,
    *,
    kind: str,
    severity: str,
    title: str,
    body: str,
    target: str | None = None,
    job_id: uuid.UUID | None = None,
    dedupe_key: str | None = None,
) -> uuid.UUID | None:
    if kind not in NOTIFICATION_KINDS:
        raise ValueError(f"unknown notification kind: {kind!r}")
    if severity not in SEVERITIES:
        raise ValueError(f"unknown severity: {severity!r}")
    clean_target = _check_target(target)
    with transaction.atomic():
        if (
            dedupe_key
            and Notification.objects.filter(owner_id=owner_id, dedupe_key=dedupe_key).exists()
        ):
            return None
        try:
            with transaction.atomic():
                row = Notification.objects.create(
                    owner_id=owner_id,
                    kind=kind,
                    severity=severity,
                    title=redact_text(title)[:TITLE_MAX] or "알림",
                    message=redact_text(body)[:MESSAGE_MAX],
                    target=clean_target,
                    job_id=job_id,
                    dedupe_key=dedupe_key,
                    created_at=clock.now(),
                )
        except IntegrityError:
            if dedupe_key:
                return None  # a concurrent creator won the unique (owner, dedupe_key)
            raise
    return row.id


def create_for_admins(
    *,
    kind: str,
    severity: str,
    title: str,
    body: str,
    target: str | None = None,
    dedupe_key: str | None = None,
) -> int:
    created = 0
    for admin_id in list_admin_ids():
        made = create(
            admin_id,
            kind=kind,
            severity=severity,
            title=title,
            body=body,
            target=target,
            dedupe_key=dedupe_key,
        )
        created += 1 if made else 0
    return created


def unread_count(owner_id: uuid.UUID) -> int:
    return Notification.objects.filter(owner_id=owner_id, read_at__isnull=True).count()


# --- reading --------------------------------------------------------------------------------


def _bad_query(field: str, text: str) -> AppError:
    return AppError.from_code(ErrorCode.VALIDATION_FAILED, details={"fields": {field: [text]}})


def _encode_cursor(row: Notification, unread: bool) -> str:
    raw = json.dumps([row.created_at.isoformat(), str(row.id), unread]).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _decode_cursor(cursor: str, unread: bool) -> tuple[datetime, uuid.UUID]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        stamp, ident, flag = json.loads(base64.urlsafe_b64decode(padded))
        created = datetime.fromisoformat(stamp)
        parsed = uuid.UUID(ident)
    except (ValueError, TypeError, binascii.Error):
        raise _bad_query("cursor", "올바르지 않은 cursor입니다.") from None
    if flag != unread:
        raise _bad_query("cursor", "다른 조건에서 받은 cursor입니다.")
    return created, parsed


def to_dict(row: Notification) -> dict[str, Any]:
    body: dict[str, Any] = {
        "id": str(row.id),
        "kind": row.kind,
        "title": row.title,
        "message": row.message,
        "severity": row.severity,
        "target": row.target,
        "read": row.read_at is not None,
        "read_at": row.read_at.isoformat() if row.read_at else None,
        "created_at": row.created_at.isoformat(),
    }
    if row.job_id is not None:
        body["job_id"] = str(row.job_id)
    return body


def list_page(
    owner_id: uuid.UUID, *, cursor: str | None, limit: int, unread_only: bool
) -> dict[str, Any]:
    qs = Notification.objects.filter(owner_id=owner_id)
    if unread_only:
        qs = qs.filter(read_at__isnull=True)
    if cursor:
        created, ident = _decode_cursor(cursor, unread_only)
        qs = qs.filter(Q(created_at__lt=created) | Q(created_at=created, id__lt=ident))
    rows = list(qs.order_by("-created_at", "-id")[: limit + 1])
    page = rows[:limit]
    next_cursor = _encode_cursor(page[-1], unread_only) if len(rows) > limit and page else None
    return {
        "items": [to_dict(r) for r in page],
        "next_cursor": next_cursor,
        "unread_count": unread_count(owner_id),
    }


def mark_read(owner_id: uuid.UUID, notification_id: uuid.UUID) -> None:
    """Idempotent. Another user's or an unknown id is 404 (no existence leak)."""
    row = Notification.objects.filter(id=notification_id, owner_id=owner_id).first()
    if row is None:
        raise AppError.from_code(ErrorCode.NOT_FOUND)
    Notification.objects.filter(id=row.id, read_at__isnull=True).update(read_at=clock.now())


def mark_all_read(owner_id: uuid.UUID) -> int:
    return Notification.objects.filter(owner_id=owner_id, read_at__isnull=True).update(
        read_at=clock.now()
    )


# --- retention ------------------------------------------------------------------------------


def prune() -> int:
    """Read ones after 30 days, unread after 90 days, at most 500 per user (read ones first)."""
    now = clock.now()
    deleted, _ = Notification.objects.filter(
        Q(read_at__lt=now - READ_RETENTION)
        | Q(read_at__isnull=True, created_at__lt=now - UNREAD_RETENTION)
    ).delete()
    over = (
        Notification.objects.values("owner_id").annotate(n=Count("id")).filter(n__gt=PER_USER_CAP)
    )
    for entry in list(over):
        excess = entry["n"] - PER_USER_CAP
        ids = list(
            Notification.objects.filter(owner_id=entry["owner_id"], read_at__isnull=False)
            .order_by("created_at", "id")
            .values_list("id", flat=True)[:excess]
        )
        gone, _ = Notification.objects.filter(id__in=ids).delete()
        deleted += gone
    return deleted
