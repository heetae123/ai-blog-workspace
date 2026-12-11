"""Trace id propagation and per-request logging."""

from __future__ import annotations

import logging
import re
import time
import uuid
from collections.abc import Callable
from contextvars import ContextVar

from django.http import HttpRequest, HttpResponse

trace_id: ContextVar[str | None] = ContextVar("trace_id", default=None)

TRACE_HEADER = "X-Trace-Id"
_VALID_TRACE_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")

logger = logging.getLogger("shared.request")


class TraceIdMiddleware:
    def __init__(self, get_response: Callable[[HttpRequest], HttpResponse]) -> None:
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        incoming = request.headers.get(TRACE_HEADER, "")
        value = incoming if _VALID_TRACE_ID.fullmatch(incoming) else uuid.uuid4().hex
        token = trace_id.set(value)
        request.trace_id = value  # type: ignore[attr-defined]
        try:
            response = self.get_response(request)
            response[TRACE_HEADER] = value
            return response
        finally:
            trace_id.reset(token)


class RequestLogMiddleware:
    def __init__(self, get_response: Callable[[HttpRequest], HttpResponse]) -> None:
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        start = time.perf_counter()
        response = self.get_response(request)
        logger.info(
            "http_request",
            extra={
                "action": "http_request",
                "method": request.method,
                "path": request.path,
                "status": response.status_code,
                "duration_ms": round((time.perf_counter() - start) * 1000, 2),
            },
        )
        return response
