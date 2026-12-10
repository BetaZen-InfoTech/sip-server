import { TokenBucketLimiter } from '../../src/apps/rate-limit';

describe('token bucket limiter', () => {
  let t = 1_000_000;
  const limiter = () => new TokenBucketLimiter(() => t);
  beforeEach(() => {
    t = 1_000_000;
  });

  it('capacity is max(10, ceil(perMinute / 4))', () => {
    expect(TokenBucketLimiter.capacityFor(10)).toBe(10);
    expect(TokenBucketLimiter.capacityFor(40)).toBe(10);
    expect(TokenBucketLimiter.capacityFor(60)).toBe(15);
    expect(TokenBucketLimiter.capacityFor(600)).toBe(150);
    expect(TokenBucketLimiter.capacityFor(6000)).toBe(1500);
  });

  it('allows a burst up to capacity, then refuses with a retry time', () => {
    const l = limiter();
    for (let i = 0; i < 10; i++) {
      const r = l.take('a', 40);
      expect(r.ok).toBe(true);
      expect(r.limit).toBe(40);
      expect(r.remaining).toBe(9 - i);
    }
    const refused = l.take('a', 40);
    expect(refused).toMatchObject({ ok: false, remaining: 0, retryAfterSec: 2 });
    expect(refused.resetSec).toBeGreaterThanOrEqual(10);
  });

  it('refills perMinute / 60 tokens per second and never beyond capacity', () => {
    const l = limiter();
    for (let i = 0; i < 10; i++) l.take('a', 40);
    expect(l.take('a', 40).ok).toBe(false);
    t += 1500; // one token per 1.5 s at 40/min
    expect(l.take('a', 40).ok).toBe(true);
    expect(l.take('a', 40).ok).toBe(false);
    t += 3_600_000; // an hour later the bucket is full, not overflowing
    for (let i = 0; i < 10; i++) expect(l.take('a', 40).ok).toBe(true);
    expect(l.take('a', 40).ok).toBe(false);
  });

  it('keeps keys independent', () => {
    const l = limiter();
    for (let i = 0; i < 10; i++) l.take('a', 40);
    expect(l.take('a', 40).ok).toBe(false);
    expect(l.take('b', 40).ok).toBe(true);
  });

  it('a slower refill rate gives a longer retry time', () => {
    const l = limiter();
    for (let i = 0; i < 10; i++) l.take('a', 6); // 0.1 token per second
    expect(l.take('a', 6).retryAfterSec).toBe(10);
  });

  it('a changed limit applies at once and never exceeds the new capacity', () => {
    const l = limiter();
    l.take('a', 600); // capacity 150
    for (let i = 0; i < 20; i++) l.take('a', 60); // capacity falls to 10
    expect(l.take('a', 60).ok).toBe(false);
  });

  it('forgets idle keys but is bounded', () => {
    const l = limiter();
    for (let i = 0; i < 1500; i++) l.take(`k${i}`, 60);
    expect(l.size()).toBe(1500);
    t += 10 * 60_000;
    l.take('fresh', 60);
    expect(l.size()).toBe(1);
  });
});
