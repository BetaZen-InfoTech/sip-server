import type { RequestMeta } from '../apps/application.service';
import type { ApplicationDoc } from '../apps/application.service';
import type { VoiceAccountDoc } from '../apps/tenancy.service';
import { ApiError } from '../http/http-support';
import type { MetaConnectionDoc } from '../integrations/meta/model';
import type { BzChangeView, BzChangesView, BzSnapshotView, BzSyncStatusView } from '../public-api/bizenly-int-contract';
import type { EndpointDoc } from '../telephony/sip.service';
import { tenantFilter } from './access';
import type { BizenlyDeps } from './deps';
import { allocationView } from './capacity-model';
import {
  CHANGE_RETENTION_DAYS,
  DidFiltersQuery,
  ListAgenciesQuery,
  ListWorkstationsQuery,
  SNAPSHOT_RESOURCES,
  type ChannelAllocationDoc,
  type ExternalWorkstationDoc,
  type IntegrationChangeDoc,
  type IntegrationSyncCursorDoc,
  type IntegrationSyncLogDoc,
  type ResyncInput,
  type SnapshotResource,
  type SyncChangesQuery,
  type SyncSnapshotQuery,
} from './model';
import type { Actor, BzScope, OperationAccepted, ReconcileReport, SyncService } from './ports';
import { Reconciler } from './sync-reconcile';
import { decodeSnapshotCursor, encodeSnapshotCursor, sipEndpointView, whatsappAccountView } from './sync-views';

/** No `sync/changes` pull for this long while changes are waiting = the replica is stale. */
export const SYNC_STALE_MS = 10 * 60_000;
/** Periodic reconciliation (D12). */
export const RECONCILE_EVERY_MS = 60 * 60_000;
const SYSTEM: Actor = { type: 'system', id: 'sync-tick' };

/**
 * D12 / spec 25: snapshot + change feed + reconciliation.
 *
 * Consistency model: `snapshot` reads the feed head (`snapshotCursor`) BEFORE the first page and carries it on every page, so
 * every change committed while the pages are read has seq > snapshotCursor. A client applies the snapshot and then
 * `changes` from `snapshotCursor`. Items of a page may already include a newer state than snapshotCursor; replaying the
 * change that produced it is harmless because a change is applied only when its `version` is higher than the stored one
 * ((resourceType, resourceId, version) is the idempotency key; a delete with a version >= stored removes the row).
 *
 * Conflict semantics (no last-write-wins): the controller is authoritative for infrastructure status, DID allocation, channel
 * in-use, call state, CDR and usage; Bizenly for displayName, agencyName, externalTenantId, subscriptionId, services,
 * metadata and the defaults it chose. Bizenly-owned fields change only by PATCH with expectedVersion (409 version_conflict),
 * controller-owned fields are never accepted (422 field_not_writable); reconciliation always moves a stored value to the value
 * the controller derives, never the other way round.
 */
export class Sync implements SyncService {
  private readonly reconciler: Reconciler;

  constructor(private readonly d: BizenlyDeps) {
    this.reconciler = new Reconciler(d);
  }

  private cursors() {
    return this.d.store.col<IntegrationSyncCursorDoc>('integration_sync_cursors');
  }

  // ------------------------------------------------------------------------ snapshot

  async snapshot(scope: BzScope, query: SyncSnapshotQuery): Promise<BzSnapshotView> {
    const cur = decodeSnapshotCursor(query.cursor);
    const first = cur === null;
    const seq = cur ? cur.s : await this.d.emitter.latestSeq(scope.appId); // BEFORE paging
    const page = await this.page(scope, query.resource, cur?.k ?? null, query.limit);
    if (first) await this.log(scope, 'snapshot', 'ok', query.resource, `snapshot of ${query.resource} started at seq ${seq}`, { seq });
    const nextCursor = page.next === null ? null : encodeSnapshotCursor({ s: seq, k: page.next });
    if (nextCursor === null) await this.completed(scope, query.resource, seq);
    return { resource: query.resource, items: page.items, nextCursor, snapshotCursor: String(seq) };
  }

