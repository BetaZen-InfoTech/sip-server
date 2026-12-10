import { UsageError, UsageService } from '../../src/apps/usage.service';
import { createTestStore, type TestStore } from '../support/mongo-db';

describe('usage counters', () => {
  let db: TestStore;
  let now: Date;
  let usage: UsageService;
  const own = (appId: string) => ({ appId, tenantId: null, voiceAccountId: null, metadata: null });
  beforeEach(async () => {
    db = await createTestStore();
    now = new Date('2026-12-10T08:00:00.000Z');
    usage = new UsageService(db, () => now);
  });
  afterEach(async () => {
    await usage.stop();
    await db.close();
  });

  it('call counters are written inside the caller transaction, once per day and application', async () => {
    await db.transaction(async (tx) => {
      await usage.recordCallFinal(own('app-1'), { _id: 's1', direction: 'inbound', answered_at: new Date(), ended_at: new Date('2026-12-10T08:05:00Z'), end_reason: 'normal', talk_seconds: 61 }, tx);
      await usage.recordCallFinal(own('app-1'), { _id: 's2', direction: 'outbound', answered_at: null, ended_at: new Date('2026-12-10T09:00:00Z'), end_reason: 'busy', talk_seconds: null }, tx);
      await usage.recordCallFinal(own('app-1'), { _id: 's3', direction: 'inbound', answered_at: null, ended_at: new Date('2026-12-10T09:30:00Z'), end_reason: 'no_answer', talk_seconds: null }, tx);
      await usage.recordCallFinal(own('app-2'), { _id: 's4', direction: 'internal', answered_at: new Date(), ended_at: new Date('2026-12-10T10:00:00Z'), end_reason: 'normal', talk_seconds: 5 }, tx);
    });
    const r = await usage.daily('app-1', '2026-12-10', '2026-12-10');
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ day: '2026-12-10', callsInbound: 2, callsOutbound: 1, callsAnswered: 1, callsMissed: 1, callsFailed: 1, talkSeconds: 61 });
    expect((await usage.daily('app-2', '2026-12-10', '2026-12-10')).totals).toMatchObject({ callsInternal: 1, callsAnswered: 1, talkSeconds: 5 });
  });

  it('a rolled back transaction leaves no count (exactly once)', async () => {
    await expect(
      db.transaction(async (tx) => {
        await usage.recordCallFinal(own('app-1'), { _id: 's1', direction: 'inbound', answered_at: new Date(), ended_at: now, end_reason: 'normal', talk_seconds: 10 }, tx);
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    expect((await usage.daily('app-1', '2026-12-10', '2026-12-10')).totals.callsInbound).toBe(0);
  });

  it('buffered counters are written on flush and when reading', async () => {
    usage.recordApiRequest('app-1', false);
    usage.recordApiRequest('app-1', true);
    usage.recordWebhookAttempt('app-1', 'delivered');
    usage.recordWebhookAttempt('app-1', 'dead');
    usage.recordStreamEvents('app-1', 7);
    usage.recordOriginate('app-1', 'requested');
    expect(await db.col('usage_daily').countDocuments()).toBe(0); // not yet
    const r = await usage.daily('app-1', '2026-12-10', '2026-12-10');
    expect(r.totals).toMatchObject({ apiRequests: 2, apiRateLimited: 1, webhookDelivered: 1, webhookFailedAttempts: 1, webhookDead: 1, wsEventsSent: 7, originateRequests: 1 });
  });

  it('returns a zero row for days without activity and refuses ranges over 92 days', async () => {
    const r = await usage.daily('app-1', '2026-12-08', '2026-12-10');
    expect(r.items.map((i) => i.day)).toEqual(['2026-12-08', '2026-12-09', '2026-12-10']);
    expect(r.items.every((i) => i.apiRequests === 0)).toBe(true);
    await expect(usage.daily('app-1', '2026-01-01', '2026-12-10')).rejects.toBeInstanceOf(UsageError);
    await expect(usage.daily('app-1', 'yesterday', '2026-12-10')).rejects.toBeInstanceOf(UsageError);
    // default: the last 7 days
    expect((await usage.daily('app-1')).items).toHaveLength(7);
  });

  it('summary lists every application for a day', async () => {
    usage.recordApiRequest('app-1', false);
    usage.recordApiRequest('app-2', false);
    const s = await usage.summary('2026-12-10');
    expect(s.items.map((i) => i.appId).sort()).toEqual(['app-1', 'app-2']);
  });

  it('usage is only ever read per application', async () => {
    usage.recordApiRequest('app-1', false);
    expect((await usage.daily('app-2', '2026-12-10', '2026-12-10')).totals.apiRequests).toBe(0);
  });
});
