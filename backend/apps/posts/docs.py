"""Documents through the A04 converter: validation, normalisation and the content hash (13.3).

A03 never computes a hash itself: ``content_hash`` is the converter's ``output_hash``.
"""

from __future__ import annotations

import copy
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from apps.converter import interfaces as converter
from shared.errors import AppError

_empty: dict[str, DocBundle] = {}


@dataclass(frozen=True)
class DocBundle:
    document: dict[str, Any]
    content_hash: str
    converter_version: str


def normalize(document: Mapping[str, Any]) -> DocBundle:
    """JSON -> JSON conversion. Raises A04_DOCUMENT_INVALID, A04_INPUT_TOO_LARGE or
    converter errors."""
    result = converter.convert({"source": "JSON", "target": "JSON", "document": dict(document)})
    normalized = result.get("document")
    output_hash = result.get("output_hash")
    if result.get("blocked") or normalized is None or output_hash is None:
        raise AppError("A04_CONVERTER_FAILED", 500, "문서 변환 중 오류가 발생했습니다.")
    return DocBundle(dict(normalized), str(output_hash), str(result["converter_version"]))


def empty_bundle() -> DocBundle:
    """A new post's body: one empty paragraph (13.3)."""
    version = converter.converter_version()
    cached = _empty.get(version)
    if cached is None:
        cached = normalize(
            {
                "schema_version": 1,
                "doc": {"type": "doc", "content": [{"type": "paragraph"}]},
                "asset_ids": [],
            }
        )
        _empty[version] = cached
    return DocBundle(copy.deepcopy(cached.document), cached.content_hash, cached.converter_version)


def asset_ids_of(document: Mapping[str, Any]) -> tuple[str, ...]:
    return tuple(str(a) for a in document.get("asset_ids") or [])
