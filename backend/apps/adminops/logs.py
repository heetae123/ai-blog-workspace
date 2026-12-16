"""Log queries over the ``EventLog`` table (MODULE_CONTRACTS 20.3)."""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import uuid
from datetime import UTC, datetime
from typing import Any

from django.db.models import Q
from django.utils.dateparse import parse_datetime

from apps.adminops.models import LEVELS, PROCESSES, EventLog
from shared.errors import AppError, ErrorCode

DEFAULT_LIMIT = 50
MAX_LIMIT = 100
_LEVEL_NO = {"DEBUG": 10, "INFO": 20, "WARNING": 30, "ERROR": 40, "CRITICAL": 50}


def _invalid(field: str, text: str) -> AppError:
    return AppError.from_code(ErrorCode.VALIDATION_FAILED, details={"fields": {field: [text]}})


def _parse_time(name: str, raw: str) -> datetime:
    value = parse_datetime(raw)
    if value is None:
        raise _invalid(name, "ISO 8601 날짜·시각이어야 합니다.")
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def parse_query(params: Any) -> dict[str, Any]:
    """Validate GET /admin/logs parameters (422 VALIDATION_FAILED on bad values)."""
    out: dict[str, Any] = {"limit": DEFAULT_LIMIT}
    kind = params.get("kind")
    if kind:
        if kind not in ("EVENT", "AUDIT"):
            raise _invalid("kind", "EVENT 또는 AUDIT여야 합니다.")
        out["kind"] = kind
    process = params.get("process")
    if process:
        if process not in PROCESSES:
            raise _invalid("process", "알 수 없는 처리기입니다.")
        out["process"] = process
    level = params.get("level")
    if level:
        if level not in LEVELS:
            raise _invalid("level", f"허용되는 값: {', '.join(LEVELS)}")
        out["level"] = level
    for name in ("module", "trace_id", "error_code", "action"):
        value = params.get(name)
        if value:
            if len(value) > 100:
                raise _invalid(name, "100자 이하여야 합니다.")
            out[name] = value
    job_id = params.get("job_id")
    if job_id:
        try:
            out["job_id"] = uuid.UUID(job_id)
        except ValueError:
            raise _invalid("job_id", "올바른 UUID가 아닙니다.") from None
    if params.get("from"):
        out["from"] = _parse_time("from", params["from"])
    if params.get("to"):
        out["to"] = _parse_time("to", params["to"])
    raw_limit = params.get("limit")
    if raw_limit not in (None, ""):
        try:
            limit = int(raw_limit)
        except ValueError:
            limit = 0
        if not 1 <= limit <= MAX_LIMIT:
            raise _invalid("limit", f"1 이상 {MAX_LIMIT} 이하의 정수여야 합니다.")
        out["limit"] = limit
    if params.get("cursor"):
        out["cursor"] = params["cursor"]
    return out


def filter_summary(query: dict[str, Any]) -> dict[str, Any]:
    """The filters of a request without paging (audit ``details`` and cursor binding)."""
    return {
        k: (v.isoformat() if isinstance(v, datetime) else str(v))
        for k, v in sorted(query.items())
        if k not in ("cursor", "limit")
    }


def _filter_hash(summary: dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(summary, sort_keys=True).encode()).hexdigest()[:16]


def _encode_cursor(row: EventLog, summary: dict[str, Any]) -> str:
    raw = json.dumps([row.timestamp.isoformat(), row.id, _filter_hash(summary)]).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _decode_cursor(cursor: str, summary: dict[str, Any]) -> tuple[datetime, int]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        stamp, ident, digest = json.loads(base64.urlsafe_b64decode(padded))
        stamp_dt = datetime.fromisoformat(stamp)
        ident_int = int(ident)
    except (ValueError, TypeError, binascii.Error):
        raise _invalid("cursor", "올바르지 않은 cursor입니다.") from None
    if digest != _filter_hash(summary):
        raise _invalid("cursor", "다른 필터로 받은 cursor입니다. 처음부터 다시 조회해 주세요.")
    return stamp_dt, ident_int


def to_dict(row: EventLog) -> dict[str, Any]:
    return {
        "id": str(row.id),
        "kind": row.kind,
        "timestamp": row.timestamp.astimezone(UTC).isoformat(),
        "level": row.level,
        "module": row.module,
        "process": row.process,
        "action": row.action,
        "message": row.message,
        "trace_id": row.trace_id,
        "job_id": str(row.job_id) if row.job_id else None,
        "post_id": str(row.post_id) if row.post_id else None,
        "actor_id": str(row.actor_id) if row.actor_id else None,
        "error_code": row.error_code,
        "duration_ms": row.duration_ms,
        "retry_count": row.retry_count,
        "status": row.status,
        "details": row.details,
    }


def query_page(query: dict[str, Any]) -> dict[str, Any]:
    summary = filter_summary(query)
    qs = EventLog.objects.all()
    if "kind" in query:
        qs = qs.filter(kind=query["kind"])
    if "process" in query:
        qs = qs.filter(process=query["process"])
    if "module" in query:
        qs = qs.filter(module=query["module"])
    if "level" in query:
        qs = qs.filter(level_no__gte=_LEVEL_NO[query["level"]])
    if "trace_id" in query:
        qs = qs.filter(trace_id=query["trace_id"])
    if "job_id" in query:
        qs = qs.filter(job_id=query["job_id"])
    if "error_code" in query:
        qs = qs.filter(error_code=query["error_code"])
    if "action" in query:
        qs = qs.filter(action__startswith=query["action"])
    if "from" in query:
        qs = qs.filter(timestamp__gte=query["from"])
    if "to" in query:
        qs = qs.filter(timestamp__lt=query["to"])
    if "cursor" in query:
        stamp, ident = _decode_cursor(query["cursor"], summary)
        qs = qs.filter(Q(timestamp__lt=stamp) | Q(timestamp=stamp, id__lt=ident))
    limit = query["limit"]
    rows = list(qs.order_by("-timestamp", "-id")[: limit + 1])
    page = rows[:limit]
    next_cursor = _encode_cursor(page[-1], summary) if len(rows) > limit and page else None
    return {"items": [to_dict(r) for r in page], "next_cursor": next_cursor}
