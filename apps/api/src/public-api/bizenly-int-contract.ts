import { z } from 'zod';
import type { ErrorCode, RouteSpec } from './contract';
import { UsageReportQuery } from '../bizenly/resources-usage';
import {
  ALLOCATION_STATUSES,
  AllocateChannelsInput,
  ArchiveWorkstationInput,
  AssignDidInput,
  BulkAssignDidsInput,
  CHANGE_OPS,
  CHANGE_RESOURCE_TYPES,
  CHANNEL_MODES,
  CreateSipEndpointInput,
  CreateWebhookInput,
  CreateWorkstationInput,
  DecommissionWorkstationInput,
  DID_POOLS,
  DID_SHARING,
  DOCS_ACCESS,
  DidFiltersQuery,
  FAILURE_CLASSES,
  HEALTH_STATES,
  ListAgenciesQuery,
  ListDeliveriesQuery,
  ListOperationsQuery,
  ListSipEndpointsQuery,
  ListWhatsappSipQuery,
  ListWorkstationsQuery,
  NUMBER_TYPES,
  OPERATIONAL_STATUSES,
  OPERATION_KINDS,
  OPERATION_STATES,
  OPERATION_STEP_STATES,
  PROVIDER_STATUSES,
  ProvisionWhatsappSipInput,
  ReactivateWorkstationInput,
  RELEASE_ACTIVE_CALLS,
  RELEASE_REASONS,
  RedeliverWebhookInput,
  ReleaseChannelsInput,
  ReleaseDidInput,
  ReplaceDidInput,
  ReserveDidInput,
  ResourcesQuery,
  ResyncInput,
  RESERVATION_STATES,
  RevokeSipEndpointInput,
  SNAPSHOT_RESOURCES,
  SetChannelAllocationInput,
  SuspendWorkstationInput,
  SyncChangesQuery,
  SyncSnapshotQuery,
  TransferDidInput,
  UpdateWorkstationInput,
  UsageRangeQuery,
  VerifyDidInput,
  WORKSTATION_MANAGEMENT,
  WORKSTATION_SOURCES,
  WORKSTATION_STATUSES,
  WorkstationId,
} from '../bizenly/model';

/**
 * 0.9.0 (design.md D1, spec §23): the `/v1/integrations/bizenly/*` namespace, resource management only. IVR, AI, translation,
 * call control, recordings, WebRTC and devices stay the common /v1 routes (listed by `capabilities`). `import type` only from
 * contract.ts (no import cycle); contract.ts spreads BIZENLY_INT_ROUTES into ROUTES. The view types the services return are
 * inferred from these models (`Bz*View`), so the contract and the implementation cannot drift.
 */

const P = 'integrations/bizenly';
const TAG = 'Bizenly integration';
const uuid = z.string().uuid();
const stamp = z.string().datetime({ offset: true });
const COMMON: ErrorCode[] = ['invalid_token', 'insufficient_scope', 'rate_limited'];
/** Every route of the namespace: wrong application kind, unknown integration version, refused binding. */
const NS: ErrorCode[] = [...COMMON, 'app_not_eligible', 'integration_version_unsupported', 'binding_required', 'binding_not_allowed'];
const errs = (...extra: ErrorCode[]): ErrorCode[] => [...NS, ...extra];
const IDEM: ErrorCode[] = ['idempotency_key_reused', 'idempotency_in_progress'];
const page = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), nextCursor: z.string().nullable() });

const WorkstationParam = z.object({ id: WorkstationId });
const UuidParam = z.object({ id: uuid });
const EmptyBody = z.object({}).strict();
const PageQuery = ListAgenciesQuery; // cursor + limit

// ---------------------------------------------------------------------------- models

export const BzEntitlementsModel = z
  .object({
    applicationId: z.string(),
    workstationManagement: z.enum(WORKSTATION_MANAGEMENT),
    maxWorkstations: z.number().int(),
    maxAgencies: z.number().int(),
    didSelfService: z.boolean(),
    didPool: z.enum(DID_POOLS),
    maxDids: z.number().int(),
    allowedOperators: z.array(z.string()),
    allowedRegions: z.array(z.string()),
    channelSelfService: z.boolean(),
    channelsTotal: z.number().int(),
    channelsCommitted: z.number().int(),
    aiSessionsTotal: z.number().int(),
    translationSessionsTotal: z.number().int(),
    conferenceLegsTotal: z.number().int(),
    reservationTtlSeconds: z.number().int(),
    quarantineDays: z.number().int(),
    releaseActiveCalls: z.enum(RELEASE_ACTIVE_CALLS),
    allowCrossWorkstationInternalCalls: z.boolean(),
    webhookAllowedHosts: z.array(z.string()),
    webhookSelfService: z.boolean(),
    docsAccess: z.enum(DOCS_ACCESS),
    version: z.number().int(),
    updatedAt: stamp.nullable(),
  })
  .meta({ id: 'BzEntitlements', description: 'What the owner allows this application to manage by itself (all limits are set by the owner).' });
export type BzEntitlementsView = z.infer<typeof BzEntitlementsModel>;

const flag = z.enum(['available', 'not_configured', 'not_granted']);
export const BzCapabilitiesModel = z
  .object({
    applicationId: z.string(),
    apiVersion: z.string(),
    integrationVersion: z.string(),
    supportedIntegrationVersions: z.array(z.string()),
    runtimeMode: z.enum(['controlled', 'direct']),
    features: z.object({
      workstationManagement: z.enum(WORKSTATION_MANAGEMENT),
      didSelfService: z.boolean(),
      channelSelfService: z.boolean(),
      webhookSelfService: z.boolean(),
      capacityEnforcement: z.enum(['enforced', 'controlled_mode_only']),
      whatsappCalling: flag,
      ivr: flag,
      aiCalling: flag,
      translation: flag,
      recordings: flag,
      webrtc: flag,
      mobilePush: flag,
    }),
    scopes: z.array(z.string()).describe('The scopes this token holds.'),
    operations: z.array(z.string()).describe('operationIds of the Bizenly integration namespace.'),
    commonOperations: z
      .array(z.object({ operationId: z.string(), method: z.string(), path: z.string(), scope: z.string().nullable(), available: z.boolean() }))
      .describe('Common /v1 routes Bizenly uses for IVR, AI, translation, call control, recordings, WebRTC and devices; `available` = the token has the scope.'),
  })
  .meta({ id: 'BzCapabilities', description: 'What this server and this application can do right now, computed from real state.' });
export type BzCapabilitiesView = z.infer<typeof BzCapabilitiesModel>;