  /** One page of current views of one resource type, binding-filtered, in a stable key order. */
  private async page(scope: BzScope, resource: SnapshotResource, k: string | null, limit: number): Promise<{ items: Record<string, unknown>[]; next: string | null }> {
    const svc = this.d.services();
    const as = (v: unknown) => v as Record<string, unknown>;
    switch (resource) {
      case 'workstations': {
        const p = await svc.workstations.list(scope, ListWorkstationsQuery.parse({ limit, ...(k ? { cursor: k } : {}) }));
        return { items: p.items.map(as), next: p.nextCursor };
      }
      case 'agencies': {
        const p = await svc.workstations.listAgencies(scope, ListAgenciesQuery.parse({ limit, ...(k ? { cursor: k } : {}) }));
        return { items: p.items.map(as), next: p.nextCursor };
      }
      case 'dids': {
        const p = await svc.didInventory.list(scope, DidFiltersQuery.parse({ limit, sort: 'number', ...(k ? { cursor: k } : {}) }));
        return { items: p.items.map(as), next: p.nextCursor };
      }
      case 'channel_allocations': {
        const rows = await this.d.store
          .col<ChannelAllocationDoc>('channel_allocations')
          .find({ app_id: scope.appId, ...tenantFilter(scope), ...(k ? { _id: { $gt: k } } : {}) })
          .sort({ _id: 1 })
          .limit(limit + 1)
          .toArray();
        return this.keyed(rows, limit, (r) => as(allocationView(r)));
      }
      case 'sip_endpoints': {
        const rows = await this.d.store
          .col<VoiceAccountDoc>('voice_accounts')
          .find({ app_id: scope.appId, ...tenantFilter(scope), ...(k ? { _id: { $gt: k } } : {}) })
          .sort({ _id: 1 })
          .limit(limit + 1)
          .toArray();
        const shown = rows.slice(0, limit);
        const eps = new Map((await this.d.store.col<EndpointDoc>('sip_endpoints').find({ _id: { $in: shown.map((r) => r.endpoint_id) } }).toArray()).map((e) => [e._id, e]));
        const dids = new Set(shown.map((r) => eps.get(r.endpoint_id)?.outbound_did).filter((x): x is string => !!x));
        const idOf = new Map((await this.d.store.col<{ _id: string; did_id?: string }>('did_numbers').find({ _id: { $in: [...dids] } }).toArray()).map((n) => [n._id, n.did_id ?? null]));
        return this.keyed(rows, limit, (r) => {
          const ep = eps.get(r.endpoint_id) ?? null;
          return as(sipEndpointView(r, ep, ep?.outbound_did ? (idOf.get(ep.outbound_did) ?? null) : null));
        });
      }
      case 'whatsapp_accounts': {
        const rows = await this.d.store
          .col<MetaConnectionDoc>('meta_connections')
          .find({ app_id: scope.appId, ...tenantFilter(scope), ...(k ? { _id: { $gt: k } } : {}) })
          .sort({ _id: 1 })
          .limit(limit + 1)
          .toArray();
        const shown = rows.slice(0, limit);
        const ws = new Map(
          (await this.d.store.col<ExternalWorkstationDoc>('external_workstations').find({ app_id: scope.appId, tenant_id: { $in: shown.map((r) => r.tenant_id).filter((x): x is string => !!x) } }).toArray()).map((w) => [w.tenant_id, w]),
        );
        return this.keyed(rows, limit, (r) => {
          const w = r.tenant_id ? ws.get(r.tenant_id) : undefined;
          return as(whatsappAccountView(r, w?.workstation_id ?? null, !w || w.status === 'active'));
        });
      }
      case 'entitlements': {
        // application-wide: a token bound to tenants does not see it (its change rows carry no tenant either)
        if (scope.tenantIds !== null || k !== null) return { items: [], next: null };
        return { items: [as(await this.d.entitlements.view(scope.appId))], next: null };
      }
    }
  }

  private keyed<T extends { _id: string }>(rows: T[], limit: number, view: (r: T) => Record<string, unknown>): { items: Record<string, unknown>[]; next: string | null } {
    const more = rows.length > limit;
    const shown = more ? rows.slice(0, limit) : rows;
    return { items: shown.map(view), next: more ? shown[shown.length - 1]!._id : null };
  }

  /** A resource's last page was served: remember it; when all resource types completed, the first snapshot evidence is real. */
  private async completed(scope: BzScope, resource: SnapshotResource, seq: number): Promise<void> {
    const now = this.d.now();
    await this.cursors().updateOne({ _id: scope.appId }, { $setOnInsert: { last_cursor: null, last_changes_at: null, last_snapshot_at: null, last_snapshot_cursor: null }, $set: { updated_at: now } }, { upsert: true }).catch(() => undefined);
    await this.cursors().updateOne({ _id: scope.appId }, { $set: { [`snapshots.${resource}`]: { at: now, cursor: seq } } });
    const doc = (await this.cursors().findOne({ _id: scope.appId })) as (IntegrationSyncCursorDoc & { snapshots?: Record<string, { at: Date; cursor: number }> }) | null;
    const done = doc?.snapshots ?? {};
    await this.log(scope, 'snapshot', 'ok', resource, `snapshot of ${resource} served up to seq ${seq}`, { seq });
    if (!SNAPSHOT_RESOURCES.every((r) => done[r])) return;
    const oldest = Math.min(...SNAPSHOT_RESOURCES.map((r) => done[r]!.cursor));
    const at = new Date(Math.max(...SNAPSHOT_RESOURCES.map((r) => done[r]!.at.getTime())));
    await this.cursors().updateOne({ _id: scope.appId }, { $set: { last_snapshot_at: at, last_snapshot_cursor: oldest, updated_at: now } });
    // the replica holds everything up to the oldest snapshot cursor: that is its position until it pulls changes
    await this.cursors().updateOne({ _id: scope.appId, $or: [{ last_cursor: null }, { last_cursor: { $lt: oldest } }] } as never, { $set: { last_cursor: oldest } });
    if (scope.actor.type === 'application') await this.d.services().integration.recordEvidence(scope.appId, 'first_snapshot');
  }

