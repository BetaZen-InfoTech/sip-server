import { z } from 'zod';
import type { Store } from '../database/mongo';
import { ApiError } from '../http/http-support';

/**
 * Usage reports of the Bizenly integration (spec 14 / 32, design D6/D7 views). They are DERIVED, read-only views over the
 * existing records; there is no second ledger:
 *   - `usage_records` (billing module, append-only, deterministic ids) for billable call-leg seconds, per operator, and DID rental days;
 *   - `call_sessions` for call counts, answered counts, talk seconds, WhatsApp and conference calls;
 *   - `ai_sessions` / `translation_sessions` for AI and translation sessions and their metered usage;
 *   - `recordings` (joined to the owning call session) for recording storage;
 *   - `channel_allocation_history` (append-only periods written with every allocation change) for the channel recurring basis.
 * Each source row is counted once (the sources are keyed by unique ids), so replaying or re-reading a day can never double count.
 * Prices never appear: Bizenly applies its own pricing.
 */

const DAY = 86_400_000;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const YM = /^\d{4}-(0[1-9]|1[0-2])$/;
const AGG_LIMIT = 50_000;

export const UsageReportQuery = z
  .object({
    period: z.string().regex(YM).optional().describe('YYYY-MM; default the current month. Ignored when from/to are given.'),
    from: z.string().regex(YMD).optional(),
    to: z.string().regex(YMD).optional(),
    groupBy: z.enum(['application', 'agency', 'workstation']).default('application'),
    bucket: z.enum(['none', 'day', 'month']).default('none'),
    agencyId: z.string().min(1).max(128).optional(),
    workstationId: z.string().min(1).max(128).optional(),
  })
  .strict();
export type UsageReportQuery = z.input<typeof UsageReportQuery>;

export interface DirectionUsage {
  calls: number;
  answered: number;
  talkSeconds: number;
  billableSeconds: number;
  billableMinutes: number;
}
export interface UsageBlock {
  did: { rentalDays: number; distinctDids: number };
  channels: { allocated: number; channelDays: number; basis: 'allocation_history' };
  calls: { inbound: DirectionUsage; outbound: DirectionUsage; internal: DirectionUsage };
  operators: { operator: string; inboundBillableSeconds: number; outboundBillableSeconds: number; legs: number }[];
  whatsappCalling: { calls: number; talkSeconds: number };
  ai: { sessions: number; audioInMs: number; audioOutMs: number; inputTokens: number; outputTokens: number; ttsChars: number; sttMs: number };
  translation: { sessions: number; audioInMs: number; audioOutMs: number; translateChars: number };
  recording: { recordings: number; newBytes: number; storedBytes: number };
  conference: { calls: number; talkSeconds: number };
}
export interface UsageReportRow {
  workstationId: string | null;
  agencyId: string | null;
  bucket: string | null;
  usage: UsageBlock;
}
export interface UsageReportView {
  applicationId: string;
  from: string;
  to: string;
  period: string | null;
  groupBy: 'application' | 'agency' | 'workstation';
  bucket: 'none' | 'day' | 'month';
  generatedAt: string;
  /** true when a source hit its row cap: totals are a lower bound. */
  truncated: boolean;
  rows: UsageReportRow[];
  totals: UsageBlock;
}

export interface TenantRef {
  tenantId: string;
  workstationId: string;
  agencyId: string | null;
}

/** Resolved, validated range: [start, endExclusive) in UTC. */
export interface Range {
  from: string;
  to: string;
  start: Date;
  endExcl: Date;
  period: string | null;
}

