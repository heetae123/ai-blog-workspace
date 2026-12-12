"""A09 error constructors (MODULE_CONTRACTS section 8)."""

from __future__ import annotations

from typing import Any

from shared.errors import AppError


def invalid_state(state: str) -> AppError:
    # Imported lazily: states imports this module.
    from apps.jobs.states import allowed_actions

    return AppError(
        "A09_INVALID_STATE",
        409,
        "현재 작업 상태에서는 이 요청을 처리할 수 없습니다.",
        False,
        {"state": state, "allowed_actions": allowed_actions(state)},
    )


def kind_not_client_requestable(kind: str) -> AppError:
    return AppError(
        "A09_KIND_NOT_CLIENT_REQUESTABLE",
        422,
        "이 종류의 작업은 직접 요청할 수 없습니다.",
        False,
        {"kind": kind},
    )


def kind_not_available(kind: str) -> AppError:
    return AppError(
        "A09_KIND_NOT_AVAILABLE",
        422,
        "이 종류의 작업을 처리하는 기능이 아직 준비되지 않았습니다.",
        False,
        {"kind": kind},
    )


def review_stale() -> AppError:
    return AppError(
        "A09_REVIEW_STALE",
        409,
        "확인 요청이 바뀌었습니다. 화면을 새로고침한 뒤 다시 선택해 주세요.",
        False,
    )


def decision_not_allowed(decision: str, options: list[str]) -> AppError:
    return AppError(
        "A09_DECISION_NOT_ALLOWED",
        422,
        "선택할 수 없는 결정입니다.",
        False,
        {"decision": decision, "options": options},
    )


def validation_failed(fields: dict[str, list[str]]) -> AppError:
    return AppError("VALIDATION_FAILED", 422, "입력값을 확인해 주세요.", False, {"fields": fields})


def error_dict(
    code: str,
    message: str,
    retryable: bool,
    trace_id: str,
    details: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Error schema body stored in Job.error."""
    body: dict[str, Any] = {
        "code": code,
        "message": message,
        "trace_id": trace_id,
        "retryable": retryable,
    }
    if details:
        body["details"] = details
    return body
