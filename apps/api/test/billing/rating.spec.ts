import { matchRule, rateAmount, type RateInput } from '../../src/billing/rating';
import type { RateRule } from '../../src/billing/model';

const rule = (o: Partial<RateRule> = {}): RateRule => ({ id: 'r', usage_kind: 'call_leg', direction: 'any', leg: 'any', prefix: '', unit: 'minute', rate_micros: 600_000, connect_fee_micros: 0, ...o });
const input = (o: Partial<RateInput> = {}): RateInput => ({ usageKind: 'call_leg', direction: 'outbound', leg: 'trunk', number: '+919876543210', quantity: 61, quantityUnit: 'second', at: new Date('2026-02-10T00:00:00Z'), ...o });
const rounding = { increment_s: 6, minimum_s: 0 };

describe('matchRule', () => {
  it('prefers the longest prefix and the first rule on a tie', () => {
    const card = { rules: [rule({ id: 'any' }), rule({ id: 'p91', prefix: '+91' }), rule({ id: 'p9198', prefix: '+9198' }), rule({ id: 'p9198b', prefix: '+9198' })] };
    expect(matchRule(card, input())!.id).toBe('p9198');
    expect(matchRule(card, input({ number: '+14155550100' }))!.id).toBe('any');
  });
  it('filters by kind, direction and leg; a record without number only matches the catch-all', () => {
    const card = { rules: [rule({ id: 'in', direction: 'inbound' }), rule({ id: 'ep', leg: 'endpoint' }), rule({ id: 'p', prefix: '+44' })] };
    expect(matchRule(card, input())).toBeNull();
    expect(matchRule(card, input({ direction: 'inbound' }))!.id).toBe('in');
    expect(matchRule(card, input({ leg: 'endpoint' }))!.id).toBe('ep');
    expect(matchRule({ rules: [rule({ id: 'p', prefix: '+91' })] }, input({ number: null }))).toBeNull();
    expect(matchRule({ rules: [rule({ id: 'k', usage_kind: 'did_rental' })] }, input())).toBeNull();
  });
});

describe('rateAmount', () => {
  it('rounds call seconds up to the increment and prices per minute with the connect fee', () => {
    // 61s at 6s increments -> 66s; 0.6/min -> 0.66
    expect(rateAmount({ rounding }, rule({ connect_fee_micros: 10_000 }), input())).toEqual({ billableUnits: 66, amountMicros: 670_000 });
  });
  it('applies the minimum, per-second and per-call units, and zero seconds cost nothing', () => {
    expect(rateAmount({ rounding: { increment_s: 1, minimum_s: 30 } }, rule(), input({ quantity: 5 })).billableUnits).toBe(30);
    expect(rateAmount({ rounding }, rule({ unit: 'second', rate_micros: 10_000 }), input({ quantity: 12 })).amountMicros).toBe(120_000);
    expect(rateAmount({ rounding }, rule({ unit: 'call', rate_micros: 250_000 }), input()).amountMicros).toBe(250_000);
    expect(rateAmount({ rounding }, rule({ connect_fee_micros: 5 }), input({ quantity: 0 }))).toEqual({ billableUnits: 0, amountMicros: 0 });
  });
  it('spreads a monthly DID rate over the days of that month', () => {
    const r = rule({ usage_kind: 'did_rental', rate_micros: 28_000_000 });
    expect(rateAmount({ rounding }, r, input({ usageKind: 'did_rental', at: new Date('2026-02-10T00:00:00Z') })).amountMicros).toBe(1_000_000);
    expect(rateAmount({ rounding }, r, input({ usageKind: 'did_rental', at: new Date('2026-01-10T00:00:00Z') })).amountMicros).toBe(903_226);
  });
  it('prices AI tokens per thousand and audio per minute', () => {
    expect(rateAmount({ rounding }, rule({ usage_kind: 'ai_tokens', rate_micros: 2_000 }), input({ usageKind: 'ai_tokens', quantity: 1500 })).amountMicros).toBe(3_000);
    expect(rateAmount({ rounding }, rule({ usage_kind: 'ai_audio', rate_micros: 60_000 }), input({ usageKind: 'ai_audio', quantity: 90 })).amountMicros).toBe(90_000);
  });
});
