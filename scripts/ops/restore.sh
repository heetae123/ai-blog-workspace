#!/usr/bin/env bash
# restore.sh --env TEST|STAGING|PROD --from BACKUP_DIR [--age-identity FILE] [--backup-dest DIR]
#            [--target-is-empty] [--execute] [--i-am-the-operator] [--confirm "WIPE <ENV> DATA"]
#            (MODULE_CONTRACTS 21.6)
#
# Replaces the database and /data of the target environment with a backup, runs migrate, removes
# stored external credentials when the backup came from another environment, then runs
# `manage.py verify_restore` and writes restore-test.json next to the backup.
# DESTROYS the target's current data: a backup of the target made within the last hour is required
# (made first when missing, unless --target-is-empty on an empty database), plus a typed
# confirmation "WIPE <ENV> DATA" (TEST/STAGING may pass it with --confirm). Default is a DRY-RUN.
# Agents never touch PROD backups: with AIBW_AGENT set, a PROD backup is refused for any target.
# PROD needs --i-am-the-operator, a terminal, no AIBW_AGENT and the typed phrase "PROD restore".
set -euo pipefail
# shellcheck source=./common.sh
# shellcheck source=common.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }

FROM=""; IDENTITY=""; DEST=""; EMPTY_TARGET=0
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --from) [ $# -ge 2 ] || die 2 "--from needs a value"; FROM="$2"; shift 2 ;;
    --age-identity) [ $# -ge 2 ] || die 2 "--age-identity needs a value"; IDENTITY="$2"; shift 2 ;;
    --backup-dest) [ $# -ge 2 ] || die 2 "--backup-dest needs a value"; DEST="$2"; shift 2 ;;
    --target-is-empty) EMPTY_TARGET=1; shift ;;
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
guard_prod restore
check_env_file
[ -n "$FROM" ] || die 2 "--from <backup directory> is required"
[ -d "$FROM" ] || die 3 "backup directory not found"
[ -n "$DEST" ] || DEST="$(default_backup_dest)"
[ -n "$DEST" ] || die 2 "--backup-dest is required for PROD (where the pre-restore backup goes)"

opsutil verify-backup "$FROM"
BACKUP_ENV="$("$PY" -c 'import json,sys; print(json.load(open(sys.argv[1]+"/manifest.json"))["environment"])' "$FROM")"
BACKUP_ID="$("$PY" -c 'import json,sys; print(json.load(open(sys.argv[1]+"/manifest.json"))["backup_id"])' "$FROM")"
if [ "$BACKUP_ENV" = PROD ] && [ -n "${AIBW_AGENT:-}" ]; then
  die 3 "refused: a PROD backup cannot be used by an agent session (AIBW_AGENT is set)"
fi
ENCRYPTED=0
[ -f "$FROM/db.dump.age" ] && ENCRYPTED=1
if [ "$ENCRYPTED" = 1 ]; then
  [ -n "$IDENTITY" ] && [ -s "$IDENTITY" ] || die 3 "encrypted backup: --age-identity <private key file> is required"
  command -v age >/dev/null 2>&1 || die 3 "age is not installed"
fi
CROSS_ENV=0; [ "$BACKUP_ENV" != "$ENV" ] && CROSS_ENV=1

summary "restore" "STOPS backend, worker, schedulers and frontend; REPLACES the database and /data of $PROJECT" \
  "backup       : $BACKUP_ID (environment $BACKUP_ENV)" \
  "encrypted    : $([ "$ENCRYPTED" = 1 ] && echo yes || echo no)" \
  "cross-env    : $([ "$CROSS_ENV" = 1 ] && echo 'yes - external credentials will be removed (quarantine_connections)' || echo no)" \
  "last backup  : $(describe_last_backup "$DEST") (target environment)"

if [ "$EXECUTE" != 1 ]; then
  for name in verify_backup prebackup confirm_wipe stop_services decrypt restore_database restore_data migrate quarantine start_services verify_restore; do
    step "$name" "dry-run"
  done
  exit 0
fi

# --- execute ---------------------------------------------------------------------------------------
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
compose up -d db >/dev/null
wait_db_ready 90 || die 4 "database of $PROJECT did not become ready"

