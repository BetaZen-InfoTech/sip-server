import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { DidDoc } from '../telephony/sip.service';

/**
 * 0.9.0 Bizenly deep integration (design.md D1-D15): versions, status enums, stored document shapes of the collections
 * created by migration 0018, the DID lifecycle fields added to `did_numbers`, shared zod inputs and pure helpers.
 * Database fields are snake_case, API fields camelCase. Nothing here touches the database.
 */

// ---------------------------------------------------------------------------- versions (D13)

export const INTEGRATION_VERSION = '2026-12-01';
export const SUPPORTED_INTEGRATION_VERSIONS = ['2026-12-01'] as const;
export type IntegrationVersion = (typeof SUPPORTED_INTEGRATION_VERSIONS)[number];
/** Optional request header; an unknown value is refused with 400 integration_version_unsupported. Lowercase (Express). */
export const INTEGRATION_VERSION_HEADER = 'x-bizenly-integration-version';

// ---------------------------------------------------------------------------- status enums

/** D3 workstation lifecycle. The tenant stays active|disabled: anything but `active` means tenant `disabled`. */
export const WORKSTATION_STATUSES = ['active', 'suspended', 'archived', 'decommissioning', 'decommissioned'] as const;
export type WorkstationStatus = (typeof WORKSTATION_STATUSES)[number];
/** Where an external_workstations row came from: the owner's mapping (migration / owner mode) or the application (D2). */
export const WORKSTATION_SOURCES = ['owner_mapping', 'application'] as const;
export type WorkstationSource = (typeof WORKSTATION_SOURCES)[number];
export const AGENCY_STATUSES = ['active', 'archived'] as const;
export type AgencyStatus = (typeof AGENCY_STATUSES)[number];

/** D4: three separate DID statuses. */
export const PROVIDER_STATUSES = ['pending_activation', 'active', 'suspended', 'invalid', 'disconnected', 'unknown'] as const;
export type ProviderStatus = (typeof PROVIDER_STATUSES)[number];
export const PROVIDER_STATUS_SOURCES = ['owner', 'migration', 'health_check'] as const;
export type ProviderStatusSource = (typeof PROVIDER_STATUS_SOURCES)[number];
export const ALLOCATION_STATUSES = ['available', 'reserved', 'assigned', 'release_pending', 'quarantined', 'released', 'retired'] as const;
export type AllocationStatus = (typeof ALLOCATION_STATUSES)[number];
export const OPERATIONAL_STATUSES = ['ready', 'busy', 'degraded', 'unreachable', 'maintenance', 'unknown'] as const;
export type OperationalStatus = (typeof OPERATIONAL_STATUSES)[number];
export const HEALTH_STATES = ['ok', 'degraded', 'invalid'] as const;
export type HealthState = (typeof HEALTH_STATES)[number];
/** D10 failure classification. */
export const FAILURE_CLASSES = [
  'operator_suspension',
  'invalid_provider_assignment',
  'trunk_failure',
  'unauthorised_caller_id',
  'repeated_routing_failures',
  'provider_rejection',
  'configuration_mismatch',
  'expired_entitlement',
  'workstation_mapping_mismatch',
] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];
export const NUMBER_TYPES = ['geographic', 'mobile', 'toll_free', 'national', 'unknown'] as const;
export type NumberType = (typeof NUMBER_TYPES)[number];
export const DID_SHARING = ['dedicated', 'shared'] as const;
export type DidSharing = (typeof DID_SHARING)[number];
/** D9: allocation states in which a DID takes no new calls (documents without the field are not matched by $nin). */
export const DID_BLOCKED_ALLOCATION: readonly AllocationStatus[] = ['release_pending', 'quarantined', 'released', 'retired'];

/** D5 reservations. */
export const RESERVATION_STATES = ['active', 'consumed', 'expired', 'cancelled'] as const;
export type ReservationState = (typeof RESERVATION_STATES)[number];
export const RESERVATION_TTL_DEFAULT = 900;
export const RESERVATION_TTL_MIN = 60;
export const RESERVATION_TTL_MAX = 86_400;
export const BULK_ASSIGN_MAX = 100;

/** D8 release workflow. */
export const RELEASE_JOB_STATES = ['requested', 'waiting_calls', 'cleaning', 'quarantined', 'completed', 'failed', 'cancelled'] as const;
export type ReleaseJobState = (typeof RELEASE_JOB_STATES)[number];
export const RELEASE_ACTIVE_CALLS = ['wait', 'terminate'] as const;
export type ReleaseActiveCalls = (typeof RELEASE_ACTIVE_CALLS)[number];
/** Why a DID left an assignment (history rows, release jobs). */
export const RELEASE_REASONS = ['released', 'transferred', 'replaced', 'decommissioned', 'owner_released', 'retired'] as const;
export type ReleaseReason = (typeof RELEASE_REASONS)[number];
/** D8 step 6: a `wait` release fails after this long with calls still live. */
export const RELEASE_MAX_WAIT_MS = 4 * 3600_000;
export const QUARANTINE_OUTCOMES = ['available', 'retired', 'held'] as const;
export type QuarantineOutcome = (typeof QUARANTINE_OUTCOMES)[number];

/** D10 health checks. */
export const HEALTH_CHECK_SOURCES = ['owner', 'application', 'system'] as const;
export type HealthCheckSource = (typeof HEALTH_CHECK_SOURCES)[number];
export const HEALTH_INVALID_MIN_FAILURES = 5;
export const HEALTH_INVALID_MIN_DISTINCT_CALLS = 3;
export const HEALTH_INVALID_MIN_SPREAD_MS = 15 * 60_000;

/** D7 channels. */
export const CHANNEL_MODES = ['dedicated', 'shared'] as const;
export type ChannelMode = (typeof CHANNEL_MODES)[number];
export const CHANNEL_LIMIT_KINDS = ['workstation_channels', 'did_concurrency', 'direction'] as const;
export type ChannelLimitKind = (typeof CHANNEL_LIMIT_KINDS)[number];
export const CALL_DIRECTIONS = ['inbound', 'outbound', 'internal'] as const;
export type CallDirection = (typeof CALL_DIRECTIONS)[number];
/** What a channel_reservations row holds: a call (counts against channels), an AI / translation session (D7 admitAi) or a conference leg (admitConference). */
export const RESERVATION_KINDS = ['call', 'ai', 'translation', 'conference_leg'] as const;
export type ChannelReservationKind = (typeof RESERVATION_KINDS)[number];
export const AI_SESSION_KINDS = ['ai', 'translation'] as const;
export type AiSessionKind = (typeof AI_SESSION_KINDS)[number];

