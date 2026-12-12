import { MIGRATIONS } from '../../src/database/migrations';
import { migrate } from '../../src/database/migrator';
import { createEmptyTestStore, type TestStore } from '../support/mongo-db';

describe('0011_hardening', () => {
  let store: TestStore;
  beforeEach(async () => {
    store = await createEmptyTestStore();
  });
  afterEach(async () => {
    await store.close();
  });

  const setting = async (k: string) => (await store.col('server_settings').findOne({ _id: k as never })) as { value: Record<string, unknown> } | null;

  it('is registered after 0009 and creates the collections, indexes and seeds', async () => {
    const ids = MIGRATIONS.map((m) => m.id);
    expect(ids.indexOf('0011_hardening')).toBeGreaterThan(ids.indexOf('0009_ops_billing'));
    await migrate(store);
    const names = (await store.db.listCollections().toArray()).map((c) => c.name);
    for (const c of ['rtc_ws_tickets', 'turn_grants', 'fraud_limits', 'fraud_events', 'security_bans', 'ai_disclosure_templates']) expect(names).toContain(c);
    const idx = async (c: string) => (await store.db.collection(c).indexes()).map((i) => i.name);
    expect(await idx('rtc_ws_tickets')).toEqual(expect.arrayContaining(['ttl_1h', 'app_issued', 'subject_used']));
    expect(await idx('fraud_events')).toEqual(expect.arrayContaining(['ttl_90d', 'at_desc']));
    expect(await idx('security_bans')).toEqual(expect.arrayContaining(['ttl_released_180d', 'ip_state', 'ttl_ws_auth_until']));
    expect(await idx('ai_disclosure_templates')).toEqual(expect.arrayContaining(['name_version']));
    expect((await setting('rtc.ws_ticket'))!.value).toMatchObject({ mode: 'enforce', ttlSeconds: 60 });
    expect((await setting('rtc.quotas'))!.value).toMatchObject({ perAppPerHour: 1200 });
    expect((await setting('security.sipguard'))!.value).toMatchObject({ maxRetry: 5 });
    expect((await setting('ai.disclosure'))!.value).toEqual({ requireTemplateForApps: true });
    const fp = (await setting('fraud.policy'))!.value as { international: string; blockedPrefixes: string[]; internationalAllow: string[] };
    expect(fp.international).toBe('block');
    expect(fp.blockedPrefixes).toContain('+979');
    const t = await store.col('ai_disclosure_templates').find({}).toArray();
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ state: 'draft', version: 1, name: 'Standard AI disclosure' });
  });

  it('is idempotent and never overwrites what the owner changed', async () => {
    await migrate(store);
    await store.col('server_settings').updateOne({ _id: 'fraud.policy' as never }, { $set: { 'value.international': 'allow_listed' } });
    await store.col('ai_disclosure_templates').updateOne({}, { $set: { state: 'approved' } });
    await store.col('schema_migrations').deleteOne({ _id: '0011_hardening' as never });
    const again = await migrate(store);
    expect(again.applied).toEqual(['0011_hardening']);
    expect(((await setting('fraud.policy'))!.value as { international: string }).international).toBe('allow_listed');
    expect(await store.col('ai_disclosure_templates').countDocuments()).toBe(1);
    expect(await store.col('ai_disclosure_templates').countDocuments({ state: 'approved' })).toBe(1);
  });

  it('on an upgrade, international prefixes the owner already allowed are kept (calls that worked keep working)', async () => {
    const ids = MIGRATIONS.map((m) => m.id);
    const before = MIGRATIONS.slice(0, ids.indexOf('0011_hardening'));
    // apply everything before 0011 by hand, then seed an endpoint and a policy with international prefixes
    for (const m of before) await m.up(store.db);
    await store.col('sip_endpoints').insertOne({ _id: 'e1', username: 'ukphone', extension: '1010', display_name: 'UK', codecs: ['ulaw'], max_contacts: 1, enabled: true, secret_id: 's', allowed_prefixes: ['+91', '+44'], created_at: new Date(), updated_at: new Date() } as never);
    await MIGRATIONS[ids.indexOf('0011_hardening')]!.up(store.db);
    const fp = (await setting('fraud.policy'))!.value as { international: string; internationalAllow: string[] };
    expect(fp.international).toBe('allow_listed');
    expect(fp.internationalAllow).toEqual(['+44']);
  });

  it('the validators reject bad documents', async () => {
    await migrate(store);
    await expect(store.col('security_bans').insertOne({ _id: 'x', ip: '1.2.3.4', source: 'nope', state: 'active', banned_at: new Date() } as never)).rejects.toThrow();
    await expect(store.col('fraud_limits').insertOne({ _id: 'bogus', kind: 'endpoint', updated_at: new Date(), updated_by: 'x' } as never)).rejects.toThrow();
  });

  it('adds prompts to the backup validators without breaking the existing values', async () => {
    await migrate(store);
    const info = (await store.db.listCollections({ name: 'backup_jobs' }).toArray())[0] as { options?: { validator?: { $jsonSchema?: { properties?: { components?: { items?: { properties?: { name?: { enum?: string[] } } } } } } } } };
    const en = info.options?.validator?.$jsonSchema?.properties?.components?.items?.properties?.name?.enum ?? [];
    expect(en).toEqual(expect.arrayContaining(['database', 'config', 'asterisk', 'recordings', 'prompts']));
  });
  it('on an upgrade with published application agents, the disclosure rule starts off so their calls keep working', async () => {
    const ids = MIGRATIONS.map((m) => m.id);
    for (const m of MIGRATIONS.slice(0, ids.indexOf('0011_hardening'))) await m.up(store.db);
    await store.col('ai_agents').insertOne({ _id: 'a1', app_id: 'app-1', kind: 'agent', name: 'Support' } as never, { bypassDocumentValidation: true });
    await MIGRATIONS[ids.indexOf('0011_hardening')]!.up(store.db);
    expect((await setting('ai.disclosure'))!.value).toEqual({ requireTemplateForApps: false });
  });
});
