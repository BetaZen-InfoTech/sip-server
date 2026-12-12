import { MIGRATIONS } from '../../src/database/migrations';
import { migrate } from '../../src/database/migrator';
import { appRolePrivileges } from '../../src/database/roles';
import { createEmptyTestStore, type TestStore } from '../support/mongo-db';

describe('0010_meta_apps', () => {
  let store: TestStore;
  beforeEach(async () => {
    store = await createEmptyTestStore();
    await migrate(store);
  });
  afterEach(async () => store.close());

  const redo = async () => {
    await store.db.collection('schema_migrations').deleteOne({ _id: '0010_meta_apps' as never });
    return migrate(store);
  };

  it('is registered after 0009 and applies twice without changing anything', async () => {
    const ids = MIGRATIONS.map((m) => m.id);
    expect(ids.indexOf('0010_meta_apps')).toBe(ids.indexOf('0009_ops_billing') + 1);
    const names = (await store.db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
    for (const n of ['meta_connections', 'meta_call_permissions', 'meta_permission_requests', 'meta_webhook_events', 'meta_call_links', 'meta_outbound_requests', 'app_profiles']) expect(names).toContain(n);
    const again = await redo();
    expect(again.applied).toEqual(['0010_meta_apps']);
  });

  it('creates the unique and TTL indexes the module relies on', async () => {
    const idx = async (c: string) => (await store.db.collection(c).indexes()).map((i) => ({ key: Object.keys(i.key).join(','), unique: !!i.unique, ttl: i.expireAfterSeconds }));
    const mc = await idx('meta_connections');
    for (const k of ['phone_number_id', 'business_number', 'hook_key', 'trunk_name']) expect(mc).toContainEqual({ key: k, unique: true, ttl: undefined });
    expect(await idx('meta_webhook_events')).toContainEqual({ key: 'received_at', unique: false, ttl: 8 * 86_400 });
    expect(await idx('meta_call_links')).toContainEqual({ key: 'created_at', unique: false, ttl: 90 * 86_400 });
    expect(await idx('meta_permission_requests')).toContainEqual({ key: 'created_at', unique: false, ttl: 35 * 86_400 });
    expect(await idx('meta_outbound_requests')).toContainEqual({ key: 'created_at', unique: false, ttl: 30 * 86_400 });
  });

  it('lets the trunk collection hold a WhatsApp trunk and still refuses an unknown operator', async () => {
    const base = { name: 'wa-0a1b2c3d', host: 'wa.meta.vc', port: 5061, enabled: false, auth_mode: 'meta', transport: 'tls', match_cidrs: [], codecs: ['alaw'], dtmf_mode: 'rfc4733', number_format: 'e164_noplus', max_channels: 5, created_at: new Date(), updated_at: new Date() };
    const trunks = store.db.collection('sip_trunks');
    await expect(trunks.insertOne({ _id: 'a' as never, operator: 'meta', ...base })).resolves.toBeDefined();
    await expect(trunks.insertOne({ _id: 'b' as never, operator: 'nonexistent', ...base, name: 'wa-other' })).rejects.toThrow();
  });

  it('backfills only missing tenant and voice account fields and never overwrites existing values', async () => {
    const t = store.db.collection('tenants');
    const now = new Date();
    await t.insertMany([
      { _id: '11111111-1111-4111-8111-111111111111' as never, app_id: 'app-bz', name: 'W1', status: 'active', external_ref: 'ws-1', created_at: now, updated_at: now },
      { _id: '22222222-2222-4222-8222-222222222222' as never, app_id: 'app-bz', name: 'W2', status: 'active', external_ref: 'ws-2', workstation_id: 'owner-chosen', agency_id: 'ag-1', created_at: now, updated_at: now },
    ] as never);
    await store.db.collection('applications').insertOne({ _id: 'app-bz' as never, name: 'B', kind: 'bizenly', status: 'active', mapping: {}, scopes: [], created_at: now, updated_at: now } as never).catch(() => undefined);
    await redo();
    const keep = await t.findOne({ _id: '22222222-2222-4222-8222-222222222222' as never });
    expect(keep).toMatchObject({ workstation_id: 'owner-chosen', agency_id: 'ag-1' });
    const bz = await t.findOne({ _id: '11111111-1111-4111-8111-111111111111' as never });
    expect(bz).toHaveProperty('workstation_id');
    await redo(); // idempotent
    expect(await t.findOne({ _id: '22222222-2222-4222-8222-222222222222' as never })).toMatchObject({ workstation_id: 'owner-chosen', agency_id: 'ag-1' });
  });

  it('gives the application role the collections it needs and never updates the webhook event log in place', () => {
    const p = appRolePrivileges('betazen_sip');
    const find = (c: string) => p.find((x) => (x.resource as { collection?: string }).collection === c)?.actions ?? [];
    expect(find('meta_webhook_events')).toEqual(expect.arrayContaining(['find', 'insert']));
    expect(find('meta_webhook_events')).not.toContain('update');
    expect(find('meta_connections')).toEqual(expect.arrayContaining(['find', 'insert', 'update', 'remove']));
  });
});
