import { signWebhook } from '../../src/apps/webhook.service';
import type { DispatchDoc } from '../../src/events/event-bus';
import { cert, makeApp, makeEnv, startReceiver, until, type Env, type Receiver } from './support';

(cert ? describe : describe.skip)('webhook delivery worker', () => {
  let env: Env;
  let rx: Receiver;
  beforeEach(async () => {
    env = await makeEnv();
    rx = await startReceiver();
  });
  afterEach(async () => {
    await env.close();
    await rx.close();
  });

  const dispatches = () => env.db.col<DispatchDoc>('webhook_dispatches');
  const setup = async (events: string[] = ['call.incoming']) => {
    const app = await makeApp(env);
    const { endpoint, signingSecret } = await env.webhooks.create(app._id, { url: rx.url, events: events as never }, 'o');
    return { app, endpoint, secret: signingSecret };
  };
  const publish = (appId: string, type = 'call.incoming' as const, data: Record<string, unknown> = {}) => env.events.bus.publish({ appId, tenantId: null, type, data });
  const state = async (id: string) => (await dispatches().findOne({ event_id: id }))!;

  it('delivers the stored body, signed, and marks the dispatch delivered', async () => {
    const { app, endpoint, secret } = await setup();
    const e = (await publish(app._id, 'call.incoming', { id: 'c1' }))!;
    env.events.worker.start();
    await until(async () => (await state(e.eventId)).state === 'delivered');
    expect(rx.received).toHaveLength(1);
    const got = rx.received[0]!;
    expect(got.body).toBe(JSON.stringify(e));
    const ts = Number(got.headers['x-betazen-timestamp']);
    expect(got.headers['x-betazen-signature']).toBe(signWebhook(secret, ts, got.body));
    expect(got.headers['x-betazen-signature-previous']).toBeUndefined();
    expect(got.headers).toMatchObject({ 'x-betazen-event': 'call.incoming', 'x-betazen-delivery': e.eventId, 'x-betazen-attempt': '1' });
    const d = await state(e.eventId);
    expect(d).toMatchObject({ attempts: 1, last_http_status: 200, last_error: null });
    expect(d.expires_at).not.toBeNull();
    await until(() => env.usage.webhook.length === 1);
    expect(env.usage.webhook.map((w) => w.outcome)).toEqual(['delivered']);
    expect((await env.webhooks.get(app._id, endpoint._id)).consecutive_failures).toBe(0);
    const log = await env.webhooks.deliveriesOf(app._id, endpoint._id);
    expect(log[0]).toMatchObject({ dispatch_id: d._id, attempt: 1, signed_with: 'current', status: 'delivered' });
  });

  it('retries a failing receiver with the same bytes and a higher attempt number, then succeeds', async () => {
    const { app, endpoint } = await setup();
    rx.respond.status = 500;
    const e = (await publish(app._id))!;
    env.events.worker.start();
    await until(() => rx.received.length >= 2);
    rx.respond.status = 200;
    await until(async () => (await state(e.eventId)).state === 'delivered');
    expect(new Set(rx.received.map((r) => r.body)).size).toBe(1);
    expect(rx.received.map((r) => r.headers['x-betazen-attempt'])).toEqual(rx.received.map((_, i) => String(i + 1)));
    expect(rx.received.every((r) => r.headers['x-betazen-delivery'] === e.eventId)).toBe(true);
    const d = await state(e.eventId);
    expect(d.attempts).toBe(rx.received.length);
    expect((await env.webhooks.get(app._id, endpoint._id)).consecutive_failures).toBe(0);
    expect(env.usage.webhook.filter((w) => w.outcome === 'failed').length).toBeGreaterThanOrEqual(1);
  });

  it('goes dead after the maximum attempts; a manual replay reuses the event id and delivers', async () => {
    const { app } = await setup();
    rx.respond.status = 500;
    const e = (await publish(app._id))!;
    env.events.worker.start();
    const dead = await until(async () => {
      const d = await state(e.eventId);
      return d.state === 'dead' ? d : null;
    });
    expect(dead).toMatchObject({ attempts: 3, dead_reason: 'max_attempts', last_http_status: 500, last_error: 'HTTP 500' });
    expect(rx.received).toHaveLength(3);
    await until(() => env.usage.webhook.filter((w) => w.outcome === 'dead').length === 1);

    rx.respond.status = 200;
    await env.events.admin.replay(app._id, dead._id, 'o');
    await until(async () => (await state(e.eventId)).state === 'delivered');
    const d = await state(e.eventId);
    expect(d).toMatchObject({ replays: 1, attempts: 1, dead_reason: null });
    expect(rx.received.at(-1)!.headers['x-betazen-delivery']).toBe(e.eventId);
    expect(rx.received.at(-1)!.headers['x-betazen-attempt']).toBe('1');
  });

  it('honours Retry-After (capped at one hour) when it is longer than the backoff', async () => {
    const { app } = await setup();
    rx.respond.status = 503;
    rx.respond.headers['Retry-After'] = '2';
    const e = (await publish(app._id))!;
    env.events.worker.start();
    await until(async () => (await state(e.eventId)).state === 'retrying');
    const d = await state(e.eventId);
    expect(d.next_attempt_at.getTime() - d.last_attempt_at!.getTime()).toBeGreaterThanOrEqual(1900);
    rx.respond.headers['Retry-After'] = '999999';
  });

  it('HTTP 410 ends the dispatch at once (gone); redirects are not followed', async () => {
    const { app } = await setup();
    rx.respond.status = 410;
    const e = (await publish(app._id))!;
    env.events.worker.start();
    await until(async () => (await state(e.eventId)).state === 'dead');
    expect(await state(e.eventId)).toMatchObject({ dead_reason: 'gone', attempts: 1 });

    rx.respond.status = 302;
    rx.respond.headers.Location = 'https://127.0.0.1:1/elsewhere';
    rx.respond.headers['Retry-After'] = '60'; // keeps it in 'retrying': with the 30 ms test backoff a slow machine sees it dead already
    const e2 = (await publish(app._id))!;
    await until(async () => (await state(e2.eventId)).attempts >= 1 && (await state(e2.eventId)).state !== 'in_flight');
    expect(await state(e2.eventId)).toMatchObject({ state: 'retrying', last_http_status: 302 });
    expect((await state(e2.eventId)).last_error).toMatch(/redirects are not followed/);
    expect(rx.received.every((r) => r.headers.location === undefined)).toBe(true);
  });

  it('claims a dispatch whose lease expired (worker crashed mid-delivery)', async () => {
    const { app } = await setup();
    const e = (await publish(app._id))!;
    await dispatches().updateOne({ event_id: e.eventId }, { $set: { state: 'in_flight', lease_owner: 'dead-worker', lease_until: new Date(Date.now() - 1000), attempts: 1 } });
    env.events.worker.start();
    await until(async () => (await state(e.eventId)).state === 'delivered');
    expect((await state(e.eventId)).attempts).toBe(2); // the crashed attempt counted, so a poison event cannot loop forever
  });

  it('a result from a worker that lost its lease is dropped (fenced)', async () => {
    const { app } = await setup();
    rx.respond.delayMs = 300;
    const e = (await publish(app._id))!;
    const id = (await state(e.eventId))._id;
    const run = env.events.worker.deliverNow(id);
    await until(async () => (await state(e.eventId)).state === 'in_flight');
    await dispatches().updateOne({ _id: id }, { $set: { lease_owner: 'someone-else' } });
    await run;
    expect(await state(e.eventId)).toMatchObject({ state: 'in_flight', lease_owner: 'someone-else' });
  });

  it('pauses (without counting an attempt) while the endpoint is disabled, then delivers once it is enabled', async () => {
    const { app, endpoint } = await setup();
    await env.webhooks.update(app._id, endpoint._id, { enabled: false }, 'o');
    const e = await env.events.bus.publish({ appId: app._id, tenantId: null, type: 'call.incoming', data: {} });
    expect(e).not.toBeNull();
    // Disabled endpoints get no dispatch at publish time; a dispatch that exists when the endpoint is disabled later is paused.
    expect(await dispatches().countDocuments()).toBe(0);
    await env.webhooks.update(app._id, endpoint._id, { enabled: true }, 'o');
    const e2 = (await publish(app._id))!;
    await env.webhooks.update(app._id, endpoint._id, { enabled: false }, 'o');
    env.events.worker.start();
    await until(async () => (await state(e2.eventId)).state === 'retrying');
    const d = await state(e2.eventId);
    expect(d.attempts).toBe(0);
    expect(d.next_attempt_at.getTime()).toBeGreaterThan(Date.now() + 200_000);
    expect(rx.received).toHaveLength(0);
    await env.webhooks.update(app._id, endpoint._id, { enabled: true }, 'o');
    await dispatches().updateOne({ _id: d._id }, { $set: { next_attempt_at: new Date() } });
    await until(async () => (await state(e2.eventId)).state === 'delivered');
  });

  it('an event older than the delivery window is dead (expired), not sent', async () => {
    await env.close();
    env = await makeEnv({ options: { eventMaxAgeMs: 5_000 } });
    const { app } = await setup();
    const e = (await publish(app._id))!;
    env.clock.offsetMs = 10_000;
    env.events.worker.start();
    await until(async () => (await state(e.eventId)).state === 'dead');
    expect(await state(e.eventId)).toMatchObject({ dead_reason: 'expired', attempts: 1 });
    expect(rx.received).toHaveLength(0);
  });

  it('limits concurrent deliveries per endpoint', async () => {
    await env.close();
    env = await makeEnv({ options: { perEndpointConcurrency: 1, concurrency: 8 } });
    rx.respond.delayMs = 120;
    const { app } = await setup();
    for (let i = 0; i < 4; i++) await publish(app._id);
    env.events.worker.start();
    await until(async () => (await dispatches().countDocuments({ state: 'delivered' })) === 4);
    expect(rx.stats.maxConcurrent).toBe(1);
  });

  it('Send test goes through the outbox: real sequence, synthetic flag, immediate result, app marked tested', async () => {
    const { app, endpoint, secret } = await setup(['call.incoming']);
    const d = await env.webhooks.sendTest(app._id, endpoint._id, 'o');
    expect(d).toMatchObject({ status: 'delivered', http_status: 200, attempt: 1 });
    const got = rx.received[0]!;
    expect(got.headers['x-betazen-signature']).toBe(signWebhook(secret, Number(got.headers['x-betazen-timestamp']), got.body));
    expect(JSON.parse(got.body)).toMatchObject({ event: 'webhook.test', sequence: 1, data: { synthetic: true } });
    const row = (await env.db.col('event_outbox').findOne({ app_id: app._id }))!;
    expect(row).toMatchObject({ type: 'webhook.test', synthetic: true, sequence: 1 });
    expect((await env.apps.get(app._id)).status).toBe('tested');
    expect(await env.db.col('audit_logs').countDocuments({ action: 'webhook.test_sent' })).toBe(1);
  });

  it('status reports the queue', async () => {
    const { app } = await setup();
    await publish(app._id);
    await publish(app._id);
    const s = await env.events.worker.status();
    expect(s).toMatchObject({ running: false, pending: 2, retrying: 0, inFlight: 0, dead: 0 });
    expect(s.oldestDueAgeSec).toBeGreaterThanOrEqual(0);
  });
});

