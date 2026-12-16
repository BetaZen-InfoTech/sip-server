#!/usr/bin/env bash
# Collects the files of one GitHub release (INS-14, ADR-141), the layout install.sh reads in online mode:
#
#   scripts/release-assets.sh --dist dist-release --version 0.9.1 --out assets/ [--pubkey release-signing.pub]
#
# Needs dist-release/betazen-sip-<v>.tar.gz and dist-release/betazen-sip-<v>/release-manifest.json
# (scripts/build-release.sh). When the manifest has a .sig next to it (scripts/sign-release.sh),
# --pubkey is required and the signature must verify with it; an unsigned release has no .sig and
# no public key among its files. Written to OUT (flat; every file is one release asset):
#
#   release-manifest.json          version, archive size and SHA-256, installer and bundle-list hashes
#   release-manifest.json.sig      only for a signed release
#   release-signing.pub            only for a signed release
#   betazen-sip-<v>.tar.gz         the release archive
#   install.sh                     the installer of this release (the same bytes as in the archive)
#   SHA256SUMS                     every file above
#
# Everything is checked before anything is written: signature, archive size and SHA-256, installer
# hash, release/MANIFEST hash, version. The private key is never needed here.
set -euo pipefail
DIST="dist-release"; VERSION=""; PUBKEY=""; OUT=""
die() { echo "release-assets: $*" >&2; exit 1; }
while [ "$#" -gt 0 ]; do
  case "$1" in
    --dist) DIST="${2:?}"; shift 2 ;;
    --version) VERSION="${2:?}"; shift 2 ;;
    --pubkey) PUBKEY="${2:?}"; shift 2 ;;
    --out) OUT="${2:?}"; shift 2 ;;
    -h|--help) sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done
[[ "$VERSION" =~ ^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || die "--version X.Y.Z is required"
[ -n "$OUT" ] || die "--out DIR is required"
NAME="betazen-sip-$VERSION"
M="$DIST/$NAME/release-manifest.json"; TAR="$DIST/$NAME.tar.gz"
for f in "$M" "$TAR"; do [ -f "$f" ] || die "missing file: $f"; done

SIGNED=0
if [ -f "$M.sig" ]; then
  SIGNED=1
  [ -f "$PUBKEY" ] || die "the manifest is signed: --pubkey FILE (Ed25519 public key, PEM) is required"
  openssl pkey -pubin -in "$PUBKEY" -noout -text 2>/dev/null | grep -q ED25519 || die "--pubkey must be an Ed25519 public key (PEM)"
  raw="$(mktemp)"; trap 'rm -f "$raw"' EXIT
  tr -d ' \r\n' < "$M.sig" | base64 -d > "$raw" 2>/dev/null || die "the signature is not base64"
  [ "$(stat -c %s "$raw")" -eq 64 ] || die "the signature is not 64 bytes"
  openssl pkeyutl -verify -pubin -inkey "$PUBKEY" -rawin -in "$M" -sigfile "$raw" >/dev/null 2>&1 \
    || die "the manifest signature does not verify with --pubkey (was it signed with another key, or changed after signing?)"
fi

mver="$(sed -n 's/^  "version": "\([0-9.]*\)",\{0,1\}$/\1/p' "$M" | head -1)"
abytes="$(sed -n 's/^    "bytes": \([0-9]\{1,10\}\),\{0,1\}$/\1/p' "$M" | head -1)"
asha="$(sed -n 's/^    "sha256": "\([0-9a-f]\{64\}\)",\{0,1\}$/\1/p' "$M" | head -1)"
isha="$(sed -n 's/^  "installerSha256": "\([0-9a-f]\{64\}\)",\{0,1\}$/\1/p' "$M" | head -1)"
bsha="$(sed -n 's/^  "bundleManifestSha256": "\([0-9a-f]\{64\}\)",\{0,1\}$/\1/p' "$M" | head -1)"
[ "$mver" = "$VERSION" ] || die "the manifest is for version '$mver'"
grep -q '^  "product": "betazen-sip-controller",\{0,1\}$' "$M" || die "the manifest is for another product"
[ -n "$abytes" ] && [ -n "$asha" ] && [ -n "$isha" ] && [ -n "$bsha" ] || die "the manifest lacks artifact size/sha256, installerSha256 or bundleManifestSha256 (rebuild with scripts/build-release.sh)"
[ "$(stat -c %s "$TAR")" -eq "$abytes" ] || die "tarball size differs from the manifest"
[ "$(sha256sum "$TAR" | cut -d' ' -f1)" = "$asha" ] || die "tarball SHA-256 differs from the manifest"
inst="$(mktemp)"; trap 'rm -f "${raw:-}" "$inst"' EXIT
tar --force-local -xzOf "$TAR" "$NAME/install.sh" > "$inst" || die "the tarball has no $NAME/install.sh"
[ "$(sha256sum "$inst" | cut -d' ' -f1)" = "$isha" ] || die "install.sh in the tarball differs from installerSha256"
[ "$(tar --force-local -xzOf "$TAR" "$NAME/release/MANIFEST" | sha256sum | cut -d' ' -f1)" = "$bsha" ] || die "release/MANIFEST in the tarball differs from bundleManifestSha256"

mkdir -p "$OUT"
[ -z "$(ls -A "$OUT")" ] || die "$OUT is not empty"
cp "$TAR" "$OUT/$NAME.tar.gz"
cp "$M" "$OUT/release-manifest.json"
cp "$inst" "$OUT/install.sh"
if [ "$SIGNED" = 1 ]; then
  cp "$M.sig" "$OUT/release-manifest.json.sig"
  cp "$PUBKEY" "$OUT/release-signing.pub"
fi
(cd "$OUT" && find . -type f ! -name SHA256SUMS | LC_ALL=C sort | sed 's#^\./##' | while read -r f; do echo "$(sha256sum "$f" | cut -d' ' -f1)  $f"; done > SHA256SUMS)

echo "release assets for $VERSION in $OUT ($([ "$SIGNED" = 1 ] && echo "signed, key fingerprint $(openssl pkey -pubin -in "$PUBKEY" -outform DER | sha256sum | cut -d' ' -f1)" || echo UNSIGNED))"
