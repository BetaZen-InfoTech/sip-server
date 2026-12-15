import { EventEmitter } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { isDuplicateKey, type Store } from '../database/mongo';
import type { CallEventSink, CallOwnershipResolver, OptOutChecker } from '../apps/contracts';
import type { RequestMeta } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import { AriClient, AriError, loadAriConfig, seg, type AriChannel, type AriEvent, type AriSocket } from './ari-client';
import {
  ARI_APP,
  CallError,
  CallSettingsInput,
  DEFAULT_LIMITS,
  FINAL_STATES,
  MAX_LEGS_PER_BRIDGE,
  MAX_LEGS_PER_SESSION,
  PARK_DEFAULT_SECONDS,
  PARK_MAX_SECONDS,
  SETTING_APPLIED_RUNTIME_MODE,
  SETTING_ARI_STARTUP,
  SETTING_LIMITS,
  SETTING_OUTBOUND_BLOCKED,
  SETTING_RUNTIME_MODE,
  cleanEventData,
  isFinal,
  isInternalDestination,
  isLive,
  reasonFromCause,
  transition,
  type ActiveCallsResponse,
  type CallEventDoc,
  type CallEventName,
  type CallLegDoc,
  type CallSessionDoc,
  type CallState,
  type EndReason,
  type ParkedCallsResponse,
  type RecordingDoc,
  type RuntimeStatusView,
  type UncontrolledChannelView,
  sessionView,
} from './call-model';
import { JOIN_TOKEN_RE } from '../rtc/contracts';
import type { ActiveSessionSnapshot, FraudGuard, FraudLimits } from '../security/fraud/contracts'; // Phase 13
import type { RingCoordinator, RingPolicySnapshot } from '../rtc/ring-model';
import type { RecordingService } from './recording.service';
import type { MetaCallHooks } from './meta-hooks'; // Phase 11
import type { DidDoc, EndpointDoc, TrunkDoc } from './sip.service';
import { E164_RE, formatNumber } from './sip-model';
// Phase 10
import type { SupervisionCallInfo, SupervisionHandle, SupervisionHook } from './supervision-contracts';
import { fallbackReasonOf, type DidPolicy, type ResolvedTarget } from '../voice/did-routing-model'; // WP2
import { AUX_CHANNEL_RE, MEDIA_RE, PLAYBACK_RE, type DialTarget, type ManagedCall, type ManagedOriginateSpec, type RouteDecision, type VoiceController, type VoiceEvent } from '../voice/contracts';

const MAX_QUEUE = 10_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{2,31}$/;
const TRUNK_RE = /^[a-z0-9][a-z0-9-]{1,30}$/;
const OUT_CHANNEL_RE = /^PJSIP\/([a-z0-9][a-z0-9_.-]{2,31})-[0-9a-f]{8}$/;
const ORIGINATED_CHANNEL_RE = /^bz-o-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const INBOUND_CTX_RE = /^bz-in-([a-z0-9][a-z0-9-]{1,30})$/;
/** Join attempts: this many refusals per user name within the window block it (token guessing). */
const JOIN_FAIL_LIMIT = 10;
const JOIN_FAIL_WINDOW_MS = 5 * 60_000;
const RING_SWEEP_MS = 60_000;
type RingTimerKind = 'ring' | 'join' | 'reconnect';

interface SettingDoc {
  _id: string;
  value: unknown;
  updated_at: Date;
  updated_by: string;
}

export interface CallRuntimeOptions {
  nodeId?: string;
  healthIntervalMs?: number;
  backoffInitialMs?: number;
  backoffMaxMs?: number;
  replacedBackoffMs?: number;
  /** Channels newer than this are not treated as orphans during reconciliation (calls being set up). */
  orphanMinAgeMs?: number;
  /** CALL-03: the shortest park timeout an owner may ask for (seconds). Tests use a small value. */
  parkMinSeconds?: number;
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void;
}

interface Transfer {
  newLeg: string;
  oldLeg: string;
}

/**
 * 0.9.0 (design D7): workstation channel admission (the Bizenly capacity gate). Called after ownership is stamped on a
 * new session and before it is inserted, rung or bridged; `release` when the session ends. Absent: no behaviour change.
 */
export interface CallCapacityGate {
  admit(input: { sessionId: string; appId: string | null; tenantId: string | null; did: string | null; direction: 'inbound' | 'outbound' | 'internal' }): Promise<{ ok: true } | { ok: false; limit: string; reason: string }>;
  /** Frees the call's channel and the AI / translation slots held for it (idempotent). */
  release(sessionId: string): Promise<void>;
  /** The workstation's AI session slot of an inbound call routed to an AI agent, taken before the call is answered. */
  admitAi?(input: { id: string; kind: 'ai' | 'translation'; appId: string | null; tenantId: string | null }): Promise<{ ok: true } | { ok: false; limit: string; reason: string }>;
}

/** D9: DIDs in these allocation states present no caller ID (documents without the field are not matched by $nin). */
const CALLER_ID_BLOCKED = ['release_pending', 'quarantined', 'released', 'retired'];

export interface RuntimeCallEvent {
  sessionId: string;
  type: string;
  legId: string | null;
  data: Record<string, string | number | boolean | null>;
}

/**
 * The call runtime (SIP-07): a Stasis application that owns each call from the moment Asterisk's
 * dialplan hands it over. It bridges the caller to the callee itself, which is what makes hold,
 * mute, transfer, merge, recording and live control possible.
 *
 * Rules that keep it safe:
 *  - external dial strings are rebuilt from the database, never taken from a channel (toll fraud);
 *  - events and commands for one call run strictly in order on that call's promise chain, and no
 *    step ever waits for an event, so nothing can deadlock;
 *  - the database holds the truth: after a restart the sessions are reconciled with Asterisk;
 *  - anything that cannot be confirmed by ARI is reported as failed, never as success.
 */
/** How long the fallback endpoint of a DID rings (the owner's "after X seconds" is the primary ring time). */
const DID_FALLBACK_RING_SEC = 30;
/** How far back a start looks for calls that ended without their final event (a crash between the two writes). */
const FINAL_EVENT_REPAIR_WINDOW_MS = 6 * 3_600_000;
export class CallRuntime extends EventEmitter {
  private ariClient: AriClient | null = null;
  private socket: AriSocket | null = null;
  private connected = false;
  private connectedSince: Date | null = null;
  private lastError: string | null = null;
  private startupTime: string | null = null;
  private stopped = true;
  private backoffMs: number;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private healthTimer: NodeJS.Timeout | null = null;
  private healthFailures = 0;
  private connectGeneration = 0;

