import { performance } from 'node:perf_hooks';
import { StreamResampler } from '../media/dsp';
import type { EngineSession, Leg } from '../media/media-engine';
import { FRAME_MS } from '../media/pacer';
import type { AgentRunConfig, CascadeRun, SegmentMsg, SessionStats, UsageDeltaMsg, WorkerToMain } from '../media/protocol';
import { ProviderError, type ChatMessage } from '../providers/types';
import { StageGuard } from './breaker';
import { CascadeAgent, type CascadeConfig, type CascadeHost } from './cascade';
import { OpenAiRealtime } from './realtime';
import { httpFromRef } from './stage-factory';
import { parseToolCall, toolSpecs } from './tools';

const LLM_DEFAULT_MODELS: Record<string, string> = { openai: 'gpt-4o-mini', google_gemini: 'gemini-2.5-flash' };

/** One AI agent call inside the media worker: realtime or cascade, with limits, tools and provider fallback. */
export class AgentSession implements EngineSession {
  private cascade: CascadeAgent | null = null;
  private rt: OpenAiRealtime | null = null;
  private stopped = false;
  private limitTimer: NodeJS.Timeout | null = null;
  private watch: NodeJS.Timeout | null = null;
  private fatal = false;
  private audioInMs = 0;
  private tokens = 0;
  private ttsChars = 0;
  private turns = 0;
  private readonly latencies: number[] = [];
  private bargeIns = 0;
  private fallbackUsed = false;
  private usedAudioMs = 0;
  private readonly history: ChatMessage[];
  private readonly up = new StreamResampler(16000, 24000);
  private readonly down = new StreamResampler(24000, 16000);
  private batch: Int16Array[] = [];
  private batchMs = 0;
  private speechStoppedAt = 0;
  private currentItem = '';
  private responding = false;
  private pendingTool: { name: 'handover' | 'end_call'; reason: string } | null = null;
  private firstDeltaThisTurn = true;
  private aiText: string[] = [];
  private readonly rtGuard = new StageGuard((p, c, ok, code) => this.emit({ t: 'provider', key: this.key, providerId: p, capability: c, ok, ...(code ? { code } : {}) }));

  constructor(
    private readonly key: string,
    private readonly leg: Leg,
    private readonly cfg: AgentRunConfig,
    private readonly emit: (m: WorkerToMain) => void,
  ) {
    this.history = [...(cfg.history ?? [])];
  }

  start(): void {
    this.limitTimer = setTimeout(() => this.limit('session_time'), this.cfg.limits.maxSessionSec * 1000);
    this.limitTimer.unref();
    this.watch = setInterval(() => this.checkDaily(), 5000);
    this.watch.unref();
    if (this.cfg.pipeline.type === 'realtime') void this.startRealtime();
    else this.startCascade(this.cfg.pipeline);
  }

  private host(): CascadeHost {
    return {
      segment: (s) => this.segment(s),
      usage: (d, p) => this.usage(d, p),
      tool: (name, reason) => this.emit({ t: 'tool', key: this.key, name, reason }),
      error: (code, fatal, message) => this.error(code, fatal, message),
      limit: (w) => this.limit(w),
      latency: (ms) => this.latencies.push(ms),
      fallback: () => {
        this.fallbackUsed = true;
      },
      provider: (providerId, capability, ok, code) => this.emit({ t: 'provider', key: this.key, providerId, capability, ok, ...(code ? { code } : {}) }),
    };
  }

  private startCascade(run: CascadeRun, history?: ChatMessage[]): void {
    this.cascade = new CascadeAgent(this.leg, this.cascadeConfig(run, history), this.host());
    this.cascade.start();
  }

