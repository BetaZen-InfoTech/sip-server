import { z } from 'zod';
import type { OwnedSessionFields } from '../apps/contracts';
import type { VoiceMode, VoiceSessionFields } from '../voice/contracts';
import type { WaCallInfo } from './meta-hooks';

/**
 * Call model (Phase 7): the session state machine, stored documents, validation schemas and the
 * views the admin panel receives. Pure data and functions only; nothing here talks to Asterisk or
 * the database, so the transition table can be tested exhaustively.
 */

export const ARI_APP = 'bz-calls';
export const MAX_LEGS_PER_BRIDGE = 10;
export const MAX_LEGS_PER_SESSION = 16;
export const RECORDING_PROMPT_SOUND = 'custom/bz-recording-notice';

// ---------------------------------------------------------------------------- API types

export type CallState = 'created' | 'routing' | 'ringing' | 'answered' | 'active' | 'held' | 'transferring' | 'conference' | 'completed' | 'failed' | 'canceled';
export type EndReason = 'normal' | 'busy' | 'no_answer' | 'congestion' | 'rejected' | 'canceled' | 'failed' | 'runtime_lost' | 'asterisk_restart' | 'kill_switch' | 'cps_limit' | 'capacity' | 'opt_out' | 'fraud_blocked' | 'spend_cap' | 'app_disabled' | 'park_timeout';
export interface CallLegView {
  id: string;
  role: 'caller' | 'callee' | 'participant' | 'transfer_target';
  kind: 'endpoint' | 'trunk';
  endpoint: string | null;
  trunk: string | null;
  number: string | null;
  state: 'dialing' | 'ringing' | 'up' | 'held' | 'gone';
  muted: boolean;
  held: boolean;
  joinedAt: string | null;
  leftAt: string | null;
  hangupCause: number | null;
  hangupText: string | null;
}
export interface CallSessionView {
  id: string;
  state: CallState;
  controlled: boolean;
  direction: 'inbound' | 'outbound' | 'internal';
  from: string;
  to: string;
  did: string | null;
  trunk: string | null;
  callerIdPresented: string | null;
  sipCallId: string | null;
  bridgeId: string | null;
  legs: CallLegView[];
  recording: { id: string; state: 'recording' | 'paused' } | null;
  mergedInto: string | null;
  createdAt: string;
  ringingAt: string | null;
  answeredAt: string | null;
  endedAt: string | null;
  talkSeconds: number | null;
  endReason: EndReason | null;
  hangupCause: number | null;
  hangupText: string | null;
  /** Owning application and tenant (null for the owner's own calls). */
  applicationId: string | null;
  tenantId: string | null;
  /** Phase 10: who runs the call right now (a person, the IVR, an AI agent or the translator). */
  mode: VoiceMode;
  /** CALL-03: an attended transfer in progress (the other party is on hold while the agent talks to the target), else null. */
  consultation: ConsultationView | null;
  /** CALL-03: set while the call is parked (the party waits on hold music for someone to retrieve it), else null. */
  park: ParkView | null;
}
export interface ConsultationView {
  agentLegId: string;
  heldLegId: string;
  targetLegId: string;
  targetEndpoint: string | null;
  targetAnswered: boolean;
  startedAt: string;
}
export interface ParkView {
  heldLegId: string;
  parkerEndpoint: string;
  parkedAt: string;
  expiresAt: string;
  /** A leg that is ringing to take the call: a person retrieving it, or the parker being rung back after the timeout. */
  retrieving: { legId: string; kind: 'retrieve' | 'ringback' } | null;
}
export interface ParkedCallsResponse {
  parked: CallSessionView[];
}
export interface CallEventView {
  seq: number;
  at: string;
  type: string;
  legId: string | null;
  data: Record<string, string | number | boolean | null>;
}
export interface RuntimeStatusView {
  configured: boolean;
  connected: boolean;
  connectedSince: string | null;
  lastError: string | null;
  mode: 'controlled' | 'direct';
  /** Mode of the dialplan installed in Asterisk. The kill switch and limits only bind calls in controlled mode. */
  appliedMode: 'controlled' | 'direct';
  killSwitchEnforced: boolean;
  outboundBlocked: boolean;
  cpsPerTrunk: number;
  maxActiveCalls: number;
  activeCalls: number;
  trunks: { name: string; active: number; maxChannels: number }[];
}
export interface UncontrolledChannelView {
  id: string;
  name: string;
  state: string;
  caller: string;
  connected: string;
  context: string | null;
  exten: string | null;
  createdAt: string | null;
}
export interface ActiveCallsResponse {
  runtime: RuntimeStatusView;
  sessions: CallSessionView[];
  uncontrolled: UncontrolledChannelView[];
}
export interface CallHistoryResponse {
  sessions: CallSessionView[];
  nextCursor: string | null;
}
export interface RecordingView {
  id: string;
  sessionId: string;
  state: 'recording' | 'paused' | 'completed' | 'failed' | 'deleted';
  format: 'wav';
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number | null;
  sizeBytes: number | null;
  sha256: string | null;
  consent: { required: boolean; announced: boolean };
  retentionUntil: string | null;
  startedBy: 'policy' | 'owner';
  error: string | null;
  deletedAt: string | null;
  /** AI-06: set on the separate original and translated audio tracks of a translated call. */
  track?: { role: 'original' | 'translated'; party: 'party' | 'agent'; lang: string | null };
  /** Encryption of the stored file (ADR-123); null while recording, after deletion, and when nothing was stored. */
  encryption: { state: 'plain' | RecordingEncState; plainCopy: boolean; error: string | null } | null;
}
/** `pending`: waiting to be encrypted, the plain file is the recording. `missing`: neither an encrypted nor a plain file could be read. */
export type RecordingEncState = 'pending' | 'encrypted' | 'missing';
/** GET /recordings/encryption (ADR-123). Counts are finished recordings that are not deleted. */
export interface RecordingEncryptionView {
  available: boolean;
  problem: string | null;
  /** Plain recordings from before encryption: only the conversion touches them. */
  plain: number;
  pending: number;
  encrypted: number;
  missing: number;
  /** Encrypted, but the plain file has not been removed yet. */
  plainCopies: number;
  /** A backup with recordings is running: plain files are kept until it ends. */
  heldByBackup: boolean;
  errors: { id: string; startedAt: string; error: string }[];
  errorCount: number;
  conversion: { state: 'running' | 'paused' | 'done'; total: number; startedAt: string; finishedAt: string | null; problem: string | null } | null;
  /** Master-key versions the stored files are wrapped with. */
  keyVersions: number[];
  currentKeyVersion: number;
  /** Encrypted files without a recording row (for example restored without their database). Never deleted automatically. */
  orphanFiles: number;
}
export interface CdrView {
  id: string;
  uniqueId: string;
  linkedId: string;
  sessionId: string | null;
  start: string;
  answer: string | null;
  end: string;
  durationSeconds: number;
  billSeconds: number;
  disposition: string;
  src: string;
  dst: string;
  context: string;
  callerId: string;
  channel: string;
  dstChannel: string;
  lastApp: string;
}
export interface CallDetailResponse {
  session: CallSessionView;
  events: CallEventView[];
  recordings: RecordingView[];
  cdr: CdrView[];
}
export interface RecordingPolicyView {
  mode: 'off' | 'on_demand' | 'always';
  announce: boolean;
  retentionDays: number;
  minFreeGb: number;
  promptAvailable: boolean;
  disk: { freeBytes: number; totalBytes: number } | null;
}
export interface PlaybackGrant {
  url: string;
  expiresAt: string;
}
export interface CdrStatusView {
  configured: boolean;
  file: string;
  lastIngestAt: string | null;
  lastError: string | null;
  pendingBytes: number | null;
  total: number;
  rejectedLines: number;
}

