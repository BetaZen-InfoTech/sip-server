import type { RequestMeta } from '../apps/application.service';
import type { Page } from '../apps/paging';
import type { Tx } from '../database/mongo';
import type {
  BzAgencyView,
  BzBulkAssignResultView,
  BzCapabilitiesView,
  BzChannelsUsageView,
  BzDidHistoryEntryView,
  BzDidReservationView,
  BzDidResultView,
  BzDidView,
  BzEntitlementsView,
  BzHealthCheckView,
  BzHealthView,
  BzOperationAcceptedView,
  BzOperationView,
  BzResourceCountsView,
  BzResourcesView,
  BzSnapshotView,
  BzChangesView,
  BzSyncStatusView,
  BzWorkstationChannelsView,
  BzWorkstationCreatedView,
  BzWorkstationResourcesView,
  BzWorkstationUsageView,
  BzWorkstationView,
} from '../public-api/bizenly-int-contract';
import type {
  ActorType,
  AllocateChannelsInput,
  AppEntitlementsDoc,
  ArchiveWorkstationInput,
  AssignDidInput,
  BulkAssignDidsInput,
  BzDidDoc,
  CallDirection,
  ChangeResourceType,
  ChannelReservationKind,
  CreateWorkstationInput,
  DecommissionWorkstationInput,
  DidFiltersQuery,
  DidHealthCheckDoc,
  DidReleaseJobDoc,
  EntitlementsInput,
  ExternalWorkstationDoc,
  HealthCheckSource,
  IntegrationStateDoc,
  ListAgenciesQuery,
  ListOperationsQuery,
  ListWorkstationsQuery,
  OperationKind,
  OperationStepState,
  OwnerDidUpdateInput,
  ProviderStatus,
  ReactivateWorkstationInput,
  ReleaseActiveCalls,
  ReleaseChannelsInput,
  ReleaseDidInput,
  ReleaseReason,
  ReplaceDidInput,
  ReserveDidInput,
  ResourceOperationDoc,
  ResourcesQuery,
  ResyncInput,
  SetChannelAllocationInput,
  SuspendWorkstationInput,
  SyncChangesQuery,
  SyncSnapshotQuery,
  TransferDidInput,
  UpdateWorkstationInput,
  UsageRangeQuery,
} from './model';

/**
 * 0.9.0 service ports of the Bizenly integration (design.md D2-D16). The FOUNDATION package defines them; each later builder
 * replaces the body of ONE stub file (`*.service.ts`) with a class that `implements` its port. Views are the SAME types the
 * contract schemas infer (`Bz*View` in public-api/bizenly-int-contract.ts), so the HTTP layer returns them unchanged.
 *
 * Calling convention
 *   - Every method that serves an application takes a `BzScope` first. Build it with `BizenlyAccess.scope(req)` (public
 *     namespace), `ownerScope(appId, ownerId, meta)` (owner admin API) or `systemScope(appId)` (sweepers). A scope is the
 *     ONLY source of the application id and of the token binding; services never trust an app/tenant id from a body.
 *   - Methods that write take the actor and request meta through the scope (`scope.actor`, `scope.meta`), audit with them
 *     and emit through `IntegrationEmitter` inside their transaction.
 *   - Lookups of a workstation / DID / operation named by the caller go through `BizenlyAccess.*InScope(scope, …)`: other
 *     applications' rows are 404, rows outside the binding are 403 binding_mismatch.
 * Ports may grow ADDITIVELY (a new method) when a builder needs one; never change an existing signature.
 */

/** Who acts (audit actorType/actorId, created_by/updated_by stamps). */
export interface Actor {
  type: ActorType;
  id: string;
}

/** The application a call is for, plus who acts and the binding limits. */
export interface BzScope {
  appId: string;
  actor: Actor;
  meta: RequestMeta;
  /** Bound tenants of the token; null = unbound (owner, system, unbound application token). */
  tenantIds: readonly string[] | null;
  /** The access token id for application calls (binding-denial throttling); null for owner/system. */
  tokenId: string | null;
}

