import { z } from 'zod';
import type { Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import type { MasterKeyring } from '../security/secret-vault';
import type { RequestMeta } from '../jobs/job.service';
import { InvoiceService } from './invoice.service';
import { LedgerService } from './ledger.service';
import { BillingError, DEFAULT_BILLING_SETTINGS, type BillingSettings } from './model';
import { CURRENCY_CODES } from './money';
import { RateCardService } from './rate-card.service';
import { RatingService } from './rater.service';
import { ReconciliationService } from './reconciliation.service';

export interface BillingDeps {
  store: Store;
  audit: AuditLog;
  keyring: MasterKeyring;
  now: () => Date;
  log: (level: 'warn' | 'error', msg: string) => void;
}

export const BillingSettingsInput = z
  .object({
    defaultCurrency: z.enum(CURRENCY_CODES),
    taxBps: z.number().int().min(0).max(10_000),
    taxLabel: z.string().trim().max(40),
    provisionalGraceMin: z.number().int().min(5).max(1440),
    billsecToleranceS: z.number().int().min(0).max(60),
  })
  .strict();

export interface BillingModule {
  cards: RateCardService;
  rater: RatingService;
  ledger: LedgerService;
  invoices: InvoiceService;
  reconciliation: ReconciliationService;
  settings(): Promise<Omit<BillingSettings, 'invoicePrefix'>>;
  putSettings(raw: unknown, actorId: string, meta?: RequestMeta): Promise<Omit<BillingSettings, 'invoicePrefix'>>;
  start(): void;
  stop(): Promise<void>;
}

export function createBillingModule(d: BillingDeps): BillingModule {
  const cards = new RateCardService(d.store, d.audit, d.now);
  const rater = new RatingService({ store: d.store, cards, audit: d.audit, keyring: d.keyring, now: d.now, log: d.log });
  const ledger = new LedgerService(d.store, d.audit, d.now, () => rater.lastRun());
  const invoices = new InvoiceService(d.store, d.audit, d.now);
  const reconciliation = new ReconciliationService(d.store, d.audit, d.now);

  const view = (s: BillingSettings) => ({ defaultCurrency: s.defaultCurrency, taxBps: s.taxBps, taxLabel: s.taxLabel, provisionalGraceMin: s.provisionalGraceMin, billsecToleranceS: s.billsecToleranceS });

  return {
    cards,
    rater,
    ledger,
    invoices,
    reconciliation,
    async settings() {
      return view(await rater.settings());
    },
    async putSettings(raw, actorId, meta = {}) {
      const p = BillingSettingsInput.safeParse(raw ?? {});
      if (!p.success) throw new BillingError('validation_failed', 'the billing settings are invalid', p.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
      const cur = await rater.settings();
      const value = { ...DEFAULT_BILLING_SETTINGS, ...cur, ...p.data };
      await d.store.col('server_settings').updateOne({ _id: 'billing.settings' as never }, { $set: { value, updated_at: d.now(), updated_by: actorId } }, { upsert: true });
      await d.audit.append({ actorType: 'owner', actorId, action: 'billing.settings.updated', targetType: 'billing_settings', result: 'success', ip: meta.ip, requestId: meta.requestId, details: { ...p.data } });
      return view(value);
    },
    start() {
      rater.start();
    },
    async stop() {
      await rater.stop();
    },
  };
}
