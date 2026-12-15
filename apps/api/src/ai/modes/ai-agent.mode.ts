import { randomUUID } from 'node:crypto';
import type { AiAgentSpec, HandoverTarget, ManagedCall, ModeHandler, ModeOutcome, ModeStopReason, VoiceEvent } from '../../voice/contracts';
import { buildInstructions, type VoiceAgentConfig } from '../agent-model';
import type { LoadedAgent } from '../agent.service';
import { aiCol } from '../db';
import { AiError } from '../errors';
import type { AgentRunConfig, CascadeRun, StageRun, WorkerToMain, SessionStats } from '../media/protocol';
import { effectiveByteOrder } from '../settings.service';
import type { TranscriptDoc } from '../transcripts.service';
import { admitWorkstationSession, buildRef, assertAppAllowed, metricsOf, makeBudgetWatch, remainingDaily, SegmentSink, NullSegmentSink, assertDisclosureApproved, applyCircuit, decideLiveTranscript, type SegmentSinkLike, type ModeDeps } from './mode-common';

interface AiSessionDoc {
  _id: string;
  call_session_id: string;
  agent_id: string;
  version: number;
  app_id: string | null;
  tenant_id: string | null;
  state: 'starting' | 'active' | 'handing_over' | 'ended' | 'failed';
  pipeline: 'realtime' | 'cascade';
  started_at: Date;
  metrics: Record<string, unknown>;
  usage: Record<string, number>;
  ended_at?: Date;
  end_reason?: string;
  handover?: { targetKind: string | null; result: string | null; reason: string } | null;
  error?: string | null;
  fallback_used?: boolean;
  languages?: string[];
  /** Why no live transcript was stored (transcription off, on demand only, consent not given, application policy). */
  transcript_policy?: string | null;
}

interface Active {
  aiId: string;
  sid: string;
  key: string;
  agent: LoadedAgent;
  cfg: VoiceAgentConfig;
  lang: string;
  origin: AiAgentSpec['origin'];
  appId: string | null;
  tenantId: string | null;
  res: { release(): void };
  sink: SegmentSinkLike;
  transcript: TranscriptDoc | null;
  phase: 'disclosure' | 'media' | 'active' | 'limit_notice' | 'ending';
  playbackId: string | null;
  aux: string | null;
  finishing: boolean;
  endReason: string | null;
  handover: { targetKind: string | null; result: string | null; reason: string } | null;
  usage: Record<string, number>;
  fallbackUsed: boolean;
  error: string | null;
  lag: { max: number; p99: number; underruns: number };
  startedAt: Date;
  pendingOutcome: ModeOutcome | null;
  agentLeg: 'leave' | 'stay';
  watchBudget: () => void;
}

const DISCLOSURE_TIMER = 'ai:disclosure';
const LIMIT_TIMER = 'ai:limit';

export class AiAgentMode implements ModeHandler<AiAgentSpec> {
  readonly mode = 'ai_agent' as const;
  private readonly active = new Map<string, Active>();

  constructor(private readonly d: ModeDeps) {}

  private sessions() {
    return aiCol<AiSessionDoc>(this.d.store, 'ai_sessions');
  }

  activeCount(): number {
    return this.active.size;
  }

  // ------------------------------------------------------------------ start

