"""A12-R04/R05: check_runtime and verify_restore against a real PostgreSQL database."""

from __future__ import annotations

import hashlib
import io
import json
import uuid
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from django.core.management import call_command
from django.db import connection
from django.utils import timezone

from apps.accounts import crypto
from apps.accounts.models import ExternalConnection, User
from apps.adminops import health
from apps.assets import storage
from apps.assets.models import Asset
from apps.jobs.models import ProcessHeartbeat

pytestmark = pytest.mark.django_db


def run(name: str, *args: str, stdin: str | None = None) -> tuple[int, dict[str, Any] | None]:
    out, err = io.StringIO(), io.StringIO()
    code = 0
    old_stdin = None
    if stdin is not None:
        import sys

        old_stdin, sys.stdin = sys.stdin, io.StringIO(stdin)
    try:
        call_command(name, *args, stdout=out, stderr=err)
    except SystemExit as exc:
        code = int(exc.code or 0)
    finally:
        if old_stdin is not None:
            import sys

            sys.stdin = old_stdin
    text = out.getvalue().strip()
    return code, (json.loads(text) if text.startswith("{") else None)


# --- check_runtime ---


def beat_all(age_seconds: int = 0, skip: str | None = None) -> None:
    for name in health.PROCESS_NAMES:
        if name == skip:
            continue
        ProcessHeartbeat.objects.update_or_create(
            process=name,
            instance=f"{name}-1",
            defaults={"last_beat_at": timezone.now() - timedelta(seconds=age_seconds)},
        )


def test_check_runtime_ok_when_all_expected_processes_beat() -> None:
    beat_all()
    code, report = run("check_runtime")
    assert code == 0 and report is not None
    assert report["ok"] is True and report["db"] == "OK" and report["missing_or_stale"] == []


def test_check_runtime_fails_without_heartbeats() -> None:
    code, report = run("check_runtime")
    assert code == 1 and report is not None
    assert report["missing_or_stale"] == list(health.expected_processes())


def test_check_runtime_names_the_missing_asset_scheduler() -> None:
    beat_all(skip="asset_scheduler")
    code, report = run("check_runtime")
    assert code == 1 and report is not None
    assert report["missing_or_stale"] == ["asset_scheduler"]


def test_check_runtime_stale_heartbeat_is_not_alive() -> None:
    beat_all(age_seconds=health.STALE_SECONDS + 30)
    code, report = run("check_runtime")
    assert code == 1 and report is not None
    assert set(report["missing_or_stale"]) == set(health.expected_processes())


def test_check_runtime_fails_when_database_probe_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    beat_all()
    monkeypatch.setattr(health, "probe_db", lambda: ("FAILED", None))
    code, report = run("check_runtime")
    assert code == 1 and report is not None and report["db"] == "FAILED"


def test_check_runtime_wait_retries_then_gives_up(monkeypatch: pytest.MonkeyPatch) -> None:
    from apps.adminops.management.commands import check_runtime

    sleeps: list[int] = []
    monkeypatch.setattr(check_runtime.time, "sleep", lambda s: sleeps.append(s))
    clock = iter(range(0, 1000, 2))
    monkeypatch.setattr(check_runtime.time, "monotonic", lambda: float(next(clock)))
    code, _ = run("check_runtime", "--wait", "6")
    assert code == 1 and len(sleeps) >= 1


# --- verify_restore ---


@pytest.fixture
def data_dir(tmp_path: Path, settings: Any) -> Path:
    settings.AIBW_DATA_DIR = str(tmp_path)
    return tmp_path


def current_counts() -> dict[str, int]:
    counts: dict[str, int] = {}
    with connection.cursor() as cursor:
        for table in connection.introspection.table_names():
            cursor.execute(f'SELECT count(*) FROM "{table}"')
            counts[table] = cursor.fetchone()[0]
    return counts


def manifest(counts: dict[str, int] | None = None) -> str:
    return json.dumps({"format_version": 1, "row_counts": counts or current_counts()})


def make_asset(owner: User, content: bytes, *, write: bool = True) -> Asset:
    sha = hashlib.sha256(content).hexdigest()
    asset = Asset.objects.create(
        owner=owner,
        title="a",
        file_name="a.bin",
        kind="FILE",
        mime="x/y",
        size=len(content),
        sha256=sha,
    )
    if write:
        path = storage.blob_path(owner.id, sha)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
    return asset


