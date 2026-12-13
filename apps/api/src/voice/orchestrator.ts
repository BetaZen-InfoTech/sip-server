import type { Store } from '../database/mongo';
import type { RequestMeta } from '../jobs/job.service';
import type { AuditLog, ActorType } from '../security/audit-log';
import { CallError } from '../telephony/call-model';
import type { CallRuntime } from '../telephony/call-runtime';
import type { AiModule } from '../ai/contracts';
import type { Actor, AiAgentSpec, HandoverTarget, InboundRouteQuery, ManagedCall, ManagedOriginateSpec, ModeHandler, ModeOutcome, PromptStore, RouteDecision, TranslationSpec, VoiceController, VoiceEvent, VoiceHost, VoiceOrchestratorApi } from './contracts';
import type { DidRoutesService } from './did-routes.service';
import { VoiceError } from './errors';
import { aiHandoverNode, type IvrOutcome } from './ivr-engine';
import { IvrRunner } from './ivr-runner';
import type { IvrService } from './ivr.service';
import type { IvrTasksService } from './ivr-tasks.service';

/**
 * The voice orchestrator (design §5.7): decides how a call is controlled (IVR, AI agent, translation or
 * plain human), drives the mode transitions and implements the handover. State lives in memory only;
 * the session document holds the durable `mode`. All hooks run on the call's serialized chain.
 */

interface SessionState {
  runner?: IvrRunner;
  active?: 'ai_agent' | 'translation';
  agentId?: string;
  lang: string;
  origin: AiAgentSpec['origin'];
  did: string | null;
  handover?: { legId: string; agentId: string | null; viaIvr: boolean };
  bye?: { playbackId: string | null };
}

const auditType = (a: Actor): ActorType => (a.type === 'application' ? 'application' : a.type === 'system' ? 'system' : 'owner');
const SYSTEM: Actor = { type: 'system', id: 'voice', appId: null };

interface AgentRow {
  _id: string;
  kind: string;
  app_id: string | null;
  draft: { handover?: { target?: HandoverTarget | null }; languages?: { default?: string } };
  published_version: number | null;
  archived_at: Date | null;
}

export class VoiceOrchestrator implements VoiceController, VoiceOrchestratorApi {
  private readonly sessions = new Map<string, SessionState>();
  private ai: AiModule | null = null;
  private tasks: IvrTasksService | null = null;
  private runtime: CallRuntime | null = null;

