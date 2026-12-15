/**
 * Client for the Bizenly integration section of the owner panel.
 *
 * Two layers:
 *  - `bizenlyApi`: the owner-session admin API of the integration itself, `/admin/v1/bizenly/:appId/...`
 *    (added by the backend package of the Bizenly upgrade). Sections that need it add typed functions below.
 *  - `appsApi`: typed wrappers of the pre-existing owner endpoints under `/applications/:id/...`, used by the
 *    sections that need no new backend endpoint.
 *
 * Conventions (same as api.ts): cookie session + CSRF are handled by `api()`; a sensitive write is wrapped by the
 * caller as `await withStepUp(() => bizenlyApi.xxx(...))`; one-time secrets are shown with `SecretOnce`.
 * Never call a step-up route without `useStepUp()`.
 */
import { api, type AppCatalog, type Application, type ApplicationDetail, type Delivery, type WebhookEndpoint } from './api';

export const enc = encodeURIComponent;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Opts = { background?: boolean };

/** Typed fetch against `/admin/v1/bizenly/:appId<path>`; `path` starts with `/` (e.g. `/overview`, `/dids?limit=50`). */
export function bizenlyFetch<T>(method: Method, appId: string, path: string, body?: unknown, opts?: Opts): Promise<T> {
  return api<T>(method, `/bizenly/${enc(appId)}${path}`, body, opts);
}

export const bizenlyApi = {
  get: <T>(appId: string, path: string, opts?: Opts) => bizenlyFetch<T>('GET', appId, path, undefined, opts),
  post: <T>(appId: string, path: string, body?: unknown) => bizenlyFetch<T>('POST', appId, path, body ?? {}),
  put: <T>(appId: string, path: string, body?: unknown) => bizenlyFetch<T>('PUT', appId, path, body ?? {}),
  patch: <T>(appId: string, path: string, body?: unknown) => bizenlyFetch<T>('PATCH', appId, path, body ?? {}),
  delete: <T>(appId: string, path: string, body?: unknown) => bizenlyFetch<T>('DELETE', appId, path, body),
};

// ------------------------------------------------------------------ existing owner endpoints (/applications/:id/...)

export interface CredentialCreated {
  id: string;
  clientId: string;
  clientSecret: string;
  createdAt: string;
  notice: string;
}
export interface WebhookCreated extends WebhookEndpoint {
  signingSecret: string;
  notice: string;
}
export interface WebhookRotated {
  signingSecret: string;
  previousValidUntil?: string | null;
  notice: string;
}
export interface WebhookPatch {
  url?: string;
  events?: string[];
  enabled?: boolean;
  description?: string;
}

export const appsApi = {
  list: (background = false) => api<{ applications: Application[] }>('GET', '/applications', undefined, { background }),
  get: (appId: string, background = false) => api<ApplicationDetail>('GET', `/applications/${enc(appId)}`, undefined, { background }),
  catalog: () => api<AppCatalog>('GET', '/applications/catalog'),
  createCredential: (appId: string, label?: string) => api<CredentialCreated>('POST', `/applications/${enc(appId)}/credentials`, label ? { label } : {}),
  revokeCredential: (appId: string, credentialId: string) => api<unknown>('POST', `/applications/${enc(appId)}/credentials/${enc(credentialId)}/revoke`),
  setScopes: (appId: string, scopes: string[]) => api<ApplicationDetail>('PATCH', `/applications/${enc(appId)}`, { scopes }),
  createWebhook: (appId: string, body: { url: string; events: string[]; description?: string }) => api<WebhookCreated>('POST', `/applications/${enc(appId)}/webhooks`, body),
  updateWebhook: (appId: string, webhookId: string, body: WebhookPatch) => api<WebhookEndpoint>('PATCH', `/applications/${enc(appId)}/webhooks/${enc(webhookId)}`, body),
  deleteWebhook: (appId: string, webhookId: string) => api<unknown>('DELETE', `/applications/${enc(appId)}/webhooks/${enc(webhookId)}`),
  testWebhook: (appId: string, webhookId: string) => api<Delivery>('POST', `/applications/${enc(appId)}/webhooks/${enc(webhookId)}/test`),
  rotateWebhook: (appId: string, webhookId: string, overlapHours: number) =>
    api<WebhookRotated>('POST', `/applications/${enc(appId)}/webhooks/${enc(webhookId)}/rotate-secret`, { overlapHours }),
  endOverlap: (appId: string, webhookId: string) => api<unknown>('POST', `/applications/${enc(appId)}/webhooks/${enc(webhookId)}/end-overlap`),
  deliveries: async (appId: string, webhookId: string) => (await api<{ deliveries: Delivery[] }>('GET', `/applications/${enc(appId)}/webhooks/${enc(webhookId)}/deliveries`)).deliveries,
};