/** D14 operations. */
export const OPERATION_KINDS = ['did_release', 'did_replace', 'did_bulk_assign', 'workstation_decommission', 'resync'] as const;
export type OperationKind = (typeof OPERATION_KINDS)[number];
export const OPERATION_STATES = ['pending', 'running', 'waiting', 'succeeded', 'failed', 'cancelled'] as const;
export type OperationState = (typeof OPERATION_STATES)[number];
export const OPERATION_STEP_STATES = ['pending', 'running', 'done', 'failed', 'skipped'] as const;
export type OperationStepState = (typeof OPERATION_STEP_STATES)[number];

/** D11 change feed. */
export const CHANGE_RESOURCE_TYPES = ['workstation', 'agency', 'did', 'channel_allocation', 'sip_endpoint', 'whatsapp_account', 'entitlements'] as const;
export type ChangeResourceType = (typeof CHANGE_RESOURCE_TYPES)[number];
export const CHANGE_OPS = ['upsert', 'delete'] as const;
export type ChangeOp = (typeof CHANGE_OPS)[number];
export const CHANGE_RETENTION_DAYS = 30;
export const API_LOG_RETENTION_DAYS = 14;

/** D6 entitlements. */
export const WORKSTATION_MANAGEMENT = ['owner', 'application'] as const;
export type WorkstationManagement = (typeof WORKSTATION_MANAGEMENT)[number];
export const DID_POOLS = ['offered_only', 'all_available'] as const;
export type DidPool = (typeof DID_POOLS)[number];
export const DOCS_ACCESS = ['public', 'basic'] as const;
export type DocsAccess = (typeof DOCS_ACCESS)[number];

/** D12 sync logs. */
export const SYNC_LOG_KINDS = ['snapshot', 'reconcile', 'resync', 'failure'] as const;
export type SyncLogKind = (typeof SYNC_LOG_KINDS)[number];
export const SYNC_LOG_RESULTS = ['ok', 'drift', 'failed'] as const;
export type SyncLogResult = (typeof SYNC_LOG_RESULTS)[number];

