import { randomUUID } from 'node:crypto';
import type { ApplicationDoc } from '../../src/apps/application.service';
import { BizenlyAccess, ownerScope } from '../../src/bizenly/access';
import type { BizenlyDeps } from '../../src/bizenly/deps';
import { classifyHealth, classifyCauses, type HealthEvidence } from '../../src/bizenly/did-health-classify';
import { DidHealthChecks } from '../../src/bizenly/did-health.service';
import { IntegrationEmitter } from '../../src/bizenly/emitter';
import { EntitlementsService } from '../../src/bizenly/entitlements.service';
import type { BzDidDoc, ExternalWorkstationDoc } from '../../src/bizenly/model';
import { OperationsService } from '../../src/bizenly/operations.service';
import type { BzScope } from '../../src/bizenly/ports';
import { makeEnv, type Env } from '../events/support';

/** D10: DID health classification, verification, owner provider status and the resumable replacement. */

const now = () => new Date();
const MIN = 60_000;
const OWNER = { type: 'owner' as const, id: 'owner-1' };

// ---------------------------------------------------------------------------------------------------- pure classifier

function evidence(o: Partial<HealthEvidence> = {}): HealthEvidence {
  return {
    now: new Date('2026-06-01T12:00:00Z'),
    enabled: true,
    providerStatus: 'active',
    trunk: { exists: true, enabled: true, live: 'up' },
    entitlementExpired: false,
    configMismatch: null,
    failures: [],
    lastSuccessAt: null,
    takesCalls: true,
    ...o,
  };
}
const t0 = new Date('2026-06-01T10:00:00Z').getTime();
const fails = (n: number, gapMin: number, cause = 21) => Array.from({ length: n }, (_, i) => ({ callId: `c${i}`, at: new Date(t0 + i * gapMin * MIN), cause }));

describe('classifyHealth (pure, D10)', () => {
  it('one failed call does not change health; two do not either', () => {
    expect(classifyHealth(evidence({ failures: fails(1, 1) })).state).toBe('ok');
    expect(classifyHealth(evidence({ failures: fails(2, 30) })).state).toBe('ok');
  });
  it('three rejections with no success is degraded, five over 15+ minutes on 3+ calls is invalid', () => {
    expect(classifyHealth(evidence({ failures: fails(3, 1) })).state).toBe('degraded');
    expect(classifyHealth(evidence({ failures: fails(5, 2) })).state).toBe('degraded'); // spread 8 min < 15
    const v = classifyHealth(evidence({ failures: fails(5, 5) })); // spread 20 min
    expect(v.state).toBe('invalid');
    expect(v.failureClass).toBe('provider_rejection');
  });
  it('a success after the failures resets the count; a success before them does not protect', () => {
    const f = fails(5, 5);
    expect(classifyHealth(evidence({ failures: f, lastSuccessAt: new Date(t0 + 60 * MIN) })).state).toBe('ok');
    expect(classifyHealth(evidence({ failures: f, lastSuccessAt: new Date(t0 - 60 * MIN) })).state).toBe('invalid');
  });
  it('a down trunk is degraded/unreachable and never invalid, even with many rejections', () => {
    const v = classifyHealth(evidence({ trunk: { exists: true, enabled: true, live: 'down' }, failures: fails(8, 10) }));
    expect(v).toMatchObject({ state: 'degraded', failureClass: 'trunk_failure', operational: 'unreachable' });
  });
  it('hard evidence: provider status, expired entitlement and configuration mismatches are invalid', () => {
    expect(classifyHealth(evidence({ providerStatus: 'suspended' }))).toMatchObject({ state: 'invalid', failureClass: 'operator_suspension' });
    expect(classifyHealth(evidence({ providerStatus: 'invalid' })).failureClass).toBe('invalid_provider_assignment');
    expect(classifyHealth(evidence({ providerStatus: 'disconnected' })).state).toBe('invalid');
    expect(classifyHealth(evidence({ entitlementExpired: true })).failureClass).toBe('expired_entitlement');
    expect(classifyHealth(evidence({ trunk: { exists: true, enabled: false, live: 'unknown' } })).failureClass).toBe('configuration_mismatch');
    expect(classifyHealth(evidence({ configMismatch: { kind: 'unauthorised_caller_id', detail: 'x' } })).failureClass).toBe('unauthorised_caller_id');
    expect(classifyHealth(evidence({ configMismatch: { kind: 'workstation_mapping_mismatch', detail: 'x' } })).failureClass).toBe('workstation_mapping_mismatch');
  });
  it('failures are not judged for a number that takes no calls, and old ones fall out of the window', () => {
    expect(classifyHealth(evidence({ takesCalls: false, failures: fails(6, 10) })).state).toBe('ok');
    const old = fails(6, 10).map((f) => ({ ...f, at: new Date(f.at.getTime() - 48 * 3600_000) }));
    expect(classifyHealth(evidence({ failures: old })).state).toBe('ok');
  });
  it('classifies the dominant cause group', () => {
    expect(classifyCauses([1, 1, 21])).toBe('invalid_provider_assignment');
    expect(classifyCauses([34, 38, 21])).toBe('repeated_routing_failures');
    expect(classifyCauses([21, 21, 34])).toBe('provider_rejection');
  });
  it('never puts trunk names or hosts in checks or reasons', () => {
    const v = classifyHealth(evidence({ trunk: { exists: true, enabled: true, live: 'down' } }));
    expect(JSON.stringify(v)).not.toMatch(/trunk-|\.com|\d+\.\d+\.\d+\.\d+/);
  });
});

