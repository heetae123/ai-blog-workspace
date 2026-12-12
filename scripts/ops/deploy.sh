#!/usr/bin/env bash
# deploy.sh --env TEST|STAGING|PROD --version VERSION [--backup-dest DIR] [--previous VERSION]
#           [--execute] [--i-am-the-operator] [--confirm "TEXT"]   (MODULE_CONTRACTS 21.7)
#
# STAGING builds aibw-backend:<version> and aibw-frontend:<version>, records their image IDs in
# docs/ops/releases/<version>.json and deploys them. PROD never builds: the image IDs in the PROD env
# file must equal the IDs recorded for the version after STAGING verification (else exit 3).
# Steps: pre-checks -> backup -> migration plan -> stop -> migrate -> up -> health + check_runtime
# + smoke -> automatic rollback to --previous (default: the last deployed version) on failure when the
# migration is reversible. Default is a DRY-RUN (pre-checks and the plan only).
# PROD needs --i-am-the-operator, a terminal, no AIBW_AGENT and the typed phrase "PROD deploy".
set -euo pipefail
# shellcheck source=./common.sh
# shellcheck source=common.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }

VERSION=""; DEST=""; PREVIOUS=""
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --version) [ $# -ge 2 ] || die 2 "--version needs a value"; VERSION="$2"; shift 2 ;;
    --backup-dest) [ $# -ge 2 ] || die 2 "--backup-dest needs a value"; DEST="$2"; shift 2 ;;
    --previous) [ $# -ge 2 ] || die 2 "--previous needs a value"; PREVIOUS="$2"; shift 2 ;;
    *)
      if parse_common_flag "$@"; then
        [ "$SHIFT_BY" = 1 ] || [ $# -ge 2 ] || die 2 "$1 needs a value"
        shift "$SHIFT_BY"
      else
        die 2 "unknown argument: $1 (see --help)"
      fi ;;
  esac
done

resolve_env
guard_prod deploy
[[ "$VERSION" =~ ^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$ ]] || die 2 "--version is required (letters, digits, . _ -)"
check_env_file
[ -n "$DEST" ] || DEST="$(default_backup_dest)"
[ "$ENV" != PROD ] || [ -n "$DEST" ] || die 2 "--backup-dest is required for PROD"

# --- pre-checks (read only) ----------------------------------------------------------------------------
if [ "$ENV" != TEST ]; then
  [ -z "$(git -C "$AIBW_ROOT" status --porcelain 2>/dev/null)" ] || die 3 "working tree is not clean"
  tag_commit="$(git -C "$AIBW_ROOT" rev-parse --verify --quiet "$VERSION^{commit}" || true)"
  [ -n "$tag_commit" ] || die 3 "version $VERSION is not a git tag or commit"
  [ "$tag_commit" = "$(git -C "$AIBW_ROOT" rev-parse HEAD)" ] || die 3 "HEAD is not at $VERSION (check out the tag first)"
  "$PY" "$AIBW_ROOT/scripts/check_stubs.py" --mode staging >/dev/null || die 3 "check_stubs --mode staging found stub markers"
fi
[ "$ENV" != PROD ] || check_prod_release "$VERSION"
[ -n "$PREVIOUS" ] || { [ -f "$(current_version_file)" ] && PREVIOUS="$(cat "$(current_version_file)")"; } || true

IMAGES_LINE="images       : built from the working tree (STAGING tags aibw-*:$VERSION)"
[ "$ENV" = PROD ] && IMAGES_LINE="images       : $(env_get AIBW_BACKEND_IMAGE) / $(env_get AIBW_FRONTEND_IMAGE)"
summary "deploy $VERSION" "stops worker, schedulers, backend and frontend; applies migrations; web is down during the deploy" \
  "version      : $VERSION (previous: ${PREVIOUS:-none})" "$IMAGES_LINE" "last backup  : $(describe_last_backup "$DEST")"

if [ "$EXECUTE" != 1 ]; then
  for name in backup build migration_plan stop_services migrate start_services health check_runtime smoke release_record; do
    step "$name" "dry-run"
  done
  exit 0
fi

# --- execute ----------------------------------------------------------------------------------------
if [ "$ENV" = STAGING ] || [ "$ENV" = PROD ]; then
  if [ "$ENV" = PROD ] && [ -n "$(opsutil latest-backup --root "$DEST/$ENV_LC" --max-age 3600 2>/dev/null || true)" ]; then
    step backup reused
  else
    step backup start
    extra=(); [ "$ENV" != PROD ] || extra+=(--i-am-the-operator)
    "$OPS_DIR/backup.sh" --env "$ENV" --dest "$DEST" --execute "${extra[@]}" || die 4 "backup failed; nothing was deployed"
    step backup ok
  fi
fi

if [ "$ENV" = PROD ]; then
  use_version_images "$VERSION" || die 3 "images of $VERSION are not available locally"
else
  export APP_VERSION="$VERSION" AIBW_VERSION="$VERSION"
  act build compose build backend frontend || die 4 "build failed"
  if [ "$ENV" = STAGING ]; then
    backend_id="$(docker image inspect --format '{{.Id}}' "aibw-backend:$VERSION")"
    frontend_id="$(docker image inspect --format '{{.Id}}' "aibw-frontend:$VERSION")"
    if ! release_record get "$VERSION" version >/dev/null 2>&1; then
      release_record init "$VERSION" --commit "$(git -C "$AIBW_ROOT" rev-parse HEAD)"
    fi
    release_record set "$VERSION" image_ids.backend "\"$backend_id\""
    release_record set "$VERSION" image_ids.frontend "\"$frontend_id\""
  else
    for pair in backend:backend frontend:frontend; do
      image="$(compose config --images | grep -E "(^|[-_/])${pair%%:*}\$" | head -n 1)"
      [ -z "$image" ] || docker tag "$image" "aibw-${pair%%:*}:$VERSION"
    done
  fi
fi

compose up -d db >/dev/null
wait_db_ready 90 || die 4 "database did not become ready"
plan="$(compose run --rm --no-deps -T backend python manage.py migrate --plan 2>&1)" || die 4 "migrate --plan failed"
printf '%s\n' "$plan"
MIGRATED=0
grep -q "No planned migration operations" <<<"$plan" || MIGRATED=1
REVERSIBLE=true
[ "$ENV" = TEST ] || REVERSIBLE="$(release_record get "$VERSION" migrations.reversible 2>/dev/null || echo true)"
if [ "$MIGRATED" = 1 ] && [ "$REVERSIBLE" = false ]; then
  confirm_phrase "IRREVERSIBLE $VERSION"
fi

rollback_or_stop() {
  local reason="$1"
  step deploy failed
  if [ -n "$PREVIOUS" ] && { [ "$MIGRATED" = 0 ] || [ "$REVERSIBLE" = true ]; }; then
    printf 'deploy failed (%s): rolling back to %s\n' "$reason" "$PREVIOUS" >&2
    extra=(); [ "$ENV" != PROD ] || extra+=(--i-am-the-operator)
    "$OPS_DIR/rollback.sh" --env "$ENV" --to "$PREVIOUS" --execute --backup-dest "$DEST" "${extra[@]}" || true
  else
    compose stop -t 30 worker scheduler asset-scheduler frontend backend >/dev/null 2>&1 || true
    printf 'deploy failed (%s): services are STOPPED. The migration cannot be reversed automatically;\nrestore the backup taken in step 2 with restore.sh (PROD: the operator decides).\n' "$reason" >&2
  fi
  exit 4
}

stop_all() { compose stop -t 30 worker scheduler asset-scheduler && compose stop -t 30 frontend backend; }
act stop_services stop_all || rollback_or_stop "stop"
if [ "$MIGRATED" = 1 ]; then
  act migrate compose run --rm --no-deps -T backend python manage.py migrate --noinput || rollback_or_stop "migrate"
fi
act start_services compose up -d || rollback_or_stop "up"
wait_health 120 "$VERSION" || rollback_or_stop "health"
step health ok
compose exec -T backend python manage.py check_runtime --wait 60 || rollback_or_stop "check_runtime"
step check_runtime ok
smoke_args=(--env "$ENV" --execute)
[ "$ENV" != PROD ] || smoke_args+=(--i-am-the-operator)
"$OPS_DIR/smoke.sh" "${smoke_args[@]}" || rollback_or_stop "smoke"
step smoke ok

mkdir -p "$STATE_DIR"
printf '%s\n' "$VERSION" >"$(current_version_file)"
if [ "$ENV" = STAGING ]; then
  release_record set "$VERSION" staging.deployed_at "\"$(now_utc)\"" || true
elif [ "$ENV" = PROD ]; then
  release_record set "$VERSION" prod.deployed_at "\"$(now_utc)\"" || true
  release_record set "$VERSION" prod.result '"SUCCESS"' || true
fi
step release_record ok
printf 'deploy complete: %s -> %s\n' "$VERSION" "$PROJECT"