  // ------------------------------------------------------------------------ changes

  async changes(scope: BzScope, query: SyncChangesQuery): Promise<BzChangesView> {
    const from = Number(query.cursor);
    const latest = await this.d.emitter.latestSeq(scope.appId);
    if (from > latest) throw new ApiError(400, 'validation_failed', 'cursor: ahead of the change feed; take a new snapshot', { latestSeq: latest });
    if (from < latest) {
      const oldest = await this.d.emitter.oldestSeq(scope.appId);
      // changes (from, oldest) were already removed by the retention TTL: the replica cannot catch up from the feed
      if (oldest === null || from < oldest - 1) {
        throw new ApiError(410, 'cursor_expired', `the cursor is older than the ${CHANGE_RETENTION_DAYS}-day change retention; take a new snapshot`, { oldestSeq: oldest, latestSeq: latest });
      }
    }
    const rows = await this.d.store
      .col<IntegrationChangeDoc>('integration_changes')
      .find({ app_id: scope.appId, seq: { $gt: from, $lte: latest }, ...(await this.bindingFilter(scope)) })
      .sort({ seq: 1 })
      .limit(query.limit + 1)
      .toArray();
    const more = rows.length > query.limit;
    const shown = more ? rows.slice(0, query.limit) : rows;
    // nothing hidden is skipped: without more rows the replica is current up to `latest`, even if the filter dropped rows
    const next = more ? shown[shown.length - 1]!.seq : latest;
    if (scope.actor.type === 'application') await this.touch(scope.appId, from);
    return { items: shown.map((r) => this.changeView(r)), nextCursor: String(next), hasMore: more, latestSeq: latest };
  }

  private changeView(r: IntegrationChangeDoc): BzChangeView {
    return { seq: r.seq, resourceType: r.resource_type, resourceId: r.resource_id, version: r.version, op: r.op, workstationId: r.workstation_id, at: r.at.toISOString(), data: r.data };
  }

  /** A bound token sees the changes of its tenants, plus the agencies of those tenants (the same rows the snapshot shows it). */
  private async bindingFilter(scope: BzScope): Promise<Record<string, unknown>> {
    if (scope.tenantIds === null) return {};
    const agencies = await this.d.store.col<ExternalWorkstationDoc>('external_workstations').distinct('agency_id', { app_id: scope.appId, ...tenantFilter(scope) });
    return { $or: [{ tenant_id: { $in: [...scope.tenantIds] } }, { resource_type: 'agency', resource_id: { $in: agencies.filter((x): x is string => typeof x === 'string') } }] };
  }

  private async touch(appId: string, cursor: number): Promise<void> {
    const now = this.d.now();
    await this.cursors().updateOne({ _id: appId }, { $set: { last_cursor: cursor, last_changes_at: now, updated_at: now }, $setOnInsert: { last_snapshot_at: null, last_snapshot_cursor: null } }, { upsert: true });
  }

  // ------------------------------------------------------------------------ status

  async status(scope: BzScope): Promise<BzSyncStatusView> {
    const [latest, doc, rec] = await Promise.all([
      this.d.emitter.latestSeq(scope.appId),
      this.cursors().findOne({ _id: scope.appId }),
      this.d.store.col<IntegrationSyncLogDoc>('integration_sync_logs').findOne({ app_id: scope.appId, kind: 'reconcile' }, { sort: { at: -1 } }),
    ]);
    const lastCursor = doc?.last_cursor ?? null;
    const lag = lastCursor === null ? null : Math.max(0, latest - lastCursor);
    const ref = doc?.last_changes_at ?? doc?.last_snapshot_at ?? null;
    const behind = latest > 0 && (lag === null || lag > 0);
    const stale = behind && (ref === null || this.d.now().getTime() - ref.getTime() > SYNC_STALE_MS);
    return {
      applicationId: scope.appId,
      latestSeq: latest,
      lastCursor,
      lag,
      lastChangesAt: doc?.last_changes_at?.toISOString() ?? null,
      lastSnapshotAt: doc?.last_snapshot_at?.toISOString() ?? null,
      stale,
      retentionDays: CHANGE_RETENTION_DAYS,
      lastReconcile: rec ? { at: rec.at.toISOString(), result: rec.result, detail: rec.detail } : null,
    };
  }

