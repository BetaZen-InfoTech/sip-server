import { randomUUID } from 'node:crypto';
import { ApiError } from '../../src/http/http-support';
import { SNAPSHOT_RESOURCES, type SnapshotResource } from '../../src/bizenly/model';
import type { BzChangesView } from '../../src/public-api/bizenly-int-contract';
import { makeDidEnv, SELF, type DidEnv } from './did-support';

let e: DidEnv;
beforeEach(async () => {
  e = await makeDidEnv();
});
afterEach(async () => e.close());

const bz = () => e.h.ctx.bz;
const col = (n: string) => e.h.db.col<any>(n as never) as any;
const code = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (err: unknown) => (err instanceof ApiError ? `${err.status}:${err.code}` : `x:${String(err)}`),
  );
const CH = { mode: 'dedicated' as const, channels: 2, burst: 0, aiSessions: 0, translationSessions: 0, conferenceLegs: 0 };

/** A client replica: rows by `type:id`, changes applied only when their version is higher (idempotent by (resource, version)). */
class Replica {
  rows = new Map<string, { version: number; data: any }>();
  applied = 0;
  skipped = 0;
  snapshot(type: string, keyOf: (i: any) => string, items: any[]) {
    for (const i of items) {
      const k = `${type}:${keyOf(i)}`;
      const cur = this.rows.get(k);
      if (!cur || i.version > cur.version) this.rows.set(k, { version: i.version, data: i });
    }
  }
  change(c: BzChangesView['items'][number]) {
    const k = `${c.resourceType}:${c.resourceId}`;
    const cur = this.rows.get(k);
    if (cur && c.version <= cur.version) {
      this.skipped++;
      return;
    }
    this.applied++;
    if (c.op === 'delete') this.rows.delete(k);
    else this.rows.set(k, { version: c.version, data: c.data });
  }
  of(type: string): any[] {
    return [...this.rows.entries()].filter(([k]) => k.startsWith(`${type}:`)).map(([, v]) => v.data);
  }
}

async function pull(r: Replica, scope: ReturnType<DidEnv['scope']>, from: string, limit = 2) {
  let cursor = from;
  for (let guard = 0; guard < 100; guard++) {
    const page = await bz().sync.changes(scope, { cursor, limit });
    page.items.forEach((c) => r.change(c));
    cursor = page.nextCursor;
    if (!page.hasMore) return { cursor, latest: page.latestSeq };
  }
  throw new Error('changes did not terminate');
}

