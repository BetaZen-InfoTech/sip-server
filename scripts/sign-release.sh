#!/usr/bin/env bash
# Signs a release manifest with an Ed25519 private key (PEM). The signature is the raw 64 bytes,
# base64, in <manifest>.sig, which is what the Update Center and bz-helper verify against the
# public key pinned on the server (sudo bash install.sh --release-key=FILE).
#
#   scripts/sign-release.sh dist-release/release-manifest.json /secure/place/release-ed25519.pem
#
# Generate a key pair once (keep the private key offline, publish only the public key):
#   openssl genpkey -algorithm ed25519 -out release-ed25519.pem
#   openssl pkey -in release-ed25519.pem -pubout -out release-signing.pub
#
# The key is never printed and never passed on a command line other than as a file path.
set -euo pipefail
[ "$#" -eq 2 ] || { echo "usage: $0 <release-manifest.json> <ed25519-private-key.pem>" >&2; exit 64; }
MANIFEST="$1"; KEY="$2"
[ -f "$MANIFEST" ] || { echo "manifest not found: $MANIFEST" >&2; exit 66; }
[ -f "$KEY" ] || { echo "private key not found: $KEY" >&2; exit 66; }
openssl pkey -in "$KEY" -noout -text 2>/dev/null | grep -q 'ED25519' || { echo "the key must be an Ed25519 private key (PEM)" >&2; exit 65; }
openssl pkeyutl -sign -rawin -inkey "$KEY" -in "$MANIFEST" | base64 -w0 > "$MANIFEST.sig"
# Verify what was just made against the matching public key.
PUB="$(mktemp)"; trap 'rm -f "$PUB" "$PUB.bin"' EXIT
openssl pkey -in "$KEY" -pubout -out "$PUB"
base64 -d < "$MANIFEST.sig" > "$PUB.bin"
openssl pkeyutl -verify -pubin -inkey "$PUB" -rawin -in "$MANIFEST" -sigfile "$PUB.bin" >/dev/null
echo "signed: $MANIFEST.sig (key fingerprint sha256 $(openssl pkey -in "$KEY" -pubout -outform DER | sha256sum | cut -d' ' -f1))"