// ------------------------------------------------------------------ integration admin API: overview, setup, sync, logs, docs, package (D16)

export type BzIso = string;
export interface BzPage<T> {
  items: T[];
  nextCursor: string | null;
}
export interface BzServiceError {
  code: string;
  message: string;
}
export interface BzCheck {
  code: string;
  ok: boolean;
  message: string;
}
export interface BzEntitlements {
  applicationId: string;
  workstationManagement: 'owner' | 'application';
  maxWorkstations: number;
  maxAgencies: number;
  didSelfService: boolean;
  didPool: 'offered_only' | 'all_available';
  maxDids: number;
  allowedOperators: string[];
  allowedRegions: string[];
  channelSelfService: boolean;
  channelsTotal: number;
  channelsCommitted: number;
  aiSessionsTotal: number;
  translationSessionsTotal: number;
  conferenceLegsTotal: number;
  reservationTtlSeconds: number;
  quarantineDays: number;
  releaseActiveCalls: 'wait' | 'terminate';
  allowCrossWorkstationInternalCalls: boolean;
  webhookAllowedHosts: string[];
  webhookSelfService: boolean;
  docsAccess: 'public' | 'basic';
  version: number;
  updatedAt: BzIso | null;
}
export type BzEntitlementsInput = Partial<Omit<BzEntitlements, 'applicationId' | 'channelsCommitted' | 'docsAccess' | 'version' | 'updatedAt'>> & { expectedVersion?: number };

