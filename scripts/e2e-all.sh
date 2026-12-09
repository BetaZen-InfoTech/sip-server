#!/usr/bin/env bash
# Runs the browser suite on every Playwright project, one invocation per project.
# Each invocation starts a fresh local harness (e2e/local-server.cjs): the suite enrolls the owner
# on first visit, so projects cannot share one server in a single run.
# usage: bash scripts/e2e-all.sh [project...]   (default: all five)
set -uo pipefail
cd "$(dirname "$0")/.."
projects=("$@")
[ "${#projects[@]}" -gt 0 ] || projects=(chromium firefox webkit mobile-chrome mobile-safari)
failed=()
for p in "${projects[@]}"; do
  echo "=== $p"
  if ! npx playwright test -c e2e --project="$p"; then failed+=("$p"); fi
done
if [ "${#failed[@]}" -gt 0 ]; then echo "FAILED: ${failed[*]}" >&2; exit 1; fi
echo "all projects passed: ${projects[*]}"
