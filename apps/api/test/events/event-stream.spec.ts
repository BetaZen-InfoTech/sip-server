import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import type { EventsOptions } from '../../src/apps/contracts';
import { makeApp, makeEnv, makeTokenApp, until, type Env } from './support';

interface Client {
  ws: WebSocket;
  frames: Record<string, unknown>[];
  events: { sequence: number; event: Record<string, unknown> }[];
  closed: Promise<number>;
  protocol: () => string;
}

describe('WebSocket event stream (GET /v1/events)', () => {
  let env: Env;
  let server: Server;
  let base: string;
  const clients: Client[] = [];

  async function boot(stream: NonNullable<EventsOptions['stream']> = {}) {
    env = await makeEnv({ options: { stream: { heartbeatMs: 60_000, tokenRecheckMs: 60_000, ...stream } } });
    server = createServer((_req, res) => res.end('plain http'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    env.events.stream.attach(server);
    base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  beforeEach(async () => boot());
  afterEach(async () => {
    for (const c of clients.splice(0)) c.ws.terminate();
    await env.events.stream.close();
    await new Promise<void>((r) => server.close(() => r()));
    await env.close();
  });

  /** Opens a stream; resolves when the upgrade succeeded, rejects with {status, body} when it was refused. */
  function open(token: string | null, query = '', mode: 'header' | 'protocol' = 'header', path = '/v1/events'): Promise<Client> {
    return new Promise((resolve, reject) => {
      const ws =
        mode === 'protocol' ? new WebSocket(`${base}${path}${query}`, ['bz.events.v1', `bz.bearer.${token}`]) : new WebSocket(`${base}${path}${query}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      const frames: Record<string, unknown>[] = [];
      const events: Client['events'] = [];
      let code = 0;
      const closed = new Promise<number>((r) => ws.on('close', (c) => r((code = c))));
      ws.on('message', (d) => {
        const f = JSON.parse(String(d)) as Record<string, unknown>;
        frames.push(f);
        if (f.type === 'event') events.push({ sequence: f.sequence as number, event: f.event as Record<string, unknown> });
      });
      ws.on('unexpected-response', (_req, res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => reject({ status: res.statusCode, body: body ? JSON.parse(body) : null }));
      });
      ws.on('error', () => undefined);
      ws.on('open', () => {
        const c: Client = { ws, frames, events, closed, protocol: () => ws.protocol };
        clients.push(c);
        void code;
        resolve(c);
      });
    });
  }
  const publish = (appId: string, type: 'call.created' | 'call.ringing' | 'call.answered' | 'call.completed' | 'recording.completed' = 'call.created', data: Record<string, unknown> = {}) =>
    env.events.bus.publish({ appId, tenantId: null, type, data });
  const ready = (c: Client) => until(() => c.frames.find((f) => f.type === 'ready'));

  it('refuses without a token (401), with a bad token (401), without the events:read scope (403) and for a disabled application', async () => {
    await expect(open(null)).rejects.toMatchObject({ status: 401, body: { error: { code: 'unauthenticated' } } });
    await expect(open('bzt_' + 'a'.repeat(43))).rejects.toMatchObject({ status: 401, body: { error: { code: 'invalid_token' } } });
    const noScope = await makeTokenApp(env, ['calls:read']);
    await expect(open(noScope.token)).rejects.toMatchObject({ status: 403, body: { error: { code: 'insufficient_scope' } } });
    const t = await makeTokenApp(env);
    await env.apps.setStatus(t.app._id, 'disabled', 'o');
    await expect(open(t.token)).rejects.toMatchObject({ status: 401 });
    // Other paths are not upgradable at all.
    await expect(open(t.token, '', 'header', '/v1/other')).rejects.toMatchObject({ status: 404 });
    expect(env.events.stream.status().connections).toBe(0);
  });

  it('streams live events in order as {"type":"event","sequence":N,"event":<envelope>}, after a ready frame', async () => {
    const t = await makeTokenApp(env);
    await publish(t.app._id); // before connecting: not replayed without a cursor
    const c = await open(t.token);
    expect(await ready(c)).toEqual({ type: 'ready', latestSequence: 1, oldestSequence: 1, resumedFrom: null });
    const e2 = (await publish(t.app._id, 'call.ringing', { id: 'x' }))!;
    const e3 = (await publish(t.app._id, 'call.answered'))!;
    await until(() => c.events.length === 2);
    expect(c.events.map((e) => e.sequence)).toEqual([2, 3]);
    expect(c.events[0]!.event).toEqual(JSON.parse(JSON.stringify(e2)));
    expect(c.events[1]!.event).toMatchObject({ eventId: e3.eventId, event: 'call.answered', sequence: 3 });
    expect(env.events.stream.status()).toEqual({ connections: 1, byApp: { [t.app._id]: 1 } });
    expect(env.usage.stream.reduce((n, s) => n + s.count, 0)).toBe(2);
    const audit = await env.db.col('audit_logs').findOne({ action: 'events.stream_connected' });
    expect(audit).toMatchObject({ actor_type: 'application', actor_id: t.app._id });
  });

  it('accepts the token as a subprotocol for clients that cannot set headers, and selects bz.events.v1', async () => {
    const t = await makeTokenApp(env);
    const c = await open(t.token, '', 'protocol');
    expect(c.protocol()).toBe('bz.events.v1');
    await ready(c);
  });

  it('application B receives nothing of application A, over the same server', async () => {
    const a = await makeTokenApp(env);
    const b = await makeTokenApp(env);
    const ca = await open(a.token);
    const cb = await open(b.token);
    await ready(ca);
    await ready(cb);
    await publish(a.app._id);
    await publish(b.app._id, 'call.ringing');
    await until(() => ca.events.length === 1 && cb.events.length === 1);
    await new Promise((r) => setTimeout(r, 200));
    expect(ca.events.map((e) => e.event.applicationId)).toEqual([a.app._id]);
    expect(cb.events.map((e) => e.event.applicationId)).toEqual([b.app._id]);
    expect(cb.events[0]!.event.event).toBe('call.ringing');
  });

  it('resumes from a cursor: replays everything after it in order, then goes live', async () => {
    const t = await makeTokenApp(env);
    for (let i = 0; i < 5; i++) await publish(t.app._id);
    const c = await open(t.token, '?cursor=2');
    expect(await ready(c)).toMatchObject({ latestSequence: 5, oldestSequence: 1, resumedFrom: 2 });
    await until(() => c.events.length === 3);
    expect(c.events.map((e) => e.sequence)).toEqual([3, 4, 5]);
    await publish(t.app._id);
    await until(() => c.events.length === 4);
    expect(c.events.at(-1)!.sequence).toBe(6);
    // A full replay (cursor 0) of more than one batch arrives complete and ordered.
    for (let i = 0; i < 130; i++) await publish(t.app._id);
    const full = await open(t.token, '?cursor=0');
    await until(() => full.events.length === 136);
    expect(full.events.map((e) => e.sequence)).toEqual(Array.from({ length: 136 }, (_, i) => i + 1));
  });

  it('filters by types (exact and prefix.*) while the position still advances', async () => {
    const t = await makeTokenApp(env);
    const c = await open(t.token, '?types=call.created,recording.completed');
    await ready(c);
    await publish(t.app._id, 'call.ringing');
    await publish(t.app._id, 'call.created');
    await publish(t.app._id, 'recording.completed');
    await until(() => c.events.length === 2);
    expect(c.events.map((e) => e.event.event)).toEqual(['call.created', 'recording.completed']);
    const w = await open(t.token, '?types=call.*&cursor=0');
    await until(() => w.events.length === 2);
    expect(w.events.map((e) => e.event.event)).toEqual(['call.ringing', 'call.created']);
  });

  it('rejects an invalid cursor or types (400) and closes 4400 for a cursor beyond the latest event', async () => {
    const t = await makeTokenApp(env);
    await expect(open(t.token, '?cursor=abc')).rejects.toMatchObject({ status: 400 });
    await expect(open(t.token, '?cursor=-1')).rejects.toMatchObject({ status: 400 });
    await expect(open(t.token, '?types=Call.Created')).rejects.toMatchObject({ status: 400 });
    await publish(t.app._id);
    const c = await open(t.token, '?cursor=99');
    expect(await c.closed).toBe(4400);
  });

  it('closes 4409 with resync_required when the cursor is older than the retained events', async () => {
    const t = await makeTokenApp(env);
    for (let i = 0; i < 5; i++) await publish(t.app._id);
    await env.db.col('event_outbox').deleteMany({ app_id: t.app._id, sequence: { $lte: 3 } }); // expired by TTL
    const c = await open(t.token, '?cursor=1');
    expect(await c.closed).toBe(4409);
    expect(c.frames).toEqual([{ type: 'resync_required', oldestSequence: 4 }]);
    const ok = await open(t.token, '?cursor=3');
    await until(() => ok.events.length === 2);
    expect(ok.events.map((e) => e.sequence)).toEqual([4, 5]);
  });

  it('limits streams per application (429) and in total (503)', async () => {
    await env.events.stream.close();
    await new Promise<void>((r) => server.close(() => r()));
    await env.close();
    await boot({ maxPerApp: 2, maxTotal: 3, heartbeatMs: 60_000, tokenRecheckMs: 60_000 });
    const a = await makeTokenApp(env);
    const b = await makeTokenApp(env);
    await open(a.token);
    await open(a.token);
    await expect(open(a.token)).rejects.toMatchObject({ status: 429, body: { error: { code: 'rate_limited' } } });
    await open(b.token);
    await expect(open(b.token)).rejects.toMatchObject({ status: 503 });
  });

  it('closes 4401 after the application is disabled and when the token expires', async () => {
    await env.events.stream.close();
    await new Promise<void>((r) => server.close(() => r()));
    await env.close();
    await boot({ tokenRecheckMs: 80, heartbeatMs: 60_000 });
    const a = await makeTokenApp(env);
    const c = await open(a.token);
    await ready(c);
    await env.apps.setStatus(a.app._id, 'disabled', 'o');
    expect(await c.closed).toBe(4401);

    const b = await makeTokenApp(env);
    const d = await open(b.token);
    await ready(d);
    env.clock.offsetMs = 2 * 3_600_000; // past the one-hour token lifetime
    expect(await d.closed).toBe(4401);
    const audits = await until(async () => {
      const rows = await env.db.col('audit_logs').find({ action: 'events.stream_closed' }).toArray();
      return rows.length === 2 ? rows : null;
    });
    expect(audits.map((x) => (x.details as { reason: string }).reason).sort()).toEqual(['token_expired', 'token_invalid']);
  });

  it('sends heartbeat frames with the latest sequence', async () => {
    await env.events.stream.close();
    await new Promise<void>((r) => server.close(() => r()));
    await env.close();
    await boot({ heartbeatMs: 100, tokenRecheckMs: 60_000 });
    const t = await makeTokenApp(env);
    await publish(t.app._id);
    const c = await open(t.token);
    const hb = await until(() => c.frames.find((f) => f.type === 'heartbeat'));
    expect(hb).toMatchObject({ type: 'heartbeat', latestSequence: 1 });
    expect(typeof hb.at).toBe('string');
  });

  it('drops a consumer that never reads (back-pressure), without queueing without bound', async () => {
    await env.events.stream.close();
    await new Promise<void>((r) => server.close(() => r()));
    await env.close();
    await boot({ highWaterBytes: 64 * 1024, lowWaterBytes: 16 * 1024, hardLimitBytes: 512 * 1024, slowCloseMs: 600, heartbeatMs: 60_000, tokenRecheckMs: 60_000 });
    const t = await makeTokenApp(env);
    const c = await open(t.token);
    await ready(c);
    c.ws.pause(); // the client stops reading
    const big = 'x'.repeat(60_000);
    for (let i = 0; i < 160; i++) await publish(t.app._id, 'call.created', { pad: big });
    await until(() => env.events.stream.status().connections === 0, 20_000);
    const audit = await until(() => env.db.col('audit_logs').findOne({ action: 'events.stream_closed' }));
    expect((audit.details as { reason: string }).reason).toBe('consumer_too_slow');
  });

  it('closing the stream (shutdown) ends connections with 1001', async () => {
    const t = await makeTokenApp(env);
    const c = await open(t.token);
    await ready(c);
    await env.events.stream.close();
    expect(await c.closed).toBe(1001);
    void makeApp;
  });
});
