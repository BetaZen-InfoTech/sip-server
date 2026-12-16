#!/usr/bin/env bash
###############################################################################
# BetaZen SIP Controller - server installer
#
# Target : fresh, dedicated Ubuntu 24.04 LTS x86_64 server (root)
# Scope  : infrastructure (Asterisk, MongoDB, Redis, Nginx, firewall, WireGuard
#          keys, fail2ban) + the controller application from the release bundle
#          next to this script (Node.js runtime, owner API, admin panel served
#          over HTTPS on the server IP with a self-signed certificate until a
#          domain is configured).
#
# One-command install or upgrade (online mode, INS-14): on a fresh Ubuntu 24.04 server, as root,
#
#   curl -fsSL https://raw.githubusercontent.com/BetaZen-InfoTech/sip-server/main/install.sh | sudo bash
#
#   Options go after "bash -s --":  ... | sudo bash -s -- --domain=example.com --detach
#   The same happens when this file is run without a release/ directory next to it
#   (curl -fsSLo install.sh <url>; sudo bash install.sh). Online mode downloads the newest
#   published release from GitHub Releases, checks it (when the release is signed: the Ed25519
#   signature of the manifest against the release key; always: size and SHA-256 of the archive,
#   the installer and the bundle list, against that manifest),
#   unpacks it to /root/betazen-sip-<version> and runs the installer from that bundle with the
#   same options. Running it again later upgrades an existing installation; data is kept.
#   --release=X.Y.Z      install that published version instead of the newest one
#   --key-sha256=HEX     accept only a release signed by the key with this fingerprint
#                        (the SHA-256 printed on the release page; implies --require-signature)
#   --require-signature  refuse a release that has no signature (default: an unsigned release
#                        is accepted on a server that pins no release key, after a warning;
#                        its integrity is then checked by SHA-256 only)
#   --detach             run the installation as the systemd unit betazen-install and follow
#                        its log, so a dropped SSH session does not stop it. Run the same
#                        command again to follow a run that is still going.
#
# Usage  : sudo bash install.sh [options]
#   (no flag)   run or resume the installation (completed stages are skipped)
#   --check     preflight checks only, change nothing
#   --dry-run   preflight + list the stages that would run, change nothing
#   --upgrade   re-run the idempotent path on an existing installation (used by the Update
#               Center); the last line is 'BZ-INSTALL-RESULT ok version=<v>' or '... failed stage=<s>'
#   --rollback  switch back to the previous release (refused when the database has newer
#               migrations than that release knows), restart the services, run the health check
#   --uninstall remove the controller (services, units, nginx site, helper, release files).
#               Data is KEPT by default (MongoDB, backups, /etc/betazen-sip, recordings).
#               Needs --confirm-uninstall=<hostname> or typing 'UNINSTALL <hostname>'.
#               --purge-data additionally deletes the data above and needs the phrase
#               'DELETE ALL DATA <hostname>' (typed, or --confirm-uninstall=<hostname> plus
#               --confirm-purge=<hostname>). --dry-run lists what would be done.
#   --release-key=FILE   pin the Ed25519 public key (PEM) that signs releases, then exit.
#               Only this console command can set it; the panel can not.
#   --repair    run every stage again, ignoring the completed-stage markers, then the health
#               checks. Existing secrets, the master key and all data are kept; the Asterisk
#               build is skipped when the pinned version is installed. Needs an existing install.
#               It restarts Asterisk, MongoDB, Redis and fail2ban, so it refuses while calls are
#               active (or the count is unreadable) unless --allow-call-drop is given.
#   --config=FILE   unattended install: a root-owned, mode 0600 file that is not a symlink, with
#               KEY=VALUE lines (# comments) and only these keys: MONGODB (local|remote),
#               MONGODB_URI_FILE (same rules as the config file), DOMAIN, ACME_EMAIL and
#               RELEASE_KEY (path of the Ed25519 public key to pin). An unknown or repeated
#               key is an error; options typed on the command line win over the file.
#   A signed release-manifest.json(.sig) next to this script (scripts/bootstrap.sh puts it there)
#               is verified against the pinned key: manifest signature, installer hash and
#               release/MANIFEST hash, before the bundle files are checked.
#
# Database (MongoDB) - chosen on the first run, remembered afterwards:
#   --mongodb=local            install MongoDB 8.0 on this server (default):
#                              loopback only, authentication on, single-node
#                              replica set, least-privilege service user
#   --mongodb=remote           use an existing MongoDB (Atlas or self-hosted
#                              replica set, 7.0+, TLS required off-loopback)
#   --mongodb-uri-file=PATH    file whose first line is the remote connection
#                              URI (mongodb+srv://user:pass@host/betazen_sip).
#                              Or set BETAZEN_MONGODB_URI, or answer the prompt.
#                              The URI is never put on the command line.
#
# Domain and trusted certificate - remembered afterwards:
#   --domain=example.com       base domain. When sip-admin.<domain> (and
#                              sip-api.<domain>) already point at this server,
#                              a Let's Encrypt certificate is issued and served
#                              at the end of the run, then renewed automatically.
#                              Without it, a domain saved in the admin panel is
#                              used. If DNS is not ready yet, the run still
#                              succeeds and the next run tries again.
#   --acme-email=EMAIL         address for Let's Encrypt (default: owner email)
#
# WebRTC (browser and app calling):
#   --rotate-turn-secret       generate a new TURN shared secret (coturn); TURN credentials
#                              issued before now stop working at their next refresh.
#                              coturn, WSS signalling at /rtc/ws and the TURN ports are set
#                              up on every run; servers behind 1:1 NAT are not supported.
#
# Safety : refuses to run on a server with existing workloads (other listening
#          services, Docker containers, cPanel, unmanaged Asterisk/DB/web
#          servers). Never overwrites the master key or generated passwords.
#          Secrets are generated on the server, written only to root/service-
#          readable files, and never printed or logged.
###############################################################################
set -Eeuo pipefail
umask 027

INSTALLER_VERSION="0.9.1"

# MongoDB 8.0 from the official repository. The signing key is pinned by fingerprint
# (fetched from pgp.mongodb.com and www.mongodb.org, identical, 2026-12-09).
MONGODB_SERIES="8.0"
MONGODB_KEY_URL="https://pgp.mongodb.com/server-${MONGODB_SERIES}.asc"
MONGODB_KEY_FPR="4B0752C1BCA238C0B4EE14DC41DE058A4E7DCA05"
MONGODB_KEYRING="/usr/share/keyrings/mongodb-server-${MONGODB_SERIES}.gpg"
MONGODB_RS="rs0"
MONGODB_DB="betazen_sip"

# Pinned Node.js LTS runtime for the controller. SHA-256 from nodejs.org SHASUMS256.txt.
NODE_VERSION="24.23.0"
NODE_SHA256="2fc22187ff0f84142061112bb34fa8e1f5161172f0735b8aa98ba45917fa2369"
NODE_URL="https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz"

# Release bundle shipped next to this script (scripts/build-release.sh). Piped from curl this
# script has no file of its own: BZ_SELF is empty and online mode (below) fetches a bundle.
BZ_SELF="${BASH_SOURCE[0]:-}"
if [ -n "$BZ_SELF" ] && [ -f "$BZ_SELF" ]; then SCRIPT_DIR="$(cd "$(dirname "$BZ_SELF")" && pwd)"; else BZ_SELF=""; SCRIPT_DIR="/nonexistent"; fi
BUNDLE_DIR="$SCRIPT_DIR/release"

# Online mode (INS-14, ADR-141): where published releases live, and the SHA-256 of the DER form of
# the Ed25519 public key that signs them (release-signing.pub in the repository root).
RELEASE_REPO="BetaZen-InfoTech/sip-server"
RELEASE_KEY_SHA256="572c63a5982eccdab1fd3c8c1d4fe33071c9958c484841dc2cf88f1640ab522a"
# The newest release is never accepted when it is older than this (somebody who can replace the
# files of the newest release could otherwise hand out an old, validly signed one). Raise it with
# a release that fixes a security problem. --release=X.Y.Z still installs an older one on purpose.
ONLINE_MIN_RELEASE="0.9.1"
ONLINE_WORK=""
ONLINE_STAGE=""

# Pinned Asterisk 22 LTS release. SHA-256 from downloads.asterisk.org (2026-12-09).
ASTERISK_VERSION="22.12.0"
ASTERISK_SHA256="f8b2ba98aac6c4ff3376bc0a2868bea6ed577ca684efb7ec739ae6e8ce6e35e2"
ASTERISK_URL="https://downloads.asterisk.org/pub/telephony/asterisk/releases/asterisk-${ASTERISK_VERSION}.tar.gz"

PREFIX=/opt/betazen-sip
ETC=/etc/betazen-sip
STATE=/var/lib/betazen-sip
PROMPTS_DIR=/var/lib/betazen-prompts # Phase 10: IVR and AI prompt audio (.sln16, content-addressed)
REC_ENC_DIR=/var/lib/betazen-recordings # encrypted call recordings (ADR-123)
LOGDIR=/var/log/betazen-sip
LOG="$LOGDIR/install.log"
BUILD_LOG="$LOGDIR/asterisk-build.log"
STAGES_DIR="$STATE/install-stages"
JOURNAL="$STATE/install-journal.log"
BACKUP_ROOT="$STATE/config-backups"
LOCK_FILE=/run/betazen-sip-install.lock
SRC_DIR=/usr/src/betazen
MANAGED_MARK="; Managed by BetaZen SIP Controller - edits are replaced; use the admin panel"

MIN_RAM_MB=3500
MIN_DISK_GB=20
MIN_CPUS=2

MODE=install
PREVIOUSLY_INSTALLED=no
UPGRADE=0
RELEASE_KEY_FLAG=""
RUN_TS="$(date -u +%Y%m%dT%H%M%SZ)"
DB_MODE_FLAG=""
DB_URI_FILE=""
DOMAIN_FLAG=""
ACME_EMAIL_FLAG=""
DOMAIN_ENV=/etc/betazen-sip/domain.env
TLS_ACTIVE_HOST=""
TURN_HOST_READY=""
META_HOST_READY=""
ROTATE_TURN_SECRET=0
PURGE_DATA=0
UNINSTALL_CONFIRM=""
PURGE_CONFIRM=""
UNINSTALL_DRY=0
UNINSTALL_REQ=0
REPAIR=0
ALLOW_CALL_DROP=0
CONFIG_FILE=""
CONFIG_SEEN=0
RELEASE_KEY_CFG=""
EFFECTIVE_ARGS=()
ONLINE=0
ONLINE_RELEASE=""
ONLINE_KEY_FPR=""
ONLINE_REQUIRE_SIG=0
ONLINE_DETACH=0

# ---------------------------------------------------------------------- output
c_red=$'\e[31m'; c_grn=$'\e[32m'; c_ylw=$'\e[33m'; c_bld=$'\e[1m'; c_off=$'\e[0m'
[ -t 1 ] || { c_red=; c_grn=; c_ylw=; c_bld=; c_off=; }
ts()   { date -u +%Y-%m-%dT%H:%M:%SZ; }
info() { echo "$(ts) ${c_bld}[INFO]${c_off} $*"; }
ok()   { echo "$(ts) ${c_grn}[ OK ]${c_off} $*"; }
warn() { echo "$(ts) ${c_ylw}[WARN]${c_off} $*"; }
fail() { echo "$(ts) ${c_red}[FAIL]${c_off} $*"; }
die()  { fail "$*"; exit 1; }

usage() {
  if [ -n "$BZ_SELF" ]; then awk 'NR>2 && /^#####/ {exit} NR>2 {sub(/^# ?/, ""); print}' "$BZ_SELF"; return 0; fi
  # Piped from curl: there is no file to read the header from.
  cat <<'USAGE'
BetaZen SIP Controller - online installer
  curl -fsSL https://raw.githubusercontent.com/BetaZen-InfoTech/sip-server/main/install.sh | sudo bash
  ... | sudo bash -s -- [--release=X.Y.Z] [--key-sha256=HEX] [--require-signature] [--detach] [installer options]
Installer options (--check, --dry-run, --domain=, --mongodb=, --repair, --uninstall, ...): download
the file and run 'bash install.sh --help', or read docs/INSTALLATION.md in the repository.
USAGE
}

# --config=FILE (INS-08): an unattended-install file. Root-owned, mode 0600 (or 0400), not a symlink.
# Documented keys only (KEY=VALUE, one per line, # comments): MONGODB, MONGODB_URI_FILE, DOMAIN,
# ACME_EMAIL, RELEASE_KEY. An unknown or repeated key is an error. The file is turned into the
# equivalent command-line options, which are validated by the same code as typed options; options
# typed on the command line come after them and win. BZ_INSTALL_TEST_PARSE=1 (flag tests only)
# accepts a file owned by the current user and stops after parsing.
cfg_fail() { echo "--config: $*" >&2; exit 64; }
cfg_check_file() { # <path> <what> [pub: a public key file may also be 0644]
  local p="$1" what="$2" pubmode="${3:-}" want_uid=0 st
  [ "${BZ_INSTALL_TEST_PARSE:-}" = 1 ] && want_uid="$(id -u)"
  [ -n "$p" ] || cfg_fail "$what is empty"
  [ ! -L "$p" ] || cfg_fail "$what must not be a symbolic link"
  [ -f "$p" ] || cfg_fail "$what not found or not a regular file"
  st="$(stat -c '%u %a' -- "$p")"
  [ "${st%% *}" = "$want_uid" ] || cfg_fail "$what must be owned by root"
  # (test hook only: file systems that ignore chmod, e.g. Git Bash on Windows, name the mode in FILE.testmode)
  [ "${BZ_INSTALL_TEST_PARSE:-}" = 1 ] && [ -f "$p.testmode" ] && st="${st%% *} $(head -1 "$p.testmode")"
  case "${st#* }" in 600|400) ;; 644) [ "$pubmode" = pub ] || cfg_fail "$what must have mode 0600 (found 0${st#* })" ;; *) cfg_fail "$what must have mode 0600 (found 0${st#* })" ;; esac
}
load_config_file() {
  local f="$1" line n=0 key val seen=" "
  cfg_check_file "$f" "the config file"
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    line="${line%$'\r'}"
    [[ "$line" =~ ^[[:space:]]*(#.*)?$ ]] && continue
    [[ "$line" =~ ^([A-Z][A-Z0-9_]*)=([^[:space:]\"\'\\\$\`]*)$ ]] || cfg_fail "line $n is not KEY=VALUE (no spaces, quotes, backslashes, \$ or backticks in values)"
    key="${BASH_REMATCH[1]}"; val="${BASH_REMATCH[2]}"
    case "$seen" in *" $key "*) cfg_fail "line $n: $key is given twice" ;; esac
    seen="$seen$key "
    [ -n "$val" ] || cfg_fail "line $n: $key has no value"
    case "$key" in
      MONGODB) EFFECTIVE_ARGS+=("--mongodb=$val") ;;
      MONGODB_URI_FILE) cfg_check_file "$val" "MONGODB_URI_FILE"; EFFECTIVE_ARGS+=("--mongodb-uri-file=$val") ;;
      DOMAIN) EFFECTIVE_ARGS+=("--domain=$val") ;;
      ACME_EMAIL) EFFECTIVE_ARGS+=("--acme-email=$val") ;;
      RELEASE_KEY) [ -f "$val" ] || cfg_fail "RELEASE_KEY: file not found"; cfg_check_file "$val" "RELEASE_KEY" pub; RELEASE_KEY_CFG="$val" ;;
      *) cfg_fail "line $n: unknown key $key (allowed: MONGODB MONGODB_URI_FILE DOMAIN ACME_EMAIL RELEASE_KEY)" ;;
    esac
  done < "$f"
}
for arg in "$@"; do
  case "$arg" in
    --config=*) [ "$CONFIG_SEEN" = 0 ] || cfg_fail "given twice"; CONFIG_SEEN=1; CONFIG_FILE="${arg#--config=}" ;;
  esac
done
[ "$CONFIG_SEEN" = 0 ] || load_config_file "$CONFIG_FILE"
for arg in "$@"; do
  case "$arg" in --config=*) ;; *) EFFECTIVE_ARGS+=("$arg") ;; esac
done

for arg in "${EFFECTIVE_ARGS[@]}"; do
  case "$arg" in
    --check) MODE=check ;;
    --dry-run) MODE=dry-run; UNINSTALL_DRY=1 ;;
    --resume) MODE=install ;;
    --mongodb=local|--mongodb=remote) DB_MODE_FLAG="${arg#--mongodb=}" ;;
    --mongodb=*) echo "--mongodb must be 'local' or 'remote'"; exit 64 ;;
    --mongodb-uri-file=*) DB_URI_FILE="${arg#--mongodb-uri-file=}" ;;
    --domain=*) DOMAIN_FLAG="$(printf '%s' "${arg#--domain=}" | tr 'A-Z' 'a-z')"; DOMAIN_FLAG="${DOMAIN_FLAG%.}"
      [[ "$DOMAIN_FLAG" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] || { echo "--domain must be a DNS name such as example.com"; exit 64; } ;;
    --acme-email=*) ACME_EMAIL_FLAG="${arg#--acme-email=}"
      [[ "$ACME_EMAIL_FLAG" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$ ]] || { echo "--acme-email is not a valid address"; exit 64; } ;;
    --rotate-turn-secret) ROTATE_TURN_SECRET=1 ;;
    --version) echo "betazen-sip installer $INSTALLER_VERSION (Asterisk $ASTERISK_VERSION, MongoDB $MONGODB_SERIES)"; exit 0 ;;
    --help|-h) usage; exit 0 ;;
    --upgrade) UPGRADE=1 ;;
    --rollback) MODE=rollback ;;
    --release-key=*) RELEASE_KEY_FLAG="${arg#--release-key=}"; MODE=release-key ;;
    --uninstall) UNINSTALL_REQ=1 ;;
    --purge-data) PURGE_DATA=1 ;;
    --confirm-uninstall=*) UNINSTALL_CONFIRM="${arg#--confirm-uninstall=}" ;;
    --confirm-purge=*) PURGE_CONFIRM="${arg#--confirm-purge=}" ;;
    --repair) REPAIR=1 ;;
    --allow-call-drop) ALLOW_CALL_DROP=1 ;;
    --release=*) ONLINE_RELEASE="${arg#--release=}"; ONLINE_RELEASE="${ONLINE_RELEASE#v}"
      [[ "$ONLINE_RELEASE" =~ ^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || { echo "--release must look like 1.2.3"; exit 64; } ;;
    --key-sha256=*) ONLINE_KEY_FPR="$(printf '%s' "${arg#--key-sha256=}" | tr 'A-F' 'a-f')"; ONLINE_REQUIRE_SIG=1
      [[ "$ONLINE_KEY_FPR" =~ ^[0-9a-f]{64}$ ]] || { echo "--key-sha256 must be 64 hexadecimal characters (SHA-256 of the DER public key)"; exit 64; } ;;
    --require-signature) ONLINE_REQUIRE_SIG=1 ;;
    --detach) ONLINE_DETACH=1 ;;
    *) echo "unknown option: $arg"; usage; exit 64 ;;
  esac
done

[ "$UNINSTALL_REQ" != 1 ] || MODE=uninstall
if [ "$REPAIR" = 1 ]; then
  [ "$UPGRADE" != 1 ] || { echo "--repair and --upgrade cannot be combined"; exit 64; }
  case "$MODE" in install|check|dry-run) ;; *) echo "--repair cannot be combined with --rollback, --uninstall or --release-key"; exit 64 ;; esac
fi
# Online mode: always when this script has no file (curl ... | sudo bash); with a file, only when
# no release/ directory sits next to it and the run needs one (install, --check, --dry-run).
# Never for --upgrade from a file: the Update Center runs that from a staged bundle, and a bundle
# that went missing there must stay an error.
if [ -z "$BZ_SELF" ]; then ONLINE=1
elif [ ! -d "$BUNDLE_DIR" ] && [ "$UPGRADE" != 1 ]; then case "$MODE" in install|check|dry-run) ONLINE=1 ;; esac; fi
if [ "$ONLINE" != 1 ] && { [ -n "$ONLINE_RELEASE" ] || [ -n "$ONLINE_KEY_FPR" ] || [ "$ONLINE_REQUIRE_SIG" = 1 ] || [ "$ONLINE_DETACH" = 1 ]; }; then
  echo "--release, --key-sha256, --require-signature and --detach belong to the online install (this installer has its release bundle next to it)"; exit 64
fi
if [ "${BZ_INSTALL_TEST_PARSE:-}" = 1 ]; then
  echo "PARSED mode=$MODE repair=$REPAIR upgrade=$UPGRADE db=$DB_MODE_FLAG uri_file=$DB_URI_FILE domain=$DOMAIN_FLAG acme=$ACME_EMAIL_FLAG release_key=${RELEASE_KEY_FLAG:-$RELEASE_KEY_CFG} online=$ONLINE release=$ONLINE_RELEASE key_sha256=$ONLINE_KEY_FPR require_sig=$ONLINE_REQUIRE_SIG detach=$ONLINE_DETACH"
  exit 0
fi