// ---------------------------------------------------------------------------------------------------- service

let env: Env;
let n = 0;
const live = { reachable: true, endpoints: [] as { resource: string; state: string; channelCount: number }[] };
let invalidated = 0;
let holdRelease = false;
const releaseJobs = new Map<string, { _id: string; did: string; state: string; error: null }>();

beforeEach(async () => {
  env = await makeEnv();
  live.reachable = true;
  live.endpoints = [];
  holdRelease = false;
  releaseJobs.clear();
  invalidated = 0;
});
afterEach(async () => env.close());

interface Fixture {
  app: ApplicationDoc;
  svc: DidHealthChecks;
  tenant: Record<string, string>;
  ws: Record<string, ExternalWorkstationDoc>;
  trunkId: string;
  trunkName: string;
  deps: BizenlyDeps;
  entitlements: EntitlementsService;
  scope(tenantIds?: string[] | null): BzScope;
}

async function fixture(): Promise<Fixture> {
  const app = await env.apps.create(
    { name: `Bz ${++n}-${Math.random().toString(36).slice(2, 6)}`, kind: 'bizenly', mapping: { bizenlyApplicationId: `bz-${n}`, agencies: [{ agencyId: 'ag-1', workstationIds: ['ws-1', 'ws-2'] }] } },
    'o',
  );
  const emitter = new IntegrationEmitter({ store: env.db, bus: env.events.bus, now });
  const entitlements = new EntitlementsService({ store: env.db, audit: env.audit, emitter, now });
  const operations = new OperationsService({ store: env.db, now });
  const access = new BizenlyAccess({ store: env.db, audit: env.audit, now });
  await entitlements.put(app._id, { didSelfService: true, didPool: 'all_available', maxDids: 50, expectedVersion: 0 }, OWNER, {});
  const tenant: Record<string, string> = {};
  const ws: Record<string, ExternalWorkstationDoc> = {};
  for (const w of ['ws-1', 'ws-2']) {
    tenant[w] = randomUUID();
    const t = now();
    await env.db.col('tenants').insertOne({ _id: tenant[w], app_id: app._id, name: w, external_ref: w, agency_id: 'ag-1', workstation_id: w, status: 'active', created_at: t, updated_at: t } as never);
    const doc: ExternalWorkstationDoc = {
      _id: randomUUID(), app_id: app._id, workstation_id: w, agency_id: 'ag-1', tenant_id: tenant[w]!, status: 'active', source: 'owner_mapping',
      display_name: null, external_tenant_id: null, subscription_id: null, services: [], metadata: {}, default_incoming_did_id: null, default_outgoing_did_id: null,
      voice_account_id: null, status_reason: null, suspended_at: null, archived_at: null, decommissioned_at: null, decommission_operation_id: null, version: 1,
      created_at: t, updated_at: t, created_by: { type: 'system', id: 'test' }, updated_by: { type: 'system', id: 'test' },
    };
    await env.db.col<ExternalWorkstationDoc>('external_workstations').insertOne(doc);
    ws[w] = doc;
  }
  const trunkName = `t${n}`;
  const trunkId = await mkTrunk(trunkName, 'jio');

  // minimal real effects for the neighbouring services (their own builders ship the production ones)
  const services = {
    didInventory: {
      view: async (doc: BzDidDoc) => ({ id: doc.did_id, number: doc._id, health: doc.health ?? { state: 'ok' }, version: doc.version ?? 1 }),
    },
    didLifecycle: {
      assign: async (scope: BzScope, input: { number: string; workstationId: string }) => {
        const w = await env.db.col<ExternalWorkstationDoc>('external_workstations').findOne({ app_id: scope.appId, workstation_id: input.workstationId });
        if (!w) throw new Error('no ws');
        const t = now();
        await env.db.col('did_allocations').insertOne({ _id: input.number, app_id: scope.appId, tenant_id: w.tenant_id, allocated_at: t, allocated_by: scope.actor.id } as never);
        await env.db.col('did_numbers').updateOne({ _id: input.number } as never, { $set: { allocation_status: 'assigned' }, $inc: { version: 1 } });
        const d = await env.db.col<BzDidDoc>('did_numbers').findOne({ _id: input.number });
        await env.db.col('did_assignment_history').insertOne({
          _id: randomUUID(), did: input.number, did_id: d!.did_id, app_id: scope.appId, tenant_id: w.tenant_id, workstation_id: w.workstation_id, agency_id: w.agency_id,
          started_at: t, started_by: scope.actor, ended_at: null, ended_by: null, end_reason: null, release_job_id: null, replaces: null, replaced_by: null, billing_reconciled_at: null, source: 'lifecycle',
        } as never);
        return {};
      },
      setDefaults: async (tx: unknown, w: ExternalWorkstationDoc, defaults: { incomingDidId?: string | null; outgoingDidId?: string | null }) => {
        const set: Record<string, unknown> = {};
        if (defaults.incomingDidId !== undefined) set.default_incoming_did_id = defaults.incomingDidId;
        if (defaults.outgoingDidId !== undefined) set.default_outgoing_did_id = defaults.outgoingDidId;
        await env.db.col('external_workstations').updateOne({ _id: w._id } as never, { $set: set }, { session: tx as never });
        return {};
      },
    },
    didRelease: {
      start: async (r: { appId: string; number: string }) => {
        const job = { _id: randomUUID(), did: r.number, state: holdRelease ? 'waiting_calls' : 'quarantined', error: null as null };
        releaseJobs.set(job._id, job);
        if (!holdRelease) await finishRelease(job);
        return job;
      },
      get: async (id: string) => releaseJobs.get(id) ?? null,
      advance: async (id: string) => {
        const job = releaseJobs.get(id)!;
        if (!holdRelease && job.state === 'waiting_calls') {
          job.state = 'quarantined';
          await finishRelease(job);
        }
        return job;
      },
    },
  };
  async function finishRelease(job: { did: string }) {
    await env.db.col('did_allocations').deleteOne({ _id: job.did } as never);
    await env.db.col('did_routes').deleteOne({ _id: job.did } as never);
    await env.db.col('did_routing').deleteOne({ _id: job.did } as never);
    await env.db.col('did_numbers').updateOne({ _id: job.did } as never, { $set: { allocation_status: 'quarantined', route_endpoint_id: null } });
    await env.db.col('did_assignment_history').updateOne({ did: job.did, ended_at: null } as never, { $set: { ended_at: now(), end_reason: 'replaced' } });
  }
  const deps = {
    store: env.db,
    audit: env.audit,
    bus: env.events.bus,
    sip: { liveStatus: async () => live },
    didRoutes: { invalidate: () => void invalidated++ },
    now,
    log: () => undefined,
    access,
    emitter,
    entitlements,
    operations,
    services: () => services,
  } as unknown as BizenlyDeps;
  const svc = new DidHealthChecks(deps);
  return {
    app, svc, tenant, ws, trunkId, trunkName, deps, entitlements,
    scope: (tenantIds = null) => ({ appId: app._id, actor: { type: 'application', id: app._id }, meta: {}, tenantIds, tokenId: 'tok-1' }),
  };
}

