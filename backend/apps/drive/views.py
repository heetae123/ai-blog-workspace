"""A05 HTTP views. Thin: rules live in the service modules."""

from __future__ import annotations

import base64
import uuid
from typing import Any, cast

from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.drive import errors, folders, remote, status, versions
from apps.drive.serializers import (
    DriveFolderWriteSerializer,
    VersionMarkSerializer,
    VersionRestoreSerializer,
)

DEFAULT_LIMIT = 20


def _uid(request: Request) -> uuid.UUID:
    return cast(uuid.UUID, request.user.pk)


def _valid(serializer_class: Any, request: Request) -> dict[str, Any]:
    serializer = serializer_class(data=request.data)
    serializer.is_valid(raise_exception=True)
    return dict(serializer.validated_data)


def _query_bool(request: Request, name: str) -> bool:
    raw = request.query_params.get(name)
    if raw is None:
        return False
    if raw.lower() not in ("true", "false"):
        raise errors.invalid(name, "true 또는 false여야 합니다.")
    return raw.lower() == "true"


def _encode(revision: int) -> str:
    return base64.urlsafe_b64encode(f"r:{revision}".encode()).decode().rstrip("=")


def _decode(cursor: str) -> int:
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)).decode()
        prefix, _, number = raw.partition(":")
        if prefix != "r":
            raise ValueError(raw)
        return int(number)
    except ValueError as exc:
        raise errors.invalid("cursor", "올바르지 않은 cursor입니다.") from exc


class DriveStatusView(APIView):
    def get(self, request: Request) -> Response:
        raw_post = request.query_params.get("post_id")
        try:
            post_id = uuid.UUID(raw_post) if raw_post else None
        except ValueError as exc:
            raise errors.invalid("post_id", "UUID 형식이어야 합니다.") from exc
        view = status.drive_status(_uid(request), post_id, probe_live=_query_bool(request, "probe"))
        return Response(view.to_dict())


class DriveFolderView(APIView):
    def put(self, request: Request) -> Response:
        data = _valid(DriveFolderWriteSerializer, request)
        view = folders.put_folder(_uid(request), data["name"], data["recreate"])
        return Response(view.to_dict())


class VersionListView(APIView):
    def get(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        try:
            limit = int(request.query_params.get("limit", DEFAULT_LIMIT))
        except ValueError as exc:
            raise errors.invalid("limit", "정수여야 합니다.") from exc
        if not 1 <= limit <= 100:
            raise errors.invalid("limit", "limit은 1~100이어야 합니다.")
        cursor = request.query_params.get("cursor")
        before = _decode(cursor) if cursor else None
        items = versions.list_versions(_uid(request), id)
        if before is not None:
            items = [v for v in items if v.revision < before]
        page = items[:limit]
        next_cursor = _encode(page[-1].revision) if len(items) > limit and page else None
        return Response({"items": [v.to_dict() for v in page], "next_cursor": next_cursor})

    def post(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        data = _valid(VersionMarkSerializer, request)
        view = versions.request_preserve(
            _uid(request), id, data["revision"], "IMPORTANT", data["note"], data["idempotency_key"]
        )
        return Response(view.to_dict(), status=202)


class VersionDetailView(APIView):
    def get(self, request: Request, id: uuid.UUID, revision: int) -> Response:  # noqa: A002
        return Response(versions.read_version(_uid(request), id, revision))


class VersionRestoreView(APIView):
    def post(self, request: Request, id: uuid.UUID, revision: int) -> Response:  # noqa: A002
        data = _valid(VersionRestoreSerializer, request)
        view = versions.request_restore(
            _uid(request),
            id,
            revision,
            data["base_revision"],
            data["preserve_current"],
            data["idempotency_key"],
        )
        return Response(view.to_dict(), status=202)


class DriveRemoteView(APIView):
    def get(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        return Response(remote.read_drive_remote(_uid(request), id))
