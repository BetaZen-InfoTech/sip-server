import type { Store } from '../../database/mongo';
import type { AuditLog } from '../../security/audit-log';
import type { PromptStore, VoiceCallEventType, VoiceHost } from '../../voice/contracts';
import type { AgentService, LoadedAgent } from '../agent.service';
import type { DisclosureService } from '../disclosure.service';
import type { AiCapability } from '../contracts';
import { aiCol } from '../db';
import { liveTranscriptPolicy, type LiveTranscriptDecision } from '../transcript-policy';
import type { RecordingDoc } from '../../telephony/call-model';
import { AiError } from '../errors';
import type { MediaHost } from '../media/media-host';
import type { ProviderRef, SegmentMsg, StageRun } from '../media/protocol';
import type { AppAiPolicyService, AppAiPolicy } from '../policy.service';
import type { ProviderService } from '../provider.service';
import type { AiSettingsService } from '../settings.service';
import type { TranscriptDoc, TranscriptService } from '../transcripts.service';
import type { UsageService } from '../usage.service';

/** The parts of CallRuntime the modes use after a call handle is gone (keeps tests able to supply a small fake). */
export interface RuntimeEvents {
  appendEvent(sessionId: string, type: VoiceCallEventType, data?: Record<string, string | number | boolean | null>): Promise<void>;
}

/** The part of RecordingService the translation mode uses (consent gating lives in the service). */
export interface TrackRecorder {
  startTrack(sessionId: string, t: { channelId: string; role: 'original' | 'translated'; party: 'party' | 'agent'; lang: string | null }): Promise<unknown | null>;
  stopTracks(sessionId: string): Promise<void>;
}

/** 0.9.0 (design D7): workstation AI / translation session limits (the Bizenly capacity gate). */
export interface AiCapacityGate {
  admitAi(input: { id: string; kind: 'ai' | 'translation'; appId: string | null; tenantId: string | null }): Promise<{ ok: true } | { ok: false; limit: string; reason: string }>;
  releaseAi(id: string, kind: 'ai' | 'translation'): Promise<void>;
}

/**
 * D7: takes the workstation's AI / translation session slot (keyed by the call session) after the in-process reservation
 * `res`. Refused: `res` is released and ai_capacity (429) thrown. The returned reservation gives both back. Without a
 * gate, or for a call without an application tenant, `res` is returned unchanged; a gate failure never blocks a session.
 */
export async function admitWorkstationSession(d: ModeDeps, kind: 'ai' | 'translation', info: { sessionId: string; appId: string | null; tenantId: string | null }, res: { release(): void }): Promise<{ release(): void }> {
  const gate = d.capacityGate;
  if (!gate || !info.appId || !info.tenantId) return res;
  let r: Awaited<ReturnType<AiCapacityGate['admitAi']>>;
  try {
    r = await gate.admitAi({ id: info.sessionId, kind, appId: info.appId, tenantId: info.tenantId });
  } catch (e) {
    d.log('warn', `workstation session admission failed, session admitted: ${String(e).slice(0, 120)}`);
    return res;
  }
  if (!r.ok) {
    res.release();
    throw new AiError('ai_capacity', r.reason);
  }
  let released = false;
  return {
    release: () => {
      res.release();
      if (released) return;
      released = true;
      void gate.releaseAi(info.sessionId, kind).catch((e) => d.log('warn', `workstation session release failed: ${String(e).slice(0, 120)}`));
    },
  };
}

export interface ModeDeps {
  store: Store;
  audit: AuditLog;
  now: () => Date;
  settings: AiSettingsService;
  providers: ProviderService;
  agents: AgentService;
  disclosure?: DisclosureService;
  usage: UsageService;
  policies: AppAiPolicyService;
  transcripts: TranscriptService;
  media: MediaHost;
  voiceHost: VoiceHost;
  prompts: PromptStore;
  runtime: RuntimeEvents;
  /** AI-06: separate original and translated audio tracks of a translated call. Absent: no tracks are recorded. */
  recordings?: TrackRecorder;
  testing?: { origins?: Partial<Record<string, string>>; ca?: string };
  log: (level: 'warn' | 'error', msg: string) => void;
  /** 0.9.0 (D7): workstation AI / translation session limits. Absent: no change. Set once by AiModuleImpl.setCapacityGate. */
  capacityGate?: AiCapacityGate;
}

