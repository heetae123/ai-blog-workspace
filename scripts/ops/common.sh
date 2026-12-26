#!/usr/bin/env bash
# Shared helpers for scripts/ops/*.sh (MODULE_CONTRACTS 21.4). Source it; do not execute it.
# Exit codes: 0 ok, 2 usage, 3 pre-check refused, 4 step failed, 5 verification failed.
# shellcheck shell=bash

OPS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AIBW_ROOT="${AIBW_ROOT:-$(cd "$OPS_DIR/../.." && pwd)}"
export AIBW_RELEASES_DIR="${AIBW_RELEASES_DIR:-$AIBW_ROOT/docs/ops/releases}"

# Plain secret values that must never reach STAGING/PROD (they must be *_FILE secrets, 21.2).
PLAIN_SECRET_KEYS=(DJANGO_SECRET_KEY POSTGRES_PASSWORD AIBW_TOKEN_ENC_KEYS AIBW_GOOGLE_CLIENT_SECRET AIBW_GITHUB_CLIENT_SECRET)
SECRET_FILES=(django_secret_key postgres_password token_enc_keys google_client_secret github_client_secret)

ENV=""
EXECUTE=0
OPERATOR_FLAG=0
CONFIRM=""

die() { # die <code> <message>
  local code="$1"; shift
  printf 'error: %s\n' "$*" >&2
  exit "$code"
}

now_utc() { date -u +%Y-%m-%dT%H:%M:%SZ; }

step() { # step <name> <status>   one JSON line per step, never with values from env files
  printf '{"step":"%s","status":"%s","at":"%s"}\n' "$1" "$2" "$(now_utc)"
}

find_python() {
  local candidate
  for candidate in "${AIBW_PYTHON:-}" python3 python; do
    [ -n "$candidate" ] || continue
    if "$candidate" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' >/dev/null 2>&1; then
      PY="$candidate"
      return 0
    fi
  done
  die 3 "python 3.9+ not found (set AIBW_PYTHON)"
}
find_python

opsutil() { "$PY" "$OPS_DIR/opsutil.py" "$@"; }
release_record() { "$PY" "$OPS_DIR/release_record.py" "$@"; }

# --- environment resolution ---------------------------------------------------------------------

resolve_env() {
  case "$ENV" in
    TEST|STAGING|PROD) ;;
    "") die 2 "--env TEST|STAGING|PROD is required (no default)" ;;
    *) die 2 "unknown environment: $ENV" ;;
  esac
  ENV_LC="$(printf '%s' "$ENV" | tr '[:upper:]' '[:lower:]')"
  PROJECT="aibw-$ENV_LC"
  if [ -n "${AIBW_PROJECT:-}" ] && [ "$ENV" != PROD ]; then
    [[ "$AIBW_PROJECT" =~ ^aibw-(test|staging|restore)(-[a-z0-9]+)?$ ]] || die 2 "AIBW_PROJECT must look like aibw-test-<name> or aibw-restore"
    PROJECT="$AIBW_PROJECT"
  fi
  case "$ENV" in
    TEST)
      ENV_FILE="${AIBW_ENV_FILE:-$AIBW_ROOT/.env.test}"
      COMPOSE_ARGS=(-f "$AIBW_ROOT/compose.yaml" -f "$AIBW_ROOT/compose.test.yaml")
      DEFAULT_PORT=18580 ;;
    STAGING)
      ENV_FILE="${AIBW_ENV_FILE:-$AIBW_ROOT/.env.staging}"
      COMPOSE_ARGS=(-f "$AIBW_ROOT/compose.yaml" -f "$AIBW_ROOT/compose.staging.yaml")
      DEFAULT_PORT=8081 ;;
    PROD)
      ENV_FILE="${AIBW_PROD_ENV_FILE:-}"
      [ -n "$ENV_FILE" ] || die 3 "AIBW_PROD_ENV_FILE is not set (PROD env file lives outside the repository)"
      COMPOSE_ARGS=(-f "$AIBW_ROOT/compose.yaml" -f "$AIBW_ROOT/compose.prod.yaml")
      DEFAULT_PORT=8080 ;;
  esac
}

env_get() { # env_get <KEY>  -> value from the env file (empty if absent); never echoed by callers
  local line
  line="$(grep -E "^[[:space:]]*$1=" "$ENV_FILE" 2>/dev/null | tail -n 1 || true)"
  line="${line#*=}"
  line="${line%$'\r'}"
  line="${line#\"}"; line="${line%\"}"; line="${line#\'}"; line="${line%\'}"
  printf '%s' "$line"
}

http_port() {
  local port
  port="$(env_get AIBW_HTTP_PORT)"
  printf '%s' "${port:-$DEFAULT_PORT}"
}

