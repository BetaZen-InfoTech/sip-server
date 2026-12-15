import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import type { AiOutboundHook } from '../ai/contracts';
import { CALL_ERROR_STATUS, CallError, FINAL_STATES, INTERNAL_EXT_RE, isFinal, type CallSessionDoc } from '../telephony/call-model';
import type { RequestMeta, ApplicationDoc } from './application.service';
import { toPublicCallView, type EventBus, type OptOutChecker, type OwnedSessionFields, type PublicCallView } from './contracts';
import { afterCursor, decodeCursor, encodeCursor } from './paging';
import type { PolicyService } from './policy.service';
import { TokenBucketLimiter } from './rate-limit';
import { TenancyError, type TenancyService } from './tenancy.service';
import type { UsageService } from './usage.service';

/** The part of CallRuntime that originate/hangup need (kept narrow so tests can supply a fake). */
export interface OriginateRuntime {
  /** Present on the real runtime: /v1 calls need controlled mode, because quotas and events depend on Stasis. */
  settings?(): Promise<{ runtimeMode: 'controlled' | 'direct' }>;
  originate(
    endpointId: string,
    destination: string,
    actorId: string,
    meta?: RequestMeta,
    opts?: { actorType?: 'owner' | 'application'; sessionId?: string },
  ): Promise<{ channelId: string; sessionId?: string }>;
  hangup(sid: string, input: { legId?: string; reason?: 'normal' | 'busy' | 'rejected' }, actorId: string, meta?: RequestMeta, actorType?: 'owner' | 'application'): Promise<void>;
  hangupChannel(channelId: string, actorId: string, meta?: RequestMeta, actorType?: 'owner' | 'application'): Promise<void>;
}

/** 0.9.0 (design D7): workstation channel admission (the Bizenly capacity gate). Absent: no behaviour change. */
export interface CallRequestCapacityGate {
  admit(input: { sessionId: string; appId: string | null; tenantId: string | null; did: string | null; direction: 'inbound' | 'outbound' | 'internal' }): Promise<{ ok: true } | { ok: false; limit: string; reason: string }>;
  release(sessionId: string): Promise<void>;
}

export interface CallRequestDoc {
  _id: string;
  app_id: string;
  tenant_id: string | null;
  voice_account_id: string;
  endpoint_id: string;
  from: string;
  destination: string;
  direction: 'outbound' | 'internal';
  state: 'originating' | 'linked' | 'failed' | 'canceled';
  metadata: Record<string, string> | null;
  created_at: Date;
  expires_at: Date;
  ended_at?: Date | null;
  fail_reason?: 'not_answered' | 'canceled' | 'runtime_error' | null;
}

export const CallMetadata = z
  .record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/, 'keys: a letter, then letters, digits or _ (max 40)'), z.string().max(256))
  .refine((m) => Object.keys(m).length <= 10, 'at most 10 keys')
  // 0.9.0 (D13): the well-known keys (module, entityType, entityId, initiatedBy, correlationId) are accepted as before and are
  // data only (never ownership or routing); correlationId is copied into the event envelope, so it is capped at 128 characters.
  .refine((m) => (['module', 'entityType', 'entityId', 'initiatedBy', 'correlationId'] as const).every((k) => (m[k]?.length ?? 0) <= 128), 'module, entityType, entityId, initiatedBy and correlationId: max 128 characters');

const E164_PLUS = /^\+[1-9][0-9]{6,14}$/;
export const CreateCallInput = z
  .object({
    voiceAccountId: z.string().uuid(),
    destination: z
      .string()
      .trim()
      .refine((v) => INTERNAL_EXT_RE.test(v) || E164_PLUS.test(v), 'an internal extension (3-6 digits) or an E.164 number with a leading +'),
    mode: z.enum(['agent_first', 'ai_agent']).optional(),
    /** Phase 10: with mode `ai_agent` the destination is called by the AI agent instead of ringing the voice account first. */
    aiAgentId: z.string().uuid().optional(),
    language: z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/).optional(),
    metadata: CallMetadata.optional(),
  })
  .strict()
  .refine((v) => (v.mode === 'ai_agent') === (v.aiAgentId !== undefined), { message: 'aiAgentId is required with mode ai_agent, and only then', path: ['aiAgentId'] })
  .refine((v) => v.language === undefined || v.mode === 'ai_agent', { message: 'language applies only to mode ai_agent', path: ['language'] });
