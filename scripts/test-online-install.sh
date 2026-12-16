#!/usr/bin/env bash
# Linux check of the one-command install (INS-14) with the things jest cannot have on every machine:
# root, a real pipe into "sudo bash", and systemd for --detach. Run by CI on ubuntu-24.04:
#
#   sudo bash scripts/test-online-install.sh
#
# It builds a tiny fake release signed with a throwaway key, serves it from file:// in the layout of
# GitHub Releases and drives install.sh in its test mode (BZ_ONLINE_TEST=1). The "installer" inside
# the fake release only writes to the installer log, so nothing is installed on the machine; the
# log directory /var/log/betazen-sip and the transient unit betazen-install are the only traces.
set -euo pipefail
cd "$(dirname "$0")/.."
[ "$(id -u)" -eq 0 ] || { echo "run as root (sudo)"; exit 1; }
command -v systemd-run >/dev/null 2>&1 && [ -d /run/systemd/system ] || { echo "needs systemd"; exit 1; }
# It stops the unit betazen-install and writes to the installer log: never on a server with an installation.
[ ! -e /etc/betazen-sip ] && [ ! -e /opt/betazen-sip ] || { echo "refused: a BetaZen installation exists on this machine"; exit 1; }
REPO="$PWD"
T="$(mktemp -d)"
trap 'systemctl stop betazen-install.service >/dev/null 2>&1 || true; systemctl reset-failed betazen-install.service >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
V=1.2.3; NAME="betazen-sip-$V"; LOG=/var/log/betazen-sip/install.log
pass=0; failn=0
check() { # <name> <expected exit> <text that must be in the output> <output> <exit>
  if [ "$5" -eq "$2" ] && grep -qF -- "$3" <<<"$4"; then pass=$((pass + 1)); echo "ok   $1"; return 0; fi
  failn=$((failn + 1)); echo "FAIL $1 (exit $5, wanted $2 and '$3')"; echo "$4" | sed 's/^/     | /'
  # In GitHub Actions the failure and the end of the output become an annotation on the run.
  [ -z "${GITHUB_ACTIONS:-}" ] || echo "::error title=online install: $1::exit $5, wanted $2 and '$3'%0A$(tail -n 12 <<<"$4" | sed 's/%/%25/g' | tr '\n' '\r' | sed 's/\r/%0A/g')"
}

# ---- fake release: the bundled "installer" reads how to behave from a control file
mkdir -p "$T/dist/$NAME/release" "$T/ctl"; chmod 0755 "$T" "$T/ctl"
cat > "$T/dist/$NAME/install.sh" <<EOF
#!/usr/bin/env bash
ctl="$T/ctl"
install -d -m 0750 /var/log/betazen-sip
echo "FAKE-INSTALLER args=[\$*] stdin=\$([ -t 0 ] && echo tty || echo notty)"
echo "FAKE-INSTALLER started args=[\$*]" >> $LOG
sleep "\$(cat "\$ctl/sleep" 2>/dev/null || echo 0)"
rc="\$(cat "\$ctl/rc" 2>/dev/null || echo 0)"
if [ "\$rc" = 0 ]; then echo "BETAZEN-INSTALL-END status=ok" >> $LOG; else echo "FAKE-INSTALLER failing" >> $LOG; fi
exit "\$rc"
EOF
echo payload > "$T/dist/$NAME/release/payload.txt"
printf 'version %s\ncommit test\nfile %s  payload.txt\n' "$V" "$(sha256sum "$T/dist/$NAME/release/payload.txt" | cut -d' ' -f1)" > "$T/dist/$NAME/release/MANIFEST"
tar -C "$T/dist" -czf "$T/dist/$NAME.tar.gz" "$NAME"
sha() { sha256sum "$1" | cut -d' ' -f1; }
cat > "$T/dist/$NAME/release-manifest.json" <<EOF
{
  "schema": 1,
  "product": "betazen-sip-controller",
  "version": "$V",
  "channel": "stable",
  "artifact": {
    "file": "$NAME.tar.gz",
    "bytes": $(stat -c %s "$T/dist/$NAME.tar.gz"),
    "sha256": "$(sha "$T/dist/$NAME.tar.gz")"
  },
  "installerSha256": "$(sha "$T/dist/$NAME/install.sh")",
  "bundleManifestSha256": "$(sha "$T/dist/$NAME/release/MANIFEST")"
}
EOF
openssl genpkey -algorithm ed25519 -out "$T/key.pem" 2>/dev/null
openssl pkey -in "$T/key.pem" -pubout -out "$T/key.pub"
FPR="$(openssl pkey -pubin -in "$T/key.pub" -outform DER | sha256sum | cut -d' ' -f1)"
bash scripts/sign-release.sh "$T/dist/$NAME/release-manifest.json" "$T/key.pem" >/dev/null
bash scripts/release-assets.sh --dist "$T/dist" --version "$V" --out "$T/site/download/v$V" --pubkey "$T/key.pub" >/dev/null
mkdir -p "$T/site/latest/download"; cp "$T/site/download/v$V/release-manifest.json" "$T/site/latest/download/"

n=0
run() { # options... : the installer text comes through a real pipe, as with curl
  n=$((n + 1))
  cat "$REPO/install.sh" | env BZ_ONLINE_TEST=1 BZ_ONLINE_TEST_DETACH=1 BZ_ONLINE_BASE="file://$T/site" BZ_ONLINE_DIR="$T/dest-$n" \
    bash -s -- --key-sha256="$FPR" "$@" 2>&1
}
set_ctl() { echo "$1" > "$T/ctl/sleep"; echo "$2" > "$T/ctl/rc"; }