// ---------------------------------------------------------------------------- state machine

export type CallEventName =
  | 'routed' // validated, bridge being prepared
  | 'ringing' // B leg is ringing
  | 'answered' // B leg answered; A is being answered
  | 'bridged' // both legs are in the mixing bridge
  | 'hold'
  | 'unhold'
  | 'transfer_start'
  | 'transfer_done'
  | 'transfer_failed'
  | 'conference'
  | 'conference_end'
  | 'end' // the call ended after it was answered
  | 'fail' // the call ended without being answered, not by the caller
  | 'cancel'; // the caller gave up before the call was answered

export const FINAL_STATES: readonly CallState[] = ['completed', 'failed', 'canceled'];
export const isFinal = (s: CallState): boolean => FINAL_STATES.includes(s);

const LIVE: readonly CallState[] = ['answered', 'active', 'held', 'transferring', 'conference'];

const TABLE: Record<CallState, Partial<Record<CallEventName, CallState>>> = {
  created: { routed: 'routing', fail: 'failed', cancel: 'canceled' },
  routing: { ringing: 'ringing', answered: 'answered', fail: 'failed', cancel: 'canceled' },
  ringing: { answered: 'answered', fail: 'failed', cancel: 'canceled' },
  answered: { bridged: 'active', end: 'completed', fail: 'failed' },
  active: { hold: 'held', transfer_start: 'transferring', conference: 'conference', end: 'completed', fail: 'failed' },
  held: { unhold: 'active', hold: 'held', transfer_start: 'transferring', conference: 'conference', end: 'completed', fail: 'failed' },
  transferring: { transfer_done: 'active', transfer_failed: 'active', end: 'completed', fail: 'failed' },
  conference: { conference_end: 'active', hold: 'held', conference: 'conference', transfer_start: 'transferring', end: 'completed', fail: 'failed' },
  completed: {},
  failed: {},
  canceled: {},
};

