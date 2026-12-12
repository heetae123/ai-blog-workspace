"""JSON line log formatter with secret redaction."""

from __future__ import annotations

import json
import logging
import re
from datetime import datetime, timedelta, timezone

from shared.trace import trace_id

KST = timezone(timedelta(hours=9))

_EXTRA_KEYS = (
    "job_id",
    "post_id",
    "action",
    "error_code",
    "duration_ms",
    "retry_count",
    "method",
    "path",
    "status",
)
_SECRET_MARKERS = ("password", "token", "secret", "authorization", "cookie", "session")
REDACTED = "[REDACTED]"


_KV_SECRET = re.compile(
    r"(?P<key>(?:password|passwd|token|secret|api[_-]?key|authorization))(?P<sep>\s*[=:]\s*)(?:Bearer\s+)?\S+",
    re.IGNORECASE,
)
# ``Authorization: token ghp_x`` / ``Basic abc``: the scheme word hides the value from _KV_SECRET.
_AUTH_SCHEME = re.compile(
    r"(?P<key>authorization)(?P<sep>\s*[=:]\s*)(?:Bearer|token|Basic)\s+\S+", re.IGNORECASE
)
# JSON / dict-repr keys such as "access_token": "x" or 'refresh_token': 'x'.
_JSON_SECRET = re.compile(
    r"""(?P<key>["'][^"'\s]*(?:password|passwd|token|secret|api[_-]?key|authorization|cookie|session)[^"'\s]*["'])"""
    r"""(?P<sep>\s*:\s*)(?:"[^"]*"|'[^']*'|[^\s,}\]]+)""",
    re.IGNORECASE,
)
_COOKIE_HEADER = re.compile(r"(?P<key>(?:set-)?cookie)(?P<sep>\s*:\s*)[^\r\n]*", re.IGNORECASE)
_BEARER = re.compile(r"Bearer\s+\S+", re.IGNORECASE)
# Bare provider tokens (GitHub classic / fine-grained) wherever they appear.
_BARE_TOKEN = re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,})")


def redact_text(text: str) -> str:
    """Mask secret-looking values in free text (message / traceback)."""
    text = _COOKIE_HEADER.sub(lambda m: f"{m['key']}{m['sep']}{REDACTED}", text)
    text = _AUTH_SCHEME.sub(lambda m: f"{m['key']}{m['sep']}{REDACTED}", text)
    text = _JSON_SECRET.sub(lambda m: f'{m["key"]}{m["sep"]}"{REDACTED}"', text)
    text = _KV_SECRET.sub(lambda m: f"{m['key']}{m['sep']}{REDACTED}", text)
    text = _BEARER.sub(f"Bearer {REDACTED}", text)
    return _BARE_TOKEN.sub(REDACTED, text)


def _is_secret_key(key: str) -> bool:
    lowered = key.lower()
    return any(marker in lowered for marker in _SECRET_MARKERS)


def _request(record: logging.LogRecord) -> object:
    return getattr(record, "request", None)


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, object] = {
            "timestamp": datetime.fromtimestamp(record.created, KST).isoformat(),
            "level": record.levelname,
            "module": getattr(record, "module_id", None) or record.name,
            # django.request logs after TraceIdMiddleware has reset the contextvar; fall back to
            # the id stored on the request so 4xx/5xx framework logs stay traceable.
            "trace_id": trace_id.get() or getattr(_request(record), "trace_id", None),
            "message": redact_text(record.getMessage()),
        }
        for key in _EXTRA_KEYS:
            if hasattr(record, key):
                payload[key] = REDACTED if _is_secret_key(key) else getattr(record, key)
        # Any other secret-looking extra is still emitted, but only as a redacted marker.
        for key in record.__dict__:
            if key not in payload and key not in _EXTRA_KEYS and _is_secret_key(key):
                payload[key] = REDACTED
        if record.exc_info and record.exc_info[0] is not None:
            payload["exc_type"] = record.exc_info[0].__name__
            payload["exc"] = redact_text(self.formatException(record.exc_info))
        return json.dumps(payload, ensure_ascii=False, default=str)
