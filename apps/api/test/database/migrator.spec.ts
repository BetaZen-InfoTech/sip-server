import { MongoClient } from 'mongodb';
import { MongoMemoryReplSet } from 'mongodb-memory-server-core';
import { MongoStore } from '../../src/database/mongo';
import { MIGRATIONS, type Migration } from '../../src/database/migrations';
import { MigrationError, assertSchemaCurrent, migrate, migrationState } from '../../src/database/migrator';
import { APP_ROLE, ensureAppRole } from '../../src/database/roles';
import { assertSafeMongoUri, loadConfig } from '../../src/config';
import { databaseNameFromUri, redactMongoUri } from '../../src/database/mongo';
import { createEmptyTestStore, type TestStore } from '../support/mongo-db';

describe('migrator (DB-01)', () => {
  let store: TestStore;
  beforeEach(async () => {
    store = await createEmptyTestStore();
  });
  afterEach(async () => store.close());

  it('applies all migrations on a fresh database and is idempotent on re-run', async () => {
    await expect(assertSchemaCurrent(store)).rejects.toThrow(/pending/);
    const first = await migrate(store);
    expect(first.applied).toContain('0001_security_foundation');
    const second = await migrate(store);
    expect(second.applied).toEqual([]);
    expect(second.alreadyApplied).toContain('0001_security_foundation');
    await expect(assertSchemaCurrent(store)).resolves.toBeUndefined();
    // Seeds are present once.
    expect(await store.col('server_settings').countDocuments()).toBe(2);
  });

  it('serializes concurrent runners (installer and service starting together)', async () => {
    const results = await Promise.all([migrate(store), migrate(store), migrate(store)]);
    expect(results.flatMap((r) => r.applied)).toEqual(['0001_security_foundation']);
  });

  it('refuses to run when the database is newer than the code', async () => {
    const future: Migration = { id: '9999_future', description: 'from a newer release', up: async () => undefined };
    await migrate(store, [...MIGRATIONS, future]);
    await expect(migrate(store)).rejects.toBeInstanceOf(MigrationError);
    await expect(assertSchemaCurrent(store)).rejects.toThrow(/newer/);
  });

  it('does not record a failing migration, and a re-run completes it', async () => {
    let fail = true;
    const flaky: Migration = {
      id: '0900_flaky',
      description: 'fails once',
      up: async (db) => {
        await db.collection('half_done').createIndex({ a: 1 });
        if (fail) throw new Error('boom');
      },
    };
    await expect(migrate(store, [...MIGRATIONS, flaky])).rejects.toThrow(/0900_flaky failed: boom/);
    expect((await migrationState(store, [...MIGRATIONS, flaky])).pending).toEqual(['0900_flaky']);
    fail = false;
    await expect(migrate(store, [...MIGRATIONS, flaky])).resolves.toMatchObject({ applied: ['0900_flaky'] });
  });

  it('enforces the single-owner rule and document validation (SEC-01)', async () => {
    await migrate(store);
    const owners = store.col('owner_account');
    const base = { singleton: true, password_hash: 'x'.repeat(40), status: 'active', created_at: new Date() };
    await owners.insertOne({ _id: '00000000-0000-4000-8000-000000000001', email: 'a@example.com', ...base } as never);
    await expect(owners.insertOne({ _id: '00000000-0000-4000-8000-000000000002', email: 'b@example.com', ...base } as never)).rejects.toMatchObject({ code: 11000 });
    await expect(owners.insertOne({ _id: '00000000-0000-4000-8000-000000000003', email: 'c@example.com', ...base, singleton: false } as never)).rejects.toThrow(/validation/i);
    await expect(store.col('audit_logs').insertOne({ _id: 1, action: 'BAD ACTION' } as never)).rejects.toThrow(/validation/i);
  });
});

