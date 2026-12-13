#!/usr/bin/env bash
# BetaZen SIP Controller - authenticated first install (INS-11, ADR-94).
#
# The bootstrap is the only unauthenticated file the owner downloads, so its own SHA-256 (printed
# by scripts/publish-release.sh and kept by the owner) and the signing-key fingerprint are the two
# values that are checked by hand. Everything after that is verified by this script:
#
#   sudo bash bootstrap.sh --base https://HOST/PATH --version X.Y.Z --key-sha256 FINGERPRINT [-- INSTALL-OPTIONS]
#
#   1. downloads <base>/release-signing.pub and refuses it unless the SHA-256 of its DER form is
#      the fingerprint given on the command line (Ed25519 only);
#   2. downloads <base>/<version>/release-manifest.json and .sig and verifies the Ed25519 signature;
#   3. downloads the tarball, checks its size and SHA-256 against the signed manifest, refuses any
#      path outside betazen-sip-<version>/ and any link or device in the archive, extracts it;
#   4. puts the manifest and signature next to install.sh, pins the key (install.sh --release-key),
#      then runs install.sh, which re-checks signature, installer hash, release/MANIFEST hash and every
#      bundled file. Options after "--" are handed to install.sh unchanged.
#
# Needs: bash, curl, openssl, tar, sha256sum, base64, sed. Nothing is written outside the work
# directory and /root/betazen-sip-<version> (tests only: BZ_BOOTSTRAP_DIR with BZ_BOOTSTRAP_TEST=1). Never prints secrets.
set -euo pipefail
umask 077

BASE=""; VERSION=""; FPR=""
INSTALL_ARGS=()
usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }
die() { echo "bootstrap: $*" >&2; exit 1; }
while [ "$#" -gt 0 ]; do
  case "$1" in
    --base) [ "$#" -ge 2 ] || die "--base needs a value"; BASE="$2"; shift 2 ;;
    --base=*) BASE="${1#--base=}"; shift ;;
    --version) [ "$#" -ge 2 ] || die "--version needs a value"; VERSION="$2"; shift 2 ;;
    --version=*) VERSION="${1#--version=}"; shift ;;
    --key-sha256) [ "$#" -ge 2 ] || die "--key-sha256 needs a value"; FPR="$2"; shift 2 ;;
    --key-sha256=*) FPR="${1#--key-sha256=}"; shift ;;
    --help|-h) usage; exit 0 ;;
    --) shift; INSTALL_ARGS=("$@"); break ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done