async function mkTrunk(name: string, operator: string, enabled = true): Promise<string> {
  const id = randomUUID();
  const t = now();
  await env.db.col('sip_trunks').insertOne({
    _id: id, name, operator, auth_mode: 'ip', host: 'sip.example.invalid', port: 5060, transport: 'udp', match_cidrs: [], codecs: ['ulaw'], dtmf_mode: 'rfc4733',
    number_format: 'e164', max_channels: 10, username: null, secret_id: null, from_domain: null, enabled, created_at: t, updated_at: t,
  } as never);
  return id;
}

let numberSeq = 0;
async function mkDid(f: Fixture, o: { wsId?: string | null; trunkId?: string; region?: string; health?: unknown; assigned?: boolean; status?: Record<string, unknown> } = {}): Promise<{ number: string; didId: string }> {
  const number = `+9170000${String(10000 + ++numberSeq)}`;
  const didId = randomUUID();
  const t = now();
  const wsId = o.wsId === undefined ? 'ws-1' : o.wsId;
  const assigned = o.assigned ?? wsId !== null;
  await env.db.col('did_numbers').insertOne({
    _id: number, trunk_id: o.trunkId ?? f.trunkId, route_endpoint_id: null, label: 'x', enabled: true, created_at: t, updated_at: t,
    did_id: didId, provider_status: 'active', provider_status_source: 'owner', provider_status_at: t, allocation_status: assigned ? 'assigned' : 'available',
    operational_status: 'ready', operational_status_at: t, country: 'IN', region: o.region ?? 'KA', number_type: 'geographic', capabilities: { inbound: true, outbound: true, caller_id: true },
    sharing: 'dedicated', max_concurrent: null, monthly_cost: null, offered_app_ids: [], reservation_id: null, quarantine_until: null, last_verified_at: null, last_success_at: null,
    channel_pool_id: null, meta: {}, version: 1, ...(o.health ? { health: o.health } : {}), ...(o.status ?? {}),
  } as never);
  if (assigned && wsId) {
    await env.db.col('did_allocations').insertOne({ _id: number, app_id: f.app._id, tenant_id: f.tenant[wsId], allocated_at: t, allocated_by: 'o' } as never);
    await env.db.col('did_assignment_history').insertOne({
      _id: randomUUID(), did: number, did_id: didId, app_id: f.app._id, tenant_id: f.tenant[wsId], workstation_id: wsId, agency_id: 'ag-1', started_at: new Date(t.getTime() - 3600_000),
      started_by: { type: 'owner', id: 'o' }, ended_at: null, ended_by: null, end_reason: null, release_job_id: null, replaces: null, replaced_by: null, billing_reconciled_at: null, source: 'lifecycle',
    } as never);
  }
  return { number, didId };
}

