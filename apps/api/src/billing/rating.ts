import { daysInMonth, type Direction, type QuantityUnit, type RateCardDoc, type RateRule, type UsageKind } from './model';
import { mulDivHalfUp } from './money';

/**
 * Pure rating functions (ADR-45/43). A card is matched by usage kind, direction, leg and the
 * longest number prefix; the amount is computed with exact integer arithmetic and rounded half-up
 * once, so the same input always gives the same micros.
 */

export interface RateInput {
  usageKind: UsageKind;
  direction: Direction | null;
  leg: 'trunk' | 'endpoint' | null;
  /** E.164 number or a prefix of it; null when the record carries none. */
  number: string | null;
  quantity: number;
  quantityUnit: QuantityUnit;
  at: Date;
}

/** The matching rule: filters, then the longest prefix; ties go to the first rule in card order. */
export function matchRule(card: Pick<RateCardDoc, 'rules'>, i: RateInput): RateRule | null {
  let best: RateRule | null = null;
  for (const r of card.rules) {
    if (r.usage_kind !== i.usageKind) continue;
    if (r.direction !== 'any' && r.direction !== i.direction) continue;
    if (r.leg !== 'any' && r.leg !== i.leg) continue;
    if (r.prefix !== '') {
      // A record without a number can only match the catch-all rule.
      if (!i.number || !i.number.startsWith(r.prefix)) continue;
    }
    if (!best || r.prefix.length > best.prefix.length) best = r;
  }
  return best;
}

export function rateAmount(card: Pick<RateCardDoc, 'rounding'>, rule: RateRule, i: RateInput): { billableUnits: number; amountMicros: number } {
  const rate = rule.rate_micros;
  switch (i.usageKind) {
    case 'call_leg': {
      const s = Math.max(0, Math.floor(i.quantity));
      if (s === 0) return { billableUnits: 0, amountMicros: 0 };
      const inc = Math.max(1, card.rounding.increment_s);
      const b = Math.max(card.rounding.minimum_s, Math.ceil(s / inc) * inc);
      if (rule.unit === 'minute') return { billableUnits: b, amountMicros: rule.connect_fee_micros + mulDivHalfUp(rate, b, 60) };
      if (rule.unit === 'second') return { billableUnits: b, amountMicros: rule.connect_fee_micros + mulDivHalfUp(rate, b, 1) };
      return { billableUnits: b, amountMicros: rule.connect_fee_micros + rate };
    }
    case 'did_rental':
      // The rate is per month; one record is one day.
      return { billableUnits: 1, amountMicros: mulDivHalfUp(rate, 1, daysInMonth(i.at)) };
    case 'recording_storage':
      // The rate is per GB-month; quantity is bytes held for one day.
      return { billableUnits: i.quantity, amountMicros: mulDivHalfUp(rate, i.quantity, 1_000_000_000 * daysInMonth(i.at)) };
    case 'ai_tokens':
      return { billableUnits: i.quantity, amountMicros: mulDivHalfUp(rate, i.quantity, 1000) };
    case 'ai_audio':
    case 'translation': {
      const s = Math.max(0, Math.floor(i.quantity));
      return { billableUnits: s, amountMicros: rule.unit === 'minute' ? mulDivHalfUp(rate, s, 60) : mulDivHalfUp(rate, s, 1) };
    }
  }
}
