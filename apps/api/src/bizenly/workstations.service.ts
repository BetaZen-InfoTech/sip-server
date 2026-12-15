import { randomUUID } from 'node:crypto';
import { AppError, type ApplicationDoc, type RequestMeta } from '../apps/application.service';
import { bizenlyAgencies, bizenlyWorkstations } from '../apps/bizenly';
import { afterCursor, decodeCursor, toPage, type Page } from '../apps/paging';
import type { TenantDoc } from '../apps/tenancy.service';
import { isDuplicateKey, type Tx } from '../database/mongo';
import { ApiError } from '../http/http-support';
import type { BzAgencyView, BzWorkstationCreatedView, BzWorkstationView } from '../public-api/bizenly-int-contract';
import { tenantFilter, systemScope } from './access';
import type { BizenlyDeps } from './deps';
import {
  canTransition,
  controllerOwnedFields,
  nextVersion,
  tenantStatusOf,
  WORKSTATION_TRANSITIONS,
  type ArchiveWorkstationInput,
  type CreateWorkstationInput,
  type DecommissionWorkstationInput,
  type ExternalAgencyDoc,
  type ExternalWorkstationDoc,
  type ListAgenciesQuery,
  type ListWorkstationsQuery,
  type ReactivateWorkstationInput,
  type ResourceOperationDoc,
  type SuspendWorkstationInput,
  type UpdateWorkstationInput,
  type WorkstationStatus,
} from './model';
import type { Actor, BzScope, OperationAccepted, WorkstationService } from './ports';
import { addWorkstationToMapping, escapeRegex, mappedAgencyOf, mappingError, removeWorkstationFromMapping, SUSPENDED_BY_MAPPING, type WorkstationRow } from './workstations-support';

/**
 * D2/D3/D12: lifecycle of Bizenly workstations.
 *  - `applications.mapping` stays the allow-list authority; `external_workstations` holds lifecycle and business references.
 *  - provision (owner-managed or application-managed, caps inside one transaction, idempotent), update (expectedVersion, field
 *    ownership), suspend / reactivate / archive (real cascade, exactly reversible), decommission (resumable operation).
 * Every change of a workstation goes through IntegrationEmitter.emit in the same transaction as the write and the audit row.
 */

const SYNC_THROTTLE_MS = 15_000;
const DECOMMISSION_STEPS = ['block_new_calls', 'release_dids', 'release_channels', 'disconnect_whatsapp', 'revoke_credentials', 'remove_mapping'] as const;
const OPEN_OP = ['pending', 'running', 'waiting'];

type MetaActorLike = { type: 'owner' | 'application'; id: string };

export class WorkstationsService implements WorkstationService {
  private readonly synced = new Map<string, number>();
  private readonly running = new Set<string>();

  constructor(private readonly d: BizenlyDeps) {}

  // ------------------------------------------------------------------------ plumbing

  private rows() {
    return this.d.store.col<WorkstationRow>('external_workstations');
  }
  private agencies() {
    return this.d.store.col<ExternalAgencyDoc>('external_agencies');
  }

  private async appOf(appId: string): Promise<ApplicationDoc> {
    try {
      return await this.d.apps.get(appId);
    } catch (err) {
      if (err instanceof AppError && err.code === 'not_found') throw new ApiError(404, 'not_found', 'application not found');
      throw err;
    }
  }

  private stamp(actor: Actor) {
    return { type: actor.type, id: actor.id };
  }

  private async audit(scope: { actor: Actor; meta: RequestMeta }, action: string, ws: Pick<ExternalWorkstationDoc, '_id' | 'app_id' | 'workstation_id'>, details: Record<string, unknown>, tx?: Tx) {
    await this.d.audit.append(
      {
        actorType: scope.actor.type,
        actorId: scope.actor.id,
        action,
        result: 'success',
        ip: scope.meta.ip ?? null,
        requestId: scope.meta.requestId ?? null,
        targetType: 'workstation',
        targetId: ws._id,
        details: { appId: ws.app_id, workstationId: ws.workstation_id, ...details },
      },
      tx,
    );
  }

  private async agencyNames(appId: string, ids: (string | null)[]): Promise<Map<string, string | null>> {
    const wanted = [...new Set(ids.filter((x): x is string => !!x))];
    const out = new Map<string, string | null>();
    if (!wanted.length) return out;
    for (const a of await this.agencies().find({ app_id: appId, agency_id: { $in: wanted } }).toArray()) out.set(a.agency_id, a.name);
    return out;
  }

  view(doc: ExternalWorkstationDoc, agencyName: string | null): BzWorkstationView {
    const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
    return {
      id: doc._id,
      workstationId: doc.workstation_id,
      agencyId: doc.agency_id ?? null,
      agencyName,
      tenantId: doc.tenant_id ?? null,
      voiceAccountId: doc.voice_account_id ?? null,
      status: doc.status,
      source: doc.source,
      displayName: doc.display_name ?? null,
      externalTenantId: doc.external_tenant_id ?? null,
      subscriptionId: doc.subscription_id ?? null,
      services: [...(doc.services ?? [])],
      metadata: { ...(doc.metadata ?? {}) },
      defaultIncomingDidId: doc.default_incoming_did_id ?? null,
      defaultOutgoingDidId: doc.default_outgoing_did_id ?? null,
      statusReason: doc.status_reason ?? null,
      suspendedAt: iso(doc.suspended_at),
      archivedAt: iso(doc.archived_at),
      decommissionedAt: iso(doc.decommissioned_at),
      version: doc.version,
      createdAt: doc.created_at.toISOString(),
      updatedAt: doc.updated_at.toISOString(),
    };
  }

  private async viewOf(doc: ExternalWorkstationDoc): Promise<BzWorkstationView> {
    const names = await this.agencyNames(doc.app_id, [doc.agency_id]);
    return this.view(doc, doc.agency_id ? (names.get(doc.agency_id) ?? null) : null);
  }

  /** The primary voice account is the first one created for the workstation; filled in on first read when still unset. */
  private async fillPrimary(docs: WorkstationRow[]): Promise<void> {
    for (const ws of docs) {
      if (ws.voice_account_id || !ws.tenant_id) continue;
      const first = await this.d.store.col<{ _id: string }>('voice_accounts').findOne({ app_id: ws.app_id, tenant_id: ws.tenant_id }, { sort: { created_at: 1, _id: 1 }, projection: { _id: 1 } });
      if (!first) continue;
      ws.voice_account_id = first._id;
      await this.rows().updateOne({ _id: ws._id, voice_account_id: null }, { $set: { voice_account_id: first._id } });
    }
  }

