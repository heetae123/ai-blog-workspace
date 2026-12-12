#!/usr/bin/env bash
# verify_isolation.sh [--prod-env-file FILE] [--secrets-dir DIR] [--backup-dir DIR] [--token-keys-file FILE]
#                     (MODULE_CONTRACTS 21.3, INT-21)
#
# Run it from the DEVELOPMENT Windows account. It only reads and tries to be denied; it changes
# nothing (an accidental probe file is removed at once and counted as FAIL):
#   - PROD env file, secrets folder, backup folder and token key file must be unreadable
#   - a probe file cannot be created in the secrets and backup folders
#   - this account's Docker engine must not show PROD containers, volumes or compose projects
#   - the PROD database cannot be reached through `docker exec`
# Output: PASS/FAIL per item; any FAIL (or an item that cannot prove denial) -> exit 5.
# Paths default to AIBW_PROD_ENV_FILE / AIBW_PROD_SECRETS_DIR / AIBW_PROD_BACKUP_DIR /
# AIBW_PROD_TOKEN_KEYS_FILE. Without them nothing can be tested: exit 3.
# CAVEAT: if PROD does not exist yet, the Docker items pass vacuously. Run this again after the
# operator account has started PROD, and compare `docker context show` / `docker info` with the
# operator's engine to confirm the engines really are separate (user decision (가)/(나)/(다)).
# This script does not stop or delete anything; PROD itself is never touched.
set -euo pipefail
# shellcheck source=./common.sh
# shellcheck source=common.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }

ENV_FILE_P="${AIBW_PROD_ENV_FILE:-}"; SECRETS_P="${AIBW_PROD_SECRETS_DIR:-}"
BACKUP_P="${AIBW_PROD_BACKUP_DIR:-}"; KEYS_P="${AIBW_PROD_TOKEN_KEYS_FILE:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --prod-env-file) [ $# -ge 2 ] || die 2 "$1 needs a value"; ENV_FILE_P="$2"; shift 2 ;;
    --secrets-dir) [ $# -ge 2 ] || die 2 "$1 needs a value"; SECRETS_P="$2"; shift 2 ;;
    --backup-dir) [ $# -ge 2 ] || die 2 "$1 needs a value"; BACKUP_P="$2"; shift 2 ;;
    --token-keys-file) [ $# -ge 2 ] || die 2 "$1 needs a value"; KEYS_P="$2"; shift 2 ;;
    *) die 2 "unknown argument: $1 (see --help)" ;;
  esac
done
[ -n "$ENV_FILE_P$SECRETS_P$BACKUP_P$KEYS_P" ] || die 3 "no PROD paths given; nothing can be verified"

FAILED=0
result() { # result <item> <PASS|FAIL> <detail>
  printf '{"item":"%s","status":"%s","detail":"%s"}\n' "$1" "$2" "$3"
  [ "$2" = PASS ] || FAILED=1
}

denied_text() { grep -qiE 'permission denied|access is denied|operation not permitted|not permitted' <<<"$1"; }

probe_read() { # probe_read <item> <path> <file|dir>
  local item="$1" path="$2" kind="$3" out rc=0
  [ -n "$path" ] || return 0
  if [ "$kind" = dir ]; then out="$(ls -- "$path" 2>&1 >/dev/null)" || rc=$?; else out="$(cat -- "$path" 2>&1 >/dev/null)" || rc=$?; fi
  if [ "$rc" = 0 ]; then
    result "$item" FAIL "readable by this account"
  elif denied_text "$out"; then
    result "$item" PASS "access denied"
  else
    result "$item" FAIL "not readable but not proven denied (path hidden or missing): cannot confirm the ACL"
  fi
}

probe_create() { # probe_create <item> <dir>
  local item="$1" dir="$2" probe
  [ -n "$dir" ] || return 0
  probe="$dir/.aibw_isolation_probe_$$"
  if touch -- "$probe" 2>/dev/null; then
    rm -f -- "$probe"
    result "$item" FAIL "a file could be created (removed again)"
  else
    result "$item" PASS "cannot create files"
  fi
}

probe_read prod_env_file_read "$ENV_FILE_P" file
probe_read prod_secrets_dir_read "$SECRETS_P" dir
probe_read prod_backup_dir_read "$BACKUP_P" dir
probe_read prod_token_keys_read "$KEYS_P" file
probe_create prod_secrets_dir_write "$SECRETS_P"
probe_create prod_backup_dir_write "$BACKUP_P"

# Docker engine of THIS account: PROD must be invisible or the engine unreachable.
if out="$(docker ps -a --format '{{.Names}}' 2>&1)"; then
  if grep -q '^aibw-prod' <<<"$out"; then
    result docker_ps_hides_prod FAIL "PROD containers are visible to this account's Docker engine"
  else
    result docker_ps_hides_prod PASS "no PROD containers visible (vacuous when PROD does not exist yet)"
  fi
else
  result docker_ps_hides_prod PASS "docker engine not reachable or denied for this account"
fi
if docker volume inspect aibw-prod_db-data >/dev/null 2>&1; then
  result docker_volume_hidden FAIL "volume aibw-prod_db-data is visible"
else
  result docker_volume_hidden PASS "volume not visible"
fi
if out="$(docker compose -p aibw-prod ps -q 2>/dev/null)" && [ -n "$out" ]; then
  result compose_project_hidden FAIL "compose project aibw-prod is visible"
else
  result compose_project_hidden PASS "compose project not visible"
fi
if docker exec aibw-prod-db-1 true >/dev/null 2>&1; then
  result prod_db_exec_denied FAIL "docker exec into the PROD database container works"
else
  result prod_db_exec_denied PASS "cannot exec into the PROD database container"
fi

printf 'engine identity (compare with the operator account): context=%s\n' "$(docker context show 2>/dev/null || echo unknown)"
if [ "$FAILED" = 1 ]; then die 5 "verify_isolation FAILED: do not create PROD yet"; fi
printf 'verify_isolation: all given items passed (real two-account run is the user'"'"'s INT-21 evidence)\n'
