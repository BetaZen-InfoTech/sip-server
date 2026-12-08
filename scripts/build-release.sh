#!/usr/bin/env bash
# Builds dist-release/betazen-sip-<version>.tar.gz: install.sh + release/ (prebuilt API, admin
# panel, migrations, lockfile) + release/MANIFEST (SHA-256 of every bundled file).
# Production dependencies are installed on the server from the lockfile (npm ci --omit=dev).
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="$(node -p "require('./package.json').version")"
COMMIT="$(git rev-parse --short=12 HEAD 2>/dev/null || echo unknown)"
DIRTY="$(git status --porcelain 2>/dev/null | head -1)"
NAME="betazen-sip-$VERSION"
OUT="dist-release/$NAME"

echo "Building $NAME (commit $COMMIT${DIRTY:+, uncommitted changes})"
npm run build --workspace @betazen/api >/dev/null
npm run build --workspace @betazen/admin-web >/dev/null

rm -rf "$OUT" "dist-release/$NAME.tar.gz"
mkdir -p "$OUT/release/apps/api" "$OUT/release/apps/admin-web" "$OUT/release/database"
cp install.sh "$OUT/install.sh"
cp package.json package-lock.json "$OUT/release/"
cp apps/api/package.json "$OUT/release/apps/api/"
cp -r apps/api/dist "$OUT/release/apps/api/dist"
find "$OUT/release/apps/api/dist" -name '*.map' -delete
cp apps/admin-web/package.json "$OUT/release/apps/admin-web/"
cp -r database/migrations "$OUT/release/database/migrations"
cp -r apps/admin-web/dist "$OUT/release/web"

# Nothing that looks like a secret or local state may ship.
if find "$OUT" \( -name '*.env' -o -name '*.key' -o -name '*.pem' -o -name '.data' \) | grep -q .; then
  echo "refusing to package: secret-like files found" >&2; exit 1
fi

{
  echo "version $VERSION"
  echo "commit $COMMIT${DIRTY:+-dirty}"
  echo "built $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  (cd "$OUT/release" && find . -type f ! -name MANIFEST | LC_ALL=C sort | sed 's#^\./##' | while read -r f; do
    echo "file $(sha256sum "$f" | cut -d' ' -f1)  $f"
  done)
} > "$OUT/release/MANIFEST"

tar -C dist-release -czf "dist-release/$NAME.tar.gz" "$NAME"
(cd dist-release && sha256sum "$NAME.tar.gz" > "$NAME.tar.gz.sha256")
echo "dist-release/$NAME.tar.gz"
cat "dist-release/$NAME.tar.gz.sha256"
