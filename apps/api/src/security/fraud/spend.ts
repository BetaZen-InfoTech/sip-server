import { randomUUID } from 'node:crypto';
import type { Store } from '../../database/mongo';
import type { AuditLog } from '../audit-log';
import type { ActiveSessionSnapshot } from './contracts';
import type { FraudPolicy, FraudEventDoc, FraudLimitDoc } from '../security-model';

/**
 * Spend caps from billing (ADR-62). "Spent today" is the sum of the cost the rater put on the day's call legs
 * (UTC day, like the billing periods), refreshed every 30 s. The rater books a leg about two minutes after the call has
 * ended, so a cap is enforced with that lag: between refreshes the guard adds the estimated cost of every call it admitted, and the
 * watcher below adds a running estimate for calls that are still up and ends them when a cap is reached.
 */
export const SPEND_REFRESH_MS = 30_000;
/** An admitted call's estimate stays counted this long: rater settle time (120 s) + rater interval (60 s) + refresh, with margin. */
export const SPEND_PENDING_TTL_MS = 300_000;

export interface SimulateFn {
  (q: { kind: 'cost'; scopeKey: string; usageKind: 'call_leg'; direction: 'outbound'; leg: 'trunk'; number: string; quantity: number }): Promise<{ rated: { currency: string; amountMicros: number } } | { unrated: true; reason: string }>;
}

export interface SpendSnapshot {
  day: string;
  at: Date | null;
  currency: string;
  global: number;
  apps: Map<string, number>;
  endpoints: Map<string, number>;
  /** Cost records in another currency than the default (they are not counted: shown as a warning). */
  currencyMismatch: number;
}

const utcDay = (d: Date) => d.toISOString().slice(0, 10);
const dayStart = (d: Date) => new Date(`${utcDay(d)}T00:00:00.000Z`);

export class SpendTracker {
  private snap: SpendSnapshot;
  /** Estimates of admitted calls that the rater may not have booked yet; kept until SPEND_PENDING_TTL_MS, so a refresh never drops them early. */
  private pending: { at: number; app: string | null; endpoint: string | null; micros: number }[] = [];
  private inflight: Promise<void> | null = null;

  constructor(private readonly d: { store: Store; now: () => Date; currency: () => Promise<string> }) {
    this.snap = { day: utcDay(d.now()), at: null, currency: 'INR', global: 0, apps: new Map(), endpoints: new Map(), currencyMismatch: 0 };
  }

  snapshot(): SpendSnapshot {
    return this.snap;
  }

  /** Spent today plus what was admitted since the last refresh. */
  private prune(): void {
    const min = this.d.now().getTime() - SPEND_PENDING_TTL_MS;
    if (this.pending.length && this.pending[0]!.at < min) this.pending = this.pending.filter((p) => p.at >= min);
  }
  private sumPending(pred: (p: { app: string | null; endpoint: string | null }) => boolean): number {
    this.prune();
    let t = 0;
    for (const p of this.pending) if (pred(p)) t += p.micros;
    return t;
  }
  spentGlobal(): number {
    return this.snap.global + this.sumPending(() => true);
  }
  spentApp(id: string): number {
    return (this.snap.apps.get(id) ?? 0) + this.sumPending((p) => p.app === id);
  }
  spentEndpoint(name: string): number {
    return (this.snap.endpoints.get(name) ?? 0) + this.sumPending((p) => p.endpoint === name);
  }

  addPending(appId: string | null, endpoint: string | null, micros: number): void {
    if (!(micros > 0)) return;
    this.pending.push({ at: this.d.now().getTime(), app: appId, endpoint, micros });
  }

  async ensureFresh(): Promise<void> {
    const t = this.d.now().getTime();
    if (this.snap.at && t - this.snap.at.getTime() < SPEND_REFRESH_MS && this.snap.day === utcDay(this.d.now())) return;
    if (!this.inflight) {
      this.inflight = this.refresh().finally(() => {
        this.inflight = null;
      });
    }
    await this.inflight;
  }

