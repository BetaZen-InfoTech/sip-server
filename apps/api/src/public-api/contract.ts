import { z } from 'zod';
import { SCOPES, type Scope } from '../apps/catalog';
import { CallMetadata, CreateCallInput, HangupCallInput } from '../apps/call-requests.service';
import { AI_ROUTES } from './routes-ai'; // Phase 10
import { IVR_ROUTES } from './routes-ivr'; // Phase 10
import { CreateVoiceAccountInput, UpdateVoiceAccountInput } from '../apps/tenancy.service';
import { RegisterDeviceInput, UpdateDeviceTokenInput } from '../rtc/device.service';
import { AnswerCallInput, RejectCallInput } from '../rtc/ring-model';
import { IceServerModel, WEBRTC_ROUTES } from '../rtc/rtc-contract';
import { RTC_HARDENING_ROUTES } from '../rtc/rtc-hardening-contract';
import { BILLING_ROUTES } from './billing-contract';
import { BIZENLY_ROUTES } from './bizenly-contract'; // Phase 11 (B)
import { BIZENLY_INT_ROUTES } from './bizenly-int-contract'; // 0.9.0 /v1/integrations/bizenly/*
import { CALL_CONTROL_ROUTES } from './routes-call-control'; // 0.9.0 common call control and recordings
import { META_ROUTES } from './meta-contract'; // Phase 11 (A)
import { COMPLIANCE_ROUTES } from './compliance-contract';

/**
 * The /v1 contract: every schema the controllers parse with, and one registry of routes. The scope a
 * route requires is read from this registry by the `@Route` decorator, so the documented scope and the
 * enforced scope cannot diverge. OpenAPI (openapi.ts) and the SDK types are generated from it.
 */

// ---------------------------------------------------------------------------- error codes

export const ERROR_CODES = [
  'invalid_json',
  'unauthenticated',
  'invalid_token',
  'insufficient_scope',
  'tenant_disabled',
  'tenant_not_mapped',
  'outbound_not_allowed',
  'destination_not_allowed',
  'not_found',
  'voice_account_not_ready',
  'voice_account_disabled',
  'call_state_changed',
  'endpoint_offline',
  'outbound_blocked',
  'extension_range_missing',
  'extension_range_exhausted',
  'idempotency_in_progress',
  'in_use',
  'conflict',
  'payload_too_large',
  'validation_failed',
  'idempotency_key_reused',
  'mode_not_supported',
  'rate_limited',
  'call_rate_limited',
  'concurrency_limit',
  'quota_exceeded',
  'runtime_unavailable',
  'already_answered',
  'ring_not_active',
  'device_revoked',
  'not_eligible',
  'webrtc_unavailable',
  // Phase 10
  'graph_invalid',
  'draft_conflict',
  'flow_not_published',
  'prompt_missing',
  'target_not_allowed',
  'ai_disabled',
  'ai_budget_exceeded',
  'ai_capacity',
  'mode_conflict',
  'capability_not_supported',
  'provider_key_missing',
  'provider_not_allowed',
  'compliance_ack_required',
  'transcript_not_available',
  'media_unavailable',
  'destination_opted_out',
  'disclosure_not_approved',
  'fraud_blocked',
  'spend_cap_reached',
  // Phase 11
  'binding_required',
  'binding_mismatch',
  'binding_not_allowed',
  'workstation_not_mapped',
  'agency_not_mapped',
  'storefront_not_mapped',
  'provisioning_not_allowed',
  'qr_session_not_supported',
  'app_not_eligible',
  'meta_not_ready',
  'meta_api_error',
  'whatsapp_permission_required',
  'permission_request_limited',
  'business_initiated_unavailable',
  'opted_out',
  // 0.9.0 Bizenly deep integration (design D13)
  'version_conflict',
  'field_not_writable',
  'workstation_decommissioned',
  'workstation_not_active',
  'did_not_available',
  'did_not_eligible',
  'did_busy',
  'did_not_assigned',
  'reservation_expired',
  'entitlement_exceeded',
  'self_service_disabled',
  'capacity_exceeded',
  'cursor_expired',
  'ip_not_allowed',
  'webhook_host_not_allowed',
  'operation_not_found',
  'integration_version_unsupported',
  // 0.9.0 common call control and recordings
  'recording_disabled',
  'recording_unreadable',
  'consent_prompt_missing',
  'insufficient_storage',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

// ---------------------------------------------------------------------------- query schemas

const limit = z.coerce.number().int().min(1).max(200).default(50);
export const ListQuery = z.object({ cursor: z.string().max(400).optional(), limit });
export type ListQuery = z.infer<typeof ListQuery>;

export const ListVoiceAccountsQuery = ListQuery.extend({
  tenantId: z.string().uuid().optional(),
  workstationId: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/).optional(), // Phase 11
  state: z.enum(['pending_apply', 'active', 'disabled']).optional(),
});
export const ListDevicesQuery = ListQuery.extend({ voiceAccountId: z.string().uuid().optional(), state: z.enum(['active', 'revoked']).optional() });
export const ListDidsQuery = ListQuery.extend({ tenantId: z.string().uuid().optional() });
const isoDate = z.string().datetime({ offset: true });
export const ListCallsQuery = ListQuery.extend({
  state: z.enum(['active', 'ended']).optional(),
  tenantId: z.string().uuid().optional(),
  voiceAccountId: z.string().uuid().optional(),
  direction: z.enum(['inbound', 'outbound', 'internal']).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});
