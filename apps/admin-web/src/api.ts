/** Thin client for the owner admin API (/admin/v1), same origin, cookie session + CSRF header. */

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
  get retryAfter(): Date | null {
    return typeof this.body.retryAfter === 'string' ? new Date(this.body.retryAfter) : null;
  }
}

const BASE = '/admin/v1';

function csrfToken(): string | null {
  for (const part of document.cookie.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === '__Host-bz_csrf' || k === 'bz_csrf') return decodeURIComponent(v.join('='));
  }
  return null;
}

type Listener = (code: string) => void;
const authListeners = new Set<Listener>();
/** Notified on 401 from a protected call (session ended) so the shell can return to sign-in. */
export function onAuthLost(fn: Listener): () => void {
  authListeners.add(fn);
  return () => authListeners.delete(fn);
}

export async function api<T>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  opts: { background?: boolean; quiet401?: boolean } = {},
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const hasBody = method !== 'GET' && (method !== 'DELETE' || body !== undefined); // DELETE carries a body only when one is given (typed confirmations)
  if (method !== 'GET') {
    if (hasBody) headers['Content-Type'] = 'application/json';
    const csrf = csrfToken();
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }
  if (opts.background) headers['X-BZ-Background'] = '1';
  let res: Response;
  let text: string;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      body: hasBody ? JSON.stringify(body ?? {}) : undefined,
    });
    text = await res.text(); // can reject too (e.g. the page is reloading and the request is cancelled mid-body)
  } catch {
    throw new ApiFailure(0, 'network_error', 'Cannot reach the server. Check your connection.');
  }
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON (e.g. proxy error page) */
  }
  if (!res.ok) {
    const err = (data as { error?: Record<string, unknown> } | null)?.error ?? {};
    const failure = new ApiFailure(
      res.status,
      String(err.code ?? `http_${res.status}`),
      String(err.message ?? (res.status >= 500 ? 'The server had a problem. Try again.' : 'Request failed.')),
      err,
    );
    if (res.status === 401 && failure.code === 'unauthenticated' && !opts.quiet401) authListeners.forEach((l) => l(failure.code));
    throw failure;
  }
  return data as T;
}

// ------------------------------------------------------------------ response types

export interface SessionView {
  email: string;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
  stepUpFreshUntil: string;
}

export interface AuthState {
  ownerExists: boolean;
  possessionMethod: 'email_otp' | 'console_token';
  authenticated: boolean;
  session: SessionView | null;
  /** Phase 15: a registered security key can be used on this address. */
  webauthnAvailable?: boolean;
}

export interface Challenge {
  challengeToken: string;
  possessionMethod: 'email_otp' | 'console_token';
  expiresAt: string;
  /** Phase 15: the email could not be sent and the challenge fell back to the console code. */
  deliveryFailed?: boolean;
}

export type ChallengeResult =
  | { status: 'pending'; possessionVerified: boolean; secondFactorVerified: boolean }
  | { status: 'complete'; purpose: 'login' | 'step_up' };

export interface Overview {
  controller: { version: string; nodeId: string };
  host: {
    hostname: string;
    os: string;
    kernel: string;
    arch: string;
    cpuCount: number;
    loadAverage: number[];
    uptimeSeconds: number;
    memory: { totalBytes: number; freeBytes: number };
    nodeVersion: string;
  };
  disk: { path: string; totalBytes: number; freeBytes: number } | null;
  services: Record<string, string>;
  asterisk: { reachable: boolean; version?: string; activeChannels?: number; error?: string };
  database: {
    engine: 'MongoDB';
    mode: 'local' | 'remote';
    reachable: boolean;
    version?: string;
    replicaSet?: string | null;
    transactions?: boolean;
    host?: string;
    tls?: boolean;
    error?: string;
  };
  tls: { present: boolean; selfSigned?: boolean; validTo?: string; daysLeft?: number; subjectAltName?: string; error?: string };
  generatedAt: string;
}

export interface SetupItem {
  id: string;
  group: 'security' | 'platform' | 'telephony' | 'integrations';
  title: string;
  status: 'done' | 'action_required' | 'warning' | 'not_available' | 'optional';
  evidence: string;
  action?: string;
}

export interface AuditEntry {
  id: number;
  occurredAt: string;
  actorType: string;
  actorId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  result: 'success' | 'failure' | 'denied';
  ip: string | null;
  requestId: string | null;
  details: Record<string, unknown>;
}

// ------------------------------------------------------------------ domains, TLS, jobs

export type DnsStatus = 'unknown' | 'ok' | 'missing' | 'wrong_ip' | 'proxied' | 'partial' | 'error';

export interface DomainHost {
  role: string;
  /** Default left-most label under the base domain (sip-admin, sip-api, ...). */
  prefix: string;
  title: string;
  purpose: string;
  ports: string;
  required: boolean;
  fqdn: string | null;
  configured: boolean;
  enabled: boolean;
  dnsStatus: DnsStatus;
  /** A certificate can be requested now ("ok", or "partial" with the domain's own name servers already correct). */
  certReady: boolean;
  problems: string[];
  warnings: string[];
  lastCheckedAt: string | null;
}