# ---------------------------------------------------------------------- online mode (INS-14, ADR-141)
# Fetches a published release from GitHub Releases, verifies it, unpacks it and runs the installer
# from that bundle with the options given here. Nothing from the download is executed before it is
# verified. The trust chain:
#   signed release  : release-signing.pub must have the expected fingerprint (--key-sha256, else the
#                     key this server already pins, else RELEASE_KEY_SHA256 above); the manifest
#                     signature is checked with it; archive size and SHA-256, install.sh and
#                     release/MANIFEST are checked against the manifest; the key is pinned on a
#                     first install and the bundled installer checks the chain once more.
#   unsigned release: the same size and SHA-256 checks against the manifest, which then is only as
#                     trustworthy as GitHub over HTTPS. Refused with --require-signature,
#                     --key-sha256, or when this server pins a release key.
# BZ_ONLINE_TEST=1 (tests only) reads the release from BZ_ONLINE_BASE (file:// allowed), does not
# need root, takes the pinned key from BZ_ONLINE_PINNED_KEY and the installed release from
# BZ_ONLINE_PREFIX (instead of /opt/betazen-sip), and unpacks under BZ_ONLINE_DIR; every check still runs and the bundled
# installer is still started (BZ_ONLINE_NO_RUN=1 stops before that; BZ_ONLINE_TEST_DETACH=1, as
# root on a systemd host, lets --detach start the unit). Key pinning is skipped in test mode.
online_cleanup() {
  [ -z "$ONLINE_WORK" ] || rm -rf -- "$ONLINE_WORK"
  [ -z "$ONLINE_STAGE" ] || rm -rf -- "$ONLINE_STAGE"
  ONLINE_WORK=""; ONLINE_STAGE=""
}
online_install() {
  local test="${BZ_ONLINE_TEST:-}" base="https://github.com/$RELEASE_REPO/releases" proto="https"
  local pinned=/etc/betazen-sip/release-signing.pub ver="$ONLINE_RELEASE" work vbase c missing="" rc=0
  local m sig key raw got want_fpr pinned_fpr="" signed=0 chain=0 afile abytes asha want have dest stage tty_in=/dev/null a units=1
  local -a pass=()
  # Piped from curl, the rest of this script is still in the pipe: read it to the end now, so that
  # curl finishes cleanly instead of reporting a write error when the installation ends. The
  # command that called this function is parsed already, so nothing more is needed from the pipe.
  if [ -z "$BZ_SELF" ] && [ ! -t 0 ]; then cat >/dev/null 2>&1 || true; fi
  if [ "$test" = 1 ]; then
    base="${BZ_ONLINE_BASE:?BZ_ONLINE_BASE is required with BZ_ONLINE_TEST=1}"; base="${base%/}"; proto="https,file"
    pinned="${BZ_ONLINE_PINNED_KEY:-/nonexistent/release-signing.pub}"
  else
    [ "$(id -u)" -eq 0 ] || die "run as root: curl -fsSL https://raw.githubusercontent.com/$RELEASE_REPO/main/install.sh | sudo bash"
  fi
  for c in curl openssl tar sha256sum base64 sed gzip; do command -v "$c" >/dev/null 2>&1 || missing="$missing $c"; done
  if [ -n "$missing" ] && [ "$test" != 1 ] && command -v apt-get >/dev/null 2>&1; then
    info "Installing what the download needs:$missing"
    DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 install -y -qq curl openssl ca-certificates tar gzip coreutils sed </dev/null >/dev/null \
      || die "could not install:$missing (run 'apt-get update' and try again)"
    missing=""
    for c in curl openssl tar sha256sum base64 sed gzip; do command -v "$c" >/dev/null 2>&1 || missing="$missing $c"; done
  fi
  [ -z "$missing" ] || die "missing command(s):$missing"
  [ "$test" != 1 ] || [ "${BZ_ONLINE_TEST_DETACH:-}" = 1 ] || units=0
  if [ "$units" = 1 ]; then
    if systemctl is-active --quiet betazen-install.service 2>/dev/null; then
      info "an installation is already running (systemd unit betazen-install): following its log"
      online_follow -n 25; return $?
    fi
    # Not while another installer run holds the lock: its bundle directory may be the one replaced below.
    if command -v flock >/dev/null 2>&1; then
      exec 8>"$LOCK_FILE"; flock -n 8 || die "another BetaZen installer run is in progress (lock $LOCK_FILE): wait for it to finish"; exec 8>&-
      # One online run at a time, held until this command ends (the bundled installer inherits it):
      # a second run must not replace the bundle directory the first one is installing from.
      exec 7>/run/betazen-sip-online.lock; flock -n 7 || die "another one-command install is running on this server: wait for it to finish"
    fi
  fi

  work="$(mktemp -d)"; ONLINE_WORK="$work"
  trap online_cleanup EXIT
  # <url> <file> <max bytes> [optional]: with "optional" a file that does not exist returns 1.
  ol_fetch() {
    local code erc=0
    code="$(curl --proto "=$proto" --proto-redir "=$proto" --silent --show-error --fail --location --max-redirs 5 \
      --retry 3 --retry-delay 2 --max-filesize "$3" --connect-timeout 20 --max-time 3600 -o "$2" -w '%{http_code}' "$1" </dev/null 2>"$work/curl.err")" || erc=$?
    [ "$erc" -ne 0 ] || return 0
    rm -f -- "$2"
    if [ "${4:-}" = optional ] && { [ "$code" = 404 ] || { [ "$test" = 1 ] && [ "$erc" -eq 37 ]; }; }; then return 1; fi
    die "download failed: $1 ($(head -c 300 "$work/curl.err" | tr '\n' ' '))"
  }
  ol_sha() { sha256sum "$1" | cut -d' ' -f1; }
  ol_fpr() { openssl pkey -pubin -in "$1" -outform DER 2>/dev/null | sha256sum | cut -d' ' -f1; }
  ol_field() { sed -n "s/^  \"$1\": \"\\([0-9a-f]\\{64\\}\\)\",\\{0,1\\}\$/\\1/p" "$m" | head -1; }

  echo "${c_bld}BetaZen SIP Controller - online installer $INSTALLER_VERSION${c_off}"
  if [ -z "$ver" ]; then
    info "[1/5] Looking up the newest release of $RELEASE_REPO"
    ol_fetch "$base/latest/download/release-manifest.json" "$work/latest.json" 262144 optional \
      || die "no published release found for $RELEASE_REPO (a new version appears a while after its commit, when the checks have passed)"
    ver="$(sed -n 's/^  "version": "\([0-9.]*\)",\{0,1\}$/\1/p' "$work/latest.json" | head -1)"
    [[ "$ver" =~ ^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || die "the newest release has no valid version in its manifest"
    [ "$(printf '%s\n%s\n' "$ONLINE_MIN_RELEASE" "$ver" | sort -V | tail -1)" = "$ver" ] \
      || die "the newest published release is $ver, older than $ONLINE_MIN_RELEASE which this installer expects: nothing was installed (--release=$ver installs it on purpose)"
  else
    info "[1/5] Release $ver requested"
  fi
  vbase="$base/download/v$ver"
  m="$work/release-manifest.json"; sig="$m.sig"; key="$work/release-signing.pub"
  ol_fetch "$vbase/release-manifest.json" "$m" 262144
  grep -q '^  "product": "betazen-sip-controller",\{0,1\}$' "$m" || die "the manifest of release $ver is for another product"
  got="$(sed -n 's/^  "version": "\([0-9.]*\)",\{0,1\}$/\1/p' "$m" | head -1)"
  [ "$got" = "$ver" ] || die "the manifest published as v$ver is for version '$got'"
  # An installed release is never replaced by an older one here (the database may be ahead of it).
  # A server without an installation has no such file: sed must not be asked to read it (pipefail).
  have=""; want="$PREFIX"; [ "$test" != 1 ] || want="${BZ_ONLINE_PREFIX:-/nonexistent}"
  if [ -f "$want/current/MANIFEST" ]; then have="$(sed -n 's/^version //p' "$want/current/MANIFEST" 2>/dev/null | head -1 || true)"; fi
  if [[ "$have" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] && [ "$have" != "$ver" ] \
    && [ "$(printf '%s\n%s\n' "$have" "$ver" | sort -V | tail -1)" = "$have" ]; then
    case "$MODE" in install|check|dry-run) die "this server runs $have, which is newer than release $ver: nothing was changed (to go back use 'sudo bash /root/betazen-sip-$have/install.sh --rollback')" ;; esac
  fi
  ok "release $ver${have:+ (installed: $have)}"

  info "[2/5] Signature"
  # RELEASE_KEY in a --config file names the key the owner trusts: the same as giving its fingerprint.
  if [ -n "$RELEASE_KEY_CFG" ]; then
    got="$(ol_fpr "$RELEASE_KEY_CFG")"
    [ -z "$ONLINE_KEY_FPR" ] || [ "$ONLINE_KEY_FPR" = "$got" ] || die "--key-sha256 and RELEASE_KEY in the --config file name different keys"
    ONLINE_KEY_FPR="$got"; ONLINE_REQUIRE_SIG=1
  fi
  if [ -s "$pinned" ]; then
    pinned_fpr="$(ol_fpr "$pinned")"
    [ -z "$ONLINE_KEY_FPR" ] || [ "$ONLINE_KEY_FPR" = "$pinned_fpr" ] || die "this server pins the release key $pinned_fpr, not the one given with --key-sha256 (or RELEASE_KEY): nothing was changed"
  fi
  want_fpr="${ONLINE_KEY_FPR:-${pinned_fpr:-$RELEASE_KEY_SHA256}}"
  if ol_fetch "$vbase/release-manifest.json.sig" "$sig" 1024 optional; then
    ol_fetch "$vbase/release-signing.pub" "$key" 4096
    openssl pkey -pubin -in "$key" -noout -text 2>/dev/null | grep -q ED25519 || die "the published key is not an Ed25519 public key"
    got="$(ol_fpr "$key")"
    [ "$got" = "$want_fpr" ] || die "release $ver is signed with the key $got, but the expected key is $want_fpr: nothing was installed"
    raw="$work/sig.bin"
    tr -d ' \r\n' < "$sig" | base64 -d > "$raw" 2>/dev/null || die "the signature is not base64"
    [ "$(stat -c %s "$raw")" -eq 64 ] || die "the signature is not 64 bytes"
    openssl pkeyutl -verify -pubin -inkey "$key" -rawin -in "$m" -sigfile "$raw" >/dev/null 2>&1 \
      || die "the manifest signature of release $ver is NOT valid: nothing was installed"
    signed=1
    ok "manifest signed by the release key $got"
  else
    [ -z "$pinned_fpr" ] || die "release $ver is not signed, and this server accepts only releases signed by $pinned_fpr: nothing was changed"
    [ "$ONLINE_REQUIRE_SIG" != 1 ] || die "release $ver is not signed (--require-signature / --key-sha256): nothing was installed"
    warn "release $ver is NOT signed: its files are checked by SHA-256 only, so this install trusts GitHub over HTTPS (use --require-signature to refuse)"
  fi

  info "[3/5] Release archive"
  afile="$(sed -n 's/^    "file": "\(betazen-sip-[0-9.]*\.tar\.gz\)",\{0,1\}$/\1/p' "$m" | head -1)"
  abytes="$(sed -n 's/^    "bytes": \([0-9]\{1,10\}\),\{0,1\}$/\1/p' "$m" | head -1)"
  asha="$(sed -n 's/^    "sha256": "\([0-9a-f]\{64\}\)",\{0,1\}$/\1/p' "$m" | head -1)"
  [ "$afile" = "betazen-sip-$ver.tar.gz" ] || die "the manifest names an unexpected archive"
  [ -n "$abytes" ] && [ "$abytes" -ge 1 ] && [ "$abytes" -le 1073741824 ] || die "the manifest has an invalid archive size"
  [ -n "$asha" ] || die "the manifest has no archive SHA-256"
  ol_fetch "$vbase/$afile" "$work/$afile" "$abytes"
  [ "$(stat -c %s "$work/$afile")" -eq "$abytes" ] || die "the archive size does not match the manifest"
  [ "$(ol_sha "$work/$afile")" = "$asha" ] || die "the archive SHA-256 does not match the manifest: nothing was installed"
  tar --force-local -tzf "$work/$afile" > "$work/list.txt" || die "the archive cannot be read"
  if grep -qv "^betazen-sip-$ver/" "$work/list.txt" || grep -q '\.\.' "$work/list.txt"; then die "the archive has paths outside betazen-sip-$ver/"; fi
  tar --force-local -tvzf "$work/$afile" > "$work/listv.txt" || die "the archive cannot be read"
  # Read the file, not a pipe: grep -q stops at the first hit and pipefail would turn the hit into a miss.
  if grep -qv '^[-d]' "$work/listv.txt"; then die "the archive contains links or special files: refused"; fi
  ok "size and SHA-256 match the manifest ($abytes bytes)"

  info "[4/5] Unpack"
  dest="/root/betazen-sip-$ver"
  [ "$test" != 1 ] || dest="${BZ_ONLINE_DIR:?BZ_ONLINE_DIR is required with BZ_ONLINE_TEST=1}/betazen-sip-$ver"
  [ ! -L "$dest" ] || die "$dest is a symbolic link: refused"
  if [ -e "$dest" ]; then
    [ -f "$dest/.bootstrap-verified" ] || die "$dest exists and was not created by this installer: move it away first"
  fi
  # Unpacked and checked in a directory of its own, moved into place only when everything matched:
  # a failed check leaves nothing behind.
  mkdir -p "$(dirname "$dest")"
  stage="$(mktemp -d "$dest.new.XXXXXX")"; ONLINE_STAGE="$stage"
  tar --force-local -xzf "$work/$afile" --strip-components=1 --no-same-owner --no-same-permissions -C "$stage"
  [ -f "$stage/install.sh" ] && [ -f "$stage/release/MANIFEST" ] || die "the archive has no install.sh and release/MANIFEST"
  want="$(ol_field installerSha256)"
  [ -n "$want" ] && [ "$(ol_sha "$stage/install.sh")" = "$want" ] || die "install.sh does not match the manifest"
  want="$(ol_field bundleManifestSha256)"
  [ -n "$want" ] && [ "$(ol_sha "$stage/release/MANIFEST")" = "$want" ] || die "release/MANIFEST does not match the manifest"
  chmod 0755 "$stage/install.sh"
  # The signed manifest goes next to the bundled installer, which checks the chain again against
  # the pinned key. Only when a key is pinned or is about to be: --check on a new server pins nothing.
  if [ "$signed" = 1 ]; then
    cp "$key" "$stage/release-signing.pub"
    if [ -n "$pinned_fpr" ] || [ "$MODE" = install ]; then chain=1; fi
    [ "$chain" != 1 ] || { cp "$m" "$stage/release-manifest.json"; cp "$sig" "$stage/release-manifest.json.sig"; }
  fi
  date -u +%Y-%m-%dT%H:%M:%SZ > "$stage/.bootstrap-verified"
  rm -rf -- "$dest"; mv -T -- "$stage" "$dest"; ONLINE_STAGE=""
  ok "$dest"
  online_cleanup; trap - EXIT

  if [ "$test" = 1 ] && [ "${BZ_ONLINE_NO_RUN:-}" = 1 ]; then echo "ONLINE-VERIFIED $dest signed=$signed"; return 0; fi
  info "[5/5] Run the installer from the bundle"
  for a in "$@"; do
    case "$a" in --release=*|--key-sha256=*|--require-signature|--detach) ;; *) pass+=("$a") ;; esac
  done
  # A signed release pins its key on a first install, so later upgrades (Update Center, this
  # command) accept only that key. An existing pin was checked above and is left as it is.
  if [ "$signed" = 1 ] && [ -z "$pinned_fpr" ] && [ "$MODE" = install ] && [ "$test" != 1 ]; then
    bash "$dest/install.sh" --release-key="$dest/release-signing.pub" </dev/null
  fi
  if [ "$ONLINE_DETACH" = 1 ] && [ "$MODE" = install ] && [ "$units" = 1 ]; then
    command -v systemd-run >/dev/null 2>&1 && [ -d /run/systemd/system ] || die "--detach needs systemd; run the command without it"
    systemctl reset-failed betazen-install.service >/dev/null 2>&1 || true
    # Follow from where the log ends now, so the first lines of this run are not missed.
    a=0; [ ! -f "$LOG" ] || a="$(stat -c %s "$LOG" 2>/dev/null || echo 0)"
    systemd-run --unit=betazen-install --quiet --description="BetaZen SIP Controller installer $ver" \
      bash "$dest/install.sh" "${pass[@]}" </dev/null || die "could not start the unit betazen-install"
    info "installation started as the systemd unit betazen-install: closing this session does not stop it"
    online_follow -c "+$((a + 1))"; return $?
  fi
  # Piped from curl, standard input is the script itself: prompts read the terminal instead.
  if (exec 0</dev/tty) 2>/dev/null; then tty_in=/dev/tty; fi
  [ "$MODE" != install ] || info "if this session drops, run the same command again: finished stages are skipped (or use --detach)"
  bash "$dest/install.sh" "${pass[@]}" < "$tty_in" || rc=$?
  return "$rc"
}

# Follows the installer log while the unit betazen-install runs; the unit's result is the status.
online_follow() { # <tail options that say where to start: -n LINES or -c +BYTE>
  local tp=""
  info "log: $LOG  (Ctrl+C stops watching, not the installation)"
  install -d -m 0750 "$LOGDIR"
  tail "$@" -F "$LOG" 2>/dev/null & tp=$!
  # shellcheck disable=SC2064
  trap "kill $tp 2>/dev/null || true" EXIT
  # shellcheck disable=SC2064
  trap "kill $tp 2>/dev/null || true; exit 130" INT TERM
  while systemctl is-active --quiet betazen-install.service 2>/dev/null; do sleep 3; done
  sleep 1; kill "$tp" 2>/dev/null || true; trap - EXIT INT TERM
  if systemctl is-failed --quiet betazen-install.service 2>/dev/null; then
    systemctl reset-failed betazen-install.service >/dev/null 2>&1 || true
    fail "the installation did not finish: see $LOG, then run the same command again"; return 1
  fi
  grep -q '^BETAZEN-INSTALL-END status=ok' <(tail -n 5 "$LOG" 2>/dev/null) && return 0
  warn "the installer unit ended; check the end of $LOG for the result"; return 0
}

# Called plainly, not in a condition: "set -e" stays in force inside the function, and a failure
# there ends the script with that status.
if [ "$ONLINE" = 1 ]; then
  online_install "$@"
  exit 0
fi

[ "$(id -u)" -eq 0 ] || die "run as root (sudo bash install.sh)"

# Machine-readable outcome for the Update Center (--upgrade only): the last line on failure.
trap 'rc=$?; if [ "${UPGRADE:-0}" = 1 ] && [ "$rc" -ne 0 ]; then echo "BZ-INSTALL-RESULT failed stage=${CURRENT_STAGE:-preflight}"; fi' EXIT

# Pins the Ed25519 public key that signs releases (console only; the panel cannot do this).
pin_release_key() { # <public key PEM file> [refuse-replace: a different pinned key is an error]
  local keyfile="$1" refuse="${2:-}" fpr_new fpr_old
  [ -f "$keyfile" ] || die "--release-key: file not found"
  openssl pkey -pubin -in "$keyfile" -noout -text 2>/dev/null | grep -q ED25519 || die "--release-key: the file must be an Ed25519 public key in PEM format"
  fpr_new="$(openssl pkey -pubin -in "$keyfile" -outform DER 2>/dev/null | sha256sum | cut -d' ' -f1)"
  install -d -m 0750 -o root -g root "$STATE"
  if [ -s /etc/betazen-sip/release-signing.pub ]; then
    fpr_old="$(openssl pkey -pubin -in /etc/betazen-sip/release-signing.pub -outform DER 2>/dev/null | sha256sum | cut -d' ' -f1)"
    [ "$fpr_old" = "$fpr_new" ] && { ok "release signing key already pinned (sha256 $fpr_new)"; return 0; }
    [ "$refuse" != refuse-replace ] || die "a different release signing key is already pinned (sha256 $fpr_old); RELEASE_KEY from --config never replaces it. Rotate it on the console with --release-key=FILE"
    warn "replacing the pinned release key $fpr_old"
  fi
  install -d -m 0750 -o root -g betazen-api /etc/betazen-sip 2>/dev/null || install -d -m 0755 /etc/betazen-sip
  install -m 0644 -o root -g root "$keyfile" /etc/betazen-sip/release-signing.pub.new
  mv -f /etc/betazen-sip/release-signing.pub.new /etc/betazen-sip/release-signing.pub
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) RELEASE-KEY pinned sha256=$fpr_new" >> "$STATE/install-journal.log"
  ok "release signing key pinned: sha256 $fpr_new"
}

# --release-key=FILE: console-only, no installation work.
if [ "$MODE" = release-key ]; then
  pin_release_key "$RELEASE_KEY_FLAG"
  exit 0
fi

# ---------------------------------------------------------------------- logging + lock
install -d -m 0750 "$LOGDIR" "$STATE"
touch "$LOG"; chmod 0600 "$LOG"
if [ "$MODE" = install ]; then
  exec > >(tee -a "$LOG") 2>&1
fi

exec 9>"$LOCK_FILE"
flock -n 9 || die "another BetaZen installer run is in progress (lock $LOCK_FILE)"
# RELEASE_KEY in a --config file: pin it only for a real first installation run (not --check, --dry-run,
# --repair, --upgrade), under the lock, and never replace a different key that is already pinned.
if [ -n "$RELEASE_KEY_CFG" ] && [ "$MODE" = install ] && [ "$REPAIR" != 1 ] && [ "$UPGRADE" != 1 ]; then pin_release_key "$RELEASE_KEY_CFG" refuse-replace; fi
if [ "$UPGRADE" = 1 ] && [ ! -d "$STAGES_DIR" ]; then die "--upgrade needs an existing installation (nothing found in $STAGES_DIR)"; fi
if [ "$REPAIR" = 1 ] && [ ! -d "$STAGES_DIR" ] && [ ! -f "$STATE/install-started" ]; then die "--repair needs an existing installation (nothing found in $STAGES_DIR); run the installer without --repair"; fi

CURRENT_STAGE=preflight
on_error() {
  local line="$1"
  # stderr: the trap also fires inside $(...), where stdout is the value being captured.
  fail "stage '$CURRENT_STAGE' failed at line $line. Nothing after this stage was changed." >&2
  # The Asterisk build writes only to its own log: show its end, the cause is not on the screen.
  if [ "$CURRENT_STAGE" = s60_asterisk_build ] && [ -s "$BUILD_LOG" ]; then
    { echo "---- last 40 lines of $BUILD_LOG"; tail -n 40 "$BUILD_LOG" 2>/dev/null || true; echo "----"; } >&2
  fi
  fail "Fix the cause shown above, then run the installer again: completed stages are skipped." >&2
  [ "$MODE" != install ] || echo "  Logs: $LOG (this run), $BUILD_LOG (Asterisk build), $JOURNAL (stages)" >&2
  [ "$MODE" = install ] && echo "$(ts) FAILED stage=$CURRENT_STAGE line=$line version=$INSTALLER_VERSION" >> "$JOURNAL"
  return 0
}
trap 'on_error $LINENO' ERR

journal() { echo "$(ts) $*" >> "$JOURNAL"; }
fmt_dur() { if [ "$1" -lt 60 ]; then printf '%ds' "$1"; else printf '%dm%02ds' "$(($1 / 60))" "$(($1 % 60))"; fi; }
# Every apt-get call waits up to 10 minutes for the package lock: on a server that has just booted,
# unattended-upgrades and apt-daily hold it for the first minutes. "update" takes another lock that
# apt does not wait for, and mirrors fail now and then: it is tried again for about three minutes.
apt-get() {
  local a i is_update=0
  for a in "$@"; do [ "$a" != update ] || is_update=1; done
  if [ "$is_update" != 1 ]; then command apt-get -o DPkg::Lock::Timeout=600 "$@"; return $?; fi
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if command apt-get -o DPkg::Lock::Timeout=600 "$@"; then return 0; fi
    [ "$i" -lt 10 ] || break
    warn "the package index could not be updated (busy, or the mirror did not answer): trying again in 20 s ($i/10)"
    sleep 20
  done
  return 1
}
# Runs a long command with its output in $BUILD_LOG and says once a minute that it is still going.
run_build_step() { # <what it is doing> command...
  local label="$1" pid t0=$SECONDS last=$SECONDS rc=0; shift
  "$@" >>"$BUILD_LOG" 2>&1 & pid=$!
  # A background job ignores Ctrl+C: without this the build would go on after the installer stopped
  # and collide with the next run in the same source directory.
  # shellcheck disable=SC2064
  trap "kill $pid 2>/dev/null || true; exit 130" INT TERM
  while kill -0 "$pid" 2>/dev/null; do
    sleep 5
    if [ $((SECONDS - last)) -ge 60 ] && kill -0 "$pid" 2>/dev/null; then last=$SECONDS; info "  still $label ($(fmt_dur $((SECONDS - t0))) so far)"; fi
  done
  wait "$pid" || rc=$?
  trap - INT TERM
  return "$rc"
}
# Cloud images often have a hostname that /etc/hosts does not know: every sudo call then warns
# "unable to resolve host" and can wait for a DNS timeout. Adds the usual 127.0.1.1 line.
fix_hostname_resolution() {
  local h; h="$(hostname 2>/dev/null || true)"
  [ -n "$h" ] && [[ "$h" =~ ^[A-Za-z0-9._-]+$ ]] || return 0
  if getent hosts "$h" >/dev/null 2>&1; then return 0; fi
  [ -z "$(tail -c1 /etc/hosts 2>/dev/null)" ] || echo >> /etc/hosts   # the file may lack a final newline
  printf '127.0.1.1 %s\n' "$h" >> /etc/hosts
  journal "HOSTS added 127.0.1.1 $h"
  info "added '127.0.1.1 $h' to /etc/hosts (the hostname did not resolve)"
}
# A server with little memory and no swap can lose the Asterisk compile to the kernel's
# out-of-memory killer. Creates /swapfile (2 GB) when there is no swap at all, less than 6 GB RAM
# and enough disk; any failure only prints a warning. Never touches an existing swap or /swapfile.
ensure_build_swap() {
  local ram_mb free_gb
  ram_mb="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)"
  [ "$ram_mb" -lt 6000 ] || return 0
  [ -z "$(swapon --show --noheadings 2>/dev/null)" ] || return 0
  [ ! -e /swapfile ] || { warn "no swap is active and /swapfile exists already: left as it is"; return 0; }
  free_gb="$(df -BG --output=avail / | tail -1 | tr -dc 0-9)"
  [ "${free_gb:-0}" -ge 16 ] || { warn "no swap and only ${free_gb:-?} GB free: swap file not created, the build uses fewer jobs"; return 0; }
  info "No swap and ${ram_mb} MB RAM: creating a 2 GB swap file (/swapfile) for the build"
  if { fallocate -l 2G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none; } \
    && chmod 0600 /swapfile && mkswap /swapfile >/dev/null 2>&1 && swapon /swapfile 2>/dev/null; then
    if ! grep -qE '^/swapfile[[:space:]]' /etc/fstab 2>/dev/null; then
      [ -z "$(tail -c1 /etc/fstab 2>/dev/null)" ] || echo >> /etc/fstab   # the file may lack a final newline
      echo '/swapfile none swap sw 0 0' >> /etc/fstab
    fi
    journal "SWAP created /swapfile 2G"
    ok "swap file active"
  else
    swapoff /swapfile 2>/dev/null || true; rm -f /swapfile
    warn "the swap file could not be activated on this server: continuing without it"
  fi
}
# Parallel jobs for the build: one per 1.5 GB of RAM plus swap, at most one per CPU, at least one.
build_jobs() {
  local mem_mb cpus jobs
  mem_mb="$(awk '/MemTotal|SwapTotal/ {t += $2} END {print int(t/1024)}' /proc/meminfo)"
  cpus="$(nproc)"; jobs=$((mem_mb / 1500))
  [ "$jobs" -ge 1 ] || jobs=1
  [ "$jobs" -le "$cpus" ] || jobs="$cpus"
  echo "$jobs"
}
stage_done() { [ -f "$STAGES_DIR/$1.done" ]; }
mark_done() { install -d -m 0750 "$STAGES_DIR"; echo "$(ts) installer=$INSTALLER_VERSION" > "$STAGES_DIR/$1.done"; journal "DONE stage=$1"; }

# Generates a shell/URL-safe secret. Never echo the result.
gen_secret() { openssl rand -hex 24; }

# get/set KEY=VALUE in an env file without printing values.
env_get() { [ -f "$1" ] && sed -n "s/^$2=//p" "$1" | tail -1 || true; }
env_set() {
  local file="$1" key="$2" value="$3"
  touch "$file"
  if grep -q "^$key=" "$file"; then
    local tmp; tmp="$(mktemp "$file.XXXX")"
    awk -v k="$key" -v v="$value" 'BEGIN{FS=OFS="="} $1==k {print k"="v; next} {print}' "$file" > "$tmp"
    cat "$tmp" > "$file"; rm -f "$tmp"
  else
    printf '%s=%s\n' "$key" "$value" >> "$file"
  fi
}

# Writes a managed config file. Existing files are backed up first; files that exist
# WITHOUT the managed marker are left alone (never silently overwrite unmanaged config).
write_managed() {
  local path="$1" owner="$2" mode="$3" content
  content="$(cat)"
  if [ -f "$path" ] && ! grep -qF "Managed by BetaZen SIP Controller" "$path"; then
    warn "$path exists and is not managed by BetaZen; leaving it unchanged"
    return 0
  fi
  if [ -f "$path" ]; then
    if [ "$(cat "$path")" = "$content" ]; then return 0; fi
    install -d -m 0700 "$BACKUP_ROOT/$RUN_TS$(dirname "$path")"
    cp -a "$path" "$BACKUP_ROOT/$RUN_TS$path"
  fi
  local tmp; tmp="$(mktemp "$(dirname "$path")/.betazen.XXXXXX")"
  printf '%s\n' "$content" > "$tmp"
  chown "$owner" "$tmp"; chmod "$mode" "$tmp"
  mv -f "$tmp" "$path"
}

# ---------------------------------------------------------------------- database choice
# Remembered in $ETC/install.conf so later runs (upgrades) keep the same database.
INSTALL_CONF="$ETC/install.conf"
MONGO_ADMIN_ENV="$ETC/mongodb-admin.env"   # schema-owner URI, root-only (installer/CLI maintenance)
MONGO_ROOT_ENV="$ETC/mongodb-root.env"     # break-glass root user of a LOCAL MongoDB, root-only
DB_MODE=""
REMOTE_URI=""