/** Who acted (audit actorType, created_by/updated_by). Mirrors the tenancy Actor plus the system sweepers. */
export const ACTOR_TYPES = ['application', 'owner', 'system'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

// ---------------------------------------------------------------------------- transition tables

export const WORKSTATION_TRANSITIONS: Readonly<Record<WorkstationStatus, readonly WorkstationStatus[]>> = {
  active: ['suspended', 'archived', 'decommissioning'],
  suspended: ['active', 'archived', 'decommissioning'],
  archived: ['active', 'decommissioning'],
  decommissioning: ['decommissioned'],
  decommissioned: [],
};

/** DID allocation_status moves (DidLifecycleService/DidReleaseService/DidHealthService are the only writers). */
export const ALLOCATION_TRANSITIONS: Readonly<Record<AllocationStatus, readonly AllocationStatus[]>> = {
  available: ['reserved', 'assigned', 'retired'],
  reserved: ['available', 'assigned', 'retired'],
  // assigned -> assigned is a transfer inside one application (tenant change, same status)
  assigned: ['assigned', 'release_pending', 'quarantined', 'available', 'retired'],
  release_pending: ['assigned', 'quarantined', 'available', 'retired'],
  quarantined: ['available', 'retired'],
  released: ['available', 'retired'],
  retired: ['available'],
};

export const RELEASE_JOB_TRANSITIONS: Readonly<Record<ReleaseJobState, readonly ReleaseJobState[]>> = {
  requested: ['waiting_calls', 'cleaning', 'failed', 'cancelled'],
  waiting_calls: ['cleaning', 'failed', 'cancelled'],
  cleaning: ['quarantined', 'completed', 'failed'],
  quarantined: ['completed'],
  completed: [],
  failed: ['requested'],
  cancelled: [],
};

export const OPERATION_TRANSITIONS: Readonly<Record<OperationState, readonly OperationState[]>> = {
  pending: ['running', 'waiting', 'succeeded', 'failed', 'cancelled'],
  running: ['running', 'waiting', 'succeeded', 'failed', 'cancelled'],
  waiting: ['running', 'waiting', 'succeeded', 'failed', 'cancelled'],
  succeeded: [],
  failed: [],
  cancelled: [],
};

export const TERMINAL_OPERATION_STATES: readonly OperationState[] = ['succeeded', 'failed', 'cancelled'];

export function canTransition<S extends string>(table: Readonly<Record<S, readonly S[]>>, from: S, to: S): boolean {
  return (table[from] ?? []).includes(to);
}

// ---------------------------------------------------------------------------- stored documents

/** Stamp of the actor that created or changed something. */
export interface ActorStamp {
  type: ActorType;
  id: string;
}

/** `external_agencies`: one row per (application, agency). */
export interface ExternalAgencyDoc {
  _id: string; // uuid
  app_id: string;
  agency_id: string;
  name: string | null; // Bizenly-owned (agencyName)
  status: AgencyStatus;
  source: WorkstationSource;
  version: number;
  created_at: Date;
  updated_at: Date;
}

/** `external_workstations`: lifecycle and business references of a Bizenly workstation (D2/D3). */
export interface ExternalWorkstationDoc {
  _id: string; // uuid
  app_id: string;
  workstation_id: string; // Bizenly's id (== tenants.external_ref)
  agency_id: string | null;
  tenant_id: string | null; // the isolation container; null only before the tenant exists
  status: WorkstationStatus;
  source: WorkstationSource;
  // Bizenly-owned fields (D12), changed only by PATCH with expectedVersion
  display_name: string | null;
  external_tenant_id: string | null;
  subscription_id: string | null;
  services: string[];
  metadata: Record<string, string>;
  default_incoming_did_id: string | null;
  default_outgoing_did_id: string | null;
  // controller-owned
  voice_account_id: string | null; // primary voice account (D3)
  status_reason: string | null;
  suspended_at: Date | null;
  archived_at: Date | null;
  decommissioned_at: Date | null;
  decommission_operation_id: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
  created_by: ActorStamp;
  updated_by: ActorStamp;
}

/** `app_entitlements` (D6), `_id` = application id. Defaults deny everything. */
export interface AppEntitlementsDoc {
  _id: string;
  workstation_management: WorkstationManagement;
  max_workstations: number;
  max_agencies: number;
  did_self_service: boolean;
  did_pool: DidPool;
  max_dids: number;
  allowed_operators: string[];
  allowed_regions: string[];
  channel_self_service: boolean;
  channels_total: number;
  channels_committed: number;
  ai_sessions_total: number;
  translation_sessions_total: number;
  conference_legs_total: number;
  reservation_ttl_seconds: number;
  quarantine_days: number;
  release_active_calls: ReleaseActiveCalls;
  allow_cross_workstation_internal_calls: boolean;
  webhook_allowed_hosts: string[];
  webhook_self_service: boolean;
  docs_access: DocsAccess;
  version: number;
  updated_at: Date;
  updated_by: string;
}

/** D4: the fields 0018 adds to `did_numbers` (all optional in the validator; the migration backfills them). */
export interface DidHealth {
  state: HealthState;
  failure_class: FailureClass | null;
  failure_reason: string | null; // <= 300
  since: Date | null;
}
export interface DidCapabilities {
  inbound: boolean;
  outbound: boolean;
  caller_id: boolean;
}
export interface MoneyMinor {
  amount_minor: number;
  currency: string;
}
export interface DidLifecycleFields {
  did_id: string; // uuid, API path param
  provider_status: ProviderStatus;
  provider_status_source: ProviderStatusSource;
  provider_status_at: Date | null;
  allocation_status: AllocationStatus;
  operational_status: OperationalStatus;
  operational_status_at: Date | null;
  /** The owner's maintenance flag (ownerSetMaintenance). Separate from `operational_status`, which the health tick owns. */
  owner_maintenance: boolean;
  health: DidHealth;
  country: string | null;
  region: string | null;
  number_type: NumberType;
  capabilities: DidCapabilities;
  sharing: DidSharing;
  max_concurrent: number | null;
  monthly_cost: MoneyMinor | null;
  offered_app_ids: string[];
  reservation_id: string | null;
  quarantine_until: Date | null;
  last_verified_at: Date | null;
  last_success_at: Date | null;
  channel_pool_id: string | null;
  meta: Record<string, string>;
  version: number;
}
/** A `did_numbers` row as read after 0018 (older rows written before the backfill may still miss fields). */
export type BzDidDoc = DidDoc & Partial<DidLifecycleFields>;

/** `did_allocations` row (unchanged shape; defined in tenancy.service.ts as DidAllocationDoc). */
export interface BzDidAllocationDoc {
  _id: string; // E.164
  app_id: string;
  tenant_id: string | null;
  note?: string;
  allocated_at: Date;
  allocated_by: string;
}

/** `did_reservations` (D5). */
export interface DidReservationDoc {
  _id: string; // uuid
  did: string; // E.164
  did_id: string;
  app_id: string;
  tenant_id: string | null;
  workstation_id: string | null;
  state: ReservationState;
  expires_at: Date;
  created_at: Date;
  created_by: ActorStamp;
  ended_at: Date | null;
}

/** `did_assignment_history` (D4/D5/D8): one row per assignment period; never deleted. */
export interface DidAssignmentHistoryDoc {
  _id: string; // uuid
  did: string;
  did_id: string | null;
  app_id: string;
  tenant_id: string | null;
  workstation_id: string | null;
  agency_id: string | null;
  started_at: Date;
  started_by: ActorStamp;
  ended_at: Date | null;
  ended_by: ActorStamp | null;
  end_reason: ReleaseReason | null;
  release_job_id: string | null;
  replaces: string | null; // E.164 of the DID this one replaced
  replaced_by: string | null; // E.164 of the replacement
  billing_reconciled_at: Date | null;
  source: 'migration' | 'lifecycle';
}

/** `did_release_jobs` (D8): one idempotent step machine per release. */
export interface DidReleaseJobDoc {
  _id: string; // uuid
  did: string;
  did_id: string | null;
  app_id: string;
  tenant_id: string | null;
  workstation_id: string | null;
  state: ReleaseJobState;
  reason: ReleaseReason;
  active_calls: ReleaseActiveCalls;
  operation_id: string | null;
  history_id: string | null;
  steps_done: string[];
  wait_deadline: Date | null;
  quarantine_until: Date | null;
  error: { code: string; message: string } | null;
  attempts: number;
  created_at: Date;
  updated_at: Date;
  created_by: ActorStamp;
}

/** `did_quarantine_records` (D8 step 13-15). */
export interface DidQuarantineRecordDoc {
  _id: string; // uuid
  did: string;
  did_id: string | null;
  app_id: string; // the application that released it
  tenant_id: string | null;
  release_job_id: string | null;
  started_at: Date;
  until: Date;
  ended_at: Date | null;
  outcome: QuarantineOutcome | null;
  reason: string | null; // why it is still held
}

/** `did_health_checks` (D10). */
export interface DidHealthCheckDoc {
  _id: string; // uuid
  did: string;
  did_id: string | null;
  at: Date;
  source: HealthCheckSource;
  app_id: string | null; // the application that asked (verify), or null
  result: DidHealth;
  operational_status: OperationalStatus;
  checks: { name: string; ok: boolean; detail: string }[];
}

/** `channel_allocations` (D7), `_id` = tenant id. */
export interface ChannelAllocationDoc {
  _id: string;
  app_id: string;
  tenant_id: string;
  workstation_id: string | null;
  agency_id: string | null;
  mode: ChannelMode;
  channels: number;
  burst: number;
  inbound_max: number | null;
  outbound_max: number | null;
  cps: number | null;
  max_call_duration_sec: number | null;
  daily_minutes: number | null;
  monthly_minutes: number | null;
  /** Session limits of the workstation. null = the workstation sets no limit of its own (as with no allocation at all); 0 = none allowed. */
  ai_sessions: number | null;
  translation_sessions: number | null;
  conference_legs: number | null;
  ai_budget_minor: number | null;
  in_use: number;
  in_use_inbound: number;
  in_use_outbound: number;
  ai_in_use: number;
  translation_in_use: number;
  version: number;
  updated_at: Date;
  updated_by: ActorStamp;
}

/** `channel_reservations` (D7): `_id` = call session id (or `ai:<id>` / `translation:<id>` for AI sessions). */
export interface ChannelReservationDoc {
  _id: string;
  kind: ChannelReservationKind;
  app_id: string;
  tenant_id: string;
  did: string | null;
  direction: CallDirection | null;
  session_id: string;
  max_call_duration_sec: number | null;
  created_at: Date;
  /** AI / translation slots: the admission that holds the slot now (CapacityGate.releaseAi with a token). */
  token?: string;
  /** conference_leg: the call leg that holds the slot (null until known). */
  leg_id?: string | null;
}

/** `resource_operations` (D14). */
export interface OperationStep {
  name: string;
  state: OperationStepState;
  at: Date;
  detail: string | null;
}
export interface ResourceOperationDoc {
  _id: string; // uuid
  app_id: string;
  kind: OperationKind;
  state: OperationState;
  resource: { type: ChangeResourceType; id: string };
  tenant_id: string | null;
  workstation_id: string | null;
  steps: OperationStep[];
  result: Record<string, unknown> | null;
  error: { code: string; message: string } | null;
  created_at: Date;
  updated_at: Date;
  created_by: ActorStamp;
}

/** `integration_changes` (D11): `_id` = `<appId>:<seq>`; TTL 30 days on `at`. */
export interface IntegrationChangeDoc {
  _id: string;
  app_id: string;
  seq: number;
  resource_type: ChangeResourceType;
  resource_id: string;
  version: number;
  op: ChangeOp;
  tenant_id: string | null;
  workstation_id: string | null;
  at: Date;
  data: Record<string, unknown> | null;
}

/** `integration_counters`: `_id` = application id; gap-free per-app change sequence. */
export interface IntegrationCounterDoc {
  _id: string;
  seq: number;
}

/** `integration_sync_cursors`: `_id` = application id. */
export interface IntegrationSyncCursorDoc {
  _id: string;
  last_cursor: number | null;
  last_changes_at: Date | null;
  last_snapshot_at: Date | null;
  last_snapshot_cursor: number | null;
  updated_at: Date;
}

/** `integration_sync_logs`. */
export interface IntegrationSyncLogDoc {
  _id: string; // uuid
  app_id: string;
  at: Date;
  kind: SyncLogKind;
  result: SyncLogResult;
  resource: string | null;
  detail: string | null; // <= 500, no secrets
  counts: Record<string, number>;
  operation_id: string | null;
  actor: ActorStamp;
}

/** `integration_api_logs` (D13): no bodies, no query strings, no headers. TTL 14 days on `at`. */
export interface IntegrationApiLogDoc {
  _id: string; // uuid
  app_id: string;
  at: Date;
  method: string;
  route: string | null; // operationId
  path_template: string | null;
  status: number;
  duration_ms: number;
  tenant_id: string | null;
  workstation_id: string | null;
  ip: string | null;
  request_id: string | null;
  error_code: string | null;
  token_id: string | null;
}

/** `integration_state` (D15/§5 bootstrap evidence), `_id` = application id. */
export interface IntegrationStateDoc {
  _id: string;
  first_token_at: Date | null;
  first_capabilities_at: Date | null;
  webhook_verified_at: Date | null;
  webhook_verified_endpoint_id: string | null;
  first_snapshot_at: Date | null;
  activated_at: Date | null;
  docs_basic_hash: string | null; // scrypt/HMAC hash of the docs Basic-auth password, never the password
  docs_basic_set_at: Date | null;
  updated_at: Date;
}

// ---------------------------------------------------------------------------- defaults

export const DEFAULT_ENTITLEMENTS: Omit<AppEntitlementsDoc, '_id' | 'updated_at' | 'updated_by'> = {
  workstation_management: 'owner',
  max_workstations: 0,
  max_agencies: 0,
  did_self_service: false,
  did_pool: 'offered_only',
  max_dids: 0,
  allowed_operators: [],
  allowed_regions: [],
  channel_self_service: false,
  channels_total: 0,
  channels_committed: 0,
  ai_sessions_total: 0,
  translation_sessions_total: 0,
  conference_legs_total: 0,
  reservation_ttl_seconds: RESERVATION_TTL_DEFAULT,
  quarantine_days: 7,
  release_active_calls: 'wait',
  allow_cross_workstation_internal_calls: false,
  webhook_allowed_hosts: [],
  webhook_self_service: false,
  docs_access: 'public',
  version: 0,
};

// ---------------------------------------------------------------------------- shared zod pieces

const ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
export const ExternalId = (label: string) =>
  z
    .string({ error: `${label} is required` })
    .trim()
    .regex(ID_RE, `${label}: 1-128 letters, digits and _ . : - only`);
export const WorkstationId = ExternalId('workstationId');
export const AgencyId = ExternalId('agencyId');
const uuid = z.string().uuid();
export const E164 = z
  .string()
  .trim()
  .regex(/^\+[1-9][0-9]{6,14}$/, 'an E.164 number with a leading +');
const shortText = (max: number) => z.string().trim().min(1).max(max);
const SAFE_TEXT_RE = /^[^\u0000-\u001f\u007f<>]*$/;
const safeText = (max: number) => shortText(max).regex(SAFE_TEXT_RE, 'no control characters or angle brackets');
const META_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;

/** Free metadata on Bizenly resources (D4 `meta`, workstation `metadata`): <= 20 keys, string values <= 200. */
export const ResourceMetadata = z
  .record(z.string().regex(META_KEY_RE, 'keys: a letter, then letters, digits or _ (max 41)'), z.string().max(200))
  .refine((m) => Object.keys(m).length <= 20, 'at most 20 keys');
export const Services = z.array(z.string().regex(/^[a-z][a-z0-9_]{0,40}$/, 'service names: lowercase letters, digits and _')).max(20);
const expectedVersion = z.number().int().min(1).optional();
export const ExpectedVersion = expectedVersion;

/** D13 call metadata (§16): data only, never used for ownership or routing. */
export const CALL_METADATA_KNOWN_KEYS = ['module', 'entityType', 'entityId', 'initiatedBy', 'correlationId'] as const;
export const CALL_METADATA_MAX_CUSTOM = 10;
export const CallMetadataInput = z
  .record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/, 'keys: a letter, then letters, digits or _ (max 40)'), z.string().max(128))
  .refine((m) => Object.keys(m).filter((k) => !(CALL_METADATA_KNOWN_KEYS as readonly string[]).includes(k)).length <= CALL_METADATA_MAX_CUSTOM, `at most ${CALL_METADATA_MAX_CUSTOM} custom keys besides ${CALL_METADATA_KNOWN_KEYS.join(', ')}`);
