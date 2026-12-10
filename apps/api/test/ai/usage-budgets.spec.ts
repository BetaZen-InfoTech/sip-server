import { UsageService, estimateCost } from '../../src/ai/usage.service';
import { createEmptyTestStore, type TestStore } from '../support/mongo-db';

describe('estimateCost', () => {
  it('is null without rates and exact with them', () => {
    expect(estimateCost({ audio_in_ms: 60000 }, null)).toBeNull();
    expect(estimateCost({ audio_in_ms: 60000 }, { currency: 'USD' })).toBeNull();
    expect(estimateCost({ audio_in_ms: 90000, input_tokens: 500_000 }, { currency: 'USD', audioInPerMinute: '0.06', inputTokensPerMillion: '2.5' })).toBe('1.340000');
  });
  it('rounds half-up to 6 places', () => {
    expect(estimateCost({ tts_chars: 1 }, { currency: 'USD', ttsPerMillionChars: '0.5' })).toBe('0.000001');
    expect(estimateCost({ tts_chars: 1 }, { currency: 'USD', ttsPerMillionChars: '0.4' })).toBe('0.000000');
  });
});

describe('UsageService', () => {
  let store: TestStore;
  let t = new Date('2026-12-10T10:00:00Z');
  let u: UsageService;
  beforeAll(async () => {
    store = await createEmptyTestStore();
    u = new UsageService(store, () => t);
  });
  afterAll(async () => {
    await store.close();
  });

  it('reserves concurrency synchronously and releases once', () => {
    const o = { globalCap: 2, agentId: 'a1', agentCap: 5, appId: 'app1', appCap: null };
    const r1 = u.reserve('ai', o);
    u.reserve('ai', o);
    expect(() => u.reserve('ai', o)).toThrow(expect.objectContaining({ code: 'ai_capacity' }));
    r1.release();
    r1.release();
    expect(u.liveCounts().ai).toBe(1);
    u.reserve('ai', o);
    expect(u.liveCounts().ai).toBe(2);
  });

  it('per-agent cap applies independently of the global cap', () => {
    const o = { globalCap: 100, agentId: 'a2', agentCap: 1, appId: null, appCap: null };
    u.reserve('translation', o);
    expect(() => u.reserve('translation', o)).toThrow(expect.objectContaining({ code: 'ai_capacity' }));
  });

  it('daily session budget is atomic under concurrency', async () => {
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => u.reserveDailySession('app:budget', 5)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(rejected).toHaveLength(7);
    for (const r of rejected) expect(r.reason).toMatchObject({ code: 'ai_budget_exceeded' });
  });

  it('records into scope rows, flushes, and reports totals with an estimate', async () => {
    u.record({ appId: 'appR', agentId: 'agR', providerId: 'pvR' }, { sessions: 1, audio_in_ms: 60000, input_tokens: 1000 });
    u.record({ appId: 'appR', agentId: 'agR', providerId: 'pvR' }, { audio_in_ms: 30000 });
    expect((await u.today('app:appR')).audio_in_ms).toBe(90000);
    await u.flush();
    expect((await u.today('owner')).audio_in_ms).toBeGreaterThanOrEqual(90000);
    const rep = await u.report({ from: '2026-12-10', to: '2026-12-10', groupBy: 'provider' }, () => ({ currency: 'USD', audioInPerMinute: '0.1' }));
    const row = rep.rows.find((r) => r.providerId === 'pvR');
    expect(row?.audioInMs).toBe(90000);
    expect(row?.estimatedCost).toEqual({ amount: '0.150000', currency: 'USD' });
  });

  it('a new day starts a new counter', async () => {
    t = new Date('2026-12-11T00:00:01Z');
    await expect(u.reserveDailySession('app:budget', 5)).resolves.toBeUndefined();
  });
});
