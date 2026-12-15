import { randomUUID } from 'node:crypto';
import type { ApplicationDoc } from '../../src/apps/application.service';
import { BizenlyAccess } from '../../src/bizenly/access';
import type { BizenlyDeps } from '../../src/bizenly/deps';
import { DidRelease } from '../../src/bizenly/did-release.service';
import { IntegrationEmitter } from '../../src/bizenly/emitter';
import { EntitlementsService } from '../../src/bizenly/entitlements.service';
import type { BzDidDoc, DidReleaseJobDoc, ExternalWorkstationDoc } from '../../src/bizenly/model';
import { OperationsService } from '../../src/bizenly/operations.service';
import type { BzScope } from '../../src/bizenly/ports';
import { ApiError } from '../../src/http/http-support';
import { DidRoutesService } from '../../src/voice/did-routes.service';
import { makeEnv, type Env } from '../events/support';

/** 0.9.0 D8/D9: the DID release workflow, quarantine and the inbound gate, over the real store (no mocks of the database). */

let env: Env;
let release: DidRelease;
let didRoutes: DidRoutesService;
let ent: EntitlementsService;
let ops: OperationsService;
let access: BizenlyAccess;
let hung: string[];
let hangupFinalizes = true;
const now = () => new Date(Date.now() + env.clock.offsetMs);

beforeEach(async () => {
  env = await makeEnv();
  hung = [];
  hangupFinalizes = true;
  const emitter = new IntegrationEmitter({ store: env.db, bus: env.events.bus, now });
  ent = new EntitlementsService({ store: env.db, audit: env.audit, emitter, now });
  ops = new OperationsService({ store: env.db, now });
  access = new BizenlyAccess({ store: env.db, audit: env.audit, now });
  didRoutes = new DidRoutesService(env.db, env.audit, now);
  const unavailable = () => {
    throw new ApiError(501, 'not_implemented', 'not built in this test');
  };
  const deps = {
    store: env.db,
    audit: env.audit,
    bus: env.events.bus,
    didRoutes,
    sip: { hasPendingChanges: async () => true },
    runtime: () => ({
      hangup: async (sid: string) => {
        hung.push(sid);
        if (hangupFinalizes) await env.db.col('call_sessions').updateOne({ _id: sid } as never, { $set: { state: 'completed', ended_at: now() } });
      },
    }),
    now,
    log: () => undefined,
    access,
    emitter,
    entitlements: ent,
    operations: ops,
    services: () => ({ didInventory: { view: unavailable }, didLifecycle: { clearDefaultsFor: unavailable } }),
  } as unknown as BizenlyDeps;
  release = new DidRelease(deps);
});
afterEach(async () => env.close());

let n = 0;
async function bizenlyApp(): Promise<ApplicationDoc> {
  const app = await env.apps.create({ name: `Bz ${++n}-${Math.random().toString(36).slice(2, 6)}`, kind: 'bizenly', mapping: { bizenlyApplicationId: `bz-${n}`, agencies: [{ agencyId: 'ag-1', workstationIds: ['ws-1', 'ws-2'] }] } }, 'o');
  await ent.put(app._id, { quarantineDays: 1 }, { type: 'owner', id: 'o' }, {});
  return app;
}

interface Fixture {
  app: ApplicationDoc;
  tenantId: string;
  trunkId: string;
  trunkName: string;
  endpointId: string;
  didNumber: string;
  didId: string;
}