export type CallMetadataInput = z.infer<typeof CallMetadataInput>;

/** `correlationId` of call metadata or a request body, when it is a usable string. */
export function correlationOf(metadata: Record<string, unknown> | null | undefined): string | null {
  const v = metadata?.correlationId;
  return typeof v === 'string' && v.length > 0 && v.length <= 128 ? v : null;
}

// ---------------------------------------------------------------------------- workstation inputs (D2/D3/D5/D12)

export const CreateWorkstationInput = z
  .object({
    workstationId: WorkstationId,
    agencyId: AgencyId.optional(),
    displayName: safeText(120).optional(),
    agencyName: safeText(120).optional(),
    externalTenantId: ExternalId('externalTenantId').optional(),
    subscriptionId: ExternalId('subscriptionId').optional(),
    services: Services.optional(),
    metadata: ResourceMetadata.optional(),
  })
  .strict();
export type CreateWorkstationInput = z.infer<typeof CreateWorkstationInput>;

/**
 * PATCH body: only Bizenly-owned fields (D12). Controller-owned fields are refused with 422 field_not_writable by
 * `controllerOwnedFields()` before this schema runs, so a client learns which field it may not write.
 */
export const UpdateWorkstationInput = z
  .object({
    expectedVersion,
    displayName: safeText(120).nullable().optional(),
    agencyName: safeText(120).nullable().optional(),
    externalTenantId: ExternalId('externalTenantId').nullable().optional(),
    subscriptionId: ExternalId('subscriptionId').nullable().optional(),
    services: Services.optional(),
    metadata: ResourceMetadata.optional(),
    defaultIncomingDidId: uuid.nullable().optional(),
    defaultOutgoingDidId: uuid.nullable().optional(),
    voiceAccountId: uuid.nullable().optional(),
  })
  .strict();
