import { randomUUID } from 'node:crypto';
import { BIZENLY_INT_ROUTES } from '../../src/public-api/bizenly-int-contract';
import { Integration } from '../../src/bizenly/integration.service';
import { INTEGRATION_VERSION, SUPPORTED_INTEGRATION_VERSIONS } from '../../src/bizenly/model';
import { makeDidEnv, SELF, type DidEnv } from './did-support';

let e: DidEnv;
beforeEach(async () => {
  e = await makeDidEnv();
});
afterEach(async () => e.close());

const bz = () => e.h.ctx.bz;
const col = (n: string) => e.h.db.col<any>(n as never) as any;
const types = async (appId: string, prefix: string) => (await col('event_outbox').find({ app_id: appId, type: { $regex: `^${prefix}` } }).sort({ sequence: 1 }).toArray()).map((r: any) => r.type as string);

/** An Integration whose runtime reachability the test controls. */
function withRuntime(state: { up: boolean }): Integration {
  const fake = { isConnected: () => state.up, settings: async () => ({ runtimeMode: 'controlled' as const }) };
  return new Integration({ ...bz().deps, runtime: () => fake as never });
}

async function delivery(appId: string, endpointId: string, event: string, status: 'delivered' | 'failed') {
  await col('webhook_deliveries').insertOne({
    _id: randomUUID(),
    endpoint_id: endpointId,
    app_id: appId,
    event,
    event_id: randomUUID(),
    status,
    http_status: status === 'delivered' ? 200 : 500,
    error: null,
    duration_ms: 12,
    response_snippet: '',
    created_at: new Date(),
  });
}

describe('capabilities (computed from real state)', () => {
  it('reports versions, entitlements, scope-dependent flags and the operationId list; fetching it is bootstrap evidence', async () => {
    const A = await e.app('Cap A', ['w1'], { ...SELF, channelSelfService: true, channelsTotal: 5, webhookSelfService: true });
    const scopes = ['integration:read', 'ivr:manage', 'recordings:read', 'numbers:manage'];
    const cap = await bz().integration.capabilities(e.scope(A), scopes);
    expect(cap).toMatchObject({
      applicationId: A._id,
      integrationVersion: INTEGRATION_VERSION,
      supportedIntegrationVersions: [...SUPPORTED_INTEGRATION_VERSIONS],
      scopes,
      features: { didSelfService: true, channelSelfService: true, webhookSelfService: true, workstationManagement: 'owner', ivr: 'available', recordings: 'available', whatsappCalling: 'not_granted', aiCalling: 'not_granted', webrtc: 'not_granted', mobilePush: 'not_granted' },
    });
    expect(cap.apiVersion).toMatch(/^\d+\.\d+\.\d+/);
    expect(cap.operations).toEqual(BIZENLY_INT_ROUTES.map((r) => r.operationId));
    expect(cap.commonOperations.length).toBeGreaterThan(10);
    expect(cap.commonOperations.every((o) => o.path.startsWith('/v1/'))).toBe(true);
    expect(cap.commonOperations.find((o) => o.scope === 'recordings:read')?.available).toBe(true);
    expect(cap.commonOperations.find((o) => o.scope === 'calls:write')?.available).toBe(false);
    expect(cap.commonOperations.some((o) => BIZENLY_INT_ROUTES.some((r) => r.operationId === o.operationId))).toBe(false);

    // a granted scope without the platform set up is "not_configured", never a fake "available"
    const withMeta = await bz().integration.capabilities(e.scope(A), [...scopes, 'meta:provision', 'ai:control', 'webrtc:session']);
    expect(withMeta.features.whatsappCalling).toBe('not_configured');
    expect(withMeta.features.aiCalling).toBe('not_configured');
    expect(withMeta.features.translation).toBe('not_configured');

    const st = await bz().integration.bootstrapState(A._id);
    expect(st?.first_capabilities_at).toBeInstanceOf(Date);
  });

  it('the owner reading capabilities is not application evidence; direct runtime mode cannot enforce capacity', async () => {
    const A = await e.app('Cap B', ['w1']);
    const direct = new Integration({ ...bz().deps, runtime: () => ({ settings: async () => ({ runtimeMode: 'direct' }), isConnected: () => true }) as never });
    const cap = await direct.capabilities(e.ownerScope(A), ['integration:read']);
    expect(cap.runtimeMode).toBe('direct');
    expect(cap.features.capacityEnforcement).toBe('controlled_mode_only');
    expect(await bz().integration.bootstrapState(A._id)).toBeNull();
  });
});

