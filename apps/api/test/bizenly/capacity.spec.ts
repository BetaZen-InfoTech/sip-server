import { randomUUID } from 'node:crypto';
import type { ApplicationDoc } from '../../src/apps/application.service';
import { ownerScope } from '../../src/bizenly/access';
import { Capacity, CapacityGateImpl } from '../../src/bizenly/capacity.service';
import type { AppEntitlementsDoc, ChannelAllocationDoc, ChannelReservationDoc, ExternalWorkstationDoc } from '../../src/bizenly/model';
import type { AdmitResult, BzScope } from '../../src/bizenly/ports';
import type { CallSessionDoc } from '../../src/telephony/call-model';
import { makeV1Harness, type V1Harness } from '../support/app-harness';
import { until } from '../support/call-harness';
import { formatNumber, type NumberFormat } from '../../src/telephony/sip-model';

/** 0.9.0 channels and capacity (design D7, D9 caller ID): allocations, the live gate, the reconciler and the call paths. */

let h: V1Harness;
beforeAll(async () => {
  h = await makeV1Harness();
});
afterAll(async () => h.closeAll());

const OWNER = { type: 'owner' as const, id: 'owner-1' };
let n = 0;

interface World {
  app: ApplicationDoc;
  tenant: Record<string, string>;
}

const appScope = (app: ApplicationDoc, tenantIds: string[] | null = null): BzScope => ({ appId: app._id, actor: { type: 'application', id: app._id }, meta: {}, tenantIds, tokenId: `tok-${app._id}` });
const allocs = () => h.db.col<ChannelAllocationDoc>('channel_allocations');
const resv = () => h.db.col<ChannelReservationDoc>('channel_reservations');
const alloc = (tenantId: string) => allocs().findOne({ _id: tenantId });
const ent = (appId: string) => h.db.col<AppEntitlementsDoc>('app_entitlements').findOne({ _id: appId });
const outbox = (appId: string, type: string) => h.db.col<{ type: string; body: string }>('event_outbox').find({ app_id: appId, type }).toArray();
const gate = () => h.ctx.bz.capacityGate;
const capacity = () => h.ctx.bz.capacity;

async function upsertWorkstation(appId: string, workstationId: string, tenantId: string): Promise<void> {
  const t = new Date();
  const doc: Omit<ExternalWorkstationDoc, 'app_id' | 'workstation_id'> = {
    _id: randomUUID(),
    agency_id: 'ag-1',
    tenant_id: tenantId,
    status: 'active',
    source: 'owner_mapping',
    display_name: null,
    external_tenant_id: null,
    subscription_id: null,
    services: [],
    metadata: {},
    default_incoming_did_id: null,
    default_outgoing_did_id: null,
    voice_account_id: null,
    status_reason: null,
    suspended_at: null,
    archived_at: null,
    decommissioned_at: null,
    decommission_operation_id: null,
    version: 1,
    created_at: t,
    updated_at: t,
    created_by: { type: 'system', id: 'test' },
    updated_by: { type: 'system', id: 'test' },
  };
  await h.db.col<ExternalWorkstationDoc>('external_workstations').updateOne({ app_id: appId, workstation_id: workstationId }, { $setOnInsert: { ...doc, app_id: appId, workstation_id: workstationId } }, { upsert: true });
}

async function world(wsIds: string[] = ['ws-1', 'ws-2'], entitlements: Record<string, unknown> = {}): Promise<World> {
  n++;
  const a = await h.mkApp(`Capacity ${n}`, { kind: 'bizenly', mapping: { bizenlyApplicationId: `cap-${n}`, agencies: [{ agencyId: 'ag-1', workstationIds: wsIds }] }, policy: { maxConcurrentCalls: 100, callsPerMinute: 600 } });
  await h.ctx.tenancy.importFromMapping(a.app, OWNER);
  const tenants = await h.db.col<{ _id: string; external_ref: string }>('tenants').find({ app_id: a.app._id }).toArray();
  const tenant = Object.fromEntries(tenants.map((t) => [t.external_ref, t._id])) as Record<string, string>;
  for (const ws of wsIds) await upsertWorkstation(a.app._id, ws, tenant[ws]!);
  await h.ctx.bz.entitlements.put(a.app._id, { channelsTotal: 10, channelSelfService: true, aiSessionsTotal: 5, translationSessionsTotal: 5, ...entitlements } as never, OWNER, {});
  return { app: a.app, tenant };
}

const put = (w: World, ws: string, input: Record<string, unknown>, scope: BzScope = ownerScope(w.app._id, 'owner-1', {})) => capacity().put(scope, ws, input as never);
const admit = (w: World, ws: string, o: Partial<{ sessionId: string; did: string | null; direction: 'inbound' | 'outbound' | 'internal' }> = {}, g = gate()) =>
  g.admit({ sessionId: o.sessionId ?? randomUUID(), appId: w.app._id, tenantId: w.tenant[ws]!, did: o.did ?? null, direction: o.direction ?? 'outbound' });
const refusedWith = (r: AdmitResult) => (r.ok ? null : r.limit);

