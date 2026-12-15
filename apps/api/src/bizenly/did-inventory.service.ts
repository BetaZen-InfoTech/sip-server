import { ApiError } from '../http/http-support';
import type { RequestMeta } from '../apps/application.service';
import { afterCursor, decodeCursor, encodeCursor, type Page } from '../apps/paging';
import { csvCell } from '../telephony/did-import';
import type { BzDidHistoryEntryView, BzDidView } from '../public-api/bizenly-int-contract';
import type { BizenlyDeps } from './deps';
import { tenantFilter } from './access';
import { activeCallCounts, buildDidViews, historyView, operatorsOf, OK_HEALTH, iso } from './did-common';
import {
  didVisible,
  nextVersion,
  OwnerDidUpdateInput,
  type BzDidAllocationDoc,
  type BzDidDoc,
  type DidAssignmentHistoryDoc,
  type DidFiltersQuery,
  type DidReservationDoc,
  type ListAgenciesQuery,
} from './model';
import type { Actor, BzScope, DidInventoryService, DidUsageView, DidViewOptions, OwnerDidListQuery, OwnerDidRow } from './ports';

type Filter = Record<string, unknown>;
const EXPORT_MAX = 50_000;
const ID_CAP = 20_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * D4 DID inventory and views (spec 8, 9, 10): app-facing lists (assigned / available / invalid / per workstation), one DID, assignment
 * history, usage + cost, and the owner catalog (list, CSV export, edits, maintenance, retire). Reads only, except the owner edits.
 * Applications never see trunk identity: `operator` and `trunkRef` only (did-common.buildDidViews).
 */
export class DidInventory implements DidInventoryService {
  constructor(private readonly d: BizenlyDeps) {}

  private dids() {
    return this.d.store.col<BzDidDoc>('did_numbers');
  }
  private allocations() {
    return this.d.store.col<BzDidAllocationDoc>('did_allocations');
  }

  // ------------------------------------------------------------------------ filters and paging

  /** The did_numbers filter of the common query fields; null = nothing can match (e.g. unknown operator). */
  private async filterOf(q: DidFiltersQuery | OwnerDidListQuery, extra: { trunkId?: string; sharing?: string } = {}): Promise<Filter[] | null> {
    const and: Filter[] = [];
    if (q.operator) {
      const trunks = await this.d.store.col<{ _id: string }>('sip_trunks').find({ operator: q.operator as never }, { projection: { _id: 1 } }).toArray();
      if (!trunks.length) return null;
      and.push({ trunk_id: { $in: trunks.map((t) => t._id) } });
    }
    if (extra.trunkId) and.push({ trunk_id: extra.trunkId });
    if (extra.sharing) and.push({ sharing: extra.sharing });
    if (q.region) and.push({ region: q.region });
    if (q.country) and.push({ country: q.country });
    if (q.numberType) and.push({ number_type: q.numberType });
    if (q.allocationStatus) and.push({ allocation_status: q.allocationStatus });
    if (q.providerStatus) and.push({ provider_status: q.providerStatus });
    if (q.operationalStatus) and.push({ operational_status: q.operationalStatus });
    if (q.health) and.push(q.health === 'ok' ? { 'health.state': { $nin: ['degraded', 'invalid'] } } : { 'health.state': q.health });
    if (q.search) {
      const digits = q.search.replace(/^\+/, '');
      and.push({ _id: { $regex: digits } }); // digits only (validated), so no regex metacharacters
    }
    return and;
  }

