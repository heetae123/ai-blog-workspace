"""``IsAdmin``: ADMIN-only guard for /admin/* (MODULE_CONTRACTS 20.1)."""

from __future__ import annotations

from typing import Any

from rest_framework.permissions import BasePermission
from rest_framework.request import Request

from apps.accounts.interfaces import is_admin
from shared.errors import AppError, ErrorCode


class IsAdmin(BasePermission):
    """Anonymous or inactive -> 401 AUTH_REQUIRED; a logged-in USER -> 403 PERMISSION_DENIED.
    Checked before anything about the target is looked up."""

    def has_permission(self, request: Request, view: Any) -> bool:
        user = request.user
        if not user or not user.is_authenticated or not user.is_active:
            raise AppError.from_code(ErrorCode.AUTH_REQUIRED)
        if not is_admin(user.pk):
            raise AppError.from_code(ErrorCode.PERMISSION_DENIED)
        return True