export interface DomainsOverview {
  baseDomain: string | null;
  publicIpv4: { detected: string[]; override: string | null; effective: string | null };
  lastCheckedAt: string | null;
  hosts: DomainHost[];
}

export interface ResolverAnswer {
  resolver: string;
  authoritative: boolean;
  a: string[];
  aaaa: string[];
  error?: string;
}

export interface DnsCheckResult {
  checkedAt: string;
  expectedIpv4: string;
  results: { role: string; fqdn: string; status: DnsStatus; certReady: boolean; problems: string[]; warnings: string[]; answers: ResolverAnswer[] }[];
}

export interface Job {
  id: string;
  op: string;
  /** Human label of the operation (from the agent's registry). */
  label?: string;
  category?: string;
  params: Record<string, unknown>;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  requestedBy: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  error: string | null;
  output?: { t: string; s: 'stdout' | 'stderr' | 'info'; l: string }[];
}

export interface TlsState {
  ipCertificate: Overview['tls'];
  activeDomains: { adminHost: string; apiHost: string | null; staging: boolean; activatedAt: string; jobId: string } | null;
  lastActivation: Job | null;
}

// ------------------------------------------------------------------ applications

export type AppKind = 'bizenly' | 'waapi' | 'meta_whatsapp' | 'custom';
export type AppStatus = 'pending' | 'configured' | 'tested' | 'active' | 'disabled' | 'error';

export interface Application {
  id: string;
  name: string;
  kind: AppKind;
  status: AppStatus;
  scopes: string[];
  mapping: Record<string, unknown>;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  lastTokenAt: string | null;
  /** D13: IPv4/IPv6 networks the application API may be called from; empty = no restriction. */
  allowedCidrs?: string[];
  /** D13: access-token lifetime in seconds. */
  tokenTtlSeconds?: number;
}

export interface Credential {
  id: string;
  clientId: string;
  label: string | null;
  createdAt: string;
  revokedAt: string | null;
  /** D13: scheduled revocation after a rotation. */
  revokesAt?: string | null;
  lastUsedAt: string | null;
}

export interface WebhookEndpoint {
  id: string;
  url: string;
  events: string[];
  enabled: boolean;
  description: string | null;
  createdAt: string;
  lastDeliveryAt: string | null;
  lastStatus: 'delivered' | 'failed' | 'blocked' | null;
  /** Phase 8: the previous signing secret is also accepted until this time (rotation overlap). */
  previousSecretValidUntil?: string | null;
  consecutiveFailures?: number;
}

export interface Delivery {
  id: string;
  event: string;
  eventId: string;
  status: 'delivered' | 'failed' | 'blocked';
  httpStatus: number | null;
  error: string | null;
  durationMs: number;
  responseSnippet: string;
  createdAt: string;
  /** Phase 8 */
  attempt?: number | null;
  dispatchId?: string | null;
}

export interface ApplicationDetail extends Application {
  credentials: Credential[];
  webhooks: WebhookEndpoint[];
}

export interface AppCatalog {
  kinds: { kind: AppKind; defaultScopes: string[] }[];
  scopes: { scope: string; description: string }[];
  events: string[];
}

export interface SessionRow {
  id: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string;
  absoluteExpiresAt: string;
  ip: string | null;
  userAgent: string | null;
}

// ------------------------------------------------------------------ SIP infrastructure (Phase 6)

export type SipCodec = 'alaw' | 'ulaw' | 'g722' | 'opus';
export type SipOperatorId = 'jio' | 'airtel' | 'vi' | 'bsnl' | 'generic';
export type SipNumberFormat = 'e164' | 'e164_noplus' | 'national0' | 'national';

export interface SipEndpoint {
  id: string;
  username: string;
  extension: string;
  displayName: string;
  codecs: SipCodec[];
  maxContacts: number;
  enabled: boolean;
  outboundTrunkId: string | null;
  outboundDid: string | null;
  allowedPrefixes: string[];
  createdAt: string;
  updatedAt: string;
  secretRotatedAt: string | null;
  /** Phase 8: set when the endpoint belongs to an application (a voice account). */
  appId?: string | null;
  /** Phase 9: the endpoint accepts WebRTC (WSS, DTLS-SRTP, ICE). */
  webrtc?: boolean;
  /** DTMF transport; missing = rfc4733. */
  dtmfMode?: 'rfc4733' | 'inband' | 'info' | 'auto';
}

