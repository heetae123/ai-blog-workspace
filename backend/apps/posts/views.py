"""A03 HTTP views. Thin: validation and rules live in the service modules."""

from __future__ import annotations

import uuid
from collections.abc import Callable
from typing import Any, cast

from django.conf import settings
from django.core.exceptions import RequestDataTooBig
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.posts import drafts, errors, imports, listing, posts, taxonomy
from apps.posts.dto import MarkdownImportData
from apps.posts.serializers import (
    CategoryPatchSerializer,
    CategoryWriteSerializer,
    DraftWriteSerializer,
    MarkdownImportSerializer,
    PostCreateSerializer,
    PostDuplicateSerializer,
    PostPatchSerializer,
    TagWriteSerializer,
)
from shared.errors import AppError


def _uid(request: Request) -> uuid.UUID:
    return cast(uuid.UUID, request.user.pk)


def _query[T](request: Request, name: str, parse: Callable[[str], T]) -> T | None:
    raw = request.query_params.get(name)
    if raw is None:
        return None
    try:
        return parse(raw)
    except ValueError as exc:
        raise errors.invalid(name, "값의 형식이 올바르지 않습니다.") from exc


def _bool(raw: str) -> bool:
    if raw.lower() in ("true", "false"):
        return raw.lower() == "true"
    raise ValueError(raw)


def _limit(request: Request, default: int) -> int:
    value = _query(request, "limit", int)
    if value is None:
        return default
    if not 1 <= value <= 100:
        raise errors.invalid("limit", "limit은 1~100이어야 합니다.")
    return value


def _valid(serializer_class: Any, request: Request) -> dict[str, Any]:
    try:
        data = request.data
    except RequestDataTooBig as exc:  # Django's body cap is lower than the converter's 4 MiB
        raise AppError(
            "A04_INPUT_TOO_LARGE",
            413,
            "요청이 너무 큽니다. 내용을 나누어 저장해 주세요.",
            False,
            {"limit": settings.DATA_UPLOAD_MAX_MEMORY_SIZE},
        ) from exc
    serializer = serializer_class(data=data)
    serializer.is_valid(raise_exception=True)
    return dict(serializer.validated_data)


class PostListView(APIView):
    def get(self, request: Request) -> Response:
        params = listing.ListParams(
            q=request.query_params.get("q"),
            category_id=_query(request, "category_id", uuid.UUID),
            tag_id=_query(request, "tag_id", uuid.UUID),
            favorite=_query(request, "favorite", _bool),
            archived=_query(request, "archived", _bool),
            trashed=_query(request, "trashed", _bool),
            editing_state=request.query_params.get("editing_state"),
            sort=request.query_params.get("sort"),
            limit=_limit(request, listing.DEFAULT_LIMIT),
            cursor=request.query_params.get("cursor"),
        )
        if params.editing_state not in (None, "DRAFT", "ACTIVE"):
            raise errors.invalid("editing_state", "DRAFT 또는 ACTIVE만 쓸 수 있습니다.")
        items, next_cursor = listing.list_posts(_uid(request), params)
        return Response({"items": items, "next_cursor": next_cursor})

    def post(self, request: Request) -> Response:
        data = _valid(PostCreateSerializer, request)
        status, body = posts.create_post(
            _uid(request),
            title=data["title"],
            category_id=data["category_id"],
            tag_ids=tuple(data.get("tag_ids", [])),
            key=data["idempotency_key"],
        )
        return Response(body, status=status)


class PostDetailView(APIView):
    def get(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        from apps.posts import core

        return Response(core.summary(core.owned_post(_uid(request), id)).to_dict())

    def patch(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        return Response(posts.patch_post(_uid(request), id, _valid(PostPatchSerializer, request)))

    def delete(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        posts.trash_post(_uid(request), id)
        return Response(status=204)


class PostRestoreView(APIView):
    def post(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        return Response(posts.restore_post(_uid(request), id))


class PostDuplicateView(APIView):
    def post(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        data = _valid(PostDuplicateSerializer, request)
        status, body = posts.duplicate_post(_uid(request), id, data["idempotency_key"])
        return Response(body, status=status)


class PostDraftView(APIView):
    def put(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        data = _valid(DraftWriteSerializer, request)
        ack = drafts.write_draft(
            _uid(request),
            id,
            base_revision=data["base_revision"],
            document=data["document"],
            idempotency_key=data["idempotency_key"],
        )
        return Response(ack.to_dict())


class PostDocumentView(APIView):
    def get(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        recheck = _query(request, "recheck", _bool) or False
        return Response(drafts.read_document(_uid(request), id, recheck=recheck).to_dict())


class ImportMarkdownView(APIView):
    def post(self, request: Request) -> Response:
        data = _valid(MarkdownImportSerializer, request)
        status, body = imports.run_import(
            _uid(request),
            MarkdownImportData(
                filename=data["filename"],
                markdown=data["markdown"],
                idempotency_key=data["idempotency_key"],
                category_id=data["category_id"],
                approved_source_hash=data.get("approved_source_hash"),
                title=data.get("title"),
                tag_ids=tuple(data.get("tag_ids", [])),
            ),
        )
        return Response(body, status=status)


class DashboardView(APIView):
    def get(self, request: Request) -> Response:
        return Response(listing.dashboard(_uid(request)))


class CategoryListView(APIView):
    def get(self, request: Request) -> Response:
        items, next_cursor = taxonomy.list_categories(
            _uid(request),
            request.query_params.get("cursor"),
            _limit(request, taxonomy.DEFAULT_PAGE),
        )
        return Response({"items": items, "next_cursor": next_cursor})

    def post(self, request: Request) -> Response:
        data = _valid(CategoryWriteSerializer, request)
        return Response(
            taxonomy.create_category(_uid(request), data["name"], data["parent_id"]), status=201
        )


class CategoryDetailView(APIView):
    def patch(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        return Response(
            taxonomy.patch_category(_uid(request), id, _valid(CategoryPatchSerializer, request))
        )

    def delete(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        taxonomy.delete_category(_uid(request), id)
        return Response(status=204)


class TagListView(APIView):
    def get(self, request: Request) -> Response:
        items, next_cursor = taxonomy.list_tags(
            _uid(request),
            request.query_params.get("cursor"),
            _limit(request, taxonomy.DEFAULT_PAGE),
        )
        return Response({"items": items, "next_cursor": next_cursor})

    def post(self, request: Request) -> Response:
        data = _valid(TagWriteSerializer, request)
        return Response(taxonomy.create_tag(_uid(request), data["name"]), status=201)


class TagDetailView(APIView):
    def patch(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        data = _valid(TagWriteSerializer, request)
        return Response(taxonomy.rename_tag(_uid(request), id, data["name"]))

    def delete(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        taxonomy.delete_tag(_uid(request), id)
        return Response(status=204)
