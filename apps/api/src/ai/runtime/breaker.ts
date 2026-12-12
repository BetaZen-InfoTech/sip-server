import type { AiCapability } from '../contracts';
import { ProviderError } from '../providers/types';

/**
 * Phase 13 (ADR-65): a per-session breaker for the media worker. After `fails` consecutive failures of one primary
 * provider inside `windowMs` the session uses its fallback instead of retrying the primary on every turn; the primary
 * is tried again once the window has passed. Pure (the clock is injectable).
 */
export class StageBreaker {
  private readonly state = new Map<string, { fails: number; firstAt: number }>();
  constructor(
    private readonly fails = 2,
    private readonly windowMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** False while the id is in its open window: use the fallback. */
  allow(id: string): boolean {
    const s = this.state.get(id);
    if (!s || s.fails < this.fails) return true;
    if (this.now() - s.firstAt >= this.windowMs) {
      this.state.delete(id); // half-open: one more try of the primary
      return true;
    }
    return false;
  }
  fail(id: string): void {
    const t = this.now();
    const s = this.state.get(id);
    if (!s || t - s.firstAt >= this.windowMs) this.state.set(id, { fails: 1, firstAt: t });
    else s.fails++;
  }
  ok(id: string): void {
    this.state.delete(id);
  }
}

/**
 * Provider failures that say something about the provider's health (and not about the request): timeouts, outages,
 * network errors, malformed responses, a revoked key and rate limiting. `bad_request` and `model_not_found` are
 * configuration or content problems and never open a circuit.
 */
const COUNTED = new Set(['timeout', 'unavailable', 'unreachable', 'bad_response', 'auth_failed', 'rate_limited']);
export function countsAsProviderFailure(e: unknown): e is ProviderError {
  return e instanceof ProviderError && COUNTED.has(e.code);
}

export type OutcomeSink = (providerId: string, capability: AiCapability, ok: boolean, code?: string) => void;

/** Session-side wrapper: the local breaker plus outcome reports for the main thread (failures always, successes at most every 10 s). */
export class StageGuard {
  private readonly breaker: StageBreaker;
  private readonly lastOk = new Map<string, number>();
  constructor(
    private readonly sink?: OutcomeSink,
    fails = 2,
    windowMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {
    this.breaker = new StageBreaker(fails, windowMs, now);
  }
  private k(id: string, cap: AiCapability): string {
    return `${id}:${cap}`;
  }
  allow(id: string, cap: AiCapability): boolean {
    return this.breaker.allow(this.k(id, cap));
  }
  ok(id: string, cap: AiCapability): void {
    const k = this.k(id, cap);
    this.breaker.ok(k);
    const t = this.now();
    const last = this.lastOk.get(k);
    if (this.sink && (last === undefined || t - last >= 10_000)) {
      this.lastOk.set(k, t);
      this.sink(id, cap, true);
    }
  }
  /** Records a failure; returns whether it counted. */
  fail(id: string, cap: AiCapability, e: unknown): boolean {
    if (!countsAsProviderFailure(e)) return false;
    this.breaker.fail(this.k(id, cap));
    this.sink?.(id, cap, false, e.code);
    return true;
  }
}
