export interface TakeResult {
  ok: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the bucket is full again. */
  resetSec: number;
  /** Seconds until one token is available (0 when ok). */
  retryAfterSec: number;
}

interface Bucket {
  tokens: number;
  at: number;
  capacity: number;
  perMinute: number;
}

const MAX_KEYS = 50_000;

/**
 * Per-key token bucket (single process, in memory; ADR-25). Capacity = max(10, ceil(perMinute / 4)),
 * refill = perMinute / 60 tokens per second. Buckets reset on restart, which is an accepted effect.
 * The interface is small so a shared store (Redis) can replace it if the API ever runs as several processes.
 */
export class TokenBucketLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private lastSweep = 0;

  constructor(private readonly now: () => number = () => Date.now()) {}

  static capacityFor(perMinute: number): number {
    return Math.max(10, Math.ceil(perMinute / 4));
  }

  take(key: string, perMinute: number): TakeResult {
    const t = this.now();
    this.sweep(t);
    const capacity = TokenBucketLimiter.capacityFor(perMinute);
    const ratePerMs = perMinute / 60_000;
    let b = this.buckets.get(key);
    if (!b) {
      if (this.buckets.size >= MAX_KEYS) {
        // Never grow without bound: refuse new keys until idle buckets are swept.
        return { ok: false, limit: perMinute, remaining: 0, resetSec: 60, retryAfterSec: 60 };
      }
      b = { tokens: capacity, at: t, capacity, perMinute };
      this.buckets.set(key, b);
    } else {
      // A changed policy takes effect at once; unused tokens carry over up to the new capacity.
      b.tokens = Math.min(capacity, b.tokens + Math.max(0, t - b.at) * ratePerMs);
      b.at = t;
      b.capacity = capacity;
      b.perMinute = perMinute;
    }
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return { ok: true, limit: perMinute, remaining: Math.floor(b.tokens), resetSec: Math.ceil((capacity - b.tokens) / ratePerMs / 1000), retryAfterSec: 0 };
    }
    const wait = Math.max(1, Math.ceil((1 - b.tokens) / ratePerMs / 1000));
    return { ok: false, limit: perMinute, remaining: 0, resetSec: Math.ceil((capacity - b.tokens) / ratePerMs / 1000), retryAfterSec: wait };
  }

  /** Number of tracked keys (tests, diagnostics). */
  size(): number {
    return this.buckets.size;
  }

  /** Drops buckets that have been idle long enough to be full again. */
  private sweep(t: number) {
    if (this.buckets.size < 1000 && t - this.lastSweep < 60_000) return;
    if (t - this.lastSweep < 5000) return;
    this.lastSweep = t;
    for (const [k, b] of this.buckets) {
      const full = b.tokens + (t - b.at) * (b.perMinute / 60_000) >= b.capacity;
      if (full && t - b.at > 60_000) this.buckets.delete(k);
    }
  }
}
