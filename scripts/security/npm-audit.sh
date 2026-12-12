#!/usr/bin/env bash
# Phase 13 (SEC-30): npm audit of the production dependencies with documented exceptions.
#
#   bash scripts/security/npm-audit.sh            # needs registry access (npm audit contacts the npm registry)
#   bash scripts/security/npm-audit.sh --offline-self-test   # checks the exception file and the report logic without the network
#
# Prints a table (package, severity, advisory, fix available), compares it with docs/security/npm-audit-exceptions.json
# and exits non-zero when a high or critical advisory is neither listed nor still inside its expiry date.
# It writes nothing into the repository. Record the result (date, counts, exceptions used) in docs/TESTING.md.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
EXC="$ROOT/docs/security/npm-audit-exceptions.json"
command -v node >/dev/null || { echo "node is required" >&2; exit 2; }
[ -f "$EXC" ] || { echo "exception file $EXC is missing" >&2; exit 2; }

if [ "${1:-}" = "--offline-self-test" ]; then
  RAW='{"vulnerabilities":{"left-pad":{"name":"left-pad","severity":"high","via":[{"source":1,"name":"left-pad","title":"x","url":"https://github.com/advisories/GHSA-aaaa-bbbb-cccc","severity":"high"}],"fixAvailable":true},"leaf":{"name":"leaf","severity":"moderate","via":["left-pad"],"fixAvailable":false}},"metadata":{"vulnerabilities":{"high":1,"moderate":1}}}'
else
  cd "$ROOT"
  # npm audit exits non-zero when it finds something; the JSON is what matters.
  RAW="$(npm audit --omit=dev --json 2>/dev/null || true)"
  [ -n "$RAW" ] || { echo "npm audit returned nothing: no registry access?" >&2; exit 2; }
fi

AUDIT_JSON="$RAW" EXC_FILE="$EXC" SELF_TEST="${1:-}" node --input-type=module -e '
import { readFileSync } from "node:fs";
const audit = JSON.parse(process.env.AUDIT_JSON);
if (audit.error) { console.error("npm audit failed: " + (audit.error.summary ?? audit.error.code)); process.exit(2); }
const exc = JSON.parse(readFileSync(process.env.EXC_FILE, "utf8")).advisories ?? [];
const today = new Date().toISOString().slice(0, 10);
const rows = [];
for (const [name, v] of Object.entries(audit.vulnerabilities ?? {})) {
  const direct = (v.via ?? []).filter((x) => typeof x === "object");
  if (!direct.length) rows.push({ package: name, severity: v.severity, advisory: "(via " + (v.via ?? []).join(", ") + ")", fix: v.fixAvailable ? "yes" : "no" });
  for (const a of direct) rows.push({ package: name, severity: a.severity ?? v.severity, advisory: (/GHSA-[a-z0-9-]+/i.exec(a.url ?? "") ?? [String(a.source)])[0], fix: v.fixAvailable ? "yes" : "no", title: a.title });
}
const order = { critical: 0, high: 1, moderate: 2, low: 3, info: 4 };
rows.sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9) || a.package.localeCompare(b.package));
const failing = [];
for (const r of rows) {
  const e = exc.find((x) => x.id === r.advisory && (!x.package || x.package === r.package));
  r.exception = e ? (e.expires >= today ? "yes (until " + e.expires + ")" : "EXPIRED " + e.expires) : "-";
  if ((r.severity === "high" || r.severity === "critical") && !(e && e.expires >= today) && !r.advisory.startsWith("(via")) failing.push(r);
}
const cols = ["package", "severity", "advisory", "fix", "exception"];
const w = Object.fromEntries(cols.map((c) => [c, Math.max(c.length, ...rows.map((r) => String(r[c] ?? "").length))]));
const line = (r) => cols.map((c) => String(r[c] ?? "").padEnd(w[c])).join("  ");
console.log(line(Object.fromEntries(cols.map((c) => [c, c]))));
for (const r of rows) console.log(line(r));
const unusedExceptions = exc.filter((x) => !rows.some((r) => r.advisory === x.id));
if (unusedExceptions.length) console.log("\nException entries that no longer match an advisory (remove them): " + unusedExceptions.map((x) => x.id).join(", "));
console.log("\n" + rows.length + " finding(s); " + failing.length + " high/critical without a valid exception.");
if (process.env.SELF_TEST) { if (failing.length !== 1 || failing[0].advisory !== "GHSA-aaaa-bbbb-cccc") { console.error("self test failed"); process.exit(1); } console.log("self test ok"); process.exit(0); }
process.exit(failing.length ? 1 : 0);
'
