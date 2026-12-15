import type { Tx } from '../database/mongo';
import { FINAL_STATES } from '../telephony/call-model';
import type { BzDidHistoryEntryView, BzDidReservationView, BzDidView } from '../public-api/bizenly-int-contract';
import type { BizenlyDeps } from './deps';
import {
  didVisible,
  trunkRef,
  type BzDidAllocationDoc,
  type BzDidDoc,
  type DidAssignmentHistoryDoc,
  type DidHealth,
  type DidReservationDoc,
  type ExternalWorkstationDoc,
} from './model';

/** Shared helpers of DidInventory / DidLifecycle (and available to the release/health builders). Pure reads + one announcer. */

export const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

export const OK_HEALTH: DidHealth = { state: 'ok', failure_class: null, failure_reason: null, since: null };

/** `did_numbers._id` (E.164) -> operator of its trunk (null when the trunk is gone). */
export async function operatorsOf(d: BizenlyDeps, trunkIds: readonly string[]): Promise<Map<string, string>> {
  const ids = [...new Set(trunkIds)];
  if (!ids.length) return new Map();
  const rows = await d.store.col<{ _id: string; operator: string }>('sip_trunks').find({ _id: { $in: ids } }, { projection: { operator: 1 } }).toArray();
  return new Map(rows.map((t) => [t._id, t.operator]));
}

/** Live calls per number (call_sessions not final). Only the numbers asked for are counted. */
export async function activeCallCounts(d: BizenlyDeps, numbers: readonly string[], appId?: string, tx?: Tx): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!numbers.length) return out;
  const rows = await d.store
    .col<{ _id: string; did: string | null }>('call_sessions')
    .aggregate<{ _id: string; n: number }>([
      { $match: { did: { $in: [...numbers] }, state: { $nin: [...FINAL_STATES] }, ...(appId ? { app_id: appId } : {}) } },
      { $group: { _id: '$did', n: { $sum: 1 } } },
    ], tx ? { session: tx } : {})
    .toArray();
  for (const r of rows) out.set(r._id, r.n);
  return out;
}

export async function countLiveCalls(d: BizenlyDeps, number: string, tx?: Tx): Promise<number> {
  // Inbound on the number, or outbound presenting it as caller ID (same rule as the D8 release).
  return d.store.col('call_sessions').countDocuments({ state: { $nin: [...FINAL_STATES] }, $or: [{ did: number }, { direction: 'outbound', from: number }] } as never, tx ? { session: tx } : {});
}

/** Spec 9: a number whose live calls reached its concurrency limit shows `busy`; stored health statuses (maintenance, degraded, ...) win. */
function busyOf(doc: BzDidDoc, active: number): NonNullable<BzDidDoc['operational_status']> {
  const stored = doc.operational_status ?? 'unknown';
  return stored === 'ready' && doc.max_concurrent && active >= doc.max_concurrent ? 'busy' : stored;
}