let digits = 9_800_000_000;
async function fixture(app: ApplicationDoc, o: { provider?: string; trunk?: { id: string; name: string } } = {}): Promise<Fixture> {
  const t = now();
  const tenantId = randomUUID();
  const trunkId = o.trunk?.id ?? randomUUID();
  const trunkName = o.trunk?.name ?? `trunk-${n}-${Math.random().toString(36).slice(2, 6)}`;
  if (!o.trunk) {
    await env.db.col('sip_trunks').insertOne({ _id: trunkId, name: trunkName, operator: 'jio', auth_mode: 'ip', host: 'sip.example.test', port: 5060, transport: 'udp', match_cidrs: [], codecs: ['ulaw'], dtmf_mode: 'rfc4733', number_format: 'e164', max_channels: 10, enabled: true, username: null, secret_id: null, from_domain: null, created_at: t, updated_at: t } as never);
  }
  const didNumber = `+91${++digits}`;
  const didId = randomUUID();
  const endpointId = randomUUID();
  await env.db.col('sip_endpoints').insertOne({ _id: endpointId, username: `ep${digits}`, extension: String(1000 + (digits % 8000)), display_name: 'ep', codecs: ['ulaw'], max_contacts: 1, enabled: true, secret_id: 'x', outbound_trunk_id: trunkId, outbound_did: didNumber, allowed_prefixes: ['+91'], secret_rotated_at: null, app_id: app._id, created_at: t, updated_at: t } as never);
  await env.db.col('did_numbers').insertOne({
    _id: didNumber, trunk_id: trunkId, route_endpoint_id: endpointId, label: 'x', enabled: true, created_at: t, updated_at: t,
    did_id: didId, provider_status: o.provider ?? 'active', allocation_status: 'assigned', version: 1, offered_app_ids: [],
  } as never);
  await env.db.col('did_allocations').insertOne({ _id: didNumber, app_id: app._id, tenant_id: tenantId, allocated_at: t, allocated_by: 'o' } as never);
  await env.db.col('did_assignment_history').insertOne({ _id: randomUUID(), did: didNumber, did_id: didId, app_id: app._id, tenant_id: tenantId, workstation_id: `ws-${digits}`, agency_id: 'ag-1', started_at: t, started_by: { type: 'owner', id: 'o' }, ended_at: null, ended_by: null, end_reason: null, release_job_id: null, replaces: null, replaced_by: null, billing_reconciled_at: null, source: 'lifecycle' } as never);
  await env.db.col('did_routes').insertOne({ _id: didNumber, target: { kind: 'ivr', flow_id: randomUUID() }, app_id: app._id, updated_at: t, updated_by: 'o' } as never);
  await env.db.col('did_routing').insertOne({ _id: didNumber, schedule: null, fallback: { after_sec: 10, on_busy: null, on_no_answer: null, on_offline: null }, updated_at: t, updated_by: 'o' } as never);
  const ws: ExternalWorkstationDoc = {
    _id: randomUUID(), app_id: app._id, workstation_id: `ws-${digits}`, agency_id: 'ag-1', tenant_id: tenantId, status: 'active', source: 'owner_mapping', display_name: null, external_tenant_id: null, subscription_id: null, services: [], metadata: {},
    default_incoming_did_id: didId, default_outgoing_did_id: null, voice_account_id: null, status_reason: null, suspended_at: null, archived_at: null, decommissioned_at: null, decommission_operation_id: null, version: 1,
    created_at: t, updated_at: t, created_by: { type: 'system', id: 't' }, updated_by: { type: 'system', id: 't' },
  };
  await env.db.col<ExternalWorkstationDoc>('external_workstations').insertOne(ws);
  return { app, tenantId, trunkId, trunkName, endpointId, didNumber, didId };
}

async function liveCall(f: Fixture, state = 'active'): Promise<string> {
  const id = randomUUID();
  await env.db.col('call_sessions').insertOne({ _id: id, state, direction: 'inbound', a_channel_id: `ch-${id}`, legs: [], created_at: now(), version: 1, app_id: f.app._id, tenant_id: f.tenantId, from: '+919811111111', to: 'x', did: f.didNumber, answered_at: now(), ended_at: null } as never);
  return id;
}
const endCall = (id: string) => env.db.col('call_sessions').updateOne({ _id: id } as never, { $set: { state: 'completed', ended_at: now() } });

const owner = { type: 'owner' as const, id: 'o' };
const startJob = (f: Fixture, activeCalls: 'wait' | 'terminate' = 'wait') => release.start({ appId: f.app._id, number: f.didNumber, reason: 'released', activeCalls, actor: owner, meta: {} });
const did = (f: Fixture) => env.db.col<BzDidDoc>('did_numbers').findOne({ _id: f.didNumber }) as Promise<BzDidDoc>;