describe('health and connection transitions (D12)', () => {
  it('reports the sync lag, webhook state and runtime reachability with named issues', async () => {
    const A = await e.app('Health A', ['w1'], SELF);
    const down = { up: false };
    const h1 = await withRuntime(down).health(e.scope(A));
    expect(h1.status).toBe('degraded');
    expect(h1.issues.map((i) => i.code)).toEqual(expect.arrayContaining(['runtime_unreachable', 'no_webhook']));
    expect(h1.runtime).toEqual({ reachable: false, mode: 'controlled' });
    down.up = true;
    const hook = await e.h.ctx.webhooks.create(A._id, { url: 'https://hooks.example.com/bz', events: ['call.incoming'] }, 'owner-1');
    const h2 = await withRuntime(down).health(e.scope(A));
    expect(h2.status).toBe('healthy');
    expect(h2.webhooks).toMatchObject({ endpoints: 1, enabled: 1, failing: 0 });

    // consecutive failures and an old undelivered event make it degraded; a receiver that keeps failing makes it down
    await col('webhook_endpoints').updateOne({ _id: hook.endpoint._id }, { $set: { consecutive_failures: 4 } });
    const h3 = await withRuntime(down).health(e.scope(A));
    expect(h3.status).toBe('degraded');
    expect(h3.issues.map((i) => i.code)).toContain('webhook_failing');
    await col('webhook_endpoints').updateOne({ _id: hook.endpoint._id }, { $set: { consecutive_failures: 12 } });
    const h4 = await withRuntime(down).health(e.scope(A));
    expect(h4.status).toBe('down');
    expect(h4.issues.map((i) => i.code)).toContain('webhook_unreachable');
    await col('webhook_endpoints').updateOne({ _id: hook.endpoint._id }, { $set: { consecutive_failures: 0 } });

    await col('webhook_dispatches').insertOne({
      _id: randomUUID(), event_id: randomUUID(), app_id: A._id, endpoint_id: hook.endpoint._id, event_type: 'call.incoming', sequence: 1, state: 'retrying', attempts: 2, max_attempts: 8,
      next_attempt_at: new Date(), lease_owner: null, lease_until: null, last_attempt_at: null, last_http_status: 500, last_error: 'x', dead_reason: null, replays: 0,
      created_at: new Date(Date.now() - 30 * 60_000), updated_at: new Date(), finished_at: null, expires_at: null,
    });
    const h5 = await withRuntime(down).health(e.scope(A));
    expect(h5.issues.map((i) => i.code)).toContain('webhook_backlog');
  });

  it('connected / degraded / disconnected events are published once per transition, also under concurrent evaluation', async () => {
    const A = await e.app('Health B', ['w1'], SELF);
    await e.h.ctx.webhooks.create(A._id, { url: 'https://hooks.example.com/bz2', events: ['call.incoming'] }, 'owner-1');
    const rt = { up: true };
    const svc = withRuntime(rt);
    const scope = e.scope(A);

    // nobody has called yet: the state is remembered but nothing is announced
    expect((await svc.health(scope)).status).toBe('healthy');
    expect(await types(A._id, 'integration.')).toEqual([]);

    // first real use (a token was issued): the next evaluation of a changed state is announced
    await col('applications').updateOne({ _id: A._id }, { $set: { last_token_at: new Date() } });
    await svc.recordEvidence(A._id, 'first_token');
    rt.up = false;
    await Promise.all([1, 2, 3, 4, 5].map(() => svc.health(scope)));
    await svc.health(scope);
    expect(await types(A._id, 'integration.')).toEqual(['integration.degraded']);

    rt.up = true;
    await Promise.all([1, 2, 3].map(() => svc.health(scope)));
    expect(await types(A._id, 'integration.')).toEqual(['integration.degraded', 'integration.connected']);

    await col('applications').updateOne({ _id: A._id }, { $set: { status: 'disabled' } });
    await Promise.all([1, 2].map(() => svc.health(scope)));
    await svc.health(scope);
    expect(await types(A._id, 'integration.')).toEqual(['integration.degraded', 'integration.connected', 'integration.disconnected']);
    const last = await col('event_outbox').findOne({ app_id: A._id, type: 'integration.disconnected' });
    expect(JSON.parse(last.body).data).toMatchObject({ state: 'disconnected', previous: 'connected', reasons: ['application_disabled'] });

    // the sweeper evaluates too, without repeating an already announced state
    await svc.tick();
    expect(await types(A._id, 'integration.')).toHaveLength(3);
  });
});

