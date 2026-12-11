"""Test-only URL conf: real health/handlers plus views that raise on purpose."""

from typing import Any

from django.core.exceptions import PermissionDenied as DjangoPermissionDenied
from django.http import HttpRequest, HttpResponse
from django.urls import path
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError
from rest_framework.permissions import AllowAny
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from config.urls import handler400, handler403, handler404, handler500  # noqa: F401
from shared.errors import AppError
from shared.health import HealthView


class NeedsAuth(APIView):
    def get(self, request: Request) -> Response:
        return Response({"ok": True})

    def post(self, request: Request) -> Response:
        return Response({"ok": True})


class Denied(APIView):
    permission_classes = [AllowAny]

    def get(self, request: Request) -> Response:
        raise PermissionDenied("nope")


class Invalid(APIView):
    permission_classes = [AllowAny]

    def get(self, request: Request) -> Response:
        raise ValidationError({"title": ["required"], "tags": ["bad", "worse"]})

    def post(self, request: Request) -> Response:
        raise ValidationError(["something is off"])


class Parse(APIView):
    permission_classes = [AllowAny]
    authentication_classes: list[Any] = []

    def post(self, request: Request) -> Response:
        return Response(request.data)


class Module(APIView):
    permission_classes = [AllowAny]

    def get(self, request: Request) -> Response:
        raise AppError("A05_DRIVE_API_TIMEOUT", 504, "드라이브 응답 시간 초과", True, {"x": 1})


class Boom(APIView):
    permission_classes = [AllowAny]

    def get(self, request: Request) -> Response:
        raise RuntimeError("secret-internal-detail")


class Conflict(APIException):
    status_code = 409
    default_detail = "internal conflict detail"


class Teapot(APIException):
    status_code = 418
    default_detail = "internal teapot detail"


class RaiseApi(APIView):
    permission_classes = [AllowAny]
    exc: type[Exception] = Conflict

    def get(self, request: Request) -> Response:
        raise self.exc()


class DjangoDenied(RaiseApi):
    exc = DjangoPermissionDenied


class ConflictView(RaiseApi):
    exc = Conflict


class TeapotView(RaiseApi):
    exc = Teapot


def plain_boom(request: HttpRequest) -> HttpResponse:
    raise RuntimeError("secret-internal-detail")


urlpatterns = [
    path("api/v1/health", HealthView.as_view()),
    path("needs-auth", NeedsAuth.as_view()),
    path("denied", Denied.as_view()),
    path("invalid", Invalid.as_view()),
    path("parse", Parse.as_view()),
    path("module", Module.as_view()),
    path("django-denied", DjangoDenied.as_view()),
    path("conflict", ConflictView.as_view()),
    path("teapot", TeapotView.as_view()),
    path("boom", Boom.as_view()),
    path("plain-boom", plain_boom),
]
