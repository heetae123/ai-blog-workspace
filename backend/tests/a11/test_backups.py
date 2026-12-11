"""A11-R04 (backups): record_backup from manifest files, listing, stale detection, notices."""

from __future__ import annotations

import copy
import io
import json
import secrets
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from django.core.management import call_command
from django.test import Client

from apps.adminops import backups, maintenance
from apps.adminops.models import BackupRecord, EventLog, Notification
from tests.helpers import assert_error_body, assert_matches, validator

pytestmark = pytest.mark.django_db(transaction=True)
URL = "/api/v1/admin/backups"


def make_manifest(
    *,
    started: datetime,
    state: str = "SUCCESS",
    environment: str = "TEST",
    label: str = "external-disk-1",
) -> dict[str, Any]:
    stamp = started.strftime("%Y%m%dT%H%M%SZ")
    failed = state == "FAILED"
    return {
        "format_version": 1,
        "backup_id": f"{stamp}-{environment.lower()}-{secrets.token_hex(4)}",
        "environment": environment,
        "state": state,
        "started_at": started.isoformat(),
        "finished_at": (started + timedelta(minutes=2)).isoformat(),
        "app_version": "0.1.0-dev",
        "git_commit": "abcdef1234567",
        "images": {"backend": "sha256:" + "a" * 64, "frontend": None},
        "database": None
        if failed
        else {
            "file": "db.dump",
            "size_bytes": 4096,
            "sha256": "b" * 64,
            "format": "pg_dump-custom",
            "pg_version": "16.4",
        },
        "data": None
        if failed
        else {"file": "data.tar", "size_bytes": 2048, "sha256": "c" * 64, "file_count": 7},
        "encryption": {"method": "NONE", "recipient_fingerprint": None},
        "location_label": label,
        "row_counts": {"accounts_user": 3},
        "migrations": {"jobs": "0002_periodicrun_processheartbeat"},
        "error": {"step": "pg_dump", "code": "PG_DUMP_FAILED", "message": "pg_dump failed"}
        if failed
        else None,
    }


def write(tmp_path: Path, manifest: dict[str, Any]) -> Path:
    path = tmp_path / f"{manifest['backup_id']}.json"
    path.write_text(json.dumps(manifest), encoding="utf-8")
    return path


def record(tmp_path: Path, manifest: dict[str, Any]) -> str:
    out = io.StringIO()
    call_command("record_backup", file=str(write(tmp_path, manifest)), stdout=out)
    return out.getvalue().strip()


def ago(**delta: float) -> datetime:
    return (datetime.now(UTC) - timedelta(**delta)).replace(microsecond=0)


def test_a11_r04_sample_manifest_is_a_valid_backup_manifest() -> None:
    validator("BackupManifest.json").validate(make_manifest(started=ago(hours=1)))
    validator("BackupManifest.json").validate(make_manifest(started=ago(hours=1), state="FAILED"))


def test_a11_r04_empty_state_is_unknown(admin_api: Client) -> None:
    body = assert_matches(admin_api.get(URL), "BackupPage.json")
    assert body["items"] == []
    assert body["summary"] == {
        "state": "UNKNOWN",
        "last_success_at": None,
        "last_attempt_at": None,
        "last_restore_test_at": None,
        "stale": None,
        "stale_after_hours": 36,
    }
    assert EventLog.objects.get(action="admin.backups.read").kind == "AUDIT"


def test_a11_r04_record_list_and_resend_is_unchanged(admin_api: Client, tmp_path: Path) -> None:
    manifest = make_manifest(started=ago(hours=3))
    assert record(tmp_path, manifest) == "recorded"
    assert record(tmp_path, manifest) == "unchanged"
    assert BackupRecord.objects.count() == 1
    body = assert_matches(admin_api.get(URL), "BackupPage.json")
    item = body["items"][0]
    assert item["id"] == manifest["backup_id"]
    assert item["state"] == "SUCCESS" and item["encrypted"] is False
    assert (item["db_dump_bytes"], item["data_archive_bytes"], item["data_file_count"]) == (
        4096,
        2048,
        7,
    )
    assert item["restore_test"] == {
        "state": "NOT_TESTED",
        "tested_at": None,
        "target_environment": None,
    }
    assert body["summary"]["state"] == "SUCCESS"
    assert body["summary"]["stale"] is False
    assert "/" not in item["location_label"] and "\\" not in json.dumps(body)