describe('bootstrap evidence (spec 5)', () => {
  it('steps flip only on real evidence and keep the first time', async () => {
    const A = await e.app('Boot A', ['w1'], SELF);
    const id = A._id;
    const get = () => bz().integration.bootstrapState(id);
    const hook = await e.h.ctx.webhooks.create(id, { url: 'https://hooks.example.com/bz3', events: ['call.incoming'] }, 'owner-1');

    // claims without evidence are not recorded
    await col('applications').updateOne({ _id: id }, { $set: { status: 'pending', last_token_at: null } });
    await bz().integration.recordEvidence(id, 'first_token');
    await bz().integration.recordEvidence(id, 'webhook_verified', { endpointId: hook.endpoint._id });
    await bz().integration.recordEvidence(id, 'first_snapshot');
    await bz().integration.recordEvidence(id, 'activated');
    const none = await get();
    expect(none?.first_token_at ?? null).toBeNull();
    expect(none?.webhook_verified_at ?? null).toBeNull();
    expect(none?.first_snapshot_at ?? null).toBeNull();
    expect(none?.activated_at ?? null).toBeNull();

    // a failed or foreign test delivery is no verification
    await delivery(id, hook.endpoint._id, 'webhook.test', 'failed');
    await delivery(id, hook.endpoint._id, 'call.incoming', 'delivered');
    await bz().integration.recordEvidence(id, 'webhook_verified', { endpointId: hook.endpoint._id });
    expect((await get())?.webhook_verified_at ?? null).toBeNull();
    const other = await e.app('Boot Other', ['x1']);
    await bz().integration.recordEvidence(id, 'webhook_verified', { endpointId: 'does-not-exist' });
    expect((await get())?.webhook_verified_at ?? null).toBeNull();

    // real evidence
    await delivery(id, hook.endpoint._id, 'webhook.test', 'delivered');
    await bz().integration.recordEvidence(id, 'webhook_verified', { endpointId: hook.endpoint._id });
    const v = await get();
    expect(v?.webhook_verified_at).toBeInstanceOf(Date);
    expect(v?.webhook_verified_endpoint_id).toBe(hook.endpoint._id);
    expect(other._id).not.toBe(id);

    await col('applications').updateOne({ _id: id }, { $set: { last_token_at: new Date('2026-01-02T03:04:05Z') } });
    await bz().integration.recordEvidence(id, 'first_token');
    const t1 = (await get())!.first_token_at!;
    expect(t1.toISOString()).toBe('2026-01-02T03:04:05.000Z');
    await col('applications').updateOne({ _id: id }, { $set: { last_token_at: new Date() } });
    await bz().integration.recordEvidence(id, 'first_token');
    expect((await get())!.first_token_at!.getTime()).toBe(t1.getTime()); // first evidence wins

    await bz().integration.recordEvidence(id, 'activated');
    expect((await get())?.activated_at ?? null).toBeNull(); // status is still pending
    await col('applications').updateOne({ _id: id }, { $set: { status: 'active' } });
    await bz().integration.recordEvidence(id, 'activated');
    expect((await get())?.activated_at).toBeInstanceOf(Date);
  });

  it('activation checks follow the evidence and the real state', async () => {
    const A = await e.app('Boot B', ['w1'], SELF);
    const id = A._id;
    const state = (checks: { code: string; ok: boolean }[]) => Object.fromEntries(checks.map((c) => [c.code, c.ok]));
    const c0 = state(await bz().integration.activationChecks(id));
    expect(c0).toMatchObject({ integration_scope: true, token_issued: false, capabilities_fetched: false, webhook_registered: false, webhook_verified: false, snapshot_completed: false });

    await col('applications').updateOne({ _id: id }, { $set: { last_token_at: new Date() } });
    await bz().integration.recordEvidence(id, 'first_token');
    await bz().integration.capabilities(e.scope(A), ['integration:read']);
    const hook = await e.h.ctx.webhooks.create(id, { url: 'https://hooks.example.com/bz4', events: ['call.incoming'] }, 'owner-1');
    await delivery(id, hook.endpoint._id, 'webhook.test', 'delivered');
    await bz().integration.recordEvidence(id, 'webhook_verified');
    const scope = e.scope(A);
    for (const resource of ['workstations', 'agencies', 'dids', 'channel_allocations', 'sip_endpoints', 'whatsapp_accounts', 'entitlements'] as const) {
      await bz().sync.snapshot(scope, { resource, limit: 50 });
    }
    const c1 = await bz().integration.activationChecks(id);
    expect(state(c1)).toMatchObject({ token_issued: true, capabilities_fetched: true, webhook_registered: true, webhook_verified: true, snapshot_completed: true });
    expect(c1.every((c) => c.message.length > 0)).toBe(true);

    await col('webhook_endpoints').updateOne({ _id: hook.endpoint._id }, { $set: { enabled: false } });
    expect(state(await bz().integration.activationChecks(id)).webhook_registered).toBe(false);
  });
});