export interface BzOperation {
  id: string;
  kind: string;
  state: 'pending' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled';
  resource: { type: string; id: string };
  workstationId: string | null;
  steps: { name: string; state: 'pending' | 'running' | 'done' | 'failed' | 'skipped'; at: BzIso; detail: string | null }[];
  result: Record<string, unknown> | null;
  error: { code: string; message: string } | null;
  createdAt: BzIso;
  updatedAt: BzIso;
}
export interface BzBootstrap {
  firstTokenAt: BzIso | null;
  firstCapabilitiesAt: BzIso | null;
  webhookVerifiedAt: BzIso | null;
  firstSnapshotAt: BzIso | null;
  activatedAt: BzIso | null;
}
export interface BzHealth {
  status: 'healthy' | 'degraded' | 'down';
  checkedAt: BzIso;
  application: { status: string; lastTokenAt: BzIso | null };
  webhooks: { endpoints: number; enabled: number; failing: number; lastDeliveryAt: BzIso | null; deadLast24h: number };
  sync: { latestSeq: number; lastCursor: number | null; lag: number | null; lastChangesAt: BzIso | null; stale: boolean };
  runtime: { reachable: boolean; mode: 'controlled' | 'direct' };
  bootstrap: BzBootstrap;
  issues: { code: string; message: string }[];
}
export interface BzUrls {
  apiHost: string | null;
  apiBaseUrl: string | null;
  namespaceUrl: string | null;
  tokenUrl: string | null;
  docsUrl: string | null;
  openApiUrl: string | null;
}
export interface BzSetupStep {
  n: number;
  key: string;
  title: string;
  kind: 'owner' | 'external' | 'automatic';
  state: 'done' | 'pending' | 'blocked';
  evidenceAt: BzIso | null;
  detail: string;
  action: string | null;
}
export interface BzOverview {
  application: { id: string; name: string; kind: 'bizenly'; status: string; scopes: string[]; allowedCidrs: string[]; tokenTtlSeconds: number; createdAt: BzIso; lastTokenAt: BzIso | null };
  urls: BzUrls;
  versions: { apiVersion: string; integrationVersion: string; supportedIntegrationVersions: string[] };
  setup: { completed: number; total: number; ready: boolean };
  steps: BzSetupStep[];
  health: BzHealth | null;
  healthError: BzServiceError | null;
  activationChecks: BzCheck[] | null;
  activationChecksError: BzServiceError | null;
  counts: {
    workstations: { total: number; active: number; suspended: number; archived: number; decommissioning: number; decommissioned: number };
    agencies: number;
    voiceAccounts: number;
    dids: { assigned: number; invalid: number; degraded: number; releasePending: number; releasedOrQuarantined: number };
    channels: { total: number; committed: number };
    credentials: { active: number; revoked: number };
    webhooks: { endpoints: number; enabled: number; failing: number };
    openOperations: number;
  };
  entitlements: BzEntitlements;
}
export interface BzSetup {
  applicationId: string;
  status: string;
  urls: BzUrls;
  steps: BzSetupStep[];
  activationChecks: BzCheck[] | null;
  activationChecksError: BzServiceError | null;
  template: {
    description: string;
    values: { apiBaseUrl: string | null; tokenUrl: string | null; namespaceUrl: string | null; docsUrl: string | null; integrationVersion: string; clientId: string; clientSecret: string; webhookSigningSecret: string };
  };
}
export interface BzVerifyWebhookResult {
  verified: boolean;
  webhookId: string;
  delivery: { id: string; event: string; eventId: string; status: 'delivered' | 'failed' | 'blocked'; httpStatus: number | null; error: string | null; durationMs: number; createdAt: BzIso };
  webhookVerifiedAt: BzIso | null;
  message: string;
}
export interface BzSyncLog {
  id: string;
  at: BzIso;
  kind: 'snapshot' | 'reconcile' | 'resync' | 'failure';
  result: 'ok' | 'drift' | 'failed';
  resource: string | null;
  detail: string | null;
  counts: Record<string, number>;
  operationId: string | null;
  actor: { type: string; id: string };
}
export interface BzSyncOverview {
  status: {
    applicationId: string;
    latestSeq: number;
    lastCursor: number | null;
    lag: number | null;
    lastChangesAt: BzIso | null;
    lastSnapshotAt: BzIso | null;
    stale: boolean;
    retentionDays: number;
    lastReconcile: { at: BzIso; result: 'ok' | 'drift' | 'failed'; detail: string | null } | null;
  };
  bootstrap: BzBootstrap;
  recentLogs: BzSyncLog[];
}
export const BZ_RESYNC_RESOURCES = ['workstations', 'agencies', 'dids', 'channel_allocations', 'sip_endpoints', 'whatsapp_accounts', 'entitlements'] as const;
export interface BzApiLog {
  id: string;
  at: BzIso;
  method: string;
  route: string | null;
  pathTemplate: string | null;
  status: number;
  durationMs: number;
  tenantId: string | null;
  workstationId: string | null;
  ip: string | null;
  requestId: string | null;
  errorCode: string | null;
  tokenId: string | null;
}
export interface BzDocsAccess {
  mode: 'public' | 'basic';
  basicUsername: string | null;
  basicPasswordSetAt: BzIso | null;
  basicPasswordSet: boolean;
}
export interface BzDocsIndex {
  pages: { name: string; title: string }[];
  access: BzDocsAccess;
  publicUrl: string | null;
}
export interface BzDocsPage {
  name: string;
  title: string;
  markdown: string;
  html: string;
  headings: { level: number; text: string; id: string }[];
}
export interface BzDocsSearchEntry {
  page: string;
  title: string;
  heading: string;
  anchor: string;
  text: string;
}
export interface BzPackageInfo {
  zipName: string;
  files: { name: string; sizeBytes: number; sha256: string; contentType: string }[];
  notice: string;
}

