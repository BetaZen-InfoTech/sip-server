import { randomUUID } from 'node:crypto';
import type { RequestMeta } from '../apps/application.service';
import { bizenlyWorkstations } from '../apps/bizenly';
import type { PublicEventType } from '../apps/contracts';
import type { Tx } from '../database/mongo';
import { ApiError } from '../http/http-support';
import type { BzDidView, BzHealthCheckView } from '../public-api/bizenly-int-contract';
import type { TrunkDoc } from '../telephony/sip.service';
import { countLiveCalls } from './did-common';
import { classifyHealth, HEALTH_WINDOW_MS, PROVIDER_REJECTION_CAUSES, type CallFailure, type ConfigMismatch, type HealthEvidence, type TrunkLive } from './did-health-classify';
import type { BizenlyDeps } from './deps';
import { publishSipEndpointChanges } from './sip-endpoint-feed';
import {
  ALLOCATION_TRANSITIONS,
  canTransition,
  DID_BLOCKED_ALLOCATION,
  didAssignable,
  nextVersion,
  TERMINAL_OPERATION_STATES,
  type BzDidAllocationDoc,
  type BzDidDoc,
  type DidAssignmentHistoryDoc,
  type DidHealth,
  type DidHealthCheckDoc,
  type DidReleaseJobDoc,
  type ExternalWorkstationDoc,
  type HealthCheckSource,
  type ProviderStatus,
  type ReplaceDidInput,
  type ResourceOperationDoc,
} from './model';
import type { Actor, BzScope, DidHealthService, OperationAccepted, UnhealthyDidRow } from './ports';

/**
 * D10 DID health, verification and replacement.
 *
 *  - evidence collectors (provider status, trunk enabled + live state, call outcomes of `call_sessions`, configuration and
 *    mapping mismatches, workstation entitlement, unauthorised caller id) feed the pure classifier in did-health-classify.ts
 *  - `evaluate` stores the verdict on `did_numbers.health` (+ `operational_status`), writes a `did_health_checks` row for
 *    manual checks and for every health change, and emits did.degraded / did.invalid / did.restored exactly once per change
 *    (compare-and-set on the DID version inside the transaction)
 *  - `replace` is a resumable resource operation (`did_replace`): select -> assign -> copy_routing -> release_old -> complete.
 *    Every step records itself on the operation and re-checks the real state, so a crash is resumed by `tick()`.
 * Nothing here places a call. Trunk identity is never put in a check detail, reason, event or view.
 */

const LIVE_TTL_MS = 15_000;
const SUCCESS_TOUCH_MS = 10 * 60_000;
const REPLACE_STEPS = ['select', 'assign', 'copy_routing', 'release_old', 'complete'];
const OPEN_OP_STATES = ['pending', 'running', 'waiting'];

interface Selection {
  /** old number */
  f: string;
  /** new number */
  t: string;
  /** new did id */
  tid: string;
  /** active calls policy */
  a: 'wait' | 'terminate';
  /** reason (clipped) */
  r?: string;
}

interface Live {
  at: number;
  /** trunk name -> state */
  states: Map<string, TrunkLive>;
  reachable: boolean;
}

interface RunOptions {
  live?: Live;
  /** A successful call the hook knows about but call_sessions may not show yet. */
  extraSuccessAt?: Date;
  /** Manual checks do not judge on past call traffic (that is how a passing verify restores). */
  ignoreCalls?: boolean;
  askedBy?: string | null;
  actor?: Actor;
  meta?: RequestMeta;
}

const OK_HEALTH: DidHealth = { state: 'ok', failure_class: null, failure_reason: null, since: null };

export class DidHealthChecks implements DidHealthService {
  private running = false;
  private liveCache: Live | null = null;
  private readonly advancing = new Set<string>();
  private readonly touched = new Map<string, number>();

  constructor(private readonly d: BizenlyDeps) {}

  // ------------------------------------------------------------------------------------------------ collections

  private dids() {
    return this.d.store.col<BzDidDoc>('did_numbers');
  }
  private allocations() {
    return this.d.store.col<BzDidAllocationDoc>('did_allocations');
  }
  private checks() {
    return this.d.store.col<DidHealthCheckDoc>('did_health_checks');
  }
  private workstations() {
    return this.d.store.col<ExternalWorkstationDoc>('external_workstations');
  }
  private ops() {
    return this.d.store.col<ResourceOperationDoc>('resource_operations');
  }
  private history() {
    return this.d.store.col<DidAssignmentHistoryDoc>('did_assignment_history');
  }

  // ------------------------------------------------------------------------------------------------ evidence

  private async live(): Promise<Live> {
    const t = this.d.now().getTime();
    if (this.liveCache && t - this.liveCache.at < LIVE_TTL_MS) return this.liveCache;
    const states = new Map<string, TrunkLive>();
    let reachable = false;
    try {
      const r = await this.d.sip.liveStatus();
      reachable = r.reachable;
      for (const e of r.endpoints) {
        if (!e.resource.startsWith('trunk-')) continue;
        const s = e.state.toLowerCase();
        states.set(e.resource.slice('trunk-'.length), s === 'online' ? 'up' : s === 'offline' ? 'down' : 'unknown');
      }
    } catch {
      reachable = false;
    }
    this.liveCache = { at: t, states, reachable };
    return this.liveCache;
  }

