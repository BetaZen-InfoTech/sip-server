import type { ProviderKind } from '../contracts';
import { DeepgramAdapter } from './deepgram';
import { ElevenLabsAdapter } from './elevenlabs';
import { GeminiAdapter } from './gemini';
import { GoogleTranslateAdapter } from './google-translate';
import type { ProviderHttp } from './http';
import { OpenAiAdapter } from './openai';
import type { LlmStage, SttBatchStage, SttLiveStage, TranslateStage, TtsStage } from './types';

/** The stages one provider key can serve. Absent members mean the kind does not offer that capability. */
export interface ProviderStages {
  kind: ProviderKind;
  llm?: LlmStage;
  translate?: TranslateStage;
  tts?: TtsStage;
  sttBatch?: SttBatchStage;
  sttLive?: SttLiveStage;
  test(models: string[]): Promise<{ warnings: string[] }>;
}

export function buildStages(kind: ProviderKind, http: ProviderHttp): ProviderStages {
  switch (kind) {
    case 'openai': {
      const a = new OpenAiAdapter(http);
      return { kind, llm: a, translate: a, tts: a, sttBatch: a, test: (m) => a.test(m) };
    }
    case 'deepgram': {
      const a = new DeepgramAdapter(http);
      return { kind, tts: a, sttBatch: a, sttLive: a, test: () => a.test() };
    }
    case 'elevenlabs': {
      const a = new ElevenLabsAdapter(http);
      return { kind, tts: a, test: () => a.test() };
    }
    case 'google_gemini': {
      const a = new GeminiAdapter(http);
      return { kind, llm: a, translate: a, test: (m) => a.test(m) };
    }
    case 'google_translate': {
      const a = new GoogleTranslateAdapter(http);
      return { kind, translate: a, test: () => a.test() };
    }
  }
}