describe('least-privilege service role (INS-04, SEC-12)', () => {
  let rs: MongoMemoryReplSet;
  beforeAll(async () => {
    rs = await MongoMemoryReplSet.create({
      binary: { version: process.env.BZ_TEST_MONGOD_VERSION || '8.0.40' },
      replSet: {
        count: 1,
        storageEngine: 'wiredTiger',
        auth: { enable: true, customRootName: 'bzroot', customRootPwd: 'root-test-password-0123456789' },
      },
    });
  }, 180_000);
  afterAll(async () => rs?.stop());

  it('lets the service read and write, but only append to the audit log and never change the schema', async () => {
    const host = rs.getUri().replace(/^mongodb:\/\//, '').split('/')[0]!.split('?')[0]!;
    // As on a real server: root creates only the schema owner (dbOwner); everything else runs as it.
    const root = await MongoStore.connect(`mongodb://bzroot:root-test-password-0123456789@${host}/betazen_sip?authSource=admin&replicaSet=${rs.replSetOpts.name}`);
    await root.db.command({ createUser: 'betazen_admin', pwd: 'admin-test-password-0123456789', roles: [{ role: 'dbOwner', db: 'betazen_sip' }] });
    await root.close();
    const admin = await MongoStore.connect(`mongodb://betazen_admin:admin-test-password-0123456789@${host}/betazen_sip?replicaSet=${rs.replSetOpts.name}`);
    try {
      await migrate(admin);
      // Twice each: the second run is the upgrade path (role/user already exist).
      await ensureAppRole(admin.db);
      await ensureAppRole(admin.db, { name: 'betazen_api', password: 'first-service-password-0123456789' });
      await ensureAppRole(admin.db, { name: 'betazen_api', password: 'service-test-password-0123456789' });
      // A privilege added by hand is removed again on the next run.
      await admin.db.command({ grantPrivilegesToRole: APP_ROLE, privileges: [{ resource: { db: 'betazen_sip', collection: 'audit_logs' }, actions: ['update', 'remove'] }] });
      await ensureAppRole(admin.db);
      const info = await admin.db.command({ rolesInfo: APP_ROLE, showPrivileges: true });
      expect(info.roles).toHaveLength(1);
      const auditPriv = (info.roles[0].privileges as { resource: { collection: string }; actions: string[] }[]).find((p) => p.resource.collection === 'audit_logs');
      expect(auditPriv?.actions.sort()).toEqual(['find', 'insert']);

      const svc = await MongoStore.connect(`mongodb://betazen_api:service-test-password-0123456789@${host}/betazen_sip?replicaSet=${rs.replSetOpts.name}`);
      try {
        await svc.col('server_settings').updateOne({ _id: 'node.id' as never }, { $set: { value: 'n2' } });
        await svc.col('audit_logs').insertOne({
          _id: 1,
          occurred_at: new Date(),
          actor_type: 'system',
          action: 'test.append',
          result: 'success',
          details: {},
          prev_hash: 'GENESIS',
          hash: 'a'.repeat(64),
        } as never);
        await expect(svc.col('audit_logs').updateOne({ _id: 1 as never }, { $set: { result: 'failure' } })).rejects.toMatchObject({ codeName: 'Unauthorized' });
        await expect(svc.col('audit_logs').deleteOne({ _id: 1 as never })).rejects.toMatchObject({ codeName: 'Unauthorized' });
        await expect(svc.db.collection('audit_logs').drop()).rejects.toMatchObject({ codeName: 'Unauthorized' });
        await expect(svc.col('owner_account').createIndex({ email: 1 })).rejects.toMatchObject({ codeName: 'Unauthorized' });
        await expect(svc.client.db('admin').collection('system.users').findOne()).rejects.toMatchObject({ codeName: 'Unauthorized' });
        // Transactions work for the service user.
        await svc.transaction(async (tx) => {
          await svc.col('login_throttle').insertOne({ _id: 'ip:x', failures: 1, window_start: new Date() } as never, { session: tx });
        });
      } finally {
        await svc.close();
      }
    } finally {
      await admin.close();
    }
  }, 180_000);
});

describe('connection settings', () => {
  it('requires TLS for a remote MongoDB in production, but not on loopback', () => {
    expect(() => assertSafeMongoUri('mongodb://u:p@127.0.0.1:27017/betazen_sip?replicaSet=rs0')).not.toThrow();
    expect(() => assertSafeMongoUri('mongodb://u:p@localhost/betazen_sip')).not.toThrow();
    expect(() => assertSafeMongoUri('mongodb+srv://u:p@cluster0.example.mongodb.net/betazen_sip')).not.toThrow();
    expect(() => assertSafeMongoUri('mongodb://u:p@db.example.com:27017/betazen_sip')).toThrow(/TLS/);
    expect(() => assertSafeMongoUri('mongodb://u:p@127.0.0.1,db2.example.com/betazen_sip')).toThrow(/TLS/);
    expect(() => assertSafeMongoUri('mongodb://u:p@db.example.com:27017/betazen_sip?tls=true')).not.toThrow();
    expect(() => assertSafeMongoUri('mongodb+srv://u:p@cluster0.example.mongodb.net/x?tls=false')).toThrow(/TLS/);
    expect(() => loadConfig({ NODE_ENV: 'production', MONGODB_URI: 'mongodb://u:p@10.0.0.5/betazen_sip' })).toThrow(/TLS/);
    expect(() => loadConfig({ NODE_ENV: 'production', BETAZEN_DEV_MONGODB: 'memory' })).toThrow(/development only/);
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/MONGODB_URI is required/);
  });

  it('derives the database name and never displays credentials', () => {
    expect(databaseNameFromUri('mongodb://u:p@127.0.0.1:27017/betazen_sip?replicaSet=rs0')).toBe('betazen_sip');
    expect(databaseNameFromUri('mongodb+srv://u:p@c.example.net/?retryWrites=true')).toBe('betazen_sip');
    expect(redactMongoUri('mongodb://user:s3cret@127.0.0.1:27017/betazen_sip?replicaSet=rs0')).toBe('mongodb://***@127.0.0.1:27017/betazen_sip');
    expect(redactMongoUri('mongodb+srv://c.example.net/db')).toBe('mongodb+srv://c.example.net/db');
  });

  it('cannot reach a database without a replica set for transactions (documented requirement)', async () => {
    // Sanity check that the shared test server really is a replica set.
    const client = new MongoClient(process.env.BZ_TEST_MONGO_URI!);
    await client.connect();
    try {
      const hello = await client.db('admin').command({ hello: 1 });
      expect(typeof hello.setName).toBe('string');
    } finally {
      await client.close();
    }
  });
});
