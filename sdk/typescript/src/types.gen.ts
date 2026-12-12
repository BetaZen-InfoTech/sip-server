// GENERATED FILE. Do not edit by hand; run scripts/gen-sdk.sh (it regenerates this from /v1/openapi.json).
// API version 0.7.0

/** A voice agent or translator owned by the application. Calls use the published version. */
export interface AiAgent {
  id: string;
  kind: "voice_agent" | "translator";
  name: string;
  tenantId: string | null;
  draftRev: number;
  publishedVersion: number | null;
  archived: boolean;
  errorCount: number;
  warningCount: number;
  languages: string[];
  createdAt: string;
  updatedAt: string;
}

export interface AiAgentDetail {
  id: string;
  kind: "voice_agent" | "translator";
  name: string;
  tenantId: string | null;
  draftRev: number;
  publishedVersion: number | null;
  archived: boolean;
  errorCount: number;
  warningCount: number;
  languages: string[];
  createdAt: string;
  updatedAt: string;
  config: Record<string, unknown>;
  issues: AiIssue[];
  versions: AiAgentVersion[];
}

export interface AiAgentVersion {
  version: number;
  createdAt: string;
  note: string;
  published: boolean;
}

/** An owner-approved AI disclosure template. An agent publishes with `disclosureTemplateId` to speak its text. */
export interface AiDisclosureTemplate {
  id: string;
  name: string;
  version: number;
  languages: string[];
}

export interface AiIssue {
  severity: "error" | "warning";
  code: string;
  nodeId: string | null;
  path: string;
  message: string;
}

/** Machine-generated transcript. Every segment and the summary are marked as AI generated; they may contain errors. */
export interface AiTranscript {
  id: string;
  callId: string;
  source: "ai_agent" | "translation" | "post_call";
  state: "live" | "complete" | "failed";
  aiGenerated: true;
  languages: string[];
  createdAt: string;
  completedAt: string | null;
  segments: ({
    seq: number;
    speaker: "caller" | "agent" | "ai" | "mixed";
    lang: string | null;
    text: string;
    translation: {
      lang: string;
      text: string;
    } | null;
    startMs: number;
    endMs: number;
    aiGenerated: boolean;
    interrupted: boolean;
  })[];
  summary: {
    id: string;
    text: string;
    language: string;
    aiGenerated: true;
    label: string;
    createdAt: string;
  } | null;
}

/** The application's own running charges for a month, from metered usage. Not a tax invoice. */
export interface BillingSummary {
  period: string;
  currency: string;
  lines: ({
    kind: string;
    direction: string | null;
    quantity: number;
    unit: string;
    amountMicros: number;
    amount: string;
  })[];
  totalMicros: number;
  total: string;
  /** Usage records of the period that are not final yet (their charges may still change). */
  provisional: number;
  /** Usage records of the period without a matching rate. */
  unrated: number;
}

/** A workstation of the application mapping with its tenant and storefront hostnames. */
export interface BizenlyWorkstation {
  workstationId: string;
  agencyId: string | null;
  /** Null until the tenant of the workstation exists (the owner imports it, or provisionBizenlyWorkstation creates it). */
  tenantId: string | null;
  tenantStatus: "active" | "disabled" | null;
  voiceAccounts: number;
  storefronts: string[];
}

/** A call as the application sees it (also the `data` of call webhook events). */
export interface Call {
  id: string;
  state: "originating" | "created" | "routing" | "ringing" | "answered" | "active" | "held" | "transferring" | "conference" | "completed" | "failed" | "canceled";
  direction: "inbound" | "outbound" | "internal";
  from: string;
  to: string;
  did: string | null;
  tenantId: string | null;
  voiceAccountId: string | null;
  createdAt: string;
  ringingAt: string | null;
  answeredAt: string | null;
  endedAt: string | null;
  talkSeconds: number | null;
  endReason: string | null;
  metadata: Record<string, string>;
  /** `whatsapp` for calls over an official Meta WhatsApp Business Calling connection. */
  channel: "voice" | "whatsapp";
  whatsapp: {
    connectionId: string;
    phoneNumberId: string;
    callId: string | null;
  } | null;
}

export interface ChannelsUsage {
  activeCalls: number;
  originating: number;
  maxConcurrentCalls: number;
  callsPerMinute: number;
  voiceAccounts: {
    count: number;
    max: number;
  };
}

/** A phone or browser of a voice account. The push token is stored encrypted and only its last characters are shown. */
export interface Device {
  id: string;
  voiceAccountId: string;
  tenantId: string;
  installationId: string;
  platform: "android" | "ios" | "web";
  label: string | null;
  appVersion: string | null;
  push: {
    kind: "fcm" | "apns_voip" | "none";
    environment: "sandbox" | "production" | null;
    tokenSuffix: string | null;
  };
  state: "active" | "revoked";
  revokedAt: string | null;
  lastSeenAt: string;
  createdAt: string;
  updatedAt: string;
}