  async start(call: ManagedCall, spec: AiAgentSpec): Promise<void> {
    const d = this.d;
    const info = call.info();
    const settings = await d.settings.requireReady();
    const loaded = await d.agents.load(spec.agentId, { appId: info.appId, kind: 'voice_agent', version: spec.version === 'draft' ? 'draft' : spec.version });
    if (!loaded) throw new AiError('not_found', 'the AI agent was not found or is not published');
    const cfg = loaded.config as VoiceAgentConfig;
    await assertDisclosureApproved(d, loaded);
    const policy = await assertAppAllowed(d, info.appId, { id: loaded.doc._id, appId: loaded.doc.app_id }, spec.origin);
    const lang = spec.language && cfg.languages.supported.includes(spec.language) ? spec.language : cfg.languages.default;
    const disclosureSha = loaded.prompts.disclosure?.[lang] ?? loaded.prompts.disclosure?.[cfg.languages.default];
    if (!disclosureSha || !(await d.prompts.assetExists(disclosureSha))) throw new AiError('prompt_missing', 'the disclosure notice has no audio; publish the agent again');

    const run = await this.buildRun(cfg, lang, info.appId, loaded, policy, spec);
    if (!d.media.ready()) throw new AiError('media_unavailable', 'the media engine is not available');

    // Concurrency is reserved first (synchronously, so two starts cannot both pass a full cap); a refused start must not consume a daily session.
    const res = await admitWorkstationSession(d, 'ai', info, d.usage.reserve('ai', { globalCap: settings.limits.maxConcurrentSessions, agentId: loaded.doc._id, agentCap: cfg.limits.maxConcurrent, appId: info.appId, appCap: policy ? policy.maxConcurrent : null })); // D7: also the workstation's AI session slot
    try {
      await d.usage.reserveDailySession(`agent:${loaded.doc._id}`, cfg.limits.daily?.sessions);
    } catch (e) {
      res.release();
      throw e;
    }
    const prevMode = info.mode;
    const prevRef = info.modeRef ?? null;
    let modeSet = false;
    const aiId = randomUUID();
    let transcript: TranscriptDoc | null = null;
    try {
      const live = await decideLiveTranscript(d, info.sessionId, policy);
      if (live.store) transcript = await d.transcripts.begin({ callSessionId: info.sessionId, source: 'ai_agent', appId: info.appId, tenantId: info.tenantId, languages: cfg.languages.supported, aiSessionId: aiId });
      const versionNum = loaded.version === 'draft' ? 0 : loaded.version;
      await this.sessions().insertOne({ _id: aiId, call_session_id: info.sessionId, agent_id: loaded.doc._id, version: versionNum, app_id: info.appId, tenant_id: info.tenantId, state: 'starting', pipeline: cfg.pipeline.type, started_at: d.now(), metrics: {}, usage: {}, languages: [lang], transcript_policy: live.store ? null : live.reason });
      const a: Active = {
        aiId, sid: info.sessionId, key: `ai-${aiId}`, agent: loaded, cfg, lang, origin: spec.origin, appId: info.appId, tenantId: info.tenantId, res, sink: transcript ? new SegmentSink(d.transcripts, transcript, d.log) : new NullSegmentSink(), transcript,
        phase: 'disclosure', playbackId: null, aux: null, finishing: false, endReason: null, handover: null, usage: {}, fallbackUsed: false, error: null, lag: { max: 0, p99: 0, underruns: 0 }, startedAt: d.now(), pendingOutcome: null, agentLeg: spec.agentLeg ?? 'leave', watchBudget: () => undefined,
      };
      a.watchBudget = makeBudgetWatch(d, loaded.doc._id, info.appId, cfg.limits.daily, policy, () => void this.onLimit(a, 'daily'), 3000, info.tenantId);
      this.active.set(info.sessionId, a);
      d.usage.record({ appId: info.appId, agentId: cfg.limits.daily?.sessions !== undefined ? null : loaded.doc._id }, { sessions: 1 });
      (a as Active & { run?: AgentRunConfig }).run = run;
      await call.setMode('ai_agent', { kind: 'voice_agent', id: loaded.doc._id, version: versionNum });
      modeSet = true;
      await call.logEvent('ai_started', { aiSessionId: aiId, agentId: loaded.doc._id, agentVersion: versionNum, origin: spec.origin });
      a.playbackId = await call.play(info.partyChannelId, d.prompts.mediaUri(disclosureSha));
      call.setTimer(DISCLOSURE_TIMER, 60_000);
    } catch (e) {
      this.active.delete(info.sessionId);
      res.release();
      if (modeSet) await call.setMode(prevMode, prevRef).catch(() => undefined);
      await this.sessions().updateOne({ _id: aiId }, { $set: { state: 'failed', ended_at: d.now(), error: e instanceof Error ? e.message.slice(0, 200) : 'start failed' } }).catch(() => undefined);
      if (transcript) await d.transcripts.complete(transcript._id, 0, 'failed').catch(() => undefined);
      throw e;
    }
  }

