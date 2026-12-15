import type { Actor, AiAgentSpec, ManagedOriginateSpec, ModeHandler, TranslationSpec } from '../voice/contracts';
import type { RequestMeta } from '../jobs/job.service';
import { AgentService } from './agent.service';
import { DisclosureService } from './disclosure.service';
import type { AiModule, AiModuleDeps, AiOutboundHook, Pcm16, ResolvedAgent, TtsRequest } from './contracts';
import { aiCol } from './db';
import { AiError } from './errors';
import { AiJobsService, type JobRuntime } from './jobs.service';
import { MediaHost } from './media/media-host';
import { runMediaSelfTest, type MediaSelfTestResult } from './media/self-test';
import { AiAgentMode } from './modes/ai-agent.mode';
import { admitBeforeDial, type AiCapacityGate, type ModeDeps, type RuntimeEvents } from './modes/mode-common';
import { TranslationMode } from './modes/translation.mode';
import { AppAiPolicyService } from './policy.service';
import { ProviderService } from './provider.service';
import { AiSettingsService, effectiveByteOrder } from './settings.service';
import { TranscriptService } from './transcripts.service';
import { TranscriptCrypto } from './transcript-crypto';
import { UsageService, flat, type UsageCountersOut } from './usage.service';
import { dayOf } from './usage.service';

/** The parts of CallRuntime that Phase 10 adds (declared here so this module compiles against the shared contract). */
interface RuntimeSurface extends RuntimeEvents, JobRuntime {
  originateManaged(spec: ManagedOriginateSpec): Promise<{ sessionId?: string; channelId?: string } | void>;
}

export interface AiModuleImpl extends AiModule {
  settings: AiSettingsService;
  providers: ProviderService;
  agents: AgentService;
  policies: AppAiPolicyService;
  usage: UsageService;
  transcripts: TranscriptService;
  jobs: AiJobsService;
  media: MediaHost;
  /** Phase 13: owner-approved AI disclosure templates (ADR-65). */
  disclosure: DisclosureService;
  /** Phase 13: provider circuits that are open now. */
  circuits(): ReturnType<ProviderService['openCircuits']>;
  modes: { aiAgent: AiAgentMode; translation: TranslationMode } & AiModule['modes'];
  selfTest(actor: string): Promise<MediaSelfTestResult>;
  overview(runtimeConnected: boolean): Promise<AiOverviewView>;
  settingsView(): Promise<AiSettingsView>;
  /** 0.9.0 (D7): attaches the workstation AI / translation session gate (absent: no change). */
  setCapacityGate(gate: AiCapacityGate | undefined): void;
}

export interface AiSettingsView {
  enabled: boolean;
  limits: { maxConcurrentSessions: number; maxConcurrentTranslations: number; latencyWarnMs: number };
  media: { portMin: number; portMax: number; byteOrder: 'auto' | 'be' | 'le'; leadMs: number };
  transcription: { mode: 'off' | 'on_demand' | 'auto'; providerId: string | null; model: string | null; summaries: boolean; summaryProviderId: string | null; retentionDays: number };
}
export interface AiOverviewView {
  enabled: boolean;
  runtimeConnected: boolean;
  compliance: { acknowledged: boolean; at: string | null; version: string | null; currentVersion: string; text: string };
  media: { state: 'stopped' | 'starting' | 'ready' | 'degraded' | 'unavailable'; mode: 'worker' | 'inline'; activeSessions: number; portRange: [number, number]; lastSelfTest: MediaSelfTestResult | null; loopLagMaxMs: number | null };
  providers: { total: number; ok: number; blocked: number; error: number };
  active: { agents: number; translations: number };
  today: UsageCountersOut & { sessions: number };
  settings: AiSettingsView;
  blockers: string[];
}

const MAX_TTS_CHARS = 1000;

