"""A03 error constructors (codes of MODULE_CONTRACTS 6 and 8)."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Any
from uuid import UUID

from shared.errors import AppError, ErrorCode

if TYPE_CHECKING:
    from apps.posts.models import Post


def not_found() -> AppError:
    return AppError.from_code(ErrorCode.NOT_FOUND)


def invalid(field: str, message: str) -> AppError:
    return AppError.from_code(ErrorCode.VALIDATION_FAILED, details={"fields": {field: [message]}})


def invalid_fields(fields: Mapping[str, Sequence[str]]) -> AppError:
    return AppError.from_code(
        ErrorCode.VALIDATION_FAILED, details={"fields": {k: list(v) for k, v in fields.items()}}
    )


def post_trashed() -> AppError:
    return AppError(
        "A03_POST_TRASHED", 409, "휴지통에 있는 글은 변경할 수 없습니다. 먼저 복원해 주세요."
    )


def revision_conflict(post: Post, base_revision: int) -> AppError:
    return AppError(
        ErrorCode.REVISION_CONFLICT.name,
        409,
        "다른 곳에서 먼저 수정되었습니다. 최신 내용을 확인해 주세요.",
        False,
        {
            "current_revision": post.revision,
            "current_content_hash": post.content_hash,
            "current_updated_at": post.updated_at.isoformat(),
            "base_revision": base_revision,
        },
    )


def name_conflict(existing_id: UUID, what: str) -> AppError:
    return AppError(
        "A03_NAME_CONFLICT",
        409,
        f"같은 이름의 {what}이(가) 이미 있습니다.",
        False,
        {"existing_id": str(existing_id)},
    )


def limit_exceeded(limit: int, what: str) -> AppError:
    return AppError(
        "A03_LIMIT_EXCEEDED",
        422,
        f"{what}은(는) 최대 {limit}개까지 만들 수 있습니다.",
        False,
        {"limit": limit},
    )


def document_unavailable(reason: str) -> AppError:
    return AppError(
        "A03_DOCUMENT_UNAVAILABLE",
        503,
        "본문을 지금 읽을 수 없습니다. 잠시 후 다시 시도해 주세요.",
        True,
        {"reason": reason},
    )


def details_of(error: AppError) -> dict[str, Any]:
    return dict(error.details or {})


def post_purging(job_id: UUID) -> AppError:
    return AppError(
        "A03_POST_TRASHED",
        409,
        "영구 삭제가 진행 중인 글은 복원할 수 없습니다.",
        False,
        {"reason": "PURGING", "job_id": str(job_id)},
    )
