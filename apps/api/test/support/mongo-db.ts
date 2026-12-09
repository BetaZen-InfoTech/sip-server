import { randomUUID } from 'node:crypto';
import { MongoStore } from '../../src/database/mongo';
import { migrate } from '../../src/database/migrator';

/**
 * Test database: a fresh, uniquely named database on the real mongod started by the Jest global
 * setup (replica set, so production transactions run unchanged). Dropped on close.
 */
export type TestStore = MongoStore;

export function testMongoUri(): string {
  const uri = process.env.BZ_TEST_MONGO_URI;
  if (!uri) throw new Error('BZ_TEST_MONGO_URI is not set (jest globalSetup did not run)');
  return uri;
}

export async function createEmptyTestStore(): Promise<TestStore> {
  const store = await MongoStore.connect(testMongoUri(), { dbName: `t_${randomUUID().replace(/-/g, '').slice(0, 16)}` });
  const close = store.close.bind(store);
  (store as { close: () => Promise<void> }).close = async () => {
    await store.db.dropDatabase().catch(() => undefined);
    await close();
  };
  return store;
}

/** Fresh database with all migrations applied. */
export async function createTestStore(): Promise<TestStore> {
  const store = await createEmptyTestStore();
  await migrate(store);
  return store;
}
