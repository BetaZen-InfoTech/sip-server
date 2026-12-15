import { WEBHOOK_EVENTS } from '../apps/catalog';
import type { DeliveryDoc, WebhookEndpointDoc, WebhookService } from '../apps/webhook.service';
import { WebhookError } from '../apps/webhook.service';
import type { DispatchDoc } from '../events/event-bus';
import type { EventsAdminService } from '../events/events-admin.service';
import { EventsAdminError } from '../events/events-admin.service';
import type { Store } from '../database/mongo';
import { ApiError } from '../http/http-support';
import type {
  BzWebhookActionView,
  BzWebhookCreatedView,
  BzWebhookDeliveryView,
  BzWebhookView,
} from '../public-api/bizenly-int-contract';
import type { AuditLog } from '../security/audit-log';
import type { CreateWebhookInput, ListDeliveriesQuery, RedeliverWebhookInput } from './model';
import type { BzScope, EntitlementsPort, IntegrationService } from './ports';

/**
 * Webhook self-service of the Bizenly namespace (D13, spec 24). Thin layer over the EXISTING WebhookService and
 * EventsAdminService (no second signer, no second queue):
 *   - registering needs `entitlements.webhook_self_service`; the URL must pass `assertSafeUrl` (inside WebhookService) AND its
 *     host must be one of `entitlements.webhook_allowed_hosts`; the per-application endpoint cap of WebhookService applies;
 *   - the signing secret is returned once by `create` (the route is not idempotent, so it is never stored for replay);
 *   - every call filters by the scope's application: another application's endpoint is 404.
 * Audit: WebhookService writes its own rows (actor type owner, actor id = the application id, a documented limitation of that
 * service); this class adds an `integration.webhook.*` row with actor type `application`.
 */

export interface WebhookSelfServiceDeps {
  webhooks: WebhookService;
  events: Pick<EventsAdminService, 'replay' | 'replayDead'>;
  store: Store;
  audit: AuditLog;
  entitlements: Pick<EntitlementsPort, 'cached'>;
  integration: Pick<IntegrationService, 'recordEvidence'>;
  now: () => Date;
}

/** Endpoints registered through this namespace carry this marker, so the owner's host list governs them for their whole life. */
type SelfServiceEndpointDoc = WebhookEndpointDoc & { self_service?: boolean };