export const BzHealthModel = z
  .object({
    status: z.enum(['healthy', 'degraded', 'down']),
    checkedAt: stamp,
    application: z.object({ status: z.string(), lastTokenAt: stamp.nullable() }),
    webhooks: z.object({ endpoints: z.number().int(), enabled: z.number().int(), failing: z.number().int(), lastDeliveryAt: stamp.nullable(), deadLast24h: z.number().int() }),
    sync: z.object({ latestSeq: z.number().int(), lastCursor: z.number().int().nullable(), lag: z.number().int().nullable(), lastChangesAt: stamp.nullable(), stale: z.boolean() }),
    runtime: z.object({ reachable: z.boolean(), mode: z.enum(['controlled', 'direct']) }),
    bootstrap: z.object({
      firstTokenAt: stamp.nullable(),
      firstCapabilitiesAt: stamp.nullable(),
      webhookVerifiedAt: stamp.nullable(),
      firstSnapshotAt: stamp.nullable(),
      activatedAt: stamp.nullable(),
    }),
    issues: z.array(z.object({ code: z.string(), message: z.string() })),
  })
  .meta({ id: 'BzHealth', description: 'Integration health as this server sees it: webhook delivery, sync lag, runtime reachability, bootstrap evidence.' });
export type BzHealthView = z.infer<typeof BzHealthModel>;

export const BzResourceCountsModel = z
  .object({
    did: z.object({ assigned: z.number().int(), active: z.number().int(), invalid: z.number().int(), degraded: z.number().int(), releasePending: z.number().int() }),
    channels: z.object({ allocated: z.number().int(), inUse: z.number().int(), available: z.number().int() }),
    sipEndpoints: z.object({ allocated: z.number().int(), online: z.number().int().nullable().describe('Null when registration state is not available (runtime unreachable).') }),
    whatsappCalling: z.object({ accounts: z.number().int(), active: z.number().int() }),
    ai: z.object({ sessionLimit: z.number().int(), activeSessions: z.number().int() }),
    translation: z.object({ sessionLimit: z.number().int(), activeSessions: z.number().int() }),
  })
  .meta({ id: 'BzResourceCounts', description: 'Resource counts of one workstation, one agency or the application (spec §14).' });
export type BzResourceCountsView = z.infer<typeof BzResourceCountsModel>;

export const BzResourcesModel = z
  .object({
    applicationId: z.string(),
    agencyId: z.string().nullable(),
    at: stamp,
    workstations: z.object({ total: z.number().int(), active: z.number().int(), suspended: z.number().int(), archived: z.number().int(), decommissioned: z.number().int() }),
    capacity: z.object({ channelsTotal: z.number().int(), channelsCommitted: z.number().int(), maxDids: z.number().int(), didsAssigned: z.number().int() }),
    resources: BzResourceCountsModel,
  })
  .meta({ id: 'BzResources', description: 'Application-level (or agency-level) resource dashboard.' });
export type BzResourcesView = z.infer<typeof BzResourcesModel>;

export const BzWorkstationModel = z
  .object({
    id: uuid,
    workstationId: z.string(),
    agencyId: z.string().nullable(),
    agencyName: z.string().nullable(),
    tenantId: uuid.nullable().describe('The isolation container of the workstation.'),
    voiceAccountId: uuid.nullable().describe('The primary voice account of the workstation.'),
    status: z.enum(WORKSTATION_STATUSES),
    source: z.enum(WORKSTATION_SOURCES),
    displayName: z.string().nullable(),
    externalTenantId: z.string().nullable(),
    subscriptionId: z.string().nullable(),
    services: z.array(z.string()),
    metadata: z.record(z.string(), z.string()),
    defaultIncomingDidId: uuid.nullable(),
    defaultOutgoingDidId: uuid.nullable(),
    statusReason: z.string().nullable(),
    suspendedAt: stamp.nullable(),
    archivedAt: stamp.nullable(),
    decommissionedAt: stamp.nullable(),
    version: z.number().int(),
    createdAt: stamp,
    updatedAt: stamp,
  })
  .meta({ id: 'BzWorkstation', description: 'A Bizenly workstation and its lifecycle. Fields Bizenly owns change only by PATCH with expectedVersion.' });
export type BzWorkstationView = z.infer<typeof BzWorkstationModel>;

export const BzWorkstationCreatedModel = z.object({ workstation: BzWorkstationModel, created: z.boolean() }).meta({ id: 'BzWorkstationCreated' });
export type BzWorkstationCreatedView = z.infer<typeof BzWorkstationCreatedModel>;

export const BzWorkstationResourcesModel = z
  .object({ workstationId: z.string(), voiceAccountId: uuid.nullable(), tenantId: uuid.nullable(), status: z.enum(WORKSTATION_STATUSES), at: stamp, resources: BzResourceCountsModel })
  .meta({ id: 'BzWorkstationResources', description: 'Consolidated resources of one workstation (spec §14).' });
export type BzWorkstationResourcesView = z.infer<typeof BzWorkstationResourcesModel>;

const UsageCounters = z.object({
  callsInbound: z.number().int(),
  callsOutbound: z.number().int(),
  callsInternal: z.number().int(),
  callsAnswered: z.number().int(),
  callsMissed: z.number().int(),
  callsFailed: z.number().int(),
  talkSeconds: z.number().int(),
});
export const BzWorkstationUsageModel = z
  .object({ workstationId: z.string(), tenantId: uuid.nullable(), from: z.string(), to: z.string(), days: z.array(UsageCounters.extend({ day: z.string() })), totals: UsageCounters })
  .meta({ id: 'BzWorkstationUsage', description: 'Metered call quantities of one workstation per day (no prices; Bizenly applies its own pricing).' });
export type BzWorkstationUsageView = z.infer<typeof BzWorkstationUsageModel>;

export const BzDidUsageModel = z
  .object({
    didId: uuid,
    number: z.string(),
    from: z.string(),
    to: z.string(),
    activeCalls: z.number().int(),
    calls: z.object({ inbound: z.number().int(), outbound: z.number().int(), answered: z.number().int(), talkSeconds: z.number().int() }),
    rentalDays: z.number().int(),
    monthlyCost: z.object({ amountMinor: z.number().int(), currency: z.string() }).nullable(),
    accruedRental: z.object({ amountMinor: z.number().int(), currency: z.string() }).nullable(),
  })
  .meta({ id: 'BzDidUsage', description: 'Call counts, talk time and accrued rental of one DID in a day range (calls are limited to this application and, for a workstation-bound token, to its workstations).' });
