import type { LookupFunction } from 'node:net';
import type { Tx } from '../database/mongo';
import type { CallEventDoc, CallSessionDoc, CallState, EndReason } from '../telephony/call-model';
import type { WEBHOOK_EVENTS } from './catalog';

/** Phase 8 contracts shared by the events module (Builder A) and the tenancy/API module (Builder B). */

export type PublicEventType = (typeof WEBHOOK_EVENTS)[number];
export const EVENT_SCHEMA_VERSION = 1 as const;

/** Webhook body and WebSocket `event` payload. Field names fixed since v0.4. */
export interface EventEnvelope {
  eventId: string;
  event: PublicEventType;
  timestamp: string;
  schemaVersion: typeof EVENT_SCHEMA_VERSION;
  sequence: number;
  applicationId: string;
  tenantId: string | null;
  data: Record<string, unknown>;
  // 0.9.0 (design D11): optional, additive top-level fields. Present only when the publisher set them; absent (never null)
  // otherwise, so envelopes of existing events stay byte-identical. `schemaVersion` stays 1.
  /** The application's own workstation id (Bizenly), when the event concerns one workstation. */
  workstationId?: string;
  /** The application's own agency id (Bizenly), when known. */
  agencyId?: string;
  /** The resource the event is about and its version after the change (compare to discard stale deliveries). */
  resource?: EventResourceRef;
  /** Copied from the request or call metadata `correlationId` (data only, never used for routing). */
  correlationId?: string;
}

/** `resource` of an envelope (design D11). */
export interface EventResourceRef {
  type: string;
  id: string;
  version: number;
}

export interface PublishInput {
  appId: string;
  tenantId: string | null;
  type: PublicEventType;
  data: Record<string, unknown>;
  occurredAt?: Date;
  /** Published at most once per application and key. */
  dedupeKey?: string;
  sessionId?: string;
  synthetic?: boolean;
  /** Deliver to this webhook endpoint only (test sends). */
  onlyEndpointId?: string;
  // 0.9.0 (design D11): optional envelope fields, copied to the envelope only when set (non-empty).
  workstationId?: string | null;
  agencyId?: string | null;
  resource?: EventResourceRef | null;
  correlationId?: string | null;
}

export interface EventBus {
  /** Writes outbox row + dispatches with the caller's transaction. null = dedupeKey already published. */
  publishInTx(input: PublishInput, tx: Tx): Promise<EventEnvelope | null>;
  /** Own transaction; nudges worker and streams after commit. */
  publish(input: PublishInput): Promise<EventEnvelope | null>;
  /** Wake the worker and the application's streams now (after a commit made elsewhere). */
  nudge(appId: string): void;
}

/** Ownership stamped on call_sessions (CallSessionDoc extends this). */
export interface OwnedSessionFields {
  app_id?: string | null;
  tenant_id?: string | null;
  voice_account_id?: string | null;
  app_metadata?: Record<string, string> | null;
}

export interface CallOwnership {
  appId: string;
  tenantId: string | null;
  voiceAccountId: string | null;
  metadata: Record<string, string> | null;
}

export interface OwnershipQuery {
  sessionId: string;
  direction: 'inbound' | 'outbound' | 'internal';
  did: string | null;
  /** PJSIP username of the calling endpoint, when the A leg is an endpoint. */
  callerUsername: string | null;
  /** PJSIP username of the called endpoint, when the B leg is an endpoint. */
  calleeUsername: string | null;
}

/** Implemented by TenancyService (B); called by CallRuntime (A) before a session is inserted. */
export interface CallOwnershipResolver {
  resolve(q: OwnershipQuery): Promise<CallOwnership | null>;
  /** false → the runtime refuses the internal call (cross-application). */
  internalCallAllowed(callerUsername: string, calleeUsername: string): Promise<boolean>;
  /** false → the runtime refuses a PSTN call placed by a voice account (application, tenant and policy state at call time). */
  outboundCallAllowed(callerUsername: string, destination: string): Promise<boolean>;
}

/** Implemented by ComplianceService (Phase 12); the do-not-call list. Callers fail closed when it throws. */
export interface OptOutChecker {
  isOptedOut(e164: string, purpose: 'automated' | 'any', appId?: string | null): Promise<{ optedOut: boolean }>;
}

