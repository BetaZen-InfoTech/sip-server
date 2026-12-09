import { createHmac, randomUUID } from 'node:crypto';
import type { Store, Tx } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import { randomToken } from '../security/crypto-util';
import type { SecretVault } from '../security/secret-vault';
import type { ApplicationService } from './application.service';
import { assertSafeUrl, safePost, UnsafeUrlError, type SafePostOptions } from './safe-https';

export interface WebhookEndpointDoc {
  _id: string;
  app_id: string;
  url: string;
  events: string[];
  secret_id: string;
  enabled: boolean;
  description?: string;
  created_at: Date;
  updated_at: Date;
  last_delivery_at?: Date | null;
  last_status?: 'delivered' | 'failed' | 'blocked' | null;
}

export interface DeliveryDoc {
  _id: string;
  endpoint_id: string;
  app_id: string;
  event: string;
  event_id: string;
  status: 'delivered' | 'failed' | 'blocked';
  http_status: number | null;
  error: string | null;
  duration_ms: number;
  response_snippet: string;
  created_at: Date;
}

export class WebhookError extends Error {
  constructor(
    readonly code: 'not_found' | 'unsafe_url' | 'limit',
    message: string,
  ) {
    super(message);
  }
}

export const SIGNATURE_HEADER = 'X-BetaZen-Signature';
export const TIMESTAMP_HEADER = 'X-BetaZen-Timestamp';

/**
 * Signature of a delivery: `v1=` + hex HMAC-SHA256(secret, `${timestamp}.${rawBody}`).
 * Receivers recompute it over the exact raw body and reject timestamps older than 5 minutes.
 */
export function signWebhook(secret: string, timestamp: number, rawBody: string): string {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex')}`;
}

const MAX_ENDPOINTS_PER_APP = 10;

/** Audit-safe form of a webhook URL: scheme, host and path only (query strings and userinfo often carry secrets). */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    const hasSecret = u.search !== '' || u.username !== '' || u.password !== '';
    return `${u.protocol}//${u.host}${u.pathname}${hasSecret ? '?[REDACTED]' : ''}`;
  } catch {
    return '[invalid url]';
  }
}

export class WebhookService {
  constructor(
    private readonly store: Store,
    private readonly vault: SecretVault,
    private readonly audit: AuditLog,
    private readonly apps: ApplicationService,
    private readonly now: () => Date,
    /** Tests only (loopback receiver with a private CA). */
    private readonly testing?: SafePostOptions['testing'],
  ) {}

  private endpoints() {
    return this.store.col<WebhookEndpointDoc>('webhook_endpoints');
  }
  private deliveries() {
    return this.store.col<DeliveryDoc>('webhook_deliveries');
  }

  private checkUrl(url: string) {
    if (this.testing?.allowPrivate) return;
    try {
      assertSafeUrl(url);
    } catch (err) {
      if (err instanceof UnsafeUrlError) throw new WebhookError('unsafe_url', err.message);
      throw err;
    }
  }

  async list(appId: string) {
    return this.endpoints().find({ app_id: appId }, { sort: { created_at: 1 } }).toArray();
  }

  async get(appId: string, id: string) {
    const e = await this.endpoints().findOne({ _id: id, app_id: appId });
    if (!e) throw new WebhookError('not_found', 'webhook endpoint not found');
    return e;
  }

  /** Creates an endpoint; the signing secret is returned once. */
  async create(appId: string, input: { url: string; events: string[]; description?: string }, actorId: string, meta: { ip?: string | null; requestId?: string | null } = {}) {
    await this.apps.get(appId);
    this.checkUrl(input.url);
    if ((await this.endpoints().countDocuments({ app_id: appId })) >= MAX_ENDPOINTS_PER_APP) {
      throw new WebhookError('limit', `at most ${MAX_ENDPOINTS_PER_APP} webhook endpoints per application`);
    }
    const id = randomUUID();
    const secret = `whsec_${randomToken(32)}`;
    const now = this.now();
    await this.store.transaction(async (tx) => {
      const { id: secretId } = await this.vault.put(`webhook:${id}`, 'webhook_signing', secret, tx);
      await this.endpoints().insertOne(
        {
          _id: id,
          app_id: appId,
          url: input.url,
          events: [...new Set(input.events)],
          secret_id: secretId,
          enabled: true,
          ...(input.description ? { description: input.description } : {}),
          created_at: now,
          updated_at: now,
          last_delivery_at: null,
          last_status: null,
        },
        { session: tx },
      );
      await this.audit.append(
        {
          actorType: 'owner',
          actorId,
          action: 'webhook.created',
          result: 'success',
          ip: meta.ip,
          requestId: meta.requestId,
          targetType: 'webhook_endpoint',
          targetId: id,
          details: { appId, url: redactUrl(input.url), events: input.events },
        },
        tx,
      );
    });
    return { endpoint: await this.get(appId, id), signingSecret: secret };
  }