  private cascadeConfig(run: CascadeRun, history?: ChatMessage[]): CascadeConfig {
    return {
      run: { stt: run.stt, llm: run.llm, tts: run.tts },
      lang: this.cfg.lang,
      instructions: this.cfg.instructions,
      greeting: history ? '' : this.cfg.greeting,
      turn: this.cfg.turn,
      maxTurns: this.cfg.limits.maxTurns,
      tools: this.cfg.tools,
      temperature: this.cfg.temperature,
      history: history ?? this.cfg.history,
      testing: this.cfg.testing,
      llmModelDefault: LLM_DEFAULT_MODELS,
    };
  }

  // ------------------------------------------------------------------ realtime

  private async startRealtime(): Promise<void> {
    const p = this.cfg.pipeline;
    if (p.type !== 'realtime') return;
    const http = httpFromRef(p.ref, this.cfg.testing);
    this.rt = new OpenAiRealtime(
      http,
      { model: p.ref.model ?? 'gpt-realtime', voice: p.voice ?? p.ref.voice ?? 'alloy', instructions: this.cfg.instructions, tools: toolSpecs(this.cfg.tools), endSilenceMs: this.cfg.turn.endSilenceMs, temperature: this.cfg.temperature },
      {
        onAudio: (pcm24, item) => this.rtAudio(pcm24, item),
        onSpeechStarted: () => this.rtSpeechStarted(),
        onSpeechStopped: () => {
          this.speechStoppedAt = performance.now();
          this.firstDeltaThisTurn = true;
        },
        onUserTranscript: (text) => {
          if (!text) return;
          this.turns++;
          this.segment({ speaker: 'caller', text, lang: this.cfg.lang, startMs: 0, endMs: 0, kind: 'stt' });
          this.history.push({ role: 'user', content: text });
          if (this.turns > this.cfg.limits.maxTurns) this.limit('turns');
        },
        onAssistantTranscript: (text) => {
          if (!text) return;
          this.history.push({ role: 'assistant', content: text });
          this.segment({ speaker: 'ai', text, lang: this.cfg.lang, startMs: 0, endMs: 0, kind: 'ai_speech', latencyMs: this.latencies[this.latencies.length - 1] });
        },
        onToolCall: (name, args) => {
          const t = parseToolCall(name, args, this.cfg.tools);
          if (t) this.pendingTool = t;
        },
        onResponseDone: (u) => {
          this.responding = false;
          this.rtGuard.ok(p.ref.providerId, 'realtime');
          this.usage({ input_tokens: u.inputTokens, output_tokens: u.outputTokens }, p.ref.providerId);
          if (this.pendingTool) {
            const t = this.pendingTool;
            this.pendingTool = null;
            void this.afterDrain(() => this.emit({ t: 'tool', key: this.key, name: t.name, reason: t.reason }));
          }
        },
        onError: (e) => void this.realtimeFailed(e),
        onClose: () => {
          if (!this.stopped && !this.fatal) void this.realtimeFailed(new ProviderError('unreachable', 'the provider connection closed'));
        },
      },
    );
    try {
      await this.rt.connect();
    } catch (e) {
      await this.realtimeFailed(e instanceof ProviderError ? e : new ProviderError('unreachable', 'cannot reach the provider'));
      return;
    }
    this.leg.onFrame((f) => this.rtFrame(f));
    if (this.cfg.greeting) this.rt.say(this.cfg.greeting);
  }

  private rtFrame(f: Int16Array): void {
    if (this.stopped || !this.rt) return;
    this.usage({ audio_in_ms: FRAME_MS });
    this.batch.push(this.up.push(f));
    this.batchMs += FRAME_MS;
    if (this.batchMs >= 100) {
      const all = new Int16Array(this.batch.reduce((n, b) => n + b.length, 0));
      let o = 0;
      for (const b of this.batch) {
        all.set(b, o);
        o += b.length;
      }
      this.batch = [];
      this.batchMs = 0;
      this.rt.appendAudio(all);
    }
  }