export const bzAdmin = {
  overview: (appId: string, background = false) => bizenlyApi.get<BzOverview>(appId, '/overview', { background }),
  setup: (appId: string, background = false) => bizenlyApi.get<BzSetup>(appId, '/setup', { background }),
  verifyWebhook: (appId: string, webhookId?: string) => bizenlyApi.post<BzVerifyWebhookResult>(appId, '/setup/verify-webhook', webhookId ? { webhookId } : {}),
  activate: (appId: string, acknowledgeIncomplete: boolean) => bizenlyApi.post<{ status: 'active'; checks: BzCheck[] }>(appId, '/setup/activate', { acknowledgeIncomplete }),
  suspend: (appId: string) => bizenlyApi.post<{ status: 'disabled' }>(appId, '/setup/suspend'),
  entitlements: (appId: string) => bizenlyApi.get<BzEntitlements>(appId, '/entitlements'),
  putEntitlements: (appId: string, body: BzEntitlementsInput) => bizenlyApi.put<BzEntitlements>(appId, '/entitlements', body),
  sync: (appId: string, background = false) => bizenlyApi.get<BzSyncOverview>(appId, '/sync', { background }),
  syncLogs: (appId: string, query: string) => bizenlyApi.get<BzPage<BzSyncLog>>(appId, `/sync/logs${query}`),
  reconcile: (appId: string) => bizenlyApi.post<{ at: BzIso; result: 'ok' | 'drift' | 'failed'; repaired: Record<string, number>; reported: { code: string; message: string }[] }>(appId, '/sync/reconcile'),
  resync: (appId: string, body: { resources?: string[]; reason?: string }) => bizenlyApi.post<{ operation: BzOperation }>(appId, '/sync/resync', body),
  operation: (appId: string, operationId: string) => bizenlyApi.get<{ operation: BzOperation }>(appId, `/operations/${enc(operationId)}`, { background: true }),
  apiLogs: (appId: string, query: string) => bizenlyApi.get<BzPage<BzApiLog>>(appId, `/api-logs${query}`),
  docs: (appId: string) => bizenlyApi.get<BzDocsIndex>(appId, '/docs'),
  docsPage: (appId: string, name: string) => bizenlyApi.get<BzDocsPage>(appId, `/docs/pages/${enc(name)}`),
  docsSearchIndex: (appId: string) => bizenlyApi.get<{ entries: BzDocsSearchEntry[] }>(appId, '/docs/search-index'),
  putDocsAccess: (appId: string, body: { mode: 'public' | 'basic'; regeneratePassword?: boolean }) =>
    bizenlyApi.put<{ mode: 'public' | 'basic'; basicUsername: string | null; basicPassword: string | null; notice: string | null }>(appId, '/docs/access', body),
  packageInfo: (appId: string) => bizenlyApi.get<BzPackageInfo>(appId, '/package'),
  prompt: (appId: string) => bizenlyApi.get<{ filename: string; markdown: string }>(appId, '/prompt'),
};

// ------------------------------------------------------------------ agencies, workstations, channels, usage, operations (admin-panel resources part)

