import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isDuplicateKey, type Store } from '../database/mongo';
import type { RequestMeta } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import { BillingError, DEFAULT_BILLING_SETTINGS, DISCLAIMER, PERIOD_RE, periodOf, type BillingSettings, type LedgerDoc } from './model';
import { CURRENCY_CODES, formatMoney, mulDivHalfUp, roundToMinor, type Currency } from './money';

/**
 * Usage statements (ADR-45, section 5.5). They summarise metered usage from the price side of the
 * ledger for one application, one closed month and one currency. They are not tax invoices. An
 * issued statement is frozen together with a checksum of the ledger entries behind it; voiding it
 * never touches the ledger.
 */

export interface InvoiceLineDoc {
  kind: string;
  description: string;
  quantity: number;
  unit: string;
  amount_micros: number;
}

export interface InvoiceDoc {
  _id: string;
  number: string;
  app_id: string;
  period: string;
  currency: Currency;
  state: 'issued' | 'void';
  lines: InvoiceLineDoc[];
  subtotal_micros: number;
  tax_bps: number;
  tax_label: string;
  tax_micros: number;
  total_micros: number;
  ledger_count: number;
  ledger_checksum: string;
  issued_at: Date;
  issued_by: string;
  voided_at: Date | null;
  voided_by: string | null;
  void_reason: string | null;
}

export interface InvoiceLineView {
  kind: string;
  description: string;
  quantity: number;
  unit: string;
  amountMicros: number;
  amount: string;
}

export interface InvoicePreviewView {
  appId: string;
  appName: string;
  period: string;
  currency: string;
  lines: InvoiceLineView[];
  subtotalMicros: number;
  subtotal: string;
  taxBps: number;
  taxLabel: string;
  taxMicros: number;
  tax: string;
  totalMicros: number;
  total: string;
  blockers: { provisional: number; unrated: number };
  periodOpen: boolean;
  existingInvoiceId: string | null;
  disclaimer: string;
}

export interface InvoiceView extends Omit<InvoicePreviewView, 'blockers' | 'periodOpen' | 'existingInvoiceId'> {
  id: string;
  number: string;
  state: 'issued' | 'void';
  issuedAt: string;
  voidedAt: string | null;
  voidReason: string | null;
  ledgerCount: number;
  ledgerChecksum: string;
}

const period = z.string().regex(PERIOD_RE, 'YYYY-MM');
export const PreviewQuery = z.object({ appId: z.string().uuid(), period, currency: z.enum(CURRENCY_CODES) });
export const IssueInput = z.object({ appId: z.string().uuid(), period, currency: z.enum(CURRENCY_CODES), allowUnrated: z.boolean().optional() }).strict();
export const VoidInput = z.object({ reason: z.string().trim().min(5).max(300) }).strict();
export const InvoiceListQuery = z.object({ appId: z.string().uuid().optional(), period: period.optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });

const KIND_LINE: Record<string, { description: string; unit: string; divisor: number }> = {
  call_leg: { description: 'Call minutes', unit: 'minute', divisor: 60 },
  did_rental: { description: 'DID rental', unit: 'day', divisor: 1 },
  recording_storage: { description: 'Recording storage', unit: 'GB-day', divisor: 1e9 },
  ai_tokens: { description: 'AI tokens', unit: 'thousand tokens', divisor: 1000 },
  ai_audio: { description: 'AI audio minutes', unit: 'minute', divisor: 60 },
  translation: { description: 'Translation minutes', unit: 'minute', divisor: 60 },
  adjustment: { description: 'Adjustments', unit: 'adjustment', divisor: 1 },
};
const DIRECTION_WORD: Record<string, string> = { inbound: 'Inbound', outbound: 'Outbound', internal: 'Internal' };

const round2 = (n: number) => Math.round(n * 100) / 100;

