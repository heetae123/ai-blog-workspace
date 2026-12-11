"""A04 bridge: real Node subprocess, timeout, non-zero exit, oversize input, error mapping."""

from __future__ import annotations

import json
import logging
import subprocess
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest

from apps.converter import bridge, interfaces
from shared.errors import AppError
from tests.a04.conftest import EXPECTED_VERSION

DOC: dict[str, Any] = {
    "schema_version": 1,
    "doc": {"type": "doc", "content": [{"type": "paragraph"}]},
    "asset_ids": [],
}


def expect_error(fn: Callable[[], Any], code: str, status: int, retryable: bool) -> AppError:
    with pytest.raises(AppError) as info:
        fn()
    assert info.value.code == code
    assert info.value.http_status == status
    assert info.value.retryable is retryable
    assert info.value.message  # Korean sentence, never the internal detail
    return info.value


class TestRealCli:
    def test_version_matches_package_json(self) -> None:
        """A04-R06: server CLI reports the same converter_version as packages/converter."""
        assert interfaces.converter_version() == EXPECTED_VERSION

    def test_markdown_to_document(self) -> None:
        """A04-R07: import path; A04-R02: Markdown -> Tiptap JSON through the real subprocess."""
        result = interfaces.markdown_to_document("# 안녕\n\n**굵게** 😀\n")
        assert result["converter_version"] == EXPECTED_VERSION
        assert result["blocked"] is False
        paragraph = result["document"]["doc"]["content"][1]
        assert paragraph["content"][0] == {
            "type": "text",
            "text": "굵게",
            "marks": [{"type": "bold"}],
        }
        assert paragraph["content"][1]["text"] == " 😀"

    def test_document_to_markdown_and_html(self) -> None:
        doc = interfaces.markdown_to_document("- a\n- b\n")["document"]
        assert interfaces.document_to_markdown(doc).get("content") == "- a\n- b\n"
        assert interfaces.document_to_html(doc).get("content") == (
            "<ul>\n<li><p>a</p></li>\n<li><p>b</p></li>\n</ul>"
        )

    def test_github_markdown_blocks_without_asset_path(self) -> None:
        """A04-R03: BLOCKING warning omits the output."""
        aid = "0b1c2d3e-0000-4000-8000-000000000001"
        doc = interfaces.markdown_to_document(f"![x](asset://{aid})\n")["document"]
        ok = interfaces.document_to_github_markdown(doc, {aid: "assets/x.png"})
        assert ok["blocked"] is False and ok.get("content") == "![x](assets/x.png)\n"
        blocked = interfaces.document_to_github_markdown(doc, {})
        assert blocked["blocked"] is True
        assert "content" not in blocked and "output_hash" not in blocked
        assert blocked["warnings"][0]["code"] == "A04_ASSET_PATH_MISSING"

    def test_validate_document(self) -> None:
        assert interfaces.validate_document(DOC) == []
        bad = {**DOC, "schema_version": 2}
        assert interfaces.validate_document(bad) == [
            interfaces.Violation("/schema_version", "SCHEMA_VERSION", "schema_version must be 1")
        ]

    def test_document_invalid_maps_to_422_with_violations(self) -> None:
        bad = {"schema_version": 1, "doc": {"type": "doc", "content": [{"type": "iframe"}]}}
        err = expect_error(
            lambda: interfaces.document_to_markdown({**bad, "asset_ids": []}),
            "A04_DOCUMENT_INVALID",
            422,
            False,
        )
        assert err.details is not None
        assert any(v["code"] == "NODE_UNKNOWN" for v in err.details["violations"])

    def test_input_too_large_from_cli_maps_to_413(self) -> None:
        """A04-R04: Markdown > 1 MiB is rejected by the converter with limit/actual."""
        err = expect_error(
            lambda: interfaces.markdown_to_document("a" * (1024 * 1024 + 1)),
            "A04_INPUT_TOO_LARGE",
            413,
            False,
        )
        assert err.details is not None
        assert err.details["limit"] == 1024 * 1024 and err.details["actual"] == 1024 * 1024 + 1

    def test_depth_limit(self) -> None:
        err = expect_error(
            lambda: interfaces.markdown_to_document("> " * 40 + "deep"),
            "A04_INPUT_TOO_LARGE",
            413,
            False,
        )
        assert err.details is not None and err.details["limit"] == 32

    def test_request_structure_error_maps_to_422_validation_failed(self) -> None:
        err = expect_error(
            lambda: interfaces.convert({"source": "JSON", "target": "HTML"}),
            "VALIDATION_FAILED",
            422,
            False,
        )
        assert err.details is not None and "document" in err.details["fields"]

    def test_parallel_requests_use_independent_processes(self) -> None:
        with ThreadPoolExecutor(max_workers=6) as pool:
            results = list(
                pool.map(lambda i: interfaces.markdown_to_document(f"# n{i}\n"), range(12))
            )
        titles = [r["document"]["doc"]["content"][0]["content"][0]["text"] for r in results]
        assert titles == [f"n{i}" for i in range(12)]


