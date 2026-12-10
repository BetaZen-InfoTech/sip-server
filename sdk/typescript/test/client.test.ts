import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BetaZenApiError, BetaZenClient } from '../src/client.ts';
import { connectEvents, type WebSocketLike } from '../src/events.ts';

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

async function stub(handler: (req: Seen, n: number, res: ServerResponse) => void) {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const s = { method: req.method!, url: req.url!, headers: req.headers, body };
      seen.push(s);
      if (s.url === '/v1/auth/token') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ access_token: `tok${seen.filter((x) => x.url === '/v1/auth/token').length}`, token_type: 'Bearer', expires_in: 3600 }));
        return;
      }
      handler(s, seen.filter((x) => x.url !== '/v1/auth/token').length, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { seen, baseUrl, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};

test('fetches one token, reuses it, and sends it as a bearer', async () => {
  const s = await stub((_r, _n, res) => json(res, 200, { items: [], nextCursor: null }));
  try {
    const c = new BetaZenClient({ baseUrl: s.baseUrl, clientId: 'id', clientSecret: 'sec' });
    await c.voiceAccounts.list({ limit: 5 });
    await c.dids.list();
    assert.equal(s.seen.filter((x) => x.url === '/v1/auth/token').length, 1);
    assert.equal(s.seen[1]!.headers.authorization, 'Bearer tok1');
    assert.equal(s.seen[1]!.url, '/v1/voice-accounts?limit=5');
  } finally {
    await s.close();
  }
});

test('refreshes the token inside the last 60 seconds', async () => {
  const s = await stub((_r, _n, res) => json(res, 200, { ok: true }));
  try {
    let t = 1_000_000;
    const c = new BetaZenClient({ baseUrl: s.baseUrl, clientId: 'id', clientSecret: 'sec', now: () => t });
    await c.me();
    t += 3_600_000 - 61_000;
    await c.me();
    assert.equal(s.seen.filter((x) => x.url === '/v1/auth/token').length, 1);
    t += 2_000;
    await c.me();
    assert.equal(s.seen.filter((x) => x.url === '/v1/auth/token').length, 2);
  } finally {
    await s.close();
  }
});

test('POST carries an Idempotency-Key that retries reuse; 429 honours Retry-After', async () => {
  const sleeps: number[] = [];
  const s = await stub((_r, n, res) => (n < 3 ? json(res, 429, { error: { code: 'rate_limited', message: 'slow down' } }, { 'retry-after': '2' }) : json(res, 202, { id: 'c1' })));
  try {
    const c = new BetaZenClient({ baseUrl: s.baseUrl, clientId: 'id', clientSecret: 'sec', sleep: async (ms) => void sleeps.push(ms) });
    const out = await c.calls.create({ voiceAccountId: "v", destination: '+911234567890' } as never);
    assert.deepEqual(out, { id: 'c1' });
    const posts = s.seen.filter((x) => x.url === '/v1/calls');
    assert.equal(posts.length, 3);
    assert.ok(posts[0]!.headers['idempotency-key']);
    assert.equal(new Set(posts.map((p) => p.headers['idempotency-key'])).size, 1);
    assert.deepEqual(sleeps, [2000, 2000]);
  } finally {
    await s.close();
  }
});

test('gives up after maxRetries and throws a typed error', async () => {
  const s = await stub((_r, _n, res) => json(res, 503, { error: { code: 'unavailable', message: 'busy' }, requestId: 'r9' }));
  try {
    const c = new BetaZenClient({ baseUrl: s.baseUrl, clientId: 'id', clientSecret: 'sec', sleep: async () => {} });
    await assert.rejects(c.me(), (e: unknown) => e instanceof BetaZenApiError && e.status === 503 && e.code === 'unavailable' && e.requestId === 'r9');
    assert.equal(s.seen.filter((x) => x.url === '/v1/me').length, 3);
  } finally {
    await s.close();
  }
});

test('validation errors expose fields; GET sends no idempotency key', async () => {
  const s = await stub((_r, _n, res) => json(res, 422, { error: { code: 'validation_failed', message: 'bad', fields: [{ path: 'extension', message: 'out of range' }] } }));
  try {
    const c = new BetaZenClient({ baseUrl: s.baseUrl, clientId: 'id', clientSecret: 'sec' });
    await assert.rejects(c.voiceAccounts.create({} as never), (e: unknown) => e instanceof BetaZenApiError && e.fields[0]?.path === 'extension');
    await assert.rejects(c.tenants.get('x'));
    assert.equal(s.seen.find((x) => x.method === 'GET' && x.url.startsWith('/v1/tenants'))!.headers['idempotency-key'], undefined);
  } finally {
    await s.close();
  }
});

class FakeSocket implements WebSocketLike {
  static all: FakeSocket[] = [];
  onopen: WebSocketLike['onopen'] = null;
  onmessage: WebSocketLike['onmessage'] = null;
  onclose: WebSocketLike['onclose'] = null;
  onerror: WebSocketLike['onerror'] = null;
  url: string;
  protocols: string | string[] | undefined;
  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = protocols;
    FakeSocket.all.push(this);
  }
  close() {}
}