  private async page(and: Filter[], q: { cursor?: string; limit?: number; sort?: string }): Promise<{ rows: BzDidDoc[]; nextCursor: string | null }> {
    const limit = q.limit ?? 50;
    const sort = q.sort ?? 'number';
    const dir: 1 | -1 = sort.startsWith('-') ? -1 : 1;
    const byNumber = sort.endsWith('number');
    const c = decodeCursor(q.cursor);
    if (q.cursor && !c) throw new ApiError(400, 'validation_failed', 'cursor is not valid');
    const cur: Filter = c ? (byNumber ? { _id: { [dir === 1 ? '$gt' : '$lt']: c.id } } : afterCursor('updated_at', c, dir)) : {};
    const filter: Filter = { $and: [...and, cur] };
    const rows = await this.dids()
      .find(filter as never, { sort: byNumber ? { _id: dir } : { updated_at: dir, _id: dir }, limit: limit + 1 })
      .toArray();
    const more = rows.length > limit;
    const slice = more ? rows.slice(0, limit) : rows;
    const last = slice[slice.length - 1];
    const nextCursor = more && last ? (byNumber ? encodeCursor(new Date(0), last._id) : encodeCursor(last.updated_at, last._id)) : null;
    return { rows: slice as BzDidDoc[], nextCursor };
  }

  private async pageViews(scope: BzScope, and: Filter[] | null, q: DidFiltersQuery): Promise<Page<BzDidView>> {
    if (!and) return { items: [], nextCursor: null };
    const { rows, nextCursor } = await this.page(and, q);
    return { items: await buildDidViews(this.d, rows, scope.appId), nextCursor };
  }

  /** Numbers allocated to the application (binding-filtered), optionally narrowed to one tenant. */
  private async allocatedNumbers(scope: BzScope, tenantId?: string | null): Promise<string[]> {
    const f: Filter = { app_id: scope.appId, ...tenantFilter(scope) };
    if (tenantId !== undefined) {
      if (tenantId === null) return [];
      if (scope.tenantIds !== null && !scope.tenantIds.includes(tenantId)) return [];
      f.tenant_id = tenantId;
    }
    const rows = await this.allocations().find(f as never, { projection: { _id: 1 }, limit: ID_CAP }).toArray();
    return rows.map((r) => r._id);
  }

  // ------------------------------------------------------------------------ app-facing lists

  async list(scope: BzScope, query: DidFiltersQuery): Promise<Page<BzDidView>> {
    let tenantId: string | null | undefined;
    if (query.workstationId) tenantId = (await this.d.access.workstationInScope(scope, query.workstationId)).tenant_id;
    const ids = await this.allocatedNumbers(scope, tenantId);
    const and = await this.filterOf(query);
    return this.pageViews(scope, and && [{ _id: { $in: ids } }, ...and], query);
  }

  async listForWorkstation(scope: BzScope, workstationId: string, query: DidFiltersQuery): Promise<Page<BzDidView>> {
    return this.list(scope, { ...query, workstationId });
  }

  async listInvalid(scope: BzScope, query: DidFiltersQuery): Promise<Page<BzDidView>> {
    let tenantId: string | null | undefined;
    if (query.workstationId) tenantId = (await this.d.access.workstationInScope(scope, query.workstationId)).tenant_id;
    const ids = await this.allocatedNumbers(scope, tenantId);
    const and = await this.filterOf({ ...query, health: undefined });
    return this.pageViews(scope, and && [{ _id: { $in: ids } }, { 'health.state': { $in: ['degraded', 'invalid'] } }, ...and], query);
  }

  /** Mongo filter of the DIDs an application may take: D4 visibility, pool, operators, regions (+ its own live reservations). */
  private async availableFilter(scope: BzScope): Promise<Filter[] | null> {
    const ent = await this.d.entitlements.get(scope.appId);
    const and: Filter[] = [{ enabled: true, provider_status: 'active', sharing: { $ne: 'shared' }, operational_status: { $ne: 'maintenance' } }];
    const mine = await this.d.store.col<DidReservationDoc>('did_reservations').find({ app_id: scope.appId, state: 'active', expires_at: { $gt: this.d.now() } }, { projection: { _id: 1 } }).toArray();
    and.push({ $or: [{ allocation_status: 'available' }, ...(mine.length ? [{ allocation_status: 'reserved', reservation_id: { $in: mine.map((r) => r._id) } }] : [])] });
    if (ent.did_pool !== 'all_available') and.push({ offered_app_ids: scope.appId });
    if (ent.allowed_operators.length) {
      const trunks = await this.d.store.col<{ _id: string }>('sip_trunks').find({ operator: { $in: ent.allowed_operators as never[] } }, { projection: { _id: 1 } }).toArray();
      if (!trunks.length) return null;
      and.push({ trunk_id: { $in: trunks.map((t) => t._id) } });
    }
    if (ent.allowed_regions.length) and.push({ region: { $in: ent.allowed_regions } });
    return and;
  }