export interface SipTrunk {
  id: string;
  name: string;
  /** Phase 11: 'meta' trunks belong to a WhatsApp (Meta) connection and are managed there. */
  operator: SipOperatorId | 'meta';
  authMode: 'ip' | 'register' | 'meta';
  host: string;
  port: number;
  transport: 'udp' | 'tcp' | 'tls';
  matchCidrs: string[];
  codecs: SipCodec[];
  dtmfMode: 'rfc4733' | 'inband' | 'info';
  numberFormat: SipNumberFormat;
  maxChannels: number;
  /** WP2: calls per second agreed with the carrier; null = the global limit. */
  maxCps?: number | null;
  /** WP2: the carrier handoff the trunk was created from. */
  handoffId?: string | null;
  username: string | null;
  hasPassword: boolean;
  fromDomain: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SipDid {
  number: string;
  trunkId: string;
  routeEndpointId: string | null;
  label: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SipVersion {
  revision: number;
  status: 'applying' | 'applied' | 'failed' | 'superseded';
  createdAt: string;
  createdBy: string;
  jobId: string | null;
  error?: string;
  sha256: { pjsip: string; dialplan: string };
}

export interface SipOverview {
  endpoints: SipEndpoint[];
  trunks: SipTrunk[];
  dids: SipDid[];
  operators: { id: SipOperatorId; title: string; note: string }[];
  numberFormats: { id: SipNumberFormat; title: string }[];
  clientNetworks: string[];
  config: { appliedRevision: number | null; pendingChanges: boolean; lastVersion: SipVersion | null };
}

export interface SipStatus {
  reachable: boolean;
  error?: string;
  endpoints: { resource: string; state: string; channelCount: number }[];
}

export interface SipConfigPreview {
  revision: number;
  pjsip: string;
  dialplan: string;
  sha256: { pjsip: string; dialplan: string };
  firewallCidrs: string[];
  pendingChanges: boolean;
}

// ------------------------------------------------------------------ call runtime, recordings, CDR (Phase 7)

export type CallState = 'created' | 'routing' | 'ringing' | 'answered' | 'active' | 'held' | 'transferring' | 'conference' | 'completed' | 'failed' | 'canceled';
export type EndReason = 'normal' | 'busy' | 'no_answer' | 'congestion' | 'rejected' | 'canceled' | 'failed' | 'runtime_lost' | 'asterisk_restart' | 'kill_switch' | 'cps_limit' | 'capacity' | 'opt_out' | 'fraud_blocked' | 'spend_cap' | 'app_disabled' | 'park_timeout';
export interface CallLegView {
  id: string;
  role: 'caller' | 'callee' | 'participant' | 'transfer_target';
  kind: 'endpoint' | 'trunk';
  endpoint: string | null;
  trunk: string | null;
  number: string | null;
  state: 'dialing' | 'ringing' | 'up' | 'held' | 'gone';
  muted: boolean;
  held: boolean;
  joinedAt: string | null;
  leftAt: string | null;
  hangupCause: number | null;
  hangupText: string | null;
}
export interface CallSessionView {
  id: string;
  state: CallState;
  controlled: boolean;
  direction: 'inbound' | 'outbound' | 'internal';
  from: string;
  to: string;
  did: string | null;
  trunk: string | null;
  callerIdPresented: string | null;
  sipCallId: string | null;
  bridgeId: string | null;
  legs: CallLegView[];
  recording: { id: string; state: 'recording' | 'paused' } | null;
  mergedInto: string | null;
  createdAt: string;
  ringingAt: string | null;
  answeredAt: string | null;
  endedAt: string | null;
  talkSeconds: number | null;
  endReason: EndReason | null;
  hangupCause: number | null;
  hangupText: string | null;
  /** Phase 8: set when the call belongs to an application. */
  applicationId?: string | null;
  tenantId?: string | null;
  /** Phase 10: who controls the call. Absent on older servers (treated as 'human'). */
  mode?: 'human' | 'ivr' | 'ai_agent' | 'translation';
  /** CALL-03: an attended transfer in progress (the other party is on hold). Absent on older servers. */
  consultation?: ConsultationView | null;
  /** CALL-03: the call is parked (the other party waits on hold music). Absent on older servers. */
  park?: ParkView | null;
}
export interface ConsultationView {
  agentLegId: string;
  heldLegId: string;
  targetLegId: string;
  targetEndpoint: string | null;
  targetAnswered: boolean;
  startedAt: string;
}
export interface ParkView {
  heldLegId: string;
  parkerEndpoint: string;
  parkedAt: string;
  expiresAt: string;
  retrieving: { legId: string; kind: 'retrieve' | 'ringback' } | null;
}
export interface CallEventView {
  seq: number;
  at: string;
  type: string;
  legId: string | null;
  data: Record<string, string | number | boolean | null>;
}
export interface RuntimeStatusView {
  configured: boolean;
  connected: boolean;
  connectedSince: string | null;
  lastError: string | null;
  mode: 'controlled' | 'direct';
  appliedMode: 'controlled' | 'direct';
  killSwitchEnforced: boolean;
  outboundBlocked: boolean;
  cpsPerTrunk: number;
  maxActiveCalls: number;
  activeCalls: number;
  trunks: { name: string; active: number; maxChannels: number }[];
}
export interface UncontrolledChannelView {
  id: string;
  name: string;
  state: string;
  caller: string;
  connected: string;
  context: string | null;
  exten: string | null;
  createdAt: string | null;
}
export interface ActiveCallsResponse {
  runtime: RuntimeStatusView;
  sessions: CallSessionView[];
  uncontrolled: UncontrolledChannelView[];
}
export interface CallHistoryResponse {
  sessions: CallSessionView[];
  nextCursor: string | null;
}
export interface RecordingView {
  id: string;
  sessionId: string;
  state: 'recording' | 'paused' | 'completed' | 'failed' | 'deleted';
  format: 'wav';
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number | null;
  sizeBytes: number | null;
  sha256: string | null;
  consent: { required: boolean; announced: boolean };
  retentionUntil: string | null;
  startedBy: 'policy' | 'owner';
  error: string | null;
  deletedAt: string | null;
  /** Set on the separate original and translated audio tracks of a translated call. */
  track?: { role: 'original' | 'translated'; party: 'party' | 'agent'; lang: string | null };
  /** How the file is stored; null while recording, after deletion, and when nothing was stored. */
  encryption: { state: 'plain' | 'pending' | 'encrypted' | 'missing'; plainCopy: boolean; error: string | null } | null;
}
/** GET /recordings/encryption. Counts are finished recordings that are not deleted. */
export interface RecordingEncryptionView {
  available: boolean;
  problem: string | null;
  plain: number;
  pending: number;
  encrypted: number;
  missing: number;
  plainCopies: number;
  heldByBackup: boolean;
  errors: { id: string; startedAt: string; error: string }[];
  errorCount: number;
  conversion: { state: 'running' | 'paused' | 'done'; total: number; startedAt: string; finishedAt: string | null; problem: string | null } | null;
  keyVersions: number[];
  currentKeyVersion: number;
  orphanFiles: number;
}
export interface CdrView {
  id: string;
  uniqueId: string;
  linkedId: string;
  sessionId: string | null;
  start: string;
  answer: string | null;
  end: string;
  durationSeconds: number;
  billSeconds: number;
  disposition: string;
  src: string;
  dst: string;
  context: string;
  callerId: string;
  channel: string;
  dstChannel: string;
  lastApp: string;
}
export interface CallDetailResponse {
  session: CallSessionView;
  events: CallEventView[];
  recordings: RecordingView[];
  cdr: CdrView[];
}
export interface RecordingPolicyView {
  mode: 'off' | 'on_demand' | 'always';
  announce: boolean;
  retentionDays: number;
  minFreeGb: number;
  promptAvailable: boolean;
  disk: { freeBytes: number; totalBytes: number } | null;
}
export interface PlaybackGrant {
  url: string;
  expiresAt: string;
}
export interface CdrStatusView {
  configured: boolean;
  file: string;
  lastIngestAt: string | null;
  lastError: string | null;
  pendingBytes: number | null;
  total: number;
  rejectedLines: number;
}


// ------------------------------------------------------------------ application integration (Phase 8)

export interface Tenant {
  id: string;
  name: string;
  externalRef: string;
  agencyId: string | null;
  status: 'active' | 'disabled';
  /** false when the external reference left the application's mapping (every /v1 call on it answers 403 tenant_not_mapped). */
  usable: boolean;
}

export type VoiceAccountState = 'pending_apply' | 'active' | 'disabled';

export interface VoiceAccount {
  id: string;
  tenantId: string;
  externalRef: string | null;
  displayName: string;
  state: VoiceAccountState;
  credentialsPending: boolean;
  enabled: boolean;
  sip: { username: string; extension: string };
  /** Phase 9 */
  webrtc?: boolean;
  incomingMode?: 'sip' | 'claim';
  outbound: { callerId: string | null; allowedPrefixes: string[] } | null;
  createdBy?: 'owner' | 'application';
  createdAt: string;
  updatedAt: string;
}

export interface VoiceAccountCreated {
  voiceAccount: VoiceAccount;
  sip: { username: string; password: string; domain: string; port: number; transports: string[]; wssUrl?: string | null };
  notice: string;
}

export interface VoiceAccountRotated {
  voiceAccount: VoiceAccount;
  sip: { username: string; password: string };
  notice: string;
}

export interface DidAllocation {
  number: string;
  tenantId: string | null;
  note: string;
  allocatedAt: string;
  /** Voice account the DID currently routes to, when any. */
  inboundVoiceAccountId?: string | null;
  /** Voice accounts that use this DID as outbound caller ID. */
  callerIdUsers?: number;
}

export interface AppPolicy {
  maxVoiceAccounts: number;
  maxConcurrentCalls: number;
  callsPerMinute: number;
  requestsPerMinute: number;
  allowOutbound: boolean;
  allowedPrefixes: string[];
  extensionRange: { from: number; to: number } | null;
  updatedAt?: string | null;
  /** Phase 9: incoming-call (ring/claim) policy. */
  ring?: RingPolicy;
}

export interface ExtensionRangeRow {
  appId: string;
  appName?: string;
  from: number;
  to: number;
}

export interface UsageDay {
  day: string;
  apiRequests: number;
  apiRateLimited: number;
  callsInbound: number;
  callsOutbound: number;
  callsInternal: number;
  callsAnswered: number;
  callsMissed: number;
  callsFailed: number;
  talkSeconds: number;
  originateRequests: number;
  originateRefused: number;
  originateFailed: number;
  webhookDelivered: number;
  webhookFailedAttempts: number;
  webhookDead: number;
  wsEventsSent: number;
}

export interface UsageReport {
  items: UsageDay[];
  totals: Partial<Omit<UsageDay, 'day'>>;
  live?: { activeCalls: number; originating: number; maxConcurrentCalls: number; voiceAccounts: { count: number; max: number } };
}

export type DispatchState = 'pending' | 'in_flight' | 'retrying' | 'delivered' | 'dead' | 'canceled';

export interface Dispatch {
  id: string;
  eventId: string;
  eventType: string;
  endpointId: string;
  sequence: number;
  state: DispatchState;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  lastHttpStatus: number | null;
  lastError: string | null;
  deadReason: 'max_attempts' | 'expired' | 'blocked' | 'gone' | null;
  replays: number;
  synthetic?: boolean;
  createdAt: string;
  finishedAt: string | null;
}

export interface OutboxEvent {
  eventId: string;
  event: string;
  timestamp: string;
  schemaVersion: number;
  sequence: number;
  applicationId: string;
  tenantId: string | null;
  data: Record<string, unknown>;
}

export interface DispatchDetail {
  dispatch: Dispatch;
  attempts: Delivery[];
  envelope: OutboxEvent | null;
}

export interface WorkerStatus {
  running: boolean;
  workerId: string;
  pending: number;
  retrying: number;
  inFlight: number;
  dead: number;
  oldestDueAgeSec: number | null;
  lastRunAt: string | null;
  streams: { connections: number; byApp: Record<string, number> };
}

export interface ProvisioningSettings {
  autoApply: boolean;
}

/** The subset of OpenAPI 3.1 the API reference page renders. */
export interface OpenApiDoc {
  openapi: string;
  info: { title?: string; version?: string; description?: string };
  paths: Record<string, Record<string, OpenApiOperation>>;
  components?: { schemas?: Record<string, JsonSchema>; securitySchemes?: Record<string, unknown> };
  'x-websocket'?: Record<string, unknown>;
}

export interface JsonSchema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  const?: unknown;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  additionalProperties?: boolean | JsonSchema;
  format?: string;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  default?: unknown;
  $ref?: string;
}

export interface OpenApiOperation {
  operationId?: string;
  summary?: string;
  description?: string;
  tags?: string[];
  security?: Record<string, string[]>[];
  parameters?: { name: string; in: string; required?: boolean; description?: string; schema?: JsonSchema }[];
  requestBody?: { content?: Record<string, { schema?: JsonSchema }> };
  responses?: Record<string, { description?: string; content?: Record<string, { schema?: JsonSchema }> }>;
  'x-idempotent'?: boolean;
  'x-errors'?: string[];
}

/** Admin list endpoints wrap their array under a name; accept a bare array too. */
export function listOf<T>(r: unknown, ...keys: string[]): T[] {
  if (Array.isArray(r)) return r as T[];
  if (r && typeof r === 'object') {
    const o = r as Record<string, unknown>;
    for (const k of [...keys, 'items']) if (Array.isArray(o[k])) return o[k] as T[];
    for (const v of Object.values(o)) if (Array.isArray(v)) return v as T[];
  }
  return [];
}

// ------------------------------------------------------------------ Phase 9: WebRTC, devices, ring sessions, push

export type ProbeResult = { ok: boolean | null; detail: string; ms: number | null };

export interface RtcSettings {
  enabled: boolean;
  credentialTtlSeconds: number;
  forceRelay: boolean;
}

export interface RtcStatusView {
  installed: boolean;
  enabled: boolean;
  natUnsupported: boolean;
  publicIpv4: string | null;
  turn: {
    host: string | null;
    tlsHost: string | null;
    ports: { udp: number; tcp: number; tls: number | null };
    relayRange: { min: number; max: number } | null;
    applied: { enabled: boolean; relayMin: number; relayMax: number; at: string; jobId: string } | null;
  };
  wss: { url: string | null; certificateTrusted: boolean };
  probes: { at: string | null; stun: ProbeResult; turnAllocate: ProbeResult; asteriskWs: ProbeResult; nginxWss: ProbeResult };
  asterisk: { webrtcEndpoints: number; wsTransportRendered: boolean };
  settings: RtcSettings;
}

export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface RtcIceGrant {
  iceServers: IceServer[];
  iceTransportPolicy: 'all' | 'relay';
  expiresAt: string;
  ttlSeconds: number;
  sip: { wssUrl: string; domain: string; username: string; extension: string; certificateTrusted: boolean };
  /** Phase 13: single-use ticket; connect to wsTicket.url (the wss URL with ?bzt=). */
  wsTicket?: { ticket: string; url: string; expiresAt: string; ttlSeconds: number };
}

export interface DeviceView {
  id: string;
  applicationId: string;
  tenantId: string;
  voiceAccountId: string;
  installationId: string;
  platform: 'android' | 'ios' | 'web';
  label: string | null;
  appVersion: string | null;
  push: { kind: 'fcm' | 'apns_voip' | 'none'; environment: 'sandbox' | 'production' | null; tokenSuffix: string | null; lastPushAt: string | null; lastPushError: string | null };
  state: 'active' | 'revoked';
  revokedAt: string | null;
  revokedBy: 'application' | 'owner' | 'system' | null;
  lastSeenAt: string;
  createdAt: string;
  updatedAt: string;
}

export type RingState = 'ringing' | 'claimed' | 'connected' | 'reconnecting' | 'completed' | 'missed' | 'cancelled' | 'fallback' | 'failed';
export type RingEndCause = 'caller_hangup' | 'timeout' | 'rejected' | 'join_timeout' | 'call_ended' | 'agent_lost' | 'runtime_lost' | 'setup_failed';

export interface RingSessionView {
  id: string;
  callId: string;
  applicationId: string;
  tenantId: string | null;
  targetVoiceAccountId: string;
  from: string;
  did: string | null;
  state: RingState;
  endCause: RingEndCause | null;
  offeredAt: string;
  expiresAt: string;
  claim: { voiceAccountId: string; deviceId: string | null; claimedAt: string; attempt: number } | null;
  joinExpiresAt: string | null;
  connectedAt: string | null;
  reconnectDeadline: string | null;
  reconnects: number;
  push: { sent: number; failed: number; cancelSent: number };
  endedAt: string | null;
  policy: { ringTimeoutSec: number; joinTimeoutSec: number; reconnectSec: number; fallback: 'none' | 'sip'; directPush: boolean };
}

export interface RingPolicy {
  enabled: boolean;
  ringTimeoutSec: number;
  joinTimeoutSec: number;
  reconnectSec: number;
  fallback: 'none' | 'sip';
  directPush: boolean;
  pushTargets: 'voice_account' | 'tenant';
  maxDevicesPerVoiceAccount: number;
}

export interface PushStatusView {
  fcm: { configured: boolean; projectId: string | null; clientEmail: string | null; updatedAt: string | null } | null;
  apns: { configured: boolean; keyId: string | null; teamId: string | null; bundleId: string | null; environment: 'sandbox' | 'production' | null; updatedAt: string | null } | null;
  apnsTopicMismatch?: number;
}

export interface PushResultView {
  deviceId: string;
  ok: boolean;
  status: number | null;
  error: string | null;
  tokenInvalid: boolean;
}
// Phase 10: IVR, AI and translation types and helpers.
export * from './api-voice';
// ------------------------------------------------------------------ Phase 12: monitoring, billing, backup, recovery

export interface MetricValue { key: string; value: number | null; unit: 'ratio' | 'bytes' | 'seconds' | 'ms' | 'pct' | 'count' | 'bool'; status: 'ok' | 'warning' | 'critical' | 'unknown'; labels: Record<string, string> }
export interface MonitoringSummary {
  at: string | null;
  collectedIn: number | null;
  errors: string[];
  metrics: MetricValue[];
  services: { name: string; up: boolean | null }[];
  trunks: { name: string; up: boolean | null; active: number; max: number }[];
  quality: { sampledLegs: number; poorLegs: number; jitterAvgMs: number | null; lossAvgPct: number | null; rttAvgMs: number | null } | null;
  firingAlerts: number;
  maintenance: { active: boolean; kind: string | null; since: string | null };
  metricsEndpoint: { port: number | null; listening: boolean };
}
export interface MetricSeries { range: '1h' | '6h' | '24h' | '7d'; stepSeconds: number; points: { t: string; values: Record<string, number | null> }[] }
export interface CallQualityView {
  id: string; sessionId: string; channelId: string; trunk: string | null; endpoint: string | null; samples: number;
  last: { at: string; jitterMs: number | null; lossPct: number | null; rttMs: number | null } | null;
  worst: { jitterMs: number | null; lossPct: number | null; rttMs: number | null } | null;
  poor: boolean; updatedAt: string;
}
export interface AlertRuleView { id: string; title: string; description: string; unit: MetricValue['unit']; comparator: '>=' | '<=' | '=='; enabled: boolean; notify: boolean; warn: number | null; crit: number | null; forS: number; repeatS: number; updatedAt: string; updatedBy: string }
export interface AlertEventView {
  id: string; ruleId: string; title: string; labels: Record<string, string>; state: 'firing' | 'resolved'; severity: 'warning' | 'critical'; value: number | null; threshold: number | null; summary: string;
  startedAt: string; lastSeenAt: string; resolvedAt: string | null; ackedAt: string | null; notifyState: string; notifications: { at: string; kind: string; result: string; error: string | null }[];
}
export interface AlertSettingsView { emailTo: string | null; effectiveEmailTo: string | null; quietHours: { enabled: boolean; start: string; end: string; tz: string }; criticalBypassQuiet: boolean; maxEmailsPerHour: number; smtpConfigured: boolean }
export interface SmtpView { configured: boolean; host: string | null; port: number | null; security: 'starttls' | 'tls' | null; username: string | null; from: string | null; passwordSet: boolean; allowPrivate: boolean; verifiedAt: string | null }

export interface RateRuleView { id: string; usageKind: string; direction: string; leg: string; prefix: string; unit: string; rateMicros: number; rate: string; connectFeeMicros: number; connectFee: string }
export interface RateCardView {
  id: string; name: string; kind: 'cost' | 'price'; scopeKey: string; scopeLabel: string; currency: string; version: number; state: 'draft' | 'active' | 'retired';
  effectiveFrom: string | null; effectiveTo: string | null; rounding: { incrementS: number; minimumS: number }; rules: RateRuleView[]; notes: string; supersedesId: string | null; createdAt: string; activatedAt: string | null;
}
export interface RatedView { cardId: string; cardVersion: number; ruleId: string; currency: string; billableUnits: number; amountMicros: number; amount: string }
export interface UsageRecordView {
  id: string; kind: string; source: string; occurredAt: string; endedAt: string | null; period: string; appId: string | null; appName: string | null; tenantId: string | null; sessionId: string | null;
  trunk: string | null; endpoint: string | null; direction: string | null; legKind: string | null; numberPrefix: string | null; quantity: number; quantityUnit: string; runtimeSeconds: number | null; cdrBillsec: number | null;
  status: 'provisional' | 'final' | 'unrated' | 'excluded'; flags: string[]; cost: RatedView | null; price: RatedView | null;
}
export interface LedgerEntryView { id: string; usageId: string | null; side: 'cost' | 'price'; entryType: 'charge' | 'reversal' | 'adjustment'; reverses: string | null; appId: string | null; trunk: string | null; kind: string; period: string; currency: string; amountMicros: number; amount: string; units: number; reason: string | null; createdAt: string; createdBy: string }
export interface RatingRunView { at: string; sessions: number; legsCreated: number; cdrMerged: number; cdrOnly: number; snapshots: number; rated: number; unrated: number; durationMs: number; error: string | null }
export interface BillingSummaryView {
  period: string; currencies: string[];
  byApp: { appId: string | null; appName: string; currency: string; priceMicros: number; price: string; costMicros: number; cost: string; marginMicros: number; margin: string }[];
  byTrunk: { trunk: string; currency: string; costMicros: number; cost: string; seconds: number }[];
  counts: { provisional: number; unrated: number; final: number }; lastRun: RatingRunView | null;
}
export interface InvoiceLineView { kind: string; description: string; quantity: number; unit: string; amountMicros: number; amount: string }
export interface InvoicePreviewView {
  appId: string; appName: string; period: string; currency: string; lines: InvoiceLineView[]; subtotalMicros: number; subtotal: string; taxBps: number; taxLabel: string; taxMicros: number; tax: string; totalMicros: number; total: string;
  blockers: { provisional: number; unrated: number }; periodOpen: boolean; existingInvoiceId: string | null; disclaimer: string;
}
export interface InvoiceView extends Omit<InvoicePreviewView, 'blockers' | 'periodOpen' | 'existingInvoiceId'> { id: string; number: string; state: 'issued' | 'void'; issuedAt: string; voidedAt: string | null; voidReason: string | null; ledgerCount: number; ledgerChecksum: string }
export interface ReconciliationView {
  period: string;
  trunks: {
    trunk: string; currency: string; computedCostMicros: number; computedCost: string; statementMicros: number | null; statement: string | null; varianceMicros: number | null; variance: string | null; status: 'open' | 'matched' | 'variance'; note: string;
    counts: { legs: number; final: number; provisional: number; noCdr: number; cdrOnly: number; billsecMismatch: number; unrated: number };
  }[];
  missingUsage: number;
}
export interface BillingSettingsView { defaultCurrency: string; taxBps: number; taxLabel: string; provisionalGraceMin: number; billsecToleranceS: number }

export interface BackupView {
  id: string; kind: 'scheduled' | 'manual' | 'pre_upgrade' | 'pre_restore'; state: 'running' | 'local_ok' | 'failed' | 'pruned' | 'deleted' | 'missing'; includeRecordings: boolean; bytes: number | null; sha256: string | null;
  components: { name: string; bytes: number | null; files: number | null }[]; recipients: { type: string; fingerprint: string }[]; release: string | null; startedAt: string; finishedAt: string | null; error: string | null; requestedBy: string;
  verify: { state: 'never' | 'running' | 'ok' | 'failed'; at: string | null; runId: string | null }; offsite: { state: string; at: string | null; attempts: number; error: string | null; hold?: boolean };
  authenticity?: 'local' | 'verified' | 'unverified';
  progress: { step: string | null; steps: { name: string; state: string; at: string }[] } | null;
}
export interface OwnerKeyView { type: 'passphrase' | 'key'; fingerprint: string; setAt: string }
export interface RestoreRunView {
  id: string; mode: 'drill' | 'restore'; backupId: string; scope: string[]; state: string; preSnapshotId: string | null; drain: { activeAtStart: number; active: number | null; timeoutS: number; forced: boolean | null } | null;
  steps: { name: string; state: string; at: string }[]; result: Record<string, unknown> | null; error: string | null; createdAt: string; finishedAt: string | null;
}
export interface BackupsOverview {
  tools: { age: boolean | null; mongodump: boolean | null }; settings: { schedule: string; includeRecordings: boolean; keepLast: number; keepDays: number; appliedAt: string | null; applied: boolean };
  serverKey: { fingerprint: string }; ownerKey: OwnerKeyView | null; offsite: { configured: boolean; endpoint: string | null; bucket: string | null; prefix: string | null; keepDays: number | null; verifiedAt: string | null; blockedReason: string | null };
  disk: { freeBytes: number | null; totalBytes: number | null }; last: { ok: BackupView | null; verified: BackupView | null; offsite: BackupView | null }; activeRestore: RestoreRunView | null;
}
export interface ManifestView {
  version: string; channel: string; publishedAt: string; minUpgradeFrom: string; disruptive: boolean; restartsAsterisk: boolean; migrations: string[]; irreversibleMigrations: string[]; changelog: string; rollbackNotes: string;
  artifactBytes: number; verifiedAt: string; source: 'url' | 'inbox'; newer: boolean; compatible: boolean; incompatibleReason: string | null;
}
export interface UpdateRunView {
  id: string; kind: 'upgrade' | 'rollback_code' | 'rollback_restore'; fromVersion: string; toVersion: string; state: string; backupId: string | null; steps: { name: string; state: string; at: string; detail: string }[];
  drain: { activeAtStart: number; active: number | null; timeoutS: number; forced: boolean | null } | null; error: string | null; createdAt: string; finishedAt: string | null;
}
export interface UpdatesOverview {
  installed: { version: string; releaseDir: string | null }; releases: { dir: string; version: string; deployedAt: string | null; current: boolean }[]; signingKey: { fingerprint: string } | null;
  settings: { releaseBaseUrl: string | null; channel: 'stable' | 'beta'; applied: boolean }; latest: ManifestView | null; activeRun: UpdateRunView | null; runs: UpdateRunView[]; blocked: string[];
}
export interface RecoveryCheckView { id: string; title: string; status: 'ok' | 'warn' | 'fail' | 'blocked' | 'unknown'; evidence: string; checkedAt: string; attestable: boolean; attestedAt: string | null; attestExpiresAt: string | null; runbook: string }
export interface RecoveryOverview {
  checks: RecoveryCheckView[]; maintenance: { active: boolean; kind: string | null; since: string | null }; lastRestore: RestoreRunView | null;
  firewall: { active: boolean | null; defaultIncoming: string | null; sipRules: number | null; at: string | null } | null; networkRollback: { available: false; reason: string };
}
export interface SipRevisionView { revision: number; createdAt: string; applied: boolean; kept: boolean }
export interface ComplianceSettingsView {
  aiDisclosure: { required: boolean; text: string }; recording: { mode: string; announce: boolean; promptAvailable: boolean };
  retention: { callSessionsDays: number | null; cdrDays: number | null; usageRecordsDays: number | null; paused: boolean };
  fixedRetention: { name: string; days: number; mechanism: 'ttl' | 'sweeper' }[];
}
export interface OptOutView { number: string; scope: 'all' | 'automated'; source: string; appId: string | null; reason: string; createdAt: string; createdBy: string; expiresAt: string | null }
export interface RetentionRunView { id: string; trigger: string; state: string; counts: Record<string, number>; errors: string[]; startedAt: string; finishedAt: string | null }
export interface ComplianceRequestView { id: string; type: 'erasure' | 'export'; subjectMasked: string; state: string; counts: Record<string, number>; error: string | null; createdAt: string; finishedAt: string | null; downloadUrl: string | null }

// ---------------------------------------------------------------------------- WP2: trunk from handoff, DID import, DID routing, channels

export interface HandoffTrunkPreview {
  handoffId: string;
  handoffLabel: string;
  ok: boolean;
  prefill: {
    operator: SipOperatorId;
    authMode: 'ip' | 'register';
    host: string;
    port: number;
    matchCidrs: string[];
    codecs: SipCodec[];
    dtmfMode: 'rfc4733' | 'inband' | 'info';
    maxChannels: number;
    maxCps: number | null;
  } | null;
  refusals: { path: string; message: string }[];
  notes: string[];
  existingTrunks: string[];
}

export type DidImportStatus = 'create' | 'exists_same_trunk' | 'conflict' | 'duplicate_in_file' | 'invalid';
export interface DidImportResult {
  dryRun: boolean;
  applied: boolean;
  created: number;
  wouldCreate: number;
  blocked: boolean;
  counts: Record<string, number>;
  results: { line: number; input: string; number: string | null; status: DidImportStatus; message: string | null; endpoint: string | null }[];
}

export type DidTarget = { kind: 'endpoint'; endpointId: string } | { kind: 'voice_account'; voiceAccountId: string } | { kind: 'ivr'; flowId: string } | { kind: 'reject' };
export interface DidSchedule {
  tz: string;
  weekly: { days: number[]; from: string; to: string }[];
  holidays: string[];
  closedTarget: DidTarget;
}
export interface DidFallback {
  afterSec: number;
  onBusy: DidTarget | null;
  onNoAnswer: DidTarget | null;
  onOffline: DidTarget | null;
}
export interface DidRoutingList {
  mode: 'controlled' | 'direct';
  active: boolean;
  inactiveReason: string | null;
  items: { did: string; schedule: DidSchedule | null; fallback: DidFallback | null; closedNow: boolean; updatedAt: string; updatedBy: string }[];
}

export interface ChannelsView {
  at: string;
  runtimeMode: 'controlled' | 'direct';
  global: { inUse: number; max: number; cpsPerTrunkDefault: number };
  trunks: { id: string; name: string; operator: string; enabled: boolean; inUse: number; inbound: number; outbound: number; reserved: number; limit: number; utilisationPct: number; cps: { limit: number; own: boolean; lastSecond: number } }[];
  apps: { appId: string; name: string; inUse: number; quota: number; utilisationPct: number | null }[];
  notes: string[];
}
