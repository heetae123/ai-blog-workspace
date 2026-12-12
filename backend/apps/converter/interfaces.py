"""Public A04 contract for other modules (C04-CONVERT, MODULE_CONTRACTS.md 9.6).

Other modules import only from here. Conversion runs in the shared TypeScript converter
(`packages/converter`, same code and converter_version as the browser); this module is a thin,
pure bridge: it reads and writes no post, Drive or GitHub data.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal, NotRequired, TypedDict, cast

from apps.converter import bridge
from shared.errors import AppError

Severity = Literal["INFO", "WARNING", "BLOCKING"]


class WarningData(TypedDict):
    code: str
    path: str
    message: str
    severity: Severity


class ConversionRequestData(TypedDict):
    source: Literal["JSON", "MARKDOWN"]
    target: Literal["JSON", "MARKDOWN", "HTML"]
    document: NotRequired[dict[str, Any]]
    markdown: NotRequired[str]
    profile: NotRequired[Literal["DEFAULT", "GITHUB_REPOSITORY_VIEW"]]
    asset_paths: NotRequired[dict[str, str]]


class ConversionResultData(TypedDict):
    target: Literal["JSON", "MARKDOWN", "HTML"]
    profile: Literal["DEFAULT", "GITHUB_REPOSITORY_VIEW"]
    source_hash: str
    warnings: list[WarningData]
    blocked: bool
    converter_version: str
    document: NotRequired[dict[str, Any]]
    content: NotRequired[str]
    output_hash: NotRequired[str]


@dataclass(frozen=True)
class Violation:
    path: str
    code: str
    message: str


def converter_version() -> str:
    """`<semver>+schema.<n>` of the installed CLI (verified once, then cached)."""
    return bridge.converter_version()


def convert(request: Mapping[str, Any]) -> ConversionResultData:
    """Run ConversionRequest -> ConversionResult. Raises AppError.

    Codes: A04_DOCUMENT_INVALID (422), A04_INPUT_TOO_LARGE (413), VALIDATION_FAILED (422),
    A04_CONVERTER_TIMEOUT (504), A04_CONVERTER_UNAVAILABLE (503), A04_CONVERTER_FAILED (500).
    """
    expected = bridge.converter_version()
    result = bridge.call("convert", dict(request))
    if result.get("converter_version") != expected:
        raise bridge.unavailable(
            f"converter_version mismatch: {result.get('converter_version')!r} != {expected!r}"
        )
    return cast(ConversionResultData, result)


def validate_document(document: Mapping[str, Any]) -> list[Violation]:
    """Catalog violations of a Document (empty list = valid). Raises AppError for limit excess."""
    bridge.converter_version()
    result = bridge.call("validate", {"document": dict(document)})
    violations = result.get("violations")
    if not isinstance(violations, list):
        raise bridge.failed("validate returned no violations list")
    return [Violation(str(v["path"]), str(v["code"]), str(v["message"])) for v in violations]


def markdown_to_document(markdown: str) -> ConversionResultData:
    """Markdown -> Tiptap JSON (import). Result carries document, warnings and source_hash."""
    return convert({"source": "MARKDOWN", "target": "JSON", "markdown": markdown})


def document_to_markdown(document: Mapping[str, Any]) -> ConversionResultData:
    """Document -> canonical Markdown (export, Markdown mode)."""
    return convert({"source": "JSON", "target": "MARKDOWN", "document": dict(document)})


def document_to_github_markdown(
    document: Mapping[str, Any], asset_paths: Mapping[str, str]
) -> ConversionResultData:
    """Document -> Markdown for the GitHub repository view; `blocked` when an asset has no path."""
    return convert(
        {
            "source": "JSON",
            "target": "MARKDOWN",
            "profile": "GITHUB_REPOSITORY_VIEW",
            "document": dict(document),
            "asset_paths": dict(asset_paths),
        }
    )


def document_to_html(document: Mapping[str, Any]) -> ConversionResultData:
    """Document -> sanitized HTML fragment (safe to insert as-is)."""
    return convert({"source": "JSON", "target": "HTML", "document": dict(document)})


__all__ = [
    "AppError",
    "ConversionRequestData",
    "ConversionResultData",
    "Violation",
    "WarningData",
    "converter_version",
    "convert",
    "document_to_github_markdown",
    "document_to_html",
    "document_to_markdown",
    "markdown_to_document",
    "validate_document",
]