export type BzWorkstationStatus = 'active' | 'suspended' | 'archived' | 'decommissioning' | 'decommissioned';
export interface BzAgency {
  agencyId: string;
  name: string | null;
  status: 'active' | 'archived';
  workstations: number;
  version: number;
  createdAt: BzIso;
  updatedAt: BzIso;
}
export interface BzWorkstation {
  id: string;
  workstationId: string;
  agencyId: string | null;
  agencyName: string | null;
  tenantId: string | null;
  voiceAccountId: string | null;
  status: BzWorkstationStatus;
  source: 'owner_mapping' | 'application';
  displayName: string | null;
  externalTenantId: string | null;
  subscriptionId: string | null;
  services: string[];
  metadata: Record<string, string>;
  defaultIncomingDidId: string | null;
  defaultOutgoingDidId: string | null;
  statusReason: string | null;
  suspendedAt: BzIso | null;
  archivedAt: BzIso | null;
  decommissionedAt: BzIso | null;
  version: number;
  createdAt: BzIso;
  updatedAt: BzIso;
}
export interface BzResourceCounts {
  did: { assigned: number; active: number; invalid: number; degraded: number; releasePending: number };
  channels: { allocated: number; inUse: number; available: number };
  sipEndpoints: { allocated: number; online: number | null };
  whatsappCalling: { accounts: number; active: number };
  ai: { sessionLimit: number; activeSessions: number };
  translation: { sessionLimit: number; activeSessions: number };
}
export interface BzWorkstationResources {
  workstationId: string;
  voiceAccountId: string | null;
  tenantId: string | null;
  status: BzWorkstationStatus;
  at: BzIso;
  resources: BzResourceCounts;
}
export interface BzChannelAllocation {
  workstationId: string | null;
  tenantId: string;
  agencyId: string | null;
  mode: 'dedicated' | 'shared';
  channels: number;
  burst: number;
  inboundMax: number | null;
  outboundMax: number | null;
  cps: number | null;
  maxCallDurationSec: number | null;
  dailyMinutes: number | null;
  monthlyMinutes: number | null;
  /** null: the workstation sets no limit of its own; 0: none allowed. */
  aiSessions: number | null;
  translationSessions: number | null;
  conferenceLegs: number | null;
  aiBudgetMinor: number | null;
  inUse: number;
  inUseInbound: number;
  inUseOutbound: number;
  aiInUse: number;
  translationInUse: number;
  version: number;
  updatedAt: BzIso;
}
export interface BzWorkstationChannels {
  workstationId: string;
  allocation: BzChannelAllocation | null;
  enforcement: 'enforced' | 'controlled_mode_only';
}
export interface BzChannelAllocationInput {
  mode?: 'dedicated' | 'shared';
  channels: number;
  burst?: number;
  inboundMax?: number | null;
  outboundMax?: number | null;
  cps?: number | null;
  maxCallDurationSec?: number | null;
  dailyMinutes?: number | null;
  monthlyMinutes?: number | null;
  aiSessions?: number | null;
  translationSessions?: number | null;
  conferenceLegs?: number | null;
  aiBudgetMinor?: number | null;
  expectedVersion?: number;
}
export interface BzUsageCounters {
  callsInbound: number;
  callsOutbound: number;
  callsInternal: number;
  callsAnswered: number;
  callsMissed: number;
  callsFailed: number;
  talkSeconds: number;
}
export interface BzWorkstationUsage {
  workstationId: string;
  tenantId: string | null;
  from: string;
  to: string;
  days: (BzUsageCounters & { day: string })[];
  totals: BzUsageCounters;
}
export interface BzWorkstationVoiceAccount {
  id: string;
  tenantId: string;
  displayName: string;
  state: 'pending_apply' | 'active' | 'disabled';
  enabled: boolean;
  sip: { username: string; extension: string };
  webrtc: boolean;
}
export interface BzWorkstationDetail {
  workstation: BzWorkstation;
  resources: BzWorkstationResources | null;
  channels: BzWorkstationChannels | null;
  voiceAccounts: BzWorkstationVoiceAccount[];
  dids: { number: string; allocatedAt: BzIso; note: string }[];
  operations: BzOperation[];
  errors: { resources: BzServiceError | null; channels: BzServiceError | null };
}
export interface BzWorkstationCreate {
  workstationId: string;
  agencyId?: string;
  displayName?: string;
  agencyName?: string;
  externalTenantId?: string;
  subscriptionId?: string;
  services?: string[];
  metadata?: Record<string, string>;
}
export interface BzWorkstationPatch {
  expectedVersion: number;
  displayName?: string | null;
  agencyName?: string | null;
  externalTenantId?: string | null;
  subscriptionId?: string | null;
  services?: string[];
  metadata?: Record<string, string>;
}
export interface BzChannelsOverview {
  applicationId: string;
  entitlements: { channelsTotal: number; channelsCommitted: number; channelSelfService: boolean; aiSessionsTotal: number; translationSessionsTotal: number; conferenceLegsTotal: number };
  usage: {
    applicationId: string;
    at: BzIso;
    channelsTotal: number;
    channelsCommitted: number;
    inUse: number;
    workstations: { workstationId: string | null; tenantId: string; mode: 'dedicated' | 'shared'; channels: number; burst: number; inUse: number; inUseInbound: number; inUseOutbound: number }[];
  } | null;
  usageError: BzServiceError | null;
  allocations: (BzChannelAllocation & { displayName: string | null; workstationStatus: BzWorkstationStatus | null })[];
  allocatedSum: number;
  driftWarning: string | null;
  trunkCapacity: {
    enabledTrunks: number;
    trunkChannels: number;
    allApplicationsChannelsTotal: number;
    thisApplicationChannelsTotal: number;
    thisApplicationChannelsCommitted: number;
    headroom: number;
    overcommitted: boolean;
    warning: string | null;
    trunks: { id: string; name: string; operator: string; enabled: boolean; maxChannels: number }[];
  };
}
export type BzUsageLevel = 'application' | 'agency' | 'workstation';
export interface BzUsageReport {
  level: string;
  granularity: 'daily' | 'monthly';
  from: string;
  to: string;
  calls: {
    series: { key: string | null; label: string | null; bucket: string; calls: number; inbound: number; outbound: number; internal: number; answered: number; talkSeconds: number }[];
    totals: { calls: number; inbound: number; outbound: number; internal: number; answered: number; talkSeconds: number };
  };
  billing: { period: string; rows: { key: string | null; label: string | null; currency: string; priceMicros: number; costMicros: number; units: number }[]; note: string };
  applicationDaily: { items: Record<string, number | string>[]; totals: Record<string, number> } | null;
  statements: { id: string; number: string; state: 'issued' | 'void'; period: string; currency: string; issuedAt: BzIso }[];
}

