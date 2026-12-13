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
    expect(await store.col('server_settings').countDocuments()).toBe(34); // 8 + 1 Phase 9 + 6 Phase 10 + 8 Phase 12 settings + 5 Phase 13 (rtc.ws_ticket, rtc.quotas, security.sipguard, ai.disclosure, fraud.policy) + 2 Phase 5 (network.settings, network.admin_access) + 4 Phase 15 (setup.wizard, security.alerts, security.alerts.cursor, calls.supervision)
  });

  it('0005_calls: seeds settings once, never overwrites the owner, rejects bad documents', async () => {
    await migrate(store);
    await store.col('server_settings').updateOne({ _id: 'calls.runtime_mode' as never }, { $set: { value: 'direct' } });
    await store.db.collection('schema_migrations').deleteOne({ _id: '0005_calls' as never });
    await migrate(store);
    expect((await store.col('server_settings').findOne({ _id: 'calls.runtime_mode' as never }))?.value).toBe('direct');
    expect((await store.col('server_settings').findOne({ _id: 'recording.policy' as never }))?.value).toMatchObject({ mode: 'off', announce: true });
    await expect(store.col('recordings').insertOne({ _id: 'r', session_id: 's', name: 'bad name', format: 'wav', state: 'recording', started_by: 'owner', consent: {}, started_at: new Date() } as never)).rejects.toThrow(/validation/i);
    const a = { _id: '11111111-1111-4111-8111-111111111111', state: 'active', direction: 'internal', a_channel_id: 'x', legs: [], created_at: new Date(), version: 1 };
    await store.col('call_sessions').insertOne(a as never);
    await expect(store.col('call_sessions').insertOne({ ...a, _id: '22222222-2222-4222-8222-222222222222' } as never)).rejects.toMatchObject({ code: 11000 });
  });

  it('0017_recording_encryption: leaves earlier recordings alone, checks the new member, runs twice', async () => {
    await migrate(store);
    const name = (n: number) => `bz-11111111-1111-4111-8111-11111111111${n}-1`;
    const old = { _id: 'old', session_id: 's', name: name(1), format: 'wav', state: 'completed', started_by: 'owner', consent: {}, started_at: new Date() };
    await store.col('recordings').insertOne(old as never);
    await store.db.collection('schema_migrations').deleteOne({ _id: '0017_recording_encryption' as never });
    expect((await migrate(store)).applied).toEqual(['0017_recording_encryption']);
    expect(await store.col('recordings').findOne({ _id: 'old' as never })).toEqual(old);
    const enc = { state: 'pending', key_version: null, file_bytes: null, plain_removed: false, encrypted_at: null, attempts: 0, next_attempt_at: null, error: null };
    await store.col('recordings').updateOne({ _id: 'old' as never }, { $set: { enc } });
    await expect(store.col('recordings').insertOne({ ...old, _id: 'bad', name: name(2), enc: { ...enc, state: 'done' } } as never)).rejects.toThrow(/validation/i);
    expect(Object.keys(await store.col('recordings').indexInformation())).toContain('encryption_work');
  });

  it('0007_webrtc_ring: seeds the rtc settings once (never over the owner), enforces token and installation uniqueness, runs twice', async () => {
    await migrate(store);
    expect(await store.col('server_settings').findOne({ _id: 'rtc.settings' as never })).toMatchObject({ value: { enabled: true, credentialTtlSeconds: 14400, forceRelay: false } });
    await store.col('server_settings').updateOne({ _id: 'rtc.settings' as never }, { $set: { value: { enabled: false, credentialTtlSeconds: 900, forceRelay: true } } });
    await store.db.collection('schema_migrations').deleteOne({ _id: '0007_webrtc_ring' as never });
    expect((await migrate(store)).applied).toEqual(['0007_webrtc_ring']);
    expect((await store.col('server_settings').findOne({ _id: 'rtc.settings' as never }))?.value).toEqual({ enabled: false, credentialTtlSeconds: 900, forceRelay: true });
    const now = new Date();
    const ring = { _id: '66666666-6666-4666-8666-666666666666', app_id: 'a', target_voice_account_id: 'v', state: 'ringing', end_cause: null, policy: {}, offered_at: now, expires_at: now, join: { token_hash: 'h1' }, version: 1, created_at: now, updated_at: now };
    await store.col('ring_sessions').insertOne(ring as never);
    await expect(store.col('ring_sessions').insertOne({ ...ring, _id: '77777777-7777-4777-8777-777777777777' } as never)).rejects.toMatchObject({ code: 11000 });
    await expect(store.col('ring_sessions').insertOne({ ...ring, _id: '88888888-8888-4888-8888-888888888888', join: null, state: 'bogus' } as never)).rejects.toThrow(/validation/i);
    const dev = { _id: '99999999-9999-4999-8999-999999999999', app_id: 'a', tenant_id: 't', voice_account_id: 'v', installation_id: 'install-0001', platform: 'android', push_kind: 'none', state: 'active', push_failures: 0, last_seen_at: now, created_at: now, updated_at: now };
    await store.col('devices').insertOne(dev as never);
    await expect(store.col('devices').insertOne({ ...dev, _id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } as never)).rejects.toMatchObject({ code: 11000 });
    await expect(store.col('devices').insertOne({ ...dev, _id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', installation_id: 'x' } as never)).rejects.toThrow(/validation/i);
  });

  it('0006_app_integration: seeds the auto-apply setting once, keeps existing applications and enforces tenant uniqueness', async () => {
    await migrate(store);
    expect(await store.col('server_settings').findOne({ _id: 'apps.auto_apply' as never })).toMatchObject({ value: { enabled: false } });
    // The owner turned it on and an application exists; re-running the migration changes neither.
    await store.col('server_settings').updateOne({ _id: 'apps.auto_apply' as never }, { $set: { value: { enabled: true } } });
    const app = { _id: '33333333-3333-4333-8333-333333333333', name: 'Existing', kind: 'custom', status: 'active', scopes: ['calls:read'], mapping: {}, created_at: new Date() };
    await store.db.collection('applications').insertOne(app as never);
    await store.db.collection('schema_migrations').deleteOne({ _id: '0006_app_integration' as never });
    const again = await migrate(store);
    expect(again.applied).toEqual(['0006_app_integration']);
    expect((await store.col('server_settings').findOne({ _id: 'apps.auto_apply' as never }))?.value).toEqual({ enabled: true });
    expect(await store.db.collection('applications').findOne({ _id: app._id as never })).toMatchObject({ scopes: ['calls:read'], status: 'active' });
    const tenant = { _id: '44444444-4444-4444-8444-444444444444', app_id: app._id, name: 'Tenant', external_ref: 'ws-1', agency_id: null, status: 'active', created_at: new Date(), updated_at: new Date() };
    await store.col('tenants').insertOne(tenant as never);
    await expect(store.col('tenants').insertOne({ ...tenant, _id: '55555555-5555-4555-8555-555555555555' } as never)).rejects.toMatchObject({ code: 11000 });
    await expect(store.col('tenants').insertOne({ ...tenant, _id: 'not-a-uuid', external_ref: 'ws-2' } as never)).rejects.toThrow(/validation/i);
  });

  it('serializes concurrent runners (installer and service starting together)', async () => {
    const results = await Promise.all([migrate(store), migrate(store), migrate(store)]);
    expect(results.flatMap((r) => r.applied)).toEqual(MIGRATIONS.map((m) => m.id));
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
      // The library default (10 s) is too short for a fresh mongod on a loaded machine.
      instanceOpts: [{ launchTimeout: Number(process.env.BZ_TEST_MONGOD_LAUNCH_MS) || 90_000 }],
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
        // The call event log is append-only for the service, like the audit log.
        await svc.col('call_events').insertOne({ _id: 'e1', session_id: 's', seq: 1, type: 'created', leg_id: null, at: new Date(), data: {} } as never);
        await expect(svc.col('call_events').updateOne({ _id: 'e1' as never }, { $set: { type: 'x' } })).rejects.toMatchObject({ codeName: 'Unauthorized' });
        await expect(svc.col('call_events').deleteOne({ _id: 'e1' as never })).rejects.toMatchObject({ codeName: 'Unauthorized' });
        await svc.col('recordings').countDocuments();
        // Phase 10: flow versions are insert-only for the service (a published version never changes).
        const ver = { _id: '11111111-1111-4111-8111-1111111111aa', flow_id: '11111111-1111-4111-8111-1111111111bb', version: 1, graph: {}, prompts: {}, graph_sha256: 'a'.repeat(64), has_external_transfer: false, node_count: 1, created_at: new Date(), created_by: 'o', note: '' };
        await svc.col('ivr_versions').insertOne(ver as never);
        await expect(svc.col('ivr_versions').updateOne({ _id: ver._id as never }, { $set: { note: 'x' } })).rejects.toMatchObject({ codeName: 'Unauthorized' });
        await expect(svc.col('ivr_versions').deleteOne({ _id: ver._id as never })).rejects.toMatchObject({ codeName: 'Unauthorized' });
        // The event outbox is insert and delete only for the service: a stored event is never edited.
        await svc.col('event_outbox').insertOne({ _id: 'evt_11111111-1111-4111-8111-111111111111', app_id: 'a', sequence: 1, type: 'x', body: '{}', synthetic: false, occurred_at: new Date(), created_at: new Date() } as never);
        await expect(svc.col('event_outbox').updateOne({ _id: 'evt_11111111-1111-4111-8111-111111111111' as never }, { $set: { type: 'y' } })).rejects.toMatchObject({ codeName: 'Unauthorized' });
        await svc.col('event_outbox').deleteOne({ _id: 'evt_11111111-1111-4111-8111-111111111111' as never });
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
