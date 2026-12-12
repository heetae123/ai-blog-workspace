"""``manage.py verify_restore``: check a restored environment against its backup manifest.

MODULE_CONTRACTS 21.6 step 6. ``restore.sh`` pipes the backup's ``manifest.json`` to
``--manifest -`` and stores the printed JSON as ``restore-test.json``. Checks: per-table row counts
equal the manifest
(tables that keep changing at runtime are only reported), every asset row has its local file with a
matching SHA-256 (all rows), the read cache of posts is consistent, ``GET /health`` is OK, and with
``--check-tokens`` (same environment restores) the stored external tokens decrypt. Exit 0 PASSED,
5 FAILED, 2 unusable manifest. No secret or content is printed.
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from django.apps import apps as django_apps
from django.conf import settings
from django.core.management.base import BaseCommand, CommandParser
from django.db import connection
from django.test import Client

TABLE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
# Tables written by background activity (jobs, logs, sessions, heartbeats, backup records): they may
# legitimately differ between the moment of the dump and the first start of the restored services.
VOLATILE_PREFIXES = (
    "jobs_",
    "adminops_",
    "django_session",
    "accounts_loginfailure",
    "accounts_oauthstate",
    "posts_idempotencyrecord",
)
MAX_LISTED = 20
MAX_MANIFEST = 4 * 1024 * 1024


def _check(name: str, status: str, detail: str, **extra: Any) -> dict[str, Any]:
    return {"name": name, "status": status, "detail": detail, **extra}


def check_row_counts(expected: dict[str, Any]) -> dict[str, Any]:
    existing = set(connection.introspection.table_names())
    mismatches: list[str] = []
    informational: list[str] = []
    compared = 0
    for table, want in sorted(expected.items()):
        if not TABLE.fullmatch(table) or not isinstance(want, int):
            mismatches.append(f"{table}: invalid manifest entry")
            continue
        if table not in existing:
            mismatches.append(f"{table}: table missing")
            continue
        with connection.cursor() as cursor:
            cursor.execute(f'SELECT count(*) FROM "{table}"')  # noqa: S608 (name validated above)
            got = int(cursor.fetchone()[0])
        if table.startswith(VOLATILE_PREFIXES):
            if got != want:
                informational.append(f"{table}: {want} -> {got}")
            continue
        compared += 1
        if got != want:
            mismatches.append(f"{table}: manifest {want}, restored {got}")
    if mismatches:
        return _check(
            "row_counts",
            "FAIL",
            f"{len(mismatches)} table(s) differ",
            tables=mismatches[:MAX_LISTED],
        )
    return _check(
        "row_counts",
        "PASS",
        f"{compared} tables equal the manifest",
        volatile_differences=informational[:MAX_LISTED],
    )


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def check_assets() -> dict[str, Any]:
    if not django_apps.is_installed("apps.assets"):
        return _check("asset_files", "SKIPPED", "assets app is not installed")
    from apps.assets import storage
    from apps.assets.models import Asset

    total = missing = mismatched = 0
    problems: list[str] = []
    for asset in Asset.objects.all().only("id", "owner_id", "sha256").iterator():
        total += 1
        path = storage.blob_path(asset.owner_id, asset.sha256)
        if not path.is_file():
            missing += 1
            if len(problems) < MAX_LISTED:
                problems.append(f"{asset.id}: file missing")
        elif _sha256(path) != asset.sha256:
            mismatched += 1
            if len(problems) < MAX_LISTED:
                problems.append(f"{asset.id}: sha256 differs")
    if missing or mismatched:
        return _check(
            "asset_files",
            "FAIL",
            f"{total} assets checked, {missing} missing, {mismatched} with a different SHA-256",
            assets=problems,
        )
    return _check("asset_files", "PASS", f"{total} assets: file present and SHA-256 equal")


def check_post_cache() -> dict[str, Any]:
    if not django_apps.is_installed("apps.posts"):
        return _check("post_read_cache", "SKIPPED", "posts app is not installed")
    from apps.posts.models import Post, PostReadCache

    cache_ids = set(PostReadCache.objects.values_list("post_id", flat=True))
    post_ids = set(Post.objects.filter(pk__in=cache_ids).values_list("id", flat=True))
    orphans = len(cache_ids - post_ids)
    uncached = Post.objects.filter(synced_revision__isnull=False).exclude(pk__in=cache_ids).count()
    if orphans:
        return _check("post_read_cache", "FAIL", f"{orphans} cache row(s) without a post")
    return _check(
        "post_read_cache",
        "PASS",
        f"{len(cache_ids)} cache rows match posts",
        synced_posts_without_cache=uncached,
    )


def check_health() -> dict[str, Any]:
    response = Client(HTTP_HOST="127.0.0.1").get("/api/v1/health")
    try:
        body = json.loads(response.content)
    except ValueError:
        return _check("health", "FAIL", "response is not JSON")
    ok = response.status_code == 200 and body.get("environment") == settings.APP_ENV
    return _check("health", "PASS" if ok else "FAIL", f"status {response.status_code}")


def check_tokens() -> dict[str, Any]:
    from apps.accounts import crypto
    from apps.accounts.models import ExternalConnection

    ok = failed = 0
    for conn in ExternalConnection.objects.all().only("access_token_enc", "refresh_token_enc"):
        for value in (conn.access_token_enc, conn.refresh_token_enc):
            if not value:
                continue
            try:
                crypto.decrypt(value)
                ok += 1
            except crypto.TokenDecryptError:
                failed += 1
    if failed:
        return _check("token_decryption", "FAIL", f"{failed} token(s) cannot be decrypted", ok=ok)
    return _check("token_decryption", "PASS", f"{ok} stored token(s) decrypt", ok=ok)


class Command(BaseCommand):
    help = "Verify a restored environment against its backup manifest; prints restore-test JSON."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("--manifest", required=True, help="manifest.json path, or - for stdin")
        parser.add_argument(
            "--check-tokens", action="store_true", help="count stored tokens that decrypt"
        )

    def handle(self, *args: Any, **options: Any) -> None:
        manifest = self._load(options["manifest"])
        row_counts = manifest.get("row_counts")
        if manifest.get("format_version") != 1 or not isinstance(row_counts, dict):
            self.stderr.write("verify_restore: manifest is not a BackupManifest v1")
            raise SystemExit(2)
        steps: list[Callable[[], dict[str, Any]]] = [
            lambda: check_row_counts(row_counts),
            check_assets,
            check_post_cache,
            check_health,
            check_tokens
            if options["check_tokens"]
            else lambda: _check(
                "token_decryption", "SKIPPED", "not requested (cross-environment restore)"
            ),
        ]
        checks = [step() for step in steps]
        failed = any(c["status"] == "FAIL" for c in checks)
        target = str(settings.APP_ENV)
        report = {
            "state": "FAILED" if failed else "PASSED",
            "tested_at": datetime.now(UTC).isoformat(),
            "target_environment": target if target in ("TEST", "STAGING") else None,
            "checks": checks,
        }
        self.stdout.write(json.dumps(report, ensure_ascii=False))
        if failed:
            raise SystemExit(5)

    def _load(self, path: str) -> dict[str, Any]:
        try:
            text = sys.stdin.read(MAX_MANIFEST) if path == "-" else Path(path).read_text("utf-8")
            body = json.loads(text)
        except (OSError, ValueError) as exc:
            self.stderr.write(f"verify_restore: cannot read the manifest: {exc}")
            raise SystemExit(2) from exc
        if not isinstance(body, dict):
            self.stderr.write("verify_restore: manifest must be a JSON object")
            raise SystemExit(2)
        return body