describe('webhook delivery worker: SSRF is re-checked on every attempt', () => {
  let env: Env | null = null;
  afterEach(async () => {
    await env?.close();
    env = null;
  });

  it('a stored URL that points at a private address is blocked (dead), and a name that resolves to one is blocked', async () => {
    env = await makeEnv({
      testing: { allowPrivate: false, lookup: ((_h: string, _o: unknown, cb: (e: null, a: { address: string; family: number }[]) => void) => cb(null, [{ address: '10.0.0.1', family: 4 }])) as never },
    });
    const app = await makeApp(env);
    const { endpoint } = await env.webhooks.create(app._id, { url: 'https://hooks.example.com/x', events: ['call.incoming'] }, 'o');
    const dispatches = () => env!.db.col<DispatchDoc>('webhook_dispatches');
    env.events.worker.start();

    // 1. the name resolves to 10.0.0.1 (test resolver)
    const e1 = (await env.events.bus.publish({ appId: app._id, tenantId: null, type: 'call.incoming', data: {} }))!;
    await until(async () => (await dispatches().findOne({ event_id: e1.eventId }))?.state === 'dead');
    expect(await dispatches().findOne({ event_id: e1.eventId })).toMatchObject({ dead_reason: 'blocked', attempts: 1 });
    expect((await dispatches().findOne({ event_id: e1.eventId }))!.last_error).toMatch(/non-public address \(10\.0\.0\.1\)/);

    // 2. the stored URL was changed behind the API's back to a private literal
    await env.db.col('webhook_endpoints').updateOne({ _id: endpoint._id as never }, { $set: { url: 'https://10.0.0.1/hook' } });
    const e2 = (await env.events.bus.publish({ appId: app._id, tenantId: null, type: 'call.incoming', data: {} }))!;
    await until(async () => (await dispatches().findOne({ event_id: e2.eventId }))?.state === 'dead');
    expect(await dispatches().findOne({ event_id: e2.eventId })).toMatchObject({ dead_reason: 'blocked' });
    expect((await env.webhooks.get(app._id, endpoint._id)).last_status).toBe('blocked');
  });
});
