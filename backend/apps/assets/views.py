"""A06 HTTP views. Thin: rules live in service, uploads, downloads and references."""

from __future__ import annotations

import uuid
from collections.abc import Callable
from typing import Any, cast

from django.http import HttpRequest
from django.http.response import HttpResponseBase
from rest_framework.negotiation import BaseContentNegotiation
from rest_framework.parsers import MultiPartParser
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.assets import conf, downloads, errors, references, service, uploads
from apps.assets.serializers import (
    AssetPatchSerializer,
    ReferenceLinkSerializer,
    ReferencePatchSerializer,
    ReferenceWriteSerializer,
)
from apps.assets.textutil import check_query

DEFAULT_PAGE = 50
MAX_PAGE = 100
BODY_SLACK = 64 * 1024


def _uid(request: Request) -> uuid.UUID:
    return cast(uuid.UUID, request.user.pk)


def _bool(raw: str) -> bool:
    if raw.lower() in ("true", "false"):
        return raw.lower() == "true"
    raise ValueError(raw)


def _param[T](request: Request, name: str, parse: Callable[[str], T]) -> T | None:
    raw = request.query_params.get(name)
    if raw is None:
        return None
    try:
        return parse(raw)
    except ValueError as exc:
        raise errors.invalid(name, "값의 형식이 올바르지 않습니다.") from exc


def _limit(request: Request) -> int:
    value = _param(request, "limit", int)
    if value is None:
        return DEFAULT_PAGE
    if not 1 <= value <= MAX_PAGE:
        raise errors.invalid("limit", "limit은 1~100이어야 합니다.")
    return value


def _choice(request: Request, name: str, allowed: tuple[str, ...]) -> str | None:
    raw = request.query_params.get(name)
    if raw is None:
        return None
    if raw not in allowed:
        raise errors.invalid(name, f"{', '.join(allowed)} 중 하나여야 합니다.")
    return raw


def _valid(serializer_class: Any, request: Request) -> dict[str, Any]:
    serializer = serializer_class(data=request.data)
    serializer.is_valid(raise_exception=True)
    return dict(serializer.validated_data)


class AnyAccept(BaseContentNegotiation):
    """Bytes are served whatever ``Accept`` says (``<img>`` sends image types)."""

    def select_parser(self, request: Any, parsers: Any) -> Any:
        return parsers[0] if parsers else None

    def select_renderer(self, request: Any, renderers: Any, format_suffix: Any = None) -> Any:
        return renderers[0], renderers[0].media_type


# --- assets -----------------------------------------------------------------------------------


class AssetListView(APIView):
    parser_classes = [MultiPartParser]

    def dispatch(self, request: HttpRequest, *args: Any, **kwargs: Any) -> HttpResponseBase:
        received: uploads.Received | None = None
        if request.method == "POST":
            received = uploads.Received(uploads.new_handler(request))
            request.upload_handlers = [received.handler]
            self.received = received
            user = getattr(request, "user", None)
            if user is not None and user.is_authenticated:
                length = int(request.META.get("CONTENT_LENGTH") or 0)
                if length > conf.max_bytes() + BODY_SLACK:
                    received.cleanup()
                    return self._too_large(request, *args, **kwargs)
        try:
            return super().dispatch(request, *args, **kwargs)
        finally:
            if received is not None:
                received.cleanup()

    def _too_large(self, request: HttpRequest, *args: Any, **kwargs: Any) -> HttpResponseBase:
        """The body is never read: answer 413 through the normal error path."""
        self.args, self.kwargs = args, kwargs
        self.headers = self.default_response_headers
        drf_request = self.initialize_request(request, *args, **kwargs)
        self.request = drf_request
        response = self.handle_exception(errors.too_large(conf.max_bytes()))
        self.response = self.finalize_response(drf_request, response, *args, **kwargs)
        return self.response

    def get(self, request: Request) -> Response:
        trashed = _param(request, "trashed", _bool)
        unused = _param(request, "unused", _bool)
        return Response(
            service.list_page(
                _uid(request),
                kind=_choice(request, "kind", ("IMAGE", "FILE")),
                q=check_query(request.query_params.get("q")),
                trashed=bool(trashed),
                unused=bool(unused),
                limit=_limit(request),
                cursor=request.query_params.get("cursor"),
            )
        )

    def post(self, request: Request) -> Response:
        received = self.received
        _ = request.data  # parses the body through the spool handler
        title = request.data.get("title") if hasattr(request.data, "get") else None
        if title is not None:
            title = str(title).strip()
            if not 1 <= len(title) <= 255:
                raise errors.invalid("title", "title은 1~255자여야 합니다.")
        received.title = title
        asset, status = uploads.accept(_uid(request), received)
        return Response(service.get_view(_uid(request), asset.id).to_dict(), status=status)


class AssetDetailView(APIView):
    def get(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        return Response(service.get_view(_uid(request), id).to_dict())

    def patch(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        data = _valid(AssetPatchSerializer, request)
        return Response(service.rename(_uid(request), id, data["title"]).to_dict())

    def delete(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        if _param(request, "permanent", _bool):
            service.delete_permanently(_uid(request), id)
        else:
            service.trash(_uid(request), id)
        return Response(status=204)


class AssetRestoreView(APIView):
    def post(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        return Response(service.restore(_uid(request), id).to_dict())


class AssetUsageView(APIView):
    def get(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        return Response(service.usage_report(_uid(request), id))


class AssetDownloadView(APIView):
    content_negotiation_class = AnyAccept

    def get(self, request: Request, id: uuid.UUID) -> HttpResponseBase:  # noqa: A002
        disposition = _choice(request, "disposition", ("attachment", "inline")) or "attachment"
        asset = downloads.asset_for_download(_uid(request), id)
        return downloads.download_response(
            asset,
            disposition=disposition,
            if_none_match=request.META.get("HTTP_IF_NONE_MATCH"),
        )


# --- references -------------------------------------------------------------------------------


class ReferenceListView(APIView):
    def get(self, request: Request) -> Response:
        return Response(
            references.list_page(
                _uid(request),
                q=check_query(request.query_params.get("q")),
                type_=_choice(request, "type", ("FILE", "URL", "DRIVE_FILE")),
                limit=_limit(request),
                cursor=request.query_params.get("cursor"),
            )
        )

    def post(self, request: Request) -> Response:
        data = _valid(ReferenceWriteSerializer, request)
        return Response(references.create(_uid(request), data).to_dict(), status=201)


class ReferenceDetailView(APIView):
    def get(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        return Response(references.get(_uid(request), id).to_dict())

    def patch(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        data = _valid(ReferencePatchSerializer, request)
        return Response(references.patch(_uid(request), id, data).to_dict())

    def delete(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        references.delete(_uid(request), id)
        return Response(status=204)


class PostReferenceListView(APIView):
    def get(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        return Response(
            references.post_page(
                _uid(request),
                id,
                limit=_limit(request),
                cursor=request.query_params.get("cursor"),
            )
        )

    def post(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        data = _valid(ReferenceLinkSerializer, request)
        references.link(_uid(request), id, data["reference_id"])
        return Response(status=204)


class PostReferenceDetailView(APIView):
    def delete(self, request: Request, id: uuid.UUID, reference_id: uuid.UUID) -> Response:  # noqa: A002
        references.unlink(_uid(request), id, reference_id)
        return Response(status=204)
