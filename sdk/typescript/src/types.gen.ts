// GENERATED FILE. Do not edit by hand; run scripts/gen-sdk.sh (it regenerates this from /v1/openapi.json).
// API version 0.6.1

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

/** A number allocated to the application. */
export interface Did {
  number: string;
  tenantId: string | null;
  label: string;
  inboundVoiceAccountId: string | null;
  usableAsCallerId: boolean;
}

export type ErrorCode = "invalid_json" | "unauthenticated" | "invalid_token" | "insufficient_scope" | "tenant_disabled" | "tenant_not_mapped" | "outbound_not_allowed" | "destination_not_allowed" | "not_found" | "voice_account_not_ready" | "voice_account_disabled" | "call_state_changed" | "endpoint_offline" | "outbound_blocked" | "extension_range_missing" | "extension_range_exhausted" | "idempotency_in_progress" | "in_use" | "conflict" | "payload_too_large" | "validation_failed" | "idempotency_key_reused" | "mode_not_supported" | "rate_limited" | "call_rate_limited" | "concurrency_limit" | "quota_exceeded" | "runtime_unavailable" | "destination_opted_out";

/** Every failure uses this envelope. */
export interface ErrorEnvelope {
  error: {
    code: "invalid_json" | "unauthenticated" | "invalid_token" | "insufficient_scope" | "tenant_disabled" | "tenant_not_mapped" | "outbound_not_allowed" | "destination_not_allowed" | "not_found" | "voice_account_not_ready" | "voice_account_disabled" | "call_state_changed" | "endpoint_offline" | "outbound_blocked" | "extension_range_missing" | "extension_range_exhausted" | "idempotency_in_progress" | "in_use" | "conflict" | "payload_too_large" | "validation_failed" | "idempotency_key_reused" | "mode_not_supported" | "rate_limited" | "call_rate_limited" | "concurrency_limit" | "quota_exceeded" | "runtime_unavailable" | "destination_opted_out";
    message: string;
    [key: string]: unknown;
  };
  requestId?: string;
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
  limits: {
    maxVoiceAccounts: number;
    maxConcurrentCalls: number;
    callsPerMinute: number;
    requestsPerMinute: number;
    allowOutbound: boolean;
    allowedPrefixes: string[];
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
  };
  notice: string;
  secretRedacted?: boolean;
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

export type BillingSummaryQuery = {
  period?: string;
  currency?: "INR" | "USD" | "EUR" | "GBP" | "AED" | "SGD";
};

export type BillingSummaryResponse = BillingSummary;

export type ChannelsUsageResponse = ChannelsUsage;

export type CreateCallRequest = {
  voiceAccountId: string;
  destination: string;
  mode?: "agent_first";
  metadata?: Record<string, string>;
};

export type CreateCallResponse = {
  callId: string;
  status: "originating";
};

export type CreateVoiceAccountRequest = {
  tenantId: string;
  displayName: string;
  externalRef?: string;
  outboundDid?: string;
  allowedPrefixes?: string[];
  codecs?: ("alaw" | "ulaw" | "g722" | "opus")[];
  maxContacts?: number;
};

export type CreateVoiceAccountResponse = VoiceAccountCreated;

export type DisableVoiceAccountRequest = Record<string, unknown>;

export type DisableVoiceAccountResponse = VoiceAccount;

export type EnableVoiceAccountRequest = Record<string, unknown>;

export type EnableVoiceAccountResponse = VoiceAccount;

export type GetCallResponse = Call;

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

export type ListDidsQuery = {
  cursor?: string;
  limit?: number;
  tenantId?: string;
};

export type ListDidsResponse = {
  items: Did[];
  nextCursor: string | null;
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

export type RotateVoiceAccountRequest = Record<string, unknown>;

export type RotateVoiceAccountResponse = VoiceAccountCreated;

export type TokenRequest = {
  grant_type: "client_credentials";
  client_id?: string;
  client_secret?: string;
  scope?: string;
};

export type TokenResponse = {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  scope: string;
};

export type UpdateVoiceAccountRequest = {
  displayName?: string;
  externalRef?: string | null;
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

/** Every operation: HTTP method, path, the OAuth scope it needs and whether it accepts an Idempotency-Key. */
export const OPERATIONS = {
  activeCalls: { method: "get", path: "/v1/calls/active", scope: "calls:read", idempotent: false, status: 200 },
  addOptOut: { method: "post", path: "/v1/compliance/opt-outs", scope: "compliance:write", idempotent: false, status: 201 },
  billingSummary: { method: "get", path: "/v1/billing/summary", scope: "billing:read", idempotent: false, status: 200 },
  channelsUsage: { method: "get", path: "/v1/channels/usage", scope: "usage:read", idempotent: false, status: 200 },
  createCall: { method: "post", path: "/v1/calls", scope: "calls:write", idempotent: true, status: 202 },
  createVoiceAccount: { method: "post", path: "/v1/voice-accounts", scope: "sip:endpoints", idempotent: true, status: 201 },
  disableVoiceAccount: { method: "post", path: "/v1/voice-accounts/{id}/disable", scope: "sip:endpoints", idempotent: true, status: 200 },
  enableVoiceAccount: { method: "post", path: "/v1/voice-accounts/{id}/enable", scope: "sip:endpoints", idempotent: true, status: 200 },
  getCall: { method: "get", path: "/v1/calls/{id}", scope: "calls:read", idempotent: false, status: 200 },
  getOptOut: { method: "get", path: "/v1/compliance/opt-outs/{number}", scope: "compliance:write", idempotent: false, status: 200 },
  getStatement: { method: "get", path: "/v1/billing/statements/{id}", scope: "billing:read", idempotent: false, status: 200 },
  getTenant: { method: "get", path: "/v1/tenants/{id}", scope: "tenants:read", idempotent: false, status: 200 },
  getVoiceAccount: { method: "get", path: "/v1/voice-accounts/{id}", scope: "sip:endpoints", idempotent: false, status: 200 },
  hangupCall: { method: "post", path: "/v1/calls/{id}/hangup", scope: "calls:control", idempotent: true, status: 200 },
  health: { method: "get", path: "/v1/health", scope: null, idempotent: false, status: 200 },
  listCalls: { method: "get", path: "/v1/calls", scope: "calls:read", idempotent: false, status: 200 },
  listDids: { method: "get", path: "/v1/dids", scope: "numbers:read", idempotent: false, status: 200 },
  listStatements: { method: "get", path: "/v1/billing/statements", scope: "billing:read", idempotent: false, status: 200 },
  listTenants: { method: "get", path: "/v1/tenants", scope: "tenants:read", idempotent: false, status: 200 },
  listVoiceAccounts: { method: "get", path: "/v1/voice-accounts", scope: "sip:endpoints", idempotent: false, status: 200 },
  listWebhooks: { method: "get", path: "/v1/webhooks", scope: "webhooks:manage", idempotent: false, status: 200 },
  me: { method: "get", path: "/v1/me", scope: null, idempotent: false, status: 200 },
  openapi: { method: "get", path: "/v1/openapi.json", scope: null, idempotent: false, status: 200 },
  rotateVoiceAccount: { method: "post", path: "/v1/voice-accounts/{id}/rotate", scope: "sip:endpoints", idempotent: true, status: 200 },
  token: { method: "post", path: "/v1/auth/token", scope: null, idempotent: false, status: 200 },
  updateVoiceAccount: { method: "patch", path: "/v1/voice-accounts/{id}", scope: "sip:endpoints", idempotent: false, status: 200 },
  usage: { method: "get", path: "/v1/usage", scope: "usage:read", idempotent: false, status: 200 },
} as const;
