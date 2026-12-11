"""Common error format (MODULE_CONTRACTS.md section 6)."""

from __future__ import annotations

import enum
import logging
import re
from typing import Any

from django.core.exceptions import PermissionDenied as DjangoPermissionDenied
from django.http import Http404, HttpRequest, JsonResponse
from rest_framework import exceptions as drf_exceptions
from rest_framework.response import Response

from shared.trace import TRACE_HEADER, trace_id

logger = logging.getLogger("shared.errors")


class ErrorCode(enum.Enum):
    """Common codes: (http_status, retryable, default Korean message)."""

    MALFORMED_REQUEST = (400, False, "요청 형식이 올바르지 않습니다.")
    AUTH_REQUIRED = (401, False, "로그인이 필요합니다.")
    CSRF_FAILED = (
        403,
        False,
        "보안 검증(CSRF)에 실패했습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.",
    )
    PERMISSION_DENIED = (403, False, "이 작업을 수행할 권한이 없습니다.")
    NOT_FOUND = (404, False, "요청한 대상을 찾을 수 없습니다.")
    METHOD_NOT_ALLOWED = (405, False, "허용되지 않은 요청 방식입니다.")
    NOT_ACCEPTABLE = (406, False, "요청한 응답 형식을 제공할 수 없습니다.")
    REVISION_CONFLICT = (409, False, "다른 곳에서 먼저 수정되었습니다. 최신 내용을 확인해 주세요.")
    DUPLICATE_REQUEST = (409, False, "이미 처리 중이거나 처리된 요청입니다.")
    UNSUPPORTED_MEDIA_TYPE = (415, False, "지원하지 않는 요청 형식입니다.")
    VALIDATION_FAILED = (422, False, "입력값을 확인해 주세요.")
    RATE_LIMITED = (429, True, "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.")
    INTERNAL_ERROR = (500, False, "서버에서 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.")
    EXTERNAL_SERVICE_ERROR = (502, True, "외부 서비스에 일시적인 문제가 있습니다.")
    SERVICE_UNAVAILABLE = (503, True, "서비스를 일시적으로 사용할 수 없습니다.")

    @property
    def http_status(self) -> int:
        return int(self.value[0])

    @property
    def retryable(self) -> bool:
        return bool(self.value[1])

    @property
    def default_message(self) -> str:
        return str(self.value[2])


_COMMON_CODES = {c.name for c in ErrorCode}
# Framework exceptions without a dedicated branch map to the common code with the same status.
_STATUS_TO_CODE: dict[int, ErrorCode] = {}
for _code in ErrorCode:
    _STATUS_TO_CODE.setdefault(_code.http_status, _code)
_STATUS_TO_CODE[403] = ErrorCode.PERMISSION_DENIED
_STATUS_TO_CODE[409] = ErrorCode.REVISION_CONFLICT
_MODULE_CODE = re.compile(r"^A\d\d_[A-Z0-9_]+$")


class AppError(Exception):
    """Raised by module code; carries everything needed for the Error body."""

    def __init__(
        self,
        code: str,
        http_status: int,
        message: str,
        retryable: bool = False,
        details: dict[str, Any] | None = None,
    ) -> None:
        if code not in _COMMON_CODES and not _MODULE_CODE.fullmatch(code):
            raise ValueError(f"Invalid error code: {code!r}")
        super().__init__(code)
        self.code = code
        self.http_status = http_status
        self.message = message
        self.retryable = retryable
        self.details = details

    @classmethod
    def from_code(
        cls, code: ErrorCode, message: str | None = None, details: dict[str, Any] | None = None
    ) -> AppError:
        return cls(
            code.name, code.http_status, message or code.default_message, code.retryable, details
        )


def error_body(
    code: str,
    message: str,
    retryable: bool,
    details: dict[str, Any] | None = None,
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "code": code,
        "message": message,
        "trace_id": trace_id.get() or "",
        "retryable": retryable,
    }
    if details:
        body["details"] = details
    return body


def _common_body(code: ErrorCode, details: dict[str, Any] | None = None) -> dict[str, Any]:
    return error_body(code.name, code.default_message, code.retryable, details)


def _json_error(code: ErrorCode, details: dict[str, Any] | None = None) -> JsonResponse:
    response = JsonResponse(_common_body(code, details), status=code.http_status)
    response[TRACE_HEADER] = trace_id.get() or ""
    return response


def _flatten_validation(detail: Any) -> dict[str, list[str]]:
    if isinstance(detail, dict):
        fields: dict[str, list[str]] = {}
        for key, value in detail.items():
            items = value if isinstance(value, list) else [value]
            fields[str(key)] = [_flatten_text(item) for item in items]
        return fields
    items = detail if isinstance(detail, list) else [detail]
    return {"non_field_errors": [_flatten_text(item) for item in items]}


