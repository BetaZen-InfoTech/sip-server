import type { ApplicationService } from '../apps/application.service';
import type { CallEventSink, EventBus, EventsOptions, UsageRecorder } from '../apps/contracts';
import type { WebhookService } from '../apps/webhook.service';
import type { Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import type { SecretVault } from '../security/secret-vault';
import { CallEventRouter } from './call-event-router';
import { OutboxEventBus } from './event-bus';
import { EventsAdminService } from './events-admin.service';
import { EventStream, type StreamOptions } from './event-stream';
import { WebhookWorker, type WorkerOptions, type WorkerStatus } from './webhook-worker';

export { backoffMs } from './backoff';
export type { WorkerStatus } from './webhook-worker';
export { EventsAdminError, EventsAdminService } from './events-admin.service';

export interface EventsModuleDeps {
  store: Store;
  vault: SecretVault;
  audit: AuditLog;
  apps: ApplicationService;
  webhooks: WebhookService;
  usage: UsageRecorder;
  now: () => Date;
  nodeId: string;
  options?: EventsOptions;
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void;
}

export interface EventsModule {
  bus: EventBus;
  router: CallEventSink & Pick<CallEventRouter, 'useDidOutcomes'>;
  worker: { start(): void; stop(): Promise<void>; deliverNow(dispatchId: string): Promise<void>; status(): Promise<WorkerStatus> };
  stream: { attach(server: import('node:http').Server): void; close(): Promise<void>; status(): { connections: number; byApp: Record<string, number> } };
  admin: EventsAdminService;
  /** Phase 11: event filter for tokens bound to an agency, workstation or voice account. */
  useBindingFilter(fn: Parameters<EventStream['useBindingFilter']>[0]): void;
}

/** Wires the outbox, the call-event router, the delivery worker, the WebSocket stream and the owner views. */
export function createEventsModule(deps: EventsModuleDeps): EventsModule {
  const o = deps.options ?? {};
  const log = deps.log ?? ((level, msg) => (level === 'info' ? undefined : console.error(`[events] ${level}: ${msg}`)));
  const pollMs = o.pollMs ?? 1000;
  const bus = new OutboxEventBus(deps.store, deps.now, { maxAttempts: o.maxAttempts ?? 15 });
  const workerOptions: WorkerOptions = {
    pollMs,
    concurrency: o.concurrency ?? 8,
    perEndpointConcurrency: o.perEndpointConcurrency ?? 2,
    leaseMs: o.leaseMs ?? 60_000,
    backoffBaseMs: o.backoffBaseMs ?? 10_000,
    backoffCapMs: o.backoffCapMs ?? 3_600_000,
    eventMaxAgeMs: o.eventMaxAgeMs ?? 86_400_000,
    random: o.random ?? Math.random,
    sweepMs: 60_000,
    pausedRecheckMs: 300_000,
    retentionMs: 30 * 86_400_000,
  };
  const worker = new WebhookWorker({ store: deps.store, webhooks: deps.webhooks, apps: deps.apps, bus, usage: deps.usage, now: deps.now, nodeId: deps.nodeId, options: workerOptions, log });
  const s = o.stream ?? {};
  const streamOptions: StreamOptions = {
    heartbeatMs: s.heartbeatMs ?? 25_000,
    pongTimeoutMs: s.pongTimeoutMs ?? 60_000,
    tokenRecheckMs: s.tokenRecheckMs ?? 30_000,
    maxPerApp: s.maxPerApp ?? 5,
    maxTotal: s.maxTotal ?? 500,
    highWaterBytes: s.highWaterBytes ?? 1024 * 1024,
    lowWaterBytes: s.lowWaterBytes ?? 256 * 1024,
    hardLimitBytes: s.hardLimitBytes ?? 4 * 1024 * 1024,
    slowCloseMs: s.slowCloseMs ?? 60_000,
    pollMs,
    batch: 100,
  };
  const stream = new EventStream({ store: deps.store, apps: deps.apps, audit: deps.audit, usage: deps.usage, bus, now: deps.now, options: streamOptions, log });
  const router = new CallEventRouter(deps.store, bus, deps.usage);
  const admin = new EventsAdminService(deps.store, deps.audit, bus, deps.now);
  deps.webhooks.useEvents(bus, worker, o.testing);
  return { bus, router, worker, stream, admin, useBindingFilter: (fn) => stream.useBindingFilter(fn) };
}
