import { randomUUID } from 'node:crypto';
import type { ApplicationDoc } from '../../src/apps/application.service';
import { ownerScope, systemScope } from '../../src/bizenly/access';
import type { BzScope } from '../../src/bizenly/ports';
import { workstationAcceptsInbound } from '../../src/bizenly/workstations-support';
import { POLICY } from '../support/app-harness';
import { makeHarness, type Harness } from '../support/call-harness';

/** 0.9.0 workstations package (D2/D3/D12): provisioning, caps, idempotency, isolation, versions, lifecycle cascade, decommission. */

let h: Harness;
const OWNER = { type: 'owner' as const, id: 'owner-1' };
let n = 0;
let rangeStart = 3000;

async function rawInsert(col: 'meta_connections' | 'call_sessions' | 'channel_allocations', doc: never): Promise<void> {
  await h.db.col(col).insertOne(doc, { bypassDocumentValidation: true });
}
const ws = () => h.ctx.bz.workstations;
const appScope = (app: ApplicationDoc, tenantIds: string[] | null = null): BzScope => ({ appId: app._id, actor: { type: 'application', id: app._id }, meta: {}, tenantIds, tokenId: `tok-${app._id}` });

async function mkApp(mapping: Record<string, unknown>): Promise<ApplicationDoc> {
  const app = await h.ctx.apps.create({ name: `Bz ${++n}-${Math.random().toString(36).slice(2, 6)}`, kind: 'bizenly', mapping: { bizenlyApplicationId: `bz-${n}`, ...mapping } }, 'owner-1');
  await h.ctx.policies.put(app._id, { ...POLICY, extensionRange: { from: rangeStart, to: rangeStart + 99 } }, 'owner-1');
  rangeStart += 100;
  return h.ctx.apps.get(app._id);
}
const MAP = { agencies: [{ agencyId: 'ag-A', workstationIds: ['wsA1', 'wsA2'] }, { agencyId: 'ag-B', workstationIds: ['wsB1'] }] };

async function setEnt(appId: string, input: Record<string, unknown>) {
  await h.ctx.bz.entitlements.put(appId, input as never, OWNER, {});
}

async function addAccount(app: ApplicationDoc, tenantId: string, name = 'Agent') {
  const r = await h.ctx.tenancy.createVoiceAccount(app, { tenantId, displayName: name }, OWNER);
  const id = r.voiceAccount.id as string;
  const va = (await h.db.col<{ endpoint_id: string }>('voice_accounts').findOne({ _id: id as never }))!;
  return { id, endpointId: va.endpoint_id };
}
const endpoint = (id: string) => h.db.col<{ enabled: boolean; username: string }>('sip_endpoints').findOne({ _id: id as never });
const account = (id: string) => h.db.col<{ desired_enabled: boolean; disabled_by?: string | null; credentials_pending: boolean }>('voice_accounts').findOne({ _id: id as never });
const tenant = (id: string) => h.db.col<{ status: string }>('tenants').findOne({ _id: id as never });

async function apiErr(p: Promise<unknown>): Promise<{ status: number; code: string; extra: Record<string, unknown> }> {
  try {
    await p;
  } catch (e) {
    const x = e as { status: number; code: string; extra: Record<string, unknown> };
    return { status: x.status, code: x.code, extra: x.extra };
  }
  throw new Error('expected an error');
}

beforeEach(async () => {
  h = await makeHarness();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await h.close();
});

