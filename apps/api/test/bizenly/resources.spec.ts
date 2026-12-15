import { randomUUID } from 'node:crypto';
import { RatingService } from '../../src/billing/rater.service';
import { Resources } from '../../src/bizenly/resources.service';
import { AuditLog } from '../../src/security/audit-log';
import { generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { makeDidEnv, type DidEnv } from './did-support';

/** 0.9.0 resource dashboards and usage/billing sync (spec 14, 32). */

const NOW = new Date('2026-12-15T12:00:00.000Z');
let env: DidEnv;
let n = 0;
beforeAll(async () => {
  env = await makeDidEnv();
});
afterAll(async () => env.close());

const db = () => env.h.db;
const OWNER = { type: 'owner' as const, id: 'owner-1' };
const resources = () => new Resources({ ...env.h.ctx.bz.deps, now: () => NOW });
const bypass = { bypassDocumentValidation: true };

interface World {
  app: Awaited<ReturnType<DidEnv['app']>>;
  t1: string;
  t2: string;
  ws1: string;
  ws2: string;
  scope: ReturnType<DidEnv['scope']>;
}
async function world(): Promise<World> {
  const k = ++n;
  const app = await env.app(`res-${k}`, [`ws-${k}-1`, `ws-${k}-2`]);
  const w1 = await env.workstation(app, `ws-${k}-1`);
  const w2 = await env.workstation(app, `ws-${k}-2`);
  return { app, t1: w1.tenantId, t2: w2.tenantId, ws1: `ws-${k}-1`, ws2: `ws-${k}-2`, scope: env.scope(app) };
}

async function allocate(w: World, tenantId: string, number: string, fields: Record<string, unknown> = {}): Promise<void> {
  await env.did(number);
  await db().col('did_allocations').insertOne({ _id: number, app_id: w.app._id, tenant_id: tenantId, note: '', allocated_at: new Date('2026-12-01T00:00:00Z'), allocated_by: 'owner-1' } as never, bypass);
  if (Object.keys(fields).length) await db().col('did_numbers').updateOne({ _id: number } as never, { $set: fields } as never);
}
async function session(w: World, tenantId: string, o: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  await db().col('call_sessions').insertOne(
    {
      _id: id,
      state: 'completed',
      direction: 'inbound',
      app_id: w.app._id,
      tenant_id: tenantId,
      created_at: new Date('2026-12-14T10:00:00Z'),
      answered_at: new Date('2026-12-14T10:00:05Z'),
      ended_at: new Date('2026-12-14T10:05:00Z'),
      talk_seconds: 295,
      legs: [{ channel_id: 'c1', role: 'caller', kind: 'trunk' }],
      channel: null,
      a_channel_id: randomUUID(),
      ...o,
    } as never,
    bypass,
  );
  return id;
}
async function usageRec(w: World, tenantId: string, o: Record<string, unknown>): Promise<void> {
  const id = `leg:${randomUUID()}:a`;
  await db().col('usage_records').insertOne(
    {
      _id: id,
      kind: 'call_leg',
      source: 'runtime',
      occurred_at: new Date('2026-12-14T10:00:00Z'),
      ended_at: new Date('2026-12-14T10:05:00Z'),
      period: '2026-12',
      app_id: w.app._id,
      tenant_id: tenantId,
      session_id: null,
      channel_id: null,
      trunk: null,
      endpoint: null,
      direction: 'inbound',
      leg_kind: 'trunk',
      number_prefix: null,
      number_hmac: null,
      quantity: 300,
      quantity_unit: 'second',
      runtime_seconds: 300,
      cdr_billsec: null,
      status: 'final',
      flags: [],
      rating: { cost: null, price: null },
      rating_rev: 0,
      rated_at: null,
      created_at: NOW,
      updated_at: NOW,
      ...o,
    } as never,
    bypass,
  );
}
async function trunkName(): Promise<string> {
  return ((await db().col('sip_trunks').findOne({ _id: env.jio } as never)) as unknown as { name: string }).name;
}

describe('resource dashboards (spec 14)', () => {
  it('builds the consolidated workstation view from real state and answers application and agency aggregations', async () => {
    const w = await world();
    const ws1 = w.ws1;
    await allocate(w, w.t1, '+911200000001');
    await allocate(w, w.t1, '+911200000002', { health: { state: 'invalid', failure_class: 'trunk_failure', failure_reason: 'x', since: NOW } });
    await allocate(w, w.t1, '+911200000003', { allocation_status: 'release_pending' });
    await allocate(w, w.t1, '+911200000004', { health: { state: 'degraded', failure_class: null, failure_reason: null, since: NOW } });
    await allocate(w, w.t2, '+911200000005');
    await db().col('channel_allocations').insertOne({ _id: w.t1, app_id: w.app._id, tenant_id: w.t1, workstation_id: ws1, agency_id: 'ag-1', mode: 'dedicated', channels: 20, burst: 0, in_use: 7, in_use_inbound: 4, in_use_outbound: 3, ai_in_use: 2, translation_in_use: 0, ai_sessions: 5, translation_sessions: 2, conference_legs: 0, version: 1 } as never, bypass);
    const a1 = await env.h.ctx.tenancy.createVoiceAccount(w.app, { tenantId: w.t1, displayName: 'A1' }, OWNER);
    const a2 = await env.h.ctx.tenancy.createVoiceAccount(w.app, { tenantId: w.t1, displayName: 'A2' }, OWNER);
    const eps = await db().col<{ endpoint_id: string }>('voice_accounts').find({ _id: { $in: [a1.voiceAccount.id, a2.voiceAccount.id] } } as never).toArray();
    const ep1 = (await db().col<{ username: string }>('sip_endpoints').findOne({ _id: eps[0]!.endpoint_id } as never))!;
    await db().col('meta_connections').insertMany([{ _id: randomUUID(), phone_number_id: randomUUID(), business_number: randomUUID(), hook_key: randomUUID(), trunk_name: randomUUID(), trunk_id: randomUUID(), app_id: w.app._id, tenant_id: w.t1, state: 'active' }, { _id: randomUUID(), phone_number_id: randomUUID(), business_number: randomUUID(), hook_key: randomUUID(), trunk_name: randomUUID(), trunk_id: randomUUID(), app_id: w.app._id, tenant_id: w.t1, state: 'configured' }, { _id: randomUUID(), phone_number_id: randomUUID(), business_number: randomUUID(), hook_key: randomUUID(), trunk_name: randomUUID(), trunk_id: randomUUID(), app_id: w.app._id, tenant_id: w.t1, state: 'disabled' }] as never, bypass);
    await db().col('ai_sessions').insertMany([{ _id: randomUUID(), app_id: w.app._id, tenant_id: w.t1, state: 'active', started_at: NOW }, { _id: randomUUID(), app_id: w.app._id, tenant_id: w.t1, state: 'ended', started_at: NOW }] as never, bypass);

    const live = jest.spyOn(env.h.ctx.sip, 'liveStatus').mockResolvedValue({ reachable: true, endpoints: [{ resource: ep1.username, state: 'online', channelCount: 0 }] });
    const r = resources();
    const view = await r.workstation(w.scope, ws1);
    expect(view).toMatchObject({ workstationId: ws1, tenantId: w.t1, status: 'active' });
    expect(view.resources).toEqual({
      did: { assigned: 4, active: 2, invalid: 1, degraded: 1, releasePending: 1 },
      channels: { allocated: 20, inUse: 7, available: 13 },
      sipEndpoints: { allocated: 2, online: 1 },
      whatsappCalling: { accounts: 2, active: 1 },
      ai: { sessionLimit: 5, activeSessions: 1 },
      translation: { sessionLimit: 2, activeSessions: 0 },
    });

    const app = await r.application(w.scope, {});
    expect(app.workstations).toMatchObject({ total: 2, active: 2 });
    expect(app.resources.did.assigned).toBe(5);
    expect(app.capacity.didsAssigned).toBe(5);
    expect((await r.application(w.scope, { agencyId: 'ag-1' })).resources.did.assigned).toBe(5);
    await expect(r.application(w.scope, { agencyId: 'nope' })).rejects.toMatchObject({ status: 404 });

    // a bound token sees only its workstation
    const bound = env.scope(w.app, { tenantIds: [w.t2] });
    expect((await r.application(bound, {})).resources.did.assigned).toBe(1);
    await expect(r.workstation(bound, ws1)).rejects.toMatchObject({ status: 403 });
    live.mockRestore();
  });

  it('reports SIP online as unknown (null) when ARI is unreachable and never leaks another application', async () => {
    const w = await world();
    const other = await world();
    await env.h.ctx.tenancy.createVoiceAccount(w.app, { tenantId: w.t1, displayName: 'A1' }, OWNER);
    await allocate(other, other.t1, '+911200000011');
    const live = jest.spyOn(env.h.ctx.sip, 'liveStatus').mockResolvedValue({ reachable: false, error: 'down', endpoints: [] });
    const r = resources();
    const v = await r.workstation(w.scope, w.ws1);
    expect(v.resources.sipEndpoints).toEqual({ allocated: 1, online: null });
    expect(v.resources.did.assigned).toBe(0);
    await expect(r.workstation(w.scope, other.ws1)).rejects.toMatchObject({ status: 404 });
    live.mockRestore();
  });
});

describe('usage (spec 32)', () => {
  it('contract view: zero-filled days of call counters per workstation', async () => {
    const w = await world();
    await session(w, w.t1);
    await session(w, w.t1, { direction: 'outbound' });
    await session(w, w.t1, { answered_at: null, talk_seconds: 0, state: 'completed' });
    await session(w, w.t1, { state: 'failed', answered_at: null, talk_seconds: 0, direction: 'outbound' });
    await session(w, w.t2); // another workstation
    const v = await resources().usage(w.scope, w.ws1, { from: '2026-12-13', to: '2026-12-15' });
    expect(v.days.map((d) => d.day)).toEqual(['2026-12-13', '2026-12-14', '2026-12-15']);
    expect(v.days[0]!.callsInbound).toBe(0);
    expect(v.days[1]).toMatchObject({ callsInbound: 2, callsOutbound: 2, callsAnswered: 2, callsMissed: 1, callsFailed: 1, talkSeconds: 590 });
    expect(v.totals.talkSeconds).toBe(590);
    await expect(resources().usage(w.scope, w.ws1, { from: '2026-12-15', to: '2026-12-01' })).rejects.toMatchObject({ status: 422 });
  });

  it('channel days follow the allocation history: released and resized allocations are charged for the days they were held', async () => {
    const w = await world();
    const hist = (tenant: string, channels: number, from: string, to: string | null) =>
      db().col('channel_allocation_history').insertOne({ _id: randomUUID(), app_id: w.app._id, tenant_id: tenant, workstation_id: null, agency_id: null, channels, started_at: new Date(from), ended_at: to ? new Date(to) : null } as never);
    await hist(w.t2, 10, '2026-10-20T08:00:00Z', '2026-12-01T09:30:00Z'); // released on 1 December: November is fully charged
    await hist(w.t1, 2, '2026-10-01T00:00:00Z', '2026-11-30T10:00:00Z');
    await hist(w.t1, 20, '2026-11-30T10:00:00Z', null); // resized on the last day of November
    await db().col('channel_allocations').insertOne({ _id: w.t1, app_id: w.app._id, tenant_id: w.t1, channels: 20, burst: 0, in_use: 0, version: 2 } as never, bypass);
    const r = await resources().usageReport(w.scope, { period: '2026-11', groupBy: 'workstation' });
    expect(r.rows.find((x) => x.workstationId === w.ws2)!.usage.channels).toEqual({ allocated: 10, channelDays: 300, basis: 'allocation_history' });
    expect(r.rows.find((x) => x.workstationId === w.ws1)!.usage.channels.channelDays).toBe(2 * 29 + 20);
    const dec = await resources().usageReport(w.scope, { period: '2026-12', groupBy: 'workstation' });
    expect(dec.rows.find((x) => x.workstationId === w.ws2)?.usage.channels.channelDays ?? 0).toBe(0);
  });

  it('report: per workstation / agency / application with operators, DID days, WhatsApp, AI, recordings', async () => {
    const w = await world();
    const tn = await trunkName();
    const s1 = await session(w, w.t1, { legs: [{ role: 'caller' }] });
    await session(w, w.t1, { direction: 'outbound' });
    await session(w, w.t1, { channel: 'whatsapp', direction: 'inbound', talk_seconds: 100 });
    await session(w, w.t2, { legs: [{ role: 'caller' }, { role: 'participant' }], talk_seconds: 60 });
    await usageRec(w, w.t1, { trunk: tn, direction: 'inbound', quantity: 300, session_id: s1 });
    await usageRec(w, w.t1, { trunk: tn, direction: 'outbound', quantity: 120 });
    await usageRec(w, w.t2, { trunk: tn, direction: 'inbound', quantity: 60 });
    await usageRec(w, w.t1, { trunk: tn, direction: 'inbound', quantity: 999, status: 'excluded' });
    for (const day of ['13', '14']) await usageRec(w, w.t1, { _id: `did:+911300000001:2026-12-${day}`, kind: 'did_rental', source: 'snapshot', occurred_at: new Date(`2026-12-${day}T00:00:00Z`), quantity: 1, quantity_unit: 'day', trunk: null, direction: null, leg_kind: null, number_hmac: 'h1' });
    await usageRec(w, w.t2, { _id: 'did:+911300000002:2026-12-14', kind: 'did_rental', source: 'snapshot', occurred_at: new Date('2026-12-14T00:00:00Z'), quantity: 0.5, quantity_unit: 'day', trunk: null, direction: null, leg_kind: null, number_hmac: 'h2' });
    await db().col('ai_sessions').insertOne({ _id: randomUUID(), app_id: w.app._id, tenant_id: w.t1, state: 'ended', started_at: new Date('2026-12-14T11:00:00Z'), usage: { sessions: 1, audio_in_ms: 5000, input_tokens: 40 } } as never, bypass);
    await db().col('translation_sessions').insertOne({ _id: randomUUID(), app_id: w.app._id, tenant_id: w.t2, state: 'ended', started_at: new Date('2026-12-14T11:00:00Z'), usage: { translate_chars: 70 } } as never, bypass);
    const rec = randomUUID();
    await db().col('recordings').insertOne({ _id: rec, session_id: s1, state: 'completed', deleted_at: null, size_bytes: 4000, started_at: new Date('2026-12-14T10:00:00Z') } as never, bypass);
    await db().col('channel_allocations').insertOne({ _id: w.t1, app_id: w.app._id, tenant_id: w.t1, channels: 3, burst: 0, in_use: 0, version: 1 } as never, bypass);

    const r = resources();
    const byWs = await r.usageReport(w.scope, { from: '2026-12-01', to: '2026-12-15', groupBy: 'workstation' });
    expect(byWs.rows.map((x) => x.workstationId).sort()).toEqual([w.ws1, w.ws2].sort());
    const u1 = byWs.rows.find((x) => x.workstationId === w.ws1)!.usage;
    expect(u1.calls.inbound).toMatchObject({ calls: 2, billableSeconds: 300, talkSeconds: 395 });
    expect(u1.calls.outbound).toMatchObject({ calls: 1, billableSeconds: 120, billableMinutes: 2 });
    expect(u1.operators).toEqual([{ operator: 'jio', inboundBillableSeconds: 300, outboundBillableSeconds: 120, legs: 2 }]);
    expect(u1.did).toEqual({ rentalDays: 2, distinctDids: 1 });
    expect(u1.whatsappCalling).toEqual({ calls: 1, talkSeconds: 100 });
    expect(u1.ai).toMatchObject({ sessions: 1, audioInMs: 5000, inputTokens: 40 });
    expect(u1.recording).toMatchObject({ recordings: 1, newBytes: 4000, storedBytes: 4000 });
    expect(u1.channels).toEqual({ allocated: 3, channelDays: 45, basis: 'allocation_history' });
    const u2 = byWs.rows.find((x) => x.workstationId === w.ws2)!.usage;
    expect(u2.conference).toEqual({ calls: 1, talkSeconds: 60 });
    expect(u2.translation).toMatchObject({ sessions: 1, translateChars: 70 });
    expect(u2.did.rentalDays).toBe(0.5);
    expect(byWs.totals.calls.inbound.billableSeconds).toBe(360);
    expect(byWs.totals.did).toEqual({ rentalDays: 2.5, distinctDids: 2 });

    const byAgency = await r.usageReport(w.scope, { period: '2026-12', groupBy: 'agency' });
    expect(byAgency.rows).toHaveLength(1);
    expect(byAgency.rows[0]).toMatchObject({ agencyId: 'ag-1', workstationId: null });
    const app = await r.usageReport(w.scope, { period: '2026-12' });
    expect(app.totals).toEqual(byAgency.totals);

    // daily buckets
    const daily = await r.usageReport(w.scope, { from: '2026-12-13', to: '2026-12-14', bucket: 'day' });
    expect(daily.rows.map((x) => x.bucket)).toEqual(['2026-12-13', '2026-12-14']);
    expect(daily.rows[0]!.usage.did.rentalDays).toBe(1);
    expect(daily.rows[1]!.usage.did.rentalDays).toBe(1.5);
    // monthly bucket
    const monthly = await r.usageReport(w.scope, { from: '2026-11-20', to: '2026-12-15', bucket: 'month' });
    expect(monthly.rows.map((x) => x.bucket)).toEqual(['2026-11', '2026-12']);
    expect(monthly.rows[0]!.usage.channels.channelDays).toBe(33); // 11 days of November x 3 channels
    expect(monthly.rows[1]!.usage.did.rentalDays).toBe(2.5);

    // replay / retry: a second read and a second identical record insert change nothing
    const again = await r.usageReport(w.scope, { from: '2026-12-01', to: '2026-12-15', groupBy: 'workstation' });
    expect(again.totals).toEqual(byWs.totals);
    await expect(usageRec(w, w.t1, { _id: 'did:+911300000001:2026-12-14', kind: 'did_rental', source: 'snapshot', occurred_at: new Date('2026-12-14T00:00:00Z'), quantity: 1, quantity_unit: 'day', trunk: null, direction: null, leg_kind: null })).rejects.toMatchObject({ code: 11000 });

    // filters and binding
    const one = await r.usageReport(w.scope, { period: '2026-12', workstationId: w.ws2 });
    expect(one.totals.calls.inbound.billableSeconds).toBe(60);
    const bound = env.scope(w.app, { tenantIds: [w.t2] });
    const b = await r.usageReport(bound, { period: '2026-12', groupBy: 'workstation' });
    expect(b.rows.map((x) => x.workstationId)).toEqual([w.ws2]);
    await expect(r.usageReport(bound, { period: '2026-12', workstationId: w.ws1 })).rejects.toMatchObject({ status: 403 });
    // another application sees none of it
    const other = await world();
    expect((await r.usageReport(other.scope, { period: '2026-12' })).totals.calls.inbound.calls).toBe(0);
    await expect(r.usageReport(w.scope, { from: '2026-01-01', to: '2026-12-31', bucket: 'day' })).rejects.toMatchObject({ status: 422 });
  });
});

describe('usage.updated and billing.reconciled', () => {
  const events = async (appId: string, type: string) => db().col<{ type: string; body: string }>('event_outbox').find({ app_id: appId, type } as never).toArray();

  it('publishes usage.updated once per changed digest, throttled, never twice for the same state', async () => {
    const w = await world();
    const r = resources();
    await r.tick();
    expect(await events(w.app._id, 'usage.updated')).toHaveLength(1);
    await r.tick();
    await r.tick();
    expect(await events(w.app._id, 'usage.updated')).toHaveLength(1); // same digest: nothing new
    await session(w, w.t1);
    await r.tick();
    expect(await events(w.app._id, 'usage.updated')).toHaveLength(1); // changed but throttled
    await db().col('integration_state').updateOne({ _id: w.app._id } as never, { $set: { 'usage_event.at': new Date(NOW.getTime() - 3_600_000).toISOString() } } as never);
    await r.tick();
    const evs = await events(w.app._id, 'usage.updated');
    expect(evs).toHaveLength(2);
    expect(JSON.parse(evs[1]!.body)).toMatchObject({ data: { period: '2026-12', usage: { callsInbound: 1 } } });
    await r.tick();
    expect(await events(w.app._id, 'usage.updated')).toHaveLength(2);
  });

  it('billing.reconciled: drift while a closed day misses usage records, ok once billing caught up, never duplicated', async () => {
    const w = await world();
    const r = resources();
    const s = await session(w, w.t1);
    await r.tick();
    let evs = await events(w.app._id, 'billing.reconciled');
    expect(evs).toHaveLength(1);
    expect(JSON.parse(evs[0]!.body).data).toMatchObject({ day: '2026-12-14', status: 'drift', sessionsChecked: 1, sessionsWithoutUsage: 1 });
    await r.tick();
    expect(await events(w.app._id, 'billing.reconciled')).toHaveLength(1);
    await usageRec(w, w.t1, { session_id: s, trunk: await trunkName() });
    await r.tick();
    evs = await events(w.app._id, 'billing.reconciled');
    expect(evs).toHaveLength(2);
    expect(JSON.parse(evs[1]!.body).data).toMatchObject({ day: '2026-12-14', status: 'ok', sessionsWithoutUsage: 0 });
    await r.tick();
    expect(await events(w.app._id, 'billing.reconciled')).toHaveLength(2);
    expect((await db().col('integration_state').findOne({ _id: w.app._id } as never)) as unknown).toMatchObject({ usage_event: { reconciledThrough: '2026-12-14' } });
  });
});

describe('DID rental follows did_assignment_history (rater)', () => {
  const card = { _id: 'c', version: 1, currency: 'INR', rounding: { increment_s: 1, minimum_s: 0 }, rules: [{ id: 'r', usage_kind: 'did_rental', direction: 'any', leg: 'any', prefix: '', unit: 'day', rate_micros: 31_000_000, connect_fee_micros: 0 }] };
  const T = (s: string) => new Date(`${s}Z`);
  const hist = (w: World, did: string, started: string, ended: string | null, tenant = w.t1, id = randomUUID()) =>
    db().col('did_assignment_history').insertOne({ _id: id, did, did_id: null, app_id: w.app._id, tenant_id: tenant, workstation_id: null, agency_id: null, started_at: T(started), started_by: { type: 'system', id: 't' }, ended_at: ended ? T(ended) : null, ended_by: null, end_reason: null, release_job_id: null, replaces: null, replaced_by: null, billing_reconciled_at: null, source: 'lifecycle' } as never, bypass);
  const rater = (now: Date) => new RatingService({ store: env.h.db, cards: { cardAt: async (kind: string) => (kind === 'price' ? card : null) } as never, audit: new AuditLog(env.h.db, () => now), keyring: parseKeyring(generateKeyringJson()), now: () => now, log: () => undefined });
  const setCursor = (day: string) => db().col('server_settings').updateOne({ _id: 'billing.cursor' } as never, { $set: { 'value.snapshotsDay': day } } as never);
  const rentals = (prefix: string) => db().col<{ _id: string; quantity: number; app_id: string }>('usage_records').find({ kind: 'did_rental', _id: { $regex: `^(did:\\${prefix}|ext:didrent:${prefix.replace('+', '')}):` } } as never).sort({ _id: 1 }).toArray();

  it('charges held days, prorates the closing day, skips reserved/quarantined numbers, shares a hand-over day, and is replay-safe', async () => {
    const w = await world();
    const w2 = await world();
    const now = T('2026-12-12T08:00:00');
    // +91 ...21: assigned before, released 2026-12-10 12:00 -> days 08,09 full; 10 half; none after
    await hist(w, '+911400000021', '2026-12-01T00:00:00', '2026-12-10T12:00:00');
    // ...22: still assigned -> all days
    await hist(w, '+911400000022', '2026-12-01T00:00:00', null);
    // ...23: released 2026-12-08 (quarantined/reserved afterwards): nothing from the 9th on, no history open
    await hist(w, '+911400000023', '2026-12-01T00:00:00', '2026-12-08T00:00:00');
    // ...24: hand-over on the 9th at 06:00 from app A to app B
    await hist(w, '+911400000024', '2026-12-01T00:00:00', '2026-12-09T06:00:00');
    await hist(w2, '+911400000024', '2026-12-09T06:00:00', null, w2.t1);
    // ...25: legacy allocation without any history row
    await db().col('did_allocations').insertOne({ _id: '+911400000025', app_id: w.app._id, tenant_id: w.t1, note: '', allocated_at: T('2026-12-01T00:00:00'), allocated_by: 'x' } as never, bypass);

    await setCursor('2026-12-07');
    await rater(now).run();
    const q = async (n: string) => (await rentals(n)).map((x) => `${x._id.split(':').slice(x._id.startsWith('did:') ? 2 : 3, x._id.startsWith('did:') ? 3 : 4).join(':')}=${x.quantity}`);
    expect(await q('+911400000021')).toEqual(['2026-12-08=1', '2026-12-09=1', '2026-12-10=0.5']);
    expect(await q('+911400000022')).toEqual(['2026-12-08=1', '2026-12-09=1', '2026-12-10=1', '2026-12-11=1']);
    expect(await q('+911400000023')).toEqual([]);
    expect(await q('+911400000025')).toEqual(['2026-12-08=1', '2026-12-09=1', '2026-12-10=1', '2026-12-11=1']);
    const hand = await rentals('+911400000024');
    const d9 = hand.filter((x) => x._id.includes(':2026-12-09'));
    expect(d9).toHaveLength(2);
    expect(d9.reduce((a, b) => a + b.quantity, 0)).toBe(1);
    expect(d9.map((x) => [x.app_id, x.quantity]).sort()).toEqual([[w.app._id, 0.25], [w2.app._id, 0.75]].sort());

    // replay: resetting the cursor and running again creates nothing new and changes nothing
    const before = await db().col('usage_records').countDocuments({ kind: 'did_rental' } as never);
    await setCursor('2026-12-07');
    await rater(now).run();
    expect(await db().col('usage_records').countDocuments({ kind: 'did_rental' } as never)).toBe(before);

    // the closing day is rated pro rata: 31 000 000 micros per month / 31 days * 0.5
    const half = (await rentals('+911400000021')).find((x) => x._id.endsWith('2026-12-10'))!;
    const led = await db().col<{ amount_micros: number; side: string }>('usage_ledger').find({ usage_id: half._id } as never).toArray();
    expect(led).toHaveLength(1);
    expect(led[0]!.amount_micros).toBe(500_000);
    // the full day keeps its price
    const full = (await rentals('+911400000022')).find((x) => x._id.endsWith('2026-12-10'))!;
    expect((await db().col<{ amount_micros: number }>('usage_ledger').findOne({ usage_id: full._id } as never))!.amount_micros).toBe(1_000_000);
  });
});
