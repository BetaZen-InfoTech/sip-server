import type { Store } from '../database/mongo';
import type { AuditLog, ActorType } from '../security/audit-log';
import { inboundForms } from '../telephony/sip-model';
import type { DidDoc, TrunkDoc } from '../telephony/sip.service';
import type { Actor, RouteDecision } from './contracts';
import { E164_STRICT } from './contracts';
import { VoiceError } from './errors';
import { DID_BLOCKED_ALLOCATION } from '../bizenly/model';
import { isOpen } from './hours';
import type { FlowScope } from './ivr.service';
import {
  DidFallbackInput,
  DidScheduleInput,
  fromStored,
  toStored,
  type DidAdmission,
  type DidPolicy,
  type DidRoutingDoc,
  type DidTargetInput,
  type FallbackReason,
  type ResolvedTarget,
  type StoredTarget,
} from './did-routing-model';

/**
 * DID routes (design §5.6): a number can be routed to an IVR flow or an AI agent instead of an endpoint.
 * The owner may route any enabled number; an application only the numbers allocated to it, to its own
 * flows and agents (or agents its AI policy allows).
 */

export interface DidRouteDoc {
  _id: string; // E.164
  target: { kind: 'ivr'; flow_id: string } | { kind: 'ai_agent'; agent_id: string };
  app_id: string | null;
  updated_at: Date;
  updated_by: string;
}

export interface DidRouteView {
  did: string;
  label: string;
  trunk: string;
  endpoint: string | null;
  appId: string | null;
  target:
    | { kind: 'ivr'; flowId: string; flowName: string; publishedVersion: number | null }
    | { kind: 'ai_agent'; agentId: string; agentName: string; publishedVersion: number | null }
    | null;
  effective: 'endpoint' | 'managed' | 'apply_required' | 'inactive_direct_mode' | 'unrouted';
}

export type RouteTargetInput = { kind: 'ivr'; flowId: string } | { kind: 'ai_agent'; agentId: string };

interface Meta {
  ip?: string | null;
  requestId?: string | null;
}
const auditType = (a: Actor): ActorType => (a.type === 'application' ? 'application' : a.type === 'system' ? 'system' : 'owner');
const CACHE_MS = 10_000;