# Rejects URIs that are malformed or unsafe to store in a systemd EnvironmentFile.
valid_mongo_uri() {
  local u="$1"
  [[ "$u" =~ ^mongodb(\+srv)?://[^[:space:]\"\'\\\$\`]+$ ]] || return 1
  return 0
}

# Remote MongoDB off-loopback must use TLS (mongodb+srv implies TLS); same rule as the API.
remote_uri_tls_ok() {
  local u="$1" hosts
  if [[ "$u" == mongodb+srv://* ]]; then [[ ! "$u" =~ [?\&](tls|ssl)=false ]]; return; fi
  hosts="$(sed -E 's#^mongodb://([^@/]*@)?([^/?]+).*#\2#' <<<"$u")"
  if ! tr ',' '\n' <<<"$hosts" | grep -qvE '^(127\.[0-9.]+|localhost|\[::1\])(:[0-9]+)?$'; then return 0; fi
  [[ "$u" =~ [?\&](tls|ssl)=true ]]
}

resolve_db_mode() {
  local saved=""
  saved="$(env_get "$INSTALL_CONF" MONGODB_MODE)"
  [ -n "$saved" ] || saved="$(env_get "$ETC/api.env" BETAZEN_MONGODB_MODE)"
  if [ -n "$DB_MODE_FLAG" ] && [ -n "$saved" ] && [ "$DB_MODE_FLAG" != "$saved" ]; then
    die "this server already uses a $saved MongoDB; switching to $DB_MODE_FLAG is not supported by this installer (data would be left behind)"
  fi
  DB_MODE="${DB_MODE_FLAG:-$saved}"
  if [ -z "$DB_MODE" ]; then
    if [ -n "$DB_URI_FILE" ] || [ -n "${BETAZEN_MONGODB_URI:-}" ]; then
      DB_MODE=remote
    elif [ "$MODE" = install ] && [ -t 0 ]; then
      echo
      echo "  Database for the controller (MongoDB):"
      echo "    1) Install MongoDB $MONGODB_SERIES on this server (recommended)"
      echo "    2) Use an existing remote MongoDB (Atlas or your own replica set)"
      local choice=""
      read -r -p "  Choose 1 or 2 [1]: " choice
      case "${choice:-1}" in 1) DB_MODE=local ;; 2) DB_MODE=remote ;; *) die "invalid choice" ;; esac
    else
      DB_MODE=local
    fi
  fi

  [ "$DB_MODE" = remote ] || return 0
  # A URI is needed on the first install, or when one is given explicitly (credential rotation).
  if [ -n "$DB_URI_FILE" ] || [ -n "${BETAZEN_MONGODB_URI:-}" ] || [ -z "$(env_get "$ETC/api.env" MONGODB_URI)" ]; then
    if [ -n "$DB_URI_FILE" ]; then
      [ -r "$DB_URI_FILE" ] || die "cannot read $DB_URI_FILE"
      REMOTE_URI="$(head -1 "$DB_URI_FILE" | tr -d '\r')"
    elif [ -n "${BETAZEN_MONGODB_URI:-}" ]; then
      REMOTE_URI="$BETAZEN_MONGODB_URI"
    elif [ "$MODE" = install ] && [ -t 0 ]; then
      echo "  Connection URI, e.g. mongodb+srv://USER:PASSWORD@cluster0.xxxx.mongodb.net/$MONGODB_DB"
      echo "  (input is hidden; the user needs readWrite + dbAdmin on the database)"
      read -r -s -p "  URI: " REMOTE_URI; echo
    fi
    if [ "$MODE" = install ]; then
      [ -n "$REMOTE_URI" ] || die "remote MongoDB selected but no URI given (--mongodb-uri-file=PATH or BETAZEN_MONGODB_URI)"
      valid_mongo_uri "$REMOTE_URI" || die "the MongoDB URI is malformed or contains characters that are not allowed (quotes, spaces, \\, \$, backtick)"
      remote_uri_tls_ok "$REMOTE_URI" || die "a remote MongoDB must be reached over TLS: use mongodb+srv:// or add tls=true"
    fi
  fi
}

# ---------------------------------------------------------------------- preflight (INS-01)
# First interactive install without --domain: offer to set the base domain now. Enter skips it; the
# panel (Domains & SSL) or a later run with --domain=<domain> can set it at any time. Unattended
# runs (no terminal, --config, --detach) are not asked.
ask_domain() {
  local d e try
  [ "$MODE" = install ] && [ "$REPAIR" != 1 ] && [ "$UPGRADE" != 1 ] && [ "$CONFIG_SEEN" = 0 ] && [ -t 0 ] && [ -z "$DOMAIN_FLAG" ] || return 0
  [ -z "$(env_get "$DOMAIN_ENV" BETAZEN_DOMAIN)" ] || return 0
  echo
  echo "${c_bld}Domain (optional)${c_off}: with a base domain such as example.com the panel is served at"
  echo "  sip-admin.example.com with a Let's Encrypt certificate, as soon as that name points at this"
  echo "  server. Without one the panel uses the server IP and a self-signed certificate for now."
  for try in 1 2 3; do
    read -r -p "  Base domain [Enter = set it later]: " d || d=""
    d="$(printf '%s' "$d" | tr 'A-Z' 'a-z' | tr -d '[:space:]')"; d="${d%.}"
    [ -n "$d" ] || return 0
    if [[ "$d" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]]; then DOMAIN_FLAG="$d"; break; fi
    echo "  That is not a DNS name such as example.com."
  done
  [ -n "$DOMAIN_FLAG" ] || return 0
  [ -z "$ACME_EMAIL_FLAG" ] || return 0
  read -r -p "  Email for Let's Encrypt notices [Enter = the owner's email]: " e || e=""
  e="$(printf '%s' "$e" | tr -d '[:space:]')"
  if [ -n "$e" ]; then
    if [[ "$e" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$ ]]; then ACME_EMAIL_FLAG="$e"; else echo "  Not a valid address: the owner's email is used."; fi
  fi
}

PREFLIGHT_FAILS=0
pf_fail() { fail "$*"; PREFLIGHT_FAILS=$((PREFLIGHT_FAILS + 1)); }

# INS-11: when a signed release manifest sits next to this script (scripts/bootstrap.sh puts it
# there), the chain is checked against the pinned release key: signature -> installer sha256 ->
# release/MANIFEST sha256 -> every bundled file (checked by the caller). Without a manifest
# (upgrades staged by the helper, which verified it already) nothing is checked here.
verify_signed_chain() {
  local m="$SCRIPT_DIR/release-manifest.json" sig="$SCRIPT_DIR/release-manifest.json.sig" key=/etc/betazen-sip/release-signing.pub raw want got
  if ! { [ -f "$m" ] || [ -f "$sig" ]; }; then
    # Not a failure: a console tarball is checked by its .sha256, and a modified installer could skip any check here anyway.
    [ ! -s "$key" ] || case "$SCRIPT_DIR" in /var/lib/betazen-sip/updates/*) true;; *) false;; esac || warn "a release key is pinned but this bundle carries no signed manifest: verify the tarball's sha256 against the release page before continuing"
    return 0
  fi
  [ -f "$m" ] && [ -f "$sig" ] || { pf_fail "release-manifest.json and release-manifest.json.sig must both sit next to the installer"; return 0; }
  [ -s "$key" ] || { pf_fail "a signed manifest is present but no release key is pinned: run 'sudo bash install.sh --release-key=FILE' with the public key you trust"; return 0; }
  raw="$(mktemp)"
  if tr -d ' \r\n' < "$sig" | base64 -d > "$raw" 2>/dev/null && [ "$(stat -c %s "$raw")" -eq 64 ] \
    && openssl pkeyutl -verify -pubin -inkey "$key" -rawin -in "$m" -sigfile "$raw" >/dev/null 2>&1; then
    ok "Release manifest signature verified against the pinned key"
  else
    rm -f "$raw"; pf_fail "the release manifest signature does not match the pinned release key"; return 0
  fi
  rm -f "$raw"
  # The manifest is machine-written with a fixed layout (two-space indent for top-level keys).
  want="$(sed -n 's/^  "installerSha256": "\([0-9a-f]\{64\}\)",\{0,1\}$/\1/p' "$m" | head -1)"
  got="$(sha256sum "$SCRIPT_DIR/install.sh" | cut -d' ' -f1)"
  if [ -n "$want" ] && [ "$want" = "$got" ]; then ok "install.sh matches the signed manifest"; else pf_fail "install.sh does not match the signed manifest (installerSha256)"; fi
  want="$(sed -n 's/^  "bundleManifestSha256": "\([0-9a-f]\{64\}\)",\{0,1\}$/\1/p' "$m" | head -1)"
  if [ -z "$want" ]; then
    pf_fail "the signed manifest has no bundleManifestSha256: it was built by an older release script"
  elif [ -f "$BUNDLE_DIR/MANIFEST" ] && [ "$(sha256sum "$BUNDLE_DIR/MANIFEST" | cut -d' ' -f1)" = "$want" ]; then
    ok "release/MANIFEST matches the signed manifest"
  else
    pf_fail "release/MANIFEST does not match the signed manifest (bundleManifestSha256)"
  fi
}

preflight() {
  CURRENT_STAGE=preflight
  info "BetaZen SIP Controller installer $INSTALLER_VERSION - preflight ($MODE)"
  local previously_installed=no
  # The marker is written when preflight first passes, so a run that died inside the first
  # stage (before any stage was marked done) is still recognised as ours on the next run.
  { [ -d "$STAGES_DIR" ] || [ -f "$STATE/install-started" ]; } && previously_installed=yes
  PREVIOUSLY_INSTALLED="$previously_installed"

  # shellcheck disable=SC1091
  . /etc/os-release
  if [ "${ID:-}" = ubuntu ] && [ "${VERSION_ID:-}" = "24.04" ]; then ok "OS: $PRETTY_NAME"; else pf_fail "OS must be Ubuntu 24.04 LTS (found ${PRETTY_NAME:-unknown})"; fi
  [ "$(uname -m)" = x86_64 ] && ok "Architecture: x86_64" || pf_fail "architecture must be x86_64 (found $(uname -m))"

  local cpus ram_mb disk_gb
  cpus="$(nproc)"; ram_mb="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)"
  disk_gb="$(df -BG --output=avail / | tail -1 | tr -dc 0-9)"
  [ "$cpus" -ge "$MIN_CPUS" ] && ok "CPU: $cpus vCPU" || pf_fail "need at least $MIN_CPUS vCPU (found $cpus)"
  [ "$ram_mb" -ge "$MIN_RAM_MB" ] && ok "RAM: ${ram_mb} MB" || pf_fail "need at least ${MIN_RAM_MB} MB RAM (found ${ram_mb})"
  [ "$disk_gb" -ge "$MIN_DISK_GB" ] && ok "Free disk on /: ${disk_gb} GB" || pf_fail "need at least ${MIN_DISK_GB} GB free on / (found ${disk_gb})"
  [ "$cpus" -lt 16 ] || [ "$ram_mb" -lt 60000 ] && warn "below the blueprint production target (16 vCPU / 64 GB): fine for testing; capacity limits must be measured (blueprint 4)"

  if [ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" = yes ]; then ok "Clock synchronized (NTP)"; else warn "clock is not NTP-synchronized; TOTP, TLS and CDR times depend on it"; fi

  # Only needed while the Asterisk build is still pending (an upgrade of a built server downloads nothing from there).
  if [ "$previously_installed" = yes ] && [ "$REPAIR" != 1 ] && stage_done s60_asterisk_build; then info "Asterisk build already done: downloads.asterisk.org not needed"
  elif curl -fsSI -m 15 "$ASTERISK_URL" >/dev/null; then ok "Internet: downloads.asterisk.org reachable"; else pf_fail "cannot reach downloads.asterisk.org over HTTPS"; fi

  if [ -x "$PREFIX/runtime/node-v$NODE_VERSION-linux-x64/bin/node" ]; then info "Node.js $NODE_VERSION already installed: nodejs.org not needed"
  elif curl -fsSI -m 15 "$NODE_URL" >/dev/null; then ok "Internet: nodejs.org reachable"
  elif ! getent hosts nodejs.org >/dev/null 2>&1; then pf_fail "nodejs.org does not resolve: DNS on this server is not working (check /etc/resolv.conf)"
  else pf_fail "cannot reach nodejs.org over HTTPS (outbound port 443 blocked?)"; fi

  [ -d /usr/local/cpanel ] && pf_fail "cPanel detected: not supported on a cPanel server (blueprint 8)"

  if command -v docker >/dev/null 2>&1 && [ -n "$(docker ps -q 2>/dev/null)" ]; then
    pf_fail "running Docker containers detected: this server already hosts workloads; use a dedicated server"
  fi

  # Unmanaged software that would conflict with what we install.
  if [ "$previously_installed" = no ]; then
    command -v asterisk >/dev/null 2>&1 && pf_fail "Asterisk is already installed (not by BetaZen)"
    local svc
    for svc in mongod postgresql mysql mariadb redis-server nginx apache2 kamailio coturn; do
      systemctl is-active --quiet "$svc" 2>/dev/null && pf_fail "service '$svc' is already running (not installed by BetaZen)"
    done
    # Installed but stopped is just as foreign: s40/s50 would reconfigure it in place.
    local pkg
    for pkg in mongod redis-server; do
      if command -v "$pkg" >/dev/null 2>&1; then pf_fail "'$pkg' is already installed (not by BetaZen); refusing to reconfigure it"; fi
    done
    if [ -n "$(ls -A /var/lib/mongodb 2>/dev/null)" ] || [ -n "$(ls -A /var/lib/redis 2>/dev/null)" ]; then
      pf_fail "existing MongoDB/Redis data found in /var/lib/mongodb or /var/lib/redis (not created by BetaZen)"
    fi
  fi

  # Every listening socket must belong to the base OS or (on re-run) to our own services.
  local allowed="sshd systemd-resolve"
  # (postgres: v0.2 installations, until the upgrade has moved their data to MongoDB)
  [ "$previously_installed" = yes ] && allowed="$allowed asterisk mongod postgres redis-server nginx turnserver"
  local conflicts=""
  while read -r local_addr proc; do
    local name pid exe
    name="$(sed -n 's/.*(("\([^"]*\)".*/\1/p' <<<"$proc")"
    pid="$(sed -n 's/.*pid=\([0-9]*\).*/\1/p' <<<"$proc")"
    [ -z "$name" ] && name="unknown"
    # A kernel WireGuard socket has no owning process: on a re-run its UDP port is the panel's own VPN (wg show lists it).
    if [ "$previously_installed" = yes ] && [ "$name" = unknown ] && [ -z "$pid" ] \
       && wg show all listen-port 2>/dev/null | awk '{print $2}' | grep -qx "${local_addr##*:}"; then continue; fi
    # Our own Node.js services are recognised by executable path (Node names its thread "MainThread").
    exe="$( [ -n "$pid" ] && readlink -f "/proc/$pid/exe" 2>/dev/null || true)"
    if [ "$previously_installed" = yes ] && [ "${exe#"$PREFIX"/runtime/}" != "$exe" ]; then continue; fi
    case " $allowed " in *" $name "*) ;; *) conflicts="$conflicts\n    $local_addr ($name${exe:+, $exe})";; esac
  done < <(ss -H -tulpn | awk '{print $5, $7}')
  if [ -n "$conflicts" ]; then
    pf_fail "unexpected listening services (this server is not clean):$(printf '%b' "$conflicts")"
  else
    ok "No conflicting listening services"
  fi

  if [ "$previously_installed" = yes ]; then info "Previous BetaZen installation state found: resuming"; fi

  resolve_db_mode
  [ "$previously_installed" = yes ] || ask_domain
  if [ "$DB_MODE" = local ]; then
    # MongoDB 5.0+ on x86_64 needs AVX.
    if grep -qw avx /proc/cpuinfo; then ok "Database: local MongoDB $MONGODB_SERIES (CPU supports AVX)"; else pf_fail "this CPU lacks AVX, which MongoDB $MONGODB_SERIES requires: use --mongodb=remote"; fi
    if [ "$previously_installed" = yes ] && [ "$REPAIR" != 1 ] && stage_done s40_mongodb; then info "MongoDB repository already set up: key URL not needed"
    elif curl -fsSI -m 15 "$MONGODB_KEY_URL" >/dev/null; then ok "Internet: MongoDB repository reachable"; else pf_fail "cannot reach $MONGODB_KEY_URL"; fi
  else
    ok "Database: remote MongoDB${REMOTE_URI:+ ($(sed -E 's#^(mongodb(\+srv)?://)([^@/]*@)?([^/?]+).*#\1\4#' <<<"$REMOTE_URI"))}"
  fi

  verify_signed_chain
  if [ -f "$BUNDLE_DIR/MANIFEST" ]; then
    if (cd "$BUNDLE_DIR" && sed -n 's/^file //p' MANIFEST | sha256sum -c --quiet - >/dev/null 2>&1); then
      ok "Release bundle $(sed -n 's/^version //p' "$BUNDLE_DIR/MANIFEST") verified against its manifest"
    else
      pf_fail "release bundle files do not match release/MANIFEST (corrupted or modified)"
    fi
  else
    pf_fail "release bundle not found next to the installer ($BUNDLE_DIR/MANIFEST); use the full betazen-sip-<version>.tar.gz"
  fi

  if [ "$PREFLIGHT_FAILS" -gt 0 ]; then
    die "preflight failed ($PREFLIGHT_FAILS problem(s)); nothing was changed"
  fi
  ok "Preflight passed"
  install -d -m 0750 -o root -g root "$STATE"
  [ -f "$STATE/install-started" ] || echo "$(ts) installer=$INSTALLER_VERSION" > "$STATE/install-started"
}

# ---------------------------------------------------------------------- stages
# The firewall goes up immediately after packages: packages such as nginx start listening
# as soon as they are installed, and nothing may stay reachable during the long build.
STAGES=(s10_packages s15_firewall s20_users_dirs s30_master_key s40_mongodb s50_redis s60_asterisk_build s70_asterisk_config s80_nginx s85_wireguard s90_fail2ban s100_node_runtime)
# Idempotent stages that run on every installer run (deploy/upgrade the bundled release).
ALWAYS_STAGES=(s110_app_release s115_agent s116_asterisk_generated s117_call_runtime s118_webrtc s118_voice_media s120_tls_selfsigned s130_admin_site s140_domain_tls s145_turn_tls s147_meta_tls s150_ops s152_sip_guard s155_network s155_setup_ops s155_hardening)

s10_packages() {
  export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a NEEDRESTART_SUSPEND=1
  # Packages left half-configured (an interrupted upgrade, or unattended-upgrades working right
  # now on a server that has just booted). dpkg does not wait for the package lock: try for 5 minutes.
  if [ -n "$(dpkg --audit 2>/dev/null)" ]; then
    info "Finishing a package configuration that was interrupted earlier"
    local dp_try dp_ok=0
    for dp_try in $(seq 1 20); do
      if dpkg --configure -a --force-confold; then dp_ok=1; break; fi
      [ -n "$(dpkg --audit 2>/dev/null)" ] || { dp_ok=1; break; }
      warn "dpkg is busy or could not finish: trying again in 15 s ($dp_try/20)"; sleep 15
    done
    [ "$dp_ok" = 1 ] || die "dpkg could not finish configuring packages: run 'dpkg --configure -a' and read its message, then run the installer again"
    apt-get -y -q -f install || die "apt could not repair the package state: run 'apt-get -f install', then run the installer again"
  fi
  info "Updating package index and applying security updates"
  apt-get update -q
  if [ "$REPAIR" = 1 ]; then info "Repair: security updates are not applied (missing packages are still installed)"
  else apt-get -y -q -o Dpkg::Options::=--force-confold upgrade; fi
  info "Installing runtime packages"
  apt-get -y -q install --no-install-recommends \
    ca-certificates curl gnupg jq openssl ufw fail2ban python3-systemd \
    nginx redis-server wireguard-tools certbot \
    ffmpeg sngrep tcpdump unattended-upgrades logrotate
  # Ubuntu starts nginx with its public welcome page right away: remove it immediately.
  rm -f /etc/nginx/sites-enabled/default
  systemctl reload nginx 2>/dev/null || true
  info "Installing Asterisk build dependencies"
  apt-get -y -q install --no-install-recommends \
    build-essential pkg-config autoconf automake libtool bzip2 patch python3 \
    libedit-dev libjansson-dev libxml2-dev uuid-dev libsqlite3-dev libssl-dev libsrtp2-dev \
    libcurl4-openssl-dev libspeex-dev libspeexdsp-dev libogg-dev libvorbis-dev libopus-dev \
    libopusfile-dev libgsm1-dev libncurses-dev libnewt-dev libcap-dev libunbound-dev
  systemctl enable --now unattended-upgrades >/dev/null 2>&1 || true
}

s20_users_dirs() {
  local u
  for u in asterisk betazen-api betazen-agent; do
    id "$u" >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$u"
  done
  usermod -d /var/lib/asterisk asterisk
  install -d -m 0755 -o root -g root "$PREFIX" "$PREFIX/releases"
  install -d -m 0750 -o root -g betazen-api "$ETC"
  install -d -m 0750 -o root -g root "$STATE" "$BACKUP_ROOT"
  # Recordings live outside $STATE (root-only): asterisk must be able to traverse to them. This is
  # Asterisk's own ARI recording directory (singular); s117 also creates it for servers installed earlier.
  install -d -m 0750 -o asterisk -g asterisk /var/spool/asterisk/recording
  install -d -m 0750 -o root -g root "$LOGDIR"
  install -d -m 0750 -o betazen-api -g betazen-api "$LOGDIR/api"
  # Runtime socket directory for the privileged agent (ADR-06), recreated at boot.
  cat > /etc/tmpfiles.d/betazen-sip.conf <<'EOF'
d /run/betazen-sip 0750 betazen-agent betazen-api -
EOF
  systemd-tmpfiles --create /etc/tmpfiles.d/betazen-sip.conf
}

s30_master_key() {
  local key="$ETC/master.key"
  if [ -s "$key" ]; then
    info "Master keyring already exists: kept unchanged"
  else
    ( umask 077; printf '{"current":1,"keys":{"1":"%s"}}\n' "$(openssl rand -base64 32)" > "$key" )
    info "Generated master keyring (AES-256) at $key"
  fi
  chown betazen-api:betazen-api "$key"; chmod 0400 "$key"
  local envf="$ETC/api.env"
  touch "$envf"; chown root:betazen-api "$envf"; chmod 0640 "$envf"
  env_set "$envf" NODE_ENV production
  env_set "$envf" BETAZEN_NODE_ID primary-node
  env_set "$envf" BETAZEN_MASTER_KEY_FILE "$key"
}

s40_mongodb() {
  local envf="$ETC/api.env"
  touch "$INSTALL_CONF"; chown root:root "$INSTALL_CONF"; chmod 0600 "$INSTALL_CONF"
  if [ "$DB_MODE" = remote ]; then
    s40_mongodb_remote
  else
    s40_mongodb_local
  fi
  env_set "$INSTALL_CONF" MONGODB_MODE "$DB_MODE"
  env_set "$envf" BETAZEN_MONGODB_MODE "$DB_MODE"
}

# Operator-provided MongoDB. Its reachability, version (7.0+) and replica-set/transaction
# support are verified with the controller's own driver before the release goes live (s110).
s40_mongodb_remote() {
  local envf="$ETC/api.env"
  if [ -n "$REMOTE_URI" ]; then
    ( umask 077; touch "$MONGO_ADMIN_ENV" )
    chown root:root "$MONGO_ADMIN_ENV"; chmod 0600 "$MONGO_ADMIN_ENV"
    env_set "$MONGO_ADMIN_ENV" MONGODB_ADMIN_URI "$REMOTE_URI"
    env_set "$envf" MONGODB_URI "$REMOTE_URI"
  fi
  [ -n "$(env_get "$envf" MONGODB_URI)" ] || die "no remote MongoDB URI configured"
  info "MongoDB: remote ($(sed -E 's#^(mongodb(\+srv)?://)([^@/]*@)?([^/?]+).*#\1\4#' <<<"$(env_get "$envf" MONGODB_URI)")); verified when the release is deployed"
}

# mongosh that never takes a secret on its command line: scripts read credentials from
# process.env, which only root can see for this process.
mongo_eval() { mongosh --quiet --norc --nodb --eval "$1"; }

s40_mongodb_local() {
  local envf="$ETC/api.env"
  export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a NEEDRESTART_SUSPEND=1

  # ---- official repository, signing key pinned by fingerprint
  if [ ! -s "$MONGODB_KEYRING" ]; then
    local asc; asc="$(mktemp)"
    curl -fsSL --proto '=https' --retry 5 --retry-delay 3 --retry-connrefused -o "$asc" "$MONGODB_KEY_URL"
    local fpr
    fpr="$(gpg --batch --show-keys --with-colons "$asc" 2>/dev/null | awk -F: '/^fpr:/ {print $10; exit}')"
    [ "$fpr" = "$MONGODB_KEY_FPR" ] || { rm -f "$asc"; die "MongoDB signing key fingerprint mismatch (got ${fpr:-none}): refusing to add the repository"; }
    gpg --batch --yes --dearmor -o "$MONGODB_KEYRING" "$asc"; rm -f "$asc"
    chmod 0644 "$MONGODB_KEYRING"
    ok "MongoDB signing key verified ($MONGODB_KEY_FPR)"
  fi
  echo "deb [ arch=amd64 signed-by=$MONGODB_KEYRING ] https://repo.mongodb.org/apt/ubuntu noble/mongodb-org/$MONGODB_SERIES multiverse" \
    > /etc/apt/sources.list.d/mongodb-org-$MONGODB_SERIES.list
  apt-get update -q -o Dir::Etc::sourcelist="sources.list.d/mongodb-org-$MONGODB_SERIES.list" -o Dir::Etc::sourceparts="-" -o APT::Get::List-Cleanup="0"
  apt-get -y -q install --no-install-recommends mongodb-org-server mongodb-mongosh
  ok "MongoDB $(mongod --version | sed -n 's/^db version v//p') installed"

  # ---- configuration: loopback only, authentication, replica set (transactions), bounded cache
  install -d -m 0750 -o mongodb -g mongodb /etc/mongodb
  if [ ! -s /etc/mongodb/keyfile ]; then
    ( umask 077; openssl rand -base64 756 > /etc/mongodb/keyfile )
  fi
  chown mongodb:mongodb /etc/mongodb/keyfile; chmod 0400 /etc/mongodb/keyfile
  local ram_mb cache_gb
  ram_mb="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)"
  # 25% of RAM (Asterisk, media and the API need the rest), at least 0.25 GB.
  cache_gb="$(awk -v m="$ram_mb" 'BEGIN { c = m / 4 / 1024; if (c < 0.25) c = 0.25; printf "%.2f", c }')"
  if [ -f /etc/mongod.conf ] && ! grep -qF "Managed by BetaZen SIP Controller" /etc/mongod.conf; then
    install -d -m 0700 "$BACKUP_ROOT/$RUN_TS/etc"; cp -a /etc/mongod.conf "$BACKUP_ROOT/$RUN_TS/etc/mongod.conf"
    rm -f /etc/mongod.conf   # the package default; replaced by the managed file below
  fi
  write_managed /etc/mongod.conf root:root 0644 <<EOF
# Managed by BetaZen SIP Controller
storage:
  dbPath: /var/lib/mongodb
  wiredTiger:
    engineConfig:
      cacheSizeGB: $cache_gb
systemLog:
  destination: file
  logAppend: true
  path: /var/log/mongodb/mongod.log
net:
  port: 27017
  bindIp: 127.0.0.1
processManagement:
  timeZoneInfo: /usr/share/zoneinfo
security:
  authorization: enabled
  keyFile: /etc/mongodb/keyfile
replication:
  replSetName: $MONGODB_RS
EOF
  systemctl enable mongod >/dev/null 2>&1
  systemctl restart mongod
  local i
  for i in $(seq 1 60); do
    mongo_eval 'try { const c = new Mongo("mongodb://127.0.0.1:27017/?directConnection=true"); c.getDB("admin").runCommand({ ping: 1 }); print("up") } catch (e) {}' 2>/dev/null | grep -qx up && break
    sleep 1
  done

  # ---- replica set + users (first run: via the localhost exception, then always authenticated)
  local root_pw admin_pw app_pw
  root_pw="$(env_get "$MONGO_ROOT_ENV" MONGODB_ROOT_PASSWORD)"
  if [ -z "$root_pw" ]; then
    root_pw="$(gen_secret)"
    BZ_RS="$MONGODB_RS" mongo_eval '
      const c = new Mongo("mongodb://127.0.0.1:27017/?directConnection=true");
      const admin = c.getDB("admin");
      try { admin.runCommand({ replSetInitiate: { _id: process.env.BZ_RS, members: [{ _id: 0, host: "127.0.0.1:27017" }] } }); } catch (e) {}
      let primary = false;
      for (let i = 0; i < 60 && !primary; i++) { primary = admin.runCommand({ hello: 1 }).isWritablePrimary === true; if (!primary) sleep(1000); }
      if (!primary) { print("no-primary"); quit(1); }
      print("primary");' | grep -qx primary || die "MongoDB replica set did not become primary"
    # Root user via the localhost exception (allowed only while no user exists).
    # Store the password BEFORE creating the user, so an interrupted run cannot lose it.
    ( umask 077; printf 'MONGODB_ROOT_USER=bz_root\nMONGODB_ROOT_PASSWORD=%s\n' "$root_pw" > "$MONGO_ROOT_ENV" )
    chown root:root "$MONGO_ROOT_ENV"; chmod 0600 "$MONGO_ROOT_ENV"
    BZ_PW="$root_pw" mongo_eval '
      const c = new Mongo("mongodb://127.0.0.1:27017/?directConnection=true");
      const a = c.getDB("admin");
      if (!a.auth("bz_root", process.env.BZ_PW)) {
        a.createUser({ user: "bz_root", pwd: process.env.BZ_PW, roles: [{ role: "root", db: "admin" }] });
      }
      print("created");' >/dev/null 2>&1 || { rm -f "$MONGO_ROOT_ENV"; die "could not create the MongoDB root user (details suppressed)"; }
    ok "MongoDB replica set $MONGODB_RS initiated; root user created (credentials in $MONGO_ROOT_ENV, not displayed)"
  fi

  # Schema owner (installer migrations only) and the service user's password.
  # (env_get tolerates a missing file: on the first run it does not exist yet)
  admin_pw="$(sed -n 's#^mongodb://betazen_admin:\([^@]*\)@.*#\1#p' <<<"$(env_get "$MONGO_ADMIN_ENV" MONGODB_ADMIN_URI)")"
  [ -n "$admin_pw" ] || admin_pw="$(gen_secret)"
  app_pw="$(sed -n 's#^mongodb://betazen_api:\([^@]*\)@.*#\1#p' <<<"$(env_get "$envf" MONGODB_URI)")"
  [ -n "$app_pw" ] || app_pw="$(gen_secret)"
  BZ_ROOT_PW="$root_pw" BZ_ADMIN_PW="$admin_pw" BZ_DB="$MONGODB_DB" BZ_RS="$MONGODB_RS" mongo_eval '
    const c = new Mongo("mongodb://bz_root:" + process.env.BZ_ROOT_PW + "@127.0.0.1:27017/?authSource=admin&replicaSet=" + process.env.BZ_RS);
    const db = c.getDB(process.env.BZ_DB);
    const roles = [{ role: "dbOwner", db: process.env.BZ_DB }];
    if (db.getUser("betazen_admin")) db.updateUser("betazen_admin", { pwd: process.env.BZ_ADMIN_PW, roles });
    else db.createUser({ user: "betazen_admin", pwd: process.env.BZ_ADMIN_PW, roles });
    print("ok");' 2>/dev/null | grep -qx ok || die "could not create/update the MongoDB schema-owner user (details suppressed)"

  ( umask 077; touch "$MONGO_ADMIN_ENV" ); chown root:root "$MONGO_ADMIN_ENV"; chmod 0600 "$MONGO_ADMIN_ENV"
  env_set "$MONGO_ADMIN_ENV" MONGODB_ADMIN_URI "mongodb://betazen_admin:${admin_pw}@127.0.0.1:27017/$MONGODB_DB?replicaSet=$MONGODB_RS&authSource=$MONGODB_DB"
  # The service user itself (role betazenApp, least privilege) is created by the controller CLI
  # once the release is deployed (s110), because the role's privileges are defined in code.
  env_set "$envf" MONGODB_URI "mongodb://betazen_api:${app_pw}@127.0.0.1:27017/$MONGODB_DB?replicaSet=$MONGODB_RS&authSource=$MONGODB_DB"
  env_set "$INSTALL_CONF" MONGODB_APP_PASSWORD_SET 1
  info "MongoDB: loopback only, authentication on, replica set $MONGODB_RS, cache ${cache_gb} GB"
}

