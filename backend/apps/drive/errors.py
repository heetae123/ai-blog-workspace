"""A05 error constructors (codes of MODULE_CONTRACTS 6, 8 and 14.9) and adapter-error mapping."""

from __future__ import annotations

import uuid
from typing import Any

from apps.accounts.interfaces import report_connection_result
from apps.drive.adapters.base import (
    DriveAuthError,
    DriveConflict,
    DriveError,
    DriveNotFound,
    DrivePermissionError,
    DriveQuotaExceeded,
    DriveRateLimited,
    DriveTimeout,
    DriveTooLarge,
    DriveUnavailable,
)
from shared.errors import AppError, ErrorCode


def reauth_required() -> AppError:
    return AppError(
        "A10_CONNECTION_REAUTH_REQUIRED",
        409,
        "Google Drive 연결이 만료되었습니다. 다시 연결해 주세요.",
    )


def account_mismatch() -> AppError:
    return AppError(
        "A05_DRIVE_ACCOUNT_MISMATCH",
        409,
        "원본 폴더를 만든 Google 계정(또는 환경)과 다릅니다. "
        "처음 연결한 계정으로 다시 연결해 주세요.",
    )


def folder_unavailable(state: str) -> AppError:
    return AppError(
        "A05_DRIVE_FOLDER_UNAVAILABLE",
        409,
        "원본 폴더를 사용할 수 없습니다. 폴더 설정에서 새 폴더를 만들어 주세요.",
        False,
        {"state": state},
    )


def original_missing() -> AppError:
    return AppError(
        "A05_ORIGINAL_MISSING", 502, "Google Drive에서 원본 파일을 찾을 수 없습니다.", False
    )


def original_invalid(message: str = "Drive 파일이 올바른 원본 형식이 아닙니다.") -> AppError:
    return AppError("A05_ORIGINAL_INVALID", 502, message, False)


def version_not_preservable() -> AppError:
    return AppError(
        "A05_VERSION_NOT_PRESERVABLE",
        422,
        "이 revision은 보존할 수 없습니다. "
        "현재 revision이나 이미 보존된 버전만 지정할 수 있습니다.",
        False,
    )


def verify_mismatch() -> AppError:
    return AppError(
        "A05_DRIVE_VERIFY_MISMATCH",
        502,
        "Drive에 올린 파일이 기대한 내용과 다릅니다. 다시 시도합니다.",
        True,
    )


def permission_denied() -> AppError:
    return AppError(
        "A05_DRIVE_PERMISSION_DENIED", 502, "Google Drive가 접근 권한을 거부했습니다.", False
    )


def not_found() -> AppError:
    return AppError.from_code(ErrorCode.NOT_FOUND)


def invalid(field: str, message: str) -> AppError:
    return AppError.from_code(ErrorCode.VALIDATION_FAILED, details={"fields": {field: [message]}})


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


def to_app_error(exc: DriveError, owner_id: uuid.UUID) -> AppError:
    """Adapter exception -> the error of 14.9. A 401 also reports AUTH_FAILED to A10, which makes
    the connection REAUTH_REQUIRED and stops scheduled syncs (AUD-P1-18)."""
    if isinstance(exc, DriveAuthError):
        report_connection_result(owner_id, "GOOGLE_DRIVE", "AUTH_FAILED", "AUTH_FAILED")
        return reauth_required()
    if isinstance(exc, DriveRateLimited):
        details: dict[str, Any] = {"retry_after_seconds": exc.retry_after_seconds}
        return AppError.from_code(ErrorCode.RATE_LIMITED, details=details)
    if isinstance(exc, DriveQuotaExceeded):
        return AppError(
            "A05_DRIVE_QUOTA_EXCEEDED", 507, "Google Drive 저장 용량이 부족합니다.", False
        )
    if isinstance(exc, DrivePermissionError):
        return permission_denied()
    if isinstance(exc, DriveTimeout):
        return AppError(
            "A05_DRIVE_API_TIMEOUT", 504, "Google Drive 응답이 지연되고 있습니다.", True
        )
    if isinstance(exc, DriveNotFound):
        return original_missing()
    if isinstance(exc, DriveTooLarge):
        return original_invalid("Drive 파일이 허용 크기를 넘습니다.")
    if isinstance(exc, DriveUnavailable | DriveConflict):
        return AppError.from_code(ErrorCode.EXTERNAL_SERVICE_ERROR)
    return AppError.from_code(ErrorCode.EXTERNAL_SERVICE_ERROR)