  private async configMismatch(doc: BzDidDoc, alloc: BzDidAllocationDoc | null): Promise<{ kind: ConfigMismatch; detail: string } | null> {
    // unauthorised caller id: an endpoint presents this DID but is not (tenant) allocated to it
    const eps = await this.d.store
      .col<{ _id: string; app_id?: string | null }>('sip_endpoints')
      .find({ outbound_did: doc._id }, { projection: { _id: 1, app_id: 1 }, limit: 200 })
      .toArray();
    if (eps.length > 0) {
      const foreign = eps.some((e) => (alloc ? !!e.app_id && e.app_id !== alloc.app_id : !!e.app_id));
      if (foreign) return { kind: 'unauthorised_caller_id', detail: 'an account of another application presents this number as its caller id' };
      if (alloc?.tenant_id) {
        const accounts = await this.d.store
          .col<{ _id: string; tenant_id: string }>('voice_accounts')
          .find({ endpoint_id: { $in: eps.map((e) => e._id) }, app_id: alloc.app_id }, { projection: { tenant_id: 1 } })
          .toArray();
        if (accounts.some((a) => a.tenant_id !== alloc.tenant_id)) {
          return { kind: 'unauthorised_caller_id', detail: 'an account of another workstation presents this number as its caller id' };
        }
      }
    }
    // workstation mapping: the tenant the number is allocated to must still exist and be mapped
    if (alloc?.tenant_id) {
      const tenant = await this.d.store.col<{ _id: string; app_id: string; external_ref: string; workstation_id?: string | null }>('tenants').findOne({ _id: alloc.tenant_id });
      if (!tenant || tenant.app_id !== alloc.app_id) return { kind: 'workstation_mapping_mismatch', detail: 'the workstation this number is assigned to no longer exists' };
      const app = await this.d.store.col<{ _id: string; kind: string; mapping: Record<string, unknown> }>('applications').findOne({ _id: alloc.app_id });
      if (app && app.kind === 'bizenly') {
        const ws = tenant.workstation_id ?? tenant.external_ref;
        if (!bizenlyWorkstations(app.mapping ?? {}).has(ws)) return { kind: 'workstation_mapping_mismatch', detail: 'the workstation this number is assigned to is no longer mapped to the application' };
      }
    }
    return null;
  }

  private async gather(doc: BzDidDoc, o: RunOptions): Promise<{ evidence: HealthEvidence; alloc: BzDidAllocationDoc | null; trunk: TrunkDoc | null }> {
    const now = this.d.now();
    const [alloc, trunk] = await Promise.all([
      this.allocations().findOne({ _id: doc._id }),
      this.d.store.col<TrunkDoc>('sip_trunks').findOne({ _id: doc.trunk_id }),
    ]);
    const live = o.live ?? (await this.live());
    let trunkLive: TrunkLive = 'unknown';
    if (trunk && trunk.enabled && live.reachable && trunk.operator !== 'meta') trunkLive = live.states.get(trunk.name) ?? 'unknown';

    let entitlementExpired = false;
    if (alloc?.tenant_id) {
      const ws = await this.workstations().findOne({ app_id: alloc.app_id, tenant_id: alloc.tenant_id }, { projection: { status: 1 } });
      entitlementExpired = !!ws && ws.status !== 'active';
    }
    const mismatch = await this.configMismatch(doc, alloc);

    // call outcomes: the window starts after the last passing manual check (a restore is a fresh start)
    let from = now.getTime() - HEALTH_WINDOW_MS;
    const baseline = await this.checks().findOne({ did: doc._id, source: { $in: ['owner', 'application'] }, 'result.state': 'ok' }, { sort: { at: -1 }, projection: { at: 1 } });
    if (baseline) from = Math.max(from, baseline.at.getTime());
    const failures: CallFailure[] = [];
    let lastSuccessAt: Date | null = doc.last_success_at ?? null;
    {
      const sessions = await this.d.store
        .col<{ _id: string; created_at: Date; answered_at: Date | null; ended_at: Date | null; hangup_cause: number | null; state: string; end_reason?: string | null; hangup_text?: string | null }>('call_sessions')
        .find({ did: doc._id, created_at: { $gte: new Date(from) } }, { projection: { created_at: 1, answered_at: 1, ended_at: 1, hangup_cause: 1, state: 1, end_reason: 1, hangup_text: 1 }, sort: { created_at: -1 }, limit: 1000 })
        .toArray();
      for (const s of sessions) {
        if (s.answered_at) {
          if (!lastSuccessAt || s.answered_at.getTime() > lastSuccessAt.getTime()) lastSuccessAt = s.answered_at;
        } else if (isOperatorFailure(s)) {
          failures.push({ callId: s._id, at: s.ended_at ?? s.created_at, cause: s.hangup_cause });
        }
      }
    }
    if (o.extraSuccessAt && (!lastSuccessAt || o.extraSuccessAt.getTime() > lastSuccessAt.getTime())) lastSuccessAt = o.extraSuccessAt;

    const blocked = (DID_BLOCKED_ALLOCATION as readonly string[]).includes(doc.allocation_status ?? 'available');
    const evidence: HealthEvidence = {
      now,
      enabled: doc.enabled,
      providerStatus: doc.provider_status ?? 'unknown',
      trunk: { exists: !!trunk, enabled: !!trunk?.enabled, live: trunkLive },
      entitlementExpired,
      configMismatch: mismatch,
      failures: o.ignoreCalls ? [] : failures,
      lastSuccessAt,
      takesCalls: !blocked,
    };
    return { evidence, alloc, trunk };
  }

  // ------------------------------------------------------------------------------------------------ evaluate

  async evaluate(number: string, source: HealthCheckSource, appId: string | null = null): Promise<DidHealthCheckDoc> {
    return this.run(number, source, { askedBy: appId, ignoreCalls: source !== 'system' });
  }

