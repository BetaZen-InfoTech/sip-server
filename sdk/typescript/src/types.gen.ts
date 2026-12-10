// GENERATED FILE. Do not edit by hand; run scripts/gen-sdk.sh (it regenerates this from /v1/openapi.json).
// API version 0.6.1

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

export type ErrorCode = "invalid_json" | "unauthenticated" | "invalid_token" | "insufficient_scope" | "tenant_disabled" | "tenant_not_mapped" | "outbound_not_allowed" | "destination_not_allowed" | "not_found" | "voice_account_not_ready" | "voice_account_disabled" | "call_state_changed" | "endpoint_offline" | "outbound_blocked" | "extension_range_missing" | "extension_range_exhausted" | "idempotency_in_progress" | "in_use" | "conflict" | "payload_too_large" | "validation_failed" | "idempotency_key_reused" | "mode_not_supported" | "rate_limited" | "call_rate_limited" | "concurrency_limit" | "quota_exceeded" | "runtime_unavailable" | "already_answered" | "ring_not_active" | "device_revoked" | "not_eligible" | "webrtc_unavailable";

/** Every failure uses this envelope. */
export interface ErrorEnvelope {
  error: {
    code: "invalid_json" | "unauthenticated" | "invalid_token" | "insufficient_scope" | "tenant_disabled" | "tenant_not_mapped" | "outbound_not_allowed" | "destination_not_allowed" | "not_found" | "voice_account_not_ready" | "voice_account_disabled" | "call_state_changed" | "endpoint_offline" | "outbound_blocked" | "extension_range_missing" | "extension_range_exhausted" | "idempotency_in_progress" | "in_use" | "conflict" | "payload_too_large" | "validation_failed" | "idempotency_key_reused" | "mode_not_supported" | "rate_limited" | "call_rate_limited" | "concurrency_limit" | "quota_exceeded" | "runtime_unavailable" | "already_answered" | "ring_not_active" | "device_revoked" | "not_eligible" | "webrtc_unavailable";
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
  iceServers: IceServer[];
  iceTransportPolicy: "all" | "relay";
  credentialsExpireAt: string;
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
}

export type ActiveCallsResponse = {
  items: Call[];
};

export type AnswerCallRequest = {
  voiceAccountId: string;
  deviceId?: string;
};

export type AnswerCallResponse = MediaSession;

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
  webrtc?: boolean;
  incomingMode?: "sip" | "claim";
};

export type CreateVoiceAccountResponse = VoiceAccountCreated;

export type CreateWebrtcSessionRequest = {
  voiceAccountId: string;
};

export type CreateWebrtcSessionResponse = WebrtcSession;

export type DisableVoiceAccountRequest = Record<string, unknown>;

export type DisableVoiceAccountResponse = VoiceAccount;

export type EnableVoiceAccountRequest = Record<string, unknown>;

export type EnableVoiceAccountResponse = VoiceAccount;

export type GetCallResponse = Call;

export type GetCallRingResponse = RingSession;

export type GetDeviceResponse = Device;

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

export type ListDidsQuery = {
  cursor?: string;
  limit?: number;
  tenantId?: string;
};

export type ListDidsResponse = {
  items: Did[];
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

export type RevokeDeviceRequest = Record<string, unknown>;

export type RevokeDeviceResponse = Device;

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

/** Every operation: HTTP method, path, the OAuth scope it needs and whether it accepts an Idempotency-Key. */
export const OPERATIONS = {
  activeCalls: { method: "get", path: "/v1/calls/active", scope: "calls:read", idempotent: false, status: 200 },
  answerCall: { method: "post", path: "/v1/calls/{id}/answer", scope: "calls:control", idempotent: false, status: 200 },
  channelsUsage: { method: "get", path: "/v1/channels/usage", scope: "usage:read", idempotent: false, status: 200 },
  createCall: { method: "post", path: "/v1/calls", scope: "calls:write", idempotent: true, status: 202 },
  createVoiceAccount: { method: "post", path: "/v1/voice-accounts", scope: "sip:endpoints", idempotent: true, status: 201 },
  createWebrtcSession: { method: "post", path: "/v1/webrtc/session", scope: "webrtc:session", idempotent: false, status: 200 },
  disableVoiceAccount: { method: "post", path: "/v1/voice-accounts/{id}/disable", scope: "sip:endpoints", idempotent: true, status: 200 },
  enableVoiceAccount: { method: "post", path: "/v1/voice-accounts/{id}/enable", scope: "sip:endpoints", idempotent: true, status: 200 },
  getCall: { method: "get", path: "/v1/calls/{id}", scope: "calls:read", idempotent: false, status: 200 },
  getCallRing: { method: "get", path: "/v1/calls/{id}/ring", scope: "calls:read", idempotent: false, status: 200 },
  getDevice: { method: "get", path: "/v1/devices/{id}", scope: "devices:write", idempotent: false, status: 200 },
  getTenant: { method: "get", path: "/v1/tenants/{id}", scope: "tenants:read", idempotent: false, status: 200 },
  getVoiceAccount: { method: "get", path: "/v1/voice-accounts/{id}", scope: "sip:endpoints", idempotent: false, status: 200 },
  hangupCall: { method: "post", path: "/v1/calls/{id}/hangup", scope: "calls:control", idempotent: true, status: 200 },
  health: { method: "get", path: "/v1/health", scope: null, idempotent: false, status: 200 },
  listCalls: { method: "get", path: "/v1/calls", scope: "calls:read", idempotent: false, status: 200 },
  listDevices: { method: "get", path: "/v1/devices", scope: "devices:write", idempotent: false, status: 200 },
  listDids: { method: "get", path: "/v1/dids", scope: "numbers:read", idempotent: false, status: 200 },
  listTenants: { method: "get", path: "/v1/tenants", scope: "tenants:read", idempotent: false, status: 200 },
  listVoiceAccounts: { method: "get", path: "/v1/voice-accounts", scope: "sip:endpoints", idempotent: false, status: 200 },
  listWebhooks: { method: "get", path: "/v1/webhooks", scope: "webhooks:manage", idempotent: false, status: 200 },
  me: { method: "get", path: "/v1/me", scope: null, idempotent: false, status: 200 },
  openapi: { method: "get", path: "/v1/openapi.json", scope: null, idempotent: false, status: 200 },
  registerDevice: { method: "post", path: "/v1/devices/register", scope: "devices:write", idempotent: true, status: 200 },
  rejectCall: { method: "post", path: "/v1/calls/{id}/reject", scope: "calls:control", idempotent: true, status: 200 },
  rejoinCall: { method: "post", path: "/v1/calls/{id}/rejoin", scope: "calls:control", idempotent: false, status: 200 },
  revokeDevice: { method: "post", path: "/v1/devices/{id}/revoke", scope: "devices:write", idempotent: true, status: 200 },
  rotateVoiceAccount: { method: "post", path: "/v1/voice-accounts/{id}/rotate", scope: "sip:endpoints", idempotent: true, status: 200 },
  token: { method: "post", path: "/v1/auth/token", scope: null, idempotent: false, status: 200 },
  updateDeviceToken: { method: "post", path: "/v1/devices/{id}/token", scope: "devices:write", idempotent: true, status: 200 },
  updateVoiceAccount: { method: "patch", path: "/v1/voice-accounts/{id}", scope: "sip:endpoints", idempotent: false, status: 200 },
  usage: { method: "get", path: "/v1/usage", scope: "usage:read", idempotent: false, status: 200 },
} as const;
