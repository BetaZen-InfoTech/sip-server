import { randomUUID } from 'node:crypto';
import type { EventBus, OptOutChecker } from '../../apps/contracts';
import type { TenantDoc, VoiceAccountDoc } from '../../apps/tenancy.service';
import type { Store } from '../../database/mongo';
import type { RequestMeta } from '../../jobs/job.service';
import type { AuditLog } from '../../security/audit-log';
import type { EndpointDoc } from '../../telephony/sip.service';
import type { MetaCallHooks, MetaInboundPlan, MetaInboundQuery, MetaOutboundPlan, WaCallInfo } from '../../telephony/meta-hooks';
import type { CallSessionDoc } from '../../telephony/call-model';
import { CallError } from '../../telephony/call-model';
import type { MetaConnectionService } from './connection.service';
import {
  CreateWhatsAppCallInput,
  MetaError,
  bicBlocked,
  digitsOf,
  maskWa,
  type MetaCallLinkDoc,
  type MetaConnectionDoc,
  type MetaOutboundRequestDoc,
} from './model';
import type { MetaPermissionService } from './permission.service';

/**
 * WhatsApp calls (ADR-52, ADR-53). Implements the hooks the call runtime asks on a Meta trunk, creates
 * business-initiated calls, and follows the runtime's final events to keep the WhatsApp side of the
 * record (call links, answered evidence, permission outcomes). The runtime is reached through a getter
 * because it is built after the module.
 */

export interface RuntimePort {
  originateMeta(p: { sessionId: string; endpointUsername: string; trunk: string; destination: string }): Promise<{ channelId: string; sessionId: string }>;
  on(event: string, fn: (...a: any[]) => void): unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface MetaCallServiceDeps {
  store: Store;
  audit: AuditLog;
  connections: MetaConnectionService;
  permissions: MetaPermissionService;
  runtime: () => RuntimePort | null;
  optOut: () => OptOutChecker | undefined;
  now: () => Date;
  log: (level: 'warn' | 'error', msg: string) => void;
  /** Owner policy of the application: enabled, allowOutbound, allowedPrefixes, tenant usable (fails closed). Absent in tests that do not wire tenancy. */
  outboundAllowed?: (voiceAccountUsername: string, destination: string) => Promise<boolean>;
  /** true when the tenant of an application is active and still in the mapping. */
  tenantUsable?: (appId: string, tenantId: string) => Promise<boolean>;
  /** Event bus for call.failed of a request nobody answered; absent in tests. */
  bus?: EventBus;
}

const REQUEST_TTL_MS = 90_000;
const CALLS_PER_SECOND = 2;
const usable = (c: MetaConnectionDoc): boolean => c.state === 'configured' || c.state === 'tested' || c.state === 'active';

export class MetaCallService implements MetaCallHooks {
  private readonly starts = new Map<string, number[]>();

  constructor(private readonly d: MetaCallServiceDeps) {}

  private links() {
    return this.d.store.col<MetaCallLinkDoc>('meta_call_links');
  }
  private requests() {
    return this.d.store.col<MetaOutboundRequestDoc>('meta_outbound_requests');
  }

  /** Subscribes to the runtime's final events (idempotent; call once when the runtime exists). */
  follow(): void {
    const rt = this.d.runtime();
    if (!rt) return;
    rt.on('call.event', (ev: { sessionId: string; type: string }) => {
      if (ev.type === 'answered') void this.onAnswered(ev.sessionId).catch((e) => this.d.log('warn', `whatsapp answered hook: ${e instanceof Error ? e.message : String(e)}`));
    });
    rt.on('call.ended', (ev: { sessionId: string; reason: string }) => {
      void this.onEnded(ev.sessionId, ev.reason).catch((e) => this.d.log('warn', `whatsapp ended hook: ${e instanceof Error ? e.message : String(e)}`));
    });
  }

