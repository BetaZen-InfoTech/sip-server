import { randomUUID } from 'node:crypto';
import { ApiError } from '../../src/http/http-support';
import { OWNER_ACTOR } from '../support/app-harness';
import { makeDidEnv, SELF, type DidEnv } from './did-support';

let e: DidEnv;
beforeEach(async () => {
  e = await makeDidEnv();
});
afterEach(async () => e.close());

const bz = () => e.h.ctx.bz;
const code = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (err: unknown) => (err instanceof ApiError ? `${err.status}:${err.code}` : `x:${String(err)}`),
  );
const col = <T extends object = Record<string, any>>(n: string) => e.h.db.col<T & { _id: string }>(n as never) as any;
const types = async (appId: string) => (await col('event_outbox').find({ app_id: appId }).toArray()).map((r: any) => r.type as string);

describe('DID reserve / assign (D5)', () => {
  it('reserve then assign keeps did_numbers, did_allocations, history, change feed and events in step', async () => {
    const A = await e.app('A', ['w1'], SELF);
    const w1 = await e.workstation(A, 'w1');
    const id = await e.did('+911140000101');

    const r = await bz().didLifecycle.reserve(e.scope(A), { didId: id, workstationId: 'w1' });
    expect(r).toMatchObject({ didId: id, number: '+911140000101', state: 'active', workstationId: 'w1' });
    expect(await col('did_numbers').findOne({ _id: '+911140000101' })).toMatchObject({ allocation_status: 'reserved', reservation_id: r.id });
    expect(await col('did_allocations').findOne({ _id: '+911140000101' })).toBeNull();

    const res = await bz().didLifecycle.assign(e.scope(A), { didId: id, reservationId: r.id, workstationId: 'w1', note: 'front desk' });
    expect(res.did).toMatchObject({ id, number: '+911140000101', allocationStatus: 'assigned', assignment: { workstationId: 'w1', agencyId: 'ag-1', tenantId: w1.tenantId }, reservation: null });
    expect(JSON.stringify(res.did)).not.toContain(e.jio);
    expect(res.did.trunkRef).toMatch(/^[0-9a-f]{16}$/);
    expect(await col('did_numbers').findOne({ _id: '+911140000101' })).toMatchObject({ allocation_status: 'assigned', reservation_id: null });
    expect(await col('did_allocations').findOne({ _id: '+911140000101' })).toMatchObject({ app_id: A._id, tenant_id: w1.tenantId, note: 'front desk' });
    expect(await col('did_reservations').findOne({ _id: r.id })).toMatchObject({ state: 'consumed' });
    const hist = await col('did_assignment_history').find({ did: '+911140000101' }).toArray();
    expect(hist).toHaveLength(1);
    expect(hist[0]).toMatchObject({ app_id: A._id, workstation_id: 'w1', agency_id: 'ag-1', ended_at: null, source: 'lifecycle' });
    const changes = await col('integration_changes').find({ app_id: A._id, resource_type: 'did' }).sort({ seq: 1 }).toArray();
    expect(changes.map((c: any) => c.data.allocationStatus)).toEqual(['reserved', 'assigned']);
    expect(await types(A._id)).toEqual(expect.arrayContaining(['did.reserved', 'did.assigned']));
    // a repeat of the same assignment is idempotent (one allocation, one history row)
    const again = await bz().didLifecycle.assign(e.scope(A), { didId: id, workstationId: 'w1' });
    expect(again.did.version).toBe(res.did.version);
    expect(await col('did_assignment_history').countDocuments({ did: '+911140000101' })).toBe(1);
  });

  it('20 concurrent assigns of one DID by 20 workstations: exactly one winner, one holder, one open history row', async () => {
    const apps = [] as Awaited<ReturnType<typeof e.app>>[];
    const jobs: Promise<string>[] = [];
    const id = await e.did('+911140000102');
    for (let a = 0; a < 4; a++) {
      const ws = [0, 1, 2, 3, 4].map((i) => `c${a}w${i}`);
      const app = await e.app(`Race${a}`, ws, SELF);
      apps.push(app);
      for (const w of ws) await e.workstation(app, w);
    }
    for (const app of apps) {
      for (let i = 0; i < 5; i++) {
        jobs.push(code(bz().didLifecycle.assign(e.scope(app), { didId: id, workstationId: (app.mapping as any).agencies[0].workstationIds[i] })));
      }
    }
    const out = await Promise.all(jobs);
    expect(out.filter((x) => x === 'ok')).toHaveLength(1);
    expect(out.filter((x) => x === '409:did_not_available')).toHaveLength(19);
    expect(await col('did_allocations').countDocuments({ _id: '+911140000102' })).toBe(1);
    expect(await col('did_assignment_history').countDocuments({ did: '+911140000102', ended_at: null })).toBe(1);
    expect(await col('did_numbers').findOne({ _id: '+911140000102' })).toMatchObject({ allocation_status: 'assigned' });
  }, 180_000);

  it('a reservation expires: the DID is available again (lazy and by the sweeper), and is announced', async () => {
    const A = await e.app('A', ['w1'], SELF);
    await e.workstation(A, 'w1');
    const B = await e.app('B', ['w1'], { ...SELF });
    const id = await e.did('+911140000103');
    const r = await bz().didLifecycle.reserve(e.scope(A), { didId: id });
    await col('did_reservations').updateOne({ _id: r.id }, { $set: { expires_at: new Date(Date.now() - 1000) } });
    expect(await bz().didLifecycle.expireReservations()).toBe(1);
    expect(await bz().didLifecycle.expireReservations()).toBe(0); // idempotent
    expect(await col('did_reservations').findOne({ _id: r.id })).toMatchObject({ state: 'expired' });
    expect(await col('did_numbers').findOne({ _id: '+911140000103' })).toMatchObject({ allocation_status: 'available', reservation_id: null });
    expect(await types(B._id)).toContain('did.available');
    // an assign with the expired reservation id is refused with reservation_expired
    expect(await code(bz().didLifecycle.assign(e.scope(A), { didId: id, reservationId: r.id, workstationId: 'w1' }))).toBe('409:reservation_expired');
    // lazy path: reserve, age it, then another application can take the DID without a sweeper run
    await e.workstation(B, 'w1').catch(() => undefined);
    const r2 = await bz().didLifecycle.reserve(e.scope(A), { didId: id });
    await col('did_reservations').updateOne({ _id: r2.id }, { $set: { expires_at: new Date(Date.now() - 1000) } });
    expect(await code(bz().didLifecycle.reserve(e.scope(B), { didId: id }))).toBe('ok');
  });

  it('a reservation of application A cannot be consumed or taken by application B', async () => {
    const A = await e.app('A', ['w1'], SELF);
    const B = await e.app('B', ['w1'], SELF);
    await e.workstation(A, 'w1');
    await e.workstation(B, 'w1');
    const id = await e.did('+911140000104');
    const r = await bz().didLifecycle.reserve(e.scope(A), { didId: id });
    expect(await code(bz().didLifecycle.assign(e.scope(B), { didId: id, workstationId: 'w1' }))).toBe('409:did_not_available');
    expect(await code(bz().didLifecycle.assign(e.scope(B), { didId: id, reservationId: r.id, workstationId: 'w1' }))).toBe('409:did_not_available');
    expect(await code(bz().didLifecycle.reserve(e.scope(B), { didId: id }))).toBe('409:did_not_available');
    expect(await code(bz().didLifecycle.cancelReservation(e.scope(B), r.id))).toBe('404:not_found');
    expect(await col('did_allocations').findOne({ _id: '+911140000104' })).toBeNull();
    // the owner of the reservation can cancel it: the DID is available again
    const c = await bz().didLifecycle.cancelReservation(e.scope(A), r.id);
    expect(c.state).toBe('cancelled');
    expect(await col('did_numbers').findOne({ _id: '+911140000104' })).toMatchObject({ allocation_status: 'available' });
    expect(await code(bz().didLifecycle.cancelReservation(e.scope(A), r.id))).toBe('ok'); // repeat is a no-op
  });

  it('entitlement max_dids caps reservations and assignments; self-service off is refused', async () => {
    const A = await e.app('A', ['w1'], { ...SELF, maxDids: 1 });
    await e.workstation(A, 'w1');
    const off = await e.app('Off', ['w1'], { didSelfService: false, didPool: 'all_available', maxDids: 5 });
    await e.workstation(off, 'w1');
    const a = await e.did('+911140000105');
    const b = await e.did('+911140000106');
    expect(await code(bz().didLifecycle.assign(e.scope(off), { didId: a, workstationId: 'w1' }))).toBe('403:self_service_disabled');
    expect(await code(bz().didLifecycle.reserve(e.scope(off), { didId: a }))).toBe('403:self_service_disabled');
    await bz().didLifecycle.assign(e.scope(A), { didId: a, workstationId: 'w1' });
    expect(await code(bz().didLifecycle.assign(e.scope(A), { didId: b, workstationId: 'w1' }))).toBe('403:entitlement_exceeded');
    expect(await code(bz().didLifecycle.reserve(e.scope(A), { didId: b }))).toBe('403:entitlement_exceeded');
    expect(await col('did_numbers').findOne({ _id: '+911140000106' })).toMatchObject({ allocation_status: 'available' });
  });

  it('refuses numbers whose provider status is not active, disabled numbers, maintenance and numbers outside the offered pool', async () => {
    const A = await e.app('A', ['w1'], SELF);
    await e.workstation(A, 'w1');
    const O = await e.app('Offered', ['w1'], { didSelfService: true, didPool: 'offered_only', maxDids: 5 });
    await e.workstation(O, 'w1');
    const susp = await e.did('+911140000107');
    const off = await e.did('+911140000108', { enabled: false });
    const maint = await e.did('+911140000109');
    const pool = await e.did('+911140000110');
    await bz().didInventory.ownerUpdate('+911140000107', { providerStatus: 'suspended' }, OWNER_ACTOR, {});
    await bz().didInventory.ownerSetMaintenance('+911140000109', true, 'planned', OWNER_ACTOR, {});
    expect(await code(bz().didLifecycle.assign(e.scope(A), { didId: susp, workstationId: 'w1' }))).toBe('409:did_not_eligible');
    expect(await code(bz().didLifecycle.assign(e.scope(A), { didId: off, workstationId: 'w1' }))).toBe('409:did_not_eligible');
    expect(await code(bz().didLifecycle.assign(e.scope(A), { didId: maint, workstationId: 'w1' }))).toBe('409:did_not_eligible');
    // offered_only: not offered to O -> not eligible; offered by the owner -> assignable
    expect(await code(bz().didLifecycle.assign(e.scope(O), { didId: pool, workstationId: 'w1' }))).toBe('409:did_not_eligible');
    await bz().didInventory.ownerUpdate('+911140000110', { offeredAppIds: [O._id] }, OWNER_ACTOR, {});
    expect(await code(bz().didLifecycle.assign(e.scope(O), { didId: pool, workstationId: 'w1' }))).toBe('ok');
  });

  it('allowed operators and regions limit what an application can take', async () => {
    const A = await e.app('A', ['w1'], { ...SELF, allowedOperators: ['airtel'], allowedRegions: ['Delhi'] });
    await e.workstation(A, 'w1');
    const jio = await e.did('+911140000111');
    const airtelDelhi = await e.did('+911140000112', { trunkId: e.airtel });
    const airtelMumbai = await e.did('+911140000113', { trunkId: e.airtel });
    await bz().didInventory.ownerUpdate('+911140000112', { region: 'Delhi' }, OWNER_ACTOR, {});
    await bz().didInventory.ownerUpdate('+911140000113', { region: 'Mumbai' }, OWNER_ACTOR, {});
    await bz().didInventory.ownerUpdate('+911140000111', { region: 'Delhi' }, OWNER_ACTOR, {});
    expect(await code(bz().didLifecycle.assign(e.scope(A), { didId: jio, workstationId: 'w1' }))).toBe('409:did_not_eligible');
    expect(await code(bz().didLifecycle.assign(e.scope(A), { didId: airtelMumbai, workstationId: 'w1' }))).toBe('409:did_not_eligible');
    expect(await code(bz().didLifecycle.assign(e.scope(A), { didId: airtelDelhi, workstationId: 'w1' }))).toBe('ok');
  });

  it('cross-workstation and cross-application denial', async () => {
    const A = await e.app('A', ['w1', 'w2'], SELF);
    const w1 = await e.workstation(A, 'w1');
    const w2 = await e.workstation(A, 'w2');
    const B = await e.app('B', ['wb'], SELF);
    await e.workstation(B, 'wb');
    const id = await e.did('+911140000114');
    await bz().didLifecycle.assign(e.scope(A), { didId: id, workstationId: 'w1' });
    // a token bound to w2 cannot read, transfer or take the DID of w1
    const bound2 = e.scope(A, { tenantIds: [w2.tenantId] });
    expect(await code(bz().didInventory.get(bound2, id))).toBe('403:binding_mismatch');
    expect(await code(bz().didLifecycle.transfer(bound2, id, { toWorkstationId: 'w2', activeCalls: 'refuse' }))).toBe('403:binding_mismatch');
    expect(await code(bz().didLifecycle.assign(bound2, { didId: id, workstationId: 'w2' }))).toBe('403:binding_mismatch');
    // another application: the number does not exist; assigning a workstation of another application is a 404
    expect(await code(bz().didInventory.get(e.scope(B), id))).toBe('404:not_found');
    expect(await code(bz().didLifecycle.assign(e.scope(B), { didId: id, workstationId: 'wb' }))).toBe('409:did_not_available');
    const free = await e.did('+911140000115');
    expect(await code(bz().didLifecycle.assign(e.scope(B), { didId: free, workstationId: 'w1' }))).toBe('404:not_found');
    void w1;
  });

  it('bulk assign reports each item on its own and creates an operation', async () => {
    const A = await e.app('A', ['w1'], { ...SELF, maxDids: 2 });
    await e.workstation(A, 'w1');
    const x = await e.did('+911140000116');
    const y = await e.did('+911140000117');
    const z = await e.did('+911140000118');
    const res = await bz().didLifecycle.bulkAssign(e.scope(A), { workstationId: 'w1', items: [{ didId: x }, { number: '+911140009999' }, { didId: y }, { didId: z }] });
    expect(res.succeeded).toBe(2);
    expect(res.failed).toBe(2);
    expect(res.results.map((r) => [r.index, r.ok, r.error?.code ?? null])).toEqual([
      [0, true, null],
      [1, false, 'not_found'],
      [2, true, null],
      [3, false, 'entitlement_exceeded'],
    ]);
    const op = await bz().operations.get(A._id, res.operationId);
    expect(op).toMatchObject({ kind: 'did_bulk_assign', state: 'succeeded' });
  });
});

