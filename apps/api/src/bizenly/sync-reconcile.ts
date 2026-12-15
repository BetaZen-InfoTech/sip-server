import { randomUUID } from 'node:crypto';
import type { ApplicationDoc, RequestMeta } from '../apps/application.service';
import type { DidAllocationDoc, TenantDoc } from '../apps/tenancy.service';
import { bizenlyWorkstations } from '../apps/bizenly';
import { ApiError } from '../http/http-support';
import type { BizenlyDeps } from './deps';
import { committedOf } from './capacity-model';
import {
  nextVersion,
  tenantStatusOf,
  type AppEntitlementsDoc,
  type BzDidDoc,
  type ChannelAllocationDoc,
  type ChannelReservationDoc,
  type DidAssignmentHistoryDoc,
  type DidReleaseJobDoc,
  type ExternalWorkstationDoc,
  type IntegrationSyncLogDoc,
  type SyncLogKind,
  type SyncLogResult,
} from './model';
import type { Actor, ReconcileReport } from './ports';

/**
 * D12/spec 33 reconciliation: compares what the controller DERIVES (allocations, reservations, mapping, tenants) with what
 * is STORED (status fields, counters, rows) and
 *   - repairs drift that has exactly one safe answer (compare-and-set on the observed value, change feed + audit),
 *   - reports everything else (never guesses: a human decides).
 * Authoritative side per field is the controller (design D12): the repair always moves the stored value to the derived one.
 *
 * Repaired: did allocation_status behind its allocation; channels_committed behind the channel allocations; in_use counters
 * behind the open channel reservations; missing external_workstations rows behind the application mapping; a still active
 * tenant of a workstation that is not active (fail closed).
 * Reported: open assignment history without allocation, allocation without DID row, over-committed channels, a missing or
 * disabled tenant of an active workstation, workstations that left the mapping, decommissioned workstations still mapped.
 */

const OPEN_RELEASE = ['requested', 'waiting_calls', 'cleaning'];
const SYSTEM: Actor = { type: 'system', id: 'sync-reconcile' };

export class Reconciler {
  private readonly running = new Map<string, Promise<ReconcileReport>>();

  constructor(private readonly d: BizenlyDeps) {}

  /** One run per application at a time: a second caller gets the run already in flight. */
  run(appId: string, actor: Actor, meta: RequestMeta, operationId: string | null = null): Promise<ReconcileReport> {
    const cur = this.running.get(appId);
    if (cur) return cur;
    const p = this.exec(appId, actor, meta, operationId).finally(() => this.running.delete(appId));
    this.running.set(appId, p);
    return p;
  }

