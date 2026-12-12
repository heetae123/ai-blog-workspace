"""POST /api/v1/convert: auth, CSRF, contract schemas, error mapping (real CLI)."""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from django.test import Client

from apps.converter import bridge
from tests.a04.conftest import EXPECTED_VERSION, csrf_token, post_convert
from tests.helpers import assert_error_body, assert_matches

pytestmark = pytest.mark.django_db

MD_REQUEST = {"source": "MARKDOWN", "target": "JSON", "markdown": "# 제목\n\n본문 **굵게**\n"}


def test_unauthenticated_is_401() -> None:
    """A04-R06: no session -> AUTH_REQUIRED (also without CSRF token)."""
    client = Client(enforce_csrf_checks=True)
    assert_error_body(post_convert(client, MD_REQUEST), "AUTH_REQUIRED", 401)
    token = csrf_token(client)
    assert_error_body(post_convert(client, MD_REQUEST, token=token), "AUTH_REQUIRED", 401)


def test_missing_csrf_with_session_is_403(csrf_client: Client) -> None:
    assert_error_body(post_convert(csrf_client, MD_REQUEST), "CSRF_FAILED", 403)


def test_wrong_csrf_token_is_403(csrf_client: Client) -> None:
    csrf_token(csrf_client)
    assert_error_body(post_convert(csrf_client, MD_REQUEST, token="x" * 64), "CSRF_FAILED", 403)


def test_get_is_405(csrf_client: Client) -> None:
    assert_error_body(csrf_client.get("/api/v1/convert"), "METHOD_NOT_ALLOWED", 405)


def test_markdown_to_json_matches_contract(csrf_client: Client) -> None:
    """A04-R02/R06: 200 body validates against ConversionResult.json."""
    token = csrf_token(csrf_client)
    resp = post_convert(csrf_client, MD_REQUEST, token=token)
    body = assert_matches(resp, "ConversionResult.json")
    assert body["converter_version"] == EXPECTED_VERSION
    assert body["blocked"] is False and body["profile"] == "DEFAULT"
    assert body["document"]["doc"]["content"][0]["attrs"] == {"level": 1}
    assert resp["X-Trace-Id"]


@pytest.mark.parametrize("target", ["JSON", "MARKDOWN", "HTML"])
@pytest.mark.parametrize("source", ["JSON", "MARKDOWN"])
def test_every_source_target_pair_matches_contract(
    csrf_client: Client, source: str, target: str
) -> None:
    token = csrf_token(csrf_client)
    doc = json.loads(post_convert(csrf_client, MD_REQUEST, token=token).content)["document"]
    request: dict[str, Any] = {"source": source, "target": target}
    request["document" if source == "JSON" else "markdown"] = doc if source == "JSON" else "# a\n"
    assert_matches(post_convert(csrf_client, request, token=token), "ConversionResult.json")


def test_blocked_result_omits_output(csrf_client: Client) -> None:
    """A04-R03: BLOCKING -> blocked=true and no document/content/output_hash."""
    token = csrf_token(csrf_client)
    aid = "0b1c2d3e-0000-4000-8000-000000000001"
    request = {
        "source": "MARKDOWN",
        "target": "MARKDOWN",
        "profile": "GITHUB_REPOSITORY_VIEW",
        "markdown": f"![x](asset://{aid})\n",
        "asset_paths": {},
    }
    body = assert_matches(post_convert(csrf_client, request, token=token), "ConversionResult.json")
    assert body["blocked"] is True
    assert not ({"document", "content", "output_hash"} & body.keys())
    assert body["warnings"][0]["severity"] == "BLOCKING"


def test_warnings_are_returned_with_200(csrf_client: Client) -> None:
    """A04-R07: unsupported constructs warn, external images are linked not downloaded."""
    token = csrf_token(csrf_client)
    request = {
        "source": "MARKDOWN",
        "target": "JSON",
        "markdown": "<div>x</div>\n\n![e](https://example.com/a.png)\n\n[j](javascript:alert(1))\n",
    }
    body = assert_matches(post_convert(csrf_client, request, token=token), "ConversionResult.json")
    assert {w["code"] for w in body["warnings"]} == {
        "A04_RAW_HTML_PRESERVED",
        "A04_EXTERNAL_IMAGE_LINKED",
        "A04_LINK_REMOVED",
    }


def test_html_output_is_sanitized(csrf_client: Client) -> None:
    """A04-R04: script and javascript: never reach the HTML output."""
    token = csrf_token(csrf_client)
    request = {
        "source": "MARKDOWN",
        "target": "HTML",
        "markdown": (
            "<script>alert(1)</script>\n\n[x](javascript:alert(1)) <img src=x onerror=alert(1)>\n"
        ),
    }
    body = assert_matches(post_convert(csrf_client, request, token=token), "ConversionResult.json")
    html = body["content"]
    assert "<script" not in html and "javascript:" not in html and "<img" not in html


def test_document_invalid_is_422_with_violations(csrf_client: Client) -> None:
    token = csrf_token(csrf_client)
    document = {
        "schema_version": 1,
        "doc": {"type": "doc", "content": [{"type": "heading", "attrs": {"level": 9}}]},
        "asset_ids": [],
    }
    resp = post_convert(
        csrf_client, {"source": "JSON", "target": "HTML", "document": document}, token=token
    )
    body = assert_error_body(resp, "A04_DOCUMENT_INVALID", 422)
    assert body["retryable"] is False
    assert body["details"]["violations"] == [
        {
            "path": "/doc/content/0/attrs/level",
            "code": "ATTR_INVALID",
            "message": "heading.level must be an integer 1-6",
        }
    ]


