import type { Document } from 'mongodb';
import { DID_NUMBERS_SCHEMA_0018 } from '../../src/database/migration-0018';
import { MIGRATIONS } from '../../src/database/migrations';
import { migrate } from '../../src/database/migrator';
import { createEmptyTestStore, type TestStore } from '../support/mongo-db';

/**
 * 0018_bizenly_integration (0.9.0): additive only. A database shaped like 0.8.5 keeps every field and value; the new
 * fields are backfilled only where missing; a second run changes nothing.
 */

const ID = '0018_bizenly_integration';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NEW_COLLECTIONS = [
  'external_agencies',
  'external_workstations',
  'app_entitlements',
  'did_reservations',
  'did_assignment_history',
  'did_release_jobs',
  'did_quarantine_records',
  'did_health_checks',
  'channel_allocations',
  'channel_reservations',
  'resource_operations',
  'integration_changes',
  'integration_counters',
  'integration_sync_cursors',
  'integration_sync_logs',
  'integration_api_logs',
  'integration_state',
];
/** Collections whose 0.8.5 documents the test seeds (and whose old fields must survive unchanged). */
const OLD = ['applications', 'tenants', 'voice_accounts', 'did_numbers', 'did_allocations'] as const;
/** Everything 0018 writes, for the "second run changes nothing" comparison. */
const WATCHED = [...OLD, ...NEW_COLLECTIONS];

async function dump(store: TestStore, names: readonly string[]): Promise<Record<string, Document[]>> {
  const out: Record<string, Document[]> = {};
  for (const n of names) out[n] = await store.db.collection(n).find({}).sort({ _id: 1 }).toArray();
  return out;
}

async function indexNames(store: TestStore, name: string): Promise<string[]> {
  return (await store.db.collection(name).indexes()).map((i) => String(i.name));
}

