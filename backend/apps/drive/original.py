"""Reading a ``PostOriginal`` file back from Drive (14.3): format, hash and document checks."""

from __future__ import annotations

import json
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from apps.converter import interfaces as converter
from apps.drive import errors
from shared.errors import AppError

FORMAT = "aibw.post-original"
FORMAT_VERSION = 1


@dataclass(frozen=True)
class ParsedOriginal:
    raw: Mapping[str, Any]
    post_id: uuid.UUID
    revision: int
    content_hash: str
    converter_version: str
    title: str
    saved_at: datetime | None
    document: Mapping[str, Any]


def _invalid(why: str) -> AppError:
    return errors.original_invalid(f"Drive 파일이 올바른 원본 형식이 아닙니다({why}).")


def parse_original(data: bytes, *, verify_hash: bool = True) -> ParsedOriginal:
    """Parse and verify a downloaded original. ``A05_ORIGINAL_INVALID`` when it is not a
    ``PostOriginal``, has another ``format_version``, an invalid document or a wrong
    ``content_hash``. ``verify_hash`` re-computes the hash with the shared converter."""
    try:
        raw = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise _invalid("JSON") from exc
    if not isinstance(raw, dict):
        raise _invalid("object")
    if raw.get("format") != FORMAT:
        raise _invalid("format")
    if raw.get("format_version") != FORMAT_VERSION:
        raise _invalid("format_version")
    try:
        post_id = uuid.UUID(str(raw["post_id"]))
        revision = int(raw["revision"])
        content_hash = str(raw["content_hash"])
        document = raw["document"]
        meta = raw["meta"]
        title = str(meta["title"])
        converter_version = str(raw["converter_version"])
    except (KeyError, TypeError, ValueError) as exc:
        raise _invalid("fields") from exc
    if revision < 0 or not isinstance(document, dict) or len(content_hash) != 64:
        raise _invalid("fields")
    if verify_hash:
        try:
            result = converter.convert({"source": "JSON", "target": "JSON", "document": document})
        except AppError as exc:
            if exc.code in ("A04_DOCUMENT_INVALID", "A04_INPUT_TOO_LARGE"):
                raise _invalid("document") from exc
            raise
        if result.get("output_hash") != content_hash:
            raise _invalid("content_hash")
    saved_at: datetime | None
    try:
        saved_at = datetime.fromisoformat(str(raw["saved_at"]))
    except (KeyError, ValueError):
        saved_at = None
    return ParsedOriginal(
        raw=raw,
        post_id=post_id,
        revision=revision,
        content_hash=content_hash,
        converter_version=converter_version,
        title=title,
        saved_at=saved_at,
        document=document,
    )