export type UpdateWorkstationInput = z.infer<typeof UpdateWorkstationInput>;

/** Fields of the workstation view that only the controller writes (D12). */
export const WORKSTATION_CONTROLLER_FIELDS = [
  'id',
  'status',
  'tenantId',
  'agencyId',
  'workstationId',
  'source',
  'version',
  'createdAt',
  'updatedAt',
  'suspendedAt',
  'archivedAt',
  'decommissionedAt',
  'statusReason',
  'channels',
  'dids',
  'resources',
] as const;

/** The controller-owned keys present in a PATCH body (-> 422 field_not_writable). */
export function controllerOwnedFields(raw: unknown, fields: readonly string[] = WORKSTATION_CONTROLLER_FIELDS): string[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  return Object.keys(raw as Record<string, unknown>).filter((k) => fields.includes(k));
}

export const SuspendWorkstationInput = z.object({ endActiveCalls: z.boolean().optional(), reason: safeText(200).optional() }).strict();
export type SuspendWorkstationInput = z.infer<typeof SuspendWorkstationInput>;
export const ReactivateWorkstationInput = z.object({ reason: safeText(200).optional() }).strict();
export type ReactivateWorkstationInput = z.infer<typeof ReactivateWorkstationInput>;
export const ArchiveWorkstationInput = z.object({ endActiveCalls: z.boolean().optional(), reason: safeText(200).optional() }).strict();
export type ArchiveWorkstationInput = z.infer<typeof ArchiveWorkstationInput>;
export const DecommissionWorkstationInput = z.object({ activeCalls: z.enum(RELEASE_ACTIVE_CALLS).optional(), reason: safeText(200).optional() }).strict();
export type DecommissionWorkstationInput = z.infer<typeof DecommissionWorkstationInput>;

const limit = z.coerce.number().int().min(1).max(200).default(50);
const cursor = z.string().max(400).optional();
export const ListWorkstationsQuery = z.object({
  cursor,
  limit,
  status: z.enum(WORKSTATION_STATUSES).optional(),
  agencyId: AgencyId.optional(),
  /** Case-insensitive substring of workstationId, displayName or externalTenantId (workstations package, additive). */
  search: z.string().trim().min(1).max(100).optional(),
});
export type ListWorkstationsQuery = z.infer<typeof ListWorkstationsQuery>;
export const ListAgenciesQuery = z.object({ cursor, limit });
export type ListAgenciesQuery = z.infer<typeof ListAgenciesQuery>;

// ---------------------------------------------------------------------------- DID inputs (D4/D5/D8/D10)

export const DidFiltersQuery = z.object({
  cursor,
  limit,
  operator: z.string().regex(/^[a-z]{2,20}$/).optional(),
  region: z.string().trim().min(1).max(60).optional(),
  country: z.string().regex(/^[A-Z]{2}$/).optional(),
  numberType: z.enum(NUMBER_TYPES).optional(),
  allocationStatus: z.enum(ALLOCATION_STATUSES).optional(),
  providerStatus: z.enum(PROVIDER_STATUSES).optional(),
  operationalStatus: z.enum(OPERATIONAL_STATUSES).optional(),
  health: z.enum(HEALTH_STATES).optional(),
  workstationId: WorkstationId.optional(),
  /** Digits to search for anywhere in the number. */
  search: z.string().regex(/^\+?[0-9]{2,15}$/, 'digits, optionally with a leading +').optional(),
  sort: z.enum(['number', '-number', 'updated', '-updated']).default('number'),
});
export type DidFiltersQuery = z.infer<typeof DidFiltersQuery>;

/** A DID named by its internal id or by its number (exactly one). */
const didRef = { didId: uuid.optional(), number: E164.optional() };
const oneDid = (v: { didId?: string; number?: string }) => (v.didId === undefined) !== (v.number === undefined);
const ONE_DID = { message: 'give exactly one of didId and number', path: ['didId'] };