describe('sync snapshot + changes (D12)', () => {
  it('a replica built from a paged snapshot while writes happen, then the changes, equals the current state', async () => {
    const A = await e.app('Sync A', ['w1', 'w2', 'w3'], SELF);
    const ws = [await e.workstation(A, 'w1'), await e.workstation(A, 'w2'), await e.workstation(A, 'w3')];
    const scope = e.scope(A);
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      const id = await e.did(`+91114000020${i}`);
      ids.push(id);
      await bz().didLifecycle.assign(scope, { didId: id, workstationId: `w${(i % 3) + 1}` });
    }
    const spare = [await e.did('+911140000210'), await e.did('+911140000211')];

    const r = new Replica();
    // page 1 of the DIDs
    const p1 = await bz().sync.snapshot(scope, { resource: 'dids', limit: 2 });
    expect(p1.items).toHaveLength(2);
    expect(p1.nextCursor).not.toBeNull();
    r.snapshot('did', (i) => i.id, p1.items);
    const start = p1.snapshotCursor;
    // writes land while the client is still paging
    await bz().didLifecycle.assign(scope, { didId: spare[0]!, workstationId: 'w1' });
    await bz().workstations.update(scope, 'w2', { displayName: 'Changed during snapshot' });
    await bz().didLifecycle.assign(scope, { didId: spare[1]!, workstationId: 'w3' });
    let cursor = p1.nextCursor;
    while (cursor) {
      const p = await bz().sync.snapshot(scope, { resource: 'dids', limit: 2, cursor });
      expect(p.snapshotCursor).toBe(start); // the feed position of the FIRST page is kept on every page
      r.snapshot('did', (i) => i.id, p.items);
      cursor = p.nextCursor!;
    }
    let wcur: string | undefined;
    do {
      const p = await bz().sync.snapshot(scope, { resource: 'workstations', limit: 2, ...(wcur ? { cursor: wcur } : {}) });
      expect(p.snapshotCursor).toBeDefined();
      r.snapshot('workstation', (i) => i.workstationId, p.items);
      wcur = p.nextCursor ?? undefined;
    } while (wcur);

    await pull(r, scope, start);
    // second pull from the same start replays everything: nothing changes (idempotent by version)
    const before = JSON.stringify([...r.rows.entries()].sort());
    const again = await pull(r, scope, start);
    expect(JSON.stringify([...r.rows.entries()].sort())).toBe(before);
    expect(r.skipped).toBeGreaterThan(0);
    expect(again.cursor).toBe(String(await bz().emitter.latestSeq(A._id)));

    const live = await bz().didInventory.list(scope, { limit: 200, sort: 'number' } as never);
    const byId = (rows: any[], k: string) => [...rows].sort((a, b) => String(a[k]).localeCompare(String(b[k])));
    expect(byId(r.of('did'), 'id')).toEqual(byId(live.items, 'id'));
    expect(r.of('did')).toHaveLength(8);
    const liveWs = await bz().workstations.list(scope, { limit: 200 } as never);
    expect(byId(r.of('workstation'), 'workstationId')).toEqual(byId(liveWs.items, 'workstationId'));
    expect(r.of('workstation').find((w) => w.workstationId === 'w2').displayName).toBe('Changed during snapshot');
    expect(ws).toHaveLength(3);
  });

  it('an invalid snapshot cursor is a 400, a cursor ahead of the feed is a 400', async () => {
    const A = await e.app('Sync B', ['w1'], SELF);
    expect(await code(bz().sync.snapshot(e.scope(A), { resource: 'dids', limit: 5, cursor: 'not-a-real-cursor-value' }))).toBe('400:validation_failed');
    expect(await code(bz().sync.changes(e.scope(A), { cursor: '999', limit: 10 }))).toBe('400:validation_failed');
  });

  it('a cursor below the retained minimum answers 410 cursor_expired; the oldest retained position still works', async () => {
    const A = await e.app('Sync C', ['w1'], SELF);
    await e.workstation(A, 'w1');
    const scope = e.scope(A);
    for (let i = 0; i < 5; i++) await bz().workstations.update(scope, 'w1', { displayName: `n${i}` });
    const latest = await bz().emitter.latestSeq(A._id);
    expect(latest).toBeGreaterThanOrEqual(5);
    // the 30-day TTL removed everything up to seq 3
    await col('integration_changes').deleteMany({ app_id: A._id, seq: { $lte: 3 } });
    expect(await code(bz().sync.changes(scope, { cursor: '0', limit: 10 }))).toBe('410:cursor_expired');
    expect(await code(bz().sync.changes(scope, { cursor: '1', limit: 10 }))).toBe('410:cursor_expired');
    const ok = await bz().sync.changes(scope, { cursor: '3', limit: 100 });
    expect(ok.items[0]?.seq).toBe(4);
    expect(ok.nextCursor).toBe(String(latest));
    expect(ok.hasMore).toBe(false);
    // everything expired: only the head position is valid
    await col('integration_changes').deleteMany({ app_id: A._id });
    expect(await code(bz().sync.changes(scope, { cursor: '2', limit: 10 }))).toBe('410:cursor_expired');
    expect(await code(bz().sync.changes(scope, { cursor: String(latest), limit: 10 }))).toBe('ok');
  });

  it('a token bound to one workstation sees only its own changes and snapshot rows, and never another application', async () => {
    const A = await e.app('Sync D', ['w1', 'w2'], SELF);
    const B = await e.app('Sync E', ['x1'], SELF);
    const w1 = await e.workstation(A, 'w1');
    await e.workstation(A, 'w2');
    await e.workstation(B, 'x1');
    const d1 = await e.did('+911140000301');
    const d2 = await e.did('+911140000302');
    const dx = await e.did('+911140000303');
    await bz().didLifecycle.assign(e.scope(A), { didId: d1, workstationId: 'w1' });
    await bz().didLifecycle.assign(e.scope(A), { didId: d2, workstationId: 'w2' });
    await bz().didLifecycle.assign(e.scope(B), { didId: dx, workstationId: 'x1' });

    const bound = e.scope(A, { tenantIds: [w1.tenantId] });
    const ch = await bz().sync.changes(bound, { cursor: '0', limit: 100 });
    expect(ch.items.length).toBeGreaterThan(0);
    expect(ch.items.every((c) => c.workstationId === 'w1' || c.resourceType === 'agency')).toBe(true);
    expect(JSON.stringify(ch.items)).not.toContain('+911140000302');
    expect(JSON.stringify(ch.items)).not.toContain('+911140000303');
    expect(ch.nextCursor).toBe(String(ch.latestSeq));
    const unbound = await bz().sync.changes(e.scope(A), { cursor: '0', limit: 100 });
    expect(unbound.items.length).toBeGreaterThan(ch.items.length);
    expect(unbound.items.every((c) => !JSON.stringify(c).includes('+911140000303'))).toBe(true);

    const dids = await bz().sync.snapshot(bound, { resource: 'dids', limit: 50 });
    expect(dids.items.map((i) => i.number)).toEqual(['+911140000301']);
    const wss = await bz().sync.snapshot(bound, { resource: 'workstations', limit: 50 });
    expect(wss.items.map((i) => i.workstationId)).toEqual(['w1']);
    expect((await bz().sync.snapshot(bound, { resource: 'entitlements', limit: 5 })).items).toEqual([]);
    expect((await bz().sync.snapshot(e.scope(A), { resource: 'entitlements', limit: 5 })).items).toHaveLength(1);
  });

  it('status tracks cursor, lag and the stale indicator; first snapshot evidence needs every resource type', async () => {
    const A = await e.app('Sync F', ['w1'], SELF);
    await e.workstation(A, 'w1');
    const scope = e.scope(A);
    await bz().workstations.update(scope, 'w1', { displayName: 'one' });
    const s0 = await bz().sync.status(scope);
    expect(s0).toMatchObject({ lastCursor: null, lag: null, stale: true, lastReconcile: null, retentionDays: 30 });

    await bz().sync.changes(scope, { cursor: '0', limit: 1 });
    const s1 = await bz().sync.status(scope);
    expect(s1.lastCursor).toBe(0);
    await bz().sync.changes(scope, { cursor: String(s1.latestSeq), limit: 10 });
    const s2 = await bz().sync.status(scope);
    expect(s2).toMatchObject({ lag: 0, stale: false });
    await bz().workstations.update(scope, 'w1', { displayName: 'two' });
    expect(await bz().sync.status(scope)).toMatchObject({ lag: 1, stale: false });
    await col('integration_sync_cursors').updateOne({ _id: A._id }, { $set: { last_changes_at: new Date(Date.now() - 20 * 60_000) } });
    expect((await bz().sync.status(scope)).stale).toBe(true);

    // the first-snapshot evidence appears only after the LAST resource type was completed
    const done: SnapshotResource[] = [];
    for (const resource of SNAPSHOT_RESOURCES) {
      let cursor: string | undefined;
      do {
        const p = await bz().sync.snapshot(scope, { resource, limit: 50, ...(cursor ? { cursor } : {}) });
        cursor = p.nextCursor ?? undefined;
      } while (cursor);
      done.push(resource);
      const st = await bz().integration.bootstrapState(A._id);
      expect(!!st?.first_snapshot_at).toBe(done.length === SNAPSHOT_RESOURCES.length);
    }
    expect((await bz().sync.status(scope)).lastSnapshotAt).not.toBeNull();
    expect(await col('integration_sync_logs').countDocuments({ app_id: A._id, kind: 'snapshot' })).toBeGreaterThanOrEqual(SNAPSHOT_RESOURCES.length);
  });
});