describe('0018_bizenly_integration', () => {
  let store: TestStore;
  afterEach(async () => store?.close());

  it('fresh database: registered, creates every collection with validators and indexes, re-applies cleanly', async () => {
    store = await createEmptyTestStore();
    const r = await migrate(store);
    expect(r.applied).toContain(ID);
    expect(MIGRATIONS.map((m) => m.id)).toContain(ID);
    const names = (await store.db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
    for (const c of NEW_COLLECTIONS) expect(names).toContain(c);

    expect(await indexNames(store, 'external_workstations')).toEqual(expect.arrayContaining(['app_workstation', 'app_tenant', 'app_status', 'app_agency']));
    expect(await indexNames(store, 'external_agencies')).toContain('app_agency');
    expect(await indexNames(store, 'did_numbers')).toEqual(expect.arrayContaining(['did_id_unique', 'allocation_provider_enabled', 'offered_app_ids']));
    expect(await indexNames(store, 'did_reservations')).toEqual(expect.arrayContaining(['state_expiry', 'app_state']));
    expect(await indexNames(store, 'did_assignment_history')).toEqual(expect.arrayContaining(['did_started', 'app_tenant_started']));
    expect(await indexNames(store, 'did_release_jobs')).toEqual(expect.arrayContaining(['state_updated', 'did_state']));
    expect(await indexNames(store, 'did_health_checks')).toContain('did_at');
    expect(await indexNames(store, 'channel_allocations')).toContain('app');
    expect(await indexNames(store, 'channel_reservations')).toEqual(expect.arrayContaining(['tenant', 'did', 'created']));
    expect(await indexNames(store, 'resource_operations')).toContain('app_created');
    expect(await indexNames(store, 'integration_sync_logs')).toContain('app_at');
    expect(await indexNames(store, 'call_sessions')).toContain('did_state');
    const changes = await store.db.collection('integration_changes').indexes();
    expect(changes.find((i) => i.name === 'app_seq')).toMatchObject({ unique: true, key: { app_id: 1, seq: 1 } });
    expect(changes.find((i) => i.name === 'ttl_30d')).toMatchObject({ expireAfterSeconds: 30 * 86_400 });
    const apiLogs = await store.db.collection('integration_api_logs').indexes();
    expect(apiLogs.find((i) => i.name === 'ttl_14d')).toMatchObject({ expireAfterSeconds: 14 * 86_400 });

    // validators: ids/enums are typed, extra fields are allowed
    const now = new Date();
    const ws = store.db.collection('external_workstations');
    const good = { _id: '7c1f3a52-7d2a-4d8e-9a43-0f6d3b1c2e01', app_id: 'a', workstation_id: 'ws-1', status: 'active', source: 'application', version: 1, created_at: now, updated_at: now, extra_field: 1 };
    await ws.insertOne(good as never);
    await expect(ws.insertOne({ ...good, _id: '7c1f3a52-7d2a-4d8e-9a43-0f6d3b1c2e02', workstation_id: 'ws-2', status: 'deleted' } as never)).rejects.toThrow();
    await expect(ws.insertOne({ ...good, _id: '7c1f3a52-7d2a-4d8e-9a43-0f6d3b1c2e03' } as never)).rejects.toThrow(); // unique (app_id, workstation_id)
    await expect(store.db.collection('integration_changes').insertOne({ _id: 'a:1', app_id: 'a', seq: 0, resource_type: 'did', resource_id: 'x', version: 1, op: 'upsert', at: now } as never)).rejects.toThrow();
    await expect(store.db.collection('did_numbers').insertOne({ _id: '+911140009999', trunk_id: 't', enabled: true, created_at: now, updated_at: now, allocation_status: 'lost' } as never)).rejects.toThrow();

    await store.db.collection('schema_migrations').deleteOne({ _id: ID as never });
    const before = await dump(store, WATCHED);
    expect((await migrate(store)).applied).toEqual([ID]);
    expect(await dump(store, WATCHED)).toEqual(before);
  });

  it('0.8.5-shaped data: old fields unchanged, new fields backfilled as designed, a second run changes nothing', async () => {
    store = await createEmptyTestStore();
    await migrate(store, MIGRATIONS.filter((m) => m.id !== ID));
    const t0 = new Date('2026-06-01T10:00:00.000Z');
    const t1 = new Date('2026-06-02T10:00:00.000Z');
    const raw = { bypassDocumentValidation: true };
    const db = store.db;
    await db.collection('applications').insertMany(
      [
        { _id: 'app-bz', name: 'Bizenly', kind: 'bizenly', status: 'active', mapping: { bizenlyApplicationId: 'bz-1', workstationIds: [], agencies: [{ agencyId: 'ag-1', workstationIds: ['ws-1', 'ws-2'] }], storefronts: [] }, scopes: ['calls:read'], created_at: t0, updated_at: t0 },
        { _id: 'app-wa', name: 'WAapi', kind: 'waapi', status: 'active', mapping: { waapiAccountId: 'wa-1', connectionType: 'qr_session' }, scopes: ['calls:read'], created_at: t0, updated_at: t0 },
      ] as never[],
      raw,
    );
    await db.collection('tenants').insertMany(
      [
        { _id: 'ten-1', app_id: 'app-bz', name: 'Front desk', external_ref: 'ws-1', agency_id: 'ag-1', workstation_id: 'ws-1', status: 'active', created_at: t0, updated_at: t0 },
        { _id: 'ten-2', app_id: 'app-bz', name: 'Back office', external_ref: 'ws-2', agency_id: 'ag-1', workstation_id: 'ws-2', status: 'disabled', created_at: t0, updated_at: t1 },
        { _id: 'ten-3', app_id: 'app-wa', name: 'Shop', external_ref: 'shop-1', agency_id: null, workstation_id: null, status: 'active', created_at: t0, updated_at: t0 },
      ] as never[],
      raw,
    );
    await db.collection('voice_accounts').insertMany(
      [
        { _id: 'va-2', app_id: 'app-bz', tenant_id: 'ten-1', endpoint_id: 'ep-2', external_ref: null, display_name: 'Second', desired_enabled: true, created_at: t1, updated_at: t1 },
        { _id: 'va-1', app_id: 'app-bz', tenant_id: 'ten-1', endpoint_id: 'ep-1', external_ref: null, display_name: 'First', desired_enabled: true, created_at: t0, updated_at: t0 },
      ] as never[],
      raw,
    );
    // did_numbers go through the real (0003) validator; allocations as 0.8.5 wrote them
    await db.collection('did_numbers').insertMany([
      { _id: '+911140000001', trunk_id: 'trunk-a', route_endpoint_id: 'ep-1', label: 'Sales', enabled: true, created_at: t0, updated_at: t0 },
      { _id: '+911140000002', trunk_id: 'trunk-a', route_endpoint_id: null, label: 'Spare', enabled: true, created_at: t0, updated_at: t0 },
      { _id: '+911140000003', trunk_id: 'trunk-b', route_endpoint_id: null, label: 'Off', enabled: false, created_at: t0, updated_at: t0 },
      { _id: '+911140000004', trunk_id: 'trunk-b', route_endpoint_id: null, label: 'WA', enabled: true, created_at: t0, updated_at: t0 },
    ] as never[]);
    await db.collection('did_allocations').insertMany(
      [
        { _id: '+911140000001', app_id: 'app-bz', tenant_id: 'ten-1', note: 'main', allocated_at: t1, allocated_by: 'owner-1' },
        { _id: '+911140000004', app_id: 'app-wa', tenant_id: null, note: '', allocated_at: t0, allocated_by: 'owner-1' },
      ] as never[],
      raw,
    );
    const old = await dump(store, OLD);

    expect((await migrate(store)).applied).toEqual([ID]);

    // 1. every old document keeps every old field with the same value
    const after = await dump(store, OLD);
    for (const c of OLD) {
      expect(after[c]).toHaveLength(old[c]!.length);
      for (const before of old[c]!) {
        const now = after[c]!.find((d) => d._id === before._id)!;
        const kept = Object.fromEntries(Object.keys(before).map((k) => [k, now[k]]));
        expect(kept).toEqual(before);
      }
    }
    // applications, tenants, voice accounts and allocations got no new fields at all
    for (const c of ['applications', 'tenants', 'voice_accounts', 'did_allocations'] as const) expect(after[c]).toEqual(old[c]);

    // 2. DID lifecycle fields (D4)
    const did = (n: string) => after.did_numbers!.find((d) => d._id === n)!;
    expect(did('+911140000001')).toMatchObject({ provider_status: 'active', provider_status_source: 'migration', allocation_status: 'assigned', operational_status: 'unknown', sharing: 'dedicated', capabilities: { inbound: true, outbound: true, caller_id: true }, offered_app_ids: [], version: 1 });
    expect(did('+911140000002')).toMatchObject({ provider_status: 'active', allocation_status: 'available' });
    expect(did('+911140000003')).toMatchObject({ provider_status: 'unknown', allocation_status: 'available' });
    expect(did('+911140000004')).toMatchObject({ provider_status: 'active', allocation_status: 'assigned' });
    const didIds = after.did_numbers!.map((d) => d.did_id as string);
    for (const id of didIds) expect(id).toMatch(UUID_RE);
    expect(new Set(didIds).size).toBe(4);
    expect(did('+911140000001').health).toBeUndefined(); // not backfilled (D4 lists no default); readers treat missing as ok
    // every row is valid against the new validator
    expect(await db.collection('did_numbers').countDocuments({ $nor: [{ $jsonSchema: DID_NUMBERS_SCHEMA_0018 }] })).toBe(0);

    // 3. one open history row per allocation
    const history = await db.collection('did_assignment_history').find({}).sort({ did: 1 }).toArray();
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({ did: '+911140000001', did_id: did('+911140000001').did_id, app_id: 'app-bz', tenant_id: 'ten-1', workstation_id: 'ws-1', agency_id: 'ag-1', started_at: t1, started_by: { type: 'owner', id: 'owner-1' }, ended_at: null, source: 'migration' });
    expect(history[1]).toMatchObject({ did: '+911140000004', app_id: 'app-wa', tenant_id: null, workstation_id: null, ended_at: null });

    // 4. entitlements only for the Bizenly application, behaviour-preserving internal calls
    const ent = await db.collection('app_entitlements').find({}).toArray();
    expect(ent).toHaveLength(1);
    expect(ent[0]).toMatchObject({ _id: 'app-bz', workstation_management: 'owner', did_self_service: false, channels_total: 0, channels_committed: 0, allow_cross_workstation_internal_calls: true, version: 1, updated_by: 'migration' });

    // 5. workstations and agencies from the Bizenly tenants
    const ws = await db.collection('external_workstations').find({}).sort({ workstation_id: 1 }).toArray();
    expect(ws).toHaveLength(2);
    expect(ws[0]).toMatchObject({ app_id: 'app-bz', workstation_id: 'ws-1', agency_id: 'ag-1', tenant_id: 'ten-1', status: 'active', source: 'owner_mapping', display_name: 'Front desk', voice_account_id: 'va-1', version: 1, suspended_at: null });
    expect(ws[1]).toMatchObject({ workstation_id: 'ws-2', tenant_id: 'ten-2', status: 'suspended', voice_account_id: null, suspended_at: t1 });
    expect(ws[0]!._id).toMatch(UUID_RE);
    const agencies = await db.collection('external_agencies').find({}).toArray();
    expect(agencies).toHaveLength(1);
    expect(agencies[0]).toMatchObject({ app_id: 'app-bz', agency_id: 'ag-1', status: 'active', source: 'owner_mapping', version: 1 });

    // 6. nothing else was invented
    for (const c of ['did_reservations', 'did_release_jobs', 'did_quarantine_records', 'did_health_checks', 'channel_allocations', 'channel_reservations', 'resource_operations', 'integration_changes', 'integration_counters']) {
      expect(await db.collection(c).countDocuments()).toBe(0);
    }

    // 7. a second run changes nothing
    await db.collection('schema_migrations').deleteOne({ _id: ID as never });
    const once = await dump(store, WATCHED);
    expect((await migrate(store)).applied).toEqual([ID]);
    expect(await dump(store, WATCHED)).toEqual(once);
  });

  it('settles what an old release left behind while the backfills ran (assigned without allocation, open history without allocation)', async () => {
    store = await createEmptyTestStore();
    await migrate(store);
    const now = new Date();
    await store.db.collection('did_numbers').insertOne({ _id: '+911140008888', trunk_id: 't', enabled: true, created_at: now, updated_at: now, allocation_status: 'assigned', provider_status: 'active', version: 1 } as never);
    await store.db.collection('did_assignment_history').insertOne({ _id: '7c1f3a52-7d2a-4d8e-9a43-0f6d3b1c2e55', did: '+911140008888', did_id: null, app_id: 'a', tenant_id: null, workstation_id: null, agency_id: null, started_at: now, started_by: { type: 'owner', id: 'o' }, ended_at: null, ended_by: null, end_reason: null, release_job_id: null, replaces: null, replaced_by: null, billing_reconciled_at: null, source: 'migration' } as never);
    await store.db.collection('schema_migrations').deleteOne({ _id: ID as never });
    expect((await migrate(store)).applied).toEqual([ID]);
    expect(await store.db.collection('did_numbers').findOne({ _id: '+911140008888' as never })).toMatchObject({ allocation_status: 'available' });
    expect(await store.db.collection('did_assignment_history').countDocuments({ did: '+911140008888', ended_at: null })).toBe(0);
  });
});
