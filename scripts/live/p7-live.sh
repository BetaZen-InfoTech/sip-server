#!/bin/bash
# Live test of the Phase 7 call runtime against the real Asterisk, ARI and MongoDB on the dev server.
# usage (root, on the server): mkdir -m 700 /root/bzp7; copy scripts/live/* there; bash /root/bzp7/p7-live.sh
# Adds two test endpoints (DB + Asterisk), runs real SIP calls with RTP, then restores everything.
set -u
H=/usr/lib/betazen-sip/helpers/bz-helper
NODE=/opt/betazen-sip/runtime/node/bin/node
R=/opt/betazen-sip/current/apps/api/dist/telephony/asterisk-render.js
W="$(cd "$(dirname "$0")" && pwd)"   # copy scripts/live to a root-only directory on the server, e.g. /root/bzp7
KEEP=/var/lib/betazen-sip/asterisk-config
PASS=0; FAILN=0
ok() { echo "PASS: $*"; PASS=$((PASS+1)); }
bad() { echo "FAIL: $*"; FAILN=$((FAILN+1)); }
now() { date +%s%3N; }
DB() { "$NODE" "$W/p7db.cjs" "$@"; }
jget() { python3 -c "import json,sys;d=json.load(sys.stdin);print(d.get('$1') if d.get('$1') is not None else '')"; }
app_up() { asterisk -rx "ari show apps" 2>/dev/null | grep -qw bz-calls; }
wait_app() { local i; for i in $(seq 1 "$2"); do if app_up; then [ "$1" = up ] && return 0; else [ "$1" = down ] && return 0; fi; sleep 1; done; return 1; }

cd "$W" || exit 1
T0=$(now)
rm -rf orig; cp -a /etc/asterisk/betazen orig
[ -f "$KEEP/applied-revision" ] && cp -a "$KEEP/applied-revision" orig.applied-revision
TPW="$(openssl rand -hex 12)"; export TPW

echo "== P0 call runtime prerequisites installed by s117"
app_up && ok "ARI app bz-calls registered" || bad "bz-calls not registered"
asterisk -rx "module show like cdr_custom" | grep -q "cdr_custom.so" && ok "cdr_custom loaded" || bad "cdr_custom not loaded"
[ "$(readlink /var/log/asterisk/cdr-custom)" = /var/lib/betazen-cdr ] && ok "cdr-custom -> /var/lib/betazen-cdr" || bad "cdr-custom link: $(ls -ld /var/log/asterisk/cdr-custom 2>&1)"
grep -q '^betazen.csv => v1,' /etc/asterisk/cdr_custom.conf && ok "cdr_custom mapping present" || bad "mapping missing"
[ -s /var/lib/asterisk/sounds/en/custom/bz-recording-notice.wav ] && ok "recording notice prompt present" || bad "notice prompt missing"
asterisk -rx "moh show classes" | grep -q "Class: default" && ok "music on hold class default" || bad "no MOH class"
[ "$(DB setting calls.runtime_mode)" = '"controlled"' ] && ok "calls.runtime_mode = controlled" || bad "runtime_mode $(DB setting calls.runtime_mode)"

echo "== P1 test endpoints and a controlled-mode configuration (rev 9101)"
DB insert-eps || { echo "cannot add test endpoints; aborting"; exit 1; }
TPW="$TPW" "$NODE" --input-type=module -e "
import { renderAsterisk, passwordMd5 } from '$R';
import fs from 'node:fs';
const ep = (u, x, out) => ({ username: u, extension: x, displayName: 'Live test', codecs: ['alaw','ulaw'], maxContacts: 1,
  passwordMd5: passwordMd5(u, process.env.TPW), outbound: out });
const r = renderAsterisk({ revision: 9101, callRuntime: 'controlled',
  endpoints: [ep('bztesta', '1091', { trunkName: 'testtrunk', callerE164: '+918000000001', allowedPrefixes: ['+91'] }), ep('bztestb', '1092', null)],
  trunks: [{ name: 'testtrunk', operator: 'generic', authMode: 'ip', host: '203.0.113.10', port: 5060, transport: 'udp',
    matchCidrs: ['203.0.113.0/24'], codecs: ['alaw'], dtmfMode: 'rfc4733', numberFormat: 'e164', maxChannels: 2,
    username: null, password: null, fromDomain: null,
    dids: [{ e164: '+918000000001', endpointUsername: 'bztestb', label: 'Live test DID' }] }] });
fs.writeFileSync('p9101', r.pjsip); fs.writeFileSync('d9101', r.dialplan);
" || { echo "render failed"; DB remove-eps; exit 1; }
if cat p9101 d9101 | "$H" asterisk-apply 9101 "$(stat -c%s p9101)" "$(sha256sum < p9101 | cut -c1-64)" "$(stat -c%s d9101)" "$(sha256sum < d9101 | cut -c1-64)" > apply.log 2>&1; then ok "controlled configuration applied (helper accepted Stasis)"; else bad "apply 9101: $(tail -3 apply.log)"; fi
asterisk -rx "dialplan show 1092@bz-internal" | grep -q "Stasis(bz-calls,ep,bztestb)" && ok "1092 goes to Stasis" || bad "no Stasis for 1092"

