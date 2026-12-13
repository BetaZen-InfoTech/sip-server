import type { ProviderHttp } from './http';
import { ProviderError, type SttBatchStage, type SttResult, type TtsStage } from './types';
import { encodeWav, parseWav, resample } from '../media/dsp';

/**
 * Google Cloud Speech-to-Text v1 (`speech.googleapis.com`, POST /v1/speech:recognize) and Text-to-Speech v1
 * (`texttospeech.googleapis.com`, POST /v1/text:synthesize, GET /v1/voices), checked against
 * docs.cloud.google.com on 2026-12-12 (ADR-115). Fields used:
 *  - recognize: { config: { languageCode, model?, encoding/sampleRateHertz omitted for WAV }, audio: { content: base64 } }
 *    -> { results: [{ alternatives: [{ transcript, confidence }], resultEndTime, languageCode }] }.
 *    A synchronous request carries at most about one minute of audio, so longer audio is sent in 55 s pieces.
 *  - synthesize: { input: { text }, voice: { languageCode, name? }, audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz } }
 *    -> { audioContent: base64 }; for LINEAR16 the content includes a WAV header (documented).
 * Authentication is an API key sent in `x-goog-api-key` (the key must be restricted to these two APIs). Service-account OAuth
 * and live (gRPC) streaming recognition are not supported: this kind serves the batch speech-to-text stage and TTS.
 */
const STT_ORIGIN = 'https://speech.googleapis.com';
const TTS_ORIGIN = 'https://texttospeech.googleapis.com';
const PIECE_SAMPLES = 55 * 16000;

/** Regional BCP-47 tags Google requires, for the short codes the agents use. Unknown values pass through unchanged. */
const REGION: Record<string, string> = { en: 'en-IN', hi: 'hi-IN', bn: 'bn-IN', ta: 'ta-IN', te: 'te-IN', mr: 'mr-IN', gu: 'gu-IN', kn: 'kn-IN', ml: 'ml-IN', pa: 'pa-IN', ur: 'ur-IN', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', pt: 'pt-BR', ar: 'ar-XA', ja: 'ja-JP', ko: 'ko-KR', it: 'it-IT', ru: 'ru-RU' };
export function bcp47(lang: string): string {
  return lang.includes('-') ? lang : (REGION[lang.toLowerCase()] ?? lang);
}

export class GoogleCloudSpeechAdapter implements SttBatchStage, TtsStage {
  private readonly stt: ProviderHttp;
  private readonly tts: ProviderHttp;
  constructor(http: ProviderHttp) {
    this.stt = http.forOrigin(STT_ORIGIN);
    this.tts = http.forOrigin(TTS_ORIGIN);
  }

  /** Cheap credential and API-enablement check: lists voices of one language (no audio, no billing). */
  async test(): Promise<{ warnings: string[] }> {
    await this.tts.json('GET', '/v1/voices?languageCode=en-US');
    return { warnings: ['Only the Text-to-Speech API was reached. Speech-to-Text is checked on the first real transcription.'] };
  }

  async transcribe(wav: Buffer, o: { lang?: string; model?: string; signal?: AbortSignal }): Promise<{ segments: SttResult[]; text: string; durationMs?: number }> {
    const parsed = parseWav(wav);
    const pcm = parsed.sampleRate === 16000 ? parsed.samples : resample(parsed.samples, parsed.sampleRate, 16000);
    const segments: SttResult[] = [];
    for (let off = 0; off < pcm.length; off += PIECE_SAMPLES) {
      const part = pcm.subarray(off, Math.min(pcm.length, off + PIECE_SAMPLES));
      const baseMs = Math.round((off / 16000) * 1000);
      const body = { config: { languageCode: bcp47(o.lang ?? 'en'), ...(o.model ? { model: o.model } : {}) }, audio: { content: encodeWav(part, 16000).toString('base64') } };
      const r = await this.stt.json<{ results?: { alternatives?: { transcript?: string; confidence?: number }[]; resultEndTime?: string; languageCode?: string }[] }>('POST', '/v1/speech:recognize', body, { signal: o.signal, timeoutMs: 60_000 });
      let prevEnd = baseMs;
      for (const res of r.results ?? []) {
        const alt = res.alternatives?.[0];
        const text = (alt?.transcript ?? '').trim();
        if (!text) continue;
        const end = parseDuration(res.resultEndTime);
        const endMs = end === null ? undefined : baseMs + end;
        segments.push({ text, ...(alt?.confidence !== undefined ? { confidence: alt.confidence } : {}), ...(res.languageCode ? { lang: res.languageCode } : {}), startMs: prevEnd, ...(endMs !== undefined ? { endMs } : {}) });
        if (endMs !== undefined) prevEnd = endMs;
      }
    }
    return { segments, text: segments.map((s) => s.text).join(' '), durationMs: Math.round((pcm.length / 16000) * 1000) };
  }

  async *synthesize(text: string, o: { voice?: string; model?: string; lang: string; signal?: AbortSignal }): AsyncIterable<Int16Array> {
    // The voice name starts with its language tag (for example en-US-Neural2-A); prefer that tag.
    const fromVoice = o.voice && /^[a-z]{2,3}-[A-Za-z0-9]{2,4}-/.test(o.voice) ? o.voice.split('-').slice(0, 2).join('-') : null;
    const body = { input: { text }, voice: { languageCode: fromVoice ?? bcp47(o.lang), ...(o.voice ? { name: o.voice } : {}) }, audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: 16000 } };
    const r = await this.tts.json<{ audioContent?: string }>('POST', '/v1/text:synthesize', body, { signal: o.signal, timeoutMs: 20_000 });
    if (!r.audioContent) throw new ProviderError('bad_response', 'the provider returned no audio');
    let wav;
    try {
      wav = parseWav(Buffer.from(r.audioContent, 'base64'));
    } catch {
      throw new ProviderError('bad_response', 'the provider returned audio that is not a WAV file');
    }
    const pcm = wav.sampleRate === 16000 ? wav.samples : resample(wav.samples, wav.sampleRate, 16000);
    for (let i = 0; i < pcm.length; i += 3200) yield pcm.subarray(i, Math.min(pcm.length, i + 3200));
  }
}

/** Protobuf JSON duration, for example "3.5s" -> 3500. */
function parseDuration(v: string | undefined): number | null {
  const m = /^(\d+(?:\.\d+)?)s$/.exec(v ?? '');
  return m ? Math.round(Number(m[1]) * 1000) : null;
}