export type BzDidUsageView = z.infer<typeof BzDidUsageModel>;

const UsageDirection = z.object({ calls: z.number().int(), answered: z.number().int(), talkSeconds: z.number().int(), billableSeconds: z.number().int(), billableMinutes: z.number() });
const UsageBlockModel = z.object({
  did: z.object({ rentalDays: z.number(), distinctDids: z.number().int() }),
  channels: z.object({ allocated: z.number().int(), channelDays: z.number(), basis: z.literal('allocation_history') }),
  calls: z.object({ inbound: UsageDirection, outbound: UsageDirection, internal: UsageDirection }),
  operators: z.array(z.object({ operator: z.string(), inboundBillableSeconds: z.number().int(), outboundBillableSeconds: z.number().int(), legs: z.number().int() })),
  whatsappCalling: z.object({ calls: z.number().int(), talkSeconds: z.number().int() }),
  ai: z.object({ sessions: z.number().int(), audioInMs: z.number(), audioOutMs: z.number(), inputTokens: z.number(), outputTokens: z.number(), ttsChars: z.number(), sttMs: z.number() }),
  translation: z.object({ sessions: z.number().int(), audioInMs: z.number(), audioOutMs: z.number(), translateChars: z.number() }),
  recording: z.object({ recordings: z.number().int(), newBytes: z.number(), storedBytes: z.number() }),
  conference: z.object({ calls: z.number().int(), talkSeconds: z.number().int() }),
});
export const BzUsageReportModel = z
  .object({
    applicationId: uuid,
    from: z.string(),
    to: z.string(),
    period: z.string().nullable(),
    groupBy: z.enum(['application', 'agency', 'workstation']),
    bucket: z.enum(['none', 'day', 'month']),
    generatedAt: stamp,
    truncated: z.boolean().describe('true when a source hit its row cap: the totals are a lower bound'),
    rows: z.array(z.object({ workstationId: z.string().nullable(), agencyId: z.string().nullable(), bucket: z.string().nullable(), usage: UsageBlockModel })),
    totals: UsageBlockModel,
  })
  .meta({ id: 'BzUsageReport', description: 'Infrastructure usage of a period per application, agency or workstation (spec §32). Quantities only, no prices: Bizenly applies its own pricing.' });
export type BzUsageReportView = z.infer<typeof BzUsageReportModel>;

export const BzAgencyModel = z
  .object({ agencyId: z.string(), name: z.string().nullable(), status: z.enum(['active', 'archived']), workstations: z.number().int(), version: z.number().int(), createdAt: stamp, updatedAt: stamp })
  .meta({ id: 'BzAgency' });
export type BzAgencyView = z.infer<typeof BzAgencyModel>;

const HealthModel = z.object({ state: z.enum(HEALTH_STATES), failureClass: z.enum(FAILURE_CLASSES).nullable(), failureReason: z.string().nullable(), since: stamp.nullable() });
export const BzDidModel = z
  .object({
    id: uuid.describe('Internal DID id (path parameter).'),
    number: z.string(),
    operator: z.string().nullable().describe('Operator name (jio, airtel, vi, bsnl, generic). Trunk identity is never exposed.'),
    trunkRef: z.string().nullable().describe('Opaque reference that is equal for DIDs on the same trunk.'),
    country: z.string().nullable(),
    region: z.string().nullable(),
    numberType: z.enum(NUMBER_TYPES),
    capabilities: z.object({ inbound: z.boolean(), outbound: z.boolean(), callerId: z.boolean() }),
    providerStatus: z.enum(PROVIDER_STATUSES),
    allocationStatus: z.enum(ALLOCATION_STATUSES),
    operationalStatus: z.enum(OPERATIONAL_STATUSES),
    health: HealthModel,
    sharing: z.enum(DID_SHARING),
    maxConcurrent: z.number().int().nullable(),
    activeCalls: z.number().int(),
    monthlyCost: z.object({ amountMinor: z.number().int(), currency: z.string() }).nullable(),
    assignment: z
      .object({ workstationId: z.string().nullable(), agencyId: z.string().nullable(), tenantId: uuid.nullable(), inboundVoiceAccountId: uuid.nullable(), assignedAt: stamp })
      .nullable()
      .describe('Null unless the DID is assigned to this application.'),
    reservation: z.object({ id: uuid, expiresAt: stamp }).nullable(),
    quarantineUntil: stamp.nullable(),
    lastVerifiedAt: stamp.nullable(),
    lastSuccessAt: stamp.nullable(),
    channelPoolId: z.string().nullable(),
    meta: z.record(z.string(), z.string()),
    version: z.number().int(),
    updatedAt: stamp,
  })
  .meta({ id: 'BzDid', description: 'A DID with its three separate statuses (provider, allocation, operational) and health.' });
export type BzDidView = z.infer<typeof BzDidModel>;

export const BzDidHistoryEntryModel = z
  .object({
    id: uuid,
    number: z.string(),
    workstationId: z.string().nullable(),
    agencyId: z.string().nullable(),
    startedAt: stamp,
    endedAt: stamp.nullable(),
    endReason: z.enum(RELEASE_REASONS).nullable(),
    replaces: z.string().nullable(),
    replacedBy: z.string().nullable(),
  })
  .meta({ id: 'BzDidHistoryEntry', description: 'One assignment period of a DID within this application. Periods of other applications are never shown.' });
export type BzDidHistoryEntryView = z.infer<typeof BzDidHistoryEntryModel>;

export const BzDidReservationModel = z
  .object({ id: uuid, didId: uuid, number: z.string(), workstationId: z.string().nullable(), state: z.enum(RESERVATION_STATES), expiresAt: stamp, createdAt: stamp })
  .meta({ id: 'BzDidReservation' });
export type BzDidReservationView = z.infer<typeof BzDidReservationModel>;

export const BzDidResultModel = z.object({ did: BzDidModel }).meta({ id: 'BzDidResult' });
export type BzDidResultView = z.infer<typeof BzDidResultModel>;

export const BzOperationModel = z
  .object({
    id: uuid,
    kind: z.enum(OPERATION_KINDS),
    state: z.enum(OPERATION_STATES),
    resource: z.object({ type: z.enum(CHANGE_RESOURCE_TYPES), id: z.string() }),
    workstationId: z.string().nullable(),
    steps: z.array(z.object({ name: z.string(), state: z.enum(OPERATION_STEP_STATES), at: stamp, detail: z.string().nullable() })),
    result: z.record(z.string(), z.unknown()).nullable(),
    error: z.object({ code: z.string(), message: z.string() }).nullable(),
    createdAt: stamp,
    updatedAt: stamp,
  })
  .meta({ id: 'BzOperation', description: 'An asynchronous operation. `succeeded` only when the work is really done.' });
