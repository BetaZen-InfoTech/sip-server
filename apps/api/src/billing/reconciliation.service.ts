import { z } from 'zod';
import type { Store } from '../database/mongo';
import type { RequestMeta } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import { FINAL_STATES, type CallSessionDoc } from '../telephony/call-model';
import { BillingError, PERIOD_RE, periodEnd, periodStart, type LedgerDoc, type UsageRecordDoc } from './model';
import { CURRENCIES, CURRENCY_CODES, MoneyError, formatMoney, parseMoney, type Currency } from './money';

/**
 * Reconciliation against operator statements (section 5.6). The computed cost comes from the cost
 * side of the ledger; the owner enters what the operator's statement says and the variance is
 * stored. Nothing here changes usage or the ledger.
 */

interface ReconDoc {
  _id: string;
  period: string;
  trunk: string;
  computed_cost_micros: number;
  currency: Currency;
  statement_micros: number | null;
  variance_micros: number | null;
  counts: Record<string, number>;
  status: 'open' | 'matched' | 'variance';
  note: string;
  updated_at: Date;
  updated_by: string;
}

export interface TrunkReconciliationView {
  trunk: string;
  currency: string;
  computedCostMicros: number;
  computedCost: string;
  statementMicros: number | null;
  statement: string | null;
  varianceMicros: number | null;
  variance: string | null;
  status: 'open' | 'matched' | 'variance';
  note: string;
  counts: { legs: number; final: number; provisional: number; noCdr: number; cdrOnly: number; billsecMismatch: number; unrated: number };
}

export interface ReconciliationView {
  period: string;
  trunks: TrunkReconciliationView[];
  missingUsage: number;
}

export const StatementInput = z.object({ statementAmount: z.string().trim().max(24), currency: z.enum(CURRENCY_CODES), note: z.string().max(500).default('') }).strict();

