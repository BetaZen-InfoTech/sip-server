import type WebSocket from 'ws';
import type { ProviderHttp } from './http';
import { ProviderError, type SttBatchStage, type SttLiveSession, type SttLiveStage, type SttResult, type TtsStage } from './types';

/** Wire formats of Deepgram: live /v1/listen WebSocket, prerecorded /v1/listen, Aura /v1/speak. */
export class DeepgramAdapter implements SttBatchStage, SttLiveStage, TtsStage {
  constructor(private readonly http: ProviderHttp) {}

  async test(): Promise<{ warnings: string[] }> {
    await this.http.json('GET', '/v1/projects');
    return { warnings: [] };
  }

  open(o: { lang?: string; model?: string; endpointingMs?: number; onFinal(r: SttResult): void; onInterim?(text: string): void; onError(e: ProviderError): void; onClose(): void }): SttLiveSession {
    const q = new URLSearchParams({ encoding: 'linear16', sample_rate: '16000', channels: '1', model: o.model ?? 'nova-3', interim_results: 'true', smart_format: 'true', endpointing: String(o.endpointingMs ?? 400) });
    q.set('language', o.lang ?? 'multi');
    const ws: WebSocket = this.http.ws(`/v1/listen?${q.toString()}`);
    let alive = true;
    const keep = setInterval(() => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'KeepAlive' }));
    }, 8000);
    keep.unref();
    const queue: Buffer[] = [];
    ws.on('open', () => {
      for (const b of queue.splice(0)) ws.send(b);
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      try {
        const j = JSON.parse(data.toString()) as { type?: string; is_final?: boolean; channel?: { alternatives?: { transcript?: string; confidence?: number; languages?: string[] }[] }; start?: number; duration?: number };
        if (j.type && j.type !== 'Results') return;
        const alt = j.channel?.alternatives?.[0];
        const text = alt?.transcript?.trim();
        if (!text) return;
        if (j.is_final) o.onFinal({ text, confidence: alt?.confidence, lang: alt?.languages?.[0], startMs: Math.round((j.start ?? 0) * 1000), endMs: Math.round(((j.start ?? 0) + (j.duration ?? 0)) * 1000) });
        else o.onInterim?.(text);
      } catch {
        /* ignore malformed event */
      }
    });
    ws.on('unexpected-response', (_req, res) => {
      const st = res.statusCode ?? 0;
      o.onError(st === 401 || st === 403 ? new ProviderError('auth_failed', `the provider rejected the API key (${st})`, st) : new ProviderError('unavailable', `provider handshake failed (${st})`, st));
    });
    ws.on('error', () => {
      if (alive) o.onError(new ProviderError('unreachable', 'cannot reach the provider'));
    });
    ws.on('close', () => {
      alive = false;
      clearInterval(keep);
      o.onClose();
    });
    return {
      send: (pcm) => {
        const b = Buffer.alloc(pcm.length * 2);
        for (let i = 0; i < pcm.length; i++) b.writeInt16LE(pcm[i]!, i * 2);
        if (ws.readyState === ws.OPEN) ws.send(b);
        else if (ws.readyState === ws.CONNECTING) queue.push(b);
      },
      close: () => {
        alive = false;
        clearInterval(keep);
        try {
          if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'CloseStream' }));
          ws.close();
        } catch {
          /* closed */
        }
      },
    };
  }

  async transcribe(wav: Buffer, o: { lang?: string; model?: string; signal?: AbortSignal }) {
    const q = new URLSearchParams({ model: o.model ?? 'nova-3', smart_format: 'true', utterances: 'true', punctuate: 'true' });
    if (o.lang) q.set('language', o.lang.split('-')[0]!);
    else q.set('detect_language', 'true');
    const bytes = await this.http.bytes('POST', `/v1/listen?${q.toString()}`, wav, { headers: { 'content-type': 'audio/wav', accept: 'application/json' }, timeoutMs: 120_000, signal: o.signal, maxBytes: 4 * 1024 * 1024 });
    let r: { results?: { channels?: { detected_language?: string; alternatives?: { transcript?: string }[] }[]; utterances?: { start: number; end: number; transcript: string; confidence?: number }[] }; metadata?: { duration?: number } };
    try {
      r = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw new ProviderError('bad_response', 'transcription response is not JSON');
    }
    const ch = r.results?.channels?.[0];
    const text = ch?.alternatives?.[0]?.transcript?.trim() ?? '';
    const segs: SttResult[] = (r.results?.utterances ?? []).map((u) => ({ text: u.transcript.trim(), startMs: Math.round(u.start * 1000), endMs: Math.round(u.end * 1000), confidence: u.confidence, lang: ch?.detected_language }));
    return { segments: segs.length ? segs.filter((s) => s.text) : text ? [{ text, lang: ch?.detected_language }] : [], text, durationMs: r.metadata?.duration ? Math.round(r.metadata.duration * 1000) : undefined };
  }

  async *synthesize(text: string, o: { voice?: string; model?: string; lang: string; signal?: AbortSignal }): AsyncIterable<Int16Array> {
    const q = new URLSearchParams({ model: o.voice ?? o.model ?? 'aura-2-thalia-en', encoding: 'linear16', sample_rate: '16000', container: 'none' });
    const stream = await this.http.stream('POST', `/v1/speak?${q.toString()}`, JSON.stringify({ text }), { headers: { 'content-type': 'application/json' }, timeoutMs: 20_000, signal: o.signal, maxBytes: 20 * 1024 * 1024 });
    yield* pcmFromStream(stream);
  }
}

/** Re-chunks a byte stream of s16le into Int16Array pieces (handles odd chunk boundaries). */
export async function* pcmFromStream(stream: AsyncIterable<Buffer>): AsyncIterable<Int16Array> {
  let carry: Buffer = Buffer.alloc(0);
  for await (const chunk of stream) {
    const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
    const even = buf.length - (buf.length % 2);
    carry = buf.subarray(even);
    if (even === 0) continue;
    const s = new Int16Array(even / 2);
    for (let i = 0; i < s.length; i++) s[i] = buf.readInt16LE(i * 2);
    yield s;
  }
}