s50_redis() {
  local envf="$ETC/api.env" url pw
  url="$(env_get "$envf" REDIS_URL)"
  # Accepts both redis://default:<pw>@ and the older redis://:<pw>@ form.
  pw="$(sed -n 's#^redis://[^:/@]*:\([^@]*\)@.*#\1#p' <<<"$url")"
  [ -n "$pw" ] || pw="$(gen_secret)"
  ( umask 027
    cat > /etc/redis/betazen.conf <<EOF
# Managed by BetaZen SIP Controller
bind 127.0.0.1 -::1
protected-mode yes
port 6379
requirepass $pw
rename-command DEBUG ""
EOF
  )
  chown redis:redis /etc/redis/betazen.conf; chmod 0640 /etc/redis/betazen.conf
  grep -qxF 'include /etc/redis/betazen.conf' /etc/redis/redis.conf || echo 'include /etc/redis/betazen.conf' >> /etc/redis/redis.conf
  systemctl enable redis-server >/dev/null; systemctl restart redis-server
  # Explicit "default" user: an empty username makes clients send AUTH "" <pw> -> WRONGPASS.
  env_set "$envf" REDIS_URL "redis://default:${pw}@127.0.0.1:6379/0"
  info "Redis: password protected, loopback only"
}

s60_asterisk_build() {
  if command -v asterisk >/dev/null 2>&1 && asterisk -V 2>/dev/null | grep -qx "Asterisk $ASTERISK_VERSION"; then
    info "Asterisk $ASTERISK_VERSION already built: skipping"; return 0
  fi
  install -d -m 0755 "$SRC_DIR"
  ensure_build_swap
  local jobs; jobs="$(build_jobs)"
  local tarball="$SRC_DIR/asterisk-$ASTERISK_VERSION.tar.gz"
  if [ ! -f "$tarball" ] || ! echo "$ASTERISK_SHA256  $tarball" | sha256sum -c --quiet - 2>/dev/null; then
    info "Downloading Asterisk $ASTERISK_VERSION"
    curl -fsSL --proto '=https' --retry 5 --retry-delay 3 --retry-connrefused -o "$tarball.part" "$ASTERISK_URL"
    mv -f "$tarball.part" "$tarball"
  fi
  echo "$ASTERISK_SHA256  $tarball" | sha256sum -c --quiet - || { rm -f "$tarball"; die "Asterisk tarball checksum mismatch: refusing to build"; }
  ok "Asterisk tarball SHA-256 verified"
  rm -rf "$SRC_DIR/asterisk-$ASTERISK_VERSION"
  tar -xzf "$tarball" -C "$SRC_DIR"
  cd "$SRC_DIR/asterisk-$ASTERISK_VERSION"
  info "Configuring Asterisk (bundled pjproject). Full output: $BUILD_LOG"
  : > "$BUILD_LOG"; chmod 0600 "$BUILD_LOG"
  run_build_step "configuring Asterisk" ./configure --prefix=/usr --libdir=/usr/lib --sysconfdir=/etc --localstatedir=/var \
    --with-pjproject-bundled
  make menuselect.makeopts >>"$BUILD_LOG" 2>&1
  menuselect/menuselect \
    --disable BUILD_NATIVE \
    --enable CORE-SOUNDS-EN-ULAW --enable CORE-SOUNDS-EN-ALAW \
    menuselect.makeopts >>"$BUILD_LOG" 2>&1
  info "Compiling Asterisk with $jobs job(s): this is the long step, usually 10 to 30 minutes. Watch it from a second terminal: tail -f $BUILD_LOG"
  run_build_step "compiling Asterisk" make -j"$jobs"
  run_build_step "installing Asterisk" make install
  make install-logrotate >>"$BUILD_LOG" 2>&1 || true
  ldconfig
  cd /
  asterisk -V | grep -qx "Asterisk $ASTERISK_VERSION" || die "installed Asterisk version check failed"
  local mod
  for mod in chan_pjsip res_pjsip res_ari res_http_websocket res_srtp app_mixmonitor app_confbridge res_stasis \
    res_stasis_recording res_stasis_snoop res_stasis_playback res_ari_recordings res_ari_bridges res_ari_channels cdr_custom res_musiconhold; do
    [ -f "/usr/lib/asterisk/modules/$mod.so" ] || die "required Asterisk module $mod.so was not built"
  done
  ok "Asterisk $ASTERISK_VERSION built; required modules present"
}

# PJSIP and dialplan entry files plus the seeded generated configuration (blueprint 12). Called by
# s70 (fresh install, before Asterisk starts) and by s116 on every run, because s70 is a one-time stage
# and servers installed before v0.5.0 need the include lines. Sets AST_CFG_CHANGED=1 when a managed
# file changed. The generated betazen/*.conf files are owner data: seeded only when absent.
asterisk_generated_config() {
  local before after
  before="$(cat /etc/asterisk/pjsip.conf /etc/asterisk/extensions.conf 2>/dev/null | sha256sum)"
  install -d -m 0750 -o root -g asterisk /etc/asterisk
  write_managed /etc/asterisk/pjsip.conf root:asterisk 0640 <<EOF
$MANAGED_MARK
[global]
type = global
user_agent = BetaZen-SIP
endpoint_identifier_order = ip,username
default_realm = betazen

; Transports, endpoints and trunks are generated by the admin panel (SIP > Apply configuration)
; into betazen/pjsip.conf (blueprint 12). That file is owner data: the installer never rewrites it.
#include betazen/pjsip.conf
EOF

  write_managed /etc/asterisk/extensions.conf root:asterisk 0640 <<EOF
$MANAGED_MARK
[general]
static = yes
writeprotect = yes
clearglobalvars = no

[globals]

; Unknown destinations are rejected: no extensions in the default context.
[default]

; Local diagnostics only.
[betazen-local-test]
exten => 600,1,Answer()
 same => n,Echo()
 same => n,Hangup()

; Generated contexts (bz-*) come from the admin panel: see betazen/extensions.conf.
#include betazen/extensions.conf
EOF

  # Generated configuration (owner data). Seeded ONLY when absent, equivalent to the controller's
  # render of an empty configuration (revision 0): SIP transports and the 600 echo test. A later
  # installer run never overwrites what the admin panel generated.
  install -d -m 0750 -o root -g asterisk /etc/asterisk/betazen
  install -d -m 0700 -o root -g root "$STATE/asterisk-staging" "$STATE/asterisk-config"
  if [ ! -e /etc/asterisk/betazen/pjsip.conf ]; then
    cat > /etc/asterisk/betazen/pjsip.conf.new <<'EOF'
; Managed by BetaZen SIP Controller - generated PJSIP configuration, revision 0.
; Do not edit: the admin panel (SIP > Apply configuration) overwrites this file.

[transport-udp]
type = transport
protocol = udp
bind = 0.0.0.0:5060
allow_reload = yes

[transport-tcp]
type = transport
protocol = tcp
bind = 0.0.0.0:5060
allow_reload = yes

EOF
    chown root:asterisk /etc/asterisk/betazen/pjsip.conf.new; chmod 0640 /etc/asterisk/betazen/pjsip.conf.new
    mv -f /etc/asterisk/betazen/pjsip.conf.new /etc/asterisk/betazen/pjsip.conf
  fi
  if [ ! -e /etc/asterisk/betazen/extensions.conf ]; then
    cat > /etc/asterisk/betazen/extensions.conf.new <<'EOF'
; Managed by BetaZen SIP Controller - generated dialplan, revision 0.
; Do not edit: the admin panel (SIP > Apply configuration) overwrites this file.

[bz-limit]
exten => s,1,Set(GROUP(bztrunk)=${ARG1})
 same => n,GotoIf($[${GROUP_COUNT(${ARG1}@bztrunk)} > ${ARG2}]?full)
 same => n,Return()
 same => n(full),NoOp(BetaZen: channel limit reached on trunk ${ARG1})
 same => n,Hangup(34)

[bz-internal]
exten => 600,1,Answer()
 same => n,Echo()
 same => n,Hangup()

EOF
    chown root:asterisk /etc/asterisk/betazen/extensions.conf.new; chmod 0640 /etc/asterisk/betazen/extensions.conf.new
    mv -f /etc/asterisk/betazen/extensions.conf.new /etc/asterisk/betazen/extensions.conf
  fi

  after="$(cat /etc/asterisk/pjsip.conf /etc/asterisk/extensions.conf 2>/dev/null | sha256sum)"
  [ "$before" = "$after" ] || AST_CFG_CHANGED=1
}

s70_asterisk_config() {
  install -d -m 0750 -o asterisk -g asterisk /var/lib/asterisk /var/spool/asterisk /var/log/asterisk
  install -d -m 0750 -o root -g asterisk /etc/asterisk
  chown -R asterisk:asterisk /var/lib/asterisk /var/spool/asterisk /var/log/asterisk

  # ARI credentials for the local call runtime (loopback only).
  local rtenv="$ETC/runtime.env" ari_pw
  touch "$rtenv"; chown root:betazen-api "$rtenv"; chmod 0640 "$rtenv"
  ari_pw="$(env_get "$rtenv" ARI_PASSWORD)"; [ -n "$ari_pw" ] || ari_pw="$(gen_secret)"
  env_set "$rtenv" ARI_URL "http://127.0.0.1:8088/ari"
  env_set "$rtenv" ARI_USER betazen-runtime
  env_set "$rtenv" ARI_PASSWORD "$ari_pw"
  local ari_crypt; ari_crypt="$(printf '%s' "$ari_pw" | openssl passwd -6 -stdin)"

  write_managed /etc/asterisk/asterisk.conf root:asterisk 0640 <<EOF
$MANAGED_MARK
[directories](!)
astetcdir => /etc/asterisk
astmoddir => /usr/lib/asterisk/modules
astvarlibdir => /var/lib/asterisk
astdbdir => /var/lib/asterisk
astkeydir => /var/lib/asterisk
astdatadir => /var/lib/asterisk
astagidir => /var/lib/asterisk/agi-bin
astspooldir => /var/spool/asterisk
astrundir => /run/asterisk
astlogdir => /var/log/asterisk
astsbindir => /usr/sbin

[options]
; Runs as user 'asterisk' via the systemd unit (no root, no runuser switch).
nocolor = yes
documentation_language = en_US
EOF

  write_managed /etc/asterisk/modules.conf root:asterisk 0640 <<EOF
$MANAGED_MARK
[modules]
autoload = yes
; Protocols and features not used by BetaZen (reduce attack surface).
noload = chan_iax2.so
noload = chan_unistim.so
noload = chan_mgcp.so
noload = chan_skinny.so
noload = chan_console.so
noload = chan_motif.so
noload = res_xmpp.so
noload = pbx_lua.so
noload = pbx_ael.so
noload = res_phoneprov.so
noload = res_pjsip_phoneprov_provider.so
noload = cdr_radius.so
noload = cel_radius.so
noload = res_config_ldap.so
noload = res_snmp.so
noload = app_festival.so
EOF

  write_managed /etc/asterisk/logger.conf root:asterisk 0640 <<EOF
$MANAGED_MARK
[general]
dateformat = %F %T.%3q

[logfiles]
console => notice,warning,error
messages.log => notice,warning,error
security.log => security
EOF

  asterisk_generated_config

  write_managed /etc/asterisk/rtp.conf root:asterisk 0640 <<EOF
$MANAGED_MARK
[general]
rtpstart = 10000
rtpend = 20000
strictrtp = yes
icesupport = no
EOF

  write_managed /etc/asterisk/http.conf root:asterisk 0640 <<EOF
$MANAGED_MARK
[general]
enabled = yes
bindaddr = 127.0.0.1
bindport = 8088
tlsenable = no
servername = BetaZen
EOF

  write_managed /etc/asterisk/ari.conf root:asterisk 0640 <<EOF
$MANAGED_MARK
[general]
enabled = yes
pretty = no
allowed_origins =

[betazen-runtime]
type = user
read_only = no
password_format = crypt
password = $ari_crypt
EOF

  write_managed /etc/asterisk/manager.conf root:asterisk 0640 <<EOF
$MANAGED_MARK
[general]
enabled = no
EOF

  write_managed /etc/asterisk/cdr.conf root:asterisk 0640 <<EOF
$MANAGED_MARK
[general]
enable = yes
unanswered = yes
congestion = yes
batch = no
EOF

  write_managed /etc/asterisk/cel.conf root:asterisk 0640 <<EOF
$MANAGED_MARK
[general]
enable = no
EOF

  cat > /etc/systemd/system/asterisk.service <<'EOF'
# Managed by BetaZen SIP Controller
[Unit]
Description=Asterisk PBX (BetaZen SIP Controller)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=asterisk
Group=asterisk
RuntimeDirectory=asterisk
RuntimeDirectoryMode=0750
ExecStart=/usr/sbin/asterisk -f -C /etc/asterisk/asterisk.conf
ExecReload=/usr/sbin/asterisk -rx "core reload"
ExecStop=/usr/sbin/asterisk -rx "core stop gracefully"
Restart=on-failure
RestartSec=5
LimitNOFILE=65536
NoNewPrivileges=yes
ProtectSystem=full
ProtectHome=yes
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable asterisk >/dev/null 2>&1
  systemctl restart asterisk
  local i
  for i in $(seq 1 30); do
    asterisk -rx "core show version" >/dev/null 2>&1 && break
    sleep 1
  done
  asterisk -rx "core show version" | grep -q "Asterisk $ASTERISK_VERSION" || die "Asterisk did not start; see journalctl -u asterisk"
  ok "Asterisk running as user 'asterisk'"
}

s80_nginx() {
  rm -f /etc/nginx/sites-enabled/default
  write_managed /etc/nginx/conf.d/betazen-hardening.conf root:root 0644 <<EOF
# Managed by BetaZen SIP Controller
server_tokens off;
EOF
  # Until domains and TLS are configured (DNS/SSL wizard), answer nothing. A working site (the full panel site written by
  # s130) is kept as it is: --repair and upgrades must not take the panel and API down until s130 runs again.
  if ! grep -qs 'betazen-admin-app.conf' /etc/nginx/sites-available/betazen-default; then
  write_managed /etc/nginx/sites-available/betazen-default root:root 0644 <<'EOF'
# Managed by BetaZen SIP Controller
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;
    return 444;
}
EOF
  fi
  ln -sf /etc/nginx/sites-available/betazen-default /etc/nginx/sites-enabled/betazen-default
  nginx -t >/dev/null 2>&1 || die "nginx configuration test failed"
  systemctl enable nginx >/dev/null 2>&1; systemctl reload-or-restart nginx
}

s85_wireguard() {
  # Server keys only. Interfaces and peers are created by the VPN wizard (VPN-01).
  install -d -m 0700 /etc/wireguard
  if [ ! -s /etc/wireguard/betazen-server.key ]; then
    ( umask 077; wg genkey > /etc/wireguard/betazen-server.key )
  fi
  wg pubkey < /etc/wireguard/betazen-server.key > /etc/wireguard/betazen-server.pub
  chmod 0600 /etc/wireguard/betazen-server.key; chmod 0644 /etc/wireguard/betazen-server.pub
}

s90_fail2ban() {
  write_managed /etc/fail2ban/jail.d/betazen.conf root:root 0644 <<'EOF'
# Managed by BetaZen SIP Controller
[sshd]
enabled  = true
backend  = systemd
maxretry = 5
findtime = 10m
bantime  = 1h
EOF
  systemctl enable fail2ban >/dev/null 2>&1; systemctl restart fail2ban
}

s15_firewall() {
  # Staged baseline (blueprint 22): default deny inbound, SSH kept open.
  # SIP, HTTPS, WireGuard and TURN ports are opened later by the matching wizard.
  ufw --force default deny incoming >/dev/null
  ufw --force default allow outgoing >/dev/null
  # Allow the port(s) sshd really listens on (and the port of this very session): a hard-coded
  # 22 would lock the owner out when the firewall turns on.
  local ssh_ports sp
  ssh_ports="$( { sshd -T 2>/dev/null | awk '$1=="port"{print $2}'; ss -H -tlpn 2>/dev/null | awk '/"sshd"/{n=split($4,a,":"); print a[n]}'; } | grep -E '^[0-9]+$' | sort -un)"
  [ -n "$ssh_ports" ] || die "could not detect the SSH port; refusing to enable the firewall (it would lock you out)"
  for sp in $ssh_ports; do
    ufw allow "$sp/tcp" comment 'SSH (owner bootstrap)' >/dev/null
    info "firewall: allowing SSH on $sp/tcp"
  done
  ufw --force enable >/dev/null
  ufw status verbose | sed -n '1,12p'
}

# ---------------------------------------------------------------------- application (v0.2)
NODE_HOME="$PREFIX/runtime/node"
NODE_BIN="$NODE_HOME/bin/node"
API_UNIT=/etc/systemd/system/betazen-api.service
TLS_DIR="$ETC/tls"
# Let's Encrypt HTTP-01 webroot, readable by nginx ($STATE is root-only).
ACME_ROOT=/var/www/betazen-acme
HELPER=/usr/lib/betazen-sip/helpers/bz-helper
AGENT_UNIT=/etc/systemd/system/betazen-agent.service

s100_node_runtime() {
  local dir="$PREFIX/runtime/node-v$NODE_VERSION-linux-x64"
  if [ -x "$dir/bin/node" ] && [ "$("$dir/bin/node" --version)" = "v$NODE_VERSION" ]; then
    info "Node.js $NODE_VERSION already present"
  else
    install -d -m 0755 "$SRC_DIR" "$PREFIX/runtime"
    local tarball="$SRC_DIR/node-v$NODE_VERSION-linux-x64.tar.xz"
    if [ ! -f "$tarball" ] || ! echo "$NODE_SHA256  $tarball" | sha256sum -c --quiet - 2>/dev/null; then
      info "Downloading Node.js $NODE_VERSION"
      curl -fsSL --proto '=https' --retry 5 --retry-delay 3 --retry-connrefused -o "$tarball.part" "$NODE_URL"
      mv -f "$tarball.part" "$tarball"
    fi
    echo "$NODE_SHA256  $tarball" | sha256sum -c --quiet - || { rm -f "$tarball"; die "Node.js tarball checksum mismatch: refusing to install"; }
    ok "Node.js tarball SHA-256 verified"
    rm -rf "$dir.tmp"; install -d -m 0755 "$dir.tmp"
    tar -xJf "$tarball" -C "$dir.tmp" --strip-components=1 --no-same-owner
    chown -R root:root "$dir.tmp"; chmod -R go-w "$dir.tmp"
    rm -rf "$dir"; mv "$dir.tmp" "$dir"
  fi
  ln -sfn "$dir" "$NODE_HOME.new" && mv -Tf "$NODE_HOME.new" "$NODE_HOME"
  ok "Node.js runtime: $("$NODE_BIN" --version) at $NODE_HOME"
}

# Runs the controller CLI of release <dir> as the service user with the schema-owner
# connection. Secrets reach it only through descriptor 3 (bash builtins, no argv/env).
# Optional: CLI_SECRET_EXTRA="KEY=value" adds one more secret line.
cli_admin() {
  local dir="$1"; shift
  local admin_uri; admin_uri="$(env_get "$MONGO_ADMIN_ENV" MONGODB_ADMIN_URI)"
  [ -n "$admin_uri" ] || die "schema-owner connection missing ($MONGO_ADMIN_ENV)"
  ( cd "$dir/apps/api" && setpriv --reuid=betazen-api --regid=betazen-api --init-groups --no-new-privs \
      env -i PATH=/usr/bin:/bin NODE_ENV=production BETAZEN_ENV_FILE="$ETC/api.env" BETAZEN_SECRETS_FD=3 \
      "$NODE_BIN" dist/cli.js "$@" 3< <(printf 'MONGODB_ADMIN_URI=%s\n%s\n' "$admin_uri" "${CLI_SECRET_EXTRA:-}") )
}

# ---- upgrade from v0.2 (PostgreSQL): move the owner, MFA, vault and audit log to MongoDB once.
LEGACY_MARK="$STATE/legacy-pg-imported"
legacy_pg_present() {
  [ ! -f "$LEGACY_MARK" ] && command -v psql >/dev/null 2>&1 && systemctl list-unit-files postgresql.service >/dev/null 2>&1 \
    && systemctl is-active --quiet postgresql \
    && sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='betazen_sip'" 2>/dev/null | grep -qx 1
}

