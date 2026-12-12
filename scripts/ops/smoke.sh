#!/usr/bin/env bash
# smoke.sh --env TEST|STAGING|PROD [--execute] [--i-am-the-operator]   (MODULE_CONTRACTS 21.7)
#
# Read-only smoke checks against the local web port: GET /api/v1/health (environment matches),
# GET /api/v1/auth/csrf returns a token, GET /api/v1/auth/me without a session is 401.
# The write journey (login -> create post -> save -> read -> trash) is NOT done here; it is covered
# by the E2E suite on TEST and stays UNVERIFIED on STAGING until a test account is prepared.
# Default is a DRY-RUN. PROD needs the operator guard (--i-am-the-operator, terminal, no AIBW_AGENT).
set -euo pipefail
# shellcheck source=./common.sh
# shellcheck source=common.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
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
guard_prod smoke
check_env_file
BASE="http://127.0.0.1:$(http_port)/api/v1"
summary "smoke" "read-only requests to $BASE"
if [ "$EXECUTE" != 1 ]; then
  for name in health csrf auth_me_anonymous write_journey; do step "$name" "dry-run"; done
  exit 0
fi
body="$(curl -fsS --max-time 5 "$BASE/health")" || die 5 "GET /health failed"
printf '%s' "$body" | opsutil check-health --env "$ENV" || exit 5
step health ok
csrf="$(curl -fsS --max-time 5 "$BASE/auth/csrf")" || die 5 "GET /auth/csrf failed"
grep -q '"csrf_token"\|"token"' <<<"$csrf" || die 5 "GET /auth/csrf returned no token"
step csrf ok
code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$BASE/auth/me")"
[ "$code" = 401 ] || die 5 "GET /auth/me without a session returned $code, expected 401"
step auth_me_anonymous ok
step write_journey skipped-unverified