def by_name(report: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {c["name"]: c for c in report["checks"]}


def test_verify_restore_passes_on_a_consistent_database(data_dir: Path) -> None:
    owner = User.objects.create_user(email="o@example.com", password="x" * 12)
    make_asset(owner, b"hello")
    code, report = run("verify_restore", "--manifest", "-", stdin=manifest())
    assert code == 0 and report is not None
    assert report["state"] == "PASSED" and report["target_environment"] == "TEST"
    checks = by_name(report)
    assert checks["row_counts"]["status"] == "PASS"
    assert (
        checks["asset_files"]["status"] == "PASS" and "1 assets" in checks["asset_files"]["detail"]
    )
    assert checks["health"]["status"] == "PASS"
    assert checks["token_decryption"]["status"] == "SKIPPED"


def test_verify_restore_detects_row_count_difference() -> None:
    counts = current_counts()
    counts["accounts_user"] += 3
    code, report = run("verify_restore", "--manifest", "-", stdin=manifest(counts))
    assert code == 5 and report is not None and report["state"] == "FAILED"
    check = by_name(report)["row_counts"]
    assert check["status"] == "FAIL" and any("accounts_user" in t for t in check["tables"])


def test_verify_restore_reports_but_tolerates_volatile_tables() -> None:
    counts = current_counts()
    counts["jobs_job"] = counts.get("jobs_job", 0) + 5
    code, report = run("verify_restore", "--manifest", "-", stdin=manifest(counts))
    assert code == 0 and report is not None
    check = by_name(report)["row_counts"]
    assert check["status"] == "PASS" and check["volatile_differences"]


def test_verify_restore_detects_missing_table() -> None:
    counts = current_counts()
    counts["table_that_does_not_exist"] = 1
    code, report = run("verify_restore", "--manifest", "-", stdin=manifest(counts))
    assert code == 5 and report is not None
    assert "table missing" in json.dumps(by_name(report)["row_counts"])


def test_verify_restore_detects_missing_and_corrupt_asset_files(data_dir: Path) -> None:
    owner = User.objects.create_user(email="o@example.com", password="x" * 12)
    good = make_asset(owner, b"good")
    corrupt = make_asset(owner, b"corrupt")
    missing = make_asset(owner, b"missing", write=False)
    storage.blob_path(owner.id, corrupt.sha256).write_bytes(b"tampered")
    code, report = run("verify_restore", "--manifest", "-", stdin=manifest())
    assert code == 5 and report is not None
    check = by_name(report)["asset_files"]
    assert check["status"] == "FAIL" and "3 assets checked, 1 missing, 1 with" in check["detail"]
    listed = " ".join(check["assets"])
    assert str(missing.id) in listed and str(corrupt.id) in listed and str(good.id) not in listed


def test_verify_restore_checks_stored_tokens_only_when_asked() -> None:
    user = User.objects.create_user(email="t@example.com", password="x" * 12)
    ExternalConnection.objects.create(
        user=user,
        provider="GITHUB",
        subject="s",
        access_token_enc=crypto.encrypt("secret-token"),
        refresh_token_enc="",
        connected_at=timezone.now(),
    )
    code, report = run("verify_restore", "--manifest", "-", "--check-tokens", stdin=manifest())
    assert code == 0 and report is not None
    token = by_name(report)["token_decryption"]
    assert token["status"] == "PASS" and token["ok"] == 1
    assert "secret-token" not in json.dumps(report)


def test_verify_restore_fails_when_a_token_cannot_be_decrypted() -> None:
    user = User.objects.create_user(email="t@example.com", password="x" * 12)
    ExternalConnection.objects.create(
        user=user,
        provider="GITHUB",
        subject="s",
        access_token_enc="not-a-fernet-token",
        refresh_token_enc="",
        connected_at=timezone.now(),
    )
    code, report = run("verify_restore", "--manifest", "-", "--check-tokens", stdin=manifest())
    assert code == 5 and report is not None
    assert by_name(report)["token_decryption"]["status"] == "FAIL"


def test_verify_restore_post_cache_orphans_are_impossible_but_counted() -> None:
    code, report = run("verify_restore", "--manifest", "-", stdin=manifest())
    assert code == 0 and report is not None
    assert by_name(report)["post_read_cache"]["status"] == "PASS"


@pytest.mark.parametrize("text", ["", "not json", "[]", json.dumps({"format_version": 2})])
def test_verify_restore_refuses_unusable_manifest(text: str) -> None:
    code, report = run("verify_restore", "--manifest", "-", stdin=text)
    assert code == 2 and report is None


def test_verify_restore_reads_a_manifest_file(tmp_path: Path) -> None:
    path = tmp_path / f"{uuid.uuid4()}.json"
    path.write_text(manifest(), encoding="utf-8")
    code, report = run("verify_restore", "--manifest", str(path))
    assert code == 0 and report is not None and report["state"] == "PASSED"