legacy_pg_import() {
  local dest="$1"
  legacy_pg_present || return 0
  info "Upgrading from PostgreSQL: exporting the v0.2 data (owner, MFA, vault, audit log)"
  # In /run (tmpfs, cleared at boot), which the service user can traverse; $STATE is root-only.
  local dir="/run/betazen-sip/legacy-export.$RUN_TS" t
  install -d -m 0700 -o betazen-api -g betazen-api "$dir"
  for t in server_settings owner_account secrets_metadata secret_values recovery_codes audit_logs; do
    if sudo -u postgres psql -d betazen_sip -tAc "SELECT to_regclass('public.$t') IS NOT NULL" | grep -qx t; then
      # Written by root into the service user's private directory; never printed.
      sudo -u postgres psql -d betazen_sip -v ON_ERROR_STOP=1 -tAc "SELECT coalesce(json_agg(t), '[]'::json) FROM $t t" > "$dir/$t.json"
      chown betazen-api:betazen-api "$dir/$t.json"; chmod 0600 "$dir/$t.json"
    fi
  done
  if cli_admin "$dest" import-legacy-pg "$dir"; then
    shred -u "$dir"/*.json 2>/dev/null || rm -f "$dir"/*.json
    rmdir "$dir"
    LEGACY_IMPORTED_NOW=1
    ok "v0.2 data imported into MongoDB (audit chain verified)"
  else
    shred -u "$dir"/*.json 2>/dev/null || rm -f "$dir"/*.json
    rmdir "$dir" 2>/dev/null || true
    die "import from PostgreSQL failed; nothing was switched (PostgreSQL and the old release keep running)"
  fi
}

# After the new release is healthy: PostgreSQL is no longer used. It is stopped and disabled,
# NOT purged (its data stays in /var/lib/postgresql until the owner removes it).
legacy_pg_retire() {
  [ "${LEGACY_IMPORTED_NOW:-0}" = 1 ] || return 0
  systemctl disable --now postgresql >/dev/null 2>&1 || true
  sed -i '/^DATABASE_URL=/d' "$ETC/api.env"
  echo "$(ts) installer=$INSTALLER_VERSION" > "$LEGACY_MARK"
  journal "LEGACY postgresql imported and stopped (data kept in /var/lib/postgresql)"
  ok "PostgreSQL stopped and disabled (data kept; remove later with: apt purge postgresql*)"
}

# Runs `cli.js self-test` as a transient unit with exactly the [Service] sandbox settings of
# betazen-api (user, env file, RestrictAddressFamilies, ProtectSystem, ...), so a call the sandbox
# refuses fails the install here, not later as an "internal error" in the admin panel.
api_self_test() {
  local props=() line
  while IFS= read -r line; do
    props+=(-p "$line")
  done < <(sed -n '/^\[Service\]/,/^\[/p' "$API_UNIT" | grep -E '^[A-Za-z]+=' | grep -vE '^(Type|ExecStart|Restart|RestartSec|TimeoutStopSec)=')
  systemctl reset-failed betazen-api-selftest >/dev/null 2>&1 || true
  # Read-only checks; 120 s covers slow DNS fallbacks.
  timeout 120 systemd-run --quiet --wait --pipe --collect --unit=betazen-api-selftest "${props[@]}" \
    "$NODE_BIN" dist/cli.js self-test </dev/null 2>&1 | sed 's/^/    self-test: /'
  return "${PIPESTATUS[0]}"
}

# Deploys the release bundle as a new immutable release directory and switches
# $PREFIX/current atomically. Runs on every installer run; unchanged bundles are no-ops.
s110_app_release() {
  local version digest dest
  # The API unit's only writable path (ReadWritePaths). Created here, on every run, because
  # s20 runs once and servers upgraded from 0.5.0 or older do not have it: systemd refuses
  # to start a unit whose ReadWritePaths entry is missing.
  install -d -m 0750 -o betazen-api -g betazen-api "$LOGDIR/api"
  # Phase 10: voice prompts (written by the API, read by Asterisk through the group); also a ReadWritePaths entry.
  install -d -m 2750 -o betazen-api -g "$(getent group asterisk >/dev/null 2>&1 && echo asterisk || echo betazen-api)" "$PROMPTS_DIR"
  # Encrypted recordings (ADR-123): written and read by the API only; Asterisk keeps its own spool directory. Also a ReadWritePaths entry.
  install -d -m 0700 -o betazen-api -g betazen-api "$REC_ENC_DIR"
  version="$(sed -n 's/^version //p' "$BUNDLE_DIR/MANIFEST")"
  digest="$(sha256sum "$BUNDLE_DIR/MANIFEST" | cut -c1-12)"
  dest="$PREFIX/releases/$version-$digest"
  if [ -f "$dest/.deployed" ]; then
    info "Release $version ($digest) already deployed"
  else
    info "Deploying release $version ($digest)"
    rm -rf "$dest.tmp"; install -d -m 0755 "$dest.tmp"
    cp -a "$BUNDLE_DIR/." "$dest.tmp/"
    # Production dependencies only, exactly as locked; no package install scripts.
    ( cd "$dest.tmp" && PATH="$NODE_HOME/bin:$PATH" npm_config_cache="$STATE/npm-cache" npm_config_update_notifier=false \
        "$NODE_HOME/bin/npm" ci --omit=dev --ignore-scripts --no-audit --no-fund --workspace @betazen/api --include-workspace-root=false --loglevel=error )
    [ -d "$dest.tmp/node_modules/@node-rs/argon2-linux-x64-gnu" ] || die "native Argon2 binding missing from the installed dependencies"
    chown -R root:root "$dest.tmp"; chmod -R u=rwX,go=rX "$dest.tmp"
    touch "$dest.tmp/.deployed"
    rm -rf "$dest"; mv "$dest.tmp" "$dest"
  fi

  # CLI wrapper (root only). Drops to the service user; passes the env FILE, never its values.
  # Maintenance commands get the schema-owner connection through an inherited descriptor
  # (root opens the root-only file; the URI never appears in argv or the environment).
  write_managed /usr/local/sbin/betazen-sip root:root 0750 <<EOF
#!/bin/sh
# Managed by BetaZen SIP Controller
# Local owner console: betazen-sip help
set -eu
[ "\$(id -u)" -eq 0 ] || { echo "betazen-sip must be run as root" >&2; exit 77; }
cd $PREFIX/current/apps/api
case "\${1:-}" in
  migrate|db-check|db-provision-user|import-legacy-pg)
    exec 3<$MONGO_ADMIN_ENV
    exec setpriv --reuid=betazen-api --regid=betazen-api --init-groups --no-new-privs \\
      env -i PATH=/usr/bin:/bin NODE_ENV=production BETAZEN_ENV_FILE=$ETC/api.env BETAZEN_SECRETS_FD=3 \\
      $NODE_BIN dist/cli.js "\$@" ;;
esac
exec setpriv --reuid=betazen-api --regid=betazen-api --init-groups --no-new-privs \\
  env -i PATH=/usr/bin:/bin NODE_ENV=production BETAZEN_ENV_FILE=$ETC/api.env \\
  $NODE_BIN dist/cli.js "\$@"
EOF

  # Database checks and migrations run from the NEW release before traffic is switched to it.
  cli_admin "$dest" db-check || die "MongoDB check failed: the database must be reachable, version 7.0+, and a replica set"
  local migrate_out; migrate_out="$(cli_admin "$dest" migrate)" || {
    printf '%s\n' "$migrate_out"
    warn "Migrations are recorded one by one: some may already be applied. If so, the previous release can no longer restart (its schema check refuses newer migrations). Fix the cause and run this installer again (it resumes) before any restart or reboot of the API, or restore the pre-upgrade backup."
    die "database migration failed"
  }
  printf '%s\n' "$migrate_out"
  local migrated=0
  case "$migrate_out" in applied:*) migrated=1 ;; esac
  if [ "$DB_MODE" = local ]; then
    local app_pw
    app_pw="$(sed -n 's#^mongodb://betazen_api:\([^@]*\)@.*#\1#p' <<<"$(env_get "$ETC/api.env" MONGODB_URI)")"
    [ -n "$app_pw" ] || die "service database password missing from $ETC/api.env"
    CLI_SECRET_EXTRA="BETAZEN_DB_APP_PASSWORD=$app_pw" cli_admin "$dest" db-provision-user
  fi
  legacy_pg_import "$dest"

  local previous=""; [ -L "$PREFIX/current" ] && previous="$(readlink -f "$PREFIX/current")"
  ln -sfn "$dest" "$PREFIX/current.new" && mv -Tf "$PREFIX/current.new" "$PREFIX/current"
  journal "RELEASE current=$dest previous=${previous:-none}"

  write_managed "$API_UNIT" root:root 0644 <<EOF
# Managed by BetaZen SIP Controller
[Unit]
Description=BetaZen SIP Controller - owner admin API (loopback only)
After=network-online.target $( [ "$DB_MODE" = local ] && echo "mongod.service ")redis-server.service
Wants=network-online.target$( [ "$DB_MODE" = local ] && echo " mongod.service")

[Service]
Type=simple
User=betazen-api
Group=betazen-api
EnvironmentFile=$ETC/api.env
Environment=NODE_ENV=production
WorkingDirectory=$PREFIX/current/apps/api
ExecStart=$NODE_BIN dist/main.js
Restart=on-failure
RestartSec=3
TimeoutStopSec=15
UMask=0077
NoNewPrivileges=yes
CapabilityBoundingSet=
AmbientCapabilities=
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictSUIDSGID=yes
RestrictRealtime=yes
RestrictNamespaces=yes
LockPersonality=yes
SystemCallArchitectures=native
# AF_NETLINK: read-only interface listing (public IP detection); no capabilities, so no changes.
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK
ReadWritePaths=$LOGDIR/api /run/betazen-sip $PROMPTS_DIR $REC_ENC_DIR

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable betazen-api >/dev/null 2>&1
  systemctl restart betazen-api
  local i
  for i in $(seq 1 30); do
    curl -fs -m 2 http://127.0.0.1:3001/admin/v1/health >/dev/null 2>&1 && break
    sleep 1
  done
  local problem=""
  if ! curl -fs -m 2 http://127.0.0.1:3001/admin/v1/health >/dev/null 2>&1; then
    journalctl -u betazen-api -n 30 --no-pager || true
    problem="betazen-api did not become healthy"
  elif ! api_self_test; then
    problem="betazen-api self-test failed inside its sandbox (output above)"
  fi
  if [ -n "$problem" ]; then
    if [ "$migrated" = 1 ]; then
      # The schema now holds migrations the previous release does not know: it would refuse to start. Keep the new release.
      warn "migrations were applied in this run, so the previous release cannot run on this schema; the new release stays in place"
      warn "fix the problem and run: sudo bash install.sh --repair   (or restore the automatic pre-upgrade backup, which restores data and code together)"
    elif [ -n "$previous" ] && [ "$previous" != "$dest" ]; then
      warn "new release is not working: rolling back to $previous"
      ln -sfn "$previous" "$PREFIX/current.new" && mv -Tf "$PREFIX/current.new" "$PREFIX/current"
      systemctl restart betazen-api || true
    fi
    die "$problem"
  fi
  ok "Controller API $version running on 127.0.0.1:3001 (self-test passed in the service sandbox)"
  legacy_pg_retire

  # Keep the three newest releases (and always the current one).
  local keep=0 r
  for r in $(ls -1dt "$PREFIX"/releases/*/ 2>/dev/null); do
    r="${r%/}"
    keep=$((keep + 1))
    [ "$keep" -le 3 ] || [ "$r" = "$(readlink -f "$PREFIX/current")" ] || rm -rf "$r"
  done
}

# Privileged agent (ADR-12): the only path from the web application to root.
#   betazen-api --(Unix socket, group betazen-api)--> betazen-agent --(sudo, one fixed path)--> bz-helper
# The agent accepts only the operations in apps/api/src/agent/ops.ts; the helper re-validates
# every argument. sudoers allows exactly one command, for exactly one user.
s115_agent() {
  # Socket directory: setgid so the socket the agent creates belongs to group betazen-api.
  cat > /etc/tmpfiles.d/betazen-sip.conf <<'EOF'
d /run/betazen-sip 2750 betazen-agent betazen-api -
EOF
  systemd-tmpfiles --create /etc/tmpfiles.d/betazen-sip.conf

  [ -f "$PREFIX/current/deploy/bz-helper" ] || die "release has no deploy/bz-helper"
  install -d -m 0755 -o root -g root /usr/lib/betazen-sip /usr/lib/betazen-sip/helpers "$ACME_ROOT"
  # A root-owned copy (not a link into a release directory): sudoers pins this exact file.
  install -m 0755 -o root -g root "$PREFIX/current/deploy/bz-helper" "$HELPER.new"
  mv -f "$HELPER.new" "$HELPER"

  local sudoers=/etc/sudoers.d/betazen-agent tmp
  tmp="$(mktemp)"
  cat > "$tmp" <<EOF
# Managed by BetaZen SIP Controller - the privileged agent may run the helper, nothing else.
Defaults:betazen-agent !requiretty, !lecture, env_reset
betazen-agent ALL=(root) NOPASSWD: $HELPER
EOF
  visudo -cqf "$tmp" || { rm -f "$tmp"; die "generated sudoers file failed validation"; }
  install -m 0440 -o root -g root "$tmp" "$sudoers"; rm -f "$tmp"

  # Renewals (certbot.timer) reload nginx so renewed certificates are served.
  install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
  write_managed /etc/letsencrypt/renewal-hooks/deploy/betazen-reload-nginx root:root 0755 <<'EOF'
#!/bin/sh
# Managed by BetaZen SIP Controller
nginx -t -q && systemctl reload nginx
EOF
  systemctl enable --now certbot.timer >/dev/null 2>&1 || warn "certbot.timer could not be enabled (renewals will not run automatically)"

  # No NoNewPrivileges/ProtectSystem/capability limits here: the agent's child (sudo → helper)
  # must become root and write /etc/nginx and /etc/letsencrypt. The agent itself is a small,
  # unprivileged process with no network listener and no database access.
  write_managed "$AGENT_UNIT" root:root 0644 <<EOF
# Managed by BetaZen SIP Controller
[Unit]
Description=BetaZen SIP Controller - privileged agent (restricted operations only)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=betazen-agent
Group=betazen-agent
WorkingDirectory=$PREFIX/current/apps/api
ExecStart=$NODE_BIN dist/agent/main.js
Restart=on-failure
RestartSec=3
TimeoutStopSec=90
UMask=0007
# No ProtectHome: the helper the agent calls manages ~/.ssh/authorized_keys of the server users (Phase 15, SSH key management)
PrivateTmp=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable betazen-agent >/dev/null 2>&1
  systemctl restart betazen-agent
  local i
  for i in $(seq 1 15); do [ -S /run/betazen-sip/agent.sock ] && break; sleep 1; done
  [ -S /run/betazen-sip/agent.sock ] || { journalctl -u betazen-agent -n 20 --no-pager || true; die "betazen-agent did not create its socket"; }
  ok "Privileged agent running (socket $(stat -c '%U:%G %a' /run/betazen-sip/agent.sock))"
}

# Server addresses for the certificate: all global IPs on this host (override: BETAZEN_PUBLIC_IP).
server_ips() {
  if [ -n "${BETAZEN_PUBLIC_IP:-}" ]; then echo "$BETAZEN_PUBLIC_IP"; return; fi
  ip -o addr show scope global | awk '{print $4}' | cut -d/ -f1 | grep -v ':' || true
}

# Keeps the Asterisk entry files in step with the release (include of the generated configuration).
# Restarts Asterisk only when a managed file actually changed: the PJSIP transports are bound at
# start-up (the old loopback-only transport is replaced by the 0.0.0.0:5060 transports).
s116_asterisk_generated() {
  AST_CFG_CHANGED=0
  asterisk_generated_config
  if [ "$AST_CFG_CHANGED" = 1 ] && systemctl is-active --quiet asterisk; then
    info "Asterisk configuration updated: restarting Asterisk"
    systemctl restart asterisk
    local i
    for i in $(seq 1 30); do asterisk -rx "core show version" >/dev/null 2>&1 && break; sleep 1; done
    asterisk -rx "core show version" >/dev/null 2>&1 || die "Asterisk did not restart; see journalctl -u asterisk"
  fi
}

# ---------------------------------------------------------------------- call runtime (Phase 7)
# Runs on every install/upgrade: s70 is a one-time stage, but servers installed earlier need the
# CDR file backend, music on hold, the recording directory and the recording-notice prompt too.
# Everything here is idempotent and never replaces owner-edited files.
CDR_DIR=/var/lib/betazen-cdr
CDR_BEGIN='; --- BEGIN cdr mapping (managed by BetaZen SIP Controller)'
CDR_END='; --- END cdr mapping'
RUNTIME_MODULES="res_stasis_recording res_stasis_snoop res_stasis_playback res_ari_recordings res_ari_bridges res_ari_channels cdr_custom res_musiconhold"

# A module that declined to load is still listed, as "Not Running": only a running module counts.
ast_module_loaded() { asterisk -rx "module show like $1" 2>/dev/null | grep "^$1\.so " | grep -qv "Not Running"; }

