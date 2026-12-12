import { performance } from 'node:perf_hooks';
import { applyGainDb, encodeWav } from '../media/dsp';
import type { EngineSession, Leg } from '../media/media-engine';
import { FRAME_MS } from '../media/pacer';
import type { SegmentMsg, SessionStats, StageRun, TranslationRunConfig, UsageDeltaMsg, WorkerToMain } from '../media/protocol';
import { Vad } from '../media/vad';
import type { ProviderStages } from '../providers/adapters';
import { ProviderError } from '../providers/types';
import type { AiCapability } from '../contracts';
import { StageGuard } from './breaker';
import { stagesFromRef } from './stage-factory';
import { similarity } from './text-similarity';

interface Utterance { frames: Int16Array[]; endedAt: number; ms: number }

const MAX_QUEUED = 3;
const MAX_QUEUED_MS = 20_000;
const ECHO_WINDOW_MS = 5000;
const ECHO_SIMILARITY = 0.8;

/**
 * One direction: STT(src) -> translate(src->dst) -> TTS(dst) -> pacer of the other leg.
 * Isolation (ADR-38) comes from the bridge topology: this class only ever sees its own source leg, and
 * writes only to the destination leg, so synthesized speech cannot reach the other recognizer.
 */
class Direction {
  private readonly vad: Vad;
  private cur: Int16Array[] = [];
  private preroll: Int16Array[] = [];
  private speaking = false;
  private readonly queue: Utterance[] = [];
  private busy = false;
  private played: { text: string; at: number }[] = [];
  private firstFrameLatency: number | null = null;
  dropped = 0;
  readonly latencies: number[] = [];
  private origQ: Int16Array[] = [];
  lang: string | null;
  private detectTries = 0;
  private readonly guard = new StageGuard((p, c, ok, code) => this.host.provider?.(p, c, ok, code));

  constructor(
    private readonly name: 'caller' | 'agent',
    private readonly src: Leg,
    private readonly dst: Leg,
    private readonly srcLang: () => string | null,
    private readonly dstLang: () => string,
    private readonly run: TranslationRunConfig,
    private readonly host: { segment(s: SegmentMsg): void; usage(d: UsageDeltaMsg, p?: string): void; error(code: string, fatal: boolean, msg: string): void; setSrcLang?(l: string): void; provider?(providerId: string, capability: AiCapability, ok: boolean, code?: string): void },
    private readonly stages: (ref: StageRun['ref']) => ProviderStages,
    private readonly auto: { candidates: string[]; default: string; minConfidence: number } | null,
    private readonly endSilenceMs: number,
  ) {
    this.lang = srcLang();
    this.vad = new Vad({ endSilenceMs, raiseDb: () => (this.src.pacer.busy() ? 10 : 0) });
    src.onFrame((f) => this.onFrame(f));
    // The other party's original voice, mixed under the translation (ducked while translated speech plays).
    dst.pacer.setMixer(() => {
      const f = this.origQ.shift();
      if (!f) return null;
      if (run.originalGainDb <= -60) return null;
      const g = run.duck && dst.pacer.busy() ? -60 : run.originalGainDb;
      return g <= -60 ? null : applyGainDb(f, g);
    });
  }

  private onFrame(f: Int16Array): void {
    this.host.usage({ audio_in_ms: FRAME_MS });
    this.origQ.push(f);
    if (this.origQ.length > 5) this.origQ.shift();
    const ev = this.vad.push(f);
    if (this.speaking) this.cur.push(f);
    else {
      this.preroll.push(f);
      if (this.preroll.length > 12) this.preroll.shift();
    }
    if (ev === 'speech_start') {
      this.speaking = true;
      this.cur = [...this.preroll];
      this.preroll = [];
    } else if (ev === 'speech_end' && this.speaking) {
      this.speaking = false;
      const frames = this.cur;
      this.cur = [];
      if (frames.length * FRAME_MS < 250) return; // too short to be speech
      this.enqueue({ frames, endedAt: performance.now(), ms: frames.length * FRAME_MS });
    }
  }

