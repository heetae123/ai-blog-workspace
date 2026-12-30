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


def rag_not_approved() -> AppError:
    return AppError(
        "A13_RAG_NOT_APPROVED", 409, "아직 승인하지 않은 RAG입니다. 먼저 승인해 주세요.", False
    )


def too_many_rags(most: int) -> AppError:
    return AppError(
        "A13_RAG_LIMIT",
        409,
        f"RAG는 {most}개까지 만들 수 있습니다. 쓰지 않는 것을 지운 뒤 다시 저장해 주세요.",
        False,
        details={"limit": most},
    )


def rag_too_fine() -> AppError:
    return AppError(
        "A13_RAG_TOO_FINE",
        409,
        "글이 많아서 이 RAG로는 찾을 수 없습니다. 글을 길게 자르는 RAG나 기본 RAG를 골라 주세요.",
        False,
    )


def invalid(field: str, message: str) -> AppError:
    return AppError.from_code(ErrorCode.VALIDATION_FAILED, details={"fields": {field: [message]}})


def not_found() -> AppError:
    return AppError.from_code(ErrorCode.NOT_FOUND)