# Compatibility: a backup with a newer schema than the target image is refused.
compose run --rm --no-deps -T backend python manage.py shell -c 'import json;from django.db.migrations.loader import MigrationLoader as L;d={};[d.__setitem__(a,max(d.get(a,""),n)) for a,n in L(None,ignore_no_migrations=True).disk_migrations];print(json.dumps(d))' | tail -n 1 >"$WORK/target_migrations.json"
opsutil verify-backup "$FROM" --target-migrations "$WORK/target_migrations.json"
step verify_backup ok

tables="$(compose exec -T db sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -At -c \"SELECT count(*) FROM information_schema.tables WHERE table_schema='public'\"" | tr -d '\r')"
if [ "$EMPTY_TARGET" = 1 ]; then
  [ "$ENV" != PROD ] || die 3 "--target-is-empty is not allowed for PROD"
  [ "${tables:-1}" = 0 ] || die 3 "--target-is-empty given but the target database has tables"
  step prebackup skipped
else
  if [ -z "$(opsutil latest-backup --root "$DEST/$ENV_LC" --max-age 3600 2>/dev/null || true)" ]; then
    step prebackup start
    extra=()
    if [ "$ENV" = TEST ] && [ -z "$(env_get AIBW_BACKUP_AGE_RECIPIENT_FILE)" ]; then extra+=(--allow-plaintext); fi
    [ "$ENV" != PROD ] || extra+=(--i-am-the-operator)
    "$OPS_DIR/backup.sh" --env "$ENV" --dest "$DEST" --execute --label "pre-restore" "${extra[@]}" || die 4 "pre-restore backup failed; nothing was changed"
  fi
  step prebackup ok
fi
confirm_phrase "WIPE $ENV DATA"

act stop_services compose stop -t 30 worker scheduler asset-scheduler frontend backend rag

if [ "$ENCRYPTED" = 1 ]; then
  age -d -i "$IDENTITY" -o "$WORK/db.dump" "$FROM/db.dump.age"
  age -d -i "$IDENTITY" -o "$WORK/data.tar" "$FROM/data.tar.age"
else
  cp "$FROM/db.dump" "$WORK/db.dump"; cp "$FROM/data.tar" "$WORK/data.tar"
fi
step decrypt ok

restore_database() {
  # shellcheck disable=SC2016  # expanded by the shell inside the db container
  compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"' &&
    compose exec -T db sh -c 'pg_restore --no-owner --exit-on-error -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <"$WORK/db.dump"
}
restore_data() {
  compose run --rm --no-deps -T backend sh -c 'find /data -mindepth 1 -delete && tar -C /data -xf -' <"$WORK/data.tar"
}
act restore_database restore_database || die 4 "database restore failed; the target database may be incomplete, restore the pre-restore backup"
act restore_data restore_data || die 4 "data restore failed"
act migrate compose run --rm --no-deps -T backend python manage.py migrate --noinput || die 4 "migrate failed"
if [ "$CROSS_ENV" = 1 ]; then
  act quarantine compose run --rm --no-deps -T backend python manage.py quarantine_connections || die 4 "quarantine_connections failed; do NOT start the services"
fi
act start_services compose up -d || die 4 "could not start services"
wait_health 120 "" || die 4 "health check failed after restore"

check_tokens=(); [ "$CROSS_ENV" = 0 ] && check_tokens+=(--check-tokens)
set +e
compose exec -T backend python manage.py verify_restore --manifest - "${check_tokens[@]}" <"$FROM/manifest.json" >"$WORK/restore-test.raw"
rc=$?
set -e
# The app also logs JSON lines to stdout; keep only the verify_restore report (last `{"state"` line).
grep '^{"state"' "$WORK/restore-test.raw" | tail -n 1 >"$WORK/restore-test.json" || true
cp "$WORK/restore-test.json" "$FROM/restore-test.json" 2>/dev/null || true
rm -f "$FROM/restore-test.recorded"
if [ "$rc" -ne 0 ]; then
  step verify_restore failed
  die 5 "verify_restore failed (see $FROM/restore-test.json)"
fi
step verify_restore ok
printf 'restore verified: %s -> %s\n' "$BACKUP_ID" "$PROJECT"
