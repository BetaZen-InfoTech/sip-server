import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BetaZenApiError, BetaZenClient } from '../src/client.ts';
import { BIZENLY_EVENTS, isBizenlyEvent, type Change } from '../src/bizenly.ts';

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
      if (s.url === '/v1/auth/token') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ access_token: 'tok', token_type: 'Bearer', expires_in: 3600 }));
        return;
      }
      seen.push(s);
      handler(s, seen.length, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { seen, baseUrl, close: () => new Promise<void>((r) => server.close(() => r())) };
}
const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const client = (baseUrl: string) => new BetaZenClient({ baseUrl, clientId: 'id', clientSecret: 'sec', sleep: async () => {} });

test('sends the integration version header and routes to the namespace paths', async () => {
  const s = await stub((_r, _n, res) => json(res, 200, { items: [], nextCursor: null }));
  try {
    const c = client(s.baseUrl);
    await c.bizenly.workstations.list({ limit: 5, status: 'active' });
    await c.bizenly.dids.get('a b');
    assert.equal(s.seen[0]!.url, '/v1/integrations/bizenly/workstations?limit=5&status=active');
    assert.equal(s.seen[0]!.headers['x-bizenly-integration-version'], '2026-12-01');
    assert.equal(s.seen[1]!.url, '/v1/integrations/bizenly/dids/a%20b');
    const pinned = new BetaZenClient({ baseUrl: s.baseUrl, clientId: 'i', clientSecret: 's', integrationVersion: '2027-01-01' });
    await pinned.bizenly.capabilities();
    assert.equal(s.seen[2]!.headers['x-bizenly-integration-version'], '2027-01-01');
  } finally {
    await s.close();
  }
});

test('POST wrappers send an idempotency key that is reused on retry; webhook create sends none', async () => {
  const s = await stub((_r, n, res) => (n === 1 ? json(res, 503, { error: { code: 'unavailable', message: 'x' } }) : json(res, 201, { ok: true })));
  try {
    const c = client(s.baseUrl);
    await c.bizenly.workstations.create({ workstationId: 'ws-1' });
    assert.equal(s.seen.length, 2);
    assert.ok(s.seen[0]!.headers['idempotency-key']);
    assert.equal(s.seen[0]!.headers['idempotency-key'], s.seen[1]!.headers['idempotency-key']);
    await c.bizenly.dids.assign({ didId: 'd', workstationId: 'ws-1' }, { idempotencyKey: 'fixed' });
    assert.equal(s.seen[2]!.headers['idempotency-key'], 'fixed');
    await c.bizenly.webhooks.create({ url: 'https://x.example.com/h', events: ['did.assigned'] });
    assert.equal(s.seen[3]!.headers['idempotency-key'], undefined);
    assert.equal(s.seen[3]!.url, '/v1/integrations/bizenly/webhooks');
  } finally {
    await s.close();
  }
});

test('call control, recordings and meta wrappers hit the right routes', async () => {
  const s = await stub((_r, _n, res) => json(res, 200, { ok: true }));
  try {
    const c = client(s.baseUrl);
    await c.callControl.hold('c1', { legId: 'l1' });
    await c.callControl.removeParticipant('c1', 'leg 2');
    await c.callControl.recording.start('c1');
    await c.recordings.access('r1');
    await c.meta.getCallPermission('m1', '911');
    await c.billing.summary({ period: '2026-12' });
    const got = s.seen.map((x) => `${x.method} ${x.url}`);
    assert.deepEqual(got, [
      'POST /v1/calls/c1/hold',
      'POST /v1/calls/c1/participants/leg%202/remove',
      'POST /v1/calls/c1/recording/start',
      'POST /v1/recordings/r1/access',
      'GET /v1/integrations/meta/connections/m1/permissions/911',
      'GET /v1/billing/summary?period=2026-12',
    ]);
    assert.equal(JSON.parse(s.seen[0]!.body).legId, 'l1');
    assert.equal(s.seen[3]!.headers['idempotency-key'], undefined);
  } finally {
    await s.close();
  }
});

const ch = (seq: number): Change => ({ seq, resourceType: 'did', resourceId: `d${seq}`, version: 1, op: 'upsert', workstationId: null, at: '2026-12-01T00:00:00Z', data: {} });

