import { performance } from 'node:perf_hooks';
import { encodeWav } from '../media/dsp';
import type { Leg } from '../media/media-engine';
import { FRAME_MS } from '../media/pacer';
import type { AiCapability } from '../contracts';
import type { CascadeRun, ProviderRef, SegmentMsg, Testing, UsageDeltaMsg } from '../media/protocol';
import { Vad } from '../media/vad';
import type { ProviderStages } from '../providers/adapters';
import { ProviderError, type ChatMessage, type SttLiveSession } from '../providers/types';
import { StageGuard } from './breaker';
import { stagesFromRef } from './stage-factory';
import { parseToolCall, toolSpecs, type ToolOutcome } from './tools';

export interface CascadeHost {
  segment(seg: SegmentMsg): void;
  usage(delta: UsageDeltaMsg, providerId?: string): void;
  tool(name: 'handover' | 'end_call', reason: string): void;
  error(code: string, fatal: boolean, message: string): void;
  limit(which: 'turns'): void;
  latency(ms: number): void;
  fallback(): void;
  /** Outcome of a provider stage call (circuit breaker reporting). */
  provider?(providerId: string, capability: AiCapability, ok: boolean, code?: string): void;
}

export interface CascadeConfig {
  run: CascadeRun;
  lang: string;
  instructions: string;
  greeting: string;
  turn: { endSilenceMs: number; bargeIn: boolean; bargeInMinMs: number; maxResponseSec: number };
  maxTurns: number;
  tools: { handover: boolean; endCall: boolean };
  temperature?: number;
  history?: ChatMessage[];
  testing?: Testing;
  llmModelDefault: Record<string, string>;
}

const MAX_HISTORY_TURNS = 20;
const MAX_HISTORY_CHARS = 24_000;

/** Splits streamed text into speakable sentences (`.?!।`, newline, or 120 characters at a space). */
export class SentenceSplitter {
  private buf = '';
  push(t: string): string[] {
    this.buf += t;
    const out: string[] = [];
    for (;;) {
      const m = /[.?!।]+(?=\s|$)|\n/.exec(this.buf);
      if (m && m.index + m[0].length <= this.buf.length && (m.index + m[0].length < this.buf.length || /[.?!।\n]$/.test(this.buf))) {
        const end = m.index + m[0].length;
        const s = this.buf.slice(0, end).trim();
        this.buf = this.buf.slice(end);
        if (s) out.push(s);
        continue;
      }
      if (this.buf.length > 120) {
        const i = this.buf.lastIndexOf(' ', 120);
        const cut = i > 20 ? i : 120;
        out.push(this.buf.slice(0, cut).trim());
        this.buf = this.buf.slice(cut);
        continue;
      }
      break;
    }
    return out;
  }
  flush(): string[] {
    const s = this.buf.trim();
    this.buf = '';
    return s ? [s] : [];
  }
}

type State = 'listening' | 'user_speaking' | 'thinking' | 'speaking';

/** STT -> LLM -> TTS agent with barge-in. States: LISTENING -> USER_SPEAKING -> THINKING -> SPEAKING -> LISTENING. */
export class CascadeAgent {
  state: State = 'listening';
  turns = 0;
  bargeIns = 0;
  fallbackUsed = false;
  readonly history: ChatMessage[] = [];
  readonly latencies: number[] = [];
  private readonly vad: Vad;
  private readonly preroll: Int16Array[] = [];
  private utterance: Int16Array[] = [];
  private live: SttLiveSession | null = null;
  private livePending: string[] = [];
  private turnEndAt = 0;
  private ac: AbortController | null = null;
  private bargeTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private sessionStart = performance.now();
  private spokenFull = '';
  private stages = new Map<string, ProviderStages>();
  private sttFallback = false;
  private readonly guard = new StageGuard((p, c, ok, code) => this.host.provider?.(p, c, ok, code));

  constructor(
    private readonly leg: Leg,
    private readonly cfg: CascadeConfig,
    private readonly host: CascadeHost,
  ) {
    this.vad = new Vad({ endSilenceMs: cfg.turn.endSilenceMs, raiseDb: () => (this.state === 'speaking' || this.state === 'thinking' ? 6 : 0) });
    if (cfg.history) this.history.push(...cfg.history);
  }

  private stage(ref: ProviderRef): ProviderStages {
    let s = this.stages.get(ref.providerId);
    if (!s) {
      s = stagesFromRef(ref, this.cfg.testing);
      this.stages.set(ref.providerId, s);
    }
    return s;
  }

  start(): void {
    this.openLive(this.cfg.run.stt.ref);
    this.leg.onFrame((f) => this.onFrame(f));
    if (this.cfg.greeting) void this.say(this.cfg.greeting);
  }