  // ------------------------------------------------------------------------ resync, reconcile, tick

  async resync(scope: BzScope, input: ResyncInput): Promise<OperationAccepted> {
    const op = await this.d.store.transaction(async (tx) => {
      const o = await this.d.operations.create({ appId: scope.appId, kind: 'resync', resource: { type: 'entitlements', id: scope.appId }, tenantId: null, workstationId: null, steps: ['announce', 'reconcile'] }, scope.actor, tx);
      await this.d.emitter.event(tx, {
        appId: scope.appId,
        tenantId: null,
        workstationId: null,
        type: 'integration.resync.requested',
        data: { operationId: o._id, resources: input.resources ?? [...SNAPSHOT_RESOURCES], reason: input.reason ?? null, requestedBy: scope.actor.type },
        dedupeKey: `integration.resync.requested:${o._id}`,
      });
      await this.d.audit.append(
        { actorType: scope.actor.type, actorId: scope.actor.id, action: 'bizenly.sync.resync', targetType: 'application', targetId: scope.appId, result: 'success', ip: scope.meta.ip ?? null, requestId: scope.meta.requestId ?? null, details: { operationId: o._id, resources: input.resources ?? 'all' } },
        tx,
      );
      return o;
    });
    this.d.emitter.nudge(scope.appId);
    await this.log(scope, 'resync', 'ok', null, `resync requested${input.reason ? `: ${input.reason}` : ''}`, {}, op._id);
    await this.d.operations.step(op._id, 'announce', 'done', 'integration.resync.requested published');
    await this.d.operations.step(op._id, 'reconcile', 'running');
    let final;
    try {
      const report = await this.reconciler.run(scope.appId, scope.actor, scope.meta, op._id);
      if (report.result === 'failed') {
        await this.d.operations.step(op._id, 'reconcile', 'failed', 'reconciliation failed');
        final = await this.d.operations.fail(op._id, { code: 'reconcile_failed', message: 'reconciliation failed; see the sync log' });
      } else {
        await this.d.operations.step(op._id, 'reconcile', 'done', report.result === 'ok' ? 'no drift' : `repaired ${Object.values(report.repaired).reduce((a, b) => a + b, 0)}, reported ${report.reported.length}`);
        final = await this.d.operations.succeed(op._id, { reconcile: { result: report.result, repaired: report.repaired, reported: report.reported.length } });
      }
    } catch (err) {
      await this.d.operations.step(op._id, 'reconcile', 'failed', 'reconciliation failed').catch(() => undefined);
      final = await this.d.operations.fail(op._id, { code: 'reconcile_failed', message: err instanceof ApiError ? err.message : 'reconciliation failed' });
    }
    return { operation: this.d.operations.view(final) };
  }

  reconcile(appId: string, actor: Actor, meta: RequestMeta): Promise<ReconcileReport> {
    return this.reconciler.run(appId, actor, meta);
  }

  async tick(): Promise<void> {
    const apps = await this.d.store.col<ApplicationDoc>('applications').find({ kind: 'bizenly', status: { $ne: 'disabled' } }, { projection: { _id: 1 } }).limit(500).toArray();
    const logs = this.d.store.col<IntegrationSyncLogDoc>('integration_sync_logs');
    const cutoff = new Date(this.d.now().getTime() - RECONCILE_EVERY_MS);
    for (const a of apps) {
      try {
        if (await logs.findOne({ app_id: a._id, kind: 'reconcile', at: { $gt: cutoff } }, { projection: { _id: 1 } })) continue;
        await this.reconciler.run(a._id, SYSTEM, {});
      } catch (err) {
        await this.reconciler.log(a._id, 'failure', 'failed', { detail: `periodic reconciliation: ${err instanceof Error ? err.message : String(err)}` });
      }
    }
  }

  private log(scope: BzScope, kind: 'snapshot' | 'resync', result: 'ok' | 'drift' | 'failed', resource: string | null, detail: string, counts: Record<string, number> = {}, operationId: string | null = null): Promise<void> {
    return this.reconciler.log(scope.appId, kind, result, { resource, detail, counts, operationId, actor: scope.actor });
  }
}
