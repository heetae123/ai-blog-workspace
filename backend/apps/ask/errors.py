"""A13 error constructors (codes of MODULE_CONTRACTS 8)."""

from __future__ import annotations

from shared.errors import AppError, ErrorCode


def unavailable() -> AppError:
    return AppError(
        "A13_UNAVAILABLE",
        503,
        "지금은 물어볼 수 없습니다. 글쓰기와 저장, 발행은 그대로 됩니다.",
        True,
    )


def answer_gone() -> AppError:
    return AppError("A13_ANSWER_GONE", 404, "이 답은 더 이상 없습니다. 다시 물어봐 주세요.")


def invalid(field: str, message: str) -> AppError:
    return AppError.from_code(ErrorCode.VALIDATION_FAILED, details={"fields": {field: [message]}})


def not_found() -> AppError:
    return AppError.from_code(ErrorCode.NOT_FOUND)
