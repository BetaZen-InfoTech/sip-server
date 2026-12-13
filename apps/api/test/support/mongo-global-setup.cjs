/**
 * Jest global setup: one real mongod (single-node replica set, so transactions behave exactly as
 * in production) for the whole run. Each test opens its own uniquely named database on it.
 * The binary is downloaded once by mongodb-memory-server and cached.
 */
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');

module.exports = async function globalSetup() {
  const rs = await MongoMemoryReplSet.create({
    binary: { version: process.env.BZ_TEST_MONGOD_VERSION || '8.0.40' },
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    // The library's default is 10 s, which a busy machine (several jest runs at once) does not always meet.
    instanceOpts: [{ launchTimeout: Number(process.env.BZ_TEST_MONGOD_LAUNCH_MS) || 90_000 }],
  });
  globalThis.__BZ_MONGO_RS__ = rs;
  process.env.BZ_TEST_MONGO_URI = rs.getUri();
};