/** The next state, or null when the event is not allowed in this state. */
export function transition(state: CallState, event: CallEventName): CallState | null {
  return TABLE[state][event] ?? null;
}

/** True once the call has been answered and not yet ended (controls such as hold apply). */
export const isLive = (s: CallState): boolean => LIVE.includes(s);

// ---------------------------------------------------------------------------- stored documents

export interface CallLegDoc {
  channel_id: string;
  role: CallLegView['role'];
  kind: 'endpoint' | 'trunk';
  endpoint: string | null;
  trunk: string | null;
  number: string | null;
  state: CallLegView['state'];
  muted: boolean;
  held: boolean;
  joined_at: Date | null;
  left_at: Date | null;
  cause: number | null;
  cause_txt: string | null;
}

export interface CallSessionDoc extends OwnedSessionFields, VoiceSessionFields {
  _id: string;
  state: CallState;
  controlled: boolean;
  direction: 'inbound' | 'outbound' | 'internal';
  a_channel_id: string;
  from: string;
  to: string;
  did: string | null;
  trunk_name: string | null;
  endpoint_usernames: string[];
  caller_id_presented: string | null;
  sip_call_id: string | null;
  bridge_id: string | null;
  hold_bridge_id: string | null;
  merged_into: string | null;
  legs: CallLegDoc[];
  created_at: Date;
  ringing_at: Date | null;
  answered_at: Date | null;
  ended_at: Date | null;
  talk_seconds: number | null;
  end_reason: EndReason | null;
  hangup_cause: number | null;
  hangup_text: string | null;
  version: number;
  node_id: string;
  /** CALL-03: attended transfer in progress. Absent or null when there is none. */
  consult?: ConsultDoc | null;
  /** CALL-03: the call is parked. Absent or null when it is not. */
  park?: ParkDoc | null;
  /** Phase 11: calls over an official WhatsApp (Meta) connection. Absent for ordinary calls. */
  channel?: 'whatsapp' | null;
  wa?: WaCallInfo | null;
}

export interface ConsultDoc {
  /** The transferring agent: stays on the call until the transfer is completed, then leaves. */
  agent_leg: string;
  /** The other party, on hold music while the agent talks to the target. */
  held_leg: string;
  target_leg: string;
  target_endpoint: string | null;
  answered: boolean;
  started_at: Date;
}

export interface ParkDoc {
  /** The leg that parked the call (gone from the call once parked). Its role goes to whoever retrieves it. */
  parker_leg: string;
  parker_role: 'caller' | 'callee';
  /** PJSIP username of the parking phone: it is rung back when the park times out. */
  parker_endpoint: string;
  held_leg: string;
  parked_at: Date;
  expires_at: Date;
  /** A leg that is ringing to take the call (a retrieval, or the ring-back of the parker). */
  pending_leg: string | null;
  pending_kind: 'retrieve' | 'ringback' | null;
  ringback_tried: boolean;
}

export interface CallEventDoc {
  _id: string;
  session_id: string;
  seq: number;
  type: string;
  leg_id: string | null;
  at: Date;
  data: Record<string, string | number | boolean | null>;
}

export interface RecordingDoc {
  _id: string;
  session_id: string;
  name: string;
  format: 'wav';
  state: RecordingView['state'];
  started_by: 'policy' | 'owner';
  actor_id: string | null;
  consent: { required: boolean; announced: boolean };
  started_at: Date;
  ended_at: Date | null;
  duration_s: number | null;
  size_bytes: number | null;
  sha256: string | null;
  retention_until: Date | null;
  error: string | null;
  deleted_at: Date | null;
  delete_reason: string | null;
  /** AI-01: a voicemail left in an IVR voicemail node (absent on every other recording). */
  kind?: 'voicemail' | 'track';
  voicemail?: { flow_id: string; node: string };
  /** AI-06: one audio track of a translated call (a channel recorded on its own, never the mixed bridge). */
  track?: RecordingTrack;
  /** ADR-123: encryption of the stored file. Absent on recordings made before 0.8.1 that were not converted: they are plain. */
  enc?: RecordingEncDoc | null;
}

