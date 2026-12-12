"""A07 HTTP views. Thin: rules live in the service modules."""

from __future__ import annotations

import uuid
from typing import Any, cast

from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.publish import destinations, errors, previews, status
from apps.publish.serializers import (
    PublishPreviewRequestSerializer,
    PublishRefreshSerializer,
    PublishSettingsWriteSerializer,
)
from shared.errors import AppError, ErrorCode


def _uid(request: Request) -> uuid.UUID:
    return cast(uuid.UUID, request.user.pk)


def _valid(serializer_class: Any, request: Request) -> dict[str, Any]:
    serializer = serializer_class(data=request.data)
    serializer.is_valid(raise_exception=True)
    return dict(serializer.validated_data)


def _uuid_param(request: Request, name: str, *, required: bool) -> uuid.UUID | None:
    raw = request.query_params.get(name)
    if raw is None or raw == "":
        if required:
            raise errors.invalid(name, "필수입니다.")
        return None
    try:
        return uuid.UUID(raw)
    except ValueError as exc:
        raise errors.invalid(name, "UUID 형식이어야 합니다.") from exc


def _limit(request: Request) -> int:
    raw = request.query_params.get("limit", "50")
    try:
        limit = int(raw)
    except ValueError as exc:
        raise errors.invalid("limit", "정수여야 합니다.") from exc
    if not 1 <= limit <= 100:
        raise errors.invalid("limit", "limit은 1~100이어야 합니다.")
    return limit


class PublishView(APIView):
    def handle_exception(self, exc: Exception) -> Response:
        response = super().handle_exception(exc)
        if isinstance(exc, AppError) and exc.code == ErrorCode.RATE_LIMITED.name:
            wait = (exc.details or {}).get("retry_after_seconds")
            if wait:
                response["Retry-After"] = str(int(wait))
        return cast(Response, response)


class SettingsView(PublishView):
    def get(self, request: Request) -> Response:
        return Response(destinations.get_settings(_uid(request)))

    def put(self, request: Request) -> Response:
        data = _valid(PublishSettingsWriteSerializer, request)
        return Response(destinations.put_settings(_uid(request), data))


class RepositoriesView(PublishView):
    def get(self, request: Request) -> Response:
        cursor = request.query_params.get("cursor")
        return Response(destinations.list_repositories(_uid(request), cursor, _limit(request)))


class PreviewCreateView(PublishView):
    def post(self, request: Request) -> Response:
        data = _valid(PublishPreviewRequestSerializer, request)
        body = previews.create_preview(_uid(request), data["post_id"], data["revision"])
        return Response(body, status=201)


class PreviewDetailView(PublishView):
    def get(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        return Response(previews.get_preview(_uid(request), id))


class StatusView(PublishView):
    def get(self, request: Request) -> Response:
        post_id = _uuid_param(request, "post_id", required=True)
        destination_id = _uuid_param(request, "destination_id", required=False)
        assert post_id is not None
        return Response(status.publish_status(_uid(request), post_id, destination_id).to_dict())


class RefreshView(PublishView):
    def post(self, request: Request) -> Response:
        data = _valid(PublishRefreshSerializer, request)
        view = status.refresh(_uid(request), data["post_id"], data.get("destination_id"))
        return Response(view.to_dict())


class SummaryView(PublishView):
    def get(self, request: Request) -> Response:
        return Response(status.publish_summary(_uid(request)).to_dict())


class HistoryView(PublishView):
    def get(self, request: Request) -> Response:
        return Response(
            status.history(
                _uid(request),
                limit=_limit(request),
                cursor=request.query_params.get("cursor"),
                post_id=_uuid_param(request, "post_id", required=False),
                destination_id=_uuid_param(request, "destination_id", required=False),
            )
        )


class RemoteView(PublishView):
    def get(self, request: Request) -> Response:
        post_id = _uuid_param(request, "post_id", required=True)
        assert post_id is not None
        destination_id = _uuid_param(request, "destination_id", required=False)
        return Response(status.remote_file(_uid(request), post_id, destination_id))
