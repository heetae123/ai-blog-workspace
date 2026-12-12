"""POST /convert (A04_post_convert)."""

from __future__ import annotations

import json
from typing import Any

from rest_framework.exceptions import ParseError, ValidationError
from rest_framework.parsers import BaseParser
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.converter import interfaces
from apps.converter.bridge import MAX_REQUEST_BYTES, too_large


class BoundedJSONParser(BaseParser):
    """JSON parser that refuses bodies over 4 MiB with 413 A04_INPUT_TOO_LARGE before parsing.

    It deliberately does not subclass DRF's JSONParser: DRF reads `request.body` for those, which
    Django caps at DATA_UPLOAD_MAX_MEMORY_SIZE (2.5 MiB) and reports as a generic 400.
    """

    media_type = "application/json"

    def parse(self, stream: Any, media_type: str | None = None, parser_context: Any = None) -> Any:
        request = (parser_context or {}).get("request")
        declared = request.META.get("CONTENT_LENGTH") if request is not None else None
        if declared and str(declared).isdigit() and int(declared) > MAX_REQUEST_BYTES:
            raise too_large(MAX_REQUEST_BYTES, int(declared), "request_bytes")
        raw = stream.read(MAX_REQUEST_BYTES + 1)
        if len(raw) > MAX_REQUEST_BYTES:
            raise too_large(MAX_REQUEST_BYTES, len(raw), "request_bytes")
        try:
            return json.loads(raw.decode("utf-8"))
        except RecursionError:
            raise too_large(32, 33, "depth") from None
        except ValueError as exc:  # includes UnicodeDecodeError and JSONDecodeError
            raise ParseError("JSON parse error") from exc


class ConvertView(APIView):
    """Session + CSRF (the project defaults); pure conversion, no post/Drive/GitHub access."""

    parser_classes = [BoundedJSONParser]

    def post(self, request: Request) -> Response:
        data = request.data
        if not isinstance(data, dict):
            raise ValidationError(["요청 본문은 JSON 객체여야 합니다."])
        return Response(interfaces.convert(data))
