import { createHash } from 'node:crypto';
import { z } from 'zod';
import { e164, ipv4Cidr } from '../../telephony/sip-model';

/**
 * Official Meta WhatsApp Business Calling (Phase 11, ADR-51..58): types, input schemas, views, the
 * connection state machine and the blocker/check vocabulary. Pure data and functions; nothing here
 * talks to Meta, the database or Asterisk. Every Meta value used in code comes from the pages listed
 * in META_DOC_SOURCES (read 2026-12-10); anything not on those pages is not assumed.
 */

export const META_GRAPH_HOST = 'graph.facebook.com';
export const META_SIP_DOMAIN = 'wa.meta.vc';
export const META_DEFAULT_GRAPH_VERSION = 'v26.0';
export const META_SIP_PORT = 5061;
export const META_MAX_CONNECTIONS = 20;
/** Business-initiated calling is unavailable for business numbers of these countries (M1). +1 is NANP: refused as a whole (US and Canada cannot be told apart from the number alone). */
export const META_BIC_BLOCKED_PREFIXES = ['+1', '+20', '+84', '+234'] as const;
export const META_PERMISSION_LIMITS = { perDay: 1, perWeek: 2, temporaryHours: 168, revokeAfterUnanswered: 4, warnAfterUnanswered: 2 } as const;

export const META_DOC_SOURCES: { id: string; url: string; readOn: '2026-12-10'; topic: string }[] = [
  { id: 'M1', url: 'https://developers.facebook.com/docs/whatsapp/cloud-api/calling', readOn: '2026-12-10', topic: 'Calling overview: eligibility, codecs, unavailable countries' },
  { id: 'M2', url: 'https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/sip', readOn: '2026-12-10', topic: 'SIP: TLS, digest authentication, headers, settings, firewall' },
  { id: 'M3', url: 'https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/call-settings', readOn: '2026-12-10', topic: 'Call settings API' },
  { id: 'M4', url: 'https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/user-call-permissions', readOn: '2026-12-10', topic: 'User call permissions, request limits, permission webhooks' },
  { id: 'M5', url: 'https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/business-initiated-calls', readOn: '2026-12-10', topic: 'Business-initiated calls, error codes' },
  { id: 'M6', url: 'https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/user-initiated-calls', readOn: '2026-12-10', topic: 'User-initiated calls and call webhooks' },
  { id: 'M7', url: 'https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint', readOn: '2026-12-10', topic: 'Webhook verification, signature, retries' },
  { id: 'M8', url: 'https://developers.facebook.com/docs/whatsapp/cloud-api/webhooks', readOn: '2026-12-10', topic: 'Webhook server IP addresses (RADB AS32934)' },
  { id: 'M9', url: 'https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/faq/', readOn: '2026-12-10', topic: 'Calling FAQ: IP ranges, re-INVITE, concurrency' },
  { id: 'M10', url: 'https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/integration-examples', readOn: '2026-12-10', topic: 'Asterisk PJSIP integration example' },
  { id: 'M11', url: 'https://developers.facebook.com/documentation/business-messaging/whatsapp/support/health-status', readOn: '2026-12-10', topic: 'Health status: can_receive_call_sip' },
  { id: 'M12', url: 'https://developers.facebook.com/docs/graph-api/changelog/versions', readOn: '2026-12-10', topic: 'Graph API versions (latest v26.0)' },
  { id: 'M13', url: 'https://developers.facebook.com/docs/whatsapp/cloud-api/reference/phone-numbers', readOn: '2026-12-10', topic: 'Phone number fields (messaging limit field is deprecated and read separately)' },
];

// ---------------------------------------------------------------------------- stored documents

export type MetaState = 'pending' | 'verified' | 'configured' | 'tested' | 'active' | 'error' | 'disabled';
export const META_STATES: readonly MetaState[] = ['pending', 'verified', 'configured', 'tested', 'active', 'error', 'disabled'];

export type MetaRoute = { kind: 'none' } | { kind: 'voice_account'; voice_account_id: string } | { kind: 'ivr'; flow_id: string } | { kind: 'ai_agent'; agent_id: string };

