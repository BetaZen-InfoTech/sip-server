import { MIGRATIONS } from '../../src/database/migrations';
import { migrate } from '../../src/database/migrator';
import { appRolePrivileges } from '../../src/database/roles';
import { createEmptyTestStore, type TestStore } from '../support/mongo-db';

describe('0013_setup_ops', () => {
  let store: TestStore;
  beforeEach(async () => { store = await createEmptyTestStore(); await migrate(store); });
  afterEach(async () => store.close());

  const NEW = ['setup_steps', 'discovery_snapshots', 'ssh_operations', 'webauthn_credentials', 'webauthn_challenges', 'security_alerts', 'configuration_drift', 'diagnostic_runs', 'supervision_sessions'];

  it('is registered and creates every collection', async () => {
    expect(MIGRATIONS.map((m) => m.id)).toContain('0013_setup_ops');
    const names = (await store.db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
    for (const n of NEW) expect(names).toContain(n);
  });

  it('applies twice without changing seeded values', async () => {
    const wiz = await store.col('server_settings').findOne({ _id: 'setup.wizard' as never });
    expect(wiz).not.toBeNull();
    await store.col('server_settings').updateOne({ _id: 'setup.wizard' as never }, { $set: { 'value.marker': 1 } } as never);
    await store.db.collection('schema_migrations').deleteOne({ _id: '0013_setup_ops' as never });
    const again = await migrate(store);
    expect(again.applied).toEqual(['0013_setup_ops']);
    const after = await store.col('server_settings').findOne({ _id: 'setup.wizard' as never });
    expect((after as unknown as { value: { marker?: number } }).value.marker).toBe(1);
  });

  it('allows only one active hardening run (partial unique index) and keeps schema validation', async () => {
    const idx = await store.db.collection('ssh_operations').indexes();
    const one = idx.find((i) => i.name === 'one_active_hardening');
    expect(one?.unique).toBe(true);
    expect(one?.partialFilterExpression).toEqual({ active: true });
    await expect(store.db.collection('ssh_operations').insertOne({ _id: 'x', kind: 'nonsense' } as never)).rejects.toMatchObject({ code: 121 });
  });

  it('app role cannot delete security alerts', () => {
    const p = appRolePrivileges('betazen_sip').find((x) => x.resource.collection === 'security_alerts');
    expect(p).toBeDefined();
    expect(p!.actions).not.toContain('remove');
  });
});