/** Persists transcript segments in order without blocking the audio path. */
export class SegmentSink {
  private seq = 0;
  private chain: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly transcripts: TranscriptService,
    private readonly t: Pick<TranscriptDoc, '_id' | 'call_session_id' | 'expires_at'>,
    private readonly log: ModeDeps['log'],
  ) {}
  push(m: SegmentMsg): void {
    const n = this.seq++;
    this.chain = this.chain.then(() => this.transcripts.append(this.t, n, m)).catch((e) => this.log('warn', `transcript segment lost: ${String(e).slice(0, 120)}`));
  }
  get count(): number {
    return Math.min(this.seq, 2000);
  }
  async drain(): Promise<void> {
    await this.chain;
  }
}

/** What the modes need from a transcript sink; the null sink drops everything (no transcript is stored). */
export interface SegmentSinkLike {
  push(m: SegmentMsg): void;
  readonly count: number;
  drain(): Promise<void>;
}
export class NullSegmentSink implements SegmentSinkLike {
  push(_m: SegmentMsg): void {
    void _m;
  }
  get count(): number {
    return 0;
  }
  async drain(): Promise<void> {
    /* nothing is stored */
  }
}

/** Decides whether the live transcript of a session is stored (transcription mode, recording consent, application permission). */
export async function decideLiveTranscript(d: ModeDeps, sessionId: string, policy: AppAiPolicy | null): Promise<LiveTranscriptDecision> {
  const s = await d.settings.get();
  const rec = await aiCol<RecordingDoc>(d.store, 'recordings').findOne({ session_id: sessionId }, { sort: { started_at: -1 } }).catch(() => null);
  const legacy = s.transcription.legacyLiveTranscripts === true && s.transcription.mode === 'off';
  return liveTranscriptPolicy({
    mode: legacy ? 'auto' : s.transcription.mode,
    recordingConsent: rec?.consent ? { required: rec.consent.required === true, announced: rec.consent.announced === true } : null,
    appTranscriptsAllowed: policy && !legacy ? policy.transcriptsAccess : null,
  });
}

/**
 * Circuit breaker at session start (ADR-65): a primary whose circuit is open is replaced by its fallback; with no
 * usable fallback the start is refused and the existing provider-failure handling (handover or hang-up) takes over.
 */
export function applyCircuit(d: ModeDeps, run: StageRun, cap: AiCapability): StageRun {
  if (!d.providers.isOpen(run.ref.providerId, cap)) return run;
  if (run.fallback && !d.providers.isOpen(run.fallback.providerId, cap)) return { ...run, ref: run.fallback, fallback: null };
  throw new AiError('provider_error', 'the provider is temporarily unavailable (circuit open)', { code: 'circuit_open', capability: cap });
}

/** An application's agent may only run with owner-approved disclosure wording (ADR-65). Owner agents and test drafts are exempt. */
export async function assertDisclosureApproved(d: ModeDeps, loaded: LoadedAgent): Promise<void> {
  if (loaded.version === 'draft' || loaded.doc.app_id === null || loaded.disclosureTemplate || !d.disclosure) return;
  if ((await d.disclosure.settings()).requireTemplateForApps) throw new AiError('disclosure_not_approved', 'this agent version does not use an owner-approved disclosure template; publish it again with one');
}

/** Decrypts a provider's key into a ProviderRef after the typed checks of ProviderService.resolve. */
export async function buildRef(d: ModeDeps, cap: AiCapability, providerId: string, appId: string | null, o: { model?: string; voice?: string } = {}): Promise<ProviderRef> {
  const doc = await d.providers.resolve(cap, providerId, appId);
  return { providerId, kind: doc.kind, apiKey: await d.providers.keyFor(providerId), model: o.model ?? doc.models[cap === 'realtime' ? 'realtime' : cap], voice: o.voice ?? doc.default_voice ?? undefined, ...(doc.endpoint_host ? { host: doc.endpoint_host } : {}) };
}

