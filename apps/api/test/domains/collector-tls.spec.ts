import { MetricsCollector, type CollectorDeps } from '../../src/monitoring/collector';
import { createTestStore, type TestStore } from '../support/mongo-db';

describe('collector tls block covers every enabled role host on its own port', () => {
  let db: TestStore;
  beforeEach(async () => {
    db = await createTestStore();
  }, 240_000);
  afterEach(async () => db.close());

  async function run(hosts: Array<{ role: string; fqdn: string; enabled: boolean }>, probe: (h: string, port?: number, match?: boolean) => Promise<number | null>, runtimeEnv?: string) {
    const now = new Date('2026-01-01T00:00:00Z');
    if (hosts.length) await db.col('domain_hosts').insertMany(hosts.map((h) => ({ _id: h.role, ...h, dns_status: 'ok', updated_at: now })) as never);
    await db.col('server_settings').insertOne({ _id: 'domains.active', value: { adminHost: 'sip-admin.example.com', apiHost: 'sip-api.example.com' }, updated_at: now, updated_by: 'test' } as never);
    const c = new MetricsCollector({
      store: db,
      config: { BETAZEN_MONGODB_MODE: 'local', BETAZEN_RUNTIME_ENV_FILE: runtimeEnv } as never,
      calls: {} as never,
      cdr: {} as never,
      now: () => now,
      log: () => undefined,
      probeTls: probe,
      services: async () => ({}),
    } as CollectorDeps);
    const snap = await c.tick();
    return snap!.g;
  }

  it('probes sip-admin/api, rtc, sip-events, sip-media on 443, sip and sip-meta on 5061, and skips what is not configured', async () => {
    const calls: Array<[string, number | undefined, boolean | undefined]> = [];
    const g = await run(
      [
        { role: 'sip-admin', fqdn: 'sip-admin.example.com', enabled: true },
        { role: 'sip-api', fqdn: 'sip-api.example.com', enabled: true },
        { role: 'rtc', fqdn: 'rtc.example.com', enabled: true },
        { role: 'sip', fqdn: 'sip.example.com', enabled: true },
        { role: 'sip-meta', fqdn: 'sip-meta.example.com', enabled: false },
        { role: 'turn', fqdn: 'turn.example.com', enabled: true },
        { role: 'sip-media', fqdn: 'sip-media.example.com', enabled: true },
      ],
      async (h, port, match) => {
        calls.push([h, port, match]);
        return h === 'sip-media.example.com' ? null : 86_400 * 30; // sip-media: no certificate for that name
      },
    );
    expect(g['tls.sip-admin.example.com.expiry_s']).toBe(86_400 * 30);
    expect(g['tls.rtc.example.com.expiry_s']).toBe(86_400 * 30);
    expect(g['tls.sip.example.com.expiry_s']).toBe(86_400 * 30);
    expect(g['tls.sip-media.example.com.expiry_s']).toBeUndefined();
    expect(g['tls.sip-meta.example.com.expiry_s']).toBeUndefined(); // disabled
    expect(g['tls.turn.example.com.expiry_s']).toBeUndefined(); // turn service not installed
    expect(calls).toContainEqual(['rtc.example.com', 443, true]);
    expect(calls).toContainEqual(['sip.example.com', 5061, true]);
    expect(calls.map((c) => c[0])).not.toContain('turn.example.com');
    expect(calls.map((c) => c[0])).not.toContain('sip-meta.example.com');
  });

  it('a server without any role host document reports only the admin and api hosts, as before', async () => {
    const calls: string[] = [];
    const g = await run([], async (h) => (calls.push(h), 1000));
    expect(calls.sort()).toEqual(['sip-admin.example.com', 'sip-api.example.com']);
    expect(Object.keys(g).filter((k) => k.startsWith('tls.') && k.endsWith('expiry_s')).sort()).toEqual(['tls.sip-admin.example.com.expiry_s', 'tls.sip-api.example.com.expiry_s']);
  });

  it('probes role hosts at most every 10 minutes and keeps the countdown between probes; admin and api hosts every sample', async () => {
    let nowMs = Date.parse('2026-01-01T00:00:00Z');
    const t0 = new Date(nowMs);
    await db.col('domain_hosts').insertMany(
      [
        { role: 'sip-admin', fqdn: 'sip-admin.example.com', enabled: true },
        { role: 'rtc', fqdn: 'rtc.example.com', enabled: true },
        { role: 'sip', fqdn: 'sip.example.com', enabled: true },
        { role: 'sip-media', fqdn: 'sip-media.example.com', enabled: true },
      ].map((h) => ({ _id: h.role, ...h, dns_status: 'ok', updated_at: t0 })) as never,
    );
    await db.col('server_settings').insertOne({ _id: 'domains.active', value: { adminHost: 'sip-admin.example.com', apiHost: null }, updated_at: t0, updated_by: 'test' } as never);
    const calls: string[] = [];
    const c = new MetricsCollector({
      store: db,
      config: { BETAZEN_MONGODB_MODE: 'local' } as never,
      calls: {} as never,
      cdr: {} as never,
      now: () => new Date(nowMs),
      log: () => undefined,
      probeTls: async (h: string, port?: number) => (calls.push(`${h}:${port ?? 443}`), h === 'sip-media.example.com' ? null : 86_400 * 30),
      services: async () => ({}),
    } as CollectorDeps);
    const key = 'tls.rtc.example.com.expiry_s';
    let g = (await c.tick())!.g;
    expect(g[key]).toBe(86_400 * 30);
    expect(calls.filter((x) => x.startsWith('rtc.'))).toHaveLength(1);
    // 15 s later: role hosts come from the cache, the admin host is probed again.
    calls.length = 0;
    nowMs += 15_000;
    g = (await c.tick())!.g;
    expect(calls).toEqual(['sip-admin.example.com:443']);
    expect(g[key]).toBe(86_400 * 30 - 15);
    expect(g['tls.sip.example.com.expiry_s']).toBe(86_400 * 30 - 15);
    expect(g['tls.sip-media.example.com.expiry_s']).toBeUndefined(); // "no certificate" is cached too
    // 10 minutes after the first probe: probed again.
    calls.length = 0;
    nowMs += 600_000;
    g = (await c.tick())!.g;
    expect(calls.sort()).toEqual(['rtc.example.com:443', 'sip-admin.example.com:443', 'sip-media.example.com:443', 'sip.example.com:5061']);
    expect(g[key]).toBe(86_400 * 30);
  });
});