export type MetaBlocker =
  | 'app_not_eligible'
  | 'qr_session_not_supported'
  | 'credentials_missing'
  | 'app_secret_missing'
  | 'graph_unreachable'
  | 'token_invalid'
  | 'permission_missing'
  | 'number_mismatch'
  | 'waba_mismatch'
  | 'not_cloud_api'
  | 'sip_host_missing'
  | 'api_host_missing'
  | 'tls_not_ready'
  | 'meta_ip_ranges_missing'
  | 'runtime_direct_mode'
  | 'sip_settings_missing'
  | 'sip_password_missing'
  | 'sip_server_owned_by_other_app'
  | 'sip_apply_pending'
  | 'calling_disabled_at_meta'
  | 'can_receive_call_sip_blocked'
  | 'webhook_not_verified'
  | 'route_missing';

/** Blockers that stop the next step; the rest are warnings shown next to the connection. */
export const META_WARNING_BLOCKERS: readonly MetaBlocker[] = ['webhook_not_verified', 'route_missing'];

export type MetaCheckId =
  | 'credentials'
  | 'graph_phone'
  | 'graph_waba'
  | 'number_match'
  | 'cloud_api'
  | 'health_sip'
  | 'messaging_limit'
  | 'settings_read'
  | 'sip_server'
  | 'sip_password'
  | 'waba_subscription'
  | 'webhook_handshake'
  | 'webhook_events'
  | 'ip_ranges'
  | 'sip_host'
  | 'api_host'
  | 'tls_files'
  | 'tls_listener'
  | 'runtime_mode'
  | 'trunk_applied'
  | 'endpoint_loaded'
  | 'opus'
  | 'route'
  | 'bic_country';

export interface MetaCheck {
  id: MetaCheckId;
  label: string;
  status: 'ok' | 'warning' | 'failed' | 'blocked' | 'skipped';
  detail: string;
  fix: string | null;
  at: string;
}

export interface MetaCapabilities {
  checked_at: Date;
  display_phone_number: string | null;
  verified_name: string | null;
  platform_type: string | null;
  quality_rating: string | null;
  status: string | null;
  /** null = unknown (the field is deprecated at Meta; shown as "unknown - check WhatsApp Manager"). */
  messaging_limit: string | null;
  calling_status: 'ENABLED' | 'DISABLED' | null;
  sip_status: 'ENABLED' | 'DISABLED' | null;
  sip_servers: { hostname: string; port: string; app_id: string | null }[];
  srtp_key_exchange_protocol: string | null;
  call_permission_mode: string | null;
  call_icon_visibility: string | null;
  can_receive_call_sip: 'AVAILABLE' | 'LIMITED' | 'BLOCKED' | null;
  health_errors: { code: number; description: string }[];
  restrictions: { type: string; expiration: string | null }[];
  waba_subscribed: boolean | null;
  opus_transcoder: boolean | null;
  /** Set after the first successful live call-permission read while SIP is enabled (M4: not documented). */
  live_permissions_supported?: boolean;
}

export interface MetaConnectionSip {
  hostname: string | null;
  srtp: 'SDES' | 'DTLS';
  additional_codecs: ('PCMA' | 'PCMU')[];
  webhook_delivery: boolean;
  username_form: 'e164_noplus' | 'e164';
  identify: 'header' | 'ip';
  max_channels: number;
}

export interface MetaConnectionDoc {
  _id: string;
  app_id: string;
  tenant_id: string | null;
  label: string;
  waba_id: string;
  phone_number_id: string;
  business_number: string;
  meta_app_id: string | null;
  messaging_account_id: string | null;
  calling_direction: 'inbound' | 'outbound' | 'both';
  graph_version: string;
  sip: MetaConnectionSip;
  secrets: { token_id: string | null; app_secret_id: string | null; verify_token_id: string | null; sip_password_id: string | null };
  secrets_set_at: { token: Date | null; app_secret: Date | null; sip_password: Date | null };
  sip_password_sha256: string | null;
  hook_key: string;
  trunk_id: string;
  trunk_name: string;
  state: MetaState;
  last_good_state: Exclude<MetaState, 'error'>;
  blockers: MetaBlocker[];
  last_error: { code: string; message: string; at: Date; graph_code: number | null; graph_subcode: number | null; fbtrace_id: string | null } | null;
  capabilities: MetaCapabilities | null;
  evidence: {
    webhook_verified_at: Date | null;
    last_signed_event_at: Date | null;
    signature_failures: { day: string; count: number };
    tls_ok_at: Date | null;
    applied_revision: number | null;
    /** trunkSig() of the connection when the latest Asterisk apply ran; null/absent = unknown (older records). */
    applied_sig?: string | null;
    last_inbound_answered_at: Date | null;
    last_outbound_answered_at: Date | null;
  };
  outbound_enabled: boolean;
  route: MetaRoute;
  requested_by: 'owner' | 'application';
  created_at: Date;
  updated_at: Date;
  version: number;
}