  private async load(scope: BzScope, workstationId: string): Promise<WorkstationRow> {
    await this.autoSync(scope.appId);
    const ws = (await this.d.access.workstationInScope(scope, workstationId)) as WorkstationRow;
    await this.fillPrimary([ws]);
    return ws;
  }

  private async autoSync(appId: string): Promise<void> {
    const t = this.d.now().getTime();
    const last = this.synced.get(appId);
    if (last !== undefined && t - last < SYNC_THROTTLE_MS) return;
    this.synced.set(appId, t);
    await this.syncFromMapping(appId, { type: 'system', id: 'workstation-sync' }, {}).catch((err) => this.d.log('warn', `workstation sync failed: ${err instanceof Error ? err.message : String(err)}`));
  }

  private guardOpen(ws: ExternalWorkstationDoc): void {
    if (ws.status === 'decommissioned' || ws.status === 'decommissioning') throw new ApiError(409, 'workstation_decommissioned', 'the workstation is decommissioned (or being decommissioned) and cannot change');
  }

  // ------------------------------------------------------------------------ provision

  async create(scope: BzScope, input: CreateWorkstationInput): Promise<BzWorkstationCreatedView> {
    const app = await this.appOf(scope.appId);
    await this.autoSync(scope.appId);
    const existing = await this.rows().findOne({ app_id: scope.appId, workstation_id: input.workstationId });
    if (existing) return this.existingResult(scope, app, existing, input);

    const ent = await this.d.entitlements.get(scope.appId);
    const mapped = mappedAgencyOf(app.mapping, input.workstationId); // string | null | undefined
    if (mapped === undefined && ent.workstation_management !== 'application') {
      throw new ApiError(404, 'workstation_not_mapped', 'this workstation is not in the application mapping; the owner manages the workstation list of this application');
    }
    if (mapped && input.agencyId && input.agencyId !== mapped) {
      throw new ApiError(403, 'agency_not_mapped', 'the workstation is mapped to a different agency');
    }
    const agencyId = (mapped ?? input.agencyId ?? null) as string | null;

    let outcome: { doc: WorkstationRow; created: boolean };
    try {
      outcome = await this.d.store.transaction((tx) => this.provisionTx(scope, input, agencyId, mapped === undefined, tx));
    } catch (err) {
      if (isDuplicateKey(err)) {
        const won = await this.rows().findOne({ app_id: scope.appId, workstation_id: input.workstationId });
        if (won) return this.existingResult(scope, await this.appOf(scope.appId), won, input);
      }
      return mappingError(err);
    }
    this.d.emitter.nudge(scope.appId);
    if (!outcome.created) return this.existingResult(scope, app, outcome.doc, input);
    return { workstation: await this.viewOf(outcome.doc), created: true };
  }

  private async existingResult(scope: BzScope, app: ApplicationDoc, ws: WorkstationRow, input: CreateWorkstationInput): Promise<BzWorkstationCreatedView> {
    this.guardOpen(ws);
    await this.d.access.assertTenantInScope(scope, ws.tenant_id);
    if (input.agencyId && ws.agency_id && input.agencyId !== ws.agency_id) {
      throw new ApiError(409, 'conflict', 'the workstation already exists under a different agency');
    }
    let doc = ws;
    if (!doc.tenant_id && mappedAgencyOf(app.mapping, doc.workstation_id) !== undefined) doc = await this.healTenant(scope, app, doc);
    await this.fillPrimary([doc]);
    return { workstation: await this.viewOf(doc), created: false };
  }

  /** A row whose tenant does not exist yet (mapped by the owner, never provisioned): create the tenant now. */
  private async healTenant(scope: BzScope, app: ApplicationDoc, ws: WorkstationRow): Promise<WorkstationRow> {
    const doc = await this.d.store.transaction(async (tx) => {
      const cur = await this.rows().findOne({ _id: ws._id }, { session: tx });
      if (!cur || cur.tenant_id) return cur ?? ws;
      const { tenant } = await this.d.tenancy.createWorkstationTenantTx(app, { externalRef: ws.workstation_id, name: ws.display_name ?? `Workstation ${ws.workstation_id}`, agencyId: ws.agency_id }, tx);
      const next = await this.casUpdate(tx, cur, scope.actor, { tenant_id: tenant._id });
      await this.emitUpsert(tx, next, null, undefined);
      return next;
    });
    this.d.emitter.nudge(scope.appId);
    return doc;
  }

  private async provisionTx(scope: BzScope, input: CreateWorkstationInput, agencyId: string | null, addToMapping: boolean, tx: Tx): Promise<{ doc: WorkstationRow; created: boolean }> {
    const now = this.d.now();
    const dup = await this.rows().findOne({ app_id: scope.appId, workstation_id: input.workstationId }, { session: tx });
    if (dup) return { doc: dup, created: false };

    let app = await this.d.apps.get(scope.appId);
    if (addToMapping) {
      const ent = await this.d.entitlements.get(scope.appId, tx);
      const wsCount = await this.rows().countDocuments({ app_id: scope.appId, status: { $ne: 'decommissioned' } }, { session: tx });
      if (wsCount + 1 > ent.max_workstations) throw new ApiError(403, 'entitlement_exceeded', `the application may have at most ${ent.max_workstations} workstations`, { limit: 'maxWorkstations', max: ent.max_workstations });
      if (agencyId) {
        const known = await this.agencies().findOne({ app_id: scope.appId, agency_id: agencyId }, { session: tx });
        if (!known) {
          const agencyCount = await this.agencies().countDocuments({ app_id: scope.appId }, { session: tx });
          if (agencyCount + 1 > ent.max_agencies) throw new ApiError(403, 'entitlement_exceeded', `the application may have at most ${ent.max_agencies} agencies`, { limit: 'maxAgencies', max: ent.max_agencies });
        }
      }
      app = await this.d.apps.editBizenlyMappingTx(scope.appId, (m) => addWorkstationToMapping(m, input.workstationId, agencyId), tx);
    }

    const { tenant } = await this.d.tenancy.createWorkstationTenantTx(app, { externalRef: input.workstationId, name: input.displayName ?? `Workstation ${input.workstationId}`, agencyId }, tx);
    if (agencyId) await this.upsertAgency(scope, agencyId, input.agencyName ?? null, addToMapping ? 'application' : 'owner_mapping', tx);

    const status: WorkstationStatus = tenant.status === 'active' ? 'active' : 'suspended';
    const doc: WorkstationRow = {
      _id: randomUUID(),
      app_id: scope.appId,
      workstation_id: input.workstationId,
      agency_id: agencyId,
      tenant_id: tenant._id,
      status,
      source: addToMapping ? 'application' : 'owner_mapping',
      display_name: input.displayName ?? null,
      external_tenant_id: input.externalTenantId ?? null,
      subscription_id: input.subscriptionId ?? null,
      services: [...new Set(input.services ?? [])],
      metadata: { ...(input.metadata ?? {}) },
      default_incoming_did_id: null,
      default_outgoing_did_id: null,
      voice_account_id: null,
      status_reason: status === 'suspended' ? 'tenant disabled before provisioning' : null,
      ...(status === 'suspended' ? { suspended_by: { type: 'system', id: 'tenant_disabled' } } : {}),
      suspended_at: status === 'suspended' ? now : null,
      archived_at: null,
      decommissioned_at: null,
      decommission_operation_id: null,
      version: 1,
      created_at: now,
      updated_at: now,
      created_by: this.stamp(scope.actor),
      updated_by: this.stamp(scope.actor),
    };
    await this.rows().insertOne(doc, { session: tx });
    await this.audit(scope, 'bizenly.workstation.provisioned', doc, { agencyId, source: doc.source, tenantId: tenant._id }, tx);
    const agencyName = agencyId ? ((await this.agencyNames(scope.appId, [agencyId])).get(agencyId) ?? input.agencyName ?? null) : null;
    await this.emitUpsert(tx, doc, agencyName, 'workstation.provisioned', { services: doc.services, source: doc.source });
    return { doc, created: true };
  }