/** 202 answer of an asynchronous operation. */
export type OperationAccepted = BzOperationAcceptedView;

// ---------------------------------------------------------------------------- foundation services (implemented)

export interface EntitlementsPort {
  /** The stored row or DEFAULT_ENTITLEMENTS (never null). Uncached: use inside transactions and for writes. */
  get(appId: string, tx?: Tx): Promise<AppEntitlementsDoc>;
  /** Same, cached for 10 s (hot read paths: capabilities, visibility checks). */
  cached(appId: string): Promise<AppEntitlementsDoc>;
  view(appId: string): Promise<BzEntitlementsView>;
  /** Owner write ($set + version, optional expectedVersion), audited, change feed `entitlements`. */
  put(appId: string, input: EntitlementsInput, actor: Actor, meta: RequestMeta): Promise<BzEntitlementsView>;
  /**
   * Guarded `$inc` of `channels_committed` inside `tx`: 409 capacity_exceeded when it would pass `channels_total`.
   * A negative delta never takes the counter below 0. Returns the committed value after the change.
   */
  commitChannels(appId: string, delta: number, tx: Tx): Promise<number>;
  invalidate(appId: string): void;
}

export interface CreateOperationInput {
  appId: string;
  kind: OperationKind;
  resource: { type: ChangeResourceType; id: string };
  tenantId: string | null;
  workstationId: string | null;
  /** Planned step names (state `pending`). */
  steps?: string[];
}

export interface OperationsPort {
  create(input: CreateOperationInput, actor: Actor, tx?: Tx): Promise<ResourceOperationDoc>;
  /** Upserts the step `name` (state + detail); moves the operation to `running` when it was `pending`. */
  step(id: string, name: string, state: OperationStepState, detail?: string | null, tx?: Tx): Promise<ResourceOperationDoc>;
  /** `waiting` (e.g. for live calls) or back to `running`. */
  setState(id: string, state: 'running' | 'waiting', tx?: Tx): Promise<ResourceOperationDoc>;
  succeed(id: string, result: Record<string, unknown> | null, tx?: Tx): Promise<ResourceOperationDoc>;
  fail(id: string, error: { code: string; message: string }, tx?: Tx): Promise<ResourceOperationDoc>;
  cancel(id: string, tx?: Tx): Promise<ResourceOperationDoc>;
  /** App-scoped read: null when it does not exist or belongs to another application. */
  get(appId: string, id: string): Promise<ResourceOperationDoc | null>;
  list(scope: BzScope, query: ListOperationsQuery): Promise<Page<BzOperationView>>;
  view(doc: ResourceOperationDoc): BzOperationView;
}

// ---------------------------------------------------------------------------- workstations (D2/D3/D12)

export interface WorkstationService {
  create(scope: BzScope, input: CreateWorkstationInput): Promise<BzWorkstationCreatedView>;
  list(scope: BzScope, query: ListWorkstationsQuery): Promise<Page<BzWorkstationView>>;
  get(scope: BzScope, workstationId: string): Promise<BzWorkstationView>;
  /** `raw` = the unparsed body, for 422 field_not_writable on controller-owned fields (controllerOwnedFields()). */
  update(scope: BzScope, workstationId: string, input: UpdateWorkstationInput, raw?: unknown): Promise<BzWorkstationView>;
  suspend(scope: BzScope, workstationId: string, input: SuspendWorkstationInput): Promise<BzWorkstationView>;
  reactivate(scope: BzScope, workstationId: string, input: ReactivateWorkstationInput): Promise<BzWorkstationView>;
  archive(scope: BzScope, workstationId: string, input: ArchiveWorkstationInput): Promise<BzWorkstationView>;
  decommission(scope: BzScope, workstationId: string, input: DecommissionWorkstationInput): Promise<OperationAccepted>;
  /** Resumes interrupted decommission operations (sweeper). */
  tick(): Promise<void>;
  listAgencies(scope: BzScope, query: ListAgenciesQuery): Promise<Page<BzAgencyView>>;
  /** Keeps `external_workstations`/`external_agencies` in step with an owner mapping change (rows only added/re-statused). */
  syncFromMapping(appId: string, actor: Actor, meta: RequestMeta): Promise<{ added: number; updated: number }>;
  view(doc: ExternalWorkstationDoc, agencyName: string | null): BzWorkstationView;
}