  private async buildRun(cfg: VoiceAgentConfig, lang: string, appId: string | null, loaded: LoadedAgent, policy: Awaited<ReturnType<typeof assertAppAllowed>>, spec: AiAgentSpec): Promise<AgentRunConfig> {
    const d = this.d;
    const stage = async (cap: 'stt' | 'llm' | 'tts', s: { providerId: string; model?: string; fallback?: { providerId: string; model?: string } | null; endpointingMs?: number; voice?: string }): Promise<StageRun> =>
      applyCircuit(d, {
        ref: await buildRef(d, cap, s.providerId, appId, { model: s.model, voice: s.voice }),
        fallback: s.fallback ? await buildRef(d, cap, s.fallback.providerId, appId, { model: s.fallback.model, voice: s.voice }).catch(() => null) : null, // an unusable fallback only loses the fallback; it never blocks a healthy primary
        endpointingMs: s.endpointingMs,
        voice: s.voice,
      }, cap);
    const casc = async (c: { stt: Parameters<typeof stage>[1]; llm: Parameters<typeof stage>[1]; tts: Parameters<typeof stage>[1] }): Promise<CascadeRun> => ({ stt: await stage('stt', c.stt), llm: await stage('llm', c.llm), tts: await stage('tts', c.tts) });
    const p = cfg.pipeline;
    // An open realtime circuit starts the call in cascade mode when the agent has a cascade fallback (ADR-65).
    const realtimeOpen = p.type === 'realtime' && d.providers.isOpen(p.providerId, 'realtime');
    if (p.type === 'realtime' && realtimeOpen && !p.cascadeFallback) throw new AiError('provider_error', 'the provider is temporarily unavailable (circuit open)', { code: 'circuit_open', capability: 'realtime' });
    const pipeline: AgentRunConfig['pipeline'] =
      p.type === 'realtime' && realtimeOpen
        ? { type: 'cascade', ...(await casc(p.cascadeFallback!)) }
        : p.type === 'realtime'
        ? { type: 'realtime', ref: await buildRef(d, 'realtime', p.providerId, appId, { model: p.model, voice: p.voice }), voice: p.voice, cascadeFallback: p.cascadeFallback ? await casc(p.cascadeFallback) : null }
        : { type: 'cascade', ...(await casc({ stt: p.stt, llm: p.llm, tts: p.tts })) };
    return {
      lang,
      supportedLangs: cfg.languages.supported,
      respondInCallerLanguage: cfg.languages.respondInCallerLanguage,
      instructions: buildInstructions(cfg, lang),
      greeting: cfg.greeting,
      pipeline,
      turn: cfg.turn,
      limits: { maxSessionSec: cfg.limits.maxSessionSec, maxTurns: cfg.limits.maxTurns },
      tools: cfg.tools,
      temperature: cfg.temperature,
      daily: await remainingDaily(d, loaded.doc._id, appId, cfg.limits.daily, policy),
      testing: d.testing as AgentRunConfig['testing'],
    };
  }

  // ------------------------------------------------------------------ events

  async onEvent(call: ManagedCall, ev: VoiceEvent): Promise<boolean> {
    const a = this.active.get(call.info().sessionId);
    if (!a) return false;
    if (ev.type === 'timer') {
      if (ev.token === DISCLOSURE_TIMER && a.phase === 'disclosure') {
        await this.fail(a, 'disclosure_timeout', 'provider_error');
        return true;
      }
      if (ev.token === LIMIT_TIMER && a.phase === 'limit_notice') {
        await this.afterLimitNotice(a);
        return true;
      }
      return ev.token.startsWith('ai:');
    }
    if (ev.type === 'playback_finished' && a.playbackId && ev.playbackId === a.playbackId) {
      a.playbackId = null;
      call.clearTimer(DISCLOSURE_TIMER);
      call.clearTimer(LIMIT_TIMER);
      if (a.phase === 'disclosure') await this.startMedia(call, a);
      else if (a.phase === 'limit_notice') await this.afterLimitNotice(a);
      return true;
    }
    if (ev.type === 'playback_failed' && a.playbackId && ev.playbackId === a.playbackId) {
      a.playbackId = null;
      call.clearTimer(DISCLOSURE_TIMER);
      if (a.phase === 'disclosure') await this.fail(a, 'disclosure_failed', 'provider_error');
      else if (a.phase === 'limit_notice') await this.afterLimitNotice(a);
      return true;
    }
    if (ev.type === 'playback_started' && a.playbackId && ev.playbackId === a.playbackId) return true;
    if (ev.type === 'aux_started' && ev.channelId === a.aux) return true;
    if (ev.type === 'aux_gone' && ev.channelId === a.aux && a.phase === 'active') {
      a.aux = null;
      await this.fail(a, 'media_lost', 'media_lost');
      return true;
    }
    return false;
  }

