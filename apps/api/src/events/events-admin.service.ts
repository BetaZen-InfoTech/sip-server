import type { Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import type { DeliveryDoc, WebhookEndpointDoc } from '../apps/webhook.service';
import { DISPATCHES, OUTBOX, type DispatchDoc, type DispatchState, type OutboxDoc, type OutboxEventBus } from './event-bus';

export class EventsAdminError extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid_state' | 'validation_failed',
    message: string,
  ) {
    super(message);
  }
}

interface Meta {
  ip?: string | null;
  requestId?: string | null;
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
export const DISPATCH_STATES: readonly DispatchState[] = ['pending', 'in_flight', 'retrying', 'delivered', 'dead', 'canceled'];
const REPLAYABLE: DispatchState[] = ['delivered', 'dead', 'canceled'];
const MAX_BULK = 1000;

export function dispatchView(d: DispatchDoc) {
  return {
    id: d._id,
    eventId: d.event_id,
    endpointId: d.endpoint_id,
    event: d.event_type,
    sequence: d.sequence,
    state: d.state,
    attempts: d.attempts,
    maxAttempts: d.max_attempts,
    nextAttemptAt: d.state === 'pending' || d.state === 'retrying' ? iso(d.next_attempt_at) : null,
    lastAttemptAt: iso(d.last_attempt_at),
    lastHttpStatus: d.last_http_status,
    lastError: d.last_error,
    deadReason: d.dead_reason,
    replays: d.replays,
    createdAt: d.created_at.toISOString(),
    finishedAt: iso(d.finished_at),
  };
}

function encodeCursor(t: Date, id: string): string {
  return Buffer.from(`${t.getTime()}|${id}`).toString('base64url');
}
function decodeCursor(c: string | undefined): { t: Date; id: string } | null {
  if (!c) return null;
  try {
    const [ms, id] = Buffer.from(c, 'base64url').toString().split('|');
    const n = Number(ms);
    if (!id || !Number.isFinite(n) || id.length > 64) return null;
    return { t: new Date(n), id };
  } catch {
    return null;
  }
}

/** Owner-side views of the outbox and the delivery queue (delivery log with retry state, replay). */
export class EventsAdminService {
  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly bus: OutboxEventBus,
    private readonly now: () => Date,
  ) {}

  private dispatches() {
    return this.store.col<DispatchDoc>(DISPATCHES);
  }

