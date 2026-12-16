// GENERATED FILE. Do not edit by hand; run scripts/gen-sdk.sh (it regenerates this from /v1/openapi.json).
// API version 0.9.1

export interface AddedParticipant {
  ok: true;
  legId: string | null;
}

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

export interface BzAgency {
  agencyId: string;
  name: string | null;
  status: "active" | "archived";
  workstations: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** Each item succeeds or fails on its own. */
export interface BzBulkAssignResult {
  operationId: string;
  succeeded: number;
  failed: number;
  results: ({
    index: number;
    didId: string | null;
    number: string | null;
    ok: boolean;
    did: BzDid | null;
    error: {
      code: string;
      message: string;
    } | null;
  })[];
}

/** What this server and this application can do right now, computed from real state. */
export interface BzCapabilities {
  applicationId: string;
  apiVersion: string;
  integrationVersion: string;
  supportedIntegrationVersions: string[];
  runtimeMode: "controlled" | "direct";
  features: {
    workstationManagement: "owner" | "application";
    didSelfService: boolean;
    channelSelfService: boolean;
    webhookSelfService: boolean;
    capacityEnforcement: "enforced" | "controlled_mode_only";
    whatsappCalling: "available" | "not_configured" | "not_granted";
    ivr: "available" | "not_configured" | "not_granted";
    aiCalling: "available" | "not_configured" | "not_granted";
    translation: "available" | "not_configured" | "not_granted";
    recordings: "available" | "not_configured" | "not_granted";
    webrtc: "available" | "not_configured" | "not_granted";
    mobilePush: "available" | "not_configured" | "not_granted";
  };
  /** The scopes this token holds. */
  scopes: string[];
  /** operationIds of the Bizenly integration namespace. */
  operations: string[];
  /** Common /v1 routes Bizenly uses for IVR, AI, translation, call control, recordings, WebRTC and devices; `available` = the token has the scope. */
  commonOperations: ({
    operationId: string;
    method: string;
    path: string;
    scope: string | null;
    available: boolean;
  })[];
}

export interface BzChange {
  seq: number;
  resourceType: "workstation" | "agency" | "did" | "channel_allocation" | "sip_endpoint" | "whatsapp_account" | "entitlements";
  resourceId: string;
  version: number;
  op: "upsert" | "delete";
  workstationId: string | null;
  at: string;
  data: Record<string, unknown> | null;
}

/** Ordered by seq. A cursor older than the 30-day retention answers 410 cursor_expired: take a new snapshot. */
export interface BzChanges {
  items: BzChange[];
  nextCursor: string;
  hasMore: boolean;
  latestSeq: number;
}

/** Channel and session limits of one workstation and what is in use. */
export interface BzChannelAllocation {
  workstationId: string | null;
  tenantId: string;
  agencyId: string | null;
  mode: "dedicated" | "shared";
  channels: number;
  burst: number;
  inboundMax: number | null;
  outboundMax: number | null;
  cps: number | null;
  maxCallDurationSec: number | null;
  dailyMinutes: number | null;
  monthlyMinutes: number | null;
  /** null: the workstation sets no limit of its own. 0: none allowed. */
  aiSessions: number | null;
  /** null: the workstation sets no limit of its own. 0: none allowed. */
  translationSessions: number | null;
  /** null: the workstation sets no limit of its own. 0: none allowed. */
  conferenceLegs: number | null;
  aiBudgetMinor: number | null;
  inUse: number;
  inUseInbound: number;
  inUseOutbound: number;
  aiInUse: number;
  translationInUse: number;
  version: number;
  updatedAt: string;
}

export interface BzChannelsUsage {
  applicationId: string;
  at: string;
  channelsTotal: number;
  channelsCommitted: number;
  inUse: number;
  workstations: ({
    workstationId: string | null;
    tenantId: string;
    mode: "dedicated" | "shared";
    channels: number;
    burst: number;
    inUse: number;
    inUseInbound: number;
    inUseOutbound: number;
  })[];
}

/** A DID with its three separate statuses (provider, allocation, operational) and health. */
export interface BzDid {
  /** Internal DID id (path parameter). */
  id: string;
  number: string;
  /** Operator name (jio, airtel, vi, bsnl, generic). Trunk identity is never exposed. */
  operator: string | null;
  /** Opaque reference that is equal for DIDs on the same trunk. */
  trunkRef: string | null;
  country: string | null;
  region: string | null;
  numberType: "geographic" | "mobile" | "toll_free" | "national" | "unknown";
  capabilities: {
    inbound: boolean;
    outbound: boolean;
    callerId: boolean;
  };
  providerStatus: "pending_activation" | "active" | "suspended" | "invalid" | "disconnected" | "unknown";
  allocationStatus: "available" | "reserved" | "assigned" | "release_pending" | "quarantined" | "released" | "retired";
  operationalStatus: "ready" | "busy" | "degraded" | "unreachable" | "maintenance" | "unknown";
  health: {
    state: "ok" | "degraded" | "invalid";
    failureClass: "operator_suspension" | "invalid_provider_assignment" | "trunk_failure" | "unauthorised_caller_id" | "repeated_routing_failures" | "provider_rejection" | "configuration_mismatch" | "expired_entitlement" | "workstation_mapping_mismatch" | null;
    failureReason: string | null;
    since: string | null;
  };
  sharing: "dedicated" | "shared";
  maxConcurrent: number | null;
  activeCalls: number;
  monthlyCost: {
    amountMinor: number;
    currency: string;
  } | null;
  /** Null unless the DID is assigned to this application. */
  assignment: {
    workstationId: string | null;
    agencyId: string | null;
    tenantId: string | null;
    inboundVoiceAccountId: string | null;
    assignedAt: string;
  } | null;
  reservation: {
    id: string;
    expiresAt: string;
  } | null;
  quarantineUntil: string | null;
  lastVerifiedAt: string | null;
  lastSuccessAt: string | null;
  channelPoolId: string | null;
  meta: Record<string, string>;
  version: number;
  updatedAt: string;
}

/** Result of a DID verification. It does not place a call. */
export interface BzDidHealthCheck {
  didId: string;
  number: string;
  at: string;
  result: {
    state: "ok" | "degraded" | "invalid";
    failureClass: "operator_suspension" | "invalid_provider_assignment" | "trunk_failure" | "unauthorised_caller_id" | "repeated_routing_failures" | "provider_rejection" | "configuration_mismatch" | "expired_entitlement" | "workstation_mapping_mismatch" | null;
    failureReason: string | null;
    since: string | null;
  };
  operationalStatus: "ready" | "busy" | "degraded" | "unreachable" | "maintenance" | "unknown";
  checks: {
    name: string;
    ok: boolean;
    detail: string;
  }[];
}

/** One assignment period of a DID within this application. Periods of other applications are never shown. */
export interface BzDidHistoryEntry {
  id: string;
  number: string;
  workstationId: string | null;
  agencyId: string | null;
  startedAt: string;
  endedAt: string | null;
  endReason: "released" | "transferred" | "replaced" | "decommissioned" | "owner_released" | "retired" | null;
  replaces: string | null;
  replacedBy: string | null;
}

export interface BzDidReservation {
  id: string;
  didId: string;
  number: string;
  workstationId: string | null;
  state: "active" | "consumed" | "expired" | "cancelled";
  expiresAt: string;
  createdAt: string;
}

export interface BzDidResult {
  did: BzDid;
}

/** Call counts, talk time and accrued rental of one DID in a day range (calls are limited to this application and, for a workstation-bound token, to its workstations). */
export interface BzDidUsage {
  didId: string;
  number: string;
  from: string;
  to: string;
  activeCalls: number;
  calls: {
    inbound: number;
    outbound: number;
    answered: number;
    talkSeconds: number;
  };
  rentalDays: number;
  monthlyCost: {
    amountMinor: number;
    currency: string;
  } | null;
  accruedRental: {
    amountMinor: number;
    currency: string;
  } | null;
}

/** What the owner allows this application to manage by itself (all limits are set by the owner). */
export interface BzEntitlements {
  applicationId: string;
  workstationManagement: "owner" | "application";
  maxWorkstations: number;
  maxAgencies: number;
  didSelfService: boolean;
  didPool: "offered_only" | "all_available";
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
  releaseActiveCalls: "wait" | "terminate";
  allowCrossWorkstationInternalCalls: boolean;
  webhookAllowedHosts: string[];
  webhookSelfService: boolean;
  docsAccess: "public" | "basic";
  version: number;
  updatedAt: string | null;
}

/** Integration health as this server sees it: webhook delivery, sync lag, runtime reachability, bootstrap evidence. */
export interface BzHealth {
  status: "healthy" | "degraded" | "down";
  checkedAt: string;
  application: {
    status: string;
    lastTokenAt: string | null;
  };
  webhooks: {
    endpoints: number;
    enabled: number;
    failing: number;
    lastDeliveryAt: string | null;
    deadLast24h: number;
  };
  sync: {
    latestSeq: number;
    lastCursor: number | null;
    lag: number | null;
    lastChangesAt: string | null;
    stale: boolean;
  };
  runtime: {
    reachable: boolean;
    mode: "controlled" | "direct";
  };
  bootstrap: {
    firstTokenAt: string | null;
    firstCapabilitiesAt: string | null;
    webhookVerifiedAt: string | null;
    firstSnapshotAt: string | null;
    activatedAt: string | null;
  };
  issues: {
    code: string;
    message: string;
  }[];
}

/** An asynchronous operation. `succeeded` only when the work is really done. */
export interface BzOperation {
  id: string;
  kind: "did_release" | "did_replace" | "did_bulk_assign" | "workstation_decommission" | "resync";
  state: "pending" | "running" | "waiting" | "succeeded" | "failed" | "cancelled";
  resource: {
    type: "workstation" | "agency" | "did" | "channel_allocation" | "sip_endpoint" | "whatsapp_account" | "entitlements";
    id: string;
  };
  workstationId: string | null;
  steps: ({
    name: string;
    state: "pending" | "running" | "done" | "failed" | "skipped";
    at: string;
    detail: string | null;
  })[];
  result: Record<string, unknown> | null;
  error: {
    code: string;
    message: string;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface BzOperationAccepted {
  operation: BzOperation;
}

/** Resource counts of one workstation, one agency or the application (spec §14). */
export interface BzResourceCounts {
  did: {
    assigned: number;
    active: number;
    invalid: number;
    degraded: number;
    releasePending: number;
  };
  channels: {
    allocated: number;
    inUse: number;
    available: number;
  };
  sipEndpoints: {
    allocated: number;
    /** Null when registration state is not available (runtime unreachable). */
    online: number | null;
  };
  whatsappCalling: {
    accounts: number;
    active: number;
  };
  ai: {
    sessionLimit: number;
    activeSessions: number;
  };
  translation: {
    sessionLimit: number;
    activeSessions: number;
  };
}

/** Application-level (or agency-level) resource dashboard. */
export interface BzResources {
  applicationId: string;
  agencyId: string | null;
  at: string;
  workstations: {
    total: number;
    active: number;
    suspended: number;
    archived: number;
    decommissioned: number;
  };
  capacity: {
    channelsTotal: number;
    channelsCommitted: number;
    maxDids: number;
    didsAssigned: number;
  };
  resources: BzResourceCounts;
}

/** A SIP/WebRTC endpoint of a workstation (a voice account). */
export interface BzSipEndpoint {
  /** The voice account id. */
  id: string;
  workstationId: string | null;
  tenantId: string;
  displayName: string;
  externalRef: string | null;
  state: "pending_apply" | "active" | "disabled";
  enabled: boolean;
  credentialsPending: boolean;
  /** Null when the registration state cannot be read right now. */
  registered: boolean | null;
  sip: {
    username: string;
    extension: string;
  };
  webrtc: boolean;
  /** DTMF transport of the endpoint. WebRTC endpoints are always rfc4733. */
  dtmfMode: "rfc4733" | "inband" | "info" | "auto";
  incomingMode: "sip" | "claim";
  outbound: {
    callerIdDidId: string | null;
    callerId: string | null;
    allowedPrefixes: string[];
  } | null;
  createdAt: string;
  updatedAt: string;
}

/** The password is shown once. A replayed idempotent response shows it as null. */
export interface BzSipEndpointCredentials {
  endpoint: BzSipEndpoint;
  sip: {
    username: string;
    password: string | null;
    domain: string | null;
    port: number;
    transports: string[];
    wssUrl: string | null;
  };
  notice: string;
}

export interface BzSnapshot {
  resource: "workstations" | "agencies" | "dids" | "channel_allocations" | "sip_endpoints" | "whatsapp_accounts" | "entitlements";
  /** Current views of the resource (same shapes as the resource routes). */
  items: Record<string, unknown>[];
  nextCursor: string | null;
  /** Change-feed seq read before paging; continue with sync/changes from it. */
  snapshotCursor: string;
}

export interface BzSyncStatus {
  applicationId: string;
  latestSeq: number;
  lastCursor: number | null;
  lag: number | null;
  lastChangesAt: string | null;
  lastSnapshotAt: string | null;
  stale: boolean;
  retentionDays: number;
  lastReconcile: {
    at: string;
    result: "ok" | "drift" | "failed";
    detail: string | null;
  } | null;
}

/** Infrastructure usage of a period per application, agency or workstation (spec §32). Quantities only, no prices: Bizenly applies its own pricing. */
export interface BzUsageReport {
  applicationId: string;
  from: string;
  to: string;
  period: string | null;
  groupBy: "application" | "agency" | "workstation";
  bucket: "none" | "day" | "month";
  generatedAt: string;
  /** true when a source hit its row cap: the totals are a lower bound */
  truncated: boolean;
  rows: ({
    workstationId: string | null;
    agencyId: string | null;
    bucket: string | null;
    usage: {
      did: {
        rentalDays: number;
        distinctDids: number;
      };
      channels: {
        allocated: number;
        channelDays: number;
        basis: "allocation_history";
      };
      calls: {
        inbound: {
          calls: number;
          answered: number;
          talkSeconds: number;
          billableSeconds: number;
          billableMinutes: number;
        };
        outbound: {
          calls: number;
          answered: number;
          talkSeconds: number;
          billableSeconds: number;
          billableMinutes: number;
        };
        internal: {
          calls: number;
          answered: number;
          talkSeconds: number;
          billableSeconds: number;
          billableMinutes: number;
        };
      };
      operators: {
        operator: string;
        inboundBillableSeconds: number;
        outboundBillableSeconds: number;
        legs: number;
      }[];
      whatsappCalling: {
        calls: number;
        talkSeconds: number;
      };
      ai: {
        sessions: number;
        audioInMs: number;
        audioOutMs: number;
        inputTokens: number;
        outputTokens: number;
        ttsChars: number;
        sttMs: number;
      };
      translation: {
        sessions: number;
        audioInMs: number;
        audioOutMs: number;
        translateChars: number;
      };
      recording: {
        recordings: number;
        newBytes: number;
        storedBytes: number;
      };
      conference: {
        calls: number;
        talkSeconds: number;
      };
    };
  })[];
  totals: {
    did: {
      rentalDays: number;
      distinctDids: number;
    };
    channels: {
      allocated: number;
      channelDays: number;
      basis: "allocation_history";
    };
    calls: {
      inbound: {
        calls: number;
        answered: number;
        talkSeconds: number;
        billableSeconds: number;
        billableMinutes: number;
      };
      outbound: {
        calls: number;
        answered: number;
        talkSeconds: number;
        billableSeconds: number;
        billableMinutes: number;
      };
      internal: {
        calls: number;
        answered: number;
        talkSeconds: number;
        billableSeconds: number;
        billableMinutes: number;
      };
    };
    operators: {
      operator: string;
      inboundBillableSeconds: number;
      outboundBillableSeconds: number;
      legs: number;
    }[];
    whatsappCalling: {
      calls: number;
      talkSeconds: number;
    };
    ai: {
      sessions: number;
      audioInMs: number;
      audioOutMs: number;
      inputTokens: number;
      outputTokens: number;
      ttsChars: number;
      sttMs: number;
    };
    translation: {
      sessions: number;
      audioInMs: number;
      audioOutMs: number;
      translateChars: number;
    };
    recording: {
      recordings: number;
      newBytes: number;
      storedBytes: number;
    };
    conference: {
      calls: number;
      talkSeconds: number;
    };
  };
}

export interface BzWebhook {
  id: string;
  url: string;
  events: string[];
  enabled: boolean;
  description: string | null;
  createdAt: string;
  lastDeliveryAt: string | null;
  lastStatus: "delivered" | "failed" | "blocked" | null;
  consecutiveFailures: number;
}

export interface BzWebhookAction {
  ok: true;
  queued: number;
  eventId: string | null;
  /** webhooks/:id/test only: true when the synchronous test delivery got a 2xx answer. ok:true only means the test was attempted. */
  delivered?: boolean;
  /** webhooks/:id/test only: HTTP status of the test delivery, null when none was received. */
  httpStatus?: number | null;
}

/** The signing secret is returned once and is never stored in the idempotency cache. */
export interface BzWebhookCreated {
  webhook: BzWebhook;
  signingSecret: string;
  notice: string;
}

export interface BzWebhookDelivery {
  id: string;
  eventId: string;
  event: string;
  status: "delivered" | "failed" | "blocked";
  httpStatus: number | null;
  attempt: number | null;
  durationMs: number | null;
  error: string | null;
  createdAt: string;
}

/** Official WhatsApp Business Calling (Meta Cloud API) connection of a workstation. QR-linked sessions cannot call. */
export interface BzWhatsappSipAccount {
  /** The Meta connection id. */
  id: string;
  workstationId: string | null;
  tenantId: string | null;
  phoneNumberId: string;
  wabaId: string;
  businessNumber: string;
  state: string;
  blockers: string[];
  callingDirection: "inbound" | "outbound" | "both";
  /** False while the workstation is suspended or the connection is disconnected from routing. */
  routingActive: boolean;
  version: number;
  /** SIP hostname Meta sends calls to (the controller sip-meta host), null until configured. */
  sipHost: string | null;
  transport: "tls";
  mediaEncryption: {
    protocol: "srtp";
    keyExchange: "SDES" | "DTLS";
  };
  /** Calling status at Meta as of the last check; null = not checked yet. */
  callingStatus: "ENABLED" | "DISABLED" | null;
  /** Meta can_receive_call_sip as of the last check. */
  callingEligibility: "AVAILABLE" | "LIMITED" | "BLOCKED" | null;
  /** Outgoing WhatsApp calling is enabled for this connection. */
  outboundEnabled: boolean;
  /** Where incoming WhatsApp calls are routed. */
  route: {
    kind: "none" | "voice_account" | "ivr" | "ai_agent";
    voiceAccountId: string | null;
    flowId: string | null;
    agentId: string | null;
  };
  /** When a signed Meta webhook was last verified for this connection. */
  webhookVerifiedAt: string | null;
  /** When the connection was last checked against Meta. */
  lastCheckedAt: string | null;
  lastError: {
    code: string;
    message: string;
    at: string;
  } | null;
}

/** A Bizenly workstation and its lifecycle. Fields Bizenly owns change only by PATCH with expectedVersion. */
export interface BzWorkstation {
  id: string;
  workstationId: string;
  agencyId: string | null;
  agencyName: string | null;
  /** The isolation container of the workstation. */
  tenantId: string | null;
  /** The primary voice account of the workstation. */
  voiceAccountId: string | null;
  status: "active" | "suspended" | "archived" | "decommissioning" | "decommissioned";
  source: "owner_mapping" | "application";
  displayName: string | null;
  externalTenantId: string | null;
  subscriptionId: string | null;
  services: string[];
  metadata: Record<string, string>;
  defaultIncomingDidId: string | null;
  defaultOutgoingDidId: string | null;
  statusReason: string | null;
  suspendedAt: string | null;
  archivedAt: string | null;
  decommissionedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface BzWorkstationChannels {
  workstationId: string;
  /** Null = no workstation limit (application, trunk and global limits still apply). */
  allocation: BzChannelAllocation | null;
  enforcement: "enforced" | "controlled_mode_only";
}

export interface BzWorkstationCreated {
  workstation: BzWorkstation;
  created: boolean;
}

/** Consolidated resources of one workstation (spec §14). */
export interface BzWorkstationResources {
  workstationId: string;
  voiceAccountId: string | null;
  tenantId: string | null;
  status: "active" | "suspended" | "archived" | "decommissioning" | "decommissioned";
  at: string;
  resources: BzResourceCounts;
}

/** Metered call quantities of one workstation per day (no prices; Bizenly applies its own pricing). */
export interface BzWorkstationUsage {
  workstationId: string;
  tenantId: string | null;
  from: string;
  to: string;
  days: {
    callsInbound: number;
    callsOutbound: number;
    callsInternal: number;
    callsAnswered: number;
    callsMissed: number;
    callsFailed: number;
    talkSeconds: number;
    day: string;
  }[];
  totals: {
    callsInbound: number;
    callsOutbound: number;
    callsInternal: number;
    callsAnswered: number;
    callsMissed: number;
    callsFailed: number;
    talkSeconds: number;
  };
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

/** The call detail record of a call: the session figures and the telephony records ingested for it (empty until the call is over and the records arrived). */
export interface CallCdr {
  callId: string;
  state: string;
  direction: "inbound" | "outbound" | "internal";
  from: string;
  to: string;
  did: string | null;
  startedAt: string;
  answeredAt: string | null;
  endedAt: string | null;
  talkSeconds: number | null;
  endReason: string | null;
  hangupCause: number | null;
  records: ({
    start: string;
    answer: string | null;
    end: string;
    durationSeconds: number;
    billSeconds: number;
    disposition: string;
    source: string;
    destination: string;
    callerId: string;
  })[];
}

/** Participants are added one after the other; the first one that fails stops the rest. A participant that was added is ringing, not yet connected. */
export interface CallConference {
  ok: true;
  callId: string;
  added: ({
    voiceAccountId: string;
    legId: string | null;
  })[];
  failed: {
    voiceAccountId: string;
    code: string;
    message: string;
  }[];
}

export interface CallControlOk {
  ok: true;
}

/** One entry of the call timeline. Only fields that are safe for applications are shown. */
export interface CallEvent {
  seq: number;
  at: string;
  type: string;
  legId: string | null;
  data: Record<string, string | number | boolean | null>;
}

export interface CallEvents {
  callId: string;
  items: CallEvent[];
  nextCursor: string | null;
}

/** One party (leg) of a call. Conference calls have more than two. */
export interface CallParticipant {
  legId: string;
  role: "caller" | "callee" | "participant" | "transfer_target";
  /** `voice_account`: an internal phone of the application. `external`: a party reached through the operator (or WhatsApp). */
  kind: "voice_account" | "external";
  state: "dialing" | "ringing" | "up" | "held" | "gone";
  held: boolean;
  muted: boolean;
  voiceAccountId: string | null;
  number: string | null;
  joinedAt: string | null;
  leftAt: string | null;
}

export interface CallParticipants {
  callId: string;
  state: string;
  conference: boolean;
  items: CallParticipant[];
}

/** Timings of the call and the RTCP media quality samples the runtime collected per leg. `not_measured` when no samples exist (for example a call that never carried media). */
export interface CallQuality {
  callId: string;
  timings: {
    setupSeconds: number | null;
    ringSeconds: number | null;
    talkSeconds: number | null;
  };
  mediaQuality: "measured" | "not_measured";
  legs: ({
    legId: string;
    samples: number;
    poor: boolean;
    last: {
      at: string;
      jitterMs: number | null;
      lossPercent: number | null;
      rttMs: number | null;
    } | null;
    worst: {
      jitterMs: number | null;
      lossPercent: number | null;
      rttMs: number | null;
    } | null;
  })[];
}

/** The AI summary of a call. It is machine generated and may contain errors. */
export interface CallSummary {
  callId: string;
  transcriptId: string;
  aiGenerated: true;
  label: string;
  language: string;
  text: string;
  createdAt: string;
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

export type ErrorCode = "invalid_json" | "unauthenticated" | "invalid_token" | "insufficient_scope" | "tenant_disabled" | "tenant_not_mapped" | "outbound_not_allowed" | "destination_not_allowed" | "not_found" | "voice_account_not_ready" | "voice_account_disabled" | "call_state_changed" | "endpoint_offline" | "outbound_blocked" | "extension_range_missing" | "extension_range_exhausted" | "idempotency_in_progress" | "in_use" | "conflict" | "payload_too_large" | "validation_failed" | "idempotency_key_reused" | "mode_not_supported" | "rate_limited" | "call_rate_limited" | "concurrency_limit" | "quota_exceeded" | "runtime_unavailable" | "already_answered" | "ring_not_active" | "device_revoked" | "not_eligible" | "webrtc_unavailable" | "graph_invalid" | "draft_conflict" | "flow_not_published" | "prompt_missing" | "target_not_allowed" | "ai_disabled" | "ai_budget_exceeded" | "ai_capacity" | "mode_conflict" | "capability_not_supported" | "provider_key_missing" | "provider_not_allowed" | "compliance_ack_required" | "transcript_not_available" | "media_unavailable" | "destination_opted_out" | "disclosure_not_approved" | "fraud_blocked" | "spend_cap_reached" | "binding_required" | "binding_mismatch" | "binding_not_allowed" | "workstation_not_mapped" | "agency_not_mapped" | "storefront_not_mapped" | "provisioning_not_allowed" | "qr_session_not_supported" | "app_not_eligible" | "meta_not_ready" | "meta_api_error" | "whatsapp_permission_required" | "permission_request_limited" | "business_initiated_unavailable" | "opted_out" | "version_conflict" | "field_not_writable" | "workstation_decommissioned" | "workstation_not_active" | "did_not_available" | "did_not_eligible" | "did_busy" | "did_not_assigned" | "reservation_expired" | "entitlement_exceeded" | "self_service_disabled" | "capacity_exceeded" | "cursor_expired" | "ip_not_allowed" | "webhook_host_not_allowed" | "operation_not_found" | "integration_version_unsupported" | "recording_disabled" | "recording_unreadable" | "consent_prompt_missing" | "insufficient_storage";

/** Every failure uses this envelope. */
export interface ErrorEnvelope {
  error: {
    code: "invalid_json" | "unauthenticated" | "invalid_token" | "insufficient_scope" | "tenant_disabled" | "tenant_not_mapped" | "outbound_not_allowed" | "destination_not_allowed" | "not_found" | "voice_account_not_ready" | "voice_account_disabled" | "call_state_changed" | "endpoint_offline" | "outbound_blocked" | "extension_range_missing" | "extension_range_exhausted" | "idempotency_in_progress" | "in_use" | "conflict" | "payload_too_large" | "validation_failed" | "idempotency_key_reused" | "mode_not_supported" | "rate_limited" | "call_rate_limited" | "concurrency_limit" | "quota_exceeded" | "runtime_unavailable" | "already_answered" | "ring_not_active" | "device_revoked" | "not_eligible" | "webrtc_unavailable" | "graph_invalid" | "draft_conflict" | "flow_not_published" | "prompt_missing" | "target_not_allowed" | "ai_disabled" | "ai_budget_exceeded" | "ai_capacity" | "mode_conflict" | "capability_not_supported" | "provider_key_missing" | "provider_not_allowed" | "compliance_ack_required" | "transcript_not_available" | "media_unavailable" | "destination_opted_out" | "disclosure_not_approved" | "fraud_blocked" | "spend_cap_reached" | "binding_required" | "binding_mismatch" | "binding_not_allowed" | "workstation_not_mapped" | "agency_not_mapped" | "storefront_not_mapped" | "provisioning_not_allowed" | "qr_session_not_supported" | "app_not_eligible" | "meta_not_ready" | "meta_api_error" | "whatsapp_permission_required" | "permission_request_limited" | "business_initiated_unavailable" | "opted_out" | "version_conflict" | "field_not_writable" | "workstation_decommissioned" | "workstation_not_active" | "did_not_available" | "did_not_eligible" | "did_busy" | "did_not_assigned" | "reservation_expired" | "entitlement_exceeded" | "self_service_disabled" | "capacity_exceeded" | "cursor_expired" | "ip_not_allowed" | "webhook_host_not_allowed" | "operation_not_found" | "integration_version_unsupported" | "recording_disabled" | "recording_unreadable" | "consent_prompt_missing" | "insufficient_storage";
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

/** A call-back request stored by a callback node of the application's flow. */
export interface IvrCallback {
  id: string;
  sessionId: string;
  flowId: string;
  node: string;
  number: string;
  did: string | null;
  state: "pending" | "done" | "cancelled";
  dueAt: string;
  createdAt: string;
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

/** A spoken prompt of one of the application's IVR flows (text and/or audio). The audio hash and provider settings are not exposed. */
export interface IvrPrompt {
  id: string;
  ownerKind: "ivr_flow" | "ai_agent";
  ownerId: string;
  key: string;
  lang: string;
  text: string | null;
  source: "upload" | "tts" | null;
  hasAudio: boolean;
  durationMs: number | null;
  updatedAt: string;
}

/** One execution of a flow (the call's session id). */
export interface IvrRun {
  sessionId: string;
  flowId: string;
  flowName: string;
  version: number;
  startedAt: string;
  endedAt: string | null;
  outcome: string | null;
  lang: string;
  steps: number;
  path: {
    node: string;
    type: string;
    at: string;
  }[];
  error: string | null;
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

/** A recording of one of the application's calls. */
export interface Recording {
  id: string;
  callId: string;
  state: "recording" | "paused" | "completed" | "failed" | "deleted";
  format: "wav";
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number | null;
  sizeBytes: number | null;
  sha256: string | null;
  consent: {
    required: boolean;
    announced: boolean;
  };
  retentionUntil: string | null;
  startedBy: "policy" | "api";
  track: {
    role: "original" | "translated";
    party: "party" | "agent";
    lang: string | null;
  } | null;
}

/** A short-lived URL for one recording of one call. Open it with a plain GET (no Authorization header); it stops working at `expiresAt`. Never store or log it. */
export interface RecordingAccess {
  url: string;
  expiresAt: string;
  expiresInSeconds: number;
  method: "GET";
}

export interface RecordingControl {
  ok: true;
  recording: {
    id: string;
    state: "recording" | "paused" | "completed" | "failed" | "deleted";
  } | null;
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
  /** DTMF transport of the SIP endpoint. WebRTC accounts are always rfc4733. */
  dtmfMode: "rfc4733" | "inband" | "info" | "auto";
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

export type AddCallParticipantRequest = {
  targetVoiceAccountId: string;
};

export type AddCallParticipantResponse = AddedParticipant;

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

export type ArchiveIvrFlowResponse = IvrFlow;

export type BillingSummaryQuery = {
  period?: string;
  currency?: "INR" | "USD" | "EUR" | "GBP" | "AED" | "SGD";
};

export type BillingSummaryResponse = BillingSummary;

export type BzAllocateChannelsRequest = {
  mode?: "dedicated" | "shared";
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
  workstationId: string;
};

export type BzAllocateChannelsResponse = BzWorkstationChannels;

export type BzArchiveWorkstationRequest = {
  endActiveCalls?: boolean;
  reason?: string;
};

export type BzArchiveWorkstationResponse = BzWorkstation;

export type BzAssignDidRequest = {
  didId?: string;
  number?: string;
  reservationId?: string;
  workstationId: string;
  setDefaultIncoming?: boolean;
  setDefaultOutgoing?: boolean;
  note?: string;
};

export type BzAssignDidResponse = BzDidResult;

export type BzBulkAssignDidsRequest = {
  workstationId: string;
  items: {
    didId?: string;
    number?: string;
    reservationId?: string;
  }[];
  note?: string;
};

export type BzBulkAssignDidsResponse = BzBulkAssignResult;

export type BzCancelDidReservationRequest = Record<string, unknown>;

export type BzCancelDidReservationResponse = BzDidReservation;

export type BzChannelsUsageResponse = BzChannelsUsage;

export type BzCreateSipEndpointRequest = {
  workstationId: string;
  displayName: string;
  externalRef?: string;
  outboundDidId?: string;
  allowedPrefixes?: string[];
  codecs?: ("alaw" | "ulaw" | "g722" | "opus")[];
  maxContacts?: number;
  webrtc?: boolean;
  dtmfMode?: "rfc4733" | "inband" | "info" | "auto";
  incomingMode?: "sip" | "claim";
};

export type BzCreateSipEndpointResponse = BzSipEndpointCredentials;

export type BzCreateWebhookRequest = {
  url: string;
  events: string[];
  description?: string;
};

export type BzCreateWebhookResponse = BzWebhookCreated;

export type BzCreateWorkstationRequest = {
  workstationId: string;
  agencyId?: string;
  displayName?: string;
  agencyName?: string;
  externalTenantId?: string;
  subscriptionId?: string;
  services?: string[];
  metadata?: Record<string, string>;
};

export type BzCreateWorkstationResponse = BzWorkstationCreated;

export type BzDecommissionWorkstationRequest = {
  activeCalls?: "wait" | "terminate";
  reason?: string;
};

export type BzDecommissionWorkstationResponse = BzOperationAccepted;

export type BzDisableWebhookRequest = Record<string, unknown>;

export type BzDisableWebhookResponse = BzWebhook;

export type BzDisconnectWhatsappSipRequest = Record<string, unknown>;

export type BzDisconnectWhatsappSipResponse = BzWhatsappSipAccount;

export type BzGetCapabilitiesResponse = BzCapabilities;

export type BzGetDidResponse = BzDid;

export type BzGetDidHistoryQuery = {
  cursor?: string;
  limit?: number;
};

export type BzGetDidHistoryResponse = {
  items: BzDidHistoryEntry[];
  nextCursor: string | null;
};

export type BzGetDidReplacementCandidatesResponse = {
  items: BzDid[];
};

export type BzGetDidUsageQuery = {
  from?: string;
  to?: string;
};

export type BzGetDidUsageResponse = BzDidUsage;

export type BzGetEntitlementsResponse = BzEntitlements;

export type BzGetHealthResponse = BzHealth;

export type BzGetOperationResponse = BzOperation;

export type BzGetResourcesQuery = {
  agencyId?: string;
};

export type BzGetResourcesResponse = BzResources;

export type BzGetUsageReportQuery = {
  /** YYYY-MM; default the current month. Ignored when from/to are given. */
  period?: string;
  from?: string;
  to?: string;
  groupBy?: "application" | "agency" | "workstation";
  bucket?: "none" | "day" | "month";
  agencyId?: string;
  workstationId?: string;
};

export type BzGetUsageReportResponse = BzUsageReport;

export type BzGetWorkstationResponse = BzWorkstation;

export type BzGetWorkstationChannelsResponse = BzWorkstationChannels;

export type BzGetWorkstationResourcesResponse = BzWorkstationResources;

export type BzGetWorkstationUsageQuery = {
  from?: string;
  to?: string;
};

export type BzGetWorkstationUsageResponse = BzWorkstationUsage;

export type BzListAgenciesQuery = {
  cursor?: string;
  limit?: number;
};

export type BzListAgenciesResponse = {
  items: BzAgency[];
  nextCursor: string | null;
};

export type BzListAvailableDidsQuery = {
  cursor?: string;
  limit?: number;
  operator?: string;
  region?: string;
  country?: string;
  numberType?: "geographic" | "mobile" | "toll_free" | "national" | "unknown";
  allocationStatus?: "available" | "reserved" | "assigned" | "release_pending" | "quarantined" | "released" | "retired";
  providerStatus?: "pending_activation" | "active" | "suspended" | "invalid" | "disconnected" | "unknown";
  operationalStatus?: "ready" | "busy" | "degraded" | "unreachable" | "maintenance" | "unknown";
  health?: "ok" | "degraded" | "invalid";
  workstationId?: string;
  search?: string;
  sort?: "number" | "-number" | "updated" | "-updated";
};

export type BzListAvailableDidsResponse = {
  items: BzDid[];
  nextCursor: string | null;
};

export type BzListDidsQuery = {
  cursor?: string;
  limit?: number;
  operator?: string;
  region?: string;
  country?: string;
  numberType?: "geographic" | "mobile" | "toll_free" | "national" | "unknown";
  allocationStatus?: "available" | "reserved" | "assigned" | "release_pending" | "quarantined" | "released" | "retired";
  providerStatus?: "pending_activation" | "active" | "suspended" | "invalid" | "disconnected" | "unknown";
  operationalStatus?: "ready" | "busy" | "degraded" | "unreachable" | "maintenance" | "unknown";
  health?: "ok" | "degraded" | "invalid";
  workstationId?: string;
  search?: string;
  sort?: "number" | "-number" | "updated" | "-updated";
};

export type BzListDidsResponse = {
  items: BzDid[];
  nextCursor: string | null;
};

export type BzListInvalidDidsQuery = {
  cursor?: string;
  limit?: number;
  operator?: string;
  region?: string;
  country?: string;
  numberType?: "geographic" | "mobile" | "toll_free" | "national" | "unknown";
  allocationStatus?: "available" | "reserved" | "assigned" | "release_pending" | "quarantined" | "released" | "retired";
  providerStatus?: "pending_activation" | "active" | "suspended" | "invalid" | "disconnected" | "unknown";
  operationalStatus?: "ready" | "busy" | "degraded" | "unreachable" | "maintenance" | "unknown";
  health?: "ok" | "degraded" | "invalid";
  workstationId?: string;
  search?: string;
  sort?: "number" | "-number" | "updated" | "-updated";
};

export type BzListInvalidDidsResponse = {
  items: BzDid[];
  nextCursor: string | null;
};

export type BzListOperationsQuery = {
  cursor?: string;
  limit?: number;
  kind?: "did_release" | "did_replace" | "did_bulk_assign" | "workstation_decommission" | "resync";
  state?: "pending" | "running" | "waiting" | "succeeded" | "failed" | "cancelled";
  workstationId?: string;
};

export type BzListOperationsResponse = {
  items: BzOperation[];
  nextCursor: string | null;
};

export type BzListSipEndpointsQuery = {
  cursor?: string;
  limit?: number;
  workstationId?: string;
  state?: "pending_apply" | "active" | "disabled";
};

export type BzListSipEndpointsResponse = {
  items: BzSipEndpoint[];
  nextCursor: string | null;
};

export type BzListWebhookDeliveriesQuery = {
  limit?: number;
};

export type BzListWebhookDeliveriesResponse = {
  items: BzWebhookDelivery[];
};

export type BzListWebhooksResponse = {
  items: BzWebhook[];
};

export type BzListWhatsappSipAccountsQuery = {
  cursor?: string;
  limit?: number;
  workstationId?: string;
};

export type BzListWhatsappSipAccountsResponse = {
  items: BzWhatsappSipAccount[];
  nextCursor: string | null;
};

export type BzListWorkstationDidsQuery = {
  cursor?: string;
  limit?: number;
  operator?: string;
  region?: string;
  country?: string;
  numberType?: "geographic" | "mobile" | "toll_free" | "national" | "unknown";
  allocationStatus?: "available" | "reserved" | "assigned" | "release_pending" | "quarantined" | "released" | "retired";
  providerStatus?: "pending_activation" | "active" | "suspended" | "invalid" | "disconnected" | "unknown";
  operationalStatus?: "ready" | "busy" | "degraded" | "unreachable" | "maintenance" | "unknown";
  health?: "ok" | "degraded" | "invalid";
  workstationId?: string;
  search?: string;
  sort?: "number" | "-number" | "updated" | "-updated";
};

export type BzListWorkstationDidsResponse = {
  items: BzDid[];
  nextCursor: string | null;
};

export type BzListWorkstationsQuery = {
  cursor?: string;
  limit?: number;
  status?: "active" | "suspended" | "archived" | "decommissioning" | "decommissioned";
  agencyId?: string;
  search?: string;
};

export type BzListWorkstationsResponse = {
  items: BzWorkstation[];
  nextCursor: string | null;
};

export type BzProvisionWhatsappSipRequest = {
  workstationId: string;
  phoneNumberId: string;
  wabaId: string;
  businessNumber: string;
};

export type BzProvisionWhatsappSipResponse = BzWhatsappSipAccount;

export type BzReactivateWorkstationRequest = {
  reason?: string;
};

export type BzReactivateWorkstationResponse = BzWorkstation;

export type BzRedeliverWebhookRequest = {
  eventId?: string;
  deadSince?: string;
};

export type BzRedeliverWebhookResponse = BzWebhookAction;

export type BzReleaseChannelsRequest = {
  workstationId: string;
  expectedVersion?: number;
};

export type BzReleaseChannelsResponse = BzWorkstationChannels;

export type BzReleaseDidRequest = {
  activeCalls?: "wait" | "terminate";
  reason?: string;
  expectedVersion?: number;
};

export type BzReleaseDidResponse = BzOperationAccepted;

export type BzReplaceDidRequest = {
  replacementDidId?: string;
  activeCalls?: "wait" | "terminate";
  reason?: string;
};

export type BzReplaceDidResponse = BzOperationAccepted;

export type BzReserveDidRequest = {
  didId?: string;
  number?: string;
  workstationId?: string;
  ttlSeconds?: number;
};

export type BzReserveDidResponse = BzDidReservation;

export type BzRevokeSipEndpointRequest = {
  reason?: string;
};

export type BzRevokeSipEndpointResponse = BzSipEndpoint;

export type BzRotateSipEndpointRequest = Record<string, unknown>;

export type BzRotateSipEndpointResponse = BzSipEndpointCredentials;

export type BzSetWorkstationChannelsRequest = {
  mode?: "dedicated" | "shared";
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
};

export type BzSetWorkstationChannelsResponse = BzWorkstationChannels;

export type BzSuspendWorkstationRequest = {
  endActiveCalls?: boolean;
  reason?: string;
};

export type BzSuspendWorkstationResponse = BzWorkstation;

export type BzSyncChangesQuery = {
  cursor?: string;
  limit?: number;
};

export type BzSyncChangesResponse = BzChanges;

export type BzSyncResyncRequest = {
  resources?: ("workstations" | "agencies" | "dids" | "channel_allocations" | "sip_endpoints" | "whatsapp_accounts" | "entitlements")[];
  reason?: string;
};

export type BzSyncResyncResponse = BzOperationAccepted;

export type BzSyncSnapshotQuery = {
  resource: "workstations" | "agencies" | "dids" | "channel_allocations" | "sip_endpoints" | "whatsapp_accounts" | "entitlements";
  cursor?: string;
  limit?: number;
};

export type BzSyncSnapshotResponse = BzSnapshot;

export type BzSyncStatusResponse = BzSyncStatus;

export type BzTestWebhookRequest = Record<string, unknown>;

export type BzTestWebhookResponse = BzWebhookAction;

export type BzTransferDidRequest = {
  toWorkstationId: string;
  activeCalls?: "refuse" | "terminate";
  expectedVersion?: number;
};

export type BzTransferDidResponse = BzDidResult;

export type BzUpdateWorkstationRequest = {
  expectedVersion?: number;
  displayName?: string | null;
  agencyName?: string | null;
  externalTenantId?: string | null;
  subscriptionId?: string | null;
  services?: string[];
  metadata?: Record<string, string>;
  defaultIncomingDidId?: string | null;
  defaultOutgoingDidId?: string | null;
  voiceAccountId?: string | null;
};

export type BzUpdateWorkstationResponse = BzWorkstation;

export type BzVerifyDidRequest = Record<string, unknown>;

export type BzVerifyDidResponse = BzDidHealthCheck;

export type BzVerifyWhatsappSipRequest = Record<string, unknown>;

export type BzVerifyWhatsappSipResponse = BzWhatsappSipAccount;

export type CancelAttendedTransferRequest = Record<string, unknown>;

export type CancelAttendedTransferResponse = CallControlOk;

export type ChannelsUsageResponse = ChannelsUsage;

export type CompleteAttendedTransferRequest = Record<string, unknown>;

export type CompleteAttendedTransferResponse = CallControlOk;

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

export type CreateCallConferenceRequest = {
  targetVoiceAccountIds: string[];
};

export type CreateCallConferenceResponse = CallConference;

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

export type CreateRecordingAccessRequest = Record<string, unknown>;

export type CreateRecordingAccessResponse = RecordingAccess;

export type CreateVoiceAccountRequest = {
  tenantId: string;
  displayName: string;
  externalRef?: string;
  outboundDid?: string;
  allowedPrefixes?: string[];
  codecs?: ("alaw" | "ulaw" | "g722" | "opus")[];
  maxContacts?: number;
  webrtc?: boolean;
  dtmfMode?: "rfc4733" | "inband" | "info" | "auto";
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

export type ForwardCallRequest = {
  targetVoiceAccountId: string;
};

export type ForwardCallResponse = CallControlOk;

export type GetAiAgentResponse = AiAgentDetail;

export type GetCallResponse = Call;

export type GetCallCdrResponse = CallCdr;

export type GetCallEventsQuery = {
  cursor?: string;
  limit?: number;
};

export type GetCallEventsResponse = CallEvents;

export type GetCallPermissionResponse = WhatsAppCallPermission;

export type GetCallQualityResponse = CallQuality;

export type GetCallRingResponse = RingSession;

export type GetCallSummaryResponse = CallSummary;

export type GetCallTranscriptResponse = AiTranscript;

export type GetDeviceResponse = Device;

export type GetIvrFlowResponse = IvrFlowDetail;

export type GetIvrPromptAudioResponse = string;

export type GetIvrRunResponse = IvrRun;

export type GetMetaConnectionResponse = MetaConnection;

export type GetOptOutResponse = OptOutLookup;

export type GetRecordingResponse = Recording;

export type GetRecordingAudioQuery = {
  t: string;
  download?: "0" | "1";
};

export type GetRecordingAudioResponse = string;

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

export type HoldCallRequest = {
  /** Leg id as returned by `listCallParticipants`. */
  legId?: string;
  /** The voice account whose leg is meant (a leg of another application, workstation or voice account is refused). */
  voiceAccountId?: string;
};

export type HoldCallResponse = CallControlOk;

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

export type ListCallParticipantsResponse = CallParticipants;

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

export type ListIvrCallbacksQuery = {
  flowId?: string;
  state?: "pending" | "done" | "cancelled";
  limit?: number;
};

export type ListIvrCallbacksResponse = {
  items: IvrCallback[];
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

export type ListIvrFlowVersionsResponse = {
  items: IvrVersion[];
};

export type ListIvrPromptsResponse = {
  items: IvrPrompt[];
};

export type ListIvrRunsQuery = {
  flowId?: string;
  outcome?: string;
  cursor?: string;
  limit?: number;
};

export type ListIvrRunsResponse = {
  items: IvrRun[];
  nextCursor: string | null;
};

export type ListMetaConnectionsResponse = {
  items: MetaConnection[];
};

export type ListRecordingsQuery = {
  cursor?: string;
  limit?: number;
  callId?: string;
  tenantId?: string;
  voiceAccountId?: string;
  from?: string;
  to?: string;
  state?: "recording" | "paused" | "completed" | "failed" | "deleted";
};

export type ListRecordingsResponse = {
  items: Recording[];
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

export type MergeCallsRequest = {
  /** A second established call of the same application and workstation; its parties join this call and it ends. */
  otherCallId: string;
};

export type MergeCallsResponse = CallControlOk;

export type MuteCallRequest = {
  /** Leg id as returned by `listCallParticipants`. */
  legId?: string;
  /** The voice account whose leg is meant (a leg of another application, workstation or voice account is refused). */
  voiceAccountId?: string;
};

export type MuteCallResponse = CallControlOk;

export type OpenapiResponse = Record<string, unknown>;

export type ParkCallRequest = {
  /** Leg id as returned by `listCallParticipants`. */
  legId?: string;
  /** The voice account whose leg is meant (a leg of another application, workstation or voice account is refused). */
  voiceAccountId?: string;
  timeoutSeconds?: number;
};

export type ParkCallResponse = CallControlOk;

export type PauseCallRecordingRequest = Record<string, unknown>;

export type PauseCallRecordingResponse = RecordingControl;

export type PlayCallAudioRequest = {
  url?: string;
  text?: string;
  /** Leg id as returned by `listCallParticipants`. */
  legId?: string;
  /** The voice account whose leg is meant (a leg of another application, workstation or voice account is refused). */
  voiceAccountId?: string;
};

export type PlayCallAudioResponse = CallControlOk;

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

export type RemoveCallParticipantRequest = Record<string, unknown>;

export type RemoveCallParticipantResponse = CallControlOk;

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

export type ResumeCallRequest = {
  /** Leg id as returned by `listCallParticipants`. */
  legId?: string;
  /** The voice account whose leg is meant (a leg of another application, workstation or voice account is refused). */
  voiceAccountId?: string;
};

export type ResumeCallResponse = CallControlOk;

export type ResumeCallRecordingRequest = Record<string, unknown>;

export type ResumeCallRecordingResponse = RecordingControl;

export type RetrieveCallRequest = {
  targetVoiceAccountId: string;
};

export type RetrieveCallResponse = CallControlOk;

export type RevokeDeviceRequest = Record<string, unknown>;

export type RevokeDeviceResponse = Device;

export type RollbackIvrFlowRequest = {
  version: number;
};

export type RollbackIvrFlowResponse = IvrFlow;

export type RotateVoiceAccountRequest = Record<string, unknown>;

export type RotateVoiceAccountResponse = VoiceAccountCreated;

export type SendCallDtmfRequest = {
  /** Leg id as returned by `listCallParticipants`. */
  legId?: string;
  /** The voice account whose leg is meant (a leg of another application, workstation or voice account is refused). */
  voiceAccountId?: string;
  digits: string;
};

export type SendCallDtmfResponse = CallControlOk;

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

export type StartAttendedTransferRequest = {
  /** Leg id as returned by `listCallParticipants`. */
  legId?: string;
  /** The voice account whose leg is meant (a leg of another application, workstation or voice account is refused). */
  voiceAccountId?: string;
  /** An internal voice account of the same application (the same workstation unless the owner allows calls between workstations). */
  targetVoiceAccountId: string;
};

export type StartAttendedTransferResponse = CallControlOk;

export type StartCallAiRequest = {
  agentId: string;
  agentLeg?: "leave" | "stay";
  language?: string;
};

export type StartCallAiResponse = {
  ok: true;
};

export type StartCallRecordingRequest = Record<string, unknown>;

export type StartCallRecordingResponse = RecordingControl;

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

export type StopCallRecordingRequest = Record<string, unknown>;

export type StopCallRecordingResponse = RecordingControl;

export type StopCallTranslationRequest = Record<string, unknown>;

export type StopCallTranslationResponse = {
  ok: true;
};

export type SynthesizeIvrPromptRequest = {
  providerId: string;
  voice?: string;
  model?: string;
};

export type SynthesizeIvrPromptResponse = IvrPrompt;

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

export type TransferCallRequest = {
  /** Leg id as returned by `listCallParticipants`. */
  legId?: string;
  /** The voice account whose leg is meant (a leg of another application, workstation or voice account is refused). */
  voiceAccountId?: string;
  /** An internal voice account of the same application (the same workstation unless the owner allows calls between workstations). */
  targetVoiceAccountId: string;
};

export type TransferCallResponse = CallControlOk;

export type UnarchiveIvrFlowResponse = IvrFlow;

export type UnmuteCallRequest = {
  /** Leg id as returned by `listCallParticipants`. */
  legId?: string;
  /** The voice account whose leg is meant (a leg of another application, workstation or voice account is refused). */
  voiceAccountId?: string;
};

export type UnmuteCallResponse = CallControlOk;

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
  dtmfMode?: "rfc4733" | "inband" | "info" | "auto";
  incomingMode?: "sip" | "claim";
};

export type UpdateVoiceAccountResponse = VoiceAccount;

export type UploadIvrPromptAudioResponse = IvrPrompt;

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

export type ValidateIvrFlowRequest = {
  graph?: unknown;
};

export type ValidateIvrFlowResponse = {
  issues: IvrIssue[];
};

export type WaapiStatusResponse = WaapiStatus;

/** Every operation: HTTP method, path, the OAuth scope it needs and whether it accepts an Idempotency-Key. */
export const OPERATIONS = {
  activeCalls: { method: "get", path: "/v1/calls/active", scope: "calls:read", idempotent: false, status: 200 },
  addCallParticipant: { method: "post", path: "/v1/calls/{id}/participants", scope: "calls:control", idempotent: true, status: 200 },
  addOptOut: { method: "post", path: "/v1/compliance/opt-outs", scope: "compliance:write", idempotent: false, status: 201 },
  answerCall: { method: "post", path: "/v1/calls/{id}/answer", scope: "calls:control", idempotent: false, status: 200 },
  archiveIvrFlow: { method: "post", path: "/v1/ivr/flows/{id}/archive", scope: "ivr:manage", idempotent: true, status: 200 },
  billingSummary: { method: "get", path: "/v1/billing/summary", scope: "billing:read", idempotent: false, status: 200 },
  bzAllocateChannels: { method: "post", path: "/v1/integrations/bizenly/channels/allocate", scope: "channels:manage", idempotent: true, status: 200 },
  bzArchiveWorkstation: { method: "post", path: "/v1/integrations/bizenly/workstations/{id}/archive", scope: "workstations:manage", idempotent: true, status: 200 },
  bzAssignDid: { method: "post", path: "/v1/integrations/bizenly/dids/assign", scope: "numbers:manage", idempotent: true, status: 200 },
  bzBulkAssignDids: { method: "post", path: "/v1/integrations/bizenly/dids/bulk-assign", scope: "numbers:manage", idempotent: true, status: 200 },
  bzCancelDidReservation: { method: "post", path: "/v1/integrations/bizenly/dids/reservations/{id}/cancel", scope: "numbers:manage", idempotent: true, status: 200 },
  bzChannelsUsage: { method: "get", path: "/v1/integrations/bizenly/channels/usage", scope: "usage:read", idempotent: false, status: 200 },
  bzCreateSipEndpoint: { method: "post", path: "/v1/integrations/bizenly/sip/endpoints", scope: "sip:endpoints", idempotent: true, status: 201 },
  bzCreateWebhook: { method: "post", path: "/v1/integrations/bizenly/webhooks", scope: "webhooks:manage", idempotent: false, status: 201 },
  bzCreateWorkstation: { method: "post", path: "/v1/integrations/bizenly/workstations", scope: "workstations:manage", idempotent: true, status: 201 },
  bzDecommissionWorkstation: { method: "post", path: "/v1/integrations/bizenly/workstations/{id}/decommission", scope: "workstations:manage", idempotent: true, status: 202 },
  bzDisableWebhook: { method: "post", path: "/v1/integrations/bizenly/webhooks/{id}/disable", scope: "webhooks:manage", idempotent: true, status: 200 },
  bzDisconnectWhatsappSip: { method: "post", path: "/v1/integrations/bizenly/whatsapp-sip/{id}/disconnect", scope: "meta:provision", idempotent: true, status: 200 },
  bzGetCapabilities: { method: "get", path: "/v1/integrations/bizenly/capabilities", scope: "integration:read", idempotent: false, status: 200 },
  bzGetDid: { method: "get", path: "/v1/integrations/bizenly/dids/{id}", scope: "numbers:read", idempotent: false, status: 200 },
  bzGetDidHistory: { method: "get", path: "/v1/integrations/bizenly/dids/{id}/history", scope: "numbers:read", idempotent: false, status: 200 },
  bzGetDidReplacementCandidates: { method: "get", path: "/v1/integrations/bizenly/dids/{id}/replacement-candidates", scope: "numbers:read", idempotent: false, status: 200 },
  bzGetDidUsage: { method: "get", path: "/v1/integrations/bizenly/dids/{id}/usage", scope: "usage:read", idempotent: false, status: 200 },
  bzGetEntitlements: { method: "get", path: "/v1/integrations/bizenly/entitlements", scope: "integration:read", idempotent: false, status: 200 },
  bzGetHealth: { method: "get", path: "/v1/integrations/bizenly/health", scope: "integration:read", idempotent: false, status: 200 },
  bzGetOperation: { method: "get", path: "/v1/integrations/bizenly/operations/{id}", scope: "integration:read", idempotent: false, status: 200 },
  bzGetResources: { method: "get", path: "/v1/integrations/bizenly/resources", scope: "integration:read", idempotent: false, status: 200 },
  bzGetUsageReport: { method: "get", path: "/v1/integrations/bizenly/usage", scope: "usage:read", idempotent: false, status: 200 },
  bzGetWorkstation: { method: "get", path: "/v1/integrations/bizenly/workstations/{id}", scope: "integration:read", idempotent: false, status: 200 },
  bzGetWorkstationChannels: { method: "get", path: "/v1/integrations/bizenly/workstations/{id}/channels", scope: "usage:read", idempotent: false, status: 200 },
  bzGetWorkstationResources: { method: "get", path: "/v1/integrations/bizenly/workstations/{id}/resources", scope: "integration:read", idempotent: false, status: 200 },
  bzGetWorkstationUsage: { method: "get", path: "/v1/integrations/bizenly/workstations/{id}/usage", scope: "usage:read", idempotent: false, status: 200 },
  bzListAgencies: { method: "get", path: "/v1/integrations/bizenly/agencies", scope: "integration:read", idempotent: false, status: 200 },
  bzListAvailableDids: { method: "get", path: "/v1/integrations/bizenly/dids/available", scope: "numbers:read", idempotent: false, status: 200 },
  bzListDids: { method: "get", path: "/v1/integrations/bizenly/dids", scope: "numbers:read", idempotent: false, status: 200 },
  bzListInvalidDids: { method: "get", path: "/v1/integrations/bizenly/dids/invalid", scope: "numbers:read", idempotent: false, status: 200 },
  bzListOperations: { method: "get", path: "/v1/integrations/bizenly/operations", scope: "integration:read", idempotent: false, status: 200 },
  bzListSipEndpoints: { method: "get", path: "/v1/integrations/bizenly/sip/endpoints", scope: "sip:endpoints", idempotent: false, status: 200 },
  bzListWebhookDeliveries: { method: "get", path: "/v1/integrations/bizenly/webhooks/{id}/deliveries", scope: "webhooks:manage", idempotent: false, status: 200 },
  bzListWebhooks: { method: "get", path: "/v1/integrations/bizenly/webhooks", scope: "webhooks:manage", idempotent: false, status: 200 },
  bzListWhatsappSipAccounts: { method: "get", path: "/v1/integrations/bizenly/whatsapp-sip/accounts", scope: "meta:provision", idempotent: false, status: 200 },
  bzListWorkstationDids: { method: "get", path: "/v1/integrations/bizenly/workstations/{id}/dids", scope: "numbers:read", idempotent: false, status: 200 },
  bzListWorkstations: { method: "get", path: "/v1/integrations/bizenly/workstations", scope: "integration:read", idempotent: false, status: 200 },
  bzProvisionWhatsappSip: { method: "post", path: "/v1/integrations/bizenly/whatsapp-sip/provision", scope: "meta:provision", idempotent: true, status: 201 },
  bzReactivateWorkstation: { method: "post", path: "/v1/integrations/bizenly/workstations/{id}/reactivate", scope: "workstations:manage", idempotent: true, status: 200 },
  bzRedeliverWebhook: { method: "post", path: "/v1/integrations/bizenly/webhooks/{id}/redeliver", scope: "webhooks:manage", idempotent: true, status: 202 },
  bzReleaseChannels: { method: "post", path: "/v1/integrations/bizenly/channels/release", scope: "channels:manage", idempotent: true, status: 200 },
  bzReleaseDid: { method: "post", path: "/v1/integrations/bizenly/dids/{id}/release", scope: "numbers:manage", idempotent: true, status: 202 },
  bzReplaceDid: { method: "post", path: "/v1/integrations/bizenly/dids/{id}/replace", scope: "numbers:manage", idempotent: true, status: 202 },
  bzReserveDid: { method: "post", path: "/v1/integrations/bizenly/dids/reserve", scope: "numbers:manage", idempotent: true, status: 201 },
  bzRevokeSipEndpoint: { method: "post", path: "/v1/integrations/bizenly/sip/endpoints/{id}/revoke", scope: "sip:endpoints", idempotent: true, status: 200 },
  bzRotateSipEndpoint: { method: "post", path: "/v1/integrations/bizenly/sip/endpoints/{id}/rotate", scope: "sip:endpoints", idempotent: true, status: 200 },
  bzSetWorkstationChannels: { method: "patch", path: "/v1/integrations/bizenly/workstations/{id}/channels", scope: "channels:manage", idempotent: false, status: 200 },
  bzSuspendWorkstation: { method: "post", path: "/v1/integrations/bizenly/workstations/{id}/suspend", scope: "workstations:manage", idempotent: true, status: 200 },
  bzSyncChanges: { method: "get", path: "/v1/integrations/bizenly/sync/changes", scope: "integration:read", idempotent: false, status: 200 },
  bzSyncResync: { method: "post", path: "/v1/integrations/bizenly/sync/resync", scope: "workstations:manage", idempotent: true, status: 202 },
  bzSyncSnapshot: { method: "get", path: "/v1/integrations/bizenly/sync/snapshot", scope: "integration:read", idempotent: false, status: 200 },
  bzSyncStatus: { method: "get", path: "/v1/integrations/bizenly/sync/status", scope: "integration:read", idempotent: false, status: 200 },
  bzTestWebhook: { method: "post", path: "/v1/integrations/bizenly/webhooks/{id}/test", scope: "webhooks:manage", idempotent: true, status: 202 },
  bzTransferDid: { method: "post", path: "/v1/integrations/bizenly/dids/{id}/transfer", scope: "numbers:manage", idempotent: true, status: 200 },
  bzUpdateWorkstation: { method: "patch", path: "/v1/integrations/bizenly/workstations/{id}", scope: "workstations:manage", idempotent: false, status: 200 },
  bzVerifyDid: { method: "post", path: "/v1/integrations/bizenly/dids/{id}/verify", scope: "numbers:manage", idempotent: true, status: 200 },
  bzVerifyWhatsappSip: { method: "post", path: "/v1/integrations/bizenly/whatsapp-sip/{id}/verify", scope: "meta:provision", idempotent: true, status: 200 },
  cancelAttendedTransfer: { method: "post", path: "/v1/calls/{id}/transfer/cancel", scope: "calls:control", idempotent: true, status: 200 },
  channelsUsage: { method: "get", path: "/v1/channels/usage", scope: "usage:read", idempotent: false, status: 200 },
  completeAttendedTransfer: { method: "post", path: "/v1/calls/{id}/transfer/complete", scope: "calls:control", idempotent: true, status: 200 },
  createAiAgent: { method: "post", path: "/v1/ai/agents", scope: "ai:manage", idempotent: true, status: 200 },
  createCall: { method: "post", path: "/v1/calls", scope: "calls:write", idempotent: true, status: 202 },
  createCallConference: { method: "post", path: "/v1/calls/{id}/conference", scope: "calls:control", idempotent: true, status: 200 },
  createIvrFlow: { method: "post", path: "/v1/ivr/flows", scope: "ivr:manage", idempotent: true, status: 200 },
  createRecordingAccess: { method: "post", path: "/v1/recordings/{id}/access", scope: "recordings:read", idempotent: false, status: 200 },
  createVoiceAccount: { method: "post", path: "/v1/voice-accounts", scope: "sip:endpoints", idempotent: true, status: 201 },
  createWebrtcSession: { method: "post", path: "/v1/webrtc/session", scope: "webrtc:session", idempotent: false, status: 200 },
  createWebrtcWsTicket: { method: "post", path: "/v1/webrtc/ws-ticket", scope: "webrtc:session", idempotent: false, status: 200 },
  createWhatsAppCall: { method: "post", path: "/v1/whatsapp/calls", scope: "calls:write", idempotent: true, status: 202 },
  disableVoiceAccount: { method: "post", path: "/v1/voice-accounts/{id}/disable", scope: "sip:endpoints", idempotent: true, status: 200 },
  enableVoiceAccount: { method: "post", path: "/v1/voice-accounts/{id}/enable", scope: "sip:endpoints", idempotent: true, status: 200 },
  forwardCall: { method: "post", path: "/v1/calls/{id}/forward", scope: "calls:control", idempotent: true, status: 200 },
  getAiAgent: { method: "get", path: "/v1/ai/agents/{id}", scope: "ai:manage", idempotent: false, status: 200 },
  getCall: { method: "get", path: "/v1/calls/{id}", scope: "calls:read", idempotent: false, status: 200 },
  getCallCdr: { method: "get", path: "/v1/calls/{id}/cdr", scope: "calls:read", idempotent: false, status: 200 },
  getCallEvents: { method: "get", path: "/v1/calls/{id}/events", scope: "calls:read", idempotent: false, status: 200 },
  getCallPermission: { method: "get", path: "/v1/integrations/meta/connections/{id}/permissions/{waId}", scope: "whatsapp:permissions", idempotent: false, status: 200 },
  getCallQuality: { method: "get", path: "/v1/calls/{id}/quality", scope: "calls:read", idempotent: false, status: 200 },
  getCallRing: { method: "get", path: "/v1/calls/{id}/ring", scope: "calls:read", idempotent: false, status: 200 },
  getCallSummary: { method: "get", path: "/v1/calls/{id}/summary", scope: "transcripts:read", idempotent: false, status: 200 },
  getCallTranscript: { method: "get", path: "/v1/calls/{id}/transcript", scope: "transcripts:read", idempotent: false, status: 200 },
  getDevice: { method: "get", path: "/v1/devices/{id}", scope: "devices:write", idempotent: false, status: 200 },
  getIvrFlow: { method: "get", path: "/v1/ivr/flows/{id}", scope: "ivr:manage", idempotent: false, status: 200 },
  getIvrPromptAudio: { method: "get", path: "/v1/ivr/prompts/{id}/audio", scope: "ivr:manage", idempotent: false, status: 200 },
  getIvrRun: { method: "get", path: "/v1/ivr/runs/{sessionId}", scope: "ivr:manage", idempotent: false, status: 200 },
  getMetaConnection: { method: "get", path: "/v1/integrations/meta/connections/{id}", scope: "meta:provision", idempotent: false, status: 200 },
  getOptOut: { method: "get", path: "/v1/compliance/opt-outs/{number}", scope: "compliance:write", idempotent: false, status: 200 },
  getRecording: { method: "get", path: "/v1/recordings/{id}", scope: "recordings:read", idempotent: false, status: 200 },
  getRecordingAudio: { method: "get", path: "/v1/recordings/{id}/audio", scope: null, idempotent: false, status: 200 },
  getStatement: { method: "get", path: "/v1/billing/statements/{id}", scope: "billing:read", idempotent: false, status: 200 },
  getTenant: { method: "get", path: "/v1/tenants/{id}", scope: "tenants:read", idempotent: false, status: 200 },
  getVoiceAccount: { method: "get", path: "/v1/voice-accounts/{id}", scope: "sip:endpoints", idempotent: false, status: 200 },
  hangupCall: { method: "post", path: "/v1/calls/{id}/hangup", scope: "calls:control", idempotent: true, status: 200 },
  health: { method: "get", path: "/v1/health", scope: null, idempotent: false, status: 200 },
  holdCall: { method: "post", path: "/v1/calls/{id}/hold", scope: "calls:control", idempotent: true, status: 200 },
  listAiAgents: { method: "get", path: "/v1/ai/agents", scope: "ai:manage", idempotent: false, status: 200 },
  listAiDisclosureTemplates: { method: "get", path: "/v1/ai/disclosure-templates", scope: "ai:manage", idempotent: false, status: 200 },
  listBizenlyWorkstations: { method: "get", path: "/v1/bizenly/workstations", scope: "tenants:read", idempotent: false, status: 200 },
  listCallParticipants: { method: "get", path: "/v1/calls/{id}/participants", scope: "calls:read", idempotent: false, status: 200 },
  listCalls: { method: "get", path: "/v1/calls", scope: "calls:read", idempotent: false, status: 200 },
  listDevices: { method: "get", path: "/v1/devices", scope: "devices:write", idempotent: false, status: 200 },
  listDidRoutes: { method: "get", path: "/v1/did-routes", scope: "numbers:read", idempotent: false, status: 200 },
  listDids: { method: "get", path: "/v1/dids", scope: "numbers:read", idempotent: false, status: 200 },
  listIvrCallbacks: { method: "get", path: "/v1/ivr/callbacks", scope: "ivr:manage", idempotent: false, status: 200 },
  listIvrFlows: { method: "get", path: "/v1/ivr/flows", scope: "ivr:manage", idempotent: false, status: 200 },
  listIvrFlowVersions: { method: "get", path: "/v1/ivr/flows/{id}/versions", scope: "ivr:manage", idempotent: false, status: 200 },
  listIvrPrompts: { method: "get", path: "/v1/ivr/flows/{id}/prompts", scope: "ivr:manage", idempotent: false, status: 200 },
  listIvrRuns: { method: "get", path: "/v1/ivr/runs", scope: "ivr:manage", idempotent: false, status: 200 },
  listMetaConnections: { method: "get", path: "/v1/integrations/meta/connections", scope: "meta:provision", idempotent: false, status: 200 },
  listRecordings: { method: "get", path: "/v1/recordings", scope: "recordings:read", idempotent: false, status: 200 },
  listStatements: { method: "get", path: "/v1/billing/statements", scope: "billing:read", idempotent: false, status: 200 },
  listTenants: { method: "get", path: "/v1/tenants", scope: "tenants:read", idempotent: false, status: 200 },
  listVoiceAccounts: { method: "get", path: "/v1/voice-accounts", scope: "sip:endpoints", idempotent: false, status: 200 },
  listWebhooks: { method: "get", path: "/v1/webhooks", scope: "webhooks:manage", idempotent: false, status: 200 },
  me: { method: "get", path: "/v1/me", scope: null, idempotent: false, status: 200 },
  mergeCalls: { method: "post", path: "/v1/calls/{id}/merge", scope: "calls:control", idempotent: true, status: 200 },
  muteCall: { method: "post", path: "/v1/calls/{id}/mute", scope: "calls:control", idempotent: true, status: 200 },
  openapi: { method: "get", path: "/v1/openapi.json", scope: null, idempotent: false, status: 200 },
  parkCall: { method: "post", path: "/v1/calls/{id}/park", scope: "calls:control", idempotent: true, status: 200 },
  pauseCallRecording: { method: "post", path: "/v1/calls/{id}/recording/pause", scope: "calls:control", idempotent: true, status: 200 },
  playCallAudio: { method: "post", path: "/v1/calls/{id}/play", scope: "calls:control", idempotent: true, status: 200 },
  provisionBizenlyWorkstation: { method: "post", path: "/v1/bizenly/workstations/{workstationId}/provision", scope: "tenants:provision", idempotent: true, status: 200 },
  provisionMeta: { method: "post", path: "/v1/integrations/meta/connections", scope: "meta:provision", idempotent: true, status: 200 },
  publishAiAgent: { method: "post", path: "/v1/ai/agents/{id}/publish", scope: "ai:manage", idempotent: true, status: 200 },
  publishIvrFlow: { method: "post", path: "/v1/ivr/flows/{id}/publish", scope: "ivr:manage", idempotent: true, status: 200 },
  registerDevice: { method: "post", path: "/v1/devices/register", scope: "devices:write", idempotent: true, status: 200 },
  rejectCall: { method: "post", path: "/v1/calls/{id}/reject", scope: "calls:control", idempotent: true, status: 200 },
  rejoinCall: { method: "post", path: "/v1/calls/{id}/rejoin", scope: "calls:control", idempotent: false, status: 200 },
  relayMetaWebhook: { method: "post", path: "/v1/integrations/meta/webhook-relay", scope: "meta:provision", idempotent: false, status: 200 },
  removeCallParticipant: { method: "post", path: "/v1/calls/{id}/participants/{legId}/remove", scope: "calls:control", idempotent: true, status: 200 },
  requestCallPermission: { method: "post", path: "/v1/integrations/meta/connections/{id}/permission-requests", scope: "whatsapp:permissions", idempotent: true, status: 200 },
  resolveBizenlyStorefront: { method: "get", path: "/v1/bizenly/storefronts/resolve", scope: "tenants:read", idempotent: false, status: 200 },
  resumeCall: { method: "post", path: "/v1/calls/{id}/resume", scope: "calls:control", idempotent: true, status: 200 },
  resumeCallRecording: { method: "post", path: "/v1/calls/{id}/recording/resume", scope: "calls:control", idempotent: true, status: 200 },
  retrieveCall: { method: "post", path: "/v1/calls/{id}/retrieve", scope: "calls:control", idempotent: true, status: 200 },
  revokeDevice: { method: "post", path: "/v1/devices/{id}/revoke", scope: "devices:write", idempotent: true, status: 200 },
  rollbackIvrFlow: { method: "post", path: "/v1/ivr/flows/{id}/rollback", scope: "ivr:manage", idempotent: true, status: 200 },
  rotateVoiceAccount: { method: "post", path: "/v1/voice-accounts/{id}/rotate", scope: "sip:endpoints", idempotent: true, status: 200 },
  sendCallDtmf: { method: "post", path: "/v1/calls/{id}/dtmf", scope: "calls:control", idempotent: true, status: 200 },
  setDidRoute: { method: "post", path: "/v1/did-routes", scope: "numbers:route", idempotent: true, status: 200 },
  setMetaRoute: { method: "patch", path: "/v1/integrations/meta/connections/{id}/route", scope: "numbers:route", idempotent: false, status: 200 },
  startAttendedTransfer: { method: "post", path: "/v1/calls/{id}/transfer/attended", scope: "calls:control", idempotent: true, status: 200 },
  startCallAi: { method: "post", path: "/v1/calls/{id}/ai/start", scope: "ai:control", idempotent: true, status: 200 },
  startCallRecording: { method: "post", path: "/v1/calls/{id}/recording/start", scope: "calls:control", idempotent: true, status: 200 },
  startCallTranslation: { method: "post", path: "/v1/calls/{id}/translation/start", scope: "ai:control", idempotent: true, status: 200 },
  stopCallAi: { method: "post", path: "/v1/calls/{id}/ai/stop", scope: "ai:control", idempotent: true, status: 200 },
  stopCallRecording: { method: "post", path: "/v1/calls/{id}/recording/stop", scope: "calls:control", idempotent: true, status: 200 },
  stopCallTranslation: { method: "post", path: "/v1/calls/{id}/translation/stop", scope: "ai:control", idempotent: true, status: 200 },
  synthesizeIvrPrompt: { method: "post", path: "/v1/ivr/prompts/{id}/synthesize", scope: "ivr:manage", idempotent: false, status: 200 },
  token: { method: "post", path: "/v1/auth/token", scope: null, idempotent: false, status: 200 },
  transferCall: { method: "post", path: "/v1/calls/{id}/transfer", scope: "calls:control", idempotent: true, status: 200 },
  unarchiveIvrFlow: { method: "post", path: "/v1/ivr/flows/{id}/unarchive", scope: "ivr:manage", idempotent: true, status: 200 },
  unmuteCall: { method: "post", path: "/v1/calls/{id}/unmute", scope: "calls:control", idempotent: true, status: 200 },
  updateAiAgentDraft: { method: "patch", path: "/v1/ai/agents/{id}/draft", scope: "ai:manage", idempotent: false, status: 200 },
  updateDeviceToken: { method: "post", path: "/v1/devices/{id}/token", scope: "devices:write", idempotent: true, status: 200 },
  updateIvrFlowDraft: { method: "patch", path: "/v1/ivr/flows/{id}/draft", scope: "ivr:manage", idempotent: false, status: 200 },
  updateVoiceAccount: { method: "patch", path: "/v1/voice-accounts/{id}", scope: "sip:endpoints", idempotent: false, status: 200 },
  uploadIvrPromptAudio: { method: "post", path: "/v1/ivr/prompts/{id}/audio", scope: "ivr:manage", idempotent: false, status: 200 },
  usage: { method: "get", path: "/v1/usage", scope: "usage:read", idempotent: false, status: 200 },
  validateIvrFlow: { method: "post", path: "/v1/ivr/flows/{id}/validate", scope: "ivr:manage", idempotent: false, status: 200 },
  waapiStatus: { method: "get", path: "/v1/waapi/status", scope: "tenants:read", idempotent: false, status: 200 },
} as const;