  private readonly sessions = new Map<string, CallSessionDoc>();
  private readonly chan = new Map<string, string>();
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly seqs = new Map<string, number>();
  private readonly starting = new Set<string>();
  private readonly newSid = new Map<string, string>();
  private readonly hints = new Map<string, EndReason>();
  private readonly transfers = new Map<string, Transfer>();
  /** CALL-03: one timer per parked call (the state itself is in the session document, so a restart re-arms it). */
  private readonly parkTimers = new Map<string, NodeJS.Timeout>();
  private readonly cps = new Map<string, number[]>();
  /** Calls admitted but not yet in `sessions` (slot reserved synchronously so limits cannot be overshot). */
  private readonly reserved = new Map<string, string | null>();
  /** Channels and bridges of finished calls that Asterisk could not be told to drop (ARI was away). */
  private readonly leftovers = { channels: new Map<string, number | undefined>(), bridges: new Set<string>() };
  private readonly dtmfSeen = new Map<string, number>();
  private pending = 0;
  /** Phase 8 hooks: call-event routing (outbox) and call ownership (application tenancy). Optional: without them the runtime is unchanged. */
  private sink: CallEventSink | undefined;
  private ownership: CallOwnershipResolver | undefined;
  /** Phase 9 hook: ring sessions (pull-to-join incoming calls). Without it every call is dialled to SIP contacts as before. */
  private ring: RingCoordinator | undefined;
  private readonly ringTimers = new Map<string, NodeJS.Timeout>();
  /** Calls whose offer has not been withdrawn yet (no `ring_cancelled` event logged). */
  private readonly ringOpen = new Set<string>();
  /** Calls whose agent leg dropped and may come back (owner commands other than hangup wait). */
  private readonly reconnecting = new Set<string>();
  /** Stasis `join` channels being validated (a channel is never handled twice). */
  private readonly joinPending = new Set<string>();
  private readonly joinFails = new Map<string, { n: number; since: number }>();
  private ringSweepTimer: NodeJS.Timeout | null = null;
  /** Phase 15: call supervision (listen, whisper, barge). Without it the runtime is unchanged. */
  private supervision: SupervisionHook | undefined;
  // Phase 10: the voice controller (IVR, AI, translation) and its bookkeeping.
  private voice: VoiceController | undefined;
  /** WP2 (ADR-95): DID business hours and fallback (controlled mode). */
  private didPolicy: DidPolicy | undefined;
  /** Calls whose DID fallback was already tried (one fallback per call). */
  private readonly didFallbackTried = new Set<string>();
  private readonly managedSpecs = new Map<string, ManagedOriginateSpec['controller']>();
  private readonly managedLegs = new Map<string, Map<string, { answered: boolean; autoJoin: boolean; trunk: string | null }>>();
  /** AI-07: a handover or IVR transfer to a voice account that rings by push is a ring offer; `legId` is the id the controller waits for. */
  private readonly managedRing = new Map<string, { legId: string }>();
  private readonly managedTrunkLegs = new Map<string, Set<string>>();
  private readonly timers = new Map<string, Map<string, NodeJS.Timeout>>();
  private readonly playbackSeq = new Map<string, number>();
  private readonly playbackChan = new Map<string, string>();
  private readonly auxSeq = new Map<string, number>();
  private readonly ringbackPlayback = new Map<string, string>();
  private readonly placement = new Map<string, Map<string, string>>();
  private recoveredSids: string[] = [];
  /** The check for calls that ended without their final event runs once per process start. */
  private finalEventsChecked = false;
  /** Phase 12: the do-not-call list. Without it nothing is refused on that ground. */
  private optOut: OptOutChecker | undefined;
  /** Phase 13 (ADR-62): SIP fraud protection. Without it nothing is refused on that ground. */
  private fraud: FraudGuard | undefined;
  /** Endpoint and application of calls that hold a reservation (for the per-endpoint and per-application concurrency limits). */
  private readonly reservedMeta = new Map<string, { endpoint: string | null; appId: string | null }>();
  /** Phase 11: WhatsApp (Meta) calls. Without it no trunk is a WhatsApp trunk. */
  private meta: MetaCallHooks | undefined;
  /** 0.9.0 (D7): workstation channel limits. Without it calls behave as before. */
  private capacity: CallCapacityGate | undefined;
  private readonly o: Required<Omit<CallRuntimeOptions, 'log'>> & { log: NonNullable<CallRuntimeOptions['log']> };

  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly recordings: RecordingService,
    private readonly now: () => Date,
    private readonly runtimeEnvFile: string,
    opts: CallRuntimeOptions = {},
  ) {
    super();
    this.o = {
      nodeId: opts.nodeId ?? 'primary-node',
      healthIntervalMs: opts.healthIntervalMs ?? 15_000,
      backoffInitialMs: opts.backoffInitialMs ?? 1000,
      backoffMaxMs: opts.backoffMaxMs ?? 30_000,
      replacedBackoffMs: opts.replacedBackoffMs ?? 60_000,
      orphanMinAgeMs: opts.orphanMinAgeMs ?? 3000,
      parkMinSeconds: opts.parkMinSeconds ?? 30,
      log: opts.log ?? (() => undefined),
    };
    this.backoffMs = this.o.backoffInitialMs;
  }

  /** Connects the Phase 8 event router and the ownership resolver (called once while the application context is built). */
  attach(hooks: { sink?: CallEventSink; ownership?: CallOwnershipResolver; ring?: RingCoordinator; voice?: VoiceController; optOut?: OptOutChecker; fraud?: FraudGuard; meta?: MetaCallHooks }): void {
    if (hooks.fraud) this.fraud = hooks.fraud; // Phase 13
    if (hooks.meta) this.meta = hooks.meta; // Phase 11
    if (hooks.optOut) this.optOut = hooks.optOut; // Phase 12
    if (hooks.sink) this.sink = hooks.sink;
    if (hooks.ownership) this.ownership = hooks.ownership;
    if (hooks.ring) this.ring = hooks.ring;
    if (hooks.voice) this.voice = hooks.voice; // Phase 10
  }

  /** WP2: connects the DID routing policy (business hours and fallback). Without it calls behave as before. */
  attachDidPolicy(p: DidPolicy): void {
    this.didPolicy = p;
  }

  /** 0.9.0 (D7): connects the workstation channel gate (Bizenly capacity). Without it calls behave as before. */
  setCapacityGate(g: CallCapacityGate | undefined): void {
    this.capacity = g;
  }

  // ------------------------------------------------------------------------ collections and settings

  private sessionsCol() {
    return this.store.col<CallSessionDoc>('call_sessions');
  }
  private eventsCol() {
    return this.store.col<CallEventDoc>('call_events');
  }
  private settingsCol() {
    return this.store.col<SettingDoc>('server_settings');
  }

  private async setting<T>(id: string, fallback: T): Promise<T> {
    const doc = await this.settingsCol().findOne({ _id: id });
    return doc ? (doc.value as T) : fallback;
  }
  private async putSetting(id: string, value: unknown, actorId: string) {
    await this.settingsCol().updateOne({ _id: id }, { $set: { value, updated_at: this.now(), updated_by: actorId } }, { upsert: true });
  }

  async settings(): Promise<{ runtimeMode: 'controlled' | 'direct'; outboundBlocked: boolean; cpsPerTrunk: number; maxActiveCalls: number }> {
    const [mode, blocked, limits] = await Promise.all([
      this.setting<string>(SETTING_RUNTIME_MODE, 'controlled'),
      this.setting<boolean>(SETTING_OUTBOUND_BLOCKED, false),
      this.setting<{ cpsPerTrunk?: number; maxActiveCalls?: number }>(SETTING_LIMITS, DEFAULT_LIMITS),
    ]);
    return {
      runtimeMode: mode === 'direct' ? 'direct' : 'controlled',
      outboundBlocked: blocked === true,
      cpsPerTrunk: limits.cpsPerTrunk ?? DEFAULT_LIMITS.cpsPerTrunk,
      maxActiveCalls: limits.maxActiveCalls ?? DEFAULT_LIMITS.maxActiveCalls,
    };
  }

  async updateSettings(raw: unknown, actorId: string, meta: RequestMeta = {}) {
    const input = CallSettingsInput.parse(raw);
    const before = await this.settings();
    if (input.runtimeMode) await this.putSetting(SETTING_RUNTIME_MODE, input.runtimeMode, actorId);
    if (input.cpsPerTrunk !== undefined || input.maxActiveCalls !== undefined) {
      await this.putSetting(SETTING_LIMITS, { cpsPerTrunk: input.cpsPerTrunk ?? before.cpsPerTrunk, maxActiveCalls: input.maxActiveCalls ?? before.maxActiveCalls }, actorId);
    }
    const after = await this.settings();
    await this.audit.append({
      actorType: 'owner',
      actorId,
      action: 'calls.settings.updated',
      targetType: 'setting',
      targetId: 'calls',
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { before, after },
    });
    return after;
  }

  /** The outbound kill switch. Blocking is immediate: the runtime reads it on every outbound call. */
  async setOutboundBlocked(blocked: boolean, actorId: string, meta: RequestMeta = {}) {
    await this.putSetting(SETTING_OUTBOUND_BLOCKED, blocked, actorId);
    await this.audit.append({
      actorType: 'owner',
      actorId,
      action: blocked ? 'calls.outbound.blocked' : 'calls.outbound.unblocked',
      targetType: 'setting',
      targetId: SETTING_OUTBOUND_BLOCKED,
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
    });
    return this.settings();
  }

  // ------------------------------------------------------------------------ lifecycle

  /** Current ARI client (null while disconnected). The recording service and the controller use it. */
  ari(): AriClient | null {
    return this.connected ? this.ariClient : null;
  }

  isConnected(): boolean {
    return this.connected;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.connect();
    this.healthTimer = setInterval(() => void this.health(), this.o.healthIntervalMs);
    this.healthTimer.unref();
    this.ringSweepTimer = setInterval(() => void this.ring?.sweep().catch((e) => this.o.log('warn', `ring sweep: ${String(e)}`)), RING_SWEEP_MS);
    this.ringSweepTimer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.connectGeneration++;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.reconnectTimer = this.healthTimer = null;
    if (this.ringSweepTimer) clearInterval(this.ringSweepTimer);
    this.ringSweepTimer = null;
    for (const t of this.ringTimers.values()) clearTimeout(t);
    this.ringTimers.clear();
    for (const t of this.parkTimers.values()) clearTimeout(t);
    this.parkTimers.clear();
    this.socket?.close();
    this.socket = null;
    this.connected = false;
    this.ariClient = null;
    await Promise.allSettled([...this.chains.values()]);
  }

  /** Tests: waits until the runtime reports connected (reconciliation finished). */
  async waitConnected(timeoutMs = 5000): Promise<void> {
    const end = Date.now() + timeoutMs;
    while (!this.connected) {
      if (Date.now() > end) throw new Error(`call runtime did not connect: ${this.lastError ?? 'timeout'}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  /** Tests: waits until all queued per-call work has finished. */
  async idle(): Promise<void> {
    for (let i = 0; i < 20; i++) {
      await Promise.allSettled([...this.chains.values()]);
      if (this.pending === 0) return;
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  private scheduleReconnect(delay = this.backoffMs): void {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
    this.reconnectTimer.unref();
    this.backoffMs = Math.min(this.o.backoffMaxMs, this.backoffMs * 2);
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    const gen = ++this.connectGeneration;
    const cfg = loadAriConfig(this.runtimeEnvFile);
    if (!cfg.ok) {
      this.lastError = cfg.error;
      this.scheduleReconnect();
      return;
    }
    const ari = new AriClient(cfg.config);
    let info: Awaited<ReturnType<AriClient['info']>>;
    try {
      info = await ari.info();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'ARI unreachable';
      this.scheduleReconnect();
      return;
    }
    if (gen !== this.connectGeneration || this.stopped) return;
    const startup = info.status?.startup_time ?? null;
    // The last startup time lives in the database too: an API restart must not hide an Asterisk restart.
    const previous = this.startupTime ?? (await this.setting<string | null>(SETTING_ARI_STARTUP, null).catch(() => null));
    if (gen !== this.connectGeneration || this.stopped) return;
    const restarted = previous !== null && startup !== null && startup !== previous;
    this.startupTime = startup;
    this.socket?.close();
    let current: AriSocket | null = null;
    current = ari.connectSocket(ARI_APP, {
      onOpen: () => {
        if (gen !== this.connectGeneration) return;
        this.ariClient = ari;
        void this.reconcile(ari, restarted).then(
          () => {
            if (gen !== this.connectGeneration) return;
            this.connected = true;
            this.connectedSince = this.now();
            this.lastError = null;
            this.healthFailures = 0;
            this.backoffMs = this.o.backoffInitialMs;
            this.recordings.resetPromptCache();
            // Phase 10: calls a controller was running before the restart get their recovery callback now that ARI is usable.
            const recovered = this.recoveredSids.splice(0);
            for (const sid of recovered) {
              void this.enqueue(sid, async () => {
                if (!this.sessions.has(sid) || !this.voice) return;
                // A handover offer that was open across the restart: the controller's own record of it is gone, so an answer
                // could not hand the call over (the controller would keep running over the person). The ring row is ended (a
                // claimed device's join token stops working) and the offer withdrawn before the controller resumes, so that
                // the controller may offer the call again; it decides what happens next, as for any unanswered offer.
                const doc = this.sessions.get(sid);
                if (doc && this.managedRing.has(sid)) {
                  const ended = (await this.ring?.expire(sid).catch(() => 'noop' as const)) ?? 'noop';
                  if (ended === 'noop') await this.ring?.joinExpired(sid).catch(() => undefined);
                  await this.managedRingFailed(doc, 'runtime_restart', 'no_answer');
                }
                await this.voice.onRecovered(this.makeHandle(sid));
              }).catch((e) => this.o.log('error', `voice recovery of ${sid}: ${String(e)}`));
            }
            if (startup) void this.putSetting(SETTING_ARI_STARTUP, startup, 'system').catch(() => undefined);
          },
          (err) => {
            this.lastError = `reconciliation failed: ${err instanceof Error ? err.message : String(err)}`;
            this.o.log('error', this.lastError);
            this.dropConnection(gen);
            this.scheduleReconnect();
          },
        );
      },
      onEvent: (ev) => {
        if (gen !== this.connectGeneration) return;
        if (ev.type === 'ApplicationReplaced') {
          this.lastError = 'another process registered the same Stasis application (ApplicationReplaced); retrying in 60 s';
          this.dropConnection(gen);
          this.scheduleReconnect(this.o.replacedBackoffMs);
          return;
        }
        this.dispatch(ev);
      },
      onClose: (reason) => {
        if (gen !== this.connectGeneration || this.stopped) return;
        this.lastError = `ARI event stream lost: ${reason}`;
        this.dropConnection(gen);
        this.scheduleReconnect();
      },
    });
    this.socket = current;
  }

  private dropConnection(gen: number): void {
    if (gen !== this.connectGeneration) return;
    this.connectGeneration++;
    this.connected = false;
    this.connectedSince = null;
    this.ariClient = null;
    this.socket?.close();
    this.socket = null;
  }

  /** Re-reads runtime.env on a fresh ARI connection (after the ARI password was rotated). */
  reloadCredentials(): void {
    this.forceReconnect('ARI credentials rotated');
  }

  private forceReconnect(reason: string): void {
    this.lastError = reason;
    this.dropConnection(this.connectGeneration);
    this.scheduleReconnect(this.o.backoffInitialMs);
  }

  private async health(): Promise<void> {
    const ari = this.ariClient;
    if (!this.connected || !ari) return;
    try {
      const info = await ari.info();
      this.healthFailures = 0;
      const startup = info.status?.startup_time ?? null;
      if (startup && this.startupTime && startup !== this.startupTime) this.forceReconnect('Asterisk restarted');
    } catch {
      if (++this.healthFailures >= 2) this.forceReconnect('ARI health check failed twice');
    }
  }

  // ------------------------------------------------------------------------ reconciliation

  private async reconcile(ari: AriClient, restarted: boolean): Promise<void> {
    const [channels, bridges] = await Promise.all([ari.channels(), ari.bridges()]);
    const liveCh = new Set(channels.map((c) => c.id));
    const liveBr = new Set(bridges.map((b) => b.id));
    const docs = await this.sessionsCol()
      .find({ state: { $nin: [...FINAL_STATES] } })
      .toArray();
    const eventSources: string[] = [];
    // The calls that survived count against the limits from now on, not only once each one has been restored below: a call
    // that arrives while this pass runs must see them (no await between the read above and these reservations).
    const held = new Set<string>();
    for (const d of docs) {
      if (this.sessions.has(d._id) || this.reserved.has(d._id)) continue;
      this.reserved.set(d._id, d.trunk_name ?? null);
      held.add(d._id);
    }
    try {
      await this.flushLeftovers(ari, liveCh, liveBr);
      await this.restoreSessions(docs, ari, restarted, channels, liveCh, liveBr, eventSources, held);
    } finally {
      for (const id of held) this.reserved.delete(id); // whatever the pass did not reach (an error part-way)
    }
    await this.afterRestore(ari, channels, bridges, eventSources);
  }

  /** Reconcile, part 2: every stored live call is checked against what Asterisk still has, then kept or ended. */
  private async restoreSessions(docs: CallSessionDoc[], ari: AriClient, restarted: boolean, channels: AriChannel[], liveCh: Set<string>, liveBr: Set<string>, eventSources: string[], held: Set<string>): Promise<void> {
    for (const d of docs) {
      // The reservation ends with this call's turn: restored, it is counted in `sessions`; ended, it counts no more.
      await this.enqueue(d._id, () => this.restoreOne(d, ari, restarted, channels, liveCh, liveBr, eventSources)).finally(() => {
        if (held.delete(d._id)) this.reserved.delete(d._id);
      });
    }
  }

  private async restoreOne(d: CallSessionDoc, ari: AriClient, restarted: boolean, channels: AriChannel[], liveCh: Set<string>, liveBr: Set<string>, eventSources: string[]): Promise<void> {
    // A call not held in memory is read again: it may have ended since the list above was read (an ARI reconnect while
    // calls were up), and ending it a second time would overwrite how it ended and repeat its final event.
    const doc = this.sessions.get(d._id) ?? (await this.sessionsCol().findOne({ _id: d._id }));
    if (!doc || isFinal(doc.state)) return;
    for (const l of doc.legs) {
      if (l.state !== 'gone' && !liveCh.has(l.channel_id)) {
        l.state = 'gone';
        l.left_at = this.now();
      }
    }
    // CALL-03: an attended transfer or a park that was open while the runtime was away is settled before the call is judged.
    if (doc.consult || doc.park) await this.sideReconcile(doc, ari, liveCh);
    const alive = doc.legs.filter((l) => l.state !== 'gone');
    // A leg replaced by a transfer keeps its role in the history but is not a party to the call any more.
    // A call an IVR or AI runs depends on its party only: legs it dialled that ended before (a queue's losers, a
    // transfer target that hung up) are history, as they are while the runtime is up (onManagedLegGone).
    // After a handover (mode human) the same holds for the dialled legs that never joined: only a joined person counts.
    const counts = (l: CallLegDoc) => (l.role === 'caller' || l.role === 'callee') && l.state === 'gone' && l.cause_txt !== 'transferred' && l.cause_txt !== 'agent_lost' && l.cause_txt !== 'rejoined' && l.cause_txt !== 'parked';
    const controlled = doc.controller === 'voice' && !!doc.mode;
    const primaryGone = controlled
      ? doc.legs.some((l) => l.channel_id === doc.a_channel_id && l.state === 'gone' && (doc.mode !== 'human' || counts(l))) || (doc.mode === 'human' && doc.legs.some((l) => l.channel_id !== doc.a_channel_id && l.joined_at !== null && counts(l)))
      : doc.legs.some(counts);
    const bridgeGone = doc.bridge_id !== null && !liveBr.has(doc.bridge_id) && isLive(doc.state);
    // Never got a bridge (the process died while setting the call up): nobody can be connected, so end it.
    const neverBridged = doc.bridge_id === null;
    if (alive.length === 0 || primaryGone || bridgeGone || neverBridged) {
      this.sessions.set(doc._id, doc);
      await this.finalize(doc._id, restarted ? 'asterisk_restart' : 'runtime_lost', null, null, ari);
      return;
    }
    this.sessions.set(doc._id, doc);
    if (doc.controller === 'voice') {
      // Phase 10: media and timers did not survive; legs go back to the main bridge, aux channels and bridges are dropped.
      await this.voiceRestore(doc, ari, alive, liveCh, liveBr);
      this.recoveredSids.push(doc._id);
    }
    for (const l of alive) {
      this.chan.set(l.channel_id, doc._id);
      eventSources.push(`channel:${l.channel_id}`);
    }
    if (doc.bridge_id) eventSources.push(`bridge:${doc.bridge_id}`);
    if (doc.hold_bridge_id && liveBr.has(doc.hold_bridge_id)) eventSources.push(`bridge:${doc.hold_bridge_id}`);
    await this.persist(doc);
    // The callee answered while the runtime was away: bridge it now instead of leaving the call ringing.
    if (!doc.answered_at) {
      for (const l of alive) {
        const live = channels.find((c) => c.id === l.channel_id);
        if (l.role === 'callee' && live?.state === 'Up') await this.onLegState(doc._id, live);
      }
    }
    // CALL-03: the timer does not survive a restart; the target of a consultation or retrieval may have answered meanwhile.
    if (doc.park && !isFinal(doc.state)) {
      if (!doc.park.pending_leg) this.armParkTimer(doc._id, doc.park.expires_at);
    }
    for (const id of [doc.consult?.target_leg, doc.park?.pending_leg]) {
      const live = id ? channels.find((c) => c.id === id) : undefined;
      if (live?.state === 'Up' && this.sessions.has(doc._id)) await this.onLegState(doc._id, live);
    }
  }

  /** Reconcile, part 3: orphan bridges and channels, ring timers, recordings and the event subscription. */
  private async afterRestore(ari: AriClient, channels: AriChannel[], bridges: Awaited<ReturnType<AriClient['bridges']>>, eventSources: string[]): Promise<void> {
    // Bridges of calls that are over (or unknown) are destroyed: they would hold their channels forever.
    for (const b of bridges) {
      const m = /^bz-([0-9a-f-]{36})(?:-[a-z0-9]{1,8})?$/.exec(b.id); // Phase 10: aux bridges too
      if (!m || this.sessions.has(m[1]!)) continue;
      const row = await this.sessionsCol().findOne({ _id: m[1]! });
      if (!row || isFinal(row.state)) await ari.request('DELETE', `/bridges/${seg(b.id)}`).catch((e) => this.o.log('warn', `orphan bridge ${b.id}: ${String(e)}`));
    }
    await this.rearmRing().catch((e) => this.o.log('warn', `ring timers could not be re-armed: ${String(e)}`));
    if (!this.finalEventsChecked) {
      this.finalEventsChecked = true;
      await this.repairFinalEvents().catch((e) => this.o.log('warn', `final events could not be checked: ${String(e)}`));
    }
    await this.recordings.closeOrphans().catch((e) => this.o.log('warn', `closing open recordings: ${String(e)}`));
    // Sessions held in memory that the database no longer lists as live are dropped.
    if (eventSources.length) {
      await ari.request('POST', `/applications/${seg(ARI_APP)}/subscription`, { eventSource: eventSources.join(',') }).catch((e) => this.o.log('warn', `subscription failed: ${String(e)}`));
    }
    // Channels stuck in our Stasis application without a call: give them back or drop them.
    const t = this.now().getTime();
    for (const c of channels) {
      // Phase 10: External Media channels of calls that are over (or of a restart) are dropped; they never count as legs.
      const auxm = AUX_CHANNEL_RE.exec(c.id);
      if (auxm) {
        if (!this.sessions.has(auxm[1]!) || !(this.sessions.get(auxm[1]!)?.aux_channels ?? []).includes(c.id)) await ari.hangup(c.id).catch(() => undefined);
        continue;
      }
      if (this.chan.has(c.id) || this.starting.has(c.id) || this.joinPending.has(c.id)) continue;
      const data = c.dialplan?.app_data ?? '';
      if (c.dialplan?.app_name !== 'Stasis' || !data.startsWith(`${ARI_APP},`)) continue;
      const created = c.creationtime ? Date.parse(c.creationtime) : 0;
      if (t - created < this.o.orphanMinAgeMs) continue;
      const kind = data.split(',')[1];
      try {
        if (kind === 'ep') await ari.request('POST', `/channels/${seg(c.id)}/continue`, { label: 'direct' });
        else await ari.hangup(c.id, kind === 'out' ? 34 : kind === 'join' ? 21 : 16);
      } catch (err) {
        this.o.log('warn', `orphan channel ${c.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /**
   * A call is made final in the database before its 'ended' event is written. A process that died in between left a call
   * without that event, so its application never got the final webhook and the usage count missed it. Once per process
   * start, the calls that ended in the last hours are checked and the missing event is written (each call is checked again
   * on its own queue just before, so the event is never written twice).
   */
  private async repairFinalEvents(): Promise<void> {
    const since = new Date(this.now().getTime() - FINAL_EVENT_REPAIR_WINDOW_MS);
    // One query finds the few calls without a final event, so the start is not held up by a busy day's calls.
    const missing = await this.sessionsCol()
      .aggregate<CallSessionDoc>([
        { $match: { state: { $in: [...FINAL_STATES] }, ended_at: { $gte: since } } },
        { $sort: { ended_at: -1 } },
        { $limit: 5000 },
        { $lookup: { from: 'call_events', let: { sid: '$_id' }, pipeline: [{ $match: { $expr: { $eq: ['$session_id', '$$sid'] }, type: { $in: ['ended', 'refused', 'merged_into'] } } }, { $limit: 1 }, { $project: { _id: 1 } }], as: 'fin' } },
        { $match: { fin: { $size: 0 } } },
        { $project: { fin: 0 } },
      ])
      .toArray();
    for (const d of missing) {
      await this.enqueue(d._id, async () => {
        if (this.sessions.has(d._id) || this.reserved.has(d._id)) return; // being handled right now
        const has = await this.eventsCol().findOne({ session_id: d._id, type: { $in: ['ended', 'refused', 'merged_into'] } }, { projection: { _id: 1 } });
        if (has) return;
        this.o.log('warn', `call ${d._id} ended without its final event (interrupted): writing it now`);
        if (this.ring) await this.ring.callEnded(d).catch(() => undefined);
        // The event the call would have had: a merged call reports its merge, a call refused at the door its refusal.
        // (A refused call is the only kind that never had its 'created' event.)
        const created = d.merged_into ? null : await this.eventsCol().findOne({ session_id: d._id, type: 'created' }, { projection: { _id: 1 } });
        if (d.merged_into) await this.logEvent(d, 'merged_into', null, { target: d.merged_into });
        else if (!created && d.state === 'failed' && d.legs.length === 1) await this.logEvent(d, 'refused', d.legs[0]!.channel_id, { reason: d.end_reason, why: d.hangup_text ?? null });
        else await this.logEvent(d, 'ended', null, { reason: d.end_reason, cause: d.hangup_cause });
        this.seqs.delete(d._id);
      });
    }
  }

  /** Retries the hang-ups and bridge deletions that failed when a call ended without a working ARI link. */
  private async flushLeftovers(ari: AriClient, liveCh: Set<string>, liveBr: Set<string>): Promise<void> {
    for (const [id, cause] of [...this.leftovers.channels]) {
      if (liveCh.has(id)) await ari.hangup(id, cause).catch((e) => this.o.log('warn', `leftover channel ${id}: ${String(e)}`));
      this.leftovers.channels.delete(id);
    }
    for (const id of [...this.leftovers.bridges]) {
      if (liveBr.has(id)) await ari.request('DELETE', `/bridges/${seg(id)}`).catch((e) => this.o.log('warn', `leftover bridge ${id}: ${String(e)}`));
      this.leftovers.bridges.delete(id);
    }
  }

  // ------------------------------------------------------------------------ serialization

  private enqueue<T>(sid: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(sid) ?? Promise.resolve();
    const run = prev.then(fn, fn) as Promise<T>;
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.chains.set(sid, tail);
    void tail.then(() => {
      if (this.chains.get(sid) === tail) this.chains.delete(sid);
    });
    return run;
  }

  private dispatch(ev: AriEvent): void {
    const ch = ev.channel as AriChannel | undefined;
    let sid: string | null = null;
    switch (ev.type) {
      case 'StasisStart': {
        const args = Array.isArray(ev.args) ? (ev.args as unknown[]).filter((a): a is string => typeof a === 'string') : [];
        if (!ch?.id) return;
        if (args[0] === 'join') {
          // A device joins a ringing call: validated outside the call's queue, attached inside it.
          if (!this.chan.has(ch.id) && !this.joinPending.has(ch.id)) {
            this.joinPending.add(ch.id);
            void this.onJoinStart(ch)
              .catch((err) => this.o.log('error', `join of ${ch.id}: ${err instanceof Error ? err.message : String(err)}`))
              .finally(() => this.joinPending.delete(ch.id));
          }
          return;
        }
        const auxMatch = AUX_CHANNEL_RE.exec(ch.id); // Phase 10: External Media channels of a call
        if (auxMatch) {
          sid = auxMatch[1]!;
        } else if (args[0] === 'auto') {
          sid = args[1] && UUID_RE.test(args[1]) && this.sessions.has(args[1]) ? args[1] : null;
        } else if (args[0] === 'leg') {
          sid = args[1] && UUID_RE.test(args[1]) ? args[1] : null;
        } else if (args[0] === 'ep' || args[0] === 'out' || args[0] === 'did' || args[0] === 'mo') {
          // The same channel entering twice is one call.
          if (this.chan.has(ch.id) || this.starting.has(ch.id)) return;
          this.starting.add(ch.id);
          // A call that /v1 originated keeps the id it was given when it was accepted (bz-o-<uuid>).
          sid = ORIGINATED_CHANNEL_RE.exec(ch.id)?.[1] ?? randomUUID();
          this.newSid.set(ch.id, sid);
        }
        break;
      }
      case 'ChannelStateChange':
      case 'ChannelDestroyed':
      case 'ChannelDtmfReceived':
        sid = ch?.id ? (this.chan.get(ch.id) ?? null) : null;
        break;
      case 'PlaybackStarted':
      case 'PlaybackFinished': {
        // Phase 10: playbacks started by a controller are named bzp-<sid>-<n>.
        const pid = (ev.playback as { id?: string } | undefined)?.id ?? '';
        sid = PLAYBACK_RE.exec(pid)?.[1] ?? null;
        break;
      }
      case 'RecordingFinished':
      case 'RecordingFailed': {
        const name = (ev.recording as { name?: string } | undefined)?.name ?? '';
        const m = /^bz-([0-9a-f-]{36})-[0-9]{1,2}$/.exec(name);
        sid = m ? m[1]! : null;
        break;
      }
      default:
        return;
    }
    if (!sid) return;
    // Digits are the one event a remote party can produce at will: drop them first when the queue fills.
    if (ev.type === 'ChannelDtmfReceived' && this.pending >= MAX_QUEUE / 2) return;
    if (this.pending >= MAX_QUEUE) {
      this.forceReconnect('event queue overflow');
      return;
    }
    this.pending++;
    const target = sid;
    void this.enqueue(target, () => this.handle(ev, target))
      .catch((err) => this.o.log('error', `event ${ev.type} for ${target}: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => this.pending--);
  }

  private async handle(ev: AriEvent, sid: string): Promise<void> {
    const ch = ev.channel as AriChannel | undefined;
    switch (ev.type) {
      case 'StasisStart': {
        const args = (ev.args as string[]) ?? [];
        if (AUX_CHANNEL_RE.test(ch!.id)) await this.onAuxStart(sid, ch!); // Phase 10
        else if (args[0] === 'auto') await this.onManagedAnswer(sid, ch!);
        else if (args[0] === 'leg') await this.onLegStart(sid, ch!);
        else await this.onCallStart(sid, ch!, args);
        break;
      }
      case 'ChannelStateChange':
        await this.onLegState(sid, ch!);
        break;
      case 'PlaybackStarted':
      case 'PlaybackFinished':
        await this.onPlayback(ev, sid); // Phase 10
        break;
      case 'ChannelDestroyed':
        if (AUX_CHANNEL_RE.test(ch!.id)) {
          await this.onAuxGone(sid, ch!.id); // Phase 10
          break;
        }
        await this.onLegGone(sid, ch!.id, typeof ev.cause === 'number' ? ev.cause : null, typeof ev.cause_txt === 'string' ? ev.cause_txt : null);
        break;
      case 'ChannelDtmfReceived': {
        const doc = this.sessions.get(sid);
        // Digits are never stored (they can be PINs), and at most 50 per call are even noted: a caller
        // can send them endlessly.
        const seen = (this.dtmfSeen.get(sid) ?? 0) + 1;
        if (doc) this.dtmfSeen.set(sid, seen); // a call that is already gone must not leave an entry behind
        if (doc && seen <= 50) await this.logEvent(doc, 'dtmf', ch!.id, {});
        // Phase 10: a controller hears the digits of the calling party only (the digit itself is never stored or logged).
        if (doc?.controller === 'voice' && doc.mode && doc.mode !== 'human' && ch!.id === doc.a_channel_id && typeof ev.digit === 'string' && /^[0-9A-D*#]$/.test(ev.digit)) {
          await this.voiceEvent(sid, { type: 'dtmf', channelId: ch!.id, digit: ev.digit });
        }
        break;
      }
      case 'RecordingFinished':
      case 'RecordingFailed': {
        const rec = ev.recording as { name?: string; state?: string } | undefined;
        if (rec?.name) {
          await this.recordings.onFinished(rec.name, ev.type === 'RecordingFailed' ? 'failed' : (rec.state ?? 'done'));
          const doc = await this.sessionsCol().findOne({ _id: sid });
          if (doc) await this.logEvent(doc, 'recording_finished', null, { name: rec.name });
          // AI-01: a voicemail recording that completed is announced to the application (never the audio itself).
          const done = doc ? await this.store.col<RecordingDoc>('recordings').findOne({ name: rec.name, session_id: sid, kind: 'voicemail', state: 'completed' }) : null;
          if (doc && done) await this.logEvent(doc, 'voicemail_ready', null, { recordingId: done._id, durationSec: done.duration_s ?? 0, flowId: done.voicemail?.flow_id ?? null, node: done.voicemail?.node ?? null });
          if (doc && !this.sessions.has(sid)) this.seqs.delete(sid); // finalize already ran: do not keep the counter
        }
        break;
      }
    }
  }

  // ------------------------------------------------------------------------ persistence helpers

  private async persist(doc: CallSessionDoc): Promise<void> {
    doc.version++;
    await this.sessionsCol().replaceOne({ _id: doc._id }, doc);
  }

  private async logEvent(doc: CallSessionDoc, type: string, legId: string | null, data: Record<string, unknown> = {}): Promise<void> {
    let seq = this.seqs.get(doc._id);
    if (seq === undefined) {
      const last = await this.eventsCol().findOne({ session_id: doc._id }, { sort: { seq: -1 } });
      seq = last?.seq ?? 0;
    }
    seq++;
    this.seqs.set(doc._id, seq);
    const clean = cleanEventData(data);
    const evt: CallEventDoc = { _id: randomUUID(), session_id: doc._id, seq, type, leg_id: legId, at: this.now(), data: clean };
    try {
      const sink = this.sink;
      if (sink && doc.app_id) {
        // The runtime event and the application's outbox rows commit together or not at all.
        await this.store.transaction(async (tx) => {
          await this.eventsCol().insertOne(evt, { session: tx });
          await sink.onCallEvent(doc, evt, tx);
        });
        sink.afterCommit?.(doc);
      } else {
        await this.eventsCol().insertOne(evt);
      }
    } catch (err) {
      if (!isDuplicateKey(err)) this.o.log('warn', `event log failed: ${String(err)}`);
    }
    const out: RuntimeCallEvent = { sessionId: doc._id, type, legId, data: clean };
    this.emit('call.event', out);
  }

  private applyEvent(doc: CallSessionDoc, name: CallEventName): void {
    const next = transition(doc.state, name);
    if (next === null) throw new CallError('call_state_changed', `the call is ${doc.state}; "${name}" is not possible now`);
    doc.state = next;
  }

  private tryEvent(doc: CallSessionDoc, name: CallEventName): boolean {
    const next = transition(doc.state, name);
    if (next === null) return false;
    doc.state = next;
    return true;
  }

  // ------------------------------------------------------------------------ call start

  private mkLeg(id: string, role: CallLegDoc['role'], kind: CallLegDoc['kind'], x: { endpoint?: string | null; trunk?: string | null; number?: string | null }, state: CallLegDoc['state']): CallLegDoc {
    return {
      channel_id: id,
      role,
      kind,
      endpoint: x.endpoint ?? null,
      trunk: x.trunk ?? null,
      number: x.number ?? null,
      state,
      muted: false,
      held: false,
      joined_at: null,
      left_at: null,
      cause: null,
      cause_txt: null,
    };
  }

  private async onCallStart(sid: string, ch: AriChannel, args: string[]): Promise<void> {
    try {
      const ari = this.ariClient;
      if (!ari) {
        await this.finalRefusal(sid, ch, args, 'runtime_lost', 34);
        return;
      }
      if (args[0] === 'ep') await this.startEndpointCall(sid, ch, args, ari);
      else if (args[0] === 'did') await this.startDidCall(sid, ch, args, ari); // Phase 10
      else if (args[0] === 'mo') await this.startMetaOutbound(sid, ch, args, ari); // Phase 11
      else await this.startOutboundCall(sid, ch, args, ari);
    } finally {
      this.starting.delete(ch.id);
      this.newSid.delete(ch.id);
    }
  }

  /** Parties of a call as PJSIP usernames, for ownership resolution. */
  private partiesOf(ch: AriChannel, args: string[], direction: CallSessionDoc['direction']): { callerUsername: string | null; calleeUsername: string | null } {
    const caller = direction === 'inbound' ? null : (OUT_CHANNEL_RE.exec(ch.name ?? '')?.[1] ?? null);
    const callee = args[0] === 'ep' && USERNAME_RE.test(args[1] ?? '') ? args[1]! : null;
    return { callerUsername: caller, calleeUsername: callee };
  }

  /** Stamps the owning application/tenant/voice account on a session before it is inserted. A resolver failure never blocks a call. */
  private async stamp(doc: CallSessionDoc, p: { callerUsername: string | null; calleeUsername: string | null }): Promise<void> {
    if (!this.ownership || doc.channel === 'whatsapp') return; // WhatsApp calls carry their owner from the connection (Phase 11)
    try {
      const own = await this.ownership.resolve({ sessionId: doc._id, direction: doc.direction, did: doc.did, ...p });
      if (own) {
        doc.app_id = own.appId;
        doc.tenant_id = own.tenantId;
        doc.voice_account_id = own.voiceAccountId;
        doc.app_metadata = own.metadata;
      }
    } catch (err) {
      this.o.log('warn', `ownership of ${doc._id} could not be resolved: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private baseDoc(sid: string, ch: AriChannel, direction: CallSessionDoc['direction'], x: Partial<CallSessionDoc>): CallSessionDoc {
    const callerLeg = this.mkLeg(ch.id, 'caller', direction === 'outbound' ? 'endpoint' : direction === 'inbound' ? 'trunk' : 'endpoint', { number: ch.caller?.number ?? null }, 'up');
    return {
      _id: sid,
      state: 'created',
      controlled: true,
      direction,
      a_channel_id: ch.id,
      from: ch.caller?.number ?? '',
      to: '',
      did: null,
      trunk_name: null,
      endpoint_usernames: [],
      caller_id_presented: null,
      sip_call_id: null,
      bridge_id: null,
      hold_bridge_id: null,
      merged_into: null,
      legs: [callerLeg],
      created_at: this.now(),
      ringing_at: null,
      answered_at: null,
      ended_at: null,
      talk_seconds: null,
      end_reason: null,
      hangup_cause: null,
      hangup_text: null,
      version: 0,
      node_id: this.o.nodeId,
      ...x,
    };
  }

  /** The call is refused before it starts: it is recorded as failed (history, audit) and the caller is hung up. */
  private async finalRefusal(sid: string, ch: AriChannel, args: string[], reason: EndReason, cause: number, extra: Partial<CallSessionDoc> = {}, why?: string): Promise<void> {
    const direction = args[0] === 'out' || args[0] === 'mo' ? 'outbound' : INBOUND_CTX_RE.test(ch.dialplan?.context ?? '') ? 'inbound' : 'internal';
    const doc = this.baseDoc(sid, ch, direction, extra);
    doc.state = 'failed';
    doc.ended_at = this.now();
    doc.end_reason = reason;
    doc.hangup_cause = cause;
    doc.hangup_text = why ?? reason;
    doc.legs[0]!.state = 'gone';
    doc.legs[0]!.left_at = doc.ended_at;
    doc.legs[0]!.cause = cause;
    await this.stamp(doc, this.partiesOf(ch, args, direction));
    try {
      await this.sessionsCol().insertOne(doc);
    } catch (err) {
      await this.capacityDrop(sid, false);
      if (isDuplicateKey(err)) return;
      throw err;
    }
    this.fraud?.release?.(sid); // the spend estimate and nothing else of an admitted but then refused call
    await this.capacityDrop(sid, true); // D7: an API call took its channel when the request was accepted
    await this.logEvent(doc, 'refused', ch.id, { reason, why: why ?? null });
    if (!this.sessions.has(sid)) this.seqs.delete(sid); // a refused call never reaches finalize
    if (direction === 'outbound') {
      await this.audit.append({
        actorType: 'system',
        action: 'calls.outbound.refused',
        targetType: 'call',
        targetId: sid,
        result: 'denied',
        details: { reason, trunk: extra.trunk_name ?? args[1] ?? null, endpoint: extra.endpoint_usernames?.[0] ?? null, destinationPrefix: (args[2] ?? '').slice(0, 5) },
      });
    }
    await this.ariClient?.hangup(ch.id, cause).catch(() => undefined);
    // A route decision may already have created the voice controller's entry for this call: drop it (no-op when there is none).
    await this.voice?.onCallEnded(sid, reason).catch(() => undefined);
  }

  /**
   * D7: the workstation's channel admission for a stamped session; the refusal reason, or null. A gate failure never
   * blocks a call. `did`: the number the call is counted against for the per-DID limit: the called DID of an inbound
   * call, the caller-ID DID of an outbound call (the same rule as an API call request, which admits its caller ID).
   */
  private async capacityAdmit(doc: CallSessionDoc, did: string | null = doc.did): Promise<string | null> {
    if (!this.capacity || !doc.app_id || !doc.tenant_id) return null;
    try {
      const r = await this.capacity.admit({ sessionId: doc._id, appId: doc.app_id, tenantId: doc.tenant_id, did, direction: doc.direction });
      return r.ok ? null : r.reason;
    } catch (err) {
      this.o.log('warn', `capacity admission of ${doc._id} failed, call admitted: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /**
   * D7: an inbound call routed to an AI agent takes the workstation's AI session slot before it is answered (the AI mode's
   * own admission later finds it held). Refusal reason, or null. Same failure policy as capacityAdmit (never blocks).
   */
  private async capacityAdmitAi(doc: CallSessionDoc): Promise<string | null> {
    if (!this.capacity?.admitAi || !doc.app_id || !doc.tenant_id) return null;
    try {
      const r = await this.capacity.admitAi({ id: doc._id, kind: 'ai', appId: doc.app_id, tenantId: doc.tenant_id });
      return r.ok ? null : r.reason;
    } catch (err) {
      this.o.log('warn', `AI session admission of ${doc._id} failed, call admitted: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /**
   * D7: gives back what the gate holds for a call that will not run: `ended` = a failed session with this id was just
   * written (nothing else can own the id); otherwise the insert failed, and the reservation is freed only when no session
   * carries the id (a restart replaying the channel of a live call must not free that call's channel).
   */
  private async capacityDrop(sid: string, ended: boolean): Promise<void> {
    if (!this.capacity) return;
    try {
      if (!ended && (await this.sessionsCol().findOne({ _id: sid }, { projection: { _id: 1 } }))) return;
      await this.capacity.release(sid);
    } catch (err) {
      this.o.log('warn', `capacity release of ${sid}: ${err instanceof Error ? err.message : String(err)}`); // the reconciler frees it
    }
  }

  /** D7: a call over its workstation's limits ends busy before anything is dialled (the gate published channel.limit.reached). */
  private async capacityRefusal(doc: CallSessionDoc, ari: AriClient | null, why: string): Promise<void> {
    const t = this.now();
    doc.state = 'failed';
    doc.ended_at = t;
    doc.end_reason = 'busy';
    doc.hangup_cause = 17;
    doc.hangup_text = why.slice(0, 200);
    for (const l of doc.legs) {
      if (l.state === 'gone') continue;
      l.state = 'gone';
      l.left_at = t;
      if (l.cause === null) l.cause = 17;
    }
    try {
      await this.sessionsCol().insertOne(doc);
    } catch (err) {
      await this.capacityDrop(doc._id, false);
      if (isDuplicateKey(err)) return;
      throw err;
    }
    this.fraud?.release?.(doc._id);
    await this.capacityDrop(doc._id, true); // e.g. the call's channel when only its AI session slot was refused
    await this.logEvent(doc, 'refused', doc.a_channel_id, { reason: 'busy', why });
    if (!this.sessions.has(doc._id)) this.seqs.delete(doc._id);
    await (ari ?? this.ariClient)?.hangup(doc.a_channel_id, 17).catch(() => undefined);
    await this.voice?.onCallEnded(doc._id, 'busy').catch(() => undefined);
  }

  private async cpsAllowed(trunk: string, globalLimit: number): Promise<boolean> {
    // WP2: a trunk may carry its own calls-per-second limit (from the carrier handoff).
    const limit = (await this.store.col<TrunkDoc>('sip_trunks').findOne({ name: trunk }, { projection: { max_cps: 1 } }))?.max_cps ?? globalLimit;
    const t = this.now().getTime();
    const list = (this.cps.get(trunk) ?? []).filter((x) => t - x < 1000);
    if (list.length >= limit) {
      this.cps.set(trunk, list);
      return false;
    }
    list.push(t);
    this.cps.set(trunk, list);
    return true;
  }

  private activeOnTrunk(trunk: string): number {
    let n = 0;
    for (const s of this.sessions.values()) if (s.trunk_name === trunk && !isFinal(s.state)) n++;
    for (const [sid, t] of this.reserved) if (t === trunk && !this.sessions.has(sid)) n++;
    n += this.managedTrunkLegs.get(trunk)?.size ?? 0; // Phase 10: external legs a controller dialed
    return n;
  }
  /**
   * WP2 (ADR-98): read-only view of the channel pools, taken from the same in-memory data the admission checks use
   * (live sessions, reservations, external legs a controller dialled, calls started in the last second).
   */
  channelsSnapshot(): {
    total: number;
    trunks: Record<string, { active: number; inbound: number; outbound: number; reserved: number; cpsLastSecond: number }>;
    apps: Record<string, number>;
  } {
    const trunks: Record<string, { active: number; inbound: number; outbound: number; reserved: number; cpsLastSecond: number }> = {};
    const apps: Record<string, number> = {};
    const row = (name: string) => (trunks[name] ??= { active: 0, inbound: 0, outbound: 0, reserved: 0, cpsLastSecond: 0 });
    for (const sd of this.sessions.values()) {
      if (isFinal(sd.state)) continue;
      if (sd.trunk_name) {
        const r = row(sd.trunk_name);
        if (sd.direction === 'inbound') r.inbound++;
        else if (sd.direction === 'outbound') r.outbound++;
      }
      if (sd.app_id) apps[sd.app_id] = (apps[sd.app_id] ?? 0) + 1;
    }
    for (const [sid, t] of this.reserved) if (t && !this.sessions.has(sid)) row(t).reserved++;
    for (const name of this.managedTrunkLegs.keys()) row(name);
    const now = this.now().getTime();
    for (const [name, list] of this.cps) row(name).cpsLastSecond = list.filter((x) => now - x < 1000).length;
    for (const name of Object.keys(trunks)) trunks[name]!.active = this.activeOnTrunk(name);
    return { total: this.activeTotal(), trunks, apps };
  }

  private activeTotal(): number {
    let n = this.sessions.size;
    for (const sid of this.reserved.keys()) if (!this.sessions.has(sid)) n++;
    return n;
  }

  /** Phase 13: outbound calls of one endpoint or application that are up or about to be (reservations count). */
  private activeOutbound(match: (m: { endpoint: string | null; appId: string | null }) => boolean): number {
    let n = 0;
    for (const s of this.sessions.values()) {
      if (s.direction === 'outbound' && !isFinal(s.state) && match({ endpoint: s.endpoint_usernames[0] ?? null, appId: s.app_id ?? null })) n++;
    }
    for (const [sid, m] of this.reservedMeta) if (this.reserved.has(sid) && !this.sessions.has(sid) && match(m)) n++;
    return n;
  }
  private activeOutboundOfEndpoint(username: string): number {
    return this.activeOutbound((m) => m.endpoint === username);
  }
  private activeOutboundOfApp(appId: string): number {
    return this.activeOutbound((m) => m.appId === appId);
  }
  /** The concurrency limits the fraud guard returned; null = fine, else the reason. */
  private concurrencyRefusal(limits: FraudLimits | null, endpoint: string | null, appId: string | null): { reason: 'endpoint_concurrency' | 'app_concurrency'; message: string } | null {
    if (!limits) return null;
    if (limits.endpointMaxConcurrent !== null && endpoint && this.activeOutboundOfEndpoint(endpoint) >= limits.endpointMaxConcurrent) return { reason: 'endpoint_concurrency', message: 'the endpoint reached its concurrent call limit' };
    if (limits.appMaxConcurrent !== null && appId && this.activeOutboundOfApp(appId) >= limits.appMaxConcurrent) return { reason: 'app_concurrency', message: 'the application reached its concurrent call limit' };
    return null;
  }

  /** Phase 13: in-memory snapshot of the live sessions (spend watcher, application suspension). */
  activeSessions(filter: { appId?: string; direction?: 'outbound' } = {}): ReadonlyArray<ActiveSessionSnapshot> {
    const out: ActiveSessionSnapshot[] = [];
    for (const s of this.sessions.values()) {
      if (isFinal(s.state)) continue;
      if (filter.appId && s.app_id !== filter.appId) continue;
      if (filter.direction && s.direction !== filter.direction) continue;
      out.push({ _id: s._id, app_id: s.app_id ?? null, direction: s.direction, trunk_name: s.trunk_name, endpoint_usernames: [...s.endpoint_usernames], to: s.to, answered_at: s.answered_at });
    }
    return out;
  }

  /** Phase 13: answered external trunk legs a controller (IVR, AI agent) dialed on any call, so the spend watcher can price and cut them. */
  activeManagedTrunkLegs(): ReadonlyArray<ActiveSessionSnapshot> {
    const out: ActiveSessionSnapshot[] = [];
    for (const [sid, legs] of this.managedLegs) {
      const s = this.sessions.get(sid);
      if (!s || isFinal(s.state)) continue;
      for (const [legId, m] of legs) {
        if (!m.trunk || !m.answered) continue;
        const l = s.legs.find((x) => x.channel_id === legId);
        if (!l || l.state === 'gone') continue;
        out.push({ _id: s._id, app_id: s.app_id ?? null, direction: s.direction, trunk_name: m.trunk, endpoint_usernames: [], to: l.number ?? s.to, answered_at: l.joined_at ?? s.answered_at });
      }
    }
    return out;
  }

  /**
   * Phase 13: ends a live call because of a policy (spend cap, fraud rule, disabled application). All legs are hung up; the end
   * reason is the policy reason. Returns false when the call is not live. Runs in order with the call's own events.
   */
  async terminateForPolicy(sid: string, reason: 'spend_cap' | 'fraud_blocked' | 'app_disabled'): Promise<boolean> {
    if (!this.sessions.has(sid) || !this.ariClient) return false;
    return this.enqueue(sid, async () => {
      const doc = this.sessions.get(sid);
      const ari = this.ariClient;
      if (!doc || !ari || isFinal(doc.state)) return false;
      this.hints.set(sid, reason);
      let ok = 0;
      for (const l of doc.legs.filter((x) => x.state !== 'gone')) {
        try {
          await ari.hangup(l.channel_id, 21);
          ok++;
        } catch (err) {
          if (!(err instanceof AriError && err.status === 404)) throw err;
        }
      }
      if (!ok) {
        await this.finalize(sid, reason, 21, 'ended by policy', ari);
        return true;
      }
      await this.logEvent(doc, 'policy_terminated', null, { reason });
      await this.audit.append({ actorType: 'system', action: 'calls.policy_terminated', targetType: 'call', targetId: sid, result: 'denied', details: { reason, trunk: doc.trunk_name, endpoint: doc.endpoint_usernames[0] ?? null } }).catch(() => undefined);
      return true;
    });
  }

  private async startEndpointCall(sid: string, ch: AriChannel, args: string[], ari: AriClient, viaDid = false): Promise<void> {
    let username = args[1] ?? '';
    const ctx = ch.dialplan?.context ?? '';
    const inbound = INBOUND_CTX_RE.exec(ctx);
    const settings = await this.settings();
    const extra: Partial<CallSessionDoc> = { trunk_name: inbound?.[1] ?? null, did: inbound ? (ch.dialplan?.exten ?? null) : null, endpoint_usernames: [username] };
    // Phase 13: new inbound calls per second on one trunk (a flood from a trunk address or a compromised carrier).
    if (inbound && this.fraud && !viaDid) { // viaDid: startDidCall already admitted this call
      const fd = this.fraud.admitInbound(inbound[1]!);
      if (!fd.ok) {
        this.fraud.recordRefusal({ path: 'sip_inbound', trunkName: inbound[1]!, sessionId: sid }, fd.reason);
        return this.finalRefusal(sid, ch, args, 'cps_limit', fd.cause, extra, fd.message);
      }
    }
    // WP2 (ADR-95): DID business hours. Closed: refuse, or send the call to the closed-hours endpoint. Open: the fallback ring time applies.
    let didClosedOverride = false;
    let dialTimeout = 30;
    let didRingCap = false; // the DID sets its own "after X seconds" ring time
    if (inbound && this.didPolicy && !viaDid) {
      const adm = await this.didPolicy.admission({ trunk: inbound[1]!, exten: ch.dialplan?.exten ?? null });
      if (adm.action === 'reject') return this.finalRefusal(sid, ch, args, 'rejected', 21, extra, 'closed (DID business hours)');
      if (adm.action === 'endpoint') {
        username = adm.username;
        extra.endpoint_usernames = [username];
        args = ['ep', username, ...args.slice(2)]; // the call is now for the closed-hours endpoint (ownership and parties follow it)
        didClosedOverride = true;
      } else if (adm.afterSec) {
        dialTimeout = adm.afterSec;
        didRingCap = true;
      }
    }
    if (!USERNAME_RE.test(username)) return this.finalRefusal(sid, ch, args, 'failed', 21, extra, 'invalid endpoint argument');
    const ep = await this.store.col<EndpointDoc>('sip_endpoints').findOne({ username, enabled: true });
    if (!ep) return this.finalRefusal(sid, ch, args, 'failed', 1, extra, 'the endpoint does not exist or is disabled');
    const parties = this.partiesOf(ch, args, inbound ? 'inbound' : 'internal');
    // An application's voice account may only call voice accounts of the same application (controlled mode only, like the kill switch).
    if (!inbound && parties.callerUsername && this.ownership) {
      const allowed = await this.ownership.internalCallAllowed(parties.callerUsername, username).catch((err) => {
        this.o.log('warn', `internal call check failed, refusing: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      });
      if (!allowed) return this.finalRefusal(sid, ch, args, 'rejected', 21, { ...extra, to: ep.extension }, 'cross-application internal call');
    }
    // Phase 10: an inbound call may be routed to an IVR flow or an AI agent. Decided before the capacity check (no await between check and reservation).
    let decision: RouteDecision | null = null;
    if (inbound && this.voice && !didClosedOverride) {
      decision = await this.voice
        .route({ sessionId: sid, trunk: inbound[1]!, exten: ch.dialplan?.exten ?? null, endpointUsername: username, callerNumber: ch.caller?.number ?? '' })
        .catch((err) => {
          this.o.log('warn', `voice routing failed, using the endpoint route: ${err instanceof Error ? err.message : String(err)}`);
          return null;
        });
    }
    const trunkMax = inbound ? await this.trunkMax(inbound[1]!) : 0;
    // Check and reserve with no await in between: two simultaneous calls cannot both take the last slot.
    if (this.activeTotal() >= settings.maxActiveCalls || (inbound && this.activeOnTrunk(inbound[1]!) >= trunkMax)) {
      return this.finalRefusal(sid, ch, args, 'capacity', 34, { ...extra, to: ep.extension });
    }
    this.reserved.set(sid, inbound ? inbound[1]! : null);
    try {
      const doc = this.baseDoc(sid, ch, inbound ? 'inbound' : 'internal', { ...extra, to: ep.extension });
      if (decision) {
        await this.beginManaged(doc, ari, decision, parties); // Phase 10
      } else {
        // Ownership is resolved once, here: the ring decision depends on whose call this is.
        await this.stamp(doc, parties);
        let policy: RingPolicySnapshot | null = null;
        if (this.ring) {
          try {
            policy = await this.ring.planIncoming(doc, ep.username);
          } catch (err) {
            this.o.log('warn', `ring planning of ${sid} failed, dialling SIP contacts: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        // A DID "after X seconds" fallback also bounds a push (claim) ring, so the fallback gets its turn.
        if (policy) await this.beginRing(doc, ari, didRingCap ? { ...policy, ringTimeoutSec: Math.min(policy.ringTimeoutSec, dialTimeout) } : policy);
        else await this.begin(doc, ari, { channelEndpoint: `PJSIP/${ep.username}`, calleeEndpoint: ep.username, calleeTrunk: null, calleeNumber: ep.extension, timeout: dialTimeout, variables: undefined, parties, stamped: true });
      }
    } finally {
      this.reserved.delete(sid);
    }
  }

  /** Phase 10: an inbound call to a number that has no endpoint but is routed to an IVR flow or an AI agent (dialplan: Stasis(bz-calls,did,<e164>)). */
  private async startDidCall(sid: string, ch: AriChannel, args: string[], ari: AriClient): Promise<void> {
    const e164 = args[1] ?? '';
    const inbound = INBOUND_CTX_RE.exec(ch.dialplan?.context ?? '');
    const extra: Partial<CallSessionDoc> = { trunk_name: inbound?.[1] ?? null, did: E164_RE.test(e164) ? e164 : null, endpoint_usernames: [], to: E164_RE.test(e164) ? e164 : '' };
    if (!inbound || !E164_RE.test(e164)) return this.finalRefusal(sid, ch, args, 'failed', 21, extra, 'invalid number argument');
    if (this.fraud) {
      const fd = this.fraud.admitInbound(inbound[1]!);
      if (!fd.ok) {
        this.fraud.recordRefusal({ path: 'sip_inbound', trunkName: inbound[1]!, sessionId: sid }, fd.reason);
        return this.finalRefusal(sid, ch, args, 'cps_limit', fd.cause, extra, fd.message);
      }
    }
    if (this.meta?.isMetaTrunk(inbound[1]!)) return this.startMetaInbound(sid, ch, args, ari, inbound[1]!, e164); // Phase 11
    // WP2 (ADR-95): closed hours on a number without an endpoint of its own: refuse, or ring the closed-hours endpoint. A closed-hours flow is decided by voice.route below.
    if (this.didPolicy) {
      const adm = await this.didPolicy.admission({ trunk: inbound[1]!, exten: e164 });
      if (adm.action === 'reject') return this.finalRefusal(sid, ch, args, 'rejected', 21, extra, 'closed (DID business hours)');
      if (adm.action === 'endpoint') return this.startEndpointCall(sid, ch, ['ep', adm.username], ari, true);
    }
    const settings = await this.settings();
    const decision = this.voice
      ? await this.voice.route({ sessionId: sid, trunk: inbound[1]!, exten: e164, endpointUsername: null, callerNumber: ch.caller?.number ?? '' }).catch((err) => {
          this.o.log('warn', `voice routing failed: ${err instanceof Error ? err.message : String(err)}`);
          return null;
        })
      : null;
    if (!decision) return this.finalRefusal(sid, ch, args, 'failed', 21, extra, 'number not routed');
    const trunkMax = await this.trunkMax(inbound[1]!);
    if (this.activeTotal() >= settings.maxActiveCalls || this.activeOnTrunk(inbound[1]!) >= trunkMax) return this.finalRefusal(sid, ch, args, 'capacity', 34, extra);
    this.reserved.set(sid, inbound[1]!);
    try {
      const doc = this.baseDoc(sid, ch, 'inbound', extra);
      await this.beginManaged(doc, ari, decision, this.partiesOf(ch, args, 'inbound'));
    } finally {
      this.reserved.delete(sid);
    }
  }

  // ------------------------------------------------------------------------ WhatsApp (Meta), Phase 11

  /** Best-effort read of a SIP header of the INVITE (null when Asterisk cannot give it). Identification itself is done by PJSIP. */
  private async readHeader(ari: AriClient, channelId: string, header: string): Promise<string | null> {
    try {
      const r = await ari.request<{ value?: string }>('GET', `/channels/${seg(channelId)}/variable`, { variable: `PJSIP_HEADER(read,${header})` });
      const v = (r.value ?? '').trim();
      return v && v.length <= 200 ? v : null;
    } catch {
      return null;
    }
  }

  /** An inbound call on a WhatsApp trunk: the Meta module decides whose it is and where it goes. */
  private async startMetaInbound(sid: string, ch: AriChannel, args: string[], ari: AriClient, trunk: string, e164: string): Promise<void> {
    const extra: Partial<CallSessionDoc> = { trunk_name: trunk, did: e164, to: e164, endpoint_usernames: [], channel: 'whatsapp' };
    const [pnid, callId] = await Promise.all([this.readHeader(ari, ch.id, 'X-WA-Meta-Phone-Number-Id'), this.readHeader(ari, ch.id, 'X-WA-Meta-WACID')]);
    const plan = await this.meta!.planInbound({ sessionId: sid, trunk, business: e164, caller: ch.caller?.number ?? '', pnidHeader: pnid, callId }).catch((err) => {
      this.o.log('warn', `whatsapp routing failed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    });
    if (!plan) return this.finalRefusal(sid, ch, args, 'failed', 34, extra, 'whatsapp routing is unavailable');
    if (!plan.ok) return this.finalRefusal(sid, ch, args, plan.reason, plan.cause, { ...extra, ...(plan.wa ? { wa: plan.wa } : {}), ...(plan.owner ? { app_id: plan.owner.appId, tenant_id: plan.owner.tenantId } : {}) }, plan.why);
    const settings = await this.settings();
    const trunkMax = await this.trunkMax(trunk);
    if (this.activeTotal() >= settings.maxActiveCalls || this.activeOnTrunk(trunk) >= trunkMax) return this.finalRefusal(sid, ch, args, 'capacity', 34, extra);
    this.reserved.set(sid, trunk);
    try {
      const doc = this.baseDoc(sid, ch, 'inbound', {
        ...extra,
        wa: plan.wa,
        app_id: plan.owner.appId,
        tenant_id: plan.owner.tenantId,
        voice_account_id: plan.owner.voiceAccountId,
        app_metadata: plan.owner.metadata,
      });
      const parties = { callerUsername: null, calleeUsername: null };
      if (plan.route.kind === 'voice_account') {
        const ep = await this.store.col<EndpointDoc>('sip_endpoints').findOne({ username: plan.route.endpointUsername, enabled: true });
        if (!ep) {
          this.reserved.delete(sid);
          return await this.finalRefusal(sid, ch, args, 'failed', 1, { ...extra, wa: plan.wa }, 'the voice account endpoint is not available');
        }
        doc.to = ep.extension;
        doc.endpoint_usernames = [ep.username];
        let policy: RingPolicySnapshot | null = null;
        if (this.ring) {
          try {
            policy = await this.ring.planIncoming(doc, ep.username);
          } catch (err) {
            this.o.log('warn', `ring planning of ${sid} failed, dialling SIP contacts: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        // Meta waits only 30-60 s for the answer: the ring window of a WhatsApp call never exceeds 25 s.
        if (policy) await this.beginRing(doc, ari, { ...policy, ringTimeoutSec: Math.min(policy.ringTimeoutSec, 25) });
        else await this.begin(doc, ari, { channelEndpoint: `PJSIP/${ep.username}`, calleeEndpoint: ep.username, calleeTrunk: null, calleeNumber: ep.extension, timeout: 25, variables: undefined, parties, stamped: true });
      } else {
        await this.beginManaged(doc, ari, plan.route, parties);
      }
    } finally {
      this.reserved.delete(sid);
    }
  }

  /** The employee answered the call that originateMeta placed: dial the WhatsApp user through the Meta trunk. */
  private async startMetaOutbound(sid: string, ch: AriChannel, args: string[], ari: AriClient): Promise<void> {
    const trunk = args[1] ?? '';
    const dest = args[2] ?? '';
    const extra: Partial<CallSessionDoc> = { trunk_name: TRUNK_RE.test(trunk) ? trunk : null, endpoint_usernames: [], to: dest.slice(0, 32), channel: 'whatsapp' };
    const refuse = (reason: EndReason, cause: number, why: string, more: Partial<CallSessionDoc> = {}) => this.finalRefusal(sid, ch, args, reason, cause, { ...extra, ...more }, why);
    if (!this.meta || !TRUNK_RE.test(trunk) || !E164_RE.test(dest) || !this.meta.isMetaTrunk(trunk)) return refuse('failed', 21, 'invalid whatsapp destination');
    const plan = await this.meta.planOutbound({ sessionId: sid, trunk, destination: dest }).catch((err) => {
      this.o.log('warn', `whatsapp outbound planning failed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    });
    if (!plan) return refuse('failed', 34, 'whatsapp calling is unavailable');
    // The owner goes on the session before any refusal below: without it the application never hears how its call ended.
    if (plan.owner) Object.assign(extra, { app_id: plan.owner.appId, tenant_id: plan.owner.tenantId, voice_account_id: plan.owner.voiceAccountId ?? null, app_metadata: plan.owner.metadata ?? null });
    if (!plan.ok) return refuse(plan.reason, plan.cause, plan.why);
    const settings = await this.settings();
    if (settings.outboundBlocked) return refuse('kill_switch', 21, 'outbound calling is blocked');
    const t = await this.store.col<TrunkDoc>('sip_trunks').findOne({ name: trunk, enabled: true });
    if (!t) return refuse('failed', 21, 'the whatsapp trunk is not available');
    if (this.activeTotal() >= settings.maxActiveCalls) return refuse('capacity', 34, 'maximum active calls reached');
    // Phase 11 + 13: a WhatsApp call is an outbound call like any other: destination class, rate, spend and concurrency apply (fails closed).
    let fraudLimits: FraudLimits | null = null;
    const adm = { path: 'api_originate' as const, sessionId: sid, endpointUsername: plan.endpointUsername, appId: plan.owner.appId ?? null, trunkName: trunk, destination: dest };
    if (this.fraud) {
      const fd = await this.fraud.admitOutbound(adm);
      if (!fd.ok) {
        this.fraud.recordRefusal(adm, fd.reason);
        return refuse(fd.reason.startsWith('spend_') ? 'spend_cap' : 'fraud_blocked', fd.cause, fd.message);
      }
      fraudLimits = fd.limits;
    }
    if (this.activeTotal() >= settings.maxActiveCalls) return refuse('capacity', 34, 'maximum active calls reached');
    if (this.activeOnTrunk(trunk) >= t.max_channels) return refuse('capacity', 34, 'trunk channel limit reached');
    const conc = this.concurrencyRefusal(fraudLimits, plan.endpointUsername, plan.owner.appId ?? null);
    if (conc) {
      this.fraud?.recordRefusal(adm, conc.reason);
      return refuse('fraud_blocked', 34, conc.message);
    }
    this.reserved.set(sid, trunk); // no await between the checks above and this reservation
    this.reservedMeta.set(sid, { endpoint: plan.endpointUsername, appId: plan.owner.appId ?? null });
    try {
      if (!(await this.cpsAllowed(trunk, settings.cpsPerTrunk))) return await refuse('cps_limit', 34, 'calls per second limit reached');
      const doc = this.baseDoc(sid, ch, 'outbound', {
        ...extra,
        endpoint_usernames: [plan.endpointUsername],
        caller_id_presented: plan.callerId,
        wa: plan.wa,
        app_id: plan.owner.appId,
        tenant_id: plan.owner.tenantId,
        voice_account_id: plan.owner.voiceAccountId,
        app_metadata: plan.owner.metadata,
      });
      await this.begin(doc, ari, {
        channelEndpoint: `PJSIP/${plan.dialNumber}@trunk-${trunk}`,
        calleeEndpoint: null,
        calleeTrunk: trunk,
        calleeNumber: dest,
        timeout: 60,
        variables: { 'CALLERID(num)': plan.callerId, 'CALLERID(name)': '' },
        parties: { callerUsername: plan.endpointUsername, calleeUsername: null },
        stamped: true,
      });
    } finally {
      this.reserved.delete(sid);
      this.reservedMeta.delete(sid);
    }
  }

  /**
   * Business-initiated WhatsApp call: rings the employee's endpoint first; on answer the Stasis start
   * ('mo') dials the WhatsApp user through the connection's trunk. The id becomes the session id.
   */
  async originateMeta(p: { sessionId: string; endpointUsername: string; trunk: string; destination: string }): Promise<{ channelId: string; sessionId: string }> {
    if (!UUID_RE.test(p.sessionId)) throw new CallError('validation_failed', 'invalid call id');
    if (!TRUNK_RE.test(p.trunk) || !E164_RE.test(p.destination) || !USERNAME_RE.test(p.endpointUsername)) throw new CallError('validation_failed', 'invalid whatsapp call');
    const ari = this.requireAri();
    // Phase 13 seam: the emergency outbound kill switch and the destination class apply before any phone rings.
    if ((await this.settings()).outboundBlocked) throw new CallError('outbound_blocked', 'outbound calling is blocked');
    const pre = (await this.fraud?.checkDestination?.(p.destination)) ?? null;
    if (pre && !pre.ok) throw new CallError('fraud_blocked', pre.message);
    const st = await ari.request<{ state?: string }>('GET', `/endpoints/PJSIP/${seg(p.endpointUsername)}`).catch((e) => {
      if (e instanceof AriError && e.status === 404) return { state: 'offline' };
      throw this.safeMap(e);
    });
    if (st.state === 'offline') throw new CallError('endpoint_offline', `${p.endpointUsername} is not registered`);
    const channelId = `bz-o-${p.sessionId}`;
    try {
      await ari.request('POST', '/channels', { endpoint: `PJSIP/${p.endpointUsername}`, app: ARI_APP, appArgs: `mo,${p.trunk},${p.destination}`, channelId, timeout: 30 });
    } catch (err) {
      throw this.safeMap(err);
    }
    return { channelId, sessionId: p.sessionId };
  }

  private async trunkMax(name: string): Promise<number> {
    const t = await this.store.col<TrunkDoc>('sip_trunks').findOne({ name });
    return t?.max_channels ?? Number.MAX_SAFE_INTEGER;
  }

  private async startOutboundCall(sid: string, ch: AriChannel, args: string[], ari: AriClient): Promise<void> {
    const trunkName = args[1] ?? '';
    const dest = args[2] ?? '';
    const caller = ch.caller?.number ?? '';
    const m = OUT_CHANNEL_RE.exec(ch.name ?? '');
    const extra: Partial<CallSessionDoc> = { trunk_name: TRUNK_RE.test(trunkName) ? trunkName : null, endpoint_usernames: m ? [m[1]!] : [], to: dest.slice(0, 32) };
    const refuse = (reason: EndReason, cause: number, why: string) => this.finalRefusal(sid, ch, args, reason, cause, extra, why);

    const settings = await this.settings();
    if (settings.outboundBlocked) return refuse('kill_switch', 21, 'outbound calling is blocked');
    if (!m) return refuse('failed', 21, 'the calling endpoint cannot be identified');
    if (!TRUNK_RE.test(trunkName) || !E164_RE.test(dest)) return refuse('failed', 21, 'invalid destination');
    if (this.optOut) {
      // Fail closed: a list that cannot be read must not let a call through to a number that opted out.
      const oo = await this.optOut.isOptedOut(dest, 'any').catch((err) => {
        this.o.log('warn', `opt-out check failed, refusing: ${err instanceof Error ? err.message : String(err)}`);
        return { optedOut: true };
      });
      if (oo.optedOut) return refuse('opt_out', 21, 'the destination has opted out of calls');
    }
    const [ep, trunk] = await Promise.all([
      this.store.col<EndpointDoc>('sip_endpoints').findOne({ username: m[1]!, enabled: true }),
      this.store.col<TrunkDoc>('sip_trunks').findOne({ name: trunkName, enabled: true }),
    ]);
    if (!ep || !trunk) return refuse('failed', 21, 'endpoint or trunk is not available');
    if (ep.outbound_trunk_id !== trunk._id || !ep.outbound_did) return refuse('failed', 21, 'the endpoint may not use this trunk');
    if (!ep.allowed_prefixes.some((p) => dest.startsWith(p))) return refuse('failed', 21, 'destination prefix is not allowed for this endpoint');
    if (this.ownership && ep.app_id) {
      const ok = await this.ownership.outboundCallAllowed(ep.username, dest).catch((err) => {
        this.o.log('warn', `outbound policy check failed, refusing: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      });
      if (!ok) return refuse('rejected', 21, 'the application, tenant or policy does not allow this call');
    }
    // The caller ID must be a DID of this very trunk (CALL-07): re-checked here, not trusted from the dialplan.
    const did = await this.store.col<DidDoc>('did_numbers').findOne({ _id: ep.outbound_did, trunk_id: trunk._id, enabled: true, allocation_status: { $nin: CALLER_ID_BLOCKED } });
    const callerWanted = did ? formatNumber(did._id, trunk.number_format) : null;
    if (!did || !callerWanted || caller !== callerWanted) return refuse('failed', 21, 'the caller ID is not a DID of this trunk');
    const dialNumber = formatNumber(dest, trunk.number_format);
    if (!dialNumber) return refuse('failed', 21, 'the number cannot be written in the trunk number format');
    // Phase 13: destination class, call rate and spend caps (fails closed); concurrency is checked below, together with capacity.
    let fraudLimits: FraudLimits | null = null;
    if (this.fraud) {
      const adm = { path: 'sip_outbound' as const, sessionId: sid, endpointUsername: ep.username, appId: ep.app_id ?? null, trunkName: trunk.name, destination: dest };
      const fd = await this.fraud.admitOutbound(adm);
      if (!fd.ok) {
        this.fraud.recordRefusal(adm, fd.reason);
        return refuse(fd.reason.startsWith('spend_') ? 'spend_cap' : 'fraud_blocked', fd.cause, fd.message);
      }
      fraudLimits = fd.limits;
    }
    if (this.activeTotal() >= settings.maxActiveCalls) return refuse('capacity', 34, 'maximum active calls reached');
    if (this.activeOnTrunk(trunk.name) >= trunk.max_channels) return refuse('capacity', 34, 'trunk channel limit reached');
    const conc = this.concurrencyRefusal(fraudLimits, ep.username, ep.app_id ?? null);
    if (conc) {
      this.fraud?.recordRefusal({ path: 'sip_outbound', sessionId: sid, endpointUsername: ep.username, appId: ep.app_id ?? null, trunkName: trunk.name, destination: dest }, conc.reason);
      return refuse('fraud_blocked', 34, conc.message);
    }
    this.reserved.set(sid, trunk.name); // no await between the checks above and this reservation
    this.reservedMeta.set(sid, { endpoint: ep.username, appId: ep.app_id ?? null });
    try {
      if (!(await this.cpsAllowed(trunk.name, settings.cpsPerTrunk))) return await refuse('cps_limit', 34, 'calls per second limit reached');

      const doc = this.baseDoc(sid, ch, 'outbound', { ...extra, caller_id_presented: callerWanted });
      await this.begin(doc, ari, {
        channelEndpoint: `PJSIP/${dialNumber}@trunk-${trunk.name}`,
        calleeEndpoint: null,
        calleeTrunk: trunk.name,
        calleeNumber: dest,
        timeout: 60,
        variables: { 'CALLERID(num)': callerWanted, 'CALLERID(name)': '' },
        parties: { callerUsername: m[1]!, calleeUsername: null },
        capacityDid: did._id, // D7: the per-DID limit counts the caller ID, as for an API call request
      });
    } finally {
      this.reserved.delete(sid);
      this.reservedMeta.delete(sid);
    }
  }

  /** Common tail of a controlled call: record it, then ring, bridge and dial the callee. */
  private async begin(
    doc: CallSessionDoc,
    ari: AriClient,
    c: { channelEndpoint: string; calleeEndpoint: string | null; calleeTrunk: string | null; calleeNumber: string; timeout: number; variables: Record<string, string> | undefined; parties?: { callerUsername: string | null; calleeUsername: string | null }; stamped?: boolean; /** D7: the DID the call is counted against (outbound: the caller ID); default doc.did. */ capacityDid?: string | null },
  ): Promise<void> {
    doc.state = 'routing';
    if (!c.stamped) await this.stamp(doc, c.parties ?? { callerUsername: null, calleeUsername: c.calleeEndpoint });
    const overCapacity = await this.capacityAdmit(doc, c.capacityDid !== undefined ? c.capacityDid : doc.did); // D7
    if (overCapacity) return this.capacityRefusal(doc, ari, overCapacity);
    try {
      await this.sessionsCol().insertOne(doc);
    } catch (err) {
      await this.capacityDrop(doc._id, false); // D7: the reservation just taken (none when the session exists)
      if (isDuplicateKey(err)) return; // a restart replayed this channel: the earlier session owns it
      throw err;
    }
    this.sessions.set(doc._id, doc);
    this.chan.set(doc.a_channel_id, doc._id);
    await this.logEvent(doc, 'created', doc.a_channel_id, { direction: doc.direction, from: doc.from, to: doc.to, trunk: doc.trunk_name });
    const bridgeId = `bz-${doc._id}`;
    const legId = `bz-${doc._id}-b1`;
    try {
      await ari.request('POST', `/channels/${seg(doc.a_channel_id)}/ring`);
      await ari.request('POST', '/bridges', { type: 'mixing,dtmf_events', bridgeId });
      doc.bridge_id = bridgeId;
      doc.legs.push(this.mkLeg(legId, 'callee', c.calleeTrunk ? 'trunk' : 'endpoint', { endpoint: c.calleeEndpoint, trunk: c.calleeTrunk, number: c.calleeNumber }, 'dialing'));
      this.chan.set(legId, doc._id);
      await ari.request(
        'POST',
        '/channels/create',
        { endpoint: c.channelEndpoint, app: ARI_APP, appArgs: `leg,${doc._id}`, channelId: legId, originator: doc.a_channel_id },
        c.variables ? { variables: c.variables } : undefined,
      );
      await ari.request('POST', `/channels/${seg(legId)}/dial`, { caller: doc.a_channel_id, timeout: c.timeout });
      await this.persist(doc);
    } catch (err) {
      await this.logEvent(doc, 'setup_failed', null, { error: err instanceof Error ? err.message : 'error' });
      await this.finalize(doc._id, 'failed', 34, 'setup failed', ari);
    }
  }

  // ------------------------------------------------------------------------ ring sessions (Phase 9)

  /**
   * An incoming call for a voice account in `claim` mode: the caller keeps ringing in the original
   * session and the offer is published; nobody is dialled. The first device that answers through the
   * API joins this very session (see attachJoinLeg).
   */
  private async beginRing(doc: CallSessionDoc, ari: AriClient, policy: RingPolicySnapshot): Promise<void> {
    doc.state = 'routing';
    const overCapacity = await this.capacityAdmit(doc); // D7
    if (overCapacity) return this.capacityRefusal(doc, ari, overCapacity);
    try {
      await this.sessionsCol().insertOne(doc);
    } catch (err) {
      await this.capacityDrop(doc._id, false); // D7
      if (isDuplicateKey(err)) return; // a restart replayed this channel: the earlier session owns it
      throw err;
    }
    this.sessions.set(doc._id, doc);
    this.chan.set(doc.a_channel_id, doc._id);
    await this.logEvent(doc, 'created', doc.a_channel_id, { direction: doc.direction, from: doc.from, to: doc.to, trunk: doc.trunk_name });
    const bridgeId = `bz-${doc._id}`;
    try {
      await ari.request('POST', `/channels/${seg(doc.a_channel_id)}/ring`);
      await ari.request('POST', '/bridges', { type: 'mixing,dtmf_events', bridgeId });
      doc.bridge_id = bridgeId;
      // The ring row exists before the event: an application reacting to call.ringing finds it.
      const open = await this.ring!.open(doc, policy);
      this.ringOpen.add(doc._id);
      if (this.tryEvent(doc, 'ringing')) doc.ringing_at = this.now();
      await this.persist(doc);
      await this.logEvent(doc, 'ringing', null, { ring: true, ringExpiresAt: open.expiresAt.toISOString(), targetVoiceAccountId: open.targetVoiceAccountId });
      this.armRingTimer(doc._id, 'ring', open.expiresAt);
    } catch (err) {
      await this.logEvent(doc, 'setup_failed', null, { error: err instanceof Error ? err.message : 'error' });
      await this.finalize(doc._id, 'failed', 34, 'setup failed', ari);
    }
  }

  private armRingTimer(sid: string, kind: RingTimerKind, at: Date): void {
    this.clearRingTimer(sid);
    if (this.stopped) return;
    const ms = Math.max(0, at.getTime() - this.now().getTime());
    const t = setTimeout(() => {
      if (this.ringTimers.get(sid) !== t) return;
      this.ringTimers.delete(sid);
      void this.enqueue(sid, () => this.onRingTimer(sid, kind)).catch((err) => this.o.log('error', `ring timer ${kind} of ${sid}: ${err instanceof Error ? err.message : String(err)}`));
    }, ms);
    t.unref();
    this.ringTimers.set(sid, t);
  }

  private clearRingTimer(sid: string): void {
    const t = this.ringTimers.get(sid);
    if (t) clearTimeout(t);
    this.ringTimers.delete(sid);
  }

  /** After an API restart: timers come back from the database; a deadline in the past fires at once. */
  private async rearmRing(): Promise<void> {
    if (!this.ring) return;
    for (const r of await this.ring.live()) {
      const doc = this.sessions.get(r.sessionId);
      if (!doc) continue;
      // An open offer of a call a controller runs is a handover offer: its outcome goes to the controller, not to finalize.
      if (doc.controller === 'voice' && (r.state === 'ringing' || r.state === 'claimed') && !this.managedRing.has(doc._id)) {
        const offered = await this.eventsCol().findOne({ session_id: doc._id, type: 'ring_offered' }, { sort: { seq: -1 } });
        const legId = typeof offered?.data?.legId === 'string' ? offered.data.legId : null;
        if (legId) this.managedRing.set(doc._id, { legId });
      }
      if (r.state === 'ringing') {
        this.ringOpen.add(r.sessionId);
        this.armRingTimer(r.sessionId, 'ring', r.deadline);
      } else if (r.state === 'claimed') this.armRingTimer(r.sessionId, 'join', r.deadline);
      else {
        this.reconnecting.add(r.sessionId);
        this.armRingTimer(r.sessionId, 'reconnect', r.deadline);
      }
    }
  }

  private async onRingTimer(sid: string, kind: RingTimerKind): Promise<void> {
    const doc = this.sessions.get(sid);
    const ring = this.ring;
    if (!doc || isFinal(doc.state) || !ring) return;
    if (kind === 'reconnect') {
      if (await ring.reconnectExpired(sid)) {
        this.reconnecting.delete(sid);
        await this.finalize(sid, 'failed', 16, 'agent connection lost', this.ariClient);
      }
      return;
    }
    const outcome = kind === 'ring' ? await ring.expire(sid) : await ring.joinExpired(sid);
    if (outcome === 'noop') return;
    if (this.managedRing.has(sid)) return this.managedRingFailed(doc, kind === 'ring' ? 'timeout' : 'join_timeout', 'no_answer'); // AI-07: the controller decides what happens next
    // After a claim the offer was already withdrawn ('answered_elsewhere'); a second cancel would contradict it.
    if (kind === 'ring' || this.ringOpen.has(sid)) await this.withdrawOffer(doc, kind === 'ring' ? 'timeout' : 'join_timeout', outcome === 'fallback');
    if (outcome === 'fallback') await this.dialFallback(doc);
    else if (kind === 'ring' && (await this.ringDidFallback(doc, 19))) return;
    else await this.finalize(sid, 'no_answer', 19, kind === 'ring' ? 'nobody answered' : 'the answering device did not connect', this.ariClient);
  }

  /** Gives back the spend estimate that admitOutbound booked for a call that is refused afterwards; returns the error to throw. */
  private releasedBy<E>(sid: string, err: E): E {
    this.fraud?.release?.(sid);
    return err;
  }

  /** The DID fallback for a call whose push (claim) ring ended unanswered: a ring session has no callee leg, so a synthetic one stands in. */
  private ringDidFallback(doc: CallSessionDoc, cause: number): Promise<boolean> {
    return this.tryDidFallback(doc, this.mkLeg(`bz-${doc._id}-ringoffer`, 'callee', 'endpoint', { endpoint: doc.endpoint_usernames[0] ?? null, number: null }, 'gone'), cause);
  }

  private async withdrawOffer(doc: CallSessionDoc, reason: string, fallback: boolean, extra: Record<string, unknown> = {}): Promise<void> {
    this.ringOpen.delete(doc._id);
    await this.logEvent(doc, 'ring_cancelled', null, { reason, fallback: fallback ? 'sip' : null, ...extra });
  }

  /** The fallback: the voice account's SIP contacts are dialled into the existing bridge, as in a normal call. */
  private async dialFallback(doc: CallSessionDoc): Promise<void> {
    const ari = this.ariClient;
    if (!ari) {
      await this.finalize(doc._id, 'runtime_lost', null, 'ARI went away', null);
      return;
    }
    const username = doc.endpoint_usernames[0] ?? '';
    try {
      const ep = await this.store.col<EndpointDoc>('sip_endpoints').findOne({ username, enabled: true });
      if (!ep) throw new Error('the voice account endpoint is not available');
      const legId = `bz-${doc._id}-b1`;
      doc.legs.push(this.mkLeg(legId, 'callee', 'endpoint', { endpoint: ep.username, number: ep.extension }, 'dialing'));
      this.chan.set(legId, doc._id);
      await ari.request('POST', '/channels/create', { endpoint: `PJSIP/${ep.username}`, app: ARI_APP, appArgs: `leg,${doc._id}`, channelId: legId, originator: doc.a_channel_id });
      await ari.request('POST', `/channels/${seg(legId)}/dial`, { caller: doc.a_channel_id, timeout: 30 });
      await this.persist(doc);
    } catch (err) {
      await this.logEvent(doc, 'setup_failed', null, { error: err instanceof Error ? err.message : 'error' });
      await this.finalize(doc._id, 'failed', 34, 'setup failed', ari);
    }
  }

  // The methods below are called by RingService, on the call's own queue.

  hasLiveSession(sid: string): boolean {
    const doc = this.sessions.get(sid);
    return !!doc && !isFinal(doc.state);
  }

  private liveForRing(sid: string): CallSessionDoc {
    const doc = this.sessions.get(sid);
    if (!doc || isFinal(doc.state)) throw new CallError('call_state_changed', 'this call has already ended');
    return doc;
  }

  /** A device won the claim: its join window starts and the offer is withdrawn from everybody else. */
  ringClaimed(sid: string, c: { voiceAccountId: string; deviceId: string | null; joinExpiresAt: Date }): Promise<void> {
    return this.enqueue(sid, async () => {
      const doc = this.liveForRing(sid);
      if (!this.ringOpen.has(sid)) throw new CallError('call_state_changed', 'the offer is no longer open');
      this.armRingTimer(sid, 'join', c.joinExpiresAt);
      await this.logEvent(doc, 'ring_claimed', null, { voiceAccountId: c.voiceAccountId, deviceId: c.deviceId, joinExpiresAt: c.joinExpiresAt.toISOString() });
      await this.withdrawOffer(doc, 'answered_elsewhere', false, { voiceAccountId: c.voiceAccountId, deviceId: c.deviceId });
    });
  }

  /** The application declined; RingService already moved the row to `fallback` or `missed`. */
  ringRejected(sid: string, reason: 'busy' | 'declined', outcome: 'fallback' | 'missed'): Promise<void> {
    return this.enqueue(sid, async () => {
      const doc = this.liveForRing(sid);
      if (this.managedRing.has(sid)) return this.managedRingFailed(doc, 'rejected', reason === 'busy' ? 'busy' : 'rejected');
      this.clearRingTimer(sid);
      await this.withdrawOffer(doc, 'rejected', outcome === 'fallback');
      if (outcome === 'fallback') await this.dialFallback(doc);
      else if (await this.ringDidFallback(doc, reason === 'busy' ? 17 : 21)) return;
      else await this.finalize(sid, reason === 'busy' ? 'busy' : 'rejected', reason === 'busy' ? 17 : 21, 'rejected by the application', this.ariClient);
    });
  }

  /** A new join token was issued for a call that already has an agent (or lost one). Only checks that the call is still there. */
  rejoinIssued(sid: string, _joinExpiresAt: Date): Promise<void> {
    return this.enqueue(sid, async () => {
      this.liveForRing(sid);
    });
  }

  // ------------------------------------------------------------------------ joining (device INVITE to bzjoin)

  private joinBlocked(username: string): boolean {
    const f = this.joinFails.get(username);
    if (!f) return false;
    if (this.now().getTime() - f.since > JOIN_FAIL_WINDOW_MS) {
      this.joinFails.delete(username);
      return false;
    }
    return f.n >= JOIN_FAIL_LIMIT;
  }

  private async joinRefused(ch: AriChannel, username: string | null, why: string): Promise<void> {
    if (username) {
      const t = this.now().getTime();
      const cur = this.joinFails.get(username);
      const f = cur && t - cur.since <= JOIN_FAIL_WINDOW_MS ? cur : { n: 0, since: t };
      f.n++;
      this.joinFails.set(username, f);
      if (this.joinFails.size > 5000) this.joinFails.clear();
      if (f.n === JOIN_FAIL_LIMIT) {
        await this.audit.append({ actorType: 'system', action: 'rtc.join.refused', targetType: 'endpoint', targetId: username, result: 'denied', details: { why, failures: f.n, windowMinutes: JOIN_FAIL_WINDOW_MS / 60_000 } }).catch(() => undefined);
      }
    }
    await this.ariClient?.hangup(ch.id, 21).catch(() => undefined);
  }

  /** Validates the join token of a device that dialled `bzjoin`. The token is not used up here. */
  private async onJoinStart(ch: AriChannel): Promise<void> {
    const ari = this.ariClient;
    const ring = this.ring;
    const username = OUT_CHANNEL_RE.exec(ch.name ?? '')?.[1] ?? null;
    if (!ari || !ring || !username) {
      await ari?.hangup(ch.id, 21).catch(() => undefined);
      return;
    }
    if (this.joinBlocked(username)) {
      await ari.hangup(ch.id, 21).catch(() => undefined);
      return;
    }
    let token: string | null = null;
    try {
      const v = await ari.request<{ value?: unknown }>('GET', `/channels/${seg(ch.id)}/variable`, { variable: 'PJSIP_HEADER(read,X-BZ-Join)' });
      token = typeof v.value === 'string' ? v.value.trim() : null;
    } catch {
      token = null;
    }
    if (!token || !JOIN_TOKEN_RE.test(token)) return this.joinRefused(ch, username, 'missing or malformed token');
    const hash = createHash('sha256').update(token, 'utf8').digest('hex');
    const r = await ring.consumeJoin(username, hash).catch(() => null);
    if (!r) return this.joinRefused(ch, username, 'token not valid');
    await this.enqueue(r.sessionId, () => this.attachJoinLeg(r, ch, hash, username));
  }

  /** Runs on the call's queue: one winner per token, the caller and the device end up in the original bridge. */
  private async attachJoinLeg(r: { sessionId: string; mode: 'first' | 'rejoin'; voiceAccountId: string; deviceId: string | null }, ch: AriChannel, hash: string, username: string): Promise<void> {
    const sid = r.sessionId;
    const doc = this.sessions.get(sid);
    const ari = this.ariClient;
    const ring = this.ring;
    const j = ch.id;
    if (!doc || isFinal(doc.state) || !ari || !ring || !doc.bridge_id) {
      await ari?.hangup(j, 21).catch(() => undefined);
      return;
    }
    // Uses the token (atomic): a second INVITE with the same token, or one replaced by a rejoin, loses here.
    if (!(await ring.connected(sid, j, hash).catch(() => false))) {
      await this.joinRefused(ch, username, 'token already used');
      return;
    }
    this.joinFails.delete(username);
    this.clearRingTimer(sid);
    const first = r.mode === 'first';
    const managedRing = first ? this.managedRing.get(sid) : undefined;
    if (managedRing) this.managedRing.delete(sid);
    try {
      const ep = await this.store.col<EndpointDoc>('sip_endpoints').findOne({ username });
      try {
        await ari.request('POST', `/channels/${seg(j)}/answer`);
      } catch (err) {
        // The device cancelled its INVITE before the call was touched: give the token back, the caller keeps waiting.
        // ARI answers 404 (gone), 409 (left Stasis) or 412 (wrong state) for a channel that cannot be answered any more.
        if (first && err instanceof AriError && (err.status === 404 || err.status === 409 || err.status === 412)) {
          await ari.hangup(j).catch(() => undefined);
          const until = await ring.joinRetry(sid, hash).catch(() => null);
          if (until) {
            if (managedRing) this.managedRing.set(sid, managedRing);
            this.armRingTimer(sid, 'join', until);
            await this.logEvent(doc, 'join_dropped', j, {});
            return;
          }
        }
        throw err;
      }
      if (first && managedRing) {
        // AI-07: the caller is already answered and in the bridge (IVR or AI call): only the device is added.
        await ari.request('POST', `/bridges/${seg(doc.bridge_id)}/addChannel`, { channel: j });
      } else if (first) {
        await ari.request('POST', `/channels/${seg(doc.a_channel_id)}/answer`);
        await ari.request('POST', `/bridges/${seg(doc.bridge_id)}/addChannel`, { channel: `${doc.a_channel_id},${j}` });
      } else {
        // The new connection replaces whatever is left of the old one.
        for (const old of doc.legs.filter((l) => l.role === 'callee' && l.state !== 'gone')) {
          await this.removeFromBridges(doc, old, ari);
          old.state = 'gone';
          old.left_at = this.now();
          old.cause = 16;
          old.cause_txt = 'rejoined';
          this.chan.delete(old.channel_id);
          await ari.hangup(old.channel_id).catch(() => undefined);
        }
        if (this.reconnecting.delete(sid)) await ari.request('DELETE', `/bridges/${seg(doc.bridge_id)}/moh`).catch(() => undefined);
        await ari.request('POST', `/bridges/${seg(doc.bridge_id)}/addChannel`, { channel: j });
      }
      const t = this.now();
      const leg = this.mkLeg(j, 'callee', 'endpoint', { endpoint: username, number: ep?.extension ?? null }, 'up');
      leg.joined_at = t;
      doc.legs.push(leg);
      if (!doc.endpoint_usernames.includes(username)) doc.endpoint_usernames.push(username);
      this.chan.set(j, sid);
      if (first && managedRing) {
        await this.persist(doc);
        await this.logEvent(doc, 'answered', j, { claim: true, handover: true, voiceAccountId: r.voiceAccountId, deviceId: r.deviceId });
        await this.recordings.announceToJoiner(sid, j).catch(() => undefined);
        await this.voiceEvent(sid, { type: 'leg_answered', legId: managedRing.legId });
      } else if (first) {
        doc.answered_at = t;
        const caller = this.findLeg(doc, doc.a_channel_id);
        if (caller) caller.joined_at = t;
        this.tryEvent(doc, 'answered');
        this.tryEvent(doc, 'bridged');
        await this.persist(doc);
        await this.logEvent(doc, 'answered', j, { claim: true, voiceAccountId: r.voiceAccountId, deviceId: r.deviceId });
        await this.startPolicyRecording(doc);
      } else {
        await this.persist(doc);
        await this.logEvent(doc, 'agent_rejoined', j, { voiceAccountId: r.voiceAccountId, deviceId: r.deviceId });
      }
    } catch (err) {
      await this.logEvent(doc, 'bridge_failed', j, { error: err instanceof Error ? err.message : 'error' });
      await ari.hangup(j).catch(() => undefined);
      await this.finalize(sid, 'failed', 34, 'could not connect the call', ari);
    }
  }

  private async onLegStart(sid: string, ch: AriChannel): Promise<void> {
    const doc = this.sessions.get(sid);
    if (!doc || !doc.legs.some((l) => l.channel_id === ch.id)) {
      // A channel we have no call for (stale after a restart): never leave it dangling.
      await this.ariClient?.hangup(ch.id).catch(() => undefined);
      return;
    }
    await this.logEvent(doc, 'leg_started', ch.id, {});
  }

  // ------------------------------------------------------------------------ leg state

  private findLeg(doc: CallSessionDoc, id: string): CallLegDoc | undefined {
    return doc.legs.find((l) => l.channel_id === id);
  }

  private async onLegState(sid: string, ch: AriChannel): Promise<void> {
    const doc = this.sessions.get(sid);
    const ari = this.ariClient;
    const leg = doc ? this.findLeg(doc, ch.id) : undefined;
    if (!doc || !leg || !ari || leg.state === 'gone') return;
    if (doc.controller === 'voice' && (await this.onManagedLegState(doc, leg, ch))) return; // Phase 10
    if (ch.state === 'Ringing' || ch.state === 'Ring') {
      if (leg.state === 'dialing') {
        leg.state = 'ringing';
        if (leg.role === 'callee' && this.tryEvent(doc, 'ringing')) doc.ringing_at = this.now();
        await this.persist(doc);
        await this.logEvent(doc, 'ringing', ch.id, {});
      }
      return;
    }
    if (ch.state !== 'Up' || leg.state === 'up' || leg.state === 'held') return;
    leg.state = 'up';
    try {
      if (leg.role === 'callee' && !doc.answered_at) {
        await ari.request('POST', `/channels/${seg(doc.a_channel_id)}/answer`);
        await ari.request('POST', `/bridges/${seg(doc.bridge_id!)}/addChannel`, { channel: `${doc.a_channel_id},${leg.channel_id}` });
        const t = this.now();
        doc.answered_at = t;
        leg.joined_at = t;
        const caller = this.findLeg(doc, doc.a_channel_id);
        if (caller) caller.joined_at = t;
        this.tryEvent(doc, 'answered');
        this.tryEvent(doc, 'bridged');
        await this.persist(doc);
        await this.logEvent(doc, 'answered', leg.channel_id, {});
        await this.startPolicyRecording(doc);
      } else if (leg.role === 'participant' || leg.role === 'transfer_target') {
        await this.joinLeg(doc, leg, ari);
      }
    } catch (err) {
      await this.logEvent(doc, 'bridge_failed', leg.channel_id, { error: err instanceof Error ? err.message : 'error' });
      if (leg.role === 'callee') await this.finalize(doc._id, 'failed', 34, 'could not connect the call', ari);
      else {
        await ari.hangup(leg.channel_id).catch(() => undefined);
      }
    }
  }

  /** The recording policy starts (or refuses) a recording the moment a call is answered. */
  private async startPolicyRecording(doc: CallSessionDoc): Promise<void> {
    try {
      const rec = await this.recordings.start(doc._id, 'policy', null);
      if (rec) await this.logEvent(doc, 'recording_started', null, { recordingId: rec._id, name: rec.name });
    } catch (err) {
      await this.logEvent(doc, 'recording_refused', null, { reason: err instanceof CallError ? err.code : 'error' });
      await this.audit.append({ actorType: 'system', action: 'recording.refused', targetType: 'call', targetId: doc._id, result: 'denied', details: { reason: err instanceof CallError ? err.code : 'error' } });
    }
  }

  private upLegs(doc: CallSessionDoc): CallLegDoc[] {
    return doc.legs.filter((l) => l.state === 'up' || l.state === 'held');
  }

  /** A participant or transfer target answered: add it to the bridge (and drop the leg it replaces). */
  private async joinLeg(doc: CallSessionDoc, leg: CallLegDoc, ari: AriClient): Promise<void> {
    await ari.request('POST', `/bridges/${seg(doc.bridge_id!)}/addChannel`, { channel: leg.channel_id });
    leg.joined_at = this.now();
    await this.recordings.announceToJoiner(doc._id, leg.channel_id).catch(() => undefined);
    // CALL-03: the target of an attended transfer answered, or a person (or the parker) took a parked call.
    if (doc.consult?.target_leg === leg.channel_id) return this.consultAnswered(doc, leg);
    if (doc.park?.pending_leg === leg.channel_id) return this.parkTaken(doc, leg, ari);
    const tr = this.transfers.get(doc._id);
    if (leg.role === 'transfer_target' && tr && tr.newLeg === leg.channel_id) {
      this.transfers.delete(doc._id);
      const old = this.findLeg(doc, tr.oldLeg);
      if (old && old.state !== 'gone') {
        leg.role = old.role === 'transfer_target' ? 'callee' : old.role;
        await this.removeFromBridges(doc, old, ari);
        old.state = 'gone';
        old.left_at = this.now();
        old.cause = 16;
        old.cause_txt = 'transferred'; // reconcile reads this: a replaced leg is not a party that "went away"
        await ari.hangup(old.channel_id).catch(() => undefined);
        this.chan.delete(old.channel_id);
      } else leg.role = 'callee';
      this.tryEvent(doc, 'transfer_done');
      await this.persist(doc);
      await this.logEvent(doc, 'transfer_done', leg.channel_id, { replaced: tr.oldLeg });
      return;
    }
    leg.role = 'participant';
    this.tryEvent(doc, 'conference');
    await this.persist(doc);
    await this.logEvent(doc, 'participant_joined', leg.channel_id, {});
  }

  private async removeFromBridges(doc: CallSessionDoc, leg: CallLegDoc, ari: AriClient): Promise<void> {
    const b = leg.held ? doc.hold_bridge_id : doc.bridge_id;
    if (b) await ari.request('POST', `/bridges/${seg(b)}/removeChannel`, { channel: leg.channel_id }).catch(() => undefined);
  }

  /**
   * WP2: runs the fallback configured on the dialled number when the primary destination of an unanswered inbound call ended
   * (busy, no answer, offline). One fallback per call. Returns true when the call was handled (continues or ended here).
   */
  private async tryDidFallback(doc: CallSessionDoc, leg: CallLegDoc, cause: number | null): Promise<boolean> {
    const sid = doc._id;
    if (!this.didPolicy || leg.role !== 'callee' || doc.answered_at || doc.direction !== 'inbound' || !doc.trunk_name || !doc.did) return false;
    if (doc.controller === 'voice' || this.didFallbackTried.has(sid) || this.hints.has(sid) || this.ringOpen.has(sid)) return false;
    const caller = this.findLeg(doc, doc.a_channel_id);
    if (!caller || caller.state === 'gone') return false;
    const reason = fallbackReasonOf(cause);
    if (!reason) return false;
    const target: ResolvedTarget | null = await this.didPolicy.fallback({ trunk: doc.trunk_name, exten: doc.did, reason }).catch(() => null);
    const ari = this.ariClient;
    if (!target || !ari) return false;
    this.didFallbackTried.add(sid);
    await this.logEvent(doc, 'did_fallback', null, { reason, target: target.kind });
    try {
      if (target.kind === 'reject') {
        await this.finalize(sid, 'rejected', 21, 'rejected by the DID fallback', ari);
      } else if (target.kind === 'ivr') {
        doc.controller = 'voice';
        doc.mode = 'ivr';
        await this.managedConnect(doc, ari, 'did_fallback');
        await this.voice!.start(this.makeHandle(sid), { kind: 'ivr', flowId: target.flowId });
      } else {
        const ep = await this.store.col<EndpointDoc>('sip_endpoints').findOne({ username: target.username, enabled: true });
        if (!ep) throw new Error('the fallback endpoint is not available');
        const legId = `bz-${sid}-f1`;
        doc.endpoint_usernames = [...doc.endpoint_usernames, ep.username];
        doc.legs.push(this.mkLeg(legId, 'callee', 'endpoint', { endpoint: ep.username, number: ep.extension }, 'dialing'));
        this.chan.set(legId, sid);
        await ari.request('POST', '/channels/create', { endpoint: `PJSIP/${ep.username}`, app: ARI_APP, appArgs: `leg,${sid}`, channelId: legId, originator: doc.a_channel_id });
        await ari.request('POST', `/channels/${seg(legId)}/dial`, { caller: doc.a_channel_id, timeout: DID_FALLBACK_RING_SEC });
        await this.persist(doc);
      }
    } catch (err) {
      await this.logEvent(doc, 'setup_failed', null, { error: err instanceof Error ? err.message : 'error' });
      await this.finalize(sid, 'failed', 34, 'fallback failed', ari);
    }
    return true;
  }

  private async onLegGone(sid: string, channelId: string, cause: number | null, text: string | null): Promise<void> {
    const doc = this.sessions.get(sid);
    if (!doc) return;
    const leg = this.findLeg(doc, channelId);
    if (!leg || leg.state === 'gone') return;
    leg.state = 'gone';
    leg.left_at = this.now();
    leg.cause = cause;
    leg.cause_txt = text;
    this.chan.delete(channelId);
    await this.logEvent(doc, 'leg_ended', channelId, { cause, text });
    if (doc.controller === 'voice' && (await this.onManagedLegGone(doc, leg, cause))) return; // Phase 10
    if ((doc.consult || doc.park) && (await this.onSideLegGone(doc, leg, cause, text))) return; // CALL-03
    const tr = this.transfers.get(sid);
    if (leg.role === 'transfer_target' && tr?.newLeg === channelId) {
      this.transfers.delete(sid);
      this.tryEvent(doc, 'transfer_failed');
      await this.persist(doc);
      await this.logEvent(doc, 'transfer_failed', channelId, { cause });
      return;
    }
    if (leg.role === 'participant') {
      if (doc.state === 'conference' && this.upLegs(doc).length <= 2) this.tryEvent(doc, 'conference_end');
      await this.persist(doc);
      return;
    }
    // The device that answered a ring session lost its connection while the caller is still there: wait for it to rejoin.
    if (leg.role === 'callee' && this.ring && doc.app_id && doc.answered_at && this.findLeg(doc, doc.a_channel_id)?.state !== 'gone' && !this.hints.has(sid)) {
      const lost = await this.ring.legLost(sid, cause).catch((e) => {
        this.o.log('warn', `agent loss of ${sid} could not be recorded: ${String(e)}`);
        return null;
      });
      const ari = this.ariClient;
      if (lost && ari) {
        leg.cause_txt = 'agent_lost'; // reconcile reads this: the call is waiting, not over
        this.reconnecting.add(sid);
        await ari.request('POST', `/bridges/${seg(doc.bridge_id!)}/moh`, { mohClass: 'default' }).catch(() => undefined);
        await this.persist(doc);
        await this.logEvent(doc, 'agent_lost', channelId, { cause, reconnectUntil: lost.reconnectUntil.toISOString() });
        this.armRingTimer(sid, 'reconnect', lost.reconnectUntil);
        return;
      }
    }
    // WP2 (ADR-95): the primary destination of a DID was busy, did not answer or is offline: the DID's fallback may take over once.
    if (await this.tryDidFallback(doc, leg, cause)) return;
    // A caller or callee leg ended: the call is over.
    const answered = doc.answered_at !== null;
    let reason: EndReason;
    const hint = this.hints.get(sid);
    if (hint) reason = hint;
    else if (!answered) reason = leg.role === 'caller' ? 'canceled' : ((r) => (r === 'normal' ? 'failed' : r))(reasonFromCause(cause));
    else reason = 'normal';
    await this.finalize(sid, reason, cause, text, this.ariClient);
  }

  // ------------------------------------------------------------------------ ending a call

  private async finalize(sid: string, reason: EndReason, cause: number | null, text: string | null, ari: AriClient | null): Promise<void> {
    const doc = this.sessions.get(sid);
    if (!doc || isFinal(doc.state)) return;
    const answered = doc.answered_at !== null;
    const ev: CallEventName = reason === 'canceled' ? 'cancel' : answered ? (reason === 'runtime_lost' || reason === 'asterisk_restart' ? 'fail' : 'end') : 'fail';
    if (!this.tryEvent(doc, ev)) doc.state = answered ? 'completed' : 'failed';
    doc.ended_at = this.now();
    doc.end_reason = reason;
    doc.hangup_cause = cause;
    doc.hangup_text = text;
    doc.talk_seconds = answered ? Math.max(0, Math.round((doc.ended_at.getTime() - doc.answered_at!.getTime()) / 1000)) : null;
    const remaining = doc.legs.filter((l) => l.state !== 'gone');
    for (const l of remaining) {
      l.state = 'gone';
      l.left_at = doc.ended_at;
      if (l.cause === null) l.cause = 16;
    }
    // CALL-03: a consultation or park that was open ends with the call (the application hears why the transfer did not happen).
    const consulting = doc.consult ?? null;
    doc.consult = null;
    doc.park = null;
    this.clearParkTimer(sid);
    // Make the call final in the database first: whatever Asterisk does next cannot reopen it.
    await this.persist(doc);
    this.clearRingTimer(sid);
    this.reconnecting.delete(sid);
    // The ring row is settled before the final event so the event can carry its outcome; an offer nobody withdrew is withdrawn now.
    if (this.ringOpen.delete(sid)) await this.logEvent(doc, 'ring_cancelled', null, { reason: reason === 'canceled' ? 'caller_hangup' : 'call_ended', fallback: null });
    if (this.ring) await this.ring.callEnded(doc).catch((e) => this.o.log('warn', `ring session of ${sid} could not be closed: ${String(e)}`));
    if (consulting) await this.logEvent(doc, 'transfer_failed', consulting.target_leg, { reason: 'call_ended', attended: true });
    await this.logEvent(doc, 'ended', null, { reason, cause });
    // The remaining parties hear the matching tone (busy, rejected, congestion, no answer).
    const hangupCause = ({ busy: 17, rejected: 21, congestion: 34, no_answer: 19 } as Partial<Record<EndReason, number>>)[reason];
    const live = ari ?? this.ariClient;
    await this.recordings.closeSession(sid).catch((e) => this.o.log('warn', `closing recording of ${sid}: ${String(e)}`));
    for (const l of remaining) await this.dropChannel(live, l.channel_id, hangupCause);
    for (const b of [doc.bridge_id, doc.hold_bridge_id]) if (b) await this.dropBridge(live, b);
    if (doc.controller === 'voice' || doc.aux_channels?.length) await this.voiceCleanup(doc, live); // Phase 10
    for (const l of doc.legs) this.chan.delete(l.channel_id);
    this.chan.delete(doc.a_channel_id);
    this.sessions.delete(sid);
    if (this.capacity) void this.capacity.release(sid).catch((e) => this.o.log('warn', `capacity release of ${sid}: ${String(e)}`)); // D7
    this.hints.delete(sid);
    this.didFallbackTried.delete(sid);
    this.transfers.delete(sid);
    this.seqs.delete(sid);
    this.dtmfSeen.delete(sid);
    void this.supervision?.onCallEnded(sid).catch(() => undefined); // Phase 15
    if (doc.controller === 'voice' && this.voice) {
      // Phase 10: the controller learns that the call is over (the session is already final in the database).
      try {
        await this.voice.onCallEnded(sid, reason);
      } catch (err) {
        this.o.log('error', `voice controller of ${sid} failed at call end: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    this.emit('call.ended', { sessionId: sid, reason });
  }

  /** Hangs a channel up; when Asterisk cannot be reached the hang-up is remembered and retried at the next reconnect. */
  private async dropChannel(ari: AriClient | null, id: string, cause?: number): Promise<void> {
    if (!ari) {
      this.leftovers.channels.set(id, cause);
      return;
    }
    try {
      await ari.hangup(id, cause);
    } catch (err) {
      if (err instanceof AriError && (err.status === 404 || err.status === 400)) return;
      this.leftovers.channels.set(id, cause);
      this.o.log('warn', `hangup of ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  private async dropBridge(ari: AriClient | null, id: string): Promise<void> {
    if (!ari) {
      this.leftovers.bridges.add(id);
      return;
    }
    try {
      await ari.request('DELETE', `/bridges/${seg(id)}`);
    } catch (err) {
      if (err instanceof AriError && (err.status === 404 || err.status === 400)) return;
      this.leftovers.bridges.add(id);
      this.o.log('warn', `deleting bridge ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // ------------------------------------------------------------------------ commands (owner)

  private requireAri(): AriClient {
    const a = this.ari();
    if (!a) throw new CallError('runtime_unavailable', 'the call runtime is not connected to Asterisk');
    return a;
  }

  private mapAri(err: unknown): never {
    if (err instanceof CallError) throw err;
    if (err instanceof AriError) {
      if (err.status === 0) throw new CallError('runtime_unavailable', 'the call runtime is not connected to Asterisk');
      if (err.status === 400) throw new CallError('validation_failed', 'Asterisk rejected the request as invalid');
      if (err.status === 404 || err.status === 409 || err.status === 422) throw new CallError('call_state_changed', 'the call changed state in Asterisk; refresh and try again');
      throw new CallError('runtime_unavailable', err.message);
    }
    throw err;
  }

  /** Runs an owner command on one call, in order with its events. */
  private command<T>(sid: string, fn: (doc: CallSessionDoc, ari: AriClient) => Promise<T>, opts: { duringReconnect?: boolean } = {}): Promise<T> {
    const ari = this.requireAri();
    return this.enqueue(sid, async () => {
      const doc = this.sessions.get(sid);
      if (!doc || isFinal(doc.state)) throw new CallError('call_state_changed', 'this call has already ended');
      if (this.reconnecting.has(sid) && !opts.duringReconnect) throw new CallError('call_state_changed', 'the agent is reconnecting; only hanging up is possible now');
      try {
        return await fn(doc, ari);
      } catch (err) {
        return this.mapAri(err);
      }
    });
  }

  private liveLeg(doc: CallSessionDoc, legId: string): CallLegDoc {
    const leg = this.findLeg(doc, legId);
    if (!leg) throw new CallError('not_found', 'leg not found');
    if (leg.state === 'gone') throw new CallError('call_state_changed', 'this leg has already ended');
    return leg;
  }

  async hangup(sid: string, input: { legId?: string; reason?: 'normal' | 'busy' | 'rejected' }, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner'): Promise<void> {
    const reason = input.reason ?? 'normal';
    const cause = reason === 'busy' ? 17 : reason === 'rejected' ? 21 : 16;
    await this.command(sid, async (doc, ari) => {
      const targets = input.legId ? [this.liveLeg(doc, input.legId)] : doc.legs.filter((l) => l.state !== 'gone');
      const hint: EndReason = reason === 'busy' ? 'busy' : reason === 'rejected' ? 'rejected' : doc.answered_at ? 'normal' : 'canceled';
      if (!input.legId || targets[0]?.role === 'caller' || targets[0]?.role === 'callee') this.hints.set(sid, hint);
      let ok = 0;
      for (const l of targets) {
        try {
          await ari.hangup(l.channel_id, cause);
          ok++;
        } catch (err) {
          if (!(err instanceof AriError && err.status === 404)) throw err;
        }
      }
      if (!ok) {
        await this.finalize(sid, 'runtime_lost', null, 'channels were already gone', ari);
        throw new CallError('call_state_changed', 'the call had already ended in Asterisk');
      }
      await this.logEvent(doc, 'hangup_requested', input.legId ?? null, { reason });
      await this.auditCmd('calls.hangup', doc, actorId, meta, { legId: input.legId ?? null, reason }, actorType);
    }, { duringReconnect: true });
  }

  private async auditCmd(action: string, doc: CallSessionDoc, actorId: string, meta: RequestMeta, details: Record<string, unknown> = {}, actorType: 'owner' | 'application' = 'owner') {
    await this.audit.append({ actorType, actorId, action, targetType: 'call', targetId: doc._id, result: 'success', ip: meta.ip, requestId: meta.requestId, details });
  }

  private settle(doc: CallSessionDoc): void {
    if (!isLive(doc.state) || doc.state === 'transferring') return;
    const held = doc.legs.some((l) => l.held && l.state !== 'gone');
    const bridged = doc.legs.filter((l) => l.state === 'up' && !l.held).length;
    const target: CallState = held ? 'held' : bridged > 2 ? 'conference' : 'active';
    if (doc.state !== target && doc.state !== 'answered') doc.state = target;
  }

  async hold(sid: string, legId: string, hold: boolean, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner'): Promise<void> {
    await this.command(sid, async (doc, ari) => {
      this.assertHuman(doc); // Phase 10
      this.assertNoSideSession(doc); // CALL-03
      const leg = this.liveLeg(doc, legId);
      if (!isLive(doc.state) || doc.state === 'answered') throw new CallError('call_state_changed', 'the call is not established');
      if (leg.state !== 'up' && leg.state !== 'held') throw new CallError('call_state_changed', 'the leg is not connected');
      if (hold === leg.held) return;
      if (hold) {
        if (!doc.hold_bridge_id) {
          const id = `bz-${doc._id}-hold`;
          await ari.request('POST', '/bridges', { type: 'holding', bridgeId: id });
          doc.hold_bridge_id = id;
        }
        await ari.request('POST', `/bridges/${seg(doc.bridge_id!)}/removeChannel`, { channel: leg.channel_id });
        try {
          await ari.request('POST', `/bridges/${seg(doc.hold_bridge_id)}/addChannel`, { channel: leg.channel_id });
          await ari.request('POST', `/bridges/${seg(doc.hold_bridge_id)}/moh`, { mohClass: 'default' });
        } catch (err) {
          // Put the party back where it was rather than leave it in no bridge at all.
          await ari.request('POST', `/bridges/${seg(doc.hold_bridge_id)}/removeChannel`, { channel: leg.channel_id }).catch(() => undefined);
          await ari.request('POST', `/bridges/${seg(doc.bridge_id!)}/addChannel`, { channel: leg.channel_id }).catch(() => undefined);
          throw err;
        }
        leg.held = true;
        leg.state = 'held';
      } else {
        await ari.request('POST', `/bridges/${seg(doc.hold_bridge_id!)}/removeChannel`, { channel: leg.channel_id });
        try {
          await ari.request('POST', `/bridges/${seg(doc.bridge_id!)}/addChannel`, { channel: leg.channel_id });
        } catch (err) {
          await ari.request('POST', `/bridges/${seg(doc.hold_bridge_id!)}/addChannel`, { channel: leg.channel_id }).catch(() => undefined);
          throw err;
        }
        leg.held = false;
        leg.state = 'up';
        if (!doc.legs.some((l) => l.held && l.state !== 'gone') && doc.hold_bridge_id) {
          await ari.request('DELETE', `/bridges/${seg(doc.hold_bridge_id)}`).catch(() => undefined);
          doc.hold_bridge_id = null;
        }
      }
      this.settle(doc);
      await this.persist(doc);
      await this.logEvent(doc, hold ? 'hold' : 'unhold', leg.channel_id, {});
      await this.auditCmd(hold ? 'calls.hold' : 'calls.unhold', doc, actorId, meta, { legId }, actorType);
    });
  }

  async mute(sid: string, legId: string, mute: boolean, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner'): Promise<void> {
    await this.command(sid, async (doc, ari) => {
      const leg = this.liveLeg(doc, legId);
      if (leg.state !== 'up' && leg.state !== 'held') throw new CallError('call_state_changed', 'the leg is not connected');
      await ari.request(mute ? 'POST' : 'DELETE', `/channels/${seg(legId)}/mute`, { direction: 'in' });
      leg.muted = mute;
      await this.persist(doc);
      await this.logEvent(doc, mute ? 'mute' : 'unmute', legId, {});
      await this.auditCmd(mute ? 'calls.mute' : 'calls.unmute', doc, actorId, meta, { legId }, actorType);
    });
  }

  async dtmf(sid: string, legId: string, digits: string, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner'): Promise<void> {
    await this.command(sid, async (doc, ari) => {
      const leg = this.liveLeg(doc, legId);
      if (leg.state !== 'up') throw new CallError('call_state_changed', 'the leg is not connected');
      await ari.request('POST', `/channels/${seg(legId)}/dtmf`, { dtmf: digits });
      await this.logEvent(doc, 'dtmf_sent', legId, { count: digits.length });
      await this.auditCmd('calls.dtmf', doc, actorId, meta, { legId, count: digits.length }, actorType);
    });
  }

  private async newInternalLeg(doc: CallSessionDoc, ari: AriClient, endpointId: string, role: 'participant' | 'transfer_target', originator: string): Promise<CallLegDoc> {
    if (doc.legs.length >= MAX_LEGS_PER_SESSION) throw new CallError('conflict', 'this call has used the maximum number of legs');
    if (doc.legs.filter((l) => l.state !== 'gone').length >= MAX_LEGS_PER_BRIDGE) throw new CallError('conflict', `a call holds at most ${MAX_LEGS_PER_BRIDGE} legs`);
    const ep = await this.store.col<EndpointDoc>('sip_endpoints').findOne({ _id: endpointId });
    if (!ep) throw new CallError('not_found', 'endpoint not found');
    if (!ep.enabled) throw new CallError('validation_failed', 'the endpoint is disabled');
    const state = await ari.request<{ state?: string }>('GET', `/endpoints/PJSIP/${seg(ep.username)}`).catch(() => ({ state: 'unknown' }));
    if (state.state === 'offline') throw new CallError('endpoint_offline', `${ep.username} is not registered`);
    const id = `bz-${doc._id}-b${doc.legs.length}`;
    const leg = this.mkLeg(id, role, 'endpoint', { endpoint: ep.username, number: ep.extension }, 'dialing');
    doc.legs.push(leg);
    this.chan.set(id, doc._id);
    if (!doc.endpoint_usernames.includes(ep.username)) doc.endpoint_usernames.push(ep.username);
    try {
      await ari.request('POST', '/channels/create', { endpoint: `PJSIP/${ep.username}`, app: ARI_APP, appArgs: `leg,${doc._id}`, channelId: id, originator });
      await ari.request('POST', `/channels/${seg(id)}/dial`, { caller: originator, timeout: 30 });
    } catch (err) {
      leg.state = 'gone';
      leg.left_at = this.now();
      this.chan.delete(id);
      await ari.hangup(id).catch(() => undefined);
      throw err;
    }
    return leg;
  }

  async transfer(sid: string, input: { legId: string; targetEndpointId: string }, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner'): Promise<void> {
    await this.command(sid, async (doc, ari) => {
      this.assertHuman(doc); // Phase 10
      this.assertNoSideSession(doc); // CALL-03
      if (!['active', 'held', 'conference'].includes(doc.state)) throw new CallError('call_state_changed', 'the call is not established');
      if (this.transfers.has(sid)) throw new CallError('conflict', 'a transfer is already in progress');
      const old = this.liveLeg(doc, input.legId);
      if (old.state !== 'up' && old.state !== 'held') throw new CallError('call_state_changed', 'the leg is not connected');
      const other = doc.legs.find((l) => l.state === 'up' && l.channel_id !== old.channel_id);
      if (!other) throw new CallError('call_state_changed', 'there is nobody left to connect the target to');
      // Blind transfer to an internal endpoint only: an external target is a toll-fraud risk.
      const leg = await this.newInternalLeg(doc, ari, input.targetEndpointId, 'transfer_target', other.channel_id);
      this.transfers.set(sid, { newLeg: leg.channel_id, oldLeg: old.channel_id });
      this.applyEvent(doc, 'transfer_start');
      await this.persist(doc);
      await this.logEvent(doc, 'transfer_started', old.channel_id, { target: leg.endpoint });
      await this.auditCmd('calls.transfer', doc, actorId, meta, { legId: input.legId, target: leg.endpoint }, actorType);
    });
  }

  async addParticipant(sid: string, endpointId: string, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner'): Promise<void> {
    await this.command(sid, async (doc, ari) => {
      this.assertHuman(doc); // Phase 10
      this.assertNoSideSession(doc); // CALL-03
      if (!['active', 'held', 'conference'].includes(doc.state)) throw new CallError('call_state_changed', 'the call is not established');
      const other = doc.legs.find((l) => l.state === 'up');
      if (!other) throw new CallError('call_state_changed', 'there is nobody on the call');
      const leg = await this.newInternalLeg(doc, ari, endpointId, 'participant', other.channel_id);
      await this.persist(doc);
      await this.logEvent(doc, 'participant_added', leg.channel_id, { target: leg.endpoint });
      await this.auditCmd('calls.participant_add', doc, actorId, meta, { target: leg.endpoint }, actorType);
    });
  }

  async removeParticipant(sid: string, legId: string, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner'): Promise<void> {
    await this.command(sid, async (doc, ari) => {
      const leg = this.liveLeg(doc, legId);
      if (leg.role !== 'participant') throw new CallError('validation_failed', 'only a participant can be removed this way');
      await ari.hangup(legId).catch((e) => {
        if (!(e instanceof AriError && e.status === 404)) throw e;
      });
      await this.auditCmd('calls.participant_remove', doc, actorId, meta, { legId }, actorType);
    });
  }

  async merge(sid: string, otherSid: string, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner'): Promise<void> {
    if (sid === otherSid) throw new CallError('validation_failed', 'a call cannot be merged with itself');
    const ari = this.requireAri();
    const [first, second] = [sid, otherSid].sort() as [string, string];
    await this.enqueue(first, () =>
      this.enqueue(second, async () => {
        const a = this.sessions.get(sid);
        const b = this.sessions.get(otherSid);
        if (!a || !b || isFinal(a.state) || isFinal(b.state)) throw new CallError('call_state_changed', 'one of the calls has already ended');
        this.assertHuman(a); // Phase 10
        this.assertHuman(b);
        this.assertNoSideSession(a); // CALL-03
        this.assertNoSideSession(b);
        if (!['active', 'held', 'conference'].includes(a.state) || !['active', 'held', 'conference'].includes(b.state)) throw new CallError('call_state_changed', 'both calls must be established');
        if (this.transfers.has(sid) || this.transfers.has(otherSid)) throw new CallError('conflict', 'a transfer is in progress');
        const bLegs = b.legs.filter((l) => l.state !== 'gone');
        if (a.legs.filter((l) => l.state !== 'gone').length + bLegs.length > MAX_LEGS_PER_BRIDGE) throw new CallError('conflict', `a merged call holds at most ${MAX_LEGS_PER_BRIDGE} legs`);
        if (a.legs.length + bLegs.length > MAX_LEGS_PER_SESSION) throw new CallError('conflict', 'the merged call would exceed the leg limit');
        const touched: CallLegDoc[] = [];
        try {
          await this.recordings.stopQuietly(otherSid);
          for (const l of bLegs) {
            await this.removeFromBridges(b, l, ari);
            touched.push(l);
            await ari.request('POST', `/bridges/${seg(a.bridge_id!)}/addChannel`, { channel: l.channel_id });
          }
        } catch (err) {
          // Send every party that was touched back to call b's bridge: the database still says they are there.
          for (const l of touched) {
            const home = l.held ? b.hold_bridge_id : b.bridge_id;
            if (home) await ari.request('POST', `/bridges/${seg(home)}/addChannel`, { channel: l.channel_id }).catch(() => undefined);
          }
          this.mapAri(err);
        }
        const t = this.now();
        for (const l of bLegs) {
          a.legs.push({ ...l, role: 'participant', held: false, state: 'up', joined_at: t });
          this.chan.set(l.channel_id, sid);
          l.state = 'gone';
          l.left_at = t;
          l.cause_txt = 'merged';
        }
        for (const br of [b.bridge_id, b.hold_bridge_id]) if (br) await ari.request('DELETE', `/bridges/${seg(br)}`).catch(() => undefined);
        // Session b is finished: its legs live on in a.
        b.state = 'completed';
        b.ended_at = t;
        b.end_reason = 'normal';
        b.merged_into = sid;
        b.talk_seconds = b.answered_at ? Math.max(0, Math.round((t.getTime() - b.answered_at.getTime()) / 1000)) : null;
        await this.persist(b);
        await this.logEvent(b, 'merged_into', null, { target: sid });
        this.sessions.delete(otherSid);
        this.hints.delete(otherSid);
        this.seqs.delete(otherSid);
        this.tryEvent(a, 'conference');
        a.state = 'conference';
        await this.persist(a);
        // Call b's parties now join a's recording (if any): they must hear the notice too.
        for (const l of bLegs) await this.recordings.announceToJoiner(sid, l.channel_id).catch(() => undefined);
        await this.logEvent(a, 'merged', null, { from: otherSid, legs: bLegs.length });
        await this.auditCmd('calls.merge', a, actorId, meta, { otherSessionId: otherSid }, actorType);
      }),
    );
  }

  /** Recording controls run on the call's chain so they never overlap with its events. */
  recordingCommand(sid: string, action: 'start' | 'pause' | 'resume' | 'stop', actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner') {
    return this.command(sid, async (doc) => {
      if (action === 'start') {
        const rec = await this.recordings.start(sid, 'owner', actorId, meta, actorType);
        if (rec) await this.logEvent(doc, 'recording_started', null, { recordingId: rec._id, name: rec.name });
        return rec;
      }
      if (action === 'pause') return this.recordings.pause(sid, actorId, meta, actorType);
      if (action === 'resume') return this.recordings.resume(sid, actorId, meta, actorType);
      return this.recordings.stop(sid, actorId, meta, actorType);
    });
  }

  // ======================================================================== CALL-03: attended transfer and park

  /** A consultation, a park or a ring offer owns the call's legs: hold, blind transfer, merge and participants wait until it is over. */
  private assertNoSideSession(doc: CallSessionDoc): void {
    if (doc.consult) throw new CallError('conflict', 'an attended transfer is in progress; complete or cancel it first');
    if (doc.park) throw new CallError('conflict', 'the call is parked; retrieve it first');
    if (this.managedRing.has(doc._id)) throw new CallError('conflict', 'the call is being offered to a person; wait for the answer');
  }

  /** Moves a connected party to the holding bridge with music (the same steps as the owner's hold; the party goes back where it was on failure). */
  private async holdParty(doc: CallSessionDoc, ari: AriClient, leg: CallLegDoc): Promise<void> {
    let created = false;
    if (!doc.hold_bridge_id) {
      const id = `bz-${doc._id}-hold`;
      await ari.request('POST', '/bridges', { type: 'holding', bridgeId: id });
      doc.hold_bridge_id = id;
      created = true;
    }
    try {
      await ari.request('POST', `/bridges/${seg(doc.bridge_id!)}/removeChannel`, { channel: leg.channel_id });
      try {
        await ari.request('POST', `/bridges/${seg(doc.hold_bridge_id)}/addChannel`, { channel: leg.channel_id });
        await ari.request('POST', `/bridges/${seg(doc.hold_bridge_id)}/moh`, { mohClass: 'default' });
      } catch (err) {
        await ari.request('POST', `/bridges/${seg(doc.hold_bridge_id)}/removeChannel`, { channel: leg.channel_id }).catch(() => undefined);
        await ari.request('POST', `/bridges/${seg(doc.bridge_id!)}/addChannel`, { channel: leg.channel_id }).catch(() => undefined);
        throw err;
      }
    } catch (err) {
      if (created) {
        await ari.request('DELETE', `/bridges/${seg(doc.hold_bridge_id)}`).catch(() => undefined); // a holding bridge that this attempt made and nobody uses
        doc.hold_bridge_id = null;
      }
      throw err;
    }
    leg.held = true;
    leg.state = 'held';
  }

  /** The reverse of holdParty: the party returns to the call's bridge (and stays on hold when that fails). */
  private async resumeParty(doc: CallSessionDoc, ari: AriClient, leg: CallLegDoc): Promise<void> {
    if (!doc.hold_bridge_id) {
      await ari.request('POST', `/bridges/${seg(doc.bridge_id!)}/addChannel`, { channel: leg.channel_id });
    } else {
      await ari.request('POST', `/bridges/${seg(doc.hold_bridge_id)}/removeChannel`, { channel: leg.channel_id });
      try {
        await ari.request('POST', `/bridges/${seg(doc.bridge_id!)}/addChannel`, { channel: leg.channel_id });
      } catch (err) {
        await ari.request('POST', `/bridges/${seg(doc.hold_bridge_id)}/addChannel`, { channel: leg.channel_id }).catch(() => undefined);
        throw err;
      }
    }
    leg.held = false;
    leg.state = 'up';
    if (doc.hold_bridge_id && !doc.legs.some((l) => l.held && l.state !== 'gone')) {
      await ari.request('DELETE', `/bridges/${seg(doc.hold_bridge_id)}`).catch(() => undefined);
      doc.hold_bridge_id = null;
    }
  }

  /** The PJSIP username behind a leg. The calling leg of an internal call carries only its extension, so that is looked up. */
  private async endpointNameOf(doc: CallSessionDoc, leg: CallLegDoc): Promise<string | null> {
    if (leg.kind !== 'endpoint') return null;
    if (leg.endpoint) return leg.endpoint;
    if (leg.role === 'caller' && doc.direction === 'outbound' && doc.endpoint_usernames[0]) return doc.endpoint_usernames[0];
    if (!leg.number) return null;
    return (await this.store.col<EndpointDoc>('sip_endpoints').findOne({ extension: leg.number }))?.username ?? null;
  }

  /** A leg that leaves the call by our own doing: it is no longer a party, and the hang-up event that follows is ignored. */
  private async dismissLeg(doc: CallSessionDoc, ari: AriClient | null, leg: CallLegDoc, why: string): Promise<void> {
    if (leg.state === 'gone') return;
    if (ari) await this.removeFromBridges(doc, leg, ari);
    leg.state = 'gone';
    leg.left_at = this.now();
    leg.cause = 16;
    leg.cause_txt = why;
    this.chan.delete(leg.channel_id);
    await this.dropChannel(ari, leg.channel_id);
  }

  /**
   * Starts an attended transfer: the other party goes on hold, the agent (`legId`) is rung through to the target and talks to it.
   * `transferComplete` connects the held party to the target and drops the agent; `transferCancel` returns the agent to the party.
   */
  async transferAttended(sid: string, input: { legId: string; targetEndpointId: string }, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner'): Promise<void> {
    await this.command(sid, async (doc, ari) => {
      this.assertHuman(doc);
      this.assertNoSideSession(doc);
      if (this.transfers.has(sid)) throw new CallError('conflict', 'a transfer is already in progress');
      if (doc.state !== 'active') throw new CallError('call_state_changed', 'an attended transfer needs an established call that is not on hold, parked or a conference');
      const agent = this.liveLeg(doc, input.legId);
      const live = doc.legs.filter((l) => l.state !== 'gone');
      if (live.length !== 2 || live.some((l) => l.state !== 'up' || l.held)) throw new CallError('call_state_changed', 'an attended transfer needs exactly two connected parties');
      if (agent.kind !== 'endpoint') throw new CallError('validation_failed', 'the transferring leg must be an internal phone');
      const party = live.find((l) => l.channel_id !== agent.channel_id)!;
      const ep = await this.store.col<EndpointDoc>('sip_endpoints').findOne({ _id: input.targetEndpointId });
      if (!ep) throw new CallError('not_found', 'endpoint not found');
      const [agentName, partyName] = await Promise.all([this.endpointNameOf(doc, agent), this.endpointNameOf(doc, party)]);
      if (ep.username === agentName || ep.username === partyName) throw new CallError('validation_failed', 'the target is already on this call');
      // Same target policy as the blind transfer: an internal endpoint only (an external target is a toll-fraud risk).
      const target = await this.newInternalLeg(doc, ari, input.targetEndpointId, 'transfer_target', agent.channel_id);
      try {
        await this.holdParty(doc, ari, party);
      } catch (err) {
        await this.dismissLeg(doc, ari, target, 'consult_ended');
        throw err;
      }
      doc.consult = { agent_leg: agent.channel_id, held_leg: party.channel_id, target_leg: target.channel_id, target_endpoint: target.endpoint, answered: false, started_at: this.now() };
      this.applyEvent(doc, 'transfer_start');
      await this.persist(doc);
      await this.logEvent(doc, 'consult_started', agent.channel_id, { target: target.endpoint, heldLeg: party.channel_id });
      await this.auditCmd('calls.transfer_attended', doc, actorId, meta, { legId: input.legId, target: target.endpoint }, actorType);
    });
  }

  /** The target answered the consultation: it is in the bridge with the agent (the party stays on hold). */
  private async consultAnswered(doc: CallSessionDoc, leg: CallLegDoc): Promise<void> {
    doc.consult!.answered = true;
    await this.persist(doc);
    await this.logEvent(doc, 'consult_answered', leg.channel_id, {});
  }

  async transferComplete(sid: string, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner'): Promise<void> {
    await this.command(sid, async (doc, ari) => {
      const c = doc.consult;
      if (!c) throw new CallError('call_state_changed', 'there is no attended transfer in progress');
      const target = this.findLeg(doc, c.target_leg);
      if (!target || target.state === 'gone') throw new CallError('call_state_changed', 'the target has already left');
      if (!c.answered) throw new CallError('conflict', 'the target has not answered yet; wait for it, or cancel the transfer');
      await this.consultConnect(doc, ari, false);
      await this.auditCmd('calls.transfer_complete', doc, actorId, meta, { target: target.endpoint }, actorType);
    });
  }

  async transferCancel(sid: string, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner'): Promise<void> {
    await this.command(sid, async (doc, ari) => {
      if (!doc.consult) throw new CallError('call_state_changed', 'there is no attended transfer in progress');
      await this.consultAbort(doc, ari, 'canceled', null);
      await this.auditCmd('calls.transfer_cancel', doc, actorId, meta, {}, actorType);
    });
  }

  /** Connects the held party to the target and drops the agent (`implicit`: the agent hung up with the target on the line). */
  private async consultConnect(doc: CallSessionDoc, ari: AriClient, implicit: boolean): Promise<void> {
    const c = doc.consult!;
    const target = this.findLeg(doc, c.target_leg)!;
    const agent = this.findLeg(doc, c.agent_leg);
    const party = this.findLeg(doc, c.held_leg);
    if (!party || party.state === 'gone') throw new CallError('call_state_changed', 'the held party has already left');
    // The party joins first, so a failure leaves the agent and the target talking and the party still on hold.
    await this.resumeParty(doc, ari, party);
    if (agent && agent.state !== 'gone') await this.dismissLeg(doc, ari, agent, 'transferred');
    else if (agent) agent.cause_txt = 'transferred'; // reconcile reads this: a replaced leg is not a party that "went away"
    target.role = agent && agent.role !== 'transfer_target' ? agent.role : 'callee';
    doc.consult = null;
    this.tryEvent(doc, 'transfer_done');
    await this.persist(doc);
    await this.logEvent(doc, 'transfer_done', target.channel_id, { replaced: c.agent_leg, attended: true, implicit });
  }

  /** Ends a consultation without a transfer: the target is dropped and the party returns to the agent. */
  private async consultAbort(doc: CallSessionDoc, ari: AriClient, reason: string, cause: number | null): Promise<void> {
    const c = doc.consult!;
    const target = this.findLeg(doc, c.target_leg);
    if (target) await this.dismissLeg(doc, ari, target, 'consult_ended');
    const party = this.findLeg(doc, c.held_leg);
    if (party && party.state !== 'gone') await this.resumeParty(doc, ari, party); // on failure the consultation stays open and can be cancelled again
    doc.consult = null;
    this.tryEvent(doc, 'transfer_failed');
    await this.persist(doc);
    await this.logEvent(doc, 'transfer_failed', c.target_leg, { reason, cause, attended: true });
  }

  /** Legs that belong to a consultation or a park left the call by themselves. True when the event is dealt with here. */
  private async onSideLegGone(doc: CallSessionDoc, leg: CallLegDoc, cause: number | null, text: string | null): Promise<boolean> {
    const sid = doc._id;
    const ari = this.ariClient;
    if (!ari || this.hints.has(sid)) return false; // the whole call is being hung up: the final event covers everything
    const c = doc.consult;
    if (c && leg.channel_id === c.target_leg) {
      // Busy, no answer, refused, or hung up after answering: the agent gets the party back.
      const reason = c.answered ? 'target_hangup' : ((r) => (r === 'normal' ? 'failed' : r))(reasonFromCause(cause));
      try {
        await this.consultAbort(doc, ari, reason, cause);
      } catch (err) {
        await this.logEvent(doc, 'bridge_failed', leg.channel_id, { error: err instanceof Error ? err.message : 'error' });
        await this.finalize(sid, 'failed', 34, 'could not restore the call after the consultation', ari);
      }
      return true;
    }
    if (c && leg.channel_id === c.agent_leg) {
      // The agent hung up while talking to the target: the transfer completes. With the target still ringing nobody is left to talk to it.
      if (!c.answered) {
        await this.finalize(sid, 'normal', cause, text, ari);
        return true;
      }
      try {
        await this.consultConnect(doc, ari, true);
      } catch (err) {
        await this.logEvent(doc, 'bridge_failed', leg.channel_id, { error: err instanceof Error ? err.message : 'error' });
        await this.finalize(sid, 'failed', 34, 'could not connect the transferred call', ari);
      }
      return true;
    }
    const p = doc.park;
    if (p && leg.channel_id === p.pending_leg) {
      const kind = p.pending_kind;
      p.pending_leg = null;
      p.pending_kind = null;
      await this.persist(doc);
      await this.logEvent(doc, 'park_retrieve_failed', leg.channel_id, { cause, ringback: kind === 'ringback' });
      // A failed ring-back ends the call; a failed retrieval leaves it parked (or, when the time is already up, rings the parker back).
      if (kind === 'ringback') await this.finalize(sid, 'park_timeout', cause, 'the parker did not answer the ring-back', ari);
      else if (p.expires_at.getTime() <= this.now().getTime()) await this.parkExpire(doc, ari);
      else this.armParkTimer(sid, p.expires_at);
      return true;
    }
    return false;
  }

  /** Reconciliation: a consultation or park that was open at the restart is settled against what Asterisk still has. */
  private async sideReconcile(doc: CallSessionDoc, ari: AriClient, liveCh: Set<string>): Promise<void> {
    const c = doc.consult;
    try {
      if (c) {
        const live = (id: string) => this.findLeg(doc, id)?.state !== 'gone' && liveCh.has(id);
        if (!live(c.held_leg)) return; // the party is gone: the call ends below
        if (!live(c.target_leg) && live(c.agent_leg)) await this.consultAbort(doc, ari, c.answered ? 'target_hangup' : 'runtime_restart', null);
        else if (!live(c.agent_leg) && live(c.target_leg) && c.answered) await this.consultConnect(doc, ari, true);
      }
      const p = doc.park;
      if (p?.pending_leg && !liveCh.has(p.pending_leg)) {
        p.pending_leg = null;
        p.pending_kind = null;
      }
    } catch (err) {
      this.o.log('warn', `consultation of ${doc._id} could not be settled at the restart: ${String(err)}`);
    }
  }

  // ---- park

  private clearParkTimer(sid: string): void {
    const t = this.parkTimers.get(sid);
    if (t) clearTimeout(t);
    this.parkTimers.delete(sid);
  }

  private armParkTimer(sid: string, at: Date): void {
    this.clearParkTimer(sid);
    const delay = Math.min(2_000_000_000, Math.max(0, at.getTime() - this.now().getTime()));
    const t = setTimeout(() => {
      this.parkTimers.delete(sid);
      void this.enqueue(sid, async () => {
        const doc = this.sessions.get(sid);
        if (!doc || isFinal(doc.state) || !doc.park) return;
        const ari = this.ariClient;
        if (!ari) {
          this.armParkTimer(sid, new Date(this.now().getTime() + 5000)); // the link is down: try again shortly
          return;
        }
        await this.parkExpire(doc, ari);
      }).catch((err) => this.o.log('error', `park timeout of ${sid}: ${err instanceof Error ? err.message : String(err)}`));
    }, delay);
    t.unref();
    this.parkTimers.set(sid, t);
  }

  /** The park time is up: the parking phone is rung back once; when that is not possible or not answered the call ends (park_timeout). */
  private async parkExpire(doc: CallSessionDoc, ari: AriClient): Promise<void> {
    const p = doc.park;
    if (!p || p.pending_leg) return; // a retrieval is ringing: its outcome decides what happens next
    const party = this.findLeg(doc, p.held_leg);
    if (!p.ringback_tried && party && party.state !== 'gone') {
      p.ringback_tried = true;
      try {
        const ep = await this.store.col<EndpointDoc>('sip_endpoints').findOne({ username: p.parker_endpoint, enabled: true });
        if (!ep) throw new CallError('not_found', 'the parking phone is not available');
        const leg = await this.newInternalLeg(doc, ari, ep._id, 'transfer_target', party.channel_id);
        p.pending_leg = leg.channel_id;
        p.pending_kind = 'ringback';
        await this.persist(doc);
        await this.logEvent(doc, 'park_timeout', leg.channel_id, { action: 'ringback', endpoint: p.parker_endpoint });
        return;
      } catch (err) {
        this.o.log('warn', `ring-back of the parked call ${doc._id} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    await this.logEvent(doc, 'park_timeout', null, { action: 'end', endpoint: p.parker_endpoint });
    await this.finalize(doc._id, 'park_timeout', null, 'the parked call was not retrieved in time', ari);
  }

  /** Parks the call: the other party waits on hold music and the parking agent (`legId`) leaves the call. */
  async park(sid: string, input: { legId: string; timeoutSeconds?: number }, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner'): Promise<void> {
    const timeout = input.timeoutSeconds ?? PARK_DEFAULT_SECONDS;
    if (timeout < this.o.parkMinSeconds || timeout > PARK_MAX_SECONDS) throw new CallError('validation_failed', `the park time must be between ${this.o.parkMinSeconds} and ${PARK_MAX_SECONDS} seconds`);
    await this.command(sid, async (doc, ari) => {
      this.assertHuman(doc);
      this.assertNoSideSession(doc);
      if (this.transfers.has(sid)) throw new CallError('conflict', 'a transfer is in progress');
      if (doc.state !== 'active') throw new CallError('call_state_changed', 'only an established call that is not on hold or a conference can be parked');
      const parker = this.liveLeg(doc, input.legId);
      const live = doc.legs.filter((l) => l.state !== 'gone');
      if (live.length !== 2 || live.some((l) => l.state !== 'up' || l.held)) throw new CallError('call_state_changed', 'parking needs exactly two connected parties');
      const parkerName = await this.endpointNameOf(doc, parker);
      if (!parkerName || (parker.role !== 'caller' && parker.role !== 'callee')) throw new CallError('validation_failed', 'the parking leg must be an internal phone');
      const ep = await this.store.col<EndpointDoc>('sip_endpoints').findOne({ username: parkerName, enabled: true });
      if (!ep) throw new CallError('validation_failed', 'the parking phone is not available, so it could not be rung back');
      const party = live.find((l) => l.channel_id !== parker.channel_id)!;
      await this.holdParty(doc, ari, party);
      await this.dismissLeg(doc, ari, parker, 'parked');
      const t = this.now();
      doc.park = { parker_leg: parker.channel_id, parker_role: parker.role, parker_endpoint: ep.username, held_leg: party.channel_id, parked_at: t, expires_at: new Date(t.getTime() + timeout * 1000), pending_leg: null, pending_kind: null, ringback_tried: false };
      this.settle(doc);
      await this.persist(doc);
      this.armParkTimer(sid, doc.park.expires_at);
      await this.logEvent(doc, 'parked', party.channel_id, { parker: ep.username, expiresAt: doc.park.expires_at.toISOString(), timeoutSeconds: timeout });
      await this.auditCmd('calls.park', doc, actorId, meta, { legId: input.legId, timeoutSeconds: timeout }, actorType);
    });
  }

  /** Rings an internal endpoint to take the parked call (same target policy as a transfer: internal endpoints only). */
  async retrieve(sid: string, input: { targetEndpointId: string }, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner'): Promise<void> {
    await this.command(sid, async (doc, ari) => {
      this.assertHuman(doc);
      const p = doc.park;
      if (!p) throw new CallError('call_state_changed', 'this call is not parked');
      if (p.pending_leg) throw new CallError('conflict', 'someone is already being rung to take this call');
      const party = this.findLeg(doc, p.held_leg);
      if (!party || party.state === 'gone') throw new CallError('call_state_changed', 'the parked party has already left');
      const leg = await this.newInternalLeg(doc, ari, input.targetEndpointId, 'transfer_target', party.channel_id);
      p.pending_leg = leg.channel_id;
      p.pending_kind = 'retrieve';
      await this.persist(doc);
      await this.logEvent(doc, 'park_retrieving', leg.channel_id, { target: leg.endpoint });
      await this.auditCmd('calls.park_retrieve', doc, actorId, meta, { target: leg.endpoint }, actorType);
    });
  }

  /** The person (or the parker, rung back) answered: the call is whole again and the park is over. */
  private async parkTaken(doc: CallSessionDoc, leg: CallLegDoc, ari: AriClient): Promise<void> {
    const p = doc.park!;
    const party = this.findLeg(doc, p.held_leg);
    if (!party || party.state === 'gone') throw new CallError('call_state_changed', 'the parked party has already left');
    await this.resumeParty(doc, ari, party);
    leg.role = p.parker_role;
    doc.park = null;
    this.clearParkTimer(doc._id);
    this.settle(doc);
    await this.persist(doc);
    await this.logEvent(doc, 'park_retrieved', leg.channel_id, { endpoint: leg.endpoint, ringback: p.pending_kind === 'ringback' });
  }

  /** Parked calls (live sessions only), oldest first. Read from the database, so it is right after a restart too. */
  async parked(): Promise<ParkedCallsResponse> {
    const docs = await this.sessionsCol()
      .find({ park: { $type: 'object' }, state: { $nin: [...FINAL_STATES] } } as never, { limit: 500 })
      .toArray();
    docs.sort((a, b) => a.park!.parked_at.getTime() - b.park!.parked_at.getTime());
    return { parked: docs.map((d) => sessionView(d)) };
  }

  // ------------------------------------------------------------------------ originate

  /**
   * Rings the owner-chosen endpoint and lets the dialplan place the call to the destination
   * (context bz-ep-<user>). The dialplan enforces the allowlist, limits and caller ID; this method
   * never picks an external destination by itself.
   */
  async originate(
    endpointId: string,
    destination: string,
    actorId: string,
    meta: RequestMeta = {},
    opts: { actorType?: 'owner' | 'application'; sessionId?: string } = {},
  ): Promise<{ channelId: string; sessionId: string }> {
    if (opts.sessionId !== undefined && !UUID_RE.test(opts.sessionId)) throw new CallError('validation_failed', 'invalid call id');
    const ari = this.requireAri();
    const ep = await this.store.col<EndpointDoc>('sip_endpoints').findOne({ _id: endpointId });
    if (!ep) throw new CallError('not_found', 'endpoint not found');
    if (!ep.enabled) throw new CallError('validation_failed', 'the endpoint is disabled');
    const external = !isInternalDestination(destination);
    if (external) {
      const s = await this.settings();
      if (s.outboundBlocked) throw new CallError('outbound_blocked', 'outbound calling is blocked');
      if (this.optOut) {
        const purpose = opts.actorType === 'application' ? 'automated' : 'any';
        const oo = await this.optOut.isOptedOut(destination, purpose).catch((err) => {
          this.o.log('warn', `opt-out check failed, refusing: ${err instanceof Error ? err.message : String(err)}`);
          return { optedOut: true };
        });
        if (oo.optedOut) throw new CallError('outbound_blocked', 'the destination has opted out of calls');
      }
      if (!ep.outbound_trunk_id) throw new CallError('validation_failed', 'this endpoint has no outbound trunk');
      // Phase 13: destination class only (no rate or spend side effects): the caller learns at once, before any phone rings.
      const pre = (await this.fraud?.checkDestination?.(destination)) ?? null;
      if (pre && !pre.ok) throw new CallError('fraud_blocked', pre.message);
    }
    const st = await ari.request<{ state?: string }>('GET', `/endpoints/PJSIP/${seg(ep.username)}`).catch((e) => {
      if (e instanceof AriError && e.status === 404) return { state: 'offline' };
      throw this.safeMap(e);
    });
    if (st.state === 'offline') throw new CallError('endpoint_offline', `${ep.username} is not registered`);
    // The call keeps this id for its whole life: the channel id becomes the session id when it enters Stasis.
    const sessionId = opts.sessionId ?? randomUUID();
    const channelId = `bz-o-${sessionId}`;
    try {
      await ari.request('POST', '/channels', { endpoint: `PJSIP/${ep.username}`, context: `bz-ep-${ep.username}`, extension: destination, priority: 1, channelId, timeout: 30 });
    } catch (err) {
      throw this.safeMap(err);
    }
    await this.audit.append({
      actorType: opts.actorType ?? 'owner',
      actorId,
      action: 'calls.originate',
      targetType: 'endpoint',
      targetId: ep._id,
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { endpoint: ep.username, external, destinationPrefix: external ? destination.slice(0, 5) : destination, channelId },
    });
    return { channelId, sessionId };
  }

  private safeMap(err: unknown): unknown {
    try {
      this.mapAri(err);
    } catch (e) {
      return e;
    }
    return err;
  }

  // ------------------------------------------------------------------------ queries

  async status(): Promise<RuntimeStatusView> {
    const [s, trunks, live] = await Promise.all([
      this.settings(),
      this.store.col<TrunkDoc>('sip_trunks').find({}, { sort: { name: 1 } }).toArray(),
      this.sessionsCol()
        .find({ state: { $nin: [...FINAL_STATES] } })
        .toArray(),
    ]);
    const configured = loadAriConfig(this.runtimeEnvFile).ok;
    // Not recorded yet means the installed dialplan predates the runtime: calls go straight to the trunk.
    const appliedMode = (await this.setting<string>(SETTING_APPLIED_RUNTIME_MODE, 'direct')) === 'controlled' ? 'controlled' : 'direct';
    return {
      configured,
      connected: this.connected,
      connectedSince: this.connectedSince ? this.connectedSince.toISOString() : null,
      lastError: this.connected ? null : (this.lastError ?? (configured ? null : 'ARI is not configured')),
      mode: s.runtimeMode,
      appliedMode,
      killSwitchEnforced: appliedMode === 'controlled',
      outboundBlocked: s.outboundBlocked,
      cpsPerTrunk: s.cpsPerTrunk,
      maxActiveCalls: s.maxActiveCalls,
      activeCalls: live.length,
      trunks: trunks.map((t) => ({ name: t.name, active: live.filter((x) => x.trunk_name === t.name).length, maxChannels: t.max_channels })),
    };
  }

  async active(): Promise<ActiveCallsResponse> {
    const [runtime, docs] = await Promise.all([
      this.status(),
      this.sessionsCol()
        .find({ state: { $nin: [...FINAL_STATES] } }, { sort: { created_at: -1 }, limit: 500 })
        .toArray(),
    ]);
    const recs = await this.store
      .col<{ session_id: string; _id: string; state: 'recording' | 'paused' }>('recordings')
      .find({ session_id: { $in: docs.map((d) => d._id) }, kind: { $ne: 'track' }, state: { $in: ['recording', 'paused'] } })
      .toArray();
    const byS = new Map(recs.map((r) => [r.session_id, { id: r._id, state: r.state }]));
    const sessions = docs.map((d) => sessionView(d, byS.get(d._id) ?? null));
    let uncontrolled: UncontrolledChannelView[] = [];
    const ari = this.ari();
    if (ari) {
      try {
        const known = new Set(docs.flatMap((d) => d.legs.map((l) => l.channel_id)));
        uncontrolled = (await ari.channels())
          .filter((c) => !known.has(c.id) && !this.chan.has(c.id))
          .map((c) => ({
            id: c.id,
            name: c.name,
            state: c.state,
            caller: c.caller?.number ?? '',
            connected: c.connected?.number ?? '',
            context: c.dialplan?.context ?? null,
            exten: c.dialplan?.exten ?? null,
            createdAt: c.creationtime ?? null,
          }));
      } catch {
        /* the list is best effort; the status already tells the owner about connectivity */
      }
    }
    return { runtime, sessions, uncontrolled };
  }

  /** Uncontrolled channels can only be hung up. */
  async hangupChannel(channelId: string, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner'): Promise<void> {
    const ari = this.requireAri();
    if (this.chan.has(channelId)) throw new CallError('conflict', 'this channel belongs to a controlled call');
    try {
      await ari.hangup(channelId);
    } catch (err) {
      throw this.safeMap(err);
    }
    await this.audit.append({ actorType, actorId, action: 'calls.channel_hangup', targetType: 'channel', targetId: channelId, result: 'success', ip: meta.ip, requestId: meta.requestId });
  }

  // ======================================================================== Phase 10: voice hooks (IVR, AI, translation)
  // Everything below is the generic hook surface of ADR-40. IVR, AI and translation logic live outside this file;
  // this block only opens managed calls, executes the controller's requests against ARI and reports events back.

  /** Mode conflicts: a call run by an IVR, an AI agent or the translator takes no owner hold, transfer, merge or participant commands. */
  private assertHuman(doc: CallSessionDoc): void {
    if (doc.mode && doc.mode !== 'human') throw new CallError('mode_conflict', `the call is run by ${doc.mode === 'ivr' ? 'the IVR' : doc.mode === 'ai_agent' ? 'an AI agent' : 'the translator'}; stop it first`);
  }

  private liveAri(): AriClient {
    if (!this.ariClient) throw new CallError('runtime_unavailable', 'the call runtime is not connected to Asterisk');
    return this.ariClient;
  }

  /** Runs `fn` on the call's serialized chain with a handle. Do not call this from inside the chain (use the handle you already have). */
  withManagedCall<T>(sid: string, fn: (call: ManagedCall) => Promise<T>): Promise<T> {
    return this.enqueue(sid, async () => {
      const doc = this.sessions.get(sid);
      if (!doc || isFinal(doc.state)) throw new CallError('call_state_changed', 'this call has already ended');
      try {
        return await fn(this.makeHandle(sid));
      } catch (err) {
        return this.mapAri(err);
      }
    });
  }

  /** Session ids of live calls that a controller or mode runs. */
  managedSessionIds(): string[] {
    return [...this.sessions.values()].filter((d) => d.controller === 'voice' && !isFinal(d.state)).map((d) => d._id);
  }

  /** Adds an event to a call's log, also after the call has finished (post-call transcripts, summaries). */
  appendEvent(sessionId: string, type: string, data: Record<string, string | number | boolean | null> = {}): Promise<void> {
    return this.enqueue(sessionId, async () => {
      const live = this.sessions.get(sessionId);
      const doc = live ?? (await this.sessionsCol().findOne({ _id: sessionId }));
      if (!doc) return;
      await this.logEvent(doc, type, null, data);
      if (!live) this.seqs.delete(sessionId);
    });
  }

  private async managedStartRecording(doc: CallSessionDoc): Promise<void> {
    try {
      const rec = await this.recordings.start(doc._id, 'policy', null);
      if (rec) await this.logEvent(doc, 'recording_started', null, { recordingId: rec._id, name: rec.name });
    } catch (err) {
      await this.logEvent(doc, 'recording_refused', null, { reason: err instanceof CallError ? err.code : 'error' });
      await this.audit.append({ actorType: 'system', action: 'recording.refused', targetType: 'call', targetId: doc._id, result: 'denied', details: { reason: err instanceof CallError ? err.code : 'error' } });
    }
  }

  /** Inbound call a controller runs from the first second: answer, bridge, record per policy, then hand it to the controller. */
  private async beginManaged(doc: CallSessionDoc, ari: AriClient, decision: RouteDecision, parties: { callerUsername: string | null; calleeUsername: string | null }): Promise<void> {
    doc.state = 'routing';
    doc.controller = 'voice';
    doc.mode = decision.kind === 'ivr' ? 'ivr' : 'human';
    await this.stamp(doc, parties);
    const overCapacity = await this.capacityAdmit(doc); // D7
    if (overCapacity) return this.capacityRefusal(doc, ari, overCapacity);
    // D7: a call for an AI agent takes the workstation's AI session slot BEFORE it is answered: over the limit it ends busy
    // instead of being answered and cut off (capacityRefusal also gives the channel back).
    const overAi = decision.kind === 'ai_agent' ? await this.capacityAdmitAi(doc) : null;
    if (overAi) return this.capacityRefusal(doc, ari, overAi);
    try {
      await this.sessionsCol().insertOne(doc);
    } catch (err) {
      await this.capacityDrop(doc._id, false); // D7
      if (isDuplicateKey(err)) return;
      throw err;
    }
    this.sessions.set(doc._id, doc);
    this.chan.set(doc.a_channel_id, doc._id);
    await this.logEvent(doc, 'created', doc.a_channel_id, { direction: doc.direction, from: doc.from, to: doc.to, trunk: doc.trunk_name });
    try {
      await this.managedConnect(doc, ari, decision.kind);
      await this.voice!.start(this.makeHandle(doc._id), decision);
    } catch (err) {
      await this.logEvent(doc, 'setup_failed', null, { error: err instanceof Error ? err.message : 'error' });
      await this.finalize(doc._id, 'failed', 34, 'setup failed', ari);
    }
  }

  /** Answers the party (inbound) or just bridges it (originated and already up). Idempotent on answered_at. */
  private async managedConnect(doc: CallSessionDoc, ari: AriClient, by: string): Promise<void> {
    if (doc.answered_at) return;
    const bridgeId = `bz-${doc._id}`;
    const party = this.findLeg(doc, doc.a_channel_id);
    if (doc.direction === 'inbound') await ari.request('POST', `/channels/${seg(doc.a_channel_id)}/answer`);
    if (!doc.bridge_id) await ari.request('POST', '/bridges', { type: 'mixing,dtmf_events', bridgeId }); // WP2: a DID fallback to a flow reuses the bridge of the ringing call
    doc.bridge_id = bridgeId;
    await ari.request('POST', `/bridges/${seg(bridgeId)}/addChannel`, { channel: doc.a_channel_id });
    const t = this.now();
    doc.answered_at = t;
    if (party) {
      party.joined_at = t;
      party.state = 'up';
    }
    this.tryEvent(doc, 'answered');
    this.tryEvent(doc, 'bridged');
    await this.persist(doc);
    await this.logEvent(doc, 'answered', doc.a_channel_id, { by });
    await this.managedStartRecording(doc);
  }

  /** An originated call (IVR or AI test and outbound calls) was answered by the called party: bridge it and start the controller. */
  private async onManagedAnswer(sid: string, ch: AriChannel): Promise<void> {
    const doc = this.sessions.get(sid);
    const ari = this.ariClient;
    const spec = this.managedSpecs.get(sid);
    if (!doc || !ari || !spec || doc.answered_at || ch.id !== doc.a_channel_id) return;
    this.managedSpecs.delete(sid);
    try {
      await this.managedConnect(doc, ari, 'originate');
      if (spec.kind === 'ai_agent') doc.mode = 'human';
      else doc.mode = 'ivr';
      await this.persist(doc);
      await this.voice!.start(this.makeHandle(sid), spec);
    } catch (err) {
      await this.logEvent(doc, 'setup_failed', null, { error: err instanceof Error ? err.message : 'error' });
      await this.finalize(sid, 'failed', 34, 'setup failed', ari);
    }
  }

  /** The same checks as startOutboundCall, run before any channel exists. Returns what the originate needs. */
  private async outboundChecks(ep: EndpointDoc, destination: string, settings: Awaited<ReturnType<CallRuntime['settings']>>, sid: string): Promise<{ trunk: TrunkDoc; callerWanted: string; dialNumber: string; didId: string }> {
    if (settings.outboundBlocked) throw new CallError('outbound_blocked', 'outbound calling is blocked');
    if (!ep.enabled) throw new CallError('validation_failed', 'the endpoint is disabled');
    if (!ep.outbound_trunk_id || !ep.outbound_did) throw new CallError('validation_failed', 'the endpoint may not use a trunk');
    if (!E164_RE.test(destination)) throw new CallError('validation_failed', 'invalid destination');
    const [trunk, did] = await Promise.all([
      this.store.col<TrunkDoc>('sip_trunks').findOne({ _id: ep.outbound_trunk_id, enabled: true }),
      this.store.col<DidDoc>('did_numbers').findOne({ _id: ep.outbound_did, trunk_id: ep.outbound_trunk_id, enabled: true, allocation_status: { $nin: CALLER_ID_BLOCKED } }),
    ]);
    if (!trunk) throw new CallError('validation_failed', 'the trunk is not available');
    if (!ep.allowed_prefixes.some((p) => destination.startsWith(p))) throw new CallError('validation_failed', 'destination prefix is not allowed for this endpoint');
    if (this.ownership && ep.app_id) {
      const ok = await this.ownership.outboundCallAllowed(ep.username, destination).catch(() => false);
      if (!ok) throw new CallError('validation_failed', 'the application, tenant or policy does not allow this call');
    }
    const callerWanted = did ? formatNumber(did._id, trunk.number_format) : null;
    if (!did || !callerWanted) throw new CallError('validation_failed', 'the caller ID is not a DID of this trunk');
    const dialNumber = formatNumber(destination, trunk.number_format);
    if (!dialNumber) throw new CallError('validation_failed', 'the number cannot be written in the trunk number format');
    // Phase 13: the same fraud checks as a SIP phone's outbound call.
    let fraudLimits: FraudLimits | null = null;
    if (this.fraud) {
      const adm = { path: 'managed_dial' as const, sessionId: sid, endpointUsername: ep.username, appId: ep.app_id ?? null, trunkName: trunk.name, destination };
      const fd = await this.fraud.admitOutbound(adm);
      if (!fd.ok) {
        this.fraud.recordRefusal(adm, fd.reason);
        throw new CallError(fd.reason.startsWith('spend_') ? 'spend_cap_reached' : 'fraud_blocked', fd.message);
      }
      fraudLimits = fd.limits;
    }
    // Check and reserve with no await in between (same rule as inbound and API calls).
    if (this.activeTotal() >= settings.maxActiveCalls) throw this.releasedBy(sid, new CallError('conflict', 'maximum active calls reached'));
    if (this.activeOnTrunk(trunk.name) >= trunk.max_channels) throw this.releasedBy(sid, new CallError('conflict', 'trunk channel limit reached'));
    const conc = this.concurrencyRefusal(fraudLimits, ep.username, ep.app_id ?? null);
    if (conc) {
      this.fraud?.recordRefusal({ path: 'managed_dial', sessionId: sid, endpointUsername: ep.username, appId: ep.app_id ?? null, trunkName: trunk.name, destination }, conc.reason);
      throw this.releasedBy(sid, new CallError('fraud_blocked', conc.message));
    }
    const t = this.now().getTime();
    const list = (this.cps.get(trunk.name) ?? []).filter((x) => t - x < 1000);
    if (list.length >= (trunk.max_cps ?? settings.cpsPerTrunk)) {
      this.cps.set(trunk.name, list);
      this.fraud?.release?.(sid);
      throw new CallError('conflict', 'calls per second limit reached');
    }
    list.push(t);
    this.cps.set(trunk.name, list);
    this.reserved.set(sid, trunk.name);
    this.reservedMeta.set(sid, { endpoint: ep.username, appId: ep.app_id ?? null });
    return { trunk, callerWanted, dialNumber, didId: did._id };
  }

  /**
   * Places a call that a controller (IVR or AI agent) runs from the moment it is answered. The party is
   * rung first (an owner endpoint, or an external number through a voice account's trunk).
   */
  async originateManaged(spec: ManagedOriginateSpec): Promise<{ sessionId: string; channelId: string }> {
    if (spec.sessionId !== undefined && !UUID_RE.test(spec.sessionId)) throw new CallError('validation_failed', 'invalid call id');
    const ari = this.requireAri();
    if (!this.voice) throw new CallError('runtime_unavailable', 'the voice controller is not available');
    const sid = spec.sessionId ?? randomUUID();
    const channelId = `bz-a-${sid}`;
    const settings = await this.settings();
    let vars: Record<string, string> | undefined;
    try {
      let ep: EndpointDoc | null;
      let channelEndpoint: string;
      let doc: CallSessionDoc;
      let capacityDid: string | null = null; // D7: an outbound call counts against its caller-ID DID
      const synth: AriChannel = { id: channelId, name: '', state: 'Down', caller: { number: '' } };
      if (spec.target.kind === 'endpoint') {
        ep = await this.store.col<EndpointDoc>('sip_endpoints').findOne({ _id: spec.target.endpointId });
        if (!ep) throw new CallError('not_found', 'endpoint not found');
        if (!ep.enabled) throw new CallError('validation_failed', 'the endpoint is disabled');
        if (ep.app_id) throw new CallError('validation_failed', 'only an owner endpoint can be rung for a test call');
        const st = await ari.request<{ state?: string }>('GET', `/endpoints/PJSIP/${seg(ep.username)}`).catch((e) => {
          if (e instanceof AriError && e.status === 404) return { state: 'offline' };
          throw this.safeMap(e);
        });
        if (st.state === 'offline') throw new CallError('endpoint_offline', `${ep.username} is not registered`);
        if (this.activeTotal() >= settings.maxActiveCalls) throw new CallError('conflict', 'maximum active calls reached');
        this.reserved.set(sid, null);
        channelEndpoint = `PJSIP/${ep.username}`;
        doc = this.baseDoc(sid, synth, 'internal', { to: ep.extension, endpoint_usernames: [ep.username] });
        doc.legs = [this.mkLeg(channelId, 'callee', 'endpoint', { endpoint: ep.username, number: ep.extension }, 'dialing')];
      } else {
        ep = await this.store.col<EndpointDoc>('sip_endpoints').findOne({ _id: spec.target.viaEndpointId });
        if (!ep) throw new CallError('not_found', 'endpoint not found');
        const o = await this.outboundChecks(ep, spec.target.destination, settings, sid);
        capacityDid = o.didId;
        channelEndpoint = `PJSIP/${o.dialNumber}@trunk-${o.trunk.name}`;
        doc = this.baseDoc(sid, synth, 'outbound', { to: spec.target.destination.slice(0, 32), trunk_name: o.trunk.name, endpoint_usernames: [ep.username], caller_id_presented: o.callerWanted });
        doc.legs = [this.mkLeg(channelId, 'callee', 'trunk', { trunk: o.trunk.name, number: spec.target.destination }, 'dialing')];
        vars = { 'CALLERID(num)': o.callerWanted, 'CALLERID(name)': '' };
      }
      doc.from = '';
      doc.state = 'routing';
      doc.controller = 'voice';
      doc.mode = spec.controller.kind === 'ivr' ? 'ivr' : 'human';
      if (spec.metadata) doc.app_metadata = spec.metadata;
      await this.stamp(doc, { callerUsername: spec.target.kind === 'external' ? ep.username : null, calleeUsername: spec.target.kind === 'endpoint' ? ep.username : null });
      const overCapacity = await this.capacityAdmit(doc, capacityDid); // D7
      if (overCapacity) throw this.releasedBy(sid, new CallError('conflict', overCapacity));
      try {
        await this.sessionsCol().insertOne(doc);
      } catch (err) {
        await this.capacityDrop(sid, false); // D7: freed only when no call carries this id
        if (isDuplicateKey(err)) throw new CallError('conflict', 'a call with this id already exists');
        throw err;
      }
      this.sessions.set(sid, doc);
      this.chan.set(channelId, sid);
      this.managedSpecs.set(sid, spec.controller);
      this.reserved.delete(sid);
      await this.logEvent(doc, 'created', channelId, { direction: doc.direction, from: doc.from, to: doc.to, trunk: doc.trunk_name });
      try {
        await ari.request('POST', '/channels', { endpoint: channelEndpoint, app: ARI_APP, appArgs: `auto,${sid}`, channelId, timeout: 60 }, vars ? { variables: vars } : undefined);
        // Events of the not yet answered channel (ringing, busy) are subscribed explicitly.
        await ari.request('POST', `/applications/${seg(ARI_APP)}/subscription`, { eventSource: `channel:${channelId}` }).catch(() => undefined);
      } catch (err) {
        await this.logEvent(doc, 'setup_failed', null, { error: err instanceof Error ? err.message : 'error' });
        await this.finalize(sid, 'failed', 34, 'setup failed', ari);
        throw this.safeMap(err);
      }
      // Safety net: a call that was never answered and never reported a failure is closed.
      const guard = setTimeout(() => {
        void this.enqueue(sid, async () => {
          const d = this.sessions.get(sid);
          if (d && !d.answered_at) await this.finalize(sid, 'no_answer', 19, 'no answer', this.ariClient);
        }).catch(() => undefined);
      }, 75_000);
      guard.unref();
      await this.audit.append({
        actorType: spec.actor.type === 'application' ? 'application' : spec.actor.type === 'system' ? 'system' : 'owner',
        actorId: spec.actor.id,
        action: 'calls.originate_managed',
        targetType: 'call',
        targetId: sid,
        result: 'success',
        ip: spec.meta?.ip,
        requestId: spec.meta?.requestId,
        details: { controller: spec.controller.kind, target: spec.target.kind, destinationPrefix: spec.target.kind === 'external' ? spec.target.destination.slice(0, 5) : null },
      });
      return { sessionId: sid, channelId };
    } finally {
      this.reserved.delete(sid);
      this.reservedMeta.delete(sid);
    }
  }

  // ---- events from Asterisk that belong to a controller

  private voiceHandle(sid: string): ManagedCall | null {
    const d = this.sessions.get(sid);
    return d && d.controller === 'voice' && this.voice ? this.makeHandle(sid) : null;
  }

  private async voiceEvent(sid: string, ev: VoiceEvent): Promise<void> {
    const h = this.voiceHandle(sid);
    if (!h) return;
    try {
      await this.voice!.onEvent(h, ev);
    } catch (err) {
      this.o.log('error', `voice controller of ${sid} failed on ${ev.type}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async onAuxStart(sid: string, ch: AriChannel): Promise<void> {
    const doc = this.sessions.get(sid);
    if (!doc || !doc.aux_channels?.includes(ch.id)) {
      // An External Media channel nobody here asked for: never leave it dangling.
      await this.ariClient?.hangup(ch.id).catch(() => undefined);
      return;
    }
    if (this.supervision?.owns(sid, ch.id)) return this.supervision.onAuxStarted(this.supervisionHandle(sid), ch.id); // Phase 15
    await this.voiceEvent(sid, { type: 'aux_started', channelId: ch.id });
  }

  private async onAuxGone(sid: string, channelId: string): Promise<void> {
    const doc = this.sessions.get(sid);
    if (!doc) return;
    this.chan.delete(channelId);
    this.placement.get(sid)?.delete(channelId);
    if (doc.aux_channels?.includes(channelId)) {
      doc.aux_channels = doc.aux_channels.filter((c) => c !== channelId);
      await this.persist(doc);
      if (this.supervision?.owns(sid, channelId)) {
        // Phase 15: a supervision channel ended; the controller of the call never hears about it.
        await this.supervision.onAuxGone(this.supervisionHandle(sid), sid, channelId);
        return;
      }
      await this.voiceEvent(sid, { type: 'aux_gone', channelId });
    }
  }

  private async onPlayback(ev: AriEvent, sid: string): Promise<void> {
    const pb = ev.playback as { id?: string; state?: string; target_uri?: string } | undefined;
    if (!pb?.id) return;
    const channelId = this.playbackChan.get(pb.id) ?? (pb.target_uri?.startsWith('channel:') ? pb.target_uri.slice(8) : '');
    if (ev.type === 'PlaybackStarted') return this.voiceEvent(sid, { type: 'playback_started', playbackId: pb.id, channelId });
    this.playbackChan.delete(pb.id);
    await this.voiceEvent(sid, { type: pb.state === 'failed' ? 'playback_failed' : 'playback_finished', playbackId: pb.id, channelId });
  }

  /** ChannelStateChange of a channel a controller owns (the originated party or a managed dial). True when handled here. */
  private async onManagedLegState(doc: CallSessionDoc, leg: CallLegDoc, ch: AriChannel): Promise<boolean> {
    const sid = doc._id;
    const managed = this.managedLegs.get(sid)?.get(leg.channel_id);
    const isParty = leg.channel_id === doc.a_channel_id && !doc.answered_at;
    if (!managed && !isParty) return false;
    const ari = this.ariClient;
    if (ch.state === 'Ringing' || ch.state === 'Ring') {
      if (leg.state === 'dialing') {
        leg.state = 'ringing';
        if (isParty && this.tryEvent(doc, 'ringing')) doc.ringing_at = this.now();
        await this.persist(doc);
        await this.logEvent(doc, 'ringing', ch.id, {});
      }
      return true;
    }
    if (ch.state !== 'Up' || leg.state === 'up' || leg.state === 'held') return true;
    // The originated party is bridged when it enters Stasis (StasisStart `auto`): a channel must be in Stasis to be bridged.
    if (isParty || !managed || !ari) return true;
    leg.state = 'up';
    managed.answered = true;
    try {
      if (managed.autoJoin) {
        await ari.request('POST', `/bridges/${seg(doc.bridge_id!)}/addChannel`, { channel: leg.channel_id });
        leg.joined_at = this.now();
        this.placement.get(sid)?.set(leg.channel_id, doc.bridge_id!);
        await this.recordings.announceToJoiner(sid, leg.channel_id).catch(() => undefined);
      }
      await this.persist(doc);
      await this.logEvent(doc, 'answered', leg.channel_id, {});
    } catch (err) {
      await this.logEvent(doc, 'bridge_failed', leg.channel_id, { error: err instanceof Error ? err.message : 'error' });
      await ari.hangup(leg.channel_id).catch(() => undefined);
      return true;
    }
    await this.voiceEvent(sid, { type: 'leg_answered', legId: leg.channel_id });
    return true;
  }

  /** A leg ended in a call a controller runs. True when handled (no Phase 7 finalize). */
  private async onManagedLegGone(doc: CallSessionDoc, leg: CallLegDoc, cause: number | null): Promise<boolean> {
    const sid = doc._id;
    if (leg.channel_id === doc.a_channel_id) return false; // the party ended: the call ends (Phase 7 rules)
    const managed = this.managedLegs.get(sid)?.get(leg.channel_id);
    if (managed) {
      this.managedLegs.get(sid)?.delete(leg.channel_id);
      if (managed.trunk) this.managedTrunkLegs.get(managed.trunk)?.delete(leg.channel_id);
      if (!managed.answered) {
        const r = reasonFromCause(cause);
        const reason = r === 'busy' ? 'busy' : r === 'no_answer' ? 'no_answer' : r === 'rejected' ? 'rejected' : r === 'congestion' ? 'congestion' : 'failed';
        await this.persist(doc);
        await this.voiceEvent(sid, { type: 'leg_failed', legId: leg.channel_id, cause, reason });
        return true;
      }
    }
    if (!doc.mode || doc.mode === 'human') return false;
    await this.persist(doc);
    await this.voiceEvent(sid, { type: 'leg_gone', legId: leg.channel_id, cause });
    return true;
  }

  /** Called by finalize: aux channels and bridges, timers and managed-leg bookkeeping of a finished call. */
  private async voiceCleanup(doc: CallSessionDoc, live: AriClient | null): Promise<void> {
    for (const c of doc.aux_channels ?? []) {
      await this.dropChannel(live, c);
      this.chan.delete(c);
    }
    for (const b of doc.aux_bridges ?? []) await this.dropBridge(live, b);
    doc.aux_channels = [];
    doc.aux_bridges = [];
    const timers = this.timers.get(doc._id);
    if (timers) for (const t of timers.values()) clearTimeout(t);
    this.timers.delete(doc._id);
    for (const [legId] of this.managedLegs.get(doc._id) ?? []) for (const set of this.managedTrunkLegs.values()) set.delete(legId);
    this.managedLegs.delete(doc._id);
    this.managedRing.delete(doc._id);
    this.managedSpecs.delete(doc._id);
    this.placement.delete(doc._id);
    this.auxSeq.delete(doc._id);
    this.playbackSeq.delete(doc._id);
    this.ringbackPlayback.delete(doc._id);
  }

  /** After a restart: aux channels are dead (the media engine is gone), legs return to the main bridge, aux bridges are destroyed. */
  private async voiceRestore(doc: CallSessionDoc, ari: AriClient, alive: CallLegDoc[], liveCh: Set<string>, liveBr: Set<string>): Promise<void> {
    for (const c of doc.aux_channels ?? []) if (liveCh.has(c)) await ari.hangup(c).catch(() => undefined);
    for (const l of alive) {
      if (doc.bridge_id && liveBr.has(doc.bridge_id)) await ari.request('POST', `/bridges/${seg(doc.bridge_id)}/addChannel`, { channel: l.channel_id }).catch(() => undefined);
    }
    for (const b of doc.aux_bridges ?? []) if (liveBr.has(b)) await ari.request('DELETE', `/bridges/${seg(b)}`).catch(() => undefined);
    doc.aux_channels = [];
    doc.aux_bridges = [];
    // Legs the controller dialled (`bz-<sid>-b<n>`) keep counting against their trunk and stay visible to the spend
    // watcher; they were all put back in the main bridge above.
    const dialled = new RegExp(`^bz-${doc._id}-b\\d+$`);
    for (const l of alive) {
      if (l.role !== 'callee' || !dialled.test(l.channel_id)) continue;
      const trunk = l.kind === 'trunk' ? l.trunk : null;
      let ml = this.managedLegs.get(doc._id);
      if (!ml) this.managedLegs.set(doc._id, (ml = new Map()));
      ml.set(l.channel_id, { answered: l.state === 'up' || l.state === 'held', autoJoin: true, trunk });
      if (trunk) (this.managedTrunkLegs.get(trunk) ?? this.managedTrunkLegs.set(trunk, new Set()).get(trunk)!).add(l.channel_id);
    }
  }

  // ---- Phase 15: supervision (listen, whisper, barge)

  attachSupervision(h: SupervisionHook): void {
    this.supervision = h;
  }

  /** Runs `fn` on the call's chain with a supervision handle. The call must be live and answered. */
  withSupervision<T>(sid: string, fn: (h: SupervisionHandle) => Promise<T>): Promise<T> {
    return this.enqueue(sid, async () => {
      const doc = this.sessions.get(sid);
      if (!doc || isFinal(doc.state)) throw new CallError('call_state_changed', 'this call has already ended');
      if (!doc.answered_at) throw new CallError('call_state_changed', 'this call has not been answered yet');
      try {
        return await fn(this.supervisionHandle(sid));
      } catch (err) {
        return this.mapAri(err);
      }
    });
  }

  private supervisionHandle(sid: string): SupervisionHandle {
    const base = this.makeHandle(sid);
    const D = (): CallSessionDoc => {
      const d = this.sessions.get(sid);
      if (!d || isFinal(d.state)) throw new CallError('call_state_changed', 'this call has already ended');
      return d;
    };
    const ariCall = async <T>(fn: (a: AriClient) => Promise<T>): Promise<T> => {
      try {
        return await fn(this.liveAri());
      } catch (err) {
        return this.mapAri(err);
      }
    };
    /** Reserves the next aux channel id and registers it BEFORE Asterisk creates it, so its StasisStart is accepted. */
    const reserveAux = async (d: CallSessionDoc): Promise<string> => {
      if ((d.aux_channels ?? []).length >= 4) throw new CallError('conflict', 'too many media channels on this call');
      const n = (this.auxSeq.get(sid) ?? 0) + 1;
      if (n > 99) throw new CallError('conflict', 'too many media channels on this call');
      this.auxSeq.set(sid, n);
      const channelId = `bz-${sid}-x${n}`;
      d.aux_channels = [...(d.aux_channels ?? []), channelId];
      this.chan.set(channelId, sid);
      await this.persist(d);
      return channelId;
    };
    const release = async (d: CallSessionDoc, channelId: string): Promise<void> => {
      d.aux_channels = (d.aux_channels ?? []).filter((c) => c !== channelId);
      this.chan.delete(channelId);
      await this.persist(d);
    };
    return {
      info: (): SupervisionCallInfo => {
        const d = D();
        return {
          sessionId: sid,
          state: d.state,
          mode: d.mode ?? 'human',
          direction: d.direction,
          bridgeId: d.bridge_id ?? null,
          partyChannelId: d.a_channel_id,
          appId: d.app_id ?? null,
          tenantId: d.tenant_id ?? null,
          answeredAt: d.answered_at,
          legs: d.legs.map((l) => ({ id: l.channel_id, role: l.role, state: l.state, endpoint: l.endpoint, trunk: l.trunk })),
        };
      },
      snoop: async (legChannelId, whisper) => {
        const d = D();
        if (this.chan.get(legChannelId) !== sid && d.a_channel_id !== legChannelId) throw new CallError('not_found', 'channel not found');
        const channelId = await reserveAux(d);
        try {
          await ariCall((a) => a.request('POST', `/channels/${seg(legChannelId)}/snoop`, { spy: 'both', whisper, app: ARI_APP, appArgs: `sup,${sid}`, snoopId: channelId }));
        } catch (err) {
          await release(d, channelId);
          throw err;
        }
        return channelId;
      },
      dialSupervisor: async (endpointUsername, timeoutSec, callerIdName) => {
        const d = D();
        if (!/^[A-Za-z0-9_.-]{1,64}$/.test(endpointUsername)) throw new CallError('validation_failed', 'invalid endpoint');
        const channelId = await reserveAux(d);
        const name = callerIdName.replace(/[^A-Za-z0-9 _.-]/g, '').slice(0, 30) || 'Supervisor';
        try {
          await ariCall((a) =>
            a.request('POST', '/channels', {
              endpoint: `PJSIP/${endpointUsername}`,
              app: ARI_APP,
              appArgs: `sup,${sid}`,
              channelId,
              timeout: Math.max(5, Math.min(60, Math.trunc(timeoutSec))),
              callerId: `"${name}" <supervisor>`,
            }),
          );
        } catch (err) {
          await release(d, channelId);
          throw err;
        }
        return channelId;
      },
      auxBridge: (tag) => base.auxBridge(tag),
      moveChannel: (channelId, toBridge) => base.moveChannel(channelId, toBridge),
      removeAux: (channelId) => base.removeAux(channelId),
      destroyAuxBridge: (bridgeId) => base.destroyAuxBridge(bridgeId),
      play: (channelId, media) => base.play(channelId, media),
      logEvent: async (type, data) => {
        await this.logEvent(D(), type, null, data ?? {});
      },
    };
  }

  // ---- the handle a controller works through

  private makeHandle(sid: string): ManagedCall {
    const D = (): CallSessionDoc => {
      const d = this.sessions.get(sid);
      if (!d || isFinal(d.state)) throw new CallError('call_state_changed', 'this call has already ended');
      return d;
    };
    const owns = (d: CallSessionDoc, channelId: string): boolean => this.chan.get(channelId) === sid || d.a_channel_id === channelId;
    const ariCall = async <T>(fn: (a: AriClient) => Promise<T>): Promise<T> => {
      try {
        return await fn(this.liveAri());
      } catch (err) {
        return this.mapAri(err);
      }
    };
    const placeOf = (d: CallSessionDoc): Map<string, string> => {
      let m = this.placement.get(sid);
      if (!m) {
        m = new Map();
        this.placement.set(sid, m);
        for (const l of d.legs) if (l.state !== 'gone' && l.joined_at && d.bridge_id) m.set(l.channel_id, d.bridge_id);
      }
      return m;
    };
    const handle: ManagedCall = {
      info: () => {
        const d = D();
        return {
          sessionId: sid,
          direction: d.direction,
          from: d.from,
          to: d.to,
          did: d.did,
          trunk: d.trunk_name,
          appId: d.app_id ?? null,
          tenantId: d.tenant_id ?? null,
          voiceAccountId: d.voice_account_id ?? null,
          partyChannelId: d.a_channel_id,
          bridgeId: d.bridge_id ?? '',
          mode: d.mode ?? 'human',
          modeRef: d.mode_ref ?? null,
          answeredAt: d.answered_at,
          legs: d.legs.map((l) => ({ id: l.channel_id, role: l.role, state: l.state, endpoint: l.endpoint, trunk: l.trunk, number: l.number })),
        };
      },
      play: async (channelId, media) => {
        const d = D();
        if (!MEDIA_RE.test(media)) throw new CallError('validation_failed', 'this media may not be played');
        if (!owns(d, channelId)) throw new CallError('not_found', 'channel not found');
        const n = (this.playbackSeq.get(sid) ?? 0) + 1;
        this.playbackSeq.set(sid, n);
        const id = `bzp-${sid}-${n}`;
        const uri = media.startsWith('silence:') ? `sound:silence/${media.slice(8)}` : media;
        this.playbackChan.set(id, channelId);
        try {
          await ariCall((a) => a.request('POST', `/channels/${seg(channelId)}/play`, { media: uri, playbackId: id }));
        } catch (err) {
          this.playbackChan.delete(id);
          throw err;
        }
        return id;
      },
      stopPlayback: async (playbackId) => {
        D();
        if (!PLAYBACK_RE.test(playbackId) || !playbackId.includes(sid)) throw new CallError('validation_failed', 'invalid playback id');
        await this.liveAri().request('DELETE', `/playbacks/${seg(playbackId)}`).catch((e) => {
          if (!(e instanceof AriError && (e.status === 404 || e.status === 409))) throw this.safeMap(e);
        });
      },
      moh: async (on) => {
        const d = D();
        if (!d.bridge_id) return;
        await ariCall((a) => (on ? a.request('POST', `/bridges/${seg(d.bridge_id!)}/moh`, { mohClass: 'default' }) : a.request('DELETE', `/bridges/${seg(d.bridge_id!)}/moh`)).then(() => undefined));
      },
      ringback: async (on) => {
        const d = D();
        const cur = this.ringbackPlayback.get(sid);
        if (!on) {
          if (cur) {
            this.ringbackPlayback.delete(sid);
            await handle.stopPlayback(cur).catch(() => undefined);
          }
          return;
        }
        if (cur) return;
        const zone = (await this.setting<{ ringbackTonezone?: string }>('ivr.limits', {})).ringbackTonezone;
        if (zone && /^[a-z]{2}$/.test(zone)) await this.liveAri().request('POST', `/channels/${seg(d.a_channel_id)}/variable`, { variable: 'CHANNEL(tonezone)', value: zone }).catch(() => undefined);
        this.ringbackPlayback.set(sid, await handle.play(d.a_channel_id, 'tone:ring'));
      },
      dial: (target, o) => this.managedDial(sid, target, o),
      cancelLeg: async (legId) => handle.hangupLeg(legId, 16),
      hangupLeg: async (legId, cause) => {
        const d = D();
        // AI-07: the id of a ring offer is not a channel: hanging it up withdraws the offer.
        if (this.managedRing.get(sid)?.legId === legId) {
          this.managedRing.delete(sid);
          this.clearRingTimer(sid);
          const ended = await this.ring?.expire(sid).catch(() => undefined);
          // A claim already made is dead too: without this its join token stays valid and a second acceptor could join.
          if (ended === 'noop') await this.ring?.joinExpired(sid).catch(() => undefined);
          if (this.ringOpen.has(sid)) await this.withdrawOffer(d, 'cancelled', false, { handover: true });
          return;
        }
        const leg = this.findLeg(d, legId);
        if (!leg || leg.state === 'gone') return;
        await this.liveAri().hangup(legId, cause).catch((e) => {
          if (!(e instanceof AriError && e.status === 404)) throw this.safeMap(e);
        });
      },
      hangup: async (reason) => {
        const d = D();
        const cause = reason === 'busy' ? 17 : reason === 'rejected' ? 21 : 16;
        this.hints.set(sid, reason === 'busy' ? 'busy' : reason === 'rejected' ? 'rejected' : d.answered_at ? 'normal' : 'canceled');
        let ok = 0;
        for (const l of d.legs.filter((x) => x.state !== 'gone')) {
          try {
            await this.liveAri().hangup(l.channel_id, cause);
            ok++;
          } catch (err) {
            if (!(err instanceof AriError && err.status === 404)) throw this.safeMap(err);
          }
        }
        if (!ok) await this.finalize(sid, 'runtime_lost', null, 'channels were already gone', this.ariClient);
      },
      externalMedia: async (o) => {
        const d = D();
        if (o.host !== '127.0.0.1' || !Number.isInteger(o.port) || o.port < 1024 || o.port > 65535 || o.format !== 'slin16') throw new CallError('validation_failed', 'invalid media target');
        if ((d.aux_channels ?? []).length >= 4) throw new CallError('conflict', 'too many media channels on this call');
        const n = (this.auxSeq.get(sid) ?? 0) + 1;
        if (n > 99) throw new CallError('conflict', 'too many media channels on this call');
        this.auxSeq.set(sid, n);
        const channelId = `bz-${sid}-x${n}`;
        const ch = await ariCall((a) =>
          a.request<AriChannel & { channelvars?: Record<string, string> }>('POST', '/channels/externalMedia', {
            app: ARI_APP,
            channelId,
            external_host: `${o.host}:${o.port}`,
            format: o.format,
            encapsulation: 'rtp',
            transport: 'udp',
            connection_type: 'client',
            direction: 'both',
          }),
        );
        this.chan.set(channelId, sid);
        d.aux_channels = [...(d.aux_channels ?? []), channelId];
        await this.persist(d);
        let addr = ch?.channelvars?.UNICASTRTP_LOCAL_ADDRESS ?? null;
        let portStr = ch?.channelvars?.UNICASTRTP_LOCAL_PORT ?? null;
        const ari = this.liveAri();
        if (!addr) addr = (await ari.request<{ value?: string }>('GET', `/channels/${seg(channelId)}/variable`, { variable: 'UNICASTRTP_LOCAL_ADDRESS' }).catch(() => ({ value: undefined }))).value ?? null;
        if (!portStr) portStr = (await ari.request<{ value?: string }>('GET', `/channels/${seg(channelId)}/variable`, { variable: 'UNICASTRTP_LOCAL_PORT' }).catch(() => ({ value: undefined }))).value ?? null;
        const port = portStr ? Number(portStr) : NaN;
        return { channelId, asteriskAddress: addr, asteriskPort: Number.isInteger(port) ? port : null };
      },
      auxBridge: async (tag) => {
        const d = D();
        if (!/^[a-z0-9]{1,8}$/.test(tag) || tag === 'hold') throw new CallError('validation_failed', 'invalid bridge tag');
        if ((d.aux_bridges ?? []).length >= 4) throw new CallError('conflict', 'too many bridges on this call');
        const id = `bz-${sid}-${tag}`;
        await ariCall((a) => a.request('POST', '/bridges', { type: 'mixing', bridgeId: id }));
        d.aux_bridges = [...(d.aux_bridges ?? []), id];
        await this.persist(d);
        return id;
      },
      moveChannel: async (channelId, toBridge) => {
        const d = D();
        const target = toBridge === 'main' ? d.bridge_id : (d.aux_bridges ?? []).includes(toBridge) ? toBridge : null;
        if (!target) throw new CallError('validation_failed', 'unknown bridge');
        if (!owns(d, channelId)) throw new CallError('not_found', 'channel not found');
        const place = placeOf(d);
        const from = place.get(channelId);
        await ariCall(async (a) => {
          if (from && from !== target) await a.request('POST', `/bridges/${seg(from)}/removeChannel`, { channel: channelId }).catch(() => undefined);
          await a.request('POST', `/bridges/${seg(target)}/addChannel`, { channel: channelId });
        });
        place.set(channelId, target);
      },
      removeAux: async (channelId) => {
        const d = D();
        if (!(d.aux_channels ?? []).includes(channelId)) return;
        await this.liveAri().hangup(channelId).catch((e) => {
          if (!(e instanceof AriError && e.status === 404)) throw this.safeMap(e);
        });
        d.aux_channels = (d.aux_channels ?? []).filter((c) => c !== channelId);
        this.chan.delete(channelId);
        placeOf(d).delete(channelId);
        await this.persist(d);
      },
      destroyAuxBridge: async (bridgeId) => {
        const d = D();
        if (!(d.aux_bridges ?? []).includes(bridgeId)) return;
        await this.liveAri().request('DELETE', `/bridges/${seg(bridgeId)}`).catch((e) => {
          if (!(e instanceof AriError && e.status === 404)) throw this.safeMap(e);
        });
        d.aux_bridges = (d.aux_bridges ?? []).filter((b) => b !== bridgeId);
        for (const [c, b] of placeOf(d)) if (b === bridgeId) placeOf(d).delete(c);
        await this.persist(d);
      },
      setMode: async (mode, ref) => {
        const d = D();
        const from = d.mode ?? 'human';
        d.mode = mode;
        d.mode_ref = ref;
        d.controller = 'voice';
        await this.persist(d);
        await this.logEvent(d, 'mode_changed', null, { from, to: mode });
      },
      logEvent: async (type, data) => {
        await this.logEvent(D(), type, null, data ?? {});
      },
      setTimer: (token, ms) => {
        D();
        let m = this.timers.get(sid);
        if (!m) this.timers.set(sid, (m = new Map()));
        const prev = m.get(token);
        if (prev) clearTimeout(prev);
        const t = setTimeout(() => {
          const cur = this.timers.get(sid);
          if (cur?.get(token) !== t) return;
          cur.delete(token);
          void this.enqueue(sid, async () => {
            if (this.sessions.has(sid)) await this.voiceEvent(sid, { type: 'timer', token });
          }).catch(() => undefined);
        }, Math.max(0, Math.min(ms, 3_600_000)));
        t.unref();
        m.set(token, t);
      },
      clearTimer: (token) => {
        const m = this.timers.get(sid);
        const t = m?.get(token);
        if (t) clearTimeout(t);
        m?.delete(token);
      },
      voicemailStart: async (o) => {
        const d = D();
        const rec = await this.recordings.startVoicemail(sid, o.maxSec, { flowId: o.flowId, node: o.node });
        await this.logEvent(d, 'voicemail_started', null, { recordingId: rec._id, flowId: o.flowId, node: o.node });
        return { recordingId: rec._id };
      },
      voicemailStop: async () => {
        D();
        await this.recordings.stopVoicemail(sid);
      },
      pauseRecording: async () => {
        D();
        const rec = await this.recordings.activeFor(sid);
        if (!rec || rec.state === 'paused') return false;
        await this.recordings.pause(sid, 'system:translation');
        return true;
      },
      resumeRecording: async () => {
        D();
        const rec = await this.recordings.activeFor(sid);
        if (rec?.state === 'paused') await this.recordings.resume(sid, 'system:translation');
      },
    };
    return handle;
  }

  /**
   * AI-07: opens a ring offer for a voice account that takes calls by claim (push). The caller stays in the original
   * session; the first device that claims joins it through the bzjoin path (attachJoinLeg adds only the device to the
   * bridge). The controller gets `leg_answered` for the returned id on the join, `leg_failed` when the offer ends
   * unanswered. Returns null when the account is not ring-capable (the caller then dials its SIP contacts as before).
   */
  private async managedRingOffer(doc: CallSessionDoc, username: string, timeoutSec: number): Promise<string | null> {
    const ring = this.ring;
    if (!ring) return null;
    if (this.managedRing.has(doc._id) || this.ringOpen.has(doc._id)) throw new CallError('conflict', 'a ring offer is already open on this call');
    const policy = await ring.planIncoming(doc, username);
    if (!policy) return null;
    const bounded = { ...policy, ringTimeoutSec: Math.max(1, Math.min(policy.ringTimeoutSec, timeoutSec)), fallback: 'none' as const };
    const legId = `bz-${doc._id}-r${doc.legs.length}`;
    // A 'connected' ring row (an earlier agent who joined by claim) is replaced only once that agent has left the call.
    const agentOnCall = doc.legs.some((l) => l.role === 'callee' && l.kind === 'endpoint' && l.joined_at !== null && l.state !== 'gone' && !/^bz-[0-9a-f-]{36}-[br]\d+$/.test(l.channel_id));
    const open = await ring.open(doc, bounded, username, { replaceConnected: !agentOnCall });
    // An old row that could not be replaced comes back with a deadline in the past: that is no fresh offer.
    if (open.expiresAt.getTime() <= this.now().getTime()) throw new CallError('conflict', 'a ring offer is already open on this call');
    this.ringOpen.add(doc._id);
    this.managedRing.set(doc._id, { legId });
    this.armRingTimer(doc._id, 'ring', open.expiresAt);
    await this.logEvent(doc, 'ring_offered', null, { ring: true, handover: true, legId, ringExpiresAt: open.expiresAt.toISOString(), targetVoiceAccountId: open.targetVoiceAccountId });
    await this.persist(doc);
    return legId;
  }

  /** An offer of a managed call ended unanswered (timeout, join window missed, declined): the controller treats it as a failed leg. */
  private async managedRingFailed(doc: CallSessionDoc, why: string, reason: 'no_answer' | 'rejected' | 'busy'): Promise<void> {
    const m = this.managedRing.get(doc._id);
    if (!m) return;
    this.managedRing.delete(doc._id);
    this.clearRingTimer(doc._id);
    await this.withdrawOffer(doc, why, false, { handover: true });
    await this.persist(doc);
    await this.voiceEvent(doc._id, { type: 'leg_failed', legId: m.legId, cause: null, reason });
  }

  /** ManagedCall.dial: one more leg on the call, validated against the session's owner (an application never dials outside its own accounts). */
  private async managedDial(sid: string, target: DialTarget, o: { timeoutSec: number; autoJoin: boolean }): Promise<string> {
    const doc = this.sessions.get(sid);
    if (!doc || isFinal(doc.state)) throw new CallError('call_state_changed', 'this call has already ended');
    const ari = this.liveAri();
    if (doc.legs.length >= MAX_LEGS_PER_SESSION) throw new CallError('conflict', 'this call has used the maximum number of legs');
    if (doc.legs.filter((l) => l.state !== 'gone').length >= MAX_LEGS_PER_BRIDGE) throw new CallError('conflict', `a call holds at most ${MAX_LEGS_PER_BRIDGE} legs`);
    const sessionApp = doc.app_id ?? null;
    const timeout = Math.max(5, Math.min(120, Math.round(o.timeoutSec)));
    let channelEndpoint: string;
    let kind: CallLegDoc['kind'];
    let leg: { endpoint: string | null; trunk: string | null; number: string | null };
    let variables: Record<string, string> | undefined;
    let trunkName: string | null = null;
    let viaRing = false;
    const col = this.store.col<EndpointDoc>('sip_endpoints');
    if (target.kind === 'endpoint' || target.kind === 'voice_account') {
      let ep: EndpointDoc | null;
      if (target.kind === 'endpoint') ep = await col.findOne({ _id: target.endpointId, enabled: true });
      else {
        const va = await this.store.col<{ _id: string; app_id: string; endpoint_id: string; state: string; incoming_mode?: string }>('voice_accounts').findOne({ _id: target.voiceAccountId, state: 'active' });
        if (!va || va.app_id !== sessionApp) throw new CallError('not_found', 'voice account not found');
        ep = await col.findOne({ _id: va.endpoint_id, enabled: true });
        viaRing = va.incoming_mode === 'claim';
      }
      if (!ep) throw new CallError('not_found', 'endpoint not found or disabled');
      if ((ep.app_id ?? null) !== sessionApp) throw new CallError('validation_failed', 'this endpoint belongs to another owner');
      // AI-07: a voice account that is reached by push is offered the call (same claim and join path as a ringing call), not dialled.
      if (viaRing) {
        const offered = await this.managedRingOffer(doc, ep.username, timeout);
        if (offered) return offered;
      }
      const st = await ari.request<{ state?: string }>('GET', `/endpoints/PJSIP/${seg(ep.username)}`).catch((e) => {
        if (e instanceof AriError && e.status === 404) return { state: 'offline' };
        throw this.safeMap(e);
      });
      if (st.state === 'offline') throw new CallError('endpoint_offline', `${ep.username} is not registered`);
      channelEndpoint = `PJSIP/${ep.username}`;
      kind = 'endpoint';
      leg = { endpoint: ep.username, trunk: null, number: ep.extension };
      if (!doc.endpoint_usernames.includes(ep.username)) doc.endpoint_usernames.push(ep.username);
    } else {
      if (sessionApp !== null) throw new CallError('validation_failed', 'an application call cannot dial an external number');
      const settings = await this.settings();
      if (settings.outboundBlocked) throw new CallError('outbound_blocked', 'outbound calling is blocked');
      const prefixes = (await this.setting<{ externalPrefixes?: string[] }>('ivr.limits', {})).externalPrefixes ?? ['+91'];
      if (!E164_RE.test(target.number) || !prefixes.some((p) => target.number.startsWith(p))) throw new CallError('validation_failed', 'the number is not allowed for external transfers');
      const [trunk, did] = await Promise.all([
        this.store.col<TrunkDoc>('sip_trunks').findOne({ _id: target.trunkId, enabled: true }),
        this.store.col<DidDoc>('did_numbers').findOne({ _id: target.callerDid, trunk_id: target.trunkId, enabled: true, allocation_status: { $nin: CALLER_ID_BLOCKED } }),
      ]);
      if (!trunk || !did) throw new CallError('validation_failed', 'the trunk or the caller ID is not available');
      const dialNumber = formatNumber(target.number, trunk.number_format);
      const callerWanted = formatNumber(did._id, trunk.number_format);
      if (!dialNumber || !callerWanted) throw new CallError('validation_failed', 'the number cannot be written in the trunk number format');
      // Phase 13: an IVR or AI transfer to an external number passes the same fraud checks as any other trunk call.
      if (this.fraud) {
        const adm = { path: 'managed_dial' as const, sessionId: sid, endpointUsername: null, appId: null, trunkName: trunk.name, destination: target.number };
        const fd = await this.fraud.admitOutbound(adm);
        if (!fd.ok) {
          this.fraud.recordRefusal(adm, fd.reason);
          throw new CallError(fd.reason.startsWith('spend_') ? 'spend_cap_reached' : 'fraud_blocked', fd.message);
        }
      }
      // Check and reserve with no await in between.
      // The session is a live call: its spend estimate (and the watcher's running one) is keyed by the session, so a refused
      // extra leg gives nothing back here; its own estimate simply expires (counting a little too much is the safe side).
      if (this.activeTotal() >= settings.maxActiveCalls) throw new CallError('conflict', 'maximum active calls reached');
      if (this.activeOnTrunk(trunk.name) >= trunk.max_channels) throw new CallError('conflict', 'trunk channel limit reached');
      const t = this.now().getTime();
      const list = (this.cps.get(trunk.name) ?? []).filter((x) => t - x < 1000);
      if (list.length >= (trunk.max_cps ?? settings.cpsPerTrunk)) {
        this.cps.set(trunk.name, list);
        throw new CallError('conflict', 'calls per second limit reached');
      }
      list.push(t);
      this.cps.set(trunk.name, list);
      trunkName = trunk.name;
      channelEndpoint = `PJSIP/${dialNumber}@trunk-${trunk.name}`;
      kind = 'trunk';
      leg = { endpoint: null, trunk: trunk.name, number: target.number };
      variables = { 'CALLERID(num)': callerWanted, 'CALLERID(name)': '' };
    }
    const legId = `bz-${sid}-b${doc.legs.length}`;
    const legDoc = this.mkLeg(legId, 'callee', kind, leg, 'dialing');
    doc.legs.push(legDoc);
    this.chan.set(legId, sid);
    let ml = this.managedLegs.get(sid);
    if (!ml) this.managedLegs.set(sid, (ml = new Map()));
    ml.set(legId, { answered: false, autoJoin: o.autoJoin, trunk: trunkName });
    if (trunkName) (this.managedTrunkLegs.get(trunkName) ?? this.managedTrunkLegs.set(trunkName, new Set()).get(trunkName)!).add(legId);
    try {
      await ari.request('POST', '/channels/create', { endpoint: channelEndpoint, app: ARI_APP, appArgs: `leg,${sid}`, channelId: legId, originator: doc.a_channel_id }, variables ? { variables } : undefined);
      await ari.request('POST', `/channels/${seg(legId)}/dial`, { caller: doc.a_channel_id, timeout });
    } catch (err) {
      legDoc.state = 'gone';
      legDoc.left_at = this.now();
      this.chan.delete(legId);
      ml.delete(legId);
      if (trunkName) this.managedTrunkLegs.get(trunkName)?.delete(legId);
      await ari.hangup(legId).catch(() => undefined);
      throw this.safeMap(err);
    }
    await this.persist(doc);
    await this.logEvent(doc, 'managed_dial', legId, { kind: target.kind });
    return legId;
  }
}