s117_call_runtime() {
  local mod changed=0 tmp
  if ! asterisk -rx "core show version" >/dev/null 2>&1; then
    # The release is already installed at this point: try to bring Asterisk up before giving up.
    systemctl start asterisk >/dev/null 2>&1 || true
    local i; for i in 1 2 3 4 5 6 7 8 9 10; do asterisk -rx "core show version" >/dev/null 2>&1 && break; sleep 2; done
    asterisk -rx "core show version" >/dev/null 2>&1 || die "Asterisk is not running; cannot prepare the call runtime. Start it (systemctl start asterisk) and run the installer again: it resumes safely"
  fi

  # 1. Required modules: built, and loaded (loaded on demand when autoload skipped one). cdr_custom
  #    declines to start without its configuration, so it is started in step 3, after cdr_custom.conf exists.
  for mod in $RUNTIME_MODULES; do
    [ -f "/usr/lib/asterisk/modules/$mod.so" ] || die "required Asterisk module $mod.so is missing (rebuild Asterisk with the default menuselect)"
    [ "$mod" = cdr_custom ] && continue
    ast_module_loaded "$mod" || asterisk -rx "module load $mod.so" >/dev/null 2>&1 || true
    ast_module_loaded "$mod" || die "Asterisk module $mod is not loaded; see 'asterisk -rx \"module load $mod.so\"'"
  done

  # 2. CDR directory: written by asterisk, read by the API through the group. setgid keeps the group on new files.
  install -d -m 2750 -o asterisk -g betazen-api "$CDR_DIR"
  chown asterisk:betazen-api "$CDR_DIR"; chmod 2750 "$CDR_DIR"
  local cdrlink=/var/log/asterisk/cdr-custom
  if [ -L "$cdrlink" ]; then
    [ "$(readlink "$cdrlink")" = "$CDR_DIR" ] || warn "$cdrlink is a symlink to $(readlink "$cdrlink"), not $CDR_DIR: leaving it; CDR rows will not reach the API"
  else
    if [ -d "$cdrlink" ]; then
      if [ -n "$(ls -A "$cdrlink" 2>/dev/null)" ]; then
        # Keep any existing CSV history: move it, never overwrite a file that is already there.
        mv -n "$cdrlink"/* "$CDR_DIR"/ 2>/dev/null || true
      fi
      rmdir "$cdrlink" 2>/dev/null || warn "$cdrlink is not empty and was not replaced by a symlink"
    fi
    if [ -e "$cdrlink" ]; then
      [ -d "$cdrlink" ] || warn "$cdrlink exists and is not a directory or a symlink: leaving it; CDR rows will not reach the API until it is moved aside and the installer is run again"
    else
      ln -s "$CDR_DIR" "$cdrlink"; info "CDR files: $cdrlink -> $CDR_DIR"
    fi
  fi
  chown -h asterisk:asterisk "$cdrlink" 2>/dev/null || true
  find "$CDR_DIR" -maxdepth 1 -type f -exec chown asterisk:betazen-api {} + -exec chmod 0640 {} + 2>/dev/null || true

  # 3. cdr.conf (synchronous writes: the tailer must see a row as soon as the call ends) and the cdr_custom mapping
  #    between markers, so an owner's other mappings in the file survive an upgrade.
  write_managed /etc/asterisk/cdr.conf root:asterisk 0640 <<EOT
$MANAGED_MARK
[general]
enable = yes
unanswered = yes
congestion = yes
batch = no
EOT
  local cdrc=/etc/asterisk/cdr_custom.conf block
  block="$(cat <<'EOT'
; --- BEGIN cdr mapping (managed by BetaZen SIP Controller)
[mappings]
betazen.csv => v1,${CSV_QUOTE(${CDR(uniqueid)})},${CSV_QUOTE(${CDR(linkedid)})},${CDR(sequence)},${CDR(start,u)},${CDR(answer,u)},${CDR(end,u)},${CDR(duration,f)},${CDR(billsec,f)},${CSV_QUOTE(${CDR(disposition)})},${CSV_QUOTE(${CDR(src)})},${CSV_QUOTE(${CDR(dst)})},${CSV_QUOTE(${CDR(dcontext)})},${CSV_QUOTE(${CDR(clid)})},${CSV_QUOTE(${CDR(channel)})},${CSV_QUOTE(${CDR(dstchannel)})},${CSV_QUOTE(${CDR(lastapp)})},${CSV_QUOTE(${CDR(lastdata)})},${CSV_QUOTE(${CDR(accountcode)})},${CSV_QUOTE(${CDR(userfield)})}
; --- END cdr mapping
EOT
)"
  tmp="$(mktemp "/etc/asterisk/.betazen.XXXXXX")"
  if [ ! -f "$cdrc" ]; then
    printf '%s\n%s\n' "$MANAGED_MARK" "$block" > "$tmp"
  elif grep -qF "$CDR_BEGIN" "$cdrc" && grep -qF "$CDR_END" "$cdrc" \
       && [ "$(grep -nF "$CDR_BEGIN" "$cdrc" | head -1 | cut -d: -f1)" -lt "$(grep -nF "$CDR_END" "$cdrc" | head -1 | cut -d: -f1)" ]; then
    # Replace only what is between the markers; the rest of the file stays as the owner left it.
    awk -v blk="$block" -v b="$CDR_BEGIN" -v e="$CDR_END" '
      index($0, b) == 1 { print blk; skip = 1; next }
      skip && index($0, e) == 1 { skip = 0; next }
      !skip { print }' "$cdrc" > "$tmp" || { rm -f "$tmp"; die "could not rewrite $cdrc"; }
  elif grep -qF "$CDR_BEGIN" "$cdrc"; then
    warn "$cdrc has the BetaZen markers in the wrong order: not editing it; fix or remove them and run the installer again"
    rm -f "$tmp"; tmp=""
  elif grep -q '^\[mappings\]' "$cdrc"; then
    warn "$cdrc has its own [mappings] section without the BetaZen markers: not editing it; CDR ingestion needs the mapping from the documentation"
    rm -f "$tmp"; tmp=""
  else
    { cat "$cdrc"; printf '\n%s\n' "$block"; } > "$tmp"
  fi
  if [ -n "$tmp" ]; then
    if [ -f "$cdrc" ] && cmp -s "$tmp" "$cdrc"; then rm -f "$tmp"
    else
      [ -f "$cdrc" ] && { install -d -m 0700 "$BACKUP_ROOT/$RUN_TS/etc/asterisk"; cp -a "$cdrc" "$BACKUP_ROOT/$RUN_TS$cdrc"; }
      chown root:asterisk "$tmp"; chmod 0640 "$tmp"; mv -f "$tmp" "$cdrc"; changed=1
    fi
  fi
  # A module that declined at Asterisk start (no configuration then) is started with "module load", not reload.
  if ast_module_loaded cdr_custom; then
    [ "$changed" = 1 ] && { asterisk -rx "module reload cdr_custom.so" >/dev/null 2>&1 || true; }
  else
    asterisk -rx "module load cdr_custom.so" >/dev/null 2>&1 || true
  fi
  asterisk -rx "module reload cdr" >/dev/null 2>&1 || true
  if ast_module_loaded cdr_custom; then ok "CDR file backend (cdr_custom) running"
  else warn "Asterisk module cdr_custom is not running: calls will have no CDR rows; see /var/log/asterisk/messages.log"; fi

  # 4. CDR rotation: monthly, no compression, no copytruncate (cdr_custom reopens the file for every record).
  cat > /etc/logrotate.d/betazen-cdr <<'EOT'
# Managed by BetaZen SIP Controller
/var/lib/betazen-cdr/betazen.csv {
    monthly
    rotate 24
    missingok
    notifempty
    nocompress
    create 0640 asterisk betazen-api
}
EOT
  chmod 0644 /etc/logrotate.d/betazen-cdr

  # 4b. Base files the Asterisk build does not create without its sample set (CFG-01, ADR-92).
  #     Minimal and valid; the runtime drives bridges through ARI, so no queue, voicemail box or
  #     feature map is defined. Versioned with the installer release; drift-tracked as baseline files.
  write_managed /etc/asterisk/confbridge.conf root:asterisk 0640 <<EOT
$MANAGED_MARK
[general]

[default_user]
type=user

[default_bridge]
type=bridge
EOT
  write_managed /etc/asterisk/queues.conf root:asterisk 0640 <<EOT
$MANAGED_MARK
[general]
persistentmembers=no
EOT
  write_managed /etc/asterisk/features.conf root:asterisk 0640 <<EOT
$MANAGED_MARK
[general]
EOT
  write_managed /etc/asterisk/voicemail.conf root:asterisk 0640 <<EOT
$MANAGED_MARK
[general]
format=wav
EOT

  # 5. Music on hold for held legs.
  write_managed /etc/asterisk/musiconhold.conf root:asterisk 0640 <<EOT
$MANAGED_MARK
[default]
mode=files
directory=moh
EOT
  asterisk -rx "moh reload" >/dev/null 2>&1 || true
  if ! find /var/lib/asterisk/moh -maxdepth 1 -type f 2>/dev/null | grep -q .; then
    warn "no music-on-hold files in /var/lib/asterisk/moh: held callers will hear silence until files are added"
  fi

  # 6. Recording directory: Asterisk's own ARI recording directory (singular). The old, unused plural
  #    directory is removed only when empty.
  install -d -m 0750 -o asterisk -g asterisk /var/spool/asterisk/recording
  rmdir /var/spool/asterisk/recordings 2>/dev/null || true

  # 7. Recording notice: played into the bridge when a recording starts, so consent is part of the file.
  local prompt_dir=/var/lib/asterisk/sounds/en/custom prompt
  prompt="$prompt_dir/bz-recording-notice.wav"
  if [ -s "$prompt" ]; then
    :
  else
    local work; work="$(mktemp -d)"
    if ! command -v espeak-ng >/dev/null 2>&1; then
      DEBIAN_FRONTEND=noninteractive apt-get -y -q install --no-install-recommends espeak-ng >>"$LOG" 2>&1 || warn "could not install espeak-ng"
    fi
    if command -v espeak-ng >/dev/null 2>&1 && espeak-ng -v en -w "$work/raw.wav" "This call is being recorded." >/dev/null 2>&1; then
      if command -v ffmpeg >/dev/null 2>&1; then
        ffmpeg -nostdin -loglevel error -y -i "$work/raw.wav" -ar 8000 -ac 1 -c:a pcm_s16le "$work/out.wav" || true
      else
        command -v sox >/dev/null 2>&1 || DEBIAN_FRONTEND=noninteractive apt-get -y -q install --no-install-recommends sox >>"$LOG" 2>&1 || true
        command -v sox >/dev/null 2>&1 && sox "$work/raw.wav" -r 8000 -c 1 -b 16 -e signed-integer "$work/out.wav" || true
      fi
    fi
    if [ -s "$work/out.wav" ]; then
      mkdir -p /var/lib/asterisk/sounds/en   # package-owned parents keep their owner and mode
      install -d -m 0750 -o asterisk -g asterisk "$prompt_dir"
      install -m 0640 -o asterisk -g asterisk "$work/out.wav" "$prompt"
      ok "recording notice prompt created: $prompt"
    else
      warn "recording notice prompt NOT created (needs espeak-ng and ffmpeg or sox): recordings that require the announcement will be refused until $prompt exists"
    fi
    rm -rf "$work"
  fi
  ok "call runtime prerequisites ready (CDR file backend, music on hold, recording directory)"
}

# ---------------------------------------------------------------------- WebRTC media (Phase 9, ADR-29..31)
# Runs on every install/upgrade. Idempotent; never overwrites an owner's choice (TURN_ENABLED) or the TURN secret.
# NAT (a public address that is not on an interface) is not supported: WebRTC stays off with a warning.
rtc_private_ipv4() {
  local a b
  IFS=. read -r a b _ _ <<<"$1"
  [ "$a" = 10 ] || [ "$a" = 127 ] || [ "$a" = 0 ] || { [ "$a" = 172 ] && [ "$b" -ge 16 ] && [ "$b" -le 31 ]; } \
    || { [ "$a" = 192 ] && [ "$b" = 168 ]; } || { [ "$a" = 169 ] && [ "$b" = 254 ]; } || { [ "$a" = 100 ] && [ "$b" -ge 64 ] && [ "$b" -le 127 ]; } || [ "$a" -ge 224 ]
}

# First global IPv4 that is really configured on a physical-looking interface (never wg*, docker*, bridges, veth).
rtc_detect_ipv4() {
  local ip
  if [ -n "${BETAZEN_PUBLIC_IP:-}" ]; then
    ip -o -4 addr show scope global | awk '{split($4, a, "/"); print a[1]}' | grep -qxF "$BETAZEN_PUBLIC_IP" && echo "$BETAZEN_PUBLIC_IP"
    return 0
  fi
  ip -o -4 addr show scope global | awk '$2 !~ /^(lo|wg|docker|br-|virbr|veth)/ {split($4, a, "/"); print a[1]}' | head -1
}

s118_webrtc() {
  local rtenv="$ETC/runtime.env" pub rtp_before http_before
  touch "$rtenv"; chown root:betazen-api "$rtenv"; chmod 0640 "$rtenv"
  pub="$(rtc_detect_ipv4 || true)"
  if [ -z "$pub" ] || rtc_private_ipv4 "$pub"; then
    warn "WebRTC: no public IPv4 address is configured on a network interface of this server${pub:+ (found $pub, a private address)}."
    warn "WebRTC: servers behind 1:1 NAT are not supported in this release: WebRTC and TURN stay disabled. SIP phones and trunks are not affected."
    env_set "$rtenv" TURN_ENABLED 0
    env_set "$rtenv" RTC_NAT_UNSUPPORTED 1
    return 0
  fi
  # A server that was NAT-disabled earlier but now has a public address: undo only the automatic disable (the owner's own TURN_ENABLED=0 stays).
  [ "$(env_get "$rtenv" RTC_NAT_UNSUPPORTED)" = 1 ] && env_set "$rtenv" TURN_ENABLED 1
  env_set "$rtenv" RTC_NAT_UNSUPPORTED 0
  env_set "$rtenv" RTC_PUBLIC_IPV4 "$pub"

  asterisk -rx "core show version" >/dev/null 2>&1 || die "Asterisk is not running; cannot prepare WebRTC. Start it (systemctl start asterisk) and run the installer again: it resumes safely"
  local mod
  for mod in res_http_websocket res_pjsip_transport_websocket res_srtp res_rtp_asterisk; do
    [ -f "/usr/lib/asterisk/modules/$mod.so" ] || die "required Asterisk module $mod.so is missing (rebuild Asterisk with the default menuselect)"
    ast_module_loaded "$mod" || asterisk -rx "module load $mod.so" >/dev/null 2>&1 || true
    ast_module_loaded "$mod" || die "Asterisk module $mod is not loaded; see 'asterisk -rx \"module load $mod.so\"'"
  done

  # ICE only for endpoints that enable it (webrtc = yes); host candidate = the public IPv4, nothing else.
  rtp_before="$(md5sum /etc/asterisk/rtp.conf 2>/dev/null | cut -d' ' -f1 || true)"
  http_before="$(md5sum /etc/asterisk/http.conf 2>/dev/null | cut -d' ' -f1 || true)"
  write_managed /etc/asterisk/rtp.conf root:asterisk 0640 <<EOF
$MANAGED_MARK
[general]
rtpstart = 10000
rtpend = 20000
strictrtp = yes
icesupport = yes
ice_deny = 0.0.0.0/0
ice_deny = ::/0
ice_permit = $pub/32
EOF
  # The RTP range in force (the TURN relay may only reach this range; bz-helper turn-apply reads it, ADR-61).
  env_set "$rtenv" RTP_START 10000
  env_set "$rtenv" RTP_END 20000
  write_managed /etc/asterisk/http.conf root:asterisk 0640 <<EOF
$MANAGED_MARK
[general]
enabled = yes
bindaddr = 127.0.0.1
bindport = 8088
tlsenable = no
servername = BetaZen
sessionlimit = 500
EOF
  if [ "$rtp_before" != "$(md5sum /etc/asterisk/rtp.conf | cut -d' ' -f1)" ]; then asterisk -rx "module reload res_rtp_asterisk.so" >/dev/null 2>&1 || warn "could not reload res_rtp_asterisk"; fi
  if [ "$http_before" != "$(md5sum /etc/asterisk/http.conf | cut -d' ' -f1)" ]; then asterisk -rx "module reload http" >/dev/null 2>&1 || warn "could not reload the Asterisk HTTP server"; fi

  # TURN shared secret: generated once (64 hex), kept root:betazen-api 0640 like the ARI password (ADR-31).
  if [ -z "$(env_get "$rtenv" TURN_SECRET)" ] || [ "$ROTATE_TURN_SECRET" = 1 ]; then
    env_set "$rtenv" TURN_SECRET "$(openssl rand -hex 32)"
    [ "$ROTATE_TURN_SECRET" = 1 ] && warn "TURN secret rotated: TURN credentials issued before now stop working at their next refresh"
  fi
  env_set "$rtenv" TURN_PORT 3478
  env_set "$rtenv" TURN_TLS_PORT 5349
  [ -n "$(env_get "$rtenv" TURN_RELAY_MIN)" ] || env_set "$rtenv" TURN_RELAY_MIN 49152
  [ -n "$(env_get "$rtenv" TURN_RELAY_MAX)" ] || env_set "$rtenv" TURN_RELAY_MAX 49999
  env_set "$rtenv" RTC_WS_PATH /rtc/ws
  [ -n "$(env_get "$rtenv" TURN_ENABLED)" ] || env_set "$rtenv" TURN_ENABLED 1

  # coturn: installed without being started (the package would otherwise start it with its open default configuration).
  local policy=/usr/sbin/policy-rc.d made=0
  if ! command -v turnserver >/dev/null 2>&1 || ! command -v nft >/dev/null 2>&1; then
    if [ ! -e "$policy" ]; then printf '#!/bin/sh\nexit 101\n' > "$policy"; chmod 0755 "$policy"; made=1; fi
    if ! DEBIAN_FRONTEND=noninteractive apt-get -y -q install --no-install-recommends coturn nftables >>"$LOG" 2>&1; then
      [ "$made" = 1 ] && rm -f "$policy"
      die "could not install coturn and nftables (see $LOG)"
    fi
    [ "$made" = 1 ] && rm -f "$policy"
    systemctl stop coturn >/dev/null 2>&1 || true
  fi

  local want=disabled
  [ "$(env_get "$rtenv" TURN_ENABLED)" = 1 ] && want=enabled
  if "$HELPER" turn-apply "$want" "$(env_get "$rtenv" TURN_RELAY_MIN)" "$(env_get "$rtenv" TURN_RELAY_MAX)"; then
    ok "WebRTC: coturn $want (STUN/TURN on $pub:3478), WSS signalling at /rtc/ws"
  else
    TURN_APPLY_FAILED=1
    warn "WebRTC: coturn could not be applied (see above); WebRTC calling is unavailable until it is fixed. Re-run the installer or use WebRTC & Devices in the panel."
  fi
}

# Certificate for TURN over TLS (turn.<domain>): only when that hostname is enabled, resolves to this server and is
# covered by the certificate s140 issued. Never fails the run.
s145_turn_tls() {
  local rtenv="$ETC/runtime.env" live=/etc/letsencrypt/live/betazen-domains tdir=/etc/coturn/tls hook=/etc/letsencrypt/renewal-hooks/deploy/betazen-coturn
  [ "$(env_get "$rtenv" TURN_ENABLED)" = 1 ] || return 0
  if [ -z "$TURN_HOST_READY" ] || [ ! -s "$live/fullchain.pem" ] || ! openssl x509 -in "$live/fullchain.pem" -noout -checkhost "$TURN_HOST_READY" 2>/dev/null | grep -q 'does match'; then
    env_set "$rtenv" TURN_TLS_HOST ""
    info "TURN over TLS needs turn.<domain> to point at this server (enable the 'turn' hostname in Domains & SSL); using plain TURN on 3478 for now"
    return 0
  fi
  id turnserver >/dev/null 2>&1 || { warn "user turnserver missing: TURN over TLS skipped"; return 0; }
  install -d -m 0750 -o root -g turnserver "$tdir"
  local f changed=0
  for f in fullchain privkey; do
    if ! cmp -s "$live/$f.pem" "$tdir/$f.pem"; then
      install -m 0640 -o root -g turnserver "$live/$f.pem" "$tdir/$f.pem"; changed=1
    fi
  done
  install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
  write_managed "$hook" root:root 0755 <<'EOF'
#!/bin/bash
# Managed by BetaZen SIP Controller
# certbot deploy hook: hand the renewed betazen-domains certificate to coturn (TURN over TLS).
set -e
live=/etc/letsencrypt/live/betazen-domains
[ "${RENEWED_LINEAGE:-$live}" = "$live" ] || exit 0
install -d -m 0750 -o root -g turnserver /etc/coturn/tls
install -m 0640 -o root -g turnserver "$live/fullchain.pem" /etc/coturn/tls/fullchain.pem
install -m 0640 -o root -g turnserver "$live/privkey.pem" /etc/coturn/tls/privkey.pem
systemctl try-restart coturn || true
EOF
  if [ "$(env_get "$rtenv" TURN_TLS_HOST)" != "$TURN_HOST_READY" ]; then env_set "$rtenv" TURN_TLS_HOST "$TURN_HOST_READY"; changed=1; fi
  if [ "$changed" = 1 ] || ! ss -H -tln 2>/dev/null | grep -q ':5349 '; then
    if "$HELPER" turn-apply enabled "$(env_get "$rtenv" TURN_RELAY_MIN)" "$(env_get "$rtenv" TURN_RELAY_MAX)"; then
      ok "TURN over TLS active on $TURN_HOST_READY:5349"
    else
      warn "TURN over TLS could not be applied (see above); plain TURN on 3478 keeps working"
    fi
  fi
}

# WhatsApp (Meta) TLS (Phase 11). The certificate for the sip-meta host is requested from the panel (WhatsApp calling, TLS), never by the
# installer. Here an existing certificate is only re-installed for Asterisk and its host recorded again (idempotent; certbot keeps a valid one).
s147_meta_tls() {
  local live=/etc/letsencrypt/live/betazen-meta email
  [ -s "$live/fullchain.pem" ] || { [ -z "$META_HOST_READY" ] || info "WhatsApp calling: the sip-meta host is ready; issue its TLS certificate from the panel (WhatsApp calling, TLS)"; return 0; }
  [ -n "$META_HOST_READY" ] || { info "WhatsApp calling: a certificate exists, but the sip-meta host is not enabled or does not point at this server; it is left as it is"; return 0; }
  if ! openssl x509 -in "$live/fullchain.pem" -noout -checkhost "$META_HOST_READY" 2>/dev/null | grep -q 'does match'; then
    info "WhatsApp calling: the installed certificate does not cover $META_HOST_READY; issue it again from the panel"
    return 0
  fi
  email="$ACME_EMAIL_FLAG"; [ -n "$email" ] || email="$(env_get "$DOMAIN_ENV" BETAZEN_ACME_EMAIL)"
  if "$HELPER" meta-tls production "${email:--}" "$META_HOST_READY"; then ok "WhatsApp TLS certificate installed for Asterisk ($META_HOST_READY:5061)"
  else warn "WhatsApp TLS certificate could not be installed for Asterisk (see above); the panel can retry"; fi
}

# ---------------------------------------------------------------------- voice media (Phase 10)
# IVR and AI prompts: the API writes content-addressed .sln16 files to $PROMPTS_DIR and Asterisk plays them as
# sound:bz-prompts/<xx>/<sha256> through a symlink in its sounds directory. AI audio uses External Media over
# loopback RTP (chan_rtp). Idempotent; never touches existing prompt files.
s118_voice_media() {
  local mod sounds=/var/lib/asterisk/sounds link
  install -d -m 2750 -o betazen-api -g asterisk "$PROMPTS_DIR"
  chown betazen-api:asterisk "$PROMPTS_DIR"; chmod 2750 "$PROMPTS_DIR"
  link="$sounds/bz-prompts"
  if [ -L "$link" ]; then
    [ "$(readlink "$link")" = "$PROMPTS_DIR" ] || warn "$link is a symlink to $(readlink "$link"), not $PROMPTS_DIR: leaving it; IVR prompts will not play"
  elif [ -e "$link" ]; then
    warn "$link exists and is not a symlink: leaving it; IVR prompts will not play until it is moved aside and the installer is run again"
  else
    install -d -m 0755 "$sounds"
    ln -s "$PROMPTS_DIR" "$link"; info "voice prompts: $link -> $PROMPTS_DIR"
  fi
  # Optional features: a missing or unloadable module only blocks IVR prompts and AI calling, never the install.
  #   format_sln plays the 16 kHz signed-linear prompt files; chan_rtp carries the AI media over loopback;
  #   res_ari_playbacks controls playbacks; codec_resample converts between the call codec and slin16.
  for mod in chan_rtp res_ari_playbacks format_sln codec_resample; do
    if [ ! -f "/usr/lib/asterisk/modules/$mod.so" ]; then warn "IVR/AI media BLOCKED: Asterisk module $mod.so is missing (rebuild Asterisk with the default menuselect)"; continue; fi
    ast_module_loaded "$mod" || asterisk -rx "module load $mod.so" >/dev/null 2>&1 || true
    ast_module_loaded "$mod" || warn "IVR/AI media BLOCKED: Asterisk module $mod is not loaded; check the Asterisk log"
  done
  # The asterisk user must be able to enter the directory the API writes to.
  if command -v runuser >/dev/null 2>&1; then
    if runuser -u asterisk -- test -x "$PROMPTS_DIR" 2>/dev/null; then info "voice prompts: readable by asterisk"; else warn "IVR/AI media BLOCKED: user asterisk cannot enter $PROMPTS_DIR (it must belong to the asterisk group)"; fi
  fi
}

# Phase 13 (ADR-62, ADR-59): SIP fraud guard prerequisites. Runs on every install and upgrade; never overwrites an existing jail.
s152_sip_guard() {
  # The ws-auth subrequest needs ngx_http_auth_request_module (part of Ubuntu's nginx packages).
  if ! nginx -V 2>&1 | grep -q http_auth_request_module; then
    die "nginx has no http_auth_request_module: the WebRTC ticket check cannot work. Install the distribution nginx package (nginx-full or nginx-core) and run the installer again"
  fi
  # fail2ban reads the Asterisk security log (logger.conf routes the security channel to it).
  install -d -m 0750 -o asterisk -g asterisk /var/log/asterisk
  [ -f /var/log/asterisk/security.log ] || install -m 0640 -o asterisk -g asterisk /dev/null /var/log/asterisk/security.log
  install -d -m 0755 -o root -g root /etc/fail2ban/jail.d
  if [ ! -f /etc/fail2ban/jail.d/betazen-sip.local ]; then
    # Defaults only; the owner changes them in the panel (SIP security > Bans), which writes this file through bz-helper.
    # On a server that already runs, the jail is written disabled: the owner's offices and carriers are not known here,
    # so enabling it silently could ban them. The owner enables it in the panel after checking the ignore list.
    local jail_enabled=true
    [ "$PREVIOUSLY_INSTALLED" != yes ] || jail_enabled=false
    cat > /etc/fail2ban/jail.d/betazen-sip.local <<EOF
# Managed by BetaZen SIP Controller (bz-helper sipguard-apply)
[betazen-asterisk]
enabled   = $jail_enabled
filter    = asterisk
logpath   = /var/log/asterisk/security.log
backend   = auto
port      = 5060,5061
protocol  = udp,tcp
banaction = nftables[type=multiport]
maxretry  = 5
findtime  = 10m
bantime   = 60m
ignoreip  = 127.0.0.1/8 ::1
EOF
    chmod 0644 /etc/fail2ban/jail.d/betazen-sip.local
    [ "$jail_enabled" = true ] || warn "SIP guard: this is an existing server, so the fail2ban jail betazen-asterisk is written but DISABLED; enable it in the panel (SIP security > Bans) after checking the ignore list"
    info "SIP guard: fail2ban jail betazen-asterisk written (5 failures in 10 min = 60 min ban on SIP ports; trunk addresses are added when you apply the SIP configuration)"
  fi
  if fail2ban-client -t >/dev/null 2>&1; then
    fail2ban-client reload >/dev/null 2>&1 || warn "SIP guard: fail2ban could not be reloaded"
  else
    warn "SIP guard: the fail2ban configuration test failed; the jail is not active (run: fail2ban-client -t)"
  fi
  # The WebSocket ticket check listens on loopback only (the API starts it; it may not be up during a first install).
  local bind; bind="$(ss -H -tlnp 2>/dev/null | awk '$4 ~ /:3002$/ {print $4}' | sort -u | tr '\n' ' ')"
  case "$bind" in
    "") info "SIP guard: the WebSocket ticket listener (127.0.0.1:3002) is not up yet; it starts with betazen-api" ;;
    "127.0.0.1:3002 ") ok "SIP guard: ws-auth listener on 127.0.0.1:3002 only" ;;
    *) warn "SIP guard: port 3002 is bound to $bind instead of 127.0.0.1 only" ;;
  esac
  ok "SIP guard ready"
}

s120_tls_selfsigned() {
  install -d -m 0755 -o root -g root "$TLS_DIR"
  local ips san primary
  ips="$(server_ips)"
  primary="$(head -1 <<<"$ips")"
  [ -n "$primary" ] || die "could not determine the server IP for the certificate (set BETAZEN_PUBLIC_IP)"
  san="$(sed 's/^/IP:/' <<<"$ips" | paste -sd, -)"
  # A certificate from a real CA (domain wizard) is never replaced.
  if [ -f "$TLS_DIR/server.crt" ] && ! openssl x509 -in "$TLS_DIR/server.crt" -noout -text 2>/dev/null | grep -q 'BetaZen SIP Controller (self-signed)'; then
    info "TLS certificate is not self-signed by the installer: kept unchanged"; return 0
  fi
  if [ -f "$TLS_DIR/server.crt" ] && openssl x509 -in "$TLS_DIR/server.crt" -noout -checkend 2592000 >/dev/null 2>&1 \
     && [ "$(openssl x509 -in "$TLS_DIR/server.crt" -noout -ext subjectAltName 2>/dev/null | tail -n +2 | tr -d ' ' | sed 's/IPAddress:/IP:/g')" = "$san" ]; then
    info "Self-signed certificate for $san still valid"
  else
    ( umask 077
      openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 397 \
        -subj "/O=BetaZen SIP Controller (self-signed)/CN=$primary" \
        -addext "subjectAltName=$san" -addext "keyUsage=critical,digitalSignature" -addext "extendedKeyUsage=serverAuth" \
        -keyout "$TLS_DIR/server.key.new" -out "$TLS_DIR/server.crt.new" 2>/dev/null )
    chmod 0600 "$TLS_DIR/server.key.new"; chmod 0644 "$TLS_DIR/server.crt.new"
    mv -f "$TLS_DIR/server.key.new" "$TLS_DIR/server.key"; mv -f "$TLS_DIR/server.crt.new" "$TLS_DIR/server.crt"
    info "Generated a self-signed certificate for $san (valid 397 days)"
  fi
  env_set "$ETC/api.env" BETAZEN_TLS_CERT_FILE "$TLS_DIR/server.crt"
  printf '  %-22s %s\n' "Certificate SHA-256" "$(openssl x509 -in "$TLS_DIR/server.crt" -noout -fingerprint -sha256 | cut -d= -f2)"
}

s130_admin_site() {
  # Snapshot so a failing `nginx -t` restores the previous working files instead of leaving
  # a broken config behind (nginx keeps serving the old one until a restart/reboot).
  local nginx_files="/etc/nginx/sites-available/betazen-default /etc/nginx/snippets/betazen-headers.conf /etc/nginx/conf.d/betazen-ratelimit.conf /etc/nginx/snippets/betazen-server-common.conf /etc/nginx/snippets/betazen-admin-app.conf /etc/nginx/snippets/betazen-public-api.conf /etc/nginx/snippets/betazen-rtc-ws.conf"
  local snap; snap="$(mktemp -d)"
  local f; for f in $nginx_files; do [ -f "$f" ] && cp -a --parents "$f" "$snap/"; done
  # Same CSP as e2e/local-server.cjs (tested there in a real browser).
  write_managed /etc/nginx/snippets/betazen-headers.conf root:root 0644 <<'EOF'
# Managed by BetaZen SIP Controller
add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self' wss://$host; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" always;
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "DENY" always;
add_header Referrer-Policy "no-referrer" always;
add_header Cross-Origin-Opener-Policy "same-origin" always;
add_header Permissions-Policy "camera=(), microphone=(self), geolocation=(), payment=()" always;
# nginx does not inherit server-level add_header into a location that has its own, so HSTS
# is switched on here, through a snippet that bz-helper web-apply writes (empty = off).
include snippets/betazen-hsts.conf;
EOF
  [ -f /etc/nginx/snippets/betazen-hsts.conf ] || printf '# Managed by BetaZen SIP Controller (bz-helper web-apply)\n' > /etc/nginx/snippets/betazen-hsts.conf
  write_managed /etc/nginx/conf.d/betazen-ratelimit.conf root:root 0644 <<'EOF'
# Managed by BetaZen SIP Controller
limit_req_zone $binary_remote_addr zone=betazen_auth:10m rate=20r/m;
limit_req_zone $binary_remote_addr zone=betazen_api:10m rate=10r/s;
limit_req_status 429;
limit_conn_zone $binary_remote_addr zone=betazen_ws:10m;
limit_conn_zone $server_addr zone=betazen_ws_total:1m;
limit_req_zone $binary_remote_addr zone=betazen_rtcws:10m rate=60r/m;
# Access log without the query string (WebSocket tickets travel in it).
log_format betazen_noargs '$remote_addr - $remote_user [$time_local] "$request_method $uri $server_protocol" $status $body_bytes_sent "$http_referer" "$http_user_agent"';
EOF
  # Shared by the IP default site and the hostname sites written by bz-helper (web-apply).
  write_managed /etc/nginx/snippets/betazen-server-common.conf root:root 0644 <<'EOF'
# Managed by BetaZen SIP Controller
ssl_protocols TLSv1.2 TLSv1.3;
ssl_prefer_server_ciphers off;
ssl_session_cache shared:betazen_tls:10m;
ssl_session_timeout 1d;
ssl_session_tickets off;
ssl_ciphers ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305;
ssl_ecdh_curve X25519:prime256v1:secp384r1;
server_tokens off;
client_max_body_size 64k;
client_body_timeout 15s;
client_header_timeout 15s;
EOF
  # The application API (/v1, 127.0.0.1:3000).
  write_managed /etc/nginx/snippets/betazen-public-api.conf root:root 0644 <<'EOF'
# Managed by BetaZen SIP Controller
# WebSocket event stream (GET /v1/events): needs the Upgrade headers and no buffering.
location = /v1/events {
    limit_req zone=betazen_api burst=10 nodelay;
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Request-Id $request_id;
    proxy_read_timeout 75s;
    proxy_send_timeout 75s;
    proxy_buffering off;
}
location /v1/ {
    # Recording access URLs carry a bearer token in the query string (?t=): never log the query (like /rtc/ws).
    access_log /var/log/nginx/access.log betazen_noargs;
    limit_req zone=betazen_api burst=40 nodelay;
    include snippets/betazen-headers.conf;
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Request-Id $request_id;
    proxy_set_header Connection "";
    proxy_read_timeout 30s;
}
# Phase 10: IVR flows and AI agents carry larger JSON documents.
location ~ ^/v1/(ivr|ai)/ {
    client_max_body_size 256k;
    limit_req zone=betazen_api burst=40 nodelay;
    include snippets/betazen-headers.conf;
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Request-Id $request_id;
    proxy_set_header Connection "";
    proxy_read_timeout 60s;
}
location = /v1/auth/token {
    limit_req zone=betazen_auth burst=10 nodelay;
    include snippets/betazen-headers.conf;
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Request-Id $request_id;
    proxy_set_header Connection "";
    proxy_read_timeout 30s;
}
# Bizenly integration documentation portal (0.9.0). The application sends its own Content-Security-Policy with a
# per-response nonce, so betazen-headers.conf (a second, stricter CSP) is deliberately NOT included here; only HSTS is.
# Optional HTTP Basic protection is enforced by the application (owner setting docs_access).
location ^~ /docs/bizenly {
    limit_req zone=betazen_api burst=20 nodelay;
    include snippets/betazen-hsts.conf;
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Request-Id $request_id;
    proxy_set_header Connection "";
    proxy_read_timeout 30s;
}
EOF
  # SIP over secure WebSocket for WebRTC clients -> Asterisk (loopback). Only this exact path; /ari is never proxied.
  write_managed /etc/nginx/snippets/betazen-rtc-ws.conf root:root 0644 <<'EOF'
# Managed by BetaZen SIP Controller
# SIP over secure WebSocket for WebRTC clients -> Asterisk (loopback). Only this exact path; /ari is never proxied.
# A single-use ticket (?bzt=...) from the API is checked before the upgrade (ADR-59). nginx connects to Asterisk
# from 127.0.0.2 so desk-phone endpoints can refuse this path with an ACL (ADR-60).
location = /rtc/ws {
    limit_req zone=betazen_rtcws burst=30 nodelay;
    limit_conn betazen_ws 20;
    limit_conn betazen_ws_total 200;   # global cap well below Asterisk sessionlimit so ARI always has HTTP sessions left
    access_log /var/log/nginx/access.log betazen_noargs;
    # error_log lines carry the full request line (with ?bzt=): keep refusals and upstream errors of this path out of it.
    limit_req_log_level notice;
    error_log /dev/null crit;
    auth_request /_bz/ws-auth;
    set $args "";
    proxy_bind 127.0.0.2;
    proxy_pass http://127.0.0.1:8088/ws;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_buffering off;
}
location = /_bz/ws-auth {
    internal;
    access_log off;
    proxy_pass http://127.0.0.1:3002/ws-auth;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
    proxy_set_header X-Original-URI $request_uri;
    proxy_set_header X-BZ-Client-IP $remote_addr;
    proxy_set_header X-BZ-Host $host;
    proxy_connect_timeout 2s;
    proxy_read_timeout 3s;
}
EOF
  # Replaces the v0.1 catch-all: the admin panel is the default site on the server IP (ADR-13).
  # Port 80 serves only ACME HTTP-01 challenges (Let's Encrypt) and redirects everything else.
  write_managed /etc/nginx/sites-available/betazen-default root:root 0644 <<EOF
# Managed by BetaZen SIP Controller
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;
    location ^~ /.well-known/acme-challenge/ {
        root $ACME_ROOT;
        default_type text/plain;
        try_files \$uri =404;
    }
    location / { return 301 https://\$host\$request_uri; }
}

server {
    # 'listen ... http2' form: Ubuntu 24.04 ships nginx 1.24 (the 'http2 on' directive needs 1.25.1).
    listen 443 ssl http2 default_server;
    listen [::]:443 ssl http2 default_server;
    server_name _;

    ssl_certificate     $TLS_DIR/server.crt;
    ssl_certificate_key $TLS_DIR/server.key;
    include snippets/betazen-server-common.conf;
    include snippets/betazen-public-api.conf;
    include snippets/betazen-rtc-ws.conf;
    include snippets/betazen-admin-app.conf;
}
EOF
  # The admin panel and its API (also served on the admin hostname once a domain is active).
  # Phase 5 (ADR-74): the owner's admin access allow-list. Created once, never overwritten (bz-helper net-stage manages it).
  [ -f /etc/nginx/snippets/betazen-admin-access.conf ] || printf '# Managed by BetaZen SIP Controller (bz-helper net-stage admin_access); no rules = open\n' > /etc/nginx/snippets/betazen-admin-access.conf
  write_managed /etc/nginx/snippets/betazen-admin-app.conf root:root 0644 <<EOF
# Managed by BetaZen SIP Controller
root $PREFIX/current/web;

location /admin/v1/ {
    include snippets/betazen-admin-access.conf;
    limit_req zone=betazen_api burst=40 nodelay;
    include snippets/betazen-headers.conf;
    proxy_pass http://127.0.0.1:3001;
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-For \$remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Request-Id \$request_id;
    proxy_set_header Connection "";
    proxy_read_timeout 30s;
}
location ~ ^/admin/v1/(auth/(login|possession|second-factor|resend|step-up/start)|enrollment/) {
    include snippets/betazen-admin-access.conf;
    limit_req zone=betazen_auth burst=10 nodelay;
    include snippets/betazen-headers.conf;
    proxy_pass http://127.0.0.1:3001;
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-For \$remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Request-Id \$request_id;
    proxy_set_header Connection "";
    proxy_read_timeout 30s;
}
# Phase 10: flow graphs and agent configurations; prompt audio uploads (WAV, up to 6 MB).
location ~ ^/admin/v1/(ivr|ai)/ {
    include snippets/betazen-admin-access.conf;
    client_max_body_size 256k;
    limit_req zone=betazen_api burst=40 nodelay;
    include snippets/betazen-headers.conf;
    proxy_pass http://127.0.0.1:3001;
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-For \$remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Request-Id \$request_id;
    proxy_set_header Connection "";
    proxy_read_timeout 60s;
}
# Quoted: nginx reads an unquoted "{" in a regex as the start of the block.
location ~ "^/admin/v1/voice-prompts/[0-9a-f-]{36}/audio\$" {
    include snippets/betazen-admin-access.conf;
    client_max_body_size 8m;
    client_body_timeout 60s;
    limit_req zone=betazen_api burst=20 nodelay;
    include snippets/betazen-headers.conf;
    proxy_pass http://127.0.0.1:3001;
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-For \$remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Request-Id \$request_id;
    proxy_set_header Connection "";
    proxy_read_timeout 60s;
}
# Phase 5: network plans, hardware inventory, RouterOS generation and downloads (JSON up to 256 KB).
location ~ ^/admin/v1/(hardware/|mikrotik/|artifacts/|sip/dids/import) {
    include snippets/betazen-admin-access.conf;
    client_max_body_size 512k;
    limit_req zone=betazen_api burst=40 nodelay;
    include snippets/betazen-headers.conf;
    proxy_pass http://127.0.0.1:3001;
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-For \$remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Request-Id \$request_id;
    proxy_set_header Connection "";
    proxy_read_timeout 60s;
}
location /assets/ {
    include snippets/betazen-admin-access.conf;
    include snippets/betazen-headers.conf;
    add_header Cache-Control "public, max-age=31536000, immutable" always;
    try_files \$uri =404;
}
location / {
    include snippets/betazen-admin-access.conf;
    include snippets/betazen-headers.conf;
    add_header Cache-Control "no-store" always;
    try_files \$uri /index.html;
}
EOF
  install -d -m 0755 -o root -g root "$ACME_ROOT"
  ln -sfn /etc/nginx/sites-available/betazen-default /etc/nginx/sites-enabled/betazen-default
  if ! nginx -t >/dev/null 2>&1; then
    nginx -t || true
    for f in $nginx_files; do
      if [ -f "$snap$f" ]; then cp -a "$snap$f" "$f"; else rm -f "$f"; fi
    done
    # No previous site file: do not leave the enabled link dangling.
    [ -e /etc/nginx/sites-available/betazen-default ] || rm -f /etc/nginx/sites-enabled/betazen-default
    rm -rf "$snap"
    die "nginx configuration test failed: previous nginx files restored"
  fi
  rm -rf "$snap"
  systemctl reload-or-restart nginx
  # Owner-approved (ADR-13): HTTPS admin panel reachable on the server IP, protected by MFA.
  ufw allow 80/tcp comment 'HTTP -> HTTPS redirect' >/dev/null
  ufw allow 443/tcp comment 'HTTPS admin panel (MFA)' >/dev/null
  ok "Admin panel: https://$(server_ips | head -1)/ (self-signed certificate until a domain is configured)"
}

# ---------------------------------------------------------------------- trusted certificate (always)
# Issues a Let's Encrypt certificate for sip-admin (and sip-api) once their DNS points at this server,
# with the same DNS check as the admin panel, and serves the hostnames with it. Never fails the run:
# while DNS is not ready the panel stays on the self-signed certificate, and every later run retries.
s140_domain_tls() {
  local base email out line admin="" api="" turn="" meta="" names live=/etc/letsencrypt/live/betazen-domains
  local site=/etc/nginx/sites-available/betazen-domains h covered code
  base="$DOMAIN_FLAG"; [ -n "$base" ] || base="$(env_get "$DOMAIN_ENV" BETAZEN_DOMAIN)"
  email="$ACME_EMAIL_FLAG"; [ -n "$email" ] || email="$(env_get "$DOMAIN_ENV" BETAZEN_ACME_EMAIL)"
  if [ -n "$DOMAIN_FLAG$ACME_EMAIL_FLAG" ]; then
    touch "$DOMAIN_ENV"; chmod 0640 "$DOMAIN_ENV"
    if [ -n "$DOMAIN_FLAG" ]; then env_set "$DOMAIN_ENV" BETAZEN_DOMAIN "$DOMAIN_FLAG"; fi
    if [ -n "$ACME_EMAIL_FLAG" ]; then env_set "$DOMAIN_ENV" BETAZEN_ACME_EMAIL "$ACME_EMAIL_FLAG"; fi
  fi
  if ! out="$(/usr/local/sbin/betazen-sip domain-auto ${base:+"$base"} 2>&1)"; then
    warn "Domain check could not run: $(tail -1 <<<"$out"). The panel keeps the self-signed certificate."
    return 0
  fi
  base=""
  while IFS= read -r line; do
    set -f; set -- $line; set +f
    case "${1:-}" in
      base) base="${2:-}" ;;
      email) [ -n "$email" ] || email="${2:-}" ;;
      host)
        if [ "${5:-}" = ready ]; then
          case "${2:-}" in sip-admin) admin="${3:-}" ;; sip-api) api="${3:-}" ;; turn) turn="${3:-}" ;; sip-meta) meta="${3:-}" ;; esac
        elif [ "${2:-}" = sip-admin ] || [ "${2:-}" = sip-api ]; then
          warn "${3:-}: DNS ${4:-unknown}, not ready for a certificate yet"
        fi ;;
      note:) info "$line" ;;
    esac
  done <<<"$out"
  TURN_HOST_READY="$turn"
  META_HOST_READY="$meta"
  if [ -z "$base" ]; then
    info "No domain configured: the admin panel uses the self-signed certificate (add --domain=example.com, or use Domains & SSL in the panel)"
    return 0
  fi
  if [ -z "$admin" ]; then
    warn "sip-admin.$base does not point at this server yet. Create an A record for it (and sip-api.$base) with the value $(server_ips | head -1), DNS only (no proxy). The next installer run, or Domains & SSL in the panel, issues the certificate."
    return 0
  fi
  names="$admin${api:+ $api}${turn:+ $turn}"

  # Already served with a valid certificate for exactly these names: renewals are certbot.timer's job.
  covered=1
  for h in $names; do
    [ -s "$live/fullchain.pem" ] && openssl x509 -in "$live/fullchain.pem" -noout -checkhost "$h" 2>/dev/null | grep -q 'does match' \
      && { [ "$h" = "$turn" ] || { [ -L /etc/nginx/sites-enabled/betazen-domains ] && grep -q "server_name $h;" "$site" 2>/dev/null; }; } || covered=0
  done
  grep -q 'betazen-rtc-ws.conf' "$site" 2>/dev/null || covered=0
  if [ "$covered" = 1 ] && openssl x509 -in "$live/fullchain.pem" -noout -checkend 1209600 >/dev/null 2>&1; then
    ok "Trusted certificate active for $names (renewed automatically by certbot.timer)"
    TLS_ACTIVE_HOST="$admin"
    return 0
  fi

  info "Requesting a Let's Encrypt certificate for $names"
  if ! "$HELPER" tls-issue production "${email:--}" $names; then
    warn "Certificate request failed (see the output above). The panel keeps the self-signed certificate; fix the cause and run the installer again, or use Domains & SSL."
    return 0
  fi
  if ! "$HELPER" web-apply production "$admin" "${api:--}"; then
    warn "Certificate issued, but the nginx sites for $names could not be applied (see above); Domains & SSL in the panel can retry."
    return 0
  fi
  code="$(curl -s -o /dev/null -m 10 -w '%{http_code}' --resolve "$admin:443:127.0.0.1" "https://$admin/admin/v1/health" 2>/dev/null || true)"
  if [ "$code" = 200 ]; then
    ok "Admin panel served at https://$admin/ with a trusted Let's Encrypt certificate"
    TLS_ACTIVE_HOST="$admin"
  else
    warn "Certificate installed, but https://$admin/ did not answer as expected (HTTP $code)"
  fi
}

# ---------------------------------------------------------------------- health (always)
# Backups, restore, signed updates (Phase 12, ADR-47..47): tools, directories and units. The helper
# operations (deploy/bz-helper) do the work; this stage only prepares what they need. A failed tool
# install is a warning: the panel then reports tools_missing instead of the whole install failing.
ensure_mongodb_repo() {
  [ -s "$MONGODB_KEYRING" ] && [ -f "/etc/apt/sources.list.d/mongodb-org-$MONGODB_SERIES.list" ] && return 0
  local asc fpr; asc="$(mktemp)"
  curl -fsSL --proto '=https' --retry 3 --retry-delay 3 --retry-connrefused -o "$asc" "$MONGODB_KEY_URL" || { rm -f "$asc"; return 1; }
  fpr="$(gpg --batch --show-keys --with-colons "$asc" 2>/dev/null | awk -F: '/^fpr:/ {print $10; exit}')"
  [ "$fpr" = "$MONGODB_KEY_FPR" ] || { rm -f "$asc"; warn "MongoDB signing key fingerprint mismatch (got ${fpr:-none}): the repository was not added"; return 1; }
  gpg --batch --yes --dearmor -o "$MONGODB_KEYRING" "$asc"; rm -f "$asc"; chmod 0644 "$MONGODB_KEYRING"
  echo "deb [ arch=amd64 signed-by=$MONGODB_KEYRING ] https://repo.mongodb.org/apt/ubuntu noble/mongodb-org/$MONGODB_SERIES multiverse" > "/etc/apt/sources.list.d/mongodb-org-$MONGODB_SERIES.list"
  apt-get update -q -o Dir::Etc::sourcelist="sources.list.d/mongodb-org-$MONGODB_SERIES.list" -o Dir::Etc::sourceparts="-" -o APT::Get::List-Cleanup="0"
}

s150_ops() {
  export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a NEEDRESTART_SUSPEND=1
  if ! command -v age >/dev/null 2>&1; then
    apt-get -y -q install --no-install-recommends age >/dev/null 2>&1 || warn "could not install age: backups will report tools_missing"
  fi
  if command -v age >/dev/null 2>&1; then ok "age $(age --version 2>/dev/null | head -1) (backup encryption)"; fi
  if ! command -v mongodump >/dev/null 2>&1 || ! command -v mongosh >/dev/null 2>&1; then
    if ensure_mongodb_repo; then
      apt-get -y -q install --no-install-recommends mongodb-database-tools mongodb-mongosh >/dev/null 2>&1 || warn "could not install mongodb-database-tools: backups will report tools_missing"
    else
      warn "MongoDB tools repository unavailable: backups will report tools_missing"
    fi
  fi
  if command -v mongodump >/dev/null 2>&1; then ok "mongodump $(mongodump --version 2>/dev/null | head -1)"; fi

  install -d -m 0750 -o root -g betazen-api /var/lib/betazen-backups /var/lib/betazen-ops /var/lib/betazen-ops/status
  install -d -m 0750 -o root -g root /var/lib/betazen-ops/pins /var/lib/betazen-ops/verified /var/lib/betazen-ops/holds
  install -d -m 0700 -o root -g root /etc/betazen-sip/backup "$STATE/updates" "$STATE/updates/inbox"
  cat > /etc/tmpfiles.d/betazen-keys.conf <<'TMPFILES'
d /run/betazen-sip-keys 0700 root root -
TMPFILES
  systemd-tmpfiles --create /etc/tmpfiles.d/betazen-keys.conf
  [ -f /etc/betazen-sip/update.conf ] || ( umask 077; printf 'BASE_URL=\nCHANNEL=stable\n' > /etc/betazen-sip/update.conf )

  write_managed /etc/systemd/system/betazen-backup.service root:root 0644 <<UNIT
# Managed by BetaZen SIP Controller
[Unit]
Description=BetaZen SIP Controller - scheduled encrypted backup
After=mongod.service
[Service]
Type=oneshot
ExecStart=$HELPER backup-create scheduled auto conf
Nice=10
IOSchedulingClass=idle
UNIT
  write_managed /etc/systemd/system/betazen-backup.timer root:root 0644 <<UNIT
# Managed by BetaZen SIP Controller
# The schedule comes from the panel (bz-helper backup-configure writes betazen-backup.timer.d/schedule.conf).
[Unit]
Description=BetaZen SIP Controller - backup schedule
[Timer]
OnCalendar=*-*-* 02:30:00 UTC
RandomizedDelaySec=300
Persistent=true
[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload
  # Disabled until the owner sets a schedule; re-applied from backup.conf when one exists.
  if [ -f /etc/betazen-sip/backup/backup.conf ] && ! grep -q '^schedule=off' /etc/betazen-sip/backup/backup.conf; then
    systemctl enable --now betazen-backup.timer >/dev/null 2>&1 || warn "betazen-backup.timer could not be enabled"
  else
    systemctl disable --now betazen-backup.timer >/dev/null 2>&1 || true
  fi
  "$HELPER" releases-index >/dev/null 2>&1 || warn "releases-index could not run (the Update Center shows no releases until it does)"
  ok "Backups and update tooling prepared (backups: /var/lib/betazen-backups, status: /var/lib/betazen-ops)"
}

# Phase 13: extra systemd sandboxing as drop-ins (never edits the base units). A drop-in that makes its
# service fail to start is removed again and the service restarted: this stage warns, it never aborts.
s155_hardening() {
  info "Applying systemd hardening drop-ins"
  local unit dir f changed restart_units=""
  harden_unit() { # <unit> <dropin-body-file-content from stdin>
    unit="$1"; dir="/etc/systemd/system/$unit.d"; f="$dir/20-betazen-hardening.conf"
    local body; body="$(cat)"
    [ -f "/etc/systemd/system/$unit" ] || [ -f "/lib/systemd/system/$unit" ] || [ -f "/usr/lib/systemd/system/$unit" ] || { info "$unit not installed: skipped"; return 0; }
    if [ -f "$f" ] && [ "$(cat "$f")" = "$body" ]; then info "$unit hardening already applied"; return 0; fi
    install -d -m 0755 "$dir"
    printf '%s\n' "$body" > "$f"; chmod 0644 "$f"
    changed=1
    restart_units="$restart_units $unit"
    systemctl daemon-reload
    return 0
  }
  restart_checked() { # <unit> [only-if-idle-asterisk]
    local u="$1"
    systemctl is-active --quiet "$u" || return 0
    # Only asterisk and coturn drop calls when restarted; mongod is restarted normally (the API reconnects).
    if [ "$u" = asterisk.service ] || [ "$u" = coturn.service ]; then
      if systemctl is-active --quiet asterisk.service; then
        local n; n="$(asterisk -rx 'core show channels count' 2>/dev/null | awk '/active call/ {print $1}' | head -1 || true)"
        # A deferred restart is remembered, so the next installer run restarts (and checks) the unit with its drop-in.
        if [ -z "$n" ]; then warn "could not read the active call count: hardening of $u applies at the next installer run or restart"; touch "$STATE/hardening-pending-$u"; return 0; fi
        if [ "$n" != 0 ]; then warn "asterisk has active calls: hardening of $u applies at the next installer run or restart"; touch "$STATE/hardening-pending-$u"; return 0; fi
      fi
    fi
    if ! systemctl restart "$u" 2>/dev/null || ! systemctl is-active --quiet "$u"; then
      warn "$u failed with the hardening drop-in: removing it"
      rm -f "/etc/systemd/system/$u.d/20-betazen-hardening.conf"
      systemctl daemon-reload; systemctl restart "$u" 2>/dev/null || true
      return 1
    fi
    rm -f "$STATE/hardening-pending-$u"
    if [ "$u" = asterisk.service ]; then
      local w; for w in $(seq 1 30); do asterisk -rx 'core show version' >/dev/null 2>&1 && break; sleep 1; done
    fi
    return 0
  }
  local u
  harden_unit betazen-api.service <<'EOF'
# Managed by BetaZen SIP Controller
[Service]
SystemCallFilter=@system-service
SystemCallErrorNumber=EPERM
KeyringMode=private
RemoveIPC=yes
ProtectProc=invisible
EOF
  harden_unit betazen-agent.service <<'EOF'
# Managed by BetaZen SIP Controller
# The agent performs privileged operations: only directives that cannot break them.
[Service]
LockPersonality=yes
RestrictRealtime=yes
SystemCallArchitectures=native
ProtectClock=yes
ProtectHostname=yes
EOF
  harden_unit asterisk.service <<'EOF'
# Managed by BetaZen SIP Controller
[Service]
LockPersonality=yes
ProtectClock=yes
ProtectHostname=yes
ProtectKernelModules=yes
RestrictSUIDSGID=yes
SystemCallArchitectures=native
EOF
  harden_unit coturn.service <<'EOF'
# Managed by BetaZen SIP Controller
[Service]
LockPersonality=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
SystemCallArchitectures=native
EOF
  if [ "${DB_MODE:-}" = local ]; then
    harden_unit mongod.service <<'EOF'
# Managed by BetaZen SIP Controller
[Service]
NoNewPrivileges=yes
LockPersonality=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
EOF
  fi
  for u in betazen-api.service betazen-agent.service asterisk.service coturn.service mongod.service; do
    case " $restart_units " in *" $u "*) ;; *) [ -f "$STATE/hardening-pending-$u" ] || continue;; esac
    [ -f "/etc/systemd/system/$u.d/20-betazen-hardening.conf" ] || continue
    systemctl is-active --quiet "$u" || continue
    restart_checked "$u" || continue
    if command -v systemd-analyze >/dev/null 2>&1; then
      info "exposure for $u:"
      systemd-analyze security --no-pager "$u" 2>/dev/null | tail -1 || true
    fi
  done

  # Tighten secret file modes when they are looser than intended (never loosen, never create).
  local spec path mode cur
  for spec in "/etc/betazen-sip/master.key:0400" "/etc/betazen-sip/api.env:0640" "/etc/betazen-sip/runtime.env:0640" \
              "/etc/betazen-sip/mongodb-admin.env:0600" "/etc/betazen-sip/mongodb-root.env:0600" \
              "/etc/sudoers.d/betazen-agent:0440" "/etc/betazen-sip/backup:0700"; do
    path="${spec%%:*}"; mode="${spec##*:}"
    [ -e "$path" ] || continue
    cur="$(stat -c %a "$path")"
    if [ "$((8#$cur & ~8#$mode))" -ne 0 ]; then chmod "$mode" "$path"; info "tightened $path to $mode"; fi
  done
  ok "Hardening drop-ins applied"
}

# ---------------------------------------------------------------------- network and VPN directories (always, Phase 5)
# Prepares the state directories used by the network features of the panel (ADR-67..70). It never writes
# /etc/wireguard/wg-bz*.conf (the panel's staged apply owns those), never changes sysctl or IP forwarding,
# and never touches netplan or the default route.
s155_network() {
  export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a NEEDRESTART_SUSPEND=1
  if ! command -v wg >/dev/null 2>&1; then
    apt-get -y -q install --no-install-recommends wireguard-tools >/dev/null 2>&1 || warn "could not install wireguard-tools: the VPN pages report it missing"
  fi
  if ! command -v jq >/dev/null 2>&1; then
    apt-get -y -q install --no-install-recommends jq >/dev/null 2>&1 || warn "could not install jq: network operations of the panel need it"
  fi
  install -d -m 0700 -o root -g root /etc/wireguard /etc/wireguard/bz-keys "$STATE/network"
  install -d -m 0750 -o root -g betazen-api /var/lib/betazen-ops /var/lib/betazen-ops/network /var/lib/betazen-ops/network/changes
  # The timed rollback of a staged change is a transient timer that does not survive a reboot. This oneshot unit
  # finishes it at boot: an expired unconfirmed change is rolled back, an unexpired one gets its timer re-armed.
  write_managed /etc/systemd/system/betazen-net-recover.service root:root 0644 <<EOF
# Managed by BetaZen SIP Controller - edits are replaced; use the admin panel
[Unit]
Description=BetaZen network change recovery after reboot
After=network-online.target ufw.service nginx.service
Wants=network-online.target
ConditionPathExists=$STATE/network/pending

[Service]
Type=oneshot
ExecStart=$HELPER net-recover

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload >/dev/null 2>&1 || true
  systemctl enable betazen-net-recover.service >/dev/null 2>&1 || warn "could not enable betazen-net-recover.service: an unconfirmed network change would not be rolled back after a reboot"
  local u
  # list-unit-files exits 1 when nothing matches (a server without a VPN interface).
  for u in $({ systemctl list-unit-files 'wg-quick@wg-bz*' --no-legend 2>/dev/null || true; } | awk '{print $1}' | head -n 4); do
    if systemctl is-active --quiet "$u"; then ok "$u active"; else warn "$u is enabled but not active (see the VPN page)"; fi
  done
  ok "Network state directories ready (VPN keys: /etc/wireguard/bz-keys, root only; no forwarding or NAT is configured on this server)"
}

health() {
  CURRENT_STAGE=health
  echo
  info "Health check"
  local problems=0 svc
  local services="asterisk redis-server nginx fail2ban betazen-api betazen-agent"
  [ "$DB_MODE" = local ] && services="asterisk mongod redis-server nginx fail2ban betazen-api betazen-agent"
  for svc in $services; do
    if systemctl is-active --quiet "$svc"; then ok "service $svc active"; else fail "service $svc NOT active"; problems=$((problems+1)); fi
  done
  ufw status | grep -q "Status: active" && ok "firewall active" || { fail "firewall inactive"; problems=$((problems+1)); }

  # Private ports must never listen on a public address (SEC-20).
  local port line
  for port in 27017 5432 6379 8088 5038 3001 3000 9464; do
    while read -r line; do
      [ -z "$line" ] && continue
      case "$line" in
        127.*|"[::1]"*|"::1"*) ;;
        *) fail "port $port listens on a non-loopback address: $line"; problems=$((problems+1)) ;;
      esac
    done < <(ss -H -tuln "( sport = :$port )" | awk '{print $5}')
  done
  # 9464 is the loopback-only Prometheus metrics listener of the controller (never proxied by nginx).
  if command -v age >/dev/null 2>&1 && command -v mongodump >/dev/null 2>&1; then ok "backup tools present (age, mongodump)"; else warn "backup tools missing (age or mongodump): backups report tools_missing"; fi
  # 5060 is public on purpose (SIP); it is reachable only through the firewall-sip allow rules.
  ufw status verbose | grep -q "Default: deny (incoming)" && ok "SIP 5060 reachable only through firewall-sip rules" || { fail "ufw default incoming policy is not deny"; problems=$((problems+1)); }
  # 5061 (SIP over TLS) is public only when a WhatsApp connection exists; it is then reachable only through the firewall-meta allow rules.
  if ss -H -tln "( sport = :5061 )" 2>/dev/null | grep -q .; then
    ufw status | grep -q 'betazen-meta' && ok "WhatsApp SIP 5061 reachable only from Meta networks (firewall-meta rules present)" || { fail "port 5061 listens but no firewall-meta rule exists (confirm Meta's IP ranges in the panel and apply SIP)"; problems=$((problems+1)); }
  fi
  [ "$problems" -eq 0 ] && ok "private ports bound to loopback only"
  # Phase 5: WireGuard interfaces created by the panel (informational).
  local wgi
  for wgi in $(ip -o link show 2>/dev/null | awk -F': ' '$2 ~ /^wg-bz/ {print $2}'); do ok "VPN interface $wgi is up"; done

  # Real logins with the generated credentials. Secrets are passed through the
  # environment or stdin, never argv (argv is visible to every local user).
  local redis_url redis_pw ari_url ari_user ari_pw code
  # The service's own connection (least-privilege user), through the controller's driver.
  if /usr/local/sbin/betazen-sip status >/dev/null 2>&1; then
    ok "MongoDB: service user connects, schema current, audit chain intact"
  else fail "MongoDB check failed (run: betazen-sip status)"; problems=$((problems+1)); fi
  if [ "$DB_MODE" = local ]; then
    # Unauthenticated access must be refused.
    if mongo_eval 'try { new Mongo("mongodb://127.0.0.1:27017/?directConnection=true").getDB("betazen_sip").getCollectionNames(); print("OPEN") } catch (e) { print("refused") }' 2>/dev/null | grep -qx refused; then
      ok "MongoDB: authentication required (anonymous access refused)"
    else fail "MongoDB accepts unauthenticated access"; problems=$((problems+1)); fi
  fi

  redis_url="$(env_get "$ETC/api.env" REDIS_URL)"
  redis_pw="$(sed -n 's#^redis://[^:/@]*:\([^@]*\)@.*#\1#p' <<<"$redis_url")"
  if [ "$(REDISCLI_AUTH="$redis_pw" redis-cli -h 127.0.0.1 ping 2>/dev/null)" = PONG ] \
     && [ "$(redis-cli -u "${redis_url%%:*}://default@127.0.0.1:6379/0" ping 2>/dev/null)" != PONG ]; then
    ok "Redis: password accepted, unauthenticated access refused"
  else fail "Redis authentication check failed"; problems=$((problems+1)); fi

  ari_url="$(env_get "$ETC/runtime.env" ARI_URL)"; ari_user="$(env_get "$ETC/runtime.env" ARI_USER)"; ari_pw="$(env_get "$ETC/runtime.env" ARI_PASSWORD)"
  code="$(printf 'user = "%s:%s"\n' "$ari_user" "$ari_pw" | curl -s -o /dev/null -w '%{http_code}' -K - "$ari_url/asterisk/info" || true)"
  if [ "$code" = 200 ] && [ "$(curl -s -o /dev/null -w '%{http_code}' "$ari_url/asterisk/info")" = 401 ]; then
    ok "ARI: credentials accepted, anonymous access refused"
  else fail "ARI authentication check failed (HTTP $code)"; problems=$((problems+1)); fi

  if asterisk -rx "pjsip show transport transport-udp" 2>/dev/null | grep -q "Transport:  *transport-udp"; then ok "Asterisk: SIP transport transport-udp loaded"; else fail "Asterisk: SIP transport transport-udp not loaded"; problems=$((problems+1)); fi
  # Call runtime prerequisites (s117): CDR backend loaded, CDR directory readable by the API, and the
  # runtime's Stasis application registered (a warning only: the runtime can be switched off in the panel).
  if ast_module_loaded cdr_custom; then ok "Asterisk: cdr_custom loaded"; else fail "Asterisk: cdr_custom not loaded"; problems=$((problems+1)); fi
  if runuser -u betazen-api -- test -r "$CDR_DIR" -a -x "$CDR_DIR" 2>/dev/null; then ok "CDR directory readable by the API user"; else fail "CDR directory $CDR_DIR is not readable by betazen-api"; problems=$((problems+1)); fi
  local apps_try
  for apps_try in 1 2 3 4 5; do
    asterisk -rx "ari show apps" 2>/dev/null | grep -qw bz-calls && break
    sleep 2
  done
  if asterisk -rx "ari show apps" 2>/dev/null | grep -qw bz-calls; then ok "ARI: Stasis application bz-calls registered by the call runtime"
  else warn "ARI: Stasis application bz-calls is not registered (call runtime off, not yet deployed, or still connecting)"; fi
  # WebRTC (s118): coturn bound to the public IPv4 only, egress rules loaded, relay ports closed, WSS reachable.
  local rtenv="$ETC/runtime.env" rtc_pub rmin rmax hdrs_ws
  rtc_pub="$(env_get "$rtenv" RTC_PUBLIC_IPV4)"; rmin="$(env_get "$rtenv" TURN_RELAY_MIN)"; rmax="$(env_get "$rtenv" TURN_RELAY_MAX)"
  if [ "$(env_get "$rtenv" TURN_ENABLED)" = 1 ]; then
    # s118 already warned when turn-apply failed (non-fatal there): the coturn checks stay warnings so the run does not fail over it.
    local turn_fail=fail; [ "${TURN_APPLY_FAILED:-0}" = 1 ] && turn_fail=warn
    if systemctl is-active --quiet coturn; then ok "service coturn active"; else "$turn_fail" "service coturn NOT active"; [ "$turn_fail" = fail ] && problems=$((problems+1)); fi
    if ss -H -ulpn 2>/dev/null | grep -F turnserver | grep -qF "$rtc_pub:3478" && ! ss -H -ulpn 2>/dev/null | awk '/"turnserver"/ && $4 ~ /^(0\.0\.0\.0|\*|\[::\]):/ { f = 1 } END { exit !f }'; then
      ok "coturn listens on $rtc_pub:3478 only"
    else "$turn_fail" "coturn is not listening on $rtc_pub:3478 only"; [ "$turn_fail" = fail ] && problems=$((problems+1)); fi
    if nft list table inet betazen_turn >/dev/null 2>&1; then ok "TURN egress rules (nftables) loaded"; else "$turn_fail" "TURN egress rules (nftables table betazen_turn) missing"; [ "$turn_fail" = fail ] && problems=$((problems+1)); fi
    if ufw status | grep -qE "(^|[[:space:]])$rmin[:-]$rmax"; then fail "firewall allows the TURN relay port range $rmin-$rmax"; problems=$((problems+1)); else ok "TURN relay ports $rmin-$rmax are not open to the internet"; fi
  else
    info "WebRTC/TURN disabled (TURN_ENABLED=$(env_get "$rtenv" TURN_ENABLED)); skipping coturn checks"
  fi
  if [ "$(env_get "$rtenv" RTC_NAT_UNSUPPORTED)" = 0 ]; then
    hdrs_ws="$(curl -sk --http1.1 -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H "Sec-WebSocket-Key: $(openssl rand -base64 16)" -H 'Sec-WebSocket-Protocol: sip' -D - -o /dev/null --max-time 5 https://127.0.0.1/rtc/ws 2>/dev/null || true)"
    if head -1 <<<"$hdrs_ws" | grep -q ' 101'; then ok "WSS signalling: /rtc/ws upgrades to a WebSocket (subprotocol sip)"
    else warn "WSS signalling: /rtc/ws did not return HTTP 101 (Asterisk accepts WebSocket upgrades once a WebRTC endpoint is applied; run the checks in WebRTC & Devices)"; fi
  fi
  if asterisk -rx "manager show settings" 2>/dev/null | grep -qE "Manager \(AMI\):\s+No"; then ok "AMI disabled"; else warn "AMI is enabled"; fi

  # Admin panel through Nginx exactly as a browser reaches it.
  local body hdrs
  body="$(curl -sk -m 5 https://127.0.0.1/admin/v1/health 2>/dev/null || true)"
  if [ "$body" = '{"status":"ok"}' ]; then ok "admin API reachable through HTTPS"; else fail "admin API not reachable through HTTPS"; problems=$((problems+1)); fi
  hdrs="$(curl -skI -m 5 https://127.0.0.1/ 2>/dev/null || true)"
  if grep -qi '^content-security-policy:' <<<"$hdrs" && grep -qi '^content-type: text/html' <<<"$hdrs"; then
    ok "admin panel served over HTTPS with security headers"
  else fail "admin panel page or its security headers missing"; problems=$((problems+1)); fi
  if [ "$(curl -s -o /dev/null -m 5 -w '%{http_code} %{redirect_url}' http://127.0.0.1/ 2>/dev/null)" = "301 https://127.0.0.1/" ]; then
    ok "HTTP redirects to HTTPS"
  else fail "HTTP does not redirect to HTTPS"; problems=$((problems+1)); fi
  if [ "$(curl -sk -m 5 https://127.0.0.1/v1/health 2>/dev/null)" = '{"status":"ok"}' ]; then
    ok "application API (/v1) reachable through HTTPS"
  else fail "application API (/v1) not reachable through HTTPS"; problems=$((problems+1)); fi
  # ACME challenge path served on port 80 (needed for Let's Encrypt issuance and renewal).
  local probe="bz-health-$RUN_TS"
  install -d -m 0755 "$ACME_ROOT/.well-known/acme-challenge"
  # World-readable like a certbot challenge file (the installer's umask is 077; Nginx runs as www-data).
  (umask 022; echo "$probe" > "$ACME_ROOT/.well-known/acme-challenge/$probe")
  if [ "$(curl -s -m 5 "http://127.0.0.1/.well-known/acme-challenge/$probe" 2>/dev/null)" = "$probe" ]; then
    ok "ACME HTTP-01 challenge path served on port 80"
  else fail "ACME challenge path not served on port 80"; problems=$((problems+1)); fi
  rm -f "$ACME_ROOT/.well-known/acme-challenge/$probe"

  # Privileged path end to end, exactly as the agent uses it (read-only operation).
  if [ -S /run/betazen-sip/agent.sock ] && [ "$(stat -c '%G %a' /run/betazen-sip/agent.sock)" = "betazen-api 660" ]; then
    ok "agent socket: group betazen-api, mode 0660"
  else fail "agent socket missing or wrong permissions"; problems=$((problems+1)); fi
  if setpriv --reuid=betazen-agent --regid=betazen-agent --init-groups sudo -n "$HELPER" tls-status >/dev/null 2>&1; then
    ok "agent can run the helper through sudo (and nothing else is allowed)"
  else fail "agent cannot run the helper through sudo"; problems=$((problems+1)); fi
  if setpriv --reuid=betazen-agent --regid=betazen-agent --init-groups sudo -n /usr/bin/id >/dev/null 2>&1; then
    fail "betazen-agent can run arbitrary commands through sudo"; problems=$((problems+1))
  else ok "sudo refuses any other command for betazen-agent"; fi

  echo
  echo "${c_bld}================ BetaZen SIP Controller - installation summary ================${c_off}"
  printf '  %-22s %s\n' "Installer" "$INSTALLER_VERSION"
  printf '  %-22s %s\n' "Asterisk" "$(asterisk -V 2>/dev/null || echo 'not installed')"
  printf '  %-22s %s\n' "MongoDB" "$( [ "$DB_MODE" = local ] && echo "$(mongod --version 2>/dev/null | sed -n 's/^db version v//p') (local, loopback, replica set $MONGODB_RS)" || echo "remote ($(/usr/local/sbin/betazen-sip status 2>/dev/null | sed -n 's/^database: *//p'))")"
  printf '  %-22s %s\n' "Redis" "$(redis-server --version 2>/dev/null | awk '{print $3}' | tr -d 'v=')"
  printf '  %-22s %s\n' "Controller" "$(readlink -f "$PREFIX/current" 2>/dev/null || echo 'not deployed') (Node.js $("$NODE_BIN" --version 2>/dev/null || echo '?'))"
  if [ -n "$TLS_ACTIVE_HOST" ]; then
    printf '  %-22s %s\n' "Admin panel" "https://$TLS_ACTIVE_HOST/ (trusted certificate; https://$(server_ips | head -1)/ stays as a fallback)"
  else
    printf '  %-22s %s\n' "Admin panel" "https://$(server_ips | head -1)/"
  fi
  local owner_line
  owner_line="$(/usr/local/sbin/betazen-sip status 2>/dev/null | sed -n 's/^owner: *//p' || true)"
  printf '  %-22s %s\n' "Owner" "${owner_line:-?}"
  if [ "$(env_get "$ETC/runtime.env" TURN_ENABLED)" = 1 ]; then
    printf '  %-22s %s\n' "WebRTC signalling" "wss://${TLS_ACTIVE_HOST:-$(env_get "$ETC/runtime.env" RTC_PUBLIC_IPV4)}/rtc/ws (also on the sip-api hostname)"
    printf '  %-22s %s\n' "TURN" "$(env_get "$ETC/runtime.env" RTC_PUBLIC_IPV4):3478 udp/tcp$( [ -n "$(env_get "$ETC/runtime.env" TURN_TLS_HOST)" ] && echo ", $(env_get "$ETC/runtime.env" TURN_TLS_HOST):5349 tls")"
  fi
  printf '  %-22s %s\n' "Public IPv4" "$(curl -fs4 -m 5 https://api.ipify.org 2>/dev/null || echo unknown)"
  printf '  %-22s %s\n' "WireGuard server key" "$(cat /etc/wireguard/betazen-server.pub 2>/dev/null || echo none)"
  printf '  %-22s %s\n' "Secrets" "$ETC/{master.key,api.env,runtime.env,mongodb-*.env} (not displayed)"
  printf '  %-22s %s\n' "Logs" "$LOG, $BUILD_LOG"
  printf '  %-22s %s\n' "Provider firewall" "if your provider has its own (AWS, GCP, Oracle, Azure security groups): open there what 'ufw status' lists"
  echo
  case "$owner_line" in
    ""|"not enrolled"*) echo "  First login: run 'betazen-sip enroll-token' on this console and open the admin panel." ;;
    *) echo "  Sign in: open the admin panel; get the console code with 'betazen-sip login-token'." ;;
  esac
  if [ -z "$TLS_ACTIVE_HOST" ]; then
    echo "  The browser warns about the self-signed certificate: compare its SHA-256 with"
    echo "  'openssl x509 -in $TLS_DIR/server.crt -noout -fingerprint -sha256' before continuing."
  fi
  echo
  echo "  Pending (later releases / owner input):"
  echo "    - SMTP for email OTP (until then sign-in uses 'betazen-sip login-token')"
  echo "    - Owner SSH public key, then disable password + root SSH login (SEC-15)"
  if [ -z "$TLS_ACTIVE_HOST" ]; then
    echo "    - Domain: point sip-admin/sip-api at this server, then re-run with --domain=<domain> (or admin panel > Domains & SSL)"
  fi
  echo "    - WireGuard management VPN peer, operator VPN to CCR2004"
  echo "    - SIP trunks (operator handoff data), Meta, AI providers"
  echo "${c_bld}================================================================================${c_off}"
  if [ "$problems" -gt 0 ]; then
    fail "$problems health problem(s) found"; echo "BETAZEN-INSTALL-END status=problems"; return 1
  fi
  ok "Installation complete"
  echo "BETAZEN-INSTALL-END status=ok"
  [ "$UPGRADE" != 1 ] || echo "BZ-INSTALL-RESULT ok version=$(sed -n 's/^version //p' "$PREFIX/current/MANIFEST" 2>/dev/null | head -1)"
}