async function events(f: Fixture, type: string): Promise<number> {
  const rows = await env.db.col('event_outbox').find({ app_id: f.app._id, type } as never).toArray();
  return rows.filter((r) => (JSON.parse(r.body as string) as { data: { number?: string } }).data.number === f.didNumber).length;
}

const advanceUntilStable = async (id: string): Promise<DidReleaseJobDoc> => release.advance(id);

describe('release without live calls', () => {
  it('goes through every step to quarantined, cleans routing and caller ID, and reports each event once', async () => {
    const app = await bizenlyApp();
    const f = await fixture(app);
    const other = await fixture(await bizenlyApp()); // another application: must stay untouched
    const trunkBefore = await env.db.col('sip_trunks').findOne({ _id: f.trunkId } as never);

    const job = await startJob(f);
    // the number stops taking calls in the creating transaction, before any step has run
    expect((await did(f)).allocation_status).toBe('release_pending');
    expect(job.state).toBe('requested');

    const done = await advanceUntilStable(job._id);
    expect(done.state).toBe('quarantined');
    expect(done.steps_done).toEqual(expect.arrayContaining(['validated', 'release_pending', 'calls_clear', 'cleaned', 'history_closed', 'billing_reconciled', 'quarantined']));

    const d = await did(f);
    expect(d.allocation_status).toBe('quarantined');
    expect(d.route_endpoint_id).toBeNull();
    expect(d.quarantine_until!.getTime()).toBeGreaterThan(now().getTime() + 23 * 3600_000);
    expect(d.version).toBe(3); // 1 -> release_pending -> quarantined
    expect(await env.db.col('did_allocations').findOne({ _id: f.didNumber } as never)).toBeNull();
    expect(await env.db.col('did_routes').findOne({ _id: f.didNumber } as never)).toBeNull();
    expect(await env.db.col('did_routing').findOne({ _id: f.didNumber } as never)).toBeNull(); // would leak to the next holder
    expect((await env.db.col('sip_endpoints').findOne({ _id: f.endpointId } as never))!.outbound_did).toBeNull();
    expect((await env.db.col('sip_endpoints').findOne({ outbound_did: other.didNumber } as never))!._id).toBe(other.endpointId);
    expect((await env.db.col('did_routes').findOne({ _id: other.didNumber } as never))).not.toBeNull();
    expect((await env.db.col<ExternalWorkstationDoc>('external_workstations').findOne({ app_id: app._id } as never))!.default_incoming_did_id).toBeNull();

    // history closed, billing reconciled, quarantine record open
    const h = await env.db.col('did_assignment_history').findOne({ did: f.didNumber } as never);
    expect(h).toMatchObject({ end_reason: 'released', release_job_id: job._id });
    expect(h!.ended_at).toBeInstanceOf(Date);
    expect(h!.billing_reconciled_at).toBeInstanceOf(Date);
    expect(await env.db.col('did_quarantine_records').countDocuments({ did: f.didNumber, ended_at: null } as never)).toBe(1);

    // the operator subscription is untouched: trunk row identical, the number keeps its trunk, enabled and provider status
    expect(await env.db.col('sip_trunks').findOne({ _id: f.trunkId } as never)).toEqual(trunkBefore);
    expect(d).toMatchObject({ trunk_id: f.trunkId, enabled: true, provider_status: 'active' });

    // operation: every step done, succeeded, config apply reported (not faked)
    const op = (await ops.get(app._id, done.operation_id!))!;
    expect(op.state).toBe('succeeded');
    expect(op.steps.filter((s) => s.state === 'done').map((s) => s.name)).toEqual(expect.arrayContaining(['validate', 'release_pending', 'live_calls', 'routing_cleanup', 'outbound_cleanup', 'history', 'billing', 'quarantine']));
    expect(op.steps.find((s) => s.name === 'outbound_cleanup')!.detail).toMatch(/must be applied/);

    for (const t of ['did.release.requested', 'did.release.completed', 'did.quarantined', 'billing.reconciled']) expect(await events(f, t)).toBe(1);
    expect(await events(other, 'did.release.requested')).toBe(0);
    // change feed: an upsert (release_pending) then a delete
    const changes = await env.db.col('integration_changes').find({ app_id: app._id, resource_type: 'did' } as never).sort({ seq: 1 }).toArray();
    expect(changes.map((c) => c.op)).toEqual(['upsert', 'delete']);

    // advancing a finished job again changes nothing and emits nothing
    await release.advance(job._id);
    await release.tick();
    expect(await events(f, 'did.release.completed')).toBe(1);
  });

  it('is idempotent per DID: a second start returns the open job and no second operation or event', async () => {
    const f = await fixture(await bizenlyApp());
    const a = await startJob(f);
    const b = await startJob(f);
    expect(b._id).toBe(a._id);
    expect(await env.db.col('did_release_jobs').countDocuments({ did: f.didNumber } as never)).toBe(1);
    expect(await env.db.col('resource_operations').countDocuments({ app_id: f.app._id } as never)).toBe(1);
    expect(await events(f, 'did.release.requested')).toBe(1);
  });

  it('refuses a number that is not assigned to the application', async () => {
    const a = await bizenlyApp();
    const f = await fixture(a);
    const b = await bizenlyApp();
    await expect(release.start({ appId: b._id, number: f.didNumber, reason: 'released', activeCalls: 'wait', actor: owner, meta: {} })).rejects.toMatchObject({ status: 409, code: 'did_not_assigned' });
    expect((await did(f)).allocation_status).toBe('assigned');
  });
});