export const ReserveDidInput = z
  .object({ ...didRef, workstationId: WorkstationId.optional(), ttlSeconds: z.number().int().min(RESERVATION_TTL_MIN).max(RESERVATION_TTL_MAX).optional() })
  .strict()
  .refine(oneDid, ONE_DID);
export type ReserveDidInput = z.infer<typeof ReserveDidInput>;

export const AssignDidInput = z
  .object({
    ...didRef,
    reservationId: uuid.optional(),
    workstationId: WorkstationId,
    setDefaultIncoming: z.boolean().optional(),
    setDefaultOutgoing: z.boolean().optional(),
    note: safeText(200).optional(),
  })
  .strict()
  .refine(oneDid, ONE_DID);
export type AssignDidInput = z.infer<typeof AssignDidInput>;

export const BulkAssignItem = z
  .object({ ...didRef, reservationId: uuid.optional() })
  .strict()
  .refine(oneDid, ONE_DID);
export const BulkAssignDidsInput = z
  .object({ workstationId: WorkstationId, items: z.array(BulkAssignItem).min(1).max(BULK_ASSIGN_MAX), note: safeText(200).optional() })
  .strict();
export type BulkAssignDidsInput = z.infer<typeof BulkAssignDidsInput>;

export const TransferDidInput = z
  .object({ toWorkstationId: WorkstationId, activeCalls: z.enum(['refuse', 'terminate']).default('refuse'), expectedVersion })
  .strict();
export type TransferDidInput = z.infer<typeof TransferDidInput>;

export const ReleaseDidInput = z.object({ activeCalls: z.enum(RELEASE_ACTIVE_CALLS).optional(), reason: safeText(200).optional(), expectedVersion }).strict();
export type ReleaseDidInput = z.infer<typeof ReleaseDidInput>;

export const ReplaceDidInput = z.object({ replacementDidId: uuid.optional(), activeCalls: z.enum(RELEASE_ACTIVE_CALLS).optional(), reason: safeText(200).optional() }).strict();
export type ReplaceDidInput = z.infer<typeof ReplaceDidInput>;

export const VerifyDidInput = z.object({}).strict();
export type VerifyDidInput = z.infer<typeof VerifyDidInput>;

/** Owner-only DID edits (admin API): provider status, sharing, offer list, catalog fields (D4, D10). */
export const OwnerDidUpdateInput = z
  .object({
    providerStatus: z.enum(PROVIDER_STATUSES).optional(),
    country: z.string().regex(/^[A-Z]{2}$/).nullable().optional(),
    region: z.string().trim().min(1).max(60).nullable().optional(),
    numberType: z.enum(NUMBER_TYPES).optional(),
    capabilities: z.object({ inbound: z.boolean(), outbound: z.boolean(), callerId: z.boolean() }).strict().optional(),
    sharing: z.enum(DID_SHARING).optional(),
    maxConcurrent: z.number().int().min(1).max(1000).nullable().optional(),
    monthlyCost: z.object({ amountMinor: z.number().int().min(0).max(1e12), currency: z.string().regex(/^[A-Z]{3}$/) }).strict().nullable().optional(),
    offeredAppIds: z.array(uuid).max(100).optional(),
    meta: ResourceMetadata.optional(),
    expectedVersion,
  })
  .strict();
export type OwnerDidUpdateInput = z.infer<typeof OwnerDidUpdateInput>;

// ---------------------------------------------------------------------------- channel inputs (D7)

const nonNegInt = (max: number) => z.number().int().min(0).max(max);
export const ChannelAllocationFields = z
  .object({
    mode: z.enum(CHANNEL_MODES).default('dedicated'),
    channels: nonNegInt(10_000),
    burst: nonNegInt(10_000).default(0),
    inboundMax: nonNegInt(10_000).nullable().optional(),
    outboundMax: nonNegInt(10_000).nullable().optional(),
    cps: z.number().int().min(1).max(1000).nullable().optional(),
    maxCallDurationSec: z.number().int().min(30).max(86_400).nullable().optional(),
    dailyMinutes: nonNegInt(1_000_000).nullable().optional(),
    monthlyMinutes: nonNegInt(10_000_000).nullable().optional(),
    // Omitted = keep the workstation's current value (a new allocation starts with null). null = the workstation sets no limit of its
    // own, exactly as when it has no allocation. An explicit 0 means 'none allowed'. Allocating channels never changes them silently.
    aiSessions: nonNegInt(1000).nullable().optional(),
    translationSessions: nonNegInt(1000).nullable().optional(),
    conferenceLegs: nonNegInt(1000).nullable().optional(),
    aiBudgetMinor: z.number().int().min(0).max(1e12).nullable().optional(),
    expectedVersion,
  })
  .strict();
export type ChannelAllocationFields = z.infer<typeof ChannelAllocationFields>;
/** PATCH workstations/:id/channels sets the whole allocation of one workstation. */
export const SetChannelAllocationInput = ChannelAllocationFields;
export type SetChannelAllocationInput = ChannelAllocationFields;
/** POST channels/allocate: the same fields plus the workstation. */
export const AllocateChannelsInput = ChannelAllocationFields.extend({ workstationId: WorkstationId }).strict();
export type AllocateChannelsInput = z.infer<typeof AllocateChannelsInput>;
export const ReleaseChannelsInput = z.object({ workstationId: WorkstationId, expectedVersion }).strict();
export type ReleaseChannelsInput = z.infer<typeof ReleaseChannelsInput>;

// ---------------------------------------------------------------------------- entitlements input (D6, owner)

