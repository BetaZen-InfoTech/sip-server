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
const col = (n: string) => e.h.db.col<any>(n as never) as any;
const q = (o: Record<string, unknown> = {}) => ({ limit: 50, sort: 'number' as const, ...o });

describe('DID inventory views (D4)', () => {
  it('new DIDs carry the lifecycle defaults; app views never expose trunk identity', async () => {
    const A = await e.app('A', ['w1'], SELF);
    await e.workstation(A, 'w1');
    const id = await e.did('+911140000201');
    const row = await col('did_numbers').findOne({ _id: '+911140000201' });
    expect(row).toMatchObject({ did_id: id, provider_status: 'active', allocation_status: 'available', operational_status: 'unknown', sharing: 'dedicated', version: 1, capabilities: { inbound: true, outbound: true, caller_id: true } });
    const v = await bz().didInventory.get(e.scope(A), id);
    expect(v).toMatchObject({ id, number: '+911140000201', operator: 'jio', providerStatus: 'active', allocationStatus: 'available', health: { state: 'ok', failureClass: null }, assignment: null, reservation: null, activeCalls: 0 });
    const json = JSON.stringify(v);
    for (const secret of [e.jio, '203.0.113', 'jio-main']) expect(json).not.toContain(secret);
    expect(Object.keys(v)).not.toContain('trunkId');
    // same trunk -> same trunkRef, other trunk -> different
    const id2 = await e.did('+911140000202');
    const id3 = await e.did('+911140000203', { trunkId: e.airtel });
    const v2 = await bz().didInventory.get(e.scope(A), id2);
    const v3 = await bz().didInventory.get(e.scope(A), id3);
    expect(v2.trunkRef).toBe(v.trunkRef);
    expect(v3.trunkRef).not.toBe(v.trunkRef);
    expect(v3.operator).toBe('airtel');
  });

  it('available list obeys the D4 visibility rule (self-service, pool, operators, regions) and hides shared/maintenance numbers', async () => {
    const all = await e.app('All', ['w1'], SELF);
    const offered = await e.app('Offered', ['w1'], { didSelfService: true, didPool: 'offered_only', maxDids: 5 });
    const off = await e.app('Off', ['w1'], { didSelfService: false, didPool: 'all_available', maxDids: 5 });
    const limited = await e.app('Limited', ['w1'], { ...SELF, allowedOperators: ['airtel'], allowedRegions: ['Delhi'] });
    for (const a of [all, offered, off, limited]) await e.workstation(a, 'w1');
    await e.did('+911140000211');
    await e.did('+911140000212', { trunkId: e.airtel });
    await e.did('+911140000213', { trunkId: e.airtel });
    await e.did('+911140000214');
    const own = bz().didInventory;
    await own.ownerUpdate('+911140000212', { region: 'Delhi' }, OWNER_ACTOR, {});
    await own.ownerUpdate('+911140000213', { region: 'Mumbai' }, OWNER_ACTOR, {});
    await own.ownerUpdate('+911140000211', { offeredAppIds: [offered._id] }, OWNER_ACTOR, {});
    await own.ownerSetMaintenance('+911140000214', true, null, OWNER_ACTOR, {});

    const nums = async (a: typeof all, o = {}) => (await own.listAvailable(e.scope(a), q(o) as never)).items.map((x) => x.number);
    // the harness DID +911140000001 (routed to an owner endpoint) is an inventory number too
    const base = ['+911140000001', '+911140000211', '+911140000212', '+911140000213'];
    expect(await nums(all)).toEqual(base);
    expect(await nums(offered)).toEqual(['+911140000211']);
    expect(await code(own.listAvailable(e.scope(off), q() as never))).toBe('403:self_service_disabled');
    expect(await nums(limited)).toEqual(['+911140000212']);
    expect(await nums(all, { operator: 'airtel' })).toEqual(['+911140000212', '+911140000213']);
    expect(await nums(all, { region: 'Delhi' })).toEqual(['+911140000212']);
    // a token bound to a workstation does not browse the pool
    const w = await e.h.db.col<any>('tenants').findOne({ app_id: all._id });
    expect((await own.listAvailable(e.scope(all, { tenantIds: [w._id] }), q() as never)).items).toEqual([]);
    // a reserved number is not available to others but stays visible (as reserved) to its reserver
    const r = await bz().didLifecycle.reserve(e.scope(all), { number: '+911140000211' });
    expect(await nums(all)).toContain('+911140000211');
    const offeredNums = await nums(offered);
    expect(offeredNums).not.toContain('+911140000211');
    await bz().didLifecycle.cancelReservation(e.scope(all), r.id);
    expect(await nums(offered)).toEqual(['+911140000211']);
  });

  it('lists the assigned DIDs with filters, search, sort and cursor pagination; per workstation; invalid list; get; other application is 404', async () => {
    const A = await e.app('A', ['w1', 'w2'], { ...SELF, maxDids: 20 });
    const B = await e.app('B', ['wb'], SELF);
    await e.workstation(A, 'w1');
    await e.workstation(A, 'w2');
    await e.workstation(B, 'wb');
    const nums = ['+911140000221', '+911140000222', '+911140000223', '+911140000224', '+911140000225'];
    const ids: string[] = [];
    for (const [i, n] of nums.entries()) {
      ids.push(await e.did(n, { trunkId: i % 2 ? e.airtel : e.jio }));
      await bz().didLifecycle.assign(e.scope(A), { didId: ids[i]!, workstationId: i < 3 ? 'w1' : 'w2' });
    }
    const other = await e.did('+911140000226');
    await bz().didLifecycle.assign(e.scope(B), { didId: other, workstationId: 'wb' });

    const di = bz().didInventory;
    const all = await di.list(e.scope(A), q() as never);
    expect(all.items.map((x) => x.number)).toEqual(nums);
    expect(all.nextCursor).toBeNull();
    // pagination by number, ascending and descending
    const p1 = await di.list(e.scope(A), q({ limit: 2 }) as never);
    const p2 = await di.list(e.scope(A), q({ limit: 2, cursor: p1.nextCursor! }) as never);
    const p3 = await di.list(e.scope(A), q({ limit: 2, cursor: p2.nextCursor! }) as never);
    expect([...p1.items, ...p2.items, ...p3.items].map((x) => x.number)).toEqual(nums);
    expect(p3.nextCursor).toBeNull();
    const desc = await di.list(e.scope(A), q({ sort: '-number', limit: 2 }) as never);
    expect(desc.items.map((x) => x.number)).toEqual([nums[4], nums[3]]);
    const upd = await di.list(e.scope(A), q({ sort: '-updated', limit: 2 }) as never);
    const upd2 = await di.list(e.scope(A), q({ sort: '-updated', limit: 2, cursor: upd.nextCursor! }) as never);
    expect(new Set([...upd.items, ...upd2.items].map((x) => x.number)).size).toBe(4);
    // filters
    expect((await di.list(e.scope(A), q({ operator: 'airtel' }) as never)).items.map((x) => x.number)).toEqual(['+911140000222', '+911140000224']);
    expect((await di.list(e.scope(A), q({ search: '223' }) as never)).items.map((x) => x.number)).toEqual(['+911140000223']);
    expect((await di.list(e.scope(A), q({ workstationId: 'w2' }) as never)).items.map((x) => x.number)).toEqual(['+911140000224', '+911140000225']);
    expect((await di.listForWorkstation(e.scope(A), 'w1', q() as never)).items).toHaveLength(3);
    expect((await di.list(e.scope(A), q({ allocationStatus: 'available' }) as never)).items).toEqual([]);
    expect((await di.list(e.scope(B), q() as never)).items.map((x) => x.number)).toEqual(['+911140000226']);
    expect(await code(di.list(e.scope(A), q({ cursor: 'AAAAAAAAAAAA' }) as never))).toBe('400:validation_failed');
    // a token bound to w2 sees only w2's numbers; w1 as a filter is outside its binding
    const t2 = (await col('tenants').findOne({ app_id: A._id, external_ref: 'w2' }))._id;
    expect((await di.list(e.scope(A, { tenantIds: [t2] }), q() as never)).items.map((x) => x.number)).toEqual(['+911140000224', '+911140000225']);
    expect(await code(di.list(e.scope(A, { tenantIds: [t2] }), q({ workstationId: 'w1' }) as never))).toBe('403:binding_mismatch');
    expect(await code(di.listForWorkstation(e.scope(A), 'nope', q() as never))).toBe('404:not_found');
    // invalid list: only degraded/invalid health
    expect((await di.listInvalid(e.scope(A), q() as never)).items).toEqual([]);
    await col('did_numbers').updateOne({ _id: '+911140000222' }, { $set: { health: { state: 'invalid', failure_class: 'operator_suspension', failure_reason: 'suspended', since: new Date() } } });
    await col('did_numbers').updateOne({ _id: '+911140000223' }, { $set: { health: { state: 'degraded', failure_class: 'trunk_failure', failure_reason: null, since: new Date() } } });
    const inv = await di.listInvalid(e.scope(A), q() as never);
    expect(inv.items.map((x) => [x.number, x.health.state])).toEqual([
      ['+911140000222', 'invalid'],
      ['+911140000223', 'degraded'],
    ]);
    expect(inv.items[0]!.health.failureClass).toBe('operator_suspension');
    // get: own DID; the other application's DID does not exist; unknown / malformed ids
    expect((await di.get(e.scope(A), ids[0]!)).assignment).toMatchObject({ workstationId: 'w1', agencyId: 'ag-1' });
    expect(await code(di.get(e.scope(A), other))).toBe('404:not_found');
    expect(await code(di.get(e.scope(A), randomUUID()))).toBe('404:not_found');
    expect(await code(di.get(e.scope(A), 'not-a-uuid'))).toBe('404:not_found');
  });

  it('counts live calls per DID, and reports usage and cost from call sessions and billing rental records', async () => {
    const A = await e.app('A', ['w1'], SELF);
    await e.workstation(A, 'w1');
    const id = await e.did('+911140000231');
    await bz().didLifecycle.assign(e.scope(A), { didId: id, workstationId: 'w1' });
    await bz().didInventory.ownerUpdate('+911140000231', { monthlyCost: { amountMinor: 30000, currency: 'INR' }, maxConcurrent: 3 }, OWNER_ACTOR, {});
    const now = new Date();
    const mk = (state: string, direction: string, talk: number | null, answered: boolean) =>
      col('call_sessions').insertOne({ _id: randomUUID(), state, direction, a_channel_id: randomUUID(), legs: [], created_at: now, version: 1, app_id: A._id, did: '+911140000231', talk_seconds: talk, answered_at: answered ? now : null } as any);
    await mk('active', 'inbound', null, true);
    await mk('completed', 'inbound', 60, true);
    await mk('completed', 'outbound', 30, true);
    await mk('failed', 'outbound', null, false);
    const v = await bz().didInventory.get(e.scope(A), id);
    expect(v.activeCalls).toBe(1);
    expect(v.maxConcurrent).toBe(3);
    expect(v.monthlyCost).toEqual({ amountMinor: 30000, currency: 'INR' });
    const day = now.toISOString().slice(0, 10);
    for (const d of [`${day.slice(0, 7)}-01`, `${day.slice(0, 7)}-02`]) {
      const at = new Date(`${d}T12:00:00Z`);
      await col('usage_records').insertOne({
        _id: `did:+911140000231:${d}`, kind: 'did_rental', source: 'snapshot', occurred_at: at, ended_at: null, period: d.slice(0, 7), app_id: A._id, tenant_id: null, session_id: null, channel_id: null,
        trunk: null, endpoint: null, direction: null, leg_kind: null, number_prefix: '+91114', number_hmac: null, quantity: 1, quantity_unit: 'day', runtime_seconds: null, cdr_billsec: null,
        status: 'final', flags: [], rating: { cost: null, price: null }, rating_rev: 0, rated_at: null, created_at: at, updated_at: at,
      });
    }
    const u = await bz().didInventory.usage(e.scope(A), id, {});
    expect(u).toMatchObject({ didId: id, number: '+911140000231', activeCalls: 1, calls: { inbound: 2, outbound: 2, answered: 3, talkSeconds: 90 }, rentalDays: 2, monthlyCost: { amountMinor: 30000, currency: 'INR' } });
    const [y, m] = day.split('-').map(Number);
    const dim = new Date(Date.UTC(y!, m!, 0)).getUTCDate();
    expect(u.accruedRental).toEqual({ amountMinor: Math.round((2 * 30000) / dim), currency: 'INR' });
    expect(await code(bz().didInventory.usage(e.scope(A), id, { from: '2026-02-30x' }))).toBe('400:validation_failed');
    const B = await e.app('B', ['wb'], SELF);
    expect(await code(bz().didInventory.usage(e.scope(B), id, {}))).toBe('404:not_found');
  });

  it('keeps the assignment history of the application, also after the number was released; never another application period', async () => {
    const A = await e.app('A', ['w1', 'w2'], SELF);
    const B = await e.app('B', ['wb'], SELF);
    await e.workstation(A, 'w1');
    await e.workstation(A, 'w2');
    await e.workstation(B, 'wb');
    const id = await e.did('+911140000241');
    await bz().didLifecycle.assign(e.scope(A), { didId: id, workstationId: 'w1' });
    await bz().didLifecycle.transfer(e.scope(A), id, { toWorkstationId: 'w2', activeCalls: 'refuse' });
    await e.h.ctx.tenancy.releaseDid(A, '+911140000241', OWNER_ACTOR);
    await bz().didLifecycle.assign(e.scope(B), { didId: id, workstationId: 'wb' });
    const hA = await bz().didInventory.history(e.scope(A), id, { limit: 50 } as never);
    expect(hA.items.map((x) => [x.workstationId, x.endReason])).toEqual([
      ['w2', 'owner_released'],
      ['w1', 'transferred'],
    ]);
    const hB = await bz().didInventory.history(e.scope(B), id, { limit: 50 } as never);
    expect(hB.items.map((x) => [x.workstationId, x.endReason])).toEqual([['wb', null]]);
    expect(await code(bz().didInventory.get(e.scope(A), id))).toBe('404:not_found');
    const C = await e.app('C', ['wc'], SELF);
    expect(await code(bz().didInventory.history(e.scope(C), id, { limit: 50 } as never))).toBe('404:not_found');
    const p = await bz().didInventory.history(e.scope(A), id, { limit: 1 } as never);
    expect(p.items).toHaveLength(1);
    expect(p.nextCursor).toBeTruthy();
  });
});