  private rtAudio(pcm24: Int16Array, item: string): void {
    if (item) this.currentItem = item;
    if (this.firstDeltaThisTurn && this.speechStoppedAt) {
      this.firstDeltaThisTurn = false;
      this.latencies.push(Math.round(performance.now() - this.speechStoppedAt));
    }
    this.responding = true;
    this.leg.pacer.openStream();
    const pcm = this.down.push(pcm24);
    this.leg.pacer.enqueue(pcm);
    this.usage({ audio_out_ms: Math.round(pcm.length / 16) });
  }

  private rtSpeechStarted(): void {
    if (!this.cfg.turn.bargeIn) return;
    if (this.leg.pacer.busy() || this.responding) {
      this.bargeIns++;
      const played = this.leg.pacer.flush();
      this.rt?.cancel();
      this.rt?.truncate(this.currentItem, played);
      this.responding = false;
      this.leg.pacer.closeStream();
    }
  }

  private async afterDrain(fn: () => void): Promise<void> {
    const t0 = performance.now();
    while (this.leg.pacer.busy() && performance.now() - t0 < 10_000 && !this.stopped) await new Promise((r) => setTimeout(r, 40));
    await new Promise((r) => setTimeout(r, 200));
    if (!this.stopped) fn();
  }

  private async realtimeFailed(e: ProviderError): Promise<void> {
    if (this.stopped || this.fatal) return;
    const p = this.cfg.pipeline;
    this.rt?.close();
    this.rt = null;
    this.leg.clearListeners();
    if (p.type === 'realtime') this.rtGuard.fail(p.ref.providerId, 'realtime', e);
    if (p.type === 'realtime' && p.cascadeFallback && !this.cascade) {
      this.fallbackUsed = true;
      this.leg.pacer.flush();
      this.startCascade(p.cascadeFallback, this.history.slice(-40));
      return;
    }
    this.error(e.code, true, e.message);
  }

  // ------------------------------------------------------------------ shared

  private segment(s: SegmentMsg): void {
    this.emit({ t: 'segment', key: this.key, seg: s });
  }

  private usage(d: UsageDeltaMsg, providerId?: string): void {
    if (d.audio_in_ms) this.audioInMs += d.audio_in_ms;
    if (d.audio_out_ms) this.usedAudioMs += d.audio_out_ms;
    this.tokens += (d.input_tokens ?? 0) + (d.output_tokens ?? 0);
    this.ttsChars += d.tts_chars ?? 0;
    this.emit({ t: 'usage', key: this.key, delta: d, providerId });
  }

  private error(code: string, fatal: boolean, message: string): void {
    if (fatal) {
      if (this.fatal) return;
      this.fatal = true;
    }
    this.emit({ t: 'error', key: this.key, code, fatal, message: message.slice(0, 300) });
  }

  private limit(which: 'session_time' | 'turns' | 'budget' | 'daily'): void {
    if (this.stopped) return;
    this.emit({ t: 'limit', key: this.key, which });
  }

  private checkDaily(): void {
    const d = this.cfg.daily;
    if (!d) return;
    if (d.audioMinutes !== undefined && (this.audioInMs + this.usedAudioMs) / 60_000 > d.audioMinutes) return this.limit('daily');
    if (d.tokens !== undefined && this.tokens > d.tokens) return this.limit('daily');
    if (d.ttsChars !== undefined && this.ttsChars > d.ttsChars) return this.limit('daily');
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.limitTimer) clearTimeout(this.limitTimer);
    if (this.watch) clearInterval(this.watch);
    this.cascade?.stop();
    this.rt?.close();
    this.leg.pacer.flush();
    this.leg.pacer.closeStream();
  }

  stats(): Partial<SessionStats> {
    return { turns: this.turns + (this.cascade?.turns ?? 0), latenciesMs: [...this.latencies, ...(this.cascade?.latencies ?? [])], fallbackUsed: this.fallbackUsed || (this.cascade?.fallbackUsed ?? false), bargeIns: this.bargeIns + (this.cascade?.bargeIns ?? 0) };
  }
}
