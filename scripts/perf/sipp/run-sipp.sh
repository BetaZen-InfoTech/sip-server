#!/usr/bin/env bash
# SIPp runner for the Phase 13 performance validation. DEVELOPMENT SERVER ONLY.
#
#   BZ_PERF_ACK=dev-server-only scripts/perf/sipp/run-sipp.sh register --target sip.example.com --users users.csv --rate 50 --total 3000
#   BZ_PERF_ACK=dev-server-only scripts/perf/sipp/run-sipp.sh calls    --target sip.example.com --users users.csv --rate 5 --limit 50 --total 300 --service 600
#
# Before the run: the IP address of THIS machine must be inside the SIP firewall CIDRs (panel: Firewall / SIP security) and in the
# fail2ban ignore list (panel: SIP security > Bans > ignore list), otherwise the load is blocked or the address is banned.
# Remove both afterwards. users.csv is generated from the panel (voice accounts of a test application) and is never committed.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Comma-separated addresses that are never a valid target; kept out of the repository on purpose.
FORBIDDEN="${BZ_PERF_FORBIDDEN_HOSTS:-}"

usage() { sed -n '2,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit "${1:-2}"; }
[ $# -ge 1 ] || usage
MODE="$1"; shift
TARGET=""; USERS="$HERE/users.csv"; RATE=5; LIMIT=50; TOTAL=100; SERVICE=600; TRANSPORT=u1; PORT=5060; OUT="$HERE/results"
while [ $# -gt 0 ]; do
  case "$1" in
    --target) TARGET="$2"; shift 2 ;;
    --users) USERS="$2"; shift 2 ;;
    --rate) RATE="$2"; shift 2 ;;
    --limit) LIMIT="$2"; shift 2 ;;
    --total) TOTAL="$2"; shift 2 ;;
    --service) SERVICE="$2"; shift 2 ;;
    --transport) TRANSPORT="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    -h|--help) usage 0 ;;
    *) echo "unknown option $1" >&2; usage ;;
  esac
done

[ "${BZ_PERF_ACK:-}" = "dev-server-only" ] || { echo "set BZ_PERF_ACK=dev-server-only to confirm that the target is a development server you own" >&2; exit 2; }
[ -n "$TARGET" ] || { echo "--target is required" >&2; exit 2; }
[ -f "$USERS" ] || { echo "users file $USERS not found (generate it from the panel; see users.csv.example)" >&2; exit 2; }

HOST="${TARGET#sip:}"; HOST="${HOST#sips:}"; HOST="${HOST%%[:/;]*}"
case "$HOST" in localhost|127.*|::1) echo "refusing a loopback target" >&2; exit 2 ;; esac
RESOLVED="$( (getent ahosts "$HOST" 2>/dev/null || true) | awk '{print $1}' | sort -u | tr '\n' ' ')"
[ -n "$RESOLVED" ] || RESOLVED="$HOST"
for a in $RESOLVED; do
  case ",$FORBIDDEN," in *",$a,"*) ;; *) continue ;; esac; { echo "refusing $HOST: it resolves to $a, a production server of another product" >&2; exit 2; }
done
command -v sipp >/dev/null || { echo "sipp is not installed (apt install sip-tester)" >&2; exit 2; }
case "$MODE" in
  register) SCEN="$HERE/register.xml" ;;
  calls) SCEN="$HERE/uac-echo.xml" ;;
  *) echo "mode must be register or calls" >&2; usage ;;
esac

mkdir -p "$OUT"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
STAT="$OUT/$MODE-$STAMP.csv"
cat <<PLAN

Plan: SIPp $MODE against $HOST ($RESOLVED) port $PORT, rate $RATE/s, at most $LIMIT concurrent, $TOTAL in total.
Reminder: this machine's IP must be allowed in the SIP firewall and ignored by fail2ban for the run; remove both afterwards.
Press Ctrl+C within 5 s to abort.

PLAN
sleep 5

set +e
sipp "$HOST:$PORT" -sf "$SCEN" -inf "$USERS" -s "$SERVICE" -t "$TRANSPORT" -r "$RATE" -l "$LIMIT" -m "$TOTAL" \
  -trace_stat -stf "$STAT" -fd 5 -nostdin -bg=false 2>"$OUT/$MODE-$STAMP.err"
RC=$?
set -e

echo
echo "SIPp exit code: $RC (0 = every call succeeded)"
echo "Statistics: $STAT"
if [ -f "$STAT" ]; then
  # last line of the cumulative statistics: successful and failed calls, response time
  HDR="$(head -n 1 "$STAT")"
  echo "$HDR" | tr ';' '\n' | grep -n -E '^(SuccessfulCall\(C\)|FailedCall\(C\)|ResponseTime1\(C\)|ResponseTime1StDev\(C\)|CallRate\(C\)|Retransmissions\(C\))' || true
fi
echo "Targets to compare with are in docs/TESTING.md (Phase 13). They are targets to measure, not guarantees."
exit "$RC"
