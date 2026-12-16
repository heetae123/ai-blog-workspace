"""A11 HTTP views: /admin/* (ADMIN only) and /notifications* (own notifications)."""

from __future__ import annotations

import contextlib
import logging
import uuid
from typing import Any, cast

from django.conf import settings
from django.db import transaction
from rest_framework import serializers
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.dto import AccountView
from apps.accounts.interfaces import get_user, list_users, update_user
from apps.adminops import backups, health, logs, maintenance, notifications, records
from apps.adminops.permissions import IsAdmin
from shared.errors import AppError, ErrorCode

logger = logging.getLogger("apps.adminops")


def _uid(request: Request) -> uuid.UUID:
    return cast(uuid.UUID, request.user.pk)


def _limit(params: Any, default: int, maximum: int) -> int:
    raw = params.get("limit")
    if raw in (None, ""):
        return default
    try:
        value = int(raw)
    except ValueError:
        value = 0
    if not 1 <= value <= maximum:
        raise AppError.from_code(
            ErrorCode.VALIDATION_FAILED,
            details={"fields": {"limit": [f"1 이상 {maximum} 이하의 정수여야 합니다."]}},
        )
    return value


def _watchdog() -> None:
    """Heartbeat watchdog piggybacks on requests (a dead worker cannot notify)."""
    with contextlib.suppress(Exception):
        maintenance.check_process_stale()


def account_json(view: AccountView) -> dict[str, Any]:
    return {
        "id": str(view.id),
        "email": view.email,
        "role": view.role,
        "active": view.active,
        "created_at": view.created_at.isoformat(),
        "last_login_at": view.last_login_at.isoformat() if view.last_login_at else None,
        "has_password": view.has_password,
        "google_login_linked": view.google_login_linked,
    }


class AdminView(APIView):
    permission_classes = [IsAdmin]


class HealthView(AdminView):
    def get(self, request: Request) -> Response:
        body = health.collect()
        if body["db"] == "OK":
            _watchdog()
        return Response(body)


class ProcessMaintenanceView(AdminView):
    """Only the independent TEST installation offers one normal recovery/scheduling pass."""

    @transaction.atomic
    def post(self, request: Request, process: str) -> Response:
        if settings.APP_ENV != "TEST":
            raise AppError.from_code(ErrorCode.PERMISSION_DENIED)
        if (
            process not in health.PROCESS_NAMES
            or not isinstance(request.data, dict)
            or request.data.get("confirm") != process
        ):
            raise AppError.from_code(ErrorCode.VALIDATION_FAILED)

        if process == "worker":
            from apps.jobs.interfaces import recover_expired_jobs

            count = recover_expired_jobs()
            label = "실행 기한이 만료된 작업 복구"
        elif process == "sync_scheduler":
            from apps.posts.interfaces import enqueue_due_syncs

            count = enqueue_due_syncs()
            label = "Drive 동기화 예약 확인"
        else:
            from apps.assets.interfaces import enqueue_due_uploads

            count = enqueue_due_uploads()
            label = "자료 업로드 예약 확인"
        records.audit(
            "admin.maintenance." + process,
            actor_id=_uid(request),
            message=f"관리자가 {label} 작업을 실행했습니다. 처리 {count}건",
            details={"process": process, "count": count},
        )
        return Response({"count": count})


class LogListView(AdminView):
    def get(self, request: Request) -> Response:
        query = logs.parse_query(request.query_params)
        page = logs.query_page(query)
        if "cursor" not in query:
            records.audit(
                "admin.logs.read",
                actor_id=_uid(request),
                message="관리자가 로그를 조회했습니다.",
                details={"filters": logs.filter_summary(query)},
            )
        return Response(page)


class BackupListView(AdminView):
    def get(self, request: Request) -> Response:
        limit = _limit(request.query_params, backups.DEFAULT_LIMIT, backups.MAX_LIMIT)
        cursor = request.query_params.get("cursor") or None
        page = backups.list_page(cursor=cursor, limit=limit)
        if cursor is None:
            records.audit(
                "admin.backups.read",
                actor_id=_uid(request),
                message="관리자가 백업 상태를 조회했습니다.",
            )
        return Response(page)


class UserListView(AdminView):
    def get(self, request: Request) -> Response:
        limit = _limit(request.query_params, 50, 100)
        page = list_users(cursor=request.query_params.get("cursor") or None, limit=limit)
        return Response(
            {"items": [account_json(v) for v in page.items], "next_cursor": page.next_cursor}
        )


class UserPatchSerializer(serializers.Serializer[Any]):
    active = serializers.BooleanField(required=False)
    role = serializers.ChoiceField(choices=["ADMIN", "USER"], required=False)

    def to_internal_value(self, data: Any) -> Any:
        if isinstance(data, dict):
            unknown = set(data) - set(self.fields)
            if unknown:
                raise serializers.ValidationError(
                    {name: ["허용되지 않는 필드입니다."] for name in sorted(unknown)}
                )
            if "active" in data and not isinstance(data["active"], bool):
                raise serializers.ValidationError({"active": ["true 또는 false여야 합니다."]})
            if not data:
                raise serializers.ValidationError(
                    {"non_field_errors": ["active 또는 role 중 하나는 필요합니다."]}
                )
        return super().to_internal_value(data)


class UserDetailView(AdminView):
    def patch(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        serializer = UserPatchSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data: dict[str, Any] = serializer.validated_data
        actor = _uid(request)
        with transaction.atomic():
            before = get_user(id)
            if before is None:
                raise AppError.from_code(ErrorCode.NOT_FOUND)
            view = update_user(
                actor_id=actor, user_id=id, active=data.get("active"), role=data.get("role")
            )
            changes: dict[str, Any] = {}
            if view.active != before.active:
                changes["active"] = {"from": before.active, "to": view.active}
            if view.role != before.role:
                changes["role"] = {"from": before.role, "to": view.role}
            records.audit(
                "admin.users.update",
                actor_id=actor,
                message="관리자가 계정을 변경했습니다.",
                details={"user_id": str(id), "changes": changes},
            )
        return Response(account_json(view))


class NotificationListView(APIView):
    def get(self, request: Request) -> Response:
        params = request.query_params
        limit = _limit(params, notifications.DEFAULT_LIMIT, notifications.MAX_LIMIT)
        raw = params.get("unread")
        if raw not in (None, "", "true", "false"):
            raise AppError.from_code(
                ErrorCode.VALIDATION_FAILED,
                details={"fields": {"unread": ["true 또는 false여야 합니다."]}},
            )
        page = notifications.list_page(
            _uid(request),
            cursor=params.get("cursor") or None,
            limit=limit,
            unread_only=raw == "true",
        )
        _watchdog()
        return Response(page)


class NotificationReadView(APIView):
    def post(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        notifications.mark_read(_uid(request), id)
        return Response(status=204)


class NotificationReadAllView(APIView):
    def post(self, request: Request) -> Response:
        notifications.mark_all_read(_uid(request))
        return Response(status=204)
