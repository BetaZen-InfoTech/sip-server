/**
 * Phase 10 (IVR, AI calling, translation) API types. The server produces exactly these shapes.
 * Re-exported from api.ts. Types only, plus `uploadAudio` (raw WAV upload with the CSRF header).
 */
import { ApiFailure } from './api';

export type VoiceMode = 'human' | 'ivr' | 'ai_agent' | 'translation';

export type DialTarget =
  | { kind: 'endpoint'; endpointId: string }
  | { kind: 'voice_account'; voiceAccountId: string }
  | { kind: 'external'; trunkId: string; number: string; callerDid: string };
export type HandoverTarget = DialTarget | { kind: 'ivr'; flowId: string; node?: string };

// ------------------------------------------------------------------ IVR graph (design 5.1)
export type Digit = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '*' | '#';
export const DIGITS: Digit[] = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'];

export type IvrCondition =
  | { source: 'caller' | 'did'; op: 'equals' | 'prefix' | 'in'; value: string | string[] }
  | { source: 'language'; op: 'equals' | 'in'; value: string | string[] }
  | { source: 'variable'; variable: string; op: 'equals' | 'prefix' | 'in' | 'exists'; value?: string | string[] };

export type IvrNode =
  | { type: 'play'; prompt: string; interruptible?: boolean; next: string; label?: string }
  | {
      type: 'menu';
      prompt: string;
      options: Partial<Record<Digit, string>>;
      timeoutSec?: number;
      retries?: number;
      invalidPrompt?: string;
      timeoutPrompt?: string;
      onFailure: string;
      label?: string;
    }
  | {
      type: 'collect';
      prompt: string;
      variable: string;
      minDigits: number;
      maxDigits: number;
      terminator?: '#' | '*' | null;
      firstDigitTimeoutSec?: number;
      interDigitTimeoutSec?: number;
      retries?: number;
      allowedPrefixes?: string[];
      invalidPrompt?: string;
      sensitive?: boolean;
      next: string;
      onFailure: string;
      label?: string;
    }
  | { type: 'language'; prompt: string; options: Partial<Record<Digit, string>>; timeoutSec?: number; retries?: number; default: string; next: string; label?: string }
  | { type: 'set_language'; language: string; next: string; label?: string }
  | { type: 'condition'; rules: { when: IvrCondition; next: string }[]; else: string; label?: string }
  | {
      type: 'hours';
      timezone: string;
      weekly: { days: (1 | 2 | 3 | 4 | 5 | 6 | 7)[]; from: string; to: string }[];
      holidays?: string[];
      open: string;
      closed: string;
      label?: string;
    }
  | {
      type: 'transfer';
      target: DialTarget;
      ringTimeoutSec?: number;
      ringback?: 'tone' | 'moh';
      announcePrompt?: string;
      translation?: { translatorId: string } | null;
      onFailure: string;
      label?: string;
    }
  | { type: 'translation'; target: DialTarget; translatorId: string; ringTimeoutSec?: number; ringback?: 'tone' | 'moh'; announcePrompt?: string; onFailure: string; label?: string }
  | { type: 'conference'; targets: DialTarget[]; ringTimeoutSec?: number; ringback?: 'tone' | 'moh'; announcePrompt?: string; onFailure: string; label?: string }
  | { type: 'queue'; targets: DialTarget[]; ringTimeoutSec?: number; ringback?: 'tone' | 'moh'; announcePrompt?: string; onFailure: string; label?: string }
  | { type: 'api_tool'; endpointId: string; tool: string; params?: Record<string, string>; outputs?: string[]; timeoutSec?: number; next: string; onFailure: string; label?: string }
  | { type: 'voicemail'; greetingPrompt?: string; maxSeconds?: number; next: string; onFailure: string; label?: string }
  | { type: 'callback'; delayMinutes?: number; next: string; onFailure: string; label?: string }
  | { type: 'ai_agent'; agentId: string; onHandover?: string; onFailure: string; label?: string }
  | { type: 'hangup'; prompt?: string; cause?: 'normal' | 'busy' | 'rejected'; label?: string };

export type IvrNodeType = IvrNode['type'];

export interface IvrGraph {
  schemaVersion: 1;
  entry: string;
  fallback: string;
  languages: string[];
  defaultLanguage: string;
  limits?: { maxVisitsPerNode?: number; maxSteps?: number; maxMinutes?: number };
  nodes: Record<string, IvrNode>;
  layout?: Record<string, { x: number; y: number }>;
}

