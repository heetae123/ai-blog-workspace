#!/usr/bin/env bash
# rollback.sh --env TEST|STAGING|PROD --to VERSION [--restore-backup BACKUP_ID --backup-dest DIR]
#             [--age-identity FILE] [--execute] [--i-am-the-operator] [--confirm "TEXT"]
#             (MODULE_CONTRACTS 21.7)
#
# Starts the images of an earlier VERSION again (they must exist locally; the last 3 are never
# pruned by these scripts). When the migration of the version being replaced is irreversible
# (release record migrations.reversible=false) the database cannot go back with the images: refused
# unless --restore-backup is given, which restores that backup via restore.sh (data returns to that
# point in time; typed confirmation "ROLLBACK DATA TO <backup id>"). Default is a DRY-RUN.
# PROD needs --i-am-the-operator, a terminal, no AIBW_AGENT and the typed phrase "PROD rollback".
set -euo pipefail
# shellcheck source=./common.sh
# shellcheck source=common.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }

TO=""; RESTORE_ID=""; DEST=""; IDENTITY=""
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --to) [ $# -ge 2 ] || die 2 "--to needs a value"; TO="$2"; shift 2 ;;
    --restore-backup) [ $# -ge 2 ] || die 2 "--restore-backup needs a value"; RESTORE_ID="$2"; shift 2 ;;
    --backup-dest) [ $# -ge 2 ] || die 2 "--backup-dest needs a value"; DEST="$2"; shift 2 ;;
    --age-identity) [ $# -ge 2 ] || die 2 "--age-identity needs a value"; IDENTITY="$2"; shift 2 ;;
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
guard_prod rollback
[[ "$TO" =~ ^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$ ]] || die 2 "--to VERSION is required"
check_env_file
[ -n "$DEST" ] || DEST="$(default_backup_dest)"

CURRENT=""; [ -f "$(current_version_file)" ] && CURRENT="$(cat "$(current_version_file)")"
IRREVERSIBLE=0
if [ -n "$CURRENT" ] && [ "$ENV" != TEST ] && [ "$CURRENT" != "$TO" ]; then
  [ "$(release_record get "$CURRENT" migrations.reversible 2>/dev/null || echo true)" = false ] && IRREVERSIBLE=1
fi
if [ "$IRREVERSIBLE" = 1 ] && [ -z "$RESTORE_ID" ]; then
  die 3 "version $CURRENT has an irreversible migration: the database cannot follow the images back; use --restore-backup <backup_id> (data returns to that backup)"
fi
[ -z "$RESTORE_ID" ] || [ -n "$DEST" ] || die 2 "--backup-dest is required with --restore-backup"
use_version_images "$TO" || die 3 "images of version $TO are not available locally"

summary "rollback to $TO" "restarts all services on the images of $TO$([ -n "$RESTORE_ID" ] && echo "; REPLACES the data with backup $RESTORE_ID")" \
  "current      : ${CURRENT:-unknown}" "last backup  : $(describe_last_backup "$DEST")"
if [ "$EXECUTE" != 1 ]; then
  for name in confirm_data_loss stop_services restore_backup start_services health; do step "$name" "dry-run"; done
  exit 0
fi

act stop_services compose stop -t 30 worker scheduler asset-scheduler frontend backend rag || die 4 "could not stop services"
if [ -n "$RESTORE_ID" ]; then
  confirm_phrase "ROLLBACK DATA TO $RESTORE_ID"
  extra=(); [ "$ENV" != PROD ] || extra+=(--i-am-the-operator)
  [ -z "$IDENTITY" ] || extra+=(--age-identity "$IDENTITY")
  "$OPS_DIR/restore.sh" --env "$ENV" --from "$DEST/$ENV_LC/$RESTORE_ID" --backup-dest "$DEST" --execute \
    --confirm "WIPE $ENV DATA" "${extra[@]}" || die 4 "restore failed"
fi
act start_services compose up -d || die 4 "could not start services"
wait_health 120 "$TO" || die 5 "health check failed after rollback"
mkdir -p "$STATE_DIR"
printf '%s\n' "$TO" >"$(current_version_file)"
step rollback ok