  async refresh(): Promise<void> {
    const now = this.d.now();
    const currency = await this.d.currency();
    // One group per app, endpoint and currency (the placing endpoint is on the session; the trunk leg itself carries none): no per-session rows, so no truncation.
    const rows = await this.d.store
      .col<{ _id: string }>('usage_records')
      .aggregate<{ _id: { app: string | null; currency: string | null; endpoint: string | null }; micros: number }>([
        { $match: { kind: 'call_leg', occurred_at: { $gte: dayStart(now) }, status: { $in: ['provisional', 'final'] }, 'rating.cost.amount_micros': { $exists: true, $ne: null } } },
        { $lookup: { from: 'call_sessions', localField: 'session_id', foreignField: '_id', pipeline: [{ $project: { endpoint_usernames: 1 } }], as: 'cs' } },
        {
          $group: {
            _id: { app: '$app_id', currency: '$rating.cost.currency', endpoint: { $ifNull: [{ $arrayElemAt: [{ $ifNull: [{ $arrayElemAt: ['$cs.endpoint_usernames', 0] }, []] }, 0] }, '$endpoint'] } },
            micros: { $sum: '$rating.cost.amount_micros' },
          },
        },
      ])
      .toArray();
    const next: SpendSnapshot = { day: utcDay(now), at: now, currency, global: 0, apps: new Map(), endpoints: new Map(), currencyMismatch: 0 };
    for (const r of rows) {
      if (r._id.currency !== currency) {
        next.currencyMismatch++;
        continue;
      }
      next.global += r.micros;
      if (r._id.app) next.apps.set(r._id.app, (next.apps.get(r._id.app) ?? 0) + r.micros);
      if (r._id.endpoint) next.endpoints.set(r._id.endpoint, (next.endpoints.get(r._id.endpoint) ?? 0) + r.micros);
    }
    this.snap = next;
    this.prune();
  }
}

