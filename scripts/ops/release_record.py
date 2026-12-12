#!/usr/bin/env python3
"""Release record helper (MODULE_CONTRACTS 21.7): docs/ops/releases/<version>.json.

The record holds no secrets and no paths. Sub-commands:
  init <version> --commit <sha>      create the skeleton (fails if it exists)
  get <version> <dotted.key>         print a value (JSON for objects), exit 1 if missing
  set <version> <dotted.key> <json>  set a value (JSON literal or plain string)
  verify-image <version> <backend|frontend> <image id>   exit 3 when the ID differs
  require-staging <version>          exit 3 unless staging.verified is true
  staging-build <version> --commit <sha> --backend <id> --frontend <id>
                                     record a STAGING build (creates the record if missing). A
                                     redeploy of the same version records the new commit, and when
                                     an image ID changes it clears the earlier STAGING sign-off:
                                     PROD trusts the sign-off for exactly these images.
Set AIBW_RELEASES_DIR to use another folder (tests).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
VERSION_RE = re.compile(r"^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$")
IMAGE_RE = re.compile(r"^sha256:[a-f0-9]{64}$")


def releases_dir() -> Path:
    return Path(os.environ.get("AIBW_RELEASES_DIR") or ROOT / "docs" / "ops" / "releases")


def path_for(version: str) -> Path:
    if not VERSION_RE.fullmatch(version):
        raise SystemExit(f"invalid version: {version!r}")
    return releases_dir() / f"{version}.json"


def skeleton(version: str, commit: str) -> dict[str, Any]:
    return {
        "version": version,
        "git_commit": commit,
        "image_ids": {"backend": None, "frontend": None},
        "migrations": {"from": None, "to": None, "reversible": True},
        "checks": {},
        "staging": {"deployed_at": None, "verified": False, "verified_by": None},
        "prod": {"approved_by": None, "deployed_at": None, "backup_id": None, "result": None},
        "unverified": [],
    }


def load(version: str) -> dict[str, Any]:
    path = path_for(version)
    if not path.is_file():
        raise SystemExit(f"release record not found: {path.name}")
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise SystemExit("release record is not an object")
    return data


def save(version: str, data: dict[str, Any]) -> None:
    path = path_for(version)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def dig(data: dict[str, Any], dotted: str) -> Any:
    node: Any = data
    for part in dotted.split("."):
        if not isinstance(node, dict) or part not in node:
            raise KeyError(dotted)
        node = node[part]
    return node


def record_staging_build(version: str, commit: str, backend: str, frontend: str) -> int:
    for which, image_id in (("backend", backend), ("frontend", frontend)):
        if not IMAGE_RE.fullmatch(image_id):
            print(f"invalid {which} image ID", file=sys.stderr)
            return 2
    data = load(version) if path_for(version).exists() else skeleton(version, commit)
    images = data.get("image_ids") or {}
    if (images.get("backend"), images.get("frontend")) != (backend, frontend):
        staging = data.setdefault("staging", {})
        if staging.get("verified"):
            print(f"{version}: images changed, STAGING sign-off cleared", file=sys.stderr)
        staging["verified"] = False
        staging["verified_by"] = None
    data["git_commit"] = commit
    data["image_ids"] = {"backend": backend, "frontend": frontend}
    save(version, data)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("init")
    p.add_argument("version")
    p.add_argument("--commit", required=True)
    p = sub.add_parser("get")
    p.add_argument("version")
    p.add_argument("key")
    p = sub.add_parser("set")
    p.add_argument("version")
    p.add_argument("key")
    p.add_argument("value")
    p = sub.add_parser("verify-image")
    p.add_argument("version")
    p.add_argument("which", choices=("backend", "frontend"))
    p.add_argument("image_id")
    p = sub.add_parser("require-staging")
    p.add_argument("version")
    p = sub.add_parser("staging-build")
    p.add_argument("version")
    p.add_argument("--commit", required=True)
    p.add_argument("--backend", required=True)
    p.add_argument("--frontend", required=True)
    args = parser.parse_args(argv)

    if args.cmd == "staging-build":
        return record_staging_build(args.version, args.commit, args.backend, args.frontend)

    if args.cmd == "init":
        if path_for(args.version).exists():
            print("release record already exists", file=sys.stderr)
            return 3
        save(args.version, skeleton(args.version, args.commit))
        return 0
    data = load(args.version)
    if args.cmd == "get":
        try:
            value = dig(data, args.key)
        except KeyError:
            return 1
        print(value if isinstance(value, str) else json.dumps(value))
        return 0
    if args.cmd == "set":
        try:
            value = json.loads(args.value)
        except ValueError:
            value = args.value
        node = data
        *parents, last = args.key.split(".")
        for part in parents:
            node = node.setdefault(part, {})
        node[last] = value
        save(args.version, data)
        return 0
    if args.cmd == "verify-image":
        recorded = (data.get("image_ids") or {}).get(args.which)
        if not recorded or not IMAGE_RE.fullmatch(str(recorded)):
            print(f"no {args.which} image ID recorded for {args.version}", file=sys.stderr)
            return 3
        if recorded != args.image_id:
            print(f"{args.which} image ID differs from the release record", file=sys.stderr)
            return 3
        return 0
    if args.cmd == "require-staging":
        if (data.get("staging") or {}).get("verified") is not True:
            print(f"{args.version} is not verified on STAGING", file=sys.stderr)
            return 3
        return 0
    return 2


if __name__ == "__main__":
    sys.exit(main())
