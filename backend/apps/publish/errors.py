"""A07 error constructors (codes of MODULE_CONTRACTS 6, 8 and 17) and adapter-error mapping."""

from __future__ import annotations

import uuid
from typing import Any

from apps.accounts.interfaces import connection_status, report_connection_result
from apps.publish.adapters.base import (
    GitHubAuthError,
    GitHubConflict,
    GitHubError,
    GitHubForbidden,
    GitHubInvalid,
    GitHubNotFound,
    GitHubProtected,
    GitHubRateLimited,
    GitHubTimeout,
    GitHubUnavailable,
)
from shared.errors import AppError, ErrorCode


def not_connected() -> AppError:
    return AppError(
        "A10_CONNECTION_NOT_CONNECTED",
        409,
        "GitHub가 연결되어 있지 않습니다. 설정에서 먼저 연결해 주세요.",
    )


def reauth_required() -> AppError:
    return AppError(
        "A10_CONNECTION_REAUTH_REQUIRED",
        409,
        "GitHub 연결이 만료되었거나 취소되었습니다. 다시 연결해 주세요.",
    )


def ensure_connected(owner_id: uuid.UUID) -> None:
    """409 A10_CONNECTION_* unless the GitHub connection is usable (no external call)."""
    status = connection_status(owner_id, "GITHUB").status
    if status == "NOT_CONNECTED":
        raise not_connected()
    if status == "REAUTH_REQUIRED":
        raise reauth_required()


def not_found() -> AppError:
    return AppError.from_code(ErrorCode.NOT_FOUND)


def invalid(field: str, message: str) -> AppError:
    return AppError.from_code(ErrorCode.VALIDATION_FAILED, details={"fields": {field: [message]}})


def not_configured(reason: str = "NO_ACTIVE_DESTINATION") -> AppError:
    return AppError(
        "A07_NOT_CONFIGURED",
        409,
        "발행할 GitHub 저장소가 설정되어 있지 않습니다. 발행 설정을 먼저 저장해 주세요."
        if reason == "NO_ACTIVE_DESTINATION"
        else "발행 대상 저장소나 branch를 찾을 수 없습니다. 발행 설정을 확인해 주세요.",
        False,
        {"reason": reason},
    )


def repo_not_found() -> AppError:
    return AppError(
        "A07_REPO_NOT_FOUND",
        422,
        "저장소를 찾을 수 없거나 연결된 계정에서 보이지 않습니다.",
        False,
    )


def repo_not_writable() -> AppError:
    return AppError("A07_REPO_NOT_WRITABLE", 422, "이 저장소에 쓸 수 있는 권한이 없습니다.", False)


def branch_not_found() -> AppError:
    return AppError("A07_BRANCH_NOT_FOUND", 422, "대상 branch를 찾을 수 없습니다.", False)


def preview_stale(reason: str) -> AppError:
    return AppError(
        "A07_PREVIEW_STALE",
        409,
        "승인한 미리보기가 더 이상 유효하지 않습니다. 미리보기를 다시 만들어 주세요.",
        False,
        {"reason": reason},
    )


def preview_blocked() -> AppError:
    return AppError(
        "A07_PREVIEW_BLOCKED",
        422,
        "발행을 막는 문제가 있는 미리보기는 발행할 수 없습니다.",
        False,
    )


def unpublish_paths_stale(paths: list[str]) -> AppError:
    return AppError(
        "A07_UNPUBLISH_PATHS_STALE",
        409,
        "삭제할 경로가 바뀌었습니다. 화면을 새로고침한 뒤 다시 확인해 주세요.",
        False,
        {"paths": paths},
    )


def not_published() -> AppError:
    return AppError("A07_NOT_PUBLISHED", 409, "이 글은 이 저장소에 발행된 기록이 없습니다.", False)


def operation_active(job_id: uuid.UUID | None) -> AppError:
    return AppError(
        "A07_OPERATION_ACTIVE",
        409,
        "발행 또는 삭제 작업이 진행 중이라 지금은 확인할 수 없습니다.",
        False,
        {"job_id": str(job_id)} if job_id else None,
    )


def permission_denied() -> AppError:
    return AppError(
        "A07_GITHUB_PERMISSION_DENIED", 502, "GitHub가 접근 권한을 거부했습니다.", False
    )


def api_timeout() -> AppError:
    return AppError("A07_GITHUB_API_TIMEOUT", 504, "GitHub 응답이 지연되고 있습니다.", True)


def destination_unavailable() -> AppError:
    return AppError(
        "A07_DESTINATION_UNAVAILABLE",
        409,
        "대상 저장소나 branch를 찾을 수 없습니다. 발행 설정을 확인해 주세요.",
        False,
    )