# Phase 15: log rotation, journald limits, the hourly drift check and the configuration baseline.
s155_setup_ops() {
  write_managed /etc/logrotate.d/betazen-sip root:root 0644 <<'EOF'
# Managed by BetaZen SIP Controller - edits are replaced; use the admin panel
/var/log/betazen-sip/*.log /var/log/betazen-uninstall.log {
    weekly
    rotate 8
    compress
    delaycompress
    missingok
    notifempty
    copytruncate
}
EOF
  # journald: cap the disk use unless the owner already set a limit in another drop-in.
  if ! grep -rqs '^SystemMaxUse=' /etc/systemd/journald.conf /etc/systemd/journald.conf.d --exclude=90-betazen.conf 2>/dev/null; then
    install -d -m 0755 /etc/systemd/journald.conf.d
    write_managed /etc/systemd/journald.conf.d/90-betazen.conf root:root 0644 <<'EOF'
# Managed by BetaZen SIP Controller - edits are replaced; use the admin panel
[Journal]
SystemMaxUse=1G
EOF
    systemctl restart systemd-journald >/dev/null 2>&1 || true
  fi
  install -d -m 0700 -o root -g root "$STATE/managed-baseline"
  install -d -m 0750 -o root -g betazen-api /var/lib/betazen-ops /var/lib/betazen-ops/p15
  write_managed /etc/systemd/system/betazen-drift.service root:root 0644 <<EOF
# Managed by BetaZen SIP Controller - edits are replaced; use the admin panel
[Unit]
Description=BetaZen managed configuration drift check

[Service]
Type=oneshot
Environment=BZ_TRIGGER=timer
ExecStart=$HELPER config-drift-scan
Nice=10
EOF
  write_managed /etc/systemd/system/betazen-drift.timer root:root 0644 <<'EOF'
# Managed by BetaZen SIP Controller - edits are replaced; use the admin panel
[Unit]
Description=Hourly BetaZen configuration drift check

[Timer]
OnBootSec=2min
OnCalendar=hourly
RandomizedDelaySec=600
Persistent=true

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now betazen-drift.timer >/dev/null 2>&1 || warn "could not enable betazen-drift.timer"
  # Baseline = the installer's output. Existing baselines are never replaced by this call.
  if [ -x "$HELPER" ]; then
    BZ_TRIGGER=installer "$HELPER" config-baseline installer >>"$LOG" 2>&1 || warn "configuration baseline could not be recorded (see $LOG)"
    "$HELPER" config-drift-scan >>"$LOG" 2>&1 || warn "first drift scan did not complete (see $LOG)"
  fi
  ok "log rotation, journald limits and the drift check are in place"
}

# --rollback: switch to the previous release recorded in the journal. The database is never
# touched; a release that does not know every applied migration is refused (restore a backup instead).
do_rollback() {
  CURRENT_STAGE=rollback
  [ -d "$STAGES_DIR" ] || die "--rollback needs an existing installation"
  DB_MODE="$(env_get "$INSTALL_CONF" MONGODB_MODE)"; [ -n "$DB_MODE" ] || DB_MODE="$(env_get "$ETC/api.env" BETAZEN_MONGODB_MODE)"; [ -n "$DB_MODE" ] || DB_MODE=local
  local line prev cur known applied unknown admin_uri
  line="$(grep ' RELEASE current=' "$JOURNAL" 2>/dev/null | tail -1 || true)"
  prev="$(sed -n 's/.* previous=\(.*\)$/\1/p' <<<"$line")"
  cur="$(readlink -f "$PREFIX/current" 2>/dev/null || true)"
  [ -n "$prev" ] && [ "$prev" != none ] && [ -d "$prev" ] && [ -f "$prev/.deployed" ] || die "no previous release is kept on this server"
  [ "$prev" != "$cur" ] || die "the previous release is the current release"
  case "$prev" in "$PREFIX"/releases/*) ;; *) die "the recorded previous release is outside $PREFIX/releases" ;; esac
  info "Rolling back $cur -> $prev"
  admin_uri="$(env_get "$MONGO_ADMIN_ENV" MONGODB_ADMIN_URI)"
  [ -n "$admin_uri" ] || die "schema-owner connection missing ($MONGO_ADMIN_ENV)"
  known="$(setpriv --reuid=betazen-api --regid=betazen-api --init-groups --no-new-privs env -i PATH=/usr/bin:/bin "$NODE_BIN" -e "console.log(require('$prev/apps/api/dist/database/migrations.js').MIGRATIONS.map(m => m.id).join('\n'))")" || die "could not read the migration list of the previous release"
  applied="$(BZ_MURI="$admin_uri" BZ_DB="$MONGODB_DB" mongosh --quiet --norc --nodb --eval 'const d = new Mongo(process.env.BZ_MURI).getDB(process.env.BZ_DB); print(d.getCollection("schema_migrations").find({}, {_id: 1}).toArray().map(x => x._id).join("\n"))')" || die "could not read the applied migrations from the database"
  unknown="$(comm -13 <(sort <<<"$known") <(sort <<<"$applied") | grep -v '^$' || true)"
  [ -z "$unknown" ] || die "the database has migrations that the previous release does not know ($(tr '\n' ' ' <<<"$unknown")): restore the pre-upgrade backup from the Backups page instead"
  ln -sfn "$prev" "$PREFIX/current.new" && mv -Tf "$PREFIX/current.new" "$PREFIX/current"
  journal "RELEASE current=$prev previous=$cur"
  if [ -f "$prev/deploy/bz-helper" ]; then install -m 0755 -o root -g root "$prev/deploy/bz-helper" "$HELPER.new"; mv -f "$HELPER.new" "$HELPER"; fi
  systemctl restart betazen-agent betazen-api
  local i
  for i in $(seq 1 30); do curl -fs -m 2 http://127.0.0.1:3001/admin/v1/health >/dev/null 2>&1 && break; sleep 1; done
  health
  "$HELPER" releases-index >/dev/null 2>&1 || true
  echo "BZ-INSTALL-RESULT ok version=$(sed -n 's/^version //p' "$prev/MANIFEST" 2>/dev/null | head -1)"
}


# --uninstall: console-only. Removes the controller; data stays unless --purge-data is given.
do_uninstall() {
  CURRENT_STAGE=uninstall
  local host want ULOG=/var/log/betazen-uninstall.log
  host="$(hostname)"
  want="UNINSTALL $host"
  local units="betazen-api.service betazen-agent.service betazen-backup.timer betazen-backup.service betazen-drift.timer betazen-drift.service"
  local files="/etc/systemd/system/betazen-api.service /etc/systemd/system/betazen-agent.service /etc/systemd/system/betazen-backup.timer /etc/systemd/system/betazen-backup.service /etc/systemd/system/betazen-drift.timer /etc/systemd/system/betazen-drift.service /etc/nginx/sites-enabled/betazen-default /etc/nginx/sites-available/betazen-default /etc/logrotate.d/betazen-sip /etc/systemd/journald.conf.d/90-betazen.conf /usr/lib/betazen-sip/helpers/bz-helper"
  echo "BetaZen SIP Controller - uninstall plan for $host"
  echo "  Stops and removes: $units"
  echo "  Removes: the nginx site, the privileged helper, the release files in $PREFIX"
  if [ "$PURGE_DATA" = 1 ]; then
    echo "  ALSO DELETES (irreversible): $ETC, $STATE, /var/lib/betazen-backups, /var/lib/betazen-ops, $PROMPTS_DIR, $LOGDIR,"
    echo "    recordings under /var/spool/asterisk/recording and $REC_ENC_DIR, and the betazen_sip database when MongoDB is local."
  else
    echo "  Keeps: MongoDB data, backups, $ETC (secrets and settings), $STATE, recordings and prompts. Re-running the installer restores service."
  fi
  echo "  Not touched: Asterisk, MongoDB, Redis, nginx and coturn packages, and the firewall rules."
  if [ "$UNINSTALL_DRY" = 1 ]; then echo "dry run: nothing was changed"; return 0; fi
  local got="$UNINSTALL_CONFIRM"
  if [ -n "$got" ]; then got="UNINSTALL $got"; elif [ -t 0 ]; then
    printf "Type '%s' to continue: " "$want"; read -r got || got=""
  fi
  [ "$got" = "$want" ] || die "not confirmed: pass --confirm-uninstall=$host or type '$want'"
  if [ "$PURGE_DATA" = 1 ]; then
    # Refuse without a fresh encrypted backup (the panel's Backups page writes <id>.tar.age).
    if [ -z "$(find /var/lib/betazen-backups -maxdepth 1 -name 'bk-*.tar.age' -mmin -1440 2>/dev/null | head -1)" ]; then
      die "--purge-data needs an encrypted backup from the last 24 hours in /var/lib/betazen-backups (create one on the Backups page and copy it off the server first)"
    fi
    local pwant="DELETE ALL DATA $host" pgot=""
    if [ -n "$PURGE_CONFIRM" ]; then pgot="DELETE ALL DATA $PURGE_CONFIRM"; elif [ -t 0 ]; then
      printf "Type '%s' to delete all data: " "$pwant"; read -r pgot || pgot=""
    fi
    [ "$pgot" = "$pwant" ] || die "data purge not confirmed: pass --confirm-purge=$host or type '$pwant'"
  fi
  install -d -m 0750 "$(dirname "$ULOG")"
  exec > >(tee -a "$ULOG") 2>&1
  info "uninstall started $(ts)"
  local u f
  for u in $units; do systemctl disable --now "$u" >/dev/null 2>&1 || true; done
  for f in $files; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    # Only remove files this installer owns (marker) - helper and symlinks are exempt.
    case "$f" in
      */bz-helper|*/sites-enabled/*) rm -f -- "$f" ;;
      *) if grep -qF "Managed by BetaZen SIP Controller" "$f" 2>/dev/null; then rm -f -- "$f"; else warn "$f is not managed by BetaZen; left in place"; fi ;;
    esac
  done
  systemctl daemon-reload || true
  if command -v nginx >/dev/null 2>&1 && nginx -t >/dev/null 2>&1; then systemctl reload nginx >/dev/null 2>&1 || true; fi
  [ -d "$PREFIX" ] && rm -rf -- "$PREFIX" && ok "removed $PREFIX"
  if [ "$PURGE_DATA" = 1 ]; then
    local mongo_mode; mongo_mode="$(env_get "$INSTALL_CONF" MONGODB_MODE 2>/dev/null || true)"
    if [ "$mongo_mode" = local ] && command -v mongosh >/dev/null 2>&1; then
      local admin_uri; admin_uri="$(env_get "$MONGO_ADMIN_ENV" MONGODB_ADMIN_URI 2>/dev/null || true)"
      if [ -n "$admin_uri" ]; then
        BZ_MURI="$admin_uri" BZ_DB="$MONGODB_DB" mongosh --quiet --norc --nodb --eval 'new Mongo(process.env.BZ_MURI).getDB(process.env.BZ_DB).dropDatabase()' >/dev/null 2>&1 && ok "dropped database $MONGODB_DB" || warn "could not drop database $MONGODB_DB"
      fi
    fi
    rm -rf -- "$ETC" "$STATE" /var/lib/betazen-backups /var/lib/betazen-ops "$PROMPTS_DIR" "$REC_ENC_DIR" "$LOGDIR" /var/spool/asterisk/recording
    ok "data deleted"
  fi
  ok "uninstall finished; log: $ULOG"
}

# ---------------------------------------------------------------------- main
if [ "$MODE" = rollback ]; then do_rollback; exit 0; fi
if [ "$MODE" = uninstall ]; then do_uninstall; exit 0; fi
preflight

if [ "$MODE" = check ]; then exit 0; fi

if [ "$MODE" = dry-run ]; then
  info "Stages that would run:"
  for s in "${STAGES[@]}"; do
    if [ "$REPAIR" != 1 ] && stage_done "$s"; then echo "    $s  (already done, skip)"; elif [ "$REPAIR" = 1 ]; then echo "    $s  (repair: runs again)"; else echo "    $s"; fi
  done
  for s in "${ALWAYS_STAGES[@]}"; do echo "    $s  (every run)"; done
  exit 0
fi

if [ "$REPAIR" = 1 ] && [ "$ALLOW_CALL_DROP" != 1 ] && command -v asterisk >/dev/null 2>&1 && systemctl is-active --quiet asterisk 2>/dev/null; then
  rp_n="$(asterisk -rx 'core show channels count' 2>/dev/null | awk '/active call/ {print $1}' | head -1)"
  [[ "$rp_n" =~ ^[0-9]+$ ]] || die "--repair: cannot read the active call count from Asterisk; repair restarts Asterisk, MongoDB, Redis and fail2ban. Retry when Asterisk answers, or pass --allow-call-drop"
  [ "$rp_n" = 0 ] || die "--repair refused: $rp_n active call(s). Repair restarts Asterisk, MongoDB, Redis and fail2ban and would drop them. Retry when idle, or pass --allow-call-drop"
fi
[ "$REPAIR" != 1 ] || info "Repair: every stage runs again (services are restarted); existing secrets, data and the Asterisk build (when the pinned version is installed) are kept"
journal "START installer=$INSTALLER_VERSION mode=$MODE${REPAIR:+ repair=$REPAIR}"
fix_hostname_resolution
stage_total=$(( ${#STAGES[@]} + ${#ALWAYS_STAGES[@]} )); stage_n=0; run_t0=$SECONDS
if [ "$PREVIOUSLY_INSTALLED" != yes ]; then
  info "First installation: about 20 to 45 minutes, most of it the Asterisk build. Full log: $LOG"
fi
# On an upgrade s10/s40 are skipped, so the first apt calls (s117, s118) must not trigger needrestart's service restarts either.
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a NEEDRESTART_SUSPEND=1
for s in "${STAGES[@]}"; do
  stage_n=$((stage_n + 1))
  if [ "$REPAIR" != 1 ] && stage_done "$s"; then info "stage $s already done: skipping [$stage_n/$stage_total]"; continue; fi
  CURRENT_STAGE="$s"; stage_t0=$SECONDS
  info "${c_bld}=== stage $s === [$stage_n/$stage_total]${c_off}"
  journal "BEGIN stage=$s"
  "$s"
  mark_done "$s"
  info "stage $s finished in $(fmt_dur $((SECONDS - stage_t0)))"
done
for s in "${ALWAYS_STAGES[@]}"; do
  stage_n=$((stage_n + 1))
  CURRENT_STAGE="$s"; stage_t0=$SECONDS
  info "${c_bld}=== stage $s === [$stage_n/$stage_total]${c_off}"
  journal "BEGIN stage=$s"
  "$s"
  journal "DONE stage=$s"
  [ $((SECONDS - stage_t0)) -lt 10 ] || info "stage $s finished in $(fmt_dur $((SECONDS - stage_t0)))"
done
info "all stages finished in $(fmt_dur $((SECONDS - run_t0)))"
health
journal "END installer=$INSTALLER_VERSION"