describe('DID transfer (D5)', () => {
  it('moves a DID between two workstations: one holder, history closed/opened, routing cleaned, defaults cleared, events', async () => {
    const A = await e.app('A', ['w1', 'w2'], SELF);
    const w1 = await e.workstation(A, 'w1');
    const w2 = await e.workstation(A, 'w2');
    const id = await e.did('+911140000120');
    await bz().didLifecycle.assign(e.scope(A), { didId: id, workstationId: 'w1', setDefaultIncoming: true, setDefaultOutgoing: true });
    expect(await col('external_workstations').findOne({ _id: w1.doc._id })).toMatchObject({ default_incoming_did_id: id, default_outgoing_did_id: id, version: 2 });
    await col('did_routes').insertOne({ _id: '+911140000120', target: { kind: 'ivr', flow_id: randomUUID() }, app_id: A._id, updated_at: new Date(), updated_by: 'x' });
    await col('did_routing').insertOne({ _id: '+911140000120', schedule: null, fallback: null, updated_at: new Date(), updated_by: 'x' });
    const v1 = (await col('did_numbers').findOne({ _id: '+911140000120' })).version;

    const out = await bz().didLifecycle.transfer(e.scope(A), id, { toWorkstationId: 'w2', activeCalls: 'refuse', expectedVersion: v1 });
    expect(out.did.assignment).toMatchObject({ workstationId: 'w2', tenantId: w2.tenantId });
    expect(out.did.version).toBe(v1 + 1);
    expect(await col('did_allocations').find({ _id: '+911140000120' }).toArray()).toEqual([expect.objectContaining({ tenant_id: w2.tenantId, app_id: A._id })]);
    expect(await col('did_routes').findOne({ _id: '+911140000120' })).toBeNull();
    expect(await col('did_routing').findOne({ _id: '+911140000120' })).toBeNull();
    expect(await col('external_workstations').findOne({ _id: w1.doc._id })).toMatchObject({ default_incoming_did_id: null, default_outgoing_did_id: null });
    const hist = await col('did_assignment_history').find({ did: '+911140000120' }).sort({ started_at: 1 }).toArray();
    expect(hist).toHaveLength(2);
    expect(hist[0]).toMatchObject({ workstation_id: 'w1', end_reason: 'transferred' });
    expect(hist[0].ended_at).toBeInstanceOf(Date);
    expect(hist[1]).toMatchObject({ workstation_id: 'w2', ended_at: null });
    expect(await types(A._id)).toEqual(expect.arrayContaining(['did.release.completed', 'did.assigned']));
    // stale expectedVersion
    expect(await code(bz().didLifecycle.transfer(e.scope(A), id, { toWorkstationId: 'w1', activeCalls: 'refuse', expectedVersion: v1 }))).toBe('409:version_conflict');
    // transfer to the same workstation is a no-op
    const same = await bz().didLifecycle.transfer(e.scope(A), id, { toWorkstationId: 'w2', activeCalls: 'refuse' });
    expect(same.did.version).toBe(out.did.version);
  });

  it('refuses while calls are live (did_busy), succeeds once they ended; a suspended target is refused; an unassigned DID is not transferable', async () => {
    const A = await e.app('A', ['w1', 'w2', 'w3'], SELF);
    await e.workstation(A, 'w1');
    await e.workstation(A, 'w2');
    const w3 = await e.workstation(A, 'w3');
    const id = await e.did('+911140000121');
    const free = await e.did('+911140000122');
    await bz().didLifecycle.assign(e.scope(A), { didId: id, workstationId: 'w1' });
    const sid = randomUUID();
    await col('call_sessions').insertOne({ _id: sid, state: 'active', direction: 'inbound', a_channel_id: `ch-${sid}`, legs: [], created_at: new Date(), version: 1, app_id: A._id, did: '+911140000121', talk_seconds: null } as any);
    expect(await code(bz().didLifecycle.transfer(e.scope(A), id, { toWorkstationId: 'w2', activeCalls: 'refuse' }))).toBe('409:did_busy');
    expect(await col('did_allocations').findOne({ _id: '+911140000121' })).toMatchObject({ tenant_id: expect.any(String) });
    await col('call_sessions').updateOne({ _id: sid }, { $set: { state: 'completed' } });
    await col('external_workstations').updateOne({ _id: w3.doc._id }, { $set: { status: 'suspended' } });
    expect(await code(bz().didLifecycle.transfer(e.scope(A), id, { toWorkstationId: 'w3', activeCalls: 'refuse' }))).toBe('409:workstation_not_active');
    expect(await code(bz().didLifecycle.transfer(e.scope(A), id, { toWorkstationId: 'w2', activeCalls: 'refuse' }))).toBe('ok');
    expect(await code(bz().didLifecycle.transfer(e.scope(A), free, { toWorkstationId: 'w2', activeCalls: 'refuse' }))).toBe('404:not_found');
  });
});

