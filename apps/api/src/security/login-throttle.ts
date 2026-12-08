import type { Db } from '../database/db';

/**
 * Brute-force protection for owner login (SEC-13). Stored in PostgreSQL so it survives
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

export function ipBucket(ip: string | undefined | null): string {
  return `ip:${ip ?? 'unknown'}`;
}
export const OWNER_BUCKET = 'owner';

function maxFor(bucket: string): number {
  return bucket === OWNER_BUCKET ? THROTTLE_POLICY.ownerMaxFailures : THROTTLE_POLICY.ipMaxFailures;
}

export class LoginThrottle {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Latest lock expiry across the buckets, or null when none is locked. */
  async lockedUntil(buckets: string[]): Promise<Date | null> {
    const r = await this.db.query<{ locked_until: Date }>(
      'SELECT locked_until FROM login_throttle WHERE bucket = ANY($1) AND locked_until > $2 ORDER BY locked_until DESC LIMIT 1',
      [buckets, this.now()],
    );
    return r.rows[0] ? new Date(r.rows[0].locked_until) : null;
  }

  async recordFailure(buckets: string[]): Promise<void> {
    const now = this.now();
    const windowStart = new Date(now.getTime() - THROTTLE_POLICY.windowMs);
    const lockUntil = new Date(now.getTime() + THROTTLE_POLICY.lockMs);
    for (const bucket of buckets) {
      await this.db.query(
        `INSERT INTO login_throttle (bucket, failures, window_start) VALUES ($1, 1, $2)
         ON CONFLICT (bucket) DO UPDATE SET
           failures     = CASE WHEN login_throttle.window_start < $3 THEN 1 ELSE login_throttle.failures + 1 END,
           window_start = CASE WHEN login_throttle.window_start < $3 THEN $2 ELSE login_throttle.window_start END`,
        [bucket, now, windowStart],
      );
      await this.db.query(
        'UPDATE login_throttle SET locked_until = $3, failures = 0, window_start = $4 WHERE bucket = $1 AND failures >= $2',
        [bucket, maxFor(bucket), lockUntil, now],
      );
    }
  }

  async reset(buckets: string[]): Promise<void> {
    await this.db.query('DELETE FROM login_throttle WHERE bucket = ANY($1)', [buckets]);
  }
}
