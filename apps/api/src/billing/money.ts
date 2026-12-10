/**
 * Money (ADR-42): integer micro-units, 1e-6 of the currency unit. Values are JS safe integers; the
 * rating functions multiply and divide with BigInt and round half away from zero only once, at the
 * end. Display and invoice lines round half-up to the currency's minor unit.
 */

export const CURRENCIES = { INR: 2, USD: 2, EUR: 2, GBP: 2, AED: 2, SGD: 2 } as const;
export type Currency = keyof typeof CURRENCIES;
export const CURRENCY_CODES = Object.keys(CURRENCIES) as [Currency, ...Currency[]];
export const MICROS_PER_UNIT = 1_000_000;
export const MAX_MICROS = 1e12;

export class MoneyError extends Error {
  override readonly name = 'MoneyError';
}

const DECIMAL = /^(-?)(\d{1,13})(?:\.(\d{1,6}))?$/;

function parse(s: string, allowNegative: boolean): number {
  const m = DECIMAL.exec(s.trim());
  if (!m) throw new MoneyError('not a decimal amount (digits with at most 6 fraction digits)');
  if (m[1] && !allowNegative) throw new MoneyError('negative amounts are not allowed here');
  const whole = BigInt(m[2]!);
  const frac = BigInt((m[3] ?? '').padEnd(6, '0') || '0');
  const micros = whole * 1_000_000n + frac;
  if (micros > BigInt(MAX_MICROS)) throw new MoneyError('amount is too large');
  const n = Number(micros);
  return m[1] && n !== 0 ? -n : n;
}

/** "0.4500" -> 450000. At most 6 fraction digits, 0 <= value <= 1e12 micros. */
export function parseMoney(s: string): number {
  return parse(s, false);
}

/** Like parseMoney but accepts a leading minus (owner adjustments). */
export function parseSignedMoney(s: string): number {
  return parse(s, true);
}

/** Half-up (away from zero) division of a BigInt numerator by a positive BigInt. */
function divHalfUp(n: bigint, d: bigint): bigint {
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const q = (2n * abs + d) / (2n * d);
  return neg ? -q : q;
}

/** round(a * b / d), half away from zero, exact (BigInt); throws when the result is not a safe integer. */
export function mulDivHalfUp(a: number, b: number, d: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(d) || d <= 0) throw new MoneyError('invalid operands');
  const r = divHalfUp(BigInt(Math.round(a)) * BigInt(Math.round(b)), BigInt(Math.round(d)));
  if (r > BigInt(Number.MAX_SAFE_INTEGER) || r < -BigInt(Number.MAX_SAFE_INTEGER)) throw new MoneyError('amount out of range');
  return Number(r);
}

/** Micros rounded half-up to the currency's minor unit (still micros). */
export function roundToMinor(micros: number, c: Currency): number {
  const unit = 10 ** (6 - CURRENCIES[c]);
  return mulDivHalfUp(micros, 1, unit) * unit;
}

/** "0.45" for 450000 INR. Negative amounts keep their sign. */
export function formatMoney(micros: number, c: Currency): string {
  const digits = CURRENCIES[c];
  const unit = 10 ** (6 - digits);
  const minor = mulDivHalfUp(micros, 1, unit); // number of minor units (signed)
  const neg = minor < 0;
  const abs = Math.abs(minor);
  const base = 10 ** digits;
  const whole = Math.floor(abs / base);
  const frac = String(abs % base).padStart(digits, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

/** Exact decimal string of micros ("0.450000"), for inputs that must round-trip. */
export function formatMicros(micros: number): string {
  const neg = micros < 0;
  const abs = Math.abs(micros);
  return `${neg ? '-' : ''}${Math.floor(abs / 1_000_000)}.${String(abs % 1_000_000).padStart(6, '0')}`;
}

export function assertSafeMicros(n: number): number {
  if (!Number.isSafeInteger(n)) throw new MoneyError('amount out of range');
  return n;
}

export const isCurrency = (c: string): c is Currency => c in CURRENCIES;

/** Exact decimal with trailing zeros trimmed but at least two fraction digits: 450000 -> "0.45", 12345 -> "0.012345". */
export function formatRate(micros: number): string {
  const s = formatMicros(micros);
  const [w, f] = s.split('.') as [string, string];
  return `${w}.${f.replace(/0+$/, '').padEnd(2, '0')}`;
}
