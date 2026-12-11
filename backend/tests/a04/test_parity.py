"""A04-R06: the server CLI answers like the golden fixtures shared with the browser build."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from django.test import Client

from tests.a04.conftest import PACKAGE_DIR, csrf_token, post_convert
from tests.helpers import assert_matches

FIXTURES = PACKAGE_DIR / "fixtures"
NAMES = sorted(p.name for p in FIXTURES.iterdir() if p.is_dir())


def _source(name: str) -> dict[str, Any]:
    folder = FIXTURES / name
    if (folder / "input.md").exists():
        return {"source": "MARKDOWN", "markdown": (folder / "input.md").read_text(encoding="utf-8")}
    return {
        "source": "JSON",
        "document": json.loads((folder / "input.json").read_text(encoding="utf-8")),
    }


def test_fixtures_exist() -> None:
    assert len(NAMES) >= 20


@pytest.mark.django_db
@pytest.mark.parametrize("name", NAMES)
def test_http_matches_golden_fixture(csrf_client: Client, name: str) -> None:
    folder: Path = FIXTURES / name
    token = csrf_token(csrf_client)
    src = _source(name)

    as_json = assert_matches(
        post_convert(csrf_client, {**src, "target": "JSON"}, token=token), "ConversionResult.json"
    )
    assert as_json["document"] == json.loads((folder / "document.json").read_text(encoding="utf-8"))
    assert as_json["warnings"] == json.loads((folder / "warnings.json").read_text(encoding="utf-8"))

    as_md = assert_matches(
        post_convert(csrf_client, {**src, "target": "MARKDOWN"}, token=token),
        "ConversionResult.json",
    )
    assert as_md["content"] == (folder / "output.md").read_text(encoding="utf-8")
    assert as_md["warnings"] == json.loads(
        (folder / "warnings.md.json").read_text(encoding="utf-8")
    )

    as_html = assert_matches(
        post_convert(csrf_client, {**src, "target": "HTML"}, token=token), "ConversionResult.json"
    )
    assert as_html["content"] + "\n" == (folder / "output.html").read_text(encoding="utf-8")