  /**
   * Business-initiated requests whose employee never answered (no Stasis start, so no session and no 'ended' event) end as
   * expired, and the application gets call.failed for the id it was given. Safe to call repeatedly.
   */
  async sweepOnce(): Promise<number> {
    const due = await this.requests().find({ state: 'originating', expires_at: { $lte: this.d.now() } }, { limit: 200 }).toArray();
    let n = 0;
    for (const r of due) {
      const done = await this.requests().findOneAndUpdate({ _id: r._id, state: 'originating' }, { $set: { state: 'expired', refusal: 'not_answered' } }, { returnDocument: 'after' });
      if (!done) continue;
      try {
        await this.d.bus?.publish({
          appId: done.app_id,
          tenantId: done.tenant_id,
          type: 'call.failed',
          data: { id: done._id, channel: 'whatsapp', state: 'failed', reason: 'not_answered', connectionId: done.connection_id, voiceAccountId: done.voice_account_id },
          dedupeKey: `req:${done._id}:failed`,
          sessionId: done._id,
          occurredAt: this.d.now(),
        });
        n++;
      } catch (e) {
        this.d.log('warn', `could not publish call.failed, the next sweep retries: ${String(e)}`);
        // The publish is its own transaction (nothing was written), so put the request back for the next sweep.
        // The dedupe key keeps a retry from ever producing a second call.failed.
        await this.requests()
          .updateOne({ _id: r._id, state: 'expired' }, { $set: { state: 'originating', refusal: r.refusal ?? null } })
          .catch((e2) => this.d.log('error', `could not restore call request ${r._id} after a failed publish: ${String(e2)}`));
      }
    }
    return n;
  }

  private sweepTimer: NodeJS.Timeout | null = null;

