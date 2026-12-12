#!/usr/bin/env bash
# verify_local_only.sh --env TEST|STAGING|PROD [--port N]   (MODULE_CONTRACTS 21.3, INT-16)
#
# Read-only checks that the web port is reachable from this PC only:
#   1 compose ps publishes only frontend on 127.0.0.1:<port>   2 docker inspect PortBindings
#   3 host listen address (netstat) is 127.0.0.1 only          4 every LAN IPv4 of this PC refuses
#   5 Host: example.com gets 400                               6 /health environment matches
#   7 a session cookie of another environment gets 401 on /auth/me (synthetic cookie: weak check;
#     a real cross-environment cookie needs two running stacks)
# Prints one JSON line per check; exit 5 when any check fails. Other devices on the LAN cannot be
# tested from here: that one check stays with the user (release record "unverified").
# Agents may run TEST and STAGING; PROD needs the operator guard (--i-am-the-operator, terminal).
set -euo pipefail
# shellcheck source=./common.sh
# shellcheck source=common.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }

PORT=""
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --port) [ $# -ge 2 ] || die 2 "--port needs a value"; PORT="$2"; shift 2 ;;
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
guard_prod verify_local_only
[ -f "$ENV_FILE" ] || die 3 "env file not found: $ENV_FILE"
[ -n "$PORT" ] || PORT="$(http_port)"
[[ "$PORT" =~ ^[0-9]{2,5}$ ]] || die 2 "invalid port"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FAILED=0
check() { # check <name> <PASS|FAIL> <detail>
  printf '{"check":"%s","status":"%s","detail":"%s"}\n' "$1" "$2" "$3"
  [ "$2" = PASS ] || FAILED=1
}

compose ps --format json >"$WORK/ps.json" 2>/dev/null || die 4 "cannot read the compose project $PROJECT (is it running?)"
mapfile -t IDS < <(compose ps -q 2>/dev/null | tr -d '\r')
[ "${#IDS[@]}" -gt 0 ] || die 4 "project $PROJECT has no containers"
docker inspect "${IDS[@]}" >"$WORK/inspect.json" 2>/dev/null || die 4 "docker inspect failed"
netstat -ano >"$WORK/netstat.txt" 2>/dev/null || netstat -tln >"$WORK/netstat.txt" 2>/dev/null || : >"$WORK/netstat.txt"

set +e
opsutil local-only --ps "$WORK/ps.json" --inspect "$WORK/inspect.json" --netstat "$WORK/netstat.txt" --port "$PORT"
rc=$?
set -e
[ "$rc" = 0 ] || FAILED=1

# 4: LAN addresses must refuse the connection
if command -v ipconfig >/dev/null 2>&1; then ipconfig >"$WORK/addrs.txt" 2>/dev/null || : >"$WORK/addrs.txt"
else { ip -4 -o addr 2>/dev/null || hostname -I 2>/dev/null || true; } >"$WORK/addrs.txt"; fi
mapfile -t LAN < <(opsutil lan-addrs <"$WORK/addrs.txt" | tr -d '\r')
if [ "${#LAN[@]}" -eq 0 ]; then
  check lan_addresses_refuse FAIL "no LAN IPv4 address found to test (check not performed)"
else
  for ip in "${LAN[@]}"; do
    if curl -s -o /dev/null --max-time 3 "http://$ip:$PORT/api/v1/health"; then
      check "lan_refuse_$ip" FAIL "reachable from the LAN address"
    else
      check "lan_refuse_$ip" PASS "connection refused"
    fi
  done
fi

# 5: unknown Host header
code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -H 'Host: example.com' "http://127.0.0.1:$PORT/api/v1/health" || true)"
if [ "$code" = 400 ]; then check host_header_rejected PASS "400"; else check host_header_rejected FAIL "status ${code:-none}, expected 400"; fi

# 6: environment name
if body="$(curl -fsS --max-time 5 "http://127.0.0.1:$PORT/api/v1/health" 2>/dev/null)" && printf '%s' "$body" | opsutil check-health --env "$ENV" 2>/dev/null; then
  check health_environment PASS "$ENV"
else
  check health_environment FAIL "health did not report environment $ENV"
fi

# 7: another environment's session cookie
other=staging; [ "$ENV" = STAGING ] && other=prod
code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -H "Cookie: aibw_${other}_sessionid=not-a-real-session" "http://127.0.0.1:$PORT/api/v1/auth/me" || true)"
if [ "$code" = 401 ]; then check foreign_cookie_rejected PASS "401 (synthetic cookie)"; else check foreign_cookie_rejected FAIL "status ${code:-none}, expected 401"; fi

if [ "$FAILED" = 1 ]; then die 5 "verify_local_only FAILED for $ENV"; fi
printf 'verify_local_only passed for %s (other devices on the LAN: user check, not covered)\n' "$ENV"