  private async upsertAgency(scope: BzScope, agencyId: string, name: string | null, source: 'owner_mapping' | 'application', tx: Tx): Promise<void> {
    const now = this.d.now();
    const cur = await this.agencies().findOne({ app_id: scope.appId, agency_id: agencyId }, { session: tx });
    if (!cur) {
      const doc: ExternalAgencyDoc = { _id: randomUUID(), app_id: scope.appId, agency_id: agencyId, name, status: 'active', source, version: 1, created_at: now, updated_at: now };
      await this.agencies().insertOne(doc, { session: tx });
      await this.emitAgency(tx, doc);
      return;
    }
    if (name !== null && name !== cur.name) {
      const next = { ...cur, name, version: nextVersion(cur.version), updated_at: now };
      await this.agencies().updateOne({ _id: cur._id }, { $set: { name, version: next.version, updated_at: now } }, { session: tx });
      await this.emitAgency(tx, next);
    }
  }

  private async agencyView(tx: Tx | undefined, a: ExternalAgencyDoc): Promise<BzAgencyView> {
    const workstations = await this.rows().countDocuments({ app_id: a.app_id, agency_id: a.agency_id, status: { $ne: 'decommissioned' } }, tx ? { session: tx } : {});
    return { agencyId: a.agency_id, name: a.name, status: a.status, workstations, version: a.version, createdAt: a.created_at.toISOString(), updatedAt: a.updated_at.toISOString() };
  }

  private async emitAgency(tx: Tx, a: ExternalAgencyDoc): Promise<void> {
    await this.d.emitter.emit(tx, { appId: a.app_id, tenantId: null, workstationId: null, agencyId: a.agency_id, resource: { type: 'agency', id: a.agency_id, version: a.version }, op: 'upsert', view: (await this.agencyView(tx, a)) as unknown as Record<string, unknown> });
  }

  private async emitUpsert(tx: Tx, ws: WorkstationRow, agencyName: string | null | undefined, eventType: string | undefined, extra: Record<string, unknown> = {}): Promise<void> {
    const name = agencyName === undefined ? ((await this.agencyNames(ws.app_id, [ws.agency_id])).get(ws.agency_id ?? '') ?? null) : agencyName;
    const view = this.view(ws, name);
    await this.d.emitter.emit(tx, {
      appId: ws.app_id,
      tenantId: ws.tenant_id,
      workstationId: ws.workstation_id,
      agencyId: ws.agency_id,
      resource: { type: 'workstation', id: ws.workstation_id, version: ws.version },
      op: 'upsert',
      view: view as unknown as Record<string, unknown>,
      ...(eventType
        ? {
            event: {
              type: eventType as never,
              data: { workstationId: ws.workstation_id, agencyId: ws.agency_id, tenantId: ws.tenant_id, status: ws.status, statusReason: ws.status_reason, version: ws.version, ...extra },
              dedupeKey: `${eventType}:${ws._id}:${ws.version}`,
            },
          }
        : {}),
    });
  }

  /** Compare-and-set write of a workstation row; bumps version and the update stamp. 409 version_conflict when it moved. */
  private async casUpdate(tx: Tx, ws: WorkstationRow, actor: Actor, set: Record<string, unknown>, unset?: Record<string, ''>): Promise<WorkstationRow> {
    const version = nextVersion(ws.version);
    const after = await this.rows().findOneAndUpdate(
      { _id: ws._id, version: ws.version },
      { $set: { ...set, version, updated_at: this.d.now(), updated_by: this.stamp(actor) } as never, ...(unset ? { $unset: unset } : {}) },
      { returnDocument: 'after', session: tx },
    );
    if (!after) throw new ApiError(409, 'version_conflict', 'the workstation changed meanwhile', { currentVersion: (await this.rows().findOne({ _id: ws._id }, { session: tx }))?.version ?? null });
    return after;
  }

  // ------------------------------------------------------------------------ read

  async list(scope: BzScope, query: ListWorkstationsQuery): Promise<Page<BzWorkstationView>> {
    await this.autoSync(scope.appId);
    const cur = query.cursor ? decodeCursor(query.cursor) : null;
    if (query.cursor && !cur) throw new ApiError(400, 'validation_failed', 'cursor: not a cursor this server issued');
    const filter: Record<string, unknown> = {
      app_id: scope.appId,
      ...tenantFilter(scope),
      ...(query.status ? { status: query.status } : {}),
      ...(query.agencyId ? { agency_id: query.agencyId } : {}),
      ...(query.search
        ? { $or: ['workstation_id', 'display_name', 'external_tenant_id'].map((f) => ({ [f]: { $regex: escapeRegex(query.search!), $options: 'i' } })) }
        : {}),
    };
    const after = afterCursor('created_at', cur, 1);
    const full = Object.keys(after).length ? { $and: [filter, after] } : filter;
    const rows = await this.rows().find(full).sort({ created_at: 1, _id: 1 }).limit(query.limit + 1).toArray();
    const page = rows.slice(0, query.limit);
    await this.fillPrimary(page);
    const names = await this.agencyNames(scope.appId, page.map((r) => r.agency_id));
    return toPage(rows, query.limit, (r) => r.created_at, (r) => this.view(r, r.agency_id ? (names.get(r.agency_id) ?? null) : null));
  }

