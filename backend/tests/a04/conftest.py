"""A04 test support: the REAL built CLI is used unless a test installs a fake one on purpose."""

from __future__ import annotations

import json
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from django.conf import settings as django_settings
from django.contrib.auth import get_user_model
from django.test import Client

from apps.converter import bridge

REPO_ROOT = Path(__file__).resolve().parents[3]
PACKAGE_DIR = REPO_ROOT / "packages" / "converter"
REAL_CLI = PACKAGE_DIR / "dist" / "cli.mjs"
PACKAGE_VERSION = json.loads((PACKAGE_DIR / "package.json").read_text(encoding="utf-8"))["version"]
EXPECTED_VERSION = f"{PACKAGE_VERSION}+schema.1"

# A fake CLI is a Node script: `body` runs with `m` (parsed request) and `reply(obj)` in scope.
_FAKE_TEMPLATE = """
let d = '';
process.stdin.on('data', (c) => (d += c));
process.stdin.on('end', () => {{
  const m = JSON.parse(d);
  const reply = (o) => process.stdout.write(JSON.stringify(o));
  const version = (v) => reply({{ protocol: 1, ok: true, result: {{ converter_version: v }} }});
  {body}
}});
"""


@pytest.fixture(autouse=True)
def _fresh_version_cache() -> Iterator[None]:
    bridge.reset_version_cache()
    yield
    bridge.reset_version_cache()


@pytest.fixture(autouse=True)
def _real_cli_is_built() -> None:
    if not REAL_CLI.is_file():
        pytest.fail(f"{REAL_CLI} is missing: run `npm ci && npm run build` in packages/converter")
    assert Path(django_settings.AIBW_CONVERTER_CLI) == REAL_CLI


@pytest.fixture
def fake_cli(tmp_path: Path, settings: Any) -> Callable[[str], Path]:
    """Install a fake CLI (JS statements) as AIBW_CONVERTER_CLI; returns its path."""
    counter = 0

    def install(body: str) -> Path:
        nonlocal counter
        counter += 1
        script = tmp_path / f"fake-cli-{counter}.mjs"
        script.write_text(_FAKE_TEMPLATE.format(body=body), encoding="utf-8")
        settings.AIBW_CONVERTER_CLI = str(script)
        bridge.reset_version_cache()
        return script

    return install


@pytest.fixture
def user(db: None) -> Any:
    return get_user_model().objects.create_user(email="a04@example.com", password="pw-for-test-1")


@pytest.fixture
def csrf_client(user: Any) -> Client:
    """Logged-in client that enforces CSRF like a browser."""
    client = Client(enforce_csrf_checks=True)
    client.force_login(user)
    return client


def csrf_token(client: Client) -> str:
    resp = client.get("/api/v1/auth/csrf")
    assert resp.status_code == 200, resp.content
    return str(json.loads(resp.content)["csrf_token"])


def post_convert(client: Client, body: Any, *, token: str | None = None, raw: bool = False) -> Any:
    headers: dict[str, Any] = {"HTTP_X_CSRFTOKEN": token} if token else {}
    data = body if raw else json.dumps(body)
    return client.post("/api/v1/convert", data=data, content_type="application/json", **headers)