export type BzOperationView = z.infer<typeof BzOperationModel>;

export const BzOperationAcceptedModel = z.object({ operation: BzOperationModel }).meta({ id: 'BzOperationAccepted' });
export type BzOperationAcceptedView = z.infer<typeof BzOperationAcceptedModel>;

export const BzBulkAssignResultModel = z
  .object({
    operationId: uuid,
    succeeded: z.number().int(),
    failed: z.number().int(),
    results: z.array(
      z.object({
        index: z.number().int(),
        didId: uuid.nullable(),
        number: z.string().nullable(),
        ok: z.boolean(),
        did: BzDidModel.nullable(),
        error: z.object({ code: z.string(), message: z.string() }).nullable(),
      }),
    ),
  })
  .meta({ id: 'BzBulkAssignResult', description: 'Each item succeeds or fails on its own.' });
export type BzBulkAssignResultView = z.infer<typeof BzBulkAssignResultModel>;

export const BzHealthCheckModel = z
  .object({
    didId: uuid,
    number: z.string(),
    at: stamp,
    result: HealthModel,
    operationalStatus: z.enum(OPERATIONAL_STATUSES),
    checks: z.array(z.object({ name: z.string(), ok: z.boolean(), detail: z.string() })),
  })
  .meta({ id: 'BzDidHealthCheck', description: 'Result of a DID verification. It does not place a call.' });
export type BzHealthCheckView = z.infer<typeof BzHealthCheckModel>;

export const BzChannelAllocationModel = z
  .object({
    workstationId: z.string().nullable(),
    tenantId: uuid,
    agencyId: z.string().nullable(),
    mode: z.enum(CHANNEL_MODES),
    channels: z.number().int(),
    burst: z.number().int(),
    inboundMax: z.number().int().nullable(),
    outboundMax: z.number().int().nullable(),
    cps: z.number().int().nullable(),
    maxCallDurationSec: z.number().int().nullable(),
    dailyMinutes: z.number().int().nullable(),
    monthlyMinutes: z.number().int().nullable(),
    aiSessions: z.number().int().nullable().describe('null: the workstation sets no limit of its own. 0: none allowed.'),
    translationSessions: z.number().int().nullable().describe('null: the workstation sets no limit of its own. 0: none allowed.'),
    conferenceLegs: z.number().int().nullable().describe('null: the workstation sets no limit of its own. 0: none allowed.'),
    aiBudgetMinor: z.number().int().nullable(),
    inUse: z.number().int(),
    inUseInbound: z.number().int(),
    inUseOutbound: z.number().int(),
    aiInUse: z.number().int(),
    translationInUse: z.number().int(),
    version: z.number().int(),
    updatedAt: stamp,
  })
  .meta({ id: 'BzChannelAllocation', description: 'Channel and session limits of one workstation and what is in use.' });
export type BzChannelAllocationView = z.infer<typeof BzChannelAllocationModel>;

export const BzWorkstationChannelsModel = z
  .object({
    workstationId: z.string(),
    allocation: BzChannelAllocationModel.nullable().describe('Null = no workstation limit (application, trunk and global limits still apply).'),
    enforcement: z.enum(['enforced', 'controlled_mode_only']),
  })
  .meta({ id: 'BzWorkstationChannels' });
export type BzWorkstationChannelsView = z.infer<typeof BzWorkstationChannelsModel>;

export const BzChannelsUsageModel = z
  .object({
    applicationId: z.string(),
    at: stamp,
    channelsTotal: z.number().int(),
    channelsCommitted: z.number().int(),
    inUse: z.number().int(),
    workstations: z.array(
      z.object({ workstationId: z.string().nullable(), tenantId: uuid, mode: z.enum(CHANNEL_MODES), channels: z.number().int(), burst: z.number().int(), inUse: z.number().int(), inUseInbound: z.number().int(), inUseOutbound: z.number().int() }),
    ),
  })
  .meta({ id: 'BzChannelsUsage' });
export type BzChannelsUsageView = z.infer<typeof BzChannelsUsageModel>;

export const BzSipEndpointModel = z
  .object({
    id: uuid.describe('The voice account id.'),
    workstationId: z.string().nullable(),
    tenantId: uuid,
    displayName: z.string(),
    externalRef: z.string().nullable(),
    state: z.enum(['pending_apply', 'active', 'disabled']),
    enabled: z.boolean(),
    credentialsPending: z.boolean(),
    registered: z.boolean().nullable().describe('Null when the registration state cannot be read right now.'),
    sip: z.object({ username: z.string(), extension: z.string() }),
    webrtc: z.boolean(),
    dtmfMode: z.enum(['rfc4733', 'inband', 'info', 'auto']).describe('DTMF transport of the endpoint. WebRTC endpoints are always rfc4733.'),
    incomingMode: z.enum(['sip', 'claim']),
    outbound: z.object({ callerIdDidId: uuid.nullable(), callerId: z.string().nullable(), allowedPrefixes: z.array(z.string()) }).nullable(),
    createdAt: stamp,
    updatedAt: stamp,
  })
  .meta({ id: 'BzSipEndpoint', description: 'A SIP/WebRTC endpoint of a workstation (a voice account).' });
export type BzSipEndpointView = z.infer<typeof BzSipEndpointModel>;

/** `sip.password` is the key IdempotencyInterceptor redacts before storing a response (replays show null). */
export const BzSipEndpointCredentialsModel = z
  .object({
    endpoint: BzSipEndpointModel,
    sip: z.object({ username: z.string(), password: z.string().nullable(), domain: z.string().nullable(), port: z.number().int(), transports: z.array(z.string()), wssUrl: z.string().nullable() }),
    notice: z.string(),
  })
  .meta({ id: 'BzSipEndpointCredentials', description: 'The password is shown once. A replayed idempotent response shows it as null.' });
export type BzSipEndpointCredentialsView = z.infer<typeof BzSipEndpointCredentialsModel>;

