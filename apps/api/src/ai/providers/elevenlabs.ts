import type { ProviderHttp } from './http';
import { ProviderError, type TtsStage } from './types';
import { pcmFromStream } from './deepgram';

/** Wire format of ElevenLabs text-to-speech: POST /v1/text-to-speech/{voice_id}/stream?output_format=pcm_16000. */
export class ElevenLabsAdapter implements TtsStage {
  constructor(private readonly http: ProviderHttp) {}

  async test(): Promise<{ warnings: string[] }> {
    await this.http.json('GET', '/v1/user');
    return { warnings: [] };
  }

  async *synthesize(text: string, o: { voice?: string; model?: string; lang: string; signal?: AbortSignal }): AsyncIterable<Int16Array> {
    const voice = o.voice;
    if (!voice || !/^[A-Za-z0-9]{8,40}$/.test(voice)) throw new ProviderError('bad_request', 'an ElevenLabs voice id is required');
    const stream = await this.http.stream('POST', `/v1/text-to-speech/${voice}/stream?output_format=pcm_16000`, JSON.stringify({ text, model_id: o.model ?? 'eleven_flash_v2_5' }), {
      headers: { 'content-type': 'application/json', accept: 'audio/pcm' },
      timeoutMs: 20_000,
      signal: o.signal,
      maxBytes: 20 * 1024 * 1024,
    });
    yield* pcmFromStream(stream);
  }
}
