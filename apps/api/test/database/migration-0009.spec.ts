import { MongoMemoryReplSet } from 'mongodb-memory-server-core';
import { MongoStore } from '../../src/database/mongo';
import { MIGRATIONS } from '../../src/database/migrations';
import { migrate } from '../../src/database/migrator';
import { appRolePrivileges, ensureAppRole } from '../../src/database/roles';
import { ALERT_RULE_DEFS } from '../../src/monitoring/model';
import { createEmptyTestStore, type TestStore } from '../support/mongo-db';

describe('0009_ops_billing', () => {
  let store: TestStore;
  beforeEach(async () => {
    store = await createEmptyTestStore();
    await migrate(store);
  });
  afterEach(async () => store.close());

  const redo = async () => {
    await store.db.collection('schema_migrations').deleteOne({ _id: '0009_ops_billing' as never });
    return migrate(store);
  };

  it('is registered and applies twice without changing anything', async () => {
    expect(MIGRATIONS.map((m) => m.id)).toContain('0009_ops_billing');
    const again = await redo();
    expect(again.applied).toEqual(['0009_ops_billing']);
    expect(await store.col('alert_rules').countDocuments()).toBe(ALERT_RULE_DEFS.length);
    const names = (await store.db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
    for (const n of ['metric_samples', 'alert_rules', 'alert_events', 'call_quality', 'rate_cards', 'usage_records', 'usage_ledger', 'invoices', 'billing_reconciliations', 'backup_jobs', 'restore_runs', 'release_manifests', 'update_runs', 'recovery_checks', 'opt_outs', 'compliance_requests', 'retention_runs']) {
      expect(names).toContain(n);
    }
  });

  it('seeds settings and rules once and never overwrites what the owner changed', async () => {
    const settings = (id: string) => store.col('server_settings').findOne({ _id: id as never });
    expect((await settings('billing.settings'))?.value).toMatchObject({ defaultCurrency: 'INR', taxBps: 0, provisionalGraceMin: 15, billsecToleranceS: 2 });
    expect((await settings('alerts.settings'))?.value).toMatchObject({ emailTo: null, maxEmailsPerHour: 20, quietHours: { enabled: false, tz: 'Asia/Kolkata' } });
    expect((await settings('backup.settings'))?.value).toMatchObject({ schedule: 'off', keepLast: 7, keepDays: 14 });
    expect((await settings('ops.maintenance'))?.value).toEqual({ active: false, kind: null, runId: null, since: null });
    expect(await settings('smtp.config')).toBeNull();

    await store.col('server_settings').updateOne({ _id: 'billing.settings' as never }, { $set: { 'value.taxBps': 1800 } });
    await store.col('alert_rules').updateOne({ _id: 'host.cpu' as never }, { $set: { warn: 0.5, enabled: false } });
    await redo();
    expect((await settings('billing.settings'))?.value).toMatchObject({ taxBps: 1800 });
    expect(await store.col('alert_rules').findOne({ _id: 'host.cpu' as never })).toMatchObject({ warn: 0.5, enabled: false, crit: 0.95 });
    // Seeds match the design: a few spot checks.
    expect(await store.col('alert_rules').findOne({ _id: 'tls.expiry' as never })).toMatchObject({ warn: 14 * 86400, crit: 3 * 86400, repeat_s: 86400 });
    expect(await store.col('alert_rules').findOne({ _id: 'service.down' as never })).toMatchObject({ warn: null, crit: 1, for_s: 60 });
  });

  it('rejects malformed documents and keeps the uniqueness rules', async () => {
    const at = new Date();
    await expect(store.col('usage_records').insertOne({ _id: 'bad id', kind: 'call_leg', source: 'runtime', occurred_at: at, period: '2026-12', quantity: 1, quantity_unit: 'second', status: 'final', rating_rev: 0, created_at: at, updated_at: at } as never)).rejects.toThrow(/validation/i);
    const good = { _id: 'leg:s1:c1', kind: 'call_leg', source: 'runtime', occurred_at: at, period: '2026-12', quantity: 5, quantity_unit: 'second', status: 'provisional', rating_rev: 0, flags: [], created_at: at, updated_at: at };
    await store.col('usage_records').insertOne(good as never);
    await expect(store.col('usage_records').insertOne(good as never)).rejects.toMatchObject({ code: 11000 });
    await expect(store.col('rate_cards').insertOne({ _id: '11111111-1111-4111-8111-111111111111', name: 'x', kind: 'price', scope_key: 'bad', currency: 'INR', version: 1, state: 'draft', rounding: { increment_s: 1, minimum_s: 0 }, rules: [], created_at: at, created_by: 'o' } as never)).rejects.toThrow(/validation/i);
    const card = { name: 'x', kind: 'price', scope_key: 'app:*', currency: 'INR', state: 'active', rounding: { increment_s: 1, minimum_s: 0 }, rules: [], created_at: at, created_by: 'o' };
    await store.col('rate_cards').insertOne({ _id: '11111111-1111-4111-8111-111111111111', version: 1, ...card } as never);
    // One active card per (kind, scope).
    await expect(store.col('rate_cards').insertOne({ _id: '22222222-2222-4222-8222-222222222222', version: 1, ...card, name: 'y' } as never)).rejects.toMatchObject({ code: 11000 });
    await expect(store.col('invoices').insertOne({ _id: '33333333-3333-4333-8333-333333333333', number: 'bad' } as never)).rejects.toThrow(/validation/i);
    // One open alert per dedupe key.
    const ev = { rule_id: 'host.cpu', dedupe_key: 'host.cpu|', labels: {}, state: 'firing', severity: 'warning', summary: 's', started_at: at, last_seen_at: at, notify_state: 'pending', notifications: [] };
    await store.col('alert_events').insertOne({ _id: '44444444-4444-4444-8444-444444444444', ...ev } as never);
    await expect(store.col('alert_events').insertOne({ _id: '55555555-5555-4555-8555-555555555555', ...ev } as never)).rejects.toMatchObject({ code: 11000 });
    await store.col('alert_events').insertOne({ _id: '66666666-6666-4666-8666-666666666666', ...ev, state: 'resolved' } as never);
    // Only one restore or update may be unfinished at a time.
    const run = { mode: 'restore', backup_id: 'bk-20261210T023000Z-a1b2c3', scope: ['database'], state: 'created', requested_by: 'o', created_at: at, updated_at: at, active_lock: true };
    await store.col('restore_runs').insertOne({ _id: '77777777-7777-4777-8777-777777777777', ...run } as never);
    await expect(store.col('restore_runs').insertOne({ _id: '88888888-8888-4888-8888-888888888888', ...run } as never)).rejects.toMatchObject({ code: 11000 });
    // Whole-number micro amounts above 2^31 are accepted (stored as double by the driver).
    await store.col('usage_ledger').insertOne({ _id: 'adj:1', side: 'price', entry_type: 'adjustment', kind: 'adjustment', period: '2026-12', currency: 'INR', amount_micros: 5_000_000_000, units: 0, created_at: at, created_by: 'o' } as never);
  });
});

describe('0009 role definition', () => {
  it('grants the ledger insert-only and covers every new collection', () => {
    const p = appRolePrivileges('d');
    const actions = (c: string) => p.find((x) => x.resource.collection === c)?.actions;
    expect(actions('usage_ledger')).toEqual(['find', 'insert']);
    expect(actions('retention_runs')).toEqual(['find', 'insert', 'update']);
    expect(actions('rate_cards')).toEqual(['find', 'insert', 'update', 'remove']);
    for (const c of ['metric_samples', 'alert_rules', 'alert_events', 'call_quality', 'usage_records', 'invoices', 'billing_reconciliations', 'backup_jobs', 'restore_runs', 'release_manifests', 'update_runs', 'recovery_checks', 'opt_outs', 'compliance_requests']) expect(actions(c)).toBeDefined();
  });
});

describe('0009 least-privilege rules for the service user', () => {
  let rs: MongoMemoryReplSet;
  beforeAll(async () => {
    rs = await MongoMemoryReplSet.create({
      binary: { version: process.env.BZ_TEST_MONGOD_VERSION || '8.0.40' },
      // The library default (10 s) is too short for a fresh mongod on a loaded machine.
      instanceOpts: [{ launchTimeout: Number(process.env.BZ_TEST_MONGOD_LAUNCH_MS) || 90_000 }],
      replSet: { count: 1, storageEngine: 'wiredTiger', auth: { enable: true, customRootName: 'bzroot', customRootPwd: 'root-test-password-0123456789' } },
    });
  }, 180_000);
  afterAll(async () => rs?.stop());

  it('the ledger is append-only and retention runs cannot be deleted', async () => {
    const host = rs.getUri().replace(/^mongodb:\/\//, '').split('/')[0]!.split('?')[0]!;
    const root = await MongoStore.connect(`mongodb://bzroot:root-test-password-0123456789@${host}/betazen_sip?authSource=admin&replicaSet=${rs.replSetOpts.name}`);
    await root.db.command({ createUser: 'betazen_admin', pwd: 'admin-test-password-0123456789', roles: [{ role: 'dbOwner', db: 'betazen_sip' }] });
    await root.close();
    const admin = await MongoStore.connect(`mongodb://betazen_admin:admin-test-password-0123456789@${host}/betazen_sip?replicaSet=${rs.replSetOpts.name}`);
    try {
      await migrate(admin);
      await ensureAppRole(admin.db, { name: 'betazen_api', password: 'service-test-password-0123456789' });
      const svc = await MongoStore.connect(`mongodb://betazen_api:service-test-password-0123456789@${host}/betazen_sip?replicaSet=${rs.replSetOpts.name}`);
      try {
        const entry = { _id: 'adj:x', side: 'price', entry_type: 'adjustment', kind: 'adjustment', period: '2026-12', currency: 'INR', amount_micros: 100, units: 0, created_at: new Date(), created_by: 'o' };
        await svc.col('usage_ledger').insertOne(entry as never);
        await expect(svc.col('usage_ledger').updateOne({ _id: 'adj:x' as never }, { $set: { amount_micros: 1 } })).rejects.toMatchObject({ codeName: 'Unauthorized' });
        await expect(svc.col('usage_ledger').deleteOne({ _id: 'adj:x' as never })).rejects.toMatchObject({ codeName: 'Unauthorized' });
        const run = { _id: '99999999-9999-4999-8999-999999999999', trigger: 'owner', policy: {}, counts: {}, started_at: new Date(), state: 'running' };
        await svc.col('retention_runs').insertOne(run as never);
        await svc.col('retention_runs').updateOne({ _id: run._id as never }, { $set: { state: 'completed' } });
        await expect(svc.col('retention_runs').deleteOne({ _id: run._id as never })).rejects.toMatchObject({ codeName: 'Unauthorized' });
        // Everything else new is ordinary read/write.
        await svc.col('metric_samples').updateOne({ _id: 'm:1' as never }, { $set: { at: new Date(), g: { a: 1 } } }, { upsert: true });
        await svc.col('usage_records').countDocuments();
      } finally {
        await svc.close();
      }
    } finally {
      await admin.close();
    }
  }, 180_000);
});
