import { MIGRATIONS } from '../../src/database/migrations';
import { migrate } from '../../src/database/migrator';
import { createEmptyTestStore, type TestStore } from '../support/mongo-db';

describe('0014_did_routing', () => {
  let store: TestStore;
  beforeEach(async () => { store = await createEmptyTestStore(); await migrate(store); });
  afterEach(async () => store.close());

  it('is registered, creates did_routing with a strict validator and re-applies without touching data', async () => {
    expect(MIGRATIONS.map((m) => m.id)).toContain('0014_did_routing');
    const names = (await store.db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
    expect(names).toContain('did_routing');
    const now = new Date();
    await store.col('did_routing').insertOne({ _id: '+911140000001', schedule: null, fallback: { after_sec: 20, on_busy: { kind: 'reject' }, on_no_answer: null, on_offline: null }, updated_at: now, updated_by: 'o' } as never);
    await expect(store.col('did_routing').insertOne({ _id: 'nope', schedule: null, fallback: null, updated_at: now, updated_by: 'o' } as never)).rejects.toThrow();
    await expect(store.col('did_routing').insertOne({ _id: '+911140000002', schedule: null, fallback: { after_sec: 2 }, updated_at: now, updated_by: 'o' } as never)).rejects.toThrow();
    await store.db.collection('schema_migrations').deleteOne({ _id: '0014_did_routing' as never });
    expect((await migrate(store)).applied).toEqual(['0014_did_routing']);
    expect(await store.col('did_routing').countDocuments()).toBe(1);
  });
});
