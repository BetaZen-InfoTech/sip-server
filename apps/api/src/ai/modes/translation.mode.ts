import { randomUUID } from 'node:crypto';
import type { ManagedCall, ModeHandler, ModeOutcome, ModeStopReason, TranslationSpec, VoiceEvent } from '../../voice/contracts';
import type { TranslatorConfig } from '../agent-model';
import type { LoadedAgent } from '../agent.service';
import { aiCol } from '../db';
import { AiError } from '../errors';
import type { SessionStats, StageRun, TranslationRunConfig, WorkerToMain } from '../media/protocol';
import { effectiveByteOrder } from '../settings.service';
import type { TranscriptDoc } from '../transcripts.service';
import { admitWorkstationSession, assertAppAllowed, buildRef, metricsOf, makeBudgetWatch, remainingDaily, SegmentSink, NullSegmentSink, assertDisclosureApproved, applyCircuit, decideLiveTranscript, type SegmentSinkLike, type ModeDeps } from './mode-common';

interface TranslationSessionDoc {
  _id: string;
  call_session_id: string;
  translator_id: string;
  version: number;
  app_id: string | null;
  tenant_id: string | null;
  state: 'starting' | 'active' | 'handing_over' | 'ended' | 'failed';
  party_leg_id: string;
  agent_leg_id: string;
  languages: { agent: string; party: string; detected_confidence: number | null };
  started_at: Date;
  metrics: Record<string, unknown>;
  usage: Record<string, number>;
  recording_paused: boolean;
  ended_at?: Date;
  end_reason?: string;
  error?: string | null;
  /** Why no live transcript was stored (transcription off, on demand only, consent not given, application policy). */
  transcript_policy?: string | null;
}

interface Active {
  id: string;
  sid: string;
  key: string;
  agent: LoadedAgent;
  cfg: TranslatorConfig;
  appId: string | null;
  tenantId: string | null;
  partyLeg: string;
  agentLeg: string;
  res: { release(): void };
  sink: SegmentSinkLike;
  transcript: TranscriptDoc | null;
  phase: 'setup' | 'disclosure' | 'active' | 'ending';
  pending: Set<string>;
  aux: string[];
  bridges: string[];
  moved: string[];
  recordingPaused: boolean;
  tracks: boolean;
  finishing: boolean;
  endReason: string | null;
  error: string | null;
  usage: Record<string, number>;
  startedAt: Date;
  run: TranslationRunConfig;
  partyLang: string;
  detected: string | null;
  watchBudget: () => void;
}

const DISC_TIMER = 'tr:disclosure';

export class TranslationMode implements ModeHandler<TranslationSpec> {
  readonly mode = 'translation' as const;
  private readonly active = new Map<string, Active>();

  constructor(private readonly d: ModeDeps) {}

  private sessions() {
    return aiCol<TranslationSessionDoc>(this.d.store, 'translation_sessions');
  }

  activeCount(): number {
    return this.active.size;
  }

