#!/usr/bin/env bash
# Flag and --config parsing tests for install.sh (INS-08). Runs without root and without changing
# anything: BZ_INSTALL_TEST_PARSE=1 makes install.sh print what it parsed and stop before the
# root check. Needs only bash and coreutils.   Usage: bash scripts/test-installer-flags.sh
set -u
cd "$(dirname "$0")/.."
INSTALL="$PWD/install.sh"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
pass=0; failn=0
run() { BZ_INSTALL_TEST_PARSE=1 bash "$INSTALL" "$@" 2>&1; }
expect_ok() { # <name> <substring> args...
  local name="$1" want="$2"; shift 2
  local out rc; out="$(run "$@")"; rc=$?
  if [ "$rc" -eq 0 ] && grep -qF -- "$want" <<<"$out"; then pass=$((pass + 1)); else failn=$((failn + 1)); echo "FAIL $name (rc=$rc): $out"; fi
}
expect_err() { # <name> <exit code> <substring> args...
  local name="$1" code="$2" want="$3"; shift 3
  local out rc; out="$(run "$@")"; rc=$?
  if [ "$rc" -eq "$code" ] && grep -qF -- "$want" <<<"$out"; then pass=$((pass + 1)); else failn=$((failn + 1)); echo "FAIL $name (rc=$rc): $out"; fi
}
cfg() { # <file> <mode> content...
  local f="$T/$1"; shift; local m="$1"; shift
  printf '%s\n' "$@" > "$f"; chmod "$m" "$f"
  # File systems that ignore chmod (Git Bash on Windows): tell the installer's test hook the mode.
  if [ "$(stat -c %a "$f")" != "$m" ]; then echo "$m" > "$f.testmode"; fi
  echo "$f"
}

bash -n "$INSTALL" || { echo "FAIL install.sh has a syntax error"; exit 1; }
[ "$(tr -cd '\r' < "$INSTALL" | wc -c)" -eq 0 ] && pass=$((pass + 1)) || { failn=$((failn + 1)); echo "FAIL install.sh has CRLF"; }

expect_ok "plain" "mode=install repair=0" 
expect_ok "repair" "repair=1" --repair
expect_ok "repair dry-run" "mode=dry-run repair=1" --repair --dry-run
expect_ok "repair check" "mode=check repair=1" --repair --check
expect_err "repair+upgrade" 64 "cannot be combined" --repair --upgrade
expect_err "repair+rollback" 64 "cannot be combined" --repair --rollback
expect_err "repair+uninstall" 64 "cannot be combined" --repair --uninstall
expect_err "unknown flag" 64 "unknown option" --frobnicate
expect_err "bad domain" 64 "--domain must be" --domain=not_a_domain
expect_err "bad mongodb" 64 "--mongodb must be" --mongodb=cloud

C="$(cfg ok.conf 600 '# comment' '' 'MONGODB=remote' 'DOMAIN=Example.COM' 'ACME_EMAIL=ops@example.com')"
expect_ok "config keys" "db=remote uri_file= domain=example.com acme=ops@example.com" --config="$C"
expect_ok "cli wins over config" "domain=other.org" --config="$C" --domain=other.org
expect_ok "config + repair" "repair=1" --config="$C" --repair
U="$(cfg uri 600 'mongodb+srv://u:p@h.example.net/db')"
C2="$(cfg uri.conf 600 "MONGODB=remote" "MONGODB_URI_FILE=$U")"
expect_ok "uri file key" "uri_file=$U" --config="$C2"
K="$(cfg key.pub 644 'x')"
echo 644 > "$K.testmode"   # stat reports another mode for this file from inside install.sh on Windows file systems
C3="$(cfg key.conf 600 "RELEASE_KEY=$K")"
expect_ok "release key key" "release_key=$K" --config="$C3"

expect_err "unknown key" 64 "unknown key FOO" --config="$(cfg unk.conf 600 'FOO=bar')"
expect_err "duplicate key" 64 "given twice" --config="$(cfg dup.conf 600 'DOMAIN=a.example.com' 'DOMAIN=b.example.com')"
expect_err "not key=value" 64 "not KEY=VALUE" --config="$(cfg bad.conf 600 'just words')"
expect_err "lowercase key" 64 "not KEY=VALUE" --config="$(cfg low.conf 600 'domain=a.example.com')"
expect_err "quote in value" 64 "not KEY=VALUE" --config="$(cfg q.conf 600 'DOMAIN="a.example.com"')"
expect_err "command substitution" 64 "not KEY=VALUE" --config="$(cfg cs.conf 600 'DOMAIN=$(id)')"
expect_err "empty value" 64 "has no value" --config="$(cfg ev.conf 600 'DOMAIN=')"
expect_err "mode 0644" 64 "mode 0600" --config="$(cfg m644.conf 644 'DOMAIN=a.example.com')"
expect_err "mode 0660" 64 "mode 0600" --config="$(cfg m660.conf 660 'DOMAIN=a.example.com')"
expect_err "missing file" 64 "not found" --config="$T/nope.conf"
expect_err "empty path" 64 "is empty" --config=
expect_err "config twice" 64 "given twice" --config="$C" --config="$C"
expect_err "bad domain in config" 64 "--domain must be" --config="$(cfg bd.conf 600 'DOMAIN=-bad-')"
expect_err "uri file loose mode" 64 "MONGODB_URI_FILE must have mode" --config="$(cfg ul.conf 600 "MONGODB_URI_FILE=$(cfg uri644 644 'mongodb://x')")"
expect_err "release key loose mode" 64 "RELEASE_KEY must have mode" --config="$(cfg rkm.conf 600 "RELEASE_KEY=$(cfg rk666.pub 666 'x')")"
expect_err "release key missing" 64 "RELEASE_KEY: file not found" --config="$(cfg rk.conf 600 "RELEASE_KEY=$T/none.pub")"
if ln -s "$C" "$T/link.conf" 2>/dev/null && [ -L "$T/link.conf" ]; then
  expect_err "symlink" 64 "symbolic link" --config="$T/link.conf"
fi
# Without the test hook the file must be owned by root: a normal user's file is refused.
if [ "$(id -u)" -ne 0 ]; then
  out="$(bash "$INSTALL" --config="$C" 2>&1)"; rc=$?
  if [ "$rc" -eq 64 ] && grep -qF "owned by root" <<<"$out"; then pass=$((pass + 1)); else failn=$((failn + 1)); echo "FAIL owner check (rc=$rc): $out"; fi
fi

echo "installer flag tests: $pass passed, $failn failed"
[ "$failn" -eq 0 ]
