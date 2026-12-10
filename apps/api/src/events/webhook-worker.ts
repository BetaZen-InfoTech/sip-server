import { randomUUID } from 'node:crypto';
import type { UsageRecorder } from '../apps/contracts';
import type { ApplicationDoc, ApplicationService } from '../apps/application.service';
import type { WebhookEndpointDoc, WebhookService } from '../apps/webhook.service';
import type { Store } from '../database/mongo';
import { backoffMs } from './backoff';
import { DISPATCHES, OUTBOX, type DeadReason, type DispatchDoc, type DispatchState, type OutboxDoc, type OutboxEventBus } from './event-bus';

export interface WorkerOptions {
  pollMs: number;
  concurrency: number;
  perEndpointConcurrency: number;
  leaseMs: number;
  backoffBaseMs: number;
  backoffCapMs: number;
  eventMaxAgeMs: number;
  random: () => number;
  sweepMs: number;
  /** A dispatch for a disabled endpoint or application is looked at again after this long (the pause is not counted as an attempt). */
  pausedRecheckMs: number;
  /** Finished dispatches are kept this long (TTL). */
  retentionMs: number;
}

export interface WorkerStatus {
  running: boolean;
  workerId: string;
  pending: number;
  retrying: number;
  inFlight: number;
  dead: number;
  oldestDueAgeSec: number | null;
  lastRunAt: string | null;
}

type Log = (level: 'info' | 'warn' | 'error', msg: string) => void;

export interface WorkerDeps {
  store: Store;
  webhooks: WebhookService;
  apps: ApplicationService;
  bus: OutboxEventBus;
  usage: UsageRecorder;
  now: () => Date;
  nodeId: string;
  options: WorkerOptions;
  log: Log;
}

/**
 * Delivers the outbox to webhook endpoints (HOOK-01..03). An in-process worker with database
 * leases: every claim is one atomic update that also counts the attempt, so a crash in the middle
 * of a delivery can neither lose the dispatch nor retry it forever; a dispatch whose lease ran out
 * is simply claimed again. Every state change after the attempt is fenced by (state, lease_owner),
 * so a worker that lost its lease cannot overwrite the new owner's result.
 */
export class WebhookWorker {
  readonly workerId: string;
  private timer: NodeJS.Timeout | null = null;
  private sweepTimer: NodeJS.Timeout | null = null;
  private unsubscribe: (() => void) | null = null;
  private running = false;
  private stopping = false;
  private ticking = false;
  private again = false;
  private lastRunAt: Date | null = null;
  private readonly inflight = new Set<Promise<void>>();
  private readonly perEndpoint = new Map<string, number>();

  constructor(private readonly d: WorkerDeps) {
    this.workerId = `${d.nodeId}:${process.pid}:${randomUUID().slice(0, 8)}`;
  }

  private col() {
    return this.d.store.col<DispatchDoc>(DISPATCHES);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopping = false;
    this.unsubscribe = this.d.bus.onNudge(() => this.kick());
    this.timer = setInterval(() => this.kick(), this.d.options.pollMs);
    this.timer.unref();
    this.sweepTimer = setInterval(() => void this.sweep(), this.d.options.sweepMs);
    this.sweepTimer.unref();
    this.kick();
  }