  async start(call: ManagedCall, spec: TranslationSpec): Promise<void> {
    const d = this.d;
    const info = call.info();
    const settings = await d.settings.requireReady();
    const loaded = await d.agents.load(spec.translatorId, { appId: info.appId, kind: 'translator', version: spec.version === 'draft' ? 'draft' : spec.version });
    if (!loaded) throw new AiError('not_found', 'the translator was not found or is not published');
    const cfg = loaded.config as TranslatorConfig;
    await assertDisclosureApproved(d, loaded);
    const policy = await assertAppAllowed(d, info.appId, { id: loaded.doc._id, appId: loaded.doc.app_id }, spec.origin);
    // Exactly two live legs, none held, not a conference.
    const live = info.legs.filter((l) => l.state === 'up' || l.state === 'held' || l.state === 'ringing' || l.state === 'dialing');
    const up = info.legs.filter((l) => l.state === 'up');
    if (live.length !== 2 || up.length !== 2) throw new AiError('mode_conflict', 'translation needs exactly two connected parties, none on hold');
    const party = up.find((l) => l.id === spec.partyLegId);
    const agent = up.find((l) => l.id === spec.agentLegId);
    if (!party || !agent || party.id === agent.id) throw new AiError('validation_failed', 'the party and agent legs must be the two connected legs');
    if (info.legs.some((l) => l.role === 'participant')) throw new AiError('mode_conflict', 'translation is not available in a conference');

    const partyLang = cfg.partyLanguage.mode === 'fixed' ? cfg.partyLanguage.lang : cfg.partyLanguage.default;
    const sha = (lang: string) => loaded.prompts.disclosure?.[lang];
    const shaParty = sha(partyLang);
    const shaAgent = sha(cfg.agentLanguage);
    if (!shaParty || !shaAgent || !(await d.prompts.assetExists(shaParty)) || !(await d.prompts.assetExists(shaAgent))) throw new AiError('prompt_missing', 'the disclosure notices have no audio; publish the translator again');

    const run = await this.buildRun(cfg, loaded.doc._id, info.appId, policy);
    if (!d.media.ready()) throw new AiError('media_unavailable', 'the media engine is not available');
    const res = await admitWorkstationSession(d, 'translation', info, d.usage.reserve('translation', { globalCap: settings.limits.maxConcurrentTranslations, agentId: loaded.doc._id, agentCap: cfg.limits.maxConcurrent, appId: info.appId, appCap: policy ? policy.maxConcurrent : null })); // D7: also the workstation's translation session slot
    try {
      await d.usage.reserveDailySession(`agent:${loaded.doc._id}`, cfg.limits.daily?.sessions);
    } catch (e) {
      res.release();
      throw e;
    }
    const id = randomUUID();
    let transcript: TranscriptDoc | null = null;
    let a: Active | null = null;
    try {
      const live = await decideLiveTranscript(d, info.sessionId, policy);
      if (live.store) transcript = await d.transcripts.begin({ callSessionId: info.sessionId, source: 'translation', appId: info.appId, tenantId: info.tenantId, languages: [cfg.agentLanguage, partyLang], translationSessionId: id });
      const versionNum = loaded.version === 'draft' ? 0 : loaded.version;
      await this.sessions().insertOne({ _id: id, call_session_id: info.sessionId, translator_id: loaded.doc._id, version: versionNum, app_id: info.appId, tenant_id: info.tenantId, state: 'starting', party_leg_id: party.id, agent_leg_id: agent.id, languages: { agent: cfg.agentLanguage, party: partyLang, detected_confidence: null }, started_at: d.now(), metrics: {}, usage: {}, recording_paused: false, transcript_policy: live.store ? null : live.reason });
      a = {
        id, sid: info.sessionId, key: `tr-${id}`, agent: loaded, cfg, appId: info.appId, tenantId: info.tenantId, partyLeg: party.id, agentLeg: agent.id, res, sink: transcript ? new SegmentSink(d.transcripts, transcript, d.log) : new NullSegmentSink(), transcript, phase: 'setup',
        pending: new Set(), aux: [], bridges: [], moved: [], recordingPaused: false, tracks: false, finishing: false, endReason: null, error: null, usage: {}, startedAt: d.now(), run, partyLang, detected: null, watchBudget: () => undefined,
      };
      const made = a;
      made.watchBudget = makeBudgetWatch(d, loaded.doc._id, info.appId, cfg.limits.daily, policy, () => void this.finish(made, { kind: 'hangup', reason: 'limit' }, 'budget'), 3000, info.tenantId);
      this.active.set(info.sessionId, a);
      d.usage.record({ appId: info.appId, agentId: cfg.limits.daily?.sessions !== undefined ? null : loaded.doc._id }, { sessions: 1 });
      await call.setMode('translation', { kind: 'translator', id: loaded.doc._id, version: versionNum });
      await call.logEvent('translation_started', { translationSessionId: id, agentLanguage: cfg.agentLanguage, partyLanguage: partyLang });
      a.recordingPaused = await call.pauseRecording('translation');
      if (a.recordingPaused) await this.sessions().updateOne({ _id: id }, { $set: { recording_paused: true } });
      await this.topology(call, a, settings.media);
      a.phase = 'disclosure';
      a.pending.add(await call.play(party.id, d.prompts.mediaUri(shaParty)));
      a.pending.add(await call.play(agent.id, d.prompts.mediaUri(shaAgent)));
      call.setTimer(DISC_TIMER, 45_000);
    } catch (e) {
      if (a) await this.rollback(call, a).catch(() => undefined);
      else res.release();
      this.active.delete(info.sessionId);
      await this.sessions().updateOne({ _id: id }, { $set: { state: 'failed', ended_at: d.now(), error: e instanceof Error ? e.message.slice(0, 200) : 'start failed' } }).catch(() => undefined);
      if (transcript) await d.transcripts.complete(transcript._id, 0, 'failed').catch(() => undefined);
      if (e instanceof AiError) throw e;
      throw new AiError('media_unavailable', e instanceof Error ? e.message.slice(0, 200) : 'could not set up the translation media');
    }
  }

