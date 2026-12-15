import { randomUUID } from 'node:crypto';
import type { RequestMeta } from '../apps/application.service';
import { TenancyError } from '../apps/tenancy.service';
import type { Tx } from '../database/mongo';
import { isDuplicateKey } from '../database/mongo';
import { ApiError } from '../http/http-support';
import type { BzBulkAssignResultView, BzDidReservationView, BzDidResultView, BzDidView } from '../public-api/bizenly-int-contract';
import type { BizenlyDeps } from './deps';
import { publishSipEndpointChanges } from './sip-endpoint-feed';
import { announceAvailable, buildDidViews, countLiveCalls, operatorsOf, reservationView } from './did-common';
import {
  didAssignable,
  didVisible,
  nextVersion,
  type ActorStamp,
  type AppEntitlementsDoc,
  type AssignDidInput,
  type BulkAssignDidsInput,
  type BzDidAllocationDoc,
  type BzDidDoc,
  type DidAssignmentHistoryDoc,
  type DidReleaseJobDoc,
  type DidReservationDoc,
  type ExternalWorkstationDoc,
  type ReleaseActiveCalls,
  type ReleaseReason,
  type ReserveDidInput,
  type TransferDidInput,
} from './model';
import type { Actor, BzScope, DidLifecycleService } from './ports';

const EXPIRE_BATCH = 200;
type WsRef = { workstation_id: string; agency_id: string | null };

/**
 * D5 reservation / assignment / transfer and the owner allocate/release paths. THE single writer that keeps `did_numbers.allocation_status`
 * in step with `did_allocations` (current assignment truth; `_id` = number = uniqueness) and `did_assignment_history`, always inside one
 * transaction with conditional updates, so a DID can never be held twice. Every change goes through IntegrationEmitter in the same
 * transaction (change feed + did.* events) and is audited.
 *
 * Owner paths (`ownerAssign` / `ownerRelease`, called by TenancyService.allocateDid / releaseDid) are IMMEDIATE (no live-call drain, no
 * quarantine): the owner is explicitly in charge; the asynchronous D8 workflow (wait for calls, clean routing, quarantine) is DidRelease.
 */
export class DidLifecycle implements DidLifecycleService {
  constructor(private readonly d: BizenlyDeps) {}

  private dids() {
    return this.d.store.col<BzDidDoc>('did_numbers');
  }
  private allocations() {
    return this.d.store.col<BzDidAllocationDoc>('did_allocations');
  }
  private reservations() {
    return this.d.store.col<DidReservationDoc>('did_reservations');
  }
  private history() {
    return this.d.store.col<DidAssignmentHistoryDoc>('did_assignment_history');
  }
  private workstations() {
    return this.d.store.col<ExternalWorkstationDoc>('external_workstations');
  }

  private stamp(actor: Actor): ActorStamp {
    return { type: actor.type, id: actor.id };
  }

