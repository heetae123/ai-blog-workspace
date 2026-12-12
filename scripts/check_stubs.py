"""Find STUB: markers in production code paths (MODULE_CONTRACTS section 7).

--mode test     list markers, exit 0
--mode staging  exit 1 when any marker exists (stubs must be gone before STAGING)
Test-only fakes under tests/, __tests__/ or *.test.* files are not counted.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCAN = [ROOT / "backend", ROOT / "frontend" / "src"]
SKIP_DIRS = {".venv", "node_modules", "dist", "__pycache__", "tests", "__tests__", "migrations"}
SUFFIXES = {".py", ".ts", ".tsx", ".js", ".jsx"}
SELF = Path(__file__).resolve()
MARKER = re.compile(r"\bSTUB:")  # any comment style: #, //, /* */, {/* */}, docstrings


def find() -> list[str]:
    hits: list[str] = []
    for base in SCAN:
        if not base.exists():
            continue
        for path in base.rglob("*"):
            if path.suffix not in SUFFIXES or SKIP_DIRS & set(path.relative_to(ROOT).parts):
                continue
            if ".test." in path.name or path.name.startswith("test_") or path == SELF:
                continue
            for n, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
                if MARKER.search(line):
                    hits.append(f"{path.relative_to(ROOT).as_posix()}:{n}: {line.strip()}")
    return hits


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["test", "staging"], default="test")
    args = parser.parse_args()
    hits = find()
    for h in hits:
        print(h)
    print(f"stub markers: {len(hits)} (mode={args.mode})")
    return 1 if args.mode == "staging" and hits else 0


if __name__ == "__main__":
    sys.exit(main())