def test_a11_r04_stale_detection_uses_the_configured_hours(
    admin_api: Client, tmp_path: Path, settings: Any
) -> None:
    record(tmp_path, make_manifest(started=ago(hours=40)))
    summary = assert_matches(admin_api.get(URL), "BackupPage.json")["summary"]
    assert summary["stale"] is True and summary["state"] == "SUCCESS"
    settings.AIBW_BACKUP_STALE_HOURS = 48
    summary = assert_matches(admin_api.get(URL), "BackupPage.json")["summary"]
    assert summary["stale"] is False and summary["stale_after_hours"] == 48


def test_a11_r04_failed_newest_run_keeps_last_success(admin_api: Client, tmp_path: Path) -> None:
    ok = make_manifest(started=ago(hours=30))
    record(tmp_path, ok)
    record(tmp_path, make_manifest(started=ago(hours=2), state="FAILED"))
    body = assert_matches(admin_api.get(URL), "BackupPage.json")
    assert [i["state"] for i in body["items"]] == ["FAILED", "SUCCESS"]
    assert body["items"][0]["error_code"] == "PG_DUMP_FAILED"
    assert body["summary"]["state"] == "FAILED"
    assert body["summary"]["last_success_at"] is not None
    assert body["summary"]["stale"] is False  # the success is 30 h old (< 36 h)


def test_a11_r04_only_failures_are_stale(admin_api: Client, tmp_path: Path) -> None:
    record(tmp_path, make_manifest(started=ago(hours=1), state="FAILED"))
    summary = assert_matches(admin_api.get(URL), "BackupPage.json")["summary"]
    assert (summary["state"], summary["last_success_at"], summary["stale"]) == (
        "FAILED",
        None,
        True,
    )


def test_a11_r04_paging(admin_api: Client, tmp_path: Path) -> None:
    for hours in (1, 5, 9):
        record(tmp_path, make_manifest(started=ago(hours=hours)))
    first = assert_matches(admin_api.get(f"{URL}?limit=2"), "BackupPage.json")
    assert len(first["items"]) == 2 and first["next_cursor"]
    second = assert_matches(
        admin_api.get(f"{URL}?limit=2&cursor={first['next_cursor']}"), "BackupPage.json"
    )
    assert len(second["items"]) == 1 and second["next_cursor"] is None
    started = [i["started_at"] for i in first["items"] + second["items"]]
    assert started == sorted(started, reverse=True)
    assert_error_body(admin_api.get(f"{URL}?limit=101"), "VALIDATION_FAILED", 422)
    assert_error_body(admin_api.get(f"{URL}?cursor=zzz"), "VALIDATION_FAILED", 422)


def test_a11_r04_manifest_via_stdin(monkeypatch: pytest.MonkeyPatch) -> None:
    manifest = make_manifest(started=ago(hours=1))
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps(manifest)))
    out = io.StringIO()
    call_command("record_backup", stdout=out)
    assert out.getvalue().strip() == "recorded"
    assert BackupRecord.objects.filter(id=manifest["backup_id"]).exists()


def _mutations() -> list[tuple[str, dict[str, Any]]]:
    base = make_manifest(started=ago(hours=1))
    cases: list[tuple[str, dict[str, Any]]] = []

    def mutate(name: str, fn: Any) -> None:
        body = copy.deepcopy(base)
        fn(body)
        cases.append((name, body))

    mutate("bad id", lambda m: m.update(backup_id="nope"))
    mutate("format_version", lambda m: m.update(format_version=2))
    mutate("extra key", lambda m: m.update(secret_path="/etc"))
    mutate("missing key", lambda m: m.pop("images"))
    mutate("bad state", lambda m: m.update(state="OK"))
    mutate("bad time", lambda m: m.update(started_at="yesterday"))
    mutate("path label", lambda m: m.update(location_label="/mnt/backups"))
    mutate("bad sha", lambda m: m["database"].update(sha256="xyz"))
    mutate("neg size", lambda m: m["data"].update(size_bytes=-1))
    mutate("bad commit", lambda m: m.update(git_commit="ZZZ"))
    mutate("bad enc", lambda m: m["encryption"].update(method="RSA"))
    return cases


