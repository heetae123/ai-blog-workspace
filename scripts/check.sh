#!/usr/bin/env bash
# Run every local check. Usage: scripts/check.sh [--audit]
# Needs: backend/.venv (pip install -r backend/requirements-dev.txt), frontend/node_modules,
# packages/converter/node_modules (npm ci),
# and a TEST PostgreSQL reachable with the POSTGRES_* variables (backend/conftest.py defaults).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [ -x "$ROOT/backend/.venv/Scripts/python.exe" ]; then PY="$ROOT/backend/.venv/Scripts/python.exe"; else PY="$ROOT/backend/.venv/bin/python"; fi
AUDIT=0; [ "${1:-}" = "--audit" ] && AUDIT=1

# Test-only defaults (same as backend/conftest.py) so manage.py and mypy can load settings.
export APP_ENV="${APP_ENV:-TEST}"
export DJANGO_SECRET_KEY="${DJANGO_SECRET_KEY:-test-only-not-a-secret}"
export POSTGRES_HOST="${POSTGRES_HOST:-127.0.0.1}" POSTGRES_PORT="${POSTGRES_PORT:-55480}"
export POSTGRES_DB="${POSTGRES_DB:-aibw_test}" POSTGRES_USER="${POSTGRES_USER:-aibw_test}"
export POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-aibw-test-only}"
# Test-only Fernet key (base64 of a fixed 32-byte string; not a secret).
export AIBW_TOKEN_ENC_KEYS="${AIBW_TOKEN_ENC_KEYS:-YWlidy10ZXN0LW9ubHktZmVybmV0LWtleS0wMDAwMDA=}"
export AIBW_EXTERNAL_MODE="${AIBW_EXTERNAL_MODE:-fake}"

step() { printf '\n== %s\n' "$1"; }

step "contract: static checks"
"$PY" -m pip install -q -r "$ROOT/tests/contract/requirements.txt"
"$PY" -m pytest -q "$ROOT/tests/contract" -p no:cacheprovider

step "stub markers (TEST mode lists only)"
"$PY" "$ROOT/scripts/check_stubs.py" --mode test

step "converter (A04): typecheck, test, build (backend CLI and frontend alias use dist/)"
cd "$ROOT/packages/converter"
npm run typecheck
npm run test
npm run build

step "backend: ruff, mypy, migrations, pytest"
cd "$ROOT/backend"
"$PY" -m ruff check .
"$PY" -m ruff format --check .
"$PY" -m mypy .
"$PY" manage.py makemigrations --check --dry-run
"$PY" -m pytest -q

step "frontend: typecheck, lint, test, build"
cd "$ROOT/frontend"
npm run typecheck
npm run lint
npm run test
npm run build

if [ "$AUDIT" = 1 ]; then
  step "dependency audit (high+ blocks release)"
  "$PY" -m pip_audit -r "$ROOT/backend/requirements.txt" -r "$ROOT/tests/contract/requirements.txt"
  npm audit --audit-level=high
  (cd "$ROOT/packages/converter" && npm audit --audit-level=high)
fi

printf '\nALL CHECKS PASSED\n'