check_env_file() {
  [ -f "$ENV_FILE" ] || die 3 "env file not found: $ENV_FILE"
  local declared
  declared="$(env_get APP_ENV)"
  [ "$declared" = "$ENV" ] || die 3 "APP_ENV in the env file does not match --env $ENV"
  [ "$ENV" = TEST ] && return 0
  local key value
  for key in "${PLAIN_SECRET_KEYS[@]}"; do
    value="$(env_get "$key")"
    [ -z "$value" ] || die 3 "$key is set as a plain value in the env file; use a secret file ($key via AIBW_SECRETS_DIR, 21.2)"
    [ -z "${!key:-}" ] || die 3 "$key is set as a plain value in the shell environment; unset it (STAGING/PROD use secret files only)"
  done
  local dir
  dir="$(env_get AIBW_SECRETS_DIR)"
  [ -n "$dir" ] || die 3 "AIBW_SECRETS_DIR is not set in the env file"
  local name
  for name in "${SECRET_FILES[@]}"; do
    [ -s "$dir/$name" ] || die 3 "secret file missing or empty: $name (in AIBW_SECRETS_DIR)"
  done
  return 0
}

# --- PROD guard and confirmations -------------------------------------------------------------------

guard_prod() { # guard_prod <action name>
  [ "$ENV" = PROD ] || return 0
  [ -z "${AIBW_AGENT:-}" ] || die 3 "refused: AIBW_AGENT is set; agents never run PROD actions (AUD-12)"
  [ "$OPERATOR_FLAG" = 1 ] || die 3 "refused: PROD needs --i-am-the-operator"
  [ -t 0 ] || die 3 "refused: PROD needs an interactive terminal"
  confirm_phrase "PROD $1"
}

confirm_phrase() { # confirm_phrase <exact text>; PROD only accepts a typed answer on a terminal
  local phrase="$1" answer=""
  if [ "$ENV" != PROD ] && [ "$CONFIRM" = "$phrase" ]; then
    return 0
  fi
  [ -t 0 ] || die 3 "confirmation required: pass --confirm \"$phrase\" (TEST/STAGING) or run in a terminal"
  printf 'Type exactly "%s" to continue: ' "$phrase" >&2
  read -r answer || answer=""
  [ "$answer" = "$phrase" ] || die 3 "confirmation text did not match; nothing was done"
}

# --- docker -----------------------------------------------------------------------------------------

# Git Bash (MSYS) rewrites arguments that look like POSIX paths ("/data" -> "C:/Program Files/Git/data")
# before docker.exe sees them, which breaks container paths such as `tar -C /data`. Turn that off for
# docker and hand over host paths in Windows form ourselves (cygpath -m), so both kinds stay right.
# A PATH entry holding a stray quote (seen on Windows: `C:\"`) makes Git Bash hand native programs an
# unconverted PATH, and docker then cannot find docker-credential-desktop. Drop such entries.
_aibw_clean_path=""
IFS=: read -ra _aibw_parts <<<"$PATH"
for _aibw_e in "${_aibw_parts[@]}"; do
  case "$_aibw_e" in *'"'*) ;; *) _aibw_clean_path="${_aibw_clean_path:+$_aibw_clean_path:}$_aibw_e" ;; esac
done
PATH="$_aibw_clean_path"
export PATH
unset _aibw_parts _aibw_e _aibw_clean_path

host_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s\n' "$1"; fi
}

compose() {
  local args=() a
  for a in "${COMPOSE_ARGS[@]}"; do
    case "$a" in -f) args+=("$a") ;; *) args+=("$(host_path "$a")") ;; esac
  done
  MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' \
    docker compose -p "$PROJECT" --env-file "$(host_path "$ENV_FILE")" "${args[@]}" "$@"
}

act() { # act <step name> <command...>: run (or only announce in dry-run) one step
  local name="$1"; shift
  if [ "$EXECUTE" != 1 ]; then
    step "$name" "dry-run"
    return 0
  fi
  step "$name" "start"
  if "$@"; then
    step "$name" "ok"
  else
    step "$name" "failed"
    return 4
  fi
}

require_running() { # db and backend must be running
  local running
  running="$(compose ps --status running --services 2>/dev/null || true)"
  grep -qx db <<<"$running" || return 1
  grep -qx backend <<<"$running" || return 1
}

# --- backups ---------------------------------------------------------------------------------------

default_backup_dest() {
  if [ "$ENV" = PROD ]; then
    printf ''
  else
    printf '%s' "$AIBW_ROOT/backend/var/backups"
  fi
}

last_backup_line() { # <dest> -> "<id>\t<age seconds>\t<bytes>" or empty
  opsutil latest-backup --root "$1/$ENV_LC" 2>/dev/null || true
}

