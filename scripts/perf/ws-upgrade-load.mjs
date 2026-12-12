#!/usr/bin/env node
// WebSocket upgrade load through nginx for /rtc/ws with single-use tickets (ADR-59). Dependency-free (raw TLS + HTTP upgrade).
//
//   BZ_PERF_ACK=dev-server-only BZ_PERF_CLIENT_ID=... BZ_PERF_CLIENT_SECRET=... \
//     node scripts/perf/ws-upgrade-load.mjs --target https://sip-api.example.com --wss-host rtc.example.com --count 500 --rate 50
//
// Phase 1: N ticketed upgrades (one ticket per connection from POST /v1/webrtc/ws-ticket); measures ticket + upgrade latency; closes at once.
// Phase 2 (--lockout): 12 upgrades with invalid tickets: expects 401 x10 and then 403 (the address is locked for 15 minutes!).
//          Run it from an address you can afford to lock out.
import { writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import https from 'node:https';
import tls from 'node:tls';
import { generatorHealth, guardTarget, parseArgs, printTable, sleep, summarize, fail } from './common.mjs';

const args = parseArgs(process.argv.slice(2), { count: '200', rate: '25' });
const count = Number(args.count);
const rate = Number(args.rate);
const { host } = await guardTarget(args.target, { local: Boolean(args.local), what: `WebSocket upgrade load (${count} upgrades at ${rate}/s${args.lockout ? ', then the lockout check' : ''})` });
const base = new URL(args.target.startsWith('http') ? args.target : `https://${args.target}`);
const wssHost = args.wssHost ?? base.hostname;
const clientId = process.env.BZ_PERF_CLIENT_ID;
const clientSecret = process.env.BZ_PERF_CLIENT_SECRET;
if (!clientId || !clientSecret) fail('set BZ_PERF_CLIENT_ID and BZ_PERF_CLIENT_SECRET');
const agent = new https.Agent({ keepAlive: true, rejectUnauthorized: !args.insecure });

function api(method, path, body, token) {
  return new Promise((resolve) => {
    const payload = body ? JSON.stringify(body) : null;
    const t0 = performance.now();
    const req = https.request({ agent, host: base.hostname, port: base.port || 443, method, path, headers: { Accept: 'application/json', ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) } }, (res) => {
      const c = [];
      res.on('data', (d) => c.push(d));
      res.on('end', () => resolve({ status: res.statusCode, ms: performance.now() - t0, json: (() => { try { return JSON.parse(Buffer.concat(c).toString('utf8')); } catch { return null; } })() }));
    });
    req.on('error', () => resolve({ status: 0, ms: performance.now() - t0, json: null }));
    if (payload) req.write(payload);
    req.end();
  });
}

/** One WebSocket upgrade by hand; resolves with the HTTP status of the handshake and the time it took. */
function upgrade(ticket) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const sock = tls.connect({ host: wssHost, port: Number(args.wssPort ?? 443), servername: wssHost, rejectUnauthorized: !args.insecure }, () => {
      sock.write(`GET /rtc/ws?bzt=${encodeURIComponent(ticket)} HTTP/1.1\r\nHost: ${wssHost}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: sip\r\nOrigin: https://${wssHost}\r\n\r\n`);
    });
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      if (buf.includes('\r\n\r\n')) {
        const m = /^HTTP\/1\.1 (\d{3})/.exec(buf);
        sock.destroy();
        resolve({ status: m ? Number(m[1]) : 0, ms: performance.now() - t0 });
      }
    });
    sock.setTimeout(10000, () => sock.destroy());
    sock.on('error', () => resolve({ status: 0, ms: performance.now() - t0 }));
    sock.on('close', () => resolve({ status: 0, ms: performance.now() - t0 }));
  });
}

const tok = await api('POST', '/v1/auth/token', { grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret });
if (tok.status !== 200) fail(`token request answered ${tok.status}`);
const token = tok.json.access_token;
const va = await api('GET', '/v1/voice-accounts?limit=200', null, token);
const accounts = (va.json?.items ?? []).filter((v) => v.webrtc && v.enabled && v.state === 'active').map((v) => v.id);
if (!accounts.length) fail('the application has no active WebRTC voice account');

const ticketMs = [];
const upgradeMs = [];
const statuses = new Map();
const gap = 1000 / rate;
for (let i = 0; i < count; i++) {
  const t = performance.now();
  const tk = await api('POST', '/v1/webrtc/ws-ticket', { voiceAccountId: accounts[i % accounts.length] }, token);
  ticketMs.push(tk.ms);
  if (tk.status !== 200) {
    statuses.set(`ticket:${tk.status}`, (statuses.get(`ticket:${tk.status}`) ?? 0) + 1);
    continue;
  }
  const u = await upgrade(tk.json.ticket);
  upgradeMs.push(u.ms);
  statuses.set(u.status, (statuses.get(u.status) ?? 0) + 1);
  await sleep(Math.max(0, gap - (performance.now() - t)));
}
const rows = [
  { phase: 'ticket (API)', ...summarize(ticketMs) },
  { phase: 'upgrade (nginx auth_request + Asterisk)', ...summarize(upgradeMs), ...Object.fromEntries([...statuses].map(([k, v]) => [`http_${k}`, v])) },
];
printTable(rows.map((r) => ({ ...r, ...generatorHealth() })));
process.stdout.write('\nExpected: every upgrade answers 101 (Switching Protocols). Anything else is a failure to investigate.\n');

let lockout = null;
if (args.lockout) {
  const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await upgrade(`bzw_${randomBytes(32).toString('base64url')}`)).status);
  lockout = codes;
  process.stdout.write(`\nInvalid tickets: ${codes.join(' ')}\nExpected: ten 401 followed by 403 (locked for 15 minutes). ${codes.slice(0, 10).every((c) => c === 401) && codes.slice(10).every((c) => c === 403) ? 'OK' : 'UNEXPECTED'}\n`);
}
if (args.json) writeFileSync(args.json, JSON.stringify({ at: new Date().toISOString(), host, count, rate, rows, lockout }, null, 2));
agent.destroy();