/** true when the owner's CURRENT entitlements still allow a self-service endpoint to this URL. */
function stillAllowed(ent: { webhook_self_service: boolean; webhook_allowed_hosts: string[] }, url: string): boolean {
  if (!ent.webhook_self_service) return false;
  try {
    return ent.webhook_allowed_hosts.map((h) => h.toLowerCase()).includes(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Disables the self-service endpoints whose host the owner no longer allows (or whose application lost self-service).
 * Run by the scheduler, so shrinking the list stops deliveries within a minute; also called before test and redeliver.
 */
export async function sweepSelfServiceWebhooks(
  d: { store: Store; audit: AuditLog; entitlements: Pick<EntitlementsPort, 'cached'>; now: () => Date },
  onlyApp?: string,
): Promise<number> {
  const col = d.store.col<SelfServiceEndpointDoc>('webhook_endpoints');
  const rows = await col.find({ self_service: true, enabled: true, ...(onlyApp ? { app_id: onlyApp } : {}) }).toArray();
  const ents = new Map<string, Awaited<ReturnType<EntitlementsPort['cached']>>>();
  let disabled = 0;
  for (const e of rows) {
    if (!ents.has(e.app_id)) ents.set(e.app_id, await d.entitlements.cached(e.app_id));
    if (stillAllowed(ents.get(e.app_id)!, e.url)) continue;
    const r = await col.updateOne({ _id: e._id, enabled: true }, { $set: { enabled: false, updated_at: d.now() } });
    if (r.modifiedCount !== 1) continue;
    disabled += 1;
    await d.audit
      .append({ actorType: 'system', actorId: 'bizenly-scheduler', action: 'integration.webhook.disabled_policy', result: 'success', ip: null, requestId: null, targetType: 'webhook_endpoint', targetId: e._id, details: { appId: e.app_id, reason: 'host_not_allowed_or_self_service_off' } })
      .catch(() => undefined);
  }
  return disabled;
}

const KNOWN_EVENTS: ReadonlySet<string> = new Set(WEBHOOK_EVENTS);

export function webhookView(e: WebhookEndpointDoc): BzWebhookView {
  return {
    id: e._id,
    url: e.url,
    events: [...e.events],
    enabled: e.enabled,
    description: e.description ?? null,
    createdAt: e.created_at.toISOString(),
    lastDeliveryAt: e.last_delivery_at ? e.last_delivery_at.toISOString() : null,
    lastStatus: e.last_status ?? null,
    consecutiveFailures: e.consecutive_failures ?? 0,
  };
}

export function deliveryView(d: DeliveryDoc): BzWebhookDeliveryView {
  return {
    id: d._id,
    eventId: d.event_id,
    event: d.event,
    status: d.status,
    httpStatus: d.http_status,
    attempt: d.attempt ?? null,
    durationMs: Number.isFinite(d.duration_ms) ? Math.round(d.duration_ms) : null,
    error: d.error,
    createdAt: d.created_at.toISOString(),
  };
}

export class WebhookSelfService {
  constructor(private readonly d: WebhookSelfServiceDeps) {}

  private async audit(scope: BzScope, action: string, endpointId: string | null, details: Record<string, unknown>, result: 'success' | 'failure' = 'success') {
    await this.d.audit
      .append({
        actorType: 'application',
        actorId: scope.appId,
        action,
        result,
        ip: scope.meta.ip ?? null,
        requestId: scope.meta.requestId ?? null,
        targetType: 'webhook_endpoint',
        targetId: endpointId ?? scope.appId,
        details: { appId: scope.appId, ...details },
      })
      .catch(() => undefined);
  }

  private fail(err: unknown): never {
    if (err instanceof WebhookError) {
      if (err.code === 'not_found') throw new ApiError(404, 'not_found', 'webhook endpoint not found');
      if (err.code === 'limit') throw new ApiError(429, 'quota_exceeded', err.message);
      throw new ApiError(422, 'validation_failed', err.message, { fields: [{ path: 'url', message: err.message }] });
    }
    if (err instanceof EventsAdminError) {
      if (err.code === 'not_found') throw new ApiError(404, 'not_found', err.message);
      if (err.code === 'invalid_state') throw new ApiError(409, 'conflict', err.message);
      throw new ApiError(422, 'validation_failed', err.message);
    }
    throw err;
  }

  /** The owner's host list and self-service switch are re-checked on every use of a self-service endpoint, not only on create. */
  private async recheck(scope: BzScope, e: WebhookEndpointDoc): Promise<void> {
    if (!(e as SelfServiceEndpointDoc).self_service) return;
    const ent = await this.d.entitlements.cached(scope.appId);
    if (stillAllowed(ent, e.url)) return;
    await sweepSelfServiceWebhooks(this.d, scope.appId);
    throw new ApiError(403, 'webhook_host_not_allowed', 'the owner no longer allows this webhook host for this application; the endpoint was disabled');
  }

  /** The endpoint of THIS application (404 for anything else). */
  private async owned(scope: BzScope, id: string): Promise<WebhookEndpointDoc> {
    try {
      return await this.d.webhooks.get(scope.appId, id);
    } catch (err) {
      return this.fail(err);
    }
  }

  async create(scope: BzScope, input: CreateWebhookInput): Promise<BzWebhookCreatedView> {
    const ent = await this.d.entitlements.cached(scope.appId);
    if (!ent.webhook_self_service) throw new ApiError(403, 'self_service_disabled', 'the owner has not enabled webhook self-service for this application');
    const unknown = input.events.filter((e) => !KNOWN_EVENTS.has(e));
    if (unknown.length) throw new ApiError(422, 'validation_failed', 'unknown event type', { fields: unknown.slice(0, 10).map((e) => ({ path: 'events', message: `unknown event ${e.slice(0, 64)}` })) });
    let host: string;
    try {
      host = new URL(input.url).hostname.toLowerCase();
    } catch {
      throw new ApiError(422, 'validation_failed', 'url is not a valid URL', { fields: [{ path: 'url', message: 'invalid' }] });
    }
    const allowed = ent.webhook_allowed_hosts.map((h) => h.toLowerCase());
    if (!allowed.includes(host)) {
      await this.audit(scope, 'integration.webhook.create_refused', null, { reason: 'host_not_allowed', host }, 'failure');
      throw new ApiError(422, 'webhook_host_not_allowed', 'the host of this URL is not on the list of hosts the owner allows for this application', { host });
    }
    try {
      const r = await this.d.webhooks.create(scope.appId, { url: input.url, events: input.events, ...(input.description ? { description: input.description } : {}) }, scope.appId, scope.meta);
      await this.audit(scope, 'integration.webhook.created', r.endpoint._id, { host, events: input.events.length });
      await this.d.store.col<SelfServiceEndpointDoc>('webhook_endpoints').updateOne({ _id: r.endpoint._id }, { $set: { self_service: true } });
      return { webhook: webhookView(r.endpoint), signingSecret: r.signingSecret, notice: 'Store the signing secret now. It is shown only once and cannot be read again; rotating it is an owner action.' };
    } catch (err) {
      return this.fail(err);
    }
  }

  async list(scope: BzScope): Promise<{ items: BzWebhookView[] }> {
    return { items: (await this.d.webhooks.list(scope.appId)).map(webhookView) };
  }

  /** Sends a signed `webhook.test` event to THIS endpoint only; a delivered test is the `webhook_verified` bootstrap evidence. */
  async test(scope: BzScope, id: string): Promise<BzWebhookActionView> {
    await this.recheck(scope, await this.owned(scope, id));
    try {
      const delivery = await this.d.webhooks.sendTest(scope.appId, id, scope.appId, scope.meta);
      if (delivery.status === 'delivered') await this.d.integration.recordEvidence(scope.appId, 'webhook_verified', { endpointId: id });
      await this.audit(scope, 'integration.webhook.tested', id, { status: delivery.status, httpStatus: delivery.http_status });
      // ok means the test was accepted and attempted; `delivered` and `httpStatus` report the outcome of that synchronous attempt.
      return { ok: true, queued: 1, eventId: delivery.event_id, delivered: delivery.status === 'delivered', httpStatus: delivery.http_status ?? null };
    } catch (err) {
      return this.fail(err);
    }
  }

  async deliveries(scope: BzScope, id: string, query: ListDeliveriesQuery): Promise<{ items: BzWebhookDeliveryView[] }> {
    await this.owned(scope, id);
    return { items: (await this.d.webhooks.deliveriesOf(scope.appId, id, query.limit)).map(deliveryView) };
  }

  /** One event again (same eventId) or every dead delivery since a time. Only dispatches of this application and this endpoint. */
  async redeliver(scope: BzScope, id: string, input: RedeliverWebhookInput): Promise<BzWebhookActionView> {
    await this.recheck(scope, await this.owned(scope, id));
    try {
      if (input.eventId) {
        const dispatch = await this.d.store.col<DispatchDoc>('webhook_dispatches').findOne({ app_id: scope.appId, endpoint_id: id, event_id: input.eventId });
        if (!dispatch) throw new ApiError(404, 'not_found', 'no delivery of this event exists for this endpoint');
        await this.d.events.replay(scope.appId, dispatch._id, scope.appId, scope.meta);
        await this.audit(scope, 'integration.webhook.redelivered', id, { eventId: input.eventId });
        return { ok: true, queued: 1, eventId: input.eventId };
      }
      const r = await this.d.events.replayDead(scope.appId, id, { since: input.deadSince }, scope.appId, scope.meta);
      await this.audit(scope, 'integration.webhook.redelivered', id, { deadSince: input.deadSince ?? null, count: r.replayed });
      return { ok: true, queued: r.replayed, eventId: null };
    } catch (err) {
      return this.fail(err);
    }
  }

  async disable(scope: BzScope, id: string): Promise<BzWebhookView> {
    await this.owned(scope, id);
    try {
      const e = await this.d.webhooks.update(scope.appId, id, { enabled: false }, scope.appId, scope.meta);
      await this.audit(scope, 'integration.webhook.disabled', id, {});
      return webhookView(e);
    } catch (err) {
      return this.fail(err);
    }
  }
}