class TestLimitsBeforeSpawning:
    def test_oversize_request_never_starts_node(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """A04-R04: > 4 MiB request body is refused in Python, no process is started."""
        interfaces.converter_version()  # warm the version cache with the real CLI

        def boom(*args: Any, **kwargs: Any) -> Any:
            raise AssertionError("Node must not be started for an oversize request")

        monkeypatch.setattr(subprocess, "Popen", boom)
        err = expect_error(
            lambda: interfaces.convert(
                {"source": "MARKDOWN", "target": "JSON", "markdown": "a" * (5 * 1024 * 1024)}
            ),
            "A04_INPUT_TOO_LARGE",
            413,
            False,
        )
        assert err.details is not None and err.details["limit"] == 4 * 1024 * 1024

    def test_constants_follow_the_contract(self) -> None:
        assert bridge.TIMEOUT_SECONDS == 10.0
        assert bridge.MAX_STDOUT_BYTES == 8 * 1024 * 1024
        assert bridge.MAX_STDERR_LOG_BYTES == 4 * 1024
        assert bridge.MAX_REQUEST_BYTES == 4 * 1024 * 1024
        assert "--max-old-space-size=256" in bridge.NODE_FLAGS


class TestFailureModes:
    def test_timeout_kills_the_process(
        self, fake_cli: Callable[[str], Path], monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A04-R06: a hung converter becomes 504 A04_CONVERTER_TIMEOUT and does not block."""
        fake_cli(
            "if (m.op === 'version') return version('1.0.0+schema.1'); setInterval(() => {}, 1000);"
        )
        monkeypatch.setattr(bridge, "TIMEOUT_SECONDS", 1.0)
        started = time.monotonic()
        expect_error(
            lambda: interfaces.markdown_to_document("x"), "A04_CONVERTER_TIMEOUT", 504, True
        )
        assert time.monotonic() - started < 8

    def test_non_zero_exit_codes_are_converter_failed(
        self, fake_cli: Callable[[str], Path]
    ) -> None:
        """A04-R06: exit 1, 2 and 3 are all A04_CONVERTER_FAILED (500)."""
        for exit_code in (1, 2, 3):
            fake_cli(
                "if (m.op === 'version') return version('1.0.0+schema.1');"
                f"process.exit({exit_code});"
            )
            expect_error(
                lambda: interfaces.markdown_to_document("x"), "A04_CONVERTER_FAILED", 500, False
            )

    def test_stdout_that_is_not_json(self, fake_cli: Callable[[str], Path]) -> None:
        fake_cli(
            "if (m.op === 'version') return version('1.0.0+schema.1');"
            "process.stdout.write('<html>');"
        )
        expect_error(
            lambda: interfaces.markdown_to_document("x"), "A04_CONVERTER_FAILED", 500, False
        )

    def test_wrong_envelope(self, fake_cli: Callable[[str], Path]) -> None:
        fake_cli(
            "if (m.op === 'version') return version('1.0.0+schema.1');"
            "reply({ protocol: 7, ok: true, result: {} });"
        )
        expect_error(
            lambda: interfaces.markdown_to_document("x"), "A04_CONVERTER_FAILED", 500, False
        )

    def test_unknown_error_code_from_cli(self, fake_cli: Callable[[str], Path]) -> None:
        fake_cli(
            "if (m.op === 'version') return version('1.0.0+schema.1');"
            "reply({ protocol: 1, ok: false, error: { code: 'SECRET_INTERNAL', message: 'x' } });"
        )
        err = expect_error(
            lambda: interfaces.markdown_to_document("x"), "A04_CONVERTER_FAILED", 500, False
        )
        assert "SECRET_INTERNAL" not in err.message

    def test_stdout_over_8_mib_is_cut_off(self, fake_cli: Callable[[str], Path]) -> None:
        fake_cli(
            "if (m.op === 'version') return version('1.0.0+schema.1');"
            "const big = 'a'.repeat(1024 * 1024);"
            "for (let i = 0; i < 40; i++) process.stdout.write(big);"
        )
        started = time.monotonic()
        expect_error(
            lambda: interfaces.markdown_to_document("x"), "A04_CONVERTER_FAILED", 500, False
        )
        assert time.monotonic() - started < 8

    def test_version_mismatch_is_unavailable(self, fake_cli: Callable[[str], Path]) -> None:
        fake_cli(
            "if (m.op === 'version') return version('1.0.0+schema.1');"
            "reply({ protocol: 1, ok: true, result: { converter_version: '2.0.0+schema.1' } });"
        )
        expect_error(
            lambda: interfaces.markdown_to_document("x"), "A04_CONVERTER_UNAVAILABLE", 503, True
        )

    def test_missing_node_binary_is_unavailable(self, settings: Any) -> None:
        settings.AIBW_NODE_BIN = "node-does-not-exist-xyz"
        expect_error(
            lambda: interfaces.markdown_to_document("x"), "A04_CONVERTER_UNAVAILABLE", 503, True
        )

    def test_missing_cli_file_is_unavailable(self, settings: Any, tmp_path: Path) -> None:
        settings.AIBW_CONVERTER_CLI = str(tmp_path / "nope.mjs")
        expect_error(
            lambda: interfaces.markdown_to_document("x"), "A04_CONVERTER_UNAVAILABLE", 503, True
        )
        expect_error(interfaces.converter_version, "A04_CONVERTER_UNAVAILABLE", 503, True)

    def test_child_gets_a_minimal_environment(
        self, fake_cli: Callable[[str], Path], monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Secrets of the Django process never reach the Node child."""
        monkeypatch.setenv("DJANGO_SECRET_KEY", "super-secret")
        monkeypatch.setenv("POSTGRES_PASSWORD", "db-secret")
        fake_cli(
            "if (m.op === 'version') return version('1.0.0+schema.1');"
            "reply({ protocol: 1, ok: true, result: { target: 'HTML', profile: 'DEFAULT',"
            " source_hash: 'x', warnings: [], blocked: false, converter_version: '1.0.0+schema.1',"
            " content: JSON.stringify(Object.keys(process.env)) } });"
        )
        keys = json.loads(interfaces.markdown_to_document("x").get("content", "[]"))
        assert "DJANGO_SECRET_KEY" not in keys and "POSTGRES_PASSWORD" not in keys
        assert "PATH" in keys or "Path" in keys

    def test_stderr_is_logged_at_most_4_kib(
        self, fake_cli: Callable[[str], Path], caplog: pytest.LogCaptureFixture
    ) -> None:
        fake_cli(
            "if (m.op === 'version') return version('1.0.0+schema.1');"
            "process.stderr.write('E'.repeat(100000)); process.exit(3);"
        )
        with caplog.at_level(logging.ERROR, logger="apps.converter"):
            expect_error(
                lambda: interfaces.markdown_to_document("x"), "A04_CONVERTER_FAILED", 500, False
            )
        text = " ".join(r.getMessage() for r in caplog.records)
        assert 0 < text.count("E") <= 4096 + 10

    def test_document_content_is_not_logged(self, caplog: pytest.LogCaptureFixture) -> None:
        secret = "TOP-SECRET-BODY-TEXT"
        with caplog.at_level(logging.DEBUG, logger="apps.converter"):
            interfaces.markdown_to_document(f"# {secret}\n")
            with pytest.raises(AppError):
                interfaces.markdown_to_document(f"{secret}\n" + "x" * (1024 * 1024))
        assert secret not in " ".join(r.getMessage() for r in caplog.records)
