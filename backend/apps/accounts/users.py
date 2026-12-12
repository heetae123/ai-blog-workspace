"""User listing and updates for A11 (admin) plus the Account view used by /auth/*."""

from __future__ import annotations

import base64
import binascii
import json
import uuid
from datetime import datetime

from django.db import transaction
from django.db.models import Exists, OuterRef, Q

from apps.accounts.dto import AccountPageView, AccountView
from apps.accounts.models import ExternalConnection, User
from shared.errors import AppError, ErrorCode

MAX_PAGE = 100


def last_admin_error() -> AppError:
    return AppError(
        "A10_LAST_ADMIN",
        409,
        "마지막 활성 관리자는 비활성화·강등할 수 없고, 자기 자신도 비활성화할 수 없습니다.",
    )


def account_view(user: User, google_linked: bool | None = None) -> AccountView:
    if google_linked is None:
        google_linked = ExternalConnection.objects.filter(
            user=user, provider="GOOGLE_LOGIN"
        ).exists()
    return AccountView(
        id=user.pk,
        email=user.email,
        role=user.role,
        active=user.is_active,
        created_at=user.date_joined,
        last_login_at=user.last_login,
        has_password=user.has_usable_password(),
        google_login_linked=google_linked,
    )


def _encode_cursor(user: User) -> str:
    raw = json.dumps([user.date_joined.isoformat(), str(user.pk)]).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _decode_cursor(cursor: str) -> tuple[datetime, uuid.UUID]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        joined, ident = json.loads(base64.urlsafe_b64decode(padded))
        return datetime.fromisoformat(joined), uuid.UUID(ident)
    except (ValueError, TypeError, binascii.Error):
        raise AppError.from_code(
            ErrorCode.VALIDATION_FAILED, details={"fields": {"cursor": ["잘못된 cursor 입니다."]}}
        ) from None


def list_users(*, cursor: str | None, limit: int) -> AccountPageView:
    """Stable (date_joined, id) keyset pagination."""
    if not 1 <= limit <= MAX_PAGE:
        raise AppError.from_code(
            ErrorCode.VALIDATION_FAILED,
            details={"fields": {"limit": [f"1 이상 {MAX_PAGE} 이하여야 합니다."]}},
        )
    qs = User.objects.annotate(
        google_linked=Exists(
            ExternalConnection.objects.filter(user=OuterRef("pk"), provider="GOOGLE_LOGIN")
        )
    ).order_by("date_joined", "id")
    if cursor:
        joined, ident = _decode_cursor(cursor)
        qs = qs.filter(Q(date_joined__gt=joined) | Q(date_joined=joined, id__gt=ident))
    rows = list(qs[: limit + 1])
    page = rows[:limit]
    items = [account_view(u, bool(getattr(u, "google_linked", False))) for u in page]
    next_cursor = _encode_cursor(page[-1]) if len(rows) > limit else None
    return AccountPageView(items=items, next_cursor=next_cursor)


def update_user(
    *,
    actor_id: uuid.UUID,
    user_id: uuid.UUID,
    active: bool | None = None,
    role: str | None = None,
) -> AccountView:
    """Change active/role. Last active ADMIN and self-deactivation raise A10_LAST_ADMIN."""
    if active is None and role is None:
        raise AppError.from_code(
            ErrorCode.VALIDATION_FAILED,
            details={"fields": {"non_field_errors": ["active 또는 role 중 하나는 필요합니다."]}},
        )
    if role is not None and role not in User.Role.values:
        raise AppError.from_code(
            ErrorCode.VALIDATION_FAILED,
            details={"fields": {"role": ["ADMIN 또는 USER여야 합니다."]}},
        )
    with transaction.atomic():
        # Lock every admin row so two concurrent demotions cannot both pass the check.
        admins = list(User.objects.select_for_update().filter(role=User.Role.ADMIN, is_active=True))
        actor = User.objects.filter(pk=actor_id, is_active=True).first()
        if actor is None or actor.role != User.Role.ADMIN:
            raise AppError.from_code(ErrorCode.PERMISSION_DENIED)
        target = User.objects.select_for_update().filter(pk=user_id).first()
        if target is None:
            raise AppError.from_code(ErrorCode.NOT_FOUND)
        if active is False and target.pk == actor.pk:
            raise last_admin_error()
        removes_admin = (
            target.is_active
            and target.role == User.Role.ADMIN
            and (active is False or (role is not None and role != User.Role.ADMIN))
        )
        if removes_admin and len([a for a in admins if a.pk != target.pk]) == 0:
            raise last_admin_error()
        if active is not None:
            target.is_active = active
        if role is not None:
            target.role = role
            target.is_staff = target.is_superuser = role == User.Role.ADMIN
        target.save()
    return account_view(target)


def is_admin(user_id: uuid.UUID) -> bool:
    """True for an existing, active ADMIN (False when the user does not exist)."""
    return User.objects.filter(pk=user_id, is_active=True, role=User.Role.ADMIN).exists()


def list_admin_ids() -> list[uuid.UUID]:
    """Ids of all active ADMIN accounts (A11 admin notifications)."""
    return list(
        User.objects.filter(is_active=True, role=User.Role.ADMIN)
        .order_by("date_joined", "id")
        .values_list("pk", flat=True)
    )


def get_user(user_id: uuid.UUID) -> AccountView | None:
    """One account (any state) or None."""
    user = User.objects.filter(pk=user_id).first()
    return account_view(user) if user else None