  private enqueue(u: Utterance): void {
    this.queue.push(u);
    while (this.queue.length > MAX_QUEUED || this.queue.reduce((n, x) => n + x.ms, 0) > MAX_QUEUED_MS) {
      this.queue.shift();
      this.dropped++;
    }
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (let u = this.queue.shift(); u; u = this.queue.shift()) await this.process(u);
    } finally {
      this.busy = false;
    }
  }

  private async withFallback<T>(stage: StageRun, cap: AiCapability, fn: (st: ProviderStages, ref: StageRun['ref']) => Promise<T>): Promise<T> {
    const attempt = async (r: StageRun['ref']): Promise<T> => {
      try {
        const v = await fn(this.stages(r), r);
        this.guard.ok(r.providerId, cap);
        return v;
      } catch (e) {
        this.guard.fail(r.providerId, cap, e);
        throw e;
      }
    };
    // Two recent failures of the primary: use the fallback straight away (ADR-65).
    if (stage.fallback && !this.guard.allow(stage.ref.providerId, cap)) return attempt(stage.fallback);
    try {
      return await attempt(stage.ref);
    } catch (e) {
      if (e instanceof ProviderError && stage.fallback) return attempt(stage.fallback);
      throw e;
    }
  }

  private async process(u: Utterance): Promise<void> {
    try {
      const all = new Int16Array(u.frames.reduce((n, f) => n + f.length, 0));
      let o = 0;
      for (const f of u.frames) {
        all.set(f, o);
        o += f.length;
      }
      const known = this.lang;
      const stt = await this.withFallback(this.run.stt, 'stt', async (st, ref) => {
        if (!st.sttBatch) throw new ProviderError('bad_request', 'the speech-to-text provider cannot transcribe utterances');
        const r = await st.sttBatch.transcribe(encodeWav(all, 16000), { lang: known ?? undefined, model: ref.model });
        this.host.usage({ stt_ms: u.ms }, ref.providerId);
        return r;
      });
      const text = stt.text.trim();
      if (!text) return;
      // Echo guard: our own recent TTS text coming back through the other party's microphone.
      const now = performance.now();
      this.played = this.played.filter((p) => now - p.at < ECHO_WINDOW_MS);
      if (this.played.some((p) => similarity(text, p.text) >= ECHO_SIMILARITY)) return;
      const src = await this.resolveLang(text, stt.segments[0]?.lang);
      const dst = this.dstLang();
      if (src === dst) {
        this.host.segment({ speaker: this.name, text, lang: src, startMs: 0, endMs: u.ms, kind: 'stt' });
        return;
      }
      const tr = await this.withFallback(this.run.translate, 'translate', async (st, ref) => {
        if (!st.translate) throw new ProviderError('bad_request', 'the translation provider cannot translate');
        const r = await st.translate.translate(text, { source: src, target: dst, model: ref.model, glossary: ref.kind === 'google_translate' ? undefined : this.run.glossary });
        this.host.usage({ translate_chars: text.length, input_tokens: r.usage?.inputTokens, output_tokens: r.usage?.outputTokens }, ref.providerId);
        return r;
      });
      if (!tr.text) return;
      this.host.segment({ speaker: this.name, text, lang: src, translation: { lang: dst, text: tr.text }, startMs: 0, endMs: u.ms, kind: 'stt', confidence: undefined });
      const voice = this.run.voiceByLang[dst] ?? this.run.defaultVoice;
      this.firstFrameLatency = null;
      this.played.push({ text: tr.text, at: performance.now() });
      await this.withFallback(this.run.tts, 'tts', async (st, ref) => {
        if (!st.tts) throw new ProviderError('bad_request', 'the text-to-speech provider cannot synthesize');
        this.host.usage({ tts_chars: tr.text.length }, ref.providerId);
        this.dst.pacer.openStream(true);
        for await (const pcm of st.tts.synthesize(tr.text, { voice: voice || ref.voice, model: ref.model, lang: dst })) {
          if (this.firstFrameLatency === null) {
            this.firstFrameLatency = Math.round(performance.now() - u.endedAt);
            this.latencies.push(this.firstFrameLatency);
          }
          this.dst.pacer.enqueue(pcm);
          this.host.usage({ audio_out_ms: Math.round(pcm.length / 16) });
        }
        this.dst.pacer.finishPartial();
      });
      this.played[this.played.length - 1]!.at = performance.now();
    } catch (e) {
      this.host.error(e instanceof ProviderError ? e.code : 'translation_failed', true, e instanceof Error ? e.message : 'translation failed');
    }
  }

  /** Fixed languages return as is; auto mode detects, locks, and falls back to the default below minConfidence. */
  private async resolveLang(text: string, sttLang: string | undefined): Promise<string> {
    if (!this.auto || this.lang) return this.lang ?? this.auto?.default ?? 'en';
    this.detectTries++;
    const cands = this.auto.candidates;
    const norm = (l: string | undefined) => (l ? cands.find((c) => c === l || c.split('-')[0] === l.split('-')[0]) : undefined);
    let lang = norm(sttLang);
    let conf = lang ? 0.9 : 0;
    if (!lang) {
      const det = this.stages(this.run.translate.ref).translate?.detect;
      if (det) {
        try {
          const r = await det.call(this.stages(this.run.translate.ref).translate, text, cands);
          lang = norm(r.lang);
          conf = r.confidence;
        } catch {
          /* detection is best effort */
        }
      }
    }
    if (lang && conf >= this.auto.minConfidence) {
      this.lang = lang;
      this.host.setSrcLang?.(lang);
      return lang;
    }
    if (this.detectTries >= 3) {
      this.lang = this.auto.default;
      this.host.setSrcLang?.(this.auto.default);
    }
    return this.auto.default;
  }
}