  private async startMedia(call: ManagedCall, a: Active): Promise<void> {
    const d = this.d;
    a.phase = 'media';
    try {
      await call.logEvent('ai_disclosure_played', { aiSessionId: a.aiId, lang: a.lang });
      const s = await d.settings.get();
      const order = effectiveByteOrder(s.media);
      const ports = await d.media.open(a.key, 1, { portMin: s.media.portMin, portMax: s.media.portMax, byteOrder: order, leadMs: s.media.leadMs }, (m) => this.onWorker(a, m));
      const ext = await call.externalMedia({ host: '127.0.0.1', port: ports[0]!, format: 'slin16' });
      a.aux = ext.channelId;
      if (!ext.asteriskPort) throw new AiError('media_unavailable', 'Asterisk did not report its media port');
      d.media.bind(a.key, [{ addr: ext.asteriskAddress && ext.asteriskAddress !== '0.0.0.0' ? ext.asteriskAddress : '127.0.0.1', port: ext.asteriskPort }]);
      await call.moveChannel(ext.channelId, 'main');
      const run = (a as Active & { run?: AgentRunConfig }).run!;
      delete (a as Active & { run?: AgentRunConfig }).run;
      a.phase = 'active';
      await this.sessions().updateOne({ _id: a.aiId }, { $set: { state: 'active' } });
      d.media.startAgent(a.key, run);
    } catch (e) {
      a.error = e instanceof Error ? e.message.slice(0, 200) : 'media failed';
      await this.fail(a, 'media_unavailable', 'provider_error');
    }
  }

  // ------------------------------------------------------------------ worker messages

  private onWorker(a: Active, m: WorkerToMain): void {
    switch (m.t) {
      case 'segment':
        a.sink.push(m.seg);
        return;
      case 'usage':
        for (const [k, v] of Object.entries(m.delta)) a.usage[k] = (a.usage[k] ?? 0) + (v ?? 0);
        this.d.usage.record({ appId: a.appId, agentId: a.agent.doc._id, providerId: m.providerId ?? null, tenantId: a.tenantId }, m.delta);
        a.watchBudget();
        return;
      case 'tool':
        a.endReason = m.name === 'handover' ? 'tool_handover' : 'completed';
        void this.finish(a, m.name === 'handover' ? { kind: 'handover', target: null, reason: 'tool' } : { kind: 'completed' });
        return;
      case 'limit':
        void this.onLimit(a, m.which);
        return;
      case 'error':
        if (m.fatal) {
          a.error = m.message;
          a.endReason = m.code === 'media_lost' ? 'media_lost' : 'provider_error';
          void this.finish(a, this.failureOutcome(a, m.code === 'media_lost' ? 'media_lost' : 'provider_error'));
        }
        return;
      case 'metrics':
        a.lag = { max: Math.max(a.lag.max, m.lagMaxMs), p99: Math.max(a.lag.p99, m.lagP99Ms), underruns: m.underruns };
        return;
      default:
        return;
    }
  }

  private failureOutcome(a: Active, reason: 'provider_error' | 'media_lost'): ModeOutcome {
    if (reason === 'media_lost' || a.cfg.handover.onProviderFailure === 'handover') return { kind: 'handover', target: this.target(a), reason };
    return { kind: 'hangup', reason: 'provider_error' };
  }

  private target(a: Active): HandoverTarget | null {
    return a.cfg.handover.target as HandoverTarget | null;
  }

  private async onLimit(a: Active, which: 'session_time' | 'turns' | 'budget' | 'daily'): Promise<void> {
    if (a.finishing || a.phase === 'limit_notice' || a.phase === 'ending') return;
    const reason = which === 'session_time' ? 'max_duration' : 'budget';
    a.endReason = which === 'session_time' ? 'max_duration' : which === 'turns' ? 'max_turns' : 'budget';
    const handover = a.cfg.handover.onBudget === 'handover';
    a.pendingOutcome = handover ? { kind: 'handover', target: this.target(a), reason } : { kind: 'hangup', reason: 'limit' };
    const sha = a.agent.prompts.limit?.[a.lang] ?? a.agent.prompts.limit?.[a.cfg.languages.default];
    a.phase = 'limit_notice';
    try {
      if (sha && (await this.d.prompts.assetExists(sha))) {
        await this.d.voiceHost.withCall(a.sid, async (c) => {
          this.d.media.control(a.key, 'flush');
          a.playbackId = await c.play(c.info().partyChannelId, this.d.prompts.mediaUri(sha));
          c.setTimer(LIMIT_TIMER, 20_000);
        });
        return;
      }
    } catch {
      /* continue without the notice */
    }
    await this.afterLimitNotice(a);
  }

  private async afterLimitNotice(a: Active): Promise<void> {
    if (a.finishing) return;
    await this.finish(a, a.pendingOutcome ?? { kind: 'hangup', reason: 'limit' });
  }

