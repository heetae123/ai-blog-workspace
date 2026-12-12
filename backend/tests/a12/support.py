"""Helpers for the ops-script tests: Git Bash lookup, fake `docker`/`curl` shims, fake repo root."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]
OPS = REPO / "scripts" / "ops"


def find_bash() -> str | None:
    candidates = [
        os.environ.get("AIBW_BASH", ""),
        "C:/Program Files/Git/bin/bash.exe",
        "C:/Program Files (x86)/Git/bin/bash.exe",
    ]
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return candidate
    if os.name != "nt":
        return shutil.which("bash")
    return None


BASH = find_bash()
needs_bash = pytest.mark.skipif(BASH is None, reason="bash (Git Bash on Windows) not available")


def posix(path: Path) -> str:
    return path.as_posix()


class Shims:
    """A directory of fake commands placed first on PATH. Every call is logged to ``log``."""

    def __init__(self, root: Path) -> None:
        self.dir = root / "shims"
        self.dir.mkdir()
        self.log = root / "shim.log"
        self.log.write_text("", encoding="utf-8")
        self._rules = root / "rules"
        self._rules.mkdir()
        self._count = 0

    def calls(self) -> list[str]:
        return [line for line in self.log.read_text(encoding="utf-8").splitlines() if line]

    def docker(self, rules: Sequence[tuple[str, str, int]] = ()) -> None:
        """rules: (substring of the argument line, stdout, exit code); first match wins."""
        for needle, out, rc in rules:
            self._count += 1
            base = self._rules / f"r{self._count:03d}"
            Path(f"{base}.match").write_text(needle, encoding="utf-8")
            Path(f"{base}.out").write_text(out, encoding="utf-8", newline="\n")
            Path(f"{base}.rc").write_text(str(rc), encoding="utf-8")
        script = f"""#!/usr/bin/env bash
echo "docker $*" >> "{posix(self.log)}"
args="$*"
for m in "{posix(self._rules)}"/r*.match; do
  [ -e "$m" ] || continue
  base="${{m%.match}}"
  if [[ "$args" == *"$(cat "$m")"* ]]; then
    if [ -f "$base.bin" ]; then cat "$base.bin"; else cat "$base.out"; fi
    exit "$(cat "$base.rc")"
  fi
done
exit 0
"""
        self.write("docker", script)

    def docker_bin(self, needle: str, data: bytes) -> None:
        self._count += 1
        base = self._rules / f"r{self._count:03d}"
        Path(f"{base}.match").write_text(needle, encoding="utf-8")
        Path(f"{base}.bin").write_bytes(data)
        Path(f"{base}.out").write_text("", encoding="utf-8")
        Path(f"{base}.rc").write_text("0", encoding="utf-8")

    def curl_health(self, environment: str = "TEST", version: str = "0.1.0-dev") -> None:
        """Fake `curl` answering every call with a healthy `/api/v1/health` body, so a script's
        health wait never reaches a real stack on the developer's machine."""
        body = (
            f'{{"status":"OK","db":"OK","environment":"{environment}","version":"{version}",'
            '"checked_at":"2026-01-01T00:00:00Z"}'
        )
        self.write(
            "curl",
            f"""#!/usr/bin/env bash
echo "curl $*" >> "{posix(self.log)}"
printf '%s' '{body}'
""",
        )

    def write(self, name: str, script: str) -> None:
        path = self.dir / name
        path.write_text(script, encoding="utf-8", newline="\n")
        path.chmod(0o755)

    def fallthrough(self, name: str, deny_marker: str) -> None:
        """Fake `name` that says "Permission denied" when an argument contains deny_marker."""
        self.write(
            name,
            f"""#!/usr/bin/env bash
echo "{name} $*" >> "{posix(self.log)}"
if [[ "$*" == *{deny_marker}* ]]; then echo "{name}: $*: Permission denied" >&2; exit 1; fi
here="$(cd "$(dirname "${{BASH_SOURCE[0]}}")" && pwd)"
IFS=: read -ra parts <<<"$PATH"
for e in "${{parts[@]}}"; do
  if [ -x "$e/{name}" ] && ! [ "$e/{name}" -ef "$here/{name}" ]; then exec "$e/{name}" "$@"; fi
done
exit 127
""",
        )

    def env(self, extra: Mapping[str, str] | None = None) -> dict[str, str]:
        env = {k: v for k, v in os.environ.items() if k != "AIBW_AGENT"}
        env["PATH"] = str(self.dir) + os.pathsep + env.get("PATH", "")
        env["AIBW_PYTHON"] = sys.executable
        env.pop("AIBW_PROD_ENV_FILE", None)
        for key in (
            "DJANGO_SECRET_KEY",
            "POSTGRES_PASSWORD",
            "AIBW_TOKEN_ENC_KEYS",
            "AIBW_GOOGLE_CLIENT_SECRET",
            "AIBW_GITHUB_CLIENT_SECRET",
        ):
            env.pop(key, None)
        env.update(extra or {})
        return env


