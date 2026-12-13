import type { RequestMeta } from '../jobs/job.service';

export type VoiceMode = 'human' | 'ivr' | 'ai_agent' | 'translation';
export const LANG_RE = /^[a-z]{2,3}(-[A-Z]{2})?$/;
export const E164_STRICT = /^\+[1-9][0-9]{6,14}$/;
/** External Media / snoop channels of a call: `bz-<sid>-x<n>`. */
export const AUX_CHANNEL_RE = /^bz-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-x([0-9]{1,2})$/;
/** Playback ids: `bzp-<sid>-<n>`. */
export const PLAYBACK_RE = /^bzp-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-([0-9]{1,4})$/;
/** Media a controller may play (nothing else reaches ARI). */
export const MEDIA_RE = /^(sound:bz-prompts\/[0-9a-f]{2}\/[0-9a-f]{64}|tone:ring|tone:busy|silence:(10|[1-9]))$/;

/** Optional fields Phase 10 adds to call_sessions (CallSessionDoc extends this). */
export interface VoiceSessionFields {
  controller?: 'voice' | null;
  mode?: VoiceMode | null;
  mode_ref?: { kind: 'ivr' | 'voice_agent' | 'translator'; id: string; version: number } | null;
  aux_channels?: string[];
  aux_bridges?: string[];
}

export type Actor = { type: 'owner' | 'application' | 'system'; id: string; appId: string | null };

export type DialTarget =
  | { kind: 'endpoint'; endpointId: string }
  | { kind: 'voice_account'; voiceAccountId: string }
  /** Owner-created flows/agents only; number and callerDid are literal values from the published version. */
  | { kind: 'external'; trunkId: string; number: string; callerDid: string };

export type HandoverTarget = DialTarget | { kind: 'ivr'; flowId: string; node?: string };

export type VoiceEvent =
  | { type: 'dtmf'; channelId: string; digit: string }
  | { type: 'playback_started' | 'playback_finished' | 'playback_failed'; playbackId: string; channelId: string }
  | { type: 'leg_answered'; legId: string }
  | { type: 'leg_failed'; legId: string; cause: number | null; reason: 'busy' | 'no_answer' | 'rejected' | 'congestion' | 'failed' }
  | { type: 'leg_gone'; legId: string; cause: number | null }
  | { type: 'aux_started'; channelId: string }
  | { type: 'aux_gone'; channelId: string }
  | { type: 'timer'; token: string };

export interface ManagedLeg {
  id: string;
  role: 'caller' | 'callee' | 'participant' | 'transfer_target';
  state: 'dialing' | 'ringing' | 'up' | 'held' | 'gone';
  endpoint: string | null;
  trunk: string | null;
  number: string | null;
}

export interface ManagedCallInfo {
  sessionId: string;
  direction: 'inbound' | 'outbound' | 'internal';
  from: string;
  to: string;
  did: string | null; // E.164 when known (orchestrator normalizes), else raw exten
  trunk: string | null;
  appId: string | null;
  tenantId: string | null;
  voiceAccountId: string | null;
  /** The external/calling party: a_channel_id. */
  partyChannelId: string;
  bridgeId: string;
  mode: VoiceMode;
  modeRef: VoiceSessionFields['mode_ref'];
  answeredAt: Date | null;
  legs: ManagedLeg[];
}

export interface ExternalMediaResult {
  channelId: string;
  asteriskAddress: string | null; // UNICASTRTP_LOCAL_ADDRESS
  asteriskPort: number | null; // UNICASTRTP_LOCAL_PORT
}

export type VoiceCallEventType =
  | 'ivr_started' | 'ivr_node' | 'ivr_ended' | 'mode_changed' | 'managed_dial'
  | 'ai_started' | 'ai_ended' | 'ai_handover' | 'ai_disclosure_played'
  | 'translation_started' | 'translation_ended'
  | 'voicemail_started' | 'voicemail_ready' | 'callback_requested'
  | 'aux_started' | 'aux_ended' | 'transcript_ready' | 'summary_ready';

/**
 * Handle on one live call. Obtained only through CallRuntime.withManagedCall or passed to
 * VoiceController callbacks, i.e. always while running on the call's serialized chain.
 * Methods issue ARI requests and update the session; they NEVER wait for ARI events and NEVER enqueue.
 * Errors: CallError('call_state_changed' | 'runtime_unavailable' | 'validation_failed' | 'mode_conflict' | 'outbound_blocked' | 'conflict').
 */
export interface ManagedCall {
  info(): ManagedCallInfo;
  play(channelId: string, media: string): Promise<string>; // media must match MEDIA_RE; returns playback id
  stopPlayback(playbackId: string): Promise<void>; // 404 ignored
  moh(on: boolean): Promise<void>; // main bridge
  ringback(on: boolean): Promise<void>; // `tone:ring` on the party channel (the playback id is tracked internally)
  dial(target: DialTarget, o: { timeoutSec: number; autoJoin: boolean }): Promise<string>;
  cancelLeg(legId: string): Promise<void>;
  hangupLeg(legId: string, cause?: number): Promise<void>;
  hangup(reason: 'normal' | 'busy' | 'rejected'): Promise<void>;
  externalMedia(o: { host: '127.0.0.1'; port: number; format: 'slin16' }): Promise<ExternalMediaResult>;
  auxBridge(tag: string): Promise<string>; // tag ^[a-z0-9]{1,8}$ except 'hold'
  moveChannel(channelId: string, toBridge: string | 'main'): Promise<void>;
  removeAux(channelId: string): Promise<void>; // hang up an aux channel
  destroyAuxBridge(bridgeId: string): Promise<void>;
  setMode(mode: VoiceMode, ref: VoiceSessionFields['mode_ref']): Promise<void>; // persists, logs mode_changed
  logEvent(type: VoiceCallEventType, data?: Record<string, string | number | boolean | null>): Promise<void>;
  setTimer(token: string, ms: number): void; // same token replaces; fires VoiceEvent 'timer' on the chain
  clearTimer(token: string): void;
  /** AI-01 voicemail: records the caller into a recording marked as voicemail (the greeting is the caller's notice). Absent in runtimes without recording. */
  voicemailStart?(o: { maxSec: number; flowId: string; node: string }): Promise<{ recordingId: string }>;
  voicemailStop?(): Promise<void>;
  pauseRecording(reason: 'translation'): Promise<boolean>;
  resumeRecording(reason: 'translation'): Promise<void>;
}

