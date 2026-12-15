import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { isDuplicateKey, type Store, type Tx } from '../database/mongo';
import type { WebhookEndpointDoc } from '../apps/webhook.service';
import { EVENT_SCHEMA_VERSION, type EventBus, type EventEnvelope, type PublishInput } from '../apps/contracts';

export const OUTBOX = 'event_outbox' as const;
export const DISPATCHES = 'webhook_dispatches' as const;
export const MAX_BODY_BYTES = 64 * 1024;

/** One published event; immutable after insert. */
export interface OutboxDoc {
  _id: string;
  app_id: string;
  tenant_id: string | null;
  sequence: number;
  type: string;
  occurred_at: Date;
  created_at: Date;
  body: string;
  synthetic: boolean;
  dedupe_key: string | null;
  session_id: string | null;
}

export type DispatchState = 'pending' | 'in_flight' | 'retrying' | 'delivered' | 'dead' | 'canceled';
export type DeadReason = 'max_attempts' | 'expired' | 'blocked' | 'gone';

/** One event for one subscribed endpoint: the unit the delivery worker leases. */
export interface DispatchDoc {
  _id: string;
  event_id: string;
  app_id: string;
  endpoint_id: string;
  event_type: string;
  sequence: number;
  state: DispatchState;
  attempts: number;
  max_attempts: number;
  next_attempt_at: Date;
  lease_owner: string | null;
  lease_until: Date | null;
  last_attempt_at: Date | null;
  last_http_status: number | null;
  last_error: string | null;
  dead_reason: DeadReason | null;
  replays: number;
  created_at: Date;
  updated_at: Date;
  finished_at: Date | null;
  expires_at: Date | null;
}

export class EventTooLargeError extends Error {}

export interface BusOptions {
  maxAttempts: number;
}

/**
 * Transactional outbox in MongoDB (ADR-16: Mongo is the system of record). `publishInTx` writes the
 * event and one dispatch per subscribed endpoint with the caller's transaction, so an event can
 * never exist without its deliveries, nor the other way round.
 *
 * The per-application sequence is incremented inside the same transaction. Two concurrent
 * publishers for one application write-conflict on the counter and one retries, so the commit
 * order equals the sequence order and there are no gaps: the sequence is a valid resume cursor.
 */
export class OutboxEventBus implements EventBus {
  readonly emitter = new EventEmitter();

  constructor(
    private readonly store: Store,
    private readonly now: () => Date,
    private readonly o: BusOptions,
  ) {
    this.emitter.setMaxListeners(0);
  }

  async publishInTx(input: PublishInput, tx: Tx): Promise<EventEnvelope | null> {
    const outbox = this.store.col<OutboxDoc>(OUTBOX);
    if (input.dedupeKey) {
      const seen = await outbox.findOne({ app_id: input.appId, dedupe_key: input.dedupeKey }, { session: tx, projection: { _id: 1 } });
      if (seen) return null;
    }
    const counter = await this.store
      .col<{ _id: string; seq: number }>('counters')
      .findOneAndUpdate({ _id: `webhook_seq:${input.appId}` }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', session: tx });
    const sequence = counter!.seq;
    const now = this.now();
    const occurredAt = input.occurredAt ?? now;
    const eventId = `evt_${randomUUID()}`;
    // The key order is the wire order; the body is built once and every attempt sends these bytes.
    const envelope: EventEnvelope = {
      eventId,
      event: input.type,
      timestamp: occurredAt.toISOString(),
      schemaVersion: EVENT_SCHEMA_VERSION,
      sequence,
      applicationId: input.appId,
      tenantId: input.tenantId,
      data: input.data,
    };
    // 0.9.0 (design D11): optional fields are appended only when set, so envelopes without them stay byte-identical.
    if (input.workstationId) envelope.workstationId = input.workstationId;
    if (input.agencyId) envelope.agencyId = input.agencyId;
    if (input.resource) envelope.resource = { type: input.resource.type, id: input.resource.id, version: input.resource.version };
    if (input.correlationId) envelope.correlationId = input.correlationId;
    const body = JSON.stringify(envelope);
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) throw new EventTooLargeError(`event ${input.type} is larger than ${MAX_BODY_BYTES} bytes`);
    await outbox.insertOne(
      {
        _id: eventId,
        app_id: input.appId,
        tenant_id: input.tenantId,
        sequence,
        type: input.type,
        occurred_at: occurredAt,
        created_at: now,
        body,
        synthetic: input.synthetic === true,
        dedupe_key: input.dedupeKey ?? null,
        session_id: input.sessionId ?? null,
      },
      { session: tx },
    );
    // A test send targets one endpoint whatever it subscribes to; normal events honour subscription and enabled.
    const filter = input.onlyEndpointId ? { app_id: input.appId, _id: input.onlyEndpointId } : { app_id: input.appId, enabled: true, events: input.type };
    const endpoints = await this.store.col<WebhookEndpointDoc>('webhook_endpoints').find(filter, { session: tx, projection: { _id: 1 } }).toArray();
    if (endpoints.length > 0) {
      await this.store.col<DispatchDoc>(DISPATCHES).insertMany(
        endpoints.map((e) => ({
          _id: randomUUID(),
          event_id: eventId,
          app_id: input.appId,
          endpoint_id: e._id,
          event_type: input.type,
          sequence,
          state: 'pending' as const,
          attempts: 0,
          max_attempts: this.o.maxAttempts,
          next_attempt_at: now,
          lease_owner: null,
          lease_until: null,
          last_attempt_at: null,
          last_http_status: null,
          last_error: null,
          dead_reason: null,
          replays: 0,
          created_at: now,
          updated_at: now,
          finished_at: null,
          expires_at: null,
        })),
        { session: tx },
      );
    }
    return envelope;
  }

  async publish(input: PublishInput): Promise<EventEnvelope | null> {
    let envelope: EventEnvelope | null;
    try {
      envelope = await this.store.transaction((tx) => this.publishInTx(input, tx));
    } catch (err) {
      // A concurrent publisher with the same dedupe key won the unique index: already published.
      if (input.dedupeKey && isDuplicateKey(err)) return null;
      throw err;
    }
    if (envelope) this.nudge(input.appId);
    return envelope;
  }

  /** Wakes the delivery worker and the application's WebSocket streams. */
  nudge(appId: string): void {
    this.emitter.emit('nudge', appId);
  }

  onNudge(fn: (appId: string) => void): () => void {
    this.emitter.on('nudge', fn);
    return () => this.emitter.off('nudge', fn);
  }
}
