import { MongoStore } from './mongo';

/**
 * DEVELOPMENT ONLY: a real mongod started in-process as a single-node replica set (so
 * transactions work exactly as in production), for running the admin panel on a workstation
 * without installing MongoDB. Refused in production by loadConfig(). mongodb-memory-server is a
 * devDependency and is not shipped in the release bundle.
 */
export const DEV_MONGOD_VERSION = '8.0.40';

export async function openDevMongo(): Promise<MongoStore> {
  const { MongoMemoryReplSet } = (await import('mongodb-memory-server-core')) as typeof import('mongodb-memory-server-core');
  // launchTimeout: the library default (10 s) is too short on a loaded development machine (dev-only code path).
  const rs = await MongoMemoryReplSet.create({
    binary: { version: DEV_MONGOD_VERSION },
    instanceOpts: [{ launchTimeout: 50_000 }],
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  const store = await MongoStore.connect(rs.getUri(), { dbName: 'betazen_dev' });
  const close = store.close.bind(store);
  // Stopping the store also stops the throw-away server.
  (store as { close: () => Promise<void> }).close = async () => {
    await close();
    await rs.stop();
  };
  return store;
}