export const bzRes = {
  agencies: (appId: string, query = '') => bizenlyApi.get<BzPage<BzAgency>>(appId, `/agencies${query}`),
  workstations: (appId: string, query = '') => bizenlyApi.get<BzPage<BzWorkstation>>(appId, `/workstations${query}`),
  workstationDetail: (appId: string, wsId: string) => bizenlyApi.get<BzWorkstationDetail>(appId, `/workstations/${enc(wsId)}/detail`),
  workstationUsage: (appId: string, wsId: string, query = '') => bizenlyApi.get<BzWorkstationUsage>(appId, `/workstations/${enc(wsId)}/usage${query}`),
  createWorkstation: (appId: string, body: BzWorkstationCreate) => bizenlyApi.post<{ workstation: BzWorkstation; created: boolean }>(appId, '/workstations', body),
  patchWorkstation: (appId: string, wsId: string, body: BzWorkstationPatch) => bizenlyApi.patch<BzWorkstation>(appId, `/workstations/${enc(wsId)}`, body),
  suspendWorkstation: (appId: string, wsId: string, body: { endActiveCalls?: boolean; reason?: string }) => bizenlyApi.post<BzWorkstation>(appId, `/workstations/${enc(wsId)}/suspend`, body),
  reactivateWorkstation: (appId: string, wsId: string, body: { reason?: string }) => bizenlyApi.post<BzWorkstation>(appId, `/workstations/${enc(wsId)}/reactivate`, body),
  archiveWorkstation: (appId: string, wsId: string, body: { endActiveCalls?: boolean; reason?: string }) => bizenlyApi.post<BzWorkstation>(appId, `/workstations/${enc(wsId)}/archive`, body),
  decommissionWorkstation: (appId: string, wsId: string, body: { activeCalls?: 'wait' | 'terminate'; reason?: string }) =>
    bizenlyApi.post<{ operation: BzOperation }>(appId, `/workstations/${enc(wsId)}/decommission`, body),
  channels: (appId: string, background = false) => bizenlyApi.get<BzChannelsOverview>(appId, '/channels', { background }),
  putWorkstationChannels: (appId: string, wsId: string, body: BzChannelAllocationInput) => bizenlyApi.put<BzWorkstationChannels>(appId, `/workstations/${enc(wsId)}/channels`, body),
  releaseChannels: (appId: string, body: { workstationId: string; expectedVersion?: number }) => bizenlyApi.post<BzWorkstationChannels>(appId, '/channels/release', body),
  usage: (appId: string, query: string) => bizenlyApi.get<BzUsageReport>(appId, `/usage${query}`),
  operations: (appId: string, query = '') => bizenlyApi.get<BzPage<BzOperation>>(appId, `/operations${query}`),
};

// ------------------------------------------------------------------ DID inventory, assignments, invalid and released DIDs (owner admin API, D16)