  private async run(number: string, source: HealthCheckSource, o: RunOptions): Promise<DidHealthCheckDoc> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const doc = await this.dids().findOne({ _id: number });
      if (!doc) throw new ApiError(404, 'not_found', 'DID not found');
      const { evidence, alloc } = await this.gather(doc, o);
      const verdict = classifyHealth(evidence);
      // The owner's maintenance flag is not the health tick's to lift: the status stays `maintenance` while the flag is set.
      if (doc.owner_maintenance === true) verdict.operational = 'maintenance';
      const now = this.d.now();
      const prev: DidHealth = doc.health ?? OK_HEALTH;
      const stateChanged = prev.state !== verdict.state;
      const classChanged = prev.failure_class !== verdict.failureClass || prev.failure_reason !== verdict.failureReason;
      const health: DidHealth = {
        state: verdict.state,
        failure_class: verdict.failureClass,
        failure_reason: verdict.failureReason,
        since: stateChanged || classChanged ? now : prev.since,
      };
      const manual = source !== 'system';
      const operationalChanged = (doc.operational_status ?? 'unknown') !== verdict.operational;
      const successChanged = evidence.lastSuccessAt !== null && evidence.lastSuccessAt.getTime() !== (doc.last_success_at?.getTime() ?? -1);
      const dirty = stateChanged || classChanged || operationalChanged || successChanged || manual;
      const check: DidHealthCheckDoc = {
        _id: randomUUID(),
        did: doc._id,
        did_id: doc.did_id ?? null,
        at: now,
        source,
        app_id: o.askedBy ?? null,
        result: health,
        operational_status: verdict.operational,
        checks: verdict.checks,
      };
      if (!dirty) return check;

      const version = nextVersion(doc.version);
      const set: Record<string, unknown> = {
        health,
        operational_status: verdict.operational,
        updated_at: now,
        version,
        ...(operationalChanged ? { operational_status_at: now } : {}),
        ...(manual ? { last_verified_at: now } : {}),
        ...(successChanged ? { last_success_at: evidence.lastSuccessAt } : {}),
      };
      const merged = { ...doc, ...set } as BzDidDoc;
      const appId = alloc?.app_id ?? null;
      const view: BzDidView | null = appId ? await this.d.services().didInventory.view(merged, { appId }) : null;
      const ws = alloc?.tenant_id && appId ? await this.workstations().findOne({ app_id: appId, tenant_id: alloc.tenant_id }, { projection: { workstation_id: 1, agency_id: 1 } }) : null;
      const eventType: PublicEventType | null = stateChanged ? (verdict.state === 'invalid' ? 'did.invalid' : verdict.state === 'degraded' ? 'did.degraded' : 'did.restored') : null;

