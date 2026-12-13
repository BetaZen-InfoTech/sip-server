import type { AiCapability, ProviderKind } from '../contracts';
import type { ProviderKindInfo } from './types';

/**
 * Fixed provider origins (ADR-39). There is no owner-entered base URL. Wire formats of each provider live
 * only in that provider's adapter file; `verifiedAt` records when they were last checked against the
 * provider's published documentation.
 */
export interface CatalogEntry extends ProviderKindInfo {
  /** Kinds whose host the owner enters (Azure OpenAI resource name): the only accepted host shapes. */
  hostPattern?: RegExp;
  hostExample?: string;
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
    notes: 'Text generation and translation through the Gemini API. Gemini Live is BLOCKED: the documentation page does not state how a standard API key is passed to the live WebSocket or the audio formats, so no adapter is shipped (ADR-115).',
    authHeader: (k) => ({ 'x-goog-api-key': k }), testRequest: { path: '/v1beta/models' },
  },
  azure_openai: {
    kind: 'azure_openai', docsUrl: 'https://learn.microsoft.com/en-us/azure/foundry/openai/api-version-lifecycle', consoleUrl: 'https://portal.azure.com/', keyHelp: 'Open your Azure OpenAI resource, copy a key from Keys and Endpoint, and enter the resource host (name.openai.azure.com). Create model deployments first: the model fields below take the DEPLOYMENT names.', label: 'Azure OpenAI', capabilities: ['stt', 'llm', 'translate'], origins: [],
    suggestedModels: {}, suggestedVoices: [], verifiedAt: VERIFIED,
    notes: 'v1 API (/openai/v1, key in the api-key header, no api-version). Chat (also used for translation) and speech-to-text. Text-to-speech and realtime are BLOCKED: the audio formats of the Azure speech endpoint and the realtime protocol were not confirmed against the documentation.',
    hostPattern: /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.(?:openai|services\.ai)\.azure\.com$/, hostExample: 'your-resource.openai.azure.com',
    authHeader: (k) => ({ 'api-key': k }), testRequest: { path: '/openai/v1/chat/completions' },
  },
  google_cloud_speech: {
    kind: 'google_cloud_speech', docsUrl: 'https://docs.cloud.google.com/speech-to-text/docs/reference/rest/v1/speech/recognize', consoleUrl: 'https://console.cloud.google.com/apis/credentials', keyHelp: 'Enable the Cloud Speech-to-Text and Cloud Text-to-Speech APIs in a Google Cloud project and create an API key restricted to those two APIs.', label: 'Google Cloud Speech', capabilities: ['stt', 'tts'], origins: ['https://speech.googleapis.com', 'https://texttospeech.googleapis.com'],
    suggestedModels: { stt: ['latest_short', 'latest_long', 'phone_call'] }, suggestedVoices: ['en-US-Neural2-A', 'en-IN-Neural2-A', 'hi-IN-Neural2-A'], verifiedAt: VERIFIED,
    notes: 'Batch speech-to-text (utterances and recordings, sent in 55 s pieces) and text-to-speech. Live streaming recognition needs gRPC and is not supported; API-key authentication only.',
    authHeader: (k) => ({ 'x-goog-api-key': k }), testRequest: { path: '/v1/voices?languageCode=en-US' },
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
  return { kind, label: e.label, capabilities: e.capabilities, models: e.suggestedModels, voices: e.suggestedVoices, keyHelp: e.keyHelp, docsUrl: e.docsUrl, consoleUrl: e.consoleUrl, verifiedAt: e.verifiedAt, notes: e.notes, endpointHostExample: e.hostExample ?? null };
}
