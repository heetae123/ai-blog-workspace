"""Backup records: manifest validation and upsert, listing, freshness (MODULE_CONTRACTS 20.4)."""

from __future__ import annotations

import base64
import binascii
import json
import re
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from django.conf import settings
from django.db import transaction
from django.db.models import Q
from django.utils.dateparse import parse_datetime

from apps.adminops import clock
from apps.adminops.models import BackupRecord
from shared.errors import AppError, ErrorCode

MANIFEST_MAX_BYTES = 64 * 1024
DEFAULT_LIMIT = 20
MAX_LIMIT = 100
DEFAULT_STALE_HOURS = 36

_ID = re.compile(r"^[0-9]{8}T[0-9]{6}Z-(test|staging|prod)-[a-f0-9]{8}$")
_SHA = re.compile(r"^[a-f0-9]{64}$")
_COMMIT = re.compile(r"^[a-f0-9]{7,40}$")
_IMAGE = re.compile(r"^sha256:[a-f0-9]{64}$")
_FILE = re.compile(r"^[A-Za-z0-9._-]+$")
_LABEL = re.compile(r"^[A-Za-z0-9._ -]{1,64}$")
_ERR_CODE = re.compile(r"^[A-Z][A-Z0-9_]*$")
_ENVS = ("TEST", "STAGING", "PROD")
_RESTORE_STATES = ("NOT_TESTED", "PASSED", "FAILED")


class ManifestError(ValueError):
    """The manifest does not match the BackupManifest schema or this environment."""


def stale_after_hours() -> int:
    try:
        return max(1, int(getattr(settings, "AIBW_BACKUP_STALE_HOURS", DEFAULT_STALE_HOURS)))
    except (TypeError, ValueError):
        return DEFAULT_STALE_HOURS


# --- manifest validation (hand written: jsonschema is not a runtime dependency) -------------


def _need(cond: bool, message: str) -> None:
    if not cond:
        raise ManifestError(message)


def _obj(body: Any, name: str, keys: set[str]) -> dict[str, Any]:
    _need(isinstance(body, dict), f"{name}: object expected")
    _need(set(body) == keys, f"{name}: keys must be exactly {sorted(keys)}")
    return body


def _time(value: Any, name: str, *, nullable: bool = False) -> datetime | None:
    if value is None and nullable:
        return None
    _need(isinstance(value, str), f"{name}: date-time string expected")
    parsed = parse_datetime(value)
    _need(parsed is not None and parsed.tzinfo is not None, f"{name}: RFC 3339 date-time")
    assert parsed is not None
    return parsed


def _int(value: Any, name: str, *, nullable: bool = False) -> int | None:
    if value is None and nullable:
        return None
    _need(isinstance(value, int) and not isinstance(value, bool) and value >= 0, f"{name}: int>=0")
    return int(value)


def _file_info(body: Any, name: str, count_key: str | None) -> dict[str, Any] | None:
    if body is None:
        return None
    keys = {"file", "size_bytes", "sha256"} | (
        {count_key} if count_key else {"format", "pg_version"}
    )
    info = _obj(body, name, keys)
    _need(isinstance(info["file"], str) and bool(_FILE.fullmatch(info["file"])), f"{name}.file")
    _int(info["size_bytes"], f"{name}.size_bytes")
    _need(
        isinstance(info["sha256"], str) and bool(_SHA.fullmatch(info["sha256"])), f"{name}.sha256"
    )
    if count_key:
        _int(info[count_key], f"{name}.{count_key}")
    else:
        _need(info["format"] == "pg_dump-custom", f"{name}.format")
        _need(isinstance(info["pg_version"], str), f"{name}.pg_version")
    return info


def _restore_test(body: Any, name: str) -> dict[str, Any]:
    test = _obj(body, name, {"state", "tested_at", "target_environment"})
    _need(test["state"] in _RESTORE_STATES, f"{name}.state")
    _time(test["tested_at"], f"{name}.tested_at", nullable=True)
    _need(test["target_environment"] in (None, "TEST", "STAGING"), f"{name}.target_environment")
    return test