describe('live calls', () => {
  it('policy wait: stays waiting while a call is live and completes the moment it ends', async () => {
    const f = await fixture(await bizenlyApp());
    const call = await liveCall(f);
    const job = await startJob(f, 'wait');
    const waiting = await release.advance(job._id);
    expect(waiting.state).toBe('waiting_calls');
    expect(waiting.wait_deadline).toBeInstanceOf(Date);
    expect(hung).toEqual([]);
    // nothing was cleaned yet: the call keeps its routing, the number only takes no NEW calls
    expect(await env.db.col('did_routes').findOne({ _id: f.didNumber } as never)).not.toBeNull();
    expect((await did(f)).allocation_status).toBe('release_pending');
    expect((await ops.get(f.app._id, job.operation_id!))!.state).toBe('waiting');
    await release.tick();
    expect((await release.get(job._id))!.state).toBe('waiting_calls');

    await endCall(call);
    await release.tick();
    const done = (await release.get(job._id))!;
    expect(done.state).toBe('quarantined');
    expect((await ops.get(f.app._id, job.operation_id!))!.state).toBe('succeeded');
    expect(await events(f, 'did.release.completed')).toBe(1);
  });

  it('policy terminate: hangs the calls up through the runtime, then completes', async () => {
    const f = await fixture(await bizenlyApp());
    const c1 = await liveCall(f);
    const c2 = await liveCall(f, 'ringing');
    const job = await startJob(f, 'terminate');
    const done = await release.advance(job._id);
    expect(done.state).toBe('quarantined');
    expect(hung.sort()).toEqual([c1, c2].sort());
  });

  it('policy terminate: a call that does not end keeps the job waiting; force and a missed deadline are handled', async () => {
    const f = await fixture(await bizenlyApp());
    hangupFinalizes = false;
    const call = await liveCall(f);
    const job = await startJob(f, 'terminate');
    expect((await release.advance(job._id)).state).toBe('waiting_calls');
    expect(hung).toEqual([call]);
    await endCall(call);
    expect((await release.advance(job._id)).state).toBe('quarantined');

    // wait policy past the 4 h maximum: failed, did.release.failed once, the number stays release_pending, retry works
    const g = await fixture(await bizenlyApp());
    const gc = await liveCall(g);
    const gj = await startJob(g, 'wait');
    expect((await release.advance(gj._id)).state).toBe('waiting_calls');
    env.clock.offsetMs += 5 * 3600_000;
    const failed = await release.advance(gj._id);
    expect(failed).toMatchObject({ state: 'failed', error: { code: 'calls_still_active' } });
    expect((await did(g)).allocation_status).toBe('release_pending');
    expect(await events(g, 'did.release.failed')).toBe(1);
    await release.advance(gj._id); // failed is terminal until retried: no second event
    expect(await events(g, 'did.release.failed')).toBe(1);
    expect((await ops.get(g.app._id, gj.operation_id!))!.state).toBe('failed');
    await endCall(gc);
    const retried = await release.retry(gj._id, owner, {});
    expect(retried.state).toBe('quarantined');
    expect((await ops.get(g.app._id, retried.operation_id!))!.state).toBe('succeeded');

    // force: terminate instead of waiting
    const h = await fixture(await bizenlyApp());
    hangupFinalizes = true;
    const hc = await liveCall(h);
    const hj = await startJob(h, 'wait');
    expect((await release.advance(hj._id)).state).toBe('waiting_calls');
    const forced = await release.force(hj._id, owner, {});
    expect(forced.state).toBe('quarantined');
    expect(hung).toContain(hc);
  });

  it('cancel: possible before routing is cleaned, the number returns to assigned; not possible afterwards', async () => {
    const f = await fixture(await bizenlyApp());
    await liveCall(f);
    const job = await startJob(f);
    await release.advance(job._id);
    const cancelled = await release.cancel(job._id, owner, {});
    expect(cancelled.state).toBe('cancelled');
    expect((await did(f)).allocation_status).toBe('assigned');
    expect(await env.db.col('did_allocations').findOne({ _id: f.didNumber } as never)).not.toBeNull();
    expect((await ops.get(f.app._id, job.operation_id!))!.state).toBe('cancelled');

    const g = await fixture(await bizenlyApp());
    const gj = await startJob(g);
    await release.advance(gj._id);
    await expect(release.cancel(gj._id, owner, {})).rejects.toMatchObject({ status: 409 });
  });
});

