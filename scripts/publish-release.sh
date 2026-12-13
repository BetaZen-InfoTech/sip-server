#!/usr/bin/env bash
# Writes the release tree that the Update Center, bz-helper and scripts/bootstrap.sh read (INS-11).
# Upload the OUT directory to your HTTPS host unchanged (any static file host works).
#
#   scripts/publish-release.sh --dist dist-release --version 0.8.0 --pubkey release-signing.pub --out site/
#
# Needs dist-release/betazen-sip-<v>.tar.gz and dist-release/betazen-sip-<v>/release-manifest.json
# plus its .sig (scripts/build-release.sh, then scripts/sign-release.sh). The private key is never
# needed here; only the public key. Layout written under OUT:
#
#   release-signing.pub                      public key (its fingerprint is what owners pin)
#   bootstrap.sh                             authenticated first install (publish its SHA-256 elsewhere too)
#   <version>/release-manifest.json(.sig)    read by the helper (stable URL per version)
#   <version>/betazen-sip-<version>.tar.gz
#   <channel>/release-manifest.json(.sig)    read by the Update Center ("what is the newest release?")
#   SHA256SUMS                               every published file
#
# A published version is immutable: an existing <version>/ directory is refused unless --force.
# The <channel> pointer is never moved to a version that is not newer than the one it names,
# unless --allow-downgrade is given (a hotfix for an old line then keeps the feed on the newest).
# Everything is checked before anything is written: signature against --pubkey, artifact size and
# SHA-256, installer hash, release/MANIFEST hash, version, channel.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
DIST="dist-release"; VERSION=""; PUBKEY=""; OUT=""; FORCE=0; DOWNGRADE=0
die() { echo "publish-release: $*" >&2; exit 1; }
while [ "$#" -gt 0 ]; do
  case "$1" in
    --dist) DIST="${2:?}"; shift 2 ;;
    --version) VERSION="${2:?}"; shift 2 ;;
    --pubkey) PUBKEY="${2:?}"; shift 2 ;;
    --out) OUT="${2:?}"; shift 2 ;;
    --force) FORCE=1; shift ;;
    --allow-downgrade) DOWNGRADE=1; shift ;;
    -h|--help) sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done
