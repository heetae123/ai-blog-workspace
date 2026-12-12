"""Idempotency keys per (owner, key), kept 24 hours (13.1, 13.8)."""

from __future__ import annotations

import hashlib
import json
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

from django.db import IntegrityError, transaction
from django.utils import timezone

from apps.posts.models import IdempotencyRecord
from shared.errors import AppError, ErrorCode

RETENTION = timedelta(hours=24)
MAX_BODY_BYTES = 64 * 1024


@dataclass(frozen=True)
class Replay:
    status: int
    body: Any


def digest(operation: str, payload: Any) -> str:
    text = json.dumps(
        {"op": operation, "payload": payload}, sort_keys=True, ensure_ascii=False, default=str
    )
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def find_replay(owner_id: uuid.UUID, key: uuid.UUID, request_hash: str) -> Replay | None:
    """The first response for this key; DUPLICATE_REQUEST when the key was used for
    another request."""
    record = IdempotencyRecord.objects.filter(owner_id=owner_id, key=key).first()
    if record is None:
        return None
    if timezone.now() - record.created_at > RETENTION:
        record.delete()
        return None
    if record.request_hash != request_hash:
        raise AppError.from_code(ErrorCode.DUPLICATE_REQUEST)
    return Replay(record.response_status, record.response_body)


def _fit(body: Any) -> Any:
    """Keep the stored response under 64 KiB (long warning lists are cut, nothing else is)."""
    if body is None or len(json.dumps(body, ensure_ascii=False).encode("utf-8")) <= MAX_BODY_BYTES:
        return body
    shrunk = dict(body)
    warnings = list(shrunk.get("warnings") or [])
    while warnings and len(json.dumps(shrunk, ensure_ascii=False).encode("utf-8")) > MAX_BODY_BYTES:
        warnings = warnings[: len(warnings) // 2]
        shrunk["warnings"] = warnings
    return shrunk


def record(
    owner_id: uuid.UUID,
    key: uuid.UUID,
    operation: str,
    request_hash: str,
    status: int,
    body: Any,
) -> None:
    IdempotencyRecord.objects.create(
        owner_id=owner_id,
        key=key,
        operation=operation,
        request_hash=request_hash,
        response_status=status,
        response_body=_fit(body),
    )


def purge_expired(now: Any = None) -> int:
    cutoff = (now or timezone.now()) - RETENTION
    with transaction.atomic():
        deleted, _ = IdempotencyRecord.objects.filter(created_at__lt=cutoff).delete()
    return int(deleted)


def run(
    owner_id: uuid.UUID,
    key: uuid.UUID,
    operation: str,
    payload: Any,
    produce: Callable[[], tuple[int, Any]],
) -> tuple[int, Any]:
    """Run `produce` once per (owner, key): a repeat returns the first response, a different request
    with the same key is DUPLICATE_REQUEST. `produce` runs in a transaction with the record,
    so a lost race rolls everything back and the loser replays the winner's result."""
    request_hash = digest(operation, payload)
    for attempt in (1, 2):
        replay = find_replay(owner_id, key, request_hash)
        if replay is not None:
            return replay.status, replay.body
        try:
            with transaction.atomic():
                status, body = produce()
                record(owner_id, key, operation, request_hash, status, body)
            return status, body
        except IntegrityError:
            if attempt == 2:
                raise
    raise AssertionError("unreachable")  # pragma: no cover