/** The app-facing DID views of `docs` as seen by application `appId` (assignment/reservation only for its own rows). */
export async function buildDidViews(d: BizenlyDeps, docs: readonly BzDidDoc[], appId: string, tx?: Tx): Promise<BzDidView[]> {
  if (!docs.length) return [];
  const so = tx ? { session: tx } : {};
  const numbers = docs.map((x) => x._id);
  const [allocs, ops] = await Promise.all([
    d.store.col<BzDidAllocationDoc>('did_allocations').find({ _id: { $in: numbers }, app_id: appId }, so).toArray(),
    operatorsOf(d, docs.map((x) => x.trunk_id)),
  ]);
  const alloc = new Map(allocs.map((a) => [a._id, a]));
  const tenantIds = [...new Set(allocs.map((a) => a.tenant_id).filter((x): x is string => !!x))];
  const wsRows = tenantIds.length ? await d.store.col<ExternalWorkstationDoc>('external_workstations').find({ app_id: appId, tenant_id: { $in: tenantIds } }, so).toArray() : [];
  const wsByTenant = new Map(wsRows.map((w) => [w.tenant_id as string, w]));
  const missingTenants = tenantIds.filter((t) => !wsByTenant.has(t));
  const tenantRows = missingTenants.length
    ? await d.store.col<{ _id: string; workstation_id?: string | null; agency_id?: string | null }>('tenants').find({ _id: { $in: missingTenants }, app_id: appId }, so).toArray()
    : [];
  const tenantById = new Map(tenantRows.map((t) => [t._id, t]));
  const epIds = [...new Set(docs.map((x) => x.route_endpoint_id).filter((x): x is string => !!x))];
  const accRows = epIds.length ? await d.store.col<{ _id: string; endpoint_id: string }>('voice_accounts').find({ endpoint_id: { $in: epIds }, app_id: appId }, so).toArray() : [];
  const accByEp = new Map(accRows.map((a) => [a.endpoint_id, a._id]));
  const resIds = [...new Set(docs.map((x) => x.reservation_id).filter((x): x is string => !!x))];
  const resRows = resIds.length ? await d.store.col<DidReservationDoc>('did_reservations').find({ _id: { $in: resIds }, app_id: appId, state: 'active' }, so).toArray() : [];
  const resById = new Map(resRows.map((r) => [r._id, r]));
  const live = await activeCallCounts(d, [...alloc.keys()], appId, tx);

  return docs.map((doc) => {
    const a = alloc.get(doc._id) ?? null;
    const ws = a?.tenant_id ? wsByTenant.get(a.tenant_id) : undefined;
    const tn = a?.tenant_id ? tenantById.get(a.tenant_id) : undefined;
    const r = doc.reservation_id ? resById.get(doc.reservation_id) : undefined;
    const h = doc.health ?? OK_HEALTH;
    const cap = doc.capabilities ?? { inbound: true, outbound: true, caller_id: true };
    return {
      id: doc.did_id as string,
      number: doc._id,
      operator: ops.get(doc.trunk_id) ?? null,
      trunkRef: trunkRef(doc.trunk_id),
      country: doc.country ?? null,
      region: doc.region ?? null,
      numberType: doc.number_type ?? 'unknown',
      capabilities: { inbound: cap.inbound, outbound: cap.outbound, callerId: cap.caller_id },
      providerStatus: doc.provider_status ?? 'unknown',
      allocationStatus: doc.allocation_status ?? 'available',
      operationalStatus: busyOf(doc, live.get(doc._id) ?? 0),
      health: { state: h.state, failureClass: h.failure_class ?? null, failureReason: h.failure_reason ?? null, since: iso(h.since) },
      sharing: doc.sharing ?? 'dedicated',
      maxConcurrent: doc.max_concurrent ?? null,
      activeCalls: live.get(doc._id) ?? 0,
      monthlyCost: doc.monthly_cost ? { amountMinor: doc.monthly_cost.amount_minor, currency: doc.monthly_cost.currency } : null,
      assignment: a
        ? {
            workstationId: ws?.workstation_id ?? tn?.workstation_id ?? null,
            agencyId: ws?.agency_id ?? tn?.agency_id ?? null,
            tenantId: a.tenant_id,
            inboundVoiceAccountId: doc.route_endpoint_id ? (accByEp.get(doc.route_endpoint_id) ?? null) : null,
            assignedAt: a.allocated_at.toISOString(),
          }
        : null,
      reservation: r ? { id: r._id, expiresAt: r.expires_at.toISOString() } : null,
      quarantineUntil: iso(doc.quarantine_until),
      lastVerifiedAt: iso(doc.last_verified_at),
      lastSuccessAt: iso(doc.last_success_at),
      channelPoolId: doc.channel_pool_id ?? null,
      meta: doc.meta ?? {},
      version: doc.version ?? 1,
      updatedAt: doc.updated_at.toISOString(),
    } satisfies BzDidView;
  });
}

export function reservationView(r: DidReservationDoc): BzDidReservationView {
  return { id: r._id, didId: r.did_id, number: r.did, workstationId: r.workstation_id, state: r.state, expiresAt: r.expires_at.toISOString(), createdAt: r.created_at.toISOString() };
}

export function historyView(h: DidAssignmentHistoryDoc): BzDidHistoryEntryView {
  return {
    id: h._id,
    number: h.did,
    workstationId: h.workstation_id,
    agencyId: h.agency_id,
    startedAt: h.started_at.toISOString(),
    endedAt: iso(h.ended_at),
    endReason: h.end_reason,
    replaces: h.replaces,
    replacedBy: h.replaced_by,
  };
}

/**
 * D8 step 15 / D5: a DID became available again. Publishes `did.available` (inside `tx`) to every application that may see it:
 * did_self_service on AND (pool all_available OR offered to it) AND operator/region inside its entitlement lists.
 * The event carries no trunk identity. Safe to call repeatedly (dedupe key includes the DID version).
 */
export async function announceAvailable(d: BizenlyDeps, tx: Tx, doc: BzDidDoc): Promise<number> {
  if (!doc.enabled || (doc.provider_status ?? 'unknown') !== 'active' || (doc.sharing ?? 'dedicated') === 'shared') return 0;
  const rows = await d.store
    .col<{ _id: string; did_pool: 'offered_only' | 'all_available'; allowed_operators: string[]; allowed_regions: string[] }>('app_entitlements')
    .find({ did_self_service: true, $or: [{ did_pool: 'all_available' }, { _id: { $in: doc.offered_app_ids ?? [] } }] }, { limit: 500, session: tx })
    .toArray();
  if (!rows.length) return 0;
  const operator = (await operatorsOf(d, [doc.trunk_id])).get(doc.trunk_id) ?? null;
  let n = 0;
  for (const e of rows) {
    if (!didVisible(doc, e._id, e, operator)) continue;
    await d.emitter.event(tx, {
      appId: e._id,
      tenantId: null,
      workstationId: null,
      type: 'did.available',
      data: { didId: doc.did_id ?? null, number: doc._id, operator, region: doc.region ?? null, numberType: doc.number_type ?? 'unknown' },
      dedupeKey: `did.available:${doc._id}:${doc.version ?? 0}:${e._id}`,
      resource: { type: 'did', id: doc.did_id ?? doc._id, version: doc.version ?? 1 },
    });
    n++;
  }
  return n;
}
