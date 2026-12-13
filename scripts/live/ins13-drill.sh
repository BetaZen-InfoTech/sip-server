#!/usr/bin/env bash
# INS-13 live drill: runs the installer lifecycle end to end on a DISPOSABLE, CLEAN Ubuntu 24.04
# server and writes an evidence JSON. It is NOT run by the build or by CI. The row stays BLOCKED
# until you have run it on such a server and read the evidence.
#
#   sudo bash ins13-drill.sh --base https://HOST/PATH --from 0.8.0 --to 0.8.1 \
#        --key-sha256 FINGERPRINT --bootstrap-sha256 BOOTSTRAP_SHA256 --i-will-wipe=$(hostname)  [--evidence /root/ins13-evidence.json]
#
# Needs two signed releases published with scripts/publish-release.sh under --base (the site tree
# holds bootstrap.sh, release-signing.pub and <version>/...). --from and --to must be adjacent:
# --to must not add database migrations, or step 6 reports the by-design refusal to switch code
# back (ADR-50) instead of a rollback. Both releases must be built with the current pipeline
# (the signed manifest carries bundleManifestSha256), and --from must ship the installer's --repair
# (INS-08): the drill stops at once when it does not. --bootstrap-sha256 is the value that
# scripts/publish-release.sh printed; the downloaded bootstrap.sh is checked against it before it runs as root.
#
# What it does (each step is recorded as pass/fail in the evidence):
#   1  clean install of --from through scripts/bootstrap.sh (signature, hashes), health checks
#   2  wipe (uninstall --purge-data), second clean install, new master key (nothing carried over)
#   3  wipe again, install with SIGKILL in the middle of the Asterisk stage, resume, health,
#      master key and completed-stage markers unchanged by the resume
#   4  --repair on the healthy server: secrets unchanged, health
#   5  signed upgrade --from -> --to from the inbox (stage, backup, apply), health
#   6  forced failed upgrade with rollback: a drop-in that makes the new release's API fail to
#      start, upgrade --from -> --to again from a re-installed --from, rollback to --from, health
#   7  port scan of the final state: nothing private on a public address, only expected ports
#
# SAFETY: it refuses to run when
#   - /etc/betazen-sip/PRODUCTION or /var/lib/betazen-sip/PRODUCTION exists (create that file on any real server),
#   - an installation exists that this drill did not create (no /var/lib/betazen-sip/ins13-drill.owned),
#   - Asterisk reports active channels or a PJSIP registration contact,
#   - --i-will-wipe is not exactly this server's hostname.
# It wipes everything the controller keeps on this server. Step 2 places an empty placeholder
# backup file so the uninstaller's "fresh backup" guard lets the wipe through: that is only
# acceptable on a disposable server, which is why the guards above exist.
set -uo pipefail

BASE=""; FROM=""; TO=""; FPR=""; WIPE=""; BSHA=""; EVID="/root/ins13-evidence-$(date -u +%Y%m%dT%H%M%SZ).json"
die() { echo "ins13-drill: $*" >&2; exit 1; }
while [ "$#" -gt 0 ]; do
  case "$1" in
    --base=*) BASE="${1#*=}"; shift ;;       --base) BASE="${2:-}"; shift 2 ;;
    --from=*) FROM="${1#*=}"; shift ;;       --from) FROM="${2:-}"; shift 2 ;;
    --to=*) TO="${1#*=}"; shift ;;           --to) TO="${2:-}"; shift 2 ;;
    --key-sha256=*) FPR="${1#*=}"; shift ;;  --key-sha256) FPR="${2:-}"; shift 2 ;;
    --bootstrap-sha256=*) BSHA="${1#*=}"; shift ;; --bootstrap-sha256) BSHA="${2:-}"; shift 2 ;;
    --i-will-wipe=*) WIPE="${1#*=}"; shift ;;
    --evidence=*) EVID="${1#*=}"; shift ;;   --evidence) EVID="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,/^set -uo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done