async function call(number: string, o: { minutesAgo: number; ok?: boolean; cause?: number | null; app?: string }) {
  const at = new Date(Date.now() - o.minutesAgo * MIN);
  await env.db.col('call_sessions').insertOne({
    _id: randomUUID(), state: o.ok ? 'completed' : 'failed', direction: 'inbound', a_channel_id: randomUUID(), legs: [], created_at: at, version: 1, did: number,
    answered_at: o.ok ? at : null, ended_at: new Date(at.getTime() + 2000), hangup_cause: o.ok ? 16 : (o.cause ?? 21), end_reason: o.ok ? 'normal' : 'rejected', talk_seconds: o.ok ? 30 : null,
  } as never);
}
const outbox = (type: string) => env.db.col('event_outbox').countDocuments({ type } as never);
const health = async (number: string) => (await env.db.col<BzDidDoc>('did_numbers').findOne({ _id: number }))!;

describe('DID health evaluation', () => {
  it('a single failed call does not change health, version, rows or events', async () => {
    const f = await fixture();
    const d = await mkDid(f);
    await call(d.number, { minutesAgo: 5 });
    await f.svc.tick();
    const doc = await health(d.number);
    expect(doc.health ?? { state: 'ok' }).toMatchObject({ state: 'ok' });
    expect(await env.db.col('did_health_checks').countDocuments({ did: d.number })).toBe(0);
    expect(await outbox('did.degraded')).toBe(0);
    expect(await outbox('did.invalid')).toBe(0);
  });

  it('a trunk outage is unreachable/degraded but not invalid, whatever the call failures say', async () => {
    const f = await fixture();
    const d = await mkDid(f);
    live.endpoints = [{ resource: `trunk-${f.trunkName}`, state: 'offline', channelCount: 0 }];
    for (const m of [180, 150, 120, 90, 60, 30]) await call(d.number, { minutesAgo: m });
    await f.svc.tick();
    const doc = await health(d.number);
    expect(doc.health).toMatchObject({ state: 'degraded', failure_class: 'trunk_failure' });
    expect(doc.operational_status).toBe('unreachable');
    expect(await outbox('did.degraded')).toBe(1);
    expect(await outbox('did.invalid')).toBe(0);
    // the outage ends: restored
    live.endpoints = [{ resource: `trunk-${f.trunkName}`, state: 'online', channelCount: 0 }];
    await f.svc.tick();
    // the six rejected calls (spread 150 min) were made during the outage; after recovery they would count -> invalid, unless a call succeeded
    await call(d.number, { minutesAgo: 1, ok: true });
    await f.svc.tick();
    expect((await health(d.number)).health).toMatchObject({ state: 'ok' });
  });

  it('reaching the threshold marks the DID invalid and emits did.invalid once; a success restores it (did.restored)', async () => {
    const f = await fixture();
    const d = await mkDid(f);
    for (const m of [120, 100, 80, 60, 40]) await call(d.number, { minutesAgo: m });
    await f.svc.tick();
    await f.svc.tick();
    await f.svc.tick();
    const doc = await health(d.number);
    expect(doc.health).toMatchObject({ state: 'invalid', failure_class: 'provider_rejection' });
    expect(await outbox('did.invalid')).toBe(1);
    const feed = await env.db.col('integration_changes').find({ app_id: f.app._id, resource_type: 'did', resource_id: d.didId } as never).toArray();
    expect(feed.length).toBe(1);
    expect(JSON.stringify(feed)).not.toContain(f.trunkId);

    await call(d.number, { minutesAgo: 0, ok: true });
    await f.svc.tick();
    expect((await health(d.number)).health).toMatchObject({ state: 'ok', failure_class: null });
    expect(await outbox('did.restored')).toBe(1);
    expect((await health(d.number)).last_success_at).toBeTruthy();
  });

  it('the runtime hook restores a degraded number on a successful call', async () => {
    const f = await fixture();
    const d = await mkDid(f);
    for (const m of [30, 20, 10]) await call(d.number, { minutesAgo: m });
    await f.svc.tick();
    expect((await health(d.number)).health).toMatchObject({ state: 'degraded' });
    await f.svc.recordCallOutcome({ number: d.number, ok: true, cause: null, at: new Date() });
    expect((await health(d.number)).health).toMatchObject({ state: 'ok' });
    expect(await outbox('did.restored')).toBe(1);
  });

  it('owner suspension makes the DID invalid (operator_suspension) and reactivation restores it, audited', async () => {
    const f = await fixture();
    const d = await mkDid(f);
    await f.svc.ownerSetProviderStatus(d.number, 'suspended', OWNER, { ip: '127.0.0.1' }, 'operator letter');
    let doc = await health(d.number);
    expect(doc.provider_status).toBe('suspended');
    expect(doc.provider_status_source).toBe('owner');
    expect(doc.health).toMatchObject({ state: 'invalid', failure_class: 'operator_suspension' });
    expect(await outbox('did.invalid')).toBe(1);
    await f.svc.ownerSetProviderStatus(d.number, 'active', OWNER, {});
    doc = await health(d.number);
    expect(doc.health).toMatchObject({ state: 'ok' });
    expect(await outbox('did.restored')).toBe(1);
    const audit = await env.db.col('audit_logs').find({ action: 'did.provider_status.set' } as never).toArray();
    expect(audit.length).toBe(2);
  });

  it('an expired entitlement, a mapping mismatch and an unauthorised caller id are hard invalid', async () => {
    const f = await fixture();
    const a = await mkDid(f);
    await env.db.col('external_workstations').updateOne({ _id: f.ws['ws-1']!._id } as never, { $set: { status: 'suspended' } });
    await f.svc.tick();
    expect((await health(a.number)).health).toMatchObject({ state: 'invalid', failure_class: 'expired_entitlement' });
    await env.db.col('external_workstations').updateOne({ _id: f.ws['ws-1']!._id } as never, { $set: { status: 'active' } });

    // tenant gone
    const b = await mkDid(f, { wsId: 'ws-2' });
    await env.db.col('tenants').deleteOne({ _id: f.tenant['ws-2'] } as never);
    await f.svc.tick();
    expect((await health(b.number)).health).toMatchObject({ state: 'invalid', failure_class: 'workstation_mapping_mismatch' });

    // an endpoint of another application presents the number
    const c = await mkDid(f);
    const t = now();
    await env.db.col('sip_endpoints').insertOne({ _id: randomUUID(), username: 'xuser1', extension: '3000', display_name: 'x', codecs: [], max_contacts: 1, enabled: true, secret_id: 's', outbound_trunk_id: f.trunkId, outbound_did: c.number, allowed_prefixes: [], secret_rotated_at: null, app_id: 'another-app', created_at: t, updated_at: t } as never);
    await f.svc.tick();
    expect((await health(c.number)).health).toMatchObject({ state: 'invalid', failure_class: 'unauthorised_caller_id' });
    // the first one recovers when the workstation is active again
    expect((await health(a.number)).health).toMatchObject({ state: 'ok' });
    expect(await outbox('did.restored')).toBe(1);
  });

  it('a disabled trunk is a configuration mismatch (hard), not a trunk outage', async () => {
    const f = await fixture();
    const d = await mkDid(f);
    await env.db.col('sip_trunks').updateOne({ _id: f.trunkId } as never, { $set: { enabled: false } });
    await f.svc.tick();
    expect((await health(d.number)).health).toMatchObject({ state: 'invalid', failure_class: 'configuration_mismatch' });
  });
});