def _flatten_text(item: Any) -> str:
    if isinstance(item, dict):
        return "; ".join(f"{k}: {_flatten_text(v)}" for k, v in item.items())
    if isinstance(item, list):
        return "; ".join(_flatten_text(i) for i in item)
    return str(item)


def exception_handler(exc: Exception, context: dict[str, Any]) -> Response:
    body: dict[str, Any]
    status: int
    headers: dict[str, str] = {}

    if isinstance(exc, AppError):
        status = exc.http_status
        body = error_body(exc.code, exc.message, exc.retryable, exc.details)
    elif isinstance(exc, drf_exceptions.ParseError):
        status, body = 400, _common_body(ErrorCode.MALFORMED_REQUEST)
    elif isinstance(exc, drf_exceptions.NotAuthenticated | drf_exceptions.AuthenticationFailed):
        status, body = 401, _common_body(ErrorCode.AUTH_REQUIRED)
    elif isinstance(exc, drf_exceptions.PermissionDenied):
        if str(exc.detail).startswith("CSRF Failed"):
            status, body = 403, _common_body(ErrorCode.CSRF_FAILED)
        else:
            status, body = 403, _common_body(ErrorCode.PERMISSION_DENIED)
    elif isinstance(exc, DjangoPermissionDenied):
        status, body = 403, _common_body(ErrorCode.PERMISSION_DENIED)
    elif isinstance(exc, Http404 | drf_exceptions.NotFound):
        status, body = 404, _common_body(ErrorCode.NOT_FOUND)
    elif isinstance(exc, drf_exceptions.MethodNotAllowed):
        status, body = 405, _common_body(ErrorCode.METHOD_NOT_ALLOWED)
    elif isinstance(exc, drf_exceptions.NotAcceptable):
        status, body = 406, _common_body(ErrorCode.NOT_ACCEPTABLE)
    elif isinstance(exc, drf_exceptions.UnsupportedMediaType):
        status, body = 415, _common_body(ErrorCode.UNSUPPORTED_MEDIA_TYPE)
    elif isinstance(exc, drf_exceptions.ValidationError):
        status = 422
        body = _common_body(
            ErrorCode.VALIDATION_FAILED, {"fields": _flatten_validation(exc.detail)}
        )
    elif isinstance(exc, drf_exceptions.Throttled):
        status, body = 429, _common_body(ErrorCode.RATE_LIMITED)
        wait = getattr(exc, "wait", None)  # missing from the DRF stubs
        if wait is not None:
            headers["Retry-After"] = str(int(wait) + 1)
    elif isinstance(exc, drf_exceptions.APIException):
        # Other DRF exceptions: keep a known status, otherwise 4xx -> 400 and 5xx -> 500.
        mapped = _STATUS_TO_CODE.get(exc.status_code)
        if mapped is None:
            mapped = (
                ErrorCode.MALFORMED_REQUEST if exc.status_code < 500 else ErrorCode.INTERNAL_ERROR
            )
        if mapped.http_status >= 500:
            logger.error(
                "unhandled_api_exception",
                exc_info=exc,
                extra={"action": "unhandled_exception", "error_code": mapped.name},
            )
        status, body = mapped.http_status, _common_body(mapped)
    else:
        # Unexpected: full traceback goes to the log only, never to the client.
        logger.error(
            "unhandled_exception",
            exc_info=exc,
            extra={"action": "unhandled_exception", "error_code": ErrorCode.INTERNAL_ERROR.name},
        )
        status, body = 500, _common_body(ErrorCode.INTERNAL_ERROR)

    headers[TRACE_HEADER] = trace_id.get() or ""
    return Response(body, status=status, headers=headers)


def csrf_failure_view(request: HttpRequest, reason: str = "") -> JsonResponse:
    return _json_error(ErrorCode.CSRF_FAILED)


def handler400(request: HttpRequest, exception: Exception | None = None) -> JsonResponse:
    return _json_error(ErrorCode.MALFORMED_REQUEST)


def handler403(request: HttpRequest, exception: Exception | None = None) -> JsonResponse:
    return _json_error(ErrorCode.PERMISSION_DENIED)


def handler404(request: HttpRequest, exception: Exception | None = None) -> JsonResponse:
    return _json_error(ErrorCode.NOT_FOUND)


def handler500(request: HttpRequest) -> JsonResponse:
    return _json_error(ErrorCode.INTERNAL_ERROR)
