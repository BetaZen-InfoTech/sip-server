import { z } from 'zod';
import type { CallSessionDoc } from '../telephony/call-model';

/**
 * Phase 9 ring sessions (RTC-02): one row per incoming call that is offered to application devices
 * instead of being dialled to SIP contacts. `_id` is the call session id, so one call can never have
 * two ring sessions. Every state change is one conditional update on `{ _id, state: <expected> }`.
 */

export const RING_STATES = ['ringing', 'claimed', 'connected', 'reconnecting', 'completed', 'missed', 'cancelled', 'fallback', 'failed'] as const;
export type RingState = (typeof RING_STATES)[number];
export const RING_END_CAUSES = ['caller_hangup', 'timeout', 'rejected', 'join_timeout', 'call_ended', 'agent_lost', 'runtime_lost', 'setup_failed'] as const;
export type RingEndCause = (typeof RING_END_CAUSES)[number];

/** States in which the ring session still decides something. */
export const RING_ACTIVE_STATES: readonly RingState[] = ['ringing', 'claimed', 'connected', 'reconnecting'];
export const isRingActive = (s: RingState): boolean => RING_ACTIVE_STATES.includes(s);

/** Q.850 causes that mean a person ended the leg on purpose: those do not open a reconnect window. */
export const DELIBERATE_CAUSES: readonly number[] = [16, 17, 21, 31];
/** At most this many agent re-joins per call. */
export const MAX_REJOINS = 5;

// ---------------------------------------------------------------------------- policy

export interface RingPolicy {
  enabled: boolean;
  ringTimeoutSec: number;
  joinTimeoutSec: number;
  reconnectSec: number;
  fallback: 'none' | 'sip';
  directPush: boolean;
  pushTargets: 'voice_account' | 'tenant';
  maxDevicesPerVoiceAccount: number;
}

export const DEFAULT_RING_POLICY: RingPolicy = {
  enabled: true,
  ringTimeoutSec: 30,
  joinTimeoutSec: 20,
  reconnectSec: 30,
  fallback: 'none',
  directPush: false,
  pushTargets: 'voice_account',
  maxDevicesPerVoiceAccount: 5,
};

/** Stored shape (snake case) inside `app_policies.ring`. */
export interface RingPolicyDoc {
  enabled: boolean;
  ring_timeout_s: number;
  join_timeout_s: number;
  reconnect_s: number;
  fallback: 'none' | 'sip';
  direct_push: boolean;
  push_targets: 'voice_account' | 'tenant';
  max_devices_per_va: number;
}

export const RingPolicyInput = z
  .object({
    enabled: z.boolean(),
    ringTimeoutSec: z.number().int().min(10).max(120),
    joinTimeoutSec: z.number().int().min(5).max(60),
    reconnectSec: z.number().int().min(0).max(120),
    fallback: z.enum(['none', 'sip']),
    directPush: z.boolean(),
    pushTargets: z.enum(['voice_account', 'tenant']),
    maxDevicesPerVoiceAccount: z.number().int().min(1).max(20),
  })
  .partial()
  .strict();
export type RingPolicyInput = z.infer<typeof RingPolicyInput>;

export function ringPolicyFromDoc(d: RingPolicyDoc | null | undefined): RingPolicy {
  if (!d) return { ...DEFAULT_RING_POLICY };
  return {
    enabled: d.enabled ?? DEFAULT_RING_POLICY.enabled,
    ringTimeoutSec: d.ring_timeout_s ?? DEFAULT_RING_POLICY.ringTimeoutSec,
    joinTimeoutSec: d.join_timeout_s ?? DEFAULT_RING_POLICY.joinTimeoutSec,
    reconnectSec: d.reconnect_s ?? DEFAULT_RING_POLICY.reconnectSec,
    fallback: d.fallback ?? DEFAULT_RING_POLICY.fallback,
    directPush: d.direct_push ?? DEFAULT_RING_POLICY.directPush,
    pushTargets: d.push_targets ?? DEFAULT_RING_POLICY.pushTargets,
    maxDevicesPerVoiceAccount: d.max_devices_per_va ?? DEFAULT_RING_POLICY.maxDevicesPerVoiceAccount,
  };
}

export function ringPolicyToDoc(p: RingPolicy): RingPolicyDoc {
  return {
    enabled: p.enabled,
    ring_timeout_s: p.ringTimeoutSec,
    join_timeout_s: p.joinTimeoutSec,
    reconnect_s: p.reconnectSec,
    fallback: p.fallback,
    direct_push: p.directPush,
    push_targets: p.pushTargets,
    max_devices_per_va: p.maxDevicesPerVoiceAccount,
  };
}

/** What a ring session was started with (copied from the policy at that moment). */
export interface RingPolicySnapshot {
  ringTimeoutSec: number;
  joinTimeoutSec: number;
  reconnectSec: number;
  fallback: 'none' | 'sip';
  directPush: boolean;
  pushTargets: 'voice_account' | 'tenant';
}

// ---------------------------------------------------------------------------- documents

