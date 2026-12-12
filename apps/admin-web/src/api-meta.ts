/**
 * Phase 11: official Meta WhatsApp Business Calling (SIP mode). Types mirror the admin API
 * `/admin/v1/meta/*` exactly (docs/META_WHATSAPP_SETUP.md). Secrets are write-only: the views carry booleans and dates.
 */
import { api, type Job } from './api';

export type MetaState = 'pending' | 'verified' | 'configured' | 'tested' | 'active' | 'error' | 'disabled';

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

export type MetaRouteView =
  | { kind: 'none' }
  | { kind: 'voice_account'; voiceAccountId: string }
  | { kind: 'ivr'; flowId: string }
  | { kind: 'ai_agent'; agentId: string };

export type MetaDirection = 'inbound' | 'outbound' | 'both';
export type MetaSrtp = 'SDES' | 'DTLS';

export interface MetaCapabilitiesView {
  checkedAt: string;
  display_phone_number: string | null;
  verified_name: string | null;
  platform_type: string | null;
  quality_rating: string | null;
  status: string | null;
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
}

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
  callingDirection: MetaDirection;
  graphVersion: string;
  sip: {
    hostname: string | null;
    port: 5061;
    srtp: MetaSrtp;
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
  capabilities: MetaCapabilitiesView | null;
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

export interface MetaCreateInput {
  appId: string;
  tenantId: string | null;
  label: string;
  wabaId: string;
  phoneNumberId: string;
  businessNumber: string;
  metaAppId: string | null;
  messagingAccountId: string | null;
  callingDirection: MetaDirection;
  graphVersion: string;
  sip: { srtp: MetaSrtp; additionalCodecs: ('PCMA' | 'PCMU')[]; webhookDelivery: boolean; usernameForm: 'e164_noplus' | 'e164'; identify: 'header' | 'ip'; maxChannels: number };
}

export interface MetaPermissionView {
  waId: string;
  status: 'no_permission' | 'temporary' | 'permanent' | 'rejected' | 'revoked' | 'expired';
  expiresAt: string | null;
  source: 'webhook' | 'relay' | 'meta_live';
  responseSource: string | null;
  consecutiveUnanswered: number;
  eventAt: string;
  updatedAt: string;
}

export interface MetaActivityView {
  webhookEvents: { field: string; kind: string; source: string; receivedAt: string }[];
  callLinks: { id: string; sessionId: string | null; direction: string; metaEvent: string | null; metaStatus: string | null; durationS: number | null; errorCode: number | null; createdAt: string }[];
  permissionRequests: { id: string; kind: string; state: string; errorCode: number | null; createdAt: string; requestedBy: string }[];
}

export interface MetaIpProposal {
  cidrs: string[];
  sha256: string;
  rawRouteCount: number;
  added: string[];
  removed: string[];
}

export interface MetaIpRangesView {
  confirmed: { cidrs: string[]; source: 'radb' | 'manual'; fetchedAt: string | null; sha256: string; confirmedAt: string; confirmedBy: string } | null;
  proposal: { cidrs: string[]; sha256: string; fetchedAt: string; rawRouteCount: number } | null;
}

const enc = encodeURIComponent;

/** Every call; step-up is applied by the caller (`withStepUp(() => metaApi.x())`). */
export const metaApi = {
  overview: (background = false) => api<MetaOverviewView>('GET', '/meta/overview', undefined, { background }),
  get: (id: string, background = false) => api<MetaConnectionView>('GET', `/meta/connections/${enc(id)}`, undefined, { background }),
  create: (input: MetaCreateInput) => api<MetaConnectionView>('POST', '/meta/connections', input),
  update: (id: string, body: Record<string, unknown>) => api<MetaConnectionView>('PATCH', `/meta/connections/${enc(id)}`, body),
  setCredentials: (id: string, body: { accessToken?: string; appSecret?: string }) =>
    api<{ credentials: MetaConnectionView['credentials'] }>('PUT', `/meta/connections/${enc(id)}/credentials`, body),
  revealVerifyToken: (id: string) => api<{ verifyToken: string; callbackUrl: string | null }>('POST', `/meta/connections/${enc(id)}/verify-token/reveal`),
  rotateVerifyToken: (id: string) => api<{ verifyToken: string; callbackUrl: string | null }>('POST', `/meta/connections/${enc(id)}/verify-token/rotate`),
  check: (id: string) => api<{ checks: MetaCheck[]; connection: MetaConnectionView }>('POST', `/meta/connections/${enc(id)}/check`),
  configureSip: (id: string, body: { replaceOtherServer?: boolean; confirm?: string }) =>
    api<{ connection: MetaConnectionView; applyRequired: boolean }>('POST', `/meta/connections/${enc(id)}/configure-sip`, body),
  enableCalling: (id: string, body: { callIconVisibility?: 'DEFAULT' | 'DISABLE_ALL' }) => api<MetaConnectionView>('POST', `/meta/connections/${enc(id)}/enable-calling`, body),
  resetSipPassword: (id: string, confirm: string) =>
    api<{ connection: MetaConnectionView; applyRequired: boolean }>('POST', `/meta/connections/${enc(id)}/reset-sip-password`, { confirm }),
  disable: (id: string, alsoDisableCalling: boolean) => api<MetaConnectionView>('POST', `/meta/connections/${enc(id)}/disable`, { alsoDisableCalling }),
  activate: (id: string) => api<MetaConnectionView>('POST', `/meta/connections/${enc(id)}/activate`),
  setRoute: (id: string, route: { kind: 'none' } | { kind: 'voice_account'; voiceAccountId: string } | { kind: 'ivr'; flowId: string } | { kind: 'ai_agent'; agentId: string }) =>
    api<MetaConnectionView>('PUT', `/meta/connections/${enc(id)}/route`, route),
  remove: (id: string) => api<void>('DELETE', `/meta/connections/${enc(id)}`),
  permissions: (id: string, q: { cursor?: string; limit?: number; status?: string }) => {
    const p = new URLSearchParams();
    if (q.cursor) p.set('cursor', q.cursor);
    p.set('limit', String(q.limit ?? 50));
    if (q.status) p.set('status', q.status);
    return api<{ items: MetaPermissionView[]; nextCursor: string | null }>('GET', `/meta/connections/${enc(id)}/permissions?${p}`);
  },
  removePermission: (id: string, waDigits: string) => api<void>('DELETE', `/meta/connections/${enc(id)}/permissions/${enc(waDigits)}`),
  requestPermission: (id: string, body: { to: string; kind: 'interactive' | 'template'; bodyText?: string; template?: { name: string; language: string } }) =>
    api<{ requestId: string; state: 'sent'; metaMessageId: string | null }>('POST', `/meta/connections/${enc(id)}/permission-requests`, body),
  activity: (id: string, background = false) => api<MetaActivityView>('GET', `/meta/connections/${enc(id)}/activity`, undefined, { background }),
  ipRanges: () => api<MetaIpRangesView>('GET', '/meta/ip-ranges'),
  fetchIpRanges: () => api<MetaIpProposal>('POST', '/meta/ip-ranges/fetch'),
  confirmIpRanges: (body: { cidrs: string[]; source: 'radb' | 'manual'; proposalSha256?: string }) => api<{ confirmed: MetaIpRangesView['confirmed'] }>('PUT', '/meta/ip-ranges', body),
  syncTls: () => api<{ job: Job }>('POST', '/meta/tls/sync'),
  applySip: () => api<{ job: Job; revision: number }>('POST', '/sip/config/apply'),
};

export const STATE_LABEL: Record<MetaState, string> = {
  pending: 'Pending',
  verified: 'Verified with Meta',
  configured: 'SIP configured',
  tested: 'Tested',
  active: 'Active',
  error: 'Error',
  disabled: 'Disabled',
};

export const STATE_TONE: Record<MetaState, 'green' | 'amber' | 'red' | 'gray' | 'blue'> = {
  pending: 'gray',
  verified: 'blue',
  configured: 'blue',
  tested: 'blue',
  active: 'green',
  error: 'red',
  disabled: 'amber',
};

/** Countries where Meta documents that business-initiated calling is unavailable (+1 is NANP and refused as a whole). */
export const BIC_BLOCKED_PREFIXES = ['+1', '+20', '+84', '+234'];
export const E164_RE = /^\+[1-9][0-9]{6,14}$/;
export const DIGITS_RE = /^\d{5,32}$/;