# 1. piped, foreground
set_ctl 0 0; rc=0; out="$(run --domain=example.com)" || rc=$?
check "piped: the verified bundle's installer runs with the remaining options" 0 "FAKE-INSTALLER args=[--domain=example.com]" "$out" "$rc"
# the sender of the script (curl in real life) must be able to finish writing: no broken pipe
rc=0; (set -o pipefail; head -c 100000000 "$REPO/install.sh" | env BZ_ONLINE_TEST=1 BZ_ONLINE_NO_RUN=1 BZ_ONLINE_BASE="file://$T/site" BZ_ONLINE_DIR="$T/dest-pipe" bash -s -- --key-sha256="$FPR" >/dev/null 2>&1) || rc=$?
check "piped: the whole script is read, the sender sees no broken pipe" 0 "" "" "$rc"
check "piped: the signature was checked" 0 "manifest signed by the release key $FPR" "$out" "$rc"

# 2. piped, foreground, the installer fails
set_ctl 0 5; rc=0; out="$(run)" || rc=$?
check "piped: the installer's exit status comes back" 5 "FAKE-INSTALLER args=[]" "$out" "$rc"

# 3. --detach: runs as the unit betazen-install, the log is followed, success is reported
set_ctl 6 0; rc=0; out="$(run --detach --domain=example.com)" || rc=$?
check "--detach: started as a systemd unit" 0 "installation started as the systemd unit betazen-install" "$out" "$rc"
check "--detach: the log was followed to the end" 0 "BETAZEN-INSTALL-END status=ok" "$out" "$rc"
check "--detach: the unit got the remaining options" 0 "FAKE-INSTALLER started args=[--domain=example.com]" "$(tail -n 5 "$LOG")" 0

# 4. --detach, the installer fails: non-zero, and the failed unit does not block the next run
set_ctl 2 3; rc=0; out="$(run --detach)" || rc=$?
check "--detach: a failed installation is reported" 1 "the installation did not finish" "$out" "$rc"
set_ctl 1 0; rc=0; out="$(run --detach)" || rc=$?
check "--detach: the next run starts after a failed one" 0 "BETAZEN-INSTALL-END status=ok" "$out" "$rc"

# 5. a second command while a detached run is going follows that run instead of starting another
set_ctl 12 0
run --detach > "$T/first.log" 2>&1 &
first=$!
for _ in $(seq 1 20); do systemctl is-active --quiet betazen-install.service && break; sleep 0.5; done
rc=0; out="$(run --detach)" || rc=$?
check "second command: follows the running installation" 0 "an installation is already running" "$out" "$rc"
check "second command: did not download or unpack again" 0 "BETAZEN-INSTALL-END status=ok" "$out" "$rc"
if grep -qF "[3/5]" <<<"$out"; then failn=$((failn + 1)); echo "FAIL second command downloaded the release again"; else pass=$((pass + 1)); echo "ok   second command stopped before the download"; fi
frc=0; wait "$first" || frc=$?
check "first command: finished normally" 0 "BETAZEN-INSTALL-END status=ok" "$(cat "$T/first.log")" "$frc"

# 6. RELEASE_KEY in a --config file is the key the owner trusts: it counts like --key-sha256
run_cfg() { # <site> <config file>
  n=$((n + 1))
  cat "$REPO/install.sh" | env BZ_ONLINE_TEST=1 BZ_ONLINE_BASE="file://$1" BZ_ONLINE_DIR="$T/dest-$n" bash -s -- --config="$2" --check 2>&1
}
set_ctl 0 0
openssl genpkey -algorithm ed25519 -out "$T/other.pem" 2>/dev/null
openssl pkey -in "$T/other.pem" -pubout -out "$T/other.pub"
chmod 0644 "$T/key.pub" "$T/other.pub"
printf 'RELEASE_KEY=%s\n' "$T/key.pub" > "$T/good.conf"; printf 'RELEASE_KEY=%s\n' "$T/other.pub" > "$T/other.conf"
chmod 0600 "$T/good.conf" "$T/other.conf"
rc=0; out="$(run_cfg "$T/site" "$T/good.conf")" || rc=$?
check "--config RELEASE_KEY: the release signed by that key is accepted" 0 "manifest signed by the release key $FPR" "$out" "$rc"
rc=0; out="$(run_cfg "$T/site" "$T/other.conf")" || rc=$?
check "--config RELEASE_KEY: a release signed by another key is refused" 1 "but the expected key is" "$out" "$rc"
# the same release without its signature
mkdir -p "$T/usite/download/v$V" "$T/usite/latest/download"
cp "$T/site/download/v$V/release-manifest.json" "$T/site/download/v$V/$NAME.tar.gz" "$T/usite/download/v$V/"
cp "$T/site/latest/download/release-manifest.json" "$T/usite/latest/download/"
rc=0; out="$(run_cfg "$T/usite" "$T/good.conf")" || rc=$?
check "--config RELEASE_KEY: an unsigned release is refused" 1 "is not signed" "$out" "$rc"
if grep -qF "FAKE-INSTALLER" <<<"$out"; then failn=$((failn + 1)); echo "FAIL the unsigned release was run"; else pass=$((pass + 1)); echo "ok   the unsigned release was not run"; fi

# 7. a failed check leaves no directory behind, so the next run is not blocked
if ls -d "$T"/dest-*/betazen-sip-* 2>/dev/null | grep -q '\.new\.'; then failn=$((failn + 1)); echo "FAIL a staging directory was left behind"; else pass=$((pass + 1)); echo "ok   no staging directory left behind"; fi

echo "online install (Linux): $pass passed, $failn failed"
[ "$failn" -eq 0 ]