describe('channel allocations', () => {
  it('dedicated channels are committed atomically: concurrent allocations from separate service instances never pass channelsTotal', async () => {
    const ids = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6'];
    const w = await world(ids, { channelsTotal: 10 });
    const results = await Promise.allSettled(ids.map((id) => new Capacity(h.ctx.bz.deps).put(appScope(w.app), id, { mode: 'dedicated', channels: 3 } as never)));
    const ok = results.filter((r) => r.status === 'fulfilled');
    const bad = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(ok).toHaveLength(3);
    for (const r of bad) expect(r.reason).toMatchObject({ status: 409, code: 'capacity_exceeded' });
    expect((await ent(w.app._id))!.channels_committed).toBe(9);
    const rows = await allocs().find({ app_id: w.app._id }).toArray();
    expect(rows.reduce((s, a) => s + a.channels, 0)).toBe(9);
    // Shared mode commits nothing.
    const left = ids.find((id) => !rows.some((r) => r.workstation_id === id))!;
    await put(w, left, { mode: 'shared', channels: 4, burst: 2 });
    expect((await ent(w.app._id))!.channels_committed).toBe(9);
  });

  it('versions, self-service, application totals, release, change feed and events', async () => {
    const w = await world(['ws-1', 'ws-2'], { channelsTotal: 6, aiSessionsTotal: 2 });
    const scope = appScope(w.app);
    const v1 = await put(w, 'ws-1', { channels: 4, inboundMax: 2, cps: 5, maxCallDurationSec: 600, aiSessions: 1 }, scope);
    expect(v1).toMatchObject({ workstationId: 'ws-1', enforcement: 'enforced', allocation: { tenantId: w.tenant['ws-1'], mode: 'dedicated', channels: 4, burst: 0, inboundMax: 2, outboundMax: null, cps: 5, maxCallDurationSec: 600, aiSessions: 1, inUse: 0, version: 1 } });
    expect((await ent(w.app._id))!.channels_committed).toBe(4);
    await expect(put(w, 'ws-1', { channels: 3, expectedVersion: 2 }, scope)).rejects.toMatchObject({ status: 409, code: 'version_conflict' });
    const v2 = await put(w, 'ws-1', { channels: 2, expectedVersion: 1 }, scope);
    expect(v2.allocation).toMatchObject({ channels: 2, version: 2, inboundMax: null });
    expect((await ent(w.app._id))!.channels_committed).toBe(2);
    await expect(put(w, 'ws-2', { channels: 5 }, scope)).rejects.toMatchObject({ status: 409, code: 'capacity_exceeded' });
    await expect(put(w, 'ws-2', { channels: 1, aiSessions: 3 }, scope)).rejects.toMatchObject({ status: 409, code: 'capacity_exceeded' });
    await expect(put(w, 'ws-2', { channels: 1, inboundMax: 2 }, scope)).rejects.toMatchObject({ status: 422, code: 'validation_failed' });
    // a bound token reaches only its own workstation
    await expect(capacity().get(appScope(w.app, [w.tenant['ws-2']!]), 'ws-1')).rejects.toMatchObject({ status: 403, code: 'binding_mismatch' });
    expect((await capacity().usage(appScope(w.app, [w.tenant['ws-2']!]))).workstations).toEqual([]);
    // self-service off: the application may read but not change; the owner still can
    await h.ctx.bz.entitlements.put(w.app._id, { channelSelfService: false } as never, OWNER, {});
    await expect(put(w, 'ws-2', { channels: 1 }, scope)).rejects.toMatchObject({ status: 403, code: 'self_service_disabled' });
    await put(w, 'ws-2', { channels: 1 });
    const usage = await capacity().usage(scope);
    expect(usage).toMatchObject({ applicationId: w.app._id, channelsTotal: 6, channelsCommitted: 3, inUse: 0 });
    expect(usage.workstations.map((x) => x.workstationId).sort()).toEqual(['ws-1', 'ws-2']);
    const byAgency = await capacity().utilisation!(scope, 'agency');
    expect(byAgency.items).toEqual([expect.objectContaining({ key: 'ag-1', workstations: 2, channels: 3, inUse: 0 })]);
    // release gives the dedicated channels back; releasing again is a no-op
    const rel = await capacity().release(ownerScope(w.app._id, 'owner-1', {}), { workstationId: 'ws-1' } as never);
    expect(rel).toMatchObject({ workstationId: 'ws-1', allocation: null });
    expect((await ent(w.app._id))!.channels_committed).toBe(1);
    expect((await capacity().get(scope, 'ws-1')).allocation).toBeNull();
    await capacity().release(ownerScope(w.app._id, 'owner-1', {}), { workstationId: 'ws-1' } as never);
    expect((await ent(w.app._id))!.channels_committed).toBe(1);
    // the allocation history keeps every held period: 4 channels, then 2, then closed by the release
    const hist = await h.db.col<{ channels: number; ended_at: Date | null }>('channel_allocation_history').find({ app_id: w.app._id, tenant_id: w.tenant['ws-1'] } as never).sort({ started_at: 1 }).toArray();
    expect(hist.map((x) => [x.channels, x.ended_at !== null])).toEqual([[4, true], [2, true]]);
    const feed = await h.db.col<{ resource_type: string; resource_id: string; op: string; version: number }>('integration_changes').find({ app_id: w.app._id, resource_type: 'channel_allocation' }).sort({ seq: 1 }).toArray();
    expect(feed.map((c) => [c.resource_id === w.tenant['ws-1'] ? 'ws-1' : 'ws-2', c.op, c.version])).toEqual([
      ['ws-1', 'upsert', 1],
      ['ws-1', 'upsert', 2],
      ['ws-2', 'upsert', 1],
      ['ws-1', 'delete', 3],
    ]);
    expect((await outbox(w.app._id, 'channel.allocated')).length).toBe(3);
    expect((await outbox(w.app._id, 'channel.released')).length).toBe(1);
    expect(await h.db.col('audit_logs').countDocuments({ action: { $in: ['bizenly.channels.allocate', 'bizenly.channels.update', 'bizenly.channels.release'] }, 'details.appId': w.app._id })).toBe(4);
  });
});