export const BzWhatsappSipAccountModel = z
  .object({
    id: uuid.describe('The Meta connection id.'),
    workstationId: z.string().nullable(),
    tenantId: uuid.nullable(),
    phoneNumberId: z.string(),
    wabaId: z.string(),
    businessNumber: z.string(),
    state: z.string(),
    blockers: z.array(z.string()),
    callingDirection: z.enum(['inbound', 'outbound', 'both']),
    routingActive: z.boolean().describe('False while the workstation is suspended or the connection is disconnected from routing.'),
    version: z.number().int(),
    sipHost: z.string().nullable().describe('SIP hostname Meta sends calls to (the controller sip-meta host), null until configured.'),
    transport: z.literal('tls'),
    mediaEncryption: z.object({ protocol: z.literal('srtp'), keyExchange: z.enum(['SDES', 'DTLS']) }),
    callingStatus: z.enum(['ENABLED', 'DISABLED']).nullable().describe('Calling status at Meta as of the last check; null = not checked yet.'),
    callingEligibility: z.enum(['AVAILABLE', 'LIMITED', 'BLOCKED']).nullable().describe('Meta can_receive_call_sip as of the last check.'),
    outboundEnabled: z.boolean().describe('Outgoing WhatsApp calling is enabled for this connection.'),
    route: z
      .object({ kind: z.enum(['none', 'voice_account', 'ivr', 'ai_agent']), voiceAccountId: z.string().nullable(), flowId: z.string().nullable(), agentId: z.string().nullable() })
      .describe('Where incoming WhatsApp calls are routed.'),
    webhookVerifiedAt: stamp.nullable().describe('When a signed Meta webhook was last verified for this connection.'),
    lastCheckedAt: stamp.nullable().describe('When the connection was last checked against Meta.'),
    lastError: z.object({ code: z.string(), message: z.string(), at: stamp }).nullable(),
  })
  .meta({ id: 'BzWhatsappSipAccount', description: 'Official WhatsApp Business Calling (Meta Cloud API) connection of a workstation. QR-linked sessions cannot call.' });
export type BzWhatsappSipAccountView = z.infer<typeof BzWhatsappSipAccountModel>;

export const BzWebhookModel = z
  .object({
    id: uuid,
    url: z.string(),
    events: z.array(z.string()),
    enabled: z.boolean(),
    description: z.string().nullable(),
    createdAt: stamp,
    lastDeliveryAt: stamp.nullable(),
    lastStatus: z.enum(['delivered', 'failed', 'blocked']).nullable(),
    consecutiveFailures: z.number().int(),
  })
  .meta({ id: 'BzWebhook' });
export type BzWebhookView = z.infer<typeof BzWebhookModel>;

export const BzWebhookCreatedModel = z
  .object({ webhook: BzWebhookModel, signingSecret: z.string(), notice: z.string() })
  .meta({ id: 'BzWebhookCreated', description: 'The signing secret is returned once and is never stored in the idempotency cache.' });
export type BzWebhookCreatedView = z.infer<typeof BzWebhookCreatedModel>;

export const BzWebhookDeliveryModel = z
  .object({
    id: uuid,
    eventId: z.string(),
    event: z.string(),
    status: z.enum(['delivered', 'failed', 'blocked']),
    httpStatus: z.number().int().nullable(),
    attempt: z.number().int().nullable(),
    durationMs: z.number().int().nullable(),
    error: z.string().nullable(),
    createdAt: stamp,
  })
  .meta({ id: 'BzWebhookDelivery' });
export type BzWebhookDeliveryView = z.infer<typeof BzWebhookDeliveryModel>;

export const BzWebhookActionModel = z
  .object({
    ok: z.literal(true),
    queued: z.number().int(),
    eventId: z.string().nullable(),
    delivered: z.boolean().optional().describe('webhooks/:id/test only: true when the synchronous test delivery got a 2xx answer. ok:true only means the test was attempted.'),
    httpStatus: z.number().int().nullable().optional().describe('webhooks/:id/test only: HTTP status of the test delivery, null when none was received.'),
  }).meta({ id: 'BzWebhookAction' });
export type BzWebhookActionView = z.infer<typeof BzWebhookActionModel>;

export const BzSnapshotModel = z
  .object({
    resource: z.enum(SNAPSHOT_RESOURCES),
    items: z.array(z.record(z.string(), z.unknown())).describe('Current views of the resource (same shapes as the resource routes).'),
    nextCursor: z.string().nullable(),
    snapshotCursor: z.string().describe('Change-feed seq read before paging; continue with sync/changes from it.'),
  })
  .meta({ id: 'BzSnapshot' });
export type BzSnapshotView = z.infer<typeof BzSnapshotModel>;

export const BzChangeModel = z
  .object({
    seq: z.number().int(),
    resourceType: z.enum(CHANGE_RESOURCE_TYPES),
    resourceId: z.string(),
    version: z.number().int(),
    op: z.enum(CHANGE_OPS),
    workstationId: z.string().nullable(),
    at: stamp,
    data: z.record(z.string(), z.unknown()).nullable(),
  })
  .meta({ id: 'BzChange' });
export type BzChangeView = z.infer<typeof BzChangeModel>;

export const BzChangesModel = z
  .object({ items: z.array(BzChangeModel), nextCursor: z.string(), hasMore: z.boolean(), latestSeq: z.number().int() })
  .meta({ id: 'BzChanges', description: 'Ordered by seq. A cursor older than the 30-day retention answers 410 cursor_expired: take a new snapshot.' });
export type BzChangesView = z.infer<typeof BzChangesModel>;

export const BzSyncStatusModel = z
  .object({
    applicationId: z.string(),
    latestSeq: z.number().int(),
    lastCursor: z.number().int().nullable(),
    lag: z.number().int().nullable(),
    lastChangesAt: stamp.nullable(),
    lastSnapshotAt: stamp.nullable(),
    stale: z.boolean(),
    retentionDays: z.number().int(),
    lastReconcile: z.object({ at: stamp, result: z.enum(['ok', 'drift', 'failed']), detail: z.string().nullable() }).nullable(),
  })
  .meta({ id: 'BzSyncStatus' });
export type BzSyncStatusView = z.infer<typeof BzSyncStatusModel>;

// ---------------------------------------------------------------------------- routes

type R = RouteSpec;
const get = (operationId: string, path: string, scope: RouteSpec['scope'], summary: string, response: z.ZodType, errors: ErrorCode[], extra: Partial<R> = {}): R => ({
  operationId,
  method: 'get',
  path: `${P}/${path}`,
  scope,
  summary,
  tag: TAG,
  response: { status: 200, schema: response },
  errors,
  idempotent: false,
  ...extra,
});
const post = (operationId: string, path: string, scope: RouteSpec['scope'], summary: string, status: number, response: z.ZodType, errors: ErrorCode[], idempotent: boolean, extra: Partial<R> = {}): R => ({
  operationId,
  method: 'post',
  path: `${P}/${path}`,
  scope,
  summary,
  tag: TAG,
  response: { status, schema: response },
  errors: idempotent ? [...errors, ...IDEM] : errors,
  idempotent,
  ...extra,
});
const patch = (operationId: string, path: string, scope: RouteSpec['scope'], summary: string, response: z.ZodType, errors: ErrorCode[], extra: Partial<R> = {}): R => ({
  operationId,
  method: 'patch',
  path: `${P}/${path}`,
  scope,
  summary,
  tag: TAG,
  response: { status: 200, schema: response },
  errors,
  idempotent: false,
  ...extra,
});

