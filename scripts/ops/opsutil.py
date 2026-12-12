#!/usr/bin/env python3
"""Helpers for scripts/ops (MODULE_CONTRACTS 21). Standard library only, no secrets handled.

Sub-commands are called by the bash scripts; every judgement that can be tested without Docker
lives here (backup manifest, retention, backup verification, local-only verdicts).
Exit codes follow 21.4: 0 ok, 2 usage, 3 refused pre-check, 5 verification failed.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import secrets
import shutil
import sys
import tarfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

ENVS = ("TEST", "STAGING", "PROD")
ID_RE = re.compile(r"^[0-9]{8}T[0-9]{6}Z-(test|staging|prod)-[a-f0-9]{8}$")
ENDPOINT_RE = re.compile(r"^(\[[0-9A-Fa-f:.%]*\]|[0-9.]+|\*):[0-9]+$")
IPV4_RE = re.compile(r"\b(\d{1,3}(?:\.\d{1,3}){3})\b")


def now() -> datetime:
    return datetime.now(UTC)


def parse_time(text: str) -> datetime:
    return datetime.fromisoformat(text.replace("Z", "+00:00"))


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_pairs(path: str | None) -> dict[str, str]:
    result: dict[str, str] = {}
    if not path:
        return result
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        if line.strip():
            key, _, value = line.partition("\t")
            result[key.strip()] = value.strip()
    return result


# --- backup ids, manifests ------------------------------------------------------------------


def cmd_new_id(args: argparse.Namespace) -> int:
    stamp = now().strftime("%Y%m%dT%H%M%SZ")
    print(f"{stamp}-{args.env.lower()}-{secrets.token_hex(4)}")
    return 0


def cmd_tar_count(args: argparse.Namespace) -> int:
    with tarfile.open(args.file) as tar:
        print(sum(1 for m in tar.getmembers() if m.isfile()))
    return 0


def _file_info(directory: Path, name: str | None) -> dict[str, Any] | None:
    if not name:
        return None
    path = directory / name
    return {"file": name, "size_bytes": path.stat().st_size, "sha256": sha256_file(path)}


def cmd_manifest(args: argparse.Namespace) -> int:
    """Write manifest.json and SHA256SUMS into --dir (also for FAILED backups)."""
    directory = Path(args.dir)
    database = _file_info(directory, args.db_file)
    if database:
        database.update({"format": "pg_dump-custom", "pg_version": args.pg_version or "unknown"})
    data = _file_info(directory, args.data_file)
    if data:
        data["file_count"] = int(args.data_count or 0)
    failed = args.state == "FAILED"
    manifest: dict[str, Any] = {
        "format_version": 1,
        "backup_id": args.backup_id,
        "environment": args.env,
        "state": args.state,
        "started_at": args.started,
        "finished_at": now().isoformat(),
        "app_version": args.app_version or "unknown",
        "git_commit": args.commit or None,
        "images": {"backend": args.image_backend or None, "frontend": args.image_frontend or None},
        "database": database,
        "data": data,
        "encryption": {
            "method": args.encryption,
            "recipient_fingerprint": args.fingerprint or None,
        },
        "location_label": args.label,
        "row_counts": {k: int(v) for k, v in read_pairs(args.row_counts).items()},
        "migrations": read_pairs(args.migrations),
        "error": (
            {
                "step": args.error_step or "unknown",
                "code": args.error_code or "BACKUP_FAILED",
                "message": (args.error_message or "backup step failed")[:500],
            }
            if failed
            else None
        ),
    }
    (directory / "manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    lines = [f"{info['sha256']}  {info['file']}" for info in (database, data) if info]
    (directory / "SHA256SUMS").write_text("".join(f"{x}\n" for x in lines), encoding="utf-8")
    return 0


# --- listing and retention ------------------------------------------------------------------


def _load_backups(root: Path) -> list[tuple[Path, dict[str, Any]]]:
    found: list[tuple[Path, dict[str, Any]]] = []
    if not root.is_dir():
        return found
    for child in sorted(root.iterdir()):
        manifest = child / "manifest.json"
        if child.is_dir() and ID_RE.fullmatch(child.name) and manifest.is_file():
            try:
                found.append((child, json.loads(manifest.read_text(encoding="utf-8"))))
            except ValueError:
                continue
    return found


def _finished(manifest: dict[str, Any]) -> datetime:
    return parse_time(manifest.get("finished_at") or manifest["started_at"])


def cmd_latest_backup(args: argparse.Namespace) -> int:
    """Print the newest SUCCESS backup id (finished within --max-age seconds). Exit 1 if none."""
    good = [(d, m) for d, m in _load_backups(Path(args.root)) if m.get("state") == "SUCCESS"]
    if not good:
        return 1
    directory, manifest = max(good, key=lambda item: _finished(item[1]))
    age = (now() - _finished(manifest)).total_seconds()
    if args.max_age is not None and age > args.max_age:
        return 1
    size = sum(f.stat().st_size for f in directory.iterdir() if f.is_file())
    print(f"{manifest['backup_id']}\t{int(age)}\t{size}")
    return 0


def plan_retention(
    backups: list[tuple[Path, dict[str, Any]]], at: datetime
) -> tuple[list[Path], list[Path]]:
    """Return (keep, delete): 7 newest SUCCESS + newest SUCCESS of each of the last 4 ISO weeks.

    The newest SUCCESS is always kept. FAILED directories are deleted after 7 days.
    """
    success = sorted(
        ((d, m) for d, m in backups if m.get("state") == "SUCCESS"),
        key=lambda item: _finished(item[1]),
        reverse=True,
    )
    keep: set[Path] = {d for d, _ in success[:7]}
    weeks: list[tuple[int, int]] = []
    for directory, manifest in success:
        iso = _finished(manifest).isocalendar()
        week = (iso.year, iso.week)
        if week not in weeks:
            weeks.append(week)
            if len(weeks) <= 4:
                keep.add(directory)
    delete: list[Path] = []
    for directory, manifest in backups:
        if directory in keep:
            continue
        if manifest.get("state") == "SUCCESS":
            delete.append(directory)
        elif at - _finished(manifest) > timedelta(days=7):
            delete.append(directory)
        else:
            keep.add(directory)
    return sorted(keep), sorted(delete)


def cmd_retention(args: argparse.Namespace) -> int:
    root = Path(args.root).resolve()
    keep, delete = plan_retention(_load_backups(root), parse_time(args.now) if args.now else now())
    for directory in delete:
        resolved = directory.resolve()
        if resolved.parent != root or not ID_RE.fullmatch(resolved.name):
            print(f"skip (outside backup root): {directory.name}", file=sys.stderr)
            continue
        if args.apply:
            shutil.rmtree(resolved)
            print(f"deleted {resolved.name}")
        else:
            print(f"would delete {resolved.name}")
    print(f"kept {len(keep)}")
    return 0


# --- restore pre-check ----------------------------------------------------------------------


def verify_backup(directory: Path, target: dict[str, str] | None) -> list[str]:
    errors: list[str] = []
    manifest_path = directory / "manifest.json"
    sums_path = directory / "SHA256SUMS"
    if not manifest_path.is_file() or not sums_path.is_file():
        return ["manifest.json or SHA256SUMS is missing"]
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("format_version") != 1:
        errors.append("manifest.format_version is not 1")
    if manifest.get("state") != "SUCCESS":
        errors.append("backup state is not SUCCESS")
    for line in sums_path.read_text(encoding="utf-8").splitlines():
        digest, _, name = line.partition("  ")
        path = directory / name
        if not name or "/" in name or "\\" in name or not path.is_file():
            errors.append(f"SHA256SUMS lists a missing file: {name or '?'}")
        elif sha256_file(path) != digest:
            errors.append(f"checksum mismatch: {name}")
    if target is not None:
        for app, last in (manifest.get("migrations") or {}).items():
            if app in target and last > target[app]:
                errors.append(f"backup schema is newer than the target image ({app}: {last})")
            elif app not in target:
                errors.append(f"backup has migrations of an app unknown to the target ({app})")
    return errors


def cmd_verify_backup(args: argparse.Namespace) -> int:
    target = (
        json.loads(Path(args.target_migrations).read_text("utf-8-sig"))
        if args.target_migrations
        else None
    )
    errors = verify_backup(Path(args.dir), target)
    for error in errors:
        print(f"refused: {error}", file=sys.stderr)
    return 3 if errors else 0


# --- runtime health ------------------------------------------------------------------------


def cmd_check_health(args: argparse.Namespace) -> int:
    try:
        body = json.load(sys.stdin)
    except ValueError:
        print("health: response is not JSON", file=sys.stderr)
        return 5
    problems = []
    if body.get("environment") != args.env:
        problems.append(f"environment {body.get('environment')!r} != {args.env!r}")
    if args.version and body.get("version") != args.version:
        problems.append(f"version {body.get('version')!r} != {args.version!r}")
    for problem in problems:
        print(f"health: {problem}", file=sys.stderr)
    return 5 if problems else 0


# --- local-only verdicts (21.3) -------------------------------------------------------------


def _json_lines(text: str) -> list[dict[str, Any]]:
    text = text.strip()
    if not text:
        return []
    if text.startswith("["):
        return list(json.loads(text))
    return [json.loads(line) for line in text.splitlines() if line.strip()]


def judge_publish(ps: list[dict[str, Any]], port: int) -> tuple[bool, str]:
    publishers = []
    for row in ps:
        for pub in row.get("Publishers") or []:
            if pub.get("PublishedPort"):
                publishers.append((row.get("Service"), pub.get("URL"), pub.get("PublishedPort")))
    expected = {("frontend", "127.0.0.1", port)}
    seen = {(s, u, p) for s, u, p in publishers}
    ok = seen == expected
    return ok, f"published={sorted(seen, key=str)}"


def judge_bindings(inspected: list[dict[str, Any]], port: int) -> tuple[bool, str]:
    problems = []
    frontend_seen = False
    for item in inspected:
        service = (item.get("Config", {}).get("Labels") or {}).get("com.docker.compose.service")
        bindings = (item.get("HostConfig") or {}).get("PortBindings") or {}
        hosts = [b for binds in bindings.values() for b in (binds or [])]
        if service == "frontend":
            frontend_seen = True
            if not hosts:
                problems.append("frontend has no port binding")
            for b in hosts:
                if b.get("HostIp") != "127.0.0.1":
                    problems.append(f"frontend HostIp={b.get('HostIp')!r}")
                if str(b.get("HostPort")) != str(port):
                    problems.append(f"frontend HostPort={b.get('HostPort')!r}")
        elif hosts:
            problems.append(f"{service} publishes a port")
    if not frontend_seen:
        problems.append("frontend container not found")
    return not problems, "; ".join(problems) or "frontend 127.0.0.1 only"


def judge_listen(netstat: str, port: int) -> tuple[bool, str]:
    addrs = []
    for line in netstat.splitlines():
        parts = line.split()
        if len(parts) >= 4 and parts[0].upper().startswith("TCP") and "LISTEN" in line.upper():
            local = next((p for p in parts[1:] if ENDPOINT_RE.fullmatch(p)), "")
            if local and local.rsplit(":", 1)[-1] == str(port):
                addrs.append(local)
    if not addrs:
        return False, f"nothing is listening on port {port}"
    bad = [a for a in addrs if not a.startswith("127.0.0.1:")]
    return not bad, f"listen={addrs}"


def lan_addresses(text: str) -> list[str]:
    found: list[str] = []
    for match in IPV4_RE.findall(text):
        octets = [int(o) for o in match.split(".")]
        if any(o > 255 for o in octets) or octets[0] in (0, 127) or octets[0] >= 224:
            continue
        if octets[0] == 169 and octets[1] == 254:  # link-local
            continue
        if match.endswith(".255") or match.startswith("255."):  # masks, broadcast
            continue
        if match not in found:
            found.append(match)
    return found


def cmd_local_only(args: argparse.Namespace) -> int:
    ps = _json_lines(Path(args.ps).read_text(encoding="utf-8"))
    inspected = _json_lines(Path(args.inspect).read_text(encoding="utf-8"))
    netstat = Path(args.netstat).read_text(encoding="utf-8", errors="replace")
    checks = {
        "compose_ps_publish": judge_publish(ps, args.port),
        "docker_inspect_port_bindings": judge_bindings(inspected, args.port),
        "host_listen_address": judge_listen(netstat, args.port),
    }
    failed = False
    for name, (ok, detail) in checks.items():
        failed |= not ok
        print(json.dumps({"check": name, "status": "PASS" if ok else "FAIL", "detail": detail}))
    return 5 if failed else 0


def cmd_lan_addrs(args: argparse.Namespace) -> int:
    for address in lan_addresses(sys.stdin.read()):
        print(address)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("new-id")
    p.add_argument("--env", required=True, choices=ENVS)
    p.set_defaults(func=cmd_new_id)

    p = sub.add_parser("tar-count")
    p.add_argument("file")
    p.set_defaults(func=cmd_tar_count)

    p = sub.add_parser("manifest")
    for name in (
        "dir",
        "backup-id",
        "state",
        "started",
        "app-version",
        "commit",
        "image-backend",
        "image-frontend",
        "db-file",
        "pg-version",
        "data-file",
        "data-count",
        "fingerprint",
        "label",
        "row-counts",
        "migrations",
        "error-step",
        "error-code",
        "error-message",
    ):
        p.add_argument(f"--{name}", default=None)
    p.add_argument("--env", required=True, choices=ENVS)
    p.add_argument("--encryption", default="NONE", choices=("NONE", "AGE"))
    p.set_defaults(func=cmd_manifest)

    p = sub.add_parser("latest-backup")
    p.add_argument("--root", required=True)
    p.add_argument("--max-age", type=float, default=None)
    p.set_defaults(func=cmd_latest_backup)

    p = sub.add_parser("retention")
    p.add_argument("--root", required=True)
    p.add_argument("--apply", action="store_true")
    p.add_argument("--now", default=None)
    p.set_defaults(func=cmd_retention)

    p = sub.add_parser("verify-backup")
    p.add_argument("dir")
    p.add_argument("--target-migrations", default=None)
    p.set_defaults(func=cmd_verify_backup)

    p = sub.add_parser("check-health")
    p.add_argument("--env", required=True, choices=ENVS)
    p.add_argument("--version", default=None)
    p.set_defaults(func=cmd_check_health)

    p = sub.add_parser("local-only")
    p.add_argument("--ps", required=True)
    p.add_argument("--inspect", required=True)
    p.add_argument("--netstat", required=True)
    p.add_argument("--port", type=int, required=True)
    p.set_defaults(func=cmd_local_only)

    p = sub.add_parser("lan-addrs")
    p.set_defaults(func=cmd_lan_addrs)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return int(args.func(args))
    except (OSError, ValueError, KeyError) as exc:
        print(f"opsutil: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 4


if __name__ == "__main__":
    sys.exit(main())
