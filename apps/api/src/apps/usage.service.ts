import type { AnyBulkWriteOperation } from 'mongodb';
import type { Store, Tx } from '../database/mongo';
import { FINAL_STATES } from '../telephony/call-model';
import type { CallOwnership, UsageRecorder } from './contracts';

export interface UsageDailyDoc {
  _id: string; // `${appId}:${YYYY-MM-DD}` (UTC day)
  app_id: string;
  day: string;
  day_start: Date;
  api_requests: number;
  api_rate_limited: number;
  calls_inbound: number;
  calls_outbound: number;
  calls_internal: number;
  calls_answered: number;
  calls_missed: number;
  calls_failed: number;
  talk_seconds: number;
  originate_requests: number;
  originate_refused: number;
  originate_failed: number;
  webhook_delivered: number;
  webhook_failed_attempts: number;
  webhook_dead: number;
  ws_events_sent: number;
  updated_at: Date;
}

export const USAGE_COUNTERS = [
  'api_requests',
  'api_rate_limited',
  'calls_inbound',
  'calls_outbound',
  'calls_internal',
  'calls_answered',
  'calls_missed',
  'calls_failed',
  'talk_seconds',
  'originate_requests',
  'originate_refused',
  'originate_failed',
  'webhook_delivered',
  'webhook_failed_attempts',
  'webhook_dead',
  'ws_events_sent',
] as const;
export type UsageCounter = (typeof USAGE_COUNTERS)[number];

export const dayOf = (d: Date): string => d.toISOString().slice(0, 10);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 92;
const FLUSH_MS = 10_000;

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
  }
}

export const usageView = (d: UsageDailyDoc) => ({
  day: d.day,
  apiRequests: d.api_requests ?? 0,
  apiRateLimited: d.api_rate_limited ?? 0,
  callsInbound: d.calls_inbound ?? 0,
  callsOutbound: d.calls_outbound ?? 0,
  callsInternal: d.calls_internal ?? 0,
  callsAnswered: d.calls_answered ?? 0,
  callsMissed: d.calls_missed ?? 0,
  callsFailed: d.calls_failed ?? 0,
  talkSeconds: d.talk_seconds ?? 0,
  originateRequests: d.originate_requests ?? 0,
  originateRefused: d.originate_refused ?? 0,
  originateFailed: d.originate_failed ?? 0,
  webhookDelivered: d.webhook_delivered ?? 0,
  webhookFailedAttempts: d.webhook_failed_attempts ?? 0,
  webhookDead: d.webhook_dead ?? 0,
  wsEventsSent: d.ws_events_sent ?? 0,
});
export type UsageDayView = ReturnType<typeof usageView>;

const ZERO = (day: string): UsageDayView => usageView({ day } as UsageDailyDoc);

/**
 * Daily per-application usage counters (APP-03). Call counters are written exactly once, inside the
 * transaction of the call's final event. Request, webhook and stream counters are buffered and
 * flushed every 10 s, so a crash can lose at most 10 s of those. Counts only; no money (Phase 12).
 */