export const UsageQuery = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });
export const IdParam = z.object({ id: z.string().uuid() });

// ---------------------------------------------------------------------------- models (named: they become components.schemas)

const uuid = z.string().uuid();
const stamp = z.string().datetime({ offset: true });

export const TenantModel = z
  .object({ id: uuid, name: z.string(), externalRef: z.string(), agencyId: z.string().nullable(), status: z.enum(['active', 'disabled']), usable: z.boolean() })
  .meta({ id: 'Tenant', description: 'A business unit of the application. `usable` is false when it is disabled or its externalRef left the application mapping.' });

export const VoiceAccountModel = z
  .object({
    id: uuid,
    tenantId: uuid,
    externalRef: z.string().nullable(),
    displayName: z.string(),
    state: z.enum(['pending_apply', 'active', 'disabled']),
    credentialsPending: z.boolean(),
    enabled: z.boolean(),
    sip: z.object({ username: z.string(), extension: z.string() }),
    webrtc: z.boolean().describe('The endpoint speaks WebRTC (DTLS-SRTP, ICE) over WSS.'),
    dtmfMode: z.enum(['rfc4733', 'inband', 'info', 'auto']).describe('DTMF transport of the SIP endpoint. WebRTC accounts are always rfc4733.'),
    incomingMode: z.enum(['sip', 'claim']).describe('`sip` rings the account\'s SIP contacts; `claim` offers incoming calls to devices (see answerCall).'),
    agencyId: z.string().nullable().describe('Bizenly agency of the tenant, copied when the account was created.'),
    workstationId: z.string().nullable().describe('Bizenly workstation of the tenant, copied when the account was created.'),
    outbound: z.object({ callerId: z.string(), allowedPrefixes: z.array(z.string()) }).nullable(),
    createdAt: stamp,
    updatedAt: stamp,
  })
  .meta({ id: 'VoiceAccount', description: 'A SIP account for one agent. It works once `state` is `active` (the owner applied the SIP configuration).' });

export const VoiceAccountCreatedModel = z
  .object({
    voiceAccount: VoiceAccountModel,
    sip: z.object({
      username: z.string(),
      password: z.string().nullable().describe('Shown once. Null when an idempotent replay cannot show it again; call rotate then.'),
      domain: z.string().nullable(),
      port: z.number().int(),
      transports: z.array(z.string()),
      wssUrl: z.string().nullable().describe('WebSocket URL for WebRTC clients; null when the account is not WebRTC or WebRTC is not available.'),
    }),
    notice: z.string(),
    secretRedacted: z.boolean().optional(),
  })
  .meta({ id: 'VoiceAccountCreated' });

export const DidModel = z
  .object({ number: z.string(), tenantId: uuid.nullable(), label: z.string(), inboundVoiceAccountId: uuid.nullable(), usableAsCallerId: z.boolean() })
  .meta({ id: 'Did', description: 'A number allocated to the application.' });