export type MetaPermissionStatus = 'no_permission' | 'temporary' | 'permanent' | 'rejected' | 'revoked' | 'expired';

export interface MetaPermissionDoc {
  _id: string; // `${connection_id}:${wa_digits}`
  connection_id: string;
  app_id: string;
  wa_id: string; // E.164 of the WhatsApp user
  status: MetaPermissionStatus;
  expires_at: Date | null;
  source: 'webhook' | 'relay' | 'meta_live';
  response_source: 'user_action' | 'automatic' | null;
  event_at: Date;
  consecutive_unanswered: number;
  last_connected_call_at: Date | null;
  updated_at: Date;
}

export interface MetaPermissionRequestDoc {
  _id: string;
  connection_id: string;
  app_id: string;
  wa_id: string;
  kind: 'interactive' | 'template';
  state: 'sent' | 'failed';
  meta_message_id: string | null;
  error: { code: number | null; message: string } | null;
  requested_by: 'owner' | 'application';
  created_at: Date;
}

export interface MetaWebhookEventDoc {
  _id: string; // sha256 hex of the event key
  connection_id: string;
  field: 'calls' | 'messages' | 'statuses' | 'other';
  kind: string;
  source: 'webhook' | 'relay';
  received_at: Date;
}

export interface MetaCallLinkDoc {
  _id: string; // WACID or `sid:<sessionId>`
  connection_id: string;
  session_id: string | null;
  direction: 'user_initiated' | 'business_initiated';
  meta_event: string | null;
  meta_status: string | null;
  duration_s: number | null;
  error_code: number | null;
  created_at: Date;
  updated_at: Date;
}

export interface MetaOutboundRequestDoc {
  _id: string; // the session id
  app_id: string;
  tenant_id: string | null;
  voice_account_id: string;
  endpoint_id: string;
  connection_id: string;
  destination: string;
  state: 'originating' | 'linked' | 'refused' | 'expired';
  refusal: string | null;
  metadata: Record<string, string> | null;
  created_at: Date;
  expires_at: Date;
}

export interface MetaIpRangesSetting {
  cidrs: string[];
  source: 'radb' | 'manual';
  fetched_at: string | null;
  sha256: string;
  confirmed_at: string;
  confirmed_by: string;
}
export interface MetaIpProposalSetting {
  cidrs: string[];
  sha256: string;
  fetched_at: string;
  raw_route_count: number;
}
export const SETTING_META_IP_RANGES = 'meta.ip_ranges';
export const SETTING_META_IP_PROPOSAL = 'meta.ip_ranges.proposal';

// ---------------------------------------------------------------------------- errors

export type MetaErrorCode =
  | 'not_found'
  | 'conflict'
  | 'validation_failed'
  | 'step_up_required'
  | 'meta_not_ready'
  | 'meta_api_error'
  | 'not_tested'
  | 'qr_session_not_supported'
  | 'app_not_eligible'
  | 'tenant_not_mapped'
  | 'tenant_disabled'
  | 'business_initiated_unavailable'
  | 'whatsapp_permission_required'
  | 'opted_out'
  | 'permission_request_limited'
  | 'call_rate_limited'
  | 'target_not_allowed'
  | 'too_many_prefixes'
  | 'runtime_unavailable'
  | 'voice_account_not_ready'
  | 'endpoint_offline'
  | 'outbound_blocked'
  | 'fraud_blocked'
  | 'spend_cap_reached';