  async log(appId: string, kind: SyncLogKind, result: SyncLogResult, o: { resource?: string | null; detail?: string | null; counts?: Record<string, number>; operationId?: string | null; actor?: Actor }): Promise<void> {
    const a = o.actor ?? SYSTEM;
    const doc: IntegrationSyncLogDoc = {
      _id: randomUUID(),
      app_id: appId,
      at: this.d.now(),
      kind,
      result,
      resource: o.resource ?? null,
      detail: o.detail ? o.detail.slice(0, 500) : null,
      counts: o.counts ?? {},
      operation_id: o.operationId ?? null,
      actor: { type: a.type, id: a.id },
    };
    try {
      await this.d.store.col<IntegrationSyncLogDoc>('integration_sync_logs').insertOne(doc);
    } catch (err) {
      this.d.log('warn', `sync log not written: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async exec(appId: string, actor: Actor, meta: RequestMeta, operationId: string | null): Promise<ReconcileReport> {
    const app = await this.d.store.col<ApplicationDoc>('applications').findOne({ _id: appId });
    if (!app) throw new ApiError(404, 'not_found', 'application not found');
    if (app.kind !== 'bizenly') throw new ApiError(422, 'app_not_eligible', 'reconciliation is for applications of kind bizenly');
    const repaired: Record<string, number> = {};
    const reported: { code: string; message: string }[] = [];
    const fix = (k: string, n = 1) => {
      repaired[k] = (repaired[k] ?? 0) + n;
    };
    const report = (code: string, message: string) => {
      if (reported.length < 200) reported.push({ code, message });
    };
    let failure: string | null = null;
    try {
      await this.workstations(app, actor, meta, fix, report);
      await this.dids(app, actor, meta, fix, report);
      await this.channels(app, actor, fix, report);
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
      this.d.log('warn', `reconcile of ${appId} failed: ${failure}`);
    }
    const repairedTotal = Object.values(repaired).reduce((a, b) => a + b, 0);
    const result: ReconcileReport['result'] = failure ? 'failed' : repairedTotal > 0 || reported.length > 0 ? 'drift' : 'ok';
    const detail = failure ? `failed: ${failure}` : result === 'ok' ? 'no drift' : `repaired ${repairedTotal}, reported ${reported.length}${reported[0] ? `; first: ${reported[0].code}` : ''}`;
    await this.log(appId, 'reconcile', result, { detail, counts: { ...repaired, reported: reported.length }, operationId, actor });
    if (repairedTotal > 0) {
      await this.d.audit
        .append({ actorType: actor.type, actorId: actor.id, action: 'bizenly.sync.reconciled', targetType: 'application', targetId: appId, result: 'success', ip: meta.ip ?? null, requestId: meta.requestId ?? null, details: { repaired, reported: reported.length } })
        .catch(() => undefined);
    }
    return { at: this.d.now().toISOString(), result, repaired, reported };
  }

  // ------------------------------------------------------------------------ workstations vs mapping / tenants

  private async workstations(app: ApplicationDoc, actor: Actor, meta: RequestMeta, fix: (k: string, n?: number) => void, report: (c: string, m: string) => void): Promise<void> {
    const s = this.d.services().workstations;
    const sync = await s.syncFromMapping(app._id, actor, meta);
    if (sync.added + sync.updated > 0) fix('workstation_rows', sync.added + sync.updated);

    const mapped = bizenlyWorkstations((await this.d.apps.get(app._id)).mapping);
    const rows = await this.d.store.col<ExternalWorkstationDoc>('external_workstations').find({ app_id: app._id }).limit(6000).toArray();
    const tenants = new Map((await this.d.store.col<TenantDoc>('tenants').find({ _id: { $in: rows.map((r) => r.tenant_id).filter((x): x is string => !!x) } }).toArray()).map((t) => [t._id, t]));
    for (const ws of rows) {
      if (ws.status === 'decommissioned') {
        if (mapped.has(ws.workstation_id)) report('decommissioned_in_mapping', `workstation ${ws.workstation_id} is decommissioned but still in the application mapping`);
        continue;
      }
      if (ws.status === 'decommissioning') continue;
      if (ws.status === 'active' && !mapped.has(ws.workstation_id)) report('workstation_mapping_mismatch', `workstation ${ws.workstation_id} is active but not in the application mapping`);
      const t = ws.tenant_id ? tenants.get(ws.tenant_id) : undefined;
      if (!t) {
        report('tenant_missing', `workstation ${ws.workstation_id} has no tenant`);
        continue;
      }
      const want = tenantStatusOf(ws.status);
      if (t.status === want) continue;
      if (want === 'disabled') {
        // fail closed: a workstation that is not active must not have a serving tenant
        const r = await this.d.store.col<TenantDoc>('tenants').updateOne({ _id: t._id, status: 'active' }, { $set: { status: 'disabled', updated_at: this.d.now() } });
        if (r.modifiedCount === 1) {
          fix('tenant_status');
          await this.d.audit
            .append({ actorType: actor.type, actorId: actor.id, action: 'bizenly.sync.tenant_disabled', targetType: 'tenant', targetId: t._id, result: 'success', details: { workstationId: ws.workstation_id, workstationStatus: ws.status } })
            .catch(() => undefined);
        }
      } else {
        report('tenant_disabled_for_active_workstation', `workstation ${ws.workstation_id} is active but its tenant is disabled (owner action?)`);
      }
    }
  }

  // ------------------------------------------------------------------------ DIDs vs allocations

  private async dids(app: ApplicationDoc, actor: Actor, meta: RequestMeta, fix: (k: string, n?: number) => void, report: (c: string, m: string) => void): Promise<void> {
    const allocs = await this.d.store.col<DidAllocationDoc>('did_allocations').find({ app_id: app._id }).limit(10_000).toArray();
    const ids = allocs.map((a) => a._id);
    const nums = new Map((await this.d.store.col<BzDidDoc>('did_numbers').find({ _id: { $in: ids } }).toArray()).map((n) => [n._id, n]));
    const open = new Set((await this.d.store.col<DidReleaseJobDoc>('did_release_jobs').find({ app_id: app._id, did: { $in: ids }, state: { $in: OPEN_RELEASE as never } }).toArray()).map((j) => j.did));
    for (const a of allocs) {
      const n = nums.get(a._id);
      if (!n) {
        report('allocation_without_did', `allocation of ${a._id} has no inventory row`);
        continue;
      }
      const st = n.allocation_status;
      if (st === 'assigned' || st === 'release_pending') continue;
      const target = open.has(a._id) ? 'release_pending' : 'assigned';
      if (await this.repairDid(app._id, n, st, target, actor, meta)) fix('did_allocation_status');
    }
    const hist = await this.d.store.col<DidAssignmentHistoryDoc>('did_assignment_history').find({ app_id: app._id, ended_at: null }).limit(10_000).toArray();
    const held = new Set(ids);
    for (const h of hist) if (!held.has(h.did)) report('assignment_history_open_without_allocation', `assignment history of ${h.did} is open but the DID is not allocated to this application`);
  }

  private async repairDid(appId: string, n: BzDidDoc, observed: string | undefined, target: 'assigned' | 'release_pending', actor: Actor, meta: RequestMeta): Promise<boolean> {
    const col = this.d.store.col<BzDidDoc>('did_numbers');
    const now = this.d.now();
    const version = nextVersion(n.version);
    const done = await this.d.store.transaction(async (tx) => {
      const filter = observed === undefined ? { _id: n._id, allocation_status: { $exists: false } } : { _id: n._id, allocation_status: observed };
      const r = await col.updateOne(filter as never, { $set: { allocation_status: target, reservation_id: null, quarantine_until: null, version, updated_at: now } }, { session: tx });
      if (r.modifiedCount !== 1) return false;
      const doc: BzDidDoc = { ...n, allocation_status: target, reservation_id: null, quarantine_until: null, version, updated_at: now };
      const alloc = await this.d.store.col<DidAllocationDoc>('did_allocations').findOne({ _id: n._id }, { session: tx });
      const view = await this.d.services().didInventory.view(doc, { appId });
      await this.d.emitter.emit(tx, {
        appId,
        tenantId: alloc?.tenant_id ?? null,
        workstationId: view.assignment?.workstationId ?? null,
        resource: { type: 'did', id: doc.did_id ?? n._id, version },
        op: 'upsert',
        view: view as unknown as Record<string, unknown>,
      });
      await this.d.audit.append(
        { actorType: actor.type, actorId: actor.id, action: 'bizenly.sync.did_repaired', targetType: 'did', targetId: n._id, result: 'success', ip: meta.ip ?? null, requestId: meta.requestId ?? null, details: { from: observed ?? null, to: target } },
        tx,
      );
      return true;
    });
    if (done) {
      this.d.emitter.nudge(appId);
    }
    return done;
  }

  // ------------------------------------------------------------------------ channels: counters vs allocations / reservations

  private async channels(app: ApplicationDoc, actor: Actor, fix: (k: string, n?: number) => void, report: (c: string, m: string) => void): Promise<void> {
    const allocCol = this.d.store.col<ChannelAllocationDoc>('channel_allocations');
    const entCol = this.d.store.col<AppEntitlementsDoc>('app_entitlements');
    const sum = (rows: ChannelAllocationDoc[]) => rows.reduce((t, r) => t + committedOf(r), 0);

    const ent = await entCol.findOne({ _id: app._id });
    const allocs = await allocCol.find({ app_id: app._id }).limit(6000).toArray();
    if (!ent) {
      if (sum(allocs) > 0) report('channels_without_entitlements', 'channel allocations exist but the application has no entitlements row');
    } else if ((ent.channels_committed ?? 0) !== sum(allocs)) {
      const outcome = await this.d.store.transaction(async (tx) => {
        const cur = await entCol.findOne({ _id: app._id }, { session: tx });
        const rows = await allocCol.find({ app_id: app._id }, { session: tx }).limit(6000).toArray();
        const want = sum(rows);
        if (!cur || (cur.channels_committed ?? 0) === want) return 'same' as const;
        if (want > cur.channels_total) return { over: want, total: cur.channels_total };
        const r = await entCol.updateOne({ _id: app._id, channels_committed: cur.channels_committed }, { $set: { channels_committed: want } }, { session: tx });
        return r.modifiedCount === 1 ? ('fixed' as const) : ('same' as const);
      });
      if (outcome === 'fixed') {
        fix('channels_committed');
        this.d.entitlements.invalidate(app._id);
        await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action: 'bizenly.sync.channels_committed_repaired', targetType: 'application', targetId: app._id, result: 'success', details: { from: ent.channels_committed ?? 0, to: sum(allocs) } }).catch(() => undefined);
      } else if (typeof outcome === 'object') {
        report('channels_over_committed', `channel allocations commit ${outcome.over} channels but the entitlement allows ${outcome.total}`);
      }
    }

    // in_use counters vs the open reservations (the gate's own repair uses the same rule; a CAS on the observed counter keeps this safe)
    const res = await this.d.store.col<ChannelReservationDoc>('channel_reservations').find({ app_id: app._id }).limit(50_000).toArray();
    const by = new Map<string, { call: number; ai: number; translation: number }>();
    for (const r of res) {
      const e = by.get(r.tenant_id) ?? { call: 0, ai: 0, translation: 0 };
      if (r.kind === 'call') e.call++;
      else if (r.kind === 'ai') e.ai++;
      else if (r.kind === 'translation') e.translation++;
      by.set(r.tenant_id, e);
    }
    for (const a of allocs) {
      const want = by.get(a.tenant_id) ?? { call: 0, ai: 0, translation: 0 };
      if ((a.in_use ?? 0) === want.call && (a.ai_in_use ?? 0) === want.ai && (a.translation_in_use ?? 0) === want.translation) continue;
      const seen = (v: number | undefined) => (v === undefined ? { $exists: false } : v);
      const r = await allocCol.updateOne(
        { _id: a._id, in_use: seen(a.in_use), ai_in_use: seen(a.ai_in_use), translation_in_use: seen(a.translation_in_use) } as never,
        { $set: { in_use: want.call, ai_in_use: want.ai, translation_in_use: want.translation } },
      );
      if (r.modifiedCount === 1) fix('channel_in_use');
      else report('channel_in_use_changing', `in-use counter of tenant ${a.tenant_id} was changing during reconciliation; it is checked again next run`);
    }
  }
}