function ymd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function resolveRange(q: { period?: string | undefined; from?: string | undefined; to?: string | undefined }, now: Date, maxDays: number): Range {
  let start: Date;
  let end: Date; // inclusive day
  let period: string | null = null;
  if (q.from || q.to) {
    const f = q.from ?? q.to!;
    const t = q.to ?? q.from!;
    start = new Date(`${f}T00:00:00.000Z`);
    end = new Date(`${t}T00:00:00.000Z`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || ymd(start) !== f || ymd(end) !== t) throw new ApiError(422, 'validation_failed', 'from/to must be valid dates (YYYY-MM-DD)');
  } else {
    const p = q.period ?? now.toISOString().slice(0, 7);
    period = p;
    start = new Date(`${p}-01T00:00:00.000Z`);
    end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
  }
  if (end.getTime() < start.getTime()) throw new ApiError(422, 'validation_failed', 'from must not be after to');
  const days = Math.round((end.getTime() - start.getTime()) / DAY) + 1;
  if (days > maxDays) throw new ApiError(422, 'validation_failed', `the range is limited to ${maxDays} days`);
  return { from: ymd(start), to: ymd(end), start, endExcl: new Date(end.getTime() + DAY), period };
}

export function emptyDirection(): DirectionUsage {
  return { calls: 0, answered: 0, talkSeconds: 0, billableSeconds: 0, billableMinutes: 0 };
}
export function emptyBlock(): UsageBlock {
  return {
    did: { rentalDays: 0, distinctDids: 0 },
    channels: { allocated: 0, channelDays: 0, basis: 'allocation_history' },
    calls: { inbound: emptyDirection(), outbound: emptyDirection(), internal: emptyDirection() },
    operators: [],
    whatsappCalling: { calls: 0, talkSeconds: 0 },
    ai: { sessions: 0, audioInMs: 0, audioOutMs: 0, inputTokens: 0, outputTokens: 0, ttsChars: 0, sttMs: 0 },
    translation: { sessions: 0, audioInMs: 0, audioOutMs: 0, translateChars: 0 },
    recording: { recordings: 0, newBytes: 0, storedBytes: 0 },
    conference: { calls: 0, talkSeconds: 0 },
  };
}

/** Mutable accumulation cell (sets are internal and dropped by `finish`). */
interface Cell {
  block: UsageBlock;
  dids: Set<string>;
  ops: Map<string, { inbound: number; outbound: number; legs: number }>;
}
const newCell = (): Cell => ({ block: emptyBlock(), dids: new Set(), ops: new Map() });
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function finish(c: Cell): UsageBlock {
  const b = c.block;
  b.did.distinctDids = c.dids.size;
  b.operators = [...c.ops.entries()].map(([operator, v]) => ({ operator, inboundBillableSeconds: v.inbound, outboundBillableSeconds: v.outbound, legs: v.legs })).sort((x, y) => x.operator.localeCompare(y.operator));
  for (const d of [b.calls.inbound, b.calls.outbound, b.calls.internal]) d.billableMinutes = Math.round((d.billableSeconds / 60) * 100) / 100;
  return b;
}

export function addBlocks(a: UsageBlock, b: UsageBlock): UsageBlock {
  const out = emptyBlock();
  const dirs = ['inbound', 'outbound', 'internal'] as const;
  for (const k of dirs) {
    const o = out.calls[k];
    o.calls = a.calls[k].calls + b.calls[k].calls;
    o.answered = a.calls[k].answered + b.calls[k].answered;
    o.talkSeconds = a.calls[k].talkSeconds + b.calls[k].talkSeconds;
    o.billableSeconds = a.calls[k].billableSeconds + b.calls[k].billableSeconds;
    o.billableMinutes = Math.round((o.billableSeconds / 60) * 100) / 100;
  }
  out.did = { rentalDays: a.did.rentalDays + b.did.rentalDays, distinctDids: a.did.distinctDids + b.did.distinctDids };
  out.channels = { allocated: a.channels.allocated + b.channels.allocated, channelDays: a.channels.channelDays + b.channels.channelDays, basis: 'allocation_history' };
  const ops = new Map<string, { inboundBillableSeconds: number; outboundBillableSeconds: number; legs: number }>();
  for (const o of [...a.operators, ...b.operators]) {
    const c = ops.get(o.operator) ?? { inboundBillableSeconds: 0, outboundBillableSeconds: 0, legs: 0 };
    c.inboundBillableSeconds += o.inboundBillableSeconds;
    c.outboundBillableSeconds += o.outboundBillableSeconds;
    c.legs += o.legs;
    ops.set(o.operator, c);
  }
  out.operators = [...ops.entries()].map(([operator, v]) => ({ operator, ...v })).sort((x, y) => x.operator.localeCompare(y.operator));
  out.whatsappCalling = { calls: a.whatsappCalling.calls + b.whatsappCalling.calls, talkSeconds: a.whatsappCalling.talkSeconds + b.whatsappCalling.talkSeconds };
  for (const k of Object.keys(out.ai) as (keyof UsageBlock['ai'])[]) out.ai[k] = a.ai[k] + b.ai[k];
  for (const k of Object.keys(out.translation) as (keyof UsageBlock['translation'])[]) out.translation[k] = a.translation[k] + b.translation[k];
  out.recording = { recordings: a.recording.recordings + b.recording.recordings, newBytes: a.recording.newBytes + b.recording.newBytes, storedBytes: a.recording.storedBytes + b.recording.storedBytes };
  out.conference = { calls: a.conference.calls + b.conference.calls, talkSeconds: a.conference.talkSeconds + b.conference.talkSeconds };
  return out;
}

