"""A08 HTTP views. Thin: rules live in query.py and relations.py."""

from __future__ import annotations

import uuid
from collections.abc import Callable
from typing import Any, cast

from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.graph import errors, query, relations
from apps.graph.constants import DEFAULT_NODE_LIMIT, DEFAULT_PAGE, MAX_PAGE
from apps.graph.serializers import RelationPatchSerializer, RelationWriteSerializer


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


def _valid(serializer_class: Any, request: Request) -> dict[str, Any]:
    serializer = serializer_class(data=request.data)
    serializer.is_valid(raise_exception=True)
    return dict(serializer.validated_data)


class GraphView(APIView):
    def get(self, request: Request) -> Response:
        include_isolated = _query(request, "include_isolated", _bool)
        include_archived = _query(request, "include_archived", _bool)
        limit = _query(request, "limit", int)
        params = query.GraphParams(
            post_id=_query(request, "post_id", uuid.UUID),
            depth=_query(request, "depth", int),
            category_id=_query(request, "category_id", uuid.UUID),
            types=query.parse_types(request.query_params.get("types")),
            include_isolated=bool(include_isolated),
            include_archived=True if include_archived is None else include_archived,
            limit=DEFAULT_NODE_LIMIT if limit is None else limit,
        )
        return Response(query.build_graph(_uid(request), params))


class RelationListView(APIView):
    def get(self, request: Request) -> Response:
        limit = _query(request, "limit", int)
        if limit is not None and not 1 <= limit <= MAX_PAGE:
            raise errors.invalid("limit", "limit은 1~100이어야 합니다.")
        return Response(
            relations.list_relations(
                _uid(request),
                post_id=_query(request, "post_id", uuid.UUID),
                type_=request.query_params.get("type"),
                limit=DEFAULT_PAGE if limit is None else limit,
                cursor=request.query_params.get("cursor"),
            )
        )

    def post(self, request: Request) -> Response:
        data = _valid(RelationWriteSerializer, request)
        return Response(relations.create(_uid(request), data), status=201)


class RelationDetailView(APIView):
    def patch(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        data = _valid(RelationPatchSerializer, request)
        return Response(relations.patch(_uid(request), id, data))

    def delete(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        relations.delete(_uid(request), id)
        return Response(status=204)