describe_last_backup() {
  local line
  line="$(last_backup_line "$1")"
  if [ -z "$line" ]; then
    printf 'none'
  else
    printf '%s (%ss ago)' "$(cut -f1 <<<"$line")" "$(cut -f2 <<<"$line")"
  fi
}

summary() { # summary <action> <impact text> [extra lines...]
  local action="$1" impact="$2"; shift 2
  printf '== %s\n' "$action"
  printf '   environment : %s\n   project     : %s\n   mode        : %s\n' "$ENV" "$PROJECT" "$([ "$EXECUTE" = 1 ] && echo EXECUTE || echo 'DRY-RUN (add --execute to run)')"
  local line
  for line in "$@"; do printf '   %s\n' "$line"; done
  printf '   impact      : %s\n' "$impact"
}

# shellcheck disable=SC2034  # SHIFT_BY is read by the sourcing script
parse_common_flag() { # returns 0 and sets SHIFT_BY when a common flag is consumed
  SHIFT_BY=0
  case "$1" in
    --env) ENV="${2:-}"; SHIFT_BY=2 ;;
    --env=*) ENV="${1#--env=}"; SHIFT_BY=1 ;;
    --execute) EXECUTE=1; SHIFT_BY=1 ;;
    --i-am-the-operator) OPERATOR_FLAG=1; SHIFT_BY=1 ;;
    --confirm) CONFIRM="${2:-}"; SHIFT_BY=2 ;;
    *) return 1 ;;
  esac
  return 0
}

# --- version images, waiting -------------------------------------------------------------------------

STATE_DIR="$AIBW_ROOT/backend/var/ops"

current_version_file() { printf '%s/%s.current_version' "$STATE_DIR" "$ENV_LC"; }

use_version_images() { # use_version_images <version>: point compose at the images of that version
  local version="$1" backend frontend
  export APP_VERSION="$version"
  case "$ENV" in
    STAGING)
      export AIBW_VERSION="$version"
      docker image inspect "aibw-backend:$version" >/dev/null 2>&1 || return 1
      docker image inspect "aibw-frontend:$version" >/dev/null 2>&1 || return 1 ;;
    PROD)
      backend="$(release_record get "$version" image_ids.backend)" || return 1
      frontend="$(release_record get "$version" image_ids.frontend)" || return 1
      docker image inspect "$backend" >/dev/null 2>&1 || return 1
      docker image inspect "$frontend" >/dev/null 2>&1 || return 1
      export AIBW_VERSION="$version" AIBW_BACKEND_IMAGE="$backend" AIBW_FRONTEND_IMAGE="$frontend" ;;
    TEST)
      docker image inspect "aibw-backend:$version" >/dev/null 2>&1 || return 1
      docker image inspect "aibw-frontend:$version" >/dev/null 2>&1 || return 1
      mkdir -p "$STATE_DIR"
      local override="$STATE_DIR/test-images-$version.yaml"
      {
        echo "services:"
        local svc
        for svc in backend worker scheduler asset-scheduler rag; do
          printf '  %s:\n    image: aibw-backend:%s\n    build: !reset null\n' "$svc" "$version"
        done
        printf '  frontend:\n    image: aibw-frontend:%s\n    build: !reset null\n' "$version"
      } >"$override"
      COMPOSE_ARGS+=(-f "$override") ;;
  esac
}

wait_db_ready() { # wait_db_ready <seconds>
  local i
  for ((i = 0; i < $1; i += 2)); do
    # shellcheck disable=SC2016  # expanded by the shell inside the db container
    if compose exec -T db sh -c 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}

wait_health() { # wait_health <seconds> <expected version or empty>: GET /api/v1/health on the web port
  local url i body
  url="http://127.0.0.1:$(http_port)/api/v1/health"
  for ((i = 0; i < $1; i += 3)); do
    if body="$(curl -fsS --max-time 4 "$url" 2>/dev/null)"; then
      if printf '%s' "$body" | opsutil check-health --env "$ENV" ${2:+--version "$2"} 2>/dev/null; then return 0; fi
    fi
    sleep 3
  done
  return 1
}

check_prod_release() { # check_prod_release <version>: PROD runs only the images verified on STAGING (21.2)
  local version="$1" backend frontend
  release_record require-staging "$version" || return 3
  [ "$(env_get AIBW_VERSION)" = "$version" ] || die 3 "AIBW_VERSION in the PROD env file is not $version"
  backend="$(env_get AIBW_BACKEND_IMAGE)"; frontend="$(env_get AIBW_FRONTEND_IMAGE)"
  release_record verify-image "$version" backend "$backend" || return 3
  release_record verify-image "$version" frontend "$frontend" || return 3
  docker image inspect "$backend" >/dev/null 2>&1 || die 3 "backend image ID is not present locally"
  docker image inspect "$frontend" >/dev/null 2>&1 || die 3 "frontend image ID is not present locally"
}
