import type { AiCapability, ProviderKind } from '../contracts';

export type ProviderErrorCode = 'auth_failed' | 'rate_limited' | 'bad_request' | 'unavailable' | 'timeout' | 'unreachable' | 'bad_response' | 'model_not_found';

/** Failure of a call to a provider. The message never contains the key. */
export class ProviderError extends Error {
  override readonly name = 'ProviderError';
  constructor(
    readonly code: ProviderErrorCode,
    message: string,
    readonly status: number | null = null,
    readonly retryAfter: number | null = null,
  ) {
    super(message);
  }
}

export interface ProviderModels {
  realtime?: string;
  stt?: string;
  tts?: string;
  llm?: string;
  translate?: string;
}

/** What an adapter needs for one call: the decrypted key (in memory only) and the models. */
export interface ProviderCredentials {
  kind: ProviderKind;
  apiKey: string;
  models: ProviderModels;
  defaultVoice?: string;
}

export interface ProviderKindInfo {
  kind: ProviderKind;
  label: string;
  capabilities: AiCapability[];
  origins: string[];
  suggestedModels: Partial<Record<AiCapability, string[]>>;
  suggestedVoices: string[];
  /** Date the wire formats were checked against the provider's documentation. */
  verifiedAt: string;
  notes: string;
  keyHelp: string;
  docsUrl: string;
  consoleUrl: string;
}

// ---------------------------------------------------------------------------- stage interfaces (what the runtime codes against)

export interface ChatMessage { role: 'system' | 'user' | 'assistant'; content: string }
export interface ToolSpec { name: string; description: string; parameters: Record<string, unknown> }
export type LlmChunk = { text: string } | { tool: { name: string; args: unknown } } | { usage: { inputTokens: number; outputTokens: number } };

export interface LlmStage {
  chat(messages: ChatMessage[], o: { model: string; temperature?: number; tools?: ToolSpec[]; signal?: AbortSignal; maxTokens?: number }): AsyncIterable<LlmChunk>;
}
export interface TranslateStage {
  translate(text: string, o: { source?: string; target: string; model?: string; glossary?: { source: string; target: string }[]; signal?: AbortSignal }): Promise<{ text: string; detected?: string; usage?: { inputTokens: number; outputTokens: number; chars: number } }>;
  detect?(text: string, candidates: string[]): Promise<{ lang: string; confidence: number }>;
}
export interface TtsStage {
  /** Streams 16 kHz mono PCM. */
  synthesize(text: string, o: { voice?: string; model?: string; lang: string; signal?: AbortSignal }): AsyncIterable<Int16Array>;
}
export interface SttResult { text: string; lang?: string; confidence?: number; startMs?: number; endMs?: number }
export interface SttBatchStage {
  /** `wav` is a complete 16-bit mono WAV file. */
  transcribe(wav: Buffer, o: { lang?: string; model?: string; signal?: AbortSignal }): Promise<{ segments: SttResult[]; text: string; durationMs?: number }>;
}
export interface SttLiveSession {
  send(pcm16k: Int16Array): void;
  close(): void;
}
export interface SttLiveStage {
  open(o: { lang?: string; model?: string; endpointingMs?: number; onFinal(r: SttResult): void; onInterim?(text: string): void; onError(e: ProviderError): void; onClose(): void }): SttLiveSession;
}