/** A number allocated to the application. */
export interface Did {
  number: string;
  tenantId: string | null;
  label: string;
  inboundVoiceAccountId: string | null;
  usableAsCallerId: boolean;
}

/** The routing of one of the application's numbers. `apply_required`: the owner must apply the SIP configuration before the route takes effect. */
export interface DidRoute {
  did: string;
  label: string;
  trunk: string;
  target: {
    kind: "ivr";
    flowId: string;
    flowName: string;
    publishedVersion: number | null;
  } | {
    kind: "ai_agent";
    agentId: string;
    agentName: string;
    publishedVersion: number | null;
  } | null;
  effective: "endpoint" | "managed" | "apply_required" | "inactive_direct_mode" | "unrouted";
}

export type ErrorCode = "invalid_json" | "unauthenticated" | "invalid_token" | "insufficient_scope" | "tenant_disabled" | "tenant_not_mapped" | "outbound_not_allowed" | "destination_not_allowed" | "not_found" | "voice_account_not_ready" | "voice_account_disabled" | "call_state_changed" | "endpoint_offline" | "outbound_blocked" | "extension_range_missing" | "extension_range_exhausted" | "idempotency_in_progress" | "in_use" | "conflict" | "payload_too_large" | "validation_failed" | "idempotency_key_reused" | "mode_not_supported" | "rate_limited" | "call_rate_limited" | "concurrency_limit" | "quota_exceeded" | "runtime_unavailable" | "already_answered" | "ring_not_active" | "device_revoked" | "not_eligible" | "webrtc_unavailable" | "graph_invalid" | "draft_conflict" | "flow_not_published" | "prompt_missing" | "target_not_allowed" | "ai_disabled" | "ai_budget_exceeded" | "ai_capacity" | "mode_conflict" | "capability_not_supported" | "provider_key_missing" | "provider_not_allowed" | "compliance_ack_required" | "transcript_not_available" | "media_unavailable" | "destination_opted_out" | "disclosure_not_approved" | "fraud_blocked" | "spend_cap_reached" | "binding_required" | "binding_mismatch" | "binding_not_allowed" | "workstation_not_mapped" | "agency_not_mapped" | "storefront_not_mapped" | "provisioning_not_allowed" | "qr_session_not_supported" | "app_not_eligible" | "meta_not_ready" | "meta_api_error" | "whatsapp_permission_required" | "permission_request_limited" | "business_initiated_unavailable" | "opted_out";

/** Every failure uses this envelope. */
export interface ErrorEnvelope {
  error: {
    code: "invalid_json" | "unauthenticated" | "invalid_token" | "insufficient_scope" | "tenant_disabled" | "tenant_not_mapped" | "outbound_not_allowed" | "destination_not_allowed" | "not_found" | "voice_account_not_ready" | "voice_account_disabled" | "call_state_changed" | "endpoint_offline" | "outbound_blocked" | "extension_range_missing" | "extension_range_exhausted" | "idempotency_in_progress" | "in_use" | "conflict" | "payload_too_large" | "validation_failed" | "idempotency_key_reused" | "mode_not_supported" | "rate_limited" | "call_rate_limited" | "concurrency_limit" | "quota_exceeded" | "runtime_unavailable" | "already_answered" | "ring_not_active" | "device_revoked" | "not_eligible" | "webrtc_unavailable" | "graph_invalid" | "draft_conflict" | "flow_not_published" | "prompt_missing" | "target_not_allowed" | "ai_disabled" | "ai_budget_exceeded" | "ai_capacity" | "mode_conflict" | "capability_not_supported" | "provider_key_missing" | "provider_not_allowed" | "compliance_ack_required" | "transcript_not_available" | "media_unavailable" | "destination_opted_out" | "disclosure_not_approved" | "fraud_blocked" | "spend_cap_reached" | "binding_required" | "binding_mismatch" | "binding_not_allowed" | "workstation_not_mapped" | "agency_not_mapped" | "storefront_not_mapped" | "provisioning_not_allowed" | "qr_session_not_supported" | "app_not_eligible" | "meta_not_ready" | "meta_api_error" | "whatsapp_permission_required" | "permission_request_limited" | "business_initiated_unavailable" | "opted_out";
    message: string;
    [key: string]: unknown;
  };
  requestId?: string;
}

/** One RTCIceServer entry. `username`/`credential` are short-lived TURN credentials; never log or store them. */
export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

