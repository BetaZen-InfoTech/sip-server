#!/usr/bin/env bash
###############################################################################
# Betazen Central SIP - Asterisk one-shot installer (Ubuntu 24.04)
#
# STATUS        : LEGACY PROTOTYPE - do not use. Superseded by install.sh.
#                 It does not detect existing workloads, runs an unconditional
#                 apt upgrade and enables ufw; on a shared server that disrupts
#                 other services. See docs/ARCHITECTURE.md section 1.
# Target        : fresh, dedicated Ubuntu 24.04 LTS only
#
# Idempotent & safe to re-run. Usage on the server:
#     sudo bash install-asterisk.sh
#
# Tunables (override via env):
#     SIP_PORT=5060  RTP_START=10000  RTP_END=20000
#     DO_UPGRADE=1   -> apt full upgrade first (patches the box)
#     ENABLE_UFW=1   -> turn the firewall ON (SSH 22 is allowed first)
###############################################################################
set -euo pipefail

SIP_PORT="${SIP_PORT:-5060}"
RTP_START="${RTP_START:-10000}"
RTP_END="${RTP_END:-20000}"
DO_UPGRADE="${DO_UPGRADE:-auto}"
ENABLE_UFW="${ENABLE_UFW:-auto}"

export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=a
export NEEDRESTART_SUSPEND=1

if [ "$(id -u)" -ne 0 ]; then echo "Run as root (sudo)."; exit 1; fi

# ---------------------------------------------------------------------------
# Shared-server safety (added 2026-12-09). This script was once run on the
# Caller Value production box: it enabled ufw with only 22/5060/RTP open, and
# every app call broke (LiveKit + coturn run on the host network, so ufw
# filtered them). On a shared server we now: skip `apt upgrade` (restarts
# Docker), never switch ufw on ourselves, refuse port clashes, and re-allow
# every port the existing workloads already use before touching the firewall.
# ---------------------------------------------------------------------------
SHARED=0
if command -v docker >/dev/null 2>&1 && [ -n "$(docker ps -q 2>/dev/null)" ]; then SHARED=1; fi
if ss -H -tulpn 2>/dev/null | awk '{print $5, $7}' \
   | grep -vE '^(127\.|\[::1\]|\[::ffff:127\.)' \
   | grep -vE '"(sshd|systemd-resolve|asterisk|chronyd)"' | grep -q .; then SHARED=1; fi
[ "$DO_UPGRADE" = auto ] && { [ "$SHARED" = 1 ] && DO_UPGRADE=0 || DO_UPGRADE=1; }
[ "$ENABLE_UFW" = auto ] && { [ "$SHARED" = 1 ] && ENABLE_UFW=0 || ENABLE_UFW=1; }
[ "$SHARED" = 1 ] && echo "!! Shared server detected (other services running): no apt upgrade, ufw state left as-is."

# Host-network media ranges that are not visible as listening sockets.
LIVEKIT_PRESENT=0; COTURN_PRESENT=0
if pgrep -x livekit-server >/dev/null 2>&1 || docker ps --format '{{.Image}} {{.Names}}' 2>/dev/null | grep -qi livekit/livekit-server; then LIVEKIT_PRESENT=1; fi
if pgrep -x turnserver >/dev/null 2>&1 || docker ps --format '{{.Image}} {{.Names}}' 2>/dev/null | grep -qi coturn; then COTURN_PRESENT=1; fi

overlaps() { [ "$1" -le "$4" ] && [ "$3" -le "$2" ]; }   # [a1,a2] vs [b1,b2]
if [ "$LIVEKIT_PRESENT" = 1 ] && overlaps "$RTP_START" "$RTP_END" 50000 60000; then
  echo "ABORT: RTP ${RTP_START}-${RTP_END} overlaps LiveKit media 50000-60000/udp. Pick another RTP range."; exit 1
fi
if [ "$COTURN_PRESENT" = 1 ] && overlaps "$RTP_START" "$RTP_END" 49160 49200; then
  echo "ABORT: RTP ${RTP_START}-${RTP_END} overlaps coturn relay 49160-49200/udp. Pick another RTP range."; exit 1
fi
if ss -H -lunp 2>/dev/null | awk '{print $4, $6}' | grep -E "[:.]${SIP_PORT} " | grep -vq '"asterisk"'; then
  echo "ABORT: udp/${SIP_PORT} is already used by another service (e.g. LiveKit SIP). Set SIP_PORT=..."; exit 1
fi

# Re-allow what the existing workloads need, BEFORE any firewall change.
preserve_existing_ports() {
  command -v ufw >/dev/null 2>&1 || return 0
  # Caller Value ships its own additive rule script; prefer it when present.
  local cv
  for cv in /usr/local/sbin/callervalue-firewall /root/caller-value/server-setup/firewall.sh; do
    if [ -f "$cv" ]; then bash "$cv" || true; break; fi
  done
  # Every publicly listening TCP/UDP port that exists right now.
  local proto addr port
  while read -r proto addr; do
    port="${addr##*:}"
    case "$addr" in 127.*|"[::1]"*|"[::ffff:127."*) continue ;; esac
    [[ "$port" =~ ^[0-9]+$ ]] || continue
    ufw allow "${port}/${proto}" comment 'preserved by install-asterisk.sh' >/dev/null 2>&1 || true
  done < <(ss -H -tuln 2>/dev/null | awk '{print $1, $5}')
  if [ "$LIVEKIT_PRESENT" = 1 ]; then
    for r in 7880/tcp 7881/tcp 7882/udp 50000:60000/udp; do ufw allow "$r" comment 'preserved: LiveKit' >/dev/null 2>&1 || true; done
  fi
  if [ "$COTURN_PRESENT" = 1 ]; then
    for r in 3478/tcp 3478/udp 5349/tcp 49160:49200/udp; do ufw allow "$r" comment 'preserved: coturn' >/dev/null 2>&1 || true; done
  fi
}

