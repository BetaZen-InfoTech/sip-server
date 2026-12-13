/**
 * SIP fraud protection contracts (ADR-62). The call runtime depends only on this file, so the guard can be replaced or switched
 * off (no guard attached = the Phase 12 behaviour) without touching the runtime.
 */
export type FraudPath = 'sip_outbound' | 'api_originate' | 'managed_dial';

export type FraudReason =
  | 'destination_blocked' // owner blocked prefix (premium, satellite ...)
  | 'international_blocked' // outside the home country and not allow-listed
  | 'endpoint_cps' // calls per second of the calling endpoint
  | 'endpoint_concurrency' // concurrent outbound calls of the endpoint
  | 'app_concurrency' // concurrent outbound calls of the application
  | 'trunk_inbound_cps' // inbound new calls per second on a trunk
  | 'spend_cap_endpoint'
  | 'spend_cap_app'
  | 'spend_cap_global'
  | 'spend_unrated' // a cap is set but the destination has no cost rule
  | 'guard_error'; // fail closed: the guard could not decide

export interface OutboundAdmission {
  path: FraudPath;
  sessionId: string;
  /** Calling endpoint (null for managed dials without one). */
  endpointUsername: string | null;
  appId: string | null;
  trunkName: string;
  /** E.164 */
  destination: string;
}

export interface FraudLimits {
  endpointMaxConcurrent: number | null;
  appMaxConcurrent: number | null;
}

export type FraudDecision = { ok: true; limits: FraudLimits } | { ok: false; reason: FraudReason; cause: 21 | 34; message: string };

export interface FraudGuard {
  /** Destination class, endpoint CPS and spend checks. Never throws: errors become { ok: false, reason: 'guard_error' }. */
  admitOutbound(a: OutboundAdmission): Promise<FraudDecision>;
  /** Synchronous, memory only: inbound new-call rate per trunk. */
  admitInbound(trunkName: string): FraudDecision;
  /** Optional, no side effects: destination class only (lets the API refuse before any phone rings). */
  checkDestination?(destination: string): Promise<FraudDecision>;
  /** Removes the spend estimate that admitOutbound booked for a session that was refused afterwards (capacity, CPS). */
  release?(sessionId: string): void;
  /** Called once a refusal is final (writes fraud_events, buffered). */
  recordRefusal(a: OutboundAdmission | { path: 'sip_inbound'; trunkName: string; sessionId: string }, reason: FraudReason): void;
}

/** What the runtime reports about its live calls (in-memory snapshot). */
export interface ActiveSessionSnapshot {
  _id: string;
  app_id?: string | null;
  direction: 'inbound' | 'outbound' | 'internal';
  trunk_name: string | null;
  endpoint_usernames: string[];
  to: string;
  answered_at: Date | null;
}