  private async fail(a: Active, endReason: string, why: 'provider_error' | 'media_lost'): Promise<void> {
    a.endReason = endReason;
    await this.finish(a, this.failureOutcome(a, why));
  }

  /** Tells the orchestrator that this mode is over; it calls `stop` from the call's chain. */
  private async finish(a: Active, outcome: ModeOutcome): Promise<void> {
    if (a.finishing) return;
    a.finishing = true;
    if (outcome.kind === 'handover') a.handover = { targetKind: outcome.target ? outcome.target.kind : null, result: null, reason: outcome.reason };
    try {
      await this.d.voiceHost.withCall(a.sid, (c) => this.d.voiceHost.modeFinished(c, outcome));
    } catch (e) {
      this.d.log('warn', `AI mode finish failed for ${a.sid}: ${String(e).slice(0, 120)}`);
      a.finishing = false;
    }
  }

  // ------------------------------------------------------------------ stop

  async stop(call: ManagedCall, reason: ModeStopReason): Promise<void> {
    const a = this.active.get(call.info().sessionId);
    if (!a) return;
    this.active.delete(a.sid);
    a.phase = 'ending';
    call.clearTimer(DISCLOSURE_TIMER);
    call.clearTimer(LIMIT_TIMER);
    const stats = await this.d.media.close(a.key).catch(() => null);
    if (a.aux) await call.removeAux(a.aux).catch(() => undefined);
    const ev = await this.finalize(a, a.endReason ?? (reason === 'call_ended' ? 'caller_hangup' : reason), stats);
    await call.logEvent('ai_ended', ev.ended);
    if (ev.transcript) await call.logEvent('transcript_ready', ev.transcript);
  }

  async onCallEnded(sessionId: string, _reason: string): Promise<void> {
    const a = this.active.get(sessionId);
    if (!a) return;
    this.active.delete(sessionId);
    a.phase = 'ending';
    const stats = await this.d.media.close(a.key).catch(() => null);
    const ev = await this.finalize(a, a.endReason ?? 'caller_hangup', stats);
    await this.d.runtime.appendEvent(sessionId, 'ai_ended', ev.ended).catch(() => undefined);
    if (ev.transcript) await this.d.runtime.appendEvent(sessionId, 'transcript_ready', ev.transcript).catch(() => undefined);
  }

  private async finalize(a: Active, endReason: string, stats: SessionStats | null): Promise<{ ended: Record<string, string | number | boolean | null>; transcript: Record<string, string | number | boolean | null> | null }> {
    const d = this.d;
    await a.sink.drain();
    a.res.release();
    const failed = endReason === 'provider_error' || endReason === 'media_lost' || endReason === 'disclosure_failed' || endReason === 'disclosure_timeout';
    await this.sessions().updateOne(
      { _id: a.aiId },
      { $set: { state: failed ? 'failed' : 'ended', ended_at: d.now(), end_reason: endReason, usage: a.usage, fallback_used: a.fallbackUsed || stats?.fallbackUsed === true, handover: a.handover, error: a.error, metrics: metricsOf(stats, a.lag.max) } },
    );
    if (a.transcript) await d.transcripts.complete(a.transcript._id, a.sink.count, 'complete');
    await d.usage.flush().catch(() => undefined);
    return {
      ended: { aiSessionId: a.aiId, endReason, handoverTargetKind: a.handover?.targetKind ?? null, handoverResult: a.handover?.result ?? null, audioInMs: a.usage.audio_in_ms ?? 0, audioOutMs: a.usage.audio_out_ms ?? 0 },
      transcript: a.transcript ? { transcriptId: a.transcript._id, source: 'ai_agent', segmentCount: a.sink.count } : null,
    };
  }

  // ------------------------------------------------------------------ recovery

  async onRecovered(call: ManagedCall): Promise<void> {
    const sid = call.info().sessionId;
    const rows = await this.sessions().find({ call_session_id: sid, state: { $in: ['starting', 'active', 'handing_over'] } }).toArray();
    for (const r of rows) {
      await this.sessions().updateOne({ _id: r._id }, { $set: { state: 'failed', ended_at: this.d.now(), end_reason: 'runtime_restart', error: 'the API restarted during the call' } });
      const t = await aiCol<TranscriptDoc>(this.d.store, 'transcripts').findOne({ ai_session_id: r._id });
      if (t) await this.d.transcripts.complete(t._id, t.segment_count ?? 0, 'failed').catch(() => undefined);
    }
    if (rows.length) await this.d.voiceHost.modeFinished(call, { kind: 'handover', target: null, reason: 'media_lost' });
  }
}