export type RouteDecision = { kind: 'ivr'; flowId: string } | { kind: 'ai_agent'; agentId: string };
export interface InboundRouteQuery {
  sessionId: string;
  trunk: string | null;
  exten: string | null; // raw dialed form (endpoint path) or E.164 (did path)
  endpointUsername: string | null;
  callerNumber: string;
}

export interface ManagedOriginateSpec {
  sessionId?: string;
  target: { kind: 'endpoint'; endpointId: string } | { kind: 'external'; viaEndpointId: string; destination: string };
  controller: { kind: 'ivr'; flowId: string; useDraft?: boolean } | { kind: 'ai_agent'; agentId: string; useDraft?: boolean; language?: string };
  actor: Actor;
  meta?: RequestMeta;
  metadata?: Record<string, string> | null;
}

/** Implemented by VoiceOrchestrator (A); called by CallRuntime. All calls run on the call's chain. */
export interface VoiceController {
  route(q: InboundRouteQuery): Promise<RouteDecision | null>; // null = Phase 7 routing
  start(call: ManagedCall, d: RouteDecision | ManagedOriginateSpec['controller']): Promise<void>;
  onEvent(call: ManagedCall, ev: VoiceEvent): Promise<void>;
  /** Called by finalize after the session is final in the database (no handle: the call is over). */
  onCallEnded(sessionId: string, reason: string): Promise<void>;
  /** Called after reconciliation for live sessions with controller='voice' (media and timers are gone). */
  onRecovered(call: ManagedCall): Promise<void>;
}

// ---------------------------------------------------------------- modes (B implements, A drives)
export interface AiAgentSpec {
  agentId: string;
  version: number | 'draft';
  language?: string;
  origin: 'ivr' | 'did_route' | 'api' | 'owner' | 'outbound';
  agentLeg?: 'leave' | 'stay';
}
export interface TranslationSpec {
  translatorId: string;
  version: number | 'draft';
  agentLegId: string;
  partyLegId: string;
  origin: 'ivr' | 'api' | 'owner';
}
export type ModeStopReason = 'owner' | 'api' | 'handover' | 'mode_switch' | 'call_ended';
export type ModeOutcome =
  | { kind: 'completed' }
  | { kind: 'hangup'; reason: string }
  | { kind: 'handover'; target: HandoverTarget | null; reason: 'tool' | 'budget' | 'max_duration' | 'provider_error' | 'capacity' | 'disabled' | 'media_lost' }
  | { kind: 'failed'; code: string };

export interface ModeHandler<TSpec> {
  readonly mode: 'ai_agent' | 'translation';
  /** Validates, reserves budget, persists the session and starts media (asynchronously); throws AiError on refusal. */
  start(call: ManagedCall, spec: TSpec): Promise<void>;
  /** true when the event belonged to this mode. */
  onEvent(call: ManagedCall, ev: VoiceEvent): Promise<boolean>;
  stop(call: ManagedCall, reason: ModeStopReason): Promise<void>;
  onCallEnded(sessionId: string, reason: string): Promise<void>;
  onRecovered(call: ManagedCall): Promise<void>;
}

/** Provided by A to B. */
export interface VoiceHost {
  withCall<T>(sessionId: string, fn: (call: ManagedCall) => Promise<T>): Promise<T>;
  /** A mode ended by itself; call from the chain (inside withCall or onEvent). */
  modeFinished(call: ManagedCall, outcome: ModeOutcome): Promise<void>;
}

// ---------------------------------------------------------------- prompts (A implements, B uses)
export interface PromptOwner { kind: 'ivr_flow' | 'ai_agent'; id: string }
export interface PromptStore {
  synthesizeText(owner: PromptOwner, key: string, lang: string, text: string, tts: { providerId: string; voice?: string; model?: string }, actor: Actor): Promise<{ sha256: string; durationMs: number }>;
  manifest(owner: PromptOwner, keys: readonly string[], langs: readonly string[]): Promise<{ manifest: Record<string, Record<string, string>>; missing: { key: string; lang: string }[] }>;
  mediaUri(sha256: string): string; // `sound:bz-prompts/ab/<sha>`
  assetExists(sha256: string): Promise<boolean>;
}

/** Orchestrator API used by B's HTTP controllers (admin and /v1). Ownership of the session is checked by the caller. */
export interface VoiceOrchestratorApi {
  startAi(sessionId: string, i: { agentId: string; agentLeg: 'leave' | 'stay'; language?: string }, actor: Actor, meta?: RequestMeta): Promise<void>;
  stopAi(sessionId: string, i: { handoverTo?: HandoverTarget | null }, actor: Actor, meta?: RequestMeta): Promise<void>;
  startTranslation(sessionId: string, i: { translatorId: string; agentLegId: string; partyLegId?: string }, actor: Actor, meta?: RequestMeta): Promise<void>;
  stopTranslation(sessionId: string, actor: Actor, meta?: RequestMeta): Promise<void>;
}
