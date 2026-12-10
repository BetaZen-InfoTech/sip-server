import { makeApp, makeEnv, type Env } from './support';

describe('event outbox', () => {
  let env: Env;
  beforeEach(async () => (env = await makeEnv()));
  afterEach(async () => env.close());

  const hook = (appId: string, events: string[], enabled = true) =>
    env.webhooks.create(appId, { url: 'https://hooks.example.com/x', events: events as never }, 'o').then(async (r) => {
      if (!enabled) await env.webhooks.update(appId, r.endpoint._id, { enabled: false }, 'o');
      return r.endpoint;
    });
  const outbox = () => env.db.col('event_outbox');
  const dispatches = () => env.db.col('webhook_dispatches');

  it('stores one envelope with the v0.4 field names and fans out to subscribed, enabled endpoints only', async () => {
    const app = await makeApp(env);
    const a = await hook(app._id, ['call.incoming', 'call.completed']);
    await hook(app._id, ['call.completed']);
    await hook(app._id, ['call.incoming'], false);
    const env1 = (await env.events.bus.publish({ appId: app._id, tenantId: 't1', type: 'call.incoming', data: { id: 'c1' }, dedupeKey: 'c1:incoming', sessionId: 'c1' }))!;
    expect(env1).toMatchObject({ event: 'call.incoming', schemaVersion: 1, sequence: 1, applicationId: app._id, tenantId: 't1', data: { id: 'c1' } });
    expect(env1.eventId).toMatch(/^evt_[0-9a-f-]{36}$/);
    const row = (await outbox().findOne({ _id: env1.eventId as never }))!;
    // The stored body is the exact envelope, in the documented key order.
    expect(row.body).toBe(JSON.stringify(env1));
    expect(Object.keys(JSON.parse(row.body as string))).toEqual(['eventId', 'event', 'timestamp', 'schemaVersion', 'sequence', 'applicationId', 'tenantId', 'data']);
    const ds = await dispatches().find({ event_id: env1.eventId }).toArray();
    expect(ds).toHaveLength(1);
    expect(ds[0]).toMatchObject({ endpoint_id: a._id, state: 'pending', attempts: 0, max_attempts: 3, sequence: 1 });
  });

  it('dedupe keys publish once per application; the same key in another application is independent', async () => {
    const a1 = await makeApp(env);
    const a2 = await makeApp(env);
    const p = (appId: string) => env.events.bus.publish({ appId, tenantId: null, type: 'call.ringing', data: {}, dedupeKey: 'x:ringing' });
    expect(await p(a1._id)).not.toBeNull();
    expect(await p(a1._id)).toBeNull();
    expect(await p(a2._id)).not.toBeNull();
    expect(await outbox().countDocuments({ app_id: a1._id })).toBe(1);
    // Sequences stay gap-free: the refused duplicate did not use one.
    const next = await env.events.bus.publish({ appId: a1._id, tenantId: null, type: 'call.answered', data: {} });
    expect(next!.sequence).toBe(2);
  });

  it('concurrent publishers get strictly increasing, gap-free sequences', async () => {
    const app = await makeApp(env);
    const out = await Promise.all(Array.from({ length: 12 }, (_, i) => env.events.bus.publish({ appId: app._id, tenantId: null, type: 'call.ringing', data: { i } })));
    const seqs = out.map((e) => e!.sequence).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    const stored = await outbox().find({ app_id: app._id }).sort({ sequence: 1 }).toArray();
    expect(stored.map((r) => r.sequence)).toEqual(seqs);
  });

  it('rolls back with the caller transaction: no event, no dispatch, no used sequence', async () => {
    const app = await makeApp(env);
    await hook(app._id, ['call.incoming']);
    await expect(
      env.db.transaction(async (tx) => {
        await env.events.bus.publishInTx({ appId: app._id, tenantId: null, type: 'call.incoming', data: {} }, tx);
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    expect(await outbox().countDocuments()).toBe(0);
    expect(await dispatches().countDocuments()).toBe(0);
    expect((await env.events.bus.publish({ appId: app._id, tenantId: null, type: 'call.incoming', data: {} }))!.sequence).toBe(1);
  });

  it('refuses a body over 64 KiB', async () => {
    const app = await makeApp(env);
    await expect(env.events.bus.publish({ appId: app._id, tenantId: null, type: 'call.incoming', data: { big: 'x'.repeat(70_000) } })).rejects.toThrow(/larger than/);
    expect(await outbox().countDocuments()).toBe(0);
  });

  it('a test event targets one endpoint whatever it subscribes to and is marked synthetic', async () => {
    const app = await makeApp(env);
    const a = await hook(app._id, ['call.incoming']);
    await hook(app._id, ['webhook.test']);
    const e = (await env.events.bus.publish({ appId: app._id, tenantId: null, type: 'webhook.test', data: { synthetic: true }, synthetic: true, onlyEndpointId: a._id }))!;
    const ds = await dispatches().find({ event_id: e.eventId }).toArray();
    expect(ds.map((d) => d.endpoint_id)).toEqual([a._id]);
    expect((await outbox().findOne({ _id: e.eventId as never }))!.synthetic).toBe(true);
  });

  it('deleting an endpoint cancels its waiting dispatches; deleting the application removes outbox rows and the counter', async () => {
    const app = await makeApp(env);
    const a = await hook(app._id, ['call.incoming']);
    await env.events.bus.publish({ appId: app._id, tenantId: null, type: 'call.incoming', data: {} });
    await env.webhooks.remove(app._id, a._id, 'o');
    expect(await dispatches().findOne({ endpoint_id: a._id })).toMatchObject({ state: 'canceled' });
    await env.apps.remove(app._id, 'o', {}, (tx) => env.webhooks.removeAllForApp(app._id, tx));
    expect(await outbox().countDocuments({ app_id: app._id })).toBe(0);
    expect(await dispatches().countDocuments({ app_id: app._id })).toBe(0);
    expect(await env.db.col('counters').findOne({ _id: `webhook_seq:${app._id}` as never })).toBeNull();
  });
});
