"""A06 error constructors (codes of MODULE_CONTRACTS 8)."""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from typing import Any

from shared.errors import AppError, ErrorCode


def invalid(field: str, message: str) -> AppError:
    return AppError.from_code(ErrorCode.VALIDATION_FAILED, details={"fields": {field: [message]}})


def not_found() -> AppError:
    return AppError.from_code(ErrorCode.NOT_FOUND)


def too_large(limit: int) -> AppError:
    return AppError(
        "A06_FILE_TOO_LARGE",
        413,
        f"파일이 너무 큽니다. 최대 {limit / 1024 / 1024:g} MiB까지 올릴 수 있습니다.",
        False,
        {"limit": limit},
    )


def type_not_allowed(detected: str, extension: str) -> AppError:
    return AppError(
        "A06_FILE_TYPE_NOT_ALLOWED",
        422,
        "올릴 수 없는 파일 형식이거나 확장자와 파일 내용이 다릅니다.",
        False,
        {"detected": detected, "extension": extension},
    )


def image_too_large(width: int, height: int) -> AppError:
    return AppError(
        "A06_IMAGE_TOO_LARGE",
        422,
        "이미지가 너무 큽니다. 한 변 10,000 px, 전체 4,000만 화소 이하로 줄여 주세요.",
        False,
        {"width": width, "height": height},
    )


def limit_exceeded(limit: int, what: str) -> AppError:
    return AppError(
        "A06_LIMIT_EXCEEDED",
        422,
        f"{what} 한도({limit:,})를 넘었습니다. 쓰지 않는 항목을 먼저 정리해 주세요.",
        False,
        {"limit": limit},
    )


def asset_in_use(
    post_ids: Sequence[uuid.UUID],
    post_count: int,
    reference_ids: Sequence[uuid.UUID],
    reason: str | None = None,
) -> AppError:
    details: dict[str, Any] = {
        "post_ids": [str(p) for p in post_ids],
        "post_count": post_count,
        "reference_ids": [str(r) for r in reference_ids],
    }
    if reason:
        details["reason"] = reason
    return AppError(
        "A06_ASSET_IN_USE",
        409,
        "글이나 참고 자료가 쓰고 있는 자산은 지울 수 없습니다. 먼저 사용을 풀어 주세요.",
        False,
        details,
    )


def asset_not_trashed() -> AppError:
    return AppError(
        "A06_ASSET_NOT_TRASHED", 409, "휴지통에 있는 자산만 영구 삭제할 수 있습니다.", False
    )


def asset_not_usable(reasons: Mapping[uuid.UUID, str]) -> AppError:
    return AppError(
        "A06_ASSET_NOT_USABLE",
        422,
        "사용할 수 없는 자산이 있습니다(없거나 휴지통에 있거나 쓸 수 없는 종류).",
        False,
        {
            "asset_ids": [str(a) for a in reasons],
            "reasons": list(reasons.values()),  # parallel to asset_ids
        },
    )


def asset_unavailable(reason: str) -> AppError:
    return AppError(
        "A06_ASSET_UNAVAILABLE",
        503,
        "파일을 지금 읽을 수 없습니다. 잠시 후 다시 시도해 주세요.",
        True,
        {"reason": reason},
    )


def reference_duplicate(existing_id: uuid.UUID) -> AppError:
    return AppError(
        "A06_REFERENCE_DUPLICATE",
        409,
        "같은 대상의 참고 자료가 이미 있습니다.",
        False,
        {"existing_id": str(existing_id)},
    )


def reference_in_use(post_count: int) -> AppError:
    return AppError(
        "A06_REFERENCE_IN_USE",
        409,
        "글에 연결된 참고 자료는 지울 수 없습니다. 먼저 연결을 풀어 주세요.",
        False,
        {"post_count": post_count},
    )


def blob_mismatch() -> AppError:
    return AppError(
        "A06_BLOB_MISMATCH", 500, "로컬 파일이 없거나 내용이 달라 Drive에 올릴 수 없습니다.", False
    )