describe('inbound gate (D9)', () => {
  it('refuses new inbound calls on a release_pending, quarantined or retired number and on a suspended workstation, but not on others', async () => {
    const app = await bizenlyApp();
    const f = await fixture(app);
    const g = await fixture(app, { trunk: { id: f.trunkId, name: f.trunkName } });
    const k = await fixture(app, { trunk: { id: f.trunkId, name: f.trunkName } });
    didRoutes.invalidate();
    expect((await didRoutes.admission({ trunk: f.trunkName, exten: f.didNumber })).action).toBe('continue');

    await startJob(f);
    expect(await didRoutes.admission({ trunk: f.trunkName, exten: f.didNumber })).toEqual({ action: 'reject', did: f.didNumber });
    expect((await didRoutes.admission({ trunk: f.trunkName, exten: g.didNumber })).action).toBe('continue'); // a neighbour is not affected
    expect((await didRoutes.decide(f.trunkName, f.didNumber, async () => true)).decision).toBeNull();

    // quarantined / retired by status alone
    await env.db.col('did_numbers').updateOne({ _id: g.didNumber } as never, { $set: { allocation_status: 'quarantined' } });
    await env.db.col('did_numbers').updateOne({ _id: k.didNumber } as never, { $set: { allocation_status: 'retired' } });
    didRoutes.invalidate();
    expect((await didRoutes.admission({ trunk: f.trunkName, exten: g.didNumber })).action).toBe('reject');
    expect((await didRoutes.admission({ trunk: f.trunkName, exten: k.didNumber })).action).toBe('reject');
    await env.db.col('did_numbers').updateMany({ _id: { $in: [g.didNumber, k.didNumber] } } as never, { $set: { allocation_status: 'assigned' } });
    didRoutes.invalidate();
    expect((await didRoutes.admission({ trunk: f.trunkName, exten: g.didNumber })).action).toBe('continue');

    // a workstation that is not active takes no inbound calls
    await env.db.col('external_workstations').updateOne({ tenant_id: g.tenantId } as never, { $set: { status: 'suspended' } });
    didRoutes.invalidate();
    expect((await didRoutes.admission({ trunk: f.trunkName, exten: g.didNumber })).action).toBe('reject');
    expect((await didRoutes.admission({ trunk: f.trunkName, exten: k.didNumber })).action).toBe('continue');
    expect(await didRoutes.fallback({ trunk: f.trunkName, exten: g.didNumber, reason: 'busy' })).toBeNull();
  });

  it('numbers without the new fields (written before 0018) are still routed', async () => {
    const app = await bizenlyApp();
    const f = await fixture(app);
    await env.db.col('did_numbers').updateOne({ _id: f.didNumber } as never, { $unset: { allocation_status: '' } });
    didRoutes.invalidate();
    expect((await didRoutes.admission({ trunk: f.trunkName, exten: f.didNumber })).action).toBe('continue');
  });
});