export interface ValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  nodeId: string | null;
  path: string;
  message: string;
}

export interface IvrFlowView {
  id: string;
  name: string;
  description: string;
  appId: string | null;
  tenantId: string | null;
  languages: string[];
  defaultLanguage: string;
  draftRev: number;
  draftUpdatedAt: string;
  publishedVersion: number | null;
  publishedAt: string | null;
  archived: boolean;
  routedDids: string[];
  hasExternalTransfer: boolean;
  errorCount: number;
  warningCount: number;
  createdAt: string;
  updatedAt: string;
}
export interface IvrVersionView {
  version: number;
  createdAt: string;
  createdBy: string;
  note: string;
  nodeCount: number;
  languages: string[];
  hasExternalTransfer: boolean;
  published: boolean;
}
export interface IvrFlowDetail extends IvrFlowView {
  graph: IvrGraph;
  issues: ValidationIssue[];
  versions: IvrVersionView[];
}
export interface PromptView {
  id: string;
  ownerKind: 'ivr_flow' | 'ai_agent';
  ownerId: string;
  key: string;
  lang: string;
  text: string | null;
  source: 'upload' | 'tts' | null;
  hasAudio: boolean;
  durationMs: number | null;
  sha256: string | null;
  tts: { providerId: string; voice: string | null; model: string | null } | null;
  updatedAt: string;
}
export interface DidRouteView {
  did: string;
  label: string;
  trunk: string;
  endpoint: string | null;
  appId: string | null;
  target:
    | { kind: 'ivr'; flowId: string; flowName: string; publishedVersion: number | null }
    | { kind: 'ai_agent'; agentId: string; agentName: string; publishedVersion: number | null }
    | null;
  effective: 'endpoint' | 'managed' | 'apply_required' | 'inactive_direct_mode' | 'unrouted';
}
export interface IvrRunView {
  sessionId: string;
  flowId: string;
  flowName: string;
  version: number;
  startedAt: string;
  endedAt: string | null;
  outcome: 'transferred' | 'ai' | 'hangup' | 'caller_hangup' | 'error' | 'limit' | 'translation' | null;
  lang: string;
  steps: number;
  path: { node: string; type: string; at: string }[];
  error: string | null;
}
export interface SimulationResult {
  steps: { node: string; type: string; action: string; lang: string; prompt: string | null; detail: string | null }[];
  end: { reason: 'transfer' | 'ai_agent' | 'hangup' | 'awaiting_input' | 'limit' | 'error'; detail: string | null };
}
export type SimulationInput = { digit: string } | { timeout: true } | { dial: 'answered' | 'failed' } | { task: 'ok' | 'failed' };
export interface IvrSettings {
  maxStepsPerCall: number;
  maxVisitsPerNode: number;
  maxCallMinutes: number;
  externalPrefixes: string[];
  ringbackTonezone: string;
}

// ------------------------------------------------------------------ AI
export type AiCapability = 'realtime' | 'stt' | 'tts' | 'llm' | 'translate';
export type ProviderKind = 'openai' | 'deepgram' | 'elevenlabs' | 'google_gemini' | 'google_translate' | 'azure_openai' | 'google_cloud_speech';
export interface ProviderKindInfo {
  kind: ProviderKind;
  label: string;
  capabilities: AiCapability[];
  models: Partial<Record<AiCapability, string[]>>;
  voices: string[];
  keyHelp: string;
  docsUrl: string;
  consoleUrl: string;
  verifiedAt: string;
  notes?: string;
  /** Set when the owner enters the provider's host (Azure OpenAI). */
  endpointHostExample?: string | null;
}
export interface ProviderRates {
  currency: string;
  audioInPerMinute?: string;
  audioOutPerMinute?: string;
  inputTokensPerMillion?: string;
  outputTokensPerMillion?: string;
  ttsPerMillionChars?: string;
  sttPerMinute?: string;
  translatePerMillionChars?: string;
}
export interface AiProviderView {
  id: string;
  name: string;
  kind: ProviderKind;
  enabled: boolean;
  capabilities: AiCapability[];
  models: Partial<Record<AiCapability, string>>;
  defaultVoice: string | null;
  endpointHost?: string | null;
  keySet: boolean;
  keyUpdatedAt: string | null;
  status: 'blocked_no_key' | 'untested' | 'ok' | 'error' | 'disabled';
  lastTest: { at: string; ok: boolean; latencyMs: number | null; errorCode: string | null; message: string | null; deep: boolean } | null;
  rates: ProviderRates | null;
  allowedAppIds: string[];
  usedBy: { agents: number };
  createdAt: string;
  updatedAt: string;
}
export interface ProviderTestResult {
  ok: boolean;
  latencyMs: number | null;
  errorCode: 'auth_failed' | 'rate_limited' | 'unreachable' | 'timeout' | 'bad_response' | 'model_not_found' | 'bad_request' | 'unavailable' | null;
  message: string | null;
  warnings: string[];
  deep: boolean;
}

