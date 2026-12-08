#!/usr/bin/env bash
###############################################################################
# BetaZen SIP Controller - server installer
#
# Target : fresh, dedicated Ubuntu 24.04 LTS x86_64 server (root)
# Scope  : infrastructure (Asterisk, PostgreSQL, Redis, Nginx, firewall, WireGuard
#          keys, fail2ban) + the controller application from the release bundle
#          next to this script (Node.js runtime, owner API, admin panel served
#          over HTTPS on the server IP with a self-signed certificate until a
#          domain is configured).
#
# Usage  : sudo bash install.sh [--check | --dry-run | --version | --help]
#   (no flag)   run or resume the installation (completed stages are skipped)
#   --check     preflight checks only, change nothing
#   --dry-run   preflight + list the stages that would run, change nothing
#
# Safety : refuses to run on a server with existing workloads (other listening
#          services, Docker containers, cPanel, unmanaged Asterisk/DB/web
#          servers). Never overwrites the master key or generated passwords.
#          Secrets are generated on the server, written only to root/service-
#          readable files, and never printed or logged.
###############################################################################
set -Eeuo pipefail
umask 027

INSTALLER_VERSION="0.2.0"

# Pinned Node.js LTS runtime for the controller. SHA-256 from nodejs.org SHASUMS256.txt.
NODE_VERSION="24.23.0"
NODE_SHA256="2fc22187ff0f84142061112bb34fa8e1f5161172f0735b8aa98ba45917fa2369"
NODE_URL="https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz"

# Release bundle shipped next to this script (scripts/build-release.sh).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_DIR="$SCRIPT_DIR/release"

# Pinned Asterisk 22 LTS release. SHA-256 from downloads.asterisk.org (2026-12-09).
ASTERISK_VERSION="22.12.0"
ASTERISK_SHA256="f8b2ba98aac6c4ff3376bc0a2868bea6ed577ca684efb7ec739ae6e8ce6e35e2"
ASTERISK_URL="https://downloads.asterisk.org/pub/telephony/asterisk/releases/asterisk-${ASTERISK_VERSION}.tar.gz"

PREFIX=/opt/betazen-sip
ETC=/etc/betazen-sip
STATE=/var/lib/betazen-sip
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
RUN_TS="$(date -u +%Y%m%dT%H%M%SZ)"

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
  sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'
}

for arg in "$@"; do
  case "$arg" in
    --check) MODE=check ;;
    --dry-run) MODE=dry-run ;;
    --resume) MODE=install ;;
    --version) echo "betazen-sip installer $INSTALLER_VERSION (Asterisk $ASTERISK_VERSION)"; exit 0 ;;
    --help|-h) usage; exit 0 ;;
    --upgrade|--rollback|--repair|--uninstall)
      echo "$arg is not available in installer $INSTALLER_VERSION (planned: INS-08/INS-09/INS-12)."; exit 64 ;;
    *) echo "unknown option: $arg"; usage; exit 64 ;;
  esac
done

[ "$(id -u)" -eq 0 ] || die "run as root (sudo bash install.sh)"

# ---------------------------------------------------------------------- logging + lock
install -d -m 0750 "$LOGDIR" "$STATE"
touch "$LOG"; chmod 0600 "$LOG"
if [ "$MODE" = install ]; then
  exec > >(tee -a "$LOG") 2>&1
fi

exec 9>"$LOCK_FILE"
flock -n 9 || die "another BetaZen installer run is in progress (lock $LOCK_FILE)"

CURRENT_STAGE=preflight
on_error() {
  local line="$1"
  fail "stage '$CURRENT_STAGE' failed at line $line. Nothing after this stage was changed."
  fail "Fix the cause shown above, then run the installer again: completed stages are skipped."
  [ "$MODE" = install ] && echo "$(ts) FAILED stage=$CURRENT_STAGE line=$line version=$INSTALLER_VERSION" >> "$JOURNAL"
}
trap 'on_error $LINENO' ERR

journal() { echo "$(ts) $*" >> "$JOURNAL"; }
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