/** Domain error of the Meta module; controllers map it to their own envelope. */
export class MetaError extends Error {
  override readonly name = 'MetaError';
  constructor(
    readonly status: number,
    readonly code: MetaErrorCode,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------- input schemas (admin)

const digits = z.string().trim().regex(/^\d{5,32}$/, 'the numeric ID from Meta (5-32 digits)');
const LABEL_RE = /^[A-Za-z0-9 _.,()@&'+-]{2,60}$/;
const GRAPH_VERSION_RE = /^v[0-9]{2}\.0$/;

const SipInputBase = z
  .object({
    srtp: z.enum(['SDES', 'DTLS']).default('SDES'),
    additionalCodecs: z.array(z.enum(['PCMA', 'PCMU'])).max(2).default(['PCMA', 'PCMU']),
    webhookDelivery: z.boolean().default(true),
    usernameForm: z.enum(['e164_noplus', 'e164']).default('e164_noplus'),
    identify: z.enum(['header', 'ip']).default('header'),
    maxChannels: z.number().int().min(1).max(1000).default(10),
  })
  .strict();

export const CreateMetaConnectionInput = z
  .object({
    appId: z.string().uuid(),
    tenantId: z.string().uuid().nullable().default(null),
    label: z.string().trim().regex(LABEL_RE, "2-60 characters: letters, digits, spaces and . , _ ( ) @ & ' + -"),
    wabaId: digits,
    phoneNumberId: digits,
    businessNumber: e164,
    metaAppId: digits.nullable().default(null),
    messagingAccountId: digits.nullable().default(null),
    callingDirection: z.enum(['inbound', 'outbound', 'both']).default('inbound'),
    graphVersion: z.string().regex(GRAPH_VERSION_RE, 'a Graph API version like v26.0').default(META_DEFAULT_GRAPH_VERSION),
    sip: SipInputBase.prefault({}),
  })
  .strict();
export type CreateMetaConnectionInput = z.infer<typeof CreateMetaConnectionInput>;

export const UpdateMetaConnectionInput = z
  .object({
    label: CreateMetaConnectionInput.shape.label.optional(),
    metaAppId: digits.nullable().optional(),
    messagingAccountId: digits.nullable().optional(),
    callingDirection: z.enum(['inbound', 'outbound', 'both']).optional(),
    graphVersion: z.string().regex(GRAPH_VERSION_RE, 'a Graph API version like v26.0').optional(),
    sip: SipInputBase.partial().optional(),
    outboundEnabled: z.boolean().optional(),
  })
  .strict();
export type UpdateMetaConnectionInput = z.infer<typeof UpdateMetaConnectionInput>;

export const MetaCredentialsInput = z
  .object({
    accessToken: z.string().regex(/^[A-Za-z0-9_|.-]{20,1024}$/, 'does not look like a Meta access token').optional(),
    appSecret: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/, 'the app secret from the Meta app dashboard (App settings, Basic)').optional(),
  })
  .strict()
  .refine((v) => v.accessToken || v.appSecret, 'nothing to set');
export type MetaCredentialsInput = z.infer<typeof MetaCredentialsInput>;

export const MetaRouteInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }).strict(),
  z.object({ kind: z.literal('voice_account'), voiceAccountId: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('ivr'), flowId: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('ai_agent'), agentId: z.string().uuid() }).strict(),
]);
export type MetaRouteInput = z.infer<typeof MetaRouteInput>;

export const PermissionRequestInput = z
  .object({
    to: e164,
    kind: z.enum(['interactive', 'template']).default('interactive'),
    bodyText: z.string().trim().min(1).max(1024).optional(),
    template: z
      .object({ name: z.string().regex(/^[a-z0-9_]{1,512}$/), language: z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/) })
      .strict()
      .optional(),
  })
  .strict()
  .refine((v) => v.kind === 'interactive' || !!v.template, 'template requests need template.name and template.language');
export type PermissionRequestInput = z.infer<typeof PermissionRequestInput>;

export const IpRangesInput = z
  .object({ cidrs: z.array(ipv4Cidr).min(1).max(64), source: z.enum(['radb', 'manual']), proposalSha256: z.string().regex(/^[0-9a-f]{64}$/).optional() })
  .strict();
export type IpRangesInput = z.infer<typeof IpRangesInput>;

export const ConfigureSipInput = z.object({ replaceOtherServer: z.boolean().optional(), confirm: z.string().regex(/^\d{5,32}$/).optional() }).strict();
export const EnableCallingInput = z.object({ callIconVisibility: z.enum(['DEFAULT', 'DISABLE_ALL']).optional() }).strict();
export const ResetSipPasswordInput = z.object({ confirm: z.string().regex(/^\d{5,32}$/) }).strict();
export const DisableInput = z.object({ alsoDisableCalling: z.boolean().default(false) }).strict();

// ---------------------------------------------------------------------------- state machine