describe('provisioning', () => {
  it('owner-managed: only mapped workstations; creates tenant, agency, change feed and event; repeating returns the existing one', async () => {
    const app = await mkApp(MAP);
    const s = appScope(app);
    const r = await ws().create(s, { workstationId: 'wsA1', displayName: 'Front desk', agencyName: 'Agency A', services: ['voice', 'ivr'], subscriptionId: 'sub-1', externalTenantId: 'ext-1', metadata: { plan: 'pro' } });
    expect(r.created).toBe(true);
    expect(r.workstation).toMatchObject({ workstationId: 'wsA1', agencyId: 'ag-A', agencyName: 'Agency A', status: 'active', source: 'owner_mapping', displayName: 'Front desk', services: ['voice', 'ivr'], subscriptionId: 'sub-1', externalTenantId: 'ext-1', metadata: { plan: 'pro' }, version: 1 });
    expect(r.workstation.tenantId).toBeTruthy();
    expect(await tenant(r.workstation.tenantId!)).toMatchObject({ status: 'active' });
    const row = await h.db.col('integration_changes').findOne({ app_id: app._id, resource_type: 'workstation' });
    expect(row).toMatchObject({ resource_id: 'wsA1', version: 1, op: 'upsert' });
    expect(await h.db.col('integration_changes').countDocuments({ app_id: app._id, resource_type: 'agency' })).toBeGreaterThanOrEqual(1);

    const again = await ws().create(s, { workstationId: 'wsA1' });
    expect(again.created).toBe(false);
    expect(again.workstation.id).toBe(r.workstation.id);
    expect(await h.db.col('external_workstations').countDocuments({ app_id: app._id, workstation_id: 'wsA1' })).toBe(1);
    expect(await h.db.col('tenants').countDocuments({ app_id: app._id, external_ref: 'wsA1' })).toBe(1);

    expect(await apiErr(ws().create(s, { workstationId: 'unknown' }))).toMatchObject({ status: 404, code: 'workstation_not_mapped' });
    expect(await apiErr(ws().create(s, { workstationId: 'wsA2', agencyId: 'ag-B' }))).toMatchObject({ status: 403, code: 'agency_not_mapped' });
    expect(await apiErr(ws().create(s, { workstationId: 'wsA1', agencyId: 'ag-B' }))).toMatchObject({ status: 409 });
    expect(await h.db.col('audit_logs').countDocuments({ action: 'bizenly.workstation.provisioned' })).toBe(1);
  });

  it('application-managed: adds to the mapping in the same transaction, enforces maxWorkstations and maxAgencies, rolls back on refusal', async () => {
    const app = await mkApp({});
    const s = appScope(app);
    // defaults deny: owner managed
    expect(await apiErr(ws().create(s, { workstationId: 'n1', agencyId: 'ag-1' }))).toMatchObject({ code: 'workstation_not_mapped' });
    await setEnt(app._id, { workstationManagement: 'application', maxWorkstations: 3, maxAgencies: 1 });

    const a = await ws().create(s, { workstationId: 'n1', agencyId: 'ag-1', agencyName: 'One' });
    expect(a).toMatchObject({ created: true, workstation: { source: 'application', agencyId: 'ag-1', agencyName: 'One' } });
    const mapping = (await h.ctx.apps.get(app._id)).mapping as { agencies: { agencyId: string; workstationIds: string[] }[] };
    expect(mapping.agencies).toEqual([{ agencyId: 'ag-1', workstationIds: ['n1'] }]);
    await ws().create(s, { workstationId: 'n2', agencyId: 'ag-1' });

    // a second agency passes maxWorkstations but not maxAgencies; nothing is left behind
    const before = (await h.ctx.apps.get(app._id)).mapping;
    expect(await apiErr(ws().create(s, { workstationId: 'n3', agencyId: 'ag-2' }))).toMatchObject({ status: 403, code: 'entitlement_exceeded', extra: { limit: 'maxAgencies' } });
    expect((await h.ctx.apps.get(app._id)).mapping).toEqual(before);
    expect(await h.db.col('tenants').countDocuments({ app_id: app._id, external_ref: 'n3' })).toBe(0);
    expect(await h.db.col('external_workstations').countDocuments({ app_id: app._id, workstation_id: 'n3' })).toBe(0);

    await ws().create(s, { workstationId: 'n3', agencyId: 'ag-1' });
    expect(await apiErr(ws().create(s, { workstationId: 'n4', agencyId: 'ag-1' }))).toMatchObject({ status: 403, code: 'entitlement_exceeded', extra: { limit: 'maxWorkstations' } });
    // existing ones are still idempotent when at the cap
    expect((await ws().create(s, { workstationId: 'n1' })).created).toBe(false);
    // the new workstation is usable by the whole stack (mapping is the allow-list)
    const t = await h.ctx.tenancy.tenantByRef(await h.ctx.apps.get(app._id), 'n1');
    expect(h.ctx.tenancy.tenantUsability(await h.ctx.apps.get(app._id), t!)).toBe('ok');
  });

  it('concurrent duplicate creates: one wins, the others return the existing workstation', async () => {
    const app = await mkApp({});
    await setEnt(app._id, { workstationManagement: 'application', maxWorkstations: 10, maxAgencies: 10 });
    const s = appScope(app);
    const results = await Promise.all(Array.from({ length: 5 }, () => ws().create(s, { workstationId: 'dup', agencyId: 'ag-x' })));
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.workstation.id)).size).toBe(1);
    expect(await h.db.col('external_workstations').countDocuments({ app_id: app._id, workstation_id: 'dup' })).toBe(1);
    expect(await h.db.col('tenants').countDocuments({ app_id: app._id, external_ref: 'dup' })).toBe(1);
    const m = (await h.ctx.apps.get(app._id)).mapping as { agencies: { workstationIds: string[] }[] };
    expect(m.agencies[0]!.workstationIds).toEqual(['dup']);
  });
});

describe('isolation', () => {
  it('another application, a bound token outside its tenant and unknown ids are denied; lists are filtered', async () => {
    const a = await mkApp(MAP);
    const b = await mkApp(MAP);
    const sa = appScope(a);
    const w1 = (await ws().create(sa, { workstationId: 'wsA1' })).workstation;
    const w2 = (await ws().create(sa, { workstationId: 'wsA2' })).workstation;
    await ws().create(appScope(b), { workstationId: 'wsA1' });

    // application B sees its own wsA1 only; A's rows are invisible by id
    const gotB = await ws().get(appScope(b), 'wsA1');
    expect(gotB.id).not.toBe(w1.id);
    expect(await apiErr(ws().get(appScope(b), 'wsA2'))).toMatchObject({ status: 404 });
    expect(await apiErr(ws().suspend(appScope(b), 'wsA2', {}))).toMatchObject({ status: 404 });

    // a token bound to wsA1's tenant
    const bound = appScope(a, [w1.tenantId!]);
    expect((await ws().get(bound, 'wsA1')).id).toBe(w1.id);
    expect(await apiErr(ws().get(bound, 'wsA2'))).toMatchObject({ status: 403, code: 'binding_mismatch' });
    expect(await apiErr(ws().update(bound, 'wsA2', { displayName: 'x' }))).toMatchObject({ status: 403 });
    expect((await ws().list(bound, { limit: 50 })).items.map((i) => i.workstationId)).toEqual(['wsA1']);
    expect((await ws().list(sa, { limit: 50 })).items.map((i) => i.workstationId).sort()).toEqual(['wsA1', 'wsA2']);
    expect((await ws().listAgencies(bound, { limit: 50 })).items.map((i) => i.agencyId)).toEqual(['ag-A']);
    expect(w2.status).toBe('active');
    expect(await apiErr(ws().get(sa, '../etc'))).toMatchObject({ status: 404 });
  });

  it('list filters (status, agency, search) and cursor paging', async () => {
    const app = await mkApp(MAP);
    const s = appScope(app);
    await ws().create(s, { workstationId: 'wsA1', displayName: 'Alpha desk' });
    await ws().create(s, { workstationId: 'wsA2', displayName: 'Beta' });
    await ws().create(s, { workstationId: 'wsB1', displayName: 'Gamma', externalTenantId: 'ext-77' });
    await ws().suspend(s, 'wsA2', {});
    expect((await ws().list(s, { limit: 50, status: 'suspended' })).items.map((i) => i.workstationId)).toEqual(['wsA2']);
    expect((await ws().list(s, { limit: 50, agencyId: 'ag-B' })).items.map((i) => i.workstationId)).toEqual(['wsB1']);
    expect((await ws().list(s, { limit: 50, search: 'ALPHA' })).items.map((i) => i.workstationId)).toEqual(['wsA1']);
    expect((await ws().list(s, { limit: 50, search: 'ext-77' })).items.map((i) => i.workstationId)).toEqual(['wsB1']);
    expect((await ws().list(s, { limit: 50, search: '.*' })).items).toHaveLength(0); // regex characters are literal
    const p1 = await ws().list(s, { limit: 2 });
    expect(p1.items).toHaveLength(2);
    expect(p1.nextCursor).toBeTruthy();
    const p2 = await ws().list(s, { limit: 2, cursor: p1.nextCursor! });
    expect(p2.items).toHaveLength(1);
    expect(p2.nextCursor).toBeNull();
  });
});