wait_apt() {
  for i in $(seq 1 60); do
    if fuser /var/lib/dpkg/lock-frontend >/dev/null 2>&1 \
       || fuser /var/lib/apt/lists/lock  >/dev/null 2>&1 \
       || fuser /var/lib/dpkg/lock       >/dev/null 2>&1; then
      echo "  ...apt is busy, waiting ($i)"; sleep 5
    else return 0; fi
  done
}

echo "=============================================================="
echo " Betazen Asterisk installer  |  SIP udp/$SIP_PORT  RTP $RTP_START-$RTP_END"
echo "=============================================================="

echo "[1/8] apt update"
wait_apt; apt-get update -y

if [ "$DO_UPGRADE" = "1" ]; then
  echo "[2/8] apt upgrade (patching system)"
  wait_apt; apt-get upgrade -y
else
  echo "[2/8] skipping system upgrade (DO_UPGRADE=0)"
fi

echo "[3/8] install asterisk + VoIP tooling"
wait_apt; apt-get install -y \
  asterisk asterisk-core-sounds-en \
  sngrep tcpdump net-tools \
  chrony ufw curl ca-certificates

echo "[4/8] enable time sync (chrony)"
systemctl enable --now chrony 2>/dev/null || systemctl enable --now chronyd 2>/dev/null || true

echo "[5/8] back up existing /etc/asterisk"
[ -d /etc/asterisk.orig ] || cp -a /etc/asterisk /etc/asterisk.orig
cp -a /etc/asterisk "/etc/asterisk-backup-$(date +%F-%H%M%S)"
mkdir -p /etc/asterisk/trunks /etc/asterisk/dialplans /etc/asterisk/keys

echo "[6/8] write rtp.conf / pjsip.conf / extensions.conf"

cat > /etc/asterisk/rtp.conf <<EOF
[general]
rtpstart=${RTP_START}
rtpend=${RTP_END}
strictrtp=yes
icesupport=no
EOF

cat > /etc/asterisk/pjsip.conf <<EOF
;=== Betazen Central SIP - PJSIP ============================================
[global]
type=global
user_agent=Betazen-Central-SIP

; Base UDP transport. Listens on all interfaces for now so it is testable.
; PRODUCTION (per blueprint): rebind to the WireGuard VPN IP, e.g.
;   bind=10.77.0.1:${SIP_PORT}   and close public ${SIP_PORT} on the firewall.
[transport-udp]
type=transport
protocol=udp
bind=0.0.0.0:${SIP_PORT}

; ---- Operator trunks: uncomment once WireGuard VPN + operator IPs are set ----
;#include "trunks/jio.conf"
;#include "trunks/airtel.conf"
;#include "trunks/vi.conf"
;#include "trunks/meta.conf"

; ---- Sample test softphone (enable deliberately; use a strong password) ------
;[1001]
;type=endpoint
;transport=transport-udp
;context=default
;disallow=all
;allow=ulaw
;allow=alaw
;auth=1001-auth
;aors=1001-aor
;[1001-auth]
;type=auth
;auth_type=userpass
;username=1001
;password=CHANGE-ME-STRONG
;[1001-aor]
;type=aor
;max_contacts=1
EOF

cat > /etc/asterisk/extensions.conf <<EOF
[general]
static=yes
writeprotect=no
clearglobalvars=no

[globals]

[default]
; Echo / two-way audio test -> dial 600
exten => 600,1,NoOp(Betazen echo test)
 same => n,Answer()
 same => n,Playback(demo-echotest)
 same => n,Echo()
 same => n,Playback(demo-echodone)
 same => n,Hangup()

; Operator inbound contexts (fill DIDs when trunks go live)
[from-jio]
[from-airtel]
[from-vi]
[from-meta]
EOF

chown -R asterisk:asterisk /etc/asterisk 2>/dev/null || true

echo "[7/8] enable + (re)start asterisk"
systemctl enable asterisk >/dev/null 2>&1 || true
systemctl restart asterisk
sleep 3

echo "[8/8] firewall rules (SSH + existing services first, so nothing is locked out)"
preserve_existing_ports
ufw allow 22/tcp                     >/dev/null 2>&1 || true
ufw allow OpenSSH                    >/dev/null 2>&1 || true
ufw allow ${SIP_PORT}/udp            >/dev/null 2>&1 || true
ufw allow ${RTP_START}:${RTP_END}/udp >/dev/null 2>&1 || true
if [ "$ENABLE_UFW" = "1" ]; then
  yes | ufw enable >/dev/null 2>&1 || ufw --force enable || true
  echo "  ufw ENABLED (22/tcp, ${SIP_PORT}/udp, ${RTP_START}-${RTP_END}/udp allowed)"
else
  echo "  ufw rules staged but NOT enabled (ENABLE_UFW=0)"
fi

echo
echo "=================== VERIFY ==================="
echo "-- service --";      systemctl is-active asterisk
echo "-- version --";      asterisk -rx "core show version"
echo "-- transports --";   asterisk -rx "pjsip show transports"
echo "-- modules(pjsip)--";asterisk -rx "module show like res_pjsip.so" | tail -2
echo "-- dialplan --";     asterisk -rx "dialplan show default" | head -6
echo "-- listening --";    ss -lunp 2>/dev/null | grep ":${SIP_PORT}" || echo "  (5060 not shown - check 'asterisk -rx \"pjsip show transports\"')"
echo "-- firewall --";     ufw status verbose 2>/dev/null | head -12 || true
echo "=============================================="
echo "DONE. CLI: sudo asterisk -rvvv   | Echo test extension: 600"