def msys(path: str) -> str:
    """C:/x/y -> /c/x/y so the folder can be put on a Git Bash PATH."""
    text = path.replace("\\", "/")
    if len(text) > 2 and text[1] == ":":
        return f"/{text[0].lower()}{text[2:]}"
    return text


def run_script(
    name: str, args: Sequence[str], env: Mapping[str, str], cwd: Path | None = None
) -> subprocess.CompletedProcess[str]:
    """Run an ops script. Git Bash puts /usr/bin and /mingw64/bin before the inherited PATH, so the
    shim folder (first entry of the PATH we pass) is moved to the very front inside bash."""
    assert BASH is not None
    first = str(env.get("PATH", "")).split(os.pathsep)[0]
    shim_dir = msys(first)
    return subprocess.run(
        [
            BASH,
            "-c",
            'export PATH="$1:$PATH"; shift; exec bash "$@"',
            "_",
            shim_dir,
            posix(OPS / name),
            *args,
        ],
        env=dict(env),
        cwd=cwd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        stdin=subprocess.DEVNULL,
        timeout=180,
        check=False,
    )


def make_fake_root(root: Path) -> Path:
    """A throwaway git repository with a passing check_stubs.py; AIBW_ROOT points here."""
    repo = root / "fakeroot"
    (repo / "scripts").mkdir(parents=True)
    for name in ("compose.yaml", "compose.test.yaml", "compose.staging.yaml", "compose.prod.yaml"):
        (repo / name).write_text("services: {}\n", encoding="utf-8")
    (repo / "scripts" / "check_stubs.py").write_text("import sys\nsys.exit(0)\n", encoding="utf-8")
    env = {
        **os.environ,
        "GIT_AUTHOR_NAME": "t",
        "GIT_AUTHOR_EMAIL": "t@example.com",
        "GIT_COMMITTER_NAME": "t",
        "GIT_COMMITTER_EMAIL": "t@example.com",
    }
    for cmd in (["init", "-q"], ["add", "-A"], ["commit", "-q", "-m", "init"], ["tag", "v1"]):
        subprocess.run(["git", "-C", str(repo), *cmd], env=env, check=True, capture_output=True)
    return repo


SECRET_NAMES = (
    "django_secret_key",
    "postgres_password",
    "token_enc_keys",
    "google_client_secret",
    "github_client_secret",
)


def make_staging_env(
    root: Path,
    *,
    plain_secret: str | None = None,
    skip_secret: str | None = None,
    recipient: bool = True,
) -> Path:
    secrets_dir = root / "secrets"
    secrets_dir.mkdir(exist_ok=True)
    for name in SECRET_NAMES:
        if name != skip_secret:
            (secrets_dir / name).write_text("dummy-not-a-secret\n", encoding="utf-8")
    recipient_file = secrets_dir / "backup_age_recipient.txt"
    recipient_file.write_text("age1dummy\n", encoding="utf-8")
    lines = [
        "APP_ENV=STAGING",
        "APP_VERSION=v1",
        "AIBW_VERSION=v1",
        "AIBW_HTTP_PORT=8081",
        f"AIBW_SECRETS_DIR={posix(secrets_dir)}",
    ]
    if recipient:
        lines.append(f"AIBW_BACKUP_AGE_RECIPIENT_FILE={posix(recipient_file)}")
    if plain_secret:
        lines.append(f"{plain_secret}=oops-plain-value")
    path = root / ".env.staging"
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def make_test_env(root: Path, port: int = 18580) -> Path:
    path = root / ".env.test"
    path.write_text(
        f"APP_ENV=TEST\nAPP_VERSION=0.1.0-dev\nAIBW_HTTP_PORT={port}\n", encoding="utf-8"
    )
    return path