  async listAvailable(scope: BzScope, query: DidFiltersQuery): Promise<Page<BzDidView>> {
    if (scope.actor.type === 'application') {
      const ent = await this.d.entitlements.cached(scope.appId);
      if (!ent.did_self_service) throw new ApiError(403, 'self_service_disabled', 'numbers are assigned by the owner for this application (DID self-service is off)');
    }
    // A pool is not part of any workstation: a token bound to workstations does not browse it.
    if (scope.tenantIds !== null) return { items: [], nextCursor: null };
    await this.d.services().didLifecycle.expireReservations();
    const base = await this.availableFilter(scope);
    const and = await this.filterOf({ ...query, allocationStatus: undefined, providerStatus: undefined });
    return this.pageViews(scope, base && and && [...base, ...and], query);
  }

  // ------------------------------------------------------------------------ single DID

  /** true when an application may see an UNALLOCATED DID (pool rule + its own reservation); used by access.didInScope. */
  private async visibleToApp(scope: BzScope, doc: BzDidDoc): Promise<boolean> {
    if (scope.actor.type === 'application') {
      const ent = await this.d.entitlements.cached(scope.appId);
      if (!ent.did_self_service) return false;
    }
    if (doc.allocation_status === 'reserved') {
      const r = doc.reservation_id ? await this.d.store.col<DidReservationDoc>('did_reservations').findOne({ _id: doc.reservation_id }) : null;
      if (!r || r.app_id !== scope.appId) return false; // someone else's reservation does not exist for this application
    } else if (doc.allocation_status !== 'available') return false;
    if (!doc.enabled || doc.provider_status !== 'active') return false;
    const ent = await this.d.entitlements.get(scope.appId);
    const operator = (await operatorsOf(this.d, [doc.trunk_id])).get(doc.trunk_id) ?? null;
    return didVisible(doc, scope.appId, ent, operator);
  }

  async get(scope: BzScope, didId: string): Promise<BzDidView> {
    const { did } = await this.d.access.didInScope(scope, didId, { visible: (x) => this.visibleToApp(scope, x) });
    return (await buildDidViews(this.d, [did], scope.appId))[0]!;
  }

  async view(doc: BzDidDoc, opts: DidViewOptions): Promise<BzDidView> {
    const v = (await buildDidViews(this.d, [doc], opts.appId))[0]!;
    return opts.activeCalls === undefined ? v : { ...v, activeCalls: opts.activeCalls };
  }

  async history(scope: BzScope, didId: string, query: ListAgenciesQuery): Promise<Page<BzDidHistoryEntryView>> {
    let number: string;
    try {
      number = (await this.d.access.didInScope(scope, didId)).did._id;
    } catch (err) {
      // A DID this application released still has its history here; another application's DID stays 404.
      if (!(err instanceof ApiError) || err.status !== 404) throw err;
      const doc = await this.dids().findOne({ did_id: didId }, { projection: { _id: 1 } });
      const mine = doc ? await this.d.store.col<DidAssignmentHistoryDoc>('did_assignment_history').findOne({ did: doc._id, app_id: scope.appId, ...tenantFilter(scope) }) : null;
      if (!doc || !mine) throw err;
      number = doc._id;
    }
    const limit = query.limit ?? 50;
    const c = decodeCursor(query.cursor);
    if (query.cursor && !c) throw new ApiError(400, 'validation_failed', 'cursor is not valid');
    const rows = await this.d.store
      .col<DidAssignmentHistoryDoc>('did_assignment_history')
      .find({ did: number, app_id: scope.appId, ...tenantFilter(scope), ...afterCursor('started_at', c, -1) } as never, { sort: { started_at: -1, _id: -1 }, limit: limit + 1 })
      .toArray();
    const more = rows.length > limit;
    const slice = more ? rows.slice(0, limit) : rows;
    const last = slice[slice.length - 1];
    return { items: slice.map(historyView), nextCursor: more && last ? encodeCursor(last.started_at, last._id) : null };
  }