export const CallModel = z
  .object({
    id: uuid,
    state: z.enum(['originating', 'created', 'routing', 'ringing', 'answered', 'active', 'held', 'transferring', 'conference', 'completed', 'failed', 'canceled']),
    direction: z.enum(['inbound', 'outbound', 'internal']),
    from: z.string(),
    to: z.string(),
    did: z.string().nullable(),
    tenantId: uuid.nullable(),
    voiceAccountId: uuid.nullable(),
    createdAt: stamp,
    ringingAt: stamp.nullable(),
    answeredAt: stamp.nullable(),
    endedAt: stamp.nullable(),
    talkSeconds: z.number().int().nullable(),
    endReason: z.string().nullable(),
    metadata: z.record(z.string(), z.string()),
    channel: z.enum(['voice', 'whatsapp']).describe('`whatsapp` for calls over an official Meta WhatsApp Business Calling connection.'),
    whatsapp: z.object({ connectionId: uuid, phoneNumberId: z.string(), callId: z.string().nullable() }).nullable(),
  })
  .meta({ id: 'Call', description: 'A call as the application sees it (also the `data` of call webhook events).' });

const usageFields = {
  apiRequests: z.number().int(),
  apiRateLimited: z.number().int(),
  callsInbound: z.number().int(),
  callsOutbound: z.number().int(),
  callsInternal: z.number().int(),
  callsAnswered: z.number().int(),
  callsMissed: z.number().int(),
  callsFailed: z.number().int(),
  talkSeconds: z.number().int(),
  originateRequests: z.number().int(),
  originateRefused: z.number().int(),
  originateFailed: z.number().int(),
  webhookDelivered: z.number().int(),
  webhookFailedAttempts: z.number().int(),
  webhookDead: z.number().int(),
  wsEventsSent: z.number().int(),
};
export const UsageDayModel = z.object({ day: z.string(), ...usageFields }).meta({ id: 'UsageDay', description: 'Counts for one UTC day. Request counters may lag by up to 10 s.' });
export const UsageTotalsModel = z.object(usageFields).meta({ id: 'UsageTotals' });

export const ErrorModel = z
  .object({ error: z.object({ code: z.enum(ERROR_CODES), message: z.string() }).catchall(z.unknown()), requestId: z.string().optional() })
  .meta({ id: 'ErrorEnvelope', description: 'Every failure uses this envelope.' });

const page = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), nextCursor: z.string().nullable() });

export const MeModel = z
  .object({
    application: z.object({ id: uuid, name: z.string(), kind: z.string(), status: z.string(), mapping: z.record(z.string(), z.unknown()) }),
    scopes: z.array(z.string()),
    binding: z.object({ agencyId: z.string().nullable(), workstationId: z.string().nullable(), tenantId: uuid.nullable(), voiceAccountId: uuid.nullable() }).nullable().describe('The agency, workstation (tenant) or voice account this token is limited to; null = the whole application.'),
    profile: z.object({ requireBinding: z.enum(['none', 'workstation']) }).nullable().describe('Bizenly profile of the application; null for other applications.'),
    limits: z.object({
      maxVoiceAccounts: z.number().int(),
      maxConcurrentCalls: z.number().int(),
      callsPerMinute: z.number().int(),
      requestsPerMinute: z.number().int(),
      allowOutbound: z.boolean(),
      allowedPrefixes: z.array(z.string()),
      ring: z.object({
        enabled: z.boolean(),
        ringTimeoutSec: z.number().int(),
        joinTimeoutSec: z.number().int(),
        reconnectSec: z.number().int(),
        fallback: z.enum(['none', 'sip']),
        directPush: z.boolean(),
        pushTargets: z.enum(['voice_account', 'tenant']),
        maxDevicesPerVoiceAccount: z.number().int(),
      }),
    }),
  })
  .meta({ id: 'Me' });

export const ChannelsUsageModel = z
  .object({
    activeCalls: z.number().int(),
    originating: z.number().int(),
    maxConcurrentCalls: z.number().int(),
    callsPerMinute: z.number().int(),
    voiceAccounts: z.object({ count: z.number().int(), max: z.number().int() }),
  })
  .meta({ id: 'ChannelsUsage' });

export const DeviceModel = z
  .object({
    id: uuid,
    voiceAccountId: uuid,
    tenantId: uuid,
    installationId: z.string(),
    platform: z.enum(['android', 'ios', 'web']),
    label: z.string().nullable(),
    appVersion: z.string().nullable(),
    push: z.object({ kind: z.enum(['fcm', 'apns_voip', 'none']), environment: z.enum(['sandbox', 'production']).nullable(), tokenSuffix: z.string().nullable() }),
    state: z.enum(['active', 'revoked']),
    revokedAt: stamp.nullable(),
    lastSeenAt: stamp,
    createdAt: stamp,
    updatedAt: stamp,
  })
  .meta({ id: 'Device', description: 'A phone or browser of a voice account. The push token is stored encrypted and only its last characters are shown.' });