[[ "$VERSION" =~ ^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || die "--version X.Y.Z is required"
[ -f "$PUBKEY" ] || die "--pubkey FILE (Ed25519 public key, PEM) is required"
[ -n "$OUT" ] || die "--out DIR is required"
NAME="betazen-sip-$VERSION"
M="$DIST/$NAME/release-manifest.json"; TAR="$DIST/$NAME.tar.gz"
for f in "$M" "$M.sig" "$TAR" "$here/bootstrap.sh"; do [ -f "$f" ] || die "missing file: $f"; done
openssl pkey -pubin -in "$PUBKEY" -noout -text 2>/dev/null | grep -q ED25519 || die "--pubkey must be an Ed25519 public key (PEM)"

raw="$(mktemp)"; trap 'rm -f "$raw"' EXIT
tr -d ' \r\n' < "$M.sig" | base64 -d > "$raw" 2>/dev/null || die "the signature is not base64"
[ "$(stat -c %s "$raw")" -eq 64 ] || die "the signature is not 64 bytes"
openssl pkeyutl -verify -pubin -inkey "$PUBKEY" -rawin -in "$M" -sigfile "$raw" >/dev/null 2>&1 || die "the manifest signature does not verify with --pubkey (re-sign the manifest you publish)"

mver="$(sed -n 's/^  "version": "\([0-9.]*\)",\{0,1\}$/\1/p' "$M" | head -1)"
chan="$(sed -n 's/^  "channel": "\(stable\|beta\)",\{0,1\}$/\1/p' "$M" | head -1)"
abytes="$(sed -n 's/^    "bytes": \([0-9]\{1,10\}\),\{0,1\}$/\1/p' "$M" | head -1)"
asha="$(sed -n 's/^    "sha256": "\([0-9a-f]\{64\}\)",\{0,1\}$/\1/p' "$M" | head -1)"
isha="$(sed -n 's/^  "installerSha256": "\([0-9a-f]\{64\}\)",\{0,1\}$/\1/p' "$M" | head -1)"
bsha="$(sed -n 's/^  "bundleManifestSha256": "\([0-9a-f]\{64\}\)",\{0,1\}$/\1/p' "$M" | head -1)"
[ "$mver" = "$VERSION" ] || die "the manifest is for version '$mver'"
[ -n "$chan" ] || die "the manifest has no valid channel"
[ -n "$abytes" ] && [ -n "$asha" ] && [ -n "$isha" ] && [ -n "$bsha" ] || die "the manifest lacks artifact size/sha256, installerSha256 or bundleManifestSha256 (rebuild with scripts/build-release.sh)"
[ "$(stat -c %s "$TAR")" -eq "$abytes" ] || die "tarball size differs from the manifest"
[ "$(sha256sum "$TAR" | cut -d' ' -f1)" = "$asha" ] || die "tarball SHA-256 differs from the manifest"
[ "$(tar --force-local -xzOf "$TAR" "$NAME/install.sh" | sha256sum | cut -d' ' -f1)" = "$isha" ] || die "install.sh in the tarball differs from installerSha256"
[ "$(tar --force-local -xzOf "$TAR" "$NAME/release/MANIFEST" | sha256sum | cut -d' ' -f1)" = "$bsha" ] || die "release/MANIFEST in the tarball differs from bundleManifestSha256"

if [ -e "$OUT/$VERSION" ] && [ "$FORCE" != 1 ]; then die "$OUT/$VERSION already exists: published versions are immutable (use --force only to repair a failed upload)"; fi
move_ptr=1
if [ -f "$OUT/$chan/release-manifest.json" ]; then
  curv="$(sed -n 's/^  "version": "\([0-9.]*\)",\{0,1\}$/\1/p' "$OUT/$chan/release-manifest.json" | head -1)"
  if [ -n "$curv" ] && [ "$curv" != "$VERSION" ] && [ "$(printf '%s\n%s\n' "$curv" "$VERSION" | sort -V | tail -1)" = "$curv" ]; then
    [ "$DOWNGRADE" = 1 ] || move_ptr=0
    echo "channel $chan names $curv; $VERSION is older: pointer $([ "$move_ptr" = 1 ] && echo moved back '(--allow-downgrade)' || echo 'left unchanged')"
  fi
fi
mkdir -p "$OUT/$VERSION" "$OUT/$chan"
cp "$TAR" "$OUT/$VERSION/$NAME.tar.gz"
cp "$M" "$OUT/$VERSION/release-manifest.json"; cp "$M.sig" "$OUT/$VERSION/release-manifest.json.sig"
# The channel pointer is replaced last and atomically per file.
if [ "$move_ptr" = 1 ]; then
  cp "$M" "$OUT/$chan/release-manifest.json.new"; cp "$M.sig" "$OUT/$chan/release-manifest.json.sig.new"
  mv -f "$OUT/$chan/release-manifest.json.new" "$OUT/$chan/release-manifest.json"
  mv -f "$OUT/$chan/release-manifest.json.sig.new" "$OUT/$chan/release-manifest.json.sig"
fi
cp "$PUBKEY" "$OUT/release-signing.pub"
cp "$here/bootstrap.sh" "$OUT/bootstrap.sh"
(cd "$OUT" && find . -type f ! -name SHA256SUMS | LC_ALL=C sort | sed 's#^\./##' | while read -r f; do echo "$(sha256sum "$f" | cut -d' ' -f1)  $f"; done > SHA256SUMS)

fpr="$(openssl pkey -pubin -in "$PUBKEY" -outform DER | sha256sum | cut -d' ' -f1)"
echo "published $VERSION ($chan) to $OUT"
echo "  signing key fingerprint : $fpr"
echo "  bootstrap.sh sha256     : $(sha256sum "$OUT/bootstrap.sh" | cut -d' ' -f1)"
echo "Owner command on the new server (replace HOST/PATH with where you upload $OUT):"
echo "  curl -fsSLo bootstrap.sh https://HOST/PATH/bootstrap.sh"
echo "  echo '$(sha256sum "$OUT/bootstrap.sh" | cut -d' ' -f1)  bootstrap.sh' | sha256sum -c -"
echo "  sudo bash bootstrap.sh --base https://HOST/PATH --version $VERSION --key-sha256 $fpr"