describe('workstation defaults', () => {
  it('setDefaults needs a DID assigned to that workstation (outgoing also caller-ID capable); clearDefaultsFor removes it', async () => {
    const A = await e.app('A', ['w1', 'w2'], SELF);
    const w1 = await e.workstation(A, 'w1');
    await e.workstation(A, 'w2');
    const mine = await e.did('+911140000123');
    const other = await e.did('+911140000124');
    const noCid = await e.did('+911140000125');
    await bz().didLifecycle.assign(e.scope(A), { didId: mine, workstationId: 'w1' });
    await bz().didLifecycle.assign(e.scope(A), { didId: other, workstationId: 'w2' });
    await bz().didLifecycle.assign(e.scope(A), { didId: noCid, workstationId: 'w1' });
    await bz().didInventory.ownerUpdate('+911140000125', { capabilities: { inbound: true, outbound: true, callerId: false } }, OWNER_ACTOR, {});
    const tx = <T>(fn: (t: any) => Promise<T>) => e.h.ctx.store.transaction(fn);
    expect(await tx((t) => bz().didLifecycle.setDefaults(t, w1.doc, { incomingDidId: mine, outgoingDidId: mine }))).toEqual({ default_incoming_did_id: mine, default_outgoing_did_id: mine });
    await expect(tx((t) => bz().didLifecycle.setDefaults(t, w1.doc, { incomingDidId: other }))).rejects.toMatchObject({ code: 'did_not_assigned' });
    await expect(tx((t) => bz().didLifecycle.setDefaults(t, w1.doc, { outgoingDidId: noCid }))).rejects.toMatchObject({ code: 'did_not_eligible' });
    expect(await tx((t) => bz().didLifecycle.setDefaults(t, w1.doc, { incomingDidId: null }))).toEqual({ default_incoming_did_id: null, default_outgoing_did_id: mine });
    await tx((t) => bz().didLifecycle.clearDefaultsFor(t, A._id, mine));
    expect(await col('external_workstations').findOne({ _id: w1.doc._id })).toMatchObject({ default_incoming_did_id: null, default_outgoing_did_id: null });
  });
});

