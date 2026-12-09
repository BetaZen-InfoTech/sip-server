import { createAppContext, type AppContext } from '../../src/app-context';
import { loadConfig } from '../../src/config';
import { generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { selfTest } from '../../src/system/self-test';
import { createTestStore, type TestStore } from '../support/mongo-db';

const IP = '93.184.216.34';
const noDns = {
  async query(): Promise<string[]> {
    throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' });
  },
};

describe('self-test (installer check inside the service sandbox)', () => {
  let db: TestStore;
  let ctx: AppContext;
  const make = async (interfaceIps: () => string[]) =>
    createAppContext(loadConfig({ NODE_ENV: 'test', MONGODB_URI: 'mongodb://unused', BETAZEN_TLS_CERT_FILE: '/nonexistent/server.crt' }), {
      store: db,
      keyring: parseKeyring(generateKeyringJson()),
      dns: { transport: noDns, resolvers: [{ name: 'R1', ip: '1.1.1.1' }], interfaceIps },
    });

  beforeEach(async () => {
    db = await createTestStore();
  });
  afterEach(async () => db.close());

  it('passes on a healthy controller and reports every data source the panel reads', async () => {
    ctx = await make(() => [IP]);
    await ctx.apps.create({ name: 'Self-test app', kind: 'bizenly', mapping: { bizenlyApplicationId: 'x' } }, 'owner');
    const r = await selfTest(ctx);
    // systemctl exists only on Linux (the target); on a Windows/macOS dev box that check cannot pass.
    const failed = r.filter((x) => !x.ok && (process.platform === 'linux' || x.name !== 'service states'));
    expect(failed).toEqual([]);
    expect(r.map((x) => x.name)).toEqual(
      expect.arrayContaining(['database', 'domains & public ip', 'tls state', 'jobs', 'applications', 'setup status', 'audit chain']),
    );
    expect(r.find((x) => x.name === 'domains & public ip')!.detail).toBe(`public IPv4 ${IP}`);
  });

  it('a sandbox that refuses interface listing degrades to "not detected", never to a failure', async () => {
    ctx = await make(() => {
      throw Object.assign(new Error('uv_interface_addresses returned Unknown system error 97'), { code: 'ERR_SYSTEM_ERROR' });
    });
    const r = await selfTest(ctx);
    expect(r.find((x) => x.name === 'domains & public ip')).toEqual({ name: 'domains & public ip', ok: true, detail: 'public IPv4 not detected (enter it in Domains & SSL)' });
  });

  it('a database failure is reported as a failed check, not thrown', async () => {
    ctx = await make(() => [IP]);
    await db.close();
    const r = await selfTest(ctx);
    expect(r.find((x) => x.name === 'database')!.ok).toBe(false);
    expect(r.find((x) => x.name === 'jobs')!.ok).toBe(false);
    db = await createTestStore(); // afterEach closes a store
  });
});
