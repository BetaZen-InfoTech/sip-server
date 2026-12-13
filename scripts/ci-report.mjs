#!/usr/bin/env node
/**
 * CI only: turns a jest or Playwright JSON result into one GitHub annotation, so a failed run says which tests
 * failed and why without opening the log. usage: node scripts/ci-report.mjs <jest|playwright> <result.json> <label>
 */
import { readFileSync } from 'node:fs';

const [kind, file, label] = process.argv.slice(2);
// eslint-disable-next-line no-control-regex
const plain = (s) => String(s ?? '').replace(/\x1b\[[0-9;]*m/g, '');
const escape = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const head = (s, lines = 14) => plain(s).split('\n').slice(0, lines).join('\n').slice(0, 1500);

let result;
try {
  result = JSON.parse(readFileSync(file, 'utf8'));
} catch (err) {
  console.log(`::error title=${label}::no result file (${err instanceof Error ? err.message : err}): the run ended before it could report`);
  process.exit(0);
}

const failures = [];
let totals;
if (kind === 'jest') {
  totals = `${result.numPassedTests} passed, ${result.numFailedTests} failed, ${result.numPendingTests} skipped; files: ${result.numPassedTestSuites} passed, ${result.numFailedTestSuites} failed`;
  for (const suite of result.testResults) {
    if (suite.status === 'passed') continue;
    const name = suite.name.replace(/\\/g, '/').split('/apps/api/').pop();
    const failed = suite.assertionResults.filter((a) => a.status === 'failed');
    for (const a of failed) failures.push(`${name} > ${a.fullName}\n${head(a.failureMessages[0])}`);
    if (failed.length === 0 && suite.message) failures.push(`${name} (file failed)\n${head(suite.message)}`);
  }
} else {
  const s = result.stats;
  totals = `${s.expected} passed, ${s.unexpected} failed, ${s.flaky} flaky, ${s.skipped} skipped`;
  for (const e of result.errors ?? []) failures.push(head(e.message));
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      if (spec.ok) continue;
      const run = spec.tests.flatMap((t) => t.results).find((r) => r.error);
      failures.push(`${spec.file}:${spec.line} ${spec.title}\n${head((run?.errors ?? [run?.error]).map((e) => `${e?.message ?? ''}\n${e?.location ? `at line ${e.location.line}` : ''}`).join('\n'), 24)}`);
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of result.suites ?? []) walk(suite);
}
const level = failures.length ? 'error' : 'notice';
console.log(`::${level} title=${label}::${escape([totals, ...failures].join('\n\n').slice(0, 30_000))}`);