  async listEvents(appId: string, q: { cursor?: string; limit: number; type?: string }) {
    const cursor = q.cursor !== undefined ? Number(q.cursor) : null;
    if (cursor !== null && (!Number.isSafeInteger(cursor) || cursor < 1)) throw new EventsAdminError('validation_failed', 'invalid cursor');
    const rows = await this.store
      .col<OutboxDoc>(OUTBOX)
      .find({ app_id: appId, ...(q.type ? { type: q.type } : {}), ...(cursor !== null ? { sequence: { $lt: cursor } } : {}) }, { sort: { sequence: -1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    return {
      events: page.map((r) => ({ eventId: r._id, sequence: r.sequence, event: r.type, occurredAt: r.occurred_at.toISOString(), synthetic: r.synthetic, envelope: JSON.parse(r.body) as unknown })),
      nextCursor: rows.length > q.limit ? String(page[page.length - 1]!.sequence) : null,
    };
  }

  async listDispatches(appId: string, q: { state?: DispatchState; endpointId?: string; cursor?: string; limit: number }) {
    const c = decodeCursor(q.cursor);
    if (q.cursor && !c) throw new EventsAdminError('validation_failed', 'invalid cursor');
    const filter: Record<string, unknown> = { app_id: appId };
    if (q.state) filter.state = q.state;
    if (q.endpointId) filter.endpoint_id = q.endpointId;
    if (c) filter.$or = [{ created_at: { $lt: c.t } }, { created_at: c.t, _id: { $lt: c.id } }];
    const rows = await this.dispatches().find(filter, { sort: { created_at: -1, _id: -1 }, limit: q.limit + 1 }).toArray();
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return { dispatches: page.map(dispatchView), nextCursor: rows.length > q.limit && last ? encodeCursor(last.created_at, last._id) : null };
  }

  async getDispatch(appId: string, id: string) {
    const d = await this.dispatches().findOne({ _id: id, app_id: appId });
    if (!d) throw new EventsAdminError('not_found', 'dispatch not found');
    const [attempts, event] = await Promise.all([
      this.store.col<DeliveryDoc>('webhook_deliveries').find({ dispatch_id: id }, { sort: { created_at: 1 } }).toArray(),
      this.store.col<OutboxDoc>(OUTBOX).findOne({ _id: d.event_id, app_id: appId }),
    ]);
    return {
      ...dispatchView(d),
      attemptLog: attempts.map((a) => ({
        id: a._id,
        attempt: a.attempt ?? null,
        status: a.status,
        httpStatus: a.http_status,
        error: a.error,
        durationMs: a.duration_ms,
        responseSnippet: a.response_snippet,
        signedWith: a.signed_with ?? 'current',
        createdAt: a.created_at.toISOString(),
      })),
      envelope: event ? (JSON.parse(event.body) as unknown) : null,
    };
  }

  private static readonly RESET = {
    $set: { state: 'pending' as const, attempts: 0, dead_reason: null, finished_at: null, lease_owner: null, lease_until: null, last_error: null },
    $inc: { replays: 1 },
    $unset: { expires_at: '' as const },
  };

  /** Puts one finished dispatch back in the queue. The event keeps its id, so idempotent receivers dedupe it. */
  async replay(appId: string, dispatchId: string, actorId: string, meta: Meta = {}) {
    const now = this.now();
    const r = await this.dispatches().findOneAndUpdate(
      { _id: dispatchId, app_id: appId, state: { $in: REPLAYABLE } },
      { ...EventsAdminService.RESET, $set: { ...EventsAdminService.RESET.$set, next_attempt_at: now, updated_at: now } },
      { returnDocument: 'after' },
    );
    if (!r) {
      const exists = await this.dispatches().findOne({ _id: dispatchId, app_id: appId }, { projection: { _id: 1 } });
      if (!exists) throw new EventsAdminError('not_found', 'dispatch not found');
      throw new EventsAdminError('invalid_state', 'only delivered, dead or canceled deliveries can be replayed');
    }
    await this.audit.append({ actorType: 'owner', actorId, action: 'webhook.dispatch_replayed', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'webhook_dispatch', targetId: dispatchId, details: { appId, endpointId: r.endpoint_id, eventId: r.event_id } });
    this.bus.nudge(appId);
    return dispatchView(r);
  }

  /** Replays the dead dispatches of one endpoint (at most 1000, optionally only those created since a time). */
  async replayDead(appId: string, endpointId: string, input: { since?: string } , actorId: string, meta: Meta = {}) {
    const endpoint = await this.store.col<WebhookEndpointDoc>('webhook_endpoints').findOne({ _id: endpointId, app_id: appId }, { projection: { _id: 1 } });
    if (!endpoint) throw new EventsAdminError('not_found', 'webhook endpoint not found');
    const since = input.since ? new Date(input.since) : null;
    if (since && Number.isNaN(since.getTime())) throw new EventsAdminError('validation_failed', 'since must be an ISO date-time');
    const ids = (
      await this.dispatches()
        .find({ app_id: appId, endpoint_id: endpointId, state: 'dead', ...(since ? { created_at: { $gte: since } } : {}) }, { sort: { created_at: 1 }, limit: MAX_BULK, projection: { _id: 1 } })
        .toArray()
    ).map((d) => d._id);
    let count = 0;
    if (ids.length > 0) {
      const now = this.now();
      const r = await this.dispatches().updateMany(
        { _id: { $in: ids }, state: 'dead' },
        { ...EventsAdminService.RESET, $set: { ...EventsAdminService.RESET.$set, next_attempt_at: now, updated_at: now } },
      );
      count = r.modifiedCount;
    }
    await this.audit.append({ actorType: 'owner', actorId, action: 'webhook.dead_replayed', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'webhook_endpoint', targetId: endpointId, details: { appId, count, since: input.since ?? null } });
    if (count > 0) this.bus.nudge(appId);
    return { replayed: count, limit: MAX_BULK };
  }
}