// ---------------------------------------------------------------------------- DIDs (D4/D5/D8/D10)

export interface DidViewOptions {
  /** The application looking at the DID (assignment is shown only for its own allocation). */
  appId: string;
  /** Live calls on the DID (activeCalls); 0 when not known. */
  activeCalls?: number;
}

export interface DidInventoryService {
  /** DIDs allocated to the application (binding-filtered). */
  list(scope: BzScope, query: DidFiltersQuery): Promise<Page<BzDidView>>;
  /** Assignable DIDs this application may see (D4 visibility); 403 self_service_disabled when did_self_service is off. */
  listAvailable(scope: BzScope, query: DidFiltersQuery): Promise<Page<BzDidView>>;
  /** Allocated DIDs whose health is invalid or degraded. */
  listInvalid(scope: BzScope, query: DidFiltersQuery): Promise<Page<BzDidView>>;
  listForWorkstation(scope: BzScope, workstationId: string, query: DidFiltersQuery): Promise<Page<BzDidView>>;
  get(scope: BzScope, didId: string): Promise<BzDidView>;
  /** Assignment periods of the DID within this application only. */
  history(scope: BzScope, didId: string, query: ListAgenciesQuery): Promise<Page<BzDidHistoryEntryView>>;
  view(doc: BzDidDoc, opts: DidViewOptions): Promise<BzDidView>;
  /** Owner-only catalog/status edits (admin API), version-checked, audited, change feed for the owning application. */
  ownerUpdate(number: string, input: OwnerDidUpdateInput, actor: Actor, meta: RequestMeta): Promise<BzDidDoc>;
}

export interface DidLifecycleService {
  reserve(scope: BzScope, input: ReserveDidInput): Promise<BzDidReservationView>;
  cancelReservation(scope: BzScope, reservationId: string): Promise<BzDidReservationView>;
  assign(scope: BzScope, input: AssignDidInput): Promise<BzDidResultView>;
  bulkAssign(scope: BzScope, input: BulkAssignDidsInput): Promise<BzBulkAssignResultView>;
  transfer(scope: BzScope, didId: string, input: TransferDidInput): Promise<BzDidResultView>;
  /**
   * Sets/clears the workstation defaults inside `tx` (D5): incoming must be assigned to the workstation, outgoing also needs
   * capabilities.caller_id (409 did_not_assigned / did_not_eligible otherwise). `undefined` = leave, `null` = clear.
   */
  setDefaults(
    tx: Tx,
    workstation: ExternalWorkstationDoc,
    defaults: { incomingDidId?: string | null; outgoingDidId?: string | null },
  ): Promise<{ default_incoming_did_id: string | null; default_outgoing_did_id: string | null }>;
  /** Clears workstation defaults that point at `didId` (release/transfer/replace), inside `tx`. */
  clearDefaultsFor(tx: Tx, appId: string, didId: string): Promise<void>;
  /** Owner allocation (existing `POST /applications/:id/dids` path): keeps allocation_status/history/change feed in step. */
  ownerAssign(appId: string, number: string, input: { tenantId: string | null; note?: string }, actor: Actor, meta: RequestMeta): Promise<void>;
  /** Owner release (existing `DELETE /applications/:id/dids/:did`): goes through the D8 release workflow. */
  ownerRelease(appId: string, number: string, input: { activeCalls?: ReleaseActiveCalls; reason?: string }, actor: Actor, meta: RequestMeta): Promise<DidReleaseJobDoc>;
  /** Expires reservations past `expires_at` (sweeper, 30 s). Returns how many expired. */
  expireReservations(): Promise<number>;
}

