import { randomUUID } from 'node:crypto';
import type { Db, Document } from 'mongodb';
import { MongoStore } from '../../src/database/mongo';
import { migrate } from '../../src/database/migrator';
import { fileCleanups } from './harness-registry';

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

interface PoolRow {
  _id: string;
  state: 'free' | 'used';
  /** Collections, options and indexes right after migrate(); a database whose structure a test changed is not reused. */
  schema: string;
  /** Documents migrate() wrote, per collection. */
  seed: { c: string; docs: Document[] }[];
}

/** Collections (with options) and their indexes, in a stable order. */
async function schemaOf(db: Db): Promise<{ names: string[]; schema: string }> {
  const infos = (await db.listCollections({}, { nameOnly: false }).toArray()).filter((c) => !c.name.startsWith('system.')).sort((x, y) => (x.name < y.name ? -1 : 1));
  const parts = await Promise.all(
    infos.map(async (c) => [c.name, c.type, c.options ?? {}, c.type === 'view' ? [] : (await db.collection(c.name).indexes()).sort((x, y) => (String(x.name) < String(y.name) ? -1 : 1))]),
  );
  return { names: infos.filter((c) => c.type !== 'view').map((c) => c.name), schema: JSON.stringify(parts) };
}

let pool: Promise<MongoStore> | undefined;
/** The pool registry's own connection, shared by the tests of one file and closed by leak-guard. */
function poolStore(): Promise<MongoStore> {
  if (!pool) {
    const p = MongoStore.connect(testMongoUri(), { dbName: 'bz_test_pool' });
    pool = p;
    fileCleanups.add(async () => {
      pool = undefined;
      await (await p).close();
    });
    p.catch(() => { if (pool === p) pool = undefined; });
  }
  return pool;
}

/** Puts a used database back to its state right after migrate(), or drops it when its structure changed. */
async function release(admin: MongoStore, row: PoolRow): Promise<void> {
  const db = admin.client.db(row._id);
  const rows = admin.db.collection<PoolRow>('databases');
  const now = await schemaOf(db);
  if (now.schema !== row.schema) {
    await rows.deleteOne({ _id: row._id });
    await db.dropDatabase();
    return;
  }
  await Promise.all(now.names.map((c) => db.collection(c).deleteMany({})));
  for (const { c, docs } of row.seed) await db.collection(c).insertMany(docs, { bypassDocumentValidation: true });
  await rows.updateOne({ _id: row._id }, { $set: { state: 'free' } });
}

/**
 * Database with all migrations applied. Creating one costs hundreds of collection and index files,
 * which takes minutes on a loaded machine, so databases are reused for the whole jest run: close()
 * removes every document, writes back what migrate() had written and marks the database free. A test
 * that dies before close() leaves its database marked as used, and nobody gets it again.
 * BZ_TEST_FULL_MIGRATE=1 creates and migrates a new database every time.
 */
export async function createTestStore(): Promise<TestStore> {
  if (process.env.BZ_TEST_FULL_MIGRATE === '1') return createFullyMigratedTestStore();
  const admin = await poolStore();
  const rows = admin.db.collection<PoolRow>('databases');
  let row = await rows.findOneAndUpdate({ state: 'free' }, { $set: { state: 'used' } }, { returnDocument: 'after' });
  const store = await MongoStore.connect(testMongoUri(), { dbName: row?._id ?? `t_${randomUUID().replace(/-/g, '').slice(0, 16)}` });
  if (!row) {
    try {
      await migrate(store);
      const { names, schema } = await schemaOf(store.db);
      const seed: PoolRow['seed'] = [];
      for (const c of names) {
        const docs = await store.db.collection(c).find({}).toArray();
        if (docs.length) seed.push({ c, docs });
      }
      row = { _id: store.db.databaseName, state: 'used', schema, seed };
      await rows.insertOne(row);
    } catch (err) {
      await store.close().catch(() => undefined);
      throw err;
    }
  }
  const used = row;
  const close = store.close.bind(store);
  let closing: Promise<void> | undefined;
  (store as { close: () => Promise<void> }).close = () =>
    (closing ??= (async () => {
      await close(); // first, so nothing of this test can write after the reset
      await release(await poolStore(), used);
    })());
  return store;
}

/** New database built by really running every migration (reference for test-store-pool.spec.ts). */
export async function createFullyMigratedTestStore(): Promise<TestStore> {
  const store = await createEmptyTestStore();
  try {
    await migrate(store);
  } catch (err) {
    await store.close().catch(() => undefined);
    throw err;
  }
  return store;
}
