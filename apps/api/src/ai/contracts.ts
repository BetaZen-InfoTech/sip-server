import type { AuditLog } from '../security/audit-log';
import type { SecretVault } from '../security/secret-vault';
import type { Store } from '../database/mongo';
import type { CallRuntime } from '../telephony/call-runtime';
import type { EventBus } from '../apps/contracts';
import type { Actor, AiAgentSpec, ModeHandler, PromptStore, TranslationSpec, VoiceHost, VoiceOrchestratorApi } from '../voice/contracts';

export type AiCapability = 'realtime' | 'stt' | 'tts' | 'llm' | 'translate';
export type ProviderKind = 'openai' | 'deepgram' | 'elevenlabs' | 'google_gemini' | 'google_translate';
export interface TtsRequest { providerId: string; text: string; lang: string; voice?: string; model?: string; appId?: string | null }
export interface Pcm16 { samples: Int16Array; sampleRate: number }

export interface ResolvedAgent { id: string; kind: 'voice_agent' | 'translator'; version: number | 'draft'; appId: string | null; name: string }

export type AiOutboundHook = (i: {
  appId: string; tenantId: string | null; voiceAccountId: string; endpointId: string; destination: string;
  agentId: string; language?: string; sessionId: string; metadata: Record<string, string> | null; actor: Actor;
}) => Promise<void>;

export interface AiModuleOptions {
  /** Tests only: replaces the fixed provider origins (loopback fake servers) and allows a test CA. */
  testing?: { origins?: Partial<Record<ProviderKind, string>>; ca?: string };
  media?: { inline?: boolean };
  jobs?: { pollMs?: number };
}
export interface AiModuleDeps {
  store: Store; vault: SecretVault; audit: AuditLog; now: () => Date;
  runtime: CallRuntime; voiceHost: VoiceHost; prompts: PromptStore; orchestrator: VoiceOrchestratorApi;
  bus: EventBus; options?: AiModuleOptions;
}
export interface AiModule {
  modes: { aiAgent: ModeHandler<AiAgentSpec>; translation: ModeHandler<TranslationSpec> };
  synthesize(req: TtsRequest, actor: Actor): Promise<Pcm16>;
  resolveAgent(agentId: string, o: { appId: string | null; kind: 'voice_agent' | 'translator'; useDraft?: boolean }): Promise<ResolvedAgent | null>;
  outboundHook: AiOutboundHook;
  start(): void;
  stop(): Promise<void>;
}
