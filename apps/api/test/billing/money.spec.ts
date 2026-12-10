import { MoneyError, formatMicros, formatMoney, formatRate, mulDivHalfUp, parseMoney, parseSignedMoney, roundToMinor } from '../../src/billing/money';

describe('money', () => {
  it('parses decimals exactly into micro-units', () => {
    expect(parseMoney('0.45')).toBe(450000);
    expect(parseMoney('12')).toBe(12_000_000);
    expect(parseMoney('0.000001')).toBe(1);
    expect(parseMoney('1.1')).toBe(1_100_000);
    expect(parseSignedMoney('-2.5')).toBe(-2_500_000);
    expect(Object.is(parseSignedMoney('-0'), -0)).toBe(false);
  });
  it('rejects malformed, negative, too precise and too large amounts', () => {
    for (const s of ['', 'abc', '1.2345678', '1e3', '--1', '1,5', '10000000000000']) expect(() => parseMoney(s)).toThrow(MoneyError);
    expect(() => parseMoney('-1')).toThrow(MoneyError);
    expect(() => parseMoney('1000001')).toThrow(/too large/);
  });
  it('divides half away from zero with exact integers', () => {
    expect(mulDivHalfUp(1, 1, 2)).toBe(1);
    expect(mulDivHalfUp(-1, 1, 2)).toBe(-1);
    expect(mulDivHalfUp(1, 1, 3)).toBe(0);
    expect(mulDivHalfUp(2, 1, 3)).toBe(1);
    expect(mulDivHalfUp(450000, 61, 60)).toBe(457500);
    expect(mulDivHalfUp(999_999_999_999, 999_999_999_999, 999_999_999_999)).toBe(999_999_999_999);
    expect(() => mulDivHalfUp(1, 1, 0)).toThrow(MoneyError);
    expect(() => mulDivHalfUp(1e12, 1e12, 1)).toThrow(/out of range/);
  });
  it('rounds to the minor unit and formats', () => {
    expect(roundToMinor(4_500, 'INR')).toBe(0);
    expect(roundToMinor(5_000, 'INR')).toBe(10_000);
    expect(roundToMinor(14_999, 'INR')).toBe(10_000);
    expect(formatMoney(450000, 'INR')).toBe('0.45');
    expect(formatMoney(-1_005_000, 'USD')).toBe('-1.01');
    expect(formatMicros(12345)).toBe('0.012345');
    expect(formatMicros(-1_000_000)).toBe('-1.000000');
    expect(formatRate(450000)).toBe('0.45');
    expect(formatRate(12345)).toBe('0.012345');
    expect(formatRate(1_000_000)).toBe('1.00');
  });
});