export class ReconciliationService {
  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
  ) {}

  private col() {
    return this.store.col<ReconDoc>('billing_reconciliations');
  }

  private async cost(period: string): Promise<Map<string, { currency: Currency; micros: number }>> {
    const rows = await this.store
      .col<LedgerDoc>('usage_ledger')
      .aggregate<{ _id: { t: string; c: Currency }; m: number }>([{ $match: { side: 'cost', period, trunk: { $type: 'string' } } }, { $group: { _id: { t: '$trunk', c: '$currency' }, m: { $sum: '$amount_micros' } } }, { $limit: 1000 }])
      .toArray();
    const out = new Map<string, { currency: Currency; micros: number }>();
    for (const r of rows) {
      const cur = out.get(r._id.t);
      // One currency per trunk and month: the one with the larger absolute amount if two were ever used.
      if (!cur || Math.abs(r.m) > Math.abs(cur.micros)) out.set(r._id.t, { currency: r._id.c, micros: r.m });
    }
    return out;
  }

  private async counts(period: string, trunk: string): Promise<TrunkReconciliationView['counts']> {
    const usage = this.store.col<UsageRecordDoc>('usage_records');
    const base = { period, trunk, kind: 'call_leg' as const };
    const [legs, final, provisional, noCdr, cdrOnly, mismatch, unrated] = await Promise.all([
      usage.countDocuments(base),
      usage.countDocuments({ ...base, status: 'final' }),
      usage.countDocuments({ ...base, status: 'provisional' }),
      usage.countDocuments({ ...base, flags: 'no_cdr' }),
      usage.countDocuments({ ...base, flags: 'cdr_only' }),
      usage.countDocuments({ ...base, flags: 'billsec_mismatch' }),
      usage.countDocuments({ ...base, status: 'unrated' }),
    ]);
    return { legs, final, provisional, noCdr, cdrOnly, billsecMismatch: mismatch, unrated };
  }

  /** Sessions of the month that have call legs but no usage record at all (bounded scan). */
  private async missingUsage(period: string): Promise<number> {
    const settled = new Date(this.now().getTime() - 120_000);
    const to = new Date(Math.min(periodEnd(period).getTime(), settled.getTime()));
    const sessions = await this.store
      .col<CallSessionDoc>('call_sessions')
      .find({ ended_at: { $gte: periodStart(period), $lt: to }, state: { $in: [...FINAL_STATES] } }, { projection: { _id: 1, legs: 1 }, limit: 5000 })
      .toArray();
    const withLegs = sessions.filter((s) => s.legs.some((l) => l.channel_id));
    if (!withLegs.length) return 0;
    const have = new Set((await this.store.col<UsageRecordDoc>('usage_records').distinct('session_id', { session_id: { $in: withLegs.map((s) => s._id) } })) as string[]);
    return withLegs.filter((s) => !have.has(s._id)).length;
  }

  async report(period: string): Promise<ReconciliationView> {
    if (!PERIOD_RE.test(period)) throw new BillingError('validation_failed', 'period must be YYYY-MM');
    const [cost, stored, usageTrunks] = await Promise.all([
      this.cost(period),
      this.col().find({ period }).toArray(),
      this.store.col<UsageRecordDoc>('usage_records').distinct('trunk', { period, trunk: { $type: 'string' } }) as Promise<string[]>,
    ]);
    const names = [...new Set([...cost.keys(), ...stored.map((s) => s.trunk), ...usageTrunks])].sort();
    const trunks: TrunkReconciliationView[] = [];
    for (const trunk of names) {
      const st = stored.find((s) => s.trunk === trunk);
      const c = cost.get(trunk);
      const currency = c?.currency ?? st?.currency ?? 'INR';
      const computed = c?.micros ?? 0;
      const variance = st && st.statement_micros !== null ? computed - st.statement_micros : null;
      trunks.push({
        trunk,
        currency,
        computedCostMicros: computed,
        computedCost: formatMoney(computed, currency),
        statementMicros: st?.statement_micros ?? null,
        statement: st && st.statement_micros !== null ? formatMoney(st.statement_micros, st.currency) : null,
        varianceMicros: variance,
        variance: variance === null ? null : formatMoney(variance, currency),
        status: variance === null ? 'open' : this.status(variance, st!.statement_micros!, currency),
        note: st?.note ?? '',
        counts: await this.counts(period, trunk),
      });
    }
    return { period, trunks, missingUsage: await this.missingUsage(period) };
  }

  private status(variance: number, _statement: number, currency: Currency): 'matched' | 'variance' {
    return reconcileStatus(variance, currency);
  }

  async setStatement(period: string, trunk: string, raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<TrunkReconciliationView> {
    if (!PERIOD_RE.test(period)) throw new BillingError('validation_failed', 'period must be YYYY-MM');
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(trunk)) throw new BillingError('validation_failed', 'invalid trunk name');
    const p = StatementInput.safeParse(raw ?? {});
    if (!p.success) throw new BillingError('validation_failed', 'the statement is invalid', p.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    let statement: number;
    try {
      statement = parseMoney(p.data.statementAmount);
    } catch (err) {
      if (err instanceof MoneyError) throw new BillingError('invalid_money', err.message, [{ path: 'statementAmount', message: err.message }]);
      throw err;
    }
    const known = (await this.store.col('sip_trunks').findOne({ name: trunk })) ?? (await this.store.col('usage_records').findOne({ trunk, period }));
    if (!known) throw new BillingError('not_found', 'no such trunk');
    const cost = (await this.cost(period)).get(trunk);
    if (cost && cost.currency !== p.data.currency) throw new BillingError('currency_mismatch', `the computed cost is in ${cost.currency}`, [{ path: 'currency', message: `use ${cost.currency}` }]);
    const computed = cost?.micros ?? 0;
    const variance = computed - statement;
    const status = this.status(variance, statement, p.data.currency);
    const counts = await this.counts(period, trunk);
    await this.col().updateOne(
      { _id: `${period}:${trunk}` },
      { $set: { period, trunk, computed_cost_micros: computed, currency: p.data.currency, statement_micros: statement, variance_micros: variance, counts, status, note: p.data.note, updated_at: this.now(), updated_by: actorId } },
      { upsert: true },
    );
    await this.audit.append({ actorType: 'owner', actorId, action: 'billing.reconciliation.updated', targetType: 'reconciliation', targetId: `${period}:${trunk}`, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { period, trunk, currency: p.data.currency, statementMicros: statement, computedMicros: computed, varianceMicros: variance, status } });
    const view = (await this.report(period)).trunks.find((t) => t.trunk === trunk);
    return view!;
  }
}

/** Matched only within one minor currency unit (rounding); any larger difference is a variance the owner must look at. */
export function reconcileStatus(variance: number, currency: Currency): 'matched' | 'variance' {
  const minor = 10 ** (6 - CURRENCIES[currency]);
  return Math.abs(variance) <= minor ? 'matched' : 'variance';
}
