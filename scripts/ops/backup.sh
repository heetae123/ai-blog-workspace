#!/usr/bin/env bash
# backup.sh --env TEST|STAGING|PROD [--dest DIR] [--label NAME] [--allow-plaintext] [--execute]
#           [--i-am-the-operator] [--confirm "TEXT"]   (MODULE_CONTRACTS 21.5)
#
# Dumps the database (pg_dump custom format) and /data (tar), encrypts with age (STAGING/PROD),
# writes SHA256SUMS + manifest.json, records the backup through `manage.py record_backup`, and
# applies the retention policy (7 daily + 4 weekly). Default is a DRY-RUN; add --execute to run.
# PROD needs --i-am-the-operator, a terminal, no AIBW_AGENT and the typed phrase "PROD backup".
# Backup layout: <dest>/<env>/<backup_id>/{db.dump[.age], data.tar[.age], manifest.json, SHA256SUMS}.
# Token keys, env files, secret files and age private keys are never part of a backup.
set -euo pipefail
# shellcheck source=./common.sh
# shellcheck source=common.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }

DEST=""; LABEL="local"; ALLOW_PLAINTEXT=0
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --dest) [ $# -ge 2 ] || die 2 "--dest needs a value"; DEST="$2"; shift 2 ;;
    --label) [ $# -ge 2 ] || die 2 "--label needs a value"; LABEL="$2"; shift 2 ;;
    --allow-plaintext) ALLOW_PLAINTEXT=1; shift ;;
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
guard_prod backup
check_env_file
[ -n "$DEST" ] || DEST="$(default_backup_dest)"
[ -n "$DEST" ] || die 2 "--dest is required for PROD (a medium other than the PROD disk, 21.5)"
[[ "$LABEL" =~ ^[A-Za-z0-9._\ -]{1,64}$ ]] || die 2 "--label must be 1-64 chars of letters, digits, . _ - and space"

# Encryption policy: STAGING/PROD must encrypt; plaintext only for TEST and only when explicit.
ENCRYPTION=NONE; RECIPIENT_FILE=""
if [ "$ENV" = TEST ]; then
  if [ "$ALLOW_PLAINTEXT" != 1 ]; then
    RECIPIENT_FILE="$(env_get AIBW_BACKUP_AGE_RECIPIENT_FILE)"
    [ -n "$RECIPIENT_FILE" ] || die 3 "TEST backups are plaintext: pass --allow-plaintext explicitly (or set AIBW_BACKUP_AGE_RECIPIENT_FILE)"
    ENCRYPTION=AGE
  fi
else
  [ "$ALLOW_PLAINTEXT" != 1 ] || die 3 "--allow-plaintext is only allowed for TEST"
  RECIPIENT_FILE="$(env_get AIBW_BACKUP_AGE_RECIPIENT_FILE)"
  [ -n "$RECIPIENT_FILE" ] || die 3 "AIBW_BACKUP_AGE_RECIPIENT_FILE is not set: refusing an unencrypted backup"
  ENCRYPTION=AGE
fi
if [ "$ENCRYPTION" = AGE ]; then
  [ -s "$RECIPIENT_FILE" ] || die 3 "age recipient file not found or empty"
  command -v age >/dev/null 2>&1 || die 3 "age is not installed (needed for encrypted backups)"
fi

summary "backup" "no service is stopped; reads the database and /data, writes under $DEST/$ENV_LC" \
  "destination  : $DEST/$ENV_LC" "encryption   : $ENCRYPTION" "last backup  : $(describe_last_backup "$DEST")" \
  "version      : $(env_get APP_VERSION)"

if [ "$EXECUTE" != 1 ]; then
  for name in precheck dump_database dump_data encrypt checksums manifest record_backup retention; do step "$name" "dry-run"; done
  exit 0
fi

# --- pre-checks --------------------------------------------------------------------------------------
mkdir -p "$DEST/$ENV_LC" || die 3 "cannot create $DEST/$ENV_LC"
[ -w "$DEST/$ENV_LC" ] || die 3 "destination is not writable"
require_running || die 3 "project $PROJECT is not running (db and backend must be up)"
prev="$(last_backup_line "$DEST")"
prev_size="$(cut -f3 <<<"$prev")"
need_kb=$(( ${prev_size:-0} * 2 / 1024 ))
free_kb="$(df -Pk "$DEST/$ENV_LC" 2>/dev/null | awk 'NR==2{print $4}')"
if [ -n "$free_kb" ] && [ "$free_kb" -lt "$need_kb" ]; then die 3 "not enough free space (need ~${need_kb} KiB)"; fi
step precheck ok

BACKUP_ID="$(opsutil new-id --env "$ENV")"
OUT="$DEST/$ENV_LC/$BACKUP_ID"
WORK="$(mktemp -d)"
mkdir -p "$OUT"
STARTED="$(now_utc)"
CURRENT_STEP=precheck
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

