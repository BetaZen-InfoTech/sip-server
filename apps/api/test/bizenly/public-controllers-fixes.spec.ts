import { BizenlyScheduler } from '../../src/bizenly/scheduler';
import { sweepSelfServiceWebhooks } from '../../src/bizenly/webhook-selfservice';
import { whatsappChangeHook } from '../../src/bizenly/whatsapp-events';
import { SipPresence } from '../../src/bizenly/sip-presence';
import { BINDING_RULES } from '../../src/public-api/binding-rules';
import { routeSpec } from '../../src/public-api/contract';
import { BZ, boot, code, party, type Party } from './api-bz-support';
import type { DidEnv } from './did-support';

/** Fixes of the public-controllers review (idempotency isolation, binding rules, scopes, webhook policy, events, IVR routes). Real HTTP. */

const SELF = { didSelfService: true, didPool: 'all_available', maxDids: 20 } as const;
let e: DidEnv;
let A: Party;
let B: Party;
beforeEach(async () => {
  e = await boot();
  A = await party(e, 'FixA', ['w1', 'w2'], SELF);
  B = await party(e, 'FixB', ['b1'], SELF);
}, 120_000);
afterEach(async () => e.close());

const col = (n: string) => e.h.db.col(n as never) as any;
const eventTypes = async (appId: string): Promise<string[]> => (await col('event_outbox').find({ app_id: appId }).toArray()).map((r: any) => r.type as string);

describe('idempotency never replays across bindings', () => {
  it('a token bound to another workstation cannot read the stored response of the same key', async () => {
    const key = 'idem-fix-shared-0001';
    const body = { workstationId: 'w1', displayName: 'Desk' };
    const first = await A.t.post(`${BZ}/sip/endpoints`, body, key);
    expect(first.status).toBe(201);
    const w2 = await A.bound({ workstation_id: 'w2' });
    const replay = await w2.post(`${BZ}/sip/endpoints`, body, key);
    expect([replay.status, code(replay)]).toEqual([422, 'idempotency_key_reused']);
    expect(JSON.stringify(replay.body)).not.toContain(first.body.endpoint.id);
    // the same binding still replays
    const own = await A.t.post(`${BZ}/sip/endpoints`, body, key);
    expect(own.status).toBe(201);
    expect(own.headers['idempotent-replayed']).toBe('true');
  });
});

describe('binding rules', () => {
  it('recording routes are closed to unbound tokens of an application that requires binding', async () => {
    for (const id of ['listRecordings', 'getRecording', 'createRecordingAccess']) expect(BINDING_RULES[id]!.unbound).not.toBe('allow');
    await e.h.ctx.profiles.save(A.app, { bizenly: { requireBinding: 'workstation' } }, { id: 'owner-1' });
    const list = await A.t.get('/v1/recordings');
    expect([list.status, code(list)]).toEqual([403, 'binding_required']);
    const one = await A.t.get('/v1/recordings/11111111-1111-4111-8111-111111111111');
    expect([one.status, code(one)]).toEqual([403, 'binding_required']);
  });

  it('a voice-account-bound token cannot read the workstation-wide Bizenly views', async () => {
    const r = await A.t.post(`${BZ}/sip/endpoints`, { workstationId: 'w1', displayName: 'Desk' }, 'idem-fix-va-0001');
    expect(r.status).toBe(201);
    const vb = await A.bound({ voice_account_id: r.body.endpoint.id });
    for (const p of ['sip/endpoints', 'whatsapp-sip/accounts', 'workstations/w1/usage', 'usage', 'operations', 'dids', 'workstations']) {
      const res = await vb.get(`${BZ}/${p}`);
      expect([p, res.status, code(res)]).toEqual([p, 403, 'binding_not_allowed']);
    }
    // the workstation-bound token still reads them
    const wb = await A.bound({ workstation_id: 'w1' });
    expect((await wb.get(`${BZ}/sip/endpoints`)).status).toBe(200);
  });
});

