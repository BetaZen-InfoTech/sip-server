import type { Store } from '../database/mongo';
import type { DialTarget, ManagedCall, VoiceEvent } from './contracts';
import { initialState, step, type EngineAction, type EngineEnv, type EngineInput, type EngineState, type IvrOutcome } from './ivr-engine';
import type { IvrGraph } from './ivr-model';
import type { IvrRunDoc, PinnedFlow } from './ivr.service';
import { engineLimits, type IvrSettings } from './ivr.service';
import type { PromptStore } from './contracts';

/**
 * Executes the pure engine's actions against one live call (design §5.5). All methods run on the call's
 * serialized chain. Digits are only ever fed to the engine; they are never logged or persisted here.
 */

export interface RunnerHooks {
  /** Throws when the AI mode refuses to start; the runner then continues at the node's onFailure. */
  startAi(call: ManagedCall, agentId: string, lang: string): Promise<void>;
  startTranslation(call: ManagedCall, translatorId: string, agentLegId: string): Promise<void>;
  /** Calls the application's tool endpoint. Never throws: a failure is `{ ok: false }`. */
  apiTool(call: ManagedCall, req: { flowId: string; node: string; endpointId: string; tool: string; params: Record<string, string>; outputs: string[]; timeoutSec: number; lang: string }): Promise<{ ok: boolean; vars?: Record<string, string> }>;
  /** Stores a call-back request for the caller's own number. False = it could not be stored. */
  callback(call: ManagedCall, req: { flowId: string; node: string; delayMinutes: number }): Promise<boolean>;
  ended(outcome: IvrOutcome): void;
  log(level: 'warn' | 'error', msg: string): void;
}

const MAX_LOGGED_NODES = 100;
const PERSIST_EVERY = 5;
const MAX_PATH = 200;

export class IvrRunner {
  private state: EngineState;
  private readonly env: EngineEnv;
  private current: { engineId: number; queue: string[]; playbackId: string | null } | null = null;
  private dialLeg: string | null = null;
  /** Legs of a conference or queue node that have not answered or failed yet. */
  private groupLegs = new Set<string>();
  private groupMode: 'all' | 'first' = 'all';
  /** Legs of a queue that lost the race; one that answers anyway is hung up. */
  private readonly losers = new Set<string>();
  private lastAnsweredLeg: string | null = null;
  private logged = 0;
  private pending: { node: string; type: string; at: Date }[] = [];
  private lastNode = '';
  private done = false;
  readonly flowId: string;
  readonly version: number;

  constructor(
    private readonly store: Store,
    private readonly prompts: PromptStore,
    private readonly flow: PinnedFlow,
    private readonly sessionId: string,
    caller: string,
    did: string | null,
    settings: IvrSettings,
    private readonly now: () => Date,
    private readonly hooks: RunnerHooks,
  ) {
    this.flowId = flow.flowId;
    this.version = flow.version;
    const manifest = flow.manifest;
    this.env = {
      graph: flow.graph,
      caller,
      did,
      nowMs: now().getTime(),
      limits: engineLimits(flow.graph, settings),
      media: (key, lang) => {
        const sha = manifest[key]?.[lang];
        return sha ? this.prompts.mediaUri(sha) : null;
      },
    };
    this.state = initialState(this.env);
  }

  get graph(): IvrGraph {
    return this.flow.graph;
  }
  get finished(): boolean {
    return this.done;
  }
  /** In-memory engine state (used by the orchestrator to resolve `onHandover`). */
  get engine(): EngineState {
    return this.state;
  }

  private runs() {
    return this.store.col<IvrRunDoc>('ivr_runs');
  }

  async start(call: ManagedCall): Promise<void> {
    await this.runs().updateOne(
      { _id: this.sessionId },
      { $set: { flow_id: this.flow.flowId, version: this.flow.version, started_at: this.now(), outcome: null, ended_at: null, steps: 0, lang: this.state.lang, error: null }, $setOnInsert: { path: [] } },
      { upsert: true },
    );
    await this.feed(call, { t: 'start' });
  }

  /** After an API restart: continue at the fallback node (the old media and timers are gone). */
  async recover(call: ManagedCall): Promise<void> {
    await this.runs().updateOne({ _id: this.sessionId }, { $set: { flow_id: this.flow.flowId, version: this.flow.version, outcome: null, ended_at: null }, $setOnInsert: { started_at: this.now(), path: [] } }, { upsert: true });
    await this.feed(call, { t: 'recover' });
  }