write_manifest() { # write_manifest <state> [error step] [message]
  opsutil manifest --dir "$OUT" --backup-id "$BACKUP_ID" --env "$ENV" --state "$1" --started "$STARTED" \
    --app-version "$(env_get APP_VERSION)" --commit "${GIT_COMMIT:-}" \
    --image-backend "${IMAGE_BACKEND:-}" --image-frontend "${IMAGE_FRONTEND:-}" \
    --db-file "${DB_FILE:-}" --pg-version "${PG_VERSION:-}" --data-file "${DATA_FILE:-}" --data-count "${DATA_COUNT:-0}" \
    --encryption "$ENCRYPTION" --fingerprint "${FINGERPRINT:-}" --label "$LABEL" \
    --row-counts "${WORK}/rows.tsv" --migrations "${WORK}/migrations.tsv" \
    ${2:+--error-step "$2"} ${3:+--error-message "$3"}
}
on_error() {
  local rc=$?
  trap - ERR
  step "$CURRENT_STEP" failed
  : >>"$WORK/rows.tsv"; : >>"$WORK/migrations.tsv"
  write_manifest FAILED "$CURRENT_STEP" "step $CURRENT_STEP failed (exit $rc)" || true
  record || true
  exit 4
}
set -o errtrace
trap on_error ERR

record() {
  compose exec -T backend python manage.py record_backup <"$OUT/manifest.json"
}
# shellcheck disable=SC2016  # expanded by the shell inside the db container
psql_db() { compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -F "$(printf "\t")" -c "$1"' _ "$1"; }

GIT_COMMIT="$(git -C "$AIBW_ROOT" rev-parse HEAD 2>/dev/null || true)"
IMAGE_BACKEND="$(docker inspect --format '{{.Image}}' "$(compose ps -q backend | head -n 1)" 2>/dev/null || true)"
IMAGE_FRONTEND="$(docker inspect --format '{{.Image}}' "$(compose ps -q frontend | head -n 1)" 2>/dev/null || true)"
[[ "$IMAGE_BACKEND" =~ ^sha256:[a-f0-9]{64}$ ]] || IMAGE_BACKEND=""
[[ "$IMAGE_FRONTEND" =~ ^sha256:[a-f0-9]{64}$ ]] || IMAGE_FRONTEND=""
FINGERPRINT=""
[ "$ENCRYPTION" = AGE ] && FINGERPRINT="$("$PY" -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest()[:16])' "$RECIPIENT_FILE")"

# --- database first, data second (assets are content-addressed, later files are harmless) ------------------
CURRENT_STEP=dump_database; step dump_database start
psql_db "SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1" >"$WORK/rows.tsv"
psql_db "SELECT app, max(name) FROM django_migrations GROUP BY app ORDER BY 1" >"$WORK/migrations.tsv"
PG_VERSION="$(compose exec -T db pg_dump --version | awk '{print $NF}' | tr -d '\r')"
# shellcheck disable=SC2016  # expanded by the shell inside the db container
compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner' >"$WORK/db.dump"
step dump_database ok

CURRENT_STEP=dump_data; step dump_data start
compose exec -T backend tar -C /data -cf - . >"$WORK/data.tar"
DATA_COUNT="$(opsutil tar-count "$WORK/data.tar")"
step dump_data ok

CURRENT_STEP=encrypt; step encrypt start
if [ "$ENCRYPTION" = AGE ]; then
  age -R "$RECIPIENT_FILE" -o "$OUT/db.dump.age" "$WORK/db.dump"
  age -R "$RECIPIENT_FILE" -o "$OUT/data.tar.age" "$WORK/data.tar"
  DB_FILE=db.dump.age; DATA_FILE=data.tar.age
else
  cp "$WORK/db.dump" "$OUT/db.dump"; cp "$WORK/data.tar" "$OUT/data.tar"
  DB_FILE=db.dump; DATA_FILE=data.tar
fi
step encrypt ok

CURRENT_STEP=manifest
write_manifest SUCCESS
step manifest ok

CURRENT_STEP=record_backup
record
step record_backup ok

# A restore test result left next to an older backup is recorded now (21.5 step 6).
CURRENT_STEP=record_restore_tests
for dir in "$DEST/$ENV_LC"/*/; do
  [ -f "${dir}restore-test.json" ] && [ ! -f "${dir}restore-test.recorded" ] || continue
  id="$(basename "$dir")"
  if compose exec -T backend python manage.py record_backup --restore-test --backup-id "$id" <"${dir}restore-test.json"; then
    : >"${dir}restore-test.recorded"
  fi
done

CURRENT_STEP=retention
opsutil retention --root "$DEST/$ENV_LC" --apply
trap - ERR
step retention ok
printf 'backup complete: %s\n' "$BACKUP_ID"