  /** Two private bridges: each party hears only the translated stream of the other (ADR-38). */
  private async topology(call: ManagedCall, a: Active, media: { portMin: number; portMax: number; byteOrder: 'be' | 'le' | 'auto'; leadMs: number; selfTest: Record<string, unknown> | null }): Promise<void> {
    const d = this.d;
    const ports = await d.media.open(a.key, 2, { portMin: media.portMin, portMax: media.portMax, byteOrder: effectiveByteOrder(media as never), leadMs: media.leadMs }, (m) => this.onWorker(a, m));
    const exts = [] as { channelId: string; port: number; addr: string }[];
    for (const p of ports) {
      const x = await call.externalMedia({ host: '127.0.0.1', port: p, format: 'slin16' });
      a.aux.push(x.channelId);
      if (!x.asteriskPort) throw new AiError('media_unavailable', 'Asterisk did not report its media port');
      exts.push({ channelId: x.channelId, port: x.asteriskPort, addr: x.asteriskAddress && x.asteriskAddress !== '0.0.0.0' ? x.asteriskAddress : '127.0.0.1' });
    }
    d.media.bind(a.key, exts.map((e) => ({ addr: e.addr, port: e.port })));
    const tra = await call.auxBridge('tra');
    a.bridges.push(tra);
    const trb = await call.auxBridge('trb');
    a.bridges.push(trb);
    await call.moveChannel(exts[0]!.channelId, tra);
    await call.moveChannel(exts[1]!.channelId, trb);
    await call.moveChannel(a.partyLeg, tra);
    a.moved.push(a.partyLeg);
    await call.moveChannel(a.agentLeg, trb);
    a.moved.push(a.agentLeg);
  }

  private async buildRun(cfg: TranslatorConfig, agentId: string, appId: string | null, policy: Awaited<ReturnType<typeof assertAppAllowed>>): Promise<TranslationRunConfig> {
    const d = this.d;
    const stage = async (cap: 'stt' | 'translate' | 'tts', s: { providerId: string; model?: string; fallback?: { providerId: string; model?: string } | null; voice?: string }): Promise<StageRun> =>
      applyCircuit(d, {
        ref: await buildRef(d, cap, s.providerId, appId, { model: s.model, voice: s.voice }),
        fallback: s.fallback ? await buildRef(d, cap, s.fallback.providerId, appId, { model: s.fallback.model, voice: s.voice }).catch(() => null) : null, // an unusable fallback only loses the fallback; it never blocks a healthy primary
        voice: s.voice,
      }, cap);
    const daily = await remainingDaily(d, agentId, appId, cfg.limits.daily, policy);
    return {
      agentLanguage: cfg.agentLanguage,
      partyLanguage: cfg.partyLanguage,
      glossary: cfg.glossary,
      voiceByLang: cfg.tts.voiceByLang ?? {},
      defaultVoice: cfg.tts.voice,
      stt: await stage('stt', cfg.stt),
      translate: await stage('translate', cfg.translate),
      tts: await stage('tts', cfg.tts),
      originalGainDb: cfg.originalAudio.gainDb,
      duck: cfg.originalAudio.duckWhileSpeaking,
      maxSessionSec: cfg.limits.maxSessionSec,
      daily: daily ? { audioMinutes: daily.audioMinutes, translateChars: daily.translateChars } : undefined,
      testing: d.testing as TranslationRunConfig['testing'],
    };
  }