export interface ReleaseRequest {
  appId: string;
  number: string;
  reason: ReleaseReason;
  activeCalls: ReleaseActiveCalls;
  /** The operation this job reports to (created by the caller, e.g. decommission / replace); null = create one. */
  operationId?: string | null;
  actor: Actor;
  meta: RequestMeta;
}

export interface DidReleaseService {
  /** Public route: validates scope/ownership/version, creates job + operation, answers 202. */
  request(scope: BzScope, didId: string, input: ReleaseDidInput): Promise<OperationAccepted>;
  /** Internal entry (decommission, replace, owner release). Idempotent per DID: an open job is returned as is. */
  start(input: ReleaseRequest, tx?: Tx): Promise<DidReleaseJobDoc>;
  /** One idempotent step function (D8); safe to call repeatedly and after a crash. */
  advance(jobId: string): Promise<DidReleaseJobDoc>;
  /** Advances open jobs and ends due quarantines (sweeper). */
  tick(): Promise<void>;
  get(jobId: string): Promise<DidReleaseJobDoc | null>;
}

export interface DidHealthService {
  verify(scope: BzScope, didId: string): Promise<BzHealthCheckView>;
  /** Runs the D10 rules for one DID, stores a did_health_checks row, applies health changes + events. */
  evaluate(number: string, source: HealthCheckSource, appId?: string | null): Promise<DidHealthCheckDoc>;
  /** Periodic evaluation (sweeper). */
  tick(): Promise<void>;
  /** Replacement candidates: available visible DIDs, same operator first, then same region. */
  recommend(scope: BzScope, didId: string): Promise<{ items: BzDidView[] }>;
  replace(scope: BzScope, didId: string, input: ReplaceDidInput): Promise<OperationAccepted>;
  /** Owner marks the operator status (suspended/invalid/disconnected/active); audited; drives health. */
  ownerSetProviderStatus(number: string, status: ProviderStatus, actor: Actor, meta: RequestMeta, reason?: string | null): Promise<BzDidDoc>;
  /** Call outcome hook (optional port of the runtime): records evidence for D10 (b) and recovery. */
  recordCallOutcome?(input: { number: string; ok: boolean; cause: string | null; at: Date }): Promise<void>;
}

// ---------------------------------------------------------------------------- channels and capacity (D7)

export interface CapacityService {
  get(scope: BzScope, workstationId: string): Promise<BzWorkstationChannelsView>;
  /** PATCH workstations/:id/channels (and the owner screen): whole allocation, committed atomically (D7 invariant). */
  put(scope: BzScope, workstationId: string, input: SetChannelAllocationInput): Promise<BzWorkstationChannelsView>;
  /** POST channels/allocate. */
  allocate(scope: BzScope, input: AllocateChannelsInput): Promise<BzWorkstationChannelsView>;
  /** POST channels/release: deletes the allocation, returns its dedicated channels to the pool. */
  release(scope: BzScope, input: ReleaseChannelsInput): Promise<BzWorkstationChannelsView>;
  usage(scope: BzScope): Promise<BzChannelsUsageView>;
}

export interface AdmitInput {
  sessionId: string;
  appId: string | null;
  tenantId: string | null;
  did: string | null;
  direction: CallDirection;
}
export type AdmitResult =
  | { ok: true; reserved: boolean }
  | { ok: false; limit: 'workstation_channels' | 'did_concurrency' | 'direction' | 'cps' | 'minutes'; reason: string };

export interface CapacityGate {
  /** Atomic admission of a new call session (no allocation row = not limited, `reserved: false`). */
  admit(input: AdmitInput): Promise<AdmitResult>;
  /** Session ended: deletes the reservation and decrements (idempotent). */
  release(sessionId: string): Promise<void>;
  admitAi(input: { id: string; kind: Exclude<ChannelReservationKind, 'call'>; appId: string | null; tenantId: string | null }): Promise<AdmitResult>;
  releaseAi(id: string, kind: Exclude<ChannelReservationKind, 'call'>): Promise<void>;
  /** Reconciler (30 s): stale reservations, counter drift, max call duration. */
  tick(): Promise<void>;
}

