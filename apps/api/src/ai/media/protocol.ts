import type { AiCapability, ProviderKind } from '../contracts';
import type { ChatMessage } from '../providers/types';

/** Messages between the main thread and the media worker (everything here is structured-clone safe; keys travel only in memory). */

export interface ProviderRef { providerId: string; kind: ProviderKind; apiKey: string; model?: string; voice?: string; /** Azure OpenAI resource host */ host?: string }
export interface StageRun { ref: ProviderRef; fallback?: ProviderRef | null; endpointingMs?: number; voice?: string }
export interface CascadeRun { stt: StageRun; llm: StageRun; tts: StageRun }
export interface Testing { origins?: Partial<Record<ProviderKind, string>>; ca?: string }

export interface AgentRunConfig {
  lang: string;
  supportedLangs: string[];
  respondInCallerLanguage: boolean;
  instructions: string;
  greeting: string;
  pipeline: { type: 'realtime'; ref: ProviderRef; voice?: string; cascadeFallback?: CascadeRun | null } | ({ type: 'cascade' } & CascadeRun);
  turn: { endSilenceMs: number; bargeIn: boolean; bargeInMinMs: number; maxResponseSec: number };
  limits: { maxSessionSec: number; maxTurns: number };
  tools: { handover: boolean; endCall: boolean };
  temperature?: number;
  history?: ChatMessage[];
  /** Totals already used today, so the worker can enforce daily caps (the worker caps its own session; the main thread re-checks the shared totals on every usage delta, see makeBudgetWatch). */
  daily?: { audioMinutes?: number; tokens?: number; ttsChars?: number };
  testing?: Testing;
}

export interface Direction { stt: StageRun; translate: StageRun; tts: StageRun }
export interface TranslationRunConfig {
  agentLanguage: string;
  partyLanguage: { mode: 'fixed'; lang: string } | { mode: 'auto'; candidates: string[]; default: string; minConfidence: number };
  glossary: { source: string; target: string }[];
  voiceByLang: Record<string, string>;
  defaultVoice: string;
  stt: StageRun;
  translate: StageRun;
  tts: StageRun;
  /** Gain of the other party's original voice in dB, and whether it is ducked while translated speech plays. */
  originalGainDb: number;
  duck: boolean;
  maxSessionSec: number;
  daily?: { audioMinutes?: number; translateChars?: number };
  testing?: Testing;
}

export interface UsageDeltaMsg { audio_in_ms?: number; audio_out_ms?: number; input_tokens?: number; output_tokens?: number; tts_chars?: number; stt_ms?: number; translate_chars?: number }

export type MainToWorker =
  | { t: 'open'; key: string; sockets: 1 | 2; portMin: number; portMax: number; byteOrder: 'be' | 'le'; leadMs: number }
  | { t: 'bind'; key: string; asterisk: { addr: string; port: number }[] }
  | { t: 'startAgent'; key: string; config: AgentRunConfig }
  | { t: 'startTranslation'; key: string; config: TranslationRunConfig }
  | { t: 'control'; key: string; cmd: 'stop' | 'flush' }
  | { t: 'close'; key: string }
  | { t: 'selftest'; key: string; byteOrder: 'be' | 'le' };

export interface SegmentMsg {
  speaker: 'caller' | 'agent' | 'ai';
  text: string;
  lang?: string;
  translation?: { lang: string; text: string };
  startMs: number;
  endMs: number;
  kind: 'stt' | 'ai_speech';
  interrupted?: boolean;
  latencyMs?: number;
  confidence?: number;
}

export interface SessionStats { rxPackets: number; rxLost: number; rxDropped: number; txFrames: number; underruns: number; lagMaxMs: number; lagP99Ms: number; turns: number; latenciesMs: number[]; fallbackUsed: boolean; bargeIns: number }

export type WorkerToMain =
  | { t: 'ready' }
  | { t: 'opened'; key: string; ports: number[] }
  | { t: 'segment'; key: string; seg: SegmentMsg }
  | { t: 'usage'; key: string; delta: UsageDeltaMsg; providerId?: string }
  | { t: 'tool'; key: string; name: 'handover' | 'end_call'; reason: string }
  | { t: 'limit'; key: string; which: 'session_time' | 'turns' | 'budget' | 'daily' }
  | { t: 'error'; key: string; code: string; fatal: boolean; message: string }
  | { t: 'metrics'; key: string; lagMaxMs: number; lagP99Ms: number; underruns: number }
  | { t: 'closed'; key: string; stats: SessionStats }
  | { t: 'state'; key: string; state: 'speaking' | 'listening'; ai: boolean }
  /** Phase 13 (ADR-65): outcome of a provider stage call (failures always, successes at most every 10 s) for the shared circuit breaker. */
  | { t: 'provider'; key: string; providerId: string; capability: AiCapability; ok: boolean; code?: string }
  | { t: 'selftest'; key: string; ok: boolean; byteOrder: 'be' | 'le' | null; toneRatio: number; latencyMs: number | null; error?: string };