describe('sync/resync is a write', () => {
  it('needs workstations:manage, integration:read is not enough', async () => {
    expect(routeSpec('bzSyncResync').scope).toBe('workstations:manage');
    const reader = await e.h.mkApp('Reader fix', { kind: 'bizenly', mapping: { bizenlyApplicationId: 'b-reader', agencies: [{ agencyId: 'ag-R', workstationIds: ['wr'] }] }, scopes: ['integration:read'] });
    expect((await reader.get(`${BZ}/sync/status`)).status).toBe(200);
    const r = await reader.post(`${BZ}/sync/resync`, {}, 'idem-fix-resync-0001');
    expect([r.status, code(r)]).toEqual([403, 'insufficient_scope']);
  });
});

describe('scheduler shutdown', () => {
  it('stop() returns within its deadline even when a job never finishes', async () => {
    const s = new BizenlyScheduler([{ name: 'stuck', everyMs: 60_000, run: () => new Promise(() => undefined) }], () => undefined);
    void s.runOnce();
    const t0 = Date.now();
    await s.stop(150);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('stop() waits for a job that finishes before the deadline', async () => {
    let done = false;
    const s = new BizenlyScheduler([{ name: 'quick', everyMs: 60_000, run: async () => { await new Promise((r) => setTimeout(r, 60)); done = true; } }], () => undefined);
    void s.runOnce();
    await s.stop(2000);
    expect(done).toBe(true);
  });
});

describe('webhook self-service follows the owner list for the whole life of an endpoint', () => {
  it('shrinking the host list disables the endpoint; test and redeliver are then refused', async () => {
    await e.h.ctx.bz.entitlements.put(A.app._id, { webhookSelfService: true } as never, { type: 'owner', id: 'owner-1' }, {});
    await e.h.db.col('app_entitlements').updateOne({ _id: A.app._id as never }, { $set: { webhook_allowed_hosts: ['hooks.example.com'] } as never });
    e.h.ctx.bz.entitlements.invalidate(A.app._id);
    const c = await A.t.post(`${BZ}/webhooks`, { url: 'https://hooks.example.com/in', events: ['call.answered'] });
    expect(c.status).toBe(201);
    const id = c.body.webhook.id as string;
    // an owner-created endpoint is not touched by the policy
    const ownerHook = await e.h.ctx.webhooks.create(A.app._id, { url: 'https://other.example.net/x', events: ['call.answered'] }, 'owner-1');
    await e.h.db.col('app_entitlements').updateOne({ _id: A.app._id as never }, { $set: { webhook_allowed_hosts: [] } as never });
    e.h.ctx.bz.entitlements.invalidate(A.app._id);
    expect(await sweepSelfServiceWebhooks({ store: e.h.ctx.store, audit: e.h.ctx.audit, entitlements: e.h.ctx.bz.entitlements, now: () => new Date() })).toBe(1);
    expect((await e.h.ctx.webhooks.get(A.app._id, id)).enabled).toBe(false);
    expect((await e.h.ctx.webhooks.get(A.app._id, ownerHook.endpoint._id)).enabled).toBe(true);
    const t = await A.t.post(`${BZ}/webhooks/${id}/test`, {}, 'idem-fix-hook-0001');
    expect([t.status, code(t)]).toEqual([403, 'webhook_host_not_allowed']);
    const rd = await A.t.post(`${BZ}/webhooks/${id}/redeliver`, { deadSince: new Date(0).toISOString() });
    expect([rd.status, code(rd)]).toEqual([403, 'webhook_host_not_allowed']);
  });
});

describe('workstation session limits are never silently set to 0', () => {
  it('allocating channels without session fields sets no workstation limit (null); a later PATCH keeps the current value; null removes a limit', async () => {
    await e.h.ctx.bz.entitlements.put(A.app._id, { channelSelfService: true, channelsTotal: 10, aiSessionsTotal: 4, translationSessionsTotal: 3 } as never, { type: 'owner', id: 'owner-1' }, {});
    const first = await A.t.post(`${BZ}/channels/allocate`, { workstationId: 'w1', channels: 2 }, 'idem-fix-chan-0001');
    expect(first.status).toBe(200);
    // not 0 (which would switch AI, translation and conferencing off) and not the application's whole total (which would starve the others)
    expect(first.body.allocation).toMatchObject({ aiSessions: null, translationSessions: null, conferenceLegs: null });
    routeSpec('bzAllocateChannels').response.schema.parse(first.body);
    const stored = await col('channel_allocations').findOne({ workstation_id: 'w1' });
    expect(stored).toMatchObject({ ai_sessions: null, translation_sessions: null, conference_legs: null });
    const set = await A.t.patch(`${BZ}/workstations/w1/channels`, { channels: 3, aiSessions: 1 });
    expect(set.status).toBe(200);
    expect(set.body.allocation).toMatchObject({ channels: 3, aiSessions: 1, translationSessions: null });
    const omit = await A.t.patch(`${BZ}/workstations/w1/channels`, { channels: 2 });
    expect(omit.body.allocation).toMatchObject({ channels: 2, aiSessions: 1, translationSessions: null });
    // an explicit 0 still means none, and null removes the workstation's own limit again
    const zero = await A.t.patch(`${BZ}/workstations/w1/channels`, { channels: 2, aiSessions: 0 });
    expect(zero.body.allocation).toMatchObject({ aiSessions: 0 });
    const cleared = await A.t.patch(`${BZ}/workstations/w1/channels`, { channels: 2, aiSessions: null });
    expect(cleared.body.allocation).toMatchObject({ aiSessions: null });
    // an explicit limit is still bounded by the application total
    const over = await A.t.patch(`${BZ}/workstations/w1/channels`, { channels: 2, aiSessions: 5 });
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('capacity_exceeded');
  });
});

describe('WhatsApp account events and fields', () => {
  it('the owner activation publishes whatsapp.sip.activated and the account view carries the mapping fields', async () => {
    const p = await A.t.post(`${BZ}/whatsapp-sip/provision`, { workstationId: 'w1', phoneNumberId: '110000000000009', wabaId: '220000000000009', businessNumber: '+919810000009' }, 'idem-fix-wa-0001');
    expect(p.status).toBe(201);
    expect(p.body).toMatchObject({ transport: 'tls', mediaEncryption: { protocol: 'srtp' }, outboundEnabled: false, route: { kind: 'none', flowId: null, agentId: null, voiceAccountId: null }, lastError: null, callingStatus: null });
    routeSpec('bzProvisionWhatsappSip').response.schema.parse(p.body);
    const before = await col('meta_connections').findOne({ _id: p.body.id });
    const hook = whatsappChangeHook({ store: e.h.ctx.store, emitter: e.h.ctx.bz.emitter, log: () => undefined });
    await hook({ ...before, state: 'active', version: before.version + 1 }, before);
    expect(await eventTypes(A.app._id)).toContain('whatsapp.sip.activated');
    const rows = await col('integration_changes').find({ app_id: A.app._id, resource_type: 'whatsapp_account', resource_id: p.body.id }).toArray();
    expect(rows.length).toBeGreaterThan(0);
    // another application's connection never produces a row for this one; an unchanged signature publishes nothing
    const n = (await col('event_outbox').find({ app_id: A.app._id, type: 'whatsapp.sip.activated' }).toArray()).length;
    await hook({ ...before, version: before.version + 1 }, before);
    expect((await col('event_outbox').find({ app_id: A.app._id, type: 'whatsapp.sip.activated' }).toArray()).length).toBe(n);
  });
});

describe('sip.endpoint.registered / unregistered', () => {
  it('are published on real transitions only, never on the first observation or an unreadable ARI', async () => {
    const r = await A.t.post(`${BZ}/sip/endpoints`, { workstationId: 'w1', displayName: 'Desk' }, 'idem-fix-pres-0001');
    expect(r.status).toBe(201);
    await e.h.markApplied();
    const username = r.body.sip.username as string;
    let state: string | null = 'offline';
    const sip = { liveStatus: async () => (state === null ? { reachable: false, endpoints: [] } : { reachable: true, endpoints: [{ resource: username, state, channelCount: 0 }] }) };
    const p = new SipPresence({ store: e.h.ctx.store, sip: sip as never, emitter: e.h.ctx.bz.emitter, now: () => new Date(), log: () => undefined });
    const count = async (t: string) => (await col('event_outbox').find({ app_id: A.app._id, type: t }).toArray()).length;
    await p.tick(); // first observation: seeded, nothing announced
    expect([await count('sip.endpoint.registered'), await count('sip.endpoint.unregistered')]).toEqual([0, 0]);
    state = 'online';
    await p.tick();
    expect(await count('sip.endpoint.registered')).toBe(1);
    await p.tick(); // no change
    expect(await count('sip.endpoint.registered')).toBe(1);
    state = null;
    await p.tick(); // ARI unreadable: nothing is guessed
    expect(await count('sip.endpoint.unregistered')).toBe(0);
    state = 'offline';
    await p.tick();
    expect(await count('sip.endpoint.unregistered')).toBe(1);
    const row = await col('integration_changes').find({ app_id: A.app._id, resource_type: 'sip_endpoint' }).sort({ seq: -1 }).limit(1).toArray();
    expect(row[0].data).toMatchObject({ registered: false });
    expect(JSON.stringify(row[0].data)).not.toMatch(/password/i);
    // other application's events are untouched
    expect(await eventTypes(B.app._id)).not.toContain('sip.endpoint.registered');
  });
});

describe('billing.adjusted', () => {
  it('a price-side adjustment is announced to its application; a cost-side one is not', async () => {
    const ledger = e.h.ctx.billing.ledger;
    const input = (side: 'price' | 'cost') => ({ appId: A.app._id, side, currency: 'INR', amount: '-12.50', reason: 'goodwill credit', period: '2026-11' });
    await ledger.adjust(input('price'), 'owner-1', {});
    await ledger.adjust(input('cost'), 'owner-1', {});
    const ev = (await col('event_outbox').find({ app_id: A.app._id, type: 'billing.adjusted' }).toArray()) as { body: string }[];
    expect(ev).toHaveLength(1);
    const data = JSON.parse(ev[0]!.body).data;
    expect(data).toMatchObject({ period: '2026-11', currency: 'INR' });
    expect(JSON.stringify(data)).not.toContain('goodwill');
    expect(await eventTypes(B.app._id)).not.toContain('billing.adjusted');
  });
});

describe('a disabled application takes no inbound call on its numbers', () => {
  it('an IVR-routed number of a disabled application is refused at the gate and starts no flow; enabling restores it exactly', async () => {
    const NUM = '+911140990001';
    const didId = await e.did(NUM);
    expect((await A.t.post(`${BZ}/dids/assign`, { didId, workstationId: 'w1' }, 'idem-fix-susp-0001')).status).toBe(200);
    await col('did_routes').insertOne({ _id: NUM, target: { kind: 'ivr', flow_id: 'flow-susp' }, app_id: A.app._id, updated_at: new Date(), updated_by: 'x' });
    const routes = e.h.ctx.voice.didRoutes;
    const decide = () => routes.decide('jio-main', NUM, async () => true);
    const gate = () => routes.admission({ trunk: 'jio-main', exten: NUM });
    routes.invalidate();
    expect((await decide()).decision).toMatchObject({ kind: 'ivr', flowId: 'flow-susp' });
    expect((await gate()).action).toBe('continue');
    await e.h.ctx.apps.setStatus(A.app._id, 'disabled', 'owner-1');
    routes.invalidate();
    expect((await decide()).decision).toBeNull();
    expect((await gate()).action).toBe('reject');
    // another application's number is not affected
    const otherNum = '+911140990002';
    const otherId = await e.did(otherNum);
    expect((await B.t.post(`${BZ}/dids/assign`, { didId: otherId, workstationId: 'b1' }, 'idem-fix-susp-0002')).status).toBe(200);
    expect((await routes.admission({ trunk: 'jio-main', exten: otherNum })).action).toBe('continue');
    await e.h.ctx.apps.setStatus(A.app._id, 'active', 'owner-1');
    routes.invalidate();
    expect((await decide()).decision).toMatchObject({ kind: 'ivr', flowId: 'flow-susp' });
    expect((await gate()).action).toBe('continue');
    // the outbound API is refused while disabled (the token is gone)
    await e.h.ctx.apps.setStatus(A.app._id, 'disabled', 'owner-1');
    expect((await A.t.post('/v1/calls', { from: 'x', to: '+919811111111' })).status).toBe(401);
  });
});