      const done = await this.d.store.transaction(async (tx) => {
        const cas = doc.version === undefined ? { _id: number, version: { $exists: false } } : { _id: number, version: doc.version };
        const res = await this.dids().updateOne(cas as never, { $set: set as never }, { session: tx });
        if (res.matchedCount !== 1) return false;
        if (manual || stateChanged || classChanged) await this.checks().insertOne(check, { session: tx });
        if (appId) {
          await this.d.emitter.emit(tx, {
            appId,
            tenantId: alloc?.tenant_id ?? null,
            workstationId: ws?.workstation_id ?? null,
            agencyId: ws?.agency_id ?? null,
            resource: { type: 'did', id: doc.did_id ?? doc._id, version },
            op: 'upsert',
            view: view as unknown as Record<string, unknown>,
            ...(eventType
              ? {
                  event: {
                    type: eventType,
                    data: {
                      didId: doc.did_id ?? null,
                      number: doc._id,
                      previousState: prev.state,
                      health: { state: health.state, failureClass: health.failure_class, failureReason: health.failure_reason, since: health.since ? health.since.toISOString() : null },
                      operationalStatus: verdict.operational,
                    },
                    dedupeKey: `${eventType}:${doc._id}:${version}`,
                  },
                }
              : {}),
          });
        }
        if (stateChanged) {
          await this.d.audit.append(
            {
              actorType: o.actor?.type ?? 'system',
              actorId: o.actor?.id ?? 'did-health',
              action: `did.health.${verdict.state === 'ok' ? 'restored' : verdict.state}`,
              targetType: 'did_number',
              targetId: doc._id,
              result: 'success',
              ip: o.meta?.ip ?? null,
              requestId: o.meta?.requestId ?? null,
              details: { from: prev.state, to: verdict.state, failureClass: verdict.failureClass, source, appId },
            },
            tx,
          );
        }
        return true;
      });
      if (done) {
        if (appId) this.d.emitter.nudge(appId);
        this.d.didRoutes.invalidate();
        return check;
      }
      // the DID changed under us: re-read and decide again
    }
    throw new ApiError(409, 'conflict', 'the DID changed concurrently, retry');
  }

  /** Runtime hook: a finished call. Only a successful call acts (recovery); failures are picked up from call_sessions by the tick. */
  async recordCallOutcome(input: { number: string; ok: boolean; cause: string | null; at: Date }): Promise<void> {
    if (!input.ok) return;
    const last = this.touched.get(input.number) ?? 0;
    const doc = await this.dids().findOne({ _id: input.number }, { projection: { health: 1 } });
    if (!doc) return;
    const needs = (doc.health?.state ?? 'ok') !== 'ok';
    const t = this.d.now().getTime();
    if (!needs && t - last < SUCCESS_TOUCH_MS) return;
    this.touched.set(input.number, t);
    if (this.touched.size > 5000) this.touched.clear();
    await this.run(input.number, 'system', { extraSuccessAt: input.at }).catch((err) => this.d.log('warn', `did health hook failed: ${err instanceof Error ? err.message : 'error'}`));
  }

  // ------------------------------------------------------------------------------------------------ verify

  async verify(scope: BzScope, didId: string): Promise<BzHealthCheckView> {
    const { did, allocation } = await this.d.access.didInScope(scope, didId);
    if (!allocation) throw new ApiError(409, 'did_not_assigned', 'the number is not assigned to this application');
    const source: HealthCheckSource = scope.actor.type === 'owner' ? 'owner' : scope.actor.type === 'application' ? 'application' : 'system';
    const row = await this.run(did._id, source, { askedBy: scope.appId, ignoreCalls: true, actor: scope.actor, meta: scope.meta });
    return {
      didId: did.did_id ?? did._id,
      number: did._id,
      at: row.at.toISOString(),
      result: { state: row.result.state, failureClass: row.result.failure_class, failureReason: row.result.failure_reason, since: row.result.since ? row.result.since.toISOString() : null },
      operationalStatus: row.operational_status,
      checks: row.checks,
    };
  }

  async ownerSetProviderStatus(number: string, status: ProviderStatus, actor: Actor, meta: RequestMeta, reason?: string | null): Promise<BzDidDoc> {
    const doc = await this.dids().findOne({ _id: number });
    if (!doc) throw new ApiError(404, 'not_found', 'DID not found');
    const now = this.d.now();
    const set = { provider_status: status, provider_status_source: 'owner' as const, provider_status_at: now, updated_at: now, version: nextVersion(doc.version) };
    const cas = doc.version === undefined ? { _id: number, version: { $exists: false } } : { _id: number, version: doc.version };
    await this.d.store.transaction(async (tx) => {
      const res = await this.dids().updateOne(cas as never, { $set: set }, { session: tx });
      if (res.matchedCount !== 1) throw new ApiError(409, 'version_conflict', 'the DID changed concurrently, retry');
      await this.d.audit.append(
        {
          actorType: actor.type,
          actorId: actor.id,
          action: 'did.provider_status.set',
          targetType: 'did_number',
          targetId: number,
          result: 'success',
          ip: meta.ip ?? null,
          requestId: meta.requestId ?? null,
          details: { from: doc.provider_status ?? 'unknown', to: status, ...(reason ? { reason: String(reason).slice(0, 200) } : {}) },
        },
        tx,
      );
    });
    this.d.didRoutes.invalidate();
    // owner action: a fresh judgement of the infrastructure facts (provider status first); old call traffic is not re-judged
    await this.run(number, 'owner', { ignoreCalls: true, actor, meta });
    return (await this.dids().findOne({ _id: number })) as BzDidDoc;
  }

  // ------------------------------------------------------------------------------------------------ tick

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      this.liveCache = null;
      const live = await this.live();
      const numbers = await this.dids()
        .find({ allocation_status: { $nin: ['retired', 'released'] } }, { projection: { _id: 1 }, sort: { _id: 1 } })
        .toArray();
      for (const n of numbers) {
        try {
          await this.run(n._id, 'system', { live });
        } catch (err) {
          this.d.log('warn', `did health evaluation failed: ${err instanceof Error ? err.message : 'error'}`);
        }
      }
      const open = await this.ops().find({ kind: 'did_replace', state: { $in: OPEN_OP_STATES as never } }, { projection: { _id: 1 } }).toArray();
      for (const op of open) await this.advanceReplace(op._id).catch((err) => this.d.log('warn', `did replacement resume failed: ${err instanceof Error ? err.message : 'error'}`));
    } finally {
      this.running = false;
    }
  }

  async listUnhealthy(filter: { appId?: string; state?: 'degraded' | 'invalid'; limit?: number } = {}): Promise<UnhealthyDidRow[]> {
    const limit = Math.min(Math.max(filter.limit ?? 200, 1), 500);
    const rows = await this.dids()
      .find({ 'health.state': filter.state ?? { $in: ['degraded', 'invalid'] } } as never, { sort: { 'health.since': -1 }, limit: limit * 2 })
      .toArray();
    const allocs = await this.allocations()
      .find({ _id: { $in: rows.map((r) => r._id) } })
      .toArray();
    const byNum = new Map(allocs.map((a) => [a._id, a]));
    const wsRows = await this.workstations()
      .find({ tenant_id: { $in: allocs.map((a) => a.tenant_id).filter((t): t is string => !!t) } }, { projection: { app_id: 1, tenant_id: 1, workstation_id: 1, agency_id: 1 } })
      .toArray();
    const ws = new Map(wsRows.map((w) => [`${w.app_id}:${w.tenant_id}`, w]));
    const out: UnhealthyDidRow[] = [];
    for (const r of rows) {
      const a = byNum.get(r._id) ?? null;
      if (filter.appId && a?.app_id !== filter.appId) continue;
      const w = a?.tenant_id ? ws.get(`${a.app_id}:${a.tenant_id}`) : undefined;
      const h = r.health!;
      out.push({
        didId: r.did_id ?? null,
        number: r._id,
        state: h.state as 'degraded' | 'invalid',
        failureClass: h.failure_class,
        failureReason: h.failure_reason,
        since: h.since ? h.since.toISOString() : null,
        operationalStatus: r.operational_status ?? 'unknown',
        providerStatus: r.provider_status ?? 'unknown',
        appId: a?.app_id ?? null,
        tenantId: a?.tenant_id ?? null,
        workstationId: w?.workstation_id ?? null,
        agencyId: w?.agency_id ?? null,
      });
      if (out.length >= limit) break;
    }
    return out;
  }

  // ------------------------------------------------------------------------------------------------ recommend

  private async requireSelfService(scope: BzScope): Promise<void> {
    if (scope.actor.type !== 'application') return;
    const ent = await this.d.entitlements.cached(scope.appId);
    if (!ent.did_self_service) throw new ApiError(403, 'self_service_disabled', 'number self-service is not enabled for this application');
  }

  private async candidates(scope: BzScope, old: BzDidDoc, limit: number): Promise<BzDidDoc[]> {
    const ent = await this.d.entitlements.get(scope.appId);
    const pool = await this.dids()
      .find({ _id: { $ne: old._id }, enabled: true, provider_status: 'active', allocation_status: 'available', 'health.state': { $ne: 'invalid' } } as never, { limit: 500, sort: { _id: 1 } })
      .toArray();
    if (pool.length === 0) return [];
    const taken = new Set((await this.allocations().find({ _id: { $in: pool.map((p) => p._id) } }, { projection: { _id: 1 } }).toArray()).map((a) => a._id));
    const trunkIds = [...new Set([old.trunk_id, ...pool.map((p) => p.trunk_id)])];
    const trunks = new Map((await this.d.store.col<TrunkDoc>('sip_trunks').find({ _id: { $in: trunkIds } }).toArray()).map((t) => [t._id, t]));
    const operatorOf = (d: BzDidDoc) => {
      const t = trunks.get(d.trunk_id);
      return t && t.operator !== 'meta' ? t.operator : null;
    };
    const oldOperator = operatorOf(old);
    const now = this.d.now();
    const needs = old.capabilities ?? { inbound: true, outbound: true, caller_id: true };
    const eligible = pool.filter((c) => {
      if (taken.has(c._id)) return false;
      const trunk = trunks.get(c.trunk_id);
      if (!trunk || !trunk.enabled) return false;
      const caps = c.capabilities ?? { inbound: true, outbound: true, caller_id: true };
      if ((needs.inbound && !caps.inbound) || (needs.outbound && !caps.outbound) || (needs.caller_id && !caps.caller_id)) return false;
      return didAssignable(c, { actor: scope.actor.type, appId: scope.appId, entitlements: scope.actor.type === 'application' ? ent : null, operator: operatorOf(c), reservation: null, now }).ok;
    });
    const rank = (c: BzDidDoc) => {
      const sameOp = oldOperator !== null && operatorOf(c) === oldOperator ? 0 : 1;
      const sameRegion = old.region && c.region === old.region ? 0 : 1;
      const sameCountry = old.country && c.country === old.country ? 0 : 1;
      const degraded = c.health?.state === 'degraded' ? 1 : 0;
      return [sameOp, sameRegion, sameCountry, degraded] as const;
    };
    eligible.sort((a, b) => {
      const ra = rank(a);
      const rb = rank(b);
      for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i]! - rb[i]!;
      return a._id < b._id ? -1 : 1;
    });
    return eligible.slice(0, limit);
  }

  async recommend(scope: BzScope, didId: string): Promise<{ items: BzDidView[] }> {
    const { did } = await this.d.access.didInScope(scope, didId);
    await this.requireSelfService(scope);
    const list = await this.candidates(scope, did, 20);
    const items: BzDidView[] = [];
    for (const c of list) items.push(await this.d.services().didInventory.view(c, { appId: scope.appId }));
    return { items };
  }

  // ------------------------------------------------------------------------------------------------ replace

  async replace(scope: BzScope, didId: string, input: ReplaceDidInput): Promise<OperationAccepted> {
    const { did, allocation } = await this.d.access.didInScope(scope, didId);
    if (!allocation) throw new ApiError(409, 'did_not_assigned', 'the number is not assigned to this application');
    await this.requireSelfService(scope);
    const status = did.allocation_status ?? 'assigned';
    if (status !== 'assigned') throw new ApiError(409, 'conflict', `the number is ${status.replace('_', ' ')} and cannot be replaced`);
    const ws = allocation.tenant_id ? await this.workstations().findOne({ app_id: scope.appId, tenant_id: allocation.tenant_id }) : null;
    if (!ws) throw new ApiError(409, 'did_not_assigned', 'the number is not assigned to a workstation');
    if (ws.status !== 'active') throw new ApiError(409, 'workstation_not_active', `the workstation is ${ws.status}`);

    // idempotent: one open replacement per DID
    const open = await this.ops().findOne({ app_id: scope.appId, kind: 'did_replace', 'resource.id': did.did_id ?? did._id, state: { $in: OPEN_OP_STATES as never } });
    if (open) return { operation: this.d.operations.view(open) };

    // pick the replacement (synchronous validation: bad requests are 4xx, not failed operations)
    let target: BzDidDoc | null = null;
    if (input.replacementDidId) {
      const found = await this.d.access.didInScope(scope, input.replacementDidId, { visible: () => true });
      if (found.allocation) throw new ApiError(409, 'did_not_available', 'the replacement number is already assigned');
      target = found.did;
      const ent = await this.d.entitlements.get(scope.appId);
      const trunk = await this.d.store.col<TrunkDoc>('sip_trunks').findOne({ _id: target.trunk_id });
      const ok = didAssignable(target, {
        actor: scope.actor.type,
        appId: scope.appId,
        entitlements: scope.actor.type === 'application' ? ent : null,
        operator: trunk && trunk.operator !== 'meta' ? trunk.operator : null,
        reservation: null,
        now: this.d.now(),
      });
      if (!ok.ok) throw new ApiError(409, ok.code, ok.reason);
      if (!trunk || !trunk.enabled) throw new ApiError(409, 'did_not_eligible', 'the replacement number has no usable operator connection');
      if (target.health?.state === 'invalid') throw new ApiError(409, 'did_not_eligible', 'the replacement number is itself invalid');
    } else {
      target = (await this.candidates(scope, did, 1))[0] ?? null;
      if (!target) throw new ApiError(409, 'did_not_available', 'no replacement number is available');
    }
    const ent = await this.d.entitlements.get(scope.appId);
    const sel: Selection = {
      f: did._id,
      t: target._id,
      tid: target.did_id ?? target._id,
      a: input.activeCalls ?? ent.release_active_calls ?? 'wait',
      ...(input.reason ? { r: input.reason.slice(0, 80) } : {}),
    };
    const op = await this.d.store.transaction(async (tx) => {
      const created = await this.d.operations.create(
        { appId: scope.appId, kind: 'did_replace', resource: { type: 'did', id: did.did_id ?? did._id }, tenantId: allocation.tenant_id, workstationId: ws.workstation_id, steps: REPLACE_STEPS },
        scope.actor,
        tx,
      );
      await this.d.operations.step(created._id, 'select', 'done', JSON.stringify(sel), tx);
      await this.d.audit.append(
        {
          actorType: scope.actor.type,
          actorId: scope.actor.id,
          action: 'did.replace.requested',
          targetType: 'did_number',
          targetId: did._id,
          result: 'success',
          ip: scope.meta.ip ?? null,
          requestId: scope.meta.requestId ?? null,
          details: { replacement: target!._id, appId: scope.appId, workstationId: ws.workstation_id, ...(input.reason ? { reason: input.reason } : {}) },
        },
        tx,
      );
      return created;
    });
    await this.advanceReplace(op._id, scope).catch((err) => this.d.log('warn', `did replacement failed: ${err instanceof Error ? err.message : 'error'}`));
    const latest = (await this.ops().findOne({ _id: op._id })) ?? op;
    return { operation: this.d.operations.view(latest) };
  }

  private async failOp(opId: string, stepName: string, err: unknown): Promise<void> {
    const code = err instanceof ApiError ? err.code : 'replace_failed';
    const message = err instanceof Error ? err.message : 'the replacement failed';
    await this.d.operations.step(opId, stepName, 'failed', message.slice(0, 280)).catch(() => undefined);
    await this.d.operations.fail(opId, { code, message }).catch(() => undefined);
  }

  /** One idempotent pass over the replacement steps; safe to call again after a crash or while waiting for calls. */
  private async advanceReplace(opId: string, original?: BzScope): Promise<void> {
    if (this.advancing.has(opId)) return;
    this.advancing.add(opId);
    let stepName = 'select';
    let assigned = false;
    let selOuter: Selection | null = null;
    let scopeOuter: BzScope | null = null;
    let appOuter = '';
    let tenantOuter: string | null = null;
    try {
      const op = await this.ops().findOne({ _id: opId });
      if (!op || TERMINAL_OPERATION_STATES.includes(op.state) || op.kind !== 'did_replace') return;
      const selDetail = op.steps.find((s) => s.name === 'select')?.detail;
      let sel: Selection;
      try {
        sel = JSON.parse(selDetail ?? '') as Selection;
        if (!sel.f || !sel.t) throw new Error('bad');
      } catch {
        await this.failOp(opId, 'select', new ApiError(500, 'replace_failed', 'the replacement selection is missing'));
        return;
      }
      const scope: BzScope = original ?? { appId: op.app_id, actor: { type: op.created_by.type, id: op.created_by.id }, meta: {}, tenantIds: null, tokenId: null };
      scopeOuter = scope;
      appOuter = op.app_id;
      tenantOuter = op.tenant_id ?? null;
      const done = (n: string) => op.steps.find((s) => s.name === n)?.state === 'done';
      if (op.state === 'waiting') await this.d.operations.setState(opId, 'running');
      const ws = await this.workstations().findOne({ app_id: op.app_id, workstation_id: op.workstation_id ?? '' });
      if (!ws || !op.tenant_id) throw new ApiError(409, 'did_not_assigned', 'the workstation of the number is gone');

      // ---- assign
      stepName = 'assign';
      if (!done('assign')) {
        await this.d.operations.step(opId, 'assign', 'running');
        const existing = await this.allocations().findOne({ _id: sel.t });
        if (existing && !(existing.app_id === op.app_id && existing.tenant_id === op.tenant_id)) throw new ApiError(409, 'did_not_available', 'the replacement number was taken in the meantime');
        if (!existing) {
          await this.d.services().didLifecycle.assign(
            scope,
            { number: sel.t, workstationId: ws.workstation_id, note: `replacement for ${sel.f}`.slice(0, 200) },
            { replacing: sel.f },
          );
        }
        await this.d.operations.step(opId, 'assign', 'done', sel.t);
      }
      assigned = true;
      selOuter = sel;

      // ---- copy routing
      stepName = 'copy_routing';
      if (!done('copy_routing')) {
        await this.d.operations.step(opId, 'copy_routing', 'running');
        const detail = await this.copyRouting(op, sel, ws, scope.actor);
        await this.d.operations.step(opId, 'copy_routing', 'done', detail);
      }

      // ---- release the old number (D8 workflow: calls, routing cleanup, history, quarantine)
      stepName = 'release_old';
      let jobId = op.steps.find((s) => s.name === 'release_old')?.detail ?? null;
      if (!done('release_old')) {
        const rel = this.d.services().didRelease;
        let job = jobId ? await rel.get(jobId) : null;
        if (!job) {
          // A crash between start() and the step write loses the id: find the job this operation started (it is the newest 'replaced' job of the old number).
          job = await this.d.store.col<DidReleaseJobDoc>('did_release_jobs').findOne({ did: sel.f, app_id: op.app_id, reason: 'replaced', created_at: { $gte: op.created_at } } as never, { sort: { created_at: -1 } });
          if (job) {
            jobId = job._id;
            await this.d.operations.step(opId, 'release_old', 'running', job._id);
          }
        }
        if (!job) {
          job = await rel.start({ appId: op.app_id, number: sel.f, reason: 'replaced', activeCalls: sel.a, operationId: null, actor: scope.actor, meta: scope.meta });
          jobId = job._id;
          await this.d.operations.step(opId, 'release_old', 'running', job._id);
        } else if (job.state !== 'completed' && job.state !== 'quarantined' && job.state !== 'failed' && job.state !== 'cancelled') {
          job = await rel.advance(job._id);
        }
        if (job.state === 'failed' || job.state === 'cancelled') {
          throw new ApiError(409, 'release_failed', `the old number could not be released: ${job.error?.message ?? job.state}`.slice(0, 280));
        }
        if (job.state !== 'completed' && job.state !== 'quarantined') {
          await this.d.operations.setState(opId, 'waiting');
          return; // the tick resumes
        }
        await this.retireIfDisconnected(sel.f);
        await this.d.operations.step(opId, 'release_old', 'done', job._id);
      }

      // ---- complete
      stepName = 'complete';
      await this.complete(op, sel, ws, scope.actor, scope.meta);
    } catch (err) {
      if (assigned && selOuter && scopeOuter) {
        if (!(err instanceof ApiError) && stepName !== 'assign') {
          // Infrastructure error after the new number was taken: nothing is compensated, the tick retries the remaining (idempotent) steps.
          this.d.log('warn', `did replacement ${opId} step ${stepName} will be retried: ${err instanceof Error ? err.message : 'error'}`);
          await this.d.operations.setState(opId, 'waiting').catch(() => undefined);
          return;
        }
        if (stepName === 'copy_routing') {
          // Definitive failure of the routing copy. It is one transaction, so nothing was moved and the workstation still runs on the
          // old number: the unused replacement is given back, but only while it is still this workstation's and carries no call.
          // After the copy (release_old) the workstation already runs on the replacement: it is NEVER taken away here, the operation
          // fails with both numbers assigned and the owner or the application decides (release the old number again, or the new one).
          try {
            const alloc = await this.allocations().findOne({ _id: selOuter.t });
            const mine = !!alloc && alloc.app_id === appOuter && alloc.tenant_id === tenantOuter;
            if (mine && (await countLiveCalls(this.d, selOuter.t)) === 0) {
              await this.d.services().didLifecycle.ownerRelease(appOuter, selOuter.t, { reason: 'replacement failed' }, { type: 'system', id: 'did-replace' }, {});
            }
          } catch (e) {
            this.d.log('warn', `did replacement ${opId}: giving back ${selOuter.t} failed: ${e instanceof Error ? e.message : 'error'}`);
          }
        }
      }
      await this.failOp(opId, stepName, err);
    } finally {
      this.advancing.delete(opId);
    }
  }

  /** The old DID goes to quarantine (D8); when the operator disconnected it, it is retired instead. */
  private async retireIfDisconnected(number: string): Promise<void> {
    const doc = await this.dids().findOne({ _id: number });
    if (!doc || doc.provider_status !== 'disconnected') return;
    const from = doc.allocation_status ?? 'available';
    if (from === 'retired' || !canTransition(ALLOCATION_TRANSITIONS, from, 'retired')) return;
    const now = this.d.now();
    await this.dids().updateOne({ _id: number, allocation_status: from } as never, { $set: { allocation_status: 'retired', quarantine_until: null, updated_at: now, version: nextVersion(doc.version) } });
    this.d.didRoutes.invalidate();
  }

  private async copyRouting(op: ResourceOperationDoc, sel: Selection, ws: ExternalWorkstationDoc, actor: Actor): Promise<string> {
    const now = this.d.now();
    const appId = op.app_id;
    const [oldDid, newDid] = await Promise.all([this.dids().findOne({ _id: sel.f }), this.dids().findOne({ _id: sel.t })]);
    if (!oldDid || !newDid) throw new ApiError(404, 'not_found', 'DID not found');
    const counts = { routes: 0, routing: 0, inbound: 0, endpoints: 0, defaults: 0 };
    let warning = '';
    const version = nextVersion(newDid.version);
    await this.d.store.transaction(async (tx) => {
      const o = { session: tx };
      // IVR / AI agent route
      const route = await this.d.store.col<{ _id: string; target: unknown; app_id: string | null }>('did_routes').findOne({ _id: sel.f, app_id: appId }, o);
      if (route && !(await this.d.store.col('did_routes').findOne({ _id: sel.t as never }, o))) {
        await this.d.store.col<Record<string, unknown>>('did_routes').insertOne({ ...route, _id: sel.t, updated_at: now, updated_by: actor.id } as never, o);
        counts.routes++;
      }
      // schedule + fallback
      const routing = await this.d.store.col<Record<string, unknown>>('did_routing').findOne({ _id: sel.f as never }, o);
      if (routing && !(await this.d.store.col('did_routing').findOne({ _id: sel.t as never }, o))) {
        await this.d.store.col<Record<string, unknown>>('did_routing').insertOne({ ...routing, _id: sel.t, updated_at: now, updated_by: actor.id } as never, o);
        counts.routing++;
      }
      // inbound endpoint and the endpoints that present the DID as caller id (only accounts of this workstation)
      const accounts = await this.d.store.col<{ endpoint_id: string }>('voice_accounts').find({ app_id: appId, tenant_id: op.tenant_id! }, { ...o, projection: { endpoint_id: 1 } }).toArray();
      const endpointIds = accounts.map((a) => a.endpoint_id);
      const inbound = oldDid.route_endpoint_id && endpointIds.includes(oldDid.route_endpoint_id) ? oldDid.route_endpoint_id : null;
      if (inbound) counts.inbound = 1;
      const eps = endpointIds.length
        ? await this.d.store.col<{ _id: string; outbound_trunk_id: string | null }>('sip_endpoints').find({ _id: { $in: endpointIds }, outbound_did: sel.f }, { ...o, projection: { outbound_trunk_id: 1 } }).toArray()
        : [];
      for (const ep of eps) {
        await this.d.store
          .col<Record<string, unknown>>('sip_endpoints')
          .updateOne({ _id: ep._id as never }, { $set: { outbound_did: sel.t, outbound_trunk_id: newDid.trunk_id, updated_at: now } as never }, o);
        counts.endpoints++;
      }
      // workstation defaults
      const lifecycle = this.d.services().didLifecycle;
      const patch: { incomingDidId?: string | null; outgoingDidId?: string | null } = {};
      if (oldDid.did_id && ws.default_incoming_did_id === oldDid.did_id) patch.incomingDidId = sel.tid;
      if (oldDid.did_id && ws.default_outgoing_did_id === oldDid.did_id) patch.outgoingDidId = sel.tid;
      for (const key of Object.keys(patch) as (keyof typeof patch)[]) {
        try {
          await lifecycle.setDefaults(tx, ws, { [key]: patch[key] });
          counts.defaults++;
        } catch (err) {
          if (!(err instanceof ApiError) || err.status >= 500) throw err;
          warning = ` default ${key === 'incomingDidId' ? 'incoming' : 'outgoing'} not moved: ${err.code}`;
        }
      }
      // inbound endpoint + version bump of the new DID
      await this.dids().updateOne({ _id: sel.t } as never, { $set: { ...(inbound ? { route_endpoint_id: inbound } : {}), updated_at: now, version } as never }, o);
      // history links (closed/open rows of the two assignment periods)
      const oldRow = await this.history().findOne({ did: sel.f, app_id: appId }, { ...o, sort: { started_at: -1 } });
      if (oldRow) await this.history().updateOne({ _id: oldRow._id }, { $set: { replaced_by: sel.t } }, o);
      const newRow = await this.history().findOne({ did: sel.t, app_id: appId }, { ...o, sort: { started_at: -1 } });
      if (newRow) await this.history().updateOne({ _id: newRow._id }, { $set: { replaces: sel.f } }, o);
      const merged = { ...newDid, ...(inbound ? { route_endpoint_id: inbound } : {}), version } as BzDidDoc;
      const view = await this.d.services().didInventory.view(merged, { appId });
      await this.d.emitter.emit(tx, {
        appId,
        tenantId: op.tenant_id,
        workstationId: ws.workstation_id,
        agencyId: ws.agency_id,
        resource: { type: 'did', id: newDid.did_id ?? newDid._id, version },
        op: 'upsert',
        view: view as unknown as Record<string, unknown>,
      });
    });
    this.d.didRoutes.invalidate();
    if (counts.endpoints) {
      this.d.tenancy?.touchProvisioning?.();
      await publishSipEndpointChanges(this.d, appId, op.tenant_id);
    }
    this.d.emitter.nudge(appId);
    return `routes ${counts.routes}, routing ${counts.routing}, inbound ${counts.inbound}, endpoints ${counts.endpoints}, defaults ${counts.defaults}${warning}`.slice(0, 290);
  }

  private async complete(op: ResourceOperationDoc, sel: Selection, ws: ExternalWorkstationDoc, actor: Actor, meta: RequestMeta): Promise<void> {
    const appId = op.app_id;
    const newDid = await this.dids().findOne({ _id: sel.t });
    const oldDid = await this.dids().findOne({ _id: sel.f });
    if (!newDid) throw new ApiError(404, 'not_found', 'DID not found');
    const view = await this.d.services().didInventory.view(newDid, { appId });
    const result = {
      oldDidId: oldDid?.did_id ?? null,
      oldNumber: sel.f,
      newDidId: newDid.did_id ?? null,
      newNumber: sel.t,
      workstationId: ws.workstation_id,
      oldAllocationStatus: oldDid?.allocation_status ?? null,
    };
    await this.d.store.transaction(async (tx: Tx) => {
      await this.d.operations.step(op._id, 'complete', 'done', null, tx);
      await this.d.emitter.emit(tx, {
        appId,
        tenantId: op.tenant_id,
        workstationId: ws.workstation_id,
        agencyId: ws.agency_id,
        resource: { type: 'did', id: newDid.did_id ?? newDid._id, version: newDid.version ?? 1 },
        op: 'upsert',
        view: view as unknown as Record<string, unknown>,
        correlationId: op._id,
        event: {
          type: 'did.replacement.completed',
          data: { operationId: op._id, ...result },
          dedupeKey: `did.replacement.completed:${op._id}`,
        },
      });
      await this.d.audit.append(
        {
          actorType: actor.type,
          actorId: actor.id,
          action: 'did.replaced',
          targetType: 'did_number',
          targetId: sel.f,
          result: 'success',
          ip: meta.ip ?? null,
          requestId: meta.requestId ?? null,
          details: { replacement: sel.t, appId, workstationId: ws.workstation_id, operationId: op._id },
        },
        tx,
      );
      await this.d.operations.succeed(op._id, result, tx);
    });
    this.d.emitter.nudge(appId);
  }
}

