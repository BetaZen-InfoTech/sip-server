import { createHmac, randomUUID } from 'node:crypto';
import type { Store, Tx } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import { randomToken } from '../security/crypto-util';
import type { SecretVault } from '../security/secret-vault';
import type { ApplicationService } from './application.service';
import type { EventBus } from './contracts';
import { DISPATCHES, OUTBOX, type DispatchDoc, type OutboxDoc } from '../events/event-bus';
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
  /** Rotation overlap: the old secret (vault name webhook:<id>:previous) is also signed with until this time. */
  previous_secret_id?: string | null;
  previous_secret_expires_at?: Date | null;
  consecutive_failures?: number;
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
  dispatch_id?: string | null;
  attempt?: number | null;
  signed_with?: 'current' | 'current+previous';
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
export const PREVIOUS_SIGNATURE_HEADER = 'X-BetaZen-Signature-Previous';
export const ATTEMPT_HEADER = 'X-BetaZen-Attempt';

/** What the delivery worker hands to attemptDelivery: the stored, immutable event. */
export type DeliverableEvent = Pick<OutboxDoc, '_id' | 'type' | 'body'>;

/** The part of the delivery worker the service needs ("Send test" delivers synchronously). */
export interface DeliveryRunner {
  deliverNow(dispatchId: string): Promise<void>;
}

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
    private testing?: SafePostOptions['testing'],
  ) {}

  private bus: EventBus | null = null;
  private runner: DeliveryRunner | null = null;

  /** Called by createEventsModule: "Send test" goes through the outbox like every other event. */
  useEvents(bus: EventBus, runner: DeliveryRunner, testing?: SafePostOptions['testing']): void {
    this.bus = bus;
    this.runner = runner;
    if (testing) this.testing = testing;
  }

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

  /**
   * New signing secret. With `overlapHours > 0` the old secret stays valid for that long:
   * X-BetaZen-Signature always carries the newest secret, and X-BetaZen-Signature-Previous carries
   * the old one until it expires, so receivers can switch without dropping events.
   */
  async rotateSecret(appId: string, id: string, input: { overlapHours?: number } = {}, actorId: string, meta: { ip?: string | null; requestId?: string | null } = {}) {
    const endpoint = await this.get(appId, id);
    const overlapHours = input.overlapHours ?? 24;
    if (!Number.isFinite(overlapHours) || overlapHours < 0 || overlapHours > 168) throw new WebhookError('limit', 'overlapHours must be between 0 and 168');
    const secret = `whsec_${randomToken(32)}`;
    const now = this.now();
    const previousValidUntil = overlapHours > 0 ? new Date(now.getTime() + overlapHours * 3_600_000) : null;
    await this.store.transaction(async (tx) => {
      if (previousValidUntil) {
        // The secret that is current now becomes "previous"; an earlier "previous" is replaced (at most two secrets are valid).
        const current = await this.vault.getById(endpoint.secret_id, tx);
        if (!current) throw new WebhookError('not_found', 'signing secret missing');
        const prev = await this.vault.put(`webhook:${id}:previous`, 'webhook_signing_previous', current, tx);
        await this.endpoints().updateOne({ _id: id }, { $set: { previous_secret_id: prev.id, previous_secret_expires_at: previousValidUntil, updated_at: now } }, { session: tx });
      } else {
        await this.vault.delete(`webhook:${id}:previous`, tx);
        await this.endpoints().updateOne({ _id: id }, { $set: { previous_secret_id: null, previous_secret_expires_at: null, updated_at: now } }, { session: tx });
      }
      await this.vault.put(`webhook:${id}`, 'webhook_signing', secret, tx);
      await this.audit.append(
        { actorType: 'owner', actorId, action: 'webhook.secret_rotated', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'webhook_endpoint', targetId: id, details: { appId, overlapHours } },
        tx,
      );
    });
    return { signingSecret: secret, previousValidUntil };
  }

  /** Revokes the previous secret now (protective: no step-up). */
  async endOverlap(appId: string, id: string, actorId: string, meta: { ip?: string | null; requestId?: string | null } = {}) {
    await this.get(appId, id);
    await this.store.transaction(async (tx) => {
      await this.vault.delete(`webhook:${id}:previous`, tx);
      await this.endpoints().updateOne({ _id: id }, { $set: { previous_secret_id: null, previous_secret_expires_at: null, updated_at: this.now() } }, { session: tx });
      await this.audit.append(
        { actorType: 'owner', actorId, action: 'webhook.previous_secret_ended', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'webhook_endpoint', targetId: id, details: { appId } },
        tx,
      );
    });
  }

  /** Expired overlaps: delete the old secret from the vault (called by the worker's sweeper). Returns how many were cleaned. */
  async sweepExpiredOverlaps(): Promise<number> {
    const expired = await this.endpoints()
      .find({ previous_secret_expires_at: { $lte: this.now() } }, { projection: { _id: 1 }, limit: 100 })
      .toArray();
    for (const e of expired) {
      await this.store.transaction(async (tx) => {
        await this.vault.delete(`webhook:${e._id}:previous`, tx);
        await this.endpoints().updateOne({ _id: e._id, previous_secret_expires_at: { $lte: this.now() } }, { $set: { previous_secret_id: null, previous_secret_expires_at: null } }, { session: tx });
      });
    }
    return expired.length;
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
    await this.vault.delete(`webhook:${id}:previous`, tx);
    await this.deliveries().deleteMany({ endpoint_id: id }, { session: tx });
    // Dispatches still waiting for this endpoint are canceled (the worker also re-checks the endpoint before sending).
    const now = this.now();
    await this.store
      .col<DispatchDoc>(DISPATCHES)
      .updateMany(
        { endpoint_id: id, state: { $in: ['pending', 'in_flight', 'retrying'] } },
        { $set: { state: 'canceled', finished_at: now, updated_at: now, expires_at: new Date(now.getTime() + 30 * 86_400_000), lease_owner: null, lease_until: null } },
        { session: tx },
      );
  }

  /** Used when an application is deleted. */
  async removeAllForApp(appId: string, tx: Tx) {
    for (const e of await this.endpoints().find({ app_id: appId }, { session: tx, projection: { _id: 1 } }).toArray()) {
      await this.deleteEndpoint(e._id, tx);
    }
    await this.store.col<DispatchDoc>(DISPATCHES).deleteMany({ app_id: appId }, { session: tx });
    await this.store.col<OutboxDoc>(OUTBOX).deleteMany({ app_id: appId }, { session: tx });
    await this.store.col<{ _id: string }>('counters').deleteOne({ _id: `webhook_seq:${appId}` }, { session: tx });
  }

  /**
   * Signs and sends one stored event to one endpoint (one attempt) and records the attempt.
   * The body is the exact string stored at publish time; the signature is fresh per attempt.
   * The current URL is used, so the SSRF checks of safePost re-run on every attempt.
   */
  async attemptDelivery(endpoint: WebhookEndpointDoc, event: DeliverableEvent, attempt: number, dispatchId: string | null = null): Promise<{ delivery: DeliveryDoc; retryAfterSeconds?: number }> {
    const secret = await this.vault.getById(endpoint.secret_id);
    if (!secret) throw new WebhookError('not_found', 'signing secret missing');
    const now = this.now();
    const ts = Math.floor(now.getTime() / 1000);
    let previous: string | null = null;
    if (endpoint.previous_secret_id && endpoint.previous_secret_expires_at && endpoint.previous_secret_expires_at.getTime() > now.getTime()) {
      previous = await this.vault.getById(endpoint.previous_secret_id);
    }
    const result = await safePost(endpoint.url, event.body, {
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'BetaZen-SIP-Webhooks/1',
        'X-BetaZen-Event': event.type,
        'X-BetaZen-Delivery': event._id,
        [ATTEMPT_HEADER]: String(attempt),
        [TIMESTAMP_HEADER]: String(ts),
        [SIGNATURE_HEADER]: signWebhook(secret, ts, event.body),
        ...(previous ? { [PREVIOUS_SIGNATURE_HEADER]: signWebhook(previous, ts, event.body) } : {}),
      },
      testing: this.testing,
      totalTimeoutMs: 30_000, // an attempt must end well inside the worker's 60 s lease, or the lease is re-claimed and the event sent twice
    });
    const status: DeliveryDoc['status'] = result.blocked ? 'blocked' : result.ok ? 'delivered' : 'failed';
    const doc: DeliveryDoc = {
      _id: randomUUID(),
      endpoint_id: endpoint._id,
      app_id: endpoint.app_id,
      event: event.type,
      event_id: event._id,
      status,
      http_status: result.status,
      error: result.error ?? null,
      duration_ms: result.durationMs,
      response_snippet: result.snippet,
      created_at: now,
      dispatch_id: dispatchId,
      attempt,
      signed_with: previous ? 'current+previous' : 'current',
    };
    await this.deliveries().insertOne(doc);
    await this.endpoints().updateOne(
      { _id: endpoint._id },
      status === 'delivered' ? { $set: { last_delivery_at: now, last_status: status, consecutive_failures: 0 } } : { $set: { last_delivery_at: now, last_status: status }, $inc: { consecutive_failures: 1 } },
    );
    return { delivery: doc, ...(result.retryAfterSeconds !== undefined ? { retryAfterSeconds: result.retryAfterSeconds } : {}) };
  }

  /**
   * "Send test" button: a signed webhook.test event through the outbox (so it has a real sequence
   * and appears on the stream, marked synthetic), delivered at once so the panel shows the result.
   * A failed test keeps retrying like any other event; a 2xx marks the application as tested.
   */
  async sendTest(appId: string, id: string, actorId: string, meta: { ip?: string | null; requestId?: string | null } = {}) {
    await this.get(appId, id);
    if (!this.bus || !this.runner) throw new Error('the events module is not attached to the webhook service');
    // Own transaction without the post-commit nudge: the worker must not race the synchronous delivery.
    const envelope = await this.store.transaction((tx) =>
      this.bus!.publishInTx({ appId, tenantId: null, type: 'webhook.test', data: { message: 'Test delivery from the BetaZen SIP Controller admin panel', synthetic: true }, synthetic: true, onlyEndpointId: id }, tx),
    );
    const dispatch = envelope ? await this.store.col<DispatchDoc>(DISPATCHES).findOne({ event_id: envelope.eventId, endpoint_id: id }) : null;
    if (!envelope || !dispatch) throw new WebhookError('not_found', 'webhook endpoint not found');
    await this.runner.deliverNow(dispatch._id);
    // Normally the row of the attempt just made; when the worker got there first, wait for its attempt to be logged.
    let d: DeliveryDoc | null = null;
    for (let i = 0; i < 60 && !d; i++) {
      d = await this.deliveries().findOne({ dispatch_id: dispatch._id }, { sort: { created_at: -1 } });
      if (!d) await new Promise((r) => setTimeout(r, 250));
    }
    if (!d) throw new WebhookError('not_found', 'the test delivery did not run');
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