/** The wrapped data key is in the file itself, so this is bookkeeping: losing it never makes a recording unreadable. */
export interface RecordingEncDoc {
  state: RecordingEncState;
  key_version: number | null;
  file_bytes: number | null;
  /** False while a plain copy may still be in Asterisk's spool. */
  plain_removed: boolean;
  encrypted_at: Date | null;
  attempts: number;
  next_attempt_at: Date | null;
  error: string | null;
}

export interface RecordingTrack {
  /** `original`: what the person said. `translated`: what the translator produced for the other side. */
  role: 'original' | 'translated';
  /** Which side the audio belongs to (`translated`: the side that hears it). */
  party: 'party' | 'agent';
  lang: string | null;
  channel_id: string;
}

export interface CdrDoc {
  _id: string;
  uniqueid: string;
  linkedid: string;
  sequence: number;
  start: Date;
  answer: Date | null;
  end: Date;
  duration: number;
  billsec: number;
  disposition: string;
  src: string;
  dst: string;
  dcontext: string;
  clid: string;
  channel: string;
  dstchannel: string;
  lastapp: string;
  lastdata: string;
  accountcode: string;
  userfield: string;
  session_id: string | null;
  ingested_at: Date;
}

// ---------------------------------------------------------------------------- settings

export const SETTING_RUNTIME_MODE = 'calls.runtime_mode';
/** The runtime mode of the dialplan that is actually installed in Asterisk (written when an apply succeeds). */
export const SETTING_APPLIED_RUNTIME_MODE = 'calls.applied_runtime_mode';
/** Asterisk's startup time as last seen by a successful reconciliation: tells a restart from an API restart. */
export const SETTING_ARI_STARTUP = 'calls.ari_startup_time';
export const SETTING_OUTBOUND_BLOCKED = 'calls.outbound_blocked';
export const SETTING_LIMITS = 'calls.limits';
export const SETTING_RECORDING_POLICY = 'recording.policy';
export const SETTING_RECORDING_CONVERSION = 'recording.encryption';
export const SETTING_CDR_CURSOR = 'cdr.cursor';

export const DEFAULT_LIMITS = { cpsPerTrunk: 5, maxActiveCalls: 100 } as const;
export const DEFAULT_POLICY = { mode: 'off', announce: true, retentionDays: 90, minFreeGb: 5 } as const;

export const CallSettingsInput = z
  .object({
    runtimeMode: z.enum(['controlled', 'direct']).optional(),
    cpsPerTrunk: z.number().int().min(1).max(100).optional(),
    maxActiveCalls: z.number().int().min(1).max(10_000).optional(),
  })
  .strict();
export type CallSettingsInput = z.infer<typeof CallSettingsInput>;

export const RecordingPolicyInput = z
  .object({
    mode: z.enum(['off', 'on_demand', 'always']),
    announce: z.boolean(),
    retentionDays: z.number().int().min(1).max(3650),
    minFreeGb: z.number().min(1).max(1000),
  })
  .strict();
export type RecordingPolicyInput = z.infer<typeof RecordingPolicyInput>;

// ---------------------------------------------------------------------------- request schemas

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
export const INTERNAL_EXT_RE = /^[1-9][0-9]{2,5}$/;
/** External destination: E.164 with + or national digits. Prefix and trunk checks happen in the dialplan and again in the runtime. */
const EXTERNAL_DEST_RE = /^(\+[1-9][0-9]{6,14}|[0-9]{7,16})$/;

export const OriginateInput = z
  .object({
    endpointId: uuid,
    destination: z
      .string()
      .trim()
      .refine((v) => INTERNAL_EXT_RE.test(v) || EXTERNAL_DEST_RE.test(v), 'an internal number (3-6 digits) or a phone number (digits, optional leading +)'),
  })
  .strict();
export const isInternalDestination = (d: string): boolean => INTERNAL_EXT_RE.test(d);

export const HangupInput = z
  .object({ legId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).optional(), reason: z.enum(['normal', 'busy', 'rejected']).default('normal') })
  .strict();