describe('verify', () => {
  it('stores a did_health_checks row, returns the result and places no call', async () => {
    const f = await fixture();
    const d = await mkDid(f);
    live.endpoints = [{ resource: `trunk-${f.trunkName}`, state: 'online', channelCount: 0 }];
    const before = await env.db.col('call_sessions').countDocuments({});
    const r = await f.svc.verify(f.scope(), d.didId);
    expect(r).toMatchObject({ didId: d.didId, number: d.number, result: { state: 'ok' }, operationalStatus: 'ready' });
    expect(r.checks.length).toBeGreaterThan(3);
    expect(JSON.stringify(r)).not.toContain(f.trunkId);
    expect(await env.db.col('did_health_checks').countDocuments({ did: d.number, source: 'application', app_id: f.app._id })).toBe(1);
    expect(await env.db.col('call_sessions').countDocuments({})).toBe(before);
    expect((await health(d.number)).last_verified_at).toBeTruthy();
  });

  it('a passing verify restores an invalid-by-calls number and the old failures do not re-flag it', async () => {
    const f = await fixture();
    const d = await mkDid(f);
    for (const m of [120, 100, 80, 60, 40]) await call(d.number, { minutesAgo: m });
    await f.svc.tick();
    expect((await health(d.number)).health).toMatchObject({ state: 'invalid' });
    const r = await f.svc.verify(f.scope(), d.didId);
    expect(r.result.state).toBe('ok');
    await f.svc.tick();
    expect((await health(d.number)).health).toMatchObject({ state: 'ok' });
    expect(await outbox('did.restored')).toBe(1);
  });

  it('a verify still reports hard problems', async () => {
    const f = await fixture();
    const d = await mkDid(f, { status: { provider_status: 'suspended' } });
    const r = await f.svc.verify(f.scope(), d.didId);
    expect(r.result).toMatchObject({ state: 'invalid', failureClass: 'operator_suspension' });
  });

  it('a workstation-bound token cannot verify or replace another workstation\'s DID; another application sees 404', async () => {
    const f = await fixture();
    const g = await fixture();
    const mine = await mkDid(f, { wsId: 'ws-1' });
    const other = await mkDid(f, { wsId: 'ws-2' });
    const bound = f.scope([f.tenant['ws-1']!]);
    await expect(f.svc.verify(bound, other.didId)).rejects.toMatchObject({ status: 403, code: 'binding_mismatch' });
    await expect(f.svc.replace(bound, other.didId, {})).rejects.toMatchObject({ status: 403, code: 'binding_mismatch' });
    await expect(f.svc.recommend(bound, other.didId)).rejects.toMatchObject({ status: 403, code: 'binding_mismatch' });
    await expect(f.svc.verify(bound, mine.didId)).resolves.toMatchObject({ number: mine.number });
    await expect(g.svc.verify(g.scope(), mine.didId)).rejects.toMatchObject({ status: 404 });
    await expect(g.svc.replace(g.scope(), mine.didId, {})).rejects.toMatchObject({ status: 404 });
    // nothing was touched
    expect(await env.db.col('resource_operations').countDocuments({ kind: 'did_replace' })).toBe(0);
  });
});

