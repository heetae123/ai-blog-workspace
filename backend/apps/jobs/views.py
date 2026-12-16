"""A09 HTTP views. Thin: validation, owner checks and state rules live in ``services``."""

from __future__ import annotations

import uuid
from typing import Any, cast

from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.jobs import interfaces, services
from apps.jobs.serializers import JobRequestSerializer, JobResolveSerializer, parse_list_query


def _uid(request: Request) -> uuid.UUID:
    return cast(uuid.UUID, request.user.pk)


class JobListView(APIView):
    def get(self, request: Request) -> Response:
        query = parse_list_query(request.query_params)
        views, next_cursor = services.list_jobs(actor_id=_uid(request), **query)
        body: dict[str, Any] = {"items": [v.to_dict() for v in views], "next_cursor": next_cursor}
        if request.query_params.get("breakdown") == "1" and not query.get("cursor"):
            body["breakdown"] = services.job_breakdown(
                actor_id=_uid(request), scope=query["scope"], post_id=query.get("post_id")
            )
        return Response(body)

    def post(self, request: Request) -> Response:
        serializer = JobRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        view = interfaces.enqueue(serializer.to_request(), owner_id=_uid(request), origin="client")
        return Response(view.to_dict(), status=202)


class JobSummaryView(APIView):
    def get(self, request: Request) -> Response:
        return Response(services.summary(actor_id=_uid(request)))


class JobDetailView(APIView):
    def get(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        return Response(interfaces.get_job(id, actor_id=_uid(request)).to_dict())


class JobRetryView(APIView):
    def post(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        return Response(interfaces.retry(id, actor_id=_uid(request)).to_dict(), status=202)


class JobCancelView(APIView):
    def post(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        return Response(interfaces.cancel(id, actor_id=_uid(request)).to_dict(), status=200)


class JobResolveView(APIView):
    def post(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        serializer = JobResolveSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data: dict[str, Any] = serializer.validated_data
        view = interfaces.resolve(
            id,
            actor_id=_uid(request),
            decision=data["decision"],
            review_token=data["review_token"],
            idempotency_key=data["idempotency_key"],
        )
        return Response(view.to_dict(), status=202)