export class DidRoutesService implements DidPolicy {
  private routeCache: { at: number; map: Map<string, DidRouteDoc> } | null = null;
  private routingCache: { at: number; map: Map<string, DidRoutingDoc> } | null = null;
  private trunkCache = new Map<string, { at: number; forms: Map<string, string>; blocked: Set<string> }>();
  private readonly warned = new Set<string>();

  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
    /** True while SIP configuration changes are waiting to be applied (used for the `apply_required` state). */
    private readonly pendingChanges: () => Promise<boolean> = async () => false,
    private readonly log: (level: 'warn', msg: string) => void = () => undefined,
  ) {}

  private routes() {
    return this.store.col<DidRouteDoc>('did_routes');
  }
  private routingCol() {
    return this.store.col<DidRoutingDoc>('did_routing');
  }
  invalidate(): void {
    this.routeCache = null;
    this.routingCache = null;
    this.trunkCache.clear();
  }

  private async routeMap(): Promise<Map<string, DidRouteDoc>> {
    const t = Date.now();
    if (this.routeCache && t - this.routeCache.at < CACHE_MS) return this.routeCache.map;
    const map = new Map((await this.routes().find({}).toArray()).map((r) => [r._id, r]));
    this.routeCache = { at: t, map };
    return map;
  }

  private async routingMap(): Promise<Map<string, DidRoutingDoc>> {
    const t = Date.now();
    if (this.routingCache && t - this.routingCache.at < CACHE_MS) return this.routingCache.map;
    const map = new Map((await this.routingCol().find({}).toArray()).map((r) => [r._id, r]));
    this.routingCache = { at: t, map };
    return map;
  }

  /** True when the number's business hours say "closed" right now (no schedule = never closed). */
  private closedNow(rt: DidRoutingDoc | undefined): boolean {
    const sc = rt?.schedule;
    if (!sc) return false;
    return !isOpen(this.now(), sc.tz, sc.weekly, sc.holidays);
  }

  // ------------------------------------------------------------------------ run-time routing

  /** The E.164 number behind a dialed form on a trunk (cached 10 s), or null when the trunk has no such enabled number. */
  async resolveDid(trunkName: string, exten: string): Promise<string | null> {
    const t = Date.now();
    let c = this.trunkCache.get(trunkName);
    if (!c || t - c.at > CACHE_MS) {
      const trunk = await this.store.col<TrunkDoc>('sip_trunks').findOne({ name: trunkName });
      const forms = new Map<string, string>();
      const blocked = new Set<string>();
      if (trunk) {
        const dids = await this.store.col<DidDoc & { allocation_status?: string }>('did_numbers').find({ trunk_id: trunk._id, enabled: true }).toArray();
        for (const d of dids) for (const f of inboundForms(d._id)) if (!forms.has(f)) forms.set(f, d._id);
        for (const id of await this.blockedAmong(dids)) blocked.add(id);
      }
      c = { at: t, forms, blocked };
      this.trunkCache.set(trunkName, c);
    }
    return c.forms.get(exten) ?? (E164_STRICT.test(exten) ? (c.forms.get(exten) ?? null) : null);
  }

  /**
   * 0.9.0 (design D9): numbers that take no new inbound calls. Either the allocation status says so (release_pending, quarantined,
   * released, retired; documents without the field never match) or the number is assigned to a workstation that is not `active`
   * (suspended, archived, decommissioning, decommissioned), or its application is disabled. Cached with the trunk forms (10 s); every state change calls invalidate().
   */
  private async blockedAmong(dids: ReadonlyArray<{ _id: string; allocation_status?: string }>): Promise<string[]> {
    const out = new Set<string>();
    for (const d of dids) if (d.allocation_status && (DID_BLOCKED_ALLOCATION as readonly string[]).includes(d.allocation_status)) out.add(d._id);
    const rest = dids.filter((d) => !out.has(d._id)).map((d) => d._id);
    if (rest.length) {
      const allocs = await this.store.col<{ _id: string; tenant_id?: string | null; app_id?: string }>('did_allocations').find({ _id: { $in: rest } }, { projection: { tenant_id: 1, app_id: 1 } }).toArray();
      // A disabled (or errored) application takes no new inbound calls on its numbers: they never start its IVR flow or AI agent.
      const appIds = [...new Set(allocs.flatMap((a) => (a.app_id ? [a.app_id] : [])))];
      if (appIds.length) {
        const off = new Set((await this.store.col<{ _id: string }>('applications').find({ _id: { $in: appIds }, status: { $in: ['disabled', 'error'] } } as never, { projection: { _id: 1 } }).toArray()).map((x) => x._id));
        for (const a of allocs) if (a.app_id && off.has(a.app_id)) out.add(a._id);
      }
      const tenants = [...new Set(allocs.flatMap((a) => (a.tenant_id ? [a.tenant_id] : [])))];
      if (tenants.length) {
        const off = new Set((await this.store.col<{ tenant_id: string }>('external_workstations').find({ tenant_id: { $in: tenants }, status: { $ne: 'active' } }, { projection: { tenant_id: 1 } }).toArray()).map((w) => w.tenant_id));
        for (const a of allocs) if (a.tenant_id && off.has(a.tenant_id)) out.add(a._id);
      }
    }
    return [...out];
  }

  /** True when the number must not take a new inbound call (see blockedAmong). Unknown trunks and numbers are not blocked. */
  private async isBlocked(trunkName: string, did: string): Promise<boolean> {
    await this.resolveDid(trunkName, did); // fills the cache
    return this.trunkCache.get(trunkName)?.blocked.has(did) ?? false;
  }

  /** Phase 7 routing is used (null) unless the number routes to a published, unarchived flow or agent. */
  async decide(trunk: string | null, exten: string | null, isRunnable: (r: DidRouteDoc['target']) => Promise<boolean>): Promise<{ decision: RouteDecision | null; did: string | null }> {
    if (!trunk || !exten) return { decision: null, did: null };
    const did = await this.resolveDid(trunk, exten);
    if (!did) return { decision: null, did: null };
    if (await this.isBlocked(trunk, did)) return { decision: null, did }; // D9: a released / suspended number never starts a flow or an agent
    // DID business hours (ADR-95): while closed, the closed target wins over every other route. An IVR target is decided here;
    // an endpoint, voice account or reject target is carried out by the runtime through admission().
    const rt = (await this.routingMap()).get(did);
    if (rt && this.closedNow(rt)) {
      const ct = rt.schedule!.closed_target;
      if (ct.kind !== 'ivr') return { decision: null, did };
      if ((await this.resolveTarget(ct, did)) && (await isRunnable({ kind: 'ivr', flow_id: ct.flow_id }))) return { decision: { kind: 'ivr', flowId: ct.flow_id }, did };
      // Closed and the flow is unusable: refuse rather than ring the office outside business hours (the runtime rejects through admission()).
      this.log('warn', `closed-hours flow of ${did} is not published or is archived: refusing the call`);
      return { decision: null, did };
    }
    const r = (await this.routeMap()).get(did);
    if (!r) return { decision: null, did };
    if (r.app_id) {
      // A route belongs to the application that set it; once the number is released or given to someone else, it stops applying.
      const alloc = await this.store.col<{ _id: string; app_id: string }>('did_allocations').findOne({ _id: did });
      if (alloc?.app_id !== r.app_id) {
        this.log('warn', `route of ${did} belongs to an application that no longer holds the number: using the normal route`);
        return { decision: null, did };
      }
    }
    if (!(await isRunnable(r.target))) {
      if (!this.warned.has(did)) {
        this.warned.add(did);
        this.log('warn', `route of ${did} points to something that is not published or is archived: using the normal route`);
      }
      return { decision: null, did };
    }
    return { decision: r.target.kind === 'ivr' ? { kind: 'ivr', flowId: r.target.flow_id } : { kind: 'ai_agent', agentId: r.target.agent_id }, did };
  }

  /**
   * A stored target as something the runtime can act on, or null when it is gone, disabled or no longer allowed. The ownership rule of
   * the moment applies (not the one at save time): a number that was allocated to an application after the target was saved never
   * reaches a target of another owner.
   */
  private async resolveTarget(t: StoredTarget, did: string): Promise<ResolvedTarget | null> {
    if (t.kind === 'reject') return { kind: 'reject' };
    const alloc = await this.store.col<{ _id: string; app_id: string; tenant_id?: string | null }>('did_allocations').findOne({ _id: did });
    const allocApp = alloc?.app_id ?? null;
    const allocTenant = alloc?.tenant_id ?? null;
    if (t.kind === 'ivr') {
      const f = await this.store.col<{ _id: string; app_id: string | null }>('ivr_flows').findOne({ _id: t.flow_id }, { projection: { app_id: 1 } });
      return f && (allocApp === null || f.app_id === allocApp) ? { kind: 'ivr', flowId: t.flow_id } : null;
    }
    let endpointId: string | null = t.kind === 'endpoint' ? t.endpoint_id : null;
    if (t.kind === 'voice_account') {
      const va = await this.store.col<{ _id: string; app_id: string; endpoint_id: string; tenant_id?: string | null }>('voice_accounts').findOne({ _id: t.voice_account_id }, { projection: { app_id: 1, endpoint_id: 1, tenant_id: 1 } });
      if (!va || (allocApp !== null && va.app_id !== allocApp)) return null;
      // Tenant isolation: a number allocated to one tenant never rings an account of another tenant of the same application.
      if (allocTenant !== null && (va.tenant_id ?? null) !== allocTenant) return null;
      endpointId = va.endpoint_id;
    }
    if (!endpointId) return null;
    const ep = await this.store.col<{ _id: string; username: string; enabled: boolean; app_id?: string | null }>('sip_endpoints').findOne({ _id: endpointId, enabled: true }, { projection: { username: 1, enabled: 1, app_id: 1 } });
    return ep && (ep.app_id ?? null) === allocApp ? { kind: 'endpoint', username: ep.username } : null;
  }

  /**
   * Called by the call runtime before an inbound call is routed (controlled mode). Never throws: a failure means "continue" with the
   * normal route, so a database hiccup does not turn into a refusal.
   */
  async admission(q: { trunk: string; exten: string | null }): Promise<DidAdmission> {
    try {
      const did = await this.resolveDid(q.trunk, q.exten ?? '');
      if (!did) return { action: 'continue', did: null, afterSec: null };
      if (await this.isBlocked(q.trunk, did)) return { action: 'reject', did }; // D9: release pending / quarantined / retired, or the workstation is not active
      const rt = (await this.routingMap()).get(did);
      if (!rt) return { action: 'continue', did, afterSec: null };
      if (this.closedNow(rt)) {
        const ct = rt.schedule!.closed_target;
        if (ct.kind === 'ivr') {
          // decide() carries out a usable flow; an unusable one (gone, unpublished, archived, other owner) refuses the call instead of ringing the office.
          const f = await this.store.col<{ _id: string; published_version: number | null; archived_at: Date | null }>('ivr_flows').findOne({ _id: ct.flow_id }, { projection: { published_version: 1, archived_at: 1 } });
          if (f && !f.archived_at && f.published_version !== null && (await this.resolveTarget(ct, did))) return { action: 'continue', did, afterSec: null };
          this.log('warn', `closed-hours flow of ${did} is not usable: refusing the call`);
          return { action: 'reject', did };
        }
        const r = ct.kind === 'reject' ? ({ kind: 'reject' } as const) : await this.resolveTarget(ct, did);
        if (r?.kind === 'endpoint') return { action: 'endpoint', did, username: r.username };
        // Closed and the target is unusable (disabled or deleted): refuse rather than ring the office outside business hours.
        if (r === null) this.log('warn', `closed-hours target of ${did} is not available: refusing the call`);
        return { action: 'reject', did };
      }
      return { action: 'continue', did, afterSec: rt.fallback?.after_sec ?? null };
    } catch (err) {
      this.log('warn', `DID routing check failed, using the normal route: ${err instanceof Error ? err.message : String(err)}`);
      return { action: 'continue', did: null, afterSec: null };
    }
  }

  /** The fallback destination for a call whose primary destination was busy, did not answer or is offline; null = none configured. */
  async fallback(q: { trunk: string; exten: string | null; reason: FallbackReason }): Promise<ResolvedTarget | null> {
    try {
      const did = await this.resolveDid(q.trunk, q.exten ?? '');
      if (did && (await this.isBlocked(q.trunk, did))) return null;
      const fb = did ? (await this.routingMap()).get(did)?.fallback : null;
      if (!fb) return null;
      const t = q.reason === 'busy' ? fb.on_busy : q.reason === 'no_answer' ? fb.on_no_answer : fb.on_offline;
      return t ? await this.resolveTarget(t, did!) : null;
    } catch (err) {
      this.log('warn', `DID fallback lookup failed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  // ------------------------------------------------------------------------ owner: schedule and fallback per number

  private async appliedModeOwner(): Promise<'controlled' | 'direct'> {
    return this.appliedMode();
  }

  /** Rows for the panel: every number that has a schedule or a fallback, with whether the installed dialplan evaluates them. */
  async listRouting(): Promise<{
    mode: 'controlled' | 'direct';
    active: boolean;
    inactiveReason: string | null;
    items: { did: string; schedule: ReturnType<typeof scheduleView>; fallback: ReturnType<typeof fallbackView>; closedNow: boolean; updatedAt: string; updatedBy: string }[];
  }> {
    const [mode, rows] = await Promise.all([this.appliedModeOwner(), this.routingCol().find({}, { sort: { _id: 1 } }).toArray()]);
    return {
      mode,
      active: mode === 'controlled',
      inactiveReason: mode === 'controlled' ? null : 'The dialplan is in direct mode: calls go straight to the endpoint or trunk, so business hours and fallback are stored but not evaluated. Switch the call runtime to controlled mode and apply the configuration.',
      items: rows.map((r) => ({ did: r._id, schedule: scheduleView(r), fallback: fallbackView(r), closedNow: this.closedNow(r), updatedAt: r.updated_at.toISOString(), updatedBy: r.updated_by })),
    };
  }

  async getRouting(did: string) {
    if (!E164_STRICT.test(did)) throw new VoiceError('validation_failed', 'the number must be in E.164 format');
    const r = await this.routingCol().findOne({ _id: did });
    return { did, schedule: r ? scheduleView(r) : null, fallback: r ? fallbackView(r) : null, closedNow: r ? this.closedNow(r) : false };
  }

  /** The target must exist, be usable and respect the application allocation of the number. */
  private async checkOwnerTarget(did: string, t: DidTargetInput): Promise<void> {
    if (t.kind === 'reject') return;
    const alloc = await this.store.col<{ _id: string; app_id: string; tenant_id?: string | null }>('did_allocations').findOne({ _id: did });
    if (t.kind === 'ivr') {
      const f = await this.store.col<{ _id: string; app_id: string | null; published_version: number | null; archived_at: Date | null }>('ivr_flows').findOne({ _id: t.flowId });
      if (!f) throw new VoiceError('not_found', 'flow not found');
      if (f.archived_at || f.published_version === null) throw new VoiceError('flow_not_published', 'publish the flow before using it as a target');
      if (alloc && f.app_id !== alloc.app_id) throw new VoiceError('target_not_allowed', 'the flow belongs to another application than this number');
      return;
    }
    let endpointId = t.kind === 'endpoint' ? t.endpointId : null;
    if (t.kind === 'voice_account') {
      const va = await this.store.col<{ _id: string; app_id: string; endpoint_id: string }>('voice_accounts').findOne({ _id: t.voiceAccountId });
      if (!va) throw new VoiceError('not_found', 'voice account not found');
      if (alloc && va.app_id !== alloc.app_id) throw new VoiceError('target_not_allowed', 'the voice account belongs to another application than this number');
      if (alloc?.tenant_id && (va as { tenant_id?: string | null }).tenant_id !== alloc.tenant_id) throw new VoiceError('target_not_allowed', 'the voice account belongs to another tenant than this number');
      endpointId = va.endpoint_id;
    }
    const ep = await this.store.col<{ _id: string; enabled: boolean; app_id?: string | null }>('sip_endpoints').findOne({ _id: endpointId! });
    if (!ep) throw new VoiceError('not_found', 'endpoint not found');
    if (!ep.enabled) throw new VoiceError('target_not_allowed', 'the endpoint is disabled');
    if ((ep.app_id ?? null) !== (alloc?.app_id ?? null)) throw new VoiceError('target_not_allowed', 'an endpoint may only be used for a number of the same application (or both unallocated)');
  }

  private async ownedDid(did: string): Promise<DidDoc> {
    if (!E164_STRICT.test(did)) throw new VoiceError('validation_failed', 'the number must be in E.164 format');
    const d = await this.store.col<DidDoc>('did_numbers').findOne({ _id: did });
    if (!d) throw new VoiceError('not_found', 'number not found');
    return d;
  }

  private async audited(action: string, did: string, actorId: string, meta: Meta, details: Record<string, unknown>) {
    await this.audit.append({ actorType: 'owner', actorId, action, targetType: 'did', targetId: did, result: 'success', ip: meta.ip, requestId: meta.requestId, details });
  }

  async setSchedule(did: string, raw: unknown, actorId: string, meta: Meta = {}) {
    await this.ownedDid(did);
    const p = DidScheduleInput.safeParse(raw);
    if (!p.success) throw new VoiceError('validation_failed', p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    await this.checkOwnerTarget(did, p.data.closedTarget);
    const schedule = { tz: p.data.tz, weekly: p.data.weekly, holidays: [...new Set(p.data.holidays)].sort(), closed_target: toStored(p.data.closedTarget) };
    await this.routingCol().updateOne({ _id: did }, { $set: { schedule, updated_at: this.now(), updated_by: actorId }, $setOnInsert: { fallback: null } }, { upsert: true });
    this.invalidate();
    await this.audited('sip.did.schedule_set', did, actorId, meta, { tz: schedule.tz, windows: schedule.weekly.length, holidays: schedule.holidays.length, closedTarget: p.data.closedTarget.kind });
    return this.getRouting(did);
  }

  async clearSchedule(did: string, actorId: string, meta: Meta = {}) {
    await this.ownedDid(did);
    const r = await this.routingCol().findOne({ _id: did });
    if (!r?.schedule) throw new VoiceError('not_found', 'this number has no business hours');
    await this.storeAfterClear(did, { ...r, schedule: null }, actorId);
    await this.audited('sip.did.schedule_cleared', did, actorId, meta, {});
    return this.getRouting(did);
  }

  async setFallback(did: string, raw: unknown, actorId: string, meta: Meta = {}) {
    await this.ownedDid(did);
    const p = DidFallbackInput.safeParse(raw);
    if (!p.success) throw new VoiceError('validation_failed', p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    for (const t of [p.data.onBusy, p.data.onNoAnswer, p.data.onOffline]) if (t) await this.checkOwnerTarget(did, t);
    const fallback = {
      after_sec: p.data.afterSec,
      on_busy: p.data.onBusy ? toStored(p.data.onBusy) : null,
      on_no_answer: p.data.onNoAnswer ? toStored(p.data.onNoAnswer) : null,
      on_offline: p.data.onOffline ? toStored(p.data.onOffline) : null,
    };
    await this.routingCol().updateOne({ _id: did }, { $set: { fallback, updated_at: this.now(), updated_by: actorId }, $setOnInsert: { schedule: null } }, { upsert: true });
    this.invalidate();
    await this.audited('sip.did.fallback_set', did, actorId, meta, { afterSec: fallback.after_sec, onBusy: fallback.on_busy?.kind ?? null, onNoAnswer: fallback.on_no_answer?.kind ?? null, onOffline: fallback.on_offline?.kind ?? null });
    return this.getRouting(did);
  }

  async clearFallback(did: string, actorId: string, meta: Meta = {}) {
    await this.ownedDid(did);
    const r = await this.routingCol().findOne({ _id: did });
    if (!r?.fallback) throw new VoiceError('not_found', 'this number has no fallback');
    await this.storeAfterClear(did, { ...r, fallback: null }, actorId);
    await this.audited('sip.did.fallback_cleared', did, actorId, meta, {});
    return this.getRouting(did);
  }

  /** Writes the document back, or removes it when neither part is left. */
  private async storeAfterClear(did: string, next: DidRoutingDoc, actorId: string): Promise<void> {
    if (!next.schedule && !next.fallback) await this.routingCol().deleteOne({ _id: did });
    else await this.routingCol().updateOne({ _id: did }, { $set: { schedule: next.schedule, fallback: next.fallback, updated_at: this.now(), updated_by: actorId } });
    this.invalidate();
  }

  /** Numbers whose rendered dialplan must reach the call runtime even without an endpoint (they have business hours). */
  async scheduledDids(): Promise<Set<string>> {
    return new Set((await this.routingCol().find({ schedule: { $ne: null } }, { projection: { _id: 1 } }).toArray()).map((r) => r._id));
  }

  // ------------------------------------------------------------------------ owner and application views

  private async appliedMode(): Promise<'controlled' | 'direct'> {
    const col = this.store.col<{ _id: string; value: unknown }>('server_settings');
    // The installed dialplan decides; before the first apply, the configured mode (default controlled) is what an apply will install.
    const v = (await col.findOne({ _id: 'calls.applied_runtime_mode' }))?.value ?? (await col.findOne({ _id: 'calls.runtime_mode' }))?.value;
    return v === 'direct' ? 'direct' : 'controlled';
  }

  async list(scope: FlowScope): Promise<DidRouteView[]> {
    let dids = await this.store.col<DidDoc>('did_numbers').find({ enabled: true }, { sort: { _id: 1 } }).toArray();
    const alloc = new Map((await this.store.col<{ _id: string; app_id: string }>('did_allocations').find({}).toArray()).map((a) => [a._id, a.app_id]));
    if (scope.kind === 'app') dids = dids.filter((d) => alloc.get(d._id) === scope.appId);
    const [trunks, eps, routes, mode, pending] = await Promise.all([
      this.store.col<TrunkDoc>('sip_trunks').find({}).toArray(),
      this.store.col<{ _id: string; username: string }>('sip_endpoints').find({}, { projection: { username: 1 } }).toArray(),
      this.routeMap(),
      this.appliedMode(),
      this.pendingChanges().catch(() => false),
    ]);
    const trunkName = new Map(trunks.map((t) => [t._id, t.name]));
    const epName = new Map(eps.map((e) => [e._id, e.username]));
    const flowIds = [...new Set([...routes.values()].flatMap((r) => (r.target.kind === 'ivr' ? [r.target.flow_id] : [])))];
    const agentIds = [...new Set([...routes.values()].flatMap((r) => (r.target.kind === 'ai_agent' ? [r.target.agent_id] : [])))];
    const [flows, agents] = await Promise.all([
      flowIds.length ? this.store.col<{ _id: string; name: string; published_version: number | null }>('ivr_flows').find({ _id: { $in: flowIds } }).toArray() : [],
      agentIds.length ? this.store.col<{ _id: string; name: string; published_version: number | null }>('ai_agents').find({ _id: { $in: agentIds } }).toArray() : [],
    ]);
    const flowBy = new Map(flows.map((f) => [f._id, f]));
    const agentBy = new Map(agents.map((a) => [a._id, a]));
    return dids.map((d) => {
      const r = routes.get(d._id);
      const endpoint = d.route_endpoint_id ? (epName.get(d.route_endpoint_id) ?? null) : null;
      let target: DidRouteView['target'] = null;
      if (r?.target.kind === 'ivr') {
        const f = flowBy.get(r.target.flow_id);
        target = { kind: 'ivr', flowId: r.target.flow_id, flowName: f?.name ?? '(deleted)', publishedVersion: f?.published_version ?? null };
      } else if (r?.target.kind === 'ai_agent') {
        const a = agentBy.get(r.target.agent_id);
        target = { kind: 'ai_agent', agentId: r.target.agent_id, agentName: a?.name ?? '(deleted)', publishedVersion: a?.published_version ?? null };
      }
      let effective: DidRouteView['effective'];
      if (!r) effective = endpoint ? 'endpoint' : 'unrouted';
      else if (mode === 'direct') effective = 'inactive_direct_mode';
      else if (endpoint) effective = 'managed';
      else effective = pending ? 'apply_required' : 'managed';
      return { did: d._id, label: d.label, trunk: trunkName.get(d.trunk_id) ?? '', endpoint, appId: alloc.get(d._id) ?? null, target, effective };
    });
  }

  // ------------------------------------------------------------------------ changes

  private async checkTarget(scope: FlowScope, did: DidDoc, allocApp: string | null, allocTenant: string | null, target: RouteTargetInput): Promise<void> {
    if (target.kind === 'ivr') {
      const f = await this.store.col<{ _id: string; app_id: string | null; tenant_id: string | null; published_version: number | null; archived_at: Date | null }>('ivr_flows').findOne({ _id: target.flowId });
      if (!f || (scope.kind === 'app' && f.app_id !== scope.appId)) throw new VoiceError('not_found', 'flow not found');
      if (f.archived_at || f.published_version === null) throw new VoiceError('flow_not_published', 'publish the flow before routing a number to it');
      if (scope.kind === 'app' && allocTenant && f.tenant_id && f.tenant_id !== allocTenant) throw new VoiceError('target_not_allowed', 'the flow belongs to another tenant than this number');
      void did;
      void allocApp;
      return;
    }
    const a = await this.store.col<{ _id: string; kind: string; app_id: string | null; published_version: number | null; archived_at: Date | null; tenant_id: string | null }>('ai_agents').findOne({ _id: target.agentId });
    if (!a || a.kind !== 'voice_agent') throw new VoiceError('not_found', 'agent not found');
    if (scope.kind === 'app') {
      const pol = await this.store.col<{ _id: string; enabled: boolean; allowed_agent_ids: string[] }>('app_ai_policies').findOne({ _id: scope.appId });
      const own = a.app_id === scope.appId;
      if (!own && !(pol?.enabled && pol.allowed_agent_ids.includes(a._id))) throw new VoiceError('not_found', 'agent not found');
      if (allocTenant && a.tenant_id && a.tenant_id !== allocTenant) throw new VoiceError('target_not_allowed', 'the agent belongs to another tenant than this number');
    }
    if (a.archived_at || a.published_version === null) throw new VoiceError('flow_not_published', 'publish the AI agent before routing a number to it');
  }

  async set(did: string, scope: FlowScope, target: RouteTargetInput, actor: Actor, meta: Meta = {}): Promise<DidRouteView> {
    if (!E164_STRICT.test(did)) throw new VoiceError('validation_failed', 'the number must be in E.164 format');
    const d = await this.store.col<DidDoc>('did_numbers').findOne({ _id: did, enabled: true });
    const alloc = await this.store.col<{ _id: string; app_id: string; tenant_id: string | null }>('did_allocations').findOne({ _id: did });
    if (!d || (scope.kind === 'app' && alloc?.app_id !== scope.appId)) throw new VoiceError('not_found', 'number not found');
    await this.checkTarget(scope, d, alloc?.app_id ?? null, alloc?.tenant_id ?? null, target);
    await this.routes().updateOne(
      { _id: did },
      {
        $set: {
          target: target.kind === 'ivr' ? { kind: 'ivr', flow_id: target.flowId } : { kind: 'ai_agent', agent_id: target.agentId },
          app_id: scope.kind === 'app' ? scope.appId : (alloc?.app_id ?? null),
          updated_at: this.now(),
          updated_by: actor.id,
        },
      },
      { upsert: true },
    );
    this.invalidate();
    await this.audit.append({
      actorType: auditType(actor),
      actorId: actor.id,
      action: 'ivr.did_route.set',
      targetType: 'did',
      targetId: did,
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { targetKind: target.kind, target: target.kind === 'ivr' ? target.flowId : target.agentId },
    });
    return (await this.list(scope)).find((v) => v.did === did)!;
  }

  async clear(did: string, scope: FlowScope, actor: Actor, meta: Meta = {}): Promise<void> {
    const alloc = await this.store.col<{ _id: string; app_id: string }>('did_allocations').findOne({ _id: did });
    const r = await this.routes().findOne({ _id: did });
    if (!r || (scope.kind === 'app' && (alloc?.app_id !== scope.appId || r.app_id !== scope.appId))) throw new VoiceError('not_found', 'route not found');
    await this.routes().deleteOne({ _id: did });
    this.invalidate();
    await this.audit.append({ actorType: auditType(actor), actorId: actor.id, action: 'ivr.did_route.cleared', targetType: 'did', targetId: did, result: 'success', ip: meta.ip, requestId: meta.requestId, details: {} });
  }
}

function scheduleView(r: DidRoutingDoc) {
  return r.schedule ? { tz: r.schedule.tz, weekly: r.schedule.weekly, holidays: r.schedule.holidays, closedTarget: fromStored(r.schedule.closed_target) } : null;
}
function fallbackView(r: DidRoutingDoc) {
  const f = r.fallback;
  return f ? { afterSec: f.after_sec, onBusy: f.on_busy ? fromStored(f.on_busy) : null, onNoAnswer: f.on_no_answer ? fromStored(f.on_no_answer) : null, onOffline: f.on_offline ? fromStored(f.on_offline) : null } : null;
}