describe('reconciliation (D12, spec 33)', () => {
  it('repairs an injected DID status drift, a channel commitment drift and a serving tenant of a suspended workstation, and logs it', async () => {
    const A = await e.app('Rec A', ['w1', 'w2'], { ...SELF, channelSelfService: true, channelsTotal: 10 });
    const w1 = await e.workstation(A, 'w1');
    const w2 = await e.workstation(A, 'w2');
    const id = await e.did('+911140000401');
    await bz().didLifecycle.assign(e.scope(A), { didId: id, workstationId: 'w1' });
    await bz().capacity.put(e.ownerScope(A), 'w1', CH);
    expect((await col('app_entitlements').findOne({ _id: A._id })).channels_committed).toBe(2);

    // injected drift
    await col('did_numbers').updateOne({ _id: '+911140000401' }, { $set: { allocation_status: 'available' } });
    await col('app_entitlements').updateOne({ _id: A._id }, { $set: { channels_committed: 7 } });
    await col('channel_allocations').updateOne({ _id: w1.tenantId }, { $set: { in_use: 3 } });
    await col('external_workstations').updateOne({ app_id: A._id, workstation_id: 'w2' }, { $set: { status: 'suspended' } });
    await col('did_assignment_history').insertOne({ _id: randomUUID(), did: '+911140000999', did_id: null, app_id: A._id, tenant_id: null, workstation_id: null, agency_id: null, started_at: new Date(), started_by: { type: 'system', id: 't' }, ended_at: null, ended_by: null, end_reason: null, release_job_id: null, replaces: null, replaced_by: null, billing_reconciled_at: null, source: 'lifecycle' });
    const seq0 = await bz().emitter.latestSeq(A._id);

    const rep = await bz().sync.reconcile(A._id, { type: 'owner', id: 'owner-1' }, {});
    expect(rep.result).toBe('drift');
    expect(rep.repaired).toMatchObject({ did_allocation_status: 1, channels_committed: 1, channel_in_use: 1, tenant_status: 1 });
    expect(rep.reported.map((r) => r.code)).toContain('assignment_history_open_without_allocation');

    expect(await col('did_numbers').findOne({ _id: '+911140000401' })).toMatchObject({ allocation_status: 'assigned' });
    expect((await col('app_entitlements').findOne({ _id: A._id })).channels_committed).toBe(2);
    expect((await col('channel_allocations').findOne({ _id: w1.tenantId })).in_use).toBe(0);
    expect((await col('tenants').findOne({ _id: w2.tenantId })).status).toBe('disabled');
    expect((await col('tenants').findOne({ _id: w1.tenantId })).status).toBe('active');
    // the repair reached the change feed with the corrected view
    const feed = await col('integration_changes').find({ app_id: A._id, seq: { $gt: seq0 }, resource_type: 'did' }).toArray();
    expect(feed).toHaveLength(1);
    expect(feed[0].data.allocationStatus).toBe('assigned');
    // logged and audited
    const log = await col('integration_sync_logs').findOne({ app_id: A._id, kind: 'reconcile' });
    expect(log).toMatchObject({ result: 'drift' });
    expect(log.counts.did_allocation_status).toBe(1);
    expect((await bz().sync.status(e.scope(A))).lastReconcile).toMatchObject({ result: 'drift' });

    // nothing left to repair: the second run only reports what needs a human
    const again = await bz().sync.reconcile(A._id, { type: 'owner', id: 'owner-1' }, {});
    expect(again.repaired).toEqual({});
    expect(again.reported.map((r) => r.code)).toEqual(['assignment_history_open_without_allocation']);
  });

  it('does not repair an over-committed entitlement, it reports it', async () => {
    const A = await e.app('Rec B', ['w1'], { ...SELF, channelSelfService: true, channelsTotal: 4 });
    await e.workstation(A, 'w1');
    await bz().capacity.put(e.ownerScope(A), 'w1', CH);
    await col('app_entitlements').updateOne({ _id: A._id }, { $set: { channels_total: 1, channels_committed: 9 } });
    const rep = await bz().sync.reconcile(A._id, { type: 'owner', id: 'owner-1' }, {});
    expect(rep.reported.map((r) => r.code)).toContain('channels_over_committed');
    expect((await col('app_entitlements').findOne({ _id: A._id })).channels_committed).toBe(9);
  });

  it('a non-Bizenly application is refused; concurrent runs share one execution', async () => {
    const C = await e.h.mkApp('Plain', { kind: 'custom' });
    expect(await code(bz().sync.reconcile(C.app._id, { type: 'owner', id: 'o' }, {}))).toBe('422:app_not_eligible');
    const A = await e.app('Rec C', ['w1'], SELF);
    await e.workstation(A, 'w1');
    const runs = await Promise.all([1, 2, 3].map(() => bz().sync.reconcile(A._id, { type: 'owner', id: 'o' }, {})));
    expect(new Set(runs.map((r) => r.at)).size).toBe(1);
    expect(await col('integration_sync_logs').countDocuments({ app_id: A._id, kind: 'reconcile' })).toBe(1);
  });

  it('resync publishes integration.resync.requested once, runs a reconciliation and finishes the operation truthfully', async () => {
    const A = await e.app('Rec D', ['w1'], SELF);
    await e.workstation(A, 'w1');
    const out = await bz().sync.resync(e.ownerScope(A), { reason: 'manual check' });
    expect(out.operation).toMatchObject({ kind: 'resync', state: 'succeeded' });
    const ev = await col('event_outbox').find({ app_id: A._id, type: 'integration.resync.requested' }).toArray();
    expect(ev).toHaveLength(1);
    expect(JSON.parse(ev[0].body).data).toMatchObject({ operationId: out.operation.id, reason: 'manual check' });
    expect(await col('integration_sync_logs').countDocuments({ app_id: A._id, kind: 'resync' })).toBe(1);
    expect(await col('integration_sync_logs').countDocuments({ app_id: A._id, kind: 'reconcile', operation_id: out.operation.id })).toBe(1);
    const op = await bz().operations.get(A._id, out.operation.id);
    expect(op?.steps.map((s) => `${s.name}:${s.state}`)).toEqual(['announce:done', 'reconcile:done']);
  });

  it('the hourly tick reconciles each Bizenly application once per hour', async () => {
    const A = await e.app('Rec E', ['w1'], SELF);
    await e.workstation(A, 'w1');
    await bz().sync.tick();
    await bz().sync.tick();
    expect(await col('integration_sync_logs').countDocuments({ app_id: A._id, kind: 'reconcile' })).toBe(1);
    await col('integration_sync_logs').updateMany({ app_id: A._id }, { $set: { at: new Date(Date.now() - 2 * 3600_000) } });
    await bz().sync.tick();
    expect(await col('integration_sync_logs').countDocuments({ app_id: A._id, kind: 'reconcile' })).toBe(2);
  });
});