export const DtmfInput = z.object({ digits: z.string().regex(/^[0-9*#A-D]{1,32}$/, 'digits 0-9 * # A-D, at most 32') }).strict();
export const TransferInput = z.object({ legId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/), targetEndpointId: uuid }).strict();
/** Attended transfer: `legId` is the transferring agent's leg (it leaves the call when the transfer completes). */
export const AttendedTransferInput = z.object({ legId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/), targetEndpointId: uuid }).strict();
export const PARK_MIN_SECONDS = 30;
export const PARK_MAX_SECONDS = 3600;
export const PARK_DEFAULT_SECONDS = 180;
/** Park: `legId` is the parking agent's leg (it leaves the call); the other party waits on hold music. */
export const ParkInput = z.object({ legId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/), timeoutSeconds: z.number().int().min(1).max(PARK_MAX_SECONDS).optional() }).strict();
export const RetrieveInput = z.object({ targetEndpointId: uuid }).strict();
export const MergeInput = z.object({ otherSessionId: uuid }).strict();
export const ParticipantInput = z.object({ endpointId: uuid }).strict();

export const LEG_ID_RE = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,64}$/;

const limit = z.coerce.number().int().min(1).max(200).default(50);
export const HistoryQuery = z
  .object({
    cursor: z.string().max(200).optional(),
    limit,
    state: z.enum(['completed', 'failed', 'canceled']).optional(),
    direction: z.enum(['inbound', 'outbound', 'internal']).optional(),
    q: z.string().trim().max(64).optional(),
  })
  .strict();
export const RecordingConversionInput = z.object({ action: z.enum(['start', 'pause']) }).strict();
export const RecordingsQuery = z.object({ cursor: z.string().max(200).optional(), limit, sessionId: uuid.optional() }).strict();
export const CdrQuery = z
  .object({
    cursor: z.string().max(200).optional(),
    limit,
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    disposition: z.enum(['ANSWERED', 'NO ANSWER', 'BUSY', 'FAILED', 'CONGESTION']).optional(),
    q: z.string().trim().max(64).optional(),
  })
  .strict();

// ---------------------------------------------------------------------------- helpers and mappers

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export function legView(l: CallLegDoc): CallLegView {
  return {
    id: l.channel_id,
    role: l.role,
    kind: l.kind,
    endpoint: l.endpoint,
    trunk: l.trunk,
    number: l.number,
    state: l.state,
    muted: l.muted,
    held: l.held,
    joinedAt: iso(l.joined_at),
    leftAt: iso(l.left_at),
    hangupCause: l.cause,
    hangupText: l.cause_txt,
  };
}

export function sessionView(s: CallSessionDoc, recording: { id: string; state: 'recording' | 'paused' } | null = null): CallSessionView {
  return {
    id: s._id,
    state: s.state,
    controlled: s.controlled,
    direction: s.direction,
    from: s.from,
    to: s.to,
    did: s.did,
    trunk: s.trunk_name,
    callerIdPresented: s.caller_id_presented,
    sipCallId: s.sip_call_id,
    bridgeId: s.bridge_id,
    legs: s.legs.map(legView),
    recording,
    mergedInto: s.merged_into,
    createdAt: s.created_at.toISOString(),
    ringingAt: iso(s.ringing_at),
    answeredAt: iso(s.answered_at),
    endedAt: iso(s.ended_at),
    talkSeconds: s.talk_seconds,
    endReason: s.end_reason,
    hangupCause: s.hangup_cause,
    hangupText: s.hangup_text,
    applicationId: s.app_id ?? null,
    tenantId: s.tenant_id ?? null,
    mode: s.mode ?? 'human',
    consultation: s.consult
      ? { agentLegId: s.consult.agent_leg, heldLegId: s.consult.held_leg, targetLegId: s.consult.target_leg, targetEndpoint: s.consult.target_endpoint, targetAnswered: s.consult.answered, startedAt: s.consult.started_at.toISOString() }
      : null,
    park: s.park
      ? {
          heldLegId: s.park.held_leg,
          parkerEndpoint: s.park.parker_endpoint,
          parkedAt: s.park.parked_at.toISOString(),
          expiresAt: s.park.expires_at.toISOString(),
          retrieving: s.park.pending_leg && s.park.pending_kind ? { legId: s.park.pending_leg, kind: s.park.pending_kind } : null,
        }
      : null,
  };
}

export function eventView(e: CallEventDoc): CallEventView {
  return { seq: e.seq, at: e.at.toISOString(), type: e.type, legId: e.leg_id, data: e.data };
}