def branch_protected() -> AppError:
    return AppError(
        "A07_BRANCH_PROTECTED",
        409,
        "보호된 branch에는 직접 쓸 수 없습니다. 발행 방식을 PR로 바꿔 주세요.",
        False,
    )


def branch_moved() -> AppError:
    return AppError(
        "A07_BRANCH_MOVED", 409, "branch가 계속 바뀌어 반영하지 못했습니다. 다시 시도합니다.", True
    )


def pr_branch_conflict() -> AppError:
    return AppError(
        "A07_PR_BRANCH_CONFLICT",
        409,
        "같은 이름의 작업 branch가 이미 있고 승인한 내용과 다릅니다.",
        False,
    )


def verify_mismatch() -> AppError:
    return AppError(
        "A07_VERIFY_MISMATCH",
        502,
        "GitHub에 올린 파일이 기대한 내용과 다릅니다. 다시 시도합니다.",
        True,
    )


def revision_conflict(
    current_revision: int,
    current_content_hash: str,
    current_updated_at: str,
    base_revision: int,
) -> AppError:
    return AppError(
        ErrorCode.REVISION_CONFLICT.name,
        409,
        "다른 곳에서 먼저 수정되었습니다. 최신 내용을 확인해 주세요.",
        False,
        {
            "current_revision": current_revision,
            "current_content_hash": current_content_hash,
            "current_updated_at": current_updated_at,
            "base_revision": base_revision,
        },
    )


def _report(owner_id: uuid.UUID, outcome: str, code: str | None = None) -> None:
    report_connection_result(owner_id, "GITHUB", outcome, code)  # type: ignore[arg-type]


def http_error(exc: GitHubError, owner_id: uuid.UUID) -> AppError:
    """Adapter exception -> the response of an HTTP operation (17.5 table, right column). A 401
    also reports AUTH_FAILED to A10, which makes the connection REAUTH_REQUIRED."""
    if isinstance(exc, GitHubAuthError):
        _report(owner_id, "AUTH_FAILED", "AUTH_FAILED")
        return reauth_required()
    if isinstance(exc, GitHubRateLimited):
        _report(owner_id, "ERROR", "RATE_LIMITED")
        return AppError.from_code(
            ErrorCode.RATE_LIMITED, details={"retry_after_seconds": exc.retry_after_seconds}
        )
    if isinstance(exc, GitHubForbidden | GitHubProtected):
        return permission_denied()
    if isinstance(exc, GitHubTimeout):
        return api_timeout()
    if isinstance(exc, GitHubNotFound):
        return not_configured("DESTINATION_UNAVAILABLE")
    if isinstance(exc, GitHubUnavailable):
        return AppError.from_code(ErrorCode.EXTERNAL_SERVICE_ERROR)
    if isinstance(exc, GitHubConflict | GitHubInvalid):
        return AppError(ErrorCode.EXTERNAL_SERVICE_ERROR.name, 502, "GitHub가 요청을 거부했습니다.")
    return AppError.from_code(ErrorCode.EXTERNAL_SERVICE_ERROR)


def job_error(exc: GitHubError, owner_id: uuid.UUID, *, last_attempt: bool) -> AppError:
    """Adapter exception -> the AppError a job raises (17.5 table, middle column). A 403 that is
    not a rate limit is handled by the caller as ``NeedsReview(PERMISSION_CHANGED)``."""
    if isinstance(exc, GitHubAuthError):
        _report(owner_id, "AUTH_FAILED", "AUTH_FAILED")
        return reauth_required()
    if isinstance(exc, GitHubRateLimited):
        _report(owner_id, "ERROR", "RATE_LIMITED")
        return AppError.from_code(
            ErrorCode.RATE_LIMITED, details={"retry_after_seconds": exc.retry_after_seconds}
        )
    if isinstance(exc, GitHubProtected):
        return branch_protected()
    if isinstance(exc, GitHubNotFound):
        return destination_unavailable()
    if isinstance(exc, GitHubTimeout):
        return api_timeout()
    if isinstance(exc, GitHubUnavailable):
        if last_attempt:
            _report(owner_id, "ERROR", "EXTERNAL_SERVICE_ERROR")
        return AppError.from_code(ErrorCode.EXTERNAL_SERVICE_ERROR)
    details: dict[str, Any] | None = None
    return AppError(
        ErrorCode.EXTERNAL_SERVICE_ERROR.name, 502, "GitHub가 요청을 거부했습니다.", False, details
    )