describe('owner DID catalog', () => {
  it('lists every DID with filters/holder and exports CSV (no formula injection)', async () => {
    const A = await e.app('A', ['w1'], SELF);
    await e.workstation(A, 'w1');
    const id = await e.did('+911140000251');
    await e.did('+911140000252', { trunkId: e.airtel });
    await bz().didLifecycle.assign(e.scope(A), { didId: id, workstationId: 'w1' });
    await bz().didInventory.ownerUpdate('+911140000252', { country: 'IN', region: 'Delhi', numberType: 'mobile' }, OWNER_ACTOR, {});
    const di = bz().didInventory;
    const all = await di.ownerList({ limit: 50 });
    expect(all.items.map((x) => x.number)).toEqual(['+911140000001', '+911140000251', '+911140000252']);
    const held = await di.ownerList({ appId: A._id });
    expect(held.items).toHaveLength(1);
    expect(held.items[0]).toMatchObject({ number: '+911140000251', appId: A._id, trunkId: e.jio, allocationStatus: 'assigned', operator: 'jio' });
    expect((await di.ownerList({ operator: 'airtel' })).items.map((x) => x.number)).toEqual(['+911140000252']);
    expect((await di.ownerList({ region: 'Delhi', country: 'IN', numberType: 'mobile' })).items).toHaveLength(1);
    expect((await di.ownerList({ operator: 'bsnl' })).items).toEqual([]);
    expect((await di.ownerList({ allocationStatus: 'assigned' })).items).toHaveLength(1);
    const csv = await di.ownerExportCsv({});
    const lines = csv.trim().split('\n');
    expect(lines[0]).toMatch(/^number,did_id,operator,/);
    expect(lines).toHaveLength(4);
    expect(lines.find((l) => l.startsWith('+911140000251,'))).toContain(`,${A._id},`);
    await col('did_numbers').updateOne({ _id: '+911140000252' }, { $set: { label: '=HYPERLINK("x")' } });
    expect(await di.ownerExportCsv({})).toContain(`"'=HYPERLINK(""x"")"`);
  });

  it('owner edits are version-checked, audited, and reach the holding application as did.updated; sharing follows the D4 rule', async () => {
    const A = await e.app('A', ['w1'], SELF);
    await e.workstation(A, 'w1');
    const id = await e.did('+911140000261');
    const di = bz().didInventory;
    await bz().didLifecycle.assign(e.scope(A), { didId: id, workstationId: 'w1' });
    const before = await col('did_numbers').findOne({ _id: '+911140000261' });
    const out = await di.ownerUpdate('+911140000261', { region: 'Delhi', country: 'IN', numberType: 'geographic', maxConcurrent: 2, offeredAppIds: [A._id, A._id], expectedVersion: before.version }, OWNER_ACTOR, {});
    expect(out).toMatchObject({ region: 'Delhi', country: 'IN', max_concurrent: 2, version: before.version + 1, offered_app_ids: [A._id] });
    expect(await code(di.ownerUpdate('+911140000261', { region: 'Goa', expectedVersion: before.version }, OWNER_ACTOR, {}))).toBe('409:version_conflict');
    expect(await code(di.ownerUpdate('+911140000261', { country: 'india' } as never, OWNER_ACTOR, {}))).toBe('400:validation_failed');
    expect(await code(di.ownerUpdate('+910000000000', { region: 'Goa' }, OWNER_ACTOR, {}))).toBe('404:not_found');
    const types = (await col('event_outbox').find({ app_id: A._id }).toArray()).map((r: any) => r.type);
    expect(types).toContain('did.updated');
    expect((await col('integration_changes').find({ app_id: A._id, resource_id: id }).sort({ seq: -1 }).limit(1).toArray())[0].data).toMatchObject({ region: 'Delhi', version: before.version + 1 });
    expect(await col('audit_logs').findOne({ action: 'bizenly.did.update', target_id: '+911140000261' })).toBeTruthy();

    // shared: needs a routing target, and cannot belong to one tenant
    expect(await code(di.ownerUpdate('+911140000261', { sharing: 'shared' }, OWNER_ACTOR, {}))).toBe('422:validation_failed');
    await col('did_routes').insertOne({ _id: '+911140000261', target: { kind: 'ivr', flow_id: randomUUID() }, app_id: A._id, updated_at: new Date(), updated_by: 'x' });
    expect(await code(di.ownerUpdate('+911140000261', { sharing: 'shared' }, OWNER_ACTOR, {}))).toBe('409:conflict'); // allocated to a tenant
    const free = await e.did('+911140000262');
    await col('did_routes').insertOne({ _id: '+911140000262', target: { kind: 'ivr', flow_id: randomUUID() }, app_id: null, updated_at: new Date(), updated_by: 'x' });
    expect((await di.ownerUpdate('+911140000262', { sharing: 'shared' }, OWNER_ACTOR, {})).sharing).toBe('shared');
    // an application cannot take a shared number; the owner allocates it without a tenant
    expect(await code(bz().didLifecycle.assign(e.scope(A), { didId: free, workstationId: 'w1' }))).toBe('409:did_not_eligible');
    await expect(e.h.ctx.tenancy.allocateDid(A, { number: '+911140000262', tenantId: (await col('tenants').findOne({ app_id: A._id }))._id }, OWNER_ACTOR)).rejects.toMatchObject({ status: 422 });
    await e.h.ctx.tenancy.allocateDid(A, { number: '+911140000262' }, OWNER_ACTOR);
    expect(await col('did_allocations').findOne({ _id: '+911140000262' })).toMatchObject({ tenant_id: null });
  });

  it('maintenance toggles, retire refuses a held number and takes a free one out of every list', async () => {
    const A = await e.app('A', ['w1'], SELF);
    await e.workstation(A, 'w1');
    const held = await e.did('+911140000271');
    const free = await e.did('+911140000272');
    await bz().didLifecycle.assign(e.scope(A), { didId: held, workstationId: 'w1' });
    const di = bz().didInventory;
    expect((await di.ownerSetMaintenance('+911140000271', true, 'planned', OWNER_ACTOR, {})).operational_status).toBe('maintenance');
    expect((await bz().didInventory.get(e.scope(A), held)).operationalStatus).toBe('maintenance');
    expect((await di.ownerSetMaintenance('+911140000271', true, null, OWNER_ACTOR, {})).operational_status).toBe('maintenance'); // no-op
    expect((await di.ownerSetMaintenance('+911140000271', false, null, OWNER_ACTOR, {})).operational_status).toBe('unknown');
    expect(await code(di.ownerRetire('+911140000271', null, OWNER_ACTOR, {}))).toBe('409:conflict');
    const r = await bz().didLifecycle.reserve(e.scope(A), { didId: free });
    const out = await di.ownerRetire('+911140000272', 'returned to operator', OWNER_ACTOR, {});
    expect(out).toMatchObject({ allocation_status: 'retired', provider_status: 'disconnected', reservation_id: null });
    expect(await col('did_reservations').findOne({ _id: r.id })).toMatchObject({ state: 'cancelled' });
    expect((await di.listAvailable(e.scope(A), q() as never)).items.map((x) => x.number)).not.toContain('+911140000272');
    expect(await code(bz().didLifecycle.assign(e.scope(A), { didId: free, workstationId: 'w1' }))).toBe('409:did_not_eligible'); // provider status is disconnected
    expect((await di.ownerRetire('+911140000272', null, OWNER_ACTOR, {})).allocation_status).toBe('retired'); // repeat
  });
});