  async onEvent(call: ManagedCall, ev: VoiceEvent): Promise<boolean> {
    if (ev.type === 'leg_answered' && this.losers.delete(ev.legId)) {
      await call.hangupLeg(ev.legId, 16).catch(() => undefined);
      return true;
    }
    if (this.done) return false;
    switch (ev.type) {
      case 'dtmf':
        if (ev.channelId !== call.info().partyChannelId) return true;
        await this.feed(call, { t: 'digit', d: ev.digit });
        return true;
      case 'timer':
        if (!ev.token.startsWith('ivr:')) return false;
        await this.feed(call, { t: 'timer', token: ev.token });
        return true;
      case 'playback_finished':
      case 'playback_failed': {
        const cur = this.current;
        if (!cur || cur.playbackId !== ev.playbackId) return !!cur;
        cur.playbackId = null;
        if (ev.type === 'playback_failed') {
          this.current = null;
          await this.feed(call, { t: 'playback', id: cur.engineId, ok: false });
          return true;
        }
        await this.playNext(call, cur);
        return true;
      }
      case 'leg_answered':
        if (this.groupLegs.has(ev.legId)) return this.groupAnswered(call, ev.legId);
        if (ev.legId !== this.dialLeg) return false;
        this.lastAnsweredLeg = ev.legId;
        this.dialLeg = null;
        await this.feed(call, { t: 'dial', result: 'answered' });
        return true;
      case 'leg_failed':
      case 'leg_gone':
        if (this.groupLegs.delete(ev.legId)) {
          if (this.groupLegs.size === 0 && this.state.phase === 'dial') await this.feed(call, { t: 'dial', result: 'failed' });
          return true;
        }
        if (ev.legId !== this.dialLeg) return false;
        this.dialLeg = null;
        await this.feed(call, { t: 'dial', result: 'failed' });
        return true;
      default:
        return false;
    }
  }

  private async groupAnswered(call: ManagedCall, legId: string): Promise<boolean> {
    this.lastAnsweredLeg = legId;
    this.groupLegs.delete(legId);
    if (this.groupMode === 'first') {
      for (const other of this.groupLegs) {
        this.losers.add(other);
        await call.cancelLeg(other).catch(() => undefined);
      }
      this.groupLegs.clear();
    } else {
      // A conference keeps ringing the others: whoever answers later joins the same bridge on its own.
      this.groupLegs.clear();
    }
    await this.feed(call, { t: 'dial', result: 'answered' });
    return true;
  }

  /** The AI mode ended (see the orchestrator): continue the flow. */
  async onMode(call: ManagedCall, outcome: 'handover' | 'failed' | 'completed'): Promise<void> {
    if (this.done) return;
    await this.feed(call, { t: 'mode', outcome });
  }

  /** The flow stops without a hangup: another mode took the call over (AI started by the owner, for example). */
  async detach(call: ManagedCall, outcome: IvrOutcome): Promise<void> {
    if (this.done) return;
    await this.silence(call);
    this.state.ended = true;
    await this.finish(outcome);
  }

  /** The caller hung up or the call ended. */
  async ended(outcome: IvrOutcome): Promise<void> {
    if (this.done) return;
    this.state.ended = true;
    this.current = null;
    await this.finish(outcome);
  }

  // ------------------------------------------------------------------------------------------ internals

  private async silence(call: ManagedCall): Promise<void> {
    if (this.state.timer) call.clearTimer(this.state.timer);
    const cur = this.current;
    this.current = null;
    if (cur?.playbackId) await call.stopPlayback(cur.playbackId).catch(() => undefined);
  }

  private async feed(call: ManagedCall, first: EngineInput): Promise<void> {
    const queue: EngineInput[] = [first];
    let guard = 0;
    while (queue.length && !this.done && guard++ < 200) {
      const input = queue.shift()!;
      this.env.nowMs = this.now().getTime();
      const r = step(this.state, input, this.env);
      this.state = r.state;
      for (const a of r.actions) {
        const follow = await this.exec(call, a).catch((err: unknown) => {
          this.hooks.log('warn', `ivr action ${a.a} failed on ${this.sessionId}: ${err instanceof Error ? err.message : String(err)}`);
          return this.failureInput(a);
        });
        if (follow) queue.push(follow);
      }
    }
  }

  private failureInput(a: EngineAction): EngineInput | null {
    switch (a.a) {
      case 'play':
        return { t: 'playback', id: a.id, ok: false };
      case 'dial':
        return { t: 'dial', result: 'failed' };
      case 'dialGroup':
        return { t: 'dial', result: 'failed' };
      case 'apiTool':
      case 'callback':
      case 'voicemailStop':
        return { t: 'task', id: a.id, ok: false };
      case 'voicemailStart':
        return { t: 'task', id: 0, ok: false };
      case 'startAi':
      case 'startTranslation':
        return { t: 'mode', outcome: 'failed' };
      default:
        return null;
    }
  }

