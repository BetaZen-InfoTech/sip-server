#!/bin/bash
# Phase 10 live checks that need NO provider keys and place NO calls (IVR and AI media prerequisites).
# usage (root, on the server): bash p10-live.sh
# The checks that need the panel (media self-test, IVR test call, 5 MB upload) and the ones that need
# provider keys are listed in docs/TESTING.md; this script only prints reminders for them.
set -u
PASS=0; FAILN=0; WARN=0
ok() { echo "PASS: $*"; PASS=$((PASS+1)); }
bad() { echo "FAIL: $*"; FAILN=$((FAILN+1)); }
warn() { echo "WARN: $*"; WARN=$((WARN+1)); }
PROMPTS=/var/lib/betazen-prompts
LINK=/var/lib/asterisk/sounds/bz-prompts

echo "== P0 Asterisk modules needed by IVR and AI media (s118_voice_media)"
for m in chan_rtp res_ari_playbacks format_sln codec_resample res_ari_channels res_ari_bridges; do
  if asterisk -rx "module show like $m" 2>/dev/null | grep -q "$m.so"; then ok "$m loaded"; else bad "$m not loaded"; fi
done
asterisk -rx "ari show apps" 2>/dev/null | grep -qw bz-calls && ok "ARI app bz-calls registered" || bad "bz-calls not registered (call runtime off?)"

echo "== P1 prompts directory and symlink"
if [ -d "$PROMPTS" ]; then
  ok "$PROMPTS exists"
  mode="$(stat -c '%a %U:%G' "$PROMPTS")"
  [ "$mode" = "2750 betazen-api:asterisk" ] && ok "directory mode/owner $mode" || bad "directory is '$mode', expected '2750 betazen-api:asterisk'"
else
  bad "$PROMPTS missing"
fi
if [ -L "$LINK" ] && [ "$(readlink "$LINK")" = "$PROMPTS" ]; then ok "$LINK -> $PROMPTS"; else bad "$LINK is not a link to $PROMPTS ($(ls -ld "$LINK" 2>&1))"; fi
runuser -u asterisk -- test -x "$PROMPTS" 2>/dev/null && ok "asterisk can enter the prompts directory" || bad "asterisk cannot enter $PROMPTS"
# A file written by the API user (umask 077 in the unit) must end up readable by asterisk: the service does chmod 0640.
f="$PROMPTS/.p10-check-$$"
if runuser -u betazen-api -- sh -c "umask 077; : > '$f' && chmod 0640 '$f'" 2>/dev/null; then
  runuser -u asterisk -- test -r "$f" 2>/dev/null && ok "a 0640 file written by betazen-api is readable by asterisk" || bad "asterisk cannot read a 0640 file there"
  rm -f "$f"
else
  warn "could not write a test file as betazen-api (directory permissions?)"
fi

echo "== P2 AI media ports are loopback only"
bad_ports="$(ss -lunH 2>/dev/null | awk '{print $5}' | grep -E ':(4[0-9]{4})$' | grep -v '^127\.0\.0\.1:' || true)"
if [ -z "$bad_ports" ]; then ok "no UDP listener on 4xxxx outside 127.0.0.1"; else bad "non-loopback UDP listeners: $bad_ports"; fi
echo "INFO: media ports exist only while an AI session or self-test is running."

echo "== P3 nginx body limits for IVR and AI routes"
nginx -T 2>/dev/null | grep -q 'voice-prompts' && ok "nginx has the voice-prompts upload location" || bad "nginx has no voice-prompts location (run the installer)"
nginx -T 2>/dev/null | grep -qE 'location ~ \^/admin/v1/\(ivr\|ai\)/' && ok "nginx has the 256k location for /admin/v1/(ivr|ai)" || bad "nginx has no /admin/v1/(ivr|ai) location"

echo "== P4 firewall unchanged: no rule for the media port range"
if ufw status 2>/dev/null | grep -qE '4[0-9]{4}'; then bad "ufw has a rule mentioning 4xxxx ports"; else ok "no firewall rule for the media ports"; fi

echo "== P5 sandbox self-test (prompts_dir_writable)"
if command -v betazen-sip >/dev/null 2>&1; then
  out="$(betazen-sip self-test 2>&1 || true)"
  echo "$out" | grep -q 'prompts_dir_writable' && ok "self-test reports prompts_dir_writable" || warn "prompts_dir_writable not in the self-test output"
else
  warn "betazen-sip CLI not found"
fi

echo
echo "Still to do in the panel (see docs/TESTING.md, Phase 10 live checks):"
echo "  - AI providers > Run self-test (byte order, delay)"
echo "  - IVR > Test call to your extension; upload a 5 MB WAV; apply SIP for a number without an extension"
echo "  - With provider keys: provider tests, AI test call (10 turns), translation, transcription"
echo
echo "RESULT: $PASS passed, $FAILN failed, $WARN warnings"
[ "$FAILN" -eq 0 ]
