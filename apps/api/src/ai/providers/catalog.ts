import type { AiCapability, ProviderKind } from '../contracts';
import type { ProviderKindInfo } from './types';

/**
 * Fixed provider origins (ADR-39). There is no owner-entered base URL. Wire formats of each provider live
 * only in that provider's adapter file; `verifiedAt` records when they were last checked against the
 * provider's published documentation.
 */
export interface CatalogEntry extends ProviderKindInfo {
  authHeader: (key: string) => Record<string, string>;
  /** Cheap, real credential check. */
  testRequest: { path: string };
}

const VERIFIED = '2026-12-10';

export const PROVIDER_CATALOG: Record<ProviderKind, CatalogEntry> = {
  openai: {
    kind: 'openai', docsUrl: 'https://platform.openai.com/docs/api-reference', consoleUrl: 'https://platform.openai.com/api-keys', keyHelp: 'Create a secret API key in the OpenAI dashboard (API keys). Billing must be enabled for the project.', label: 'OpenAI', capabilities: ['realtime', 'stt', 'tts', 'llm', 'translate'], origins: ['https://api.openai.com', 'wss://api.openai.com'],
    suggestedModels: { realtime: ['gpt-realtime'], stt: ['gpt-4o-mini-transcribe', 'whisper-1'], tts: ['gpt-4o-mini-tts', 'tts-1'], llm: ['gpt-4o-mini', 'gpt-4o'], translate: ['gpt-4o-mini'] },
    suggestedVoices: ['alloy', 'ash', 'coral', 'echo', 'sage', 'shimmer', 'verse'], verifiedAt: VERIFIED,
    notes: 'Realtime speech-to-speech over WebSocket; cascade STT, LLM and TTS over HTTPS. Translation uses the chat model.',
    authHeader: (k) => ({ authorization: `Bearer ${k}` }), testRequest: { path: '/v1/models' },
  },
  deepgram: {
    kind: 'deepgram', docsUrl: 'https://developers.deepgram.com/reference', consoleUrl: 'https://console.deepgram.com/', keyHelp: 'Create an API key in the Deepgram console with Member or higher scope.', label: 'Deepgram', capabilities: ['stt', 'tts'], origins: ['https://api.deepgram.com', 'wss://api.deepgram.com'],
    suggestedModels: { stt: ['nova-3', 'nova-2'], tts: ['aura-2-thalia-en', 'aura-asteria-en'] }, suggestedVoices: ['aura-2-thalia-en', 'aura-asteria-en'], verifiedAt: VERIFIED,
    notes: 'Live speech-to-text over WebSocket (linear16, 16 kHz), prerecorded transcription and Aura text-to-speech.',
    authHeader: (k) => ({ authorization: `Token ${k}` }), testRequest: { path: '/v1/projects' },
  },
  elevenlabs: {
    kind: 'elevenlabs', docsUrl: 'https://elevenlabs.io/docs/api-reference', consoleUrl: 'https://elevenlabs.io/app/settings/api-keys', keyHelp: 'Create an API key in ElevenLabs settings and copy a voice id from your Voices list.', label: 'ElevenLabs', capabilities: ['tts'], origins: ['https://api.elevenlabs.io'],
    suggestedModels: { tts: ['eleven_flash_v2_5', 'eleven_multilingual_v2'] }, suggestedVoices: [], verifiedAt: VERIFIED,
    notes: 'Text-to-speech only. The voice is a voice id from your ElevenLabs account.',
    authHeader: (k) => ({ 'xi-api-key': k }), testRequest: { path: '/v1/user' },
  },
  google_gemini: {
    kind: 'google_gemini', docsUrl: 'https://ai.google.dev/gemini-api/docs', consoleUrl: 'https://aistudio.google.com/apikey', keyHelp: 'Create a Gemini API key in Google AI Studio.', label: 'Google Gemini', capabilities: ['llm', 'translate'], origins: ['https://generativelanguage.googleapis.com'],
    suggestedModels: { llm: ['gemini-2.5-flash', 'gemini-2.5-flash-lite'], translate: ['gemini-2.5-flash'] }, suggestedVoices: [], verifiedAt: VERIFIED,
    notes: 'Text generation and translation through the Gemini API. Gemini Live is not implemented in this release.',
    authHeader: (k) => ({ 'x-goog-api-key': k }), testRequest: { path: '/v1beta/models' },
  },
  google_translate: {
    kind: 'google_translate', docsUrl: 'https://cloud.google.com/translate/docs/reference/rest/v2/translate', consoleUrl: 'https://console.cloud.google.com/apis/credentials', keyHelp: 'Enable the Cloud Translation API in a Google Cloud project and create an API key restricted to it.', label: 'Google Cloud Translation', capabilities: ['translate'], origins: ['https://translation.googleapis.com'],
    suggestedModels: {}, suggestedVoices: [], verifiedAt: VERIFIED,
    notes: 'Cloud Translation v2 (text, with language detection). Glossary terms are not applied by this provider.',
    authHeader: (k) => ({ 'x-goog-api-key': k }), testRequest: { path: '/language/translate/v2/languages?target=en' },
  },
};

export const PROVIDER_KINDS = Object.keys(PROVIDER_CATALOG) as ProviderKind[];
export const MODEL_RE = /^[A-Za-z0-9._:-]{1,80}$/;
export const CAPABILITIES: AiCapability[] = ['realtime', 'stt', 'tts', 'llm', 'translate'];

/** Panel shape of a provider kind (ProviderKindInfo in api-voice.ts). */
export function kindInfo(kind: ProviderKind) {
  const e = PROVIDER_CATALOG[kind];
  return { kind, label: e.label, capabilities: e.capabilities, models: e.suggestedModels, voices: e.suggestedVoices, keyHelp: e.keyHelp, docsUrl: e.docsUrl, consoleUrl: e.consoleUrl, verifiedAt: e.verifiedAt };
}