export type CreateCallInput = z.infer<typeof CreateCallInput>;

export const HangupCallInput = z.object({ reason: z.enum(['normal', 'busy', 'rejected']).optional() }).strict();

export interface ListCallsQuery {
  state?: 'active' | 'ended';
  tenantId?: string;
  voiceAccountId?: string;
  direction?: 'inbound' | 'outbound' | 'internal';
  from?: Date;
  to?: Date;
  limit: number;
  cursor?: string;
}

const REQUEST_TTL_MS = 60_000;
const SWEEP_MS = 10_000;

function requestView(r: CallRequestDoc): PublicCallView {
  return {
    id: r._id,
    state: r.state === 'linked' ? 'originating' : r.state,
    direction: r.direction,
    from: r.from,
    to: r.destination,
    did: null,
    tenantId: r.tenant_id,
    voiceAccountId: r.voice_account_id,
    createdAt: r.created_at.toISOString(),
    ringingAt: null,
    answeredAt: null,
    endedAt: r.ended_at ? r.ended_at.toISOString() : null,
    talkSeconds: null,
    endReason: r.state === 'failed' ? 'not_answered' : r.state === 'canceled' ? 'canceled' : null,
    metadata: r.metadata ?? {},
    channel: 'voice',
    whatsapp: null,
  };
}

/**
 * Calls as an application sees them: originate (POST /v1/calls), hangup, history and live calls.
 * Every query filters by the authenticated application; an id of another application is a 404.
 */
