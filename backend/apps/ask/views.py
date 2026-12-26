"""A13 HTTP views. Questions are sent in the body, never in an address that ends up in a log."""

from __future__ import annotations

import uuid
from typing import Any, cast

from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.ask import service
from apps.ask.serializers import AskSerializer, SceneSerializer


def _uid(request: Request) -> uuid.UUID:
    return cast(uuid.UUID, request.user.pk)


def _valid(serializer_class: Any, request: Request) -> dict[str, Any]:
    serializer = serializer_class(data=request.data)
    serializer.is_valid(raise_exception=True)
    return dict(serializer.validated_data)


class ReadyView(APIView):
    def post(self, request: Request) -> Response:
        return Response(service.ready(_uid(request)))


class AskView(APIView):
    def post(self, request: Request) -> Response:
        data = _valid(AskSerializer, request)
        answer = service.ask(_uid(request), data["question"], data.get("instead_of"))
        return Response(answer, status=202)


class AnswerView(APIView):
    def get(self, request: Request, id: uuid.UUID) -> Response:  # noqa: A002
        return Response(service.answer(_uid(request), id))


class SceneView(APIView):
    def post(self, request: Request) -> Response:
        data = _valid(SceneSerializer, request)
        return Response(service.scene(_uid(request), data.get("question")))


class FixedSceneView(APIView):
    def get(self, request: Request, name: str) -> Response:
        return Response(service.fixed_scene(name))