export interface MetaFacts {
  /** credentials + graph_phone + number_match + graph_waba all passed in the latest check. */
  verified: boolean;
  /** The latest check found one of the conditions that move a connection to `error`. */
  failure: 'token_invalid' | 'number_mismatch' | 'waba_mismatch' | 'sip_server_owned_by_other_app' | 'sip_password_changed' | null;
  /** Meta SIP settings written, password vaulted, trunk enabled (an explicit configure step happened). */
  sipConfigured: boolean;
  /** A real Meta call over the trunk was answered. */
  answered: boolean;
  /** The owner activated the connection. */
  activated: boolean;
  /** Disabled by the owner. */
  disabled: boolean;
  /** Token or app secret changed since the last check. */
  credentialsChanged: boolean;
}

const RANK: Record<Exclude<MetaState, 'error' | 'disabled'>, number> = { pending: 0, verified: 1, configured: 2, tested: 3, active: 4 };
const BY_RANK: Exclude<MetaState, 'error' | 'disabled'>[] = ['pending', 'verified', 'configured', 'tested', 'active'];

/**
 * Pure transition function (design 4.2). The state is recomputed from facts and never rises above
 * what the evidence supports: `tested` needs a real answered call, `active` needs the owner's
 * activation, an `error` recovers at most to its last good state, a `disabled` connection only
 * comes back as `configured` (through the configure step).
 */
export function nextState(cur: Pick<MetaConnectionDoc, 'state' | 'last_good_state'>, f: MetaFacts): { state: MetaState; blockers: MetaBlocker[] } {
  if (f.disabled) return { state: 'disabled', blockers: [] };
  if (f.credentialsChanged) return { state: 'pending', blockers: [] };
  if (f.failure) return { state: 'error', blockers: [f.failure === 'sip_password_changed' ? 'sip_password_missing' : f.failure] };
  let rank = 0;
  if (f.verified) rank = 1;
  if (f.verified && f.sipConfigured) rank = 2;
  if (f.verified && f.sipConfigured && f.answered) rank = 3;
  if (f.verified && f.sipConfigured && f.answered && f.activated) rank = 4;
  const cap = cur.state === 'error' ? (RANK[cur.last_good_state as keyof typeof RANK] ?? 0) : cur.state === 'disabled' ? RANK.configured : RANK.active;
  return { state: BY_RANK[Math.min(rank, cap)]!, blockers: [] };
}

export interface BlockerContext {
  sipMetaHostEnabled: boolean;
  apiHost: string | null;
  tlsHost: string | null;
  ipRangesConfirmed: boolean;
  runtimeMode: 'controlled' | 'direct';
  /** Latest applied Asterisk revision contains this trunk; null = unknown (nothing applied yet). */
  trunkApplied: boolean | null;
  hasToken: boolean;
  hasAppSecret: boolean;
}

/** Hash of everything that is rendered into the Asterisk trunk of a connection; a change after an apply means the running configuration is stale. */
export function trunkSig(c: Pick<MetaConnectionDoc, 'sip' | 'sip_password_sha256' | 'secrets'>): string {
  return createHash('sha256').update(JSON.stringify([c.sip_password_sha256 ?? c.secrets.sip_password_id, c.sip.hostname, c.sip.max_channels, [...(c.sip.additional_codecs ?? [])].sort(), c.sip.srtp, c.sip.username_form, c.sip.identify])).digest('hex');
}

