// Shared helpers of the Phase 13 performance scripts (no dependencies, Node 22+).
// NEVER run these against production or against a host that is not yours: they generate load.
import dns from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * Addresses that are never a valid target (for example a production server of another product).
 * Comma-separated in BZ_PERF_FORBIDDEN_HOSTS; kept out of the repository on purpose.
 */
export const FORBIDDEN_IPS = new Set(
  (process.env.BZ_PERF_FORBIDDEN_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

export function parseArgs(argv, defaults = {}) {
  const out = { ...defaults, _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      out._.push(a);
      continue;
    }
    const [k, inline] = a.slice(2).split('=');
    const key = k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (inline !== undefined) out[key] = inline;
    else if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) out[key] = true;
    else out[key] = argv[++i];
  }
  return out;
}

export function fail(message) {
  process.stderr.write(`perf: ${message}\n`);
  process.exit(2);
}

/**
 * Refuses everything but an explicit, acknowledged development target.
 * Needs --target https://host (or sip:host / host for SIPp wrappers), BZ_PERF_ACK=dev-server-only,
 * never the production IP (also not through DNS) and never localhost unless --local is given.
 */
export async function guardTarget(target, { local = false, waitMs = 5000, what = 'load test' } = {}) {
  if (process.env.BZ_PERF_ACK !== 'dev-server-only') fail('set BZ_PERF_ACK=dev-server-only to confirm that the target is a development server you own');
  if (!target || typeof target !== 'string') fail('--target is required (https://host, sip:host or host)');
  let host = target.replace(/^(https?|wss?|sips?):(\/\/)?/, '').split(/[/:?#]/)[0];
  if (target.startsWith('[')) host = target.slice(1, target.indexOf(']'));
  if (!host) fail('cannot read a host from --target');
  const loopback = host === 'localhost' || host === '::1' || /^127\./.test(host);
  if (loopback && !local) fail('refusing localhost: pass --local when you really mean to load a local instance');
  const addrs = isIP(host) ? [host] : await dns.lookup(host, { all: true }).then((r) => r.map((x) => x.address)).catch(() => []);
  if (!addrs.length && !loopback) fail(`cannot resolve ${host}`);
  for (const a of addrs) if (FORBIDDEN_IPS.has(a)) fail(`refusing ${host}: it resolves to ${a}, a production server of another product`);
  process.stdout.write(`\nPlan: ${what} against ${host} (${addrs.join(', ') || 'loopback'}).\nPress Ctrl+C within ${Math.round(waitMs / 1000)} s to abort.\n\n`);
  await new Promise((r) => setTimeout(r, waitMs));
  return { host, addrs };
}

export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

export function summarize(latenciesMs, extra = {}) {
  const s = [...latenciesMs].sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  const r = (x) => (x === null ? null : Math.round(x * 100) / 100);
  return { count: s.length, mean: r(s.length ? sum / s.length : null), p50: r(percentile(s, 50)), p95: r(percentile(s, 95)), p99: r(percentile(s, 99)), max: r(s.at(-1) ?? null), ...extra };
}

export function printTable(rows) {
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const width = Object.fromEntries(cols.map((c) => [c, Math.max(c.length, ...rows.map((r) => String(r[c] ?? '').length))]));
  const line = (r) => cols.map((c) => String(r[c] ?? '').padEnd(width[c])).join('  ');
  process.stdout.write(`${line(Object.fromEntries(cols.map((c) => [c, c])))}\n${cols.map((c) => '-'.repeat(width[c])).join('  ')}\n${rows.map(line).join('\n')}\n`);
}

/** Event-loop delay and memory of THIS process (the load generator) so a slow generator is not mistaken for a slow server. */
export function generatorHealth() {
  const m = process.memoryUsage();
  return { generatorRssMb: Math.round(m.rss / 1048576), generatorHeapMb: Math.round(m.heapUsed / 1048576) };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