/** Application rules shared by agents and translators. Owner calls (no app) skip them. */
export async function assertAppAllowed(d: ModeDeps, appId: string | null, agent: { id: string; appId: string | null }, origin: string): Promise<AppAiPolicy | null> {
  if (!appId) return null;
  const p = await d.policies.get(appId);
  if (!p.enabled) throw new AiError('ai_disabled', 'AI is not enabled for this application');
  if (agent.appId !== appId && !p.allowedAgentIds.includes(agent.id)) throw new AiError('target_not_allowed', 'this agent is not available to the application');
  if (origin === 'outbound' && !p.outboundAiAllowed) throw new AiError('ai_budget_exceeded', 'outbound AI calls are not allowed for this application');
  return p;
}

export interface DailyCaps { audioMinutes?: number; tokens?: number; ttsChars?: number; translateChars?: number }

/** Remaining daily allowance for the worker, and a refusal when one is already used up. */
export async function remainingDaily(d: ModeDeps, agentId: string, appId: string | null, agentCaps: DailyCaps | undefined, policy: AppAiPolicy | null): Promise<DailyCaps | undefined> {
  const out: DailyCaps = {};
  const apply = (key: keyof DailyCaps, cap: number | null | undefined, used: number) => {
    if (cap === null || cap === undefined) return;
    const left = cap - used;
    if (left <= 0) throw new AiError('ai_budget_exceeded', 'the daily budget is used up');
    out[key] = Math.min(out[key] ?? Infinity, left);
  };
  const agentToday = await d.usage.today(`agent:${agentId}`);
  const audioUsedMin = (agentToday.audio_in_ms + agentToday.audio_out_ms) / 60_000;
  apply('audioMinutes', agentCaps?.audioMinutes, audioUsedMin);
  apply('tokens', agentCaps?.tokens, agentToday.input_tokens + agentToday.output_tokens);
  apply('ttsChars', agentCaps?.ttsChars, agentToday.tts_chars);
  apply('translateChars', agentCaps?.translateChars, agentToday.translate_chars);
  if (appId && policy) {
    const t = await d.usage.today(`app:${appId}`);
    apply('audioMinutes', policy.maxAudioMinutesPerDay, (t.audio_in_ms + t.audio_out_ms) / 60_000);
    apply('tokens', policy.maxTokensPerDay, t.input_tokens + t.output_tokens);
    apply('ttsChars', policy.maxTtsCharsPerDay, t.tts_chars);
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Live daily-budget watch for a running session. Each worker only counts its own usage, so concurrent sessions would
 * each spend the whole remaining allowance. The main thread sees every usage delta: it re-checks the shared totals
 * (throttled) and tells the caller when the allowance is gone.
 */
export function makeBudgetWatch(d: ModeDeps, agentId: string, appId: string | null, agentCaps: DailyCaps | undefined, policy: AppAiPolicy | null, onExceeded: () => void, everyMs = 3000): () => void {
  let last = 0;
  let busy = false;
  let fired = false;
  return () => {
    const now = Date.now();
    if (busy || fired || now - last < everyMs) return;
    last = now;
    busy = true;
    remainingDaily(d, agentId, appId, agentCaps, policy)
      .catch((e: unknown) => {
        if (e instanceof AiError && e.code === 'ai_budget_exceeded') {
          fired = true;
          onExceeded();
        }
      })
      .finally(() => {
        busy = false;
      });
  };
}

export const percentile = (xs: number[], p: number): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
};
export function latencySummary(xs: number[]): { p50: number | null; p95: number | null; max: number | null; count: number } {
  return { p50: percentile(xs, 50), p95: percentile(xs, 95), max: xs.length ? Math.max(...xs) : null, count: xs.length };
}

/** Metrics stored on a session, in the shape of the panel's AiMetrics. */
export function metricsOf(stats: { turns?: number; bargeIns?: number; latenciesMs?: number[]; rxPackets?: number; rxLost?: number; txFrames?: number; underruns?: number; lagMaxMs?: number } | null, lagFallback = 0): Record<string, unknown> {
  const lat = latencySummary(stats?.latenciesMs ?? []);
  return { turns: stats?.turns ?? 0, bargeIns: stats?.bargeIns ?? 0, latencyP50Ms: lat.p50, latencyP95Ms: lat.p95, latencyMaxMs: lat.max, rxPackets: stats?.rxPackets ?? 0, rxLost: stats?.rxLost ?? 0, txFrames: stats?.txFrames ?? 0, txUnderruns: stats?.underruns ?? 0, loopLagMaxMs: stats?.lagMaxMs ?? lagFallback, latencies: (stats?.latenciesMs ?? []).slice(0, 500) };
}