[ "$(id -u)" -eq 0 ] || die "run as root"
[[ "$FROM" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$TO" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "--from and --to are required (X.Y.Z)"
[[ "$BASE" =~ ^https://[A-Za-z0-9._~:/%@+-]+$ ]] || die "--base must be an https:// URL"
[[ "$FPR" =~ ^[0-9a-fA-F]{64}$ ]] || die "--key-sha256 is required"
[[ "$BSHA" =~ ^[0-9a-fA-F]{64}$ ]] || die "--bootstrap-sha256 is required (the value publish-release.sh printed)"
HOST="$(hostname)"
[ "$WIPE" = "$HOST" ] || die "--i-will-wipe must equal this server's hostname ($HOST): this drill DELETES all controller data here"
# shellcheck disable=SC1091
. /etc/os-release; [ "${ID:-}" = ubuntu ] && [ "${VERSION_ID:-}" = 24.04 ] || die "needs Ubuntu 24.04"

# ---- production guards
for m in /etc/betazen-sip/PRODUCTION /var/lib/betazen-sip/PRODUCTION; do
  [ ! -e "$m" ] || die "production marker $m found: refusing to run"
done
OWN=/var/lib/betazen-sip/ins13-drill.owned
if [ -d /var/lib/betazen-sip/install-stages ] || [ -f /var/lib/betazen-sip/install-started ] || [ -d /opt/betazen-sip ]; then
  [ -f "$OWN" ] || die "a BetaZen installation exists here that this drill did not create: refusing to run"
fi
if command -v asterisk >/dev/null 2>&1; then
  ch="$(asterisk -rx 'core show channels count' 2>/dev/null | sed -n 's/^\([0-9]*\) active call.*/\1/p' | head -1)"
  if systemctl is-active --quiet asterisk 2>/dev/null; then
    [[ "$ch" =~ ^[0-9]+$ ]] || die "cannot read the active call count from a running Asterisk: refusing to run"
  fi
  [ "${ch:-0}" = 0 ] || die "Asterisk has active calls: refusing to run"
  asterisk -rx 'pjsip show contacts' 2>/dev/null | grep -q '^ *Contact:' && die "PJSIP has registered contacts: refusing to run"
fi

apt-get update -q >/dev/null 2>&1; DEBIAN_FRONTEND=noninteractive apt-get install -y -q jq curl openssl >/dev/null 2>&1 || die "cannot install jq/curl/openssl"
LOGD="$(mktemp -d /root/ins13-logs.XXXXXX)"; chmod 0700 "$LOGD"
STEPS='[]'
record() { # <name> <pass|fail> <detail>
  STEPS="$(jq -c --arg n "$1" --arg s "$2" --arg d "$3" --arg t "$(date -u +%Y-%m-%dT%H:%M:%SZ)" '. + [{name:$n,status:$s,detail:$d,at:$t}]' <<<"$STEPS")"
  echo "[$2] $1: $3"
}
finish() {
  jq -n --argjson steps "$STEPS" --arg host "$HOST" --arg from "$FROM" --arg to "$TO" --arg fpr "$FPR" --arg os "$PRETTY_NAME" \
    --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg logs "$LOGD" \
    '{drill:"INS-13", finishedAt:$at, host:$host, os:$os, from:$from, to:$to, keyFingerprint:$fpr, logs:$logs, steps:$steps,
      allPassed: (($steps|length) > 0 and ([$steps[]|select(.status!="pass")]|length)==0)}' > "$EVID"
  chmod 0600 "$EVID"
  echo "evidence: $EVID"
  # the drill's ownership tag must not outlive the drill on a server that is then kept
  rm -f "$OWN"
  jq -e .allPassed "$EVID" >/dev/null
}
check() { # <name> <command...>: pass when the command exits 0
  local n="$1"; shift
  if "$@" >>"$LOGD/checks.log" 2>&1; then record "$n" pass "ok"; else record "$n" fail "see $LOGD/checks.log"; return 1; fi
}
abort() { record "$1" fail "$2"; finish; exit 1; }

SUMS() { sha256sum "$@" 2>/dev/null | cut -d' ' -f1; }
healthy() { /usr/local/sbin/betazen-sip status >/dev/null && curl -fs -m 5 http://127.0.0.1:3001/admin/v1/health >/dev/null; }
install_health_ok() { grep -q "BZ-HEALTH\|Health check" "$1" && ! grep -q '\[FAIL\]' "$1"; }
bootstrap_install() { # <version> <logname>
  curl -fsSLo "$LOGD/bootstrap.sh" "$BASE/bootstrap.sh" || return 1
  [ "$(sha256sum "$LOGD/bootstrap.sh" | cut -d' ' -f1)" = "${BSHA,,}" ] || { echo "bootstrap.sh does not match --bootstrap-sha256" >"$LOGD/$2.log"; return 1; }
  bash "$LOGD/bootstrap.sh" --base "$BASE" --version "$1" --key-sha256 "$FPR" -- --mongodb=local >"$LOGD/$2.log" 2>&1
}
wipe() {
  local h="$HOST"
  # The uninstaller refuses a purge without a backup from the last day. Placeholder, disposable server only.
  install -d -m 0750 /var/lib/betazen-backups; : > /var/lib/betazen-backups/bk-ins13-drill.tar.age
  bash "/root/betazen-sip-$FROM/install.sh" --uninstall --purge-data --confirm-uninstall="$h" --confirm-purge="$h" >"$LOGD/wipe.log" 2>&1
}
mark_owned() { install -d -m 0750 /var/lib/betazen-sip; date -u +%Y-%m-%dT%H:%M:%SZ > "$OWN"; }
master_sha() { SUMS /etc/betazen-sip/master.key; }

# ---- 1 clean install #1
mark_owned
bootstrap_install "$FROM" install1 || abort "1 clean install" "bootstrap/install failed: $LOGD/install1.log"
grep -q -- '--repair)' "/root/betazen-sip-$FROM/install.sh" || abort "1 --from installer" "the --from release ($FROM) has no --repair (INS-08): use a release that ships it"
check "1 health after clean install" healthy || abort "1 health" "see $LOGD"
install_health_ok "$LOGD/install1.log" && record "1 installer health report" pass "no [FAIL] lines" || record "1 installer health report" fail "see $LOGD/install1.log"
K1="$(master_sha)"

# ---- 2 wipe + clean install #2
wipe || abort "2 wipe" "uninstall --purge-data failed: $LOGD/wipe.log"
[ ! -e /etc/betazen-sip/master.key ] && record "2 wipe removed the master key" pass "ok" || abort "2 wipe" "master.key still present"
bash "/root/betazen-sip-$FROM/install.sh" --release-key="/root/betazen-sip-$FROM/release-signing.pub" >/dev/null 2>&1 || abort "2 re-pin" "could not pin the key"
mark_owned
bash "/root/betazen-sip-$FROM/install.sh" --mongodb=local >"$LOGD/install2.log" 2>&1 || abort "2 second clean install" "failed: $LOGD/install2.log"
check "2 health after second clean install" healthy || abort "2 health" "see $LOGD"
K2="$(master_sha)"
[ -n "$K2" ] && [ "$K1" != "$K2" ] && record "2 second install generated its own master key" pass "differs from install 1" || record "2 second install generated its own master key" fail "identical or missing"

# ---- 3 SIGKILL mid-stage, resume
wipe || abort "3 wipe" "failed: $LOGD/wipe.log"
bash "/root/betazen-sip-$FROM/install.sh" --release-key="/root/betazen-sip-$FROM/release-signing.pub" >/dev/null 2>&1 || abort "3 re-pin" "could not pin the key"
mark_owned
setsid bash "/root/betazen-sip-$FROM/install.sh" --mongodb=local >"$LOGD/install3a.log" 2>&1 &
IPID=$!
for _ in $(seq 1 1800); do
  grep -q 'BEGIN stage=s60_asterisk_build' /var/lib/betazen-sip/install-journal.log 2>/dev/null && break
  kill -0 "$IPID" 2>/dev/null || break
  sleep 2
done
if grep -q 'BEGIN stage=s60_asterisk_build' /var/lib/betazen-sip/install-journal.log 2>/dev/null && kill -0 "$IPID" 2>/dev/null; then
  sleep 20
  kill -KILL -- "-$IPID" 2>/dev/null || kill -KILL "$IPID" 2>/dev/null
  pkill -KILL -f 'asterisk-22' 2>/dev/null; pkill -KILL -x make 2>/dev/null
  sleep 2
  record "3 installer killed during the Asterisk stage" pass "SIGKILL while s60_asterisk_build was running"
else
  abort "3 kill" "the installer was not inside s60_asterisk_build when it was to be killed (see $LOGD/install3a.log)"
fi
K3="$(master_sha)"; DONE_BEFORE="$(ls /var/lib/betazen-sip/install-stages 2>/dev/null | sort | tr '\n' ' ')"
[ ! -f /var/lib/betazen-sip/install-stages/s60_asterisk_build.done ] && record "3 killed stage not marked done" pass "$DONE_BEFORE" || record "3 killed stage not marked done" fail "s60 is marked done"
bash "/root/betazen-sip-$FROM/install.sh" --resume >"$LOGD/install3b.log" 2>&1 || abort "3 resume" "failed: $LOGD/install3b.log"
check "3 health after resume" healthy || abort "3 health" "see $LOGD"
[ "$(master_sha)" = "$K3" ] && record "3 resume kept the master key" pass "unchanged" || record "3 resume kept the master key" fail "changed"
n_skip="$(grep -c "already done" "$LOGD/install3b.log")"; [ "$n_skip" -gt 0 ] && record "3 resume skipped completed stages" pass "$n_skip stages skipped" || record "3 resume skipped completed stages" fail "no stage was skipped"

# ---- 4 repair
S4="$(SUMS /etc/betazen-sip/master.key /etc/betazen-sip/api.env /etc/betazen-sip/runtime.env | tr '\n' ' ')"
bash "/root/betazen-sip-$FROM/install.sh" --repair >"$LOGD/repair.log" 2>&1 || abort "4 repair" "failed: $LOGD/repair.log"
check "4 health after repair" healthy || abort "4 health" "see $LOGD"
[ "$(SUMS /etc/betazen-sip/master.key /etc/betazen-sip/api.env /etc/betazen-sip/runtime.env | tr '\n' ' ')" = "$S4" ] && record "4 repair kept every secret" pass "master.key, api.env, runtime.env unchanged" || record "4 repair kept every secret" fail "a secret file changed"

# ---- upgrade helpers
H=/usr/lib/betazen-sip/helpers/bz-helper
UPD=/var/lib/betazen-sip/updates
fill_inbox() {
  install -d -m 0700 "$UPD/inbox"
  curl -fsS --proto '=https' -o "$UPD/inbox/$TO.manifest.json" "$BASE/$TO/release-manifest.json" &&
  curl -fsS --proto '=https' -o "$UPD/inbox/$TO.manifest.json.sig" "$BASE/$TO/release-manifest.json.sig" &&
  curl -fsS --proto '=https' -o "$UPD/inbox/betazen-sip-$TO.tar.gz" "$BASE/$TO/betazen-sip-$TO.tar.gz"
}
wait_run() { # <runId> -> prints final state
  local f="/var/lib/betazen-ops/status/$1.json" st
  for _ in $(seq 1 900); do
    st="$(jq -r .state "$f" 2>/dev/null || true)"
    case "$st" in succeeded|failed) echo "$st"; return 0 ;; esac
    sleep 4
  done
  echo timeout; return 1
}
cur_version() { sed -n 's/^version //p' /opt/betazen-sip/current/MANIFEST | head -1; }
do_upgrade() { # <logname> -> state in $UPGRADE_STATE, run id in $RUN
  local stage_run; stage_run="$(cat /proc/sys/kernel/random/uuid)"; RUN="$(cat /proc/sys/kernel/random/uuid)"
  fill_inbox || { UPGRADE_STATE=inbox_failed; return 1; }
  env -u SUDO_USER "$H" update-inbox-scan >>"$LOGD/$1.log" 2>&1
  env -u SUDO_USER "$H" update-stage "$TO" "$stage_run" inbox >>"$LOGD/$1.log" 2>&1 || { UPGRADE_STATE=stage_failed; return 1; }
  env -u SUDO_USER "$H" update-apply-start "$TO" "$RUN" >>"$LOGD/$1.log" 2>&1 || { UPGRADE_STATE=start_failed; return 1; }
  UPGRADE_STATE="$(wait_run "$RUN")"
  [ "$UPGRADE_STATE" = succeeded ]
}

# ---- 5 signed upgrade from the inbox
if do_upgrade upgrade; then
  if [ "$(cur_version)" = "$TO" ] && healthy; then record "5 signed upgrade from the inbox" pass "now $TO, healthy"; else record "5 signed upgrade from the inbox" fail "version $(cur_version) or unhealthy"; fi
else
  record "5 signed upgrade from the inbox" fail "state=$UPGRADE_STATE, see $LOGD/upgrade.log and /var/log/betazen-sip/upgrade-$RUN.log"
fi

# ---- 6 forced failed upgrade with rollback (back to --from first)
wipe || abort "6 wipe" "failed: $LOGD/wipe.log"
bash "/root/betazen-sip-$FROM/install.sh" --release-key="/root/betazen-sip-$FROM/release-signing.pub" >/dev/null 2>&1 || abort "6 re-pin" "could not pin the key"
mark_owned
bash "/root/betazen-sip-$FROM/install.sh" --mongodb=local >"$LOGD/install6.log" 2>&1 || abort "6 install for the failure drill" "failed: $LOGD/install6.log"
FROM_DIR="$(readlink -f /opt/betazen-sip/current)"
install -d /etc/systemd/system/betazen-api.service.d
cat > /etc/systemd/system/betazen-api.service.d/zz-ins13-drill.conf <<DROP
[Unit]
StartLimitIntervalSec=0
[Service]
ExecStartPre=/bin/sh -c 'case "\$(readlink -f /opt/betazen-sip/current)" in */releases/$TO-*) exit 1;; esac'
DROP
systemctl daemon-reload
do_upgrade failedupgrade; rc=$?
rm -f /etc/systemd/system/betazen-api.service.d/zz-ins13-drill.conf; rmdir /etc/systemd/system/betazen-api.service.d 2>/dev/null; systemctl daemon-reload
if [ "$rc" -ne 0 ] && [ "$UPGRADE_STATE" = failed ]; then record "6 the forced upgrade failed" pass "run $RUN failed as designed"; else record "6 the forced upgrade failed" fail "state=$UPGRADE_STATE"; fi
RB="$(jq -r '.result.rolledBack // false' "/var/lib/betazen-ops/status/$RUN.json" 2>/dev/null)"
[ "$RB" = true ] && [ "$(readlink -f /opt/betazen-sip/current)" = "$FROM_DIR" ] && record "6 rollback restored the previous release" pass "current is $FROM_DIR" || record "6 rollback restored the previous release" fail "rolledBack=$RB current=$(readlink -f /opt/betazen-sip/current)"
systemctl reset-failed betazen-api 2>/dev/null; systemctl restart betazen-api 2>/dev/null
check "6 health after rollback" healthy

# ---- 7 port scan of the final state
BAD=""
for p in 27017 5432 6379 8088 5038 3001 3000 9464; do
  l="$(ss -H -tuln "( sport = :$p )" | awk '{print $5}' | grep -v '^127\.\|^\[::1\]' || true)"
  [ -z "$l" ] || BAD="$BAD $p($l)"
done
ss -H -tuln | awk '{print $1" "$5}' | sort -u > "$LOGD/listening.txt"
if [ -z "$BAD" ]; then record "7 private ports are loopback only" pass "27017 5432 6379 8088 5038 3001 3000 9464"; else record "7 private ports are loopback only" fail "$BAD"; fi
UNEXPECTED="$(awk '{split($2,a,":"); p=a[length(a)]; if ($2 !~ /^127\./ && $2 !~ /^\[::1\]/ && $2 !~ /^\[::\]:0$/ && p !~ /^(22|80|443|5060|5061|3478|5349|53)$/ && !(p>=10000 && p<=20000) && p !~ /^(51820|51821|51822)$/) print $1" "$2}' "$LOGD/listening.txt" | tr '\n' ';')"
[ -z "$UNEXPECTED" ] && record "7 only expected public ports listen" pass "see $LOGD/listening.txt" || record "7 only expected public ports listen" fail "$UNEXPECTED"
ufw status verbose | grep -q 'Default: deny (incoming)' && record "7 firewall default deny" pass "ok" || record "7 firewall default deny" fail "ufw policy"

finish