echo "== P2 internal call through the runtime: bridge, RTP both ways, hangup, CDR"
python3 sipua.py uas bztestb 40 > uas1.log 2>&1 & UP=$!
sleep 2
T1=$(now)
python3 sipua.py call bztesta 1092 8 > call1.log 2>&1 & CP=$!
sleep 5
S="$(DB session "$T1")"; echo "   session: $S"
[ "$(echo "$S" | jget state)" = active ] && ok "session active while talking" || bad "session state $(echo "$S" | jget state)"
[ "$(echo "$S" | jget legs)" = "caller:up,callee:up" ] && ok "two legs up" || bad "legs $(echo "$S" | jget legs)"
B="$(echo "$S" | jget bridge)"
[ -n "$B" ] && asterisk -rx "bridge show all" | grep -q "$B" && ok "Asterisk bridge $B exists" || bad "bridge not found"
wait $CP && ok "caller: $(tr '\n' ' ' < call1.log)" || bad "caller: $(tr '\n' ' ' < call1.log)"
wait $UP && ok "callee: $(tr '\n' ' ' < uas1.log)" || bad "callee: $(tr '\n' ' ' < uas1.log)"
sleep 2
S="$(DB session "$T1")"
[ "$(echo "$S" | jget state)" = completed ] && [ "$(echo "$S" | jget end_reason)" = normal ] && ok "session completed, normal" || bad "after hangup: $S"
for i in $(seq 1 20); do C="$(DB cdr "$T1")"; [ "$(echo "$C" | jget rows)" != 0 ] && break; sleep 1; done
[ "$(echo "$C" | jget rows)" != 0 ] && ok "CDR ingested: $C" || bad "no CDR row ($C); csv tail: $(tail -c 300 /var/lib/betazen-cdr/betazen.csv 2>&1)"
[ "$(echo "$C" | jget linked)" != 0 ] && ok "CDR linked to the session" || bad "CDR not linked ($C)"

echo "== P3 API restart in the middle of a call"
python3 sipua.py uas bztestb 70 > uas2.log 2>&1 & UP=$!
sleep 2
T2=$(now)
python3 sipua.py call bztesta 1092 30 > call2.log 2>&1 & CP=$!
sleep 6
systemctl restart betazen-api
wait_app up 60 && ok "runtime reconnected after the restart" || bad "bz-calls not back"
sleep 4
S="$(DB session "$T2")"; echo "   session after restart: $S"
[ "$(echo "$S" | jget state)" = active ] && ok "call still active after the API restart" || bad "state after restart $(echo "$S" | jget state)"
wait $CP && ok "media kept flowing: $(tr '\n' ' ' < call2.log)" || bad "caller: $(tr '\n' ' ' < call2.log)"
wait $UP || true
sleep 2
[ "$(DB session "$T2" | jget state)" = completed ] && ok "session completed after hangup" || bad "final state $(DB session "$T2")"

echo "== P4 outbound the database does not allow is refused by the runtime"
T3=$(now)
python3 sipua.py fail bztesta +918000000099 > out1.log 2>&1 && ok "refused: $(tr '\n' ' ' < out1.log)" || bad "outbound: $(tr '\n' ' ' < out1.log)"
sleep 1
S="$(DB session "$T3")"
[ "$(echo "$S" | jget state)" = failed ] && ok "refusal stored: $(echo "$S" | jget text)" || bad "refusal session: $S"
[ "$(DB audit calls.outbound.refused "$T3")" -ge 1 ] && ok "refusal audited" || bad "no audit entry"

echo "== P5 runtime down: internal calls fall back to Dial, outbound fails closed"
systemctl stop betazen-api
wait_app down 30 && ok "bz-calls gone with the API stopped" || bad "bz-calls still registered"
python3 sipua.py uas bztestb 30 > uas3.log 2>&1 & UP=$!
sleep 2
python3 sipua.py call bztesta 1092 4 > call3.log 2>&1 && ok "internal call connected without the runtime: $(tr '\n' ' ' < call3.log)" || bad "fallback: $(tr '\n' ' ' < call3.log) | callee: $(tr '\n' ' ' < uas3.log)"
wait $UP || true
python3 sipua.py fail bztesta +918000000099 > out2.log 2>&1 && ok "outbound refused while down: $(tr '\n' ' ' < out2.log)" || bad "outbound while down: $(tr '\n' ' ' < out2.log)"
systemctl start betazen-api
wait_app up 60 && ok "runtime back" || bad "runtime did not come back"

echo "== P6 helper status lists the app"
"$H" asterisk-status 2>/dev/null | grep -q "bz-calls" && ok "asterisk-status shows bz-calls" || bad "status lacks bz-calls"

echo "== cleanup: restore the original configuration and remove test data"
install -m 0640 -o root -g asterisk orig/pjsip.conf /etc/asterisk/betazen/pjsip.conf
install -m 0640 -o root -g asterisk orig/extensions.conf /etc/asterisk/betazen/extensions.conf
asterisk -rx "module reload res_pjsip.so" >/dev/null; asterisk -rx "dialplan reload" >/dev/null
rm -rf "$KEEP"/rev-910[0-9]
if [ -f orig.applied-revision ]; then cp -a orig.applied-revision "$KEEP/applied-revision"; else rm -f "$KEEP/applied-revision"; fi
DB remove-eps
DB cleanup "$T0"
asterisk -rx "pjsip show endpoint bztesta" 2>&1 | grep -q "Unable to find" && ok "test endpoints removed from Asterisk" || bad "test endpoint still present"
diff -r orig /etc/asterisk/betazen >/dev/null && ok "configuration identical to before the test" || bad "configuration differs"
cd /root && case "$W" in /root/*) rm -rf "$W" ;; esac
echo "RESULT: $PASS passed, $FAILN failed"