describe('quarantine', () => {
  it('honours the quarantine period, then returns the number to the pool only when the operator status is active', async () => {
    const releasing = await bizenlyApp();
    const watcher = await bizenlyApp();
    await ent.put(watcher._id, { didPool: 'all_available' }, owner, {});
    const f = await fixture(releasing, { provider: 'suspended' });
    const job = await startJob(f);
    await release.advance(job._id);
    expect((await release.get(job._id))!.state).toBe('quarantined');

    await release.tick();
    expect((await did(f)).allocation_status).toBe('quarantined'); // period not over

    env.clock.offsetMs += 25 * 3600_000;
    await release.tick();
    expect((await did(f)).allocation_status).toBe('quarantined'); // period over, operator status is suspended: held
    expect((await env.db.col('did_quarantine_records').findOne({ did: f.didNumber } as never))!.reason).toMatch(/suspended/);
    expect((await release.get(job._id))!.state).toBe('quarantined');
    expect(await events(f, 'did.available')).toBe(0);

    await env.db.col('did_numbers').updateOne({ _id: f.didNumber } as never, { $set: { provider_status: 'active' } });
    await release.tick();
    await release.tick();
    const d = await did(f);
    expect(d.allocation_status).toBe('available');
    expect(d.quarantine_until).toBeNull();
    expect((await release.get(job._id))!.state).toBe('completed');
    expect(await env.db.col('did_quarantine_records').findOne({ did: f.didNumber } as never)).toMatchObject({ outcome: 'available', reason: null });
    // did.available goes to the application that can see the number (all_available), not to the one with the default pool
    const avail = await env.db.col('event_outbox').find({ type: 'did.available' } as never).toArray();
    expect(avail.map((r) => r.app_id)).toEqual([watcher._id]);
  });

  it('a number quarantined by another path (no job) leaves quarantine by the same rule', async () => {
    const app = await bizenlyApp();
    const f = await fixture(app);
    await env.db.col('did_allocations').deleteOne({ _id: f.didNumber } as never);
    await env.db.col('did_numbers').updateOne({ _id: f.didNumber } as never, { $set: { allocation_status: 'quarantined', quarantine_until: new Date(now().getTime() - 1000) } });
    await release.tick();
    expect((await did(f)).allocation_status).toBe('available');
  });

  it('an owner-retired number is never made available again', async () => {
    const f = await fixture(await bizenlyApp());
    const job = await startJob(f);
    await release.advance(job._id);
    await env.db.col('did_numbers').updateOne({ _id: f.didNumber } as never, { $set: { allocation_status: 'retired', provider_status: 'disconnected' } });
    env.clock.offsetMs += 48 * 3600_000;
    await release.tick();
    expect((await did(f)).allocation_status).toBe('retired');
    expect((await release.get(job._id))!.state).toBe('completed');
  });
});