def validate_manifest(manifest: Any) -> dict[str, Any]:
    """Check a BackupManifest and this environment. Raises ``ManifestError`` with the reason."""
    _need(isinstance(manifest, dict), "manifest: object expected")
    required = {
        "format_version", "backup_id", "environment", "state", "started_at", "finished_at",
        "app_version", "git_commit", "images", "database", "data", "encryption",
        "location_label", "row_counts", "migrations", "error",
    }  # fmt: skip
    keys = set(manifest)
    _need(required <= keys <= required | {"restore_test"}, "manifest: unexpected or missing keys")
    _need(manifest["format_version"] == 1, "format_version must be 1")
    _need(
        isinstance(manifest["backup_id"], str) and bool(_ID.fullmatch(manifest["backup_id"])),
        "backup_id: invalid format",
    )
    _need(manifest["environment"] in _ENVS, "environment: TEST, STAGING or PROD")
    _need(
        manifest["backup_id"].split("-")[1] == str(manifest["environment"]).lower(),
        "backup_id does not match environment",
    )
    _need(manifest["state"] in ("SUCCESS", "FAILED"), "state: SUCCESS or FAILED")
    _time(manifest["started_at"], "started_at")
    _time(manifest["finished_at"], "finished_at", nullable=True)
    _need(isinstance(manifest["app_version"], str), "app_version: string")
    commit = manifest["git_commit"]
    _need(
        commit is None or (isinstance(commit, str) and bool(_COMMIT.fullmatch(commit))),
        "git_commit",
    )
    images = _obj(manifest["images"], "images", {"backend", "frontend"})
    for key, value in images.items():
        _need(
            value is None or (isinstance(value, str) and bool(_IMAGE.fullmatch(value))),
            f"images.{key}",
        )
    _file_info(manifest["database"], "database", None)
    _file_info(manifest["data"], "data", "file_count")
    encryption = _obj(manifest["encryption"], "encryption", {"method", "recipient_fingerprint"})
    _need(encryption["method"] in ("NONE", "AGE"), "encryption.method")
    _need(
        encryption["recipient_fingerprint"] is None
        or isinstance(encryption["recipient_fingerprint"], str),
        "encryption.recipient_fingerprint",
    )
    label = manifest["location_label"]
    _need(isinstance(label, str) and bool(_LABEL.fullmatch(label)), "location_label")
    counts = manifest["row_counts"]
    _need(isinstance(counts, dict), "row_counts: object")
    for table, n in counts.items():
        _int(n, f"row_counts.{table}")
    migrations = manifest["migrations"]
    _need(
        isinstance(migrations, dict) and all(isinstance(v, str) for v in migrations.values()),
        "migrations: object of strings",
    )
    error = manifest["error"]
    if error is not None:
        err = _obj(error, "error", {"step", "code", "message"})
        _need(isinstance(err["step"], str), "error.step")
        _need(isinstance(err["code"], str) and bool(_ERR_CODE.fullmatch(err["code"])), "error.code")
        _need(isinstance(err["message"], str) and len(err["message"]) <= 500, "error.message")
    if "restore_test" in manifest:
        _restore_test(manifest["restore_test"], "restore_test")
    _need(manifest["state"] == "FAILED" or error is None, "a SUCCESS backup cannot carry an error")
    _need(
        manifest["environment"] == str(settings.APP_ENV),
        f"environment {manifest['environment']} differs from APP_ENV {settings.APP_ENV}",
    )
    return manifest


def parse_manifest_text(text: str) -> dict[str, Any]:
    if len(text.encode("utf-8")) > MANIFEST_MAX_BYTES:
        raise ManifestError("manifest is larger than 64 KiB")
    try:
        body = json.loads(text)
    except ValueError as exc:
        raise ManifestError(f"manifest is not valid JSON: {exc}") from exc
    return validate_manifest(body)


def _fields_from(manifest: dict[str, Any]) -> dict[str, Any]:
    database = manifest["database"] or {}
    data = manifest["data"] or {}
    error = manifest["error"] or {}
    restore = manifest.get("restore_test") or {}
    fields: dict[str, Any] = {
        "environment": manifest["environment"],
        "state": manifest["state"],
        "started_at": parse_datetime(manifest["started_at"]),
        "finished_at": parse_datetime(manifest["finished_at"]) if manifest["finished_at"] else None,
        "app_version": manifest["app_version"],
        "git_commit": manifest["git_commit"],
        "db_dump_bytes": database.get("size_bytes"),
        "data_archive_bytes": data.get("size_bytes"),
        "data_file_count": data.get("file_count"),
        "encrypted": manifest["encryption"]["method"] != "NONE",
        "location_label": manifest["location_label"],
        "error_code": error.get("code"),
        "manifest": manifest,
    }
    if restore:
        fields["restore_state"] = restore["state"]
        fields["restore_tested_at"] = (
            parse_datetime(restore["tested_at"]) if restore["tested_at"] else None
        )
        fields["restore_target_environment"] = restore["target_environment"]
    return fields


