#!/usr/bin/env node
// API load test for the /v1 application API (Phase 13, TST-06). Dependency-free: node:https with keep-alive.
//
//   BZ_PERF_ACK=dev-server-only BZ_PERF_CLIENT_ID=... BZ_PERF_CLIENT_SECRET=... \
//     node scripts/perf/api-load.mjs --target https://sip-api.example.com --scenario me --concurrency 20 --duration 30 --rate 200
//
// Scenarios: me | calls-list | webrtc-session | ws-ticket | token
//   me              GET /v1/me
//   calls-list      GET /v1/calls?limit=50
//   webrtc-session  POST /v1/webrtc/session, rotating over the application's WebRTC voice accounts (per-account limit)
//   ws-ticket       POST /v1/webrtc/ws-ticket, rotating over the same accounts
//   token           POST /v1/auth/token until the rate limit answers 429: verifies the limit, not throughput
// Credentials come from the environment only (never argv, never printed). Output: a table and, with --json FILE, a JSON file.
import { writeFileSync } from 'node:fs';
import https from 'node:https';
import { generatorHealth, guardTarget, parseArgs, printTable, sleep, summarize, fail } from './common.mjs';

const args = parseArgs(process.argv.slice(2), { scenario: 'me', concurrency: '10', duration: '30', rate: '0' });
const concurrency = Math.max(1, Number(args.concurrency));
const durationMs = Math.max(1, Number(args.duration)) * 1000;
const rate = Number(args.rate); // total requests per second across workers; 0 = as fast as possible
const SCENARIOS = ['me', 'calls-list', 'webrtc-session', 'ws-ticket', 'token'];
if (!SCENARIOS.includes(args.scenario)) fail(`--scenario must be one of ${SCENARIOS.join(', ')}`);

const { host } = await guardTarget(args.target, { local: Boolean(args.local), what: `API load test "${args.scenario}" (${concurrency} workers, ${args.duration} s, rate ${rate || 'unbounded'}/s)` });
const base = new URL(args.target.startsWith('http') ? args.target : `https://${args.target}`);
const agent = new https.Agent({ keepAlive: true, maxSockets: concurrency, rejectUnauthorized: !args.insecure });

function request(method, path, { token, body, headers = {} } = {}) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = https.request(
      { agent, host: base.hostname, port: base.port || 443, method, path, headers: { Accept: 'application/json', ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, ms: performance.now() - t0, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.setTimeout(15000, () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ status: 0, ms: performance.now() - t0, body: '', error: e.code ?? e.message }));
    if (payload) req.write(payload);
    req.end();
  });
}

const clientId = process.env.BZ_PERF_CLIENT_ID;
const clientSecret = process.env.BZ_PERF_CLIENT_SECRET;
if (!clientId || !clientSecret) fail('set BZ_PERF_CLIENT_ID and BZ_PERF_CLIENT_SECRET (an application of the development server)');

async function getToken() {
  const r = await request('POST', '/v1/auth/token', { body: { grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret } });
  if (r.status !== 200) fail(`token request answered ${r.status}`);
  return JSON.parse(r.body).access_token;
}

let token = args.scenario === 'token' ? null : await getToken();
let accounts = [];
if (args.scenario === 'webrtc-session' || args.scenario === 'ws-ticket') {
  const r = await request('GET', '/v1/voice-accounts?limit=200', { token });
  if (r.status !== 200) fail(`cannot list voice accounts (${r.status}); the application needs the sip:endpoints scope`);
  accounts = JSON.parse(r.body).items.filter((v) => v.webrtc && v.enabled && v.state === 'active').map((v) => v.id);
  if (!accounts.length) fail('the application has no active WebRTC voice account; create some in the panel first');
  process.stdout.write(`Rotating over ${accounts.length} WebRTC voice account(s).\n`);
}

let n = 0;
function one() {
  const i = n++;
  switch (args.scenario) {
    case 'me':
      return request('GET', '/v1/me', { token });
    case 'calls-list':
      return request('GET', '/v1/calls?limit=50', { token });
    case 'webrtc-session':
      return request('POST', '/v1/webrtc/session', { token, body: { voiceAccountId: accounts[i % accounts.length] } });
    case 'ws-ticket':
      return request('POST', '/v1/webrtc/ws-ticket', { token, body: { voiceAccountId: accounts[i % accounts.length] } });
    default:
      return request('POST', '/v1/auth/token', { body: { grant_type: 'client_credentials', client_id: clientId, client_secret: 'x'.repeat(10) } });
  }
}

const latencies = [];
const statuses = new Map();
let firstLimited = null;
const started = performance.now();
const spacing = rate > 0 ? (concurrency / rate) * 1000 : 0;

async function worker() {
  while (performance.now() - started < durationMs) {
    const t = performance.now();
    const r = await one();
    latencies.push(r.ms);
    const key = r.status || r.error;
    statuses.set(key, (statuses.get(key) ?? 0) + 1);
    if (r.status === 429 && firstLimited === null) firstLimited = n;
    if (args.scenario === 'token' && r.status === 429) break; // the limit engaged: that is the result
    if (spacing) await sleep(Math.max(0, spacing - (performance.now() - t)));
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
const elapsed = (performance.now() - started) / 1000;
const ok = [...statuses].filter(([k]) => k >= 200 && k < 300).reduce((a, [, v]) => a + v, 0);
const row = {
  scenario: args.scenario,
  host,
  rps: Math.round((latencies.length / elapsed) * 10) / 10,
  ...summarize(latencies),
  ok,
  http429: statuses.get(429) ?? 0,
  errors: [...statuses].filter(([k]) => !(k >= 200 && k < 300) && k !== 429).map(([k, v]) => `${k}:${v}`).join(' ') || '0',
  firstLimitedAtRequest: firstLimited ?? '-',
  ...generatorHealth(),
};
printTable([row]);
if (args.scenario === 'token') process.stdout.write(firstLimited ? `\nThe token limiter answered 429 after ${firstLimited} requests (expected: the nginx betazen_auth budget or the API limiter).\n` : '\nNo 429 within the run: the token limiter did not engage. Investigate before going live.\n');
if (args.json) writeFileSync(args.json, JSON.stringify({ at: new Date().toISOString(), args: { scenario: args.scenario, concurrency, duration: durationMs / 1000, rate }, result: row }, null, 2));
agent.destroy();
