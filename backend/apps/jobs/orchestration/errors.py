"""A09-Orchestration error constructors (MODULE_CONTRACTS 8, 19.4)."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from shared.errors import AppError


def post_not_trashed() -> AppError:
    return AppError(
        "A09_POST_NOT_TRASHED",
        409,
        "휴지통에 있는 글만 영구 삭제할 수 있습니다. 먼저 휴지통으로 옮겨 주세요.",
        False,
    )


def delete_confirm_invalid() -> AppError:
    return AppError(
        "A09_DELETE_CONFIRM_INVALID",
        409,
        "삭제 확인이 만료되었거나 이미 사용되었습니다. 삭제 계획을 다시 받아 확인해 주세요.",
        False,
    )


def delete_blocked(reason: str, job_id: UUID | None) -> AppError:
    details: dict[str, Any] = {"reason": reason}
    if job_id is not None:
        details["job_id"] = str(job_id)
    message = (
        "이 글을 발행하는 작업이 진행 중이어서 지금은 삭제할 수 없습니다."
        if reason == "PUBLISH_ACTIVE"
        else "이 글의 삭제 작업이 이미 진행 중입니다."
    )
    return AppError("A09_DELETE_BLOCKED", 409, message, False, details)


def revision_conflict(current: int, base: int) -> AppError:
    return AppError(
        "REVISION_CONFLICT",
        409,
        "다른 곳에서 먼저 수정되었습니다. 삭제 계획을 다시 받아 확인해 주세요.",
        False,
        {"current_revision": current, "base_revision": base},
    )