def record_manifest(manifest: dict[str, Any], *, actor_id: uuid.UUID | None = None) -> bool:
    """Upsert by ``backup_id``. True when something was created or changed (re-sending the same
    manifest changes nothing). A FAILED record notifies the admins."""
    from apps.adminops import notifications, records

    manifest = validate_manifest(manifest)
    fields = _fields_from(manifest)
    backup_id = manifest["backup_id"]
    with transaction.atomic():
        row = BackupRecord.objects.select_for_update().filter(id=backup_id).first()
        if row is None:
            BackupRecord.objects.create(id=backup_id, recorded_at=clock.now(), **fields)
            changed = True
        else:
            changed = any(getattr(row, k) != v for k, v in fields.items())
            if changed:
                for key, value in fields.items():
                    setattr(row, key, value)
                row.save()
        if changed:
            records.audit(
                "backup.recorded",
                actor_id=actor_id,
                message=f"백업 기록: {manifest['state']}",
                details={"backup_id": backup_id, "state": manifest["state"]},
            )
            if manifest["state"] == "FAILED":
                step = (manifest["error"] or {}).get("step", "알 수 없음")
                notifications.create_for_admins(
                    kind="BACKUP",
                    severity="ERROR",
                    title="백업 실패",
                    body=f"실패한 단계: {step}",
                    target="/admin/backups",
                    dedupe_key=f"backup-failed:{backup_id}",
                )
    return changed


def record_restore_test(backup_id: str, body: dict[str, Any]) -> bool:
    """Update ``restore_test`` of a recorded backup from a ``restore-test.json`` body."""
    test = _restore_test(
        {k: body.get(k) for k in ("state", "tested_at", "target_environment")}, "restore_test"
    )
    row = BackupRecord.objects.filter(id=backup_id).first()
    if row is None:
        raise ManifestError(f"backup {backup_id} is not recorded")
    tested_at = parse_datetime(test["tested_at"]) if test["tested_at"] else None
    changed = (row.restore_state, row.restore_tested_at, row.restore_target_environment) != (
        test["state"],
        tested_at,
        test["target_environment"],
    )
    if changed:
        row.restore_state = test["state"]
        row.restore_tested_at = tested_at
        row.restore_target_environment = test["target_environment"]
        row.save(update_fields=["restore_state", "restore_tested_at", "restore_target_environment"])
    return changed


# --- reading ---------------------------------------------------------------------------------


def _iso(value: datetime | None) -> str | None:
    return value.astimezone(UTC).isoformat() if value else None


def to_dict(row: BackupRecord) -> dict[str, Any]:
    return {
        "id": row.id,
        "environment": row.environment,
        "state": row.state,
        "started_at": _iso(row.started_at),
        "finished_at": _iso(row.finished_at),
        "app_version": row.app_version,
        "git_commit": row.git_commit,
        "db_dump_bytes": row.db_dump_bytes,
        "data_archive_bytes": row.data_archive_bytes,
        "data_file_count": row.data_file_count,
        "encrypted": row.encrypted,
        "location_label": row.location_label,
        "error_code": row.error_code,
        "restore_test": {
            "state": row.restore_state,
            "tested_at": _iso(row.restore_tested_at),
            "target_environment": row.restore_target_environment,
        },
        "recorded_at": _iso(row.recorded_at),
    }


def summary() -> dict[str, Any]:
    hours = stale_after_hours()
    latest = BackupRecord.objects.order_by("-started_at", "-id").first()
    last_success = (
        BackupRecord.objects.filter(state="SUCCESS").order_by("-started_at", "-id").first()
    )
    last_restore = (
        BackupRecord.objects.filter(restore_tested_at__isnull=False)
        .order_by("-restore_tested_at")
        .first()
    )
    success_at = (last_success.finished_at or last_success.started_at) if last_success else None
    stale: bool | None = None
    if latest is not None:
        stale = success_at is None or clock.now() - success_at > timedelta(hours=hours)
    return {
        "state": latest.state if latest else "UNKNOWN",
        "last_success_at": _iso(success_at),
        "last_attempt_at": _iso(latest.started_at) if latest else None,
        "last_restore_test_at": _iso(last_restore.restore_tested_at) if last_restore else None,
        "stale": stale,
        "stale_after_hours": hours,
    }


def _bad(field: str, text: str) -> AppError:
    return AppError.from_code(ErrorCode.VALIDATION_FAILED, details={"fields": {field: [text]}})


def list_page(*, cursor: str | None, limit: int) -> dict[str, Any]:
    qs = BackupRecord.objects.all()
    if cursor:
        try:
            padded = cursor + "=" * (-len(cursor) % 4)
            stamp, ident = json.loads(base64.urlsafe_b64decode(padded))
            started = datetime.fromisoformat(stamp)
        except (ValueError, TypeError, binascii.Error):
            raise _bad("cursor", "올바르지 않은 cursor입니다.") from None
        qs = qs.filter(Q(started_at__lt=started) | Q(started_at=started, id__lt=str(ident)))
    rows = list(qs.order_by("-started_at", "-id")[: limit + 1])
    page = rows[:limit]
    next_cursor = None
    if len(rows) > limit and page:
        raw = json.dumps([page[-1].started_at.isoformat(), page[-1].id]).encode()
        next_cursor = base64.urlsafe_b64encode(raw).decode().rstrip("=")
    return {"items": [to_dict(r) for r in page], "next_cursor": next_cursor, "summary": summary()}