  async onEvent(call: ManagedCall, ev: VoiceEvent): Promise<boolean> {
    const a = this.active.get(call.info().sessionId);
    if (!a) return false;
    if (ev.type === 'timer') {
      if (ev.token === DISC_TIMER && a.phase === 'disclosure') {
        a.error = 'disclosure_timeout';
        await this.finish(a, { kind: 'failed', code: 'disclosure_timeout' }, 'disclosure_timeout');
        return true;
      }
      return ev.token.startsWith('tr:');
    }
    if ((ev.type === 'playback_finished' || ev.type === 'playback_failed') && a.pending.has(ev.playbackId)) {
      a.pending.delete(ev.playbackId);
      if (ev.type === 'playback_failed') {
        a.error = 'disclosure_failed';
        await this.finish(a, { kind: 'failed', code: 'disclosure_failed' }, 'disclosure_failed');
        return true;
      }
      if (a.pending.size === 0 && a.phase === 'disclosure') {
        call.clearTimer(DISC_TIMER);
        a.phase = 'active';
        await this.sessions().updateOne({ _id: a.id }, { $set: { state: 'active' } });
        this.d.media.startTranslation(a.key, a.run);
        await this.startTracks(a);
      }
      return true;
    }
    if (ev.type === 'playback_started' && a.pending.has(ev.playbackId)) return true;
    if ((ev.type === 'aux_started' || ev.type === 'aux_gone') && a.aux.includes(ev.channelId)) {
      if (ev.type === 'aux_gone' && a.phase === 'active') {
        a.error = 'media_lost';
        await this.finish(a, { kind: 'failed', code: 'media_lost' }, 'media_lost');
      }
      return true;
    }
    return false;
  }