export const MediaSessionModel = z
  .object({
    callId: uuid,
    state: z.enum(['claimed', 'connected', 'reconnecting']),
    join: z.object({ token: z.string(), header: z.literal('X-BZ-Join'), extension: z.literal('bzjoin'), expiresAt: stamp }),
    sip: z.object({ wssUrl: z.string().nullable(), domain: z.string(), username: z.string(), extension: z.string(), certificateTrusted: z.boolean() }),
    wsTicket: z.object({ ticket: z.string(), url: z.string(), expiresAt: z.string().datetime({ offset: true }), ttlSeconds: z.number().int() }).optional().describe('Single-use WebSocket ticket (about a minute). Connect to `wsTicket.url`; `sip.wssUrl` alone is refused. Rejoin returns a fresh one.'),
    iceServers: z.array(IceServerModel),
    iceTransportPolicy: z.enum(['all', 'relay']),
    credentialsExpireAt: stamp,
  })
  .meta({ id: 'MediaSession', description: 'For the claiming device only. `join.token` is single use and expires at `join.expiresAt`; never log or store it. The device sends a SIP INVITE to `extension` with the header `header: <token>`.' });

export const RingSessionModel = z
  .object({
    callId: uuid,
    state: z.enum(['ringing', 'claimed', 'connected', 'reconnecting', 'completed', 'missed', 'cancelled', 'fallback', 'failed']),
    endCause: z.string().nullable(),
    offeredAt: stamp,
    expiresAt: stamp,
    targetVoiceAccountId: uuid,
    claim: z.object({ voiceAccountId: uuid, deviceId: uuid.nullable(), claimedAt: stamp }).nullable(),
    joinExpiresAt: stamp.nullable(),
    connectedAt: stamp.nullable(),
    reconnectDeadline: stamp.nullable(),
  })
  .meta({ id: 'RingSession', description: 'The offer of an incoming call to the application\'s devices.' });

export const WebhookListModel = z.object({ webhooks: z.array(z.object({ id: uuid, url: z.string(), events: z.array(z.string()), enabled: z.boolean() })) });

export { AnswerCallInput, CallMetadata, CreateCallInput, CreateVoiceAccountInput, HangupCallInput, RegisterDeviceInput, RejectCallInput, UpdateDeviceTokenInput, UpdateVoiceAccountInput };
export const EmptyBody = z.object({}).strict();
export const OkModel = z.object({ ok: z.literal(true) });
export const CreatedCallModel = z.object({ callId: uuid, status: z.literal('originating') });

// ---------------------------------------------------------------------------- the route registry

export interface RouteSpec {
  operationId: string;
  method: 'get' | 'post' | 'patch';
  /** Path below /v1, Nest style (`voice-accounts/:id`). */
  path: string;
  scope: Scope | null;
  summary: string;
  description?: string;
  tag: string;
  query?: z.ZodType;
  params?: z.ZodType;
  body?: z.ZodType;
  response: { status: number; schema: z.ZodType; contentType?: string };
  errors: ErrorCode[];
  idempotent: boolean;
}

const COMMON: ErrorCode[] = ['invalid_token', 'insufficient_scope', 'rate_limited'];

