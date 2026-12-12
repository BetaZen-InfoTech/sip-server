import { hardeningGauges } from '../../src/monitoring/hardening-gauges';
import { ALERT_RULE_DEFS } from '../../src/monitoring/model';
import { createEmptyTestStore, type TestStore } from '../support/mongo-db';

describe('hardening gauges', () => {
  let store: TestStore;
  const now = new Date('2026-12-10T10:00:00Z');
  const ago = (ms: number) => new Date(now.getTime() - ms);
  beforeAll(async () => {
    store = await createEmptyTestStore();
  });
  afterAll(() => store.close());

  it('produces only the gauges whose sources exist', async () => {
    const g = await hardeningGauges({ store, now: () => now });
    expect(g['fraud.refusals_1h']).toBe(0);
    expect(g['fraud.cuts_24h']).toBe(0);
    expect(g['sip.bans_active']).toBe(0);
    expect(g['ai.circuits_open']).toBeUndefined();
    expect(g['rtc.ws_auth_denied_1h']).toBeUndefined();
    expect(g['backup.offsite_pending_age']).toBeUndefined(); // off-site not configured
  });

  it('sip.bans_active ignores expired WebSocket lockouts', async () => {
    const col = store.col('security_bans' as never) as unknown as { insertMany(d: unknown[]): Promise<unknown>; deleteMany(f: unknown): Promise<unknown> };
    await col.insertMany([
      { _id: 'b1', ip: '1.1.1.1', source: 'ws_auth', state: 'active', until: ago(60_000) },
      { _id: 'b2', ip: '1.1.1.2', source: 'ws_auth', state: 'active', until: new Date(now.getTime() + 60_000) },
      { _id: 'b3', ip: '1.1.1.3', source: 'fail2ban', state: 'active', until: null },
    ]);
    expect((await hardeningGauges({ store, now: () => now }))['sip.bans_active']).toBe(2);
    await col.deleteMany({});
  });

  it('counts refusals and cuts inside their windows', async () => {
    const col = store.col('fraud_events' as never) as unknown as { insertMany(d: unknown[]): Promise<unknown> };
    await col.insertMany([
      { kind: 'refused', at: ago(60_000) },
      { kind: 'refused', at: ago(2 * 3_600_000) },
      { kind: 'cut', at: ago(3_600_000) },
      { kind: 'cut', at: ago(25 * 3_600_000) },
    ]);
    const g = await hardeningGauges({ store, now: () => now });
    expect(g['fraud.refusals_1h']).toBe(1);
    expect(g['fraud.cuts_24h']).toBe(1);
  });

  it('reports the age of the oldest held backup once off-site is configured', async () => {
    await (store.col('server_settings' as never) as unknown as { insertOne(d: unknown): Promise<unknown> }).insertOne({ _id: 'backup.offsite', value: {} });
    await (store.col('backup_jobs' as never) as unknown as { insertMany(d: unknown[]): Promise<unknown> }).insertMany([
      { _id: 'a', state: 'local_ok', offsite: { hold: true }, started_at: ago(7200_000), finished_at: ago(7200_000) },
      { _id: 'b', state: 'local_ok', offsite: { hold: true }, started_at: ago(3600_000), finished_at: ago(3600_000) },
      { _id: 'c', state: 'local_ok', offsite: { hold: false }, started_at: ago(99 * 3600_000), finished_at: ago(99 * 3600_000) },
    ]);
    const g = await hardeningGauges({ store, now: () => now });
    expect(g['backup.offsite_pending_age']).toBe(7200);
  });

  it('turns ws counters into an hourly delta and reports open circuits', async () => {
    let t = now.getTime();
    let total = 0;
    const deps = { store, now: () => new Date(t), aiCircuits: () => 2, wsAuth: () => ({ denied401: total, denied403: 0 }) };
    total = 5;
    expect((await hardeningGauges(deps))['rtc.ws_auth_denied_1h']).toBe(5);
    t += 30 * 60_000;
    total = 9;
    const g = await hardeningGauges(deps);
    expect(g['rtc.ws_auth_denied_1h']).toBe(9);
    expect(g['ai.circuits_open']).toBe(2);
    t += 40 * 60_000; // the first sample is now older than an hour
    total = 12;
    expect((await hardeningGauges(deps))['rtc.ws_auth_denied_1h']).toBe(12 - 5);
  });

  it('has an alert rule for every gauge', () => {
    const ids = ALERT_RULE_DEFS.map((r) => r.id);
    for (const id of ['fraud.refusals', 'fraud.spend_cut', 'sip.bans', 'sip.orphans', 'backup.offsite_pending', 'ai.circuit_open', 'rtc.ws_denied']) expect(ids).toContain(id);
  });
});
