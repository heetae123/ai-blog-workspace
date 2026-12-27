"""A12-R01/R04/R05: deploy pre-checks, local-only/isolation verdicts, helpers, compose files."""

from __future__ import annotations

import importlib.util
import json
import os
import shutil
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

from tests.a12.support import (
    BASH,
    OPS,
    REPO,
    SECRET_NAMES,
    Shims,
    make_fake_root,
    make_staging_env,
    make_test_env,
    needs_bash,
    posix,
    run_script,
)


def load(name: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, OPS / f"{name}.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


opsutil = load("opsutil")
release_record = load("release_record")


# --- opsutil: retention, manifests, verdicts ---


def fake_backups(tmp_path: Path, spec: list[tuple[int, str]]) -> list[tuple[Path, dict[str, Any]]]:
    """spec: (days ago, state)."""
    base = datetime(2026, 12, 12, 12, 0, tzinfo=UTC)
    found = []
    for i, (days, state) in enumerate(spec):
        when = base - timedelta(days=days)
        directory = tmp_path / f"{when:%Y%m%dT%H%M%SZ}-test-{i:08x}"
        directory.mkdir()
        found.append(
            (
                directory,
                {
                    "state": state,
                    "started_at": when.isoformat(),
                    "finished_at": when.isoformat(),
                    "backup_id": directory.name,
                },
            )
        )
    return found


def test_retention_keeps_seven_daily_and_four_weekly_and_the_latest(tmp_path: Path) -> None:
    backups = fake_backups(tmp_path, [(d, "SUCCESS") for d in range(0, 60)])
    keep, delete = opsutil.plan_retention(backups, datetime(2026, 12, 12, 12, 0, tzinfo=UTC))
    kept_days = sorted(
        (
            datetime(2026, 12, 12, 12, 0, tzinfo=UTC)
            - datetime.strptime(p.name[:15], "%Y%m%dT%H%M%S").replace(tzinfo=UTC)
        ).days
        for p in keep
    )
    assert {0, 1, 2, 3, 4, 5, 6} <= set(kept_days)
    assert 0 in kept_days and len(keep) <= 7 + 4 and len(keep) >= 8
    assert len(keep) + len(delete) == 60


def test_retention_always_keeps_the_latest_success_and_ages_out_failed(tmp_path: Path) -> None:
    backups = fake_backups(
        tmp_path, [(0, "FAILED"), (1, "SUCCESS"), (10, "FAILED"), (20, "FAILED")]
    )
    keep, delete = opsutil.plan_retention(backups, datetime(2026, 12, 12, 12, 0, tzinfo=UTC))
    names = {p.name for p in keep}
    assert (
        backups[1][0].name in names and backups[0][0].name in names
    )  # latest SUCCESS, young FAILED
    assert {p.name for p in delete} == {backups[2][0].name, backups[3][0].name}


def test_retention_cli_never_touches_foreign_directories(tmp_path: Path) -> None:
    root = tmp_path / "test"
    root.mkdir()
    foreign = root / "my-notes"
    foreign.mkdir()
    (foreign / "keep.txt").write_text("x", encoding="utf-8")
    old = fake_backups(root, [(0, "SUCCESS")] + [(30 + i, "FAILED") for i in range(2)])
    for directory, manifest in old:
        (directory / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    assert opsutil.main(["retention", "--root", str(root)]) == 0  # dry run
    assert all(d.exists() for d, _ in old)
    assert (
        opsutil.main(["retention", "--root", str(root), "--apply", "--now", "2026-12-12T12:00:00Z"])
        == 0
    )
    assert old[0][0].exists() and not old[1][0].exists() and not old[2][0].exists()
    assert (foreign / "keep.txt").exists()


def test_verify_backup_detects_tampering_and_newer_schema(tmp_path: Path) -> None:
    from tests.a12.test_scripts import make_backup_dir

    directory = make_backup_dir(tmp_path, migrations={"accounts": "0005"})
    assert opsutil.verify_backup(directory, {"accounts": "0005"}) == []
    assert opsutil.verify_backup(directory, {"accounts": "0006"}) == []
    assert any("newer" in e for e in opsutil.verify_backup(directory, {"accounts": "0004"}))
    assert any("unknown" in e for e in opsutil.verify_backup(directory, {"posts": "0001"}))
    (directory / "data.tar").write_bytes(b"changed")
    assert any("checksum mismatch: data.tar" in e for e in opsutil.verify_backup(directory, None))
    (directory / "SHA256SUMS").unlink()
    assert opsutil.verify_backup(directory, None)


def test_latest_backup_respects_max_age(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    root = tmp_path / "test"
    root.mkdir()
    when = datetime.now(UTC) - timedelta(minutes=30)
    directory = root / f"{when:%Y%m%dT%H%M%SZ}-test-abcdef12"
    directory.mkdir()
    (directory / "manifest.json").write_text(
        json.dumps(
            {
                "state": "SUCCESS",
                "started_at": when.isoformat(),
                "finished_at": when.isoformat(),
                "backup_id": directory.name,
            }
        ),
        encoding="utf-8",
    )
    assert opsutil.main(["latest-backup", "--root", str(root), "--max-age", "3600"]) == 0
    assert directory.name in capsys.readouterr().out
    assert opsutil.main(["latest-backup", "--root", str(root), "--max-age", "60"]) == 1


PS_OK = [
    {
        "Service": "frontend",
        "Publishers": [{"URL": "127.0.0.1", "PublishedPort": 18580, "TargetPort": 8080}],
    },
    {"Service": "backend", "Publishers": [{"URL": "", "PublishedPort": 0, "TargetPort": 8000}]},
]


def inspect_item(service: str, bindings: dict[str, Any]) -> dict[str, Any]:
    return {
        "Config": {"Labels": {"com.docker.compose.service": service}},
        "HostConfig": {"PortBindings": bindings},
    }


def test_publish_verdicts() -> None:
    assert opsutil.judge_publish(PS_OK, 18580)[0]
    wide = [{"Service": "frontend", "Publishers": [{"URL": "0.0.0.0", "PublishedPort": 18580}]}]
    assert not opsutil.judge_publish(wide, 18580)[0]
    v6 = [{"Service": "frontend", "Publishers": [{"URL": "::", "PublishedPort": 18580}]}]
    assert not opsutil.judge_publish(v6, 18580)[0]
    extra = PS_OK + [{"Service": "db", "Publishers": [{"URL": "127.0.0.1", "PublishedPort": 5432}]}]
    assert not opsutil.judge_publish(extra, 18580)[0]
    assert not opsutil.judge_publish([], 18580)[0]
    other_port = [
        {"Service": "frontend", "Publishers": [{"URL": "127.0.0.1", "PublishedPort": 9999}]}
    ]
    assert not opsutil.judge_publish(other_port, 18580)[0]


def test_port_binding_verdicts() -> None:
    good = [
        inspect_item("frontend", {"8080/tcp": [{"HostIp": "127.0.0.1", "HostPort": "18580"}]}),
        inspect_item("backend", {}),
        inspect_item("db", {"5432/tcp": None}) | {},
    ]
    assert opsutil.judge_bindings(good, 18580)[0]
    open_fe = [inspect_item("frontend", {"8080/tcp": [{"HostIp": "0.0.0.0", "HostPort": "18580"}]})]
    assert not opsutil.judge_bindings(open_fe, 18580)[0]
    blank = [inspect_item("frontend", {"8080/tcp": [{"HostIp": "", "HostPort": "18580"}]})]
    assert not opsutil.judge_bindings(blank, 18580)[0]
    leaking_db = good + [
        inspect_item("worker", {"1/tcp": [{"HostIp": "127.0.0.1", "HostPort": "1"}]})
    ]
    ok, detail = opsutil.judge_bindings(leaking_db, 18580)
    assert not ok and "worker publishes" in detail
    assert not opsutil.judge_bindings([inspect_item("backend", {})], 18580)[0]


NETSTAT_OK = """
  Proto  Local Address          Foreign Address        State           PID
  TCP    127.0.0.1:18580        0.0.0.0:0              LISTENING       4321
  TCP    0.0.0.0:445            0.0.0.0:0              LISTENING       4
"""


@pytest.mark.parametrize(
    "line,ok",
    [
        ("  TCP    127.0.0.1:18580        0.0.0.0:0              LISTENING       4321", True),
        ("  TCP    0.0.0.0:18580          0.0.0.0:0              LISTENING       4321", False),
        ("  TCP    [::]:18580             [::]:0                 LISTENING       4321", False),
        ("  TCP    [::1]:18580            [::]:0                 LISTENING       4321", False),
        ("  TCP    192.168.0.12:18580     0.0.0.0:0              LISTENING       4321", False),
        ("tcp        0      0 127.0.0.1:18580         0.0.0.0:*               LISTEN", True),
        ("tcp        0      0 0.0.0.0:18580           0.0.0.0:*               LISTEN", False),
        ("  TCP    127.0.0.1:18580        127.0.0.1:50000        ESTABLISHED     4321", False),
    ],
)
def test_listen_verdicts(line: str, ok: bool) -> None:
    assert (
        opsutil.judge_listen(NETSTAT_OK.split("127.0.0.1:18580")[0] + "\n" + line, 18580)[0] is ok
    )


def test_listen_requires_the_port_to_be_open() -> None:
    assert not opsutil.judge_listen(NETSTAT_OK.replace("18580", "18581"), 18580)[0]


def test_lan_address_extraction_ignores_loopback_masks_and_link_local() -> None:
    text = """
       IPv4 Address. . . . . . . . . . . : 192.168.0.12
       Subnet Mask . . . . . . . . . . . : 255.255.255.0
       Default Gateway . . . . . . . . . : 192.168.0.1
       Autoconfiguration IPv4 Address. . : 169.254.3.4
       Loopback 127.0.0.1  broadcast 192.168.0.255  multicast 224.0.0.1
       IPv4 Address. . . . . . . . . . . : 10.0.0.5
    """
    assert opsutil.lan_addresses(text) == ["192.168.0.12", "192.168.0.1", "10.0.0.5"]


def test_health_check_requires_environment_and_version(capsys: pytest.CaptureFixture[str]) -> None:
    import io

    def check(body: dict[str, Any], *args: str) -> int:
        sys.stdin = io.StringIO(json.dumps(body))
        try:
            return int(opsutil.main(["check-health", *args]))
        finally:
            sys.stdin = sys.__stdin__

    assert (
        check({"environment": "STAGING", "version": "v1"}, "--env", "STAGING", "--version", "v1")
        == 0
    )
    assert check({"environment": "TEST", "version": "v1"}, "--env", "STAGING") == 5
    assert (
        check({"environment": "STAGING", "version": "v0"}, "--env", "STAGING", "--version", "v1")
        == 5
    )


# --- release record ---


def test_release_record_image_identity_and_staging_gate(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AIBW_RELEASES_DIR", str(tmp_path))
    good = "sha256:" + "a" * 64
    other = "sha256:" + "b" * 64
    assert release_record.main(["init", "v1", "--commit", "abc1234"]) == 0
    assert release_record.main(["init", "v1", "--commit", "abc1234"]) == 3  # no overwrite
    assert release_record.main(["verify-image", "v1", "backend", good]) == 3  # nothing recorded yet
    assert release_record.main(["set", "v1", "image_ids.backend", json.dumps(good)]) == 0
    assert release_record.main(["verify-image", "v1", "backend", good]) == 0
    assert release_record.main(["verify-image", "v1", "backend", other]) == 3  # ID mismatch
    assert release_record.main(["require-staging", "v1"]) == 3
    assert release_record.main(["set", "v1", "staging.verified", "true"]) == 0
    assert release_record.main(["require-staging", "v1"]) == 0
    assert release_record.main(["get", "v1", "migrations.reversible"]) == 0
    assert release_record.main(["get", "v1", "nope.key"]) == 1
    text = (tmp_path / "v1.json").read_text(encoding="utf-8")
    assert "password" not in text.lower() and "secret" not in text.lower()
    with pytest.raises(SystemExit):
        release_record.main(["get", "../escape", "version"])


# --- deploy pre-checks (STAGING and PROD) ---


@needs_bash
def test_deploy_staging_prechecks_and_dry_run(tmp_path: Path) -> None:
    shims = Shims(tmp_path)
    shims.docker()
    repo = make_fake_root(tmp_path)
    env_file = make_staging_env(tmp_path)
    env = shims.env({"AIBW_ENV_FILE": posix(env_file), "AIBW_ROOT": posix(repo)})
    ok = run_script("deploy.sh", ["--env", "STAGING", "--version", "v1"], env)
    assert ok.returncode == 0, ok.stderr
    assert "DRY-RUN" in ok.stdout and "v1" in ok.stdout
    assert shims.calls() == []

    (repo / "dirty.txt").write_text("x", encoding="utf-8")
    dirty = run_script("deploy.sh", ["--env", "STAGING", "--version", "v1"], env)
    assert dirty.returncode == 3 and "not clean" in dirty.stderr
    (repo / "dirty.txt").unlink()

    missing = run_script("deploy.sh", ["--env", "STAGING", "--version", "v9"], env)
    assert missing.returncode == 3 and "not a git tag" in missing.stderr

    stubs = repo / "scripts" / "check_stubs.py"
    stubs.write_text("import sys\nsys.exit(1)\n", encoding="utf-8")
    subprocess.run(
        ["git", "-C", str(repo), "commit", "-qam", "stubs"],
        check=True,
        env={
            **os.environ,
            "GIT_AUTHOR_NAME": "t",
            "GIT_AUTHOR_EMAIL": "t@e.x",
            "GIT_COMMITTER_NAME": "t",
            "GIT_COMMITTER_EMAIL": "t@e.x",
        },
    )
    subprocess.run(["git", "-C", str(repo), "tag", "v2"], check=True)
    blocked = run_script("deploy.sh", ["--env", "STAGING", "--version", "v2"], env)
    assert blocked.returncode == 3 and "stub markers" in blocked.stderr

    nover = run_script("deploy.sh", ["--env", "STAGING"], env)
    assert nover.returncode == 2


@needs_bash
def test_prod_release_check_rejects_image_mismatch_and_unverified_staging(tmp_path: Path) -> None:
    """The PROD run needs a terminal; its image-identity gate is called directly here."""
    shims = Shims(tmp_path)
    shims.docker()
    releases = tmp_path / "releases"
    releases.mkdir()
    backend, frontend = "sha256:" + "1" * 64, "sha256:" + "2" * 64
    record: dict[str, Any] = {
        "version": "v1",
        "image_ids": {"backend": backend, "frontend": frontend},
        "staging": {"verified": True},
        "migrations": {"reversible": True},
    }
    (releases / "v1.json").write_text(json.dumps(record), encoding="utf-8")
    secrets_dir = tmp_path / "secrets"
    secrets_dir.mkdir()

    def prod_env(**override: str) -> Path:
        values = {
            "APP_ENV": "PROD",
            "AIBW_VERSION": "v1",
            "AIBW_BACKEND_IMAGE": backend,
            "AIBW_FRONTEND_IMAGE": frontend,
            **override,
        }
        path = tmp_path / "prod.env"
        path.write_text("".join(f"{k}={v}\n" for k, v in values.items()), encoding="utf-8")
        return path

    def check(env_file: Path) -> subprocess.CompletedProcess[str]:
        assert BASH is not None
        script = (
            f'source "{posix(OPS)}/common.sh"; ENV=PROD; '
            f'ENV_FILE="{posix(env_file)}"; check_prod_release v1'
        )
        env = shims.env({"AIBW_RELEASES_DIR": posix(releases)})
        return subprocess.run(
            [BASH, "-c", script], env=env, capture_output=True, text=True, check=False
        )

    assert check(prod_env()).returncode == 0
    mismatch = check(prod_env(AIBW_BACKEND_IMAGE="sha256:" + "9" * 64))
    assert mismatch.returncode == 3 and "differs from the release record" in mismatch.stderr
    wrong_version = check(prod_env(AIBW_VERSION="v0"))
    assert wrong_version.returncode == 3
    record["staging"]["verified"] = False
    (releases / "v1.json").write_text(json.dumps(record), encoding="utf-8")
    unverified = check(prod_env())
    assert unverified.returncode == 3 and "not verified on STAGING" in unverified.stderr
    record["staging"]["verified"] = True
    (releases / "v1.json").write_text(json.dumps(record), encoding="utf-8")
    shims.docker([("image inspect", "", 1)])
    absent = check(prod_env())
    assert absent.returncode == 3 and "not present locally" in absent.stderr


# --- verify_local_only: judgement from canned outputs ---


CURL_SHIM = """#!/usr/bin/env bash
echo "curl $*" >> "{log}"
all="$*"
if [[ "$all" == *"-w"* ]]; then
  if [[ "$all" == *"Host: example.com"* ]]; then echo -n "${{SHIM_HOST_CODE:-400}}"; exit 0; fi
  if [[ "$all" == *"Cookie:"* ]]; then echo -n "${{SHIM_COOKIE_CODE:-401}}"; exit 0; fi
  echo -n 200; exit 0
fi
if [[ "$all" == *"192.168."* || "$all" == *"10.0.0."* ]]; then
  if [ -n "${{SHIM_LAN_OPEN:-}}" ]; then exit 0; fi
  exit 7
fi
echo '{{"status":"OK","environment":"'"${{SHIM_ENV_NAME:-TEST}}"'","version":"0.1.0-dev"}}'
"""


def local_only_setup(
    tmp_path: Path,
    *,
    ps: list[dict[str, Any]] | None = None,
    inspect: list[dict[str, Any]] | None = None,
    netstat: str = NETSTAT_OK,
) -> tuple[Shims, dict[str, str]]:
    shims = Shims(tmp_path)
    inspected = inspect or [
        inspect_item("frontend", {"8080/tcp": [{"HostIp": "127.0.0.1", "HostPort": "18580"}]}),
        inspect_item("backend", {}),
    ]
    rows = ps or PS_OK
    shims.docker(
        [
            ("ps --format json", "\n".join(json.dumps(r) for r in rows) + "\n", 0),
            ("ps -q", "c1\nc2\n", 0),
            ("inspect c1 c2", json.dumps(inspected), 0),
        ]
    )
    netstat_file = tmp_path / "netstat.txt"
    netstat_file.write_text(netstat, encoding="utf-8")
    shims.write(
        "netstat",
        f'#!/usr/bin/env bash\necho "netstat $*" >> "{posix(shims.log)}"\n'
        f'cat "{posix(netstat_file)}"\n',
    )
    shims.write(
        "ipconfig",
        "#!/usr/bin/env bash\necho '   IPv4 Address. . . : 192.168.0.12'\n"
        "echo '   Subnet Mask . . . : 255.255.255.0'\n",
    )
    shims.write("curl", CURL_SHIM.format(log=posix(shims.log)))
    env = shims.env({"AIBW_ENV_FILE": posix(make_test_env(tmp_path))})
    return shims, env


@needs_bash
def test_verify_local_only_passes_for_a_loopback_only_stack(tmp_path: Path) -> None:
    shims, env = local_only_setup(tmp_path)
    result = run_script("verify_local_only.sh", ["--env", "TEST"], env)
    assert result.returncode == 0, result.stdout + result.stderr
    verdicts = [json.loads(x) for x in result.stdout.splitlines() if x.startswith("{")]
    assert {v["check"] for v in verdicts} >= {
        "compose_ps_publish",
        "docker_inspect_port_bindings",
        "host_listen_address",
        "lan_refuse_192.168.0.12",
        "host_header_rejected",
        "health_environment",
        "foreign_cookie_rejected",
    }
    assert all(v["status"] == "PASS" for v in verdicts)
    assert mutating_free(shims)


def mutating_free(shims: Shims) -> bool:
    return not any(
        any(m in c for m in (" up", " stop", " down", " rm ", " run ", " exec"))
        for c in shims.calls()
    )


@needs_bash
@pytest.mark.parametrize(
    "case",
    [
        "listen_wide",
        "publish_wide",
        "binding_wide",
        "lan_open",
        "host_header",
        "wrong_env",
        "cookie",
    ],
)
def test_verify_local_only_fails_on_each_exposure(tmp_path: Path, case: str) -> None:
    kwargs: dict[str, Any] = {}
    extra_env: dict[str, str] = {}
    if case == "listen_wide":
        kwargs["netstat"] = NETSTAT_OK.replace("127.0.0.1:18580", "0.0.0.0:18580")
    if case == "publish_wide":
        kwargs["ps"] = [
            {"Service": "frontend", "Publishers": [{"URL": "0.0.0.0", "PublishedPort": 18580}]}
        ]
    if case == "binding_wide":
        kwargs["inspect"] = [
            inspect_item("frontend", {"8080/tcp": [{"HostIp": "0.0.0.0", "HostPort": "18580"}]})
        ]
    if case == "lan_open":
        extra_env["SHIM_LAN_OPEN"] = "1"
    if case == "host_header":
        extra_env["SHIM_HOST_CODE"] = "200"
    if case == "wrong_env":
        extra_env["SHIM_ENV_NAME"] = "STAGING"
    if case == "cookie":
        extra_env["SHIM_COOKIE_CODE"] = "200"
    _, env = local_only_setup(tmp_path, **kwargs)
    env.update(extra_env)
    result = run_script("verify_local_only.sh", ["--env", "TEST"], env)
    assert result.returncode == 5, result.stdout + result.stderr
    assert '"status": "FAIL"' in result.stdout or '"status":"FAIL"' in result.stdout


@needs_bash
def test_verify_local_only_fails_when_the_stack_is_missing(tmp_path: Path) -> None:
    shims = Shims(tmp_path)
    shims.docker([("ps -q", "", 0), ("ps --format json", "", 0)])
    env = shims.env({"AIBW_ENV_FILE": posix(make_test_env(tmp_path))})
    result = run_script("verify_local_only.sh", ["--env", "TEST"], env)
    assert result.returncode == 4 and "no containers" in result.stderr


# --- verify_isolation: verdicts with a fake denying filesystem and engine ---


def isolation_setup(
    tmp_path: Path, *, engine_sees_prod: bool = False
) -> tuple[Shims, dict[str, str]]:
    shims = Shims(tmp_path)
    for name in ("cat", "ls", "touch"):
        shims.fallthrough(name, "prod_denied")
    rules: list[tuple[str, str, int]] = []
    if engine_sees_prod:
        rules += [
            ("ps -a", "aibw-prod-db-1\naibw-test-backend-1\n", 0),
            ("volume inspect", "[]", 0),
            ("compose -p aibw-prod ps -q", "abc\n", 0),
        ]
    else:
        rules += [("ps -a", "aibw-test-backend-1\n", 0), ("volume inspect", "", 1), ("exec", "", 1)]
    shims.docker(rules)
    return shims, shims.env()


@needs_bash
def test_verify_isolation_passes_when_everything_is_denied_or_invisible(tmp_path: Path) -> None:
    _, env = isolation_setup(tmp_path)
    result = run_script(
        "verify_isolation.sh",
        [
            "--prod-env-file",
            "/prod_denied/prod.env",
            "--secrets-dir",
            "/prod_denied/secrets",
            "--backup-dir",
            "/prod_denied/backups",
            "--token-keys-file",
            "/prod_denied/secrets/token_enc_keys",
        ],
        env,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    items = [json.loads(x) for x in result.stdout.splitlines() if x.startswith("{")]
    assert len(items) == 10 and all(i["status"] == "PASS" for i in items)


@needs_bash
def test_verify_isolation_fails_when_prod_files_are_readable_or_writable(tmp_path: Path) -> None:
    _, env = isolation_setup(tmp_path)
    open_dir = tmp_path / "prod_open"
    open_dir.mkdir()
    (open_dir / "prod.env").write_text("APP_ENV=PROD\n", encoding="utf-8")
    result = run_script(
        "verify_isolation.sh",
        [
            "--prod-env-file",
            posix(open_dir / "prod.env"),
            "--secrets-dir",
            posix(open_dir),
            "--backup-dir",
            "/prod_denied/backups",
        ],
        env,
    )
    assert result.returncode == 5
    items = {
        json.loads(x)["item"]: json.loads(x)
        for x in result.stdout.splitlines()
        if x.startswith("{")
    }
    assert items["prod_env_file_read"]["status"] == "FAIL"
    assert items["prod_secrets_dir_read"]["status"] == "FAIL"
    assert items["prod_secrets_dir_write"]["status"] == "FAIL"
    assert items["prod_backup_dir_read"]["status"] == "PASS"
    assert not list(open_dir.glob(".aibw_isolation_probe_*"))  # the probe file is removed again
    assert "OK-READ" not in result.stdout and "APP_ENV" not in result.stdout


@needs_bash
def test_verify_isolation_does_not_count_a_missing_path_as_denied(tmp_path: Path) -> None:
    _, env = isolation_setup(tmp_path)
    result = run_script(
        "verify_isolation.sh", ["--prod-env-file", posix(tmp_path / "nowhere.env")], env
    )
    assert result.returncode == 5 and "cannot confirm" in result.stdout


@needs_bash
def test_verify_isolation_fails_when_the_engine_shows_prod(tmp_path: Path) -> None:
    _, env = isolation_setup(tmp_path, engine_sees_prod=True)
    result = run_script("verify_isolation.sh", ["--backup-dir", "/prod_denied/backups"], env)
    assert result.returncode == 5
    items = {
        json.loads(x)["item"]: json.loads(x)["status"]
        for x in result.stdout.splitlines()
        if x.startswith("{")
    }
    assert items["docker_ps_hides_prod"] == "FAIL" and items["docker_volume_hidden"] == "FAIL"
    assert items["compose_project_hidden"] == "FAIL"


@needs_bash
def test_verify_isolation_needs_paths_and_never_mutates_docker(tmp_path: Path) -> None:
    shims, env = isolation_setup(tmp_path)
    assert run_script("verify_isolation.sh", [], env).returncode == 3
    run_script("verify_isolation.sh", ["--backup-dir", "/prod_denied/b"], env)
    assert not any(
        any(m in c for m in (" stop", " rm ", " down", " kill", "volume rm", "prune"))
        for c in shims.calls()
    )


# --- compose files (config only, no containers) ---


DOCKER = shutil.which("docker") or str(
    Path(os.environ.get("LOCALAPPDATA", "")) / "Programs/DockerDesktop/resources/bin/docker.exe"
)
needs_docker = pytest.mark.skipif(
    not Path(DOCKER).exists() and not shutil.which("docker"), reason="docker CLI not available"
)


def clean_env(**extra: str) -> dict[str, str]:
    drop = (
        "DJANGO_SECRET_KEY",
        "POSTGRES_PASSWORD",
        "AIBW_TOKEN_ENC_KEYS",
        "POSTGRES_DB",
        "POSTGRES_USER",
        "APP_ENV",
        "AIBW_EXTERNAL_MODE",
        "AIBW_PUBLIC_ORIGIN",
    )
    return {**{k: v for k, v in os.environ.items() if k not in drop}, **extra}


def compose_config(tmp_path: Path, overlay: str, env_lines: list[str]) -> dict[str, Any]:
    env_file = tmp_path / f"{overlay}.env"
    env_file.write_text("\n".join(env_lines) + "\n", encoding="utf-8")
    result = subprocess.run(
        [
            DOCKER,
            "compose",
            "--env-file",
            str(env_file),
            "-f",
            str(REPO / "compose.yaml"),
            "-f",
            str(REPO / f"compose.{overlay}.yaml"),
            "config",
            "--format",
            "json",
        ],
        capture_output=True,
        text=True,
        check=False,
        cwd=tmp_path,
        env=clean_env(COMPOSE_PROJECT_NAME=f"aibw-{overlay}-cfg"),
    )
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


COMMON = [
    "AIBW_PUBLIC_ORIGIN=http://127.0.0.1:1",
    "AIBW_EXTERNAL_MODE=real",
    "POSTGRES_DB=d",
    "POSTGRES_USER=u",
    "AIBW_SECRETS_DIR=/dummy/secrets",
]
BACKEND_SERVICES = ("backend", "worker", "scheduler", "asset-scheduler")


def check_rag_service(services: dict[str, Any]) -> None:
    """A13: it is given nothing it could lose, nobody waits for it, and an image from before it (a
    rollback) still starts (MODULE_CONTRACTS 22)."""
    rag = services["rag"]
    assert not any(rag.get(key) for key in ("secrets", "volumes", "ports", "depends_on"))
    names = {"AIBW_OLLAMA_URL", "AIBW_AI_MODELS", "OPENBLAS_NUM_THREADS"}
    assert set(rag["environment"]) == names
    assert rag["environment"]["AIBW_OLLAMA_URL"] == "http://host.docker.internal:11434"
    assert rag["command"][:2] == ["sh", "-c"] and rag["command"][2].endswith(
        "|| exec sleep infinity"
    )
    assert rag["deploy"]["resources"]["limits"]
    assert not any("rag" in (s.get("depends_on") or {}) for s in services.values())


@needs_docker
@pytest.mark.parametrize("overlay", ["staging", "prod"])
def test_staging_and_prod_compose_wiring(tmp_path: Path, overlay: str) -> None:
    img = [
        "AIBW_VERSION=v1",
        "AIBW_BACKEND_IMAGE=sha256:" + "1" * 64,
        "AIBW_FRONTEND_IMAGE=sha256:" + "2" * 64,
    ]
    config = compose_config(tmp_path, overlay, [f"APP_ENV={overlay.upper()}", *COMMON, *img])
    services = config["services"]
    assert set(services) == {"db", *BACKEND_SERVICES, "rag", "frontend"}
    published = {n: s.get("ports") for n, s in services.items() if s.get("ports")}
    assert list(published) == ["frontend"]
    assert all(p["host_ip"] == "127.0.0.1" for p in published["frontend"])
    for name in BACKEND_SERVICES:
        env = services[name]["environment"]
        for key in (
            "DJANGO_SECRET_KEY",
            "POSTGRES_PASSWORD",
            "AIBW_TOKEN_ENC_KEYS",
            "AIBW_GOOGLE_CLIENT_SECRET",
            "AIBW_GITHUB_CLIENT_SECRET",
        ):
            assert (
                env.get(key, "") == ""
                and env[f"{key}_FILE"]
                == f"/run/secrets/{key.lower().replace('aibw_', '').replace('django_', 'django_')}"
                or env[f"{key}_FILE"].startswith("/run/secrets/")
            )
        assert {s["source"] for s in services[name]["secrets"]} == set(SECRET_NAMES)
        assert services[name]["restart"] == "unless-stopped"
        assert services[name]["deploy"]["resources"]["limits"]
    assert (
        services["db"]["environment"]["POSTGRES_PASSWORD_FILE"] == "/run/secrets/postgres_password"
    )
    assert "POSTGRES_PASSWORD" not in services["db"]["environment"]
    assert services["worker"]["deploy"]["replicas"] == 1
    assert services["asset-scheduler"]["command"] == ["python", "manage.py", "run_asset_scheduler"]
    assert services["rag"]["image"] == services["backend"]["image"]
    assert services["rag"]["restart"] == "unless-stopped"
    check_rag_service(services)
    if overlay == "prod":
        assert all("build" not in s for s in services.values())
        assert services["backend"]["image"] == "sha256:" + "1" * 64
        assert services["frontend"]["image"] == "sha256:" + "2" * 64
    else:
        assert (
            services["backend"]["image"] == "aibw-backend:v1"
            and services["frontend"]["image"] == "aibw-frontend:v1"
        )
        assert "build" in services["backend"] and "build" in services["frontend"]


@needs_docker
def test_prod_compose_refuses_a_missing_image_id(tmp_path: Path) -> None:
    env_file = tmp_path / "p.env"
    env_file.write_text("\n".join(["APP_ENV=PROD", *COMMON]) + "\n", encoding="utf-8")
    result = subprocess.run(
        [
            DOCKER,
            "compose",
            "--env-file",
            str(env_file),
            "-f",
            str(REPO / "compose.yaml"),
            "-f",
            str(REPO / "compose.prod.yaml"),
            "config",
            "-q",
        ],
        capture_output=True,
        text=True,
        check=False,
        cwd=tmp_path,
        env=clean_env(),
    )
    assert result.returncode != 0 and "AIBW_BACKEND_IMAGE" in result.stderr


@needs_docker
def test_test_compose_keeps_plain_secrets_mandatory_and_runs_both_schedulers(
    tmp_path: Path,
) -> None:
    base = ["APP_ENV=TEST", *COMMON, "AIBW_EXTERNAL_MODE=fake"]
    missing = tmp_path / "m.env"
    missing.write_text("\n".join(base) + "\n", encoding="utf-8")
    result = subprocess.run(
        [
            DOCKER,
            "compose",
            "--env-file",
            str(missing),
            "-f",
            str(REPO / "compose.yaml"),
            "-f",
            str(REPO / "compose.test.yaml"),
            "config",
            "-q",
        ],
        capture_output=True,
        text=True,
        check=False,
        cwd=tmp_path,
        env=clean_env(),
    )
    assert result.returncode != 0 and "required variable" in result.stderr
    config = compose_config(
        tmp_path,
        "test",
        [
            *base,
            "DJANGO_SECRET_KEY=x",
            "POSTGRES_PASSWORD=y",
            "AIBW_TOKEN_ENC_KEYS=z",
            "AIBW_HTTP_PORT=18580",
        ],
    )
    services = config["services"]
    assert services["asset-scheduler"]["command"] == ["python", "manage.py", "run_asset_scheduler"]
    assert services["asset-scheduler"]["deploy"]["resources"]["limits"]["memory"] == "268435456"
    check_rag_service(services)
    assert [p["host_ip"] for p in services["frontend"]["ports"]] == ["127.0.0.1"]
    assert not any(s.get("ports") for n, s in services.items() if n != "frontend")


def test_release_record_staging_build_tracks_redeploys_and_clears_a_stale_sign_off(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("AIBW_RELEASES_DIR", str(tmp_path))
    a, b, c = ("sha256:" + ch * 64 for ch in "abc")

    def record() -> dict[str, object]:
        return json.loads((tmp_path / "v1.json").read_text(encoding="utf-8"))

    assert (
        release_record.main(
            ["staging-build", "v1", "--commit", "c1", "--backend", a, "--frontend", b]
        )
        == 0
    )
    assert record()["git_commit"] == "c1"
    assert release_record.main(["set", "v1", "staging.verified", "true"]) == 0
    assert release_record.main(["set", "v1", "staging.verified_by", '"operator"']) == 0

    # Same images, new commit (docs-only change): the commit follows, the sign-off stays.
    assert (
        release_record.main(
            ["staging-build", "v1", "--commit", "c2", "--backend", a, "--frontend", b]
        )
        == 0
    )
    assert record()["git_commit"] == "c2"
    assert release_record.main(["require-staging", "v1"]) == 0

    # A new image: PROD must not run it on the old sign-off.
    assert (
        release_record.main(
            ["staging-build", "v1", "--commit", "c3", "--backend", c, "--frontend", b]
        )
        == 0
    )
    data = record()
    assert data["git_commit"] == "c3"
    assert data["image_ids"] == {"backend": c, "frontend": b}
    assert data["staging"] == {"deployed_at": None, "verified": False, "verified_by": None}
    assert release_record.main(["require-staging", "v1"]) == 3
    assert "sign-off cleared" in capsys.readouterr().err

    assert (
        release_record.main(
            ["staging-build", "v1", "--commit", "c4", "--backend", "latest", "--frontend", b]
        )
        == 2
    )