  /**
   * AI-06 (ADR-114): the main recording is paused while the two private bridges are in use, so the call's original and
   * translated audio are recorded as four separate tracks instead, each its own recording row. The recording service
   * decides (policy and the consent of the call's own recording); nothing is recorded when it declines.
   */
  private async startTracks(a: Active): Promise<void> {
    const rec = this.d.recordings;
    if (!rec || !a.recordingPaused || a.aux.length < 2) return;
    const agentLang = a.cfg.agentLanguage;
    const partyLang = a.partyLang;
    const specs = [
      { channelId: a.partyLeg, role: 'original', party: 'party', lang: partyLang },
      { channelId: a.agentLeg, role: 'original', party: 'agent', lang: agentLang },
      { channelId: a.aux[0]!, role: 'translated', party: 'party', lang: partyLang },
      { channelId: a.aux[1]!, role: 'translated', party: 'agent', lang: agentLang },
    ] as const;
    for (const s of specs) {
      const r = await rec.startTrack(a.sid, s).catch((e) => { this.d.log('warn', `track recording not started: ${String(e).slice(0, 100)}`); return null; });
      if (r) a.tracks = true;
    }
  }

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
      case 'limit':
        a.error = m.which;
        void this.finish(a, { kind: 'hangup', reason: 'limit' }, m.which === 'session_time' ? 'max_duration' : 'budget');
        return;
      case 'error':
        if (m.fatal) {
          a.error = m.message;
          void this.finish(a, { kind: 'failed', code: m.code }, m.code === 'media_lost' ? 'media_lost' : 'provider_error');
        }
        return;
      default:
        return;
    }
  }

  private async finish(a: Active, outcome: ModeOutcome, reason: string): Promise<void> {
    if (a.finishing) return;
    a.finishing = true;
    a.endReason = reason;
    try {
      await this.d.voiceHost.withCall(a.sid, (c) => this.d.voiceHost.modeFinished(c, outcome));
    } catch (e) {
      this.d.log('warn', `translation finish failed for ${a.sid}: ${String(e).slice(0, 120)}`);
      a.finishing = false;
    }
  }

  /** Puts the legs back into the main bridge and removes every auxiliary channel and bridge. */
  private async rollback(call: ManagedCall, a: Active): Promise<void> {
    for (const leg of a.moved) await call.moveChannel(leg, 'main').catch(() => undefined);
    for (const c of a.aux) await call.removeAux(c).catch(() => undefined);
    for (const b of a.bridges) await call.destroyAuxBridge(b).catch(() => undefined);
    await this.d.media.close(a.key).catch(() => undefined);
    if (a.recordingPaused) await call.resumeRecording('translation').catch(() => undefined);
    a.moved = [];
    a.aux = [];
    a.bridges = [];
    a.res.release();
    await call.setMode('human', null).catch(() => undefined);
  }

  async stop(call: ManagedCall, reason: ModeStopReason): Promise<void> {
    const a = this.active.get(call.info().sessionId);
    if (!a) return;
    this.active.delete(a.sid);
    a.phase = 'ending';
    call.clearTimer(DISC_TIMER);
    const stats = await this.d.media.close(a.key).catch(() => null);
    for (const leg of a.moved) await call.moveChannel(leg, 'main').catch(() => undefined);
    for (const c of a.aux) await call.removeAux(c).catch(() => undefined);
    for (const b of a.bridges) await call.destroyAuxBridge(b).catch(() => undefined);
    if (a.tracks) await this.d.recordings?.stopTracks(a.sid).catch(() => undefined);
    if (a.recordingPaused) await call.resumeRecording('translation').catch(() => undefined);
    const ev = await this.finalize(a, a.endReason ?? (reason === 'call_ended' ? 'caller_hangup' : reason), stats);
    await call.logEvent('translation_ended', ev.ended);
    if (ev.transcript) await call.logEvent('transcript_ready', ev.transcript);
  }

  async onCallEnded(sessionId: string, _reason: string): Promise<void> {
    const a = this.active.get(sessionId);
    if (!a) return;
    this.active.delete(sessionId);
    a.phase = 'ending';
    const stats = await this.d.media.close(a.key).catch(() => null);
    const ev = await this.finalize(a, a.endReason ?? 'caller_hangup', stats);
    await this.d.runtime.appendEvent(sessionId, 'translation_ended', ev.ended).catch(() => undefined);
    if (ev.transcript) await this.d.runtime.appendEvent(sessionId, 'transcript_ready', ev.transcript).catch(() => undefined);
  }

  private async finalize(a: Active, endReason: string, stats: SessionStats | null): Promise<{ ended: Record<string, string | number | boolean | null>; transcript: Record<string, string | number | boolean | null> | null }> {
    const d = this.d;
    await a.sink.drain();
    a.res.release();
    const failed = ['provider_error', 'media_lost', 'disclosure_failed', 'disclosure_timeout'].includes(endReason);
    await this.sessions().updateOne({ _id: a.id }, { $set: { state: failed ? 'failed' : 'ended', ended_at: d.now(), end_reason: endReason, usage: a.usage, error: a.error, metrics: metricsOf(stats) } });
    if (a.transcript) await d.transcripts.complete(a.transcript._id, a.sink.count, 'complete');
    await d.usage.flush().catch(() => undefined);
    return { ended: { translationSessionId: a.id, endReason }, transcript: a.transcript ? { transcriptId: a.transcript._id, source: 'translation', segmentCount: a.sink.count } : null };
  }

  async onRecovered(call: ManagedCall): Promise<void> {
    const sid = call.info().sessionId;
    const rows = await this.sessions().find({ call_session_id: sid, state: { $in: ['starting', 'active', 'handing_over'] } }).toArray();
    for (const r of rows) {
      await this.sessions().updateOne({ _id: r._id }, { $set: { state: 'failed', ended_at: this.d.now(), end_reason: 'runtime_restart', error: 'the API restarted during the call' } });
      const t = await aiCol<TranscriptDoc>(this.d.store, 'transcripts').findOne({ translation_session_id: r._id });
      if (t) await this.d.transcripts.complete(t._id, t.segment_count ?? 0, 'failed').catch(() => undefined);
    }
    if (rows.length) await this.d.voiceHost.modeFinished(call, { kind: 'failed', code: 'runtime_restart' });
  }
}