export interface RingSessionDoc {
  _id: string; // = call session id
  app_id: string;
  tenant_id: string | null;
  target_voice_account_id: string;
  from: string;
  did: string | null;
  state: RingState;
  end_cause: RingEndCause | null;
  policy: { ring_timeout_s: number; join_timeout_s: number; reconnect_s: number; fallback: 'none' | 'sip'; direct_push: boolean; push_targets: 'voice_account' | 'tenant' };
  offered_at: Date;
  expires_at: Date;
  claim: { voice_account_id: string; device_id: string | null; claimed_at: Date; attempt: number } | null;
  join: { token_hash: string; expires_at: Date; used: boolean; used_at: Date | null } | null;
  connected_at: Date | null;
  reconnect_deadline: Date | null;
  reconnects: number;
  push: { sent: number; failed: number; cancel_sent: number };
  ended_at: Date | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

// ---------------------------------------------------------------------------- views

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** Owner panel view. Never contains the token hash. */
export function ringSessionView(r: RingSessionDoc) {
  return {
    id: r._id,
    callId: r._id,
    applicationId: r.app_id,
    tenantId: r.tenant_id,
    targetVoiceAccountId: r.target_voice_account_id,
    from: r.from,
    did: r.did,
    state: r.state,
    endCause: r.end_cause,
    offeredAt: iso(r.offered_at)!,
    expiresAt: iso(r.expires_at)!,
    claim: r.claim ? { voiceAccountId: r.claim.voice_account_id, deviceId: r.claim.device_id, claimedAt: iso(r.claim.claimed_at)!, attempt: r.claim.attempt } : null,
    joinExpiresAt: iso(r.join?.expires_at),
    connectedAt: iso(r.connected_at),
    reconnectDeadline: iso(r.reconnect_deadline),
    reconnects: r.reconnects,
    push: { sent: r.push.sent, failed: r.push.failed, cancelSent: r.push.cancel_sent },
    endedAt: iso(r.ended_at),
    policy: {
      ringTimeoutSec: r.policy.ring_timeout_s,
      joinTimeoutSec: r.policy.join_timeout_s,
      reconnectSec: r.policy.reconnect_s,
      fallback: r.policy.fallback,
      directPush: r.policy.direct_push,
    },
  };
}
export type RingSessionView = ReturnType<typeof ringSessionView>;

/** Application view (GET /v1/calls/:id/ring). */
export function publicRingView(r: RingSessionDoc) {
  return {
    callId: r._id,
    state: r.state,
    endCause: r.end_cause,
    offeredAt: iso(r.offered_at)!,
    expiresAt: iso(r.expires_at)!,
    targetVoiceAccountId: r.target_voice_account_id,
    claim: r.claim ? { voiceAccountId: r.claim.voice_account_id, deviceId: r.claim.device_id, claimedAt: iso(r.claim.claimed_at)! } : null,
    joinExpiresAt: iso(r.join?.expires_at),
    connectedAt: iso(r.connected_at),
    reconnectDeadline: iso(r.reconnect_deadline),
  };
}

// ---------------------------------------------------------------------------- inputs (shared with the /v1 contract)

export const AnswerCallInput = z.object({ voiceAccountId: z.string().uuid(), deviceId: z.string().uuid().optional() }).strict();
export type AnswerCallInput = z.infer<typeof AnswerCallInput>;
export const RejectCallInput = z.object({ reason: z.enum(['busy', 'declined']).default('declined') }).strict();
export type RejectCallInput = z.infer<typeof RejectCallInput>;

// ---------------------------------------------------------------------------- the runtime's view of the ring service

export type RingOutcome = 'fallback' | 'missed' | 'noop';

/** Implemented by RingService; used by CallRuntime. Every method but `planIncoming` and `open` must be safe to call twice. */
export interface RingCoordinator {
  /** The policy to ring with, or null when this call is dialled to SIP contacts as before. Never throws. */
  planIncoming(doc: CallSessionDoc, calleeUsername: string): Promise<RingPolicySnapshot | null>;
  /** Inserts the ring row (idempotent per call id) before the ringing event is published. */
  /** `targetUsername`: ring this voice account's endpoint instead of the call's first callee (an IVR or AI handover, AI-07). */
  /** `replaceConnected`: a handover may take over a row still 'connected' to an agent who has left the call. */
  open(doc: CallSessionDoc, policy: RingPolicySnapshot, targetUsername?: string, o?: { replaceConnected?: boolean }): Promise<{ expiresAt: Date; targetVoiceAccountId: string }>;
  expire(sid: string): Promise<RingOutcome>;
  joinExpired(sid: string): Promise<RingOutcome>;
  /** Validates a join attempt without using the token. */
  consumeJoin(username: string, tokenHash: string): Promise<{ sessionId: string; mode: 'first' | 'rejoin'; voiceAccountId: string; deviceId: string | null } | null>;
  /** Uses the token (atomic). False = lost the race or the token is not valid any more. */
  connected(sid: string, legId: string, tokenHash: string): Promise<boolean>;
  /** A first join whose device dropped its INVITE before the call was touched: the token is usable again. Returns the join deadline. */
  joinRetry(sid: string, tokenHash: string): Promise<Date | null>;
  legLost(sid: string, cause: number | null): Promise<{ reconnectUntil: Date } | null>;
  reconnectExpired(sid: string): Promise<boolean>;
  callEnded(doc: CallSessionDoc): Promise<void>;
  live(): Promise<Array<{ sessionId: string; state: 'ringing' | 'claimed' | 'reconnecting'; deadline: Date }>>;
  /** Ends ring sessions whose call is already over (crash between two writes). */
  sweep(): Promise<void>;
}