[ -n "$BASE" ] && [ -n "$VERSION" ] && [ -n "$FPR" ] || die "--base, --version and --key-sha256 are required (see --help)"
[[ "$VERSION" =~ ^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || die "--version must look like 1.2.3"
FPR="$(printf '%s' "$FPR" | tr 'A-F' 'a-f')"
[[ "$FPR" =~ ^[0-9a-f]{64}$ ]] || die "--key-sha256 must be 64 hexadecimal characters (SHA-256 of the DER public key)"
BASE="${BASE%/}"
# BZ_BOOTSTRAP_TEST=1 (tests only) allows file:// and skips the root requirement and the final
# hand-over; every signature and hash check still runs.
TEST="${BZ_BOOTSTRAP_TEST:-}"
if [ "$TEST" = 1 ]; then
  [[ "$BASE" =~ ^(https://|file://)[^[:space:]\"\'\\\$\`]+$ ]] || die "--base is not a valid URL"
  PROTO="https,file"
else
  [[ "$BASE" =~ ^https://[A-Za-z0-9._~:/%@+-]+$ ]] || die "--base must be an https:// URL without spaces or special characters"
  PROTO="https"
  [ "$(id -u)" -eq 0 ] || die "run as root: sudo bash bootstrap.sh ..."
fi
for c in curl openssl tar sha256sum base64 sed; do command -v "$c" >/dev/null 2>&1 || die "missing command: $c"; done

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
fetch() { # <url> <file> <max bytes>
  curl --proto "=$PROTO" --proto-redir "=$PROTO" --fail --silent --show-error --max-redirs 0 \
    --max-filesize "$3" --connect-timeout 15 --max-time 3600 -o "$2" "$1" || die "download failed: $1"
}
sha_of() { sha256sum "$1" | cut -d' ' -f1; }

echo "[1/5] release signing key"
fetch "$BASE/release-signing.pub" "$WORK/key.pub" 4096
openssl pkey -pubin -in "$WORK/key.pub" -noout -text 2>/dev/null | grep -q ED25519 || die "the downloaded key is not an Ed25519 public key"
got="$(openssl pkey -pubin -in "$WORK/key.pub" -outform DER 2>/dev/null | sha256sum | cut -d' ' -f1)"
[ "$got" = "$FPR" ] || die "the downloaded key has fingerprint $got, not the one you gave: nothing was installed"
if [ -s /etc/betazen-sip/release-signing.pub ]; then
  old="$(openssl pkey -pubin -in /etc/betazen-sip/release-signing.pub -outform DER 2>/dev/null | sha256sum | cut -d' ' -f1)"
  [ "$old" = "$FPR" ] || die "this server already pins another release key ($old): refusing to replace it"
fi
echo "      fingerprint matches"

echo "[2/5] signed manifest"
fetch "$BASE/$VERSION/release-manifest.json" "$WORK/manifest.json" 262144
fetch "$BASE/$VERSION/release-manifest.json.sig" "$WORK/manifest.json.sig" 1024
tr -d ' \r\n' < "$WORK/manifest.json.sig" | base64 -d > "$WORK/sig.bin" 2>/dev/null || die "the signature is not base64"
[ "$(stat -c %s "$WORK/sig.bin")" -eq 64 ] || die "the signature is not 64 bytes"
openssl pkeyutl -verify -pubin -inkey "$WORK/key.pub" -rawin -in "$WORK/manifest.json" -sigfile "$WORK/sig.bin" >/dev/null 2>&1 \
  || die "the manifest signature is NOT valid for the pinned key: nothing was installed"
mv_ver="$(sed -n 's/^  "version": "\([0-9.]*\)",\{0,1\}$/\1/p' "$WORK/manifest.json" | head -1)"
[ "$mv_ver" = "$VERSION" ] || die "the signed manifest is for version '$mv_ver', not $VERSION"
grep -q '^  "product": "betazen-sip-controller",\{0,1\}$' "$WORK/manifest.json" || die "the manifest is for another product"
afile="$(sed -n 's/^    "file": "\(betazen-sip-[0-9.]*\.tar\.gz\)",\{0,1\}$/\1/p' "$WORK/manifest.json" | head -1)"
abytes="$(sed -n 's/^    "bytes": \([0-9]\{1,10\}\),\{0,1\}$/\1/p' "$WORK/manifest.json" | head -1)"
asha="$(sed -n 's/^    "sha256": "\([0-9a-f]\{64\}\)",\{0,1\}$/\1/p' "$WORK/manifest.json" | head -1)"
[ "$afile" = "betazen-sip-$VERSION.tar.gz" ] || die "the manifest names an unexpected artifact"
[ -n "$abytes" ] && [ "$abytes" -ge 1 ] && [ "$abytes" -le 1073741824 ] || die "the manifest has an invalid artifact size"
[ -n "$asha" ] || die "the manifest has no artifact sha256"
echo "      signature valid, version $VERSION"

echo "[3/5] release archive"
fetch "$BASE/$VERSION/$afile" "$WORK/$afile" "$abytes"
[ "$(stat -c %s "$WORK/$afile")" -eq "$abytes" ] || die "the archive size does not match the signed manifest"
[ "$(sha_of "$WORK/$afile")" = "$asha" ] || die "the archive SHA-256 does not match the signed manifest: nothing was installed"
tar --force-local -tzf "$WORK/$afile" > "$WORK/list.txt" || die "the archive cannot be read"
if grep -qv "^betazen-sip-$VERSION/" "$WORK/list.txt" || grep -q '\.\.' "$WORK/list.txt"; then die "the archive has paths outside betazen-sip-$VERSION/"; fi
tar --force-local -tvzf "$WORK/$afile" > "$WORK/listv.txt" || die "the archive cannot be read"
# Read the file directly: in a pipe, grep -q stops at the first hit, the writer dies of SIGPIPE, and pipefail turns the hit into a miss.
if grep -qv '^[-d]' "$WORK/listv.txt"; then die "the archive contains links or special files: refused"; fi
echo "      size and SHA-256 match the signed manifest"

echo "[4/5] extract"
DEST="/root/betazen-sip-$VERSION"
[ "$TEST" != 1 ] || DEST="${BZ_BOOTSTRAP_DIR:-$DEST}"
if [ -e "$DEST" ]; then
  [ -f "$DEST/.bootstrap-verified" ] || die "$DEST exists and was not created by this bootstrap: move it away first"
  rm -rf -- "$DEST"
fi
[ ! -L "$DEST" ] || die "$DEST is a symbolic link: refused"
mkdir -p "$DEST"
tar --force-local -xzf "$WORK/$afile" --strip-components=1 --no-same-owner --no-same-permissions -C "$DEST"
[ -f "$DEST/install.sh" ] && [ -f "$DEST/release/MANIFEST" ] || die "the archive has no install.sh and release/MANIFEST"
want="$(sed -n 's/^  "installerSha256": "\([0-9a-f]\{64\}\)",\{0,1\}$/\1/p' "$WORK/manifest.json" | head -1)"
[ "$(sha_of "$DEST/install.sh")" = "$want" ] || die "install.sh does not match the signed manifest"
cp "$WORK/manifest.json" "$DEST/release-manifest.json"
cp "$WORK/manifest.json.sig" "$DEST/release-manifest.json.sig"
cp "$WORK/key.pub" "$DEST/release-signing.pub"
chmod 0755 "$DEST/install.sh"
date -u +%Y-%m-%dT%H:%M:%SZ > "$DEST/.bootstrap-verified"
echo "      $DEST"

echo "[5/5] install"
if [ "$TEST" = 1 ]; then echo "BOOTSTRAP-VERIFIED $DEST"; exit 0; fi
cd "$DEST"
bash ./install.sh --release-key="$DEST/release-signing.pub"
# not exec: the EXIT trap must remove the work directory (tarball and key copy)
rc=0
bash ./install.sh "${INSTALL_ARGS[@]}" || rc=$?
exit "$rc"