export function createAiModule(deps: AiModuleDeps): AiModuleImpl {
  const { store, vault, audit, now } = deps;
  const log = (level: 'warn' | 'error', msg: string) => console[level === 'warn' ? 'warn' : 'error'](`[ai] ${msg}`);
  const runtime = deps.runtime as unknown as RuntimeSurface;
  const testing = deps.options?.testing;

  const settings = new AiSettingsService(store, audit, now);
  const providers = new ProviderService(store, vault, audit, now, testing);
  const policies = new AppAiPolicyService(store, audit, now);
  providers.setPolicyCheck(async (appId, providerId) => (await policies.get(appId)).allowedProviderIds.includes(providerId));
  const usage = new UsageService(store, now, log);
  const transcripts = new TranscriptService(store, audit, now, new TranscriptCrypto(deps.transcriptKey));
  const agents = new AgentService(store, audit, providers, deps.prompts, now);
  const media = new MediaHost({ inline: deps.options?.media?.inline, log });
  const disclosure = new DisclosureService(store, audit, now);
  agents.useDisclosure(disclosure);
  // The worker reports every provider stage outcome; the shared breaker (ADR-65) decides at the next session start.
  media.setProviderHandler((m) => (m.ok ? providers.noteSuccess(m.providerId, m.capability) : providers.noteFailure(m.providerId, m.capability)));
  const jobs = new AiJobsService(store, settings, providers, transcripts, runtime, now, log, deps.options?.jobs?.pollMs, deps.recordings?.openStored ? (rec) => deps.recordings!.openStored!(rec) : undefined);
  const modeDeps: ModeDeps = { store, audit, now, settings, providers, agents, disclosure, usage, policies, transcripts, media, recordings: deps.recordings, voiceHost: deps.voiceHost, prompts: deps.prompts, runtime, testing, log };
  const aiAgent = new AiAgentMode(modeDeps);
  const translation = new TranslationMode(modeDeps);
  let lastSelfTest = 0;

  const settingsView = async (): Promise<AiSettingsView> => {
    const s = await settings.get();
    return { enabled: s.enabled, limits: s.limits, media: { portMin: s.media.portMin, portMax: s.media.portMax, byteOrder: s.media.byteOrder, leadMs: s.media.leadMs }, transcription: s.transcription };
  };

  const overview = async (runtimeConnected: boolean): Promise<AiOverviewView> => {
    const s = await settings.get();
    const provs = await aiCol<{ status: string; enabled: boolean; secret_id: string | null }>(store, 'ai_providers').find({}, { limit: 200 }).toArray();
    const today = await usage.today('owner');
    const st = s.media.selfTest as MediaSelfTestResult | null;
    const providersSummary = { total: provs.length, ok: provs.filter((p) => p.enabled && p.status === 'ok').length, blocked: provs.filter((p) => !p.secret_id).length, error: provs.filter((p) => p.enabled && p.status === 'error').length };
    const blockers: string[] = [];
    if (!s.compliance.acknowledged) blockers.push('The data-processing notice has not been acknowledged (owner action, step-up required).');
    if (!s.enabled) blockers.push('AI features are switched off.');
    if (provs.length === 0) blockers.push('No AI provider is configured. Agents, translators, TTS prompts and transcription need one.');
    else if (providersSummary.blocked === provs.length) blockers.push('Every AI provider is missing its API key (BLOCKED until the owner enters a key).');
    if (!runtimeConnected) blockers.push('Asterisk is not connected to the call runtime.');
    if (media.state !== 'ready') blockers.push(`The media engine is ${media.state}.`);
    else if (!st || !st.ok) blockers.push('The media self-test has not passed yet; run it from the AI providers page.');
    const sessions = today.sessions;
    return {
      enabled: s.enabled,
      runtimeConnected,
      compliance: { acknowledged: s.compliance.acknowledged, at: s.compliance.at, version: s.compliance.version, currentVersion: s.compliance.currentVersion, text: s.compliance.text.join('\n\n') },
      media: { state: media.state, mode: media.mode, activeSessions: media.activeKeys, portRange: [s.media.portMin, s.media.portMax], lastSelfTest: st, loopLagMaxMs: media.lagMaxMs || null },
      providers: providersSummary,
      active: { agents: aiAgent.activeCount(), translations: translation.activeCount() },
      today: { sessions, ...flat(today as unknown as Record<string, number>) },
      settings: await settingsView(),
      blockers,
    };
  };
  void dayOf;

  const synthesize = async (req: TtsRequest, _actor: Actor): Promise<Pcm16> => {
    if (!req.text.trim() || req.text.length > MAX_TTS_CHARS) throw new AiError('validation_failed', `text must be 1-${MAX_TTS_CHARS} characters`);
    if (req.appId) {
      // Prompt synthesis is charged to the owner's provider key: it counts against the application's daily TTS budget.
      const cap = (await policies.get(req.appId)).maxTtsCharsPerDay;
      if (cap !== null && cap !== undefined && (await usage.today(`app:${req.appId}`)).tts_chars + req.text.length > cap) throw new AiError('ai_budget_exceeded', 'the daily speech synthesis budget of this application is used up');
    }
    const { doc, stages } = await providers.stages('tts', req.providerId, req.appId ?? null);
    if (req.appId) await settings.requireReady();
    if (providers.isOpen(doc._id, 'tts')) throw new AiError('provider_error', 'the provider is temporarily unavailable (circuit open)', { code: 'unavailable' });
    if (!stages.tts) throw new AiError('capability_not_supported', 'the provider cannot synthesize speech');
    const parts: Int16Array[] = [];
    try {
      for await (const c of stages.tts.synthesize(req.text, { voice: req.voice ?? doc.default_voice ?? undefined, model: req.model ?? doc.models.tts, lang: req.lang })) parts.push(c);
    } catch (e) {
      providers.noteFailure(doc._id, 'tts');
      const code = (e as { code?: string }).code ?? 'unavailable';
      throw new AiError('provider_error', e instanceof Error ? e.message.slice(0, 200) : 'speech synthesis failed', { code });
    }
    providers.noteSuccess(doc._id, 'tts');
    const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    if (out.length === 0) throw new AiError('provider_error', 'the provider returned no audio', { code: 'bad_response' });
    usage.record({ appId: req.appId ?? null, providerId: doc._id }, { tts_chars: req.text.length, audio_out_ms: Math.round(out.length / 16) });
    return { samples: out, sampleRate: 16000 };
  };

  const resolveAgent: AiModule['resolveAgent'] = (agentId, o) => agents.resolve(agentId, o) as Promise<ResolvedAgent | null>;

  const outboundHook: AiOutboundHook = async (i) => {
    const s = await settings.requireReady();
    void s;
    const pol = await policies.get(i.appId);
    if (!pol.enabled) throw new AiError('ai_disabled', 'AI is not enabled for this application');
    if (!pol.outboundAiAllowed) throw new AiError('ai_budget_exceeded', 'outbound AI calls are not allowed for this application');
    const agent = await agents.load(i.agentId, { appId: i.appId, kind: 'voice_agent' });
    if (!agent) throw new AiError('not_found', 'the AI agent was not found or is not published');
    if (agent.doc.app_id !== i.appId && !pol.allowedAgentIds.includes(agent.doc._id)) throw new AiError('target_not_allowed', 'this agent is not available to the application');
    // D7: the workstation's AI session slot is taken before anyone is dialled (refused: ai_capacity, nothing rings).
    const undo = await admitBeforeDial(modeDeps, { sessionId: i.sessionId, appId: i.appId, tenantId: i.tenantId });
    try {
      await runtime.originateManaged({ sessionId: i.sessionId, target: { kind: 'external', viaEndpointId: i.endpointId, destination: i.destination }, controller: { kind: 'ai_agent', agentId: i.agentId, language: i.language }, actor: i.actor, metadata: i.metadata });
    } catch (e) {
      undo();
      throw e;
    }
  };

  return {
    settings, providers, agents, policies, usage, transcripts, jobs, media, disclosure,
    circuits: () => providers.openCircuits(),
    setCapacityGate(gate: AiCapacityGate | undefined) {
      modeDeps.capacityGate = gate;
    },
    modes: { aiAgent, translation } as AiModuleImpl['modes'],
    synthesize,
    resolveAgent,
    outboundHook,
    start() {
      // The orchestrator logs the handover result; keep it on the AI session.
      runtime.on('call.event', (e) => {
        if (e.type !== 'ai_handover') return;
        const result = e.data.result === 'answered' ? 'answered' : 'failed';
        void aiCol(store, 'ai_sessions').updateOne({ call_session_id: e.sessionId, handover: { $ne: null } }, { $set: { 'handover.result': result } }).catch(() => undefined);
      });
      // Rows written before 0015 are encrypted in the background; each stays readable meanwhile (ADR-113).
      void transcripts.encryptExisting().catch((e) => log('warn', `transcript encryption pass stopped: ${String(e).slice(0, 120)}`));
      media.start();
      usage.start();
      jobs.start();
    },
    async stop() {
      jobs.stop();
      await usage.stop();
      await media.stop();
    },
    overview,
    settingsView,
    async selfTest(actor: string): Promise<MediaSelfTestResult> {
      const t = Date.now();
      if (t - lastSelfTest < 60_000) throw new AiError('rate_limited', 'the media self-test can run once a minute');
      lastSelfTest = t;
      const ari = runtime.ari();
      if (!ari) throw new AiError('runtime_unavailable', 'Asterisk is not connected');
      const cur = await settings.get();
      const r = await runMediaSelfTest({ ari, host: media, app: 'bz-calls', settings: { ...cur.media, byteOrder: effectiveByteOrder(cur.media) }, now });
      await settings.storeMediaSelfTest({ ...r }, actor);
      return r;
    },
  };
}

/** Narrowing helpers for the controllers. */
export type { AiAgentSpec, TranslationSpec, ModeHandler, RequestMeta };
export { aiCol };