/** Blockers computed from stored facts only (no network): design 4.2 last paragraph. */
export function computeBlockers(c: MetaConnectionDoc, x: BlockerContext): MetaBlocker[] {
  const out = new Set<MetaBlocker>();
  if (!x.hasToken) out.add('credentials_missing');
  if (!x.hasAppSecret) out.add('app_secret_missing');
  if (!x.sipMetaHostEnabled || !c.sip.hostname) out.add('sip_host_missing');
  if (!x.apiHost) out.add('api_host_missing');
  if (!x.tlsHost || !c.sip.hostname || x.tlsHost !== c.sip.hostname) out.add('tls_not_ready');
  if (!x.ipRangesConfirmed) out.add('meta_ip_ranges_missing');
  if (x.runtimeMode === 'direct') out.add('runtime_direct_mode');
  if ((c.state === 'configured' || c.state === 'tested' || c.state === 'active') && x.trunkApplied === false) out.add('sip_apply_pending');
  const caps = c.capabilities;
  if (caps) {
    if (caps.sip_status === 'ENABLED' && caps.sip_servers.length === 0) out.add('sip_settings_missing');
    if (caps.calling_status === 'DISABLED' && (c.state === 'configured' || c.state === 'tested' || c.state === 'active')) out.add('calling_disabled_at_meta');
    if (caps.can_receive_call_sip === 'BLOCKED') out.add('can_receive_call_sip_blocked');
    if (caps.platform_type && caps.platform_type !== 'CLOUD_API') out.add('not_cloud_api');
  }
  for (const b of c.blockers) {
    if (['token_invalid', 'permission_missing', 'number_mismatch', 'waba_mismatch', 'not_cloud_api', 'sip_settings_missing', 'sip_password_missing', 'sip_server_owned_by_other_app', 'graph_unreachable'].includes(b)) out.add(b);
  }
  if (c.state !== 'pending' && c.secrets.sip_password_id === null && (c.state === 'configured' || c.state === 'tested' || c.state === 'active')) out.add('sip_password_missing');
  if (!c.evidence.webhook_verified_at) out.add('webhook_not_verified');
  if (c.route.kind === 'none') out.add('route_missing');
  return [...out];
}

// ---------------------------------------------------------------------------- views

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

export interface MetaConnectionView {
  id: string;
  appId: string;
  appName: string;
  appKind: 'meta_whatsapp' | 'waapi' | 'bizenly';
  tenantId: string | null;
  label: string;
  wabaId: string;
  phoneNumberId: string;
  businessNumber: string;
  metaAppId: string | null;
  messagingAccountId: string | null;
  callingDirection: 'inbound' | 'outbound' | 'both';
  graphVersion: string;
  sip: {
    hostname: string | null;
    port: 5061;
    srtp: 'SDES' | 'DTLS';
    additionalCodecs: ('PCMA' | 'PCMU')[];
    webhookDelivery: boolean;
    usernameForm: 'e164_noplus' | 'e164';
    identify: 'header' | 'ip';
    maxChannels: number;
    trunkName: string;
  };
  credentials: {
    accessTokenSet: boolean;
    appSecretSet: boolean;
    verifyTokenSet: boolean;
    sipPasswordSet: boolean;
    setAt: { accessToken: string | null; appSecret: string | null; sipPassword: string | null };
  };
  webhook: { callbackUrl: string | null; verifiedAt: string | null; lastSignedEventAt: string | null; signatureFailuresToday: number };
  state: MetaState;
  blockers: MetaBlocker[];
  lastError: { code: string; message: string; at: string; graphCode: number | null; graphSubcode: number | null; fbtraceId: string | null } | null;
  capabilities: {
    checkedAt: string;
    displayPhoneNumber: string | null;
    verifiedName: string | null;
    platformType: string | null;
    qualityRating: string | null;
    status: string | null;
    messagingLimit: string | null;
    callingStatus: 'ENABLED' | 'DISABLED' | null;
    sipStatus: 'ENABLED' | 'DISABLED' | null;
    sipServers: { hostname: string; port: string; appId: string | null }[];
    srtpKeyExchangeProtocol: string | null;
    callPermissionMode: string | null;
    callIconVisibility: string | null;
    canReceiveCallSip: 'AVAILABLE' | 'LIMITED' | 'BLOCKED' | null;
    healthErrors: { code: number; description: string }[];
    restrictions: { type: string; expiration: string | null }[];
    wabaSubscribed: boolean | null;
    opusTranscoder: boolean | null;
  } | null;
  evidence: { tlsOkAt: string | null; appliedRevision: number | null; lastInboundAnsweredAt: string | null; lastOutboundAnsweredAt: string | null };
  outboundEnabled: boolean;
  route: { kind: 'none' } | { kind: 'voice_account'; voiceAccountId: string } | { kind: 'ivr'; flowId: string } | { kind: 'ai_agent'; agentId: string };
  requestedBy: 'owner' | 'application';
  createdAt: string;
  updatedAt: string;
}

export interface MetaOverviewView {
  connections: MetaConnectionView[];
  ipRanges: { count: number; source: 'radb' | 'manual' | null; fetchedAt: string | null; confirmedAt: string | null; sha256: string | null };
  tls: { host: string | null; ready: boolean };
  sipMetaHost: { fqdn: string | null; enabled: boolean };
  apiHost: string | null;
  runtimeMode: 'controlled' | 'direct';
  docSources: { id: string; url: string; readOn: string; topic: string }[];
}