  stop(): void {
    this.stopped = true;
    this.ac?.abort();
    if (this.bargeTimer) clearTimeout(this.bargeTimer);
    this.live?.close();
    this.leg.pacer.flush();
    this.leg.pacer.closeStream();
  }

  private openLive(ref: ProviderRef): void {
    const st = this.stage(ref);
    if (!st.sttLive) return;
    this.live = st.sttLive.open({
      lang: this.cfg.lang,
      model: ref.model,
      endpointingMs: this.cfg.run.stt.endpointingMs ?? this.cfg.turn.endSilenceMs,
      onFinal: (r) => {
        this.guard.ok(ref.providerId, 'stt');
        this.livePending.push(r.text);
      },
      onError: (e) => {
        this.guard.fail(ref.providerId, 'stt', e);
        void this.sttFailed(e);
      },
      onClose: () => {
        this.live = null;
      },
    });
  }

  private async sttFailed(e: ProviderError): Promise<void> {
    const fb = this.cfg.run.stt.fallback;
    if (!this.sttFallback && fb) {
      this.sttFallback = true;
      this.markFallback();
      this.live?.close();
      this.live = null;
      this.openLive(fb);
      return;
    }
    this.host.error(e.code, true, e.message);
  }

  private markFallback(): void {
    if (!this.fallbackUsed) {
      this.fallbackUsed = true;
      this.host.fallback();
    }
  }

  // ------------------------------------------------------------------ audio in

  private onFrame(frame: Int16Array): void {
    if (this.stopped) return;
    this.host.usage({ audio_in_ms: FRAME_MS });
    this.live?.send(frame);
    if (this.live) this.host.usage({ stt_ms: FRAME_MS }, this.cfg.run.stt.ref.providerId);
    const ev = this.vad.push(frame);
    if (this.state === 'user_speaking') this.utterance.push(frame);
    else {
      this.preroll.push(frame);
      if (this.preroll.length > 15) this.preroll.shift();
    }
    if (ev === 'speech_start') this.onSpeechStart();
    else if (ev === 'speech_end') this.onSpeechEnd();
  }

  private onSpeechStart(): void {
    if (this.state === 'listening') {
      this.state = 'user_speaking';
      this.utterance = [...this.preroll];
      this.preroll.length = 0;
      return;
    }
    if ((this.state === 'thinking' || this.state === 'speaking') && this.cfg.turn.bargeIn) {
      if (this.bargeTimer) clearTimeout(this.bargeTimer);
      this.bargeTimer = setTimeout(() => {
        this.bargeTimer = null;
        if (this.vad.speaking && (this.state === 'thinking' || this.state === 'speaking')) this.bargeIn();
      }, this.cfg.turn.bargeInMinMs);
    }
  }

  private bargeIn(): void {
    this.bargeIns++;
    const played = this.leg.pacer.flush();
    this.ac?.abort();
    const spoken = this.spokenFull;
    if (spoken) this.recordAssistant(spoken, true, played);
    this.leg.pacer.closeStream();
    this.state = 'user_speaking';
    this.utterance = [...this.preroll];
    this.preroll.length = 0;
  }

  private onSpeechEnd(): void {
    if (this.bargeTimer) {
      clearTimeout(this.bargeTimer);
      this.bargeTimer = null;
    }
    if (this.state !== 'user_speaking') return;
    this.turnEndAt = performance.now();
    this.state = 'thinking';
    void this.finishUtterance();
  }

  private async finishUtterance(): Promise<void> {
    const frames = this.utterance;
    this.utterance = [];
    const durationMs = frames.length * FRAME_MS;
    let text = '';
    let lang: string | undefined;
    try {
      if (this.live) {
        await new Promise((r) => setTimeout(r, 250));
        text = this.livePending.splice(0).join(' ').trim();
      } else {
        const sttCfg = this.cfg.run.stt;
        // Two recent failures of the primary: go straight to the fallback instead of retrying the primary on every turn.
        if (!this.sttFallback && sttCfg.fallback && !this.guard.allow(sttCfg.ref.providerId, 'stt')) {
          this.sttFallback = true;
          this.markFallback();
        }
        const ref = this.sttFallback && sttCfg.fallback ? sttCfg.fallback : sttCfg.ref;
        const all = new Int16Array(frames.reduce((n, f) => n + f.length, 0));
        let o = 0;
        for (const f of frames) {
          all.set(f, o);
          o += f.length;
        }
        const st = this.stage(ref).sttBatch;
        if (!st) throw new ProviderError('bad_request', 'the speech-to-text provider cannot transcribe utterances');
        try {
          const r = await st.transcribe(encodeWav(all, 16000), { lang: this.cfg.lang, model: ref.model });
          this.guard.ok(ref.providerId, 'stt');
          text = r.text;
          lang = r.segments[0]?.lang;
        } catch (e) {
          this.guard.fail(ref.providerId, 'stt', e);
          const fb = this.cfg.run.stt.fallback;
          if (e instanceof ProviderError && fb && ref !== fb) {
            this.sttFallback = true;
            this.markFallback();
            const r = await this.stage(fb).sttBatch!.transcribe(encodeWav(all, 16000), { lang: this.cfg.lang, model: fb.model });
            text = r.text;
          } else throw e;
        }
        this.host.usage({ stt_ms: durationMs }, ref.providerId);
      }
    } catch (e) {
      this.host.error(e instanceof ProviderError ? e.code : 'stt_failed', true, e instanceof Error ? e.message : 'speech-to-text failed');
      return;
    }
    if (this.stopped) return;
    if (!text) {
      this.state = 'listening';
      return;
    }
    this.host.segment({ speaker: 'caller', text, lang, startMs: 0, endMs: durationMs, kind: 'stt' });
    await this.respondTo(text);
  }