  async usage(scope: BzScope, didId: string, range: { from?: string; to?: string }): Promise<DidUsageView> {
    const { did, allocation } = await this.d.access.didInScope(scope, didId);
    if (!allocation) throw new ApiError(409, 'did_not_assigned', 'the number is not assigned to this application');
    const now = this.d.now();
    const today = now.toISOString().slice(0, 10);
    const from = range.from ?? `${today.slice(0, 7)}-01`;
    const to = range.to ?? today;
    if (!DAY_RE.test(from) || !DAY_RE.test(to) || from > to) throw new ApiError(400, 'validation_failed', 'from/to must be YYYY-MM-DD days with from <= to');
    const start = new Date(`${from}T00:00:00.000Z`);
    const end = new Date(new Date(`${to}T00:00:00.000Z`).getTime() + 86_400_000);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end.getTime() - start.getTime() > 400 * 86_400_000) throw new ApiError(400, 'validation_failed', 'the range is at most 400 days');
    const agg = await this.d.store
      .col('call_sessions')
      .aggregate<{ _id: string | null; n: number; answered: number; talk: number }>([
        { $match: { did: did._id, app_id: scope.appId, created_at: { $gte: start, $lt: end } } },
        { $group: { _id: '$direction', n: { $sum: 1 }, answered: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$answered_at', null] }, null] }, 1, 0] } }, talk: { $sum: { $ifNull: ['$talk_seconds', 0] } } } },
      ])
      .toArray();
    const calls = { inbound: 0, outbound: 0, answered: 0, talkSeconds: 0 };
    for (const r of agg) {
      if (r._id === 'inbound') calls.inbound += r.n;
      if (r._id === 'outbound') calls.outbound += r.n;
      calls.answered += r.answered;
      calls.talkSeconds += r.talk;
    }
    const escaped = did._id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rental = await this.d.store
      .col<{ _id: string }>('usage_records')
      .find({ kind: 'did_rental', app_id: scope.appId, _id: { $regex: `^did:${escaped}:` }, occurred_at: { $gte: start, $lt: end } } as never, { projection: { _id: 1 }, limit: 400 })
      .toArray();
    let accrued: DidUsageView['accruedRental'] = null;
    const cost = did.monthly_cost ?? null;
    if (cost) {
      let sum = 0;
      for (const r of rental) {
        const day = r._id.split(':').pop()!;
        const [y, m] = day.split('-').map(Number);
        const dim = new Date(Date.UTC(y!, m!, 0)).getUTCDate();
        sum += cost.amount_minor / dim;
      }
      accrued = { amountMinor: Math.round(sum), currency: cost.currency };
    }
    const live = (await activeCallCounts(this.d, [did._id], scope.appId)).get(did._id) ?? 0;
    return {
      didId,
      number: did._id,
      from,
      to,
      activeCalls: live,
      calls,
      rentalDays: rental.length,
      monthlyCost: cost ? { amountMinor: cost.amount_minor, currency: cost.currency } : null,
      accruedRental: accrued,
    };
  }

  // ------------------------------------------------------------------------ owner catalog

  private async ownerRows(docs: readonly BzDidDoc[]): Promise<OwnerDidRow[]> {
    const numbers = docs.map((x) => x._id);
    const [allocs, ops, live] = await Promise.all([
      numbers.length ? this.allocations().find({ _id: { $in: numbers } }).toArray() : [],
      operatorsOf(this.d, docs.map((x) => x.trunk_id)),
      activeCallCounts(this.d, numbers),
    ]);
    const alloc = new Map(allocs.map((a) => [a._id, a]));
    return docs.map((x) => {
      const a = alloc.get(x._id);
      const h = x.health ?? OK_HEALTH;
      const cap = x.capabilities ?? { inbound: true, outbound: true, caller_id: true };
      return {
        number: x._id,
        didId: x.did_id ?? null,
        trunkId: x.trunk_id,
        operator: ops.get(x.trunk_id) ?? null,
        label: x.label,
        enabled: x.enabled,
        providerStatus: x.provider_status ?? 'unknown',
        allocationStatus: x.allocation_status ?? (a ? 'assigned' : 'available'),
        operationalStatus: x.operational_status ?? 'unknown',
        health: { state: h.state, failureClass: h.failure_class ?? null, failureReason: h.failure_reason ?? null, since: iso(h.since) },
        country: x.country ?? null,
        region: x.region ?? null,
        numberType: x.number_type ?? 'unknown',
        capabilities: { inbound: cap.inbound, outbound: cap.outbound, callerId: cap.caller_id },
        sharing: x.sharing ?? 'dedicated',
        maxConcurrent: x.max_concurrent ?? null,
        monthlyCost: x.monthly_cost ? { amountMinor: x.monthly_cost.amount_minor, currency: x.monthly_cost.currency } : null,
        offeredAppIds: x.offered_app_ids ?? [],
        appId: a?.app_id ?? null,
        tenantId: a?.tenant_id ?? null,
        activeCalls: live.get(x._id) ?? 0,
        version: x.version ?? 0,
        updatedAt: x.updated_at.toISOString(),
      } satisfies OwnerDidRow;
    });
  }

  async ownerList(query: OwnerDidListQuery): Promise<Page<OwnerDidRow>> {
    const and = await this.filterOf(query, { trunkId: query.trunkId, sharing: query.sharing });
    if (!and) return { items: [], nextCursor: null };
    if (query.appId) {
      const ids = (await this.allocations().find({ app_id: query.appId }, { projection: { _id: 1 }, limit: ID_CAP }).toArray()).map((r) => r._id);
      and.push({ _id: { $in: ids } });
    }
    const { rows, nextCursor } = await this.page(and, query);
    return { items: await this.ownerRows(rows), nextCursor };
  }

  async ownerExportCsv(query: OwnerDidListQuery): Promise<string> {
    const head = ['number', 'did_id', 'operator', 'trunk_id', 'label', 'enabled', 'provider_status', 'allocation_status', 'operational_status', 'health', 'country', 'region', 'number_type', 'sharing', 'max_concurrent', 'monthly_cost_minor', 'currency', 'app_id', 'tenant_id', 'active_calls'];
    const lines = [head.join(',')];
    let cursor: string | undefined;
    let n = 0;
    do {
      const p = await this.ownerList({ ...query, cursor, limit: 200, sort: 'number' });
      for (const r of p.items) {
        lines.push(
          [r.number, r.didId ?? '', r.operator ?? '', r.trunkId, r.label, String(r.enabled), r.providerStatus, r.allocationStatus, r.operationalStatus, r.health.state, r.country ?? '', r.region ?? '', r.numberType, r.sharing, r.maxConcurrent === null ? '' : String(r.maxConcurrent), r.monthlyCost ? String(r.monthlyCost.amountMinor) : '', r.monthlyCost?.currency ?? '', r.appId ?? '', r.tenantId ?? '', String(r.activeCalls)]
            .map(csvCell)
            .join(','),
        );
        n++;
      }
      cursor = p.nextCursor ?? undefined;
    } while (cursor && n < EXPORT_MAX);
    return lines.join('\n') + '\n';
  }

  private async audit(actor: Actor, meta: RequestMeta, action: string, number: string, details: Record<string, unknown>, tx: import('../database/mongo').Tx) {
    await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action, targetType: 'did_number', targetId: number, result: 'success', ip: meta.ip ?? null, requestId: meta.requestId ?? null, details }, tx);
  }

  /** Writes one owner change of a DID inside `tx`: version guard, audit, and the change feed + `did.updated` of the holding application. */
  private async commitOwnerChange(tx: import('../database/mongo').Tx, cur: BzDidDoc, set: Record<string, unknown>, actor: Actor, meta: RequestMeta, action: string, changed: string[]): Promise<BzDidDoc> {
    const guard: Filter = cur.version === undefined ? { _id: cur._id, version: { $exists: false } } : { _id: cur._id, version: cur.version };
    const version = nextVersion(cur.version);
    const after = await this.dids().findOneAndUpdate(guard as never, { $set: { ...set, version, updated_at: this.d.now() } } as never, { session: tx, returnDocument: 'after' });
    if (!after) throw new ApiError(409, 'version_conflict', 'the number changed meanwhile', { currentVersion: cur.version ?? 0 });
    await this.audit(actor, meta, action, cur._id, { changed, version }, tx);
    const alloc = await this.allocations().findOne({ _id: cur._id }, { session: tx });
    if (alloc) {
      const view = (await buildDidViews(this.d, [after], alloc.app_id, tx))[0]!;
      const ws = view.assignment;
      await this.d.emitter.emit(tx, {
        appId: alloc.app_id,
        tenantId: alloc.tenant_id,
        workstationId: ws?.workstationId ?? null,
        agencyId: ws?.agencyId ?? null,
        resource: { type: 'did', id: view.id, version },
        op: 'upsert',
        view,
        event: { type: 'did.updated', data: { didId: view.id, number: view.number, changed }, dedupeKey: `did.updated:${view.id}:${version}` },
      });
    }
    return after as BzDidDoc;
  }

  async ownerUpdate(number: string, raw: OwnerDidUpdateInput, actor: Actor, meta: RequestMeta): Promise<BzDidDoc> {
    const parsed = OwnerDidUpdateInput.safeParse(raw);
    if (!parsed.success) throw new ApiError(400, 'validation_failed', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
    const input = parsed.data;
    const now = this.d.now();
    const out = await this.d.store.transaction(async (tx) => {
      const cur = (await this.dids().findOne({ _id: number }, { session: tx })) as BzDidDoc | null;
      if (!cur) throw new ApiError(404, 'not_found', 'DID not found');
      if (input.expectedVersion !== undefined && input.expectedVersion !== (cur.version ?? 0)) {
        throw new ApiError(409, 'version_conflict', `the number changed (version ${cur.version ?? 0})`, { currentVersion: cur.version ?? 0 });
      }
      const set: Record<string, unknown> = {};
      const changed: string[] = [];
      const put = (k: string, field: string, v: unknown) => {
        set[field] = v;
        changed.push(k);
      };
      if (input.providerStatus !== undefined) {
        put('providerStatus', 'provider_status', input.providerStatus);
        set.provider_status_source = 'owner';
        set.provider_status_at = now;
      }
      if (input.country !== undefined) put('country', 'country', input.country);
      if (input.region !== undefined) put('region', 'region', input.region);
      if (input.numberType !== undefined) put('numberType', 'number_type', input.numberType);
      if (input.capabilities !== undefined) put('capabilities', 'capabilities', { inbound: input.capabilities.inbound, outbound: input.capabilities.outbound, caller_id: input.capabilities.callerId });
      if (input.maxConcurrent !== undefined) put('maxConcurrent', 'max_concurrent', input.maxConcurrent);
      if (input.monthlyCost !== undefined) put('monthlyCost', 'monthly_cost', input.monthlyCost === null ? null : { amount_minor: input.monthlyCost.amountMinor, currency: input.monthlyCost.currency });
      if (input.offeredAppIds !== undefined) put('offeredAppIds', 'offered_app_ids', [...new Set(input.offeredAppIds)]);
      if (input.meta !== undefined) put('meta', 'meta', input.meta);
      if (input.sharing !== undefined) {
        if (input.sharing === 'shared') {
          const routed = cur.route_endpoint_id || (await this.d.store.col('did_routes').findOne({ _id: number as never }, { session: tx }));
          if (!routed) throw new ApiError(422, 'validation_failed', 'a shared number needs a routing target first (IVR flow, AI agent or voice endpoint)');
          const alloc = await this.allocations().findOne({ _id: number }, { session: tx });
          if (alloc && alloc.tenant_id !== null) throw new ApiError(409, 'conflict', 'a shared number cannot belong to one tenant: release it first, then allocate it to the application without a tenant');
        }
        put('sharing', 'sharing', input.sharing);
      }
      if (!changed.length) return cur;
      return this.commitOwnerChange(tx, cur, set, actor, meta, 'bizenly.did.update', changed);
    });
    this.d.didRoutes.invalidate();
    if (input.providerStatus !== undefined) {
      // D10: the operator status drives the health of the number; the health service decides (best effort, never blocks the edit).
      await this.d.services().didHealth.evaluate(number, 'owner').catch((e: unknown) => {
        if (!(e instanceof ApiError && e.status === 501)) this.d.log('warn', `DID health evaluation after provider status change failed: ${String(e)}`);
      });
    }
    const alloc = await this.allocations().findOne({ _id: number });
    if (alloc) this.d.emitter.nudge(alloc.app_id);
    return out;
  }

  async ownerSetMaintenance(number: string, on: boolean, reason: string | null, actor: Actor, meta: RequestMeta): Promise<BzDidDoc> {
    const out = await this.d.store.transaction(async (tx) => {
      const cur = (await this.dids().findOne({ _id: number }, { session: tx })) as BzDidDoc | null;
      if (!cur) throw new ApiError(404, 'not_found', 'DID not found');
      const now = this.d.now();
      const status = (cur.operational_status ?? 'unknown') as string;
      if (on && status === 'maintenance') return cur;
      if (!on && status !== 'maintenance') return cur;
      const set = { operational_status: on ? 'maintenance' : 'unknown', operational_status_at: now };
      return this.commitOwnerChange(tx, cur, set, actor, meta, on ? 'bizenly.did.maintenance_on' : 'bizenly.did.maintenance_off', ['operationalStatus', ...(reason ? ['reason'] : [])]);
    });
    const alloc = await this.allocations().findOne({ _id: number });
    if (alloc) this.d.emitter.nudge(alloc.app_id);
    return out;
  }

  async ownerRetire(number: string, reason: string | null, actor: Actor, meta: RequestMeta): Promise<BzDidDoc> {
    return this.d.store.transaction(async (tx) => {
      const cur = (await this.dids().findOne({ _id: number }, { session: tx })) as BzDidDoc | null;
      if (!cur) throw new ApiError(404, 'not_found', 'DID not found');
      if (cur.allocation_status === 'retired') return cur;
      if (await this.allocations().findOne({ _id: number }, { session: tx })) throw new ApiError(409, 'conflict', 'the number is assigned to an application: release it first');
      const now = this.d.now();
      if (cur.reservation_id) {
        await this.d.store.col<DidReservationDoc>('did_reservations').updateOne({ _id: cur.reservation_id, state: 'active' }, { $set: { state: 'cancelled', ended_at: now } }, { session: tx });
      }
      const set = { allocation_status: 'retired', reservation_id: null, provider_status: 'disconnected', provider_status_source: 'owner', provider_status_at: now };
      return this.commitOwnerChange(tx, cur, set, actor, meta, 'bizenly.did.retire', ['allocationStatus', 'providerStatus', ...(reason ? ['reason'] : [])]);
    });
  }
}