const WS_ERR: ErrorCode[] = ['not_found', 'binding_mismatch'];
const DID_ERR: ErrorCode[] = ['not_found', 'binding_mismatch'];

export const BIZENLY_INT_ROUTES: readonly RouteSpec[] = [
  // ------------------------------------------------------------ core: capabilities, health, resources, entitlements, agencies
  get('bzGetCapabilities', 'capabilities', 'integration:read', 'What this server and this application can do now', BzCapabilitiesModel, errs(), {
    description: 'Feature flags are computed from real state (runtime mode, Meta configuration, granted scopes, entitlements). Also lists the common /v1 routes Bizenly uses.',
  }),
  get('bzGetHealth', 'health', 'integration:read', 'Integration health (webhooks, sync lag, runtime, bootstrap)', BzHealthModel, errs()),
  get('bzGetResources', 'resources', 'integration:read', 'Application or agency resource dashboard', BzResourcesModel, errs('not_found', 'validation_failed'), { query: ResourcesQuery }),
  get('bzGetEntitlements', 'entitlements', 'integration:read', 'What the owner allows this application to manage', BzEntitlementsModel, errs()),
  get('bzListAgencies', 'agencies', 'integration:read', 'Agencies of the application', page(BzAgencyModel), errs('validation_failed'), { query: ListAgenciesQuery }),

  // ------------------------------------------------------------ workstations
  post('bzCreateWorkstation', 'workstations', 'workstations:manage', 'Provision a workstation (tenant, lifecycle row, change feed, event)', 201, BzWorkstationCreatedModel, errs('validation_failed', 'workstation_not_mapped', 'workstation_decommissioned', 'entitlement_exceeded', 'self_service_disabled', 'agency_not_mapped', 'conflict'), true, {
    description:
      'With owner-managed workstations (entitlement workstationManagement=owner) the workstation must already be in the application mapping (404 workstation_not_mapped). With application-managed workstations a new one is added within maxWorkstations and maxAgencies. Repeating the request returns the existing workstation with `created: false`.',
    body: CreateWorkstationInput,
  }),
  get('bzListWorkstations', 'workstations', 'integration:read', 'Workstations of the application', page(BzWorkstationModel), errs('validation_failed'), { query: ListWorkstationsQuery }),
  get('bzGetWorkstation', 'workstations/:id', 'integration:read', 'One workstation', BzWorkstationModel, errs(...WS_ERR), { params: WorkstationParam }),
  patch('bzUpdateWorkstation', 'workstations/:id', 'workstations:manage', 'Update the Bizenly-owned fields of a workstation', BzWorkstationModel, errs(...WS_ERR, 'validation_failed', 'version_conflict', 'field_not_writable', 'workstation_decommissioned', 'did_not_assigned', 'did_not_eligible'), {
    description: 'Send expectedVersion; a mismatch answers 409 version_conflict with the current version. Controller-owned fields (status, tenantId, agencyId, ...) answer 422 field_not_writable.',
    params: WorkstationParam,
    body: UpdateWorkstationInput,
  }),
  post('bzSuspendWorkstation', 'workstations/:id/suspend', 'workstations:manage', 'Suspend a workstation (SIP credentials, devices, WhatsApp routing and inbound DIDs stop)', 200, BzWorkstationModel, errs(...WS_ERR, 'validation_failed', 'conflict', 'workstation_decommissioned'), true, {
    params: WorkstationParam,
    body: SuspendWorkstationInput,
  }),
  post('bzReactivateWorkstation', 'workstations/:id/reactivate', 'workstations:manage', 'Reactivate a suspended or archived workstation', 200, BzWorkstationModel, errs(...WS_ERR, 'validation_failed', 'conflict', 'workstation_decommissioned', 'tenant_not_mapped'), true, {
    params: WorkstationParam,
    body: ReactivateWorkstationInput,
  }),
  post('bzArchiveWorkstation', 'workstations/:id/archive', 'workstations:manage', 'Archive a workstation (like suspend; it can be reactivated)', 200, BzWorkstationModel, errs(...WS_ERR, 'validation_failed', 'conflict', 'workstation_decommissioned'), true, {
    params: WorkstationParam,
    body: ArchiveWorkstationInput,
  }),
  post('bzDecommissionWorkstation', 'workstations/:id/decommission', 'workstations:manage', 'Decommission a workstation (asynchronous operation)', 202, BzOperationAcceptedModel, errs(...WS_ERR, 'validation_failed', 'conflict', 'workstation_decommissioned'), true, {
    description: 'Releases every DID, revokes SIP credentials, disconnects WhatsApp calling, releases channels and removes the workstation from the mapping. CDR, recordings and usage are kept. The id cannot be provisioned again.',
    params: WorkstationParam,
    body: DecommissionWorkstationInput,
  }),
  get('bzGetWorkstationResources', 'workstations/:id/resources', 'integration:read', 'Resources of one workstation', BzWorkstationResourcesModel, errs(...WS_ERR), { params: WorkstationParam }),
  get('bzGetWorkstationUsage', 'workstations/:id/usage', 'usage:read', 'Metered usage of one workstation per day', BzWorkstationUsageModel, errs(...WS_ERR, 'validation_failed'), { params: WorkstationParam, query: UsageRangeQuery }),
  get('bzListWorkstationDids', 'workstations/:id/dids', 'numbers:read', 'DIDs assigned to one workstation', page(BzDidModel), errs(...WS_ERR, 'validation_failed'), { params: WorkstationParam, query: DidFiltersQuery }),
  get('bzGetWorkstationChannels', 'workstations/:id/channels', 'usage:read', 'Channel allocation and use of one workstation', BzWorkstationChannelsModel, errs(...WS_ERR), { params: WorkstationParam }),
  patch('bzSetWorkstationChannels', 'workstations/:id/channels', 'channels:manage', 'Set the channel allocation of one workstation', BzWorkstationChannelsModel, errs(...WS_ERR, 'validation_failed', 'version_conflict', 'capacity_exceeded', 'self_service_disabled', 'workstation_not_active', 'workstation_decommissioned'), {
    description: 'Dedicated channels are committed against the application total (entitlements channelsTotal) atomically.',
    params: WorkstationParam,
    body: SetChannelAllocationInput,
  }),

  // ------------------------------------------------------------ DIDs
  get('bzListDids', 'dids', 'numbers:read', 'DIDs assigned to the application', page(BzDidModel), errs('validation_failed', 'binding_mismatch'), { query: DidFiltersQuery }),
  get('bzListAvailableDids', 'dids/available', 'numbers:read', 'Available DIDs this application may reserve or assign', page(BzDidModel), errs('validation_failed', 'self_service_disabled'), { query: DidFiltersQuery }),
  get('bzListInvalidDids', 'dids/invalid', 'numbers:read', 'Assigned DIDs that are invalid or degraded', page(BzDidModel), errs('validation_failed', 'binding_mismatch'), { query: DidFiltersQuery }),
  get('bzGetDid', 'dids/:id', 'numbers:read', 'One DID', BzDidModel, errs(...DID_ERR), { params: UuidParam }),
  get('bzGetDidHistory', 'dids/:id/history', 'numbers:read', 'Assignment history of a DID within this application', page(BzDidHistoryEntryModel), errs(...DID_ERR, 'validation_failed'), { params: UuidParam, query: PageQuery }),
  get('bzGetDidUsage', 'dids/:id/usage', 'usage:read', 'Usage and costs of one DID in a day range', BzDidUsageModel, errs(...DID_ERR, 'validation_failed', 'did_not_assigned'), { params: UuidParam, query: UsageRangeQuery }),
  get('bzGetDidReplacementCandidates', 'dids/:id/replacement-candidates', 'numbers:read', 'Available DIDs recommended to replace this one (same operator first, then region)', z.object({ items: z.array(BzDidModel) }), errs(...DID_ERR, 'self_service_disabled'), { params: UuidParam }),
  post('bzReserveDid', 'dids/reserve', 'numbers:manage', 'Reserve an available DID for a short time', 201, BzDidReservationModel, errs('validation_failed', 'not_found', 'did_not_available', 'did_not_eligible', 'self_service_disabled', 'entitlement_exceeded'), true, {
    body: ReserveDidInput,
  }),
  post('bzCancelDidReservation', 'dids/reservations/:id/cancel', 'numbers:manage', 'Cancel a reservation (the DID becomes available again)', 200, BzDidReservationModel, errs('not_found', 'conflict', 'reservation_expired'), true, {
    params: UuidParam,
    body: EmptyBody,
  }),
  post('bzAssignDid', 'dids/assign', 'numbers:manage', 'Assign a DID to a workstation', 200, BzDidResultModel, errs('validation_failed', 'not_found', 'did_not_available', 'did_not_eligible', 'reservation_expired', 'entitlement_exceeded', 'self_service_disabled', 'workstation_not_active', 'workstation_decommissioned'), true, {
    body: AssignDidInput,
  }),
  post('bzBulkAssignDids', 'dids/bulk-assign', 'numbers:manage', 'Assign up to 100 DIDs to a workstation; each item succeeds or fails on its own', 200, BzBulkAssignResultModel, errs('validation_failed', 'not_found', 'self_service_disabled', 'workstation_not_active', 'workstation_decommissioned', 'payload_too_large'), true, {
    body: BulkAssignDidsInput,
  }),
  post('bzReleaseDid', 'dids/:id/release', 'numbers:manage', 'Release a DID (asynchronous: wait for calls, clean routing, quarantine)', 202, BzOperationAcceptedModel, errs(...DID_ERR, 'validation_failed', 'did_not_assigned', 'version_conflict', 'conflict'), true, {
    params: UuidParam,
    body: ReleaseDidInput,
  }),
  post('bzTransferDid', 'dids/:id/transfer', 'numbers:manage', 'Move a DID to another workstation of this application', 200, BzDidResultModel, errs(...DID_ERR, 'validation_failed', 'did_not_assigned', 'did_busy', 'version_conflict', 'workstation_not_active', 'workstation_decommissioned'), true, {
    params: UuidParam,
    body: TransferDidInput,
  }),
  post('bzReplaceDid', 'dids/:id/replace', 'numbers:manage', 'Replace a DID with another one, moving its routing (asynchronous)', 202, BzOperationAcceptedModel, errs(...DID_ERR, 'validation_failed', 'did_not_assigned', 'did_not_available', 'did_not_eligible', 'entitlement_exceeded', 'conflict'), true, {
    params: UuidParam,
    body: ReplaceDidInput,
  }),
  post('bzVerifyDid', 'dids/:id/verify', 'numbers:manage', 'Run the DID health checks now (no call is placed)', 200, BzHealthCheckModel, errs(...DID_ERR, 'did_not_assigned'), true, {
    params: UuidParam,
    body: VerifyDidInput,
  }),

  // ------------------------------------------------------------ channels
  post('bzAllocateChannels', 'channels/allocate', 'channels:manage', 'Allocate channels to a workstation', 200, BzWorkstationChannelsModel, errs(...WS_ERR, 'validation_failed', 'version_conflict', 'capacity_exceeded', 'self_service_disabled', 'workstation_not_active', 'workstation_decommissioned'), true, {
    body: AllocateChannelsInput,
  }),
  post('bzReleaseChannels', 'channels/release', 'channels:manage', 'Release the channel allocation of a workstation', 200, BzWorkstationChannelsModel, errs(...WS_ERR, 'validation_failed', 'version_conflict', 'self_service_disabled'), true, {
    body: ReleaseChannelsInput,
  }),
  get('bzChannelsUsage', 'channels/usage', 'usage:read', 'Channel allocations and use of the application', BzChannelsUsageModel, errs()),
  get('bzGetUsageReport', 'usage', 'usage:read', 'Usage report per application, agency or workstation', BzUsageReportModel, errs('validation_failed', 'not_found', 'binding_mismatch'), {
    description: 'DID rental days, channel days, inbound/outbound/internal calls and billable seconds, per-operator seconds, WhatsApp calling, AI, translation, recording storage and conference usage. Read from the same append-only usage records the rating uses, so re-reading never double counts. Daily buckets cover at most 92 days, the others 366.',
    query: UsageReportQuery,
  }),

  // ------------------------------------------------------------ SIP endpoints (facade over voice accounts)
  post('bzCreateSipEndpoint', 'sip/endpoints', 'sip:endpoints', 'Create a SIP/WebRTC endpoint for a workstation', 201, BzSipEndpointCredentialsModel, errs(...WS_ERR, 'validation_failed', 'workstation_not_active', 'quota_exceeded', 'extension_range_missing', 'extension_range_exhausted', 'outbound_not_allowed', 'did_not_assigned'), true, {
    body: CreateSipEndpointInput,
  }),
  get('bzListSipEndpoints', 'sip/endpoints', 'sip:endpoints', 'SIP endpoints of the application or one workstation', page(BzSipEndpointModel), errs('validation_failed', 'not_found', 'binding_mismatch'), { query: ListSipEndpointsQuery }),
  post('bzRotateSipEndpoint', 'sip/endpoints/:id/rotate', 'sip:endpoints', 'Rotate the SIP password of an endpoint', 200, BzSipEndpointCredentialsModel, errs('not_found', 'binding_mismatch', 'quota_exceeded', 'workstation_not_active'), true, {
    params: UuidParam,
    body: EmptyBody,
  }),
  post('bzRevokeSipEndpoint', 'sip/endpoints/:id/revoke', 'sip:endpoints', 'Revoke an endpoint (credentials stop working, devices are revoked)', 200, BzSipEndpointModel, errs('not_found', 'binding_mismatch', 'validation_failed'), true, {
    params: UuidParam,
    body: RevokeSipEndpointInput,
  }),

  // ------------------------------------------------------------ WhatsApp SIP (facade over Meta connections)
  post('bzProvisionWhatsappSip', 'whatsapp-sip/provision', 'meta:provision', 'Request official WhatsApp Business Calling for a workstation', 201, BzWhatsappSipAccountModel, errs(...WS_ERR, 'validation_failed', 'workstation_not_active', 'conflict', 'quota_exceeded', 'meta_not_ready'), true, {
    body: ProvisionWhatsappSipInput,
  }),
  get('bzListWhatsappSipAccounts', 'whatsapp-sip/accounts', 'meta:provision', 'WhatsApp calling accounts of the application or one workstation', page(BzWhatsappSipAccountModel), errs('validation_failed', 'not_found', 'binding_mismatch'), { query: ListWhatsappSipQuery }),
  post('bzVerifyWhatsappSip', 'whatsapp-sip/:id/verify', 'meta:provision', 'Re-check a WhatsApp calling account against Meta', 200, BzWhatsappSipAccountModel, errs('not_found', 'binding_mismatch', 'meta_api_error', 'meta_not_ready'), true, {
    params: UuidParam,
    body: EmptyBody,
  }),
  post('bzDisconnectWhatsappSip', 'whatsapp-sip/:id/disconnect', 'meta:provision', 'Disconnect a WhatsApp calling account from routing (the WABA is not touched)', 200, BzWhatsappSipAccountModel, errs('not_found', 'binding_mismatch'), true, {
    params: UuidParam,
    body: EmptyBody,
  }),

  // ------------------------------------------------------------ webhooks
  post('bzCreateWebhook', 'webhooks', 'webhooks:manage', 'Register a webhook endpoint (host must be allowed by the owner)', 201, BzWebhookCreatedModel, errs('validation_failed', 'self_service_disabled', 'webhook_host_not_allowed', 'quota_exceeded'), false, {
    description: 'Not idempotent: the signing secret is returned once and never stored for replay.',
    body: CreateWebhookInput,
  }),
  get('bzListWebhooks', 'webhooks', 'webhooks:manage', 'Webhook endpoints of the application', z.object({ items: z.array(BzWebhookModel) }), errs()),
  post('bzTestWebhook', 'webhooks/:id/test', 'webhooks:manage', 'Send a signed webhook.test event to this endpoint', 202, BzWebhookActionModel, errs('not_found'), true, {
    params: UuidParam,
    body: EmptyBody,
  }),
  get('bzListWebhookDeliveries', 'webhooks/:id/deliveries', 'webhooks:manage', 'Recent delivery attempts of a webhook endpoint', z.object({ items: z.array(BzWebhookDeliveryModel) }), errs('not_found', 'validation_failed'), {
    params: UuidParam,
    query: ListDeliveriesQuery,
  }),
  post('bzRedeliverWebhook', 'webhooks/:id/redeliver', 'webhooks:manage', 'Deliver an event again (same eventId), or every dead delivery since a time', 202, BzWebhookActionModel, errs('not_found', 'validation_failed', 'conflict'), true, {
    params: UuidParam,
    body: RedeliverWebhookInput,
  }),
  post('bzDisableWebhook', 'webhooks/:id/disable', 'webhooks:manage', 'Disable a webhook endpoint', 200, BzWebhookModel, errs('not_found'), true, {
    params: UuidParam,
    body: EmptyBody,
  }),

  // ------------------------------------------------------------ sync and operations
  get('bzSyncSnapshot', 'sync/snapshot', 'integration:read', 'Pages of current resource views plus the change-feed cursor to continue from', BzSnapshotModel, errs('validation_failed'), { query: SyncSnapshotQuery }),
  get('bzSyncChanges', 'sync/changes', 'integration:read', 'Resource changes after a cursor, ordered by seq', BzChangesModel, errs('validation_failed', 'cursor_expired'), { query: SyncChangesQuery }),
  get('bzSyncStatus', 'sync/status', 'integration:read', 'Sync cursor, lag and last reconciliation', BzSyncStatusModel, errs()),
  post('bzSyncResync', 'sync/resync', 'workstations:manage', 'Ask for reconciliation and a resync (asynchronous; emits integration.resync.requested)', 202, BzOperationAcceptedModel, errs('validation_failed', 'conflict'), true, {
    body: ResyncInput,
  }),
  get('bzListOperations', 'operations', 'integration:read', 'Operations of the application', page(BzOperationModel), errs('validation_failed'), { query: ListOperationsQuery }),
  get('bzGetOperation', 'operations/:id', 'integration:read', 'One operation', BzOperationModel, errs('operation_not_found', 'binding_mismatch'), { params: UuidParam }),
];

/** POST routes of this namespace whose body may be omitted (openapi OPTIONAL_BODY). */
export const BIZENLY_INT_OPTIONAL_BODY: readonly string[] = [
  'bzSuspendWorkstation',
  'bzReactivateWorkstation',
  'bzArchiveWorkstation',
  'bzDecommissionWorkstation',
  'bzCancelDidReservation',
  'bzReleaseDid',
  'bzReplaceDid',
  'bzVerifyDid',
  'bzRotateSipEndpoint',
  'bzRevokeSipEndpoint',
  'bzVerifyWhatsappSip',
  'bzDisconnectWhatsappSip',
  'bzTestWebhook',
  'bzDisableWebhook',
  'bzSyncResync',
];