describe('owner paths: TenancyService.allocateDid / releaseDid', () => {
  it('still work with the same contract and now write status, history, change feed, events and routing cleanup', async () => {
    const A = await e.app('A', ['w1'], SELF);
    const B = await e.app('B', ['w1'], SELF);
    const w1 = await e.workstation(A, 'w1');
    const id = await e.did('+911140000130');
    const row = await e.h.ctx.tenancy.allocateDid(A, { number: '+911140000130', tenantId: w1.tenantId }, OWNER_ACTOR);
    expect(row).toMatchObject({ number: '+911140000130' });
    expect(await col('did_numbers').findOne({ _id: '+911140000130' })).toMatchObject({ allocation_status: 'assigned' });
    expect(await col('did_assignment_history').findOne({ did: '+911140000130', ended_at: null })).toMatchObject({ app_id: A._id, workstation_id: 'w1' });
    expect(await types(A._id)).toContain('did.assigned');
    await expect(e.h.ctx.tenancy.allocateDid(B, { number: '+911140000130' }, OWNER_ACTOR)).rejects.toMatchObject({ status: 409, code: 'in_use' });
    await expect(e.h.ctx.tenancy.allocateDid(A, { number: '+919999999999' }, OWNER_ACTOR)).rejects.toMatchObject({ status: 422 });
    await expect(e.h.ctx.tenancy.releaseDid(B, '+911140000130', OWNER_ACTOR)).rejects.toMatchObject({ status: 404 });

    await col('did_routing').insertOne({ _id: '+911140000130', schedule: null, fallback: null, updated_at: new Date(), updated_by: 'x' });
    await e.h.ctx.tenancy.releaseDid(A, '+911140000130', OWNER_ACTOR);
    expect(await col('did_allocations').findOne({ _id: '+911140000130' })).toBeNull();
    expect(await col('did_routing').findOne({ _id: '+911140000130' })).toBeNull();
    expect(await col('did_numbers').findOne({ _id: '+911140000130' })).toMatchObject({ allocation_status: 'available' });
    expect(await col('did_assignment_history').findOne({ did: '+911140000130' })).toMatchObject({ end_reason: 'owner_released' });
    expect(await col('did_release_jobs').findOne({ did: '+911140000130' })).toMatchObject({ state: 'completed', reason: 'owner_released' });
    expect(await types(A._id)).toContain('did.release.completed');
    expect(await col('integration_changes').findOne({ app_id: A._id, resource_id: id, op: 'delete' })).toBeTruthy();
    // released: the next application can take it right away
    await e.h.ctx.tenancy.allocateDid(B, { number: '+911140000130' }, OWNER_ACTOR);
    expect(await col('did_allocations').findOne({ _id: '+911140000130' })).toMatchObject({ app_id: B._id });
    const audits = await col('audit_logs').find({ target_id: '+911140000130' }).toArray();
    expect(audits.map((a: any) => a.action)).toEqual(expect.arrayContaining(['did.allocated', 'did.released']));
  });

  it('an owner allocation overrides a pending reservation; quarantined/retired numbers are refused', async () => {
    const A = await e.app('A', ['w1'], SELF);
    const B = await e.app('B', ['w1'], SELF);
    const id = await e.did('+911140000131');
    const r = await bz().didLifecycle.reserve(e.scope(A), { didId: id });
    await e.h.ctx.tenancy.allocateDid(B, { number: '+911140000131' }, OWNER_ACTOR);
    expect(await col('did_reservations').findOne({ _id: r.id })).toMatchObject({ state: 'cancelled' });
    const q = await e.did('+911140000132');
    await col('did_numbers').updateOne({ _id: '+911140000132' }, { $set: { allocation_status: 'quarantined' } });
    await expect(e.h.ctx.tenancy.allocateDid(A, { number: '+911140000132' }, OWNER_ACTOR)).rejects.toMatchObject({ status: 409, code: 'in_use' });
    void q;
  });
});
