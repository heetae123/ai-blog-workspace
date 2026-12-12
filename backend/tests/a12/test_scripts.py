"""A12-R01/R04/R05: scripts/ops logic against fake paths and fake `docker`/`curl` shims.

Nothing here touches a real Docker engine or a real PROD resource. What these tests cannot prove
(real two-account isolation, a PROD run on a terminal, other devices on the LAN) is listed in
docs/ops/RUNBOOK.md as UNVERIFIED.
"""

from __future__ import annotations

import io
import json
import tarfile
from pathlib import Path

import pytest

from apps.adminops import backups
from tests.a12.support import (
    Shims,
    make_staging_env,
    make_test_env,
    needs_bash,
    posix,
    run_script,
)
from tests.helpers import validator

pytestmark = needs_bash

MUTATING = (" up", " stop", " exec", " run ", " build", " down", " rm ", "volume rm", "prune")


def mutating_calls(shims: Shims) -> list[str]:
    return [c for c in shims.calls() if any(m in c for m in MUTATING)]


def tar_bytes(files: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w") as tar:
        for name, content in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(content)
            tar.addfile(info, io.BytesIO(content))
    return buffer.getvalue()


@pytest.fixture
def shims(tmp_path: Path) -> Shims:
    s = Shims(tmp_path)
    s.docker()
    return s


# --- PROD refusals (21.4) ---


@pytest.mark.parametrize(
    "script,extra",
    [
        ("backup.sh", ["--dest", "x"]),
        ("restore.sh", ["--from", "x"]),
        ("deploy.sh", ["--version", "v1"]),
        ("rollback.sh", ["--to", "v0"]),
        ("smoke.sh", []),
        ("verify_local_only.sh", []),
    ],
)
def test_prod_is_refused_for_an_agent_session(
    shims: Shims, tmp_path: Path, script: str, extra: list[str]
) -> None:
    prod_env = tmp_path / "prod.env"
    prod_env.write_text("APP_ENV=PROD\n", encoding="utf-8")
    env = shims.env({"AIBW_AGENT": "1", "AIBW_PROD_ENV_FILE": posix(prod_env)})
    result = run_script(script, ["--env", "PROD", "--i-am-the-operator", "--execute", *extra], env)
    assert result.returncode == 3, result.stderr
    assert "AIBW_AGENT" in result.stderr
    assert shims.calls() == []


def test_prod_without_operator_flag_or_terminal_is_refused(shims: Shims, tmp_path: Path) -> None:
    prod_env = tmp_path / "prod.env"
    prod_env.write_text("APP_ENV=PROD\n", encoding="utf-8")
    env = shims.env({"AIBW_PROD_ENV_FILE": posix(prod_env)})
    no_flag = run_script("backup.sh", ["--env", "PROD", "--dest", "x", "--execute"], env)
    assert no_flag.returncode == 3 and "--i-am-the-operator" in no_flag.stderr
    no_tty = run_script(
        "backup.sh", ["--env", "PROD", "--dest", "x", "--execute", "--i-am-the-operator"], env
    )
    assert no_tty.returncode == 3 and "terminal" in no_tty.stderr
    assert shims.calls() == []


def test_prod_requires_the_prod_env_file_variable(shims: Shims) -> None:
    result = run_script("backup.sh", ["--env", "PROD"], shims.env())
    assert result.returncode == 3 and "AIBW_PROD_ENV_FILE" in result.stderr


def test_environment_is_mandatory_and_validated(shims: Shims) -> None:
    assert run_script("backup.sh", [], shims.env()).returncode == 2
    assert run_script("backup.sh", ["--env", "DEV"], shims.env()).returncode == 2
    assert run_script("backup.sh", ["--env", "test", "--dest", "x"], shims.env()).returncode == 2
    assert run_script("backup.sh", ["--env", "TEST", "--bogus"], shims.env()).returncode == 2
    for script in ("backup.sh", "restore.sh", "deploy.sh", "rollback.sh", "smoke.sh"):
        helped = run_script(script, ["--help"], shims.env())
        assert helped.returncode == 0 and "--env" in helped.stdout


# --- secrets (21.2) ---


def staging_env(shims: Shims, env_file: Path, repo: Path | None = None) -> dict[str, str]:
    extra = {"AIBW_ENV_FILE": posix(env_file)}
    if repo is not None:
        extra["AIBW_ROOT"] = posix(repo)
    return shims.env(extra)


def test_staging_refuses_a_missing_secret_file(shims: Shims, tmp_path: Path) -> None:
    env_file = make_staging_env(tmp_path, skip_secret="token_enc_keys")
    result = run_script(
        "backup.sh",
        ["--env", "STAGING", "--dest", posix(tmp_path / "b")],
        staging_env(shims, env_file),
    )
    assert result.returncode == 3 and "token_enc_keys" in result.stderr
    assert shims.calls() == []


@pytest.mark.parametrize("key", ["DJANGO_SECRET_KEY", "POSTGRES_PASSWORD", "AIBW_TOKEN_ENC_KEYS"])
def test_staging_refuses_secrets_given_as_plain_env_values(
    shims: Shims, tmp_path: Path, key: str
) -> None:
    env_file = make_staging_env(tmp_path, plain_secret=key)
    result = run_script(
        "backup.sh",
        ["--env", "STAGING", "--dest", posix(tmp_path / "b")],
        staging_env(shims, env_file),
    )
    assert result.returncode == 3 and key in result.stderr
    assert "oops-plain-value" not in result.stdout + result.stderr


def test_staging_refuses_a_plain_secret_from_the_shell_environment(
    shims: Shims, tmp_path: Path
) -> None:
    env_file = make_staging_env(tmp_path)
    env = staging_env(shims, env_file)
    env["DJANGO_SECRET_KEY"] = "from-the-shell"
    result = run_script("backup.sh", ["--env", "STAGING", "--dest", posix(tmp_path / "b")], env)
    assert result.returncode == 3 and "shell environment" in result.stderr
    assert "from-the-shell" not in result.stdout + result.stderr


def test_env_file_must_declare_the_same_environment(shims: Shims, tmp_path: Path) -> None:
    env_file = make_staging_env(tmp_path)
    result = run_script(
        "backup.sh", ["--env", "TEST", "--allow-plaintext"], staging_env(shims, env_file)
    )
    assert result.returncode == 3 and "APP_ENV" in result.stderr


# --- backup policy and dry-run ---


def test_staging_backup_without_recipient_or_with_plaintext_is_refused(
    shims: Shims, tmp_path: Path
) -> None:
    dest = posix(tmp_path / "b")
    no_key = make_staging_env(tmp_path, recipient=False)
    result = run_script(
        "backup.sh", ["--env", "STAGING", "--dest", dest], staging_env(shims, no_key)
    )
    assert result.returncode == 3 and "unencrypted" in result.stderr
    with_key = make_staging_env(tmp_path)
    plain = run_script(
        "backup.sh",
        ["--env", "STAGING", "--dest", dest, "--allow-plaintext"],
        staging_env(shims, with_key),
    )
    assert plain.returncode == 3 and "only allowed for TEST" in plain.stderr


def test_test_backup_needs_explicit_plaintext(shims: Shims, tmp_path: Path) -> None:
    env_file = make_test_env(tmp_path)
    env = shims.env({"AIBW_ENV_FILE": posix(env_file)})
    refused = run_script("backup.sh", ["--env", "TEST", "--dest", posix(tmp_path / "b")], env)
    assert refused.returncode == 3 and "--allow-plaintext" in refused.stderr


def test_backup_dry_run_changes_nothing(shims: Shims, tmp_path: Path) -> None:
    env_file = make_test_env(tmp_path)
    env = shims.env({"AIBW_ENV_FILE": posix(env_file)})
    dest = tmp_path / "b"
    result = run_script(
        "backup.sh", ["--env", "TEST", "--dest", posix(dest), "--allow-plaintext"], env
    )
    assert result.returncode == 0, result.stderr
    assert "DRY-RUN" in result.stdout and "aibw-test" in result.stdout
    steps = [json.loads(x) for x in result.stdout.splitlines() if x.startswith("{")]
    assert steps and all(s["status"] == "dry-run" for s in steps)
    assert not dest.exists() and shims.calls() == []


def backup_rules(shims: Shims, *, fail_dump: bool = False) -> None:
    shims.docker_bin("tar -C /data", tar_bytes({"assets/blob": b"x", "other": b"y"}))
    if fail_dump:
        shims.docker([("--format=custom", "", 1)])
    else:
        shims.docker_bin("--format=custom", b"PGDMP-fake-dump")
    shims.docker(
        [
            ("ps --status running", "db\nbackend\nfrontend\n", 0),
            ("--version", "pg_dump (PostgreSQL) 17.2\n", 0),
            ("information_schema", "accounts_user\t2\nposts_post\t1\n", 0),
            ("django_migrations", "accounts\t0001_initial\nposts\t0003_x\n", 0),
            ("record_backup", "recorded\n", 0),
        ]
    )


def test_backup_execute_writes_a_valid_manifest_and_records_it(
    shims: Shims, tmp_path: Path
) -> None:
    backup_rules(shims)
    env_file = make_test_env(tmp_path)
    env = shims.env({"AIBW_ENV_FILE": posix(env_file)})
    dest = tmp_path / "b"
    result = run_script(
        "backup.sh",
        [
            "--env",
            "TEST",
            "--dest",
            posix(dest),
            "--allow-plaintext",
            "--execute",
            "--label",
            "usb disk",
        ],
        env,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    [backup_dir] = list((dest / "test").iterdir())
    manifest = json.loads((backup_dir / "manifest.json").read_text(encoding="utf-8"))
    validator("BackupManifest.json").validate(manifest)
    assert backups.validate_manifest(manifest)["state"] == "SUCCESS"
    assert manifest["row_counts"] == {"accounts_user": 2, "posts_post": 1}
    assert manifest["migrations"] == {"accounts": "0001_initial", "posts": "0003_x"}
    assert manifest["data"]["file_count"] == 2 and manifest["encryption"]["method"] == "NONE"
    assert manifest["location_label"] == "usb disk"
    sums = (backup_dir / "SHA256SUMS").read_text(encoding="utf-8").splitlines()
    assert {line.split("  ")[1] for line in sums} == {"db.dump", "data.tar"}
    assert any("record_backup" in c for c in shims.calls())
    assert not any("volume rm" in c or "down" in c.split() for c in shims.calls())
    assert "PGDMP" not in result.stdout  # step lines only, never data


def test_backup_failure_writes_a_failed_manifest_and_exits_4(shims: Shims, tmp_path: Path) -> None:
    backup_rules(shims, fail_dump=True)
    env_file = make_test_env(tmp_path)
    env = shims.env({"AIBW_ENV_FILE": posix(env_file)})
    dest = tmp_path / "b"
    result = run_script(
        "backup.sh", ["--env", "TEST", "--dest", posix(dest), "--allow-plaintext", "--execute"], env
    )
    assert result.returncode == 4, result.stdout + result.stderr
    [backup_dir] = list((dest / "test").iterdir())
    manifest = json.loads((backup_dir / "manifest.json").read_text(encoding="utf-8"))
    validator("BackupManifest.json").validate(manifest)
    assert manifest["state"] == "FAILED" and manifest["error"]["step"] == "dump_database"
    assert any("record_backup" in c for c in shims.calls())


def test_backup_refuses_when_the_project_is_not_running(shims: Shims, tmp_path: Path) -> None:
    shims.docker([("ps --status running", "frontend\n", 0)])
    env = shims.env({"AIBW_ENV_FILE": posix(make_test_env(tmp_path))})
    result = run_script(
        "backup.sh",
        ["--env", "TEST", "--dest", posix(tmp_path / "b"), "--allow-plaintext", "--execute"],
        env,
    )
    assert result.returncode == 3 and "not running" in result.stderr


# --- restore pre-checks ---


def make_backup_dir(
    root: Path, env: str = "TEST", *, migrations: dict[str, str] | None = None
) -> Path:
    import subprocess
    import sys

    directory = root / "backup" / f"20261212T010203Z-{env.lower()}-abcdef12"
    directory.mkdir(parents=True)
    (directory / "db.dump").write_bytes(b"PGDMP-fake")
    (directory / "data.tar").write_bytes(tar_bytes({"a": b"1"}))
    mig = root / "mig.tsv"
    mig.write_text("".join(f"{k}\t{v}\n" for k, v in (migrations or {"accounts": "0001"}).items()))
    rows = root / "rows.tsv"
    rows.write_text("accounts_user\t1\n")
    ops = Path(__file__).resolve().parents[3] / "scripts" / "ops" / "opsutil.py"
    subprocess.run(
        [
            sys.executable,
            str(ops),
            "manifest",
            "--dir",
            str(directory),
            "--backup-id",
            directory.name,
            "--env",
            env,
            "--state",
            "SUCCESS",
            "--started",
            "2026-12-12T01:02:03+00:00",
            "--db-file",
            "db.dump",
            "--pg-version",
            "17.2",
            "--data-file",
            "data.tar",
            "--data-count",
            "1",
            "--label",
            "disk",
            "--row-counts",
            str(rows),
            "--migrations",
            str(mig),
        ],
        check=True,
    )
    return directory


def test_restore_dry_run_prints_the_plan_and_changes_nothing(shims: Shims, tmp_path: Path) -> None:
    backup_dir = make_backup_dir(tmp_path)
    env = shims.env({"AIBW_ENV_FILE": posix(make_test_env(tmp_path))})
    result = run_script("restore.sh", ["--env", "TEST", "--from", posix(backup_dir)], env)
    assert result.returncode == 0, result.stderr
    assert "REPLACES the database" in result.stdout and "DRY-RUN" in result.stdout
    assert shims.calls() == []


def test_restore_refuses_a_tampered_backup(shims: Shims, tmp_path: Path) -> None:
    backup_dir = make_backup_dir(tmp_path)
    (backup_dir / "db.dump").write_bytes(b"tampered")
    env = shims.env({"AIBW_ENV_FILE": posix(make_test_env(tmp_path))})
    result = run_script("restore.sh", ["--env", "TEST", "--from", posix(backup_dir)], env)
    assert result.returncode == 3 and "checksum mismatch" in result.stderr


def test_restore_refuses_a_failed_backup(shims: Shims, tmp_path: Path) -> None:
    backup_dir = make_backup_dir(tmp_path)
    manifest = json.loads((backup_dir / "manifest.json").read_text(encoding="utf-8"))
    manifest["state"] = "FAILED"
    (backup_dir / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    env = shims.env({"AIBW_ENV_FILE": posix(make_test_env(tmp_path))})
    result = run_script("restore.sh", ["--env", "TEST", "--from", posix(backup_dir)], env)
    assert result.returncode == 3 and "not SUCCESS" in result.stderr


def test_agent_cannot_use_a_prod_backup_even_for_a_test_target(
    shims: Shims, tmp_path: Path
) -> None:
    backup_dir = make_backup_dir(tmp_path, env="PROD")
    env = shims.env({"AIBW_ENV_FILE": posix(make_test_env(tmp_path)), "AIBW_AGENT": "1"})
    result = run_script("restore.sh", ["--env", "TEST", "--from", posix(backup_dir)], env)
    assert result.returncode == 3 and "PROD backup" in result.stderr
    assert shims.calls() == []


def test_encrypted_backup_needs_an_identity(shims: Shims, tmp_path: Path) -> None:
    backup_dir = make_backup_dir(tmp_path)
    (backup_dir / "db.dump.age").write_bytes(b"x")
    # keep the checksums consistent so only the missing identity is the reason
    env = shims.env({"AIBW_ENV_FILE": posix(make_test_env(tmp_path))})
    result = run_script("restore.sh", ["--env", "TEST", "--from", posix(backup_dir)], env)
    assert result.returncode == 3 and "--age-identity" in result.stderr


def test_restore_execute_refuses_a_newer_schema_than_the_target(
    shims: Shims, tmp_path: Path
) -> None:
    backup_dir = make_backup_dir(tmp_path, migrations={"accounts": "0009_new"})
    shims.docker([("manage.py shell", '{"accounts": "0003_old"}\n', 0), ("pg_isready", "", 0)])
    env = shims.env({"AIBW_ENV_FILE": posix(make_test_env(tmp_path))})
    result = run_script(
        "restore.sh",
        ["--env", "TEST", "--from", posix(backup_dir), "--execute", "--target-is-empty"],
        env,
    )
    assert result.returncode == 3 and "newer than the target image" in result.stderr
    assert not any("pg_restore" in c for c in shims.calls())


def test_restore_execute_needs_the_wipe_confirmation(shims: Shims, tmp_path: Path) -> None:
    backup_dir = make_backup_dir(tmp_path)
    shims.docker(
        [("manage.py shell", '{"accounts": "0001"}\n', 0), ("information_schema.tables", "0\n", 0)]
    )
    env = shims.env({"AIBW_ENV_FILE": posix(make_test_env(tmp_path))})
    result = run_script(
        "restore.sh",
        ["--env", "TEST", "--from", posix(backup_dir), "--execute", "--target-is-empty"],
        env,
    )
    assert result.returncode == 3 and "WIPE TEST DATA" in result.stderr
    assert not any("pg_restore" in c or "find /data" in c for c in shims.calls())


def test_restore_execute_with_confirmation_runs_the_steps_in_order(
    shims: Shims, tmp_path: Path
) -> None:
    backup_dir = make_backup_dir(tmp_path)
    shims.curl_health("TEST")  # never depend on a real TEST stack being up on 18580
    shims.docker(
        [
            ("manage.py shell", '{"accounts": "0001"}\n', 0),
            ("information_schema.tables", "0\n", 0),
            (
                "verify_restore",
                # App JSON logs share stdout with the report: only the report is kept.
                '{"level": "INFO", "message": "http_request", "path": "/api/v1/health"}\n'
                '{"state": "PASSED", "tested_at": "x", "target_environment": "TEST", '
                '"checks": []}\n',
                0,
            ),
        ]
    )
    env = shims.env({"AIBW_ENV_FILE": posix(make_test_env(tmp_path)), "AIBW_AGENT": "1"})
    result = run_script(
        "restore.sh",
        [
            "--env",
            "TEST",
            "--from",
            posix(backup_dir),
            "--execute",
            "--target-is-empty",
            "--confirm",
            "WIPE TEST DATA",
        ],
        env,
    )
    assert "verify_restore ok" not in result.stderr
    log = " | ".join(shims.calls())
    order = [
        "stop -t 30",
        "DROP SCHEMA",
        "pg_restore",
        "find /data",
        "migrate --noinput",
        " up -d",
        "verify_restore",
    ]
    positions = [log.find(item, log.find("stop -t 30")) for item in order]
    assert all(p >= 0 for p in positions), (positions, result.stderr)
    assert positions == sorted(positions)
    assert "quarantine_connections" not in log  # same environment: credentials are kept
    report = json.loads((backup_dir / "restore-test.json").read_text(encoding="utf-8"))
    assert report["state"] == "PASSED"  # one JSON object, log lines dropped