describe('resume after an interruption', () => {
  // release_pending is written in the transaction that creates the job, so it has no interruption point of its own
  const STEPS = ['validated', 'calls_clear', 'cleaned', 'history_closed', 'billing_reconciled', 'quarantined'];

  it.each(STEPS)('a job killed right after step %s resumes and reaches the same end state with every event once', async (step) => {
    const app = await bizenlyApp();
    const f = await fixture(app);
    const job = await startJob(f);
    release.onStepDone = (s) => {
      if (s === step) throw new Error(`killed after ${s}`);
    };
    await expect(release.advance(job._id)).rejects.toThrow(/killed after/);
    const mid = (await release.get(job._id))!;
    expect(mid.steps_done).toContain(step);
    release.onStepDone = undefined;
    // the tick resumes it (lease released by the interrupted run)
    await release.tick();
    const done = (await release.get(job._id))!;
    expect(done.state).toBe('quarantined');
    expect(new Set(done.steps_done)).toEqual(new Set(['validated', 'release_pending', 'calls_clear', 'cleaned', 'history_closed', 'billing_reconciled', 'quarantined']));
    const d = await did(f);
    expect(d).toMatchObject({ allocation_status: 'quarantined', route_endpoint_id: null, version: 3 });
    expect(await env.db.col('did_allocations').countDocuments({ _id: f.didNumber } as never)).toBe(0);
    expect(await env.db.col('did_routes').countDocuments({ _id: f.didNumber } as never)).toBe(0);
    expect(await env.db.col('did_routing').countDocuments({ _id: f.didNumber } as never)).toBe(0);
    expect(await env.db.col('did_quarantine_records').countDocuments({ did: f.didNumber } as never)).toBe(1);
    expect(await env.db.col('did_assignment_history').countDocuments({ did: f.didNumber, ended_at: { $ne: null } } as never)).toBe(1);
    for (const t of ['did.release.requested', 'did.release.completed', 'did.quarantined', 'billing.reconciled']) expect([t, await events(f, t)]).toEqual([t, 1]);
    const op = (await ops.get(app._id, done.operation_id!))!;
    expect(op.state).toBe('succeeded');
    expect(op.steps.every((s) => s.state === 'done')).toBe(true);
  });

  it('two workers advancing the same job at once do the work once', async () => {
    const f = await fixture(await bizenlyApp());
    const job = await startJob(f);
    await Promise.all([release.advance(job._id), release.advance(job._id), release.tick()]);
    await release.advance(job._id);
    expect((await release.get(job._id))!.state).toBe('quarantined');
    for (const t of ['did.release.requested', 'did.release.completed', 'did.quarantined', 'billing.reconciled']) expect(await events(f, t)).toBe(1);
  });
});

describe('request through the application scope', () => {
  const scopeOf = (app: ApplicationDoc, tenantIds: string[] | null = null): BzScope => ({ appId: app._id, actor: { type: 'application', id: app._id }, meta: { ip: '192.0.2.1', requestId: 'r1' }, tenantIds, tokenId: 't1' });

  it('answers with an operation, hides other applications numbers, checks the version and the binding', async () => {
    const app = await bizenlyApp();
    const f = await fixture(app);
    const stranger = await bizenlyApp();

    await expect(release.request(scopeOf(stranger), f.didId, {})).rejects.toMatchObject({ status: 404 });
    await expect(release.request(scopeOf(app), f.didId, { expectedVersion: 9 })).rejects.toMatchObject({ status: 409, code: 'version_conflict' });
    await expect(release.request(scopeOf(app, [randomUUID()]), f.didId, {})).rejects.toMatchObject({ status: 403, code: 'binding_mismatch' });
    expect((await did(f)).allocation_status).toBe('assigned');

    const accepted = await release.request(scopeOf(app), f.didId, { expectedVersion: 1 });
    expect(accepted.operation).toMatchObject({ kind: 'did_release', state: 'succeeded', resource: { type: 'did', id: f.didId } });
    expect((await did(f)).allocation_status).toBe('quarantined');
    // asking again for a number that is no longer assigned
    await expect(release.request(scopeOf(app), f.didId, {})).rejects.toMatchObject({ status: 404 });
  });

  it('uses the application release policy (entitlements) when the request names none', async () => {
    const app = await bizenlyApp();
    await ent.put(app._id, { releaseActiveCalls: 'terminate' }, owner, {});
    const f = await fixture(app);
    const c = await liveCall(f);
    const accepted = await release.request(scopeOf(app), f.didId, {});
    expect(accepted.operation.state).toBe('succeeded');
    expect(hung).toEqual([c]);
  });
});

