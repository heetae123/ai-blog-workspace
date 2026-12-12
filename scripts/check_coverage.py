#!/usr/bin/env python3
"""Coverage judgement (MODULE_CONTRACTS 21.9, AUD-P2-19). Standard library only.

Inputs: ``coverage json`` output of the backend (``--backend``) and, when Vitest v8 coverage exists,
its ``coverage-summary.json`` (``--frontend``). Files are split into the 90% group (storage,
recovery, authentication, permissions) and the 80% group (everything else); each group's line total
must reach its threshold and no app (module) may be below 70%. Without ``--enforce`` the report is
printed and the exit code is 0 (use it until a baseline is measured); with ``--enforce`` a miss
exits 1.

The frontend glob list is a proposal that needs review by the A01/A02/A10 owners (21.9).
"""

from __future__ import annotations

import argparse
import fnmatch
import json
import sys
from pathlib import Path
from typing import Any

THRESHOLD_STRICT = 90.0
THRESHOLD_GENERAL = 80.0
THRESHOLD_APP = 70.0

EXCLUDE = (
    "*/migrations/*",
    "*/tests/*",
    "tests/*",
    "*/__tests__/*",
    "*.test.*",
    "*.spec.*",
    "manage.py",
    "config/asgi.py",
    "config/wsgi.py",
    "*.d.ts",
    "*/registration.ts",
    "*/node_modules/*",
)
STRICT_BACKEND = (
    "apps/accounts/*",
    "apps/jobs/*",
    "apps/posts/*",
    "apps/drive/*",
    "apps/adminops/permissions*",
)
STRICT_FRONTEND = (  # proposal: owners confirm the exact files
    "frontend/src/modules/a02/*autosave*",
    "frontend/src/modules/a02/*recover*",
    "frontend/src/modules/a02/*buffer*",
    "frontend/src/modules/a10/*session*",
    "frontend/src/modules/a10/*csrf*",
    "frontend/src/modules/a01/*leave*",
    "frontend/src/modules/a01/*beforeunload*",
)


def norm(path: str) -> str:
    text = path.replace("\\", "/")
    for marker in ("/backend/", "/frontend/", "/packages/"):
        if marker in text:
            return (
                text.split(marker, 1)[1]
                if marker == "/backend/"
                else text[text.index(marker) + 1 :]
            )
    return text


def excluded(path: str) -> bool:
    return any(fnmatch.fnmatch(path, pattern) for pattern in EXCLUDE)


def app_of(path: str) -> str:
    parts = path.split("/")
    if parts[0] == "apps" and len(parts) > 1:
        return f"backend:{parts[1]}"
    if parts[0] == "shared":
        return "backend:shared"
    if parts[0] == "frontend" and len(parts) > 3 and parts[2] == "modules":
        return f"frontend:{parts[3]}"
    return f"{parts[0]}:{parts[1] if len(parts) > 1 else '-'}"


def load_backend(path: Path) -> dict[str, tuple[int, int]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    result: dict[str, tuple[int, int]] = {}
    for name, info in data.get("files", {}).items():
        summary = info["summary"]
        result[norm(name)] = (int(summary["covered_lines"]), int(summary["num_statements"]))
    return result


def load_frontend(path: Path) -> dict[str, tuple[int, int]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    result: dict[str, tuple[int, int]] = {}
    for name, info in data.items():
        if name == "total":
            continue
        result[norm(name)] = (int(info["lines"]["covered"]), int(info["lines"]["total"]))
    return result


def evaluate(files: dict[str, tuple[int, int]]) -> dict[str, Any]:
    groups = {"strict": [0, 0], "general": [0, 0]}
    apps: dict[str, list[int]] = {}
    for path, (covered, total) in files.items():
        if excluded(path) or total == 0:
            continue
        strict = any(fnmatch.fnmatch(path, p) for p in STRICT_BACKEND + STRICT_FRONTEND)
        group = groups["strict" if strict else "general"]
        group[0] += covered
        group[1] += total
        app = apps.setdefault(app_of(path), [0, 0])
        app[0] += covered
        app[1] += total

    def pct(pair: list[int]) -> float | None:
        return round(100.0 * pair[0] / pair[1], 2) if pair[1] else None

    report: dict[str, Any] = {
        "strict": pct(groups["strict"]),
        "general": pct(groups["general"]),
        "apps": {name: pct(pair) for name, pair in sorted(apps.items())},
        "failures": [],
    }
    if report["strict"] is not None and report["strict"] < THRESHOLD_STRICT:
        report["failures"].append(f"90% group at {report['strict']}%")
    if report["general"] is not None and report["general"] < THRESHOLD_GENERAL:
        report["failures"].append(f"80% group at {report['general']}%")
    for name, value in report["apps"].items():
        if value is not None and value < THRESHOLD_APP:
            report["failures"].append(f"{name} at {value}% (< {THRESHOLD_APP:.0f}%)")
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backend", type=Path, help="coverage.json from `coverage json`")
    parser.add_argument("--frontend", type=Path, help="Vitest coverage-summary.json")
    parser.add_argument("--enforce", action="store_true", help="exit 1 when a threshold is missed")
    args = parser.parse_args(argv)
    if not args.backend and not args.frontend:
        parser.error("give --backend and/or --frontend")
    files: dict[str, tuple[int, int]] = {}
    if args.backend:
        files.update(load_backend(args.backend))
    if args.frontend:
        files.update(load_frontend(args.frontend))
    report = evaluate(files)
    print(json.dumps(report, indent=2))
    if report["failures"]:
        print("coverage below target: " + "; ".join(report["failures"]), file=sys.stderr)
        return 1 if args.enforce else 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
