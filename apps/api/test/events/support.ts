import type { LookupFunction } from 'node:net';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { ApplicationService, type ApplicationDoc } from '../../src/apps/application.service';
import type { CallOwnership, EventsOptions, UsageRecorder } from '../../src/apps/contracts';
import type { Scope } from '../../src/apps/catalog';
import { WebhookService } from '../../src/apps/webhook.service';
import { createEventsModule, type EventsModule } from '../../src/events';
import { AuditLog } from '../../src/security/audit-log';
import { SecretVault, generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { createTestStore, type TestStore } from '../support/mongo-db';
import { localCert } from '../support/local-cert';

export const cert = localCert();
if (!cert) {
  if (process.env.BZ_REQUIRE_OPENSSL === '1') throw new Error('openssl is required (BZ_REQUIRE_OPENSSL=1): webhook, signing and delivery suites would be skipped');
  // eslint-disable-next-line no-console
  console.warn('openssl not found: the webhook delivery, signing and replay suites are SKIPPED in this run');
}

export class FakeUsage implements UsageRecorder {
  finals: { own: CallOwnership; id: string; end_reason: string | null }[] = [];
  webhook: { appId: string; outcome: string }[] = [];
  stream: { appId: string; count: number }[] = [];
  api: string[] = [];
  async recordCallFinal(own: CallOwnership, s: { _id: string; end_reason: string | null }): Promise<void> {
    this.finals.push({ own, id: s._id, end_reason: s.end_reason });
  }
  recordApiRequest(appId: string): void {
    this.api.push(appId);
  }
  recordWebhookAttempt(appId: string, outcome: 'delivered' | 'failed' | 'dead'): void {
    this.webhook.push({ appId, outcome });
  }
  recordStreamEvents(appId: string, count: number): void {
    this.stream.push({ appId, count });
  }
}

export interface Env {
  db: TestStore;
  vault: SecretVault;
  audit: AuditLog;
  apps: ApplicationService;
  webhooks: WebhookService;
  usage: FakeUsage;
  events: EventsModule;
  /** Real time plus an offset the test can move forward. */
  clock: { offsetMs: number };
  close(): Promise<void>;
}

/** Store + application + webhook services + events module with fast timings. The worker is NOT started unless the test does. */
export async function makeEnv(o: { options?: EventsOptions; testing?: { allowPrivate: boolean; ca?: string; lookup?: LookupFunction } } = {}): Promise<Env> {
  const db = await createTestStore();
  const clock = { offsetMs: 0 };
  const now = () => new Date(Date.now() + clock.offsetMs);
  const vault = new SecretVault(db, parseKeyring(generateKeyringJson()));
  const audit = new AuditLog(db, now);
  const apps = new ApplicationService(db, audit, Buffer.alloc(32, 3), now);
  const testing = o.testing ?? (cert ? { allowPrivate: true, ca: cert.cert } : undefined);
  const webhooks = new WebhookService(db, vault, audit, apps, now, testing);
  const usage = new FakeUsage();
  const events = createEventsModule({
    store: db,
    vault,
    audit,
    apps,
    webhooks,
    usage,
    now,
    nodeId: 'test-node',
    options: { pollMs: 40, backoffBaseMs: 30, backoffCapMs: 60, maxAttempts: 3, random: () => 0.5, testing: testing as never, ...o.options },
    log: () => undefined,
  });
  return {
    db,
    vault,
    audit,
    apps,
    webhooks,
    usage,
    events,
    clock,
    async close() {
      await events.worker.stop();
      await events.stream.close();
      await db.close();
    },
  };
}

let n = 0;
export async function makeApp(env: Env, scopes?: Scope[]): Promise<ApplicationDoc> {
  return env.apps.create({ name: `App ${++n}-${Math.random().toString(36).slice(2, 6)}`, kind: 'custom', mapping: {}, ...(scopes ? { scopes } : {}) }, 'o');
}

/** An active application with a credential and an access token (for the WebSocket stream). */
export async function makeTokenApp(env: Env, scopes: Scope[] = ['calls:read', 'events:read']): Promise<{ app: ApplicationDoc; token: string; clientId: string; clientSecret: string }> {
  const app = await makeApp(env, scopes);
  const c = await env.apps.createCredential(app._id, undefined, 'o');
  await env.apps.setStatus(app._id, 'active', 'o');
  const t = await env.apps.issueToken(c.clientId, c.clientSecret, null);
  return { app, token: t.accessToken, clientId: c.clientId, clientSecret: c.clientSecret };
}

export interface Received {
  headers: Record<string, string | string[] | undefined>;
  body: string;
  at: number;
}

export interface Receiver {
  url: string;
  received: Received[];
  respond: { status: number; headers: Record<string, string>; delayMs: number };
  stats: { concurrent: number; maxConcurrent: number };
  close(): Promise<void>;
}

export async function startReceiver(): Promise<Receiver> {
  const respond = { status: 200, headers: {} as Record<string, string>, delayMs: 0 };
  const stats = { concurrent: 0, maxConcurrent: 0 };
  const received: Received[] = [];
  const server: Server = createServer({ key: cert!.key, cert: cert!.cert }, (req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ headers: req.headers, body, at: Date.now() });
      stats.maxConcurrent = Math.max(stats.maxConcurrent, ++stats.concurrent);
      setTimeout(() => {
        stats.concurrent--;
        res.writeHead(respond.status, respond.headers);
        res.end('ok');
      }, respond.delayMs);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return {
    url: `https://127.0.0.1:${(server.address() as AddressInfo).port}/hook`,
    received,
    respond,
    stats,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

export async function until<T>(fn: () => Promise<T | false | undefined | null> | T | false | undefined | null, ms = 20000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 20));
  }
}
