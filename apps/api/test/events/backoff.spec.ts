import { backoffMs } from '../../src/events/backoff';

describe('webhook retry backoff', () => {
  const o = { baseMs: 10_000, capMs: 3_600_000 };

  it('doubles with each attempt and jitters between half and the full delay', () => {
    // rnd 0 → the lower half, rnd ~1 → the full delay.
    expect([1, 2, 3, 4].map((a) => backoffMs(a, o, () => 0))).toEqual([5_000, 10_000, 20_000, 40_000]);
    expect([1, 2, 3, 4].map((a) => backoffMs(a, o, () => 0.999999))).toEqual([9_999, 19_999, 39_999, 79_999]);
  });

  it('is capped at one hour', () => {
    expect(backoffMs(12, o, () => 0.999999)).toBeLessThanOrEqual(3_600_000);
    expect(backoffMs(40, o, () => 0)).toBe(1_800_000);
    expect(backoffMs(40, o, () => 0.999999)).toBeLessThanOrEqual(3_600_000);
  });

  it('stays inside [d/2, d] for any random value, and handles attempt 0', () => {
    for (let a = 0; a < 20; a++) {
      const d = Math.min(o.capMs, o.baseMs * 2 ** Math.max(0, a - 1));
      for (const r of [0, 0.25, 0.5, 0.75, 0.999]) {
        const v = backoffMs(a, o, () => r);
        expect(v).toBeGreaterThanOrEqual(Math.floor(d / 2));
        expect(v).toBeLessThanOrEqual(d);
      }
    }
  });

  it('15 attempts with the default options keep retrying for roughly 3-6.5 hours', () => {
    let total = 0;
    for (let a = 1; a < 15; a++) total += backoffMs(a, { baseMs: 10_000, capMs: 3_600_000 }, () => 0.5);
    expect(total / 3_600_000).toBeGreaterThan(3);
    expect(total / 3_600_000).toBeLessThan(6.5);
  });
});