describe('listUnhealthy', () => {
  it('lists degraded and invalid numbers with the affected workstation', async () => {
    const f = await fixture();
    const a = await mkDid(f, { wsId: 'ws-2' });
    await mkDid(f);
    await f.svc.ownerSetProviderStatus(a.number, 'invalid', OWNER, {});
    const rows = await f.svc.listUnhealthy({ appId: f.app._id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ number: a.number, state: 'invalid', workstationId: 'ws-2', agencyId: 'ag-1', providerStatus: 'invalid' });
    expect(await f.svc.listUnhealthy({ state: 'degraded' })).toHaveLength(0);
  });
});

describe('replacement', () => {
  it('recommend: available visible numbers, same operator first, then region; invalid ones are left out', async () => {
    const f = await fixture();
    const old = await mkDid(f, { region: 'KA' });
    const airtel = await mkTrunk(`${f.trunkName}b`, 'airtel');
    const otherOp = await mkDid(f, { wsId: null, trunkId: airtel, region: 'KA' });
    const sameOpOtherRegion = await mkDid(f, { wsId: null, region: 'MH' });
    const sameOpSameRegion = await mkDid(f, { wsId: null, region: 'KA' });
    await mkDid(f, { wsId: null, health: { state: 'invalid', failure_class: 'operator_suspension', failure_reason: 'x', since: now() } });
    const r = await f.svc.recommend(f.scope(), old.didId);
    expect(r.items.map((i) => i.number)).toEqual([sameOpSameRegion.number, sameOpOtherRegion.number, otherOp.number]);
  });

  it('recommend and replace need number self-service for an application', async () => {
    const f = await fixture();
    await f.entitlements.put(f.app._id, { didSelfService: false, expectedVersion: 1 }, OWNER, {});
    f.deps.entitlements.invalidate(f.app._id);
    const old = await mkDid(f);
    await expect(f.svc.recommend(f.scope(), old.didId)).rejects.toMatchObject({ status: 403, code: 'self_service_disabled' });
    await expect(f.svc.replace(f.scope(), old.didId, {})).rejects.toMatchObject({ status: 403, code: 'self_service_disabled' });
  });

  async function routed(f: Fixture) {
    const old = await mkDid(f);
    const target = await mkDid(f, { wsId: null });
    const va = randomUUID();
    const ep = randomUUID();
    const t = now();
    await env.db.col('sip_endpoints').insertOne({ _id: ep, username: 'user1', extension: '2000', display_name: 'a', codecs: [], max_contacts: 1, enabled: true, secret_id: 's', outbound_trunk_id: f.trunkId, outbound_did: old.number, allowed_prefixes: ['+91'], secret_rotated_at: null, app_id: f.app._id, created_at: t, updated_at: t } as never);
    await env.db.col('voice_accounts').insertOne({ _id: va, app_id: f.app._id, tenant_id: f.tenant['ws-1'], endpoint_id: ep, external_ref: null, display_name: 'a', desired_enabled: true, state: 'active', credentials_pending: false, changed_at: t, created_by: 'owner', created_at: t, updated_at: t } as never);
    await env.db.col('did_numbers').updateOne({ _id: old.number } as never, { $set: { route_endpoint_id: ep } });
    await env.db.col('did_routes').insertOne({ _id: old.number, target: { kind: 'ivr', flow_id: 'flow-1' }, app_id: f.app._id, updated_at: t, updated_by: 'x' } as never);
    await env.db.col('did_routing').insertOne({ _id: old.number, schedule: null, fallback: { after_sec: 20, on_busy: { kind: 'reject' }, on_no_answer: { kind: 'reject' }, on_offline: { kind: 'reject' } }, updated_at: t, updated_by: 'x' } as never);
    await env.db.col('external_workstations').updateOne({ _id: f.ws['ws-1']!._id } as never, { $set: { default_incoming_did_id: old.didId, default_outgoing_did_id: old.didId } });
    f.ws['ws-1'] = (await env.db.col<ExternalWorkstationDoc>('external_workstations').findOne({ _id: f.ws['ws-1']!._id }))!;
    return { old, target, ep };
  }

  it('replace migrates routing, endpoints, defaults and links history; the old number is quarantined; did.replacement.completed once', async () => {
    const f = await fixture();
    const { old, target, ep } = await routed(f);
    const res = await f.svc.replace(f.scope(), old.didId, { replacementDidId: target.didId, reason: 'operator suspended it' });
    expect(res.operation).toMatchObject({ kind: 'did_replace', state: 'succeeded', workstationId: 'ws-1' });
    expect(res.operation.steps.map((s) => [s.name, s.state])).toEqual([['select', 'done'], ['assign', 'done'], ['copy_routing', 'done'], ['release_old', 'done'], ['complete', 'done']]);
    expect(res.operation.result).toMatchObject({ oldNumber: old.number, newNumber: target.number, workstationId: 'ws-1' });

    const nd = await health(target.number);
    expect(nd.route_endpoint_id).toBe(ep);
    expect(await env.db.col('did_allocations').findOne({ _id: target.number } as never)).toMatchObject({ app_id: f.app._id, tenant_id: f.tenant['ws-1'] });
    expect(await env.db.col('did_routes').findOne({ _id: target.number } as never)).toMatchObject({ target: { kind: 'ivr', flow_id: 'flow-1' }, app_id: f.app._id });
    expect(await env.db.col('did_routing').findOne({ _id: target.number } as never)).toMatchObject({ fallback: { after_sec: 20 } });
    expect(await env.db.col('sip_endpoints').findOne({ _id: ep } as never)).toMatchObject({ outbound_did: target.number });
    expect(await env.db.col('external_workstations').findOne({ _id: f.ws['ws-1']!._id } as never)).toMatchObject({ default_incoming_did_id: target.didId, default_outgoing_did_id: target.didId });

    // history is kept and linked in both directions
    const oldRow = await env.db.col('did_assignment_history').findOne({ did: old.number } as never);
    const newRow = await env.db.col('did_assignment_history').findOne({ did: target.number } as never);
    expect(oldRow).toMatchObject({ replaced_by: target.number, end_reason: 'replaced' });
    expect(oldRow!.ended_at).toBeTruthy();
    expect(newRow).toMatchObject({ replaces: old.number, ended_at: null });

    // the old number: no longer allocated, quarantined, routing gone
    expect(await env.db.col('did_allocations').findOne({ _id: old.number } as never)).toBeNull();
    expect((await health(old.number)).allocation_status).toBe('quarantined');
    expect(await env.db.col('did_routes').findOne({ _id: old.number } as never)).toBeNull();
    expect(await outbox('did.replacement.completed')).toBe(1);
    expect(invalidated).toBeGreaterThan(0);
  });

  it('without replacementDidId the best recommendation is used; a second request while one is open returns the same operation', async () => {
    const f = await fixture();
    holdRelease = true;
    const { old, target } = await routed(f);
    const a = await f.svc.replace(f.scope(), old.didId, {});
    expect(a.operation.state).toBe('waiting');
    const b = await f.svc.replace(f.scope(), old.didId, {});
    expect(b.operation.id).toBe(a.operation.id);
    expect(await env.db.col('did_allocations').findOne({ _id: target.number } as never)).toBeTruthy();
    expect(await outbox('did.replacement.completed')).toBe(0);
    // calls end; the tick resumes the operation
    holdRelease = false;
    await f.svc.tick();
    const op = await env.db.col('resource_operations').findOne({ _id: a.operation.id } as never);
    expect(op).toMatchObject({ state: 'succeeded' });
    expect(await outbox('did.replacement.completed')).toBe(1);
    await f.svc.tick();
    expect(await outbox('did.replacement.completed')).toBe(1);
  });

  it('a disconnected old number is retired instead of quarantined', async () => {
    const f = await fixture();
    const { old, target } = await routed(f);
    await f.svc.ownerSetProviderStatus(old.number, 'disconnected', OWNER, {});
    const res = await f.svc.replace(f.scope(), old.didId, { replacementDidId: target.didId });
    expect(res.operation.state).toBe('succeeded');
    expect((await health(old.number)).allocation_status).toBe('retired');
  });

  it('refuses a replacement that is assigned, invalid or not offered, and an empty pool; nothing changes', async () => {
    const f = await fixture();
    const old = await mkDid(f);
    const assigned = await mkDid(f, { wsId: 'ws-2' });
    await expect(f.svc.replace(f.scope(), old.didId, { replacementDidId: assigned.didId })).rejects.toMatchObject({ status: 409, code: 'did_not_available' });
    const suspended = await mkDid(f, { wsId: null, status: { provider_status: 'suspended' } });
    await expect(f.svc.replace(f.scope(), old.didId, { replacementDidId: suspended.didId })).rejects.toMatchObject({ status: 409, code: 'did_not_eligible' });
    await expect(f.svc.replace(f.scope(), old.didId, {})).rejects.toMatchObject({ status: 409, code: 'did_not_available' });
    expect(await env.db.col('resource_operations').countDocuments({ kind: 'did_replace' })).toBe(0);
    expect(await env.db.col('did_allocations').countDocuments({ app_id: f.app._id })).toBe(2);
  });

  it('a failing assignment fails the operation (no fabricated success) and leaves the old number untouched', async () => {
    const f = await fixture();
    const { old, target } = await routed(f);
    // the replacement gets taken between validation and assignment
    const spy = jest.spyOn(f.deps.services().didLifecycle, 'assign').mockRejectedValueOnce(Object.assign(new Error('entitlement'), { status: 409, code: 'entitlement_exceeded', name: 'ApiError' }));
    const res = await f.svc.replace(f.scope(), old.didId, { replacementDidId: target.didId });
    spy.mockRestore();
    expect(res.operation.state).toBe('failed');
    expect(res.operation.error).toBeTruthy();
    expect(await env.db.col('did_allocations').findOne({ _id: old.number } as never)).toBeTruthy();
    expect((await health(old.number)).allocation_status).toBe('assigned');
    expect(await outbox('did.replacement.completed')).toBe(0);
  });

  it('the owner can replace a number of the application (owner scope)', async () => {
    const f = await fixture();
    const { old, target } = await routed(f);
    const res = await f.svc.replace(ownerScope(f.app._id, 'owner-1', {}), old.didId, { replacementDidId: target.didId });
    expect(res.operation.state).toBe('succeeded');
  });
});