describe('the next holder', () => {
  it('sees nothing of the previous holder: no routing, no calls, no history, no caller ID presentation', async () => {
    const a = await bizenlyApp();
    const b = await bizenlyApp();
    const f = await fixture(a);
    const call = await liveCall(f);
    await endCall(call);
    await release.advance((await startJob(f))._id);
    // quarantine passes, the number is assigned to application B by the owner
    env.clock.offsetMs += 48 * 3600_000;
    await release.tick();
    expect((await did(f)).allocation_status).toBe('available');
    await env.db.col('did_allocations').insertOne({ _id: f.didNumber, app_id: b._id, tenant_id: randomUUID(), allocated_at: now(), allocated_by: 'o' } as never);

    expect(await env.db.col('did_routes').findOne({ _id: f.didNumber } as never)).toBeNull();
    expect(await env.db.col('did_routing').findOne({ _id: f.didNumber } as never)).toBeNull();
    expect(await env.db.col('call_sessions').countDocuments({ app_id: b._id } as never)).toBe(0);
    expect(await env.db.col('did_assignment_history').countDocuments({ app_id: b._id } as never)).toBe(0);
    expect(await env.db.col('sip_endpoints').countDocuments({ outbound_did: f.didNumber } as never)).toBe(0);
    // the previous holder keeps its own records (CDR, history) for itself
    expect(await env.db.col('call_sessions').countDocuments({ app_id: a._id, did: f.didNumber } as never)).toBe(1);
    expect(await env.db.col('did_assignment_history').countDocuments({ app_id: a._id, did: f.didNumber } as never)).toBe(1);
    // B's own application scope cannot reach A's job through the number
    await expect(access.didInScope({ appId: b._id, actor: { type: 'application', id: b._id }, meta: {}, tenantIds: null, tokenId: null }, f.didId)).resolves.toMatchObject({ allocation: { app_id: b._id } });
  });
});

describe('stale jobs of a previous holder', () => {
  it('a failed job of a previous holder neither blocks nor is revived for the new holder; a revived own job is validated again', async () => {
    const f = await fixture(await bizenlyApp());
    const call = await liveCall(f);
    const j = await startJob(f, 'wait');
    expect((await release.advance(j._id)).state).toBe('waiting_calls');
    env.clock.offsetMs += 5 * 3600_000;
    expect((await release.advance(j._id)).state).toBe('failed');
    // the number changes hands behind the failed job (owner action), and a new application holds it
    const B = await bizenlyApp();
    const tenantB = randomUUID();
    await env.db.col('did_allocations').updateOne({ _id: f.didNumber } as never, { $set: { app_id: B._id, tenant_id: tenantB } });
    await env.db.col('did_numbers').updateOne({ _id: f.didNumber } as never, { $set: { allocation_status: 'assigned' } });
    await endCall(call);
    const jb = await release.start({ appId: B._id, number: f.didNumber, reason: 'released', activeCalls: 'wait', actor: owner, meta: {} });
    expect(jb._id).not.toBe(j._id);
    expect(jb).toMatchObject({ app_id: B._id, tenant_id: tenantB });
    expect(await env.db.col('did_release_jobs').findOne({ _id: j._id } as never)).toMatchObject({ state: 'cancelled' });
  });

  it('a job whose allocation changed hands before cleanup fails instead of wiping the new holder', async () => {
    const f = await fixture(await bizenlyApp());
    const call = await liveCall(f);
    const j = await startJob(f, 'wait');
    expect((await release.advance(j._id)).state).toBe('waiting_calls');
    const B = await bizenlyApp();
    await env.db.col('did_allocations').updateOne({ _id: f.didNumber } as never, { $set: { app_id: B._id } });
    await env.db.col('did_numbers').updateOne({ _id: f.didNumber } as never, { $set: { allocation_status: 'assigned' } });
    await endCall(call);
    const after = await release.advance(j._id);
    expect(after.state).toBe('failed');
    expect(await env.db.col('did_routes').findOne({ _id: f.didNumber } as never)).not.toBeNull();
    expect(await env.db.col('did_allocations').findOne({ _id: f.didNumber } as never)).toMatchObject({ app_id: B._id });
    expect((await did(f)).allocation_status).toBe('assigned');
  });
});