export type BzProviderStatus = 'pending_activation' | 'active' | 'suspended' | 'invalid' | 'disconnected' | 'unknown';
export type BzAllocationStatus = 'available' | 'reserved' | 'assigned' | 'release_pending' | 'quarantined' | 'released' | 'retired';
export type BzOperationalStatus = 'ready' | 'busy' | 'degraded' | 'unreachable' | 'maintenance' | 'unknown';
export type BzNumberType = 'geographic' | 'mobile' | 'toll_free' | 'national' | 'unknown';
export interface BzDidHealth {
  state: 'ok' | 'degraded' | 'invalid';
  failureClass: string | null;
  failureReason: string | null;
  since: BzIso | null;
}
export interface BzOffsetPage<T> {
  items: T[];
  total: number;
  nextCursor: string | null;
}
export interface BzOwnerDid {
  id: string | null;
  number: string;
  label: string;
  enabled: boolean;
  operator: string | null;
  trunkId: string | null;
  trunkName: string | null;
  trunkEnabled: boolean | null;
  routeEndpointId: string | null;
  providerStatus: BzProviderStatus;
  providerStatusSource: string | null;
  providerStatusAt: BzIso | null;
  allocationStatus: BzAllocationStatus;
  operationalStatus: BzOperationalStatus;
  operationalStatusAt: BzIso | null;
  ownerMaintenance: boolean;
  health: BzDidHealth;
  country: string | null;
  region: string | null;
  numberType: BzNumberType;
  capabilities: { inbound: boolean; outbound: boolean; callerId: boolean };
  sharing: 'dedicated' | 'shared';
  maxConcurrent: number | null;
  monthlyCost: { amountMinor: number; currency: string } | null;
  offeredAppIds: string[];
  offeredToThisApplication: boolean;
  allocation: {
    applicationId: string;
    applicationName: string | null;
    thisApplication: boolean;
    tenantId: string | null;
    workstationId: string | null;
    agencyId: string | null;
    workstationName: string | null;
    allocatedAt: BzIso;
    allocatedBy: string;
    note: string;
  } | null;
  reservationId: string | null;
  quarantineUntil: BzIso | null;
  lastVerifiedAt: BzIso | null;
  lastSuccessAt: BzIso | null;
  channelPoolId: string | null;
  meta: Record<string, string>;
  version: number;
  createdAt: BzIso;
  updatedAt: BzIso;
}
export interface BzDidSummary {
  total: number;
  byAllocationStatus: Record<string, number>;
  byProviderStatus: Record<string, number>;
  byOperationalStatus: Record<string, number>;
  byHealth: Record<string, number>;
  thisApplication: { assigned: number; offered: number };
}
export interface BzDidAssignment {
  number: string;
  didId: string | null;
  label: string;
  operator: string | null;
  tenantId: string | null;
  workstationId: string | null;
  workstationName: string | null;
  agencyId: string | null;
  allocatedAt: BzIso;
  allocatedBy: string;
  note: string;
  allocationStatus: BzAllocationStatus;
  providerStatus: BzProviderStatus;
  health: BzDidHealth;
  operationalStatus: BzOperationalStatus;
  version: number;
}
export interface BzDidActor {
  type: 'owner' | 'application' | 'system';
  id: string;
}
export interface BzDidHistoryRow {
  id: string;
  number: string;
  didId: string | null;
  applicationId: string;
  applicationName: string | null;
  tenantId: string | null;
  workstationId: string | null;
  agencyId: string | null;
  startedAt: BzIso;
  startedBy: BzDidActor;
  endedAt: BzIso | null;
  endedBy: BzDidActor | null;
  endReason: string | null;
  releaseJobId: string | null;
  replaces: string | null;
  replacedBy: string | null;
  billingReconciledAt: BzIso | null;
  source: 'migration' | 'lifecycle';
}
export interface BzReleaseJob {
  id: string;
  number: string;
  didId: string | null;
  workstationId: string | null;
  state: 'requested' | 'waiting_calls' | 'cleaning' | 'quarantined' | 'completed' | 'failed' | 'cancelled';
  reason: string;
  activeCalls: 'wait' | 'terminate';
  operationId: string | null;
  stepsDone: string[];
  waitDeadline: BzIso | null;
  quarantineUntil: BzIso | null;
  error: { code: string; message: string } | null;
  attempts: number;
  createdAt: BzIso;
  updatedAt: BzIso;
}
export interface BzAffectedWorkstation {
  workstationId: string;
  agencyId: string | null;
  tenantId: string | null;
  displayName: string | null;
  status: string;
  reason: 'assigned' | 'default_incoming' | 'default_outgoing';
}
export type BzInvalidDid = BzOwnerDid & { affectedWorkstations: BzAffectedWorkstation[] };
export type BzReleasedDid = BzOwnerDid & {
  quarantine: { until: BzIso; startedAt: BzIso; endedAt: BzIso | null; outcome: 'available' | 'retired' | 'held' | null; reason: string | null } | null;
  releaseJob: BzReleaseJob | null;
  lastAssignment: { workstationId: string | null; agencyId: string | null; startedAt: BzIso; endedAt: BzIso | null; endReason: string | null } | null;
};
export interface BzDidDetail {
  did: BzOwnerDid;
  history: BzDidHistoryRow[];
  healthChecks: {
    id: string;
    at: BzIso;
    source: 'owner' | 'application' | 'system';
    health: { state: string; failureClass: string | null; failureReason: string | null };
    operationalStatus: string;
    checks: { name: string; ok: boolean; detail: string }[];
  }[];
  releaseJobs: BzReleaseJob[];
  quarantine: { id: string; applicationId: string; startedAt: BzIso; until: BzIso; endedAt: BzIso | null; outcome: string | null; reason: string | null }[];
}
export interface BzDidVerify {
  didId: string;
  number: string;
  at: BzIso;
  result: BzDidHealth;
  operationalStatus: BzOperationalStatus;
  checks: { name: string; ok: boolean; detail: string }[];
}
/** Replacement candidate: the application-facing DID view (no trunk identity). */
export interface BzRecommendedDid {
  id: string;
  number: string;
  operator: string | null;
  region: string | null;
  country: string | null;
  numberType: BzNumberType;
  providerStatus: BzProviderStatus;
  allocationStatus: BzAllocationStatus;
  operationalStatus: BzOperationalStatus;
  health: BzDidHealth;
  capabilities: { inbound: boolean; outbound: boolean; callerId: boolean };
}
export interface BzDidPatch {
  providerStatus?: BzProviderStatus;
  country?: string | null;
  region?: string | null;
  numberType?: BzNumberType;
  capabilities?: { inbound: boolean; outbound: boolean; callerId: boolean };
  sharing?: 'dedicated' | 'shared';
  maxConcurrent?: number | null;
  monthlyCost?: { amountMinor: number; currency: string } | null;
  offeredAppIds?: string[];
  meta?: Record<string, string>;
  expectedVersion?: number;
}