test('event stream: token in subprotocol, cursor tracking, dedupe, reconnect with cursor, resync', async () => {
  FakeSocket.all = [];
  const events: number[] = [];
  let resyncs = 0;
  let n = 0;
  const conn = connectEvents({
    url: 'wss://example.test/v1/events',
    getToken: async () => `t${++n}`,
    onEvent: (e) => events.push(e.sequence),
    onResync: () => resyncs++,
    WebSocketImpl: FakeSocket,
    baseDelayMs: 1,
  });
  await new Promise((r) => setTimeout(r, 10));
  const a = FakeSocket.all[0]!;
  assert.deepEqual(a.protocols, ['bz.events.v1', 'bz.bearer.t1']);
  assert.ok(!a.url.includes('t1'));
  a.onmessage!({ data: JSON.stringify({ type: 'ready' }) });
  a.onmessage!({ data: JSON.stringify({ sequence: 1, event: 'x' }) });
  a.onmessage!({ data: JSON.stringify({ sequence: 2, event: 'x' }) });
  a.onmessage!({ data: JSON.stringify({ sequence: 2, event: 'x' }) });
  assert.deepEqual(events, [1, 2]);
  a.onclose!({ code: 4401 });
  await new Promise((r) => setTimeout(r, 30));
  const b = FakeSocket.all[1]!;
  assert.deepEqual(b.protocols, ['bz.events.v1', 'bz.bearer.t2']);
  assert.ok(b.url.includes('cursor=2'));
  b.onclose!({ code: 4409 });
  assert.equal(resyncs, 1);
  assert.equal(conn.cursor, undefined);
  conn.close();
});

test('device and ring calls use the documented paths and verbs', async () => {
  const s = await stub((_r, _n, res) => json(res, 200, { ok: true }));
  try {
    const c = new BetaZenClient({ baseUrl: s.baseUrl, clientId: 'id', clientSecret: 'sec' });
    await c.devices.list({ voiceAccountId: 'va1' } as never);
    await c.devices.updateToken('d 1', { pushToken: 'x'.repeat(20) } as never);
    await c.devices.revoke('d1');
    await c.calls.answer('c1', { voiceAccountId: 'va1' });
    await c.calls.reject('c1');
    await c.calls.rejoin('c1', { voiceAccountId: 'va1' } as never);
    await c.calls.ring('c1');
    await c.webrtc.createSession({} as never);
    const got = s.seen.filter((x) => x.url !== '/v1/auth/token').map((x) => `${x.method} ${x.url}`);
    assert.deepEqual(got, [
      'GET /v1/devices?voiceAccountId=va1',
      'POST /v1/devices/d%201/token',
      'POST /v1/devices/d1/revoke',
      'POST /v1/calls/c1/answer',
      'POST /v1/calls/c1/reject',
      'POST /v1/calls/c1/rejoin',
      'GET /v1/calls/c1/ring',
      'POST /v1/webrtc/session',
    ]);
  } finally {
    await s.close();
  }
});