/** Human-to-human translation inside the worker: two independent directions over two legs. */
export class TranslationSession implements EngineSession {
  private readonly dirs: Direction[] = [];
  private partyLang: string | null;
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private fatal = false;
  private readonly stageCache = new Map<string, ProviderStages>();
  detected: { lang: string | null } = { lang: null };

  constructor(
    private readonly key: string,
    private readonly legs: Leg[],
    private readonly cfg: TranslationRunConfig,
    private readonly emit: (m: WorkerToMain) => void,
  ) {
    this.partyLang = cfg.partyLanguage.mode === 'fixed' ? cfg.partyLanguage.lang : null;
  }

  private stage = (ref: StageRun['ref']): ProviderStages => {
    let s = this.stageCache.get(ref.providerId);
    if (!s) {
      s = stagesFromRef(ref, this.cfg.testing);
      this.stageCache.set(ref.providerId, s);
    }
    return s;
  };

  start(): void {
    const [partyLeg, agentLeg] = this.legs as [Leg, Leg];
    const auto = this.cfg.partyLanguage.mode === 'auto' ? this.cfg.partyLanguage : null;
    const host = (own: 'caller' | 'agent') => ({
      segment: (s: SegmentMsg) => this.emit({ t: 'segment', key: this.key, seg: s }),
      usage: (d: UsageDeltaMsg, providerId?: string) => this.emit({ t: 'usage', key: this.key, delta: d, providerId }),
      error: (code: string, fatal: boolean, message: string) => {
        if (fatal) {
          if (this.fatal) return;
          this.fatal = true;
        }
        this.emit({ t: 'error', key: this.key, code, fatal, message: message.slice(0, 300) });
      },
      provider: (providerId: string, capability: AiCapability, ok: boolean, code?: string) => this.emit({ t: 'provider', key: this.key, providerId, capability, ok, ...(code ? { code } : {}) }),
      setSrcLang: own === 'caller' ? (l: string) => (this.partyLang = l, this.detected.lang = l) : undefined,
    });
    const agentLang = () => this.cfg.agentLanguage;
    const partyLang = () => this.partyLang ?? auto?.default ?? 'en';
    const endSil = 700;
    // party speaks -> agent hears; agent speaks -> party hears
    this.dirs.push(new Direction('caller', partyLeg, agentLeg, () => this.partyLang, agentLang, this.cfg, host('caller'), this.stage, auto ? { candidates: auto.candidates, default: auto.default, minConfidence: auto.minConfidence } : null, endSil));
    this.dirs.push(new Direction('agent', agentLeg, partyLeg, () => this.cfg.agentLanguage, partyLang, this.cfg, host('agent'), this.stage, null, endSil));
    this.timer = setTimeout(() => this.emit({ t: 'limit', key: this.key, which: 'session_time' }), this.cfg.maxSessionSec * 1000);
    this.timer.unref();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    for (const l of this.legs) {
      l.pacer.setMixer(null);
      l.pacer.flush();
      l.pacer.closeStream();
      l.clearListeners();
    }
  }

  stats(): Partial<SessionStats> {
    return { latenciesMs: this.dirs.flatMap((d) => d.latencies), turns: this.dirs.reduce((n, d) => n + d.latencies.length, 0) };
  }
}
