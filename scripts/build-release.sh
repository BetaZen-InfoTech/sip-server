#!/usr/bin/env bash
# Builds dist-release/betazen-sip-<version>.tar.gz: install.sh + release/ (prebuilt API with its
# schema migrations, admin panel, lockfile) + release/MANIFEST (SHA-256 of every bundled file).
# Production dependencies are installed on the server from the lockfile (npm ci --omit=dev).
set -euo pipefail
cd "$(dirname "$0")/.."

# Release metadata (channel, upgrade floor, irreversible migrations): scripts/release.env supplies
# what the environment does not set.
if [ -f scripts/release.env ]; then
  while IFS='=' read -r k v; do
    case "$k" in
      CHANNEL|MIN_UPGRADE_FROM|IRREVERSIBLE_MIGRATIONS|DISRUPTIVE|RESTARTS_ASTERISK|ROLLBACK_NOTES) [ -n "${!k+x}" ] || export "$k=$v" ;;
    esac
  done < <(grep -E '^[A-Z_]+=' scripts/release.env | tr -d '\r')
fi

VERSION="$(node -p "require('./package.json').version")"
COMMIT="$(git rev-parse --short=12 HEAD 2>/dev/null || echo unknown)"
DIRTY="$(git status --porcelain 2>/dev/null | head -1)"
NAME="betazen-sip-$VERSION"
OUT="dist-release/$NAME"

echo "Building $NAME (commit $COMMIT${DIRTY:+, uncommitted changes})"
npm run build --workspace @betazen/api >/dev/null
npm run build --workspace @betazen/admin-web >/dev/null

# Scripts edited on Windows can carry CRLF line endings even though git stores them as LF;
# bash on the server then fails on the first line. Refuse to package them.
for f in install.sh deploy/bz-helper; do
  if [ "$(tr -cd '\r' < "$f" | wc -c)" -ne 0 ]; then
    echo "refusing to package: $f has CRLF line endings (fix: sed -i 's/\r\$//' $f)" >&2; exit 1
  fi
done

rm -rf "$OUT" "dist-release/$NAME.tar.gz"
mkdir -p "$OUT/release/apps/api" "$OUT/release/apps/admin-web"
cp install.sh "$OUT/install.sh"
cp package.json package-lock.json "$OUT/release/"
cp apps/api/package.json "$OUT/release/apps/api/"
cp -r apps/api/dist "$OUT/release/apps/api/dist"
find "$OUT/release/apps/api/dist" -name '*.map' -delete
cp apps/admin-web/package.json "$OUT/release/apps/admin-web/"
cp -r apps/admin-web/dist "$OUT/release/web"
# Root helper for the privileged agent (installed to /usr/lib/betazen-sip/helpers by install.sh).
mkdir -p "$OUT/release/deploy"
cp deploy/bz-helper "$OUT/release/deploy/bz-helper"

# Nothing that looks like a secret or local state may ship.
if find "$OUT" \( -name '*.env' -o -name '*.key' -o -name '*.pem' -o -name '.data' \) | grep -q .; then
  echo "refusing to package: secret-like files found" >&2; exit 1
fi

{
  echo "version $VERSION"
  echo "commit $COMMIT${DIRTY:+-dirty}"
  echo "built $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  (cd "$OUT/release" && find . -type f ! -name MANIFEST | LC_ALL=C sort | sed 's#^\./##' | xargs -d '\n' sha256sum | sed -E 's/^([0-9a-f]{64}) [ *]/file \1  /')
} > "$OUT/release/MANIFEST"

tar -C dist-release -czf "dist-release/$NAME.tar.gz" "$NAME"
(cd dist-release && sha256sum "$NAME.tar.gz" > "$NAME.tar.gz.sha256")
echo "dist-release/$NAME.tar.gz"
cat "dist-release/$NAME.tar.gz.sha256"

# ---- Phase 12 (ADR-50): unsigned release manifest for the Update Center. Review it, then sign it
# with scripts/sign-release.sh (the signing key stays with the owner, never on this machine's repo).
# Tunables: CHANNEL (stable|beta), MIN_UPGRADE_FROM, DISRUPTIVE, RESTARTS_ASTERISK, IRREVERSIBLE_MIGRATIONS
# (comma list), ROLLBACK_NOTES.
node - "$VERSION" "$NAME" <<'NODE'
const fs = require('fs');
const { createHash } = require('crypto');
const [version, name] = process.argv.slice(2);
const sha = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const tar = `dist-release/${name}.tar.gz`;
const { MIGRATIONS } = require(process.cwd() + '/apps/api/dist/database/migrations.js');
let changelog = '';
try {
  const c = fs.readFileSync('CHANGELOG.md', 'utf8');
  const i = c.search(/^## /m);
  const j = c.slice(i + 3).search(/^## /m);
  changelog = (j < 0 ? c.slice(i) : c.slice(i, i + 3 + j)).trim().slice(0, 60000);
} catch {}
const list = (s) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : []);
const manifest = {
  schema: 1,
  product: 'betazen-sip-controller',
  version,
  channel: process.env.CHANNEL === 'beta' ? 'beta' : 'stable',
  publishedAt: new Date().toISOString(),
  minUpgradeFrom: process.env.MIN_UPGRADE_FROM || '0.6.0',
  os: ['ubuntu-24.04'],
  arch: ['x86_64'],
  artifact: { file: `${name}.tar.gz`, bytes: fs.statSync(tar).size, sha256: sha(tar) },
  installerSha256: sha(`dist-release/${name}/install.sh`),
  // INS-11: install.sh checks release/MANIFEST against this value when the signed manifest sits next to it.
  bundleManifestSha256: sha(`dist-release/${name}/release/MANIFEST`),
  migrations: MIGRATIONS.map((m) => m.id),
  irreversibleMigrations: list(process.env.IRREVERSIBLE_MIGRATIONS),
  disruptive: process.env.DISRUPTIVE === 'true',
  restartsAsterisk: process.env.RESTARTS_ASTERISK === 'true',
  changelog,
  rollbackNotes: process.env.ROLLBACK_NOTES || '',
};
// One manifest per version, next to the build tree (not inside the tarball, which is already made).
// scripts/sign-release.sh signs it; scripts/publish-release.sh publishes it.
const body = JSON.stringify(manifest, null, 2) + '\n';
fs.writeFileSync(`dist-release/${name}/release-manifest.json`, body);
fs.writeFileSync('dist-release/release-manifest.json', body); // same bytes, the path older docs name
console.log(`dist-release/${name}/release-manifest.json (UNSIGNED: sign with scripts/sign-release.sh)`);
NODE