export interface StageRef {
  providerId: string;
  model?: string;
  fallback?: { providerId: string; model?: string } | null;
}
export interface CascadeSpec {
  stt: StageRef & { endpointingMs?: number };
  llm: StageRef;
  tts: StageRef & { voice: string };
}
export interface VoiceAgentConfig {
  kind: 'voice_agent';
  pipeline: { type: 'realtime'; providerId: string; model: string; voice?: string; cascadeFallback?: CascadeSpec | null } | ({ type: 'cascade' } & CascadeSpec);
  instructions: string;
  knowledge: string;
  greeting: string;
  languages: { default: string; supported: string[]; respondInCallerLanguage: boolean };
  disclosure: Record<string, string>;
  disclosureTemplateId?: string;
  holdText?: Record<string, string>;
  unavailableText?: Record<string, string>;
  limitText?: Record<string, string>;
  turn: { endSilenceMs: number; bargeIn: boolean; bargeInMinMs: number; maxResponseSec: number };
  limits: { maxSessionSec: number; maxTurns: number; maxConcurrent: number; daily?: { sessions?: number; audioMinutes?: number; tokens?: number; ttsChars?: number } };
  handover: { target: HandoverTarget | null; onProviderFailure: 'handover' | 'hangup'; onBudget: 'handover' | 'hangup' };
  tools: { handover: boolean; endCall: boolean };
  temperature?: number;
}
export interface TranslatorConfig {
  kind: 'translator';
  stt: StageRef;
  translate: StageRef;
  tts: StageRef & { voice: string; voiceByLang?: Record<string, string> };
  agentLanguage: string;
  partyLanguage: { mode: 'fixed'; lang: string } | { mode: 'auto'; candidates: string[]; default: string; minConfidence: number };
  glossary: { source: string; target: string }[];
  originalAudio: { gainDb: number; duckWhileSpeaking: boolean };
  disclosure: Record<string, string>;
  disclosureTemplateId?: string;
  limits: { maxSessionSec: number; maxConcurrent: number; daily?: { sessions?: number; audioMinutes?: number; translateChars?: number } };
}

