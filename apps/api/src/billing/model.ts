import type { Currency } from './money';

/**
 * Billing model: stored documents, view types and the error type shared by the billing services
 * (ADR-45, ADR-46). Documents use snake_case, views camelCase; money is integer micros in both,
 * with a formatted string next to it in views.
 */

export type UsageKind = 'call_leg' | 'did_rental' | 'recording_storage' | 'ai_tokens' | 'ai_audio' | 'translation';
export type QuantityUnit = 'second' | 'day' | 'byte_day' | 'token' | 'second_audio';
export type RateUnit = 'minute' | 'second' | 'day' | 'gb_month' | 'call' | 'k_tokens';
export type Direction = 'inbound' | 'outbound' | 'internal';

export const USAGE_KINDS: readonly UsageKind[] = ['call_leg', 'did_rental', 'recording_storage', 'ai_tokens', 'ai_audio', 'translation'];

/** Which rate units are valid for each usage kind. */
export const UNITS_FOR_KIND: Record<UsageKind, readonly RateUnit[]> = {
  call_leg: ['minute', 'second', 'call'],
  did_rental: ['day'],
  recording_storage: ['gb_month'],
  ai_tokens: ['k_tokens'],
  ai_audio: ['minute', 'second'],
  translation: ['minute', 'second'],
};

/** Longest number prefix that can be matched: usage records keep "+" and the first 5 digits only. */
export const MAX_RULE_PREFIX = 6;

export interface RateRule {
  id: string;
  usage_kind: UsageKind;
  direction: Direction | 'any';
  leg: 'trunk' | 'endpoint' | 'any';
  prefix: string;
  unit: RateUnit;
  rate_micros: number;
  connect_fee_micros: number;
}

export interface RateCardDoc {
  _id: string;
  name: string;
  kind: 'cost' | 'price';
  scope_key: string;
  currency: Currency;
  version: number;
  state: 'draft' | 'active' | 'retired';
  effective_from: Date | null;
  effective_to: Date | null;
  rounding: { increment_s: number; minimum_s: number };
  rules: RateRule[];
  notes: string;
  supersedes_id: string | null;
  created_at: Date;
  created_by: string;
  activated_at: Date | null;
  activated_by: string | null;
}

export interface Rated {
  card_id: string;
  card_version: number;
  rule_id: string;
  currency: Currency;
  billable_units: number;
  amount_micros: number;
}

export type UsageFlag = 'no_cdr' | 'billsec_mismatch' | 'cdr_only' | 'no_cost_rule' | 'no_price_rule' | 'currency_mismatch';

export interface UsageRecordDoc {
  _id: string;
  kind: UsageKind;
  source: 'runtime' | 'cdr' | 'runtime+cdr' | 'snapshot' | 'external';
  occurred_at: Date;
  ended_at: Date | null;
  period: string;
  app_id: string | null;
  tenant_id: string | null;
  session_id: string | null;
  channel_id: string | null;
  trunk: string | null;
  endpoint: string | null;
  direction: Direction | null;
  leg_kind: 'trunk' | 'endpoint' | null;
  number_prefix: string | null;
  number_hmac: string | null;
  quantity: number;
  quantity_unit: QuantityUnit;
  runtime_seconds: number | null;
  cdr_billsec: number | null;
  status: 'provisional' | 'final' | 'unrated' | 'excluded';
  flags: UsageFlag[];
  rating: { cost: Rated | null; price: Rated | null };
  rating_rev: number;
  rated_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface LedgerDoc {
  _id: string;
  usage_id: string | null;
  side: 'cost' | 'price';
  entry_type: 'charge' | 'reversal' | 'adjustment';
  reverses: string | null;
  app_id: string | null;
  tenant_id: string | null;
  trunk: string | null;
  kind: string;
  period: string;
  currency: Currency;
  amount_micros: number;
  units: number;
  card: { id: string; version: number; rule_id: string } | null;
  reason: string | null;
  created_at: Date;
  created_by: string;
}

export interface BillingSettings {
  defaultCurrency: Currency;
  taxBps: number;
  taxLabel: string;
  provisionalGraceMin: number;
  billsecToleranceS: number;
  invoicePrefix: string;
}

export const DEFAULT_BILLING_SETTINGS: BillingSettings = { defaultCurrency: 'INR', taxBps: 0, taxLabel: '', provisionalGraceMin: 15, billsecToleranceS: 2, invoicePrefix: 'BZ' };

export type BillingErrorCode =
  | 'validation_failed'
  | 'not_found'
  | 'card_not_draft'
  | 'card_active_exists'
  | 'not_retroactive'
  | 'invalid_money'
  | 'currency_mismatch'
  | 'period_open'
  | 'period_invoiced'
  | 'unrated_usage'
  | 'invoice_exists'
  | 'invoice_void';

const STATUS: Record<BillingErrorCode, number> = {
  validation_failed: 422,
  not_found: 404,
  card_not_draft: 409,
  card_active_exists: 409,
  not_retroactive: 422,
  invalid_money: 422,
  currency_mismatch: 422,
  period_open: 409,
  period_invoiced: 409,
  unrated_usage: 409,
  invoice_exists: 409,
  invoice_void: 409,
};

export class BillingError extends Error {
  override readonly name = 'BillingError';
  readonly status: number;
  constructor(
    readonly code: BillingErrorCode,
    message: string,
    readonly fields: { path: string; message: string }[] = [],
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.status = STATUS[code];
  }
}

/** UTC month of a date: "2026-12". */
export const periodOf = (d: Date): string => d.toISOString().slice(0, 7);

/** Start of the UTC month `period`. */
export function periodStart(period: string): Date {
  return new Date(`${period}-01T00:00:00.000Z`);
}
export function periodEnd(period: string): Date {
  const s = periodStart(period);
  return new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + 1, 1));
}
export function daysInMonth(d: Date): number {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
}
export const PERIOD_RE = /^[0-9]{4}-(0[1-9]|1[0-2])$/;

export const DISCLAIMER = 'Usage statement generated from metered usage. Not a tax invoice.';
