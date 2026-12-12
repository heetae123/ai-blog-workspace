"""A08 error constructors (codes of MODULE_CONTRACTS 8)."""

from __future__ import annotations

import uuid
from collections.abc import Sequence

from shared.errors import AppError, ErrorCode


def invalid(field: str, message: str) -> AppError:
    return AppError.from_code(ErrorCode.VALIDATION_FAILED, details={"fields": {field: [message]}})


def not_found() -> AppError:
    return AppError.from_code(ErrorCode.NOT_FOUND)


def self_relation() -> AppError:
    return AppError(
        "A08_SELF_RELATION", 422, "같은 글끼리는 연결할 수 없습니다. 다른 글을 선택해 주세요."
    )


def duplicate(existing_id: uuid.UUID) -> AppError:
    return AppError(
        "A08_RELATION_DUPLICATE",
        409,
        "같은 종류의 관계가 이미 있습니다.",
        False,
        {"existing_id": str(existing_id)},
    )


def limit_exceeded(limit: int, scope: str) -> AppError:
    return AppError(
        "A08_LIMIT_EXCEEDED",
        422,
        f"{scope} 관계는 최대 {limit:,}개까지 만들 수 있습니다. 쓰지 않는 관계를 먼저 지워 주세요.",
        False,
        {"limit": limit},
    )


def invalid_types(bad: Sequence[str]) -> AppError:
    return invalid("types", f"알 수 없는 관계 종류입니다: {', '.join(bad)}")