export interface AiAgentView {
  id: string;
  kind: 'voice_agent' | 'translator';
  name: string;
  appId: string | null;
  tenantId: string | null;
  draftRev: number;
  publishedVersion: number | null;
  archived: boolean;
  errorCount: number;
  warningCount: number;
  languages: string[];
  providerIds: string[];
  createdAt: string;
  updatedAt: string;
}
export interface AiAgentDetail extends AiAgentView {
  config: VoiceAgentConfig | TranslatorConfig;
  issues: ValidationIssue[];
  versions: { version: number; createdAt: string; createdBy: string; note: string; published: boolean }[];
}
export interface AiUsageCounters {
  audioInMs: number;
  audioOutMs: number;
  inputTokens: number;
  outputTokens: number;
  ttsChars: number;
  sttMs: number;
  translateChars: number;
}
export interface AiMetrics {
  turns: number;
  bargeIns: number;
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
  latencyMaxMs: number | null;
  rxPackets: number;
  rxLost: number;
  txFrames: number;
  txUnderruns: number;
  loopLagMaxMs: number | null;
  directions?: { dir: 'party_to_agent' | 'agent_to_party'; utterances: number; dropped: number; latencyP50Ms: number | null; latencyP95Ms: number | null }[];
}
export interface AiSessionView {
  id: string;
  kind: 'voice_agent' | 'translator';
  callId: string;
  agentId: string;
  agentName: string;
  version: number;
  appId: string | null;
  state: 'starting' | 'active' | 'handing_over' | 'ended' | 'failed';
  pipeline: 'realtime' | 'cascade' | 'translation';
  startedAt: string;
  endedAt: string | null;
  endReason: string | null;
  fallbackUsed: boolean;
  handover: { targetKind: string; result: 'answered' | 'failed' | 'pending' } | null;
  languages: { party: string | null; agent: string | null; detectedConfidence: number | null };
  metrics: AiMetrics;
  usage: AiUsageCounters;
  error: { code: string; message: string } | null;
}
export interface SegmentView {
  seq: number;
  speaker: 'caller' | 'agent' | 'ai' | 'mixed';
  lang: string | null;
  text: string;
  translation: { lang: string; text: string } | null;
  startMs: number;
  endMs: number;
  confidence: number | null;
  aiGenerated: boolean;
  interrupted: boolean;
  latencyMs: number | null;
}
export interface SummaryView {
  id: string;
  text: string;
  language: string;
  aiGenerated: true;
  label: string;
  providerName: string;
  model: string;
  createdAt: string;
}
export interface TranscriptView {
  id: string;
  callId: string;
  source: 'ai_agent' | 'translation' | 'post_call';
  state: 'live' | 'complete' | 'failed';
  aiGenerated: true;
  languages: string[];
  providerName: string | null;
  model: string | null;
  createdAt: string;
  completedAt: string | null;
  retentionUntil: string | null;
  segments: SegmentView[];
  summary: SummaryView | null;
}
export interface AiUsageRow extends AiUsageCounters {
  day: string;
  appId: string | null;
  agentId: string | null;
  providerId: string | null;
  sessions: number;
  estimatedCost: { amount: string; currency: string } | null;
}
export interface MediaSelfTestResult {
  at: string;
  ok: boolean;
  byteOrder: 'be' | 'le' | null;
  latencyMs: number | null;
  toneRatio: number | null;
  error: string | null;
}
export interface AiSettings {
  enabled: boolean;
  limits: { maxConcurrentSessions: number; maxConcurrentTranslations: number; latencyWarnMs: number };
  media: { portMin: number; portMax: number; byteOrder: 'auto' | 'be' | 'le'; leadMs: number };
  transcription: { mode: 'off' | 'on_demand' | 'auto'; providerId: string | null; model: string | null; summaries: boolean; summaryProviderId: string | null; retentionDays: number };
}
export interface AiOverview {
  enabled: boolean;
  runtimeConnected: boolean;
  compliance: { acknowledged: boolean; at: string | null; version: string | null; currentVersion: string; text: string };
  media: {
    state: 'stopped' | 'starting' | 'ready' | 'degraded' | 'unavailable';
    mode: 'worker' | 'inline';
    activeSessions: number;
    portRange: [number, number];
    lastSelfTest: MediaSelfTestResult | null;
    loopLagMaxMs: number | null;
  };
  providers: { total: number; ok: number; blocked: number; error: number };
  active: { agents: number; translations: number };
  today: AiUsageCounters & { sessions: number };
  settings: AiSettings;
  blockers: string[];
}
export interface AppAiPolicyView {
  appId: string;
  enabled: boolean;
  allowedProviderIds: string[];
  allowedAgentIds: string[];
  outboundAiAllowed: boolean;
  maxConcurrent: number;
  maxAudioMinutesPerDay: number | null;
  maxTokensPerDay: number | null;
  maxTtsCharsPerDay: number | null;
  transcriptsAccess: boolean;
  updatedAt: string | null;
}

/** PUT a WAV file as raw `audio/wav` (admin API, same origin, CSRF header). Returns the updated prompt. */
export async function uploadAudio(path: string, file: Blob): Promise<PromptView> {
  let csrf: string | null = null;
  for (const part of document.cookie.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === '__Host-bz_csrf' || k === 'bz_csrf') csrf = decodeURIComponent(v.join('='));
  }
  const headers: Record<string, string> = { Accept: 'application/json', 'Content-Type': 'audio/wav' };
  if (csrf) headers['X-CSRF-Token'] = csrf;
  let res: Response;
  let text: string;
  try {
    res = await fetch(`/admin/v1${path}`, { method: 'PUT', headers, credentials: 'same-origin', cache: 'no-store', body: file });
    text = await res.text();
  } catch {
    throw new ApiFailure(0, 'network_error', 'Cannot reach the server. Check your connection.');
  }
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON (proxy error page) */
  }
  if (!res.ok) {
    const err = (data as { error?: Record<string, unknown> } | null)?.error ?? {};
    const fallback = res.status === 413 ? 'The file is too large (limit 6 MB).' : res.status === 415 ? 'Only WAV files are accepted.' : 'Upload failed.';
    throw new ApiFailure(res.status, String(err.code ?? `http_${res.status}`), String(err.message ?? fallback), err);
  }
  return data as PromptView;
}