describe('update (field ownership, optimistic concurrency)', () => {
  it('requires the current version, bumps it, refuses controller-owned fields and stale writes', async () => {
    const app = await mkApp(MAP);
    const s = appScope(app);
    const w = (await ws().create(s, { workstationId: 'wsA1', agencyName: 'Old' })).workstation;
    const u1 = await ws().update(s, 'wsA1', { expectedVersion: 1, displayName: 'New name', metadata: { k: 'v' }, services: ['voice'], agencyName: 'Agency A' }, { expectedVersion: 1 });
    expect(u1).toMatchObject({ displayName: 'New name', version: 2, agencyName: 'Agency A', services: ['voice'], metadata: { k: 'v' } });
    expect(await apiErr(ws().update(s, 'wsA1', { expectedVersion: 1, displayName: 'stale' }))).toMatchObject({ status: 409, code: 'version_conflict', extra: { currentVersion: 2 } });
    expect(await apiErr(ws().update(s, 'wsA1', { displayName: 'x' }, { displayName: 'x', status: 'active' }))).toMatchObject({ status: 422, code: 'field_not_writable', extra: { fields: ['status'] } });
    // no effective change: no version bump
    expect((await ws().update(s, 'wsA1', { displayName: 'New name' })).version).toBe(2);
    expect(await h.db.col('integration_changes').countDocuments({ app_id: app._id, resource_type: 'workstation', resource_id: 'wsA1' })).toBe(2);
    // primary voice account must belong to this workstation
    const mine = await addAccount(app, w.tenantId!);
    const other = (await ws().create(s, { workstationId: 'wsA2' })).workstation;
    const foreign = await addAccount(app, other.tenantId!);
    expect(await apiErr(ws().update(s, 'wsA1', { voiceAccountId: foreign.id }))).toMatchObject({ status: 422 });
    expect((await ws().update(s, 'wsA1', { voiceAccountId: mine.id })).voiceAccountId).toBe(mine.id);
    // the first created account is the primary one by default
    expect((await ws().get(s, 'wsA2')).voiceAccountId).toBe(foreign.id);
  });

  it('defaults are validated by the DID lifecycle service (never fabricated)', async () => {
    const app = await mkApp(MAP);
    const s = appScope(app);
    await ws().create(s, { workstationId: 'wsA1' });
    const spy = jest.spyOn(h.ctx.bz.didLifecycle, 'setDefaults').mockImplementation(async () => ({ default_incoming_did_id: 'did-1', default_outgoing_did_id: null }));
    const out = await ws().update(s, 'wsA1', { defaultIncomingDidId: randomUUID() });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(out.defaultIncomingDidId).toBe('did-1');
    spy.mockRestore();
  });
});