export interface UsageSource {
  store: Store;
}

/**
 * Builds the report for the given tenants. `refs` maps every tenant of the report to its workstation/agency; tenants outside
 * the map are never read (the caller already applied the binding scope and the optional agency/workstation filter).
 */
export async function buildUsageReport(
  src: UsageSource,
  appId: string,
  refs: readonly TenantRef[],
  range: Range,
  opts: { groupBy: 'application' | 'agency' | 'workstation'; bucket: 'none' | 'day' | 'month'; now: Date },
): Promise<Omit<UsageReportView, 'generatedAt'>> {
  const tenantIds = refs.map((r) => r.tenantId);
  const byTenant = new Map(refs.map((r) => [r.tenantId, r]));
  const cells = new Map<string, Cell & { ws: string | null; ag: string | null; bucket: string | null }>();
  let truncated = false;
  const fmt = opts.bucket === 'day' ? '%Y-%m-%d' : opts.bucket === 'month' ? '%Y-%m' : null;
  const bucketOf = (field: string) => (fmt ? { $dateToString: { format: fmt, date: field, timezone: 'UTC' } } : null);
  const cellFor = (tenantId: string, bucket: string | null): Cell | null => {
    const r = byTenant.get(tenantId);
    if (!r) return null;
    const ws = opts.groupBy === 'workstation' ? r.workstationId : null;
    const ag = opts.groupBy === 'application' ? null : r.agencyId;
    const key = `${ws ?? ''}|${opts.groupBy === 'agency' ? (r.agencyId ?? '') : ''}|${bucket ?? ''}`;
    let c = cells.get(key);
    if (!c) {
      c = { ...newCell(), ws, ag: opts.groupBy === 'agency' || opts.groupBy === 'workstation' ? ag : null, bucket };
      cells.set(key, c);
    }
    return c;
  };
  const cap = (rows: unknown[]) => {
    if (rows.length >= AGG_LIMIT) truncated = true;
  };

  if (tenantIds.length > 0) {
    // ---- calls (call_sessions): counts, answered, talk seconds, WhatsApp, conference
    const sessions = await src.store
      .col('call_sessions')
      .aggregate<{ _id: { t: string; b: string | null; dir: string; wa: boolean; conf: boolean }; calls: number; answered: number; talk: number }>([
        { $match: { app_id: appId, tenant_id: { $in: tenantIds }, state: { $in: ['completed', 'failed', 'canceled'] }, ended_at: { $gte: range.start, $lt: range.endExcl } } },
        {
          $group: {
            _id: {
              t: '$tenant_id',
              b: bucketOf('$ended_at'),
              dir: '$direction',
              wa: { $eq: ['$channel', 'whatsapp'] },
              conf: { $gt: [{ $size: { $filter: { input: { $ifNull: ['$legs', []] }, as: 'l', cond: { $eq: ['$$l.role', 'participant'] } } } }, 0] },
            },
            calls: { $sum: 1 },
            answered: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$answered_at', null] }, null] }, 1, 0] } },
            talk: { $sum: { $ifNull: ['$talk_seconds', 0] } },
          },
        },
        { $limit: AGG_LIMIT },
      ] as never[])
      .toArray();
    cap(sessions);
    for (const s of sessions) {
      const c = cellFor(s._id.t, s._id.b);
      if (!c) continue;
      if (s._id.wa) {
        c.block.whatsappCalling.calls += s.calls;
        c.block.whatsappCalling.talkSeconds += s.talk;
      }
      if (s._id.conf) {
        c.block.conference.calls += s.calls;
        c.block.conference.talkSeconds += s.talk;
      }
      const dir = s._id.dir === 'inbound' || s._id.dir === 'outbound' || s._id.dir === 'internal' ? s._id.dir : null;
      if (!dir) continue;
      const d = c.block.calls[dir];
      d.calls += s.calls;
      d.answered += s.answered;
      d.talkSeconds += s.talk;
    }

    // ---- billable seconds per operator (usage_records trunk legs) and DID rental days
    const trunks = await src.store.col<{ _id: string; name: string; operator: string }>('sip_trunks').find({}, { projection: { name: 1, operator: 1 } }).toArray();
    const operatorOf = new Map(trunks.map((t) => [t.name, t.operator]));
    const legs = await src.store
      .col('usage_records')
      .aggregate<{ _id: { t: string; b: string | null; dir: string; trunk: string | null }; secs: number; n: number }>([
        { $match: { kind: 'call_leg', leg_kind: 'trunk', app_id: appId, tenant_id: { $in: tenantIds }, status: { $ne: 'excluded' }, occurred_at: { $gte: range.start, $lt: range.endExcl } } },
        { $group: { _id: { t: '$tenant_id', b: bucketOf('$occurred_at'), dir: '$direction', trunk: '$trunk' }, secs: { $sum: '$quantity' }, n: { $sum: 1 } } },
        { $limit: AGG_LIMIT },
      ] as never[])
      .toArray();
    cap(legs);
    for (const l of legs) {
      const c = cellFor(l._id.t, l._id.b);
      if (!c) continue;
      const operator = (l._id.trunk ? operatorOf.get(l._id.trunk) : null) ?? 'unknown';
      const secs = Math.round(num(l.secs));
      // WhatsApp (Meta) trunk legs belong to the WhatsApp line, not to a carrier.
      if (operator !== 'meta') {
        const o = c.ops.get(operator) ?? { inbound: 0, outbound: 0, legs: 0 };
        if (l._id.dir === 'inbound') o.inbound += secs;
        else if (l._id.dir === 'outbound') o.outbound += secs;
        o.legs += l.n;
        c.ops.set(operator, o);
      }
      if (l._id.dir === 'inbound' || l._id.dir === 'outbound') c.block.calls[l._id.dir].billableSeconds += secs;
    }
    const rentals = await src.store
      .col('usage_records')
      .aggregate<{ _id: { t: string; b: string | null; h: string | null }; days: number }>([
        { $match: { kind: 'did_rental', app_id: appId, tenant_id: { $in: tenantIds }, status: { $ne: 'excluded' }, occurred_at: { $gte: range.start, $lt: range.endExcl } } },
        { $group: { _id: { t: '$tenant_id', b: bucketOf('$occurred_at'), h: '$number_hmac' }, days: { $sum: '$quantity' } } },
        { $limit: AGG_LIMIT },
      ] as never[])
      .toArray();
    cap(rentals);
    for (const r of rentals) {
      const c = cellFor(r._id.t, r._id.b);
      if (!c) continue;
      c.block.did.rentalDays = Math.round((c.block.did.rentalDays + num(r.days)) * 1_000_000) / 1_000_000;
      if (r._id.h) c.dids.add(r._id.h);
    }

    // ---- AI and translation sessions
    const aiAgg = async (coll: 'ai_sessions' | 'translation_sessions') =>
      src.store
        .col(coll)
        .aggregate<{ _id: { t: string; b: string | null }; sessions: number; ain: number; aout: number; tin: number; tout: number; tts: number; stt: number; tr: number }>([
          { $match: { app_id: appId, tenant_id: { $in: tenantIds }, started_at: { $gte: range.start, $lt: range.endExcl } } },
          {
            $group: {
              _id: { t: '$tenant_id', b: bucketOf('$started_at') },
              sessions: { $sum: 1 },
              ain: { $sum: { $ifNull: ['$usage.audio_in_ms', 0] } },
              aout: { $sum: { $ifNull: ['$usage.audio_out_ms', 0] } },
              tin: { $sum: { $ifNull: ['$usage.input_tokens', 0] } },
              tout: { $sum: { $ifNull: ['$usage.output_tokens', 0] } },
              tts: { $sum: { $ifNull: ['$usage.tts_chars', 0] } },
              stt: { $sum: { $ifNull: ['$usage.stt_ms', 0] } },
              tr: { $sum: { $ifNull: ['$usage.translate_chars', 0] } },
            },
          },
          { $limit: AGG_LIMIT },
        ] as never[])
        .toArray();
    const ai = await aiAgg('ai_sessions');
    cap(ai);
    for (const a of ai) {
      const c = cellFor(a._id.t, a._id.b);
      if (!c) continue;
      const t = c.block.ai;
      t.sessions += a.sessions;
      t.audioInMs += num(a.ain);
      t.audioOutMs += num(a.aout);
      t.inputTokens += num(a.tin);
      t.outputTokens += num(a.tout);
      t.ttsChars += num(a.tts);
      t.sttMs += num(a.stt);
    }
    const tr = await aiAgg('translation_sessions');
    cap(tr);
    for (const a of tr) {
      const c = cellFor(a._id.t, a._id.b);
      if (!c) continue;
      const t = c.block.translation;
      t.sessions += a.sessions;
      t.audioInMs += num(a.ain);
      t.audioOutMs += num(a.aout);
      t.translateChars += num(a.tr);
    }

    // ---- recordings (joined to the owning call session for the tenant)
    const recPipeline = (match: Record<string, unknown>, bucketField: string | null): never[] =>
      [
        { $match: { state: 'completed', deleted_at: null, size_bytes: { $type: 'number' }, ...match } },
        { $lookup: { from: 'call_sessions', localField: 'session_id', foreignField: '_id', as: 's', pipeline: [{ $project: { app_id: 1, tenant_id: 1 } }] } },
        { $set: { t: { $arrayElemAt: ['$s.tenant_id', 0] }, a: { $arrayElemAt: ['$s.app_id', 0] } } },
        { $match: { a: appId, t: { $in: tenantIds } } },
        { $group: { _id: { t: '$t', b: bucketField ? bucketOf(bucketField) : null }, n: { $sum: 1 }, bytes: { $sum: '$size_bytes' } } },
        { $limit: AGG_LIMIT },
      ] as never[];
    const newRecs = await src.store.col('recordings').aggregate<{ _id: { t: string; b: string | null }; n: number; bytes: number }>(recPipeline({ started_at: { $gte: range.start, $lt: range.endExcl } }, '$started_at')).toArray();
    cap(newRecs);
    for (const r of newRecs) {
      const c = cellFor(r._id.t, r._id.b);
      if (!c) continue;
      c.block.recording.recordings += r.n;
      c.block.recording.newBytes += num(r.bytes);
    }
    // Stored bytes at the end of the range: not bucketed (a stock, not a flow); attributed to the last bucket.
    const stored = await src.store.col('recordings').aggregate<{ _id: { t: string }; bytes: number }>(recPipeline({ started_at: { $lt: range.endExcl } }, null)).toArray();
    cap(stored);
    const lastBucket = fmt ? (opts.bucket === 'day' ? range.to : range.to.slice(0, 7)) : null;
    for (const r of stored) {
      const c = cellFor(r._id.t, lastBucket);
      if (c) c.block.recording.storedBytes += num(r.bytes);
    }

    // ---- channels: recurring basis from the append-only allocation history (one period per channel count, closed on change/release).
    // A period covers the UTC days [start day, end day); the state at the end of a day is the one charged, so a change never counts twice.
    type Period = { tenantId: string; channels: number; from: number; to: number };
    const dayOf = (d: Date) => Math.floor(d.getTime() / DAY) * DAY;
    const periods: Period[] = [];
    const hist = await src.store
      .col<{ tenant_id: string; channels: number; started_at: Date; ended_at: Date | null }>('channel_allocation_history')
      .find({ app_id: appId, tenant_id: { $in: tenantIds }, started_at: { $lt: range.endExcl }, $or: [{ ended_at: null }, { ended_at: { $gte: range.start } }] } as never, { projection: { tenant_id: 1, channels: 1, started_at: 1, ended_at: 1 }, limit: AGG_LIMIT })
      .toArray();
    cap(hist);
    for (const h of hist) {
      const from = Math.max(dayOf(h.started_at), range.start.getTime());
      const to = Math.min(h.ended_at ? dayOf(h.ended_at) : Infinity, range.endExcl.getTime());
      if (to > from) periods.push({ tenantId: h.tenant_id, channels: num(h.channels), from, to });
    }
    // Allocations made before the history existed have no period: they are held for the whole range (their start is unknown).
    const withHistory = new Set((await src.store.col<{ tenant_id: string }>('channel_allocation_history').distinct('tenant_id', { app_id: appId, tenant_id: { $in: tenantIds } } as never)) as string[]);
    const allocs = await src.store.col<{ _id: string; channels: number }>('channel_allocations').find({ app_id: appId, _id: { $in: tenantIds } } as never, { projection: { channels: 1 }, limit: AGG_LIMIT }).toArray();
    for (const a of allocs) if (!withHistory.has(a._id)) periods.push({ tenantId: a._id, channels: num(a.channels), from: range.start.getTime(), to: range.endExcl.getTime() });
    for (const p of periods) {
      const perBucket = new Map<string | null, number>();
      if (opts.bucket === 'none') perBucket.set(null, Math.round((p.to - p.from) / DAY));
      else for (let t = p.from; t < p.to; t += DAY) {
        const k = new Date(t).toISOString().slice(0, opts.bucket === 'day' ? 10 : 7);
        perBucket.set(k, (perBucket.get(k) ?? 0) + 1);
      }
      for (const [key, d] of perBucket) {
        const c = cellFor(p.tenantId, key);
        if (!c) continue;
        c.block.channels.allocated = Math.max(c.block.channels.allocated, p.channels);
        c.block.channels.channelDays += p.channels * d;
      }
    }
  }

  const rows: UsageReportRow[] = [...cells.values()]
    .map((c) => ({ workstationId: c.ws, agencyId: c.ag, bucket: c.bucket, usage: finish(c) }))
    .sort((a, b) => `${a.workstationId ?? ''}|${a.agencyId ?? ''}|${a.bucket ?? ''}`.localeCompare(`${b.workstationId ?? ''}|${b.agencyId ?? ''}|${b.bucket ?? ''}`));
  let totals = emptyBlock();
  for (const r of rows) totals = addBlocks(totals, r.usage);
  // distinct DIDs of the grand total are distinct across rows only when rows are disjoint; recompute precisely from the cells
  const allDids = new Set<string>();
  for (const c of cells.values()) for (const d of c.dids) allDids.add(d);
  totals.did.distinctDids = allDids.size;
  // channels.allocated is a stock: sum over distinct tenants, not over buckets
  if (opts.bucket !== 'none') {
    const seen = new Map<string, number>();
    for (const r of rows) seen.set(`${r.workstationId ?? ''}|${r.agencyId ?? ''}`, Math.max(seen.get(`${r.workstationId ?? ''}|${r.agencyId ?? ''}`) ?? 0, r.usage.channels.allocated));
    totals.channels.allocated = [...seen.values()].reduce((a, b) => a + b, 0);
  }
  return { applicationId: appId, from: range.from, to: range.to, period: range.period, groupBy: opts.groupBy, bucket: opts.bucket, truncated, rows, totals };
}

/** Day counts of every bucket in the range (the first and last month of a monthly report may be partial). */
export function bucketsOf(range: Range, bucket: 'day' | 'month'): { key: string; days: number }[] {
  const out = new Map<string, number>();
  for (let t = range.start.getTime(); t < range.endExcl.getTime(); t += DAY) {
    const k = new Date(t).toISOString().slice(0, bucket === 'day' ? 10 : 7);
    out.set(k, (out.get(k) ?? 0) + 1);
  }
  return [...out.entries()].map(([key, days]) => ({ key, days }));
}