function encryptionView(r: RecordingDoc): RecordingView['encryption'] {
  if (r.state !== 'completed' && r.state !== 'failed') return null;
  // A failed recording usually stored nothing: "missing" would read like a loss.
  if (r.state === 'failed' && (!r.enc || r.enc.state === 'missing')) return null;
  return r.enc ? { state: r.enc.state, plainCopy: !r.enc.plain_removed, error: r.enc.error } : { state: 'plain', plainCopy: true, error: null };
}

export function recordingView(r: RecordingDoc): RecordingView {
  return {
    id: r._id,
    sessionId: r.session_id,
    state: r.state,
    format: 'wav',
    startedAt: r.started_at.toISOString(),
    endedAt: iso(r.ended_at),
    durationSeconds: r.duration_s,
    sizeBytes: r.size_bytes,
    sha256: r.sha256,
    consent: r.consent,
    retentionUntil: iso(r.retention_until),
    startedBy: r.started_by,
    error: r.error,
    deletedAt: iso(r.deleted_at),
    ...(r.track ? { track: { role: r.track.role, party: r.track.party, lang: r.track.lang } } : {}),
    encryption: encryptionView(r),
  };
}

export function cdrView(c: CdrDoc): CdrView {
  return {
    id: c._id,
    uniqueId: c.uniqueid,
    linkedId: c.linkedid,
    sessionId: c.session_id,
    start: c.start.toISOString(),
    answer: iso(c.answer),
    end: c.end.toISOString(),
    durationSeconds: c.duration,
    billSeconds: c.billsec,
    disposition: c.disposition,
    src: c.src,
    dst: c.dst,
    context: c.dcontext,
    callerId: c.clid,
    channel: c.channel,
    dstChannel: c.dstchannel,
    lastApp: c.lastapp,
  };
}

/** Event data: scalars only, strings capped at 200 characters. */
export function cleanEventData(data: Record<string, unknown> | undefined): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(data ?? {})) {
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v as never;
    else if (typeof v === 'string') out[k] = v.slice(0, 200);
    else if (v !== undefined) out[k] = String(v).slice(0, 200);
  }
  return out;
}

/** Q.850 cause to the end reason shown to the owner. */
export function reasonFromCause(cause: number | null): EndReason {
  switch (cause) {
    case 17:
      return 'busy';
    case 18:
    case 19:
    case 102:
      return 'no_answer';
    case 21:
    case 403:
      return 'rejected';
    case 34:
    case 38:
    case 41:
    case 42:
      return 'congestion';
    case 16:
    case 0:
    case null:
      return 'normal';
    default:
      return 'failed';
  }
}

export const RECORDING_NAME_RE = /^bz-[0-9a-f-]{36}-[0-9]{1,2}$/;
export const LEG_NAME_RE = /^bz-([0-9a-f-]{36})-(?:b\d+|hold)$/;

// ---------------------------------------------------------------------------- errors

export type CallErrorCode =
  | 'runtime_unavailable' // 503: ARI is not connected
  | 'call_state_changed' // 409: Asterisk no longer has it, or the state does not allow the action
  | 'endpoint_offline' // 409
  | 'validation_failed' // 422
  | 'insufficient_storage' // 507
  | 'consent_prompt_missing' // 409
  | 'not_found' // 404
  | 'conflict' // 409
  | 'outbound_blocked' // 409
  | 'recording_disabled' // 409
  | 'recording_unreadable' // 409: the stored file is damaged, or encrypted with a master key this server does not have
  | 'mode_conflict' // 409 (Phase 10: the call is run by an IVR, an AI agent or the translator)
  | 'media_unavailable' // 503 (Phase 10)
  | 'fraud_blocked' // 403 (Phase 13: destination class, CPS or concurrency refused by fraud protection)
  | 'spend_cap_reached'; // 403 (Phase 13)

export class CallError extends Error {
  override readonly name = 'CallError';
  constructor(
    readonly code: CallErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** Status line for each error code (the controller maps these to HTTP). */
export const CALL_ERROR_STATUS: Record<CallErrorCode, number> = {
  runtime_unavailable: 503,
  call_state_changed: 409,
  endpoint_offline: 409,
  validation_failed: 422,
  insufficient_storage: 507,
  consent_prompt_missing: 409,
  not_found: 404,
  conflict: 409,
  outbound_blocked: 409,
  recording_disabled: 409,
  recording_unreadable: 409,
  mode_conflict: 409,
  media_unavailable: 503,
  fraud_blocked: 403,
  spend_cap_reached: 403,
};
