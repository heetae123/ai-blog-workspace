"""GET /api/v1/health (operationId A00_get_health)."""

from __future__ import annotations

from django.conf import settings
from django.db import Error as DatabaseError
from django.db import connection
from django.utils import timezone
from rest_framework.permissions import AllowAny
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView


def check_db() -> bool:
    """Return True if `SELECT 1` succeeds. Never exposes the exception text."""
    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT 1")
            cursor.fetchone()
    except DatabaseError:
        return False
    return True


class HealthView(APIView):
    authentication_classes: list[type] = []
    permission_classes = [AllowAny]
    http_method_names = ["get", "options"]

    def get(self, request: Request) -> Response:
        db_ok = check_db()
        body = {
            "status": "OK" if db_ok else "DEGRADED",
            "db": "OK" if db_ok else "FAILED",
            "environment": settings.APP_ENV,
            "version": settings.APP_VERSION,
            "checked_at": timezone.localtime().isoformat(),
        }
        return Response(body, status=200 if db_ok else 503)