// ---------------------------------------------------------------------------- resources, sync, integration, docs

export interface ResourceService {
  application(scope: BzScope, query: ResourcesQuery): Promise<BzResourcesView>;
  workstation(scope: BzScope, workstationId: string): Promise<BzWorkstationResourcesView>;
  usage(scope: BzScope, workstationId: string, query: UsageRangeQuery): Promise<BzWorkstationUsageView>;
  /** Counts for a set of tenants of one application (null = the whole application). */
  counts(appId: string, tenantIds: readonly string[] | null): Promise<BzResourceCountsView>;
}

export interface ReconcileReport {
  at: string;
  result: 'ok' | 'drift' | 'failed';
  repaired: Record<string, number>;
  reported: { code: string; message: string }[];
}

export interface SyncService {
  snapshot(scope: BzScope, query: SyncSnapshotQuery): Promise<BzSnapshotView>;
  changes(scope: BzScope, query: SyncChangesQuery): Promise<BzChangesView>;
  status(scope: BzScope): Promise<BzSyncStatusView>;
  /** POST sync/resync: operation + reconcile + `integration.resync.requested`. */
  resync(scope: BzScope, input: ResyncInput): Promise<OperationAccepted>;
  /** Compares derived truth and repairs/reports drift (owner button, hourly job). */
  reconcile(appId: string, actor: Actor, meta: RequestMeta): Promise<ReconcileReport>;
  /** Hourly reconciliation of every Bizenly application (sweeper). */
  tick(): Promise<void>;
}

export type BootstrapEvidence = 'first_token' | 'first_capabilities' | 'webhook_verified' | 'first_snapshot' | 'activated';

export interface ActivationCheck {
  code: string;
  ok: boolean;
  message: string;
}

export interface IntegrationService {
  capabilities(scope: BzScope, tokenScopes: readonly string[]): Promise<BzCapabilitiesView>;
  health(scope: BzScope): Promise<BzHealthView>;
  bootstrapState(appId: string): Promise<IntegrationStateDoc | null>;
  /** Records bootstrap evidence once (first time only; later calls are no-ops). */
  recordEvidence(appId: string, kind: BootstrapEvidence, detail?: { endpointId?: string }): Promise<void>;
  /** Activation checklist computed from real state (owner panel, `GET health` issues). */
  activationChecks(appId: string): Promise<ActivationCheck[]>;
}

export interface DocsPage {
  name: string;
  title: string;
  markdown: string;
}
export interface DocsSearchEntry {
  page: string;
  title: string;
  heading: string;
  anchor: string;
  text: string;
}
export interface DocsPackageFile {
  name: string;
  content: string;
}

export interface BizenlyDocsService {
  pages(): DocsPage[];
  /** null for an unknown page name. */
  page(name: string): DocsPage | null;
  /** Rendered HTML of a page for the public portal (strict CSP; `nonce` for the inline script). */
  renderPage(name: string, nonce: string): string | null;
  searchIndex(): DocsSearchEntry[];
  packageFiles(): DocsPackageFile[];
  zip(): Buffer;
  prompt(): string;
}

/**
 * The service set, for cross-service calls (e.g. decommission -> didRelease.start). Services read it lazily through
 * `deps.services()` (all services are constructed before the first call), never in their constructor.
 */
export interface BizenlyServices {
  entitlements: EntitlementsPort;
  operations: OperationsPort;
  workstations: WorkstationService;
  didInventory: DidInventoryService;
  didLifecycle: DidLifecycleService;
  didRelease: DidReleaseService;
  didHealth: DidHealthService;
  capacity: CapacityService;
  capacityGate: CapacityGate;
  resources: ResourceService;
  sync: SyncService;
  integration: IntegrationService;
  docs: BizenlyDocsService;
}
