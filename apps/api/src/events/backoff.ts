/**
 * Retry delay for webhook deliveries: exponential with "equal jitter" (half fixed, half random),
 * so a recovering receiver is not hit by every retry at the same instant.
 * `attempt` is the number of attempts already made (1 = the first one failed).
 */
export interface BackoffOptions {
  baseMs: number;
  capMs: number;
}

export const DEFAULT_BACKOFF: BackoffOptions = { baseMs: 10_000, capMs: 3_600_000 };

export function backoffMs(attempt: number, o: BackoffOptions = DEFAULT_BACKOFF, rnd: () => number = Math.random): number {
  const d = Math.min(o.capMs, o.baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.floor(d / 2 + rnd() * (d / 2));
}