const hostLower = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'a fully qualified host name');
export const EntitlementsInput = z
  .object({
    workstationManagement: z.enum(WORKSTATION_MANAGEMENT),
    maxWorkstations: nonNegInt(5000),
    maxAgencies: nonNegInt(1000),
    didSelfService: z.boolean(),
    didPool: z.enum(DID_POOLS),
    maxDids: nonNegInt(100_000),
    allowedOperators: z.array(z.string().regex(/^[a-z]{2,20}$/)).max(20),
    allowedRegions: z.array(z.string().trim().min(1).max(60)).max(100),
    channelSelfService: z.boolean(),
    channelsTotal: nonNegInt(100_000),
    aiSessionsTotal: nonNegInt(10_000),
    translationSessionsTotal: nonNegInt(10_000),
    conferenceLegsTotal: nonNegInt(10_000),
    reservationTtlSeconds: z.number().int().min(RESERVATION_TTL_MIN).max(RESERVATION_TTL_MAX),
    quarantineDays: z.number().int().min(0).max(365),
    releaseActiveCalls: z.enum(RELEASE_ACTIVE_CALLS),
    allowCrossWorkstationInternalCalls: z.boolean(),
    webhookAllowedHosts: z.array(hostLower).max(20),
    webhookSelfService: z.boolean(),
    docsAccess: z.enum(DOCS_ACCESS),
    /** 0 = the defaults (no row yet). */
    expectedVersion: z.number().int().min(0).optional(),
  })
  .partial()
  .strict();
export type EntitlementsInput = z.infer<typeof EntitlementsInput>;

// ---------------------------------------------------------------------------- operations / sync queries

export const ListOperationsQuery = z.object({
  cursor,
  limit,
  kind: z.enum(OPERATION_KINDS).optional(),
  state: z.enum(OPERATION_STATES).optional(),
  workstationId: WorkstationId.optional(),
});
export type ListOperationsQuery = z.infer<typeof ListOperationsQuery>;

export const SNAPSHOT_RESOURCES = ['workstations', 'agencies', 'dids', 'channel_allocations', 'sip_endpoints', 'whatsapp_accounts', 'entitlements'] as const;
export type SnapshotResource = (typeof SNAPSHOT_RESOURCES)[number];
export const SyncSnapshotQuery = z.object({ resource: z.enum(SNAPSHOT_RESOURCES), cursor, limit });
export type SyncSnapshotQuery = z.infer<typeof SyncSnapshotQuery>;
export const SyncChangesQuery = z.object({
  cursor: z
    .string()
    .regex(/^\d{1,15}$/, 'the seq of the last change you processed (0 = from the start)')
    .default('0'),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type SyncChangesQuery = z.infer<typeof SyncChangesQuery>;
export const ResyncInput = z.object({ resources: z.array(z.enum(SNAPSHOT_RESOURCES)).max(SNAPSHOT_RESOURCES.length).optional(), reason: safeText(200).optional() }).strict();
export type ResyncInput = z.infer<typeof ResyncInput>;

// ---------------------------------------------------------------------------- SIP endpoints, WhatsApp SIP, webhooks, usage

/** POST sip/endpoints: a voice account of the workstation's tenant (facade over TenancyService.createVoiceAccount). */
export const CreateSipEndpointInput = z
  .object({
    workstationId: WorkstationId,
    displayName: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9 _.,()@&'+-]{1,40}$/, 'letters, digits, spaces and . , ( ) @ & \' + - only (max 40)'),
    externalRef: ExternalId('externalRef').optional(),
    /** Caller ID: a DID assigned to this workstation with caller-ID capability. */
    outboundDidId: uuid.optional(),
    allowedPrefixes: z.array(z.string().regex(/^\+[1-9][0-9]{0,5}$/)).max(20).optional(),
    codecs: z.array(z.enum(['alaw', 'ulaw', 'g722', 'opus'])).min(1).max(4).optional(),
    maxContacts: z.number().int().min(1).max(3).optional(),
    webrtc: z.boolean().optional(),
    /** DTMF transport; absent = rfc4733. A WebRTC endpoint only accepts rfc4733. */
    dtmfMode: z.enum(['rfc4733', 'inband', 'info', 'auto']).optional(),
    incomingMode: z.enum(['sip', 'claim']).optional(),
  })
  .strict();
export type CreateSipEndpointInput = z.infer<typeof CreateSipEndpointInput>;
export const ListSipEndpointsQuery = z.object({ cursor, limit, workstationId: WorkstationId.optional(), state: z.enum(['pending_apply', 'active', 'disabled']).optional() });
export type ListSipEndpointsQuery = z.infer<typeof ListSipEndpointsQuery>;
export const RevokeSipEndpointInput = z.object({ reason: safeText(200).optional() }).strict();
export type RevokeSipEndpointInput = z.infer<typeof RevokeSipEndpointInput>;

/** POST whatsapp-sip/provision: facade over the Meta connection provisioning, for one workstation. */
export const ProvisionWhatsappSipInput = z
  .object({
    workstationId: WorkstationId,
    phoneNumberId: z.string().trim().regex(/^\d{5,32}$/, 'the numeric ID from Meta'),
    wabaId: z.string().trim().regex(/^\d{5,32}$/, 'the numeric ID from Meta'),
    businessNumber: E164,
  })
  .strict();
export type ProvisionWhatsappSipInput = z.infer<typeof ProvisionWhatsappSipInput>;
export const ListWhatsappSipQuery = z.object({ cursor, limit, workstationId: WorkstationId.optional() });
export type ListWhatsappSipQuery = z.infer<typeof ListWhatsappSipQuery>;

/** POST webhooks (D13 webhook_self_service): the host must be in entitlements.webhook_allowed_hosts. */
export const CreateWebhookInput = z
  .object({
    url: z.string().trim().max(2048).url(),
    events: z.array(z.string().regex(/^[a-z][a-z0-9_.]{2,63}$/)).min(1).max(200),
    description: safeText(200).optional(),
  })
  .strict();
export type CreateWebhookInput = z.infer<typeof CreateWebhookInput>;
export const ListDeliveriesQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) });
export type ListDeliveriesQuery = z.infer<typeof ListDeliveriesQuery>;
/** Redeliver one event to this endpoint, or every dead delivery since a time (exactly one). */
export const RedeliverWebhookInput = z
  .object({ eventId: z.string().regex(/^evt_[0-9a-f-]{36}$/).optional(), deadSince: z.string().datetime({ offset: true }).optional() })
  .strict()
  .refine((v) => (v.eventId === undefined) !== (v.deadSince === undefined), { message: 'give exactly one of eventId and deadSince', path: ['eventId'] });
export type RedeliverWebhookInput = z.infer<typeof RedeliverWebhookInput>;

/** GET workstations/:id/usage. */
export const UsageRangeQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type UsageRangeQuery = z.infer<typeof UsageRangeQuery>;
/** GET resources: application-wide or one agency. */
export const ResourcesQuery = z.object({ agencyId: AgencyId.optional() });
export type ResourcesQuery = z.infer<typeof ResourcesQuery>;

