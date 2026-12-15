import { randomUUID } from 'node:crypto';
import type { ApplicationDoc } from '../../src/apps/application.service';
import { BizenlyAccess, ownerScope, scopeOf, systemScope, tenantFilter } from '../../src/bizenly/access';
import { IntegrationEmitter } from '../../src/bizenly/emitter';
import { EntitlementsService } from '../../src/bizenly/entitlements.service';
import type { AppEntitlementsDoc, ExternalWorkstationDoc } from '../../src/bizenly/model';
import { OperationsService } from '../../src/bizenly/operations.service';
import type { BzScope } from '../../src/bizenly/ports';
import type { PublicRequest } from '../../src/public-api/guard';
import { makeEnv, type Env } from '../events/support';

/** 0.9.0 foundation: change feed emitter, entitlements (atomic channel commitment), operations, access helpers. */

let env: Env;
let emitter: IntegrationEmitter;
let entitlements: EntitlementsService;
let operations: OperationsService;
let access: BizenlyAccess;
const now = () => new Date();

beforeEach(async () => {
  env = await makeEnv();
  emitter = new IntegrationEmitter({ store: env.db, bus: env.events.bus, now });
  entitlements = new EntitlementsService({ store: env.db, audit: env.audit, emitter, now });
  operations = new OperationsService({ store: env.db, now });
  access = new BizenlyAccess({ store: env.db, audit: env.audit, now });
});
afterEach(async () => env.close());

let n = 0;
async function bizenlyApp(): Promise<ApplicationDoc> {
  return env.apps.create({ name: `Bz ${++n}-${Math.random().toString(36).slice(2, 6)}`, kind: 'bizenly', mapping: { bizenlyApplicationId: `bz-${n}`, agencies: [{ agencyId: 'ag-1', workstationIds: ['ws-1', 'ws-2'] }] } }, 'o');
}
async function customApp(): Promise<ApplicationDoc> {
  return env.apps.create({ name: `C ${++n}-${Math.random().toString(36).slice(2, 6)}`, kind: 'custom', mapping: {} }, 'o');
}

function req(app: ApplicationDoc, o: { tenantIds?: string[] | null; header?: string; tokenId?: string } = {}): PublicRequest {
  const headers: Record<string, string> = o.header ? { 'x-bizenly-integration-version': o.header } : {};
  return {
    application: { app, scopes: [], tokenId: o.tokenId ?? `tok-${app._id}`, binding: null },
    bindingScope: { tenantIds: o.tenantIds ?? null, voiceAccountId: null, agencyId: null },
    headers,
    get: (h: string) => headers[h.toLowerCase()],
    ip: '192.0.2.10',
    requestId: 'req-1',
  } as unknown as PublicRequest;
}

