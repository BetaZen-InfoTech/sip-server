import { z } from 'zod';
import type { ErrorCode, RouteSpec } from './contract';
import { AppRouteInput, CreateWhatsAppCallInput, ProvisionMetaInput, PermissionRequestInput, RelayWebhookInput, WaIdParam, META_STATES } from '../integrations/meta/model';
import type { Scope } from '../apps/catalog';

/**
 * /v1 routes of official Meta WhatsApp Business Calling (Phase 11, ADR-52..54). Type-only import from
 * contract.ts (contract.ts spreads META_ROUTES into ROUTES). The Meta webhook itself
 * (/v1/integrations/meta/webhook/:hookKey) is called by Meta, not by applications, and is not in this registry.
 */
const uuid = z.string().uuid();
const stamp = z.string().datetime({ offset: true });
const COMMON: ErrorCode[] = ['invalid_token', 'insufficient_scope', 'rate_limited'];
const whatsappScope = 'whatsapp:permissions' as Scope;

const RouteModel = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('voice_account'), voiceAccountId: uuid }),
  z.object({ kind: z.literal('ivr'), flowId: uuid }),
  z.object({ kind: z.literal('ai_agent'), agentId: uuid }),
]);

export const MetaConnectionModel = z
  .object({
    id: uuid,
    phoneNumberId: z.string(),
    wabaId: z.string(),
    businessNumber: z.string(),
    tenantId: uuid.nullable(),
    state: z.enum(META_STATES as unknown as [string, ...string[]]),
    blockers: z.array(z.string()).describe('Why the connection is not (yet) usable: facts only, e.g. `credentials_missing`, `tls_not_ready`.'),
    callingDirection: z.enum(['inbound', 'outbound', 'both']),
    outboundEnabled: z.boolean(),
    route: RouteModel,
  })
  .meta({ id: 'MetaConnection', description: 'A WhatsApp Business Calling connection of the application (official Meta Cloud API). The owner enters the Meta credentials; the application never sees them.' });

export const MetaPermissionModel = z
  .object({
    waId: z.string(),
    status: z.enum(['no_permission', 'temporary', 'permanent', 'rejected', 'revoked', 'expired']),
    expiresAt: stamp.nullable(),
    source: z.string(),
    responseSource: z.string().nullable(),
    consecutiveUnanswered: z.number().int(),
    eventAt: stamp,
    updatedAt: stamp,
  })
  .meta({ id: 'WhatsAppCallPermission', description: 'The call permission a WhatsApp user gave to the business number, as last reported by Meta.' });

export const MetaConnectionIdParams = z.object({ id: uuid });
export const MetaPermissionParams = z.object({ id: uuid, waId: WaIdParam });
export const MetaListQuery = z.object({});

const common = (...extra: ErrorCode[]): ErrorCode[] => [...COMMON, ...extra];