export interface MetaAppConnectionView {
  id: string;
  phoneNumberId: string;
  wabaId: string;
  businessNumber: string;
  tenantId: string | null;
  state: MetaState;
  blockers: MetaBlocker[];
  callingDirection: 'inbound' | 'outbound' | 'both';
  outboundEnabled: boolean;
  route: MetaConnectionView['route'];
}

export function routeView(r: MetaRoute): MetaConnectionView['route'] {
  switch (r.kind) {
    case 'none':
      return { kind: 'none' };
    case 'voice_account':
      return { kind: 'voice_account', voiceAccountId: r.voice_account_id };
    case 'ivr':
      return { kind: 'ivr', flowId: r.flow_id };
    case 'ai_agent':
      return { kind: 'ai_agent', agentId: r.agent_id };
  }
}

export function connectionView(
  c: MetaConnectionDoc,
  extra: { appName: string; appKind: string; callbackUrl: string | null; blockers?: MetaBlocker[]; today?: string },
): MetaConnectionView {
  const caps = c.capabilities;
  const today = extra.today ?? new Date().toISOString().slice(0, 10);
  return {
    id: c._id,
    appId: c.app_id,
    appName: extra.appName,
    appKind: extra.appKind as MetaConnectionView['appKind'],
    tenantId: c.tenant_id,
    label: c.label,
    wabaId: c.waba_id,
    phoneNumberId: c.phone_number_id,
    businessNumber: c.business_number,
    metaAppId: c.meta_app_id,
    messagingAccountId: c.messaging_account_id,
    callingDirection: c.calling_direction,
    graphVersion: c.graph_version,
    sip: {
      hostname: c.sip.hostname,
      port: META_SIP_PORT,
      srtp: c.sip.srtp,
      additionalCodecs: c.sip.additional_codecs,
      webhookDelivery: c.sip.webhook_delivery,
      usernameForm: c.sip.username_form,
      identify: c.sip.identify,
      maxChannels: c.sip.max_channels,
      trunkName: c.trunk_name,
    },
    credentials: {
      accessTokenSet: c.secrets.token_id !== null,
      appSecretSet: c.secrets.app_secret_id !== null,
      verifyTokenSet: c.secrets.verify_token_id !== null,
      sipPasswordSet: c.secrets.sip_password_id !== null,
      setAt: { accessToken: iso(c.secrets_set_at.token), appSecret: iso(c.secrets_set_at.app_secret), sipPassword: iso(c.secrets_set_at.sip_password) },
    },
    webhook: {
      callbackUrl: extra.callbackUrl,
      verifiedAt: iso(c.evidence.webhook_verified_at),
      lastSignedEventAt: iso(c.evidence.last_signed_event_at),
      signatureFailuresToday: c.evidence.signature_failures.day === today ? c.evidence.signature_failures.count : 0,
    },
    state: c.state,
    blockers: extra.blockers ?? c.blockers,
    lastError: c.last_error
      ? { code: c.last_error.code, message: c.last_error.message, at: c.last_error.at.toISOString(), graphCode: c.last_error.graph_code, graphSubcode: c.last_error.graph_subcode, fbtraceId: c.last_error.fbtrace_id }
      : null,
    capabilities: caps
      ? {
          checkedAt: caps.checked_at.toISOString(),
          displayPhoneNumber: caps.display_phone_number,
          verifiedName: caps.verified_name,
          platformType: caps.platform_type,
          qualityRating: caps.quality_rating,
          status: caps.status,
          messagingLimit: caps.messaging_limit,
          callingStatus: caps.calling_status,
          sipStatus: caps.sip_status,
          sipServers: caps.sip_servers.map((s) => ({ hostname: s.hostname, port: s.port, appId: s.app_id })),
          srtpKeyExchangeProtocol: caps.srtp_key_exchange_protocol,
          callPermissionMode: caps.call_permission_mode,
          callIconVisibility: caps.call_icon_visibility,
          canReceiveCallSip: caps.can_receive_call_sip,
          healthErrors: caps.health_errors,
          restrictions: caps.restrictions,
          wabaSubscribed: caps.waba_subscribed,
          opusTranscoder: caps.opus_transcoder,
        }
      : null,
    evidence: {
      tlsOkAt: iso(c.evidence.tls_ok_at),
      appliedRevision: c.evidence.applied_revision,
      lastInboundAnsweredAt: iso(c.evidence.last_inbound_answered_at),
      lastOutboundAnsweredAt: iso(c.evidence.last_outbound_answered_at),
    },
    outboundEnabled: c.outbound_enabled,
    route: routeView(c.route),
    requestedBy: c.requested_by,
    createdAt: c.created_at.toISOString(),
    updatedAt: c.updated_at.toISOString(),
  };
}