test('syncOnce: snapshot with lowest snapshotCursor, then changes; cursor saved after each callback', async () => {
  let cursor: string | null = null;
  const saved: string[] = [];
  const s = await stub((r, _n, res) => {
    const u = new URL(r.url, 'http://x');
    if (u.pathname.endsWith('/sync/snapshot')) {
      const resource = u.searchParams.get('resource');
      const paged = u.searchParams.get('cursor');
      if (resource === 'dids' && !paged) return json(res, 200, { resource, items: [{ id: 'a' }], nextCursor: 'p2', snapshotCursor: '12' });
      return json(res, 200, { resource, items: [{ id: resource }], nextCursor: null, snapshotCursor: resource === 'workstations' ? '10' : '15' });
    }
    const from = u.searchParams.get('cursor');
    if (from === '10') return json(res, 200, { items: [ch(11), ch(12)], nextCursor: '12', hasMore: true, latestSeq: 13 });
    return json(res, 200, { items: [ch(13)], nextCursor: '13', hasMore: false, latestSeq: 13 });
  });
  try {
    const c = client(s.baseUrl);
    const snaps: string[] = [];
    const seqs: number[] = [];
    const r = await c.bizenly.syncOnce({
      store: { load: async () => cursor, save: async (x) => { cursor = x; saved.push(x); } },
      onSnapshot: (res, items) => { snaps.push(`${res}:${items.length}`); },
      onChanges: (items) => { seqs.push(...items.map((i) => i.seq)); },
      resources: ['workstations', 'dids'],
    });
    assert.deepEqual(snaps, ['workstations:1', 'dids:1', 'dids:1']);
    assert.deepEqual(saved, ['10', '12', '13']);
    assert.deepEqual(seqs, [11, 12, 13]);
    assert.equal(r.cursor, '13');
    assert.equal(r.resnapshotted, true);
    // second pass starts from the stored cursor and never snapshots
    const again = await c.bizenly.syncOnce({ store: { load: async () => cursor, save: async (x) => { cursor = x; } }, onSnapshot: () => assert.fail('no snapshot'), onChanges: () => {} });
    assert.equal(again.resnapshotted, false);
  } finally {
    await s.close();
  }
});

test('syncOnce: cursor_expired triggers one resnapshot; a failing callback keeps the old cursor', async () => {
  let cursor: string | null = '3';
  let changeCalls = 0;
  const s = await stub((r, _n, res) => {
    const u = new URL(r.url, 'http://x');
    if (u.pathname.endsWith('/sync/snapshot')) return json(res, 200, { resource: 'workstations', items: [], nextCursor: null, snapshotCursor: '50' });
    changeCalls++;
    if (u.searchParams.get('cursor') === '3') return json(res, 410, { error: { code: 'cursor_expired', message: 'old' } });
    return json(res, 200, { items: [ch(51)], nextCursor: '51', hasMore: false, latestSeq: 51 });
  });
  try {
    const c = client(s.baseUrl);
    const store = { load: async () => cursor, save: async (x: string) => { cursor = x; } };
    await assert.rejects(c.bizenly.syncOnce({ store, resources: ['workstations'], onSnapshot: () => {}, onChanges: () => { throw new Error('boom'); } }), /boom/);
    assert.equal(cursor, '50');
    const r = await c.bizenly.syncOnce({ store, resources: ['workstations'], onSnapshot: () => {}, onChanges: () => {} });
    assert.equal(r.cursor, '51');
    assert.ok(changeCalls >= 2);
    cursor = '3';
    const seen410: unknown[] = [];
    await c.bizenly.syncOnce({ store, resources: ['workstations'], onSnapshot: () => { seen410.push(1); }, onChanges: () => {} });
    assert.equal(seen410.length, 1);
  } finally {
    await s.close();
  }
});

test('operations.wait polls until terminal; 410 surfaces as BetaZenApiError', async () => {
  const states = ['pending', 'running', 'succeeded'];
  const s = await stub((_r, n, res) => json(res, 200, { id: 'o1', kind: 'did.release', state: states[n - 1] }));
  try {
    const c = client(s.baseUrl);
    const op = await c.bizenly.operations.wait('o1', { sleep: async () => {} });
    assert.equal(op.state, 'succeeded');
    assert.equal(s.seen.length, 3);
  } finally {
    await s.close();
  }
  const g = await stub((_r, _n, res) => json(res, 410, { error: { code: 'cursor_expired', message: 'x' } }));
  try {
    await assert.rejects(client(g.baseUrl).bizenly.sync.changes({ cursor: '1' }), (e: unknown) => e instanceof BetaZenApiError && e.code === 'cursor_expired' && e.status === 410);
  } finally {
    await g.close();
  }
});

test('event name union helper', () => {
  assert.ok(isBizenlyEvent('did.assigned'));
  assert.ok(!isBizenlyEvent('call.completed'));
  assert.ok(BIZENLY_EVENTS.length > 30);
});