  async get(scope: BzScope, workstationId: string): Promise<BzWorkstationView> {
    return this.viewOf(await this.load(scope, workstationId));
  }

  async listAgencies(scope: BzScope, query: ListAgenciesQuery): Promise<Page<BzAgencyView>> {
    await this.autoSync(scope.appId);
    const cur = query.cursor ? decodeCursor(query.cursor) : null;
    if (query.cursor && !cur) throw new ApiError(400, 'validation_failed', 'cursor: not a cursor this server issued');
    const filter: Record<string, unknown> = { app_id: scope.appId, ...afterCursor('created_at', cur, 1) };
    if (scope.tenantIds !== null) {
      const ids = await this.rows().distinct('agency_id', { app_id: scope.appId, ...tenantFilter(scope) });
      filter.agency_id = { $in: ids.filter((x): x is string => typeof x === 'string') };
    }
    const rows = await this.agencies().find(filter).sort({ created_at: 1, _id: 1 }).limit(query.limit + 1).toArray();
    const page = rows.slice(0, query.limit);
    const views = new Map<string, BzAgencyView>();
    for (const a of page) views.set(a._id, await this.agencyView(undefined, a));
    return toPage(rows, query.limit, (a) => a.created_at, (a) => views.get(a._id) ?? ({} as BzAgencyView));
  }

  // ------------------------------------------------------------------------ update (D12 field ownership)

  async update(scope: BzScope, workstationId: string, input: UpdateWorkstationInput, raw?: unknown): Promise<BzWorkstationView> {
    const bad = controllerOwnedFields(raw);
    if (bad.length) throw new ApiError(422, 'field_not_writable', `these fields are owned by the controller and cannot be written: ${bad.join(', ')}`, { fields: bad });
    const first = await this.load(scope, workstationId);
    this.guardOpen(first);
    const changed = await this.d.store.transaction(async (tx) => {
      const ws = await this.rows().findOne({ _id: first._id }, { session: tx });
      if (!ws) throw new ApiError(404, 'not_found', 'workstation not found');
      this.guardOpen(ws);
      if (input.expectedVersion !== undefined && input.expectedVersion !== ws.version) {
        throw new ApiError(409, 'version_conflict', 'the workstation has a newer version', { currentVersion: ws.version });
      }
      const set: Record<string, unknown> = {};
      if (input.displayName !== undefined) set.display_name = input.displayName;
      if (input.externalTenantId !== undefined) set.external_tenant_id = input.externalTenantId;
      if (input.subscriptionId !== undefined) set.subscription_id = input.subscriptionId;
      if (input.services !== undefined) set.services = [...new Set(input.services)];
      if (input.metadata !== undefined) set.metadata = { ...input.metadata };
      if (input.voiceAccountId !== undefined) {
        if (input.voiceAccountId !== null) {
          const va = await this.d.store.col<{ _id: string }>('voice_accounts').findOne({ _id: input.voiceAccountId, app_id: ws.app_id, tenant_id: ws.tenant_id ?? '' }, { session: tx, projection: { _id: 1 } });
          if (!va) throw new ApiError(422, 'validation_failed', 'voiceAccountId is not a voice account of this workstation');
        }
        set.voice_account_id = input.voiceAccountId;
      }
      if (input.defaultIncomingDidId !== undefined || input.defaultOutgoingDidId !== undefined) {
        const r = await this.d.services().didLifecycle.setDefaults(tx, ws, {
          ...(input.defaultIncomingDidId !== undefined ? { incomingDidId: input.defaultIncomingDidId } : {}),
          ...(input.defaultOutgoingDidId !== undefined ? { outgoingDidId: input.defaultOutgoingDidId } : {}),
        });
        set.default_incoming_did_id = r.default_incoming_did_id;
        set.default_outgoing_did_id = r.default_outgoing_did_id;
      }
      let agencyTouched = false;
      if (input.agencyName !== undefined) {
        if (!ws.agency_id) throw new ApiError(422, 'validation_failed', 'the workstation has no agency to name');
        const before = await this.agencies().findOne({ app_id: ws.app_id, agency_id: ws.agency_id }, { session: tx });
        await this.upsertAgency(scope, ws.agency_id, input.agencyName, ws.source, tx);
        agencyTouched = !before || before.name !== input.agencyName;
      }
      const differs = Object.entries(set).some(([k, v]) => JSON.stringify((ws as unknown as Record<string, unknown>)[k] ?? null) !== JSON.stringify(v ?? null));
      if (!differs) return { ws, bumped: false, agencyTouched };
      const next = await this.casUpdate(tx, ws, scope.actor, set);
      await this.audit(scope, 'bizenly.workstation.updated', next, { fields: Object.keys(set) }, tx);
      await this.emitUpsert(tx, next, undefined, 'workstation.updated', { fields: Object.keys(set) });
      return { ws: next, bumped: true, agencyTouched };
    });
    this.d.emitter.nudge(scope.appId);
    await this.fillPrimary([changed.ws]);
    return this.viewOf(changed.ws);
  }

  // ------------------------------------------------------------------------ suspend / reactivate / archive

  async suspend(scope: BzScope, workstationId: string, input: SuspendWorkstationInput): Promise<BzWorkstationView> {
    return this.deactivate(scope, workstationId, 'suspended', input.reason ?? null, input.endActiveCalls === true);
  }

  async archive(scope: BzScope, workstationId: string, input: ArchiveWorkstationInput): Promise<BzWorkstationView> {
    return this.deactivate(scope, workstationId, 'archived', input.reason ?? null, input.endActiveCalls === true);
  }