function csvCell(v: string | number): string {
  let s = String(v);
  // Spreadsheet formula injection: a leading = + - @ would be evaluated by Excel.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export class InvoiceService {
  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
  ) {}

  private col() {
    return this.store.col<InvoiceDoc>('invoices');
  }

  private async settings(): Promise<BillingSettings> {
    const d = await this.store.col<{ value: Partial<BillingSettings> }>('server_settings').findOne({ _id: 'billing.settings' as never });
    return { ...DEFAULT_BILLING_SETTINGS, ...(d?.value ?? {}) };
  }

  private async app(appId: string): Promise<{ _id: string; name: string }> {
    const a = await this.store.col<{ _id: string; name: string }>('applications').findOne({ _id: appId as never });
    if (!a) throw new BillingError('not_found', 'application not found');
    return a;
  }

  private parseQuery<T extends z.ZodType>(schema: T, raw: unknown): z.infer<T> {
    const r = schema.safeParse(raw ?? {});
    if (!r.success) throw new BillingError('validation_failed', 'the request is invalid', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    return r.data;
  }

  private lineView(l: InvoiceLineDoc, c: Currency): InvoiceLineView {
    return { kind: l.kind, description: l.description, quantity: l.quantity, unit: l.unit, amountMicros: l.amount_micros, amount: formatMoney(l.amount_micros, c) };
  }

  /** Price-side groups (kind, direction) of one application, month and currency; amounts rounded per line. */
  private async groups(appId: string, per: string, currency: Currency): Promise<(InvoiceLineDoc & { direction: string | null })[]> {
    const rows = await this.store
      .col<LedgerDoc>('usage_ledger')
      .aggregate<{ _id: { kind: string; dir: string | null }; amount: number; units: number }>([
        { $match: { side: 'price', app_id: appId, period: per, currency } },
        { $lookup: { from: 'usage_records', localField: 'usage_id', foreignField: '_id', as: 'u', pipeline: [{ $project: { direction: 1 } }] } },
        { $group: { _id: { kind: '$kind', dir: { $ifNull: [{ $arrayElemAt: ['$u.direction', 0] }, null] } }, amount: { $sum: '$amount_micros' }, units: { $sum: '$units' } } },
        { $sort: { '_id.kind': 1, '_id.dir': 1 } },
        { $limit: 200 },
      ])
      .toArray();
    const lines: (InvoiceLineDoc & { direction: string | null })[] = [];
    for (const r of rows) {
      const def = KIND_LINE[r._id.kind] ?? { description: r._id.kind, unit: 'unit', divisor: 1 };
      const amount = roundToMinor(r.amount, currency);
      const quantity = r._id.kind === 'adjustment' ? 1 : round2(r.units / def.divisor);
      if (amount === 0 && quantity === 0) continue;
      const word = r._id.kind === 'call_leg' && r._id.dir ? `${DIRECTION_WORD[r._id.dir] ?? r._id.dir} call minutes` : def.description;
      lines.push({ kind: r._id.kind, description: word.slice(0, 120), quantity, unit: def.unit, amount_micros: amount, direction: r._id.kind === 'call_leg' ? r._id.dir : null });
    }
    return lines;
  }

  private async buildLines(appId: string, per: string, currency: Currency): Promise<InvoiceLineDoc[]> {
    return (await this.groups(appId, per, currency)).map(({ direction: _d, ...l }) => l);
  }

  /** The application's own running charges for a month (public API): price side only, never cost. */
  async appSummary(appId: string, per: string, currency?: Currency): Promise<{ period: string; currency: string; lines: { kind: string; direction: string | null; quantity: number; unit: string; amountMicros: number; amount: string }[]; totalMicros: number; total: string; provisional: number; unrated: number }> {
    if (!PERIOD_RE.test(per)) throw new BillingError('validation_failed', 'period must be YYYY-MM');
    let cur = currency;
    if (!cur) {
      const found = await this.store
        .col<LedgerDoc>('usage_ledger')
        .aggregate<{ _id: Currency; m: number }>([{ $match: { side: 'price', app_id: appId, period: per } }, { $group: { _id: '$currency', m: { $sum: '$amount_micros' } } }])
        .toArray();
      cur = found.sort((x, y) => Math.abs(y.m) - Math.abs(x.m))[0]?._id ?? (await this.settings()).defaultCurrency;
    }
    const lines = await this.groups(appId, per, cur);
    const usage = this.store.col('usage_records');
    const [provisional, unrated] = await Promise.all([usage.countDocuments({ app_id: appId, period: per, status: 'provisional' }), usage.countDocuments({ app_id: appId, period: per, status: 'unrated' })]);
    const total = lines.reduce((x, l) => x + l.amount_micros, 0);
    return { period: per, currency: cur, lines: lines.map((l) => ({ kind: l.kind, direction: l.direction, quantity: l.quantity, unit: l.unit, amountMicros: l.amount_micros, amount: formatMoney(l.amount_micros, cur!) })), totalMicros: total, total: formatMoney(total, cur), provisional, unrated };
  }

  /** Issued (or void) statements of one application: the public API lists only these. */
  async listForApp(appId: string, raw: unknown): Promise<{ items: InvoiceView[]; nextCursor: string | null }> {
    return this.list({ ...(raw as object), appId });
  }

  private totals(lines: InvoiceLineDoc[], taxBps: number, currency: Currency) {
    const subtotal = lines.reduce((a, l) => a + l.amount_micros, 0);
    const tax = roundToMinor(mulDivHalfUp(subtotal, taxBps, 10_000), currency);
    return { subtotal, tax, total: subtotal + tax };
  }

  async preview(raw: unknown): Promise<InvoicePreviewView> {
    const q = this.parseQuery(PreviewQuery, raw);
    const app = await this.app(q.appId);
    const s = await this.settings();
    const lines = await this.buildLines(q.appId, q.period, q.currency);
    const t = this.totals(lines, s.taxBps, q.currency);
    const usage = this.store.col('usage_records');
    const [provisional, unrated, existing] = await Promise.all([
      usage.countDocuments({ app_id: q.appId, period: q.period, status: 'provisional' }),
      usage.countDocuments({ app_id: q.appId, period: q.period, status: 'unrated' }),
      this.col().findOne({ app_id: q.appId, period: q.period, currency: q.currency, state: 'issued' }),
    ]);
    return {
      appId: q.appId,
      appName: app.name,
      period: q.period,
      currency: q.currency,
      lines: lines.map((l) => this.lineView(l, q.currency)),
      subtotalMicros: t.subtotal,
      subtotal: formatMoney(t.subtotal, q.currency),
      taxBps: s.taxBps,
      taxLabel: s.taxLabel,
      taxMicros: t.tax,
      tax: formatMoney(t.tax, q.currency),
      totalMicros: t.total,
      total: formatMoney(t.total, q.currency),
      blockers: { provisional, unrated },
      periodOpen: q.period >= periodOf(this.now()),
      existingInvoiceId: existing?._id ?? null,
      disclaimer: DISCLAIMER,
    };
  }

  private async checksum(appId: string, per: string, currency: Currency): Promise<{ count: number; sha: string }> {
    const h = createHash('sha256');
    let count = 0;
    const cursor = this.store.col<LedgerDoc>('usage_ledger').find({ side: 'price', app_id: appId, period: per, currency }, { projection: { _id: 1, amount_micros: 1 }, sort: { _id: 1 }, allowDiskUse: true });
    for await (const e of cursor) {
      h.update(`${e._id}:${e.amount_micros}\n`);
      count++;
    }
    return { count, sha: h.digest('hex') };
  }

  async issue(raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<InvoiceView> {
    const input = this.parseQuery(IssueInput, raw);
    const p = await this.preview({ appId: input.appId, period: input.period, currency: input.currency });
    if (p.periodOpen) throw new BillingError('period_open', 'the month has not ended yet; a usage statement can only be issued for a closed month');
    if (p.existingInvoiceId) throw new BillingError('invoice_exists', 'a usage statement is already issued for this application, month and currency; void it first', [], { invoiceId: p.existingInvoiceId });
    if ((p.blockers.provisional > 0 || p.blockers.unrated > 0) && !input.allowUnrated) {
      throw new BillingError('unrated_usage', 'some usage of this month is still provisional or has no matching rate', [], { provisional: p.blockers.provisional, unrated: p.blockers.unrated });
    }
    if (!p.lines.length) throw new BillingError('validation_failed', 'there is nothing to bill for this application and month');
    const s = await this.settings();
    const sum = await this.checksum(input.appId, input.period, input.currency);
    const at = this.now();
    const year = at.getUTCFullYear();
    let doc: InvoiceDoc;
    try {
      doc = await this.store.transaction(async (tx) => {
        const seq = await this.store.col<{ _id: string; n: number }>('counters').findOneAndUpdate({ _id: `invoice_seq:${year}` }, { $inc: { n: 1 } }, { upsert: true, returnDocument: 'after', session: tx });
        const d: InvoiceDoc = {
          _id: randomUUID(),
          number: `${s.invoicePrefix}-${year}-${String(seq!.n).padStart(6, '0')}`,
          app_id: input.appId,
          period: input.period,
          currency: input.currency,
          state: 'issued',
          lines: p.lines.map((l) => ({ kind: l.kind, description: l.description, quantity: l.quantity, unit: l.unit, amount_micros: l.amountMicros })),
          subtotal_micros: p.subtotalMicros,
          tax_bps: p.taxBps,
          tax_label: p.taxLabel,
          tax_micros: p.taxMicros,
          total_micros: p.totalMicros,
          ledger_count: sum.count,
          ledger_checksum: sum.sha,
          issued_at: at,
          issued_by: actorId,
          voided_at: null,
          voided_by: null,
          void_reason: null,
        };
        await this.col().insertOne(d, { session: tx });
        return d;
      });
    } catch (err) {
      if (isDuplicateKey(err)) throw new BillingError('invoice_exists', 'a usage statement is already issued for this application, month and currency');
      throw err;
    }
    await this.audit.append({ actorType: 'owner', actorId, action: 'billing.invoice.issued', targetType: 'invoice', targetId: doc._id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { number: doc.number, appId: doc.app_id, period: doc.period, currency: doc.currency, totalMicros: doc.total_micros, allowUnrated: !!input.allowUnrated } });
    return this.view(doc, p.appName);
  }

  async void(id: string, raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<InvoiceView> {
    const { reason } = this.parseQuery(VoidInput, raw);
    const cur = await this.col().findOne({ _id: id });
    if (!cur) throw new BillingError('not_found', 'usage statement not found');
    if (cur.state === 'void') throw new BillingError('invoice_void', 'the usage statement is already void');
    const at = this.now();
    const r = await this.col().findOneAndUpdate({ _id: id, state: 'issued' }, { $set: { state: 'void', voided_at: at, voided_by: actorId, void_reason: reason } }, { returnDocument: 'after' });
    if (!r) throw new BillingError('invoice_void', 'the usage statement is already void');
    await this.audit.append({ actorType: 'owner', actorId, action: 'billing.invoice.voided', targetType: 'invoice', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { number: r.number, reason } });
    return this.view(r);
  }

  async view(d: InvoiceDoc, appName?: string): Promise<InvoiceView> {
    const name = appName ?? (await this.store.col<{ name: string }>('applications').findOne({ _id: d.app_id as never }))?.name ?? d.app_id;
    return {
      id: d._id,
      number: d.number,
      state: d.state,
      appId: d.app_id,
      appName: name,
      period: d.period,
      currency: d.currency,
      lines: d.lines.map((l) => this.lineView(l, d.currency)),
      subtotalMicros: d.subtotal_micros,
      subtotal: formatMoney(d.subtotal_micros, d.currency),
      taxBps: d.tax_bps,
      taxLabel: d.tax_label,
      taxMicros: d.tax_micros,
      tax: formatMoney(d.tax_micros, d.currency),
      totalMicros: d.total_micros,
      total: formatMoney(d.total_micros, d.currency),
      issuedAt: d.issued_at.toISOString(),
      voidedAt: d.voided_at ? d.voided_at.toISOString() : null,
      voidReason: d.void_reason,
      ledgerCount: d.ledger_count,
      ledgerChecksum: d.ledger_checksum,
      disclaimer: DISCLAIMER,
    };
  }

  async get(id: string): Promise<InvoiceView> {
    const d = await this.col().findOne({ _id: id });
    if (!d) throw new BillingError('not_found', 'usage statement not found');
    return this.view(d);
  }

  /** Statements of one application (used by the public API: never exposes another app's). */
  async getForApp(appId: string, id: string): Promise<InvoiceView> {
    const d = await this.col().findOne({ _id: id, app_id: appId });
    if (!d) throw new BillingError('not_found', 'usage statement not found');
    return this.view(d);
  }

  async list(raw: unknown): Promise<{ items: InvoiceView[]; nextCursor: string | null }> {
    const q = this.parseQuery(InvoiceListQuery, raw);
    const and: Record<string, unknown>[] = [];
    if (q.appId) and.push({ app_id: q.appId });
    if (q.period) and.push({ period: q.period });
    if (q.cursor) {
      try {
        const [ms, id] = JSON.parse(Buffer.from(q.cursor, 'base64url').toString()) as [number, string];
        and.push({ $or: [{ issued_at: { $lt: new Date(ms) } }, { issued_at: new Date(ms), _id: { $lt: id } }] });
      } catch {
        throw new BillingError('validation_failed', 'invalid cursor');
      }
    }
    const rows = await this.col()
      .find(and.length ? { $and: and } : {}, { sort: { issued_at: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      items: await Promise.all(page.map((d) => this.view(d))),
      nextCursor: rows.length > q.limit && last ? Buffer.from(JSON.stringify([last.issued_at.getTime(), last._id])).toString('base64url') : null,
    };
  }

  /** CSV or JSON text of a statement. No phone numbers: the ledger holds none. */
  async download(id: string, format: 'csv' | 'json'): Promise<{ filename: string; contentType: string; body: string }> {
    const v = await this.get(id);
    if (format === 'json') return { filename: `${v.number}.json`, contentType: 'application/json; charset=utf-8', body: `${JSON.stringify(v, null, 2)}\n` };
    const rows = [['number', 'app', 'period', 'kind', 'description', 'quantity', 'unit', 'amount', 'currency'], ...v.lines.map((l) => [v.number, v.appName, v.period, l.kind, l.description, l.quantity, l.unit, l.amount, v.currency])];
    rows.push([v.number, v.appName, v.period, 'subtotal', 'Subtotal', '', '', v.subtotal, v.currency]);
    if (v.taxBps > 0) rows.push([v.number, v.appName, v.period, 'tax', v.taxLabel || 'Tax', '', '', v.tax, v.currency]);
    rows.push([v.number, v.appName, v.period, 'total', 'Total', '', '', v.total, v.currency]);
    const body = `${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n# ${DISCLAIMER}\r\n`;
    return { filename: `${v.number}.csv`, contentType: 'text/csv; charset=utf-8', body };
  }
}