export const META_ROUTES: readonly RouteSpec[] = [
  {
    operationId: 'provisionMeta',
    method: 'post',
    path: 'integrations/meta/connections',
    scope: 'meta:provision',
    summary: 'Request a WhatsApp calling connection',
    description:
      'Creates (or returns, per phone number id) the connection record and its SIP trunk in the pending state. Nothing is configured at Meta: the owner enters the Meta access token and app secret, then checks, configures SIP and activates it in the admin panel. `ownerActionsRequired` lists what is still open. WAapi applications must use the official Cloud API (a QR-linked session answers 409 `qr_session_not_supported`).',
    tag: 'WhatsApp',
    body: ProvisionMetaInput,
    response: { status: 200, schema: z.object({ connection: MetaConnectionModel, created: z.boolean(), ownerActionsRequired: z.array(z.string()) }) },
    errors: common('validation_failed', 'conflict', 'qr_session_not_supported', 'app_not_eligible', 'tenant_disabled', 'tenant_not_mapped', 'not_found', 'binding_not_allowed', 'binding_mismatch', 'idempotency_key_reused', 'idempotency_in_progress'),
    idempotent: true,
  },
  {
    operationId: 'listMetaConnections',
    method: 'get',
    path: 'integrations/meta/connections',
    scope: 'meta:provision',
    summary: 'List WhatsApp calling connections',
    tag: 'WhatsApp',
    query: MetaListQuery,
    response: { status: 200, schema: z.object({ items: z.array(MetaConnectionModel) }) },
    errors: common(),
    idempotent: false,
  },
  {
    operationId: 'getMetaConnection',
    method: 'get',
    path: 'integrations/meta/connections/:id',
    scope: 'meta:provision',
    summary: 'Get a WhatsApp calling connection',
    tag: 'WhatsApp',
    params: MetaConnectionIdParams,
    response: { status: 200, schema: MetaConnectionModel },
    errors: common('not_found'),
    idempotent: false,
  },
  {
    operationId: 'setMetaRoute',
    method: 'patch',
    path: 'integrations/meta/connections/:id/route',
    scope: 'numbers:route',
    summary: 'Route inbound WhatsApp calls',
    description: 'Sends inbound WhatsApp calls of the connection to a voice account, an IVR flow or an AI agent of this application. Without a route inbound calls are refused.',
    tag: 'WhatsApp',
    params: MetaConnectionIdParams,
    body: AppRouteInput,
    response: { status: 200, schema: MetaConnectionModel },
    errors: common('not_found', 'validation_failed', 'target_not_allowed'),
    idempotent: false,
  },
  {
    operationId: 'requestCallPermission',
    method: 'post',
    path: 'integrations/meta/connections/:id/permission-requests',
    scope: whatsappScope,
    summary: 'Ask a WhatsApp user for permission to call',
    description:
      'Sends Meta\'s call permission request (an interactive message, or an approved template) to the user. Meta allows one request per user per day and two per week; the reply arrives as the `whatsapp.call_permission.updated` event. The user must have an open customer service window for the interactive form.',
    tag: 'WhatsApp',
    params: MetaConnectionIdParams,
    body: PermissionRequestInput,
    response: { status: 200, schema: z.object({ requestId: uuid, state: z.literal('sent'), metaMessageId: z.string().nullable() }) },
    errors: common('not_found', 'validation_failed', 'conflict', 'permission_request_limited', 'meta_not_ready', 'meta_api_error', 'opted_out', 'idempotency_key_reused', 'idempotency_in_progress'),
    idempotent: true,
  },
  {
    operationId: 'getCallPermission',
    method: 'get',
    path: 'integrations/meta/connections/:id/permissions/:waId',
    scope: whatsappScope,
    summary: 'Read the call permission of a WhatsApp user',
    description: '`waId` is the WhatsApp user number without the plus sign. A user that never answered a request has no record: the answer is 404.',
    tag: 'WhatsApp',
    params: MetaPermissionParams,
    response: { status: 200, schema: MetaPermissionModel },
    errors: common('not_found'),
    idempotent: false,
  },
  {
    operationId: 'createWhatsAppCall',
    method: 'post',
    path: 'whatsapp/calls',
    scope: 'calls:write',
    summary: 'Start a business-initiated WhatsApp call',
    description:
      'Rings the voice account first; when it answers, the WhatsApp user is called through the connection. Requires an active connection with business-initiated calling enabled, the user\'s call permission, and a business number in a country where Meta offers it. The call is then an ordinary call: use the call routes with the returned id.',
    tag: 'WhatsApp',
    body: CreateWhatsAppCallInput,
    response: { status: 202, schema: z.object({ id: uuid, state: z.literal('originating'), to: z.string(), connectionId: uuid, voiceAccountId: uuid }) },
    errors: common('not_found', 'validation_failed', 'meta_not_ready', 'business_initiated_unavailable', 'whatsapp_permission_required', 'call_rate_limited', 'opted_out', 'voice_account_not_ready', 'endpoint_offline', 'runtime_unavailable', 'outbound_blocked', 'fraud_blocked', 'spend_cap_reached', 'idempotency_key_reused', 'idempotency_in_progress'),
    idempotent: true,
  },
  {
    operationId: 'relayMetaWebhook',
    method: 'post',
    path: 'integrations/meta/webhook-relay',
    scope: 'meta:provision',
    summary: 'Relay a Meta webhook delivery',
    description:
      'For applications that already receive Meta\'s webhook (WAapi, Bizenly): forward the raw delivery body as `payload` with the `X-Hub-Signature-256` header value as `signature`. The signature is verified with the connection\'s app secret over the exact bytes; deliveries are deduplicated.',
    tag: 'WhatsApp',
    body: RelayWebhookInput,
    response: { status: 200, schema: z.object({ accepted: z.number().int(), duplicates: z.number().int() }) },
    errors: common('not_found', 'validation_failed', 'meta_not_ready'),
    idempotent: false,
  },
];
