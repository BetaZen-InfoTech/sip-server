import { SpendWatcher } from '../../src/security/fraud/spend';
import { DEFAULT_FRAUD_POLICY } from '../../src/security/security-model';
import type { ActiveSessionSnapshot } from '../../src/security/fraud/contracts';

describe('SpendWatcher: transfer legs of IVR and AI calls', () => {
  const now = new Date('2030-06-01T10:00:00Z');
  const snap = (id: string, direction: 'inbound' | 'outbound'): ActiveSessionSnapshot => ({ _id: id, app_id: null, direction, trunk_name: 'jio-main', endpoint_usernames: [], to: '+919876543210', answered_at: new Date(now.getTime() - 120_000) });

  it('ends an inbound call whose external transfer leg is over the global cap, and leaves outbound ones counted once', async () => {
    const terminated: string[] = [];
    const inserted: unknown[] = [];
    const w = new SpendWatcher({
      store: { col: () => ({ insertOne: async (x: unknown) => inserted.push(x) }) } as never,
      audit: { append: async () => undefined } as never,
      now: () => now,
      tracker: { ensureFresh: async () => undefined, spentGlobal: () => 0, spentApp: () => 0, spentEndpoint: () => 0, noteRunning: () => undefined } as never,
      simulate: (async () => ({ rated: { currency: 'INR', amountMicros: 5_000_000 } })) as never,
      policy: async () => ({ ...DEFAULT_FRAUD_POLICY, spend: { ...DEFAULT_FRAUD_POLICY.spend, globalDailyMicros: 4_000_000, cutActiveCalls: true } }),
      overrides: async () => new Map(),
      runtime: {
        activeSessions: () => [snap('out-1', 'outbound')],
        activeManagedTrunkLegs: () => [snap('in-1', 'inbound'), snap('out-1', 'outbound')],
        terminateForPolicy: async (sid: string) => {
          terminated.push(sid);
          return true;
        },
      },
      log: () => undefined,
    } as never);
    const ended = await w.tick();
    expect(ended.sort()).toEqual(['in-1', 'out-1']);
    expect(terminated.sort()).toEqual(['in-1', 'out-1']);
  });

  it('ends calls newest first and only as many as bring the subject back under its cap', async () => {
    const mk = (id: string, ageSec: number): ActiveSessionSnapshot => ({ _id: id, app_id: 'app-1', direction: 'outbound', trunk_name: 'jio-main', endpoint_usernames: ['alice'], to: '+919876543210', answered_at: new Date(now.getTime() - ageSec * 1000) });
    const calls = [mk('old', 300), mk('mid', 200), mk('new', 100)];
    const terminated: string[] = [];
    const w = new SpendWatcher({
      store: { col: () => ({ insertOne: async () => undefined }) } as never,
      audit: { append: async () => undefined } as never,
      now: () => now,
      tracker: { ensureFresh: async () => undefined, spentGlobal: () => 0, spentApp: () => 0, spentEndpoint: () => 0, noteRunning: () => undefined } as never,
      simulate: (async () => ({ rated: { currency: 'INR', amountMicros: 2_000_000 } })) as never,
      policy: async () => ({ ...DEFAULT_FRAUD_POLICY, spend: { ...DEFAULT_FRAUD_POLICY.spend, globalDailyMicros: 5_000_000, cutActiveCalls: true } }),
      overrides: async () => new Map(),
      runtime: {
        activeSessions: () => calls,
        terminateForPolicy: async (sid: string) => {
          terminated.push(sid);
          return true;
        },
      },
      log: () => undefined,
    } as never);
    expect(await w.tick()).toEqual(['new']); // 6 units running against a cap of 5: the newest call alone brings it to 4
    expect(terminated).toEqual(['new']);
  });
});