export class CallRequestService {
  private readonly chains = new Map<string, Promise<unknown>>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly tenancy: TenancyService,
    private readonly policies: PolicyService,
    private readonly usage: Pick<UsageService, 'recordOriginate'>,
    private readonly bus: EventBus | null,
    private readonly runtime: () => OriginateRuntime,
    private readonly limiter: TokenBucketLimiter,
    private readonly now: () => Date,
    private readonly log: (level: 'warn' | 'error', msg: string) => void = () => undefined,
  ) {}

  private requests() {
    return this.store.col<CallRequestDoc>('call_requests');
  }
  private sessions() {
    return this.store.col<CallSessionDoc & OwnedSessionFields>('call_sessions');
  }

  /** Serialises the limit checks and the request insert per application, so concurrent POSTs cannot overshoot a quota. */
  private serialised<T>(appId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(appId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.chains.set(appId, next);
    const cleanup = () => {
      if (this.chains.get(appId) === next) this.chains.delete(appId);
    };
    next.then(cleanup, cleanup);
    return next;
  }

  private readonly countedFailed = new WeakSet<object>();
  private optOut: OptOutChecker | undefined;

  /** Phase 12: connects the do-not-call list (wired once while the application context is built). */
  useOptOut(checker: OptOutChecker): void {
    this.optOut = checker;
  }

  private aiHook: AiOutboundHook | null = null;
  private capacity: CallRequestCapacityGate | undefined;

  /** 0.9.0 (D7): connects the workstation channel gate. A call request then holds its workstation channel from acceptance. */
  setCapacityGate(gate: CallRequestCapacityGate | undefined): void {
    this.capacity = gate;
  }

  /** D7: gives the request's workstation channel back (idempotent; the runtime releases it instead once the call exists). */
  private releaseCapacity(id: string): void {
    if (this.capacity) void this.capacity.release(id).catch((e) => this.log('warn', `capacity release of call request ${id}: ${String(e)}`));
  }

  /** Phase 10: installs the AI outbound hook (mode `ai_agent`). Without it that mode answers `mode_not_supported`. */
  useAiOutbound(hook: AiOutboundHook): void {
    this.aiHook = hook;
  }

  private async outboundBlocked(): Promise<boolean> {
    const s = await this.store.col<{ _id: string; value: unknown }>('server_settings').findOne({ _id: 'calls.outbound_blocked' });
    return s?.value === true;
  }

  private async countLive(appId: string): Promise<number> {
    const [a, b] = await Promise.all([
      this.sessions().countDocuments({ app_id: appId, state: { $nin: [...FINAL_STATES] } }),
      this.requests().countDocuments({ app_id: appId, state: 'originating' }),
    ]);
    return a + b;
  }

  // ------------------------------------------------------------------------ originate

  async originate(app: ApplicationDoc, raw: unknown, meta: RequestMeta = {}, scope?: { tenantIds: string[] | null }): Promise<{ callId: string; status: 'originating' }> {
    const input = CreateCallInput.parse(raw);
    try {
      return await this.originateChecked(app, input, meta, scope);
    } catch (err) {
      // One outcome per request: a runtime failure was already counted as 'failed'.
      if (err instanceof TenancyError && err.status !== 202 && !this.countedFailed.has(err)) this.usage.recordOriginate(app._id, 'refused');
      throw err;
    }
  }

  private async originateChecked(app: ApplicationDoc, input: CreateCallInput, meta: RequestMeta, scope?: { tenantIds: string[] | null }) {
    const account = await this.tenancy.getAccountDoc(app._id, input.voiceAccountId); // 404 when not ours
    await this.tenancy.usableTenant(app, account.tenant_id);
    if (!account.desired_enabled) throw new TenancyError(409, 'voice_account_disabled', 'the voice account is disabled');
    if (account.state !== 'active') {
      throw new TenancyError(409, 'voice_account_not_ready', 'the voice account is not active yet; the owner must apply the SIP configuration');
    }
    const ep = await this.tenancy.endpointOf(account);
    if (!ep) throw new TenancyError(404, 'not_found', 'voice account not found');
    const policy = await this.policies.get(app._id);
    const rt = this.runtime();
    if (rt.settings && (await rt.settings()).runtimeMode !== 'controlled') {
      throw new TenancyError(503, 'runtime_unavailable', 'calls through the API need the controlled call runtime; the owner has set direct mode');
    }

    const internal = INTERNAL_EXT_RE.test(input.destination);
    if (input.mode === 'ai_agent') {
      if (!this.aiHook) throw new TenancyError(422, 'mode_not_supported', 'AI calls are not available on this server');
      if (internal) throw new TenancyError(422, 'validation_failed', 'an AI agent calls external numbers only', { fields: [{ path: 'destination', message: 'use an E.164 number' }] });
    }
    if (internal) {
      const target = await this.tenancy.accountByExtension(app._id, input.destination);
      if (!target || (scope?.tenantIds && !scope.tenantIds.includes(target.tenant_id))) throw new TenancyError(403, 'destination_not_allowed', 'the destination is not a voice account of this application'); // Phase 11: a bound token reaches its own tenants only
    } else {
      if (!policy.allowOutbound) throw new TenancyError(403, 'outbound_not_allowed', 'outbound calling is not enabled for this application');
      if (!ep.outbound_trunk_id || !ep.outbound_did) throw new TenancyError(403, 'outbound_not_allowed', 'this voice account has no outbound calling');
      const ok = (list: string[]) => list.some((p) => input.destination.startsWith(p));
      if (!ok(policy.allowedPrefixes) || !ok(ep.allowed_prefixes)) throw new TenancyError(403, 'destination_not_allowed', 'the destination is not in the allowed prefixes');
      if (await this.outboundBlocked()) throw new TenancyError(409, 'outbound_blocked', 'outbound calling is blocked by the owner');
      if (this.optOut) {
        // Fail closed: when the list cannot be read the call is refused.
        const oo = await this.optOut.isOptedOut(input.destination, 'automated', app._id).catch(() => ({ optedOut: true }));
        if (oo.optedOut) throw new TenancyError(403, 'destination_opted_out', 'the destination has opted out of calls from applications');
      }
    }

    const request = await this.serialised(app._id, async () => {
      const take = this.limiter.take(`call:${app._id}`, policy.callsPerMinute);
      if (!take.ok) throw new TenancyError(429, 'call_rate_limited', 'too many calls started; slow down', { retryAfter: take.retryAfterSec });
      if ((await this.countLive(app._id)) >= policy.maxConcurrentCalls) {
        await this.publishLimit(app._id, policy.maxConcurrentCalls);
        throw new TenancyError(429, 'concurrency_limit', `the application may have at most ${policy.maxConcurrentCalls} concurrent calls`, { quota: 'concurrent_calls', limit: policy.maxConcurrentCalls });
      }
      const id = randomUUID();
      if (this.capacity) {
        // D7: the workstation's channels (and the caller ID's per-DID limit) are taken now, under the request id that
        // becomes the session id, so concurrent requests cannot overshoot them; the runtime admission is then a no-op.
        const r = await this.capacity.admit({ sessionId: id, appId: app._id, tenantId: account.tenant_id, did: internal ? null : (ep.outbound_did ?? null), direction: internal ? 'internal' : 'outbound' });
        if (!r.ok) throw new TenancyError(429, 'concurrency_limit', r.reason, { quota: r.limit });
      }
      const now = this.now();
      const doc: CallRequestDoc = {
        _id: id,
        app_id: app._id,
        tenant_id: account.tenant_id,
        voice_account_id: account._id,
        endpoint_id: ep._id,
        from: ep.extension,
        destination: input.destination,
        direction: internal ? 'internal' : 'outbound',
        state: 'originating',
        metadata: input.metadata ?? null,
        created_at: now,
        expires_at: new Date(now.getTime() + REQUEST_TTL_MS),
      };
      try {
        await this.requests().insertOne(doc);
      } catch (err) {
        this.releaseCapacity(id);
        throw err;
      }
      return doc;
    });

    try {
      // The session id is pre-assigned: it becomes the call_sessions _id when the channel enters Stasis.
      if (input.mode === 'ai_agent' && this.aiHook) {
        await this.aiHook({ appId: app._id, tenantId: account.tenant_id, voiceAccountId: account._id, endpointId: ep._id, destination: input.destination, agentId: input.aiAgentId!, language: input.language, sessionId: request._id, metadata: input.metadata ?? null, actor: { type: 'application', id: app._id, appId: app._id } });
      } else await this.runtime().originate(ep._id, input.destination, app._id, meta, { actorType: 'application', sessionId: request._id });
    } catch (err) {
      await this.requests().updateOne({ _id: request._id, state: 'originating' }, { $set: { state: 'failed', ended_at: this.now(), fail_reason: 'runtime_error' } });
      if (!(await this.sessions().findOne({ _id: request._id }, { projection: { _id: 1 } }))) this.releaseCapacity(request._id); // D7: no call came of it
      this.usage.recordOriginate(app._id, 'failed');
      if (err instanceof CallError) {
        const te = new TenancyError(CALL_ERROR_STATUS[err.code], err.code, err.message);
        this.countedFailed.add(te);
        throw te;
      }
      const ai = err as { name?: string; code?: string; status?: number };
      if (ai && (ai.name === 'AiError' || ai.name === 'VoiceError') && typeof ai.code === 'string' && typeof ai.status === 'number') {
        const te = new TenancyError(ai.status, ai.code as never, (err as Error).message);
        this.countedFailed.add(te);
        throw te;
      }
      throw err;
    }
    this.usage.recordOriginate(app._id, 'requested');
    // The call is placed: an audit failure must not turn the response into an error (a retry would call twice).
    await this.audit.append({
      actorType: 'application',
      actorId: app._id,
      action: 'api.call_originated',
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      targetType: 'call',
      targetId: request._id,
      details: { voiceAccountId: account._id, tenantId: account.tenant_id, destination: internal ? input.destination : `${input.destination.slice(0, 5)}…` },
    }).catch((e) => this.log('error', `audit of originated call ${request._id} failed: ${String(e)}`));
    return { callId: request._id, status: 'originating' as const };
  }

  private async publishLimit(appId: string, max: number) {
    if (!this.bus) return;
    const minute = Math.floor(this.now().getTime() / 60_000);
    await this.bus
      .publish({ appId, tenantId: null, type: 'channel.limit.reached', data: { limit: 'concurrent_calls', max }, dedupeKey: `limit:${appId}:${minute}` })
      .catch((e) => this.log('warn', `could not publish channel.limit.reached: ${String(e)}`));
  }

  // ------------------------------------------------------------------------ hangup

  async hangup(app: ApplicationDoc, id: string, raw: unknown, meta: RequestMeta = {}): Promise<void> {
    const input = HangupCallInput.parse(raw ?? {});
    const session = await this.sessions().findOne({ _id: id, app_id: app._id });
    if (session) {
      if (isFinal(session.state)) throw new TenancyError(409, 'call_state_changed', 'the call has already ended');
      try {
        await this.runtime().hangup(id, { reason: input.reason ?? 'normal' }, app._id, meta, 'application');
      } catch (err) {
        if (err instanceof CallError) throw new TenancyError(CALL_ERROR_STATUS[err.code], err.code, err.message);
        throw err;
      }
    } else {
      const req = await this.requests().findOne({ _id: id, app_id: app._id });
      if (!req) throw new TenancyError(404, 'not_found', 'call not found');
      if (req.state !== 'originating') throw new TenancyError(409, 'call_state_changed', 'the call is not in a state that can be hung up');
      try {
        await this.runtime().hangupChannel(`bz-o-${id}`, app._id, meta, 'application');
      } catch (err) {
        if (err instanceof CallError) throw new TenancyError(CALL_ERROR_STATUS[err.code], err.code, err.message);
        throw err;
      }
      const r = await this.requests().findOneAndUpdate({ _id: id, app_id: app._id, state: 'originating' }, { $set: { state: 'canceled', ended_at: this.now(), fail_reason: 'canceled' } }, { returnDocument: 'after' });
      if (r && !(await this.sessions().findOne({ _id: id }, { projection: { _id: 1 } }))) this.releaseCapacity(id); // D7
      if (r) await this.publishFailed(r);
    }
    await this.audit.append({
      actorType: 'application',
      actorId: app._id,
      action: 'api.call_hangup',
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      targetType: 'call',
      targetId: id,
      details: { reason: input.reason ?? 'normal' },
    });
  }

  // ------------------------------------------------------------------------ queries

  async get(app: ApplicationDoc, id: string): Promise<PublicCallView> {
    const s = await this.sessions().findOne({ _id: id, app_id: app._id });
    if (s) return toPublicCallView(s);
    const r = await this.requests().findOne({ _id: id, app_id: app._id });
    if (!r) throw new TenancyError(404, 'not_found', 'call not found');
    return requestView(r);
  }

  /** Phase 11: `scope` restricts the result to the tenants (and voice account) a bound token may see. */
  async active(app: ApplicationDoc, scope?: { tenantIds: string[] | null; voiceAccountId?: string | null }): Promise<{ items: PublicCallView[] }> {
    const own = {
      ...(scope?.tenantIds ? { tenant_id: { $in: scope.tenantIds } } : {}),
      ...(scope?.voiceAccountId ? { voice_account_id: scope.voiceAccountId } : {}),
    };
    const [sessions, requests] = await Promise.all([
      this.sessions().find({ app_id: app._id, ...own, state: { $nin: [...FINAL_STATES] } }, { sort: { created_at: -1 }, limit: 500 }).toArray(),
      this.requests().find({ app_id: app._id, ...own, state: 'originating' }, { sort: { created_at: -1 }, limit: 500 }).toArray(),
    ]);
    const known = new Set(sessions.map((s) => s._id));
    const items = [...sessions.map(toPublicCallView), ...requests.filter((r) => !known.has(r._id)).map(requestView)].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    return { items };
  }

  async list(app: ApplicationDoc, q: ListCallsQuery): Promise<{ items: PublicCallView[]; nextCursor: string | null }> {
    const cur = decodeCursor(q.cursor);
    if (q.cursor && !cur) throw new TenancyError(422, 'validation_failed', 'invalid cursor', { fields: [{ path: 'cursor', message: 'invalid cursor' }] });
    const created: Record<string, Date> = {};
    if (q.from) created.$gte = q.from;
    if (q.to) created.$lte = q.to;
    const filter: Record<string, unknown> = {
      app_id: app._id,
      ...(q.state === 'active' ? { state: { $nin: [...FINAL_STATES] } } : q.state === 'ended' ? { state: { $in: [...FINAL_STATES] } } : {}),
      ...(q.tenantId ? { tenant_id: q.tenantId } : {}),
      ...(q.voiceAccountId ? { voice_account_id: q.voiceAccountId } : {}),
      ...(q.direction ? { direction: q.direction } : {}),
      ...(Object.keys(created).length ? { created_at: created } : {}),
    };
    const after = afterCursor('created_at', cur, -1);
    const rows = await this.sessions()
      .find(Object.keys(after).length ? { $and: [filter, after] } : filter, { sort: { created_at: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const more = rows.length > q.limit;
    const slice = more ? rows.slice(0, q.limit) : rows;
    const last = slice[slice.length - 1];
    return { items: slice.map(toPublicCallView), nextCursor: more && last ? encodeCursor(last.created_at, last._id) : null };
  }

  async channelsUsage(app: ApplicationDoc) {
    const [policy, live, originating, accounts] = await Promise.all([
      this.policies.get(app._id),
      this.sessions().countDocuments({ app_id: app._id, state: { $nin: [...FINAL_STATES] } }),
      this.requests().countDocuments({ app_id: app._id, state: 'originating' }),
      this.store.col('voice_accounts').countDocuments({ app_id: app._id }),
    ]);
    return {
      activeCalls: live,
      originating,
      maxConcurrentCalls: policy.maxConcurrentCalls,
      callsPerMinute: policy.callsPerMinute,
      voiceAccounts: { count: accounts, max: policy.maxVoiceAccounts },
    };
  }

  // ------------------------------------------------------------------------ sweeper

  private async publishFailed(r: CallRequestDoc) {
    if (!this.bus) return;
    await this.bus
      .publish({
        appId: r.app_id,
        tenantId: r.tenant_id,
        type: 'call.failed',
        data: { ...requestView(r) },
        dedupeKey: `req:${r._id}:failed`,
        sessionId: r._id,
        occurredAt: r.ended_at ?? this.now(),
      })
      .catch((e) => this.log('warn', `could not publish call.failed: ${String(e)}`));
  }

  /** Requests nobody picked up within a minute end as failed (not_answered). Safe to call repeatedly. */
  async sweepOnce(): Promise<number> {
    const due = await this.requests().find({ state: 'originating', expires_at: { $lte: this.now() } }, { limit: 200 }).toArray();
    let n = 0;
    for (const r of due) {
      const done = await this.requests().findOneAndUpdate({ _id: r._id, state: 'originating' }, { $set: { state: 'failed', ended_at: this.now(), fail_reason: 'not_answered' } }, { returnDocument: 'after' });
      if (!done) continue;
      n++;
      if (!(await this.sessions().findOne({ _id: done._id }, { projection: { _id: 1 } }))) this.releaseCapacity(done._id); // D7: never became a call
      this.usage.recordOriginate(done.app_id, 'failed');
      await this.publishFailed(done);
    }
    return n;
  }

  startSweeper() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.sweepOnce().catch((e) => this.log('warn', `call request sweep failed: ${String(e)}`));
    }, SWEEP_MS);
    this.timer.unref();
  }

  stopSweeper() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
