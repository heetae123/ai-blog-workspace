"""Building and storing ``EventLog`` rows: redaction, size limits, audit helper (20.3)."""

from __future__ import annotations

import json
import logging
import sys
import uuid
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any

from django.conf import settings

from apps.adminops import clock
from apps.adminops.models import EventLog
from shared.logging import REDACTED, redact_text
from shared.trace import trace_id as trace_var

MESSAGE_MAX = 2000
DETAILS_MAX_BYTES = 8 * 1024
EXC_MAX = 4 * 1024
_SECRET_MARKERS = ("password", "token", "secret", "authorization", "cookie", "session", "key")

_PROCESS_BY_COMMAND = {
    "run_worker": "worker",
    "run_sync_scheduler": "sync_scheduler",
    "run_asset_scheduler": "asset_scheduler",
}


def level_name(levelno: int) -> str:
    if levelno >= logging.CRITICAL:
        return "CRITICAL"
    if levelno >= logging.ERROR:
        return "ERROR"
    if levelno >= logging.WARNING:
        return "WARNING"
    if levelno >= logging.INFO:
        return "INFO"
    return "DEBUG"


def detect_process() -> str:
    """Which kind of process writes this record (``AIBW_PROCESS`` overrides the argv guess)."""
    forced = getattr(settings, "AIBW_PROCESS", None)
    if forced:
        return str(forced)
    argv = sys.argv
    if len(argv) >= 2 and argv[0].endswith("manage.py"):
        return _PROCESS_BY_COMMAND.get(argv[1], "command")
    return "backend"


def _is_secret_key(key: str) -> bool:
    lowered = key.lower()
    return any(marker in lowered for marker in _SECRET_MARKERS)


def _scrub(value: Any, depth: int = 0) -> Any:
    """Drop secret-looking keys and redact free text, recursively (bounded depth)."""
    if depth > 4:
        return None
    if isinstance(value, Mapping):
        return {
            str(k): (REDACTED if _is_secret_key(str(k)) else _scrub(v, depth + 1))
            for k, v in value.items()
        }
    if isinstance(value, list | tuple):
        return [_scrub(v, depth + 1) for v in value][:50]
    if isinstance(value, str):
        return redact_text(value)[:500]
    if value is None or isinstance(value, bool | int | float):
        return value
    return redact_text(str(value))[:500]


def limit_details(details: Mapping[str, Any] | None) -> dict[str, Any] | None:
    """Scrub secrets and keep the JSON under 8 KiB (``exc`` is cut to 4 KiB first)."""
    if not details:
        return None
    body = _scrub(dict(details))
    exc = body.get("exc")
    if isinstance(exc, str):
        body["exc"] = exc[:EXC_MAX]
    while len(json.dumps(body, ensure_ascii=False, default=str).encode()) > DETAILS_MAX_BYTES:
        longest = max(body, key=lambda k: len(json.dumps(body[k], default=str)))
        if len(body) == 1:
            body[longest] = "[truncated]"
            break
        body.pop(longest)
        body["truncated"] = True
    return body


def _uuid_or_none(value: object) -> uuid.UUID | None:
    if value is None or value == "":
        return None
    try:
        return value if isinstance(value, uuid.UUID) else uuid.UUID(str(value))
    except ValueError:
        return None


def _int_or_none(value: object) -> int | None:
    try:
        return None if value is None else max(0, int(float(str(value))))
    except (TypeError, ValueError):
        return None


def path_without_query(path: object) -> str | None:
    if not isinstance(path, str):
        return None
    return path.split("?", 1)[0][:200]


def should_store(record: logging.LogRecord) -> bool:
    """20.3: WARNING and above, plus INFO records that carry an ``action``; successful
    ``http_request`` records are skipped so that screen polling does not fill the table."""
    action = getattr(record, "action", None)
    if record.levelno >= logging.WARNING:
        return True
    if record.levelno < logging.INFO or not action:
        return False
    status = _int_or_none(getattr(record, "status", None))
    return not (action == "http_request" and (status is None or status < 400))


def row_from_record(record: logging.LogRecord) -> dict[str, Any]:
    """Field values of one ``EventLog`` row, built in the emitting thread."""
    request = getattr(record, "request", None)
    trace = trace_var.get() or getattr(request, "trace_id", None)
    details: dict[str, Any] = {}
    method = getattr(record, "method", None)
    if method:
        details["method"] = str(method)[:10]
    path = path_without_query(getattr(record, "path", None))
    if path:
        details["path"] = path
    if record.exc_info and record.exc_info[0] is not None:
        details["exc_type"] = record.exc_info[0].__name__
        details["exc"] = redact_text(logging.Formatter().formatException(record.exc_info))[:EXC_MAX]
    return {
        "kind": EventLog.Kind.EVENT,
        "timestamp": datetime.fromtimestamp(record.created, UTC),
        "level": level_name(record.levelno),
        "level_no": min(record.levelno, 50),
        "module": str(getattr(record, "module_id", None) or record.name)[:100],
        "process": detect_process(),
        "action": str(getattr(record, "action", "") or "")[:100],
        "message": redact_text(record.getMessage())[:MESSAGE_MAX],
        "trace_id": str(trace)[:64] if trace else None,
        "job_id": _uuid_or_none(getattr(record, "job_id", None)),
        "post_id": _uuid_or_none(getattr(record, "post_id", None)),
        "actor_id": None,
        "error_code": (str(getattr(record, "error_code", "") or "")[:100] or None),
        "duration_ms": _int_or_none(getattr(record, "duration_ms", None)),
        "retry_count": _int_or_none(getattr(record, "retry_count", None)),
        "status": _int_or_none(getattr(record, "status", None)),
        "details": limit_details(details),
    }


def write_event(
    *,
    module: str,
    action: str,
    message: str,
    level: int = logging.INFO,
    job_id: uuid.UUID | None = None,
    trace_id: str | None = None,
    error_code: str | None = None,
    details: Mapping[str, Any] | None = None,
    process: str | None = None,
) -> EventLog:
    """Store an ``EVENT`` row directly, inside the caller's transaction (job listener)."""
    return EventLog.objects.create(
        kind=EventLog.Kind.EVENT,
        timestamp=clock.now(),
        level=level_name(level),
        level_no=min(level, 50),
        module=module[:100],
        process=process or detect_process(),
        action=action[:100],
        message=redact_text(message)[:MESSAGE_MAX],
        trace_id=trace_id or trace_var.get(),
        job_id=job_id,
        error_code=error_code,
        details=limit_details(details),
    )


def audit(
    action: str,
    *,
    actor_id: uuid.UUID | None,
    message: str,
    details: Mapping[str, Any] | None = None,
) -> EventLog:
    """Store an ``AUDIT`` row in the current transaction (``actor_id`` only exists here)."""
    return EventLog.objects.create(
        kind=EventLog.Kind.AUDIT,
        timestamp=clock.now(),
        level="INFO",
        level_no=logging.INFO,
        module="a11",
        process=detect_process(),
        action=action[:100],
        message=redact_text(message)[:MESSAGE_MAX],
        trace_id=trace_var.get(),
        actor_id=actor_id,
        details=limit_details(details),
    )
