import type WebSocket from 'ws';
import type { ProviderHttp } from '../providers/http';
import { ProviderError, type ToolSpec } from '../providers/types';

/**
 * OpenAI Realtime (GA) client. Wire format (the only place it lives):
 *   WS /v1/realtime?model=M with the key in the Authorization header.
 *   client: session.update, input_audio_buffer.append, response.create, response.cancel, conversation.item.truncate, conversation.item.create
 *   server: session.created/updated, input_audio_buffer.speech_started/stopped, response.output_audio.delta,
 *           response.output_audio_transcript.delta/done, conversation.item.input_audio_transcription.completed,
 *           response.function_call_arguments.done, response.done (usage), error
 */
export interface RealtimeHandlers {
  onAudio(pcm24k: Int16Array, itemId: string): void;
  onSpeechStarted(): void;
  onSpeechStopped(): void;
  onUserTranscript(text: string): void;
  onAssistantTranscript(text: string, itemId: string): void;
  onToolCall(name: string, args: string, callId: string): void;
  onResponseDone(usage: { inputTokens: number; outputTokens: number }): void;
  onError(e: ProviderError): void;
  onClose(): void;
}

export interface RealtimeOptions {
  model: string;
  voice: string;
  instructions: string;
  tools: ToolSpec[];
  endSilenceMs: number;
  temperature?: number;
  sttModel?: string;
}

export class OpenAiRealtime {
  private ws: WebSocket | null = null;
  private ready: Promise<void> | null = null;
  private closed = false;

  constructor(
    private readonly http: ProviderHttp,
    private readonly o: RealtimeOptions,
    private readonly h: RealtimeHandlers,
  ) {}

  connect(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      const ws = this.http.ws(`/v1/realtime?model=${encodeURIComponent(this.o.model)}`);
      this.ws = ws;
      let settled = false;
      const fail = (e: ProviderError) => {
        if (!settled) {
          settled = true;
          reject(e);
        } else this.h.onError(e);
      };
      ws.on('unexpected-response', (_req, res) => {
        const st = res.statusCode ?? 0;
        fail(st === 401 || st === 403 ? new ProviderError('auth_failed', `the provider rejected the API key (${st})`, st) : st === 404 ? new ProviderError('model_not_found', 'realtime model not found', st) : st === 429 ? new ProviderError('rate_limited', 'rate limited', st) : new ProviderError('unavailable', `provider handshake failed (${st})`, st));
      });
      ws.on('error', () => fail(new ProviderError('unreachable', 'cannot reach the provider')));
      ws.on('open', () => {
        this.send({
          type: 'session.update',
          session: {
            type: 'realtime',
            model: this.o.model,
            instructions: this.o.instructions,
            output_modalities: ['audio'],
            audio: {
              input: { format: { type: 'audio/pcm', rate: 24000 }, turn_detection: { type: 'server_vad', silence_duration_ms: this.o.endSilenceMs, create_response: true, interrupt_response: false }, transcription: { model: this.o.sttModel ?? 'gpt-4o-mini-transcribe' } },
              output: { format: { type: 'audio/pcm', rate: 24000 }, voice: this.o.voice },
            },
            tools: this.o.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters })),
            tool_choice: this.o.tools.length ? 'auto' : 'none',
          },
        });
      });
      ws.on('message', (data) => {
        let j: Record<string, unknown>;
        try {
          j = JSON.parse(data.toString()) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = String(j.type ?? '');
        if (type === 'session.updated' && !settled) {
          settled = true;
          resolve();
          return;
        }
        this.dispatch(type, j);
      });
      ws.on('close', () => {
        if (!settled) {
          settled = true;
          reject(new ProviderError('unreachable', 'the provider closed the connection'));
        }
        if (!this.closed) this.h.onClose();
      });
    });
    return this.ready;
  }

  private dispatch(type: string, j: Record<string, unknown>): void {
    switch (type) {
      case 'input_audio_buffer.speech_started':
        return this.h.onSpeechStarted();
      case 'input_audio_buffer.speech_stopped':
        return this.h.onSpeechStopped();
      case 'response.output_audio.delta':
      case 'response.audio.delta': {
        const b = Buffer.from(String(j.delta ?? ''), 'base64');
        const s = new Int16Array(b.length >> 1);
        for (let i = 0; i < s.length; i++) s[i] = b.readInt16LE(i * 2);
        return this.h.onAudio(s, String(j.item_id ?? ''));
      }
      case 'conversation.item.input_audio_transcription.completed':
        return this.h.onUserTranscript(String(j.transcript ?? '').trim());
      case 'response.output_audio_transcript.done':
      case 'response.audio_transcript.done':
        return this.h.onAssistantTranscript(String(j.transcript ?? '').trim(), String(j.item_id ?? ''));
      case 'response.function_call_arguments.done':
        return this.h.onToolCall(String(j.name ?? ''), String(j.arguments ?? '{}'), String(j.call_id ?? ''));
      case 'response.done': {
        const u = ((j.response as { usage?: { input_tokens?: number; output_tokens?: number } } | undefined)?.usage) ?? {};
        return this.h.onResponseDone({ inputTokens: u.input_tokens ?? 0, outputTokens: u.output_tokens ?? 0 });
      }
      case 'error': {
        const e = (j.error ?? {}) as { code?: string; message?: string };
        const code = e.code ?? '';
        return this.h.onError(new ProviderError(/auth|invalid_api_key/.test(code) ? 'auth_failed' : /rate/.test(code) ? 'rate_limited' : /model/.test(code) ? 'model_not_found' : 'bad_request', String(e.message ?? 'provider error').slice(0, 200)));
      }
    }
  }

  private send(o: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(o));
  }

  appendAudio(pcm24k: Int16Array): void {
    const b = Buffer.alloc(pcm24k.length * 2);
    for (let i = 0; i < pcm24k.length; i++) b.writeInt16LE(pcm24k[i]!, i * 2);
    this.send({ type: 'input_audio_buffer.append', audio: b.toString('base64') });
  }
  /** The model speaks exactly this text. */
  say(text: string): void {
    this.send({ type: 'response.create', response: { instructions: `Say exactly the following to the caller and nothing else: ${JSON.stringify(text)}` } });
  }
  cancel(): void {
    this.send({ type: 'response.cancel' });
  }
  truncate(itemId: string, audioEndMs: number): void {
    if (itemId) this.send({ type: 'conversation.item.truncate', item_id: itemId, content_index: 0, audio_end_ms: Math.max(0, Math.round(audioEndMs)) });
  }
  toolResult(callId: string, output: string): void {
    this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output } });
  }
  close(): void {
    this.closed = true;
    try {
      this.ws?.close();
    } catch {
      /* closed */
    }
  }
}