export const ROUTES: readonly RouteSpec[] = [
  {
    operationId: 'health',
    method: 'get',
    path: 'health',
    scope: null,
    summary: 'Liveness probe',
    tag: 'Meta',
    response: { status: 200, schema: z.object({ status: z.literal('ok') }) },
    errors: [],
    idempotent: false,
  },
  {
    operationId: 'token',
    method: 'post',
    path: 'auth/token',
    scope: null,
    summary: 'OAuth 2.0 client credentials token',
    description:
      'Credentials in HTTP Basic or in the body (JSON or form). Errors use the OAuth error format `{error, error_description}`. Optional `tenant_id`, `workstation_id`, `agency_id`, `voice_account_id` and `storefront_host` bind the token to that part of the application; a token cannot be widened afterwards. A refused binding answers 400 `invalid_target`.',
    tag: 'Auth',
    body: z.object({
      grant_type: z.literal('client_credentials'),
      client_id: z.string().optional(),
      client_secret: z.string().optional(),
      scope: z.string().optional(),
      tenant_id: z.string().uuid().optional(),
      workstation_id: z.string().optional(),
      agency_id: z.string().optional(),
      voice_account_id: z.string().uuid().optional(),
      storefront_host: z.string().optional(),
    }),
    response: {
      status: 200,
      schema: z.object({
        access_token: z.string(),
        token_type: z.literal('Bearer'),
        expires_in: z.number().int(),
        scope: z.string(),
        binding: z.object({ agencyId: z.string().nullable(), workstationId: z.string().nullable(), tenantId: z.string().nullable(), voiceAccountId: z.string().nullable() }).nullable(),
      }),
    },
    errors: ['rate_limited'],
    idempotent: false,
  },
  {
    operationId: 'me',
    method: 'get',
    path: 'me',
    scope: null,
    summary: 'The authenticated application, its scopes and limits',
    tag: 'Meta',
    response: { status: 200, schema: MeModel },
    errors: ['invalid_token', 'rate_limited'],
    idempotent: false,
  },
  {
    operationId: 'openapi',
    method: 'get',
    path: 'openapi.json',
    scope: null,
    summary: 'This document',
    tag: 'Meta',
    response: { status: 200, schema: z.record(z.string(), z.unknown()) },
    errors: [],
    idempotent: false,
  },
  {
    operationId: 'listTenants',
    method: 'get',
    path: 'tenants',
    scope: 'tenants:read',
    summary: 'List the application\'s tenants',
    tag: 'Tenants',
    query: ListQuery,
    response: { status: 200, schema: page(TenantModel) },
    errors: [...COMMON, 'validation_failed'],
    idempotent: false,
  },
  {
    operationId: 'getTenant',
    method: 'get',
    path: 'tenants/:id',
    scope: 'tenants:read',
    summary: 'Get one tenant',
    tag: 'Tenants',
    params: IdParam,
    response: { status: 200, schema: TenantModel },
    errors: [...COMMON, 'not_found'],
    idempotent: false,
  },
  {
    operationId: 'listVoiceAccounts',
    method: 'get',
    path: 'voice-accounts',
    scope: 'sip:endpoints',
    summary: 'List voice accounts',
    tag: 'Voice accounts',
    query: ListVoiceAccountsQuery,
    response: { status: 200, schema: page(VoiceAccountModel) },
    errors: [...COMMON, 'validation_failed'],
    idempotent: false,
  },
  {
    operationId: 'createVoiceAccount',
    method: 'post',
    path: 'voice-accounts',
    scope: 'sip:endpoints',
    summary: 'Create a voice account',
    description: 'Returns the SIP password once. The account is `pending_apply` until the owner applies the SIP configuration (or auto-apply does).',
    tag: 'Voice accounts',
    body: CreateVoiceAccountInput,
    response: { status: 201, schema: VoiceAccountCreatedModel },
    errors: [...COMMON, 'validation_failed', 'not_found', 'tenant_disabled', 'tenant_not_mapped', 'quota_exceeded', 'extension_range_missing', 'extension_range_exhausted', 'outbound_not_allowed', 'idempotency_key_reused', 'idempotency_in_progress', 'conflict'],
    idempotent: true,
  },
  {
    operationId: 'getVoiceAccount',
    method: 'get',
    path: 'voice-accounts/:id',
    scope: 'sip:endpoints',
    summary: 'Get one voice account',
    tag: 'Voice accounts',
    params: IdParam,
    response: { status: 200, schema: VoiceAccountModel },
    errors: [...COMMON, 'not_found'],
    idempotent: false,
  },
  {
    operationId: 'updateVoiceAccount',
    method: 'patch',
    path: 'voice-accounts/:id',
    scope: 'sip:endpoints',
    summary: 'Rename a voice account or set its own reference',
    tag: 'Voice accounts',
    params: IdParam,
    body: UpdateVoiceAccountInput,
    response: { status: 200, schema: VoiceAccountModel },
    errors: [...COMMON, 'not_found', 'validation_failed', 'conflict'],
    idempotent: false,
  },
  {
    operationId: 'rotateVoiceAccount',
    method: 'post',
    path: 'voice-accounts/:id/rotate',
    scope: 'sip:endpoints',
    summary: 'Rotate the SIP password',
    description: 'Returns the new password once. Limited to 10 rotations per account per UTC day. The old password works until the owner applies the configuration.',
    tag: 'Voice accounts',
    params: IdParam,
    body: EmptyBody,
    response: { status: 200, schema: VoiceAccountCreatedModel },
    errors: [...COMMON, 'not_found', 'quota_exceeded', 'idempotency_key_reused', 'idempotency_in_progress'],
    idempotent: true,
  },
  {
    operationId: 'disableVoiceAccount',
    method: 'post',
    path: 'voice-accounts/:id/disable',
    scope: 'sip:endpoints',
    summary: 'Disable a voice account',
    tag: 'Voice accounts',
    params: IdParam,
    body: EmptyBody,
    response: { status: 200, schema: VoiceAccountModel },
    errors: [...COMMON, 'not_found', 'idempotency_key_reused', 'idempotency_in_progress'],
    idempotent: true,
  },
  {
    operationId: 'enableVoiceAccount',
    method: 'post',
    path: 'voice-accounts/:id/enable',
    scope: 'sip:endpoints',
    summary: 'Enable a voice account',
    tag: 'Voice accounts',
    params: IdParam,
    body: EmptyBody,
    response: { status: 200, schema: VoiceAccountModel },
    errors: [...COMMON, 'not_found', 'tenant_disabled', 'tenant_not_mapped', 'idempotency_key_reused', 'idempotency_in_progress'],
    idempotent: true,
  },
  {
    operationId: 'listDids',
    method: 'get',
    path: 'dids',
    scope: 'numbers:read',
    summary: 'List the numbers allocated to the application',
    tag: 'Numbers',
    query: ListDidsQuery,
    response: { status: 200, schema: page(DidModel) },
    errors: [...COMMON, 'validation_failed'],
    idempotent: false,
  },
  {
    operationId: 'listCalls',
    method: 'get',
    path: 'calls',
    scope: 'calls:read',
    summary: 'List calls (newest first)',
    tag: 'Calls',
    query: ListCallsQuery,
    response: { status: 200, schema: page(CallModel) },
    errors: [...COMMON, 'validation_failed'],
    idempotent: false,
  },
  {
    operationId: 'activeCalls',
    method: 'get',
    path: 'calls/active',
    scope: 'calls:read',
    summary: 'Calls in progress, including calls still originating',
    tag: 'Calls',
    response: { status: 200, schema: z.object({ items: z.array(CallModel) }) },
    errors: COMMON,
    idempotent: false,
  },
  {
    operationId: 'getCall',
    method: 'get',
    path: 'calls/:id',
    scope: 'calls:read',
    summary: 'Get one call',
    tag: 'Calls',
    params: IdParam,
    response: { status: 200, schema: CallModel },
    errors: [...COMMON, 'not_found'],
    idempotent: false,
  },
  {
    operationId: 'createCall',
    method: 'post',
    path: 'calls',
    scope: 'calls:write',
    summary: 'Originate a call from a voice account',
    description:
      'Rings the voice account first (`agent_first`), then connects the destination. Returns 202 with the final call id. Internal destinations must be voice accounts of the same application; external ones are E.164 and need the outbound policy.',
    tag: 'Calls',
    body: CreateCallInput,
    response: { status: 202, schema: CreatedCallModel },
    errors: [
      ...COMMON,
      'validation_failed',
      'not_found',
      'tenant_disabled',
      'tenant_not_mapped',
      'voice_account_not_ready',
      'voice_account_disabled',
      'outbound_not_allowed',
      'destination_not_allowed',
      'fraud_blocked',
      'spend_cap_reached',
      'outbound_blocked',
      'endpoint_offline',
      'call_rate_limited',
      'concurrency_limit',
      'mode_not_supported',
      'runtime_unavailable',
      'idempotency_key_reused',
      'idempotency_in_progress',
    ],
    idempotent: true,
  },
  {
    operationId: 'hangupCall',
    method: 'post',
    path: 'calls/:id/hangup',
    scope: 'calls:control',
    summary: 'Hang up a call',
    tag: 'Calls',
    params: IdParam,
    body: HangupCallInput,
    response: { status: 200, schema: OkModel },
    errors: [...COMMON, 'not_found', 'call_state_changed', 'runtime_unavailable', 'idempotency_key_reused', 'idempotency_in_progress'],
    idempotent: true,
  },
  {
    operationId: 'usage',
    method: 'get',
    path: 'usage',
    scope: 'usage:read',
    summary: 'Daily usage counters',
    description: 'At most 92 days; the default is the last 7. Counts only; billing amounts come later.',
    tag: 'Usage',
    query: UsageQuery,
    response: { status: 200, schema: z.object({ from: z.string(), to: z.string(), items: z.array(UsageDayModel), totals: UsageTotalsModel }) },
    errors: [...COMMON, 'validation_failed'],
    idempotent: false,
  },
  {
    operationId: 'channelsUsage',
    method: 'get',
    path: 'channels/usage',
    scope: 'usage:read',
    summary: 'Live channel usage and quotas',
    tag: 'Usage',
    response: { status: 200, schema: ChannelsUsageModel },
    errors: COMMON,
    idempotent: false,
  },
  {
    operationId: 'listWebhooks',
    method: 'get',
    path: 'webhooks',
    scope: 'webhooks:manage',
    summary: 'The application\'s webhook endpoints (read only; the owner manages them)',
    tag: 'Webhooks',
    response: { status: 200, schema: WebhookListModel },
    errors: COMMON,
    idempotent: false,
  },
  ...WEBRTC_ROUTES,
  ...RTC_HARDENING_ROUTES,
  {
    operationId: 'registerDevice',
    method: 'post',
    path: 'devices/register',
    scope: 'devices:write',
    summary: 'Register (or update) a phone or browser of a voice account',
    description:
      '`installationId` is stable per app installation: registering it again updates the device (and may move it to another voice account of the application). The push token is stored encrypted and never returned.',
    tag: 'Devices',
    body: RegisterDeviceInput,
    response: { status: 200, schema: z.object({ device: DeviceModel, created: z.boolean() }) },
    errors: [...COMMON, 'validation_failed', 'not_found', 'tenant_disabled', 'tenant_not_mapped', 'quota_exceeded', 'conflict', 'idempotency_key_reused', 'idempotency_in_progress'],
    idempotent: true,
  },
  {
    operationId: 'listDevices',
    method: 'get',
    path: 'devices',
    scope: 'devices:write',
    summary: 'List the application\'s devices',
    tag: 'Devices',
    query: ListDevicesQuery,
    response: { status: 200, schema: page(DeviceModel) },
    errors: [...COMMON, 'validation_failed'],
    idempotent: false,
  },
  {
    operationId: 'getDevice',
    method: 'get',
    path: 'devices/:id',
    scope: 'devices:write',
    summary: 'Get one device',
    tag: 'Devices',
    params: IdParam,
    response: { status: 200, schema: DeviceModel },
    errors: [...COMMON, 'not_found'],
    idempotent: false,
  },
  {
    operationId: 'updateDeviceToken',
    method: 'post',
    path: 'devices/:id/token',
    scope: 'devices:write',
    summary: 'Replace the push token of a device',
    tag: 'Devices',
    params: IdParam,
    body: UpdateDeviceTokenInput,
    response: { status: 200, schema: DeviceModel },
    errors: [...COMMON, 'not_found', 'validation_failed', 'device_revoked', 'idempotency_key_reused', 'idempotency_in_progress'],
    idempotent: true,
  },
  {
    operationId: 'revokeDevice',
    method: 'post',
    path: 'devices/:id/revoke',
    scope: 'devices:write',
    summary: 'Revoke a device (logout)',
    description: 'The push token is deleted at once and the device can no longer answer calls. Revoking twice is fine.',
    tag: 'Devices',
    params: IdParam,
    body: EmptyBody,
    response: { status: 200, schema: DeviceModel },
    errors: [...COMMON, 'not_found', 'idempotency_key_reused', 'idempotency_in_progress'],
    idempotent: true,
  },
  {
    operationId: 'answerCall',
    method: 'post',
    path: 'calls/:id/answer',
    scope: 'calls:control',
    summary: 'Answer an incoming call offered to the application (first answer wins)',
    description:
      'Only for calls of voice accounts in `claim` mode. Exactly one claim wins: the others get 409 `already_answered`. The winner receives a single-use join token and (when WebRTC is available) TURN credentials. Repeating the request as the same claimant before the device joined returns a new token and invalidates the old one. The response contains secrets: it is never stored by idempotency and must not be logged.',
    tag: 'Calls',
    params: IdParam,
    body: AnswerCallInput,
    response: { status: 200, schema: MediaSessionModel },
    errors: [...COMMON, 'validation_failed', 'not_found', 'tenant_disabled', 'tenant_not_mapped', 'voice_account_disabled', 'voice_account_not_ready', 'not_eligible', 'device_revoked', 'already_answered', 'ring_not_active', 'runtime_unavailable'],
    idempotent: false,
  },
  {
    operationId: 'rejectCall',
    method: 'post',
    path: 'calls/:id/reject',
    scope: 'calls:control',
    summary: 'Decline an incoming call offered to the application',
    description: 'Ends the offer: the call is dialled to the voice account\'s SIP contacts when the owner enabled the `sip` fallback, otherwise the caller hears busy or rejected.',
    tag: 'Calls',
    params: IdParam,
    body: RejectCallInput,
    response: { status: 200, schema: OkModel },
    errors: [...COMMON, 'validation_failed', 'not_found', 'already_answered', 'ring_not_active', 'runtime_unavailable', 'idempotency_key_reused', 'idempotency_in_progress'],
    idempotent: true,
  },
  {
    operationId: 'rejoinCall',
    method: 'post',
    path: 'calls/:id/rejoin',
    scope: 'calls:control',
    summary: 'Get a new join token after the answering device lost its connection',
    description: 'Only the voice account that answered may rejoin, at most 5 times per call, and only while the call is connected or reconnecting. The new connection replaces the old one. The response contains secrets: never stored, never logged.',
    tag: 'Calls',
    params: IdParam,
    body: AnswerCallInput,
    response: { status: 200, schema: MediaSessionModel },
    errors: [...COMMON, 'validation_failed', 'not_found', 'not_eligible', 'device_revoked', 'ring_not_active', 'already_answered', 'conflict', 'runtime_unavailable'],
    idempotent: false,
  },
  {
    operationId: 'getCallRing',
    method: 'get',
    path: 'calls/:id/ring',
    scope: 'calls:read',
    summary: 'The ring session of an incoming call',
    tag: 'Calls',
    params: IdParam,
    response: { status: 200, schema: RingSessionModel },
    errors: [...COMMON, 'not_found'],
    idempotent: false,
  },
  // Phase 10
  ...IVR_ROUTES,
  ...AI_ROUTES,
  // Phase 12: usage charges and statements (billing:read).
  ...BILLING_ROUTES,
  ...COMPLIANCE_ROUTES,
  // Phase 11
  ...META_ROUTES,
  ...BIZENLY_ROUTES,
  ...BIZENLY_INT_ROUTES,
  ...CALL_CONTROL_ROUTES,
];