  async update(appId: string, id: string, input: { url?: string; events?: string[]; enabled?: boolean; description?: string }, actorId: string, meta: { ip?: string | null; requestId?: string | null } = {}) {
    await this.get(appId, id);
    if (input.url !== undefined) this.checkUrl(input.url);
    const set: Partial<WebhookEndpointDoc> = { updated_at: this.now() };
    if (input.url !== undefined) set.url = input.url;
    if (input.events !== undefined) set.events = [...new Set(input.events)];
    if (input.enabled !== undefined) set.enabled = input.enabled;
    if (input.description !== undefined) set.description = input.description;
    await this.store.transaction(async (tx) => {
      await this.endpoints().updateOne({ _id: id }, { $set: set }, { session: tx });
      await this.audit.append(
        { actorType: 'owner', actorId, action: 'webhook.updated', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'webhook_endpoint', targetId: id, details: { appId, ...input, ...(input.url !== undefined ? { url: redactUrl(input.url) } : {}) } },
        tx,
      );
    });
    return this.get(appId, id);
  }

  async rotateSecret(appId: string, id: string, actorId: string, meta: { ip?: string | null; requestId?: string | null } = {}) {
    await this.get(appId, id);
    const secret = `whsec_${randomToken(32)}`;
    await this.store.transaction(async (tx) => {
      await this.vault.put(`webhook:${id}`, 'webhook_signing', secret, tx);
      await this.audit.append(
        { actorType: 'owner', actorId, action: 'webhook.secret_rotated', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'webhook_endpoint', targetId: id, details: { appId } },
        tx,
      );
    });
    return { signingSecret: secret };
  }

  async remove(appId: string, id: string, actorId: string, meta: { ip?: string | null; requestId?: string | null } = {}) {
    await this.get(appId, id);
    await this.store.transaction(async (tx) => {
      await this.deleteEndpoint(id, tx);
      await this.audit.append(
        { actorType: 'owner', actorId, action: 'webhook.deleted', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'webhook_endpoint', targetId: id, details: { appId } },
        tx,
      );
    });
  }

  private async deleteEndpoint(id: string, tx: Tx) {
    await this.endpoints().deleteOne({ _id: id }, { session: tx });
    await this.vault.delete(`webhook:${id}`, tx);
    await this.deliveries().deleteMany({ endpoint_id: id }, { session: tx });
  }

  /** Used when an application is deleted. */
  async removeAllForApp(appId: string, tx: Tx) {
    for (const e of await this.endpoints().find({ app_id: appId }, { session: tx, projection: { _id: 1 } }).toArray()) {
      await this.deleteEndpoint(e._id, tx);
    }
  }

  private async nextSequence(appId: string): Promise<number> {
    const r = await this.store
      .col<{ _id: string; seq: number }>('counters')
      .findOneAndUpdate({ _id: `webhook_seq:${appId}` }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' });
    return r!.seq;
  }

  /** Builds, signs and sends one event to one endpoint, and records the delivery. */
  async deliver(endpoint: WebhookEndpointDoc, event: string, data: Record<string, unknown>): Promise<DeliveryDoc> {
    const secret = await this.vault.getById(endpoint.secret_id);
    if (!secret) throw new WebhookError('not_found', 'signing secret missing');
    const eventId = `evt_${randomUUID()}`;
    const now = this.now();
    const envelope = {
      eventId,
      event,
      timestamp: now.toISOString(),
      schemaVersion: 1,
      sequence: await this.nextSequence(endpoint.app_id),
      applicationId: endpoint.app_id,
      tenantId: null,
      data,
    };
    const body = JSON.stringify(envelope);
    const ts = Math.floor(now.getTime() / 1000);
    const result = await safePost(endpoint.url, body, {
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'BetaZen-SIP-Webhooks/1',
        'X-BetaZen-Event': event,
        'X-BetaZen-Delivery': eventId,
        [TIMESTAMP_HEADER]: String(ts),
        [SIGNATURE_HEADER]: signWebhook(secret, ts, body),
      },
      testing: this.testing,
    });
    const status: DeliveryDoc['status'] = result.blocked ? 'blocked' : result.ok ? 'delivered' : 'failed';
    const doc: DeliveryDoc = {
      _id: randomUUID(),
      endpoint_id: endpoint._id,
      app_id: endpoint.app_id,
      event,
      event_id: eventId,
      status,
      http_status: result.status,
      error: result.error ?? null,
      duration_ms: result.durationMs,
      response_snippet: result.snippet,
      created_at: now,
    };
    await this.deliveries().insertOne(doc);
    await this.endpoints().updateOne({ _id: endpoint._id }, { $set: { last_delivery_at: now, last_status: status } });
    return doc;
  }

  /** "Send test" button: a signed webhook.test event; a 2xx marks the application as tested. */
  async sendTest(appId: string, id: string, actorId: string, meta: { ip?: string | null; requestId?: string | null } = {}) {
    const endpoint = await this.get(appId, id);
    const d = await this.deliver(endpoint, 'webhook.test', { message: 'Test delivery from the BetaZen SIP Controller admin panel' });
    if (d.status === 'delivered') await this.apps.markTested(appId);
    await this.audit.append({
      actorType: 'owner',
      actorId,
      action: 'webhook.test_sent',
      result: d.status === 'delivered' ? 'success' : 'failure',
      ip: meta.ip,
      requestId: meta.requestId,
      targetType: 'webhook_endpoint',
      targetId: id,
      details: { appId, status: d.status, httpStatus: d.http_status, error: d.error },
    });
    return d;
  }

  async deliveriesOf(appId: string, id: string, limit = 50) {
    await this.get(appId, id);
    return this.deliveries().find({ endpoint_id: id }, { sort: { created_at: -1 }, limit }).toArray();
  }
}