  private async deactivate(scope: BzScope, workstationId: string, to: 'suspended' | 'archived', reason: string | null, endCalls: boolean): Promise<BzWorkstationView> {
    const first = await this.load(scope, workstationId);
    this.guardOpen(first);
    const app = await this.appOf(scope.appId);
    const now = this.d.now();
    const ws = await this.d.store.transaction(async (tx) => {
      const cur = await this.rows().findOne({ _id: first._id }, { session: tx });
      if (!cur) throw new ApiError(404, 'not_found', 'workstation not found');
      this.guardOpen(cur);
      // an owner/system suspension is never weakened to an application one
      const by = scope.actor.type !== 'application' ? { type: scope.actor.type, id: scope.actor.id } : cur.suspended_by && cur.suspended_by.type !== 'application' ? cur.suspended_by : { type: scope.actor.type, id: scope.actor.id };
      if (cur.status === to) {
        // idempotent: the cascade below re-runs; an owner repeating the suspension takes ownership of it
        if (cur.suspended_by?.type === 'application' && by.type !== 'application') return this.casUpdate(tx, cur, scope.actor, { suspended_by: by });
        return cur;
      }
      if (!canTransition(WORKSTATION_TRANSITIONS, cur.status, to)) throw new ApiError(409, 'conflict', `a ${cur.status} workstation cannot become ${to}`);
      if (cur.tenant_id) await this.d.tenancy.setTenantStatusTx(cur.app_id, cur.tenant_id, tenantStatusOf(to), tx);
      const set: Record<string, unknown> = { status: to, status_reason: reason, suspended_by: by };
      if (to === 'suspended') set.suspended_at = now;
      else {
        set.archived_at = now;
        if (!cur.suspended_at) set.suspended_at = now;
      }
      const next = await this.casUpdate(tx, cur, scope.actor, set);
      await this.audit(scope, `bizenly.workstation.${to}`, next, { from: cur.status, reason, endActiveCalls: endCalls }, tx);
      await this.emitUpsert(tx, next, undefined, to === 'suspended' ? 'workstation.suspended' : 'workstation.archived', { previousStatus: cur.status, reason });
      return next;
    });
    this.d.didRoutes.invalidate(); // the inbound gate caches 10 s
    this.d.emitter.nudge(scope.appId);
    await this.cascadeDown(app, ws, scope.actor, scope.meta, endCalls);
    return this.viewOf((await this.rows().findOne({ _id: ws._id })) ?? ws);
  }

  /** Switches everything of the tenant off: voice accounts, WhatsApp routing, optionally live calls. Idempotent. */
  private async cascadeDown(app: ApplicationDoc, ws: WorkstationRow, actor: Actor, meta: RequestMeta, endCalls: boolean): Promise<void> {
    if (!ws.tenant_id) return;
    const accounts = await this.d.tenancy.suspendWorkstationAccounts(app, ws.tenant_id, this.tenantActor(actor), meta);
    const routes = await this.takeMetaOutOfRouting(ws, actor, meta);
    const prior = ws.suspension ?? null;
    await this.rows().updateOne(
      { _id: ws._id },
      { $set: { suspension: { at: prior?.at ?? this.d.now(), accounts: [...new Set([...(prior?.accounts ?? []), ...accounts])], meta_routes: { ...(prior?.meta_routes ?? {}), ...routes } } } as never },
    );
    if (endCalls) await this.endLiveCalls(ws, actor, meta);
  }

  private tenantActor(actor: Actor): { type: 'owner' | 'application'; id: string } {
    return actor.type === 'application' ? { type: 'application', id: actor.id } : { type: 'owner', id: actor.type === 'owner' ? actor.id : `system:${actor.id}` };
  }

  private async takeMetaOutOfRouting(ws: WorkstationRow, actor: Actor, meta: RequestMeta): Promise<Record<string, Record<string, unknown>>> {
    const out: Record<string, Record<string, unknown>> = {};
    if (!ws.tenant_id) return out;
    const conns = await this.d.store.col<{ _id: string; route: { kind: string } & Record<string, unknown> }>('meta_connections').find({ app_id: ws.app_id, tenant_id: ws.tenant_id }).toArray();
    for (const c of conns) {
      if (!c.route || c.route.kind === 'none') continue;
      out[c._id] = c.route;
      await this.d.metaConnections.setRoute(c._id, { kind: 'none' }, this.tenantActor(actor), meta, { appId: ws.app_id });
    }
    return out;
  }