const BY_ID = new Map<string, RouteSpec>(ROUTES.map((r) => [r.operationId, r]));
export function routeSpec(operationId: string): RouteSpec {
  const r = BY_ID.get(operationId);
  if (!r) throw new Error(`unknown operation ${operationId}`);
  return r;
}

/** The WebSocket stream, documented under `x-websocket` in the OpenAPI document (implemented by the events module). */
export const WEBSOCKET_SPEC = {
  path: '/v1/events',
  scope: 'events:read' as Scope,
  query: { cursor: 'last processed sequence (integer, optional)', types: 'comma separated event names, `*` suffix wildcards allowed (optional)' },
  auth: 'Authorization: Bearer <token>, or the subprotocol list ["bz.events.v1", "bz.bearer.<token>"] for clients that cannot set headers',
  frames: {
    ready: { type: 'ready', latestSequence: 'integer', oldestSequence: 'integer', resumedFrom: 'integer | null' },
    event: { type: 'event', sequence: 'integer', event: 'EventEnvelope (same JSON as a webhook body)' },
    heartbeat: { type: 'heartbeat', at: 'ISO time', latestSequence: 'integer' },
    resync_required: { type: 'resync_required', oldestSequence: 'integer' },
  },
  closeCodes: { 1001: 'server shutdown', 1009: 'message too big', 4400: 'invalid cursor', 4401: 'token invalid or expired', 4409: 'resync required', 4429: 'consumer too slow' },
};

export const ALL_SCOPES = SCOPES;