describe('capacity gate', () => {
  it('30 concurrent admissions against a limit of 5 admit exactly 5 (two gate instances); release frees a channel', async () => {
    const w = await world();
    await put(w, 'ws-1', { channels: 5 });
    const other = new CapacityGateImpl(h.ctx.bz.deps);
    const sids = Array.from({ length: 30 }, () => randomUUID());
    const results = await Promise.all(sids.map((sid, i) => admit(w, 'ws-1', { sessionId: sid }, i % 2 ? other : gate())));
    const admitted = sids.filter((_, i) => results[i]!.ok);
    expect(admitted).toHaveLength(5);
    expect(new Set(results.filter((r) => !r.ok).map(refusedWith))).toEqual(new Set(['workstation_channels']));
    expect(await resv().countDocuments({ tenant_id: w.tenant['ws-1'] })).toBe(5);
    expect(await alloc(w.tenant['ws-1']!)).toMatchObject({ in_use: 5, in_use_outbound: 5, in_use_inbound: 0 });
    const ev = await outbox(w.app._id, 'channel.limit.reached');
    expect(ev.length).toBeGreaterThanOrEqual(1);
    expect(JSON.parse(ev[0]!.body)).toMatchObject({ workstationId: 'ws-1', data: { limit: 'workstation_channels', max: 5, workstationId: 'ws-1' } });
    // an admitted session asking again is still admitted (idempotent), nothing more is counted
    expect(await admit(w, 'ws-1', { sessionId: admitted[0]! })).toEqual({ ok: true, reserved: true });
    expect((await alloc(w.tenant['ws-1']!))!.in_use).toBe(5);
    await gate().release(admitted[0]!);
    await gate().release(admitted[0]!);
    expect((await alloc(w.tenant['ws-1']!))!.in_use).toBe(4);
    expect((await admit(w, 'ws-1')).ok).toBe(true);
    expect(refusedWith(await admit(w, 'ws-1'))).toBe('workstation_channels');
  });

  it('a tenant without an allocation row is not limited and holds nothing; internal calls are never counted', async () => {
    const w = await world();
    for (let i = 0; i < 20; i++) expect(await admit(w, 'ws-2', { direction: i % 2 ? 'inbound' : 'outbound' })).toEqual({ ok: true, reserved: false });
    expect(await resv().countDocuments({ app_id: w.app._id })).toBe(0);
    expect(await gate().admitAi({ id: randomUUID(), kind: 'ai', appId: w.app._id, tenantId: w.tenant['ws-2']! })).toEqual({ ok: true, reserved: false });
    await put(w, 'ws-1', { channels: 0 });
    expect(await admit(w, 'ws-1', { direction: 'internal' })).toEqual({ ok: true, reserved: false });
    expect(refusedWith(await admit(w, 'ws-1'))).toBe('workstation_channels');
    // owner calls (no application) are never touched
    expect(await gate().admit({ sessionId: randomUUID(), appId: null, tenantId: null, did: null, direction: 'inbound' })).toEqual({ ok: true, reserved: false });
  });

  it('direction limits and the shared pool (burst) are enforced', async () => {
    const w = await world(['ws-1', 'ws-2'], { channelsTotal: 4 });
    await put(w, 'ws-1', { channels: 3, inboundMax: 1, outboundMax: 2 });
    expect((await admit(w, 'ws-1', { direction: 'inbound' })).ok).toBe(true);
    expect(refusedWith(await admit(w, 'ws-1', { direction: 'inbound' }))).toBe('direction');
    expect((await admit(w, 'ws-1', { direction: 'outbound' })).ok).toBe(true);
    expect((await admit(w, 'ws-1', { direction: 'outbound' })).ok).toBe(true);
    expect(refusedWith(await admit(w, 'ws-1', { direction: 'outbound' }))).toBe('workstation_channels');
    expect(await alloc(w.tenant['ws-1']!)).toMatchObject({ in_use: 3, in_use_inbound: 1, in_use_outbound: 2 });
    // ws-2 is shared with a burst of 3, but the application's remainder is 4 - 3 = 1 channel
    await put(w, 'ws-2', { mode: 'shared', channels: 0, burst: 3 });
    expect((await admit(w, 'ws-2')).ok).toBe(true);
    expect(refusedWith(await admit(w, 'ws-2'))).toBe('workstation_channels');
  });

  it('per-DID max_concurrent applies with or without an allocation', async () => {
    const w = await world();
    const did = '+911140009001';
    await h.ctx.sip.createDid({ number: did, trunkId: h.ids.trunk }, 'owner-1');
    await h.db.col('did_numbers').updateOne({ _id: did as never }, { $set: { max_concurrent: 1 } });
    const first = randomUUID();
    expect(await admit(w, 'ws-2', { sessionId: first, did, direction: 'inbound' })).toEqual({ ok: true, reserved: true });
    expect(refusedWith(await admit(w, 'ws-2', { did, direction: 'inbound' }))).toBe('did_concurrency');
    expect(refusedWith(await admit(w, 'ws-1', { did, direction: 'outbound' }))).toBe('did_concurrency');
    // a new allocation counts the calls the tenant already holds
    await put(w, 'ws-2', { channels: 2 });
    expect(await alloc(w.tenant['ws-2']!)).toMatchObject({ in_use: 1, in_use_inbound: 1 });
    const byDid = await capacity().utilisation!(appScope(w.app), 'did');
    expect(byDid.items).toEqual([expect.objectContaining({ key: did, inUse: 1, limit: 1, utilisationPct: 100 })]);
    await gate().release(first);
    expect((await alloc(w.tenant['ws-2']!))!.in_use).toBe(0);
    expect((await admit(w, 'ws-1', { did })).ok).toBe(true);
  });

  it('AI and translation session limits per workstation', async () => {
    const w = await world();
    await put(w, 'ws-1', { channels: 2, aiSessions: 1, translationSessions: 0 });
    const [a1, a2] = [randomUUID(), randomUUID()];
    const ai = (id: string, kind: 'ai' | 'translation' = 'ai') => gate().admitAi({ id, kind, appId: w.app._id, tenantId: w.tenant['ws-1']! });
    expect(await ai(a1)).toMatchObject({ ok: true, reserved: true });
    expect(await ai(a1)).toMatchObject({ ok: true, reserved: true }); // idempotent
    expect(refusedWith(await ai(a2))).toBe('ai_sessions');
    expect(refusedWith(await ai(a2, 'translation'))).toBe('translation_sessions');
    expect(await alloc(w.tenant['ws-1']!)).toMatchObject({ ai_in_use: 1, translation_in_use: 0, in_use: 0 });
    await gate().releaseAi(a1, 'ai');
    expect((await ai(a2)).ok).toBe(true);
    const ev = (await outbox(w.app._id, 'channel.limit.reached')).map((e) => JSON.parse(e.body).data.limit);
    expect(ev).toEqual(expect.arrayContaining(['ai_sessions', 'translation_sessions']));
  });

  it('calls per second and daily minutes', async () => {
    const w = await world(['ws-1', 'ws-2'], { channelsTotal: 20 });
    let t = Date.now();
    const g = new CapacityGateImpl({ ...h.ctx.bz.deps, now: () => new Date(t) });
    await put(w, 'ws-1', { channels: 10, cps: 2 });
    expect((await admit(w, 'ws-1', {}, g)).ok).toBe(true);
    expect((await admit(w, 'ws-1', {}, g)).ok).toBe(true);
    expect(refusedWith(await admit(w, 'ws-1', {}, g))).toBe('cps');
    t += 1100;
    expect((await admit(w, 'ws-1', {}, g)).ok).toBe(true);
    await put(w, 'ws-2', { channels: 10, dailyMinutes: 2 });
    expect((await admit(w, 'ws-2', {}, g)).ok).toBe(true);
    await h.db.col('call_sessions').insertOne(
      { _id: randomUUID(), a_channel_id: `ch-${randomUUID()}`, state: 'completed', direction: 'outbound', app_id: w.app._id, tenant_id: w.tenant['ws-2'], created_at: new Date(t), answered_at: new Date(t), ended_at: new Date(t), talk_seconds: 150, legs: [] } as never,
      { bypassDocumentValidation: true },
    );
    const g2 = new CapacityGateImpl({ ...h.ctx.bz.deps, now: () => new Date(t) }); // fresh minute cache
    expect(refusedWith(await admit(w, 'ws-2', {}, g2))).toBe('minutes');
  });

  it('a late release of an earlier AI session never frees the slot a newer session of the same call holds', async () => {
    const w = await world();
    await put(w, 'ws-1', { channels: 2, aiSessions: 1 });
    const call = randomUUID();
    const ai = (id = call) => gate().admitAi({ id, kind: 'ai', appId: w.app._id, tenantId: w.tenant['ws-1']! });
    const tok = (r: AdmitResult) => (r.ok ? r.token : undefined);
    const first = await ai();
    expect(tok(first)).toEqual(expect.any(String));
    // stop + start again on the same call: the new admission comes while the old row still exists, the old release after it
    const second = await ai();
    expect(tok(second)).toEqual(expect.any(String));
    expect(tok(second)).not.toBe(tok(first));
    await gate().releaseAi(call, 'ai', tok(first));
    expect(await resv().findOne({ _id: `ai:${call}` })).toMatchObject({ token: tok(second) });
    expect(await alloc(w.tenant['ws-1']!)).toMatchObject({ ai_in_use: 1 });
    expect(refusedWith(await ai(randomUUID()))).toBe('ai_sessions');
    // the same race with both running at once ends with the new holder owning the one slot
    const [, third] = await Promise.all([gate().releaseAi(call, 'ai', tok(second)), ai()]);
    await gate().releaseAi(call, 'ai', tok(second));
    expect(await resv().findOne({ _id: `ai:${call}` })).toMatchObject({ token: tok(third) });
    expect(await alloc(w.tenant['ws-1']!)).toMatchObject({ ai_in_use: 1 });
    // the end of the call gives back its channel and every slot held for it
    expect((await admit(w, 'ws-1', { sessionId: call })).ok).toBe(true);
    await gate().release(call);
    expect(await resv().countDocuments({ tenant_id: w.tenant['ws-1'] })).toBe(0);
    expect(await alloc(w.tenant['ws-1']!)).toMatchObject({ ai_in_use: 0, in_use: 0 });
  });

  it('shared channels and burst need a shared remainder (otherwise every call would be refused)', async () => {
    const w = await world(['ws-1', 'ws-2'], { channelsTotal: 0 });
    await expect(put(w, 'ws-1', { mode: 'shared', channels: 10 })).rejects.toMatchObject({ status: 409, code: 'capacity_exceeded' });
    expect(await alloc(w.tenant['ws-1']!)).toBeNull();
    // an allocation without any channel (a deliberate block) needs no remainder
    expect((await put(w, 'ws-1', { mode: 'shared', channels: 0 })).allocation).toMatchObject({ mode: 'shared', channels: 0, burst: 0 });
    await h.ctx.bz.entitlements.put(w.app._id, { channelsTotal: 3 } as never, OWNER, {});
    await put(w, 'ws-2', { channels: 3 });
    await expect(put(w, 'ws-1', { channels: 0, burst: 2 })).rejects.toMatchObject({ status: 409, code: 'capacity_exceeded' });
    await expect(put(w, 'ws-1', { mode: 'shared', channels: 2 })).rejects.toMatchObject({ status: 409, code: 'capacity_exceeded' });
    // the workstation's own change counts: ws-2 going down to 2 dedicated leaves a remainder of 1 for its burst
    expect((await put(w, 'ws-2', { channels: 2, burst: 1 })).allocation).toMatchObject({ channels: 2, burst: 1 });
    expect((await admit(w, 'ws-2')).ok).toBe(true);
    expect((await admit(w, 'ws-2')).ok).toBe(true);
    expect((await admit(w, 'ws-2')).ok).toBe(true);
    expect(refusedWith(await admit(w, 'ws-2'))).toBe('workstation_channels');
  });

  it('a refusal event is published after the admission chain: admissions of other workstations do not wait for it', async () => {
    const w = await world();
    await put(w, 'ws-1', { channels: 0 });
    await put(w, 'ws-2', { channels: 2 });
    let open!: () => void;
    const held = new Promise<void>((r) => (open = r));
    const real = h.ctx.bz.deps.bus;
    const bus = Object.create(real) as typeof real;
    bus.publish = async (x) => {
      await held; // a slow event write (outbox transaction)
      return real.publish(x);
    };
    const g = new CapacityGateImpl({ ...h.ctx.bz.deps, bus });
    const refused = g.admit({ sessionId: randomUUID(), appId: w.app._id, tenantId: w.tenant['ws-1']!, did: null, direction: 'inbound' });
    const other = await Promise.race([g.admit({ sessionId: randomUUID(), appId: w.app._id, tenantId: w.tenant['ws-2']!, did: null, direction: 'inbound' }), new Promise((r) => setTimeout(() => r('still waiting'), 3000))]);
    expect(other).toMatchObject({ ok: true, reserved: true });
    open();
    expect(refusedWith(await refused)).toBe('workstation_channels');
    expect((await outbox(w.app._id, 'channel.limit.reached')).length).toBeGreaterThanOrEqual(1);
  });

  it('creating an allocation while calls on a limited DID come and go seeds exact counters', async () => {
    for (let round = 0; round < 3; round++) {
      const w = await world();
      const did = `+9111400093${String(10 + round)}`;
      await h.ctx.sip.createDid({ number: did, trunkId: h.ids.trunk }, 'owner-1');
      await h.db.col('did_numbers').updateOne({ _id: did as never }, { $set: { max_concurrent: 50 } });
      const early = Array.from({ length: 6 }, () => randomUUID());
      for (const sid of early) expect((await admit(w, 'ws-1', { sessionId: sid, did, direction: 'inbound' })).ok).toBe(true);
      await Promise.all([
        put(w, 'ws-1', { channels: 10 }),
        ...Array.from({ length: 4 }, () => admit(w, 'ws-1', { did, direction: 'outbound' })),
        ...early.slice(0, 3).map((sid) => gate().release(sid)),
      ]);
      const a = (await alloc(w.tenant['ws-1']!))!;
      const rows = await resv().find({ tenant_id: w.tenant['ws-1'], kind: 'call' }).toArray();
      expect([a.in_use, a.in_use_inbound, a.in_use_outbound]).toEqual([rows.length, rows.filter((r) => r.direction === 'inbound').length, rows.filter((r) => r.direction === 'outbound').length]);
    }
  });

  it('reconciliation (sync) repairs every counter field from one snapshot of the reservations', async () => {
    const w = await world();
    await put(w, 'ws-1', { channels: 5, aiSessions: 1 });
    expect((await admit(w, 'ws-1', { direction: 'inbound' })).ok).toBe(true);
    expect((await admit(w, 'ws-1', { direction: 'outbound' })).ok).toBe(true);
    await allocs().updateOne({ _id: w.tenant['ws-1']! }, { $set: { in_use: 2, in_use_inbound: 0, in_use_outbound: 2, ai_in_use: 1 } });
    const rep = await h.ctx.bz.sync.reconcile(w.app._id, OWNER, {});
    expect(rep.repaired).toMatchObject({ channel_in_use: 1 });
    expect(await alloc(w.tenant['ws-1']!)).toMatchObject({ in_use: 2, in_use_inbound: 1, in_use_outbound: 1, ai_in_use: 0, translation_in_use: 0 });
  });

  it('a call merged into a call that was itself merged keeps its channel while the last call of the chain is live', async () => {
    const w = await world();
    await put(w, 'ws-1', { channels: 5 });
    const [b, a, c] = [randomUUID(), randomUUID(), randomUUID()];
    expect((await admit(w, 'ws-1', { sessionId: b })).ok).toBe(true);
    const base = { direction: 'outbound', app_id: w.app._id, tenant_id: w.tenant['ws-1'], created_at: new Date(), legs: [] };
    await h.db.col('call_sessions').insertMany(
      [
        { _id: b, a_channel_id: `ch-${b}`, state: 'completed', merged_into: a, ...base },
        { _id: a, a_channel_id: `ch-${a}`, state: 'completed', merged_into: c, ...base },
        { _id: c, a_channel_id: `ch-${c}`, state: 'active', merged_into: null, ...base },
      ] as never,
      { bypassDocumentValidation: true },
    );
    const later = new CapacityGateImpl({ ...h.ctx.bz.deps, now: () => new Date(Date.now() + 100_000) });
    await later.tick();
    expect(await resv().findOne({ _id: b })).not.toBeNull();
    expect((await alloc(w.tenant['ws-1']!))!.in_use).toBe(1);
    await h.db.col('call_sessions').updateOne({ _id: c as never }, { $set: { state: 'completed' } }, { bypassDocumentValidation: true });
    await later.tick();
    expect(await resv().findOne({ _id: b })).toBeNull();
    expect((await alloc(w.tenant['ws-1']!))!.in_use).toBe(0);
  });

  it('the reconciler frees leaked reservations, keeps live ones and repairs counter drift', async () => {
    const w = await world();
    await put(w, 'ws-1', { channels: 5 });
    const [leaked, live, ended, requested] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const sid of [leaked, live, ended, requested]) expect((await admit(w, 'ws-1', { sessionId: sid })).ok).toBe(true);
    const base = { direction: 'outbound', app_id: w.app._id, tenant_id: w.tenant['ws-1'], created_at: new Date(), legs: [] };
    await h.db.col('call_sessions').insertMany([{ _id: live, a_channel_id: `ch-${live}`, state: 'active', ...base }, { _id: ended, a_channel_id: `ch-${ended}`, state: 'completed', ...base }] as never, { bypassDocumentValidation: true });
    await h.db.col('call_requests').insertOne({ _id: requested, app_id: w.app._id, tenant_id: w.tenant['ws-1'], state: 'originating', created_at: new Date(), expires_at: new Date() } as never, { bypassDocumentValidation: true });
    // within the grace period nothing is touched
    await gate().tick();
    expect((await alloc(w.tenant['ws-1']!))!.in_use).toBe(4);
    const later = new CapacityGateImpl({ ...h.ctx.bz.deps, now: () => new Date(Date.now() + 100_000) });
    await later.tick();
    expect((await resv().find({ tenant_id: w.tenant['ws-1'] }).toArray()).map((r) => r._id).sort()).toEqual([live, requested].sort());
    expect((await alloc(w.tenant['ws-1']!))!.in_use).toBe(2);
    await later.tick(); // idempotent
    expect((await alloc(w.tenant['ws-1']!))!.in_use).toBe(2);
    // counters that drifted from the reservations are repaired
    await allocs().updateOne({ _id: w.tenant['ws-1']! }, { $set: { in_use: 7, in_use_outbound: 0, ai_in_use: 3 } });
    await gate().tick();
    expect(await alloc(w.tenant['ws-1']!)).toMatchObject({ in_use: 2, in_use_outbound: 2, ai_in_use: 0 });
    await h.db.col('call_requests').deleteOne({ _id: requested as never }); // a raw row: keep it away from the request sweeper
  });
});

