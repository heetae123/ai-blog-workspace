#!/usr/bin/env bash
# Run every local check of sub-project B (RAG lab). Usage: scripts/check_rag.sh [--audit]
# Needs: rag/.venv  (cd rag && python -m venv .venv && .venv/bin/pip install -e ".[dev,api,pdf]")
#        Node 22    (only for tests/test_screen.py, which is skipped without it)
# Independent of scripts/check.sh: no database, nothing from backend/.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [ -x "$ROOT/rag/.venv/Scripts/python.exe" ]; then PY="$ROOT/rag/.venv/Scripts/python.exe"; else PY="$ROOT/rag/.venv/bin/python"; fi
if [ ! -x "$PY" ]; then echo "rag/.venv is missing; see the header of this script" >&2; exit 1; fi
AUDIT=0; [ "${1:-}" = "--audit" ] && AUDIT=1
export PYTHONIOENCODING=utf-8

step() { printf '\n== %s\n' "$1"; }
cd "$ROOT/rag"

step "rag: ruff, mypy, pytest"
"$PY" -m ruff check .
"$PY" -m ruff format --check .
"$PY" -m mypy
"$PY" -m pytest -q -p no:cacheprovider

step "rag: every example experiment end to end (throwaway data folder)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
for f in examples/experiments/*.toml; do
  "$PY" -m aibw_rag.cli --data-dir "$TMP/var" run "$f" > "$TMP/last.log" 2>&1 || { cat "$TMP/last.log"; exit 1; }
  printf 'ok  %s\n' "$f"
done
"$PY" -m aibw_rag.cli --data-dir "$TMP/var" compare

step "rag: the same on questions the rules were not made with (examples/eval/qa-unseen.jsonl)"
for f in examples/experiments/unseen/*.toml; do
  "$PY" -m aibw_rag.cli --data-dir "$TMP/unseen" run "$f" > "$TMP/last.log" 2>&1 || { cat "$TMP/last.log"; exit 1; }
  printf 'ok  %s\n' "$f"
done
"$PY" -m aibw_rag.cli --data-dir "$TMP/unseen" compare

if [ "$AUDIT" = 1 ]; then
  step "rag: dependency audit (high+ blocks release)"
  "$PY" -m pip_audit --skip-editable
  "$PY" -m pip_audit -r requirements-service.txt
fi

printf '\nRAG CHECKS PASSED\n'
