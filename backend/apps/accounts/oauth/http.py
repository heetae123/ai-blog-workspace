"""Minimal HTTPS client on urllib (no new dependency). Used by the real adapters only."""

from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any, Protocol

TIMEOUT_SECONDS = 10
MAX_BODY_BYTES = 1_000_000


class HttpTransportError(Exception):
    """Network failure or a non-JSON body. Carries no response content."""


@dataclass(frozen=True)
class HttpResult:
    status: int
    body: dict[str, Any]


class HttpClient(Protocol):
    def request(
        self,
        method: str,
        url: str,
        *,
        form: dict[str, str] | None = None,
        json_body: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> HttpResult: ...


class UrllibClient:
    def request(
        self,
        method: str,
        url: str,
        *,
        form: dict[str, str] | None = None,
        json_body: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> HttpResult:
        if not url.startswith("https://"):
            raise HttpTransportError("only https is allowed")
        data: bytes | None = None
        all_headers = {"Accept": "application/json", **(headers or {})}
        if form is not None:
            data = urllib.parse.urlencode(form).encode("ascii")
            all_headers["Content-Type"] = "application/x-www-form-urlencoded"
        elif json_body is not None:
            data = json.dumps(json_body).encode("utf-8")
            all_headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, method=method, headers=all_headers)
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT_SECONDS) as resp:
                return _result(resp.status, resp.read(MAX_BODY_BYTES))
        except urllib.error.HTTPError as exc:
            try:
                return _result(exc.code, exc.read(MAX_BODY_BYTES))
            finally:
                exc.close()  # the error object owns the response socket/tempfile
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise HttpTransportError(type(exc).__name__) from exc


def _result(status: int, raw: bytes) -> HttpResult:
    if not raw.strip():
        return HttpResult(status, {})
    try:
        body = json.loads(raw)
    except ValueError:
        if 200 <= status < 300:
            raise HttpTransportError("response is not JSON") from None
        return HttpResult(status, {})
    if not isinstance(body, dict):
        return HttpResult(status, {})
    return HttpResult(status, body)