export class UsageService implements UsageRecorder {
  private readonly buffer = new Map<string, { appId: string; day: string; inc: Partial<Record<UsageCounter, number>> }>();
  private timer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: Store,
    private readonly now: () => Date,
    private readonly log: (level: 'warn' | 'error', msg: string) => void = () => undefined,
  ) {}

  private col() {
    return this.store.col<UsageDailyDoc>('usage_daily');
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.flush(), FLUSH_MS);
    this.timer.unref();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.flush();
  }

  // ------------------------------------------------------------------ recording

  async recordCallFinal(own: CallOwnership, s: Parameters<UsageRecorder['recordCallFinal']>[1], tx: Tx): Promise<void> {
    const at = s.ended_at ?? this.now();
    const inc: Partial<Record<UsageCounter, number>> = {};
    inc[s.direction === 'inbound' ? 'calls_inbound' : s.direction === 'outbound' ? 'calls_outbound' : 'calls_internal'] = 1;
    if (s.answered_at) inc.calls_answered = 1;
    else if (s.direction === 'inbound' && s.end_reason && ['no_answer', 'busy', 'canceled', 'rejected'].includes(s.end_reason)) inc.calls_missed = 1;
    else inc.calls_failed = 1;
    if (s.talk_seconds && s.talk_seconds > 0) inc.talk_seconds = Math.floor(s.talk_seconds);
    await this.apply(own.appId, dayOf(at), inc, tx);
  }

  recordApiRequest(appId: string, rateLimited: boolean): void {
    this.add(appId, { api_requests: 1, ...(rateLimited ? { api_rate_limited: 1 } : {}) });
  }

  recordWebhookAttempt(appId: string, outcome: 'delivered' | 'failed' | 'dead'): void {
    this.add(appId, outcome === 'delivered' ? { webhook_delivered: 1 } : outcome === 'failed' ? { webhook_failed_attempts: 1 } : { webhook_failed_attempts: 1, webhook_dead: 1 });
  }

  recordStreamEvents(appId: string, count: number): void {
    if (count > 0) this.add(appId, { ws_events_sent: count });
  }

  /** Originate counters (CallRequestService). Buffered. */
  recordOriginate(appId: string, kind: 'requested' | 'refused' | 'failed'): void {
    this.add(appId, { [kind === 'requested' ? 'originate_requests' : kind === 'refused' ? 'originate_refused' : 'originate_failed']: 1 });
  }

  private add(appId: string, inc: Partial<Record<UsageCounter, number>>) {
    const day = dayOf(this.now());
    const key = `${appId}:${day}`;
    const e = this.buffer.get(key) ?? { appId, day, inc: {} };
    for (const [k, v] of Object.entries(inc)) e.inc[k as UsageCounter] = (e.inc[k as UsageCounter] ?? 0) + (v ?? 0);
    this.buffer.set(key, e);
  }

  private async apply(appId: string, day: string, inc: Partial<Record<UsageCounter, number>>, tx?: Tx) {
    await this.col().updateOne(
      { _id: `${appId}:${day}` },
      { $inc: inc, $set: { updated_at: this.now() }, $setOnInsert: { app_id: appId, day, day_start: new Date(`${day}T00:00:00.000Z`) } },
      { upsert: true, ...(tx ? { session: tx } : {}) },
    );
  }

  /** Writes the buffered counters. Safe to call at any time; failed writes are put back. */
  flush(): Promise<void> {
    this.flushing = this.flushing.then(async () => {
      if (this.buffer.size === 0) return;
      const entries = [...this.buffer.entries()];
      this.buffer.clear();
      const ops: AnyBulkWriteOperation<UsageDailyDoc>[] = entries.map(([key, e]) => ({
        updateOne: {
          filter: { _id: key },
          update: { $inc: e.inc, $set: { updated_at: this.now() }, $setOnInsert: { app_id: e.appId, day: e.day, day_start: new Date(`${e.day}T00:00:00.000Z`) } },
          upsert: true,
        },
      }));
      try {
        await this.col().bulkWrite(ops, { ordered: false });
      } catch (err) {
        this.log('warn', `usage flush failed, will retry: ${err instanceof Error ? err.message : String(err)}`);
        for (const [key, e] of entries) {
          const cur = this.buffer.get(key) ?? { appId: e.appId, day: e.day, inc: {} };
          for (const [k, v] of Object.entries(e.inc)) cur.inc[k as UsageCounter] = (cur.inc[k as UsageCounter] ?? 0) + (v ?? 0);
          this.buffer.set(key, cur);
        }
      }
    });
    return this.flushing;
  }

  // ------------------------------------------------------------------ queries

  private static range(from?: string, to?: string, now: Date = new Date()): { from: string; to: string } {
    const end = to ?? dayOf(now);
    const start = from ?? dayOf(new Date(Date.parse(`${end}T00:00:00Z`) - 6 * 86_400_000));
    if (!DAY_RE.test(start) || !DAY_RE.test(end) || Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) throw new UsageError('from and to must be dates like 2026-12-31');
    if (start > end) throw new UsageError('from must not be after to');
    if ((Date.parse(end) - Date.parse(start)) / 86_400_000 + 1 > MAX_RANGE_DAYS) throw new UsageError(`at most ${MAX_RANGE_DAYS} days per request`);
    return { from: start, to: end };
  }

  /** One row per day in the range (zero rows included), newest last, plus totals. Pending buffer is flushed first. */
  async daily(appId: string, from?: string, to?: string) {
    const r = UsageService.range(from, to, this.now());
    await this.flush();
    const rows = await this.col()
      .find({ app_id: appId, day: { $gte: r.from, $lte: r.to } }, { sort: { day: 1 } })
      .toArray();
    const byDay = new Map(rows.map((d) => [d.day, usageView(d)]));
    const items: UsageDayView[] = [];
    for (let t = Date.parse(r.from); t <= Date.parse(r.to); t += 86_400_000) {
      const day = new Date(t).toISOString().slice(0, 10);
      items.push(byDay.get(day) ?? ZERO(day));
    }
    const totals = ZERO('total') as Record<string, number | string>;
    for (const it of items) for (const [k, v] of Object.entries(it)) if (k !== 'day') totals[k] = (totals[k] as number) + (v as number);
    const { day: _day, ...totalsOnly } = totals;
    void _day;
    return { from: r.from, to: r.to, items, totals: totalsOnly as Omit<UsageDayView, 'day'> };
  }

  /** All applications for one day, with live concurrency. */
  async summary(date?: string) {
    const day = date ?? dayOf(this.now());
    if (!DAY_RE.test(day) || Number.isNaN(Date.parse(day))) throw new UsageError('date must look like 2026-12-31');
    await this.flush();
    const rows = await this.col().find({ day }).toArray();
    const sessions = await this.store
      .col<{ app_id?: string | null }>('call_sessions')
      .aggregate<{ _id: string; n: number }>([{ $match: { app_id: { $type: 'string' }, state: { $nin: [...FINAL_STATES] } } }, { $group: { _id: '$app_id', n: { $sum: 1 } } }])
      .toArray();
    const live = new Map(sessions.map((s) => [s._id, s.n]));
    return { day, items: rows.map((d) => ({ appId: d.app_id, ...usageView(d), liveCalls: live.get(d.app_id) ?? 0 })) };
  }
}