  startSweeper(everyMs = 15_000): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => void this.sweepOnce().catch((e) => this.d.log('warn', `whatsapp call request sweep failed: ${e instanceof Error ? e.message : String(e)}`)), everyMs);
    this.sweepTimer.unref();
  }

  // ------------------------------------------------------------------------ hooks (call runtime)

  isMetaTrunk(name: string): boolean {
    return this.d.connections.isMetaTrunk(name);
  }

  async planInbound(q: MetaInboundQuery): Promise<MetaInboundPlan> {
    let ctx: { wa?: WaCallInfo; owner?: { appId: string; tenantId: string | null } } = {};
    const refuse = (why: string, cause = 21): MetaInboundPlan => ({ ok: false, reason: 'rejected', cause, why, ...ctx });
    const c = await this.d.connections.byTrunkName(q.trunk);
    if (!c) return refuse('unknown whatsapp trunk');
    if (!usable(c)) return refuse('the whatsapp connection is not ready');
    if (c.calling_direction === 'outbound') return refuse('the connection takes outbound calls only');
    if (digitsOf(q.business) !== digitsOf(c.business_number)) return refuse('the called number is not this connection\'s business number');
    if (q.pnidHeader && q.pnidHeader !== c.phone_number_id) return refuse('the phone number id of the call does not match the connection');
    const wa = { connection_id: c._id, phone_number_id: c.phone_number_id, wacid: q.callId };
    ctx = { wa, owner: { appId: c.app_id, tenantId: c.tenant_id } };
    if (q.callId) {
      // One session per WhatsApp call: a repeated INVITE of the same call never rings a second agent.
      const dup = await this.d.store.col<CallSessionDoc>('call_sessions').findOne({ 'wa.wacid': q.callId, 'wa.connection_id': c._id, ended_at: null, _id: { $ne: q.sessionId } }, { projection: { _id: 1 } });
      if (dup) return refuse('this whatsapp call already has a session');
    }
    const now = this.d.now();
    if (q.callId) {
      // Atomic claim of the WhatsApp call: the call link row is keyed by the wacid, so of two racing INVITEs one wins.
      // updated_at is written on insert only (and by the compare-and-swap below), so losing INVITEs never extend the pending hold.
      let before: MetaCallLinkDoc | null;
      try {
        before = await this.links().findOneAndUpdate({ _id: q.callId }, { $setOnInsert: { connection_id: c._id, session_id: q.sessionId, direction: 'user_initiated' as const, meta_event: null, meta_status: null, duration_s: null, error_code: null, created_at: now, updated_at: now } }, { upsert: true, returnDocument: 'before' });
      } catch (e) {
        // Fail closed: a database error must not look like "freshly inserted, I won".
        this.d.log('warn', `whatsapp call claim failed: ${e instanceof Error ? e.message : String(e)}`);
        return refuse('could not claim this whatsapp call');
      }
      if (before && before.session_id && before.session_id !== q.sessionId) {
        const prev = await this.d.store.col<CallSessionDoc>('call_sessions').findOne({ _id: before.session_id }, { projection: { _id: 1, ended_at: 1 } });
        // The first INVITE may not have stored its session yet: a link younger than a minute still counts as held.
        const pending = !prev && now.getTime() - (before.updated_at ?? before.created_at).getTime() < 60_000;
        if ((prev && prev.ended_at === null) || pending) return refuse('this whatsapp call already has a session');
      }
      if (before && before.session_id !== q.sessionId) {
        const took = await this.links().updateOne({ _id: q.callId, session_id: before.session_id }, { $set: { session_id: q.sessionId, updated_at: now } }).catch(() => ({ modifiedCount: 0 }));
        if (took.modifiedCount === 0) return refuse('this whatsapp call already has a session');
      }
    } else {
      await this.links()
        .updateOne({ _id: `sid:${q.sessionId}` }, { $set: { updated_at: now }, $setOnInsert: { connection_id: c._id, session_id: q.sessionId, direction: 'user_initiated' as const, meta_event: null, meta_status: null, duration_s: null, error_code: null, created_at: now } }, { upsert: true })
        .catch(() => undefined);
    }
    const tenant = c.tenant_id ? await this.d.store.col<TenantDoc>('tenants').findOne({ _id: c.tenant_id }) : null;
    if (c.tenant_id && (!tenant || tenant.status !== 'active')) return refuse('the tenant of this connection is disabled');
    if (c.tenant_id && this.d.tenantUsable && !(await this.d.tenantUsable(c.app_id, c.tenant_id).catch(() => false))) return refuse('the tenant of this connection is not usable');
    const owner = { appId: c.app_id, tenantId: c.tenant_id, voiceAccountId: null as string | null, metadata: { channel: 'whatsapp', phoneNumberId: c.phone_number_id } as Record<string, string> };
    switch (c.route.kind) {
      case 'none':
        return refuse('no route is set for this whatsapp number');
      case 'ivr':
        return { ok: true, wa, owner, route: { kind: 'ivr', flowId: c.route.flow_id } };
      case 'ai_agent':
        return { ok: true, wa, owner, route: { kind: 'ai_agent', agentId: c.route.agent_id } };
      case 'voice_account': {
        const va = await this.d.store.col<VoiceAccountDoc>('voice_accounts').findOne({ _id: c.route.voice_account_id, app_id: c.app_id });
        if (!va || !va.desired_enabled || va.disabled_by === 'owner' || (c.tenant_id && va.tenant_id !== c.tenant_id)) return refuse('the routed voice account is not available');
        const ep = await this.d.store.col<EndpointDoc>('sip_endpoints').findOne({ _id: va.endpoint_id, enabled: true });
        if (!ep) return refuse('the routed voice account has no active endpoint', 1);
        if (this.d.tenantUsable && !(await this.d.tenantUsable(c.app_id, va.tenant_id).catch(() => false))) return refuse('the tenant of the routed voice account is not usable');
        owner.voiceAccountId = va._id;
        owner.tenantId = va.tenant_id;
        return { ok: true, wa, owner, route: { kind: 'voice_account', endpointUsername: ep.username } };
      }
    }
  }

  async planOutbound(q: { sessionId: string; trunk: string; destination: string }): Promise<MetaOutboundPlan> {
    const refuse = (why: string, reason: 'rejected' | 'opt_out' | 'cps_limit' = 'rejected'): MetaOutboundPlan => ({ ok: false, reason, cause: 21, why });
    const req = await this.requests().findOne({ _id: q.sessionId });
    if (!req || req.state !== 'originating' || req.expires_at.getTime() < this.d.now().getTime()) return refuse('no matching whatsapp call request');
    // Atomic claim: of two StasisStart events for one session only one may dial.
    const claimed = await this.requests().findOneAndUpdate({ _id: q.sessionId, state: 'originating', expires_at: { $gte: this.d.now() } }, { $set: { state: 'linked' } });
    if (!claimed) return refuse('the whatsapp call request was already claimed');
    // The claim is ours now, and the sweeper only looks at 'originating': from here on nobody else tells the application
    // how this request ended. So every refusal closes the request and carries its owner, which is what makes the
    // runtime publish call.failed for it. (The refusals above have no owner: the sweeper, or the call that holds the claim, reports those.)
    const owner = { appId: req.app_id, tenantId: req.tenant_id, voiceAccountId: req.voice_account_id, metadata: { ...(req.metadata ?? {}), channel: 'whatsapp' } };
    const refuseClaimed = async (why: string, refusal: string, reason: 'rejected' | 'opt_out' | 'failed' = 'rejected', cause = 21): Promise<MetaOutboundPlan> => {
      await this.requests()
        .updateOne({ _id: q.sessionId, state: 'linked' }, { $set: { state: 'refused', refusal } })
        .catch((e) => this.d.log('warn', `could not close the refused call request ${q.sessionId}: ${String(e)}`));
      return { ok: false, reason, cause, why, owner };
    };
    try {
      const c = await this.d.connections.byIdOrNull(req.connection_id);
      if (!c || c.trunk_name !== q.trunk) return await refuseClaimed('the call request does not belong to this trunk', 'trunk_mismatch');
      if (digitsOf(req.destination) !== digitsOf(q.destination)) return await refuseClaimed('the destination does not match the call request', 'destination_mismatch');
      if (c.state !== 'active' || !c.outbound_enabled || c.calling_direction === 'inbound') return await refuseClaimed('business-initiated calling is not active on this connection', 'not_active');
      // Consent and opt-out are re-checked at dial time: they may have changed since the request.
      const oo = this.d.optOut();
      if (oo) {
        const r = await oo.isOptedOut(req.destination, 'automated', c.app_id).catch(() => ({ optedOut: true }));
        if (r.optedOut) {
          return await refuseClaimed('the destination has opted out of calls', 'opted_out', 'opt_out');
        }
      }
      try {
        await this.d.permissions.gate(c, digitsOf(req.destination));
      } catch (err) {
        if (err instanceof MetaError) return await refuseClaimed(err.message, err.code);
        throw err;
      }
      const ep = await this.d.store.col<EndpointDoc>('sip_endpoints').findOne({ _id: req.endpoint_id, enabled: true });
      if (!ep) return await refuseClaimed('the calling endpoint is not available', 'no_endpoint');
      if (this.d.outboundAllowed && !(await this.d.outboundAllowed(ep.username, `+${digitsOf(req.destination)}`).catch(() => false))) return await refuseClaimed('the application policy does not allow this call', 'policy_denied');
      await this.links().updateOne({ _id: `sid:${q.sessionId}` }, { $set: { updated_at: this.d.now() }, $setOnInsert: { connection_id: c._id, session_id: q.sessionId, direction: 'business_initiated' as const, meta_event: null, meta_status: null, duration_s: null, error_code: null, created_at: this.d.now() } }, { upsert: true });
      return {
        ok: true,
        wa: { connection_id: c._id, phone_number_id: c.phone_number_id, wacid: null },
        owner,
        dialNumber: `+${digitsOf(req.destination)}`,
        callerId: c.business_number,
        endpointUsername: ep.username,
      };
    } catch (err) {
      // A database or Graph failure after the claim: refuse (fail closed), and still tell the application.
      this.d.log('warn', `whatsapp outbound planning failed: ${err instanceof Error ? err.message : String(err)}`);
      return await refuseClaimed('whatsapp calling is unavailable', 'planning_failed', 'failed', 34);
    }
  }

  // ------------------------------------------------------------------------ /v1 createWhatsAppCall

  private cpsOk(connectionId: string): boolean {
    const t = this.d.now().getTime();
    const list = (this.starts.get(connectionId) ?? []).filter((x) => t - x < 1000);
    if (list.length >= CALLS_PER_SECOND) {
      this.starts.set(connectionId, list);
      return false;
    }
    list.push(t);
    this.starts.set(connectionId, list);
    return true;
  }

  /** Starts a business-initiated call: the voice account's endpoint rings first, then the WhatsApp user is dialled. */
  async createBusinessCall(appId: string, raw: unknown, scope: { tenantIds: string[] | null; voiceAccountId: string | null }, meta: RequestMeta = {}): Promise<{ id: string; state: 'originating'; to: string; connectionId: string; voiceAccountId: string }> {
    const input = CreateWhatsAppCallInput.parse(raw);
    const c = await this.d.connections.getForApp(appId, input.connectionId, scope.tenantIds);
    if (c.state !== 'active') throw new MetaError(409, 'meta_not_ready', 'the WhatsApp connection is not active', { blockers: c.blockers });
    if (c.calling_direction === 'inbound' || !c.outbound_enabled) throw new MetaError(422, 'business_initiated_unavailable', 'business-initiated calling is not enabled on this connection');
    if (bicBlocked(c.business_number)) throw new MetaError(422, 'business_initiated_unavailable', 'business-initiated calling is not available for business numbers of this country (Meta)');
    if (scope.voiceAccountId && scope.voiceAccountId !== input.voiceAccountId) throw new MetaError(404, 'not_found', 'voice account not found');
    const va = await this.d.store.col<VoiceAccountDoc>('voice_accounts').findOne({ _id: input.voiceAccountId, app_id: appId });
    if (!va || (c.tenant_id && va.tenant_id !== c.tenant_id)) throw new MetaError(404, 'not_found', 'voice account not found');
    if (!va.desired_enabled || va.disabled_by === 'owner') throw new MetaError(409, 'voice_account_not_ready', 'the voice account is disabled');
    const ep = await this.d.store.col<EndpointDoc>('sip_endpoints').findOne({ _id: va.endpoint_id, enabled: true });
    if (!ep) throw new MetaError(409, 'voice_account_not_ready', 'the voice account has no active endpoint');
    const oo = this.d.optOut();
    if (oo) {
      const r = await oo.isOptedOut(input.to, 'automated', appId).catch(() => ({ optedOut: true }));
      if (r.optedOut) throw new MetaError(403, 'opted_out', 'the destination has opted out of calls');
    }
    if (this.d.outboundAllowed && !(await this.d.outboundAllowed(ep.username, `+${digitsOf(input.to)}`).catch(() => false))) throw new MetaError(409, 'outbound_blocked', 'the application policy does not allow this call');
    if (!this.cpsOk(c._id)) throw new MetaError(429, 'call_rate_limited', 'too many WhatsApp calls started at once on this connection');
    await this.d.permissions.gate(c, digitsOf(input.to));
    const rt = this.d.runtime();
    if (!rt) throw new MetaError(503, 'runtime_unavailable', 'the call runtime is not available');
    const sid = randomUUID();
    const now = this.d.now();
    await this.requests().insertOne({
      _id: sid,
      app_id: appId,
      tenant_id: va.tenant_id,
      voice_account_id: va._id,
      endpoint_id: ep._id,
      connection_id: c._id,
      destination: input.to,
      state: 'originating',
      refusal: null,
      metadata: input.metadata ?? null,
      created_at: now,
      expires_at: new Date(now.getTime() + REQUEST_TTL_MS),
    });
    try {
      await rt.originateMeta({ sessionId: sid, endpointUsername: ep.username, trunk: c.trunk_name, destination: input.to });
    } catch (err) {
      await this.requests().updateOne({ _id: sid }, { $set: { state: 'refused', refusal: err instanceof CallError ? err.code : 'originate_failed' } });
      if (err instanceof CallError) {
        if (err.code === 'endpoint_offline') throw new MetaError(409, 'endpoint_offline', err.message);
        if (err.code === 'fraud_blocked' || err.code === 'spend_cap_reached') throw new MetaError(403, err.code, err.message); // Phase 13 seam
        if (err.code === 'outbound_blocked') throw new MetaError(409, 'outbound_blocked', err.message);
        if (err.code === 'not_found') throw new MetaError(404, 'not_found', err.message);
        if (err.code === 'validation_failed') throw new MetaError(422, 'validation_failed', err.message);
        throw new MetaError(503, 'runtime_unavailable', err.message);
      }
      throw err;
    }
    await this.d.audit.append({ actorType: 'application', actorId: appId, action: 'meta.call.requested', targetType: 'meta_connection', targetId: c._id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { sessionId: sid, to: maskWa(input.to) } });
    return { id: sid, state: 'originating', to: input.to, connectionId: c._id, voiceAccountId: va._id };
  }

  // ------------------------------------------------------------------------ Meta webhooks and runtime events

  /** A `calls` entry of a signed webhook (status of a call at Meta). Stored as the call link; never a state change by itself. */
  async onWebhookCall(c: MetaConnectionDoc, raw: unknown): Promise<void> {
    if (typeof raw !== 'object' || raw === null) return;
    const call = raw as Record<string, unknown>;
    const id = typeof call.id === 'string' && /^[\x21-\x7e]{6,200}$/.test(call.id) ? call.id : null;
    if (!id) return;
    const errors = Array.isArray(call.errors) ? (call.errors as Record<string, unknown>[]) : [];
    const code = typeof errors[0]?.code === 'number' ? (errors[0]!.code as number) : null;
    const now = this.d.now();
    const set: Partial<MetaCallLinkDoc> = { updated_at: now };
    if (typeof call.event === 'string') set.meta_event = call.event.slice(0, 40);
    if (typeof call.status === 'string') set.meta_status = call.status.slice(0, 40);
    if (typeof call.duration === 'number' && call.duration >= 0 && call.duration < 100_000) set.duration_s = Math.round(call.duration);
    if (code !== null) set.error_code = code;
    const direction = call.direction === 'BUSINESS_INITIATED' ? 'business_initiated' : 'user_initiated';
    const session = await this.d.store.col<CallSessionDoc>('call_sessions').findOne({ 'wa.wacid': id, 'wa.connection_id': c._id }, { projection: { _id: 1 } });
    if (session) set.session_id = session._id;
    // $set and $setOnInsert may not touch the same path: defaults only for fields this delivery does not carry.
    const defaults: Record<string, unknown> = { connection_id: c._id, session_id: null, direction, meta_event: null, meta_status: null, duration_s: null, error_code: null, created_at: now };
    for (const k of Object.keys(set)) delete defaults[k];
    await this.links().updateOne({ _id: id }, { $set: set, $setOnInsert: defaults }, { upsert: true });
  }

  private async sessionOf(sid: string): Promise<CallSessionDoc | null> {
    const s = await this.d.store.col<CallSessionDoc>('call_sessions').findOne({ _id: sid });
    return s && s.channel === 'whatsapp' && s.wa ? s : null;
  }

  private async onAnswered(sid: string): Promise<void> {
    const s = await this.sessionOf(sid);
    if (!s?.wa) return;
    await this.d.connections.markAnswered(s.wa.connection_id, s.direction === 'outbound' ? 'outbound' : 'inbound');
  }

  private async onEnded(sid: string, reason: string): Promise<void> {
    const s = await this.sessionOf(sid);
    if (!s?.wa) return;
    const answered = s.answered_at !== null;
    await this.links().updateOne({ _id: s.wa.wacid ?? `sid:${sid}` }, { $set: { session_id: sid, updated_at: this.d.now(), ...(s.talk_seconds !== null ? { duration_s: s.talk_seconds } : {}) } }).catch(() => undefined);
    if (s.direction === 'outbound') {
      const req = await this.requests().findOne({ _id: sid });
      if (req) {
        await this.permissions.recordOutcome(s.wa.connection_id, digitsOf(req.destination), answered).catch(() => undefined);
        await this.requests().updateOne({ _id: sid }, { $set: { state: answered ? 'linked' : 'expired', ...(answered ? {} : { refusal: reason.slice(0, 40) }) } });
      }
    }
  }

  private get permissions(): MetaPermissionService {
    return this.d.permissions;
  }
}