/** Ends live calls of a subject that reached its daily cap. */
export class SpendWatcher {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly d: {
      store: Store;
      audit: AuditLog;
      now: () => Date;
      tracker: SpendTracker;
      simulate: SimulateFn;
      policy: () => Promise<FraudPolicy>;
      overrides: () => Promise<Map<string, FraudLimitDoc>>;
      runtime: { activeSessions(f?: { appId?: string; direction?: 'outbound' }): ReadonlyArray<ActiveSessionSnapshot>; activeManagedTrunkLegs?(): ReadonlyArray<ActiveSessionSnapshot>; terminateForPolicy(sid: string, reason: 'spend_cap' | 'fraud_blocked' | 'app_disabled'): Promise<boolean> };
      log: (level: 'warn' | 'error', msg: string) => void;
      intervalMs?: number;
    },
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick().catch((e) => this.d.log('warn', `spend watcher: ${e instanceof Error ? e.message : String(e)}`)), this.d.intervalMs ?? 30_000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One pass; returns the ids of the calls it ended (tests call it directly). */
  async tick(): Promise<string[]> {
    if (this.running) return [];
    this.running = true;
    try {
      const policy = await this.d.policy();
      if (!policy.spend.cutActiveCalls) return [];
      const overrides = await this.d.overrides();
      const caps = {
        global: policy.spend.globalDailyMicros,
        app: (id: string) => overrides.get(`app:${id}`)?.daily_spend_micros ?? policy.spend.appDailyMicros,
        endpoint: (name: string) => overrides.get(`endpoint:${name}`)?.daily_spend_micros ?? policy.spend.endpointDailyMicros,
      };
      const outboundCalls = this.d.runtime.activeSessions({ direction: 'outbound' }).filter((s) => s.answered_at && s.trunk_name);
      // IVR and AI transfers to an external number sit on inbound sessions: priced and cut the same way.
      const seen = new Set(outboundCalls.map((s) => s._id));
      const calls = [...outboundCalls, ...(this.d.runtime.activeManagedTrunkLegs?.() ?? []).filter((s) => s.answered_at && s.trunk_name && !seen.has(s._id))];
      if (!calls.length) return [];
      const anyCap = caps.global !== null || policy.spend.appDailyMicros !== null || policy.spend.endpointDailyMicros !== null || [...overrides.values()].some((o) => o.daily_spend_micros !== null);
      if (!anyCap) return [];
      await this.d.tracker.ensureFresh();
      const now = this.d.now().getTime();
      const est = new Map<string, number>();
      for (const s of calls) {
        const r = await this.d.simulate({ kind: 'cost', scopeKey: `trunk:${s.trunk_name}`, usageKind: 'call_leg', direction: 'outbound', leg: 'trunk', number: s.to, quantity: Math.max(0, Math.round((now - s.answered_at!.getTime()) / 1000)) }).catch(() => null);
        if (r && 'rated' in r) est.set(s._id, r.rated.amountMicros);
      }
      const cut = new Map<string, { reason: string; subject: string }>();
      // Newest first, until the subject is back under its cap; calls already cut for another subject no longer count.
      const cutNewest = (subjectCalls: ActiveSessionSnapshot[], spent: number, cap: number, reason: string, subject: string) => {
        let total = spent + subjectCalls.filter((s) => !cut.has(s._id)).reduce((a, s) => a + (est.get(s._id) ?? 0), 0);
        for (const s of [...subjectCalls].sort((a, b) => b.answered_at!.getTime() - a.answered_at!.getTime())) {
          if (total < cap) break;
          if (cut.has(s._id)) continue;
          cut.set(s._id, { reason, subject });
          total -= est.get(s._id) ?? 0;
        }
      };
      if (caps.global !== null) cutNewest(calls, this.d.tracker.spentGlobal(), caps.global, 'spend_cap_global', 'global');
      for (const appId of new Set(calls.map((s) => s.app_id).filter((x): x is string => !!x))) {
        const cap = caps.app(appId);
        if (cap !== null && cap !== undefined) cutNewest(calls.filter((x) => x.app_id === appId), this.d.tracker.spentApp(appId), cap, 'spend_cap_app', `app:${appId}`);
      }
      for (const name of new Set(calls.map((s) => s.endpoint_usernames[0]).filter((x): x is string => !!x))) {
        const cap = caps.endpoint(name);
        if (cap !== null && cap !== undefined) cutNewest(calls.filter((x) => x.endpoint_usernames[0] === name), this.d.tracker.spentEndpoint(name), cap, 'spend_cap_endpoint', `endpoint:${name}`);
      }
      const ended: string[] = [];
      // Newest first.
      for (const s of [...calls].sort((a, b) => b.answered_at!.getTime() - a.answered_at!.getTime())) {
        const c = cut.get(s._id);
        if (!c) continue;
        if (!(await this.d.runtime.terminateForPolicy(s._id, 'spend_cap'))) continue;
        ended.push(s._id);
        const ev: FraudEventDoc = { _id: randomUUID(), at: this.d.now(), kind: 'cut', reason: c.reason, path: null, app_id: s.app_id ?? null, endpoint: s.endpoint_usernames[0] ?? null, trunk: s.trunk_name, session_id: s._id, number_prefix: s.to.slice(0, 6), number_hmac: null, details: { subject: c.subject } };
        await this.d.store.col<FraudEventDoc>('fraud_events').insertOne(ev).catch(() => undefined);
        await this.d.audit.append({ actorType: 'system', action: 'calls.spend_cap_cut', targetType: 'call', targetId: s._id, result: 'denied', details: { reason: c.reason, subject: c.subject, trunk: s.trunk_name } }).catch(() => undefined);
      }
      return ended;
    } finally {
      this.running = false;
    }
  }
}