  /** Stops claiming and waits (up to 10 s) for deliveries already on the wire. */
  async stop(): Promise<void> {
    this.stopping = true;
    this.running = false;
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.timer) clearInterval(this.timer);
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.timer = this.sweepTimer = null;
    await Promise.race([Promise.allSettled([...this.inflight]), new Promise((r) => setTimeout(r, 10_000).unref())]);
  }

  private kick(): void {
    if (this.stopping || !this.running) return;
    void this.tick();
  }

  private async tick(): Promise<void> {
    if (this.ticking) {
      this.again = true;
      return;
    }
    this.ticking = true;
    try {
      do {
        this.again = false;
        while (!this.stopping && this.inflight.size < this.d.options.concurrency) {
          const claimed = await this.claim();
          if (!claimed) break;
          this.launch(claimed, false);
        }
      } while (this.again && !this.stopping);
      this.lastRunAt = this.d.now();
    } catch (err) {
      this.d.log('warn', `webhook worker: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.ticking = false;
    }
  }

  private launch(dispatch: DispatchDoc, force: boolean): Promise<void> {
    this.perEndpoint.set(dispatch.endpoint_id, (this.perEndpoint.get(dispatch.endpoint_id) ?? 0) + 1);
    const p: Promise<void> = this.process(dispatch, force)
      .catch((err) => this.d.log('error', `webhook dispatch ${dispatch._id}: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        this.inflight.delete(p);
        const n = (this.perEndpoint.get(dispatch.endpoint_id) ?? 1) - 1;
        if (n <= 0) this.perEndpoint.delete(dispatch.endpoint_id);
        else this.perEndpoint.set(dispatch.endpoint_id, n);
        this.kick();
      });
    this.inflight.add(p);
    return p;
  }

  private busyEndpoints(): string[] {
    return [...this.perEndpoint].filter(([, n]) => n >= this.d.options.perEndpointConcurrency).map(([id]) => id);
  }

  private leaseSet(now: Date) {
    return { state: 'in_flight' as const, lease_owner: this.workerId, lease_until: new Date(now.getTime() + this.d.options.leaseMs), updated_at: now };
  }

  /** Atomic claim of the next due dispatch; counts the attempt. */
  private async claim(): Promise<DispatchDoc | null> {
    const now = this.d.now();
    return this.col().findOneAndUpdate(
      {
        $or: [
          { state: { $in: ['pending', 'retrying'] }, next_attempt_at: { $lte: now } },
          { state: 'in_flight', lease_until: { $lt: now } },
        ],
        endpoint_id: { $nin: this.busyEndpoints() },
      },
      { $set: this.leaseSet(now), $inc: { attempts: 1 } },
      { sort: { next_attempt_at: 1 }, returnDocument: 'after' },
    );
  }

  /** Delivers one dispatch now, in this call ("Send test"). Does nothing when someone else holds it. */
  async deliverNow(dispatchId: string): Promise<void> {
    const now = this.d.now();
    const claimed = await this.col().findOneAndUpdate(
      { _id: dispatchId, $or: [{ state: { $in: ['pending', 'retrying'] } }, { state: 'in_flight', lease_until: { $lt: now } }] },
      { $set: this.leaseSet(now), $inc: { attempts: 1 } },
      { returnDocument: 'after' },
    );
    if (claimed) await this.launch(claimed, true);
  }

  /** Writes the result of a claimed dispatch; false when the lease was lost in the meantime. */
  private async settle(d: DispatchDoc, state: DispatchState, extra: Partial<DispatchDoc> & { attemptsDelta?: number } = {}): Promise<boolean> {
    const now = this.d.now();
    const { attemptsDelta, ...set } = extra;
    const finished = state === 'delivered' || state === 'dead' || state === 'canceled';
    const r = await this.col().updateOne(
      { _id: d._id, state: 'in_flight', lease_owner: this.workerId },
      {
        $set: {
          state,
          lease_owner: null,
          lease_until: null,
          updated_at: now,
          ...(finished ? { finished_at: now, expires_at: new Date(now.getTime() + this.d.options.retentionMs) } : {}),
          ...set,
        },
        ...(attemptsDelta ? { $inc: { attempts: attemptsDelta } } : {}),
      },
    );
    return r.matchedCount === 1;
  }

  private async process(d: DispatchDoc, force: boolean): Promise<void> {
    const o = this.d.options;
    const now = this.d.now();
    const [event, endpoint, app] = await Promise.all([
      this.d.store.col<OutboxDoc>(OUTBOX).findOne({ _id: d.event_id }),
      this.d.store.col<WebhookEndpointDoc>('webhook_endpoints').findOne({ _id: d.endpoint_id }),
      this.d.store.col<ApplicationDoc>('applications').findOne({ _id: d.app_id }, { projection: { status: 1 } }),
    ]);
    if (!event || !endpoint || !app) {
      await this.settle(d, 'canceled', { last_error: !endpoint ? 'endpoint deleted' : !app ? 'application deleted' : 'event expired from the outbox' });
      return;
    }
    if (!force && (!endpoint.enabled || app.status === 'disabled' || app.status === 'error')) {
      await this.settle(d, 'retrying', { next_attempt_at: new Date(now.getTime() + o.pausedRecheckMs), attemptsDelta: -1, last_error: !endpoint.enabled ? 'endpoint disabled' : 'application disabled' });
      return;
    }
    // A manual replay restarts the clock: only the first run of a dispatch is subject to the age limit.
    if (d.replays === 0 && now.getTime() - event.created_at.getTime() > o.eventMaxAgeMs) {
      if (await this.settle(d, 'dead', { dead_reason: 'expired', last_error: 'event older than the delivery window' })) this.d.usage.recordWebhookAttempt(d.app_id, 'dead');
      return;
    }

    let delivery;
    let retryAfterSeconds: number | undefined;
    try {
      const r = await this.d.webhooks.attemptDelivery(endpoint, event, d.attempts, d._id);
      delivery = r.delivery;
      retryAfterSeconds = r.retryAfterSeconds;
    } catch (err) {
      // Not even a request was made (for example the signing secret is gone): a failed attempt, no secret in the message.
      const msg = err instanceof Error ? err.message : 'delivery error';
      await this.fail(d, { error: msg.slice(0, 300), status: null, dead: null, retryAfterSeconds: undefined });
      return;
    }
    if (delivery.status === 'delivered') {
      if (await this.settle(d, 'delivered', { last_attempt_at: now, last_http_status: delivery.http_status, last_error: null })) this.d.usage.recordWebhookAttempt(d.app_id, 'delivered');
      if (d.event_type === 'webhook.test') await this.d.apps.markTested(d.app_id).catch(() => undefined);
      return;
    }
    const error = (delivery.error ?? (delivery.http_status ? `HTTP ${delivery.http_status}` : 'failed')).slice(0, 300);
    const dead: DeadReason | null = delivery.status === 'blocked' ? 'blocked' : delivery.http_status === 410 ? 'gone' : null;
    await this.fail(d, { error, status: delivery.http_status, dead, retryAfterSeconds });
  }

  private async fail(d: DispatchDoc, f: { error: string; status: number | null; dead: DeadReason | null; retryAfterSeconds: number | undefined }): Promise<void> {
    const o = this.d.options;
    const now = this.d.now();
    const base = { last_attempt_at: now, last_http_status: f.status, last_error: f.error };
    const dead: DeadReason | null = f.dead ?? (d.attempts >= d.max_attempts ? 'max_attempts' : null);
    if (dead) {
      if (await this.settle(d, 'dead', { ...base, dead_reason: dead })) {
        this.d.usage.recordWebhookAttempt(d.app_id, 'failed');
        this.d.usage.recordWebhookAttempt(d.app_id, 'dead');
      }
      return;
    }
    const wait = Math.max(backoffMs(d.attempts, { baseMs: o.backoffBaseMs, capMs: o.backoffCapMs }, o.random), (f.retryAfterSeconds ?? 0) * 1000);
    if (await this.settle(d, 'retrying', { ...base, next_attempt_at: new Date(now.getTime() + wait) })) this.d.usage.recordWebhookAttempt(d.app_id, 'failed');
  }

  private async sweep(): Promise<void> {
    try {
      await this.d.webhooks.sweepExpiredOverlaps();
    } catch (err) {
      this.d.log('warn', `webhook overlap sweep: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async status(): Promise<WorkerStatus> {
    const now = this.d.now();
    const [counts, oldest] = await Promise.all([
      this.col()
        .aggregate<{ _id: DispatchState; n: number }>([{ $match: { state: { $in: ['pending', 'retrying', 'in_flight', 'dead'] } } }, { $group: { _id: '$state', n: { $sum: 1 } } }])
        .toArray(),
      this.col().findOne({ state: { $in: ['pending', 'retrying'] }, next_attempt_at: { $lte: now } }, { sort: { next_attempt_at: 1 }, projection: { next_attempt_at: 1 } }),
    ]);
    const n = (s: DispatchState) => counts.find((c) => c._id === s)?.n ?? 0;
    return {
      running: this.running,
      workerId: this.workerId,
      pending: n('pending'),
      retrying: n('retrying'),
      inFlight: n('in_flight'),
      dead: n('dead'),
      oldestDueAgeSec: oldest ? Math.max(0, Math.round((now.getTime() - oldest.next_attempt_at.getTime()) / 1000)) : null,
      lastRunAt: this.lastRunAt ? this.lastRunAt.toISOString() : null,
    };
  }
}