# ---------------------------------------------------------------------- preflight (INS-01)
PREFLIGHT_FAILS=0
pf_fail() { fail "$*"; PREFLIGHT_FAILS=$((PREFLIGHT_FAILS + 1)); }

preflight() {
  CURRENT_STAGE=preflight
  info "BetaZen SIP Controller installer $INSTALLER_VERSION - preflight ($MODE)"
  local previously_installed=no
  [ -d "$STAGES_DIR" ] && previously_installed=yes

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

  if curl -fsSI -m 15 "$ASTERISK_URL" >/dev/null; then ok "Internet: downloads.asterisk.org reachable"; else pf_fail "cannot reach downloads.asterisk.org over HTTPS"; fi

  [ -d /usr/local/cpanel ] && pf_fail "cPanel detected: not supported on a cPanel server (blueprint 8)"

  if command -v docker >/dev/null 2>&1 && [ -n "$(docker ps -q 2>/dev/null)" ]; then
    pf_fail "running Docker containers detected: this server already hosts workloads; use a dedicated server"
  fi

  # Unmanaged software that would conflict with what we install.
  if [ "$previously_installed" = no ]; then
    command -v asterisk >/dev/null 2>&1 && pf_fail "Asterisk is already installed (not by BetaZen)"
    local svc
    for svc in postgresql mysql mariadb redis-server nginx apache2 kamailio coturn; do
      systemctl is-active --quiet "$svc" 2>/dev/null && pf_fail "service '$svc' is already running (not installed by BetaZen)"
    done
  fi

  # Every listening socket must belong to the base OS or (on re-run) to our own services.
  local allowed="sshd systemd-resolve"
  [ "$previously_installed" = yes ] && allowed="$allowed asterisk postgres redis-server nginx"
  local conflicts=""
  while read -r local_addr proc; do
    local name pid exe
    name="$(sed -n 's/.*(("\([^"]*\)".*/\1/p' <<<"$proc")"
    pid="$(sed -n 's/.*pid=\([0-9]*\).*/\1/p' <<<"$proc")"
    [ -z "$name" ] && name="unknown"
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
}

# ---------------------------------------------------------------------- stages
# The firewall goes up immediately after packages: packages such as nginx start listening
# as soon as they are installed, and nothing may stay reachable during the long build.
STAGES=(s10_packages s15_firewall s20_users_dirs s30_master_key s40_postgres s50_redis s60_asterisk_build s70_asterisk_config s80_nginx s85_wireguard s90_fail2ban s100_node_runtime)
# Idempotent stages that run on every installer run (deploy/upgrade the bundled release).
ALWAYS_STAGES=(s110_app_release s120_tls_selfsigned s130_admin_site)

s10_packages() {
  export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a NEEDRESTART_SUSPEND=1
  info "Updating package index and applying security updates"
  apt-get update -q
  apt-get -y -q -o Dpkg::Options::=--force-confold upgrade
  info "Installing runtime packages"
  apt-get -y -q install --no-install-recommends \
    ca-certificates curl gnupg jq openssl ufw fail2ban python3-systemd \
    nginx postgresql postgresql-contrib redis-server wireguard-tools certbot \
    ffmpeg sngrep tcpdump unattended-upgrades logrotate
  # Ubuntu starts nginx with its public welcome page right away: remove it immediately.
  rm -f /etc/nginx/sites-enabled/default
  systemctl reload nginx 2>/dev/null || true
  info "Installing Asterisk build dependencies"
  apt-get -y -q install --no-install-recommends \
    build-essential pkg-config autoconf automake libtool bzip2 patch python3 \
    libedit-dev libjansson-dev libxml2-dev uuid-dev libsqlite3-dev libssl-dev libsrtp2-dev \
    libcurl4-openssl-dev libspeex-dev libspeexdsp-dev libogg-dev libvorbis-dev libopus-dev \
    libopusfile-dev libgsm1-dev libpq-dev libncurses-dev libnewt-dev libcap-dev libunbound-dev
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
  install -d -m 0750 -o asterisk -g asterisk "$STATE/recordings"
  install -d -m 0750 -o root -g root "$LOGDIR"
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

s40_postgres() {
  systemctl enable --now postgresql >/dev/null
  local envf="$ETC/api.env" pw url
  url="$(env_get "$envf" DATABASE_URL)"
  pw="$(sed -n 's#^postgres://betazen_api:\([^@]*\)@.*#\1#p' <<<"$url")"
  [ -n "$pw" ] || pw="$(gen_secret)"
  # Password via stdin: not visible in the process list or logs.
  sudo -u postgres psql -q -v ON_ERROR_STOP=1 <<SQL >/dev/null 2>&1 || die "could not create/update the PostgreSQL role (details suppressed to avoid logging the password)"
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'betazen_api') THEN
    CREATE ROLE betazen_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
END \$\$;
ALTER ROLE betazen_api PASSWORD '$pw';
SQL
  # (stdout+stderr discarded above: a psql error message could echo the statement)
  if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='betazen_sip'" | grep -q 1; then
    sudo -u postgres createdb -O betazen_api -E UTF8 betazen_sip
  fi
  sudo -u postgres psql -q -v ON_ERROR_STOP=1 -d betazen_sip <<'SQL' >/dev/null
REVOKE ALL ON DATABASE betazen_sip FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT ALL ON SCHEMA public TO betazen_api;
SQL
  env_set "$envf" DATABASE_URL "postgres://betazen_api:${pw}@127.0.0.1:5432/betazen_sip"
  # Loopback only (Ubuntu default is 'localhost'; enforce it explicitly).
  local conf; conf="$(ls /etc/postgresql/*/main/postgresql.conf | head -1)"
  if ! grep -qE "^listen_addresses\s*=\s*'localhost'" "$conf"; then
    install -d -m 0700 "$BACKUP_ROOT/$RUN_TS$(dirname "$conf")"; cp -a "$conf" "$BACKUP_ROOT/$RUN_TS$conf"
    sed -i "s/^#\?listen_addresses\s*=.*/listen_addresses = 'localhost'/" "$conf"
    systemctl restart postgresql
  fi
  info "PostgreSQL: database betazen_sip, role betazen_api, loopback only"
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
  local tarball="$SRC_DIR/asterisk-$ASTERISK_VERSION.tar.gz"
  if [ ! -f "$tarball" ] || ! echo "$ASTERISK_SHA256  $tarball" | sha256sum -c --quiet - 2>/dev/null; then
    info "Downloading Asterisk $ASTERISK_VERSION"
    curl -fsSL --proto '=https' -o "$tarball.part" "$ASTERISK_URL"
    mv -f "$tarball.part" "$tarball"
  fi
  echo "$ASTERISK_SHA256  $tarball" | sha256sum -c --quiet - || { rm -f "$tarball"; die "Asterisk tarball checksum mismatch: refusing to build"; }
  ok "Asterisk tarball SHA-256 verified"
  rm -rf "$SRC_DIR/asterisk-$ASTERISK_VERSION"
  tar -xzf "$tarball" -C "$SRC_DIR"
  cd "$SRC_DIR/asterisk-$ASTERISK_VERSION"
  info "Configuring Asterisk (bundled pjproject). Full output: $BUILD_LOG"
  : > "$BUILD_LOG"; chmod 0600 "$BUILD_LOG"
  ./configure --prefix=/usr --libdir=/usr/lib --sysconfdir=/etc --localstatedir=/var \
    --with-pjproject-bundled >>"$BUILD_LOG" 2>&1
  make menuselect.makeopts >>"$BUILD_LOG" 2>&1
  menuselect/menuselect \
    --disable BUILD_NATIVE \
    --enable CORE-SOUNDS-EN-ULAW --enable CORE-SOUNDS-EN-ALAW \
    menuselect.makeopts >>"$BUILD_LOG" 2>&1
  info "Compiling Asterisk with $(nproc) jobs (this takes several minutes)"
  make -j"$(nproc)" >>"$BUILD_LOG" 2>&1
  make install >>"$BUILD_LOG" 2>&1
  make install-logrotate >>"$BUILD_LOG" 2>&1 || true
  ldconfig
  cd /
  asterisk -V | grep -qx "Asterisk $ASTERISK_VERSION" || die "installed Asterisk version check failed"
  local mod
  for mod in chan_pjsip res_pjsip res_ari res_http_websocket res_srtp app_mixmonitor app_confbridge res_stasis; do
    [ -f "/usr/lib/asterisk/modules/$mod.so" ] || die "required Asterisk module $mod.so was not built"
  done
  ok "Asterisk $ASTERISK_VERSION built; required modules present"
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

  write_managed /etc/asterisk/pjsip.conf root:asterisk 0640 <<EOF
$MANAGED_MARK
[global]
type = global
user_agent = BetaZen-SIP
endpoint_identifier_order = ip,username

; No public SIP transport yet. Operator/VPN/TLS transports are generated by the
; admin panel once trunks and the WireGuard VPN are configured (blueprint 5, 11).
; This loopback transport exists only for local diagnostics.
[transport-loopback-udp]
type = transport
protocol = udp
bind = 127.0.0.1:5060
EOF

  write_managed /etc/asterisk/rtp.conf root:asterisk 0640 <<EOF
$MANAGED_MARK
[general]
rtpstart = 10000
rtpend = 20000
strictrtp = yes
icesupport = no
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

; Local diagnostics only (reachable from the loopback transport).
[betazen-local-test]
exten => 600,1,Answer()
 same => n,Echo()
 same => n,Hangup()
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
  # Until domains and TLS are configured (DNS/SSL wizard), answer nothing.
  write_managed /etc/nginx/sites-available/betazen-default root:root 0644 <<'EOF'
# Managed by BetaZen SIP Controller
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;
    return 444;
}
EOF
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
  ufw allow 22/tcp comment 'SSH (owner bootstrap)' >/dev/null
  ufw --force enable >/dev/null
  ufw status verbose | sed -n '1,12p'
}

# ---------------------------------------------------------------------- application (v0.2)
NODE_HOME="$PREFIX/runtime/node"
NODE_BIN="$NODE_HOME/bin/node"
API_UNIT=/etc/systemd/system/betazen-api.service
TLS_DIR="$ETC/tls"

s100_node_runtime() {
  local dir="$PREFIX/runtime/node-v$NODE_VERSION-linux-x64"
  if [ -x "$dir/bin/node" ] && [ "$("$dir/bin/node" --version)" = "v$NODE_VERSION" ]; then
    info "Node.js $NODE_VERSION already present"
  else
    install -d -m 0755 "$SRC_DIR" "$PREFIX/runtime"
    local tarball="$SRC_DIR/node-v$NODE_VERSION-linux-x64.tar.xz"
    if [ ! -f "$tarball" ] || ! echo "$NODE_SHA256  $tarball" | sha256sum -c --quiet - 2>/dev/null; then
      info "Downloading Node.js $NODE_VERSION"
      curl -fsSL --proto '=https' -o "$tarball.part" "$NODE_URL"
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

# Deploys the release bundle as a new immutable release directory and switches
# $PREFIX/current atomically. Runs on every installer run; unchanged bundles are no-ops.
s110_app_release() {
  local version digest dest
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
  write_managed /usr/local/sbin/betazen-sip root:root 0750 <<EOF
#!/bin/sh
# Managed by BetaZen SIP Controller
# Local owner console: betazen-sip help
set -eu
[ "\$(id -u)" -eq 0 ] || { echo "betazen-sip must be run as root" >&2; exit 77; }
cd $PREFIX/current/apps/api
exec setpriv --reuid=betazen-api --regid=betazen-api --init-groups --no-new-privs \\
  env -i PATH=/usr/bin:/bin NODE_ENV=production BETAZEN_ENV_FILE=$ETC/api.env \\
  $NODE_BIN dist/cli.js "\$@"
EOF

  # Migrations run from the NEW release before traffic is switched to it.
  ( cd "$dest/apps/api" && setpriv --reuid=betazen-api --regid=betazen-api --init-groups --no-new-privs \
      env -i PATH=/usr/bin:/bin NODE_ENV=production BETAZEN_ENV_FILE="$ETC/api.env" "$NODE_BIN" dist/cli.js migrate )

  local previous=""; [ -L "$PREFIX/current" ] && previous="$(readlink -f "$PREFIX/current")"
  ln -sfn "$dest" "$PREFIX/current.new" && mv -Tf "$PREFIX/current.new" "$PREFIX/current"
  journal "RELEASE current=$dest previous=${previous:-none}"

  write_managed "$API_UNIT" root:root 0644 <<EOF
# Managed by BetaZen SIP Controller
[Unit]
Description=BetaZen SIP Controller - owner admin API (loopback only)
After=network-online.target postgresql.service redis-server.service
Wants=network-online.target postgresql.service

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
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
ReadWritePaths=$LOGDIR /run/betazen-sip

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
  if ! curl -fs -m 2 http://127.0.0.1:3001/admin/v1/health >/dev/null 2>&1; then
    journalctl -u betazen-api -n 30 --no-pager || true
    if [ -n "$previous" ] && [ "$previous" != "$dest" ]; then
      warn "new release failed to start: rolling back to $previous"
      ln -sfn "$previous" "$PREFIX/current.new" && mv -Tf "$PREFIX/current.new" "$PREFIX/current"
      systemctl restart betazen-api || true
    fi
    die "betazen-api did not become healthy"
  fi
  ok "Controller API $version running on 127.0.0.1:3001"

  # Keep the three newest releases (and always the current one).
  local keep=0 r
  for r in $(ls -1dt "$PREFIX"/releases/*/ 2>/dev/null); do
    r="${r%/}"
    keep=$((keep + 1))
    [ "$keep" -le 3 ] || [ "$r" = "$(readlink -f "$PREFIX/current")" ] || rm -rf "$r"
  done
}

# Server addresses for the certificate: all global IPs on this host (override: BETAZEN_PUBLIC_IP).
server_ips() {
  if [ -n "${BETAZEN_PUBLIC_IP:-}" ]; then echo "$BETAZEN_PUBLIC_IP"; return; fi
  ip -o addr show scope global | awk '{print $4}' | cut -d/ -f1 | grep -v ':' || true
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
  local nginx_files="/etc/nginx/sites-available/betazen-default /etc/nginx/snippets/betazen-headers.conf /etc/nginx/conf.d/betazen-ratelimit.conf"
  local snap; snap="$(mktemp -d)"
  local f; for f in $nginx_files; do [ -f "$f" ] && cp -a --parents "$f" "$snap/"; done
  # Same CSP as e2e/local-server.cjs (tested there in a real browser).
  write_managed /etc/nginx/snippets/betazen-headers.conf root:root 0644 <<'EOF'
# Managed by BetaZen SIP Controller
add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" always;
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "DENY" always;
add_header Referrer-Policy "no-referrer" always;
add_header Cross-Origin-Opener-Policy "same-origin" always;
add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=()" always;
EOF
  write_managed /etc/nginx/conf.d/betazen-ratelimit.conf root:root 0644 <<'EOF'
# Managed by BetaZen SIP Controller
limit_req_zone $binary_remote_addr zone=betazen_auth:10m rate=20r/m;
limit_req_zone $binary_remote_addr zone=betazen_api:10m rate=10r/s;
limit_req_status 429;
EOF
  # Replaces the v0.1 catch-all: the admin panel is the default site on the server IP (ADR-13).
  write_managed /etc/nginx/sites-available/betazen-default root:root 0644 <<EOF
# Managed by BetaZen SIP Controller
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;
    location / { return 301 https://\$host\$request_uri; }
}

server {
    # 'listen ... http2' form: Ubuntu 24.04 ships nginx 1.24 (the 'http2 on' directive needs 1.25.1).
    listen 443 ssl http2 default_server;
    listen [::]:443 ssl http2 default_server;
    server_name _;

    ssl_certificate     $TLS_DIR/server.crt;
    ssl_certificate_key $TLS_DIR/server.key;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers off;
    ssl_session_cache shared:betazen_tls:10m;
    ssl_session_timeout 1d;
    ssl_session_tickets off;

    client_max_body_size 64k;
    client_body_timeout 15s;
    client_header_timeout 15s;
    root $PREFIX/current/web;

    location /admin/v1/ {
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
    location /assets/ {
        include snippets/betazen-headers.conf;
        add_header Cache-Control "public, max-age=31536000, immutable" always;
        try_files \$uri =404;
    }
    location / {
        include snippets/betazen-headers.conf;
        add_header Cache-Control "no-store" always;
        try_files \$uri /index.html;
    }
}
EOF
  ln -sfn /etc/nginx/sites-available/betazen-default /etc/nginx/sites-enabled/betazen-default
  if ! nginx -t >/dev/null 2>&1; then
    nginx -t || true
    for f in $nginx_files; do
      if [ -f "$snap$f" ]; then cp -a "$snap$f" "$f"; else rm -f "$f"; fi
    done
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

# ---------------------------------------------------------------------- health (always)
health() {
  CURRENT_STAGE=health
  echo
  info "Health check"
  local problems=0 svc
  for svc in asterisk postgresql redis-server nginx fail2ban betazen-api; do
    if systemctl is-active --quiet "$svc"; then ok "service $svc active"; else fail "service $svc NOT active"; problems=$((problems+1)); fi
  done
  ufw status | grep -q "Status: active" && ok "firewall active" || { fail "firewall inactive"; problems=$((problems+1)); }

  # Private ports must never listen on a public address (SEC-20).
  local port line
  for port in 5432 6379 8088 5038 5060 3001; do
    while read -r line; do
      [ -z "$line" ] && continue
      case "$line" in
        127.*|"[::1]"*|"::1"*) ;;
        *) fail "port $port listens on a non-loopback address: $line"; problems=$((problems+1)) ;;
      esac
    done < <(ss -H -tuln "( sport = :$port )" | awk '{print $5}')
  done
  [ "$problems" -eq 0 ] && ok "private ports bound to loopback only"

  # Real logins with the generated credentials. Secrets are passed through the
  # environment or stdin, never argv (argv is visible to every local user).
  local db_url redis_url db_pw redis_pw ari_url ari_user ari_pw code
  db_url="$(env_get "$ETC/api.env" DATABASE_URL)"
  db_pw="$(sed -n 's#^postgres://[^:]*:\([^@]*\)@.*#\1#p' <<<"$db_url")"
  if PGPASSWORD="$db_pw" psql -h 127.0.0.1 -U betazen_api -d betazen_sip -tAc 'select 1' 2>/dev/null | grep -qx 1; then
    ok "PostgreSQL login as betazen_api"
  else fail "PostgreSQL login as betazen_api failed"; problems=$((problems+1)); fi

  redis_url="$(env_get "$ETC/api.env" REDIS_URL)"
  redis_pw="$(sed -n 's#^redis://[^:/@]*:\([^@]*\)@.*#\1#p' <<<"$redis_url")"
  if [ "$(REDISCLI_AUTH="$redis_pw" redis-cli -h 127.0.0.1 ping 2>/dev/null)" = PONG ] \
     && [ "$(redis-cli -u "${redis_url%%:*}://default@127.0.0.1:6379/0" ping 2>/dev/null)" != PONG ]; then
    ok "Redis: password accepted, unauthenticated access refused"
  else fail "Redis authentication check failed"; problems=$((problems+1)); fi

  ari_url="$(env_get "$ETC/runtime.env" ARI_URL)"; ari_user="$(env_get "$ETC/runtime.env" ARI_USER)"; ari_pw="$(env_get "$ETC/runtime.env" ARI_PASSWORD)"
  code="$(printf 'user = "%s:%s"\n' "$ari_user" "$ari_pw" | curl -s -o /dev/null -w '%{http_code}' -K - "$ari_url/asterisk/info")"
  if [ "$code" = 200 ] && [ "$(curl -s -o /dev/null -w '%{http_code}' "$ari_url/asterisk/info")" = 401 ]; then
    ok "ARI: credentials accepted, anonymous access refused"
  else fail "ARI authentication check failed (HTTP $code)"; problems=$((problems+1)); fi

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

  echo
  echo "${c_bld}================ BetaZen SIP Controller - installation summary ================${c_off}"
  printf '  %-22s %s\n' "Installer" "$INSTALLER_VERSION"
  printf '  %-22s %s\n' "Asterisk" "$(asterisk -V 2>/dev/null || echo 'not installed')"
  printf '  %-22s %s\n' "PostgreSQL" "$(sudo -u postgres psql -tAc 'SHOW server_version' 2>/dev/null || echo '?')"
  printf '  %-22s %s\n' "Redis" "$(redis-server --version 2>/dev/null | awk '{print $3}' | tr -d 'v=')"
  printf '  %-22s %s\n' "Controller" "$(readlink -f "$PREFIX/current" 2>/dev/null || echo 'not deployed') (Node.js $("$NODE_BIN" --version 2>/dev/null || echo '?'))"
  printf '  %-22s %s\n' "Admin panel" "https://$(server_ips | head -1)/"
  printf '  %-22s %s\n' "Owner" "$(/usr/local/sbin/betazen-sip status 2>/dev/null | sed -n 's/^owner: *//p' || echo '?')"
  printf '  %-22s %s\n' "Public IPv4" "$(curl -fs4 -m 5 https://api.ipify.org 2>/dev/null || echo unknown)"
  printf '  %-22s %s\n' "WireGuard server key" "$(cat /etc/wireguard/betazen-server.pub 2>/dev/null || echo none)"
  printf '  %-22s %s\n' "Secrets" "$ETC/{master.key,api.env,runtime.env} (not displayed)"
  printf '  %-22s %s\n' "Logs" "$LOG, $BUILD_LOG"
  echo
  echo "  First login: run 'betazen-sip enroll-token' on this console and open the admin panel."
  echo "  The browser warns about the self-signed certificate: compare its SHA-256 with"
  echo "  'openssl x509 -in $TLS_DIR/server.crt -noout -fingerprint -sha256' before continuing."
  echo
  echo "  Pending (later releases / owner input):"
  echo "    - SMTP for email OTP (until then sign-in uses 'betazen-sip login-token')"
  echo "    - Owner SSH public key, then disable password + root SSH login (SEC-15)"
  echo "    - Domain + DNS records, TLS certificates (DNS/SSL wizard)"
  echo "    - WireGuard management VPN peer, operator VPN to CCR2004"
  echo "    - SIP trunks (operator handoff data), Meta, AI providers"
  echo "${c_bld}================================================================================${c_off}"
  if [ "$problems" -gt 0 ]; then
    fail "$problems health problem(s) found"; echo "BETAZEN-INSTALL-END status=problems"; return 1
  fi
  ok "Installation complete"
  echo "BETAZEN-INSTALL-END status=ok"
}

# ---------------------------------------------------------------------- main
preflight

if [ "$MODE" = check ]; then exit 0; fi

if [ "$MODE" = dry-run ]; then
  info "Stages that would run:"
  for s in "${STAGES[@]}"; do
    if stage_done "$s"; then echo "    $s  (already done, skip)"; else echo "    $s"; fi
  done
  for s in "${ALWAYS_STAGES[@]}"; do echo "    $s  (every run)"; done
  exit 0
fi

journal "START installer=$INSTALLER_VERSION mode=$MODE"
for s in "${STAGES[@]}"; do
  if stage_done "$s"; then info "stage $s already done: skipping"; continue; fi
  CURRENT_STAGE="$s"
  info "${c_bld}=== stage $s ===${c_off}"
  journal "BEGIN stage=$s"
  "$s"
  mark_done "$s"
done
for s in "${ALWAYS_STAGES[@]}"; do
  CURRENT_STAGE="$s"
  info "${c_bld}=== stage $s ===${c_off}"
  journal "BEGIN stage=$s"
  "$s"
  journal "DONE stage=$s"
done
health
journal "END installer=$INSTALLER_VERSION"