/** Implemented by CallEventRouter (A); called by CallRuntime inside the call_events transaction. */
export interface CallEventSink {
  onCallEvent(session: CallSessionDoc, event: CallEventDoc, tx: Tx): Promise<void>;
  afterCommit?(session: CallSessionDoc): void;
}

/** Implemented by UsageService (B). */
export interface UsageRecorder {
  /** Exactly once per session: called in the transaction of the session's final call event. */
  recordCallFinal(own: CallOwnership, s: Pick<CallSessionDoc, '_id' | 'direction' | 'answered_at' | 'ended_at' | 'end_reason' | 'talk_seconds'>, tx: Tx): Promise<void>;
  /** Buffered (flushed every 10 s). */
  recordApiRequest(appId: string, rateLimited: boolean): void;
  recordWebhookAttempt(appId: string, outcome: 'delivered' | 'failed' | 'dead'): void;
  recordStreamEvents(appId: string, count: number): void;
}

/** Implemented by TenancyService (B); used by ApplicationsController.remove (A). */
export interface TenancyAppHooks {
  /** Throws an ApiError-mappable error (409 in_use) while voice accounts or DID allocations exist. */
  assertAppRemovable(appId: string): Promise<void>;
  /** Deletes tenants, policy, idempotency keys, call requests of the app (usage_daily is kept). */
  removeAllForApp(appId: string, tx: Tx): Promise<void>;
}

export interface EventsOptions {
  pollMs?: number; // 1000
  concurrency?: number; // 8
  perEndpointConcurrency?: number; // 2
  leaseMs?: number; // 60_000
  maxAttempts?: number; // 15
  backoffBaseMs?: number; // 10_000
  backoffCapMs?: number; // 3_600_000
  eventMaxAgeMs?: number; // 86_400_000
  random?: () => number;
  /** Tests only. */
  testing?: { allowPrivate: boolean; ca?: string; lookup?: LookupFunction };
  stream?: { heartbeatMs?: number; pongTimeoutMs?: number; tokenRecheckMs?: number; maxPerApp?: number; maxTotal?: number; highWaterBytes?: number; lowWaterBytes?: number; hardLimitBytes?: number; slowCloseMs?: number };
}

/** App-safe call view: /v1 responses and webhook/WebSocket `data`. */
export interface PublicCallView {
  id: string;
  state: CallState | 'originating';
  direction: 'inbound' | 'outbound' | 'internal';
  from: string;
  to: string;
  did: string | null;
  tenantId: string | null;
  voiceAccountId: string | null;
  createdAt: string;
  ringingAt: string | null;
  answeredAt: string | null;
  endedAt: string | null;
  talkSeconds: number | null;
  endReason: EndReason | 'not_answered' | null;
  metadata: Record<string, string>;
  /** Phase 11: `whatsapp` for calls over an official Meta WhatsApp Business Calling connection. */
  channel: 'voice' | 'whatsapp';
  whatsapp: { connectionId: string; phoneNumberId: string; callId: string | null } | null;
}

export function toPublicCallView(s: CallSessionDoc & OwnedSessionFields & { channel?: 'whatsapp' | null; wa?: { connection_id: string; phone_number_id: string; wacid: string | null } | null }): PublicCallView {
  const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
  return {
    id: s._id,
    state: s.state,
    direction: s.direction,
    from: s.from,
    to: s.to,
    did: s.did,
    tenantId: s.tenant_id ?? null,
    voiceAccountId: s.voice_account_id ?? null,
    createdAt: s.created_at.toISOString(),
    ringingAt: iso(s.ringing_at),
    answeredAt: iso(s.answered_at),
    endedAt: iso(s.ended_at),
    talkSeconds: s.talk_seconds,
    endReason: s.end_reason,
    metadata: s.app_metadata ?? {},
    channel: s.channel === 'whatsapp' ? 'whatsapp' : 'voice',
    whatsapp: s.wa ? { connectionId: s.wa.connection_id, phoneNumberId: s.wa.phone_number_id, callId: s.wa.wacid ?? null } : null,
  };
}