@pytest.mark.parametrize(
    ("name", "manifest"), _mutations(), ids=lambda v: v if isinstance(v, str) else ""
)
def test_a11_r04_invalid_manifest_exits_2_and_stores_nothing(
    name: str, manifest: dict[str, Any], tmp_path: Path
) -> None:
    assert list(validator("BackupManifest.json").iter_errors(manifest)), "schema must reject it"
    err = io.StringIO()
    with pytest.raises(SystemExit) as exit_info:
        call_command("record_backup", file=str(write(tmp_path, manifest)), stderr=err)
    assert exit_info.value.code == 2
    assert "invalid" in err.getvalue()
    assert BackupRecord.objects.count() == 0


def test_a11_r04_other_environment_and_garbage_are_refused(tmp_path: Path) -> None:
    prod = make_manifest(started=ago(hours=1), environment="PROD")
    validator("BackupManifest.json").validate(prod)
    with pytest.raises(SystemExit) as exit_info:
        call_command("record_backup", file=str(write(tmp_path, prod)), stderr=io.StringIO())
    assert exit_info.value.code == 2
    junk = tmp_path / "junk.json"
    junk.write_text("{not json")
    with pytest.raises(SystemExit):
        call_command("record_backup", file=str(junk), stderr=io.StringIO())
    huge = tmp_path / "huge.json"
    huge.write_text(" " * (65 * 1024) + "{}")
    with pytest.raises(SystemExit):
        call_command("record_backup", file=str(huge), stderr=io.StringIO())
    assert BackupRecord.objects.count() == 0


def test_a11_r04_restore_test_result_is_recorded(admin_api: Client, tmp_path: Path) -> None:
    manifest = make_manifest(started=ago(hours=5))
    record(tmp_path, manifest)
    result = tmp_path / "restore-test.json"
    tested = ago(hours=1)
    result.write_text(
        json.dumps(
            {
                "state": "PASSED",
                "tested_at": tested.isoformat(),
                "target_environment": "STAGING",
                "checks": [],
            }
        )
    )
    out = io.StringIO()
    call_command(
        "record_backup",
        file=str(result),
        restore_test=True,
        backup_id=manifest["backup_id"],
        stdout=out,
    )
    body = assert_matches(admin_api.get(URL), "BackupPage.json")
    assert body["items"][0]["restore_test"]["state"] == "PASSED"
    assert body["items"][0]["restore_test"]["target_environment"] == "STAGING"
    assert body["summary"]["last_restore_test_at"] is not None
    with pytest.raises(SystemExit):  # unknown backup
        call_command(
            "record_backup",
            file=str(result),
            restore_test=True,
            backup_id="20200101T000000Z-test-00000000",
            stderr=io.StringIO(),
        )


def test_a11_r04_failed_backup_notifies_admins_once(tmp_path: Path, admin: Any, user: Any) -> None:
    manifest = make_manifest(started=ago(hours=1), state="FAILED")
    record(tmp_path, manifest)
    record(tmp_path, manifest)
    note = Notification.objects.get(owner=admin)
    assert (note.kind, note.severity, note.title) == ("BACKUP", "ERROR", "백업 실패")
    assert note.target == "/admin/backups" and "pg_dump" in note.message
    assert not Notification.objects.filter(owner=user).exists()
    assert EventLog.objects.filter(action="backup.recorded", kind="AUDIT").count() == 1


def test_a11_r04_stale_backup_notice_once_per_day(
    tmp_path: Path, admin: Any, admin2: Any, user: Any, fake_clock: Any
) -> None:
    assert maintenance.check_backup_stale() == 0  # nothing recorded: UNKNOWN, no notice
    record(tmp_path, make_manifest(started=ago(hours=1)))
    assert maintenance.check_backup_stale() == 0  # fresh
    fake_clock.advance(days=2)
    assert maintenance.check_backup_stale() == 2  # both admins
    assert maintenance.check_backup_stale() == 0  # same UTC day: deduplicated
    titles = set(Notification.objects.values_list("title", flat=True))
    assert titles == {"최근 백업 없음"}
    assert not Notification.objects.filter(owner=user).exists()
    fake_clock.advance(days=1)
    assert maintenance.check_backup_stale() == 2  # next day: again


def test_a11_r04_validate_manifest_helpers() -> None:
    with pytest.raises(backups.ManifestError):
        backups.validate_manifest([])
    assert backups.stale_after_hours() == 36
