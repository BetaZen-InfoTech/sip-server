import type { Store } from '../database/mongo';

/**
 * Brute-force protection for owner login (SEC-13). Stored in MongoDB so it survives
 * restarts and does not depend on Redis being available.
 * Two bucket types: per source IP, and a global "owner" bucket that also stops distributed
 * guessing from many IPs.
 */
export const THROTTLE_POLICY = {
  windowMs: 15 * 60_000,
  lockMs: 15 * 60_000,
  ipMaxFailures: 10,
  ownerMaxFailures: 25,
} as const;

/** Rate-limit key for an address: IPv4 as is, IPv6 reduced to its /64 (one routed subnet = one client). */
export function clientKey(ip: string | undefined | null): string {
  if (!ip) return 'unknown';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1]!;
  if (!ip.includes(':')) return ip;
  const head = ip.split('::')[0] ?? '';
  const groups = head ? head.split(':') : [];
  while (groups.length < 4) groups.push('0');
  return `${groups.slice(0, 4).map((g) => g.toLowerCase().padStart(4, '0')).join(':')}::/64`;
}

export function ipBucket(ip: string | undefined | null): string {
  return `ip:${clientKey(ip)}`;
}
export const OWNER_BUCKET = 'owner';

function maxFor(bucket: string): number {
  return bucket === OWNER_BUCKET ? THROTTLE_POLICY.ownerMaxFailures : THROTTLE_POLICY.ipMaxFailures;
}

interface ThrottleDoc {
  _id: string; // bucket
  failures: number;
  window_start: Date;
  locked_until?: Date | null;
}

export class LoginThrottle {
  constructor(
    private readonly store: Store,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private get col() {
    return this.store.col<ThrottleDoc>('login_throttle');
  }

  /** Latest lock expiry across the buckets, or null when none is locked. */
  async lockedUntil(buckets: string[]): Promise<Date | null> {
    const doc = await this.col.findOne(
      { _id: { $in: buckets }, locked_until: { $gt: this.now() } },
      { sort: { locked_until: -1 }, projection: { locked_until: 1 } },
    );
    return doc?.locked_until ? new Date(doc.locked_until) : null;
  }

  async recordFailure(buckets: string[]): Promise<void> {
    const now = this.now();
    const windowStart = new Date(now.getTime() - THROTTLE_POLICY.windowMs);
    const lockUntil = new Date(now.getTime() + THROTTLE_POLICY.lockMs);
    for (const bucket of buckets) {
      // One atomic pipeline update: restart the window when it is stale, otherwise count up.
      const stale = { $or: [{ $not: ['$window_start'] }, { $lt: ['$window_start', windowStart] }] };
      await this.col.updateOne(
        { _id: bucket },
        [
          {
            $set: {
              failures: { $cond: [stale, 1, { $add: ['$failures', 1] }] },
              window_start: { $cond: [stale, now, '$window_start'] },
            },
          },
        ],
        { upsert: true },
      );
      await this.col.updateOne(
        { _id: bucket, failures: { $gte: maxFor(bucket) } },
        { $set: { locked_until: lockUntil, failures: 0, window_start: now } },
      );
    }
  }

  async reset(buckets: string[]): Promise<void> {
    await this.col.deleteMany({ _id: { $in: buckets } });
  }

  /** Clears every lock and counter (all IP buckets and the owner bucket). Used by the console
   *  recovery command `betazen-sip owner unlock` so the owner is never permanently locked out. */
  async clearAll(): Promise<void> {
    await this.col.deleteMany({});
  }
}