/** What an application sees: no secret flags beyond what the owner panel needs. */
export function appConnectionView(c: MetaConnectionDoc, _callbackUrl: string | null, blockers?: MetaBlocker[]): MetaAppConnectionView {
  return {
    id: c._id,
    phoneNumberId: c.phone_number_id,
    wabaId: c.waba_id,
    businessNumber: c.business_number,
    tenantId: c.tenant_id,
    state: c.state,
    blockers: blockers ?? c.blockers,
    callingDirection: c.calling_direction,
    outboundEnabled: c.outbound_enabled,
    route: routeView(c.route),
  };
}

export interface PermissionView {
  waId: string;
  status: MetaPermissionStatus;
  expiresAt: string | null;
  source: string;
  responseSource: string | null;
  consecutiveUnanswered: number;
  eventAt: string;
  updatedAt: string;
}

export function permissionView(p: MetaPermissionDoc): PermissionView {
  return {
    waId: p.wa_id,
    status: p.status,
    expiresAt: iso(p.expires_at),
    source: p.source,
    responseSource: p.response_source,
    consecutiveUnanswered: p.consecutive_unanswered,
    eventAt: p.event_at.toISOString(),
    updatedAt: p.updated_at.toISOString(),
  };
}

// ---------------------------------------------------------------------------- small helpers

/** Digits of an E.164 number ("+9198..." -> "9198..."). */
export const digitsOf = (e: string): string => e.replace(/\D/g, '');

/** The business number in the digest/From user form the connection uses. */
export function usernameFor(businessNumber: string, form: 'e164_noplus' | 'e164'): string {
  return form === 'e164' ? `+${digitsOf(businessNumber)}` : digitsOf(businessNumber);
}

/** True when business-initiated calls from this business number are unavailable (M1). */
export function bicBlocked(businessNumber: string): boolean {
  return META_BIC_BLOCKED_PREFIXES.some((p) => businessNumber.startsWith(p));
}

/** Last four digits only: the number is personal data and never appears in audit or logs in full. */
export function maskWa(e: string): string {
  const d = digitsOf(e);
  return `***${d.slice(-4)}`;
}

/** Replaces token-like substrings ("EAA..." access tokens and long opaque strings) before any text is stored or shown. */
export function scrub(text: string, max = 300): string {
  return text
    .replace(/EAA[A-Za-z0-9]{8,}/g, '[redacted]')
    .replace(/(access_token|appsecret_proof|client_secret)=[^&\s"']+/gi, '$1=[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]')
    .slice(0, max);
}

// ---------------------------------------------------------------------------- /v1 inputs

export const ProvisionMetaInput = z
  .object({ phoneNumberId: digits, wabaId: digits, businessNumber: e164, tenantId: z.string().uuid().optional() })
  .strict();
export type ProvisionMetaInput = z.infer<typeof ProvisionMetaInput>;

export const AppRouteInput = MetaRouteInput;

export const CreateWhatsAppCallInput = z
  .object({
    connectionId: z.string().uuid(),
    voiceAccountId: z.string().uuid(),
    to: e164,
    metadata: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/), z.string().max(200)).refine((r) => Object.keys(r).length <= 10, 'at most 10 metadata fields').optional(),
  })
  .strict();
export type CreateWhatsAppCallInput = z.infer<typeof CreateWhatsAppCallInput>;

/** WhatsApp user id in a URL: digits only, no plus. */
export const WaIdParam = z.string().regex(/^[1-9][0-9]{6,14}$/);

export const RelayWebhookInput = z
  .object({ connectionId: z.string().uuid(), signature: z.string().max(100), payload: z.string().max(700_000) })
  .strict();
export type RelayWebhookInput = z.infer<typeof RelayWebhookInput>;
