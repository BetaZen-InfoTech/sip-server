import type { BizenlyIntegration } from './index';
import { SipPresence } from './sip-presence';
import { sweepSelfServiceWebhooks } from './webhook-selfservice';

/**
 * 0.9.0 Bizenly deep integration: the ONE place that runs the integration's periodic work.
 *
 * No service of `bizenly/` starts a timer of its own; each exposes an idempotent, re-entrant-safe `tick()` and this
 * scheduler calls them. Rules:
 *  - a job never overlaps itself (a slow run skips the next beat instead of piling up);
 *  - a failing job is logged and tried again on its next beat, it never takes the process or another job down;
 *  - timers are unref'ed, so they never keep the process alive, and `stop()` waits (bounded) for the runs in flight so a
 *    shutdown does not cut a database transaction short.
 */
export interface SchedulerJob {
  name: string;
  everyMs: number;
  run: () => Promise<unknown>;
}

const SEC = 1000;
const MIN = 60 * SEC;

export function bizenlyJobs(bz: BizenlyIntegration): SchedulerJob[] {
  const presence = new SipPresence(bz.deps);
  return [
    // sip.endpoint.registered / unregistered from Asterisk's live endpoint state (transitions only).
    { name: 'sip.presence', everyMs: 30 * SEC, run: () => presence.tick() },
    // DID reservations that ran out return to the pool (also done lazily on reads).
    { name: 'did.reservations', everyMs: 30 * SEC, run: () => bz.didLifecycle.expireReservations() },
    // Release state machine: waiting calls, cleanup, quarantine, quarantine end.
    { name: 'did.release', everyMs: 30 * SEC, run: () => bz.didRelease.tick() },
    // Stale channel reservations, counter drift, maximum call duration, throttled usage events.
    { name: 'capacity', everyMs: 30 * SEC, run: () => bz.capacityGate.tick() },
    // Decommission operations waiting on a DID release.
    { name: 'workstations', everyMs: 30 * SEC, run: () => bz.workstations.tick() },
    // Integration health transitions (integration.connected / degraded / disconnected).
    { name: 'integration.health', everyMs: 1 * MIN, run: () => bz.integration.tick?.() ?? Promise.resolve() },
    // DID health evaluation and open replace operations.
    { name: 'did.health', everyMs: 5 * MIN, run: () => bz.didHealth.tick() },
    // usage.updated (throttled inside) and the daily billing.reconciled.
    { name: 'usage', everyMs: 5 * MIN, run: () => bz.resources.tick() },
    // Self-service webhook endpoints whose host the owner no longer allows are disabled.
    { name: 'webhooks.policy', everyMs: 1 * MIN, run: () => sweepSelfServiceWebhooks({ store: bz.deps.store, audit: bz.deps.audit, entitlements: bz.entitlements, now: bz.deps.now }) },
    // Periodic reconciliation; gated to once an hour per application inside.
    { name: 'sync.reconcile', everyMs: 5 * MIN, run: () => bz.sync.tick() },
  ];
}

export class BizenlyScheduler {
  private timers: NodeJS.Timeout[] = [];
  private readonly running = new Map<string, Promise<void>>();
  private started = false;

  constructor(
    private readonly jobs: SchedulerJob[],
    private readonly log: (level: 'warn', message: string) => void,
  ) {}

  start(): void {
    if (this.started) return;
    this.started = true;
    for (const [i, job] of this.jobs.entries()) {
      // Staggered first run, so a restart does not fire every job in the same instant.
      const first = setTimeout(() => void this.fire(job), 5 * SEC + i * 2 * SEC);
      first.unref();
      const every = setInterval(() => void this.fire(job), job.everyMs);
      every.unref();
      this.timers.push(first, every);
    }
  }

  /** Runs every job once, in order (tests, and the owner's "run now"). Failures are logged, not thrown. */
  async runOnce(): Promise<void> {
    for (const job of this.jobs) await this.fire(job);
  }

  /**
   * Stops the timers at once and waits for the runs in flight, but at most `deadlineMs`: a long job (DID health over a large
   * inventory) must not hold the shutdown past systemd's TimeoutStopSec before the usage/fraud buffers are flushed. A run that
   * outlives the deadline is abandoned (its failures are caught in fire(); the work is idempotent and starts again on the next beat).
   */
  async stop(deadlineMs = 2000): Promise<void> {
    this.started = false;
    for (const t of this.timers) {
      clearTimeout(t);
      clearInterval(t);
    }
    this.timers = [];
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, deadlineMs);
    });
    try {
      await Promise.race([Promise.allSettled([...this.running.values()]), deadline]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private fire(job: SchedulerJob): Promise<void> {
    const inFlight = this.running.get(job.name);
    if (inFlight) return inFlight;
    const run = (async () => {
      try {
        await job.run();
      } catch (e) {
        this.log('warn', `bizenly scheduler: ${job.name} failed: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        this.running.delete(job.name);
      }
    })();
    this.running.set(job.name, run);
    return run;
  }
}

export function createBizenlyScheduler(bz: BizenlyIntegration): BizenlyScheduler {
  return new BizenlyScheduler(bizenlyJobs(bz), (level, message) => bz.deps.log(level, message));
}
