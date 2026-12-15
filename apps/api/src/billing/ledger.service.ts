import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isDuplicateKey, type Store } from '../database/mongo';
import type { RequestMeta } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import { BillingError, PERIOD_RE, periodOf, type LedgerDoc, type UsageRecordDoc } from './model';
import { CURRENCY_CODES, MoneyError, formatMoney, parseSignedMoney, type Currency } from './money';
import { ratedView, type RatedView } from './rate-card.service';
import type { RatingRunView } from './rater.service';

/**
 * Ledger reads and the owner's adjustments (ADR-45). The ledger is insert-only at the database
 * role level: an adjustment is a new entry, never an edit.
 */

const period = z.string().regex(PERIOD_RE, 'YYYY-MM');
const limit = z.coerce.number().int().min(1).max(200).default(50);

export const LedgerQuery = z.object({ side: z.enum(['cost', 'price']).optional(), appId: z.string().max(64).optional(), trunk: z.string().max(64).optional(), period: period.optional(), cursor: z.string().max(400).optional(), limit });
export const UsageQuery = z.object({
  appId: z.string().max(64).optional(),
  kind: z.enum(['call_leg', 'did_rental', 'recording_storage', 'ai_tokens', 'ai_audio', 'translation']).optional(),
  status: z.enum(['provisional', 'final', 'unrated', 'excluded']).optional(),
  period: period.optional(),
  trunk: z.string().max(64).optional(),
  cursor: z.string().max(400).optional(),
  limit,
});
export const AdjustmentInput = z
  .object({ appId: z.string().uuid(), side: z.enum(['cost', 'price']), currency: z.enum(CURRENCY_CODES), amount: z.string().trim().max(24), reason: z.string().trim().min(5).max(300), period: period.optional(), reference: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional() })
  .strict();

export interface LedgerEntryView {
  id: string;
  usageId: string | null;
  side: 'cost' | 'price';
  entryType: 'charge' | 'reversal' | 'adjustment';
  reverses: string | null;
  appId: string | null;
  trunk: string | null;
  kind: string;
  period: string;
  currency: string;
  amountMicros: number;
  amount: string;
  units: number;
  reason: string | null;
  createdAt: string;
  createdBy: string;
}

export interface UsageRecordView {
  id: string;
  kind: string;
  source: string;
  occurredAt: string;
  endedAt: string | null;
  period: string;
  appId: string | null;
  appName: string | null;
  tenantId: string | null;
  sessionId: string | null;
  trunk: string | null;
  endpoint: string | null;
  direction: string | null;
  legKind: string | null;
  numberPrefix: string | null;
  quantity: number;
  quantityUnit: string;
  runtimeSeconds: number | null;
  cdrBillsec: number | null;
  status: 'provisional' | 'final' | 'unrated' | 'excluded';
  flags: string[];
  cost: RatedView | null;
  price: RatedView | null;
}

export interface BillingSummaryView {
  period: string;
  currencies: string[];
  byApp: { appId: string | null; appName: string; currency: string; priceMicros: number; price: string; costMicros: number; cost: string; marginMicros: number; margin: string }[];
  byTrunk: { trunk: string; currency: string; costMicros: number; cost: string; seconds: number }[];
  counts: { provisional: number; unrated: number; final: number };
  lastRun: RatingRunView | null;
}

export const entryView = (e: LedgerDoc): LedgerEntryView => ({
  id: e._id,
  usageId: e.usage_id,
  side: e.side,
  entryType: e.entry_type,
  reverses: e.reverses,
  appId: e.app_id,
  trunk: e.trunk,
  kind: e.kind,
  period: e.period,
  currency: e.currency,
  amountMicros: e.amount_micros,
  amount: formatMoney(e.amount_micros, e.currency),
  units: e.units,
  reason: e.reason,
  createdAt: e.created_at.toISOString(),
  createdBy: e.created_by,
});

const enc = (t: Date, id: string) => Buffer.from(JSON.stringify([t.getTime(), id])).toString('base64url');
function dec(c: string): { t: Date; id: string } {
  try {
    const [ms, id] = JSON.parse(Buffer.from(c, 'base64url').toString()) as [number, string];
    if (typeof ms !== 'number' || typeof id !== 'string' || id.length > 300) throw new Error('bad');
    return { t: new Date(ms), id };
  } catch {
    throw new BillingError('validation_failed', 'invalid cursor');
  }
}