  private async endLiveCalls(ws: WorkstationRow, actor: Actor, meta: RequestMeta): Promise<void> {
    const live = await this.d.store
      .col<{ _id: string }>('call_sessions')
      .find({ app_id: ws.app_id, tenant_id: ws.tenant_id, state: { $nin: ['completed', 'failed', 'canceled'] } } as never)
      .toArray();
    for (const s of live) {
      try {
        const rt = this.d.runtime();
        if (rt.hasLiveSession(s._id)) await rt.hangup(s._id, { reason: 'normal' }, actor.id, meta, actor.type === 'application' ? 'application' : 'owner');
      } catch (err) {
        this.d.log('warn', `could not end call ${s._id} of suspended workstation ${ws.workstation_id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  async reactivate(scope: BzScope, workstationId: string, input: ReactivateWorkstationInput): Promise<BzWorkstationView> {
    const first = await this.load(scope, workstationId);
    this.guardOpen(first);
    const app = await this.appOf(scope.appId);
    if (first.status !== 'active') {
      if (app.status === 'disabled' || app.status === 'error') throw new ApiError(409, 'conflict', 'the application is disabled: enable it before reactivating a workstation');
      if (mappedAgencyOf(app.mapping, first.workstation_id) === undefined) throw new ApiError(409, 'tenant_not_mapped', 'the workstation is no longer in the application mapping; the owner has to add it back');
    }
    const ws = await this.d.store.transaction(async (tx) => {
      const cur = await this.rows().findOne({ _id: first._id }, { session: tx });
      if (!cur) throw new ApiError(404, 'not_found', 'workstation not found');
      this.guardOpen(cur);
      if (cur.status === 'active') return cur;
      // A row without `suspended_by` was not suspended by an application (every application suspension records itself): it comes
      // from the 0018 backfill of a tenant the owner had disabled, or from the mapping sync. Only a mapping suspension may be undone
      // by the application (and only once the owner put the workstation back into the mapping, checked above).
      const ownerMade = cur.suspended_by ? cur.suspended_by.type !== 'application' : cur.status_reason !== SUSPENDED_BY_MAPPING;
      if (scope.actor.type === 'application' && ownerMade) {
        throw new ApiError(403, 'suspended_by_owner', 'the workstation was suspended or archived by the owner; only the owner can reactivate it');
      }
      if (!canTransition(WORKSTATION_TRANSITIONS, cur.status, 'active')) throw new ApiError(409, 'conflict', `a ${cur.status} workstation cannot be reactivated`);
      if (cur.tenant_id) await this.d.tenancy.setTenantStatusTx(cur.app_id, cur.tenant_id, 'active', tx);
      const next = await this.casUpdate(tx, cur, scope.actor, { status: 'active', status_reason: input.reason ?? null, suspended_at: null, archived_at: null }, { suspended_by: '', mapping_disabled_tenant: '' });
      await this.audit(scope, 'bizenly.workstation.reactivated', next, { from: cur.status, reason: input.reason ?? null }, tx);
      await this.emitUpsert(tx, next, undefined, 'workstation.reactivated', { previousStatus: cur.status, reason: input.reason ?? null });
      return next;
    });
    this.d.didRoutes.invalidate();
    this.d.emitter.nudge(scope.appId);
    await this.cascadeUp(app, ws, scope.actor, scope.meta);
    return this.viewOf((await this.rows().findOne({ _id: ws._id })) ?? ws);
  }

  async syncOwnerTenantStatus(appId: string, tenantId: string, status: 'active' | 'disabled', actor: Actor, meta: RequestMeta): Promise<void> {
    const t = await this.d.store.col<TenantDoc>('tenants').findOne({ _id: tenantId, app_id: appId });
    if (!t?.workstation_id) return;
    const row = await this.rows().findOne({ app_id: appId, workstation_id: t.workstation_id });
    if (!row) return;
    const scope: BzScope = { appId, actor, meta, tenantIds: null, tokenId: null };
    if (status === 'active') {
      // archived -> active is a legal transition; leaving the row archived would let the reconciler disable the tenant again
      if (row.status === 'suspended' || row.status === 'archived') await this.reactivate(scope, row.workstation_id, { reason: undefined });
    } else if (row.status === 'active') {
      await this.suspend(scope, row.workstation_id, { reason: 'tenant disabled by owner' });
    } else if (row.status === 'suspended' || row.status === 'archived') {
      // Already off (by the application or by the mapping): the owner's explicit disable takes the suspension over, so neither an
      // application reactivate nor the workstation's return to the mapping switches the tenant back on.
      await this.rows().updateOne({ _id: row._id, status: row.status }, { $set: { suspended_by: { type: actor.type, id: actor.id } }, $unset: { mapping_disabled_tenant: '' } } as never);
    }
  }

  /** Reverses exactly what the suspension switched off. */
  private async cascadeUp(app: ApplicationDoc, ws: WorkstationRow, actor: Actor, meta: RequestMeta): Promise<void> {
    if (!ws.tenant_id) return;
    await this.d.tenancy.restoreWorkstationAccounts(app, ws.tenant_id, this.tenantActor(actor), meta);
    const routes = ws.suspension?.meta_routes ?? {};
    const left: Record<string, Record<string, unknown>> = {};
    for (const [connId, route] of Object.entries(routes)) {
      const input = this.routeInput(route);
      try {
        const cur = await this.d.store.col<{ _id: string; app_id: string; route: { kind: string } }>('meta_connections').findOne({ _id: connId, app_id: ws.app_id });
        if (!cur) continue; // connection removed meanwhile
        if (cur.route?.kind !== 'none') continue; // someone set a route since: do not overwrite it
        if (input) await this.d.metaConnections.setRoute(connId, input, this.tenantActor(actor), meta, { appId: ws.app_id });
      } catch (err) {
        left[connId] = route; // keep it, so a later reactivate/repair can retry; never a silent loss
        this.d.log('warn', `could not restore the WhatsApp route of connection ${connId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (Object.keys(left).length) await this.rows().updateOne({ _id: ws._id }, { $set: { suspension: { at: ws.suspension?.at ?? this.d.now(), accounts: [], meta_routes: left } } as never });
    else await this.rows().updateOne({ _id: ws._id }, { $unset: { suspension: '' } });
  }

  private routeInput(route: Record<string, unknown>): { kind: 'voice_account'; voiceAccountId: string } | { kind: 'ivr'; flowId: string } | { kind: 'ai_agent'; agentId: string } | null {
    if (route.kind === 'voice_account' && typeof route.voice_account_id === 'string') return { kind: 'voice_account', voiceAccountId: route.voice_account_id };
    if (route.kind === 'ivr' && typeof route.flow_id === 'string') return { kind: 'ivr', flowId: route.flow_id };
    if (route.kind === 'ai_agent' && typeof route.agent_id === 'string') return { kind: 'ai_agent', agentId: route.agent_id };
    return null;
  }

  // ------------------------------------------------------------------------ decommission (D3, resumable operation)

  async decommission(scope: BzScope, workstationId: string, input: DecommissionWorkstationInput): Promise<OperationAccepted> {
    const first = await this.load(scope, workstationId);
    if (first.status === 'decommissioned') throw new ApiError(409, 'workstation_decommissioned', 'the workstation is already decommissioned');
    const ent = await this.d.entitlements.get(scope.appId);
    const activeCalls = input.activeCalls ?? ent.release_active_calls;
    const started = await this.d.store.transaction(async (tx) => {
      const cur = await this.rows().findOne({ _id: first._id }, { session: tx });
      if (!cur) throw new ApiError(404, 'not_found', 'workstation not found');
      if (cur.status === 'decommissioned') throw new ApiError(409, 'workstation_decommissioned', 'the workstation is already decommissioned');
      if (cur.status === 'decommissioning' && cur.decommission_operation_id) {
        const open = await this.d.operations.get(scope.appId, cur.decommission_operation_id);
        if (open && OPEN_OP.includes(open.state)) return { ws: cur, op: open, fresh: false };
      }
      const op = await this.d.operations.create(
        { appId: scope.appId, kind: 'workstation_decommission', resource: { type: 'workstation', id: cur.workstation_id }, tenantId: cur.tenant_id, workstationId: cur.workstation_id, steps: [...DECOMMISSION_STEPS] },
        scope.actor,
        tx,
      );
      if (cur.tenant_id) await this.d.tenancy.setTenantStatusTx(cur.app_id, cur.tenant_id, 'disabled', tx);
      const set: Record<string, unknown> = { status: 'decommissioning', decommission_operation_id: op._id, decommission: { active_calls: activeCalls, reason: input.reason ?? null }, status_reason: input.reason ?? 'decommissioning' };
      if (!cur.suspended_at) set.suspended_at = this.d.now();
      const next = await this.casUpdate(tx, cur, scope.actor, set);
      await this.audit(scope, 'bizenly.workstation.decommission_requested', next, { operationId: op._id, activeCalls, from: cur.status }, tx);
      await this.emitUpsert(tx, next, undefined, undefined);
      return { ws: next, op, fresh: true };
    });
    this.d.didRoutes.invalidate();
    this.d.emitter.nudge(scope.appId);
    if (started.fresh) await this.runDecommission(started.op._id);
    const op = (await this.d.operations.get(scope.appId, started.op._id)) ?? started.op;
    return { operation: this.d.operations.view(op) };
  }

  /** Resumes interrupted decommissions: every `decommissioning` workstation whose operation is still open. */
  async tick(): Promise<void> {
    const rows = await this.rows().find({ status: 'decommissioning', decommission_operation_id: { $ne: null } }).limit(100).toArray();
    for (const ws of rows) {
      const op = await this.d.operations.get(ws.app_id, ws.decommission_operation_id!);
      if (op && OPEN_OP.includes(op.state)) await this.runDecommission(op._id).catch((err) => this.d.log('error', `workstation decommission ${ws.workstation_id}: ${err instanceof Error ? err.message : String(err)}`));
    }
  }

  private async runDecommission(opId: string): Promise<void> {
    if (this.running.has(opId)) return;
    this.running.add(opId);
    try {
      const op0 = await this.d.store.col<ResourceOperationDoc>('resource_operations').findOne({ _id: opId });
      if (!op0 || !OPEN_OP.includes(op0.state)) return;
      const ws0 = await this.rows().findOne({ app_id: op0.app_id, workstation_id: op0.workstation_id ?? '' });
      if (!ws0) return;
      const app = await this.appOf(ws0.app_id);
      const actor: Actor = op0.created_by;
      const meta: RequestMeta = {};
      const policy = ws0.decommission?.active_calls ?? 'wait';
      if (op0.state === 'waiting') await this.d.operations.setState(opId, 'running');
      const steps: Record<(typeof DECOMMISSION_STEPS)[number], () => Promise<'done' | 'waiting'>> = {
        block_new_calls: async () => {
          await this.cascadeDown(app, ws0, actor, meta, policy === 'terminate');
          return 'done';
        },
        release_dids: () => this.releaseDids(app, ws0, policy, actor, meta),
        release_channels: async () => {
          await this.releaseChannels(ws0);
          return 'done';
        },
        disconnect_whatsapp: async () => {
          await this.disconnectWhatsapp(ws0, actor, meta);
          return 'done';
        },
        revoke_credentials: async () => {
          if (ws0.tenant_id) await this.d.tenancy.retireWorkstationAccounts(app, ws0.tenant_id, this.tenantActor(actor), meta);
          return 'done';
        },
        remove_mapping: async () => {
          await this.finishDecommission(ws0, op0, actor);
          return 'done';
        },
      };
      for (const name of DECOMMISSION_STEPS) {
        const cur = (await this.d.store.col<ResourceOperationDoc>('resource_operations').findOne({ _id: opId }))!;
        if (!OPEN_OP.includes(cur.state)) return;
        if (cur.steps.find((s) => s.name === name)?.state === 'done' && name !== 'release_dids') continue;
        await this.d.operations.step(opId, name, 'running');
        let r: 'done' | 'waiting';
        try {
          r = await steps[name]();
        } catch (err) {
          const code = err instanceof ApiError ? err.code : 'decommission_failed';
          const message = err instanceof Error ? err.message : String(err);
          await this.d.operations.step(opId, name, 'failed', message).catch(() => undefined);
          await this.d.operations.fail(opId, { code, message: `${name}: ${message}` }).catch(() => undefined);
          return;
        }
        if (r === 'waiting') {
          await this.d.operations.step(opId, name, 'running', 'waiting for live calls / DID release').catch(() => undefined);
          await this.d.operations.setState(opId, 'waiting').catch(() => undefined);
          return;
        }
        if (name !== 'remove_mapping') await this.d.operations.step(opId, name, 'done');
      }
    } finally {
      this.running.delete(opId);
    }
  }

  private async releaseDids(app: ApplicationDoc, ws: WorkstationRow, policy: 'wait' | 'terminate', actor: Actor, meta: RequestMeta): Promise<'done' | 'waiting'> {
    if (!ws.tenant_id) return 'done';
    const svc = this.d.services().didRelease;
    const held = await this.d.store.col<{ _id: string }>('did_allocations').find({ app_id: ws.app_id, tenant_id: ws.tenant_id }).toArray();
    for (const a of held) {
      const job = await svc.start({ appId: ws.app_id, number: a._id, reason: 'decommissioned', activeCalls: policy, operationId: null, actor, meta });
      const after = await svc.advance(job._id);
      if (after.state === 'failed') throw new ApiError(409, 'did_release_failed', `releasing ${a._id} failed; the number stays release_pending`);
    }
    const remaining = await this.d.store.col('did_allocations').countDocuments({ app_id: ws.app_id, tenant_id: ws.tenant_id });
    void app;
    return remaining === 0 ? 'done' : 'waiting';
  }

  private async releaseChannels(ws: WorkstationRow): Promise<void> {
    if (!ws.tenant_id) return;
    const has = await this.d.store.col<{ _id: string }>('channel_allocations').findOne({ _id: ws.tenant_id });
    if (!has) return;
    try {
      await this.d.services().capacity.release(systemScope(ws.app_id, 'workstation-decommission'), { workstationId: ws.workstation_id });
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 404)) throw err;
    }
  }

  private async disconnectWhatsapp(ws: WorkstationRow, actor: Actor, meta: RequestMeta): Promise<void> {
    if (!ws.tenant_id) return;
    const conns = await this.d.store.col<{ _id: string; state: string }>('meta_connections').find({ app_id: ws.app_id, tenant_id: ws.tenant_id }).toArray();
    for (const c of conns) {
      if (c.state === 'disabled') continue;
      await this.d.metaConnections.disable(c._id, { alsoDisableCalling: true }, this.tenantActor(actor), meta);
    }
    await this.takeMetaOutOfRouting(ws, actor, meta);
  }

  /** Last step: leave the mapping, mark the row decommissioned, tenant disabled, event + change, operation succeeded: one transaction. */
  private async finishDecommission(ws0: WorkstationRow, op: ResourceOperationDoc, actor: Actor): Promise<void> {
    const now = this.d.now();
    await this.d.store.transaction(async (tx) => {
      const cur = await this.rows().findOne({ _id: ws0._id }, { session: tx });
      if (!cur) throw new ApiError(404, 'not_found', 'workstation not found');
      if (cur.status === 'decommissioned') {
        await this.d.operations.succeed(op._id, { workstationId: cur.workstation_id, decommissionedAt: (cur.decommissioned_at ?? now).toISOString() }, tx);
        return;
      }
      const app = await this.d.apps.get(cur.app_id);
      if (app.kind === 'bizenly' && mappedAgencyOf(app.mapping, cur.workstation_id) !== undefined) {
        await this.d.apps.editBizenlyMappingTx(cur.app_id, (m) => removeWorkstationFromMapping(m, cur.workstation_id), tx);
      }
      if (cur.tenant_id) await this.d.tenancy.setTenantStatusTx(cur.app_id, cur.tenant_id, 'disabled', tx);
      const next = await this.casUpdate(tx, cur, actor, { status: 'decommissioned', decommissioned_at: now, status_reason: cur.decommission?.reason ?? 'decommissioned' }, { suspension: '' });
      const scope = { actor, meta: {} as RequestMeta };
      await this.audit(scope, 'bizenly.workstation.decommissioned', next, { operationId: op._id }, tx);
      await this.emitUpsert(tx, next, undefined, 'workstation.decommissioned', { operationId: op._id });
      await this.d.operations.step(op._id, 'remove_mapping', 'done', null, tx);
      await this.d.operations.succeed(op._id, { workstationId: next.workstation_id, decommissionedAt: now.toISOString() }, tx);
    });
    this.d.emitter.nudge(ws0.app_id);
  }

  // ------------------------------------------------------------------------ sync with the owner's mapping

  /**
   * Keeps `external_workstations` / `external_agencies` in step with the owner's mapping and the tenants that exist: rows are
   * only added or re-statused, never deleted. A workstation that left the mapping is suspended (the runtime already refuses it:
   * tenant_not_mapped); one that came back is reactivated when it was suspended for exactly that reason.
   */
  async syncFromMapping(appId: string, actor: Actor, meta: RequestMeta): Promise<{ added: number; updated: number }> {
    this.synced.set(appId, this.d.now().getTime());
    let app: ApplicationDoc;
    try {
      app = await this.d.apps.get(appId);
    } catch {
      return { added: 0, updated: 0 };
    }
    if (app.kind !== 'bizenly') return { added: 0, updated: 0 };
    const mapping = bizenlyWorkstations(app.mapping);
    const tenants = await this.d.store.col<TenantDoc>('tenants').find({ app_id: appId, workstation_id: { $type: 'string' } } as never).limit(6000).toArray();
    const tenantOf = new Map(tenants.map((t) => [t.workstation_id as string, t]));
    const existing = new Map((await this.rows().find({ app_id: appId }).limit(6000).toArray()).map((r) => [r.workstation_id, r]));
    const scope = { appId, actor, meta, tenantIds: null, tokenId: null } satisfies BzScope;
    let added = 0;
    let updated = 0;

    // Rows exist for workstations that have a tenant (provisioned or imported). A mapped workstation with no tenant yet is provisioned by create().
    const ids = new Set<string>(tenantOf.keys());
    for (const id of ids) {
      if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) continue;
      const row = existing.get(id);
      const mapped = mapping.has(id);
      const tenant = tenantOf.get(id) ?? null;
      const agencyId = (mapping.get(id) ?? tenant?.agency_id ?? null) as string | null;
      try {
        if (!row) {
          await this.d.store.transaction(async (tx) => {
            if (await this.rows().findOne({ app_id: appId, workstation_id: id }, { session: tx })) return;
            const now = this.d.now();
            const status: WorkstationStatus = mapped && (!tenant || tenant.status === 'active') ? 'active' : 'suspended';
            const doc: WorkstationRow = {
              _id: randomUUID(), app_id: appId, workstation_id: id, agency_id: agencyId, tenant_id: tenant?._id ?? null, status, source: 'owner_mapping',
              display_name: tenant?.name?.slice(0, 120) ?? null, external_tenant_id: null, subscription_id: null, services: [], metadata: {},
              default_incoming_did_id: null, default_outgoing_did_id: null, voice_account_id: null,
              status_reason: status === 'suspended' ? (mapped ? 'tenant disabled' : SUSPENDED_BY_MAPPING) : null,
              suspended_at: status === 'suspended' ? now : null, archived_at: null, decommissioned_at: null, decommission_operation_id: null,
              version: 1, created_at: now, updated_at: now, created_by: this.stamp(actor), updated_by: this.stamp(actor),
            };
            if (status === 'suspended' && !mapped && tenant?.status === 'active') doc.mapping_disabled_tenant = true;
            if (status === 'suspended' && mapped) doc.suspended_by = { type: 'system', id: 'tenant_disabled' }; // the owner disabled the tenant
            if (agencyId) await this.upsertAgency(scope, agencyId, null, 'owner_mapping', tx);
            await this.rows().insertOne(doc, { session: tx });
            await this.emitUpsert(tx, doc, null, undefined);
            added++;
          });
          continue;
        }
        if (row.status === 'decommissioned' || row.status === 'decommissioning') continue;
        const wantStatus: WorkstationStatus | null =
          !mapped && row.status === 'active' ? 'suspended' : mapped && row.status === 'suspended' && row.status_reason === SUSPENDED_BY_MAPPING ? 'active' : null;
        const agencyChanged = mapped && agencyId !== null && row.agency_id !== agencyId;
        const tenantMissing = !row.tenant_id && tenant;
        if (!wantStatus && !agencyChanged && !tenantMissing) continue;
        await this.d.store.transaction(async (tx) => {
          const cur = await this.rows().findOne({ _id: row._id }, { session: tx });
          if (!cur || cur.status === 'decommissioned' || cur.status === 'decommissioning') return;
          const set: Record<string, unknown> = {};
          if (agencyChanged) {
            set.agency_id = agencyId;
            await this.upsertAgency(scope, agencyId!, null, 'owner_mapping', tx);
          }
          if (tenantMissing && tenant) set.tenant_id = tenant._id;
          let event: string | undefined;
          let unset: Record<string, ''> | undefined;
          if (wantStatus === 'suspended') {
            Object.assign(set, { status: 'suspended', status_reason: SUSPENDED_BY_MAPPING, suspended_at: this.d.now() });
            if (tenant?.status === 'active') set.mapping_disabled_tenant = true; // the reconciler will disable the tenant: remember it, to undo exactly that
            event = 'workstation.suspended';
          } else if (wantStatus === 'active') {
            Object.assign(set, { status: 'active', status_reason: null, suspended_at: null });
            // back in the mapping: restore the tenant that the mapping suspension disabled (never one the owner disabled otherwise)
            const tid = cur.tenant_id ?? tenant?._id;
            if (cur.mapping_disabled_tenant && tid) await this.d.tenancy.setTenantStatusTx(appId, tid, 'active', tx);
            unset = { mapping_disabled_tenant: '' };
            event = 'workstation.reactivated';
          }
          const next = await this.casUpdate(tx, cur, actor, set, unset);
          await this.emitUpsert(tx, next, undefined, event);
          updated++;
        });
      } catch (err) {
        if (!isDuplicateKey(err)) throw err;
      }
    }
    // agencies of the mapping that have no row yet (an agency without workstations)
    for (const agencyId of bizenlyAgencies(app.mapping)) {
      await this.d.store.transaction(async (tx) => {
        if (await this.agencies().findOne({ app_id: appId, agency_id: agencyId }, { session: tx })) return;
        await this.upsertAgency(scope, agencyId, null, 'owner_mapping', tx);
        added++;
      }).catch((err) => {
        if (!isDuplicateKey(err)) throw err;
      });
    }
    if (added || updated) this.d.emitter.nudge(appId);
    return { added, updated };
  }
}