  readonly host: VoiceHost = {
    withCall: (sid, fn) => this.rt().withManagedCall(sid, fn),
    modeFinished: (call, outcome) => this.modeFinished(call, outcome),
  };

  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
    private readonly ivr: IvrService,
    private readonly prompts: PromptStore,
    private readonly didRoutes: DidRoutesService,
    private readonly log: (level: 'warn' | 'error', msg: string) => void = () => undefined,
  ) {}

  attachRuntime(rt: CallRuntime): void {
    this.runtime = rt;
  }
  useAi(ai: AiModule): void {
    this.ai = ai;
  }
  /** The API tool and call-back work of the IVR nodes. */
  useTasks(t: IvrTasksService): void {
    this.tasks = t;
  }
  private rt(): CallRuntime {
    if (!this.runtime) throw new CallError('runtime_unavailable', 'the call runtime is not available');
    return this.runtime;
  }
  private get aiAgent(): ModeHandler<AiAgentSpec> | null {
    return this.ai?.modes.aiAgent ?? null;
  }
  private get translation(): ModeHandler<TranslationSpec> | null {
    return this.ai?.modes.translation ?? null;
  }

  // ------------------------------------------------------------------------------------------ VoiceController

  async route(q: InboundRouteQuery): Promise<RouteDecision | null> {
    const r = await this.didRoutes.decide(q.trunk, q.exten, (t) => (t.kind === 'ivr' ? this.ivr.isRunnable(t.flow_id) : this.agentRunnable(t.agent_id)));
    if (r.decision) this.sessions.set(q.sessionId, { lang: '', origin: 'did_route', did: r.did });
    return r.decision;
  }

  private async agentRunnable(id: string): Promise<boolean> {
    if (!this.ai) return false;
    const a = await this.store.col<AgentRow>('ai_agents').findOne({ _id: id }, { projection: { kind: 1, published_version: 1, archived_at: 1 } });
    return !!a && a.kind === 'voice_agent' && !a.archived_at && a.published_version !== null;
  }

  private state(call: ManagedCall): SessionState {
    const sid = call.info().sessionId;
    let st = this.sessions.get(sid);
    if (!st) {
      st = { lang: '', origin: 'api', did: call.info().did };
      this.sessions.set(sid, st);
    }
    return st;
  }

  async start(call: ManagedCall, d: RouteDecision | ManagedOriginateSpec['controller']): Promise<void> {
    const st = this.state(call);
    const info = call.info();
    st.did = st.did ?? info.did;
    try {
      if (d.kind === 'ivr') {
        const useDraft = 'useDraft' in d && d.useDraft === true;
        await this.startIvr(call, st, d.flowId, { draft: useDraft });
      } else {
        const lang = ('language' in d ? d.language : undefined) ?? '';
        st.origin = this.sessions.get(info.sessionId)?.origin === 'did_route' ? 'did_route' : 'outbound';
        await this.startAiMode(call, st, d.agentId, lang, st.origin, 'leave', 'useDraft' in d && d.useDraft === true);
      }
    } catch (err) {
      this.log('warn', `voice start failed on ${info.sessionId}: ${err instanceof Error ? err.message : String(err)}`);
      await call.logEvent('ivr_ended', { outcome: 'error' }).catch(() => undefined);
      await call.hangup('normal').catch(() => undefined);
    }
  }

  private async startIvr(call: ManagedCall, st: SessionState, flowId: string, o: { draft?: boolean; resume?: 'recover'; version?: number; ownerAppId?: string } = {}): Promise<void> {
    const pinned = await this.ivr.loadForRun(flowId, { draft: o.draft, version: o.version });
    if (!pinned) throw new VoiceError('flow_not_published', 'the flow cannot run');
    if (o.ownerAppId !== undefined && pinned.appId !== o.ownerAppId) throw new VoiceError('not_found', 'flow not found');
    const info = call.info();
    const settings = await this.ivr.settings();
    const runner = new IvrRunner(this.store, this.prompts, pinned, info.sessionId, info.from, st.did, settings, this.now, {
      startAi: (c, agentId, lang) => this.startAiMode(c, st, agentId, lang, 'ivr', 'leave', false),
      startTranslation: (c, translatorId, agentLegId) => this.startTranslationMode(c, st, translatorId, agentLegId, 'ivr'),
      apiTool: async (c, req) => (this.tasks ? this.tasks.callTool(c.info(), req).catch(() => ({ ok: false })) : { ok: false }),
      callback: async (c, req) => {
        try {
          const seen: { replayed?: boolean } = {};
          const row = await this.tasks?.requestCallback(c.info(), { ...req, lang: st.runner?.engine.lang ?? '' }, seen);
          if (!row) return false;
          if (seen.replayed) return true; // the same step again: the application already heard of this callback id
          await c.logEvent('callback_requested', { callbackId: row._id, flowId: req.flowId, node: req.node, number: row.number, dueAt: row.due_at.toISOString() }).catch(() => undefined);
          return true;
        } catch (err) {
          this.log('warn', `ivr callback request failed on ${c.info().sessionId}: ${err instanceof Error ? err.message : String(err)}`);
          return false;
        }
      },
      ended: (outcome) => this.onRunnerEnded(call.info().sessionId, outcome),
      log: this.log,
    });
    st.runner = runner;
    await call.setMode('ivr', { kind: 'ivr', id: flowId, version: pinned.version });
    await call.logEvent('ivr_started', { flowId, version: pinned.version }).catch(() => undefined);
    if (o.resume === 'recover') await runner.recover(call);
    else await runner.start(call);
  }

  private onRunnerEnded(sid: string, outcome: IvrOutcome): void {
    this.rt()
      .appendEvent(sid, 'ivr_ended', { outcome })
      .catch(() => undefined);
  }

  async onEvent(call: ManagedCall, ev: VoiceEvent): Promise<void> {
    const st = this.sessions.get(call.info().sessionId);
    if (!st) return;
    try {
      if (await this.ownEvent(call, st, ev)) return;
      if (st.active) {
        const h = st.active === 'ai_agent' ? this.aiAgent : this.translation;
        if (h && (await h.onEvent(call, ev))) return;
      }
      if (st.runner && !st.runner.finished) await st.runner.onEvent(call, ev);
    } catch (err) {
      this.log('warn', `voice event ${ev.type} failed on ${call.info().sessionId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Orchestrator-owned events: the handover leg and the closing prompt. */
  private async ownEvent(call: ManagedCall, st: SessionState, ev: VoiceEvent): Promise<boolean> {
    if (st.bye) {
      if (ev.type === 'playback_finished' || ev.type === 'playback_failed') {
        if (ev.playbackId !== st.bye.playbackId) return false;
        await call.hangup('normal');
        return true;
      }
      if (ev.type === 'timer' && ev.token === 'orch:bye') {
        await call.hangup('normal');
        return true;
      }
    }
    const h = st.handover;
    if (!h) return false;
    if (ev.type === 'leg_answered' && ev.legId === h.legId) {
      st.handover = undefined;
      await call.moh(false).catch(() => undefined);
      await call.setMode('human', null);
      await call.logEvent('ai_handover', { targetKind: 'dial', result: 'answered' }).catch(() => undefined);
      if (h.viaIvr && st.runner && !st.runner.finished) await st.runner.detach(call, 'ai');
      return true;
    }
    if ((ev.type === 'leg_failed' || ev.type === 'leg_gone') && ev.legId === h.legId) {
      st.handover = undefined;
      await call.moh(false).catch(() => undefined);
      await call.logEvent('ai_handover', { targetKind: 'dial', result: 'failed' }).catch(() => undefined);
      await this.handoverFailed(call, st, h);
      return true;
    }
    return false;
  }

  async onCallEnded(sessionId: string, reason: string): Promise<void> {
    const st = this.sessions.get(sessionId);
    this.sessions.delete(sessionId);
    if (!st) return;
    await st.runner?.ended('caller_hangup').catch(() => undefined);
    await this.aiAgent?.onCallEnded(sessionId, reason).catch((e: unknown) => this.log('error', `ai onCallEnded: ${String(e)}`));
    await this.translation?.onCallEnded(sessionId, reason).catch((e: unknown) => this.log('error', `translation onCallEnded: ${String(e)}`));
  }

  async onRecovered(call: ManagedCall): Promise<void> {
    const info = call.info();
    const st = this.state(call);
    try {
      if (info.mode === 'ivr' && info.modeRef?.kind === 'ivr') {
        await this.startIvr(call, st, info.modeRef.id, { resume: 'recover', version: info.modeRef.version > 0 ? info.modeRef.version : undefined });
      } else if (info.mode === 'ai_agent') {
        st.active = 'ai_agent';
        await this.aiAgent?.onRecovered(call);
      } else if (info.mode === 'translation') {
        st.active = 'translation';
        await this.translation?.onRecovered(call);
      }
    } catch (err) {
      this.log('warn', `voice recovery failed on ${info.sessionId}: ${err instanceof Error ? err.message : String(err)}`);
      await call.hangup('normal').catch(() => undefined);
    }
  }

  // ------------------------------------------------------------------------------------------ modes

  private async agentVersion(agentId: string, o: { draft: boolean; actor?: Actor }): Promise<{ version: number | 'draft'; row: AgentRow }> {
    const row = await this.store.col<AgentRow>('ai_agents').findOne({ _id: agentId });
    if (!row || row.kind !== 'voice_agent' || row.archived_at) throw new VoiceError('not_found', 'agent not found');
    if (o.draft || row.published_version === null) {
      if (!o.draft || (o.actor && o.actor.type === 'application')) throw new VoiceError('flow_not_published', 'publish the AI agent before using it');
      return { version: 'draft', row };
    }
    return { version: row.published_version, row };
  }

  private async startAiMode(call: ManagedCall, st: SessionState, agentId: string, lang: string, origin: AiAgentSpec['origin'], agentLeg: 'leave' | 'stay', draft: boolean, actor?: Actor): Promise<void> {
    const h = this.aiAgent;
    if (!h) throw new VoiceError('ai_disabled', 'AI calling is not available');
    const { version } = await this.agentVersion(agentId, { draft, actor });
    st.active = 'ai_agent';
    st.agentId = agentId;
    st.lang = lang || st.lang;
    st.origin = origin;
    try {
      await h.start(call, { agentId, version, language: lang || undefined, origin, agentLeg });
    } catch (err) {
      st.active = undefined;
      throw err;
    }
  }

  private async startTranslationMode(call: ManagedCall, st: SessionState, translatorId: string, agentLegId: string, origin: TranslationSpec['origin'], partyLegId?: string): Promise<void> {
    const h = this.translation;
    if (!h) throw new VoiceError('ai_disabled', 'AI calling is not available');
    const row = await this.store.col<AgentRow>('ai_agents').findOne({ _id: translatorId });
    if (!row || row.kind !== 'translator' || row.archived_at || row.published_version === null) throw new VoiceError('flow_not_published', 'publish the translator before using it');
    const party = partyLegId ?? call.info().legs.find((l) => l.role === 'caller')?.id;
    if (!party) throw new VoiceError('mode_conflict', 'no caller leg to translate');
    st.active = 'translation';
    try {
      await h.start(call, { translatorId, version: row.published_version, agentLegId, partyLegId: party, origin });
    } catch (err) {
      st.active = undefined;
      throw err;
    }
  }

  // ------------------------------------------------------------------------------------------ handover

  private async modeFinished(call: ManagedCall, outcome: ModeOutcome): Promise<void> {
    const st = this.sessions.get(call.info().sessionId);
    if (!st) return;
    const was = st.active;
    st.active = undefined;
    const runner = st.runner && !st.runner.finished ? st.runner : null;
    if (was === 'translation') {
      if (call.info().mode !== 'human') await call.setMode('human', null).catch(() => undefined);
      if (outcome.kind === 'failed' || outcome.kind === 'hangup') await call.hangup('normal').catch(() => undefined);
      return;
    }
    if (!was) return;
    // The AI worker, its media session and aux channel belong to this mode: close them whenever the mode ends on its own.
    if (was === 'ai_agent' && this.aiAgent) await this.aiAgent.stop(call, outcome.kind === 'handover' ? 'handover' : 'mode_switch').catch((e: unknown) => this.log('warn', `ai stop after finish: ${String(e).slice(0, 120)}`));
    if (outcome.kind === 'handover') return this.handover(call, st, outcome.target, runner);
    if (runner) return runner.onMode(call, outcome.kind === 'failed' ? 'failed' : 'completed');
    await call.hangup('normal').catch(() => undefined);
  }

  private async handover(call: ManagedCall, st: SessionState, given: HandoverTarget | null, runner: IvrRunner | null, ownerAppId?: string): Promise<void> {
    const agentId = st.agentId ?? null;
    if (runner) {
      const next = aiHandoverNode(runner.engine, runner.graph);
      if (next && !given) return runner.onMode(call, 'handover');
    }
    let target = given;
    if (!target && agentId) {
      const a = await this.store.col<AgentRow>('ai_agents').findOne({ _id: agentId });
      let cfg: { handover?: { target?: HandoverTarget | null } } | undefined = a?.draft;
      if (a?.published_version !== null && a?.published_version !== undefined) {
        const v = await this.store.col<{ config: { handover?: { target?: HandoverTarget | null } } }>('ai_agent_versions').findOne({ agent_id: agentId, version: a.published_version });
        cfg = v?.config ?? cfg;
      }
      target = cfg?.handover?.target ?? null;
    }
    const h = { legId: '', agentId, viaIvr: !!runner };
    if (!target) return this.handoverFailed(call, st, h);
    if (target.kind === 'ivr') {
      try {
        if (runner) await runner.detach(call, 'ai');
        await this.startIvr(call, st, target.flowId, { ownerAppId });
        await call.logEvent('ai_handover', { targetKind: 'ivr', result: 'answered' }).catch(() => undefined);
      } catch {
        await this.handoverFailed(call, st, h);
      }
      return;
    }
    await this.playOwned(call, agentId, 'hold', st);
    await call.moh(true).catch(() => undefined);
    try {
      h.legId = await call.dial(target, { timeoutSec: 30, autoJoin: true });
      st.handover = h;
    } catch (err) {
      await call.moh(false).catch(() => undefined);
      await call.logEvent('ai_handover', { targetKind: target.kind, result: 'failed' }).catch(() => undefined);
      this.log('warn', `handover dial refused on ${call.info().sessionId}: ${err instanceof Error ? err.message : String(err)}`);
      await this.handoverFailed(call, st, h);
    }
  }

  private async handoverFailed(call: ManagedCall, st: SessionState, h: { agentId: string | null; viaIvr: boolean }): Promise<void> {
    const runner = st.runner && !st.runner.finished ? st.runner : null;
    if (h.viaIvr && runner) return runner.onMode(call, 'failed');
    await this.closeWith(call, st, h.agentId, 'unavailable');
  }

  private async playOwned(call: ManagedCall, agentId: string | null, key: 'hold' | 'unavailable', st: SessionState): Promise<string | null> {
    if (!agentId) return null;
    const lang = st.lang || 'en';
    const m = await this.prompts.manifest({ kind: 'ai_agent', id: agentId }, [key], [lang]).catch(() => null);
    const sha = m?.manifest[key]?.[lang];
    if (!sha) return null;
    try {
      return await call.play(call.info().partyChannelId, this.prompts.mediaUri(sha));
    } catch {
      return null;
    }
  }

  private async closeWith(call: ManagedCall, st: SessionState, agentId: string | null, key: 'unavailable'): Promise<void> {
    const pb = await this.playOwned(call, agentId, key, st);
    if (!pb) {
      await call.hangup('normal').catch(() => undefined);
      return;
    }
    st.bye = { playbackId: pb };
    call.setTimer('orch:bye', 20_000);
  }

  // ------------------------------------------------------------------------------------------ VoiceOrchestratorApi

  private async audited(actor: Actor, action: string, sessionId: string, meta: RequestMeta | undefined, details: Record<string, string | number | boolean | null>): Promise<void> {
    await this.audit.append({ actorType: auditType(actor), actorId: actor.id, action, targetType: 'call', targetId: sessionId, result: 'success', ip: meta?.ip, requestId: meta?.requestId, details });
  }

  private owned(call: ManagedCall, actor: Actor): void {
    if (actor.type === 'application' && call.info().appId !== actor.appId) throw new VoiceError('not_found', 'call not found');
  }

  private upLegs(call: ManagedCall) {
    return call.info().legs.filter((l) => l.state === 'up' || l.state === 'held');
  }

  async startAi(sessionId: string, i: { agentId: string; agentLeg: 'leave' | 'stay'; language?: string }, actor: Actor, meta?: RequestMeta): Promise<void> {
    await this.rt().withManagedCall(sessionId, async (call) => {
      this.owned(call, actor);
      const info = call.info();
      const st = this.state(call);
      if (info.mode === 'ai_agent' || info.mode === 'translation') throw new CallError('mode_conflict', `the call is already in ${info.mode} mode`);
      if (info.mode === 'human') {
        const up = this.upLegs(call);
        const party = up.filter((l) => l.role === 'caller' || l.role === 'callee').length;
        if (party < 1 || up.some((l) => l.state === 'held')) throw new CallError('mode_conflict', 'the call must have its party connected and nothing on hold');
        if (i.agentLeg === 'leave') {
          // The legs other than the external party go; the party channel's leg stays.
          const partyLeg = up.find((l) => l.role === 'caller') ?? up[0]!;
          for (const l of up) if (l.id !== partyLeg.id) await call.hangupLeg(l.id);
        }
      }
      const runner = st.runner && !st.runner.finished ? st.runner : null;
      if (runner) await runner.detach(call, 'ai');
      await this.startAiMode(call, st, i.agentId, i.language ?? '', actor.type === 'owner' ? 'owner' : 'api', i.agentLeg, actor.type === 'owner', actor);
      await this.audited(actor, 'calls.ai.start', sessionId, meta, { agentId: i.agentId, agentLeg: i.agentLeg });
    });
  }

  async stopAi(sessionId: string, i: { handoverTo?: HandoverTarget | null }, actor: Actor, meta?: RequestMeta): Promise<void> {
    await this.rt().withManagedCall(sessionId, async (call) => {
      this.owned(call, actor);
      const st = this.state(call);
      if (call.info().mode !== 'ai_agent' || !this.aiAgent) throw new CallError('mode_conflict', 'the call is not in AI agent mode');
      await this.aiAgent.stop(call, actor.type === 'owner' ? 'owner' : 'api');
      st.active = undefined;
      if (i.handoverTo) await this.handover(call, st, i.handoverTo, null, actor.type === 'application' ? actor.appId ?? '' : undefined);
      else {
        const others = this.upLegs(call).filter((l) => l.id !== (call.info().legs.find((x) => x.role === 'caller')?.id ?? ''));
        if (others.length) await call.setMode('human', null);
        else await this.closeWith(call, st, st.agentId ?? null, 'unavailable');
      }
      await this.audited(actor, 'calls.ai.stop', sessionId, meta, { handover: !!i.handoverTo });
    });
  }

  async startTranslation(sessionId: string, i: { translatorId: string; agentLegId: string; partyLegId?: string }, actor: Actor, meta?: RequestMeta): Promise<void> {
    await this.rt().withManagedCall(sessionId, async (call) => {
      this.owned(call, actor);
      const info = call.info();
      if (info.mode !== 'human') throw new CallError('mode_conflict', `the call is in ${info.mode} mode`);
      const up = this.upLegs(call);
      if (up.length !== 2 || up.some((l) => l.state === 'held')) throw new CallError('mode_conflict', 'translation needs exactly two connected legs and nothing on hold');
      if (!up.some((l) => l.id === i.agentLegId) || (i.partyLegId && !up.some((l) => l.id === i.partyLegId))) throw new VoiceError('validation_failed', 'the legs do not belong to this call');
      await this.startTranslationMode(call, this.state(call), i.translatorId, i.agentLegId, actor.type === 'owner' ? 'owner' : 'api', i.partyLegId);
      await this.audited(actor, 'calls.translation.start', sessionId, meta, { translatorId: i.translatorId });
    });
  }

  async stopTranslation(sessionId: string, actor: Actor, meta?: RequestMeta): Promise<void> {
    await this.rt().withManagedCall(sessionId, async (call) => {
      this.owned(call, actor);
      if (call.info().mode !== 'translation' || !this.translation) throw new CallError('mode_conflict', 'the call is not in translation mode');
      await this.translation.stop(call, actor.type === 'owner' ? 'owner' : 'api');
      const st = this.state(call);
      st.active = undefined;
      if (call.info().mode !== 'human') await call.setMode('human', null);
      await this.audited(actor, 'calls.translation.stop', sessionId, meta, {});
    });
  }

  // ------------------------------------------------------------------------------------------ outbound AI (used by B's outbound hook)

  /** Used by the application API to start a call that an AI agent or an IVR flow controls. */
  originate(spec: ManagedOriginateSpec) {
    return this.rt().originateManaged(spec);
  }
  system(): Actor {
    return SYSTEM;
  }
}