/** An IVR flow owned by the application. Calls use the published version. */
export interface IvrFlow {
  id: string;
  name: string;
  description: string;
  tenantId: string | null;
  languages: string[];
  defaultLanguage: string;
  draftRev: number;
  draftUpdatedAt: string;
  publishedVersion: number | null;
  publishedAt: string | null;
  archived: boolean;
  routedDids: string[];
  errorCount: number;
  warningCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface IvrFlowDetail {
  id: string;
  name: string;
  description: string;
  tenantId: string | null;
  languages: string[];
  defaultLanguage: string;
  draftRev: number;
  draftUpdatedAt: string;
  publishedVersion: number | null;
  publishedAt: string | null;
  archived: boolean;
  routedDids: string[];
  errorCount: number;
  warningCount: number;
  createdAt: string;
  updatedAt: string;
  graph: unknown;
  issues: IvrIssue[];
  versions: IvrVersion[];
}

export interface IvrIssue {
  severity: "error" | "warning";
  code: string;
  nodeId: string | null;
  path: string;
  message: string;
}

export interface IvrVersion {
  version: number;
  createdAt: string;
  createdBy: string;
  note: string;
  nodeCount: number;
  languages: string[];
  hasExternalTransfer: boolean;
  published: boolean;
}

export interface Me {
  application: {
    id: string;
    name: string;
    kind: string;
    status: string;
    mapping: Record<string, unknown>;
  };
  scopes: string[];
  /** The agency, workstation (tenant) or voice account this token is limited to; null = the whole application. */
  binding: {
    agencyId: string | null;
    workstationId: string | null;
    tenantId: string | null;
    voiceAccountId: string | null;
  } | null;
  /** Bizenly profile of the application; null for other applications. */
  profile: {
    requireBinding: "none" | "workstation";
  } | null;
  limits: {
    maxVoiceAccounts: number;
    maxConcurrentCalls: number;
    callsPerMinute: number;
    requestsPerMinute: number;
    allowOutbound: boolean;
    allowedPrefixes: string[];
    ring: {
      enabled: boolean;
      ringTimeoutSec: number;
      joinTimeoutSec: number;
      reconnectSec: number;
      fallback: "none" | "sip";
      directPush: boolean;
      pushTargets: "voice_account" | "tenant";
      maxDevicesPerVoiceAccount: number;
    };
  };
}

/** For the claiming device only. `join.token` is single use and expires at `join.expiresAt`; never log or store it. The device sends a SIP INVITE to `extension` with the header `header: <token>`. */
export interface MediaSession {
  callId: string;
  state: "claimed" | "connected" | "reconnecting";
  join: {
    token: string;
    header: "X-BZ-Join";
    extension: "bzjoin";
    expiresAt: string;
  };
  sip: {
    wssUrl: string | null;
    domain: string;
    username: string;
    extension: string;
    certificateTrusted: boolean;
  };
  /** Single-use WebSocket ticket (about a minute). Connect to `wsTicket.url`; `sip.wssUrl` alone is refused. Rejoin returns a fresh one. */
  wsTicket?: {
    ticket: string;
    url: string;
    expiresAt: string;
    ttlSeconds: number;
  };
  iceServers: IceServer[];
  iceTransportPolicy: "all" | "relay";
  credentialsExpireAt: string;
}

/** A WhatsApp Business Calling connection of the application (official Meta Cloud API). The owner enters the Meta credentials; the application never sees them. */
export interface MetaConnection {
  id: string;
  phoneNumberId: string;
  wabaId: string;
  businessNumber: string;
  tenantId: string | null;
  state: "pending" | "verified" | "configured" | "tested" | "active" | "error" | "disabled";
  /** Why the connection is not (yet) usable: facts only, e.g. `credentials_missing`, `tls_not_ready`. */
  blockers: string[];
  callingDirection: "inbound" | "outbound" | "both";
  outboundEnabled: boolean;
  route: {
    kind: "none";
  } | {
    kind: "voice_account";
    voiceAccountId: string;
  } | {
    kind: "ivr";
    flowId: string;
  } | {
    kind: "ai_agent";
    agentId: string;
  };
}

/** A number on the opt-out list. */
export interface OptOutEntry {
  number: string;
  scope: "automated" | "all";
  createdAt: string;
}

/** Whether calls to the number from applications are refused. */
export interface OptOutLookup {
  number: string;
  optedOut: boolean;
  scope: "automated" | "all" | null;
}

/** The offer of an incoming call to the application's devices. */
export interface RingSession {
  callId: string;
  state: "ringing" | "claimed" | "connected" | "reconnecting" | "completed" | "missed" | "cancelled" | "fallback" | "failed";
  endCause: string | null;
  offeredAt: string;
  expiresAt: string;
  targetVoiceAccountId: string;
  claim: {
    voiceAccountId: string;
    deviceId: string | null;
    claimedAt: string;
  } | null;
  joinExpiresAt: string | null;
  connectedAt: string | null;
  reconnectDeadline: string | null;
}

/** A business unit of the application. `usable` is false when it is disabled or its externalRef left the application mapping. */
export interface Tenant {
  id: string;
  name: string;
  externalRef: string;
  agencyId: string | null;
  status: "active" | "disabled";
  usable: boolean;
}

/** Counts for one UTC day. Request counters may lag by up to 10 s. */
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

/** A usage statement issued by the owner for one closed month. It is not a tax invoice. */
export interface UsageStatement {
  id: string;
  number: string;
  state: "issued" | "void";
  period: string;
  currency: string;
  lines: {
    kind: string;
    description: string;
    quantity: number;
    unit: string;
    amountMicros: number;
    amount: string;
  }[];
  subtotalMicros: number;
  subtotal: string;
  taxBps: number;
  taxLabel: string;
  taxMicros: number;
  tax: string;
  totalMicros: number;
  total: string;
  issuedAt: string;
  voidedAt: string | null;
  disclaimer: string;
}

export interface UsageTotals {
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

/** A SIP account for one agent. It works once `state` is `active` (the owner applied the SIP configuration). */
export interface VoiceAccount {
  id: string;
  tenantId: string;
  externalRef: string | null;
  displayName: string;
  state: "pending_apply" | "active" | "disabled";
  credentialsPending: boolean;
  enabled: boolean;
  sip: {
    username: string;
    extension: string;
  };
  /** The endpoint speaks WebRTC (DTLS-SRTP, ICE) over WSS. */
  webrtc: boolean;
  /** `sip` rings the account's SIP contacts; `claim` offers incoming calls to devices (see answerCall). */
  incomingMode: "sip" | "claim";
  /** Bizenly agency of the tenant, copied when the account was created. */
  agencyId: string | null;
  /** Bizenly workstation of the tenant, copied when the account was created. */
  workstationId: string | null;
  outbound: {
    callerId: string;
    allowedPrefixes: string[];
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface VoiceAccountCreated {
  voiceAccount: VoiceAccount;
  sip: {
    username: string;
    /** Shown once. Null when an idempotent replay cannot show it again; call rotate then. */
    password: string | null;
    domain: string | null;
    port: number;
    transports: string[];
    /** WebSocket URL for WebRTC clients; null when the account is not WebRTC or WebRTC is not available. */
    wssUrl: string | null;
  };
  notice: string;
  secretRedacted?: boolean;
}

/** Whether WhatsApp calling exists for this WAapi application. Only numbers on the official WhatsApp Business Platform (Cloud API) can call. */
export interface WaapiStatus {
  waapiAccountId: string;
  connectionType: "qr_session" | "official_cloud_api";
  whatsappCalling: "available" | "not_configured" | "not_supported_for_qr_sessions";
  /** The MetaAppConnection of this application (same shape as getMetaConnection), or null. */
  metaConnection: Record<string, unknown> | null;
  notice: string;
}

/** Signalling and ICE details for a WebRTC client. The SIP password is never returned: the device holds the voice-account credential the application delivered to it. */
export interface WebrtcSession {
  voiceAccountId: string;
  sip: {
    wssUrl: string;
    domain: string;
    username: string;
    extension: string;
    /** false while the server still uses its self-signed IP certificate: mobile clients should refuse to connect. */
    certificateTrusted: boolean;
  };
  iceServers: IceServer[];
  iceTransportPolicy: "all" | "relay";
  expiresAt: string;
  ttlSeconds: number;
  /** Single-use WebSocket ticket (about a minute): connect to `wsTicket.url`. Use POST /webrtc/ws-ticket for a fresh one on every reconnect. */
  wsTicket: {
    ticket: string;
    url: string;
    expiresAt: string;
    ttlSeconds: number;
  };
}

/** The call permission a WhatsApp user gave to the business number, as last reported by Meta. */
export interface WhatsAppCallPermission {
  waId: string;
  status: "no_permission" | "temporary" | "permanent" | "rejected" | "revoked" | "expired";
  expiresAt: string | null;
  source: string;
  responseSource: string | null;
  consecutiveUnanswered: number;
  eventAt: string;
  updatedAt: string;
}

/** A single-use WebSocket ticket for the SIP WebRTC signalling connection. Request a new one before every (re)connect. */
export interface WsTicket {
  /** Single-use secret. Never log it or store it. */
  ticket: string;
  /** The wss:// URL with the ticket already appended; connect to this URL. */
  url: string;
  expiresAt: string;
  ttlSeconds: number;
}

export type ActiveCallsResponse = {
  items: Call[];
};

export type AddOptOutRequest = {
  /** E.164 number, for example +919876543210. */
  number: string;
  /** automated: no calls started by applications. all: no calls at all, also from the panel. */
  scope?: "automated" | "all";
  reason?: string;
};

export type AddOptOutResponse = OptOutEntry;

export type AnswerCallRequest = {
  voiceAccountId: string;
  deviceId?: string;
};

export type AnswerCallResponse = MediaSession;

export type BillingSummaryQuery = {
  period?: string;
  currency?: "INR" | "USD" | "EUR" | "GBP" | "AED" | "SGD";
};

export type BillingSummaryResponse = BillingSummary;

export type ChannelsUsageResponse = ChannelsUsage;

export type CreateAiAgentRequest = {
  kind: "voice_agent" | "translator";
  name: string;
  tenantId?: string;
};

export type CreateAiAgentResponse = AiAgentDetail;

export type CreateCallRequest = {
  voiceAccountId: string;
  destination: string;
  mode?: "agent_first" | "ai_agent";
  aiAgentId?: string;
  language?: string;
  metadata?: Record<string, string>;
};

export type CreateCallResponse = {
  callId: string;
  status: "originating";
};

export type CreateIvrFlowRequest = {
  name: string;
  description?: string;
  tenantId?: string;
  languages: string[];
  defaultLanguage: string;
  prompts?: {
    key: string;
    lang: string;
    text: string;
  }[];
};

export type CreateIvrFlowResponse = IvrFlowDetail;

export type CreateVoiceAccountRequest = {
  tenantId: string;
  displayName: string;
  externalRef?: string;
  outboundDid?: string;
  allowedPrefixes?: string[];
  codecs?: ("alaw" | "ulaw" | "g722" | "opus")[];
  maxContacts?: number;
  webrtc?: boolean;
  incomingMode?: "sip" | "claim";
};

export type CreateVoiceAccountResponse = VoiceAccountCreated;

export type CreateWebrtcSessionRequest = {
  voiceAccountId: string;
};

export type CreateWebrtcSessionResponse = WebrtcSession;

export type CreateWebrtcWsTicketRequest = {
  voiceAccountId: string;
};

export type CreateWebrtcWsTicketResponse = WsTicket;

export type CreateWhatsAppCallRequest = {
  connectionId: string;
  voiceAccountId: string;
  to: string;
  metadata?: Record<string, string>;
};

export type CreateWhatsAppCallResponse = {
  id: string;
  state: "originating";
  to: string;
  connectionId: string;
  voiceAccountId: string;
};

export type DisableVoiceAccountRequest = Record<string, unknown>;

export type DisableVoiceAccountResponse = VoiceAccount;

export type EnableVoiceAccountRequest = Record<string, unknown>;

export type EnableVoiceAccountResponse = VoiceAccount;

export type GetAiAgentResponse = AiAgentDetail;

export type GetCallResponse = Call;

export type GetCallPermissionResponse = WhatsAppCallPermission;

export type GetCallRingResponse = RingSession;

export type GetCallTranscriptResponse = AiTranscript;

export type GetDeviceResponse = Device;

export type GetIvrFlowResponse = IvrFlowDetail;

export type GetMetaConnectionResponse = MetaConnection;

export type GetOptOutResponse = OptOutLookup;

export type GetStatementResponse = UsageStatement;

export type GetTenantResponse = Tenant;

export type GetVoiceAccountResponse = VoiceAccount;

export type HangupCallRequest = {
  reason?: "normal" | "busy" | "rejected";
};

export type HangupCallResponse = {
  ok: true;
};

export type HealthResponse = {
  status: "ok";
};

export type ListAiAgentsQuery = {
  kind?: "voice_agent" | "translator";
};

export type ListAiAgentsResponse = {
  items: AiAgent[];
};

export type ListAiDisclosureTemplatesResponse = {
  items: AiDisclosureTemplate[];
};

export type ListBizenlyWorkstationsResponse = {
  items: BizenlyWorkstation[];
};

export type ListCallsQuery = {
  cursor?: string;
  limit?: number;
  state?: "active" | "ended";
  tenantId?: string;
  voiceAccountId?: string;
  direction?: "inbound" | "outbound" | "internal";
  from?: string;
  to?: string;
};

export type ListCallsResponse = {
  items: Call[];
  nextCursor: string | null;
};

export type ListDevicesQuery = {
  cursor?: string;
  limit?: number;
  voiceAccountId?: string;
  state?: "active" | "revoked";
};

export type ListDevicesResponse = {
  items: Device[];
  nextCursor: string | null;
};

export type ListDidRoutesResponse = {
  items: DidRoute[];
};

export type ListDidsQuery = {
  cursor?: string;
  limit?: number;
  tenantId?: string;
};

export type ListDidsResponse = {
  items: Did[];
  nextCursor: string | null;
};

export type ListIvrFlowsQuery = {
  cursor?: string;
  limit?: number;
  q?: string;
  archived?: "true" | "false";
};

export type ListIvrFlowsResponse = {
  items: IvrFlow[];
  nextCursor: string | null;
};

export type ListMetaConnectionsResponse = {
  items: MetaConnection[];
};

export type ListStatementsQuery = {
  cursor?: string;
  limit?: number;
};

export type ListStatementsResponse = {
  items: UsageStatement[];
  nextCursor: string | null;
};

export type ListTenantsQuery = {
  cursor?: string;
  limit?: number;
};

export type ListTenantsResponse = {
  items: Tenant[];
  nextCursor: string | null;
};

export type ListVoiceAccountsQuery = {
  cursor?: string;
  limit?: number;
  tenantId?: string;
  workstationId?: string;
  state?: "pending_apply" | "active" | "disabled";
};

export type ListVoiceAccountsResponse = {
  items: VoiceAccount[];
  nextCursor: string | null;
};

export type ListWebhooksResponse = {
  webhooks: {
    id: string;
    url: string;
    events: string[];
    enabled: boolean;
  }[];
};

export type MeResponse = Me;

export type OpenapiResponse = Record<string, unknown>;

export type ProvisionBizenlyWorkstationResponse = {
  tenant: {
    id: string;
    name: string;
    externalRef: string;
    agencyId: string | null;
    status: "active" | "disabled";
    usable: boolean;
  };
  created: boolean;
};

export type ProvisionMetaRequest = {
  phoneNumberId: string;
  wabaId: string;
  businessNumber: string;
  tenantId?: string;
};

export type ProvisionMetaResponse = {
  connection: MetaConnection;
  created: boolean;
  ownerActionsRequired: string[];
};

export type PublishAiAgentRequest = {
  draftRev: number;
  note?: string;
};

export type PublishAiAgentResponse = AiAgentVersion;

export type PublishIvrFlowRequest = {
  draftRev: number;
  note?: string;
  ttsProviderId?: string;
};

export type PublishIvrFlowResponse = IvrVersion;

export type RegisterDeviceRequest = {
  voiceAccountId: string;
  installationId: string;
  platform: "android" | "ios" | "web";
  push: {
    kind: "fcm";
    token: string;
  } | {
    kind: "apns_voip";
    token: string;
    environment: "sandbox" | "production";
    topic: string;
  } | {
    kind: "none";
  };
  label?: string;
  appVersion?: string;
};

export type RegisterDeviceResponse = {
  device: Device;
  created: boolean;
};

export type RejectCallRequest = {
  reason?: "busy" | "declined";
};

export type RejectCallResponse = {
  ok: true;
};

export type RejoinCallRequest = {
  voiceAccountId: string;
  deviceId?: string;
};

export type RejoinCallResponse = MediaSession;

export type RelayMetaWebhookRequest = {
  connectionId: string;
  signature: string;
  payload: string;
};

export type RelayMetaWebhookResponse = {
  accepted: number;
  duplicates: number;
};

export type RequestCallPermissionRequest = {
  to: string;
  kind?: "interactive" | "template";
  bodyText?: string;
  template?: {
    name: string;
    language: string;
  };
};

export type RequestCallPermissionResponse = {
  requestId: string;
  state: "sent";
  metaMessageId: string | null;
};

export type ResolveBizenlyStorefrontQuery = {
  host: string;
};

export type ResolveBizenlyStorefrontResponse = {
  host: string;
  agencyId: string | null;
  workstationId: string;
  tenantId: string | null;
};

export type RevokeDeviceRequest = Record<string, unknown>;

export type RevokeDeviceResponse = Device;

export type RollbackIvrFlowRequest = {
  version: number;
};

export type RollbackIvrFlowResponse = IvrFlow;

export type RotateVoiceAccountRequest = Record<string, unknown>;

export type RotateVoiceAccountResponse = VoiceAccountCreated;

export type SetDidRouteRequest = {
  did: string;
  target: {
    kind: "ivr";
    flowId: string;
  } | {
    kind: "ai_agent";
    agentId: string;
  };
};

export type SetDidRouteResponse = DidRoute;

export type SetMetaRouteRequest = {
  kind: "none";
} | {
  kind: "voice_account";
  voiceAccountId: string;
} | {
  kind: "ivr";
  flowId: string;
} | {
  kind: "ai_agent";
  agentId: string;
};

export type SetMetaRouteResponse = MetaConnection;

export type StartCallAiRequest = {
  agentId: string;
  agentLeg?: "leave" | "stay";
  language?: string;
};

export type StartCallAiResponse = {
  ok: true;
};

export type StartCallTranslationRequest = {
  translatorId: string;
  agentLegId: string;
  partyLegId?: string;
};

export type StartCallTranslationResponse = {
  ok: true;
};

export type StopCallAiRequest = {
  handoverTo?: Record<string, unknown> | null;
};

export type StopCallAiResponse = {
  ok: true;
};

export type StopCallTranslationRequest = Record<string, unknown>;

export type StopCallTranslationResponse = {
  ok: true;
};

export type TokenRequest = {
  grant_type: "client_credentials";
  client_id?: string;
  client_secret?: string;
  scope?: string;
  tenant_id?: string;
  workstation_id?: string;
  agency_id?: string;
  voice_account_id?: string;
  storefront_host?: string;
};

export type TokenResponse = {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  scope: string;
  binding: {
    agencyId: string | null;
    workstationId: string | null;
    tenantId: string | null;
    voiceAccountId: string | null;
  } | null;
};

export type UpdateAiAgentDraftRequest = {
  config: Record<string, unknown>;
  draftRev: number;
};

export type UpdateAiAgentDraftResponse = {
  draftRev: number;
  issues: AiIssue[];
};

export type UpdateDeviceTokenRequest = {
  push: {
    kind: "fcm";
    token: string;
  } | {
    kind: "apns_voip";
    token: string;
    environment: "sandbox" | "production";
    topic: string;
  } | {
    kind: "none";
  };
};

export type UpdateDeviceTokenResponse = Device;

export type UpdateIvrFlowDraftRequest = {
  graph?: unknown;
  draftRev: number;
  prompts?: {
    key: string;
    lang: string;
    text: string;
  }[];
};

export type UpdateIvrFlowDraftResponse = {
  draftRev: number;
  issues: IvrIssue[];
};

export type UpdateVoiceAccountRequest = {
  displayName?: string;
  externalRef?: string | null;
  webrtc?: boolean;
  incomingMode?: "sip" | "claim";
};

export type UpdateVoiceAccountResponse = VoiceAccount;

export type UsageQuery = {
  from?: string;
  to?: string;
};

export type UsageResponse = {
  from: string;
  to: string;
  items: UsageDay[];
  totals: UsageTotals;
};

export type WaapiStatusResponse = WaapiStatus;

/** Every operation: HTTP method, path, the OAuth scope it needs and whether it accepts an Idempotency-Key. */
export const OPERATIONS = {
  activeCalls: { method: "get", path: "/v1/calls/active", scope: "calls:read", idempotent: false, status: 200 },
  addOptOut: { method: "post", path: "/v1/compliance/opt-outs", scope: "compliance:write", idempotent: false, status: 201 },
  answerCall: { method: "post", path: "/v1/calls/{id}/answer", scope: "calls:control", idempotent: false, status: 200 },
  billingSummary: { method: "get", path: "/v1/billing/summary", scope: "billing:read", idempotent: false, status: 200 },
  channelsUsage: { method: "get", path: "/v1/channels/usage", scope: "usage:read", idempotent: false, status: 200 },
  createAiAgent: { method: "post", path: "/v1/ai/agents", scope: "ai:manage", idempotent: true, status: 200 },
  createCall: { method: "post", path: "/v1/calls", scope: "calls:write", idempotent: true, status: 202 },
  createIvrFlow: { method: "post", path: "/v1/ivr/flows", scope: "ivr:manage", idempotent: true, status: 200 },
  createVoiceAccount: { method: "post", path: "/v1/voice-accounts", scope: "sip:endpoints", idempotent: true, status: 201 },
  createWebrtcSession: { method: "post", path: "/v1/webrtc/session", scope: "webrtc:session", idempotent: false, status: 200 },
  createWebrtcWsTicket: { method: "post", path: "/v1/webrtc/ws-ticket", scope: "webrtc:session", idempotent: false, status: 200 },
  createWhatsAppCall: { method: "post", path: "/v1/whatsapp/calls", scope: "calls:write", idempotent: true, status: 202 },
  disableVoiceAccount: { method: "post", path: "/v1/voice-accounts/{id}/disable", scope: "sip:endpoints", idempotent: true, status: 200 },
  enableVoiceAccount: { method: "post", path: "/v1/voice-accounts/{id}/enable", scope: "sip:endpoints", idempotent: true, status: 200 },
  getAiAgent: { method: "get", path: "/v1/ai/agents/{id}", scope: "ai:manage", idempotent: false, status: 200 },
  getCall: { method: "get", path: "/v1/calls/{id}", scope: "calls:read", idempotent: false, status: 200 },
  getCallPermission: { method: "get", path: "/v1/integrations/meta/connections/{id}/permissions/{waId}", scope: "whatsapp:permissions", idempotent: false, status: 200 },
  getCallRing: { method: "get", path: "/v1/calls/{id}/ring", scope: "calls:read", idempotent: false, status: 200 },
  getCallTranscript: { method: "get", path: "/v1/calls/{id}/transcript", scope: "transcripts:read", idempotent: false, status: 200 },
  getDevice: { method: "get", path: "/v1/devices/{id}", scope: "devices:write", idempotent: false, status: 200 },
  getIvrFlow: { method: "get", path: "/v1/ivr/flows/{id}", scope: "ivr:manage", idempotent: false, status: 200 },
  getMetaConnection: { method: "get", path: "/v1/integrations/meta/connections/{id}", scope: "meta:provision", idempotent: false, status: 200 },
  getOptOut: { method: "get", path: "/v1/compliance/opt-outs/{number}", scope: "compliance:write", idempotent: false, status: 200 },
  getStatement: { method: "get", path: "/v1/billing/statements/{id}", scope: "billing:read", idempotent: false, status: 200 },
  getTenant: { method: "get", path: "/v1/tenants/{id}", scope: "tenants:read", idempotent: false, status: 200 },
  getVoiceAccount: { method: "get", path: "/v1/voice-accounts/{id}", scope: "sip:endpoints", idempotent: false, status: 200 },
  hangupCall: { method: "post", path: "/v1/calls/{id}/hangup", scope: "calls:control", idempotent: true, status: 200 },
  health: { method: "get", path: "/v1/health", scope: null, idempotent: false, status: 200 },
  listAiAgents: { method: "get", path: "/v1/ai/agents", scope: "ai:manage", idempotent: false, status: 200 },
  listAiDisclosureTemplates: { method: "get", path: "/v1/ai/disclosure-templates", scope: "ai:manage", idempotent: false, status: 200 },
  listBizenlyWorkstations: { method: "get", path: "/v1/bizenly/workstations", scope: "tenants:read", idempotent: false, status: 200 },
  listCalls: { method: "get", path: "/v1/calls", scope: "calls:read", idempotent: false, status: 200 },
  listDevices: { method: "get", path: "/v1/devices", scope: "devices:write", idempotent: false, status: 200 },
  listDidRoutes: { method: "get", path: "/v1/did-routes", scope: "numbers:read", idempotent: false, status: 200 },
  listDids: { method: "get", path: "/v1/dids", scope: "numbers:read", idempotent: false, status: 200 },
  listIvrFlows: { method: "get", path: "/v1/ivr/flows", scope: "ivr:manage", idempotent: false, status: 200 },
  listMetaConnections: { method: "get", path: "/v1/integrations/meta/connections", scope: "meta:provision", idempotent: false, status: 200 },
  listStatements: { method: "get", path: "/v1/billing/statements", scope: "billing:read", idempotent: false, status: 200 },
  listTenants: { method: "get", path: "/v1/tenants", scope: "tenants:read", idempotent: false, status: 200 },
  listVoiceAccounts: { method: "get", path: "/v1/voice-accounts", scope: "sip:endpoints", idempotent: false, status: 200 },
  listWebhooks: { method: "get", path: "/v1/webhooks", scope: "webhooks:manage", idempotent: false, status: 200 },
  me: { method: "get", path: "/v1/me", scope: null, idempotent: false, status: 200 },
  openapi: { method: "get", path: "/v1/openapi.json", scope: null, idempotent: false, status: 200 },
  provisionBizenlyWorkstation: { method: "post", path: "/v1/bizenly/workstations/{workstationId}/provision", scope: "tenants:provision", idempotent: true, status: 200 },
  provisionMeta: { method: "post", path: "/v1/integrations/meta/connections", scope: "meta:provision", idempotent: true, status: 200 },
  publishAiAgent: { method: "post", path: "/v1/ai/agents/{id}/publish", scope: "ai:manage", idempotent: true, status: 200 },
  publishIvrFlow: { method: "post", path: "/v1/ivr/flows/{id}/publish", scope: "ivr:manage", idempotent: true, status: 200 },
  registerDevice: { method: "post", path: "/v1/devices/register", scope: "devices:write", idempotent: true, status: 200 },
  rejectCall: { method: "post", path: "/v1/calls/{id}/reject", scope: "calls:control", idempotent: true, status: 200 },
  rejoinCall: { method: "post", path: "/v1/calls/{id}/rejoin", scope: "calls:control", idempotent: false, status: 200 },
  relayMetaWebhook: { method: "post", path: "/v1/integrations/meta/webhook-relay", scope: "meta:provision", idempotent: false, status: 200 },
  requestCallPermission: { method: "post", path: "/v1/integrations/meta/connections/{id}/permission-requests", scope: "whatsapp:permissions", idempotent: true, status: 200 },
  resolveBizenlyStorefront: { method: "get", path: "/v1/bizenly/storefronts/resolve", scope: "tenants:read", idempotent: false, status: 200 },
  revokeDevice: { method: "post", path: "/v1/devices/{id}/revoke", scope: "devices:write", idempotent: true, status: 200 },
  rollbackIvrFlow: { method: "post", path: "/v1/ivr/flows/{id}/rollback", scope: "ivr:manage", idempotent: true, status: 200 },
  rotateVoiceAccount: { method: "post", path: "/v1/voice-accounts/{id}/rotate", scope: "sip:endpoints", idempotent: true, status: 200 },
  setDidRoute: { method: "post", path: "/v1/did-routes", scope: "numbers:route", idempotent: true, status: 200 },
  setMetaRoute: { method: "patch", path: "/v1/integrations/meta/connections/{id}/route", scope: "numbers:route", idempotent: false, status: 200 },
  startCallAi: { method: "post", path: "/v1/calls/{id}/ai/start", scope: "ai:control", idempotent: true, status: 200 },
  startCallTranslation: { method: "post", path: "/v1/calls/{id}/translation/start", scope: "ai:control", idempotent: true, status: 200 },
  stopCallAi: { method: "post", path: "/v1/calls/{id}/ai/stop", scope: "ai:control", idempotent: true, status: 200 },
  stopCallTranslation: { method: "post", path: "/v1/calls/{id}/translation/stop", scope: "ai:control", idempotent: true, status: 200 },
  token: { method: "post", path: "/v1/auth/token", scope: null, idempotent: false, status: 200 },
  updateAiAgentDraft: { method: "patch", path: "/v1/ai/agents/{id}/draft", scope: "ai:manage", idempotent: false, status: 200 },
  updateDeviceToken: { method: "post", path: "/v1/devices/{id}/token", scope: "devices:write", idempotent: true, status: 200 },
  updateIvrFlowDraft: { method: "patch", path: "/v1/ivr/flows/{id}/draft", scope: "ivr:manage", idempotent: false, status: 200 },
  updateVoiceAccount: { method: "patch", path: "/v1/voice-accounts/{id}", scope: "sip:endpoints", idempotent: false, status: 200 },
  usage: { method: "get", path: "/v1/usage", scope: "usage:read", idempotent: false, status: 200 },
  waapiStatus: { method: "get", path: "/v1/waapi/status", scope: "tenants:read", idempotent: false, status: 200 },
} as const;