  // ------------------------------------------------------------------ response

  private trimmedHistory(): ChatMessage[] {
    let h = this.history.slice(-MAX_HISTORY_TURNS * 2);
    let total = h.reduce((n, m) => n + m.content.length, 0);
    while (total > MAX_HISTORY_CHARS && h.length > 1) {
      total -= h[0]!.content.length;
      h = h.slice(1);
    }
    return h;
  }

  private recordAssistant(text: string, interrupted: boolean, playedMs: number): void {
    const t = text.trim();
    if (!t) return;
    this.history.push({ role: 'assistant', content: t });
    this.host.segment({ speaker: 'ai', text: t, lang: this.cfg.lang, startMs: 0, endMs: Math.round(playedMs), kind: 'ai_speech', interrupted, latencyMs: this.latencies[this.latencies.length - 1] });
    this.spokenFull = '';
  }

  private async respondTo(userText: string): Promise<void> {
    this.turns++;
    if (this.turns > this.cfg.maxTurns) {
      this.host.limit('turns');
      return;
    }
    this.history.push({ role: 'user', content: userText });
    await this.respond();
  }

  private async withLlm<T>(fn: (st: ProviderStages, ref: ProviderRef) => Promise<T>): Promise<T> {
    const { ref, fallback } = this.cfg.run.llm;
    const attempt = async (r: ProviderRef): Promise<T> => {
      try {
        const v = await fn(this.stage(r), r);
        this.guard.ok(r.providerId, 'llm');
        return v;
      } catch (e) {
        this.guard.fail(r.providerId, 'llm', e);
        throw e;
      }
    };
    if (fallback && !this.guard.allow(ref.providerId, 'llm')) {
      this.markFallback();
      return attempt(fallback);
    }
    try {
      return await attempt(ref);
    } catch (e) {
      if (e instanceof ProviderError && fallback && !this.ac?.signal.aborted) {
        this.markFallback();
        return attempt(fallback);
      }
      throw e;
    }
  }

  private async respond(): Promise<void> {
    const ac = new AbortController();
    this.ac = ac;
    const cap = setTimeout(() => ac.abort(), this.cfg.turn.maxResponseSec * 1000);
    cap.unref();
    this.spokenFull = '';
    const q: string[] = [];
    let llmDone = false;
    let wake: (() => void) | null = null;
    const poke = () => {
      const w = wake;
      wake = null;
      w?.();
    };
    let tool: ToolOutcome = null;
    let produced = '';
    let firstAudioAt = 0;
    let playedAny = false;
    const splitter = new SentenceSplitter();
    const messages: ChatMessage[] = [{ role: 'system', content: this.cfg.instructions }, ...this.trimmedHistory()];
    const producer = (async () => {
      try {
        await this.withLlm(async (st, ref) => {
          if (!st.llm) throw new ProviderError('bad_request', 'the language-model provider cannot chat');
          const model = ref.model ?? this.cfg.llmModelDefault[ref.kind] ?? '';
          for await (const c of st.llm.chat(messages, { model, temperature: this.cfg.temperature, tools: toolSpecs(this.cfg.tools), signal: ac.signal, maxTokens: 400 })) {
            if ('text' in c) {
              produced += c.text;
              for (const s of splitter.push(c.text)) q.push(s);
              poke();
            } else if ('tool' in c) tool = parseToolCall(c.tool.name, c.tool.args, this.cfg.tools) ?? tool;
            else this.host.usage({ input_tokens: c.usage.inputTokens, output_tokens: c.usage.outputTokens }, ref.providerId);
          }
        });
        for (const s of splitter.flush()) q.push(s);
      } catch (e) {
        if (!ac.signal.aborted) this.host.error(e instanceof ProviderError ? e.code : 'llm_failed', true, e instanceof Error ? e.message : 'language model failed');
      } finally {
        llmDone = true;
        poke();
      }
    })();
    const consumer = (async () => {
      for (;;) {
        if (ac.signal.aborted) return;
        const s = q.shift();
        if (s === undefined) {
          if (llmDone) return;
          await new Promise<void>((r) => (wake = r));
          continue;
        }
        try {
          await this.speakSentence(s, ac.signal, () => {
            if (!playedAny) {
              playedAny = true;
              firstAudioAt = performance.now();
              const ms = Math.round(firstAudioAt - this.turnEndAt);
              this.latencies.push(ms);
              this.host.latency(ms);
              this.state = 'speaking';
            }
          });
          this.spokenFull += (this.spokenFull ? ' ' : '') + s;
        } catch (e) {
          if (!ac.signal.aborted) {
            this.host.error(e instanceof ProviderError ? e.code : 'tts_failed', true, e instanceof Error ? e.message : 'text-to-speech failed');
            ac.abort();
          }
          return;
        }
      }
    })();
    await Promise.all([producer, consumer]);
    clearTimeout(cap);
    if (this.ac === ac) this.ac = null;
    if (ac.signal.aborted && this.state !== 'thinking' && this.state !== 'speaking') return; // barge-in handled it
    if (!ac.signal.aborted) {
      await this.drain();
      if (this.stopped) return;
      this.leg.pacer.closeStream();
      if (this.spokenFull) this.recordAssistant(this.spokenFull, false, this.leg.pacer.playedFrames * FRAME_MS);
      else if (produced.trim() && !playedAny) this.recordAssistant(produced, false, 0);
      this.state = 'listening';
      const t = tool as ToolOutcome;
      if (t) this.host.tool(t.name, t.reason);
    } else {
      this.leg.pacer.closeStream();
      if (this.state === 'thinking' || this.state === 'speaking') this.state = 'listening';
    }
  }