describe('live call paths', () => {
  const did = '+911140009101';
  let w: World;
  let va: { id: string; endpointId: string; username: string };

  beforeAll(async () => {
    w = await world(['ws-1', 'ws-2'], { channelsTotal: 4 });
    const r = await h.ctx.tenancy.createVoiceAccount(w.app, { tenantId: w.tenant['ws-1'], displayName: 'Agent cap' }, OWNER);
    const row = (await h.db.col<{ endpoint_id: string }>('voice_accounts').findOne({ _id: r.voiceAccount.id as never }))!;
    const ep = (await h.db.col<{ username: string }>('sip_endpoints').findOne({ _id: row.endpoint_id as never }))!;
    va = { id: r.voiceAccount.id as string, endpointId: row.endpoint_id, username: ep.username };
    await h.markApplied();
    await h.ctx.sip.createDid({ number: did, trunkId: h.ids.trunk }, 'owner-1');
    await h.db.col('did_allocations').insertOne({ _id: did, app_id: w.app._id, tenant_id: w.tenant['ws-1'], note: '', allocated_at: new Date(), allocated_by: 'owner-1' } as never, { bypassDocumentValidation: true });
    await h.db.col('did_numbers').updateOne({ _id: did as never }, { $set: { route_endpoint_id: va.endpointId } });
    await h.db.col('sip_endpoints').updateOne({ _id: va.endpointId as never }, { $set: { outbound_trunk_id: h.ids.trunk, outbound_did: did, allowed_prefixes: ['+91'] } });
    await put(w, 'ws-1', { channels: 1, aiSessions: 0 });
  });

  const inbound = (i: number) => h.stub.inbound({ context: 'bz-in-jio-main', exten: did, args: ['ep', va.username], caller: `+91900000${String(1000 + i)}`, name: `PJSIP/jio-main-000000${10 + i}`, id: `a-cap-${randomUUID().slice(0, 8)}` });
  const sessionOf = (a: string) => until(() => h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a }));
  const idle = async () => {
    await until(async () => (await resv().countDocuments({ tenant_id: w.tenant['ws-1'] })) === 0);
    expect((await alloc(w.tenant['ws-1']!))!.in_use).toBe(0);
  };

  it('inbound calls of a limited workstation are refused busy at the limit with channel.limit.reached; the end of the call frees the channel', async () => {
    const a1 = inbound(1);
    const s1 = await sessionOf(a1);
    expect(s1).toMatchObject({ app_id: w.app._id, tenant_id: w.tenant['ws-1'], direction: 'inbound' });
    expect(s1.state).not.toBe('failed');
    expect(await resv().findOne({ _id: s1._id })).toMatchObject({ kind: 'call', did, direction: 'inbound', tenant_id: w.tenant['ws-1'] });
    expect((await alloc(w.tenant['ws-1']!))!.in_use).toBe(1);
    const s2 = await sessionOf(inbound(2));
    expect(s2).toMatchObject({ state: 'failed', end_reason: 'busy', hangup_cause: 17, app_id: w.app._id, tenant_id: w.tenant['ws-1'] });
    expect(await resv().findOne({ _id: s2._id })).toBeNull();
    await h.ctx.calls.idle();
    const ev = await outbox(w.app._id, 'channel.limit.reached');
    expect(ev.length).toBeGreaterThanOrEqual(1);
    expect(ev.map((e) => JSON.parse(e.body).data)).toEqual(expect.arrayContaining([expect.objectContaining({ limit: 'workstation_channels', workstationId: 'ws-1' })]));
    expect((await outbox(w.app._id, 'call.failed')).some((e) => JSON.parse(e.body).data.id === s2._id)).toBe(true);
    h.stub.hangup(a1);
    await until(async () => ((await h.session(s1._id))?.ended_at ? true : null));
    await idle();
  });

  it('the reconciler ends an answered call that passed the workstation maximum duration', async () => {
    await put(w, 'ws-1', { channels: 1, maxCallDurationSec: 30 });
    const a1 = inbound(3);
    const s1 = await sessionOf(a1);
    expect(await resv().findOne({ _id: s1._id })).toMatchObject({ max_call_duration_sec: 30 });
    await h.ctx.calls.idle();
    await gate().tick(); // not answered: nothing happens
    expect((await h.session(s1._id))!.ended_at).toBeNull();
    await h.db.col<CallSessionDoc>('call_sessions').updateOne({ _id: s1._id }, { $set: { answered_at: new Date(Date.now() - 60_000) } });
    await gate().tick();
    await until(async () => ((await h.session(s1._id))?.ended_at ? true : null));
    expect(await h.db.col('audit_logs').countDocuments({ action: 'bizenly.capacity.max_duration_ended', target_id: s1._id })).toBe(1);
    await idle();
    await put(w, 'ws-1', { channels: 1, maxCallDurationSec: null });
  });

  it('API-originated calls hold the channel from acceptance and are refused at the limit with the event', async () => {
    const first = await h.ctx.callRequests.originate(w.app, { voiceAccountId: va.id, destination: '+919800000021' });
    expect(await resv().findOne({ _id: first.callId })).toMatchObject({ kind: 'call', direction: 'outbound', did, tenant_id: w.tenant['ws-1'] });
    expect((await alloc(w.tenant['ws-1']!))!.in_use).toBe(1);
    await expect(h.ctx.callRequests.originate(w.app, { voiceAccountId: va.id, destination: '+919800000022' })).rejects.toMatchObject({ status: 429, code: 'concurrency_limit' });
    // an inbound call meanwhile is refused too
    const s = await sessionOf(inbound(4));
    expect(s).toMatchObject({ state: 'failed', end_reason: 'busy' });
    expect((await outbox(w.app._id, 'channel.limit.reached')).length).toBeGreaterThanOrEqual(1);
    await h.ctx.callRequests.hangup(w.app, first.callId, {});
    await idle();
    expect((await h.ctx.callRequests.originate(w.app, { voiceAccountId: va.id, destination: '+919800000023' })).status).toBe('originating');
    expect((await alloc(w.tenant['ws-1']!))!.in_use).toBe(1);
    await h.db.col('call_requests').updateMany({ app_id: w.app._id, state: 'originating' } as never, { $set: { expires_at: new Date(Date.now() - 1000) } });
    await h.ctx.callRequests.sweepOnce();
    await idle();
  });

  const callerIdOf = async (): Promise<string> => {
    const t = (await h.db.col<{ number_format: NumberFormat }>('sip_trunks').findOne({ _id: h.ids.trunk as never }))!;
    return formatNumber(did, t.number_format)!;
  };
  const sipOutbound = (dest: string, caller: string, id?: string) =>
    h.stub.inbound({ context: 'bz-out-jio-main', exten: 's', args: ['out', 'jio-main', dest], caller, name: `PJSIP/${va.username}-0000${randomUUID().slice(0, 4)}`, ...(id ? { id } : {}) });
  const cleanRequests = async () => {
    await h.db.col('call_requests').updateMany({ app_id: w.app._id, state: 'originating' } as never, { $set: { expires_at: new Date(Date.now() - 1000) } });
    await h.ctx.callRequests.sweepOnce();
  };

  it('an API call that the runtime refuses when its trunk leg starts gives the channel back at once (not after the reaper)', async () => {
    const r = await h.ctx.callRequests.originate(w.app, { voiceAccountId: va.id, destination: '+919800000041' });
    expect((await alloc(w.tenant['ws-1']!))!.in_use).toBe(1);
    // the voice account answers; the runtime refuses the trunk leg (here: the caller ID is not the voice account's DID)
    sipOutbound('+919800000041', '+919999999999', `bz-o-${r.callId}`);
    await until(async () => ((await h.session(r.callId))?.state === 'failed' ? true : null));
    await idle();
    // the workstation can call again right away
    const again = await h.ctx.callRequests.originate(w.app, { voiceAccountId: va.id, destination: '+919800000042' });
    expect(again.status).toBe('originating');
    await cleanRequests();
    await idle();
  });

  it('a SIP phone call presenting a DID as caller ID counts against that DID, like an API call does', async () => {
    await put(w, 'ws-1', { channels: 3 });
    await h.db.col('did_numbers').updateOne({ _id: did as never }, { $set: { max_concurrent: 1 } });
    try {
      const a1 = sipOutbound('+919800000051', await callerIdOf());
      const s1 = await sessionOf(a1);
      expect(s1).toMatchObject({ direction: 'outbound', tenant_id: w.tenant['ws-1'] });
      expect(s1.state).not.toBe('failed');
      expect(await resv().findOne({ _id: s1._id })).toMatchObject({ kind: 'call', direction: 'outbound', did });
      // the DID carries one call: an API call presenting it is refused
      await expect(h.ctx.callRequests.originate(w.app, { voiceAccountId: va.id, destination: '+919800000052' })).rejects.toMatchObject({ status: 429, code: 'concurrency_limit', extra: { quota: 'did_concurrency' } });
      h.stub.hangup(a1);
      await until(async () => ((await h.session(s1._id))?.ended_at ? true : null));
      await idle();
    } finally {
      await h.db.col('did_numbers').updateOne({ _id: did as never }, { $unset: { max_concurrent: '' } });
      await cleanRequests();
      await put(w, 'ws-1', { channels: 1 });
    }
  });

  it('a replayed start of a live call (API restart) does not leave a phantom reservation', async () => {
    await put(w, 'ws-1', { channels: 2 });
    try {
      const a1 = inbound(5);
      const s1 = await sessionOf(a1);
      expect((await alloc(w.tenant['ws-1']!))!.in_use).toBe(1);
      await h.ctx.calls.idle();
      // after a restart the runtime no longer knows the channel: the replay gets a new id, is admitted, and its insert
      // hits the existing session (unique channel id)
      const chan = (h.ctx.calls as unknown as { chan: Map<string, string> }).chan;
      chan.delete(a1);
      h.stub.replayStart(a1);
      await h.ctx.calls.idle();
      await until(async () => ((await resv().countDocuments({ tenant_id: w.tenant['ws-1'] })) === 1 ? true : null));
      expect((await alloc(w.tenant['ws-1']!))!.in_use).toBe(1);
      expect(await resv().findOne({ _id: s1._id })).not.toBeNull();
      chan.set(a1, s1._id);
      h.stub.hangup(a1);
      await until(async () => ((await h.session(s1._id))?.ended_at ? true : null));
      await idle();
    } finally {
      await put(w, 'ws-1', { channels: 1 });
    }
  });

  it('an inbound call routed to an AI agent over the workstation AI limit is refused busy before it is answered', async () => {
    const voice = (h.ctx.calls as unknown as { voice: { route: (q: unknown) => Promise<unknown> } }).voice;
    const route = voice.route;
    voice.route = async () => ({ kind: 'ai_agent', agentId: randomUUID() });
    try {
      const a = h.stub.inbound({ context: 'bz-in-jio-main', exten: did, args: ['did', did], caller: '+919000002001', name: 'PJSIP/jio-main-00000099', id: `a-cap-ai-${randomUUID().slice(0, 8)}` });
      const s = await sessionOf(a);
      expect(s).toMatchObject({ state: 'failed', end_reason: 'busy', hangup_cause: 17, tenant_id: w.tenant['ws-1'] }); // aiSessions is 0
      expect(h.stub.requestsMatching('POST', new RegExp(`/channels/${a}/answer`))).toHaveLength(0);
      await h.ctx.calls.idle();
      await idle();
      expect(await resv().findOne({ _id: `ai:${s._id}` })).toBeNull();
      const ev = (await outbox(w.app._id, 'channel.limit.reached')).map((e) => JSON.parse(e.body).data.limit);
      expect(ev).toContain('ai_sessions');
    } finally {
      voice.route = route;
    }
  });

  it('D9: a caller ID whose DID is release-pending is refused on the API outbound path', async () => {
    await h.db.col('did_numbers').updateOne({ _id: did as never }, { $set: { allocation_status: 'release_pending' } });
    try {
      const r = await h.ctx.calls.originateManaged({ target: { kind: 'external', viaEndpointId: va.endpointId, destination: '+919800000031' }, controller: { kind: 'ivr', flowId: randomUUID() } as never, actor: { type: 'owner', id: 'owner-1' } } as never).catch((e) => e);
      expect(r).toMatchObject({ code: 'validation_failed', message: 'the caller ID is not a DID of this trunk' });
    } finally {
      await h.db.col('did_numbers').updateOne({ _id: did as never }, { $unset: { allocation_status: '' } });
    }
  });
});
