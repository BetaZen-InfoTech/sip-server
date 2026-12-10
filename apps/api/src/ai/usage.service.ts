import type { Store } from '../database/mongo';
import { aiCol, isDup } from './db';
import { AiError } from './errors';

/** Units the providers report (ADR-36). */
export interface UsageDelta {
  sessions?: number;
  audio_in_ms?: number;
  audio_out_ms?: number;
  input_tokens?: number;
  output_tokens?: number;
  tts_chars?: number;
  stt_ms?: number;
  translate_chars?: number;
}
export const USAGE_FIELDS = ['sessions', 'audio_in_ms', 'audio_out_ms', 'input_tokens', 'output_tokens', 'tts_chars', 'stt_ms', 'translate_chars'] as const;
export type UsageField = (typeof USAGE_FIELDS)[number];

export interface UsageScope { appId?: string | null; agentId?: string | null; providerId?: string | null }

/** Owner-entered rates (decimal strings in `currency`). They are used only for labelled estimates; nothing is built in. */
export interface Rates {
  currency: string;
  audioInPerMinute?: string;
  audioOutPerMinute?: string;
  inputTokensPerMillion?: string;
  outputTokensPerMillion?: string;
  ttsPerMillionChars?: string;
  sttPerMinute?: string;
  translatePerMillionChars?: string;
}

/** Decimal string to micro-units (6 places, half-up) as BigInt. */
function toMicros(s: string): bigint {
  const m = /^(\d{1,12})(?:\.(\d{1,12}))?$/.exec(s.trim());
  if (!m) return 0n;
  const frac = (m[2] ?? '').padEnd(7, '0');
  const whole = BigInt(m[1]!) * 1_000_000n;
  const six = BigInt(frac.slice(0, 6));
  return whole + six + (Number(frac[6]) >= 5 ? 1n : 0n);
}

/** Estimate from owner-entered rates only. Returns null when no rate applies. Exact BigInt arithmetic, rounded half-up to 6 places. */
export function estimateCost(c: Partial<Record<UsageField, number>>, r: Rates | null | undefined): string | null {
  if (!r) return null;
  const parts: [string | undefined, number, bigint][] = [
    [r.audioInPerMinute, c.audio_in_ms ?? 0, 60_000n],
    [r.audioOutPerMinute, c.audio_out_ms ?? 0, 60_000n],
    [r.inputTokensPerMillion, c.input_tokens ?? 0, 1_000_000n],
    [r.outputTokensPerMillion, c.output_tokens ?? 0, 1_000_000n],
    [r.ttsPerMillionChars, c.tts_chars ?? 0, 1_000_000n],
    [r.sttPerMinute, c.stt_ms ?? 0, 60_000n],
    [r.translatePerMillionChars, c.translate_chars ?? 0, 1_000_000n],
  ];
  let total = 0n;
  let any = false;
  for (const [rate, units, per] of parts) {
    if (!rate) continue;
    any = true;
    const num = toMicros(rate) * BigInt(Math.max(0, Math.round(units)));
    total += (num * 2n + per) / (per * 2n); // half-up division
  }
  if (!any) return null;
  const whole = total / 1_000_000n;
  const frac = (total % 1_000_000n).toString().padStart(6, '0');
  return `${whole}.${frac}`;
}

export const dayOf = (d: Date): string => d.toISOString().slice(0, 10);

type Reservation = { release(): void };

/**
 * Daily counters (flushed every 10 s and at session end) and in-memory concurrency reservations
 * (single process; ADR-25), keyed global, per agent and per application. Reservation is synchronous,
 * so concurrent starts can never exceed a cap.
 */
export class UsageService {
  /** Batches whose bulkWrite is still running: budget reads must still count them. */
  private inflight = new Set<Map<string, { delta: Record<string, number> }>>();
  private buf = new Map<string, { fields: { day: string; app_id: string | null; agent_id: string | null; provider_id: string | null }; delta: Record<string, number> }>();
  private timer: NodeJS.Timeout | null = null;
  private readonly live = { global: new Map<'ai' | 'translation', number>(), agent: new Map<string, number>(), app: new Map<string, number>() };

  constructor(
    private readonly store: Store,
    private readonly now: () => Date,
    private readonly log: (level: 'warn' | 'error', msg: string) => void = () => undefined,
  ) {}