export const bzDids = {
  list: (appId: string, query: string) => bizenlyApi.get<BzOffsetPage<BzOwnerDid>>(appId, `/dids${query}`),
  summary: (appId: string, background = false) => bizenlyApi.get<BzDidSummary>(appId, '/dids/summary', { background }),
  exportPath: (appId: string, query: string) => `/bizenly/${enc(appId)}/dids/export.csv${query}`,
  detail: (appId: string, ref: string) => bizenlyApi.get<BzDidDetail>(appId, `/dids/${enc(ref)}`),
  patch: (appId: string, ref: string, body: BzDidPatch) => bizenlyApi.patch<{ did: BzOwnerDid }>(appId, `/dids/${enc(ref)}`, body),
  assignments: (appId: string, query: string) => bizenlyApi.get<BzOffsetPage<BzDidAssignment>>(appId, `/dids/assignments${query}`),
  history: (appId: string, query: string) => bizenlyApi.get<BzOffsetPage<BzDidHistoryRow>>(appId, `/dids/history${query}`),
  assign: (appId: string, body: { number?: string; didId?: string; workstationId?: string | null; note?: string }) => bizenlyApi.post<{ did: BzOwnerDid }>(appId, '/dids/assign', body),
  release: (appId: string, ref: string, body: { activeCalls?: 'wait' | 'terminate'; reason?: string }) =>
    bizenlyApi.post<{ job: BzReleaseJob; operation: BzOperation | null }>(appId, `/dids/${enc(ref)}/release`, body),
  transfer: (appId: string, ref: string, body: { toWorkstationId: string; activeCalls?: 'refuse' | 'terminate'; expectedVersion?: number }) =>
    bizenlyApi.post<{ did: unknown }>(appId, `/dids/${enc(ref)}/transfer`, body),
  invalid: (appId: string, query: string) => bizenlyApi.get<BzOffsetPage<BzInvalidDid>>(appId, `/dids/invalid${query}`),
  verify: (appId: string, ref: string) => bizenlyApi.post<BzDidVerify>(appId, `/dids/${enc(ref)}/verify`),
  recommend: (appId: string, ref: string) => bizenlyApi.get<{ items: BzRecommendedDid[] }>(appId, `/dids/${enc(ref)}/recommend`),
  replace: (appId: string, ref: string, body: { replacementDidId?: string; activeCalls?: 'wait' | 'terminate'; reason?: string }) =>
    bizenlyApi.post<{ operation: BzOperation }>(appId, `/dids/${enc(ref)}/replace`, body),
  released: (appId: string, query: string) => bizenlyApi.get<BzOffsetPage<BzReleasedDid>>(appId, `/dids/released${query}`),
  forceAvailable: (appId: string, ref: string, body: { confirm: true; reason?: string }) => bizenlyApi.post<{ did: BzOwnerDid }>(appId, `/dids/${enc(ref)}/force-available`, body),
  releaseControl: (appId: string, ref: string, action: 'retry' | 'force' | 'cancel') => bizenlyApi.post<{ job: BzReleaseJob; operation: BzOperation | null }>(appId, `/dids/${enc(ref)}/release/${action}`),
  setMaintenance: (appId: string, ref: string, body: { on: boolean; reason?: string }) => bizenlyApi.post<{ did: BzOwnerDid }>(appId, `/dids/${enc(ref)}/maintenance`, body),
  retire: (appId: string, ref: string, body: { confirm: true; reason?: string }) => bizenlyApi.post<{ did: BzOwnerDid }>(appId, `/dids/${enc(ref)}/retire`, body),
};
