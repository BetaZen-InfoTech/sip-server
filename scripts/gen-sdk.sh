#!/usr/bin/env bash
# Regenerates the SDK model files from the /v1 OpenAPI document (generated from the zod schemas the
# API itself parses with). Run it after changing apps/api/src/public-api/contract.ts or anything it
# imports; the test apps/api/test/public-api/openapi.spec.ts fails while the committed files are stale.
set -euo pipefail
cd "$(dirname "$0")/.."
npm --prefix apps/api run build
node apps/api/dist/cli.js sdk-generate \
  --out-ts sdk/typescript/src/types.gen.ts \
  --out-dart sdk/dart/lib/src/models.g.dart
