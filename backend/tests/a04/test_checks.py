"""Django system check for the converter files (warning only)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from apps.converter.apps import check_converter_files


def test_no_warnings_when_node_and_cli_exist() -> None:
    assert check_converter_files(None) == []


def test_warns_when_node_or_cli_are_missing(settings: Any, tmp_path: Path) -> None:
    settings.AIBW_NODE_BIN = "node-does-not-exist-xyz"
    settings.AIBW_CONVERTER_CLI = str(tmp_path / "missing.mjs")
    assert [m.id for m in check_converter_files(None)] == ["converter.W001", "converter.W002"]