  private async exec(call: ManagedCall, a: EngineAction): Promise<EngineInput | null> {
    switch (a.a) {
      case 'play': {
        this.current = { engineId: a.id, queue: [...a.media], playbackId: null };
        return this.playNext(call, this.current, true);
      }
      case 'stopPlayback': {
        const cur = this.current;
        this.current = null;
        if (cur?.playbackId) await call.stopPlayback(cur.playbackId).catch(() => undefined);
        return null;
      }
      case 'setTimer':
        call.setTimer(a.token, a.ms);
        return null;
      case 'clearTimer':
        call.clearTimer(a.token);
        return null;
      case 'ringback':
        if (a.kind === 'moh') await call.moh(a.on);
        else await call.ringback(a.on);
        return null;
      case 'dial': {
        this.dialLeg = await call.dial(a.target as DialTarget, { timeoutSec: a.timeoutSec, autoJoin: true });
        return null;
      }
      case 'dialGroup': {
        this.groupMode = a.mode;
        this.groupLegs = new Set();
        for (const t of a.targets) {
          try {
            this.groupLegs.add(await call.dial(t as DialTarget, { timeoutSec: a.timeoutSec, autoJoin: true }));
          } catch (err) {
            this.hooks.log('warn', `ivr group dial refused on ${this.sessionId}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        return this.groupLegs.size ? null : { t: 'dial', result: 'failed' };
      }
      case 'apiTool': {
        const r = await this.hooks.apiTool(call, { flowId: this.flowId, node: a.node, endpointId: a.endpointId, tool: a.tool, params: a.params, outputs: a.outputs, timeoutSec: a.timeoutSec, lang: this.state.lang });
        return { t: 'task', id: a.id, ok: r.ok, ...(r.vars ? { vars: r.vars } : {}) };
      }
      case 'callback':
        return { t: 'task', id: a.id, ok: await this.hooks.callback(call, { flowId: this.flowId, node: this.lastNode, delayMinutes: a.delayMinutes }) };
      case 'voicemailStart':
        if (!call.voicemailStart) throw new Error('voicemail is not available in this runtime');
        await call.voicemailStart({ maxSec: a.maxSec, flowId: this.flowId, node: this.lastNode });
        return null;
      case 'voicemailStop':
        if (!call.voicemailStop) throw new Error('voicemail is not available in this runtime');
        await call.voicemailStop();
        return { t: 'task', id: a.id, ok: true };
      case 'startAi':
        await this.hooks.startAi(call, a.agentId, a.lang);
        return null;
      case 'startTranslation':
        if (!this.lastAnsweredLeg) return { t: 'mode', outcome: 'failed' };
        await this.hooks.startTranslation(call, a.translatorId, this.lastAnsweredLeg);
        return null;
      case 'setMode':
        await call.setMode('human', null);
        return null;
      case 'hangup':
        await call.hangup(a.reason);
        return null;
      case 'log':
        await this.logNode(call, a.node, a.type);
        return null;
      case 'end':
        await this.finish(a.outcome);
        return null;
    }
  }

  /** Plays the next prompt of the current list; resolves to the engine input when the list is done or failed. */
  private async playNext(call: ManagedCall, cur: { engineId: number; queue: string[]; playbackId: string | null }, fromAction = false): Promise<EngineInput | null> {
    const media = cur.queue.shift();
    if (media === undefined) {
      if (this.current === cur) this.current = null;
      const input: EngineInput = { t: 'playback', id: cur.engineId, ok: true };
      if (fromAction) return input;
      await this.feed(call, input);
      return null;
    }
    try {
      cur.playbackId = await call.play(call.info().partyChannelId, media);
    } catch (err) {
      this.hooks.log('warn', `ivr play failed on ${this.sessionId}: ${err instanceof Error ? err.message : String(err)}`);
      if (this.current === cur) this.current = null;
      const input: EngineInput = { t: 'playback', id: cur.engineId, ok: false };
      if (fromAction) return input;
      await this.feed(call, input);
    }
    return null;
  }

  private async logNode(call: ManagedCall, node: string, type: string): Promise<void> {
    this.lastNode = node;
    this.pending.push({ node, type, at: this.now() });
    if (this.logged < MAX_LOGGED_NODES) {
      this.logged++;
      await call.logEvent('ivr_node', { node, type }).catch(() => undefined);
    }
    if (this.pending.length >= PERSIST_EVERY) await this.flush();
  }

  private async flush(extra: Partial<IvrRunDoc> = {}): Promise<void> {
    const entries = this.pending;
    this.pending = [];
    const update: Record<string, unknown> = { $set: { steps: this.state.steps, lang: this.state.lang, ...extra } };
    if (entries.length) update.$push = { path: { $each: entries, $slice: -MAX_PATH } };
    await this.runs().updateOne({ _id: this.sessionId }, update).catch((err: unknown) => this.hooks.log('warn', `ivr run persist failed: ${err instanceof Error ? err.message : String(err)}`));
  }

  private async finish(natural: IvrOutcome): Promise<void> {
    if (this.done) return;
    this.done = true;
    const outcome = natural === 'hangup' && this.state.outcomeHint ? this.state.outcomeHint : natural;
    await this.flush({ outcome, ended_at: this.now(), ...(outcome === 'error' ? { error: `runtime error at ${this.lastNode || 'start'}` } : {}) });
    this.hooks.ended(outcome);
  }
}