  private async speakSentence(text: string, signal: AbortSignal, onFirst: () => void): Promise<void> {
    const { ref, fallback, voice } = this.cfg.run.tts;
    const run = async (r: ProviderRef, v: string | undefined) => {
      const tts = this.stage(r).tts;
      if (!tts) throw new ProviderError('bad_request', 'the text-to-speech provider cannot synthesize');
      this.host.usage({ tts_chars: text.length }, r.providerId);
      let first = true;
      for await (const pcm of tts.synthesize(text, { voice: v ?? r.voice, model: r.model, lang: this.cfg.lang, signal })) {
        if (signal.aborted) return;
        if (first) {
          first = false;
          this.leg.pacer.openStream();
          onFirst();
        }
        this.leg.pacer.enqueue(pcm);
        this.host.usage({ audio_out_ms: Math.round(pcm.length / 16) });
      }
      this.leg.pacer.finishPartial();
    };
    const attempt = async (r: ProviderRef, v: string | undefined) => {
      try {
        await run(r, v);
        if (!signal.aborted) this.guard.ok(r.providerId, 'tts');
      } catch (e) {
        if (!signal.aborted) this.guard.fail(r.providerId, 'tts', e);
        throw e;
      }
    };
    if (fallback && !this.guard.allow(ref.providerId, 'tts')) {
      this.markFallback();
      await attempt(fallback, this.cfg.run.tts.fallback?.voice);
      return;
    }
    try {
      await attempt(ref, voice);
    } catch (e) {
      if (e instanceof ProviderError && fallback && !signal.aborted) {
        this.markFallback();
        await attempt(fallback, this.cfg.run.tts.fallback?.voice);
      } else throw e;
    }
  }

  private async drain(): Promise<void> {
    const t0 = performance.now();
    while ((this.leg.pacer.busy() || this.leg.pacer.queuedMs() > 0) && !this.stopped && performance.now() - t0 < 60_000) {
      if (this.state === 'user_speaking') return;
      await new Promise((r) => setTimeout(r, 20));
    }
    await new Promise((r) => setTimeout(r, 80));
  }

  /** Speaks fixed text (the greeting) and records it. */
  async say(text: string): Promise<void> {
    if (this.stopped) return;
    const ac = new AbortController();
    this.ac = ac;
    this.state = 'speaking';
    this.turnEndAt = performance.now();
    try {
      await this.speakSentence(text, ac.signal, () => undefined);
      await this.drain();
      this.leg.pacer.closeStream();
      if (!ac.signal.aborted) this.recordAssistant(text, false, this.leg.pacer.playedFrames * FRAME_MS);
    } catch (e) {
      if (!ac.signal.aborted) this.host.error(e instanceof ProviderError ? e.code : 'tts_failed', true, e instanceof Error ? e.message : 'text-to-speech failed');
    } finally {
      if (this.ac === ac) this.ac = null;
      if (this.state === 'speaking') this.state = 'listening';
    }
  }

  elapsedMs(): number {
    return performance.now() - this.sessionStart;
  }
}