  private async auditRow(tx: Tx, actor: Actor, meta: RequestMeta, action: string, number: string, details: Record<string, unknown>) {
    await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action, targetType: 'did_number', targetId: number, result: 'success', ip: meta.ip ?? null, requestId: meta.requestId ?? null, details }, tx);
  }

  // ------------------------------------------------------------------------ guards

  /** Application actors need DID self-service; tokens bound to workstations never take numbers from the pool. */
  private async guardPool(scope: BzScope): Promise<void> {
    if (scope.actor.type === 'application') {
      const ent = await this.d.entitlements.cached(scope.appId);
      if (!ent.did_self_service) throw new ApiError(403, 'self_service_disabled', 'numbers are assigned by the owner for this application (DID self-service is off)');
    }
    if (scope.tenantIds !== null) await this.d.access.deny(scope, 'binding_mismatch', 'numbers are taken with an application-wide token, not with a token bound to a workstation');
  }

  private async activeWorkstation(scope: BzScope, workstationId: string): Promise<ExternalWorkstationDoc> {
    const ws = await this.d.access.workstationInScope(scope, workstationId);
    if (ws.status === 'decommissioned') throw new ApiError(409, 'workstation_decommissioned', 'the workstation is decommissioned');
    if (ws.status !== 'active' || !ws.tenant_id) throw new ApiError(409, 'workstation_not_active', `the workstation is ${ws.status}`);
    return ws;
  }

  private async findDid(ref: { didId?: string; number?: string }, tx?: Tx): Promise<BzDidDoc> {
    const opts = tx ? { session: tx } : {};
    const doc = ref.didId ? await this.dids().findOne({ did_id: ref.didId }, opts) : await this.dids().findOne({ _id: ref.number! }, opts);
    if (!doc) throw new ApiError(404, 'not_found', 'DID not found');
    return doc as BzDidDoc;
  }

  /**
   * Information-disclosure guard (access.ts: another application's number is never revealed). For an application actor a number that is
   * held or reserved by another application, or is not offered to this one, answers exactly like an unknown number (404). The detailed
   * reasons of didAssignable are only given for numbers the application may see.
   */
  private async assertSeen(tx: Tx, scope: BzScope, doc: BzDidDoc, ent: AppEntitlementsDoc): Promise<void> {
    if (scope.actor.type !== 'application') return;
    const nf = () => new ApiError(404, 'not_found', 'DID not found');
    const alloc = await this.allocations().findOne({ _id: doc._id }, { session: tx });
    if (alloc) {
      if (alloc.app_id !== scope.appId) throw nf();
      return; // the application's own number: details are fine
    }
    if (doc.reservation_id) {
      const r = await this.reservations().findOne({ _id: doc.reservation_id, state: 'active' }, { session: tx });
      if (r && r.app_id !== scope.appId) throw nf();
    }
    const operator = (await operatorsOf(this.d, [doc.trunk_id])).get(doc.trunk_id) ?? null;
    if (!didVisible(doc, scope.appId, ent, operator)) throw nf();
  }

  private async wsOfTenant(appId: string, tenantId: string | null, tx: Tx): Promise<WsRef | null> {
    if (!tenantId) return null;
    const w = await this.workstations().findOne({ app_id: appId, tenant_id: tenantId }, { session: tx, projection: { workstation_id: 1, agency_id: 1 } });
    if (w) return { workstation_id: w.workstation_id, agency_id: w.agency_id };
    const t = await this.d.store.col<{ _id: string; workstation_id?: string | null; agency_id?: string | null }>('tenants').findOne({ _id: tenantId, app_id: appId }, { session: tx });
    return t?.workstation_id ? { workstation_id: t.workstation_id, agency_id: t.agency_id ?? null } : null;
  }

  /** Change-feed row (+ optional event) of a DID for application `appId`, in `tx`. */
  private async emitDid(tx: Tx, appId: string, tenantId: string | null, ws: WsRef | null, doc: BzDidDoc, event: { type: 'did.reserved' | 'did.assigned' | 'did.updated'; data: Record<string, unknown> } | null): Promise<BzDidView> {
    const view = (await buildDidViews(this.d, [doc], appId, tx))[0]!;
    await this.d.emitter.emit(tx, {
      appId,
      tenantId,
      workstationId: ws?.workstation_id ?? null,
      agencyId: ws?.agency_id ?? null,
      resource: { type: 'did', id: view.id, version: view.version },
      op: 'upsert',
      view,
      ...(event ? { event: { type: event.type, data: { didId: view.id, number: view.number, ...event.data }, dedupeKey: `${event.type}:${view.id}:${view.version}` } } : {}),
    });
    return view;
  }

  private done(appIds: string[]): void {
    this.d.didRoutes.invalidate();
    this.d.tenancy?.touchProvisioning?.(); // caller-ID presentations / routing of endpoints may have changed: schedule the owner auto-apply
    for (const a of new Set(appIds)) this.d.emitter.nudge(a);
  }

  private async openHistory(tx: Tx, p: { doc: BzDidDoc; appId: string; tenantId: string | null; ws: WsRef | null; actor: Actor; at: Date; replaces?: string | null }): Promise<DidAssignmentHistoryDoc> {
    const row: DidAssignmentHistoryDoc = {
      _id: randomUUID(),
      did: p.doc._id,
      did_id: p.doc.did_id ?? null,
      app_id: p.appId,
      tenant_id: p.tenantId,
      workstation_id: p.ws?.workstation_id ?? null,
      agency_id: p.ws?.agency_id ?? null,
      started_at: p.at,
      started_by: this.stamp(p.actor),
      ended_at: null,
      ended_by: null,
      end_reason: null,
      release_job_id: null,
      replaces: p.replaces ?? null,
      replaced_by: null,
      billing_reconciled_at: null,
      source: 'lifecycle',
    };
    await this.history().insertOne(row, { session: tx });
    return row;
  }

  /** Closes the open period of the number (the newest row without `ended_at`). Returns the row, or null when none was open. */
  private async closeHistory(tx: Tx, number: string, appId: string, p: { reason: ReleaseReason; actor: Actor; at: Date; jobId?: string | null }): Promise<DidAssignmentHistoryDoc | null> {
    return this.history().findOneAndUpdate(
      { did: number, app_id: appId, ended_at: null },
      { $set: { ended_at: p.at, ended_by: this.stamp(p.actor), end_reason: p.reason, release_job_id: p.jobId ?? null } },
      { session: tx, sort: { started_at: -1 }, returnDocument: 'after' },
    );
  }

  /** D8 steps 7-8, 10 for one DID of one tenant: routing rows, route endpoint, caller-ID presentations. */
  private async cleanRouting(tx: Tx, appId: string, number: string, tenantId: string | null, keepOwnerSchedule = false): Promise<void> {
    // By number only: a route the owner saved while the number was unallocated (app_id null) must not survive to the next holder.
    await this.d.store.col('did_routes').deleteOne({ _id: number as never } as never, { session: tx });
    // An owner release keeps did_routing (business hours/fallback, ADR-95) exactly as 0.8 did: it is owner configuration, and its targets are
    // checked against the current holder whenever a call is routed (DidRoutesService.resolveTarget). A transfer clears it (new workstation).
    if (!keepOwnerSchedule) await this.d.store.col('did_routing').deleteOne({ _id: number as never } as never, { session: tx });
    await this.dids().updateOne({ _id: number, route_endpoint_id: { $ne: null } }, { $set: { route_endpoint_id: null } }, { session: tx });
    if (tenantId) {
      const accs = await this.d.store.col<{ endpoint_id: string }>('voice_accounts').find({ app_id: appId, tenant_id: tenantId }, { session: tx, projection: { endpoint_id: 1 } }).toArray();
      if (accs.length) {
        await this.d.store.col<{ _id: string; outbound_did: string | null }>('sip_endpoints').updateMany({ _id: { $in: accs.map((a) => a.endpoint_id) }, outbound_did: number }, { $set: { outbound_did: null } }, { session: tx });
      }
    }
  }

  // ------------------------------------------------------------------------ reservation

  async reserve(scope: BzScope, input: ReserveDidInput): Promise<BzDidReservationView> {
    await this.guardPool(scope);
    await this.expireReservations();
    const ws = input.workstationId ? await this.activeWorkstation(scope, input.workstationId) : null;
    const ent = await this.d.entitlements.get(scope.appId);
    const ttl = Math.min(input.ttlSeconds ?? ent.reservation_ttl_seconds, ent.reservation_ttl_seconds);
    const out = await this.d.store.transaction(async (tx) => {
      const now = this.d.now();
      const doc = await this.findDid(input, tx);
      if (doc.allocation_status === 'reserved' && doc.reservation_id) {
        const mine = await this.reservations().findOne({ _id: doc.reservation_id, app_id: scope.appId, state: 'active' }, { session: tx });
        if (mine && mine.expires_at.getTime() > now.getTime()) return mine; // idempotent repeat
      }
      const entTx = await this.d.entitlements.get(scope.appId, tx);
      await this.assertSeen(tx, scope, doc, entTx);
      const operator = (await operatorsOf(this.d, [doc.trunk_id])).get(doc.trunk_id) ?? null;
      const verdict = didAssignable({ ...doc, allocation_status: doc.allocation_status ?? 'available' }, { actor: scope.actor.type, appId: scope.appId, entitlements: entTx, operator, reservation: null, now });
      if (!verdict.ok) throw new ApiError(409, verdict.code, verdict.code === 'did_not_available' ? 'the number is not available' : verdict.reason);
      if (doc.owner_maintenance === true) throw new ApiError(409, 'did_not_eligible', 'the number is in maintenance');
      if (await this.allocations().findOne({ _id: doc._id }, { session: tx })) throw new ApiError(409, 'did_not_available', 'the number is not available');
      if (scope.actor.type === 'application') await this.assertCap(tx, scope.appId, entTx, null, now);
      const id = randomUUID();
      const after = await this.dids().findOneAndUpdate(
        { _id: doc._id, allocation_status: 'available', enabled: true, provider_status: 'active' },
        { $set: { allocation_status: 'reserved', reservation_id: id, updated_at: now, ...(doc.did_id ? {} : { did_id: randomUUID() }) }, $inc: { version: 1 } },
        { session: tx, returnDocument: 'after' },
      );
      if (!after) throw new ApiError(409, 'did_not_available', 'the number is not available');
      const res: DidReservationDoc = {
        _id: id,
        did: doc._id,
        did_id: after.did_id as string,
        app_id: scope.appId,
        tenant_id: ws?.tenant_id ?? null,
        workstation_id: ws?.workstation_id ?? null,
        state: 'active',
        expires_at: new Date(now.getTime() + ttl * 1000),
        created_at: now,
        created_by: this.stamp(scope.actor),
        ended_at: null,
      };
      await this.reservations().insertOne(res, { session: tx });
      await this.auditRow(tx, scope.actor, scope.meta, 'bizenly.did.reserved', doc._id, { appId: scope.appId, reservationId: id, expiresAt: res.expires_at.toISOString(), workstationId: res.workstation_id });
      await this.emitDid(tx, scope.appId, res.tenant_id, ws, after as BzDidDoc, { type: 'did.reserved', data: { reservationId: id, expiresAt: res.expires_at.toISOString() } });
      return res;
    });
    this.done([scope.appId]);
    return reservationView(out);
  }

  /** entitlement_exceeded when the application already holds `max_dids` numbers (assigned + active reservations, except `ignoreReservation`). */
  private async assertCap(tx: Tx, appId: string, ent: AppEntitlementsDoc, ignoreReservation: string | null, now: Date, replacing: string | null = null): Promise<void> {
    // The number being replaced is about to be released: it must not block its own replacement.
    const assigned = await this.allocations().countDocuments({ app_id: appId, ...(replacing ? { _id: { $ne: replacing } } : {}) }, { session: tx });
    const reserved = await this.reservations().countDocuments({ app_id: appId, state: 'active', expires_at: { $gt: now }, ...(ignoreReservation ? { _id: { $ne: ignoreReservation } } : {}) }, { session: tx });
    if (assigned + reserved >= ent.max_dids) throw new ApiError(403, 'entitlement_exceeded', `the application may hold ${ent.max_dids} number(s); it already holds ${assigned} assigned and ${reserved} reserved`, { maxDids: ent.max_dids });
  }

  async cancelReservation(scope: BzScope, reservationId: string): Promise<BzDidReservationView> {
    if (scope.tenantIds !== null) await this.d.access.deny(scope, 'binding_mismatch', 'reservations are managed with an application-wide token');
    const nf = () => new ApiError(404, 'not_found', 'reservation not found');
    if (typeof reservationId !== 'string' || !/^[0-9a-f-]{36}$/.test(reservationId)) throw nf();
    const out = await this.d.store.transaction(async (tx) => {
      const now = this.d.now();
      const cur = await this.reservations().findOne({ _id: reservationId, app_id: scope.appId }, { session: tx });
      if (!cur) throw nf();
      if (cur.state === 'cancelled') return cur;
      if (cur.state === 'consumed') throw new ApiError(409, 'conflict', 'the reservation was already used to assign the number');
      if (cur.state === 'expired' || cur.expires_at.getTime() <= now.getTime()) throw new ApiError(409, 'reservation_expired', 'the reservation has expired');
      const res = await this.reservations().findOneAndUpdate({ _id: cur._id, state: 'active' }, { $set: { state: 'cancelled', ended_at: now } }, { session: tx, returnDocument: 'after' });
      if (!res) throw new ApiError(409, 'conflict', 'the reservation changed meanwhile');
      await this.returnToAvailable(tx, res, now, scope.actor, scope.meta, 'bizenly.did.reservation_cancelled');
      return res;
    });
    this.done([scope.appId]);
    return reservationView(out);
  }

  /** A reservation ended without an assignment: the number becomes available again (+ did.available to the applications that may see it). */
  private async returnToAvailable(tx: Tx, r: DidReservationDoc, now: Date, actor: Actor, meta: RequestMeta, action: string): Promise<void> {
    const after = await this.dids().findOneAndUpdate(
      { _id: r.did, reservation_id: r._id, allocation_status: 'reserved' },
      { $set: { allocation_status: 'available', reservation_id: null, updated_at: now }, $inc: { version: 1 } },
      { session: tx, returnDocument: 'after' },
    );
    if (!after) return;
    await this.auditRow(tx, actor, meta, action, r.did, { appId: r.app_id, reservationId: r._id });
    const ws = await this.wsOfTenant(r.app_id, r.tenant_id, tx);
    await this.emitDid(tx, r.app_id, r.tenant_id, ws, after as BzDidDoc, null);
    await announceAvailable(this.d, tx, after as BzDidDoc);
  }

  async expireReservations(): Promise<number> {
    const now = this.d.now();
    const due = await this.reservations().find({ state: 'active', expires_at: { $lte: now } }, { limit: EXPIRE_BATCH, sort: { expires_at: 1 } }).toArray();
    let n = 0;
    const apps: string[] = [];
    for (const r of due) {
      const ok = await this.d.store.transaction(async (tx) => {
        const res = await this.reservations().findOneAndUpdate({ _id: r._id, state: 'active', expires_at: { $lte: now } }, { $set: { state: 'expired', ended_at: now } }, { session: tx, returnDocument: 'after' });
        if (!res) return false;
        await this.returnToAvailable(tx, res, now, { type: 'system', id: 'did-reservation-expiry' }, {}, 'bizenly.did.reservation_expired');
        return true;
      });
      if (ok) {
        n++;
        apps.push(r.app_id);
      }
    }
    if (n) this.done(apps);
    return n;
  }

  // ------------------------------------------------------------------------ assignment

  async assign(scope: BzScope, input: AssignDidInput, opts: { replacing?: string } = {}): Promise<BzDidResultView> {
    await this.guardPool(scope);
    await this.expireReservations();
    const ws = await this.activeWorkstation(scope, input.workstationId);
    const view = await this.d.store.transaction((tx) => this.assignTx(tx, scope, ws, input, opts.replacing ?? null));
    this.done([scope.appId]);
    return { did: view };
  }

  private async assignTx(tx: Tx, scope: BzScope, wsRef: ExternalWorkstationDoc, input: AssignDidInput, replacing: string | null = null): Promise<BzDidView> {
    const now = this.d.now();
    const appId = scope.appId;
    const ws = (await this.workstations().findOne({ _id: wsRef._id }, { session: tx })) as ExternalWorkstationDoc | null;
    if (!ws || ws.status !== 'active' || !ws.tenant_id) throw new ApiError(409, ws?.status === 'decommissioned' ? 'workstation_decommissioned' : 'workstation_not_active', 'the workstation is not active');
    const doc = await this.findDid(input, tx);
    const ent = await this.d.entitlements.get(appId, tx);
    await this.assertSeen(tx, scope, doc, ent);
    const existing = await this.allocations().findOne({ _id: doc._id }, { session: tx });
    if (existing) {
      if (existing.app_id === appId && existing.tenant_id === ws.tenant_id) return (await buildDidViews(this.d, [doc], appId, tx))[0]!; // idempotent repeat
      throw new ApiError(409, 'did_not_available', existing.app_id === appId ? 'the number is assigned to another workstation of this application (use transfer)' : 'the number is not available');
    }
    let reservation: DidReservationDoc | null = null;
    if (input.reservationId) {
      const r = await this.reservations().findOne({ _id: input.reservationId, app_id: appId }, { session: tx });
      if (!r || r.did !== doc._id) throw new ApiError(409, 'did_not_available', 'the reservation does not belong to this number');
      if (r.state === 'expired' || (r.state === 'active' && r.expires_at.getTime() <= now.getTime())) throw new ApiError(409, 'reservation_expired', 'the reservation has expired');
      if (r.state !== 'active') throw new ApiError(409, 'did_not_available', `the reservation is ${r.state}`);
      reservation = r;
    }
    if (doc.allocation_status === 'reserved' && doc.reservation_id) {
      reservation = reservation ?? (await this.reservations().findOne({ _id: doc.reservation_id }, { session: tx }));
    }
    if (reservation?.workstation_id && reservation.workstation_id !== ws.workstation_id) throw new ApiError(409, 'did_not_available', 'the number is reserved for another workstation');
    const operator = (await operatorsOf(this.d, [doc.trunk_id])).get(doc.trunk_id) ?? null;
    const verdict = didAssignable({ ...doc, allocation_status: doc.allocation_status ?? 'available' }, { actor: scope.actor.type, appId, entitlements: ent, operator, reservation, now });
    if (!verdict.ok) throw new ApiError(409, verdict.code, verdict.code === 'did_not_available' ? 'the number is not available' : verdict.reason);
    if (doc.owner_maintenance === true) throw new ApiError(409, 'did_not_eligible', 'the number is in maintenance');
    if (scope.actor.type === 'application') await this.assertCap(tx, appId, ent, reservation?._id ?? null, now, replacing);
    const status = doc.allocation_status ?? 'available';
    const after = await this.dids().findOneAndUpdate(
      { _id: doc._id, enabled: true, provider_status: 'active', allocation_status: status, ...(status === 'reserved' ? { reservation_id: reservation!._id } : {}) },
      { $set: { allocation_status: 'assigned', reservation_id: null, quarantine_until: null, updated_at: now, ...(doc.route_endpoint_id ? { route_endpoint_id: null } : {}), ...(doc.did_id ? {} : { did_id: randomUUID() }) }, $inc: { version: 1 } },
      { session: tx, returnDocument: 'after' },
    );
    if (!after) throw new ApiError(409, 'did_not_available', 'the number is not available');
    // Routing the owner saved while the number was in the pool never carries over to the new holder.
    await this.d.store.col('did_routes').deleteOne({ _id: doc._id as never, app_id: null } as never, { session: tx });
    const alloc: BzDidAllocationDoc = { _id: doc._id, app_id: appId, tenant_id: ws.tenant_id, note: input.note ?? '', allocated_at: now, allocated_by: scope.actor.id };
    try {
      await this.allocations().insertOne(alloc, { session: tx });
    } catch (err) {
      if (isDuplicateKey(err)) throw new ApiError(409, 'did_not_available', 'the number is not available');
      throw err;
    }
    if (reservation) await this.reservations().updateOne({ _id: reservation._id, state: 'active' }, { $set: { state: 'consumed', ended_at: now } }, { session: tx });
    const wsRef2: WsRef = { workstation_id: ws.workstation_id, agency_id: ws.agency_id };
    await this.openHistory(tx, { doc: after as BzDidDoc, appId, tenantId: ws.tenant_id, ws: wsRef2, actor: scope.actor, at: now });
    if (input.setDefaultIncoming || input.setDefaultOutgoing) {
      await this.setDefaults(tx, ws, {
        ...(input.setDefaultIncoming ? { incomingDidId: after.did_id as string } : {}),
        ...(input.setDefaultOutgoing ? { outgoingDidId: after.did_id as string } : {}),
      });
      await this.workstations().updateOne({ _id: ws._id }, { $inc: { version: 1 } }, { session: tx });
    }
    await this.auditRow(tx, scope.actor, scope.meta, 'bizenly.did.assigned', doc._id, { appId, workstationId: ws.workstation_id, tenantId: ws.tenant_id, reservationId: reservation?._id ?? null });
    return this.emitDid(tx, appId, ws.tenant_id, wsRef2, after as BzDidDoc, { type: 'did.assigned', data: { workstationId: ws.workstation_id, agencyId: ws.agency_id, tenantId: ws.tenant_id } });
  }

  async bulkAssign(scope: BzScope, input: BulkAssignDidsInput): Promise<BzBulkAssignResultView> {
    await this.guardPool(scope);
    const ws = await this.activeWorkstation(scope, input.workstationId);
    const op = await this.d.operations.create(
      { appId: scope.appId, kind: 'did_bulk_assign', resource: { type: 'did', id: ws.workstation_id }, tenantId: ws.tenant_id, workstationId: ws.workstation_id, steps: ['assign'] },
      scope.actor,
    );
    await this.d.operations.step(op._id, 'assign', 'running');
    const results: BzBulkAssignResultView['results'] = [];
    let ok = 0;
    for (let i = 0; i < input.items.length; i++) {
      const item = input.items[i]!;
      try {
        const r = await this.assign(scope, {
          ...(item.didId ? { didId: item.didId } : { number: item.number }),
          ...(item.reservationId ? { reservationId: item.reservationId } : {}),
          workstationId: input.workstationId,
          ...(input.note ? { note: input.note } : {}),
        });
        ok++;
        results.push({ index: i, didId: r.did.id, number: r.did.number, ok: true, did: r.did, error: null });
      } catch (err) {
        if (!(err instanceof ApiError)) {
          await this.d.operations.fail(op._id, { code: 'internal_error', message: 'bulk assignment aborted' });
          throw err;
        }
        results.push({ index: i, didId: item.didId ?? null, number: item.number ?? null, ok: false, did: null, error: { code: err.code, message: err.message } });
      }
    }
    const failed = input.items.length - ok;
    await this.d.operations.step(op._id, 'assign', 'done', `${ok} assigned, ${failed} failed`);
    await this.d.operations.succeed(op._id, { succeeded: ok, failed });
    return { operationId: op._id, succeeded: ok, failed, results };
  }

  // ------------------------------------------------------------------------ transfer

  async transfer(scope: BzScope, didId: string, input: TransferDidInput): Promise<BzDidResultView> {
    if (scope.tenantIds !== null) await this.d.access.deny(scope, 'binding_mismatch', 'numbers are transferred with an application-wide token');
    const first = await this.d.access.didInScope(scope, didId);
    if (!first.allocation) throw new ApiError(409, 'did_not_assigned', 'the number is not assigned to this application');
    const fromTenant = first.allocation.tenant_id;
    const target = await this.activeWorkstation(scope, input.toWorkstationId);
    if (first.allocation.tenant_id === target.tenant_id) return { did: (await buildDidViews(this.d, [first.did], scope.appId))[0]! };
    if (input.expectedVersion !== undefined && input.expectedVersion !== (first.did.version ?? 0)) {
      throw new ApiError(409, 'version_conflict', `the number changed (version ${first.did.version ?? 0})`, { currentVersion: first.did.version ?? 0 });
    }
    if (first.did.allocation_status !== 'assigned') throw new ApiError(409, 'conflict', `the number is ${String(first.did.allocation_status).replace('_', ' ')}`);
    const live = await countLiveCalls(this.d, first.did._id);
    if (live > 0) {
      if (input.activeCalls !== 'terminate') throw new ApiError(409, 'did_busy', `${live} call(s) are live on this number`, { activeCalls: live });
      await this.hangupLive(scope, first.did._id);
    }
    const out = await this.d.store.transaction(async (tx) => {
      const now = this.d.now();
      const cur = await this.findDid({ didId }, tx);
      const alloc = await this.allocations().findOne({ _id: cur._id, app_id: scope.appId }, { session: tx });
      if (!alloc) throw new ApiError(409, 'did_not_assigned', 'the number is no longer assigned to this application');
      const liveNow = await countLiveCalls(this.d, cur._id, tx);
      if (liveNow > 0 && input.activeCalls !== 'terminate') throw new ApiError(409, 'did_busy', `${liveNow} call(s) are live on this number`, { activeCalls: liveNow });
      if (alloc.tenant_id === target.tenant_id) return (await buildDidViews(this.d, [cur], scope.appId, tx))[0]!;
      const tgt = (await this.workstations().findOne({ _id: target._id }, { session: tx })) as ExternalWorkstationDoc | null;
      if (!tgt || tgt.status !== 'active' || !tgt.tenant_id) throw new ApiError(409, 'workstation_not_active', 'the target workstation is not active');
      const moved = await this.allocations().findOneAndUpdate({ _id: cur._id, app_id: scope.appId, tenant_id: alloc.tenant_id }, { $set: { tenant_id: tgt.tenant_id } }, { session: tx, returnDocument: 'after' });
      if (!moved) throw new ApiError(409, 'conflict', 'the number changed meanwhile');
      const after = await this.dids().findOneAndUpdate(
        { _id: cur._id, allocation_status: 'assigned', ...(cur.version === undefined ? {} : { version: cur.version }) },
        { $set: { updated_at: now }, $inc: { version: 1 } },
        { session: tx, returnDocument: 'after' },
      );
      if (!after) throw new ApiError(409, 'version_conflict', 'the number changed meanwhile', { currentVersion: cur.version ?? 0 });
      await this.cleanRouting(tx, scope.appId, cur._id, alloc.tenant_id);
      await this.clearDefaultsFor(tx, scope.appId, cur.did_id as string);
      const oldWs = await this.wsOfTenant(scope.appId, alloc.tenant_id, tx);
      const newWs: WsRef = { workstation_id: tgt.workstation_id, agency_id: tgt.agency_id };
      await this.closeHistory(tx, cur._id, scope.appId, { reason: 'transferred', actor: scope.actor, at: now });
      await this.openHistory(tx, { doc: after as BzDidDoc, appId: scope.appId, tenantId: tgt.tenant_id, ws: newWs, actor: scope.actor, at: now });
      await this.auditRow(tx, scope.actor, scope.meta, 'bizenly.did.transferred', cur._id, { appId: scope.appId, fromTenantId: alloc.tenant_id, toTenantId: tgt.tenant_id, fromWorkstationId: oldWs?.workstation_id ?? null, toWorkstationId: tgt.workstation_id });
      await this.d.emitter.event(tx, {
        appId: scope.appId,
        tenantId: alloc.tenant_id,
        workstationId: oldWs?.workstation_id ?? null,
        agencyId: oldWs?.agency_id ?? null,
        type: 'did.release.completed',
        data: { didId: cur.did_id ?? null, number: cur._id, reason: 'transferred', quarantine: false },
        dedupeKey: `did.release.completed:${cur._id}:${after.version ?? 0}:transfer`,
        resource: { type: 'did', id: (cur.did_id ?? cur._id) as string, version: after.version ?? 1 },
      });
      return this.emitDid(tx, scope.appId, tgt.tenant_id, newWs, after as BzDidDoc, { type: 'did.assigned', data: { workstationId: tgt.workstation_id, agencyId: tgt.agency_id, tenantId: tgt.tenant_id, transferredFrom: oldWs?.workstation_id ?? null } });
    });
    this.done([scope.appId]);
    await publishSipEndpointChanges(this.d, scope.appId, fromTenant);
    return { did: out };
  }

  /** `terminate` policy of a transfer: hangs up every live call on the number through the runtime (best effort per call). */
  private async hangupLive(scope: BzScope, number: string): Promise<void> {
    const rows = await this.d.store.col<{ _id: string }>('call_sessions').find({ did: number, state: { $nin: ['completed', 'failed', 'canceled'] } } as never, { projection: { _id: 1 }, limit: 200 }).toArray();
    for (const s of rows) {
      await this.d
        .runtime()
        .hangup(s._id, { reason: 'normal' }, scope.actor.id, scope.meta, scope.actor.type === 'application' ? 'application' : 'owner')
        .catch((e: unknown) => this.d.log('warn', `transfer: hangup of ${s._id} failed: ${String(e)}`));
    }
  }

  // ------------------------------------------------------------------------ workstation defaults

  /**
   * Validates and writes the defaults of `workstation` (fields `default_*_did_id`, `updated_at`; the CALLER bumps `version` and emits the
   * workstation change, because it owns the rest of the update) and returns the resulting pair.
   */
  async setDefaults(
    tx: Tx,
    workstation: ExternalWorkstationDoc,
    defaults: { incomingDidId?: string | null; outgoingDidId?: string | null },
  ): Promise<{ default_incoming_did_id: string | null; default_outgoing_did_id: string | null }> {
    const cur = (await this.workstations().findOne({ _id: workstation._id }, { session: tx })) as ExternalWorkstationDoc | null;
    if (!cur) throw new ApiError(404, 'not_found', 'workstation not found');
    let incoming = cur.default_incoming_did_id ?? null;
    let outgoing = cur.default_outgoing_did_id ?? null;
    const check = async (didId: string, outgoingUse: boolean) => {
      const doc = await this.dids().findOne({ did_id: didId }, { session: tx });
      const alloc = doc ? await this.allocations().findOne({ _id: doc._id, app_id: cur.app_id, tenant_id: cur.tenant_id }, { session: tx }) : null;
      if (!doc || !alloc || doc.allocation_status === 'release_pending') throw new ApiError(409, 'did_not_assigned', 'the number is not assigned to this workstation');
      if (outgoingUse && doc.capabilities && !doc.capabilities.caller_id) throw new ApiError(409, 'did_not_eligible', 'the number cannot be presented as caller ID');
    };
    if (defaults.incomingDidId !== undefined) {
      if (defaults.incomingDidId !== null) await check(defaults.incomingDidId, false);
      incoming = defaults.incomingDidId;
    }
    if (defaults.outgoingDidId !== undefined) {
      if (defaults.outgoingDidId !== null) await check(defaults.outgoingDidId, true);
      outgoing = defaults.outgoingDidId;
    }
    if (incoming !== (cur.default_incoming_did_id ?? null) || outgoing !== (cur.default_outgoing_did_id ?? null)) {
      await this.workstations().updateOne({ _id: cur._id }, { $set: { default_incoming_did_id: incoming, default_outgoing_did_id: outgoing, updated_at: this.d.now() } }, { session: tx });
    }
    return { default_incoming_did_id: incoming, default_outgoing_did_id: outgoing };
  }

  async clearDefaultsFor(tx: Tx, appId: string, didId: string): Promise<void> {
    const now = this.d.now();
    await this.workstations().updateMany({ app_id: appId, default_incoming_did_id: didId }, { $set: { default_incoming_did_id: null, updated_at: now }, $inc: { version: 1 } }, { session: tx });
    await this.workstations().updateMany({ app_id: appId, default_outgoing_did_id: didId }, { $set: { default_outgoing_did_id: null, updated_at: now }, $inc: { version: 1 } }, { session: tx });
  }

  // ------------------------------------------------------------------------ owner paths (TenancyService.allocateDid / releaseDid)

  async ownerAssign(appId: string, number: string, input: { tenantId: string | null; note?: string }, actor: Actor, meta: RequestMeta): Promise<void> {
    await this.d.store.transaction(async (tx) => {
      const now = this.d.now();
      const doc = await this.dids().findOne({ _id: number }, { session: tx });
      if (!doc) throw new TenancyError(422, 'validation_failed', 'this number is not in the DID inventory (add it under SIP → Numbers first)', { fields: [{ path: 'number', message: 'not in the DID inventory' }] });
      const status = doc.allocation_status ?? 'available';
      if (status !== 'available' && status !== 'reserved') {
        throw new TenancyError(409, 'in_use', status === 'assigned' ? 'this number is already allocated to an application' : `this number is ${status.replace('_', ' ')} and cannot be allocated now`);
      }
      // D4: only an enabled number with an active operator status can be allocated (it could not take calls or present caller ID otherwise).
      if (!doc.enabled) throw new TenancyError(409, 'in_use', 'this number is disabled; enable it first (SIP > Numbers)');
      if ((doc.provider_status ?? 'unknown') !== 'active') throw new TenancyError(409, 'in_use', `the operator status of this number is ${doc.provider_status ?? 'unknown'}; it must be active before it is allocated`);
      if (doc.sharing === 'shared') {
        if (input.tenantId !== null) throw new TenancyError(422, 'validation_failed', 'a shared number is allocated to the application without a tenant', { fields: [{ path: 'tenantId', message: 'must be empty for a shared number' }] });
        const routed = doc.route_endpoint_id || (await this.d.store.col('did_routes').findOne({ _id: number as never }, { session: tx }));
        if (!routed) throw new TenancyError(422, 'validation_failed', 'a shared number needs a routing target (IVR flow, AI agent or voice endpoint) before it is allocated');
      }
      if (status === 'reserved' && doc.reservation_id) {
        // The owner decides: a pending reservation of an application does not block an owner allocation.
        await this.reservations().updateOne({ _id: doc.reservation_id, state: 'active' }, { $set: { state: 'cancelled', ended_at: now } }, { session: tx });
      }
      const after = await this.dids().findOneAndUpdate(
        { _id: number, allocation_status: { $nin: ['assigned', 'release_pending', 'quarantined', 'retired', 'released'] } },
        { $set: { allocation_status: 'assigned', reservation_id: null, quarantine_until: null, updated_at: now, ...(doc.did_id ? {} : { did_id: randomUUID() }) }, $inc: { version: 1 } },
        { session: tx, returnDocument: 'after' },
      );
      if (!after) throw new TenancyError(409, 'in_use', 'this number is already allocated to an application');
      if (doc.sharing !== 'shared') await this.d.store.col('did_routes').deleteOne({ _id: number as never, app_id: null } as never, { session: tx });
      const alloc: BzDidAllocationDoc = { _id: number, app_id: appId, tenant_id: input.tenantId, note: input.note ?? '', allocated_at: now, allocated_by: actor.id };
      try {
        await this.allocations().insertOne(alloc, { session: tx });
      } catch (err) {
        if (isDuplicateKey(err)) throw new TenancyError(409, 'in_use', 'this number is already allocated to an application');
        throw err;
      }
      const ws = await this.wsOfTenant(appId, input.tenantId, tx);
      await this.openHistory(tx, { doc: after as BzDidDoc, appId, tenantId: input.tenantId, ws, actor, at: now });
      await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action: 'did.allocated', result: 'success', ip: meta.ip ?? null, requestId: meta.requestId ?? null, targetType: 'did_number', targetId: number, details: { appId, tenantId: input.tenantId } }, tx);
      await this.emitDid(tx, appId, input.tenantId, ws, after as BzDidDoc, { type: 'did.assigned', data: { workstationId: ws?.workstation_id ?? null, agencyId: ws?.agency_id ?? null, tenantId: input.tenantId, by: 'owner' } });
    });
    this.done([appId]);
  }

  async ownerRelease(appId: string, number: string, input: { activeCalls?: ReleaseActiveCalls; reason?: string }, actor: Actor, meta: RequestMeta): Promise<DidReleaseJobDoc> {
    const supersededOps: string[] = [];
    const job = await this.d.store.transaction(async (tx) => {
      supersededOps.length = 0;
      const now = this.d.now();
      const alloc = await this.allocations().findOne({ _id: number, app_id: appId }, { session: tx });
      if (!alloc) throw new TenancyError(404, 'not_found', 'allocation not found');
      const doc = (await this.dids().findOne({ _id: number }, { session: tx })) as BzDidDoc | null;
      const ws = await this.wsOfTenant(appId, alloc.tenant_id, tx);
      // An open or failed D8 release job of this number is superseded by the owner's immediate release: it must never resume
      // against the next holder (it would wipe that holder's routing and quarantine a number that is in use).
      const stale = await this.d.store
        .col<DidReleaseJobDoc>('did_release_jobs')
        .find({ did: number, state: { $in: ['requested', 'waiting_calls', 'cleaning', 'failed'] } }, { session: tx })
        .toArray();
      for (const j of stale) {
        await this.d.store.col<DidReleaseJobDoc>('did_release_jobs').updateOne({ _id: j._id }, { $set: { state: 'cancelled', error: { code: 'superseded', message: 'the owner released the number' }, updated_at: now } }, { session: tx });
        if (j.operation_id) supersededOps.push(j.operation_id);
      }
      await this.cleanRouting(tx, appId, number, alloc.tenant_id, true);
      await this.allocations().deleteOne({ _id: number, app_id: appId }, { session: tx });
      const jobId = randomUUID();
      const after = doc
        ? ((await this.dids().findOneAndUpdate(
            { _id: number },
            { $set: { allocation_status: 'available', reservation_id: null, quarantine_until: null, updated_at: now, ...(doc.did_id ? {} : { did_id: randomUUID() }) }, $inc: { version: 1 } },
            { session: tx, returnDocument: 'after' },
          )) as BzDidDoc | null)
        : null;
      if (after?.did_id) await this.clearDefaultsFor(tx, appId, after.did_id);
      const closed = await this.closeHistory(tx, number, appId, { reason: 'owner_released', actor, at: now, jobId });
      const row: DidReleaseJobDoc = {
        _id: jobId,
        did: number,
        did_id: after?.did_id ?? doc?.did_id ?? null,
        app_id: appId,
        tenant_id: alloc.tenant_id,
        workstation_id: ws?.workstation_id ?? null,
        state: 'completed',
        reason: 'owner_released',
        active_calls: input.activeCalls ?? 'wait',
        operation_id: null,
        history_id: closed?._id ?? null,
        steps_done: ['allocation_removed', 'routing_cleaned', 'defaults_cleared', 'history_closed', 'available'],
        wait_deadline: null,
        quarantine_until: null,
        error: null,
        attempts: 1,
        created_at: now,
        updated_at: now,
        created_by: this.stamp(actor),
      };
      await this.d.store.col<DidReleaseJobDoc>('did_release_jobs').insertOne(row, { session: tx });
      await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action: 'did.released', result: 'success', ip: meta.ip ?? null, requestId: meta.requestId ?? null, targetType: 'did_number', targetId: number, details: { appId, reason: input.reason ?? null } }, tx);
      if (after?.did_id) {
        await this.d.emitter.emit(tx, {
          appId,
          tenantId: alloc.tenant_id,
          workstationId: ws?.workstation_id ?? null,
          agencyId: ws?.agency_id ?? null,
          resource: { type: 'did', id: after.did_id, version: after.version ?? nextVersion(doc?.version) },
          op: 'delete',
          view: null,
          event: { type: 'did.release.completed', data: { didId: after.did_id, number, reason: 'owner_released', quarantine: false }, dedupeKey: `did.release.completed:${number}:${after.version ?? 0}` },
        });
        await announceAvailable(this.d, tx, after);
      }
      return row;
    });
    for (const op of supersededOps) await this.d.operations.cancel(op).catch(() => undefined);
    this.done([appId]);
    await publishSipEndpointChanges(this.d, appId, job.tenant_id);
    return job;
  }
}