async function workstation(appId: string, workstationId: string, tenantId: string): Promise<ExternalWorkstationDoc> {
  const t = now();
  const doc: ExternalWorkstationDoc = {
    _id: randomUUID(),
    app_id: appId,
    workstation_id: workstationId,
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
  await env.db.col<ExternalWorkstationDoc>('external_workstations').insertOne(doc);
  return doc;
}

async function apiError(p: Promise<unknown>): Promise<{ status: number; code: string; extra: Record<string, unknown> }> {
  try {
    await p;
  } catch (err) {
    const e = err as { status: number; code: string; extra: Record<string, unknown> };
    return { status: e.status, code: e.code, extra: e.extra };
  }
  throw new Error('expected an ApiError');
}

describe('IntegrationEmitter (D11)', () => {
  it('writes one change row with a per-app gap-free seq and an event with the new envelope fields, in the caller transaction', async () => {
    const app = await bizenlyApp();
    const r = await env.db.transaction((tx) =>
      emitter.emit(tx, {
        appId: app._id,
        tenantId: 'ten-1',
        workstationId: 'ws-1',
        agencyId: 'ag-1',
        resource: { type: 'workstation', id: 'ws-1', version: 3 },
        op: 'upsert',
        view: { workstationId: 'ws-1', status: 'active' },
        event: { type: 'workstation.updated', data: { workstationId: 'ws-1' } },
        correlationId: 'corr-1',
      }),
    );
    expect(r.seq).toBe(1);
    expect(r.envelope).toMatchObject({ event: 'workstation.updated', applicationId: app._id, tenantId: 'ten-1', workstationId: 'ws-1', agencyId: 'ag-1', resource: { type: 'workstation', id: 'ws-1', version: 3 }, correlationId: 'corr-1' });
    const row = await env.db.col('integration_changes').findOne({ _id: `${app._id}:1` as never });
    expect(row).toMatchObject({ app_id: app._id, seq: 1, resource_type: 'workstation', resource_id: 'ws-1', version: 3, op: 'upsert', tenant_id: 'ten-1', workstation_id: 'ws-1', data: { workstationId: 'ws-1', status: 'active' } });
    // the stored webhook body carries the new fields after the v0.4 ones
    const out = await env.db.col('event_outbox').findOne({ _id: r.envelope!.eventId as never });
    expect(Object.keys(JSON.parse(out!.body as string))).toEqual(['eventId', 'event', 'timestamp', 'schemaVersion', 'sequence', 'applicationId', 'tenantId', 'data', 'workstationId', 'agencyId', 'resource', 'correlationId']);
    // a change without event publishes nothing; without the optional fields the envelope keys are the v0.4 ones only
    const r2 = await env.db.transaction((tx) => emitter.emit(tx, { appId: app._id, tenantId: null, workstationId: null, resource: { type: 'entitlements', id: app._id, version: 1 }, op: 'upsert', view: null }));
    expect(r2).toEqual({ seq: 2, envelope: null });
    const plain = await env.db.transaction((tx) => emitter.event(tx, { appId: app._id, tenantId: null, workstationId: null, type: 'integration.resync.requested', data: {} }));
    expect(Object.keys(plain!)).toEqual(['eventId', 'event', 'timestamp', 'schemaVersion', 'sequence', 'applicationId', 'tenantId', 'data']);
    expect(await emitter.latestSeq(app._id)).toBe(2);
    expect(await emitter.oldestSeq(app._id)).toBe(1);
    expect(await emitter.latestSeq('nobody')).toBe(0);
  });

  it('rolls back with the caller and stays gap-free under concurrency, per application', async () => {
    const a = await bizenlyApp();
    const b = await bizenlyApp();
    const emit = (appId: string) => env.db.transaction((tx) => emitter.emit(tx, { appId, tenantId: null, workstationId: null, resource: { type: 'did', id: 'x', version: 1 }, op: 'upsert', view: {} }));
    await emit(a._id);
    await expect(
      env.db.transaction(async (tx) => {
        await emitter.emit(tx, { appId: a._id, tenantId: null, workstationId: null, resource: { type: 'did', id: 'y', version: 1 }, op: 'upsert', view: {} });
        throw new Error('caller failed');
      }),
    ).rejects.toThrow('caller failed');
    const seqs = (await Promise.all([...Array.from({ length: 8 }, () => emit(a._id)), ...Array.from({ length: 4 }, () => emit(b._id))])).map((r) => r.seq);
    const rows = await env.db.col('integration_changes').find({ app_id: a._id }).sort({ seq: 1 }).toArray();
    expect(rows.map((r) => r.seq)).toEqual(Array.from({ length: 9 }, (_, i) => i + 1));
    expect(await env.db.col('integration_changes').countDocuments({ app_id: b._id })).toBe(4);
    expect(seqs.slice(8).sort()).toEqual([1, 2, 3, 4]);
  });
});

describe('EntitlementsService (D6)', () => {
  it('defaults deny everything; owner put is versioned, audited and on the change feed', async () => {
    const app = await bizenlyApp();
    const d = await entitlements.get(app._id);
    expect(d).toMatchObject({ workstation_management: 'owner', did_self_service: false, channels_total: 0, channels_committed: 0, version: 0 });
    expect((await entitlements.view(app._id)).updatedAt).toBeNull();
    const v = await entitlements.put(app._id, { channelsTotal: 10, didSelfService: true, allowedOperators: ['jio', 'jio'], expectedVersion: 0 }, { type: 'owner', id: 'o' }, { ip: '192.0.2.1', requestId: 'r' });
    expect(v).toMatchObject({ applicationId: app._id, channelsTotal: 10, didSelfService: true, allowedOperators: ['jio'], version: 1 });
    expect(await entitlements.cached(app._id)).toMatchObject({ channels_total: 10, version: 1 });
    expect(await apiError(entitlements.put(app._id, { maxDids: 5, expectedVersion: 0 }, { type: 'owner', id: 'o' }, {}))).toMatchObject({ status: 409, code: 'version_conflict', extra: { currentVersion: 1 } });
    expect((await entitlements.put(app._id, { maxDids: 5 }, { type: 'owner', id: 'o' }, {})).version).toBe(2);
    const audit = await env.db.col('audit_logs').find({ action: 'bizenly.entitlements.update', target_id: app._id }).toArray();
    expect(audit).toHaveLength(2);
    const change = await env.db.col('integration_changes').find({ app_id: app._id, resource_type: 'entitlements' }).sort({ seq: 1 }).toArray();
    expect(change.map((c) => c.version)).toEqual([1, 2]);
    expect(await apiError(entitlements.put('missing-app', { maxDids: 1 }, { type: 'owner', id: 'o' }, {}))).toMatchObject({ status: 404 });
    expect(await apiError(entitlements.put(app._id, { channelsTotal: -1 } as never, { type: 'owner', id: 'o' }, {}))).toMatchObject({ status: 400, code: 'validation_failed' });
  });

  it('commitChannels never passes channels_total, even under concurrency, and never goes below zero', async () => {
    const app = await bizenlyApp();
    await entitlements.put(app._id, { channelsTotal: 10 }, { type: 'owner', id: 'o' }, {});
    const results = await Promise.allSettled(Array.from({ length: 16 }, () => env.db.transaction((tx) => entitlements.commitChannels(app._id, 1, tx))));
    const ok = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(ok).toHaveLength(10);
    expect(refused).toHaveLength(6);
    for (const r of refused) expect(r.reason).toMatchObject({ status: 409, code: 'capacity_exceeded' });
    const doc = (await env.db.col<AppEntitlementsDoc>('app_entitlements').findOne({ _id: app._id }))!;
    expect(doc.channels_committed).toBe(10);
    // lowering the total below what is committed is refused
    expect(await apiError(entitlements.put(app._id, { channelsTotal: 9 }, { type: 'owner', id: 'o' }, {}))).toMatchObject({ status: 409, code: 'capacity_exceeded' });
    expect(await env.db.transaction((tx) => entitlements.commitChannels(app._id, -4, tx))).toBe(6);
    expect(await env.db.transaction((tx) => entitlements.commitChannels(app._id, -50, tx))).toBe(0);
    // no row = total 0: any positive commitment is refused
    const other = await bizenlyApp();
    expect(await apiError(env.db.transaction((tx) => entitlements.commitChannels(other._id, 1, tx)))).toMatchObject({ status: 409, code: 'capacity_exceeded' });
  });
});

describe('OperationsService (D14)', () => {
  it('moves pending -> running -> succeeded only through real calls; terminal states never change; reads are app-scoped', async () => {
    const app = await bizenlyApp();
    const other = await bizenlyApp();
    const op = await operations.create({ appId: app._id, kind: 'did_release', resource: { type: 'did', id: 'd1' }, tenantId: 'ten-1', workstationId: 'ws-1', steps: ['wait_calls', 'cleanup'] }, { type: 'application', id: app._id });
    expect(op.state).toBe('pending');
    const s1 = await operations.step(op._id, 'wait_calls', 'done', 'no live calls');
    expect(s1.state).toBe('running');
    expect(s1.steps.find((s) => s.name === 'wait_calls')).toMatchObject({ state: 'done', detail: 'no live calls' });
    await operations.step(op._id, 'extra', 'skipped');
    expect((await operations.setState(op._id, 'waiting')).state).toBe('waiting');
    const done = await operations.succeed(op._id, { released: true });
    expect(done).toMatchObject({ state: 'succeeded', result: { released: true } });
    expect((await operations.succeed(op._id, { released: true })).state).toBe('succeeded'); // idempotent
    expect(await apiError(operations.fail(op._id, { code: 'x', message: 'late' }))).toMatchObject({ status: 409 });
    expect(await apiError(operations.step(op._id, 'cleanup', 'done'))).toMatchObject({ status: 409 });
    expect(await operations.get(other._id, op._id)).toBeNull();
    expect((await operations.get(app._id, op._id))!._id).toBe(op._id);
    const v = operations.view(done);
    expect(v).toMatchObject({ id: op._id, kind: 'did_release', state: 'succeeded', workstationId: 'ws-1', error: null });
    expect(v.steps.map((s) => s.name)).toEqual(['wait_calls', 'cleanup', 'extra']);

    const op2 = await operations.create({ appId: app._id, kind: 'resync', resource: { type: 'entitlements', id: app._id }, tenantId: null, workstationId: null }, { type: 'application', id: app._id });
    await operations.create({ appId: other._id, kind: 'resync', resource: { type: 'entitlements', id: other._id }, tenantId: null, workstationId: null }, { type: 'application', id: other._id });
    const all = await operations.list(ownerScope(app._id, 'o', {}), { limit: 1 });
    expect(all.items).toHaveLength(1);
    expect(all.nextCursor).not.toBeNull();
    const page2 = await operations.list(ownerScope(app._id, 'o', {}), { limit: 1, cursor: all.nextCursor! });
    expect([all.items[0]!.id, page2.items[0]!.id].sort()).toEqual([op._id, op2._id].sort());
    const bound: BzScope = { ...systemScope(app._id), tenantIds: ['ten-1'] };
    expect((await operations.list(bound, { limit: 50 })).items.map((i) => i.id)).toEqual([op._id]);
    expect((await operations.fail(op2._id, { code: 'boom', message: 'x'.repeat(500) })).error!.message).toHaveLength(300);
  });
});

describe('access helpers (D1/D13, binding semantics)', () => {
  it('only Bizenly applications, only supported integration versions', async () => {
    const custom = await customApp();
    expect(() => access.scope(req(custom))).toThrow(expect.objectContaining({ status: 422, code: 'app_not_eligible' }) as never);
    const app = await bizenlyApp();
    expect(() => access.scope(req(app, { header: '1999-01-01' }))).toThrow(expect.objectContaining({ status: 400, code: 'integration_version_unsupported' }) as never);
    const s = access.scope(req(app, { header: '2026-12-01', tenantIds: ['ten-1'] }));
    expect(s).toMatchObject({ appId: app._id, actor: { type: 'application', id: app._id }, tenantIds: ['ten-1'], tokenId: `tok-${app._id}`, meta: { ip: '192.0.2.10', requestId: 'req-1' } });
    expect(tenantFilter(s)).toEqual({ tenant_id: { $in: ['ten-1'] } });
    expect(tenantFilter(scopeOf(req(app)))).toEqual({});
  });

  it('workstations: other application 404, outside the binding 403 (audited once per minute)', async () => {
    const app = await bizenlyApp();
    const other = await bizenlyApp();
    await workstation(app._id, 'ws-1', 'ten-1');
    await workstation(app._id, 'ws-2', 'ten-2');
    await workstation(other._id, 'ws-9', 'ten-9');
    expect((await access.workstationInScope(req(app), 'ws-1')).tenant_id).toBe('ten-1');
    expect(await apiError(access.workstationInScope(req(app), 'ws-9'))).toMatchObject({ status: 404, code: 'not_found' });
    expect(await apiError(access.workstationInScope(req(app), '../etc'))).toMatchObject({ status: 404 });
    const bound = req(app, { tenantIds: ['ten-1'] });
    expect((await access.workstationInScope(bound, 'ws-1')).workstation_id).toBe('ws-1');
    expect(await apiError(access.workstationInScope(bound, 'ws-2'))).toMatchObject({ status: 403, code: 'binding_mismatch' });
    expect(await apiError(access.workstationInScope(bound, 'ws-2'))).toMatchObject({ status: 403, code: 'binding_mismatch' });
    expect(await env.db.col('audit_logs').countDocuments({ action: 'api.binding_denied', actor_id: app._id })).toBe(1);
    // a BzScope works the same way (owner scope is unbound)
    expect((await access.workstationInScope(ownerScope(app._id, 'o', {}), 'ws-2')).tenant_id).toBe('ten-2');
  });

  it('DIDs: own allocation in scope, other applications 404, unallocated only when visible and unbound', async () => {
    const app = await bizenlyApp();
    const other = await bizenlyApp();
    const t = now();
    const ids = { mine: randomUUID(), theirs: randomUUID(), free: randomUUID() };
    await env.db.col('did_numbers').insertMany([
      { _id: '+911140001001', trunk_id: 'tr', route_endpoint_id: null, label: 'a', enabled: true, created_at: t, updated_at: t, did_id: ids.mine },
      { _id: '+911140001002', trunk_id: 'tr', route_endpoint_id: null, label: 'b', enabled: true, created_at: t, updated_at: t, did_id: ids.theirs },
      { _id: '+911140001003', trunk_id: 'tr', route_endpoint_id: null, label: 'c', enabled: true, created_at: t, updated_at: t, did_id: ids.free },
    ] as never[]);
    await env.db.col('did_allocations').insertMany([
      { _id: '+911140001001', app_id: app._id, tenant_id: 'ten-1', note: '', allocated_at: t, allocated_by: 'o' },
      { _id: '+911140001002', app_id: other._id, tenant_id: 'ten-9', note: '', allocated_at: t, allocated_by: 'o' },
    ] as never[]);
    expect((await access.didInScope(req(app), ids.mine)).allocation!.tenant_id).toBe('ten-1');
    expect(await apiError(access.didInScope(req(app, { tenantIds: ['ten-2'] }), ids.mine))).toMatchObject({ status: 403, code: 'binding_mismatch' });
    expect(await apiError(access.didInScope(req(app), ids.theirs, { visible: () => true }))).toMatchObject({ status: 404 });
    expect(await apiError(access.didInScope(req(app), ids.free))).toMatchObject({ status: 404 });
    expect((await access.didInScope(req(app), ids.free, { visible: () => true })).allocation).toBeNull();
    expect(await apiError(access.didInScope(req(app, { tenantIds: ['ten-1'] }), ids.free, { visible: () => true }))).toMatchObject({ status: 404 });
    expect(await apiError(access.didInScope(req(app), 'not-a-uuid'))).toMatchObject({ status: 404 });
  });

  it('operations: other application operation_not_found, bound tokens only their tenants', async () => {
    const app = await bizenlyApp();
    const other = await bizenlyApp();
    const mine = await operations.create({ appId: app._id, kind: 'did_release', resource: { type: 'did', id: 'd' }, tenantId: 'ten-1', workstationId: 'ws-1' }, { type: 'application', id: app._id });
    const wide = await operations.create({ appId: app._id, kind: 'resync', resource: { type: 'entitlements', id: app._id }, tenantId: null, workstationId: null }, { type: 'application', id: app._id });
    const theirs = await operations.create({ appId: other._id, kind: 'resync', resource: { type: 'entitlements', id: other._id }, tenantId: null, workstationId: null }, { type: 'application', id: other._id });
    expect((await access.operationInScope(req(app), mine._id))._id).toBe(mine._id);
    expect(await apiError(access.operationInScope(req(app), theirs._id))).toMatchObject({ status: 404, code: 'operation_not_found' });
    expect((await access.operationInScope(req(app, { tenantIds: ['ten-1'] }), mine._id))._id).toBe(mine._id);
    expect(await apiError(access.operationInScope(req(app, { tenantIds: ['ten-1'] }), wide._id))).toMatchObject({ status: 403, code: 'binding_mismatch' });
  });
});
