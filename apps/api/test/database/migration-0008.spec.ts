import { migrate } from '../../src/database/migrator';
import { createEmptyTestStore, type TestStore } from '../support/mongo-db';

const NEW_COLLECTIONS = ['ivr_flows', 'ivr_versions', 'voice_prompts', 'did_routes', 'ivr_runs', 'ai_providers', 'ai_agents', 'ai_agent_versions', 'ai_sessions', 'translation_sessions', 'transcripts', 'transcript_segments', 'summaries', 'ai_usage_daily', 'ai_jobs', 'app_ai_policies'];

describe('migration 0008_ai_ivr', () => {
  let store: TestStore;
  beforeEach(async () => {
    store = await createEmptyTestStore();
    await migrate(store);
  });
  afterEach(async () => store.close());

  it('creates every collection and is idempotent on re-run', async () => {
    const names = (await store.db.listCollections().toArray()).map((c) => c.name);
    for (const n of NEW_COLLECTIONS) expect(names).toContain(n);
    await store.db.collection('schema_migrations').deleteOne({ _id: '0008_ai_ivr' as never });
    const again = await migrate(store);
    expect(again.applied).toContain('0008_ai_ivr');
    expect(await migrate(store)).toMatchObject({ applied: [] });
  });

  it('seeds the settings once and never overwrites the owner', async () => {
    const settings = store.col<{ _id: string; value: unknown }>('server_settings');
    for (const id of ['ivr.limits', 'ai.enabled', 'ai.limits', 'ai.compliance', 'ai.media', 'ai.transcription']) expect(await settings.findOne({ _id: id })).not.toBeNull();
    expect((await settings.findOne({ _id: 'ai.enabled' }))?.value).toBe(false);
    await settings.updateOne({ _id: 'ai.enabled' }, { $set: { value: true } });
    await store.db.collection('schema_migrations').deleteOne({ _id: '0008_ai_ivr' as never });
    await migrate(store);
    expect((await settings.findOne({ _id: 'ai.enabled' }))?.value).toBe(true);
  });

  it('validators reject bad documents; version numbers are unique per flow', async () => {
    const now = new Date();
    const flow = { _id: '11111111-1111-4111-8111-111111111111', name: 'Main', app_id: null, tenant_id: null, languages: ['en'], default_language: 'en', draft: {}, draft_rev: 1, draft_updated_at: now, published_version: null, archived_at: null, created_at: now, updated_at: now };
    await expect(store.col('ivr_flows').insertOne({ ...flow, name: 'x' } as never)).rejects.toThrow(/validation/i);
    await expect(store.col('ivr_flows').insertOne({ ...flow, draft_rev: 0 } as never)).rejects.toThrow(/validation/i);
    await store.col('ivr_flows').insertOne(flow as never);
    await expect(store.col('ivr_flows').insertOne({ ...flow, _id: '22222222-2222-4222-8222-222222222222' } as never)).rejects.toMatchObject({ code: 11000 });
    const ver = { _id: 'v1', flow_id: flow._id, version: 1, graph: {}, prompts: {}, graph_sha256: 'b'.repeat(64), has_external_transfer: false, node_count: 1, created_at: now, created_by: 'o', note: '' };
    await expect(store.col('ivr_versions').insertOne({ ...ver, graph_sha256: 'nothex' } as never)).rejects.toThrow(/validation/i);
    await store.col('ivr_versions').insertOne(ver as never);
    await expect(store.col('ivr_versions').insertOne({ ...ver, _id: 'v2' } as never)).rejects.toMatchObject({ code: 11000 });
  });

  it('adds the voice fields to call_sessions without breaking existing documents', async () => {
    const s = { _id: '11111111-1111-4111-8111-111111111111', state: 'active', direction: 'internal', a_channel_id: 'x', legs: [], created_at: new Date(), version: 1 };
    await store.col('call_sessions').insertOne(s as never);
    await expect(store.col('call_sessions').updateOne({ _id: s._id as never }, { $set: { mode: 'ivr', mode_ref: { kind: 'ivr', id: 'f', version: 1 }, aux_channels: ['bz-x-x1'] } })).resolves.toBeDefined();
  });
});