def test_request_structure_error_is_validation_failed(csrf_client: Client) -> None:
    token = csrf_token(csrf_client)
    resp = post_convert(csrf_client, {"source": "JSON", "target": "HTML"}, token=token)
    body = assert_error_body(resp, "VALIDATION_FAILED", 422)
    assert "document" in body["details"]["fields"]
    resp = post_convert(csrf_client, ["not", "an", "object"], token=token)
    assert_error_body(resp, "VALIDATION_FAILED", 422)
    resp = post_convert(
        csrf_client, {"source": "MARKDOWN", "target": "HTML", "markdown": 5}, token=token
    )
    assert_error_body(resp, "VALIDATION_FAILED", 422)


def test_markdown_over_1_mib_is_413(csrf_client: Client) -> None:
    """A04-R04"""
    token = csrf_token(csrf_client)
    request = {"source": "MARKDOWN", "target": "JSON", "markdown": "a" * (1024 * 1024 + 1)}
    body = assert_error_body(
        post_convert(csrf_client, request, token=token), "A04_INPUT_TOO_LARGE", 413
    )
    assert body["details"]["limit"] == 1024 * 1024
    assert body["retryable"] is False


def test_body_over_4_mib_is_413_without_running_node(
    csrf_client: Client, monkeypatch: pytest.MonkeyPatch
) -> None:
    token = csrf_token(csrf_client)

    def boom(*args: Any, **kwargs: Any) -> Any:
        raise AssertionError("converter must not run")

    monkeypatch.setattr(bridge, "call", boom)
    big = '{"source":"MARKDOWN","target":"JSON","markdown":"' + "a" * (4 * 1024 * 1024) + '"}'
    body = assert_error_body(
        post_convert(csrf_client, big, token=token, raw=True), "A04_INPUT_TOO_LARGE", 413
    )
    assert body["details"]["limit"] == 4 * 1024 * 1024


def test_too_deep_document_is_413(csrf_client: Client) -> None:
    token = csrf_token(csrf_client)
    node: dict[str, Any] = {"type": "paragraph"}
    for _ in range(40):
        node = {"type": "blockquote", "content": [node]}
    document = {"schema_version": 1, "doc": {"type": "doc", "content": [node]}, "asset_ids": []}
    resp = post_convert(
        csrf_client, {"source": "JSON", "target": "JSON", "document": document}, token=token
    )
    assert_error_body(resp, "A04_INPUT_TOO_LARGE", 413)


def test_malformed_json_is_400_and_wrong_media_type_415(csrf_client: Client) -> None:
    token = csrf_token(csrf_client)
    assert_error_body(
        post_convert(csrf_client, "{not json", token=token, raw=True), "MALFORMED_REQUEST", 400
    )
    assert_error_body(
        post_convert(csrf_client, "\xff\xfe", token=token, raw=True), "MALFORMED_REQUEST", 400
    )
    resp = csrf_client.post(
        "/api/v1/convert",
        data="a=b",
        content_type="application/x-www-form-urlencoded",
        HTTP_X_CSRFTOKEN=token,
    )
    assert_error_body(resp, "UNSUPPORTED_MEDIA_TYPE", 415)


def test_deeply_nested_json_is_rejected_not_crashed(csrf_client: Client) -> None:
    token = csrf_token(csrf_client)
    nested = "[" * 5000 + "]" * 5000
    resp = post_convert(csrf_client, nested, token=token, raw=True)
    assert resp.status_code in (413, 422)
    assert json.loads(resp.content)["code"] in ("A04_INPUT_TOO_LARGE", "VALIDATION_FAILED")


def test_timeout_is_504_retryable(
    csrf_client: Client, fake_cli: Callable[[str], Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """A04-R06"""
    fake_cli(
        "if (m.op === 'version') return version('1.0.0+schema.1'); setInterval(() => {}, 1000);"
    )
    monkeypatch.setattr(bridge, "TIMEOUT_SECONDS", 1.0)
    token = csrf_token(csrf_client)
    started = time.monotonic()
    body = assert_error_body(
        post_convert(csrf_client, MD_REQUEST, token=token), "A04_CONVERTER_TIMEOUT", 504
    )
    assert body["retryable"] is True
    assert time.monotonic() - started < 8


def test_converter_crash_is_500_and_unavailable_is_503(
    csrf_client: Client, fake_cli: Callable[[str], Path], settings: Any, tmp_path: Path
) -> None:
    token = csrf_token(csrf_client)
    fake_cli("if (m.op === 'version') return version('1.0.0+schema.1'); process.exit(3);")
    body = assert_error_body(
        post_convert(csrf_client, MD_REQUEST, token=token), "A04_CONVERTER_FAILED", 500
    )
    assert body["retryable"] is False
    settings.AIBW_CONVERTER_CLI = str(tmp_path / "missing.mjs")
    body = assert_error_body(
        post_convert(csrf_client, MD_REQUEST, token=token), "A04_CONVERTER_UNAVAILABLE", 503
    )
    assert body["retryable"] is True