// ---------------------------------------------------------------------------- pure helpers

/** D4: the app-facing trunk reference. Never the trunk id, name or host. */
export function trunkRef(trunkId: string): string {
  return createHash('sha256').update(`trunk:${trunkId}`, 'utf8').digest('hex').slice(0, 16);
}

/** Lower-level entitlement slice needed by the DID checks. */
export type DidEntitlements = Pick<AppEntitlementsDoc, 'did_pool' | 'allowed_operators' | 'allowed_regions'>;

/**
 * D4 visibility for an application actor: pool (all_available or offered to this app) AND operator/region within the
 * entitlement lists (empty list = no restriction). `operator` is the trunk's operator (sip_trunks.operator).
 */
export function didVisible(doc: BzDidDoc, appId: string, ent: DidEntitlements, operator: string | null): boolean {
  const pooled = ent.did_pool === 'all_available' || (doc.offered_app_ids ?? []).includes(appId);
  if (!pooled) return false;
  if (ent.allowed_operators.length > 0 && (!operator || !ent.allowed_operators.includes(operator))) return false;
  if (ent.allowed_regions.length > 0 && (!doc.region || !ent.allowed_regions.includes(doc.region))) return false;
  return true;
}

export type DidAssignability = { ok: true } | { ok: false; code: 'did_not_available' | 'did_not_eligible' | 'reservation_expired'; reason: string };

/**
 * D4 assignability. A DID is ASSIGNABLE iff `enabled && provider_status === 'active' && allocation_status === 'available'`
 * (or `reserved` by an active, unexpired reservation of the same application) and, for an application actor, VISIBLE.
 * `reservation` is the did_reservations row named by `doc.reservation_id` (null when there is none or not loaded).
 */
export function didAssignable(
  doc: BzDidDoc,
  o: {
    actor: 'application' | 'owner' | 'system';
    appId: string;
    entitlements: DidEntitlements | null;
    operator: string | null;
    reservation: Pick<DidReservationDoc, '_id' | 'app_id' | 'state' | 'expires_at'> | null;
    now: Date;
  },
): DidAssignability {
  if (!doc.enabled) return { ok: false, code: 'did_not_eligible', reason: 'the number is disabled by the owner' };
  if ((doc.provider_status ?? 'unknown') !== 'active') return { ok: false, code: 'did_not_eligible', reason: `the operator status of the number is ${doc.provider_status ?? 'unknown'}` };
  if (doc.sharing === 'shared' && o.actor === 'application') return { ok: false, code: 'did_not_eligible', reason: 'shared numbers are assigned by the owner only' };
  const status = doc.allocation_status ?? 'available';
  if (status === 'reserved') {
    const r = o.reservation;
    if (!r || r._id !== doc.reservation_id || r.app_id !== o.appId) return { ok: false, code: 'did_not_available', reason: 'the number is reserved' };
    if (r.state !== 'active') return { ok: false, code: r.state === 'expired' ? 'reservation_expired' : 'did_not_available', reason: `the reservation is ${r.state}` };
    if (r.expires_at.getTime() <= o.now.getTime()) return { ok: false, code: 'reservation_expired', reason: 'the reservation has expired' };
  } else if (status !== 'available') {
    return { ok: false, code: 'did_not_available', reason: `the number is ${status.replace('_', ' ')}` };
  }
  if (o.actor === 'application') {
    if (!o.entitlements || !didVisible(doc, o.appId, o.entitlements, o.operator)) return { ok: false, code: 'did_not_eligible', reason: 'the number is not offered to this application' };
  }
  return { ok: true };
}

/** D9: the Mongo filter fragment that excludes DIDs which take no new calls (matches rows without the field). */
export function didTakesCallsFilter(): Record<string, unknown> {
  return { allocation_status: { $nin: [...DID_BLOCKED_ALLOCATION] } };
}

/** Workstation status -> tenant status (D3). */
export function tenantStatusOf(status: WorkstationStatus): 'active' | 'disabled' {
  return status === 'active' ? 'active' : 'disabled';
}

/** The integer version that follows `v` (documents written before 0018 count as version 0). */
export function nextVersion(v: number | null | undefined): number {
  return (typeof v === 'number' && Number.isFinite(v) ? v : 0) + 1;
}

/** The `_id` of a change-feed row. */
export function changeId(appId: string, seq: number): string {
  return `${appId}:${seq}`;
}

/** Days -> the quarantine end of a release that completes at `at`. */
export function quarantineUntil(at: Date, days: number): Date {
  return new Date(at.getTime() + Math.max(0, days) * 86_400_000);
}

/** Entitlements document -> camelCase view fields (the view type itself is in bizenly-int-contract.ts). */
export function entitlementsFromDoc(appId: string, doc: AppEntitlementsDoc | null) {
  const d = doc ?? { _id: appId, ...DEFAULT_ENTITLEMENTS, updated_at: null as Date | null, updated_by: null as string | null };
  return {
    applicationId: appId,
    workstationManagement: d.workstation_management,
    maxWorkstations: d.max_workstations,
    maxAgencies: d.max_agencies,
    didSelfService: d.did_self_service,
    didPool: d.did_pool,
    maxDids: d.max_dids,
    allowedOperators: [...d.allowed_operators],
    allowedRegions: [...d.allowed_regions],
    channelSelfService: d.channel_self_service,
    channelsTotal: d.channels_total,
    channelsCommitted: d.channels_committed,
    aiSessionsTotal: d.ai_sessions_total,
    translationSessionsTotal: d.translation_sessions_total,
    conferenceLegsTotal: d.conference_legs_total,
    reservationTtlSeconds: d.reservation_ttl_seconds,
    quarantineDays: d.quarantine_days,
    releaseActiveCalls: d.release_active_calls,
    allowCrossWorkstationInternalCalls: d.allow_cross_workstation_internal_calls,
    webhookAllowedHosts: [...d.webhook_allowed_hosts],
    webhookSelfService: d.webhook_self_service,
    docsAccess: d.docs_access,
    version: d.version,
    updatedAt: d.updated_at ? d.updated_at.toISOString() : null,
  };
}