/**
 * End reasons that are the controller's own decisions (limits, shutdown, compliance), never evidence about the operator.
 * `rejected` is NOT in the list: the runtime also maps a real operator rejection (cause 21) to it; those that are policy are
 * recognised by `hangup_text` below.
 */
const INTERNAL_END_REASONS: readonly string[] = ['cps_limit', 'capacity', 'runtime_lost', 'asterisk_restart', 'kill_switch', 'opt_out', 'fraud_blocked', 'spend_cap', 'app_disabled', 'park_timeout'];
/** `hangup_text` that CallRuntime.finalRefusal / the application / the DID fallback write for a refusal made before or without an operator leg. */
const INTERNAL_REFUSAL_TEXT = /^(closed \(DID business hours\)|invalid (endpoint|number) argument|number not routed|whatsapp routing|the voice account endpoint|the endpoint does not exist|cross-application|the application, tenant or policy|rejected by the (application|DID fallback))/;

/** True when an unanswered, ended session is a failure that came from the operator leg and counts for the health rules. */
export function isOperatorFailure(s: { state: string; hangup_cause: number | null; end_reason?: string | null; hangup_text?: string | null }): boolean {
  if (!(s.state === 'failed' || s.state === 'completed' || s.state === 'canceled')) return false;
  if (s.hangup_cause === null || !PROVIDER_REJECTION_CAUSES.includes(s.hangup_cause)) return false;
  if (s.end_reason && INTERNAL_END_REASONS.includes(s.end_reason)) return false;
  if (s.hangup_text && INTERNAL_REFUSAL_TEXT.test(s.hangup_text)) return false;
  return true;
}