  private col() {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return aiCol<any>(this.store, 'ai_usage_daily');
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.flush().catch((e) => this.log('warn', `AI usage flush failed: ${String(e)}`)), 10_000);
    this.timer.unref();
  }
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.flush().catch(() => undefined);
  }

  // ------------------------------------------------------------------ concurrency

  /** Reserves a slot; throws ai_capacity (429). `kind` selects the global cap; agent and app caps are optional (0 = none for the app means refused). */
  reserve(kind: 'ai' | 'translation', o: { globalCap: number; agentId: string; agentCap: number; appId: string | null; appCap: number | null }): Reservation {
    const g = this.live.global.get(kind) ?? 0;
    if (g >= o.globalCap) throw new AiError('ai_capacity', 'the server is at its AI concurrency limit');
    const a = this.live.agent.get(o.agentId) ?? 0;
    if (a >= o.agentCap) throw new AiError('ai_capacity', 'this agent is at its concurrency limit');
    const ap = o.appId ? (this.live.app.get(o.appId) ?? 0) : 0;
    if (o.appId && o.appCap !== null && ap >= o.appCap) throw new AiError('ai_capacity', 'the application is at its AI concurrency limit');
    this.live.global.set(kind, g + 1);
    this.live.agent.set(o.agentId, a + 1);
    if (o.appId) this.live.app.set(o.appId, ap + 1);
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.live.global.set(kind, Math.max(0, (this.live.global.get(kind) ?? 1) - 1));
        this.live.agent.set(o.agentId, Math.max(0, (this.live.agent.get(o.agentId) ?? 1) - 1));
        if (o.appId) this.live.app.set(o.appId, Math.max(0, (this.live.app.get(o.appId) ?? 1) - 1));
      },
    };
  }

  liveCounts(): { ai: number; translation: number } {
    return { ai: this.live.global.get('ai') ?? 0, translation: this.live.global.get('translation') ?? 0 };
  }

  // ------------------------------------------------------------------ daily caps

  /** Atomically takes one daily session slot for the scope row; throws ai_budget_exceeded when the cap is reached. */
  async reserveDailySession(scope: string, cap: number | undefined | null): Promise<void> {
    if (cap === undefined || cap === null) return;
    const day = dayOf(this.now());
    const id = `${day}|${scope}`;
    const run = () =>
      this.col().findOneAndUpdate(
        { _id: id, $or: [{ sessions: { $lt: cap } }, { sessions: { $exists: false } }] },
        { $inc: { sessions: 1 }, $set: { day, updated_at: this.now() } },
        { upsert: true, returnDocument: 'after' },
      );
    try {
      const r = await run();
      if (!r) throw new AiError('ai_budget_exceeded', 'the daily session limit is reached');
    } catch (e) {
      if (e instanceof AiError) throw e;
      if (!isDup(e)) throw e;
      // The upsert lost a race with the filter (row exists and is at the cap) or with another insert: one retry decides.
      try {
        const r = await run();
        if (!r) throw new AiError('ai_budget_exceeded', 'the daily session limit is reached');
      } catch (e2) {
        if (e2 instanceof AiError) throw e2;
        if (isDup(e2)) throw new AiError('ai_budget_exceeded', 'the daily session limit is reached');
        throw e2;
      }
    }
  }

  /** Today's persisted totals for a scope, plus what is still buffered. */
  async today(scope: string): Promise<Record<UsageField, number>> {
    const day = dayOf(this.now());
    const row = await this.col().findOne({ _id: `${day}|${scope}` });
    const out = Object.fromEntries(USAGE_FIELDS.map((f) => [f, Number(row?.[f] ?? 0)])) as Record<UsageField, number>;
    const b = this.buf.get(`${day}|${scope}`);
    if (b) for (const f of USAGE_FIELDS) out[f] += b.delta[f] ?? 0;
    for (const batch of this.inflight) {
      const x = batch.get(`${day}|${scope}`);
      if (x) for (const f of USAGE_FIELDS) out[f] += x.delta[f] ?? 0;
    }
    return out;
  }

  // ------------------------------------------------------------------ recording

  /** Adds usage to the five scope rows and the detail row (buffered). */
  record(s: UsageScope, d: UsageDelta): void {
    const day = dayOf(this.now());
    const app = s.appId ?? null;
    const agent = s.agentId ?? null;
    const prov = s.providerId ?? null;
    const scopes: string[] = ['owner'];
    if (app) scopes.push(`app:${app}`);
    if (agent) scopes.push(`agent:${agent}`);
    if (prov) scopes.push(`provider:${prov}`);
    if (app && agent && prov) scopes.push(`app:${app}|agent:${agent}|provider:${prov}`);
    for (const sc of scopes) {
      const key = `${day}|${sc}`;
      let e = this.buf.get(key);
      if (!e) {
        e = { fields: { day, app_id: sc.startsWith('app:') ? app : null, agent_id: sc.includes('agent:') ? agent : null, provider_id: sc.includes('provider:') ? prov : null }, delta: {} };
        this.buf.set(key, e);
      }
      for (const [k, v] of Object.entries(d)) if (typeof v === 'number' && v) e.delta[k] = (e.delta[k] ?? 0) + v;
    }
  }

  async flush(): Promise<void> {
    if (this.buf.size === 0) return;
    const batch = this.buf;
    this.buf = new Map();
    this.inflight.add(batch);
    const ops = [...batch.entries()].map(([id, e]) => ({
      updateOne: { filter: { _id: id }, update: { $inc: e.delta, $set: { ...e.fields, updated_at: this.now() } }, upsert: true },
    }));
    try {
      await this.col().bulkWrite(ops as never, { ordered: false });
      this.inflight.delete(batch);
    } catch (err) {
      this.inflight.delete(batch);
      // Put the batch back so nothing is lost; the next flush retries.
      for (const [id, e] of batch) {
        const cur = this.buf.get(id);
        if (!cur) this.buf.set(id, e);
        else for (const [k, v] of Object.entries(e.delta)) cur.delta[k] = (cur.delta[k] ?? 0) + v;
      }
      throw err;
    }
  }

  // ------------------------------------------------------------------ reporting

  async report(q: { from: string; to: string; groupBy: 'owner' | 'app' | 'agent' | 'provider' | 'detail' }, rates: (providerId: string) => Rates | null): Promise<{ rows: UsageRowOut[]; totals: UsageCountersOut & { sessions: number } }> {
    await this.flush().catch(() => undefined);
    const prefix = q.groupBy === 'owner' ? /\|owner$/ : q.groupBy === 'app' ? /\|app:[^|]+$/ : q.groupBy === 'agent' ? /\|agent:[^|]+$/ : q.groupBy === 'provider' ? /\|provider:[^|]+$/ : /\|app:[^|]+\|agent:[^|]+\|provider:[^|]+$/;
    const docs = await this.col().find({ day: { $gte: q.from, $lte: q.to }, _id: { $regex: prefix } as never }, { sort: { day: -1 }, limit: 5000 }).toArray();
    const totals = { sessions: 0, ...flat(Object.fromEntries(USAGE_FIELDS.map((f) => [f, 0])) as Record<UsageField, number>) };
    const rows = docs.map((d) => {
      const counters = Object.fromEntries(USAGE_FIELDS.map((f) => [f, Number(d[f] ?? 0)])) as Record<UsageField, number>;
      const f = flat(counters);
      totals.sessions += counters.sessions;
      for (const k of Object.keys(f) as (keyof UsageCountersOut)[]) totals[k] += f[k];
      const providerId = (d.provider_id as string | null) ?? null;
      const r = providerId ? rates(providerId) : null;
      const amount = providerId ? estimateCost(counters, r) : null;
      return { day: String(d.day), appId: (d.app_id as string | null) ?? null, agentId: (d.agent_id as string | null) ?? null, providerId, sessions: counters.sessions, ...f, estimatedCost: amount && r ? { amount, currency: r.currency } : null };
    });
    return { rows, totals };
  }
}

export interface UsageCountersOut { audioInMs: number; audioOutMs: number; inputTokens: number; outputTokens: number; ttsChars: number; sttMs: number; translateChars: number }
export interface UsageRowOut extends UsageCountersOut { day: string; appId: string | null; agentId: string | null; providerId: string | null; sessions: number; estimatedCost: { amount: string; currency: string } | null }
export function flat(c: Record<string, number>): UsageCountersOut {
  return { audioInMs: c.audio_in_ms ?? 0, audioOutMs: c.audio_out_ms ?? 0, inputTokens: c.input_tokens ?? 0, outputTokens: c.output_tokens ?? 0, ttsChars: c.tts_chars ?? 0, sttMs: c.stt_ms ?? 0, translateChars: c.translate_chars ?? 0 };
}