describe('suspend / reactivate / archive', () => {
  it('suspend stops SIP registration eligibility, calls and WhatsApp routing; reactivate reverses exactly that', async () => {
    const app = await mkApp(MAP);
    const s = appScope(app);
    const w = (await ws().create(s, { workstationId: 'wsA1' })).workstation;
    const keep = await addAccount(app, w.tenantId!, 'Disabled before');
    const live = await addAccount(app, w.tenantId!, 'Live');
    await h.ctx.tenancy.setVoiceAccountEnabled(app, keep.id, false, OWNER); // the owner/app had disabled this one before
    await rawInsert('meta_connections', { _id: 'conn-1', app_id: app._id, tenant_id: w.tenantId, state: 'active', route: { kind: 'voice_account', voice_account_id: live.id } } as never);
    const setRoute = jest.spyOn(h.ctx.meta.connections, 'setRoute').mockImplementation(async (id: string, raw: unknown) => {
      const r = raw as { kind: string; voiceAccountId?: string };
      await h.db.col('meta_connections').updateOne({ _id: id as never }, { $set: { route: r.kind === 'none' ? { kind: 'none' } : { kind: r.kind, voice_account_id: r.voiceAccountId } } }, { bypassDocumentValidation: true });
      return {} as never;
    });
    expect(await h.ctx.tenancy.isAccountUsable((await h.db.col('voice_accounts').findOne({ _id: live.id as never }))! as never)).toBe(true);
    expect(await workstationAcceptsInbound(h.db, app._id, w.tenantId!)).toBe(true);

    const sus = await ws().suspend(s, 'wsA1', { reason: 'unpaid' });
    expect(sus).toMatchObject({ status: 'suspended', statusReason: 'unpaid', version: 2 });
    expect(sus.suspendedAt).toBeTruthy();
    expect(await tenant(w.tenantId!)).toMatchObject({ status: 'disabled' });
    expect((await endpoint(live.endpointId))!.enabled).toBe(false);
    expect(await account(live.id)).toMatchObject({ desired_enabled: false, disabled_by: 'workstation' });
    expect(await h.ctx.tenancy.isAccountUsable((await h.db.col('voice_accounts').findOne({ _id: live.id as never }))! as never)).toBe(false);
    await expect(h.ctx.tenancy.usableTenant(await h.ctx.apps.get(app._id), w.tenantId!)).rejects.toMatchObject({ code: 'tenant_disabled' });
    expect(await workstationAcceptsInbound(h.db, app._id, w.tenantId!)).toBe(false);
    expect(await h.db.col('meta_connections').findOne({ _id: 'conn-1' as never })).toMatchObject({ route: { kind: 'none' } });
    // repeating is safe and does not stack versions
    expect((await ws().suspend(s, 'wsA1', {})).version).toBe(2);
    expect(await h.db.col('external_workstations').countDocuments({ app_id: app._id, workstation_id: 'wsA1', 'suspension.meta_routes.conn-1': { $exists: true } })).toBe(1);

    const back = await ws().reactivate(s, 'wsA1', {});
    expect(back).toMatchObject({ status: 'active', version: 3, suspendedAt: null, statusReason: null });
    expect(await tenant(w.tenantId!)).toMatchObject({ status: 'active' });
    expect((await endpoint(live.endpointId))!.enabled).toBe(true);
    expect(await account(live.id)).toMatchObject({ desired_enabled: true, disabled_by: null });
    // the account that was disabled before stays disabled
    expect((await endpoint(keep.endpointId))!.enabled).toBe(false);
    expect(await account(keep.id)).toMatchObject({ desired_enabled: false, disabled_by: 'owner' });
    expect(await h.db.col('meta_connections').findOne({ _id: 'conn-1' as never })).toMatchObject({ route: { kind: 'voice_account', voice_account_id: live.id } });
    expect(await workstationAcceptsInbound(h.db, app._id, w.tenantId!)).toBe(true);
    expect(setRoute).toHaveBeenCalledTimes(2);
    expect((await ws().reactivate(s, 'wsA1', {})).version).toBe(3);
    setRoute.mockRestore();

    // events and audit
    const kinds = (await h.db.col('integration_changes').find({ app_id: app._id, resource_type: 'workstation' }).sort({ seq: 1 }).toArray()).map((c) => (c.data as { status: string }).status);
    expect(kinds).toEqual(['active', 'suspended', 'active']);
    expect(await h.db.col('audit_logs').countDocuments({ action: { $in: ['bizenly.workstation.suspended', 'bizenly.workstation.reactivated'] } })).toBe(2);
  });

  it('suspend and a voice-account disable publish the sip_endpoint to the change feed of that application only', async () => {
    const app = await mkApp(MAP);
    const other = await mkApp({ agencies: [{ agencyId: 'ag-Z', workstationIds: ['wsZ1'] }] });
    const s = appScope(app);
    const w = (await ws().create(s, { workstationId: 'wsA1' })).workstation;
    const a = await addAccount(app, w.tenantId!, 'Feed one');
    const b = await addAccount(app, w.tenantId!, 'Feed two');
    const eps = async (sc: BzScope, cursor = '0') => (await h.ctx.bz.sync.changes(sc, { cursor, limit: 500 })).items.filter((i) => i.resourceType === 'sip_endpoint');
    const before = await eps(s);
    const mark = String((await h.ctx.bz.sync.changes(s, { cursor: '0', limit: 500 })).latestSeq);

    await ws().suspend(s, 'wsA1', {});
    const afterSuspend = await eps(s, mark);
    expect(afterSuspend.map((i) => i.resourceId).sort()).toEqual([a.id, b.id].sort());
    expect(afterSuspend.length).toBeGreaterThan(0);
    expect(before.length).toBeGreaterThanOrEqual(0);

    await ws().reactivate(s, 'wsA1', {});
    const mark2 = String((await h.ctx.bz.sync.changes(s, { cursor: '0', limit: 500 })).latestSeq);
    await h.ctx.tenancy.setVoiceAccountEnabled(app, a.id, false, OWNER);
    const afterDisable = await eps(s, mark2);
    expect(afterDisable.length).toBeGreaterThan(0);
    expect(afterDisable.some((i) => i.resourceId === a.id)).toBe(true);

    expect(await eps(appScope(other))).toEqual([]);
  });

  it('an application cannot undo a suspension or archive made by the owner; its own suspension it can undo', async () => {
    const app = await mkApp(MAP);
    const s = appScope(app);
    const o = ownerScope(app._id, 'owner-1', {});
    await ws().create(s, { workstationId: 'wsA1' });
    await ws().suspend(o, 'wsA1', { reason: 'fraud' });
    expect(await apiErr(ws().reactivate(s, 'wsA1', {}))).toMatchObject({ status: 403, code: 'suspended_by_owner' });
    expect((await ws().get(o, 'wsA1')).status).toBe('suspended');
    await ws().archive(o, 'wsA1', {});
    expect(await apiErr(ws().reactivate(s, 'wsA1', {}))).toMatchObject({ status: 403, code: 'suspended_by_owner' });
    expect((await ws().reactivate(o, 'wsA1', {})).status).toBe('active');
    // the application's own suspension is its own to undo; an owner repeating it takes it over
    await ws().suspend(s, 'wsA1', {});
    await ws().suspend(o, 'wsA1', {});
    expect(await apiErr(ws().reactivate(s, 'wsA1', {}))).toMatchObject({ status: 403, code: 'suspended_by_owner' });
    await ws().reactivate(o, 'wsA1', {});
    await ws().suspend(s, 'wsA1', {});
    await ws().suspend(s, 'wsA1', {}); // idempotent
    expect((await ws().reactivate(s, 'wsA1', {})).status).toBe('active');
  });

  it('suspend, reactivate and decommission drop the inbound gate cache', async () => {
    const app = await mkApp(MAP);
    const s = appScope(app);
    await ws().create(s, { workstationId: 'wsA1' });
    const inv = jest.spyOn(h.ctx.voice.didRoutes, 'invalidate');
    await ws().suspend(s, 'wsA1', {});
    expect(inv).toHaveBeenCalledTimes(1);
    await ws().reactivate(s, 'wsA1', {});
    expect(inv).toHaveBeenCalledTimes(2);
    await ws().decommission(s, 'wsA1', {});
    expect(inv.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('archive behaves like suspend plus archivedAt and can be reactivated; invalid transitions are 409', async () => {
    const app = await mkApp(MAP);
    const s = appScope(app);
    const w = (await ws().create(s, { workstationId: 'wsA1' })).workstation;
    const acc = await addAccount(app, w.tenantId!);
    const arch = await ws().archive(s, 'wsA1', {});
    expect(arch.status).toBe('archived');
    expect(arch.archivedAt).toBeTruthy();
    expect((await endpoint(acc.endpointId))!.enabled).toBe(false);
    expect(await apiErr(ws().suspend(s, 'wsA1', {}))).toMatchObject({ status: 409, code: 'conflict' });
    expect((await ws().reactivate(s, 'wsA1', {})).status).toBe('active');
    expect((await endpoint(acc.endpointId))!.enabled).toBe(true);
  });

  it('reactivate is refused when the workstation left the mapping or the application is disabled', async () => {
    const app = await mkApp(MAP);
    const s = appScope(app);
    await ws().create(s, { workstationId: 'wsA1' });
    await ws().suspend(s, 'wsA1', {});
    await h.ctx.apps.update(app._id, { mapping: { ...app.mapping, agencies: [{ agencyId: 'ag-A', workstationIds: ['wsA2'] }] } }, 'owner-1');
    expect(await apiErr(ws().reactivate(s, 'wsA1', {}))).toMatchObject({ status: 409, code: 'tenant_not_mapped' });
  });

  it('endActiveCalls ends live calls of the workstation through the runtime', async () => {
    const app = await mkApp(MAP);
    const s = appScope(app);
    const w = (await ws().create(s, { workstationId: 'wsA1' })).workstation;
    await rawInsert('call_sessions', { _id: 'sess-live', app_id: app._id, tenant_id: w.tenantId, state: 'active' } as never);
    const rt = h.ctx.calls;
    jest.spyOn(rt, 'hasLiveSession').mockReturnValue(true);
    const hang = jest.spyOn(rt, 'hangup').mockResolvedValue(undefined);
    await ws().suspend(s, 'wsA1', { endActiveCalls: true });
    expect(hang).toHaveBeenCalledWith('sess-live', { reason: 'normal' }, app._id, {}, 'application');
    hang.mockClear();
    await ws().reactivate(s, 'wsA1', {});
    await ws().suspend(s, 'wsA1', {});
    expect(hang).not.toHaveBeenCalled(); // default: calls are left alone
  });
});

describe('decommission', () => {
  function fakeRelease() {
    const start = jest.spyOn(h.ctx.bz.didRelease, 'start').mockImplementation(async (input) => {
      await h.db.col('did_allocations').deleteOne({ _id: input.number as never });
      return { _id: `job-${input.number}`, state: 'completed' } as never;
    });
    const advance = jest.spyOn(h.ctx.bz.didRelease, 'advance').mockImplementation(async (id) => ({ _id: id, state: 'completed' }) as never);
    return { start, advance };
  }

  it('releases DIDs, channels, WhatsApp and credentials, leaves the mapping, keeps history, and the id cannot come back', async () => {
    const app = await mkApp(MAP);
    const s = appScope(app);
    const w = (await ws().create(s, { workstationId: 'wsA1' })).workstation;
    const acc = await addAccount(app, w.tenantId!);
    await h.db.col('did_allocations').insertOne({ _id: '+911234567890', app_id: app._id, tenant_id: w.tenantId, note: '', allocated_at: new Date(), allocated_by: 'o' } as never);
    await rawInsert('channel_allocations', { _id: w.tenantId, app_id: app._id, tenant_id: w.tenantId, workstation_id: 'wsA1', channels: 2 } as never);
    await rawInsert('meta_connections', { _id: 'conn-d', app_id: app._id, tenant_id: w.tenantId, state: 'active', route: { kind: 'voice_account', voice_account_id: acc.id } } as never);
    const rel = fakeRelease();
    const capRelease = jest.spyOn(h.ctx.bz.capacity, 'release').mockImplementation(async () => {
      await h.db.col('channel_allocations').deleteOne({ _id: w.tenantId as never });
      return {} as never;
    });
    const disable = jest.spyOn(h.ctx.meta.connections, 'disable').mockImplementation(async (id: string) => {
      await h.db.col('meta_connections').updateOne({ _id: id as never }, { $set: { state: 'disabled' } }, { bypassDocumentValidation: true });
      return {} as never;
    });
    jest.spyOn(h.ctx.meta.connections, 'setRoute').mockResolvedValue({} as never);

    const accepted = await ws().decommission(s, 'wsA1', { activeCalls: 'terminate', reason: 'closed' });
    expect(accepted.operation.error).toBeNull();
    expect(accepted.operation).toMatchObject({ kind: 'workstation_decommission', state: 'succeeded', workstationId: 'wsA1' });
    expect(accepted.operation.steps.map((x) => x.state)).toEqual(['done', 'done', 'done', 'done', 'done', 'done']);
    expect(rel.start).toHaveBeenCalledWith(expect.objectContaining({ number: '+911234567890', reason: 'decommissioned', activeCalls: 'terminate' }));
    expect(capRelease).toHaveBeenCalledTimes(1);
    expect(disable).toHaveBeenCalledWith('conn-d', { alsoDisableCalling: true }, expect.anything(), expect.anything());

    const after = await ws().get(s, 'wsA1');
    expect(after).toMatchObject({ status: 'decommissioned', statusReason: 'closed' });
    expect(after.decommissionedAt).toBeTruthy();
    expect(await tenant(w.tenantId!)).toMatchObject({ status: 'disabled' });
    expect(await account(acc.id)).toMatchObject({ desired_enabled: false, credentials_pending: true }); // row kept, credentials replaced and disabled
    expect((await endpoint(acc.endpointId))!.enabled).toBe(false);
    const mapping = (await h.ctx.apps.get(app._id)).mapping as { agencies: { agencyId: string; workstationIds: string[] }[] };
    expect(mapping.agencies.find((a) => a.agencyId === 'ag-A')!.workstationIds).toEqual(['wsA2']);
    expect(await h.db.col('tenants').countDocuments({ _id: w.tenantId as never })).toBe(1); // history keeps its tenant
    expect(await h.db.col('external_workstations').countDocuments({ app_id: app._id, workstation_id: 'wsA1' })).toBe(1);

    // not reusable
    expect(await apiErr(ws().create(s, { workstationId: 'wsA1' }))).toMatchObject({ status: 409, code: 'workstation_decommissioned' });
    expect(await apiErr(ws().reactivate(s, 'wsA1', {}))).toMatchObject({ status: 409, code: 'workstation_decommissioned' });
    expect(await apiErr(ws().update(s, 'wsA1', { displayName: 'x' }))).toMatchObject({ status: 409, code: 'workstation_decommissioned' });
    expect(await apiErr(ws().decommission(s, 'wsA1', {}))).toMatchObject({ status: 409, code: 'workstation_decommissioned' });
    await setEnt(app._id, { workstationManagement: 'application', maxWorkstations: 5, maxAgencies: 5 });
    expect(await apiErr(ws().create(s, { workstationId: 'wsA1', agencyId: 'ag-A' }))).toMatchObject({ code: 'workstation_decommissioned' });
    expect(await workstationAcceptsInbound(h.db, app._id, w.tenantId!)).toBe(false);
    const last = await h.db.col('integration_changes').find({ app_id: app._id, resource_id: 'wsA1' }).sort({ seq: -1 }).limit(1).toArray();
    expect(last[0]!.data).toMatchObject({ status: 'decommissioned' });
    jest.restoreAllMocks();
  });

  it('waits for DIDs that are still draining and resumes from tick(); a failed step fails the operation and a retry starts a new one', async () => {
    const app = await mkApp(MAP);
    const s = appScope(app);
    const w = (await ws().create(s, { workstationId: 'wsA2' })).workstation;
    await h.db.col('did_allocations').insertOne({ _id: '+911234567891', app_id: app._id, tenant_id: w.tenantId, note: '', allocated_at: new Date(), allocated_by: 'o' } as never);
    const start = jest.spyOn(h.ctx.bz.didRelease, 'start').mockResolvedValue({ _id: 'job-1', state: 'waiting_calls' } as never);
    jest.spyOn(h.ctx.bz.didRelease, 'advance').mockResolvedValue({ _id: 'job-1', state: 'waiting_calls' } as never);
    const first = await ws().decommission(s, 'wsA2', { activeCalls: 'wait' });
    expect(first.operation.state).toBe('waiting');
    expect((await ws().get(s, 'wsA2')).status).toBe('decommissioning');
    expect(await tenant(w.tenantId!)).toMatchObject({ status: 'disabled' });
    // asking again returns the same open operation
    expect((await ws().decommission(s, 'wsA2', {})).operation.id).toBe(first.operation.id);
    expect(start).toHaveBeenCalledTimes(1);
    expect(await apiErr(ws().update(s, 'wsA2', { displayName: 'x' }))).toMatchObject({ code: 'workstation_decommissioned' });

    // the calls end, the DID is released by its own workflow; the sweeper finishes the operation
    await h.db.col('did_allocations').deleteMany({ app_id: app._id });
    await ws().tick();
    expect((await h.ctx.bz.operations.get(app._id, first.operation.id))!.state).toBe('succeeded');
    expect((await ws().get(s, 'wsA2')).status).toBe('decommissioned');
    jest.restoreAllMocks();

    // failure path
    const w2 = (await ws().create(s, { workstationId: 'wsB1' })).workstation;
    await h.db.col('did_allocations').insertOne({ _id: '+911234567892', app_id: app._id, tenant_id: w2.tenantId, note: '', allocated_at: new Date(), allocated_by: 'o' } as never);
    jest.spyOn(h.ctx.bz.didRelease, 'start').mockRejectedValueOnce(Object.assign(new Error('release engine down'), { status: 503, code: 'unavailable' }));
    const bad = await ws().decommission(s, 'wsB1', {});
    expect(bad.operation).toMatchObject({ state: 'failed', error: { message: expect.stringContaining('release engine down') } });
    expect((await ws().get(s, 'wsB1')).status).toBe('decommissioning');
    jest.spyOn(h.ctx.bz.didRelease, 'start').mockImplementation(async (input) => {
      await h.db.col('did_allocations').deleteOne({ _id: input.number as never });
      return { _id: 'j', state: 'completed' } as never;
    });
    jest.spyOn(h.ctx.bz.didRelease, 'advance').mockResolvedValue({ _id: 'j', state: 'completed' } as never);
    const retry = await ws().decommission(s, 'wsB1', {});
    expect(retry.operation.id).not.toBe(bad.operation.id);
    expect(retry.operation.state).toBe('succeeded');
    expect((await ws().get(s, 'wsB1')).status).toBe('decommissioned');
    jest.restoreAllMocks();
  });
});

describe('existing (backfilled) Bizenly tenants', () => {
  it('the owner enabling/disabling a tenant moves its workstation row, so the reconciler does not undo it', async () => {
    const app = await mkApp(MAP);
    await h.ctx.tenancy.importFromMapping(app, OWNER);
    const s = ownerScope(app._id, 'owner-1', {});
    const t = (await h.ctx.tenancy.tenantByRef(app, 'wsA1'))!;
    // 0.8.x disabled tenant, backfilled by migration 0018 as a suspended row
    await h.ctx.tenancy.updateTenant(app, t._id, { status: 'disabled' }, OWNER); // legacy path: tenant only
    await ws().list(s, { limit: 50 });
    await h.db.col('external_workstations').updateOne({ app_id: app._id, workstation_id: 'wsA1' }, { $set: { status: 'suspended', status_reason: 'tenant disabled before 0.9.0' } });
    await ws().syncOwnerTenantStatus(app._id, t._id, 'active', OWNER, {});
    await h.ctx.tenancy.updateTenant(app, t._id, { status: 'active' }, OWNER);
    expect((await ws().get(s, 'wsA1')).status).toBe('active');
    expect((await tenant(t._id))!.status).toBe('active');
    await ws().syncOwnerTenantStatus(app._id, t._id, 'disabled', OWNER, {});
    expect((await ws().get(s, 'wsA1')).status).toBe('suspended');
    expect((await tenant(t._id))!.status).toBe('disabled');
  });

  it('a tenant the owner disabled before 0.9.0 (migrated row without suspended_by) cannot be reactivated by the application', async () => {
    const app = await mkApp(MAP);
    await h.ctx.tenancy.importFromMapping(app, OWNER);
    const o = ownerScope(app._id, 'owner-1', {});
    const s = appScope(app);
    const t = (await h.ctx.tenancy.tenantByRef(app, 'wsA1'))!;
    await h.ctx.tenancy.updateTenant(app, t._id, { status: 'disabled' }, OWNER);
    await ws().list(o, { limit: 50 });
    // exactly what migration 0018 writes for such a tenant: suspended, its reason, no suspended_by
    await h.db.col('external_workstations').updateOne({ app_id: app._id, workstation_id: 'wsA1' }, { $set: { status: 'suspended', status_reason: 'tenant disabled before 0.9.0' }, $unset: { suspended_by: '' } });
    expect(await apiErr(ws().reactivate(s, 'wsA1', {}))).toMatchObject({ status: 403, code: 'suspended_by_owner' });
    expect((await tenant(t._id))!.status).toBe('disabled');
    // the owner can
    expect((await ws().reactivate(o, 'wsA1', {})).status).toBe('active');
    expect((await tenant(t._id))!.status).toBe('active');
  });

  it('the owner disabling a tenant the application already suspended takes the suspension over; an archived row follows the owner enable', async () => {
    const app = await mkApp(MAP);
    const s = appScope(app);
    const o = ownerScope(app._id, 'owner-1', {});
    await ws().create(s, { workstationId: 'wsA1' });
    const t = (await h.ctx.tenancy.tenantByRef(app, 'wsA1'))!;
    await ws().suspend(s, 'wsA1', {});
    await ws().syncOwnerTenantStatus(app._id, t._id, 'disabled', OWNER, {});
    expect(await apiErr(ws().reactivate(s, 'wsA1', {}))).toMatchObject({ status: 403, code: 'suspended_by_owner' });
    expect((await tenant(t._id))!.status).toBe('disabled');
    // owner enable: the row follows, also from archived (otherwise the reconciler would disable the tenant again)
    await ws().syncOwnerTenantStatus(app._id, t._id, 'active', OWNER, {});
    expect((await ws().get(o, 'wsA1')).status).toBe('active');
    await ws().archive(s, 'wsA1', {});
    await ws().syncOwnerTenantStatus(app._id, t._id, 'active', OWNER, {});
    expect((await ws().get(o, 'wsA1')).status).toBe('active');
    expect((await tenant(t._id))!.status).toBe('active');
  });

  it('rows appear for tenants created before 0.9.0, voice accounts keep working, and mapping changes re-status them', async () => {
    const app = await mkApp(MAP);
    await h.ctx.tenancy.importFromMapping(app, OWNER); // the 0.8 way: tenants only
    expect(await h.db.col('external_workstations').countDocuments({ app_id: app._id })).toBe(0);
    const s = ownerScope(app._id, 'owner-1', {});
    const list = await ws().list(s, { limit: 50 });
    expect(list.items.map((i) => [i.workstationId, i.status, i.source, i.agencyId]).sort()).toEqual([
      ['wsA1', 'active', 'owner_mapping', 'ag-A'],
      ['wsA2', 'active', 'owner_mapping', 'ag-A'],
      ['wsB1', 'active', 'owner_mapping', 'ag-B'],
    ]);
    const t = await h.ctx.tenancy.tenantByRef(app, 'wsA1');
    expect(list.items.find((i) => i.workstationId === 'wsA1')!.tenantId).toBe(t!._id);
    const acc = await addAccount(app, t!._id);
    expect((await ws().get(s, 'wsA1')).voiceAccountId).toBe(acc.id);
    // provisioning an already-imported workstation is idempotent
    expect((await ws().create(s, { workstationId: 'wsA1' })).created).toBe(false);

    // the owner removes wsA2 from the mapping: the row is suspended for exactly that reason; adding it back reactivates it
    await h.ctx.apps.update(app._id, { mapping: { ...app.mapping, agencies: [{ agencyId: 'ag-A', workstationIds: ['wsA1'] }, { agencyId: 'ag-B', workstationIds: ['wsB1'] }] } }, 'owner-1');
    expect(await ws().syncFromMapping(app._id, { type: 'owner', id: 'owner-1' }, {})).toMatchObject({ updated: 1 });
    expect((await ws().get(s, 'wsA2')).status).toBe('suspended');
    expect((await ws().get(s, 'wsA2')).statusReason).toBe('removed_from_application_mapping');
    await h.ctx.apps.update(app._id, { mapping: app.mapping }, 'owner-1');
    await ws().syncFromMapping(app._id, { type: 'owner', id: 'owner-1' }, {});
    expect((await ws().get(s, 'wsA2')).status).toBe('active');
    expect(await ws().syncFromMapping(app._id, { type: 'owner', id: 'owner-1' }, {})).toEqual({ added: 0, updated: 0 });
    // a non-Bizenly application is left alone
    const other = await h.ctx.apps.create({ name: `custom-${n}`, kind: 'custom', mapping: {} }, 'o');
    expect(await ws().syncFromMapping(other._id, systemScope(other._id).actor, {})).toEqual({ added: 0, updated: 0 });
  });

  it('a tenant disabled because its workstation left the mapping is restored when it returns', async () => {
    const app = await mkApp(MAP);
    await h.ctx.tenancy.importFromMapping(app, OWNER);
    const sys = { type: 'owner' as const, id: 'owner-1' };
    await ws().syncFromMapping(app._id, sys, {});
    const t = (await h.ctx.tenancy.tenantByRef(app, 'wsA2'))!;
    await h.ctx.apps.update(app._id, { mapping: { ...app.mapping, agencies: [{ agencyId: 'ag-A', workstationIds: ['wsA1'] }, { agencyId: 'ag-B', workstationIds: ['wsB1'] }] } }, 'owner-1');
    await ws().syncFromMapping(app._id, sys, {});
    await h.db.col('tenants').updateOne({ _id: t._id as never }, { $set: { status: 'disabled' } }); // what the reconciler does next
    await h.ctx.apps.update(app._id, { mapping: app.mapping }, 'owner-1');
    await ws().syncFromMapping(app._id, sys, {});
    expect(await tenant(t._id)).toMatchObject({ status: 'active' });
    // a tenant the owner disabled for another reason is not touched by a mapping round trip
    const t1 = (await h.ctx.tenancy.tenantByRef(app, 'wsA1'))!;
    await h.db.col('tenants').updateOne({ _id: t1._id as never }, { $set: { status: 'disabled' } });
    await ws().syncFromMapping(app._id, sys, {});
    expect(await tenant(t1._id)).toMatchObject({ status: 'disabled' });
  });

  it('a mapped workstation without a tenant has no row until it is provisioned', async () => {
    const app = await mkApp(MAP);
    const s = ownerScope(app._id, 'owner-1', {});
    expect(await ws().syncFromMapping(app._id, OWNER, {})).toMatchObject({ added: 2 }); // the two agencies only
    expect((await ws().list(s, { limit: 50 })).items).toHaveLength(0);
    const r = await ws().create(s, { workstationId: 'wsB1' });
    expect(r.created).toBe(true);
    expect(r.workstation.tenantId).toBeTruthy();
  });
});

describe('internal calls between workstations (D6)', () => {
  it('a Bizenly application calls across workstations only when the owner allowed it; inside one workstation always', async () => {
    const app = await mkApp(MAP);
    const s = appScope(app);
    const a = (await ws().create(s, { workstationId: 'wsA1' })).workstation;
    const b = (await ws().create(s, { workstationId: 'wsA2' })).workstation;
    const a1 = await addAccount(app, a.tenantId!, 'A one');
    const a2 = await addAccount(app, a.tenantId!, 'A two');
    const b1 = await addAccount(app, b.tenantId!, 'B one');
    const u = async (x: { endpointId: string }) => (await endpoint(x.endpointId))!.username;
    expect(await h.ctx.tenancy.internalCallAllowed(await u(a1), await u(a2))).toBe(true);
    expect(await h.ctx.tenancy.internalCallAllowed(await u(a1), await u(b1))).toBe(false);
    await setEnt(app._id, { allowCrossWorkstationInternalCalls: true });
    expect(await h.ctx.tenancy.internalCallAllowed(await u(a1), await u(b1))).toBe(true);
  });
});