describe('operator failure filter (own policy refusals are not operator rejections)', () => {
  it('closed hours, capacity, fallback and application rejections never count; a real operator cause 21 does', async () => {
    const { isOperatorFailure } = await import('../../src/bizenly/did-health.service');
    const base = { state: 'failed', hangup_cause: 21 as number | null };
    expect(isOperatorFailure({ ...base, end_reason: 'rejected', hangup_text: 'closed (DID business hours)' })).toBe(false);
    expect(isOperatorFailure({ ...base, end_reason: 'rejected', hangup_text: 'rejected by the DID fallback' })).toBe(false);
    expect(isOperatorFailure({ ...base, end_reason: 'failed', hangup_text: 'number not routed' })).toBe(false);
    expect(isOperatorFailure({ state: 'failed', hangup_cause: 34, end_reason: 'capacity', hangup_text: 'capacity' })).toBe(false);
    expect(isOperatorFailure({ ...base, end_reason: 'rejected', hangup_text: 'Call Rejected' })).toBe(true);
    expect(isOperatorFailure({ ...base, end_reason: 'rejected' })).toBe(true);
    expect(isOperatorFailure({ state: 'failed', hangup_cause: 17, end_reason: 'busy' })).toBe(false); // busy is not a provider rejection cause
  });
});