export class LedgerService {
  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
    private readonly lastRun: () => RatingRunView | null,
  ) {}

  private onAdjusted: ((doc: LedgerDoc) => Promise<void>) | null = null;

  /** Called after an adjustment row was written (the application is told through billing.adjusted); failures never undo the adjustment. */
  useAdjustedPublisher(fn: (doc: LedgerDoc) => Promise<void>): void {
    this.onAdjusted = fn;
  }

  private col() {
    return this.store.col<LedgerDoc>('usage_ledger');
  }

  async list(raw: unknown): Promise<{ items: LedgerEntryView[]; nextCursor: string | null }> {
    const q = LedgerQuery.parse(raw ?? {});
    const and: Record<string, unknown>[] = [];
    if (q.side) and.push({ side: q.side });
    if (q.appId) and.push({ app_id: q.appId });
    if (q.trunk) and.push({ trunk: q.trunk });
    if (q.period) and.push({ period: q.period });
    if (q.cursor) {
      const c = dec(q.cursor);
      and.push({ $or: [{ created_at: { $lt: c.t } }, { created_at: c.t, _id: { $lt: c.id } }] });
    }
    const rows = await this.col()
      .find(and.length ? { $and: and } : {}, { sort: { created_at: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return { items: page.map(entryView), nextCursor: rows.length > q.limit && last ? enc(last.created_at, last._id) : null };
  }

  /** Sums per group; reversals are negative so the totals are net. */
  async totals(side: 'cost' | 'price', period: string, groupBy: 'app' | 'trunk' | 'kind'): Promise<{ key: string | null; currency: string; amountMicros: number; units: number; entries: number }[]> {
    if (!PERIOD_RE.test(period)) throw new BillingError('validation_failed', 'period must be YYYY-MM');
    const field = groupBy === 'app' ? '$app_id' : groupBy === 'trunk' ? '$trunk' : '$kind';
    const rows = await this.col()
      .aggregate<{ _id: { k: string | null; c: string }; a: number; u: number; n: number }>([
        { $match: { side, period } },
        { $group: { _id: { k: field, c: '$currency' }, a: { $sum: '$amount_micros' }, u: { $sum: '$units' }, n: { $sum: 1 } } },
        { $sort: { '_id.k': 1, '_id.c': 1 } },
        { $limit: 1000 },
      ])
      .toArray();
    return rows.map((r) => ({ key: r._id.k, currency: r._id.c, amountMicros: r.a, units: r.u, entries: r.n }));
  }

  async adjust(raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<LedgerEntryView> {
    const p = AdjustmentInput.safeParse(raw ?? {});
    if (!p.success) throw new BillingError('validation_failed', 'the adjustment is invalid', p.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    let micros: number;
    try {
      micros = parseSignedMoney(p.data.amount);
    } catch (err) {
      if (err instanceof MoneyError) throw new BillingError('invalid_money', err.message, [{ path: 'amount', message: err.message }]);
      throw err;
    }
    if (micros === 0) throw new BillingError('invalid_money', 'the amount must not be zero', [{ path: 'amount', message: 'must not be zero' }]);
    if (!(await this.store.col('applications').findOne({ _id: p.data.appId as never }))) throw new BillingError('not_found', 'application not found');
    const at = this.now();
    const per = p.data.period ?? periodOf(at);
    const issued = await this.store.col('invoices').findOne({ app_id: p.data.appId, period: per, state: 'issued' });
    if (issued) throw new BillingError('period_invoiced', `${per} already has an issued usage statement for this application; void it first`);
    // A client-chosen reference makes a retried request idempotent: the entry that already exists is returned.
    const id = p.data.reference ? `adj:ref:${p.data.reference}` : `adj:${randomUUID()}`;
    if (p.data.reference) {
      const prior = await this.col().findOne({ _id: id });
      if (prior) return entryView(prior);
    }
    const doc: LedgerDoc = {
      _id: id,
      usage_id: null,
      side: p.data.side,
      entry_type: 'adjustment',
      reverses: null,
      app_id: p.data.appId,
      tenant_id: null,
      trunk: null,
      kind: 'adjustment',
      period: per,
      currency: p.data.currency as Currency,
      amount_micros: micros,
      units: 0,
      card: null,
      reason: p.data.reason,
      created_at: at,
      created_by: actorId,
    };
    try {
      await this.col().insertOne(doc);
    } catch (err) {
      if (p.data.reference && isDuplicateKey(err)) return entryView((await this.col().findOne({ _id: id }))!);
      throw err;
    }
    await this.audit.append({ actorType: 'owner', actorId, action: 'billing.adjustment.created', targetType: 'usage_ledger', targetId: doc._id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { appId: doc.app_id, side: doc.side, currency: doc.currency, amountMicros: micros, period: per, reason: doc.reason } });
    if (this.onAdjusted) await this.onAdjusted(doc).catch(() => undefined);
    return entryView(doc);
  }

  // ------------------------------------------------------------------ usage records

  async usageList(raw: unknown): Promise<{ items: UsageRecordView[]; nextCursor: string | null }> {
    const q = UsageQuery.parse(raw ?? {});
    const and: Record<string, unknown>[] = [];
    for (const [k, f] of [['appId', 'app_id'], ['kind', 'kind'], ['status', 'status'], ['period', 'period'], ['trunk', 'trunk']] as const) if (q[k]) and.push({ [f]: q[k] });
    if (q.cursor) {
      const c = dec(q.cursor);
      and.push({ $or: [{ occurred_at: { $lt: c.t } }, { occurred_at: c.t, _id: { $lt: c.id } }] });
    }
    const rows = await this.store
      .col<UsageRecordDoc>('usage_records')
      .find(and.length ? { $and: and } : {}, { sort: { occurred_at: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    const names = await this.appNames(page.map((r) => r.app_id));
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({
        id: r._id,
        kind: r.kind,
        source: r.source,
        occurredAt: r.occurred_at.toISOString(),
        endedAt: r.ended_at ? r.ended_at.toISOString() : null,
        period: r.period,
        appId: r.app_id,
        appName: r.app_id ? (names.get(r.app_id) ?? null) : null,
        tenantId: r.tenant_id,
        sessionId: r.session_id,
        trunk: r.trunk,
        endpoint: r.endpoint,
        direction: r.direction,
        legKind: r.leg_kind,
        numberPrefix: r.number_prefix,
        quantity: r.quantity,
        quantityUnit: r.quantity_unit,
        runtimeSeconds: r.runtime_seconds,
        cdrBillsec: r.cdr_billsec,
        status: r.status,
        flags: r.flags,
        cost: ratedView(r.rating.cost),
        price: ratedView(r.rating.price),
      })),
      nextCursor: rows.length > q.limit && last ? enc(last.occurred_at, last._id) : null,
    };
  }

  async appNames(ids: (string | null)[]): Promise<Map<string, string>> {
    const uniq = [...new Set(ids.filter((i): i is string => !!i))];
    if (!uniq.length) return new Map();
    const apps = await this.store.col<{ _id: string; name: string }>('applications').find({ _id: { $in: uniq } as never }, { projection: { name: 1 } }).toArray();
    return new Map(apps.map((a) => [a._id, a.name]));
  }

  async summary(period: string): Promise<BillingSummaryView> {
    if (!PERIOD_RE.test(period)) throw new BillingError('validation_failed', 'period must be YYYY-MM');
    const [price, cost, trunks, counts] = await Promise.all([
      this.col()
        .aggregate<{ _id: { a: string | null; c: Currency }; m: number }>([{ $match: { side: 'price', period } }, { $group: { _id: { a: '$app_id', c: '$currency' }, m: { $sum: '$amount_micros' } } }, { $limit: 2000 }])
        .toArray(),
      this.col()
        .aggregate<{ _id: { a: string | null; c: Currency }; m: number }>([{ $match: { side: 'cost', period } }, { $group: { _id: { a: '$app_id', c: '$currency' }, m: { $sum: '$amount_micros' } } }, { $limit: 2000 }])
        .toArray(),
      this.col()
        .aggregate<{ _id: { t: string; c: Currency }; m: number; u: number }>([
          { $match: { side: 'cost', period, trunk: { $type: 'string' }, kind: 'call_leg' } },
          { $group: { _id: { t: '$trunk', c: '$currency' }, m: { $sum: '$amount_micros' }, u: { $sum: '$units' } } },
          { $sort: { '_id.t': 1 } },
          { $limit: 500 },
        ])
        .toArray(),
      this.store
        .col<UsageRecordDoc>('usage_records')
        .aggregate<{ _id: string; n: number }>([{ $match: { period } }, { $group: { _id: '$status', n: { $sum: 1 } } }])
        .toArray(),
    ]);
    const keys = new Map<string, { appId: string | null; currency: Currency; price: number; cost: number }>();
    for (const [rows, f] of [[price, 'price'], [cost, 'cost']] as const) {
      for (const r of rows) {
        const k = `${r._id.a ?? ''}|${r._id.c}`;
        const e = keys.get(k) ?? { appId: r._id.a, currency: r._id.c, price: 0, cost: 0 };
        e[f] += r.m;
        keys.set(k, e);
      }
    }
    const names = await this.appNames([...keys.values()].map((k) => k.appId));
    const n = (s: string) => counts.find((c) => c._id === s)?.n ?? 0;
    return {
      period,
      currencies: [...new Set([...keys.values()].map((k) => k.currency))].sort(),
      byApp: [...keys.values()]
        .sort((a, b) => (a.appId ?? '').localeCompare(b.appId ?? ''))
        .map((k) => ({
          appId: k.appId,
          appName: k.appId ? (names.get(k.appId) ?? k.appId) : 'Owner and unattributed',
          currency: k.currency,
          priceMicros: k.price,
          price: formatMoney(k.price, k.currency),
          costMicros: k.cost,
          cost: formatMoney(k.cost, k.currency),
          marginMicros: k.price - k.cost,
          margin: formatMoney(k.price - k.cost, k.currency),
        })),
      byTrunk: trunks.map((t) => ({ trunk: t._id.t, currency: t._id.c, costMicros: t.m, cost: formatMoney(t.m, t._id.c), seconds: t.u })),
      counts: { provisional: n('provisional'), unrated: n('unrated'), final: n('final') },
      lastRun: this.lastRun(),
    };
  }
}
