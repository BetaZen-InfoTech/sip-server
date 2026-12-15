/**
 * Phase 11 (ADR-55): the fail-closed rule table of token binding. One entry per `operationId` of the /v1
 * route registry (a spec fails when a route has no entry). `BindingService.enforce` reads it on every
 * request of a bound token. A route that is not listed is refused for bound tokens (403 binding_not_allowed)
 * and, when the application's Bizenly profile requires binding, for unbound tokens too (403 binding_required).
 */

export type LookupKind = 'tenant' | 'voice_account' | 'call' | 'device' | 'ivr_flow' | 'ai_agent' | 'did' | 'meta_connection';

export interface BindingRule {
  /** Unbound tokens of an application whose Bizenly profile requires binding: 'allow' or 'deny' (default 'deny'). */
  unbound?: 'allow' | 'deny';
  /** Bound tokens: 'deny' refuses the route outright (application-wide aggregates). */
  bound?: 'check' | 'deny';
  /** Path parameter -> resource it names. */
  params?: Record<string, LookupKind>;
  /** Body field -> resource it names (checked when present). */
  body?: Record<string, LookupKind>;
  /** Body field -> resource that may also be application-wide (tenant null), e.g. a shared AI agent. */
  bodyShared?: Record<string, LookupKind>;
  /** Body fields that a bound token must send (422 validation_failed otherwise). */
  requireBody?: string[];
  /** Query parameter -> forced / validated filter. */
  query?: Record<string, 'tenant' | 'voice_account'>;
  /** Query parameters that a bound token must send (a voice-account-bound token gets its own account injected). */
  requireQuery?: string[];
  /** Voice-account-bound tokens: 'deny' for management routes. Default 'allow'. */
  voiceAccount?: 'allow' | 'deny';
  /** Application-wide resources (tenant null): GET allowed for bound tokens when true. */
  appWideRead?: boolean;
  /** The handler filters by req.bindingScope (list routes without a tenant query). */
  handlerFilter?: boolean;
  /** Calls offered to a tenant may be answered by any of its voice accounts: only the call's tenant is checked. */
  callTenantOnly?: boolean;
}

const unboundOnly: BindingRule = { unbound: 'allow', bound: 'deny' };
const onCall: BindingRule = { params: { id: 'call' } };
const onCallParty: BindingRule = { params: { id: 'call' }, callTenantOnly: true };
const mgmt = (extra: BindingRule): BindingRule => ({ ...extra, voiceAccount: 'deny' });

export const BINDING_RULES: Record<string, BindingRule> = {
  // Meta (no resources)
  health: { unbound: 'allow', bound: 'check' },
  token: { unbound: 'allow', bound: 'check' },
  openapi: { unbound: 'allow', bound: 'check' },
  me: { unbound: 'allow' },
  // Tenants
  listTenants: { unbound: 'allow', handlerFilter: true },
  getTenant: { params: { id: 'tenant' } },
  // Voice accounts
  listVoiceAccounts: mgmt({ query: { tenantId: 'tenant' } }),
  createVoiceAccount: mgmt({ body: { tenantId: 'tenant' } }),
  getVoiceAccount: { params: { id: 'voice_account' } },
  updateVoiceAccount: mgmt({ params: { id: 'voice_account' } }),
  rotateVoiceAccount: mgmt({ params: { id: 'voice_account' } }),
  disableVoiceAccount: mgmt({ params: { id: 'voice_account' } }),
  enableVoiceAccount: mgmt({ params: { id: 'voice_account' } }),
  // Numbers
  listDids: { query: { tenantId: 'tenant' } },
  listDidRoutes: unboundOnly,
  setDidRoute: mgmt({ body: { did: 'did' } }),
  // Calls
  listCalls: { query: { tenantId: 'tenant', voiceAccountId: 'voice_account' } },
  activeCalls: { handlerFilter: true },
  getCall: onCall,
  hangupCall: onCall,
  createCall: { body: { voiceAccountId: 'voice_account' }, bodyShared: { aiAgentId: 'ai_agent' } },
  // Application-wide aggregates
  usage: unboundOnly,
  channelsUsage: unboundOnly,
  listWebhooks: unboundOnly,
  billingSummary: unboundOnly,
  listStatements: unboundOnly,
  getStatement: unboundOnly,
  // WebRTC, devices and ring sessions
  registerDevice: { body: { voiceAccountId: 'voice_account' } },
  createWebrtcSession: { body: { voiceAccountId: 'voice_account' } },
  createWebrtcWsTicket: { body: { voiceAccountId: 'voice_account' } }, // Phase 13 route: the ticket names a voice account, so a bound token may only ask for its own
  listDevices: { query: { voiceAccountId: 'voice_account' }, requireQuery: ['voiceAccountId'] },
  getDevice: { params: { id: 'device' } },
  updateDeviceToken: { params: { id: 'device' } },
  revokeDevice: { params: { id: 'device' } },
  answerCall: { params: { id: 'call' }, body: { voiceAccountId: 'voice_account' }, callTenantOnly: true },
  rejectCall: { ...onCall, callTenantOnly: true },
  rejoinCall: { params: { id: 'call' }, body: { voiceAccountId: 'voice_account' }, callTenantOnly: true },
  getCallRing: { ...onCall, callTenantOnly: true },
  // IVR and AI (Phase 10): the lists have no tenant filter, so bound tokens cannot use them
  listAiAgents: { bound: 'deny' },
  listAiDisclosureTemplates: { bound: 'deny' }, // application-wide management list (ai:manage)
  listIvrFlows: { bound: 'deny' },
  createAiAgent: mgmt({ body: { tenantId: 'tenant' }, requireBody: ['tenantId'] }),
  createIvrFlow: mgmt({ body: { tenantId: 'tenant' }, requireBody: ['tenantId'] }),
  getAiAgent: { params: { id: 'ai_agent' }, appWideRead: true },
  getIvrFlow: { params: { id: 'ivr_flow' }, appWideRead: true },
  updateAiAgentDraft: mgmt({ params: { id: 'ai_agent' } }),
  publishAiAgent: mgmt({ params: { id: 'ai_agent' } }),
  updateIvrFlowDraft: mgmt({ params: { id: 'ivr_flow' } }),
  publishIvrFlow: mgmt({ params: { id: 'ivr_flow' } }),
  rollbackIvrFlow: mgmt({ params: { id: 'ivr_flow' } }),
  archiveIvrFlow: mgmt({ params: { id: 'ivr_flow' } }),
  unarchiveIvrFlow: mgmt({ params: { id: 'ivr_flow' } }),
  validateIvrFlow: mgmt({ params: { id: 'ivr_flow' } }),
  listIvrFlowVersions: mgmt({ params: { id: 'ivr_flow' } }),
  listIvrPrompts: mgmt({ params: { id: 'ivr_flow' } }),
  // prompt, run and call-back ids do not name a binding resource: bound tokens are refused, the service filters by application
  uploadIvrPromptAudio: { bound: 'deny' },
  synthesizeIvrPrompt: { bound: 'deny' },
  getIvrPromptAudio: { bound: 'deny' },
  listIvrRuns: { bound: 'deny' },
  getIvrRun: { bound: 'deny' },
  listIvrCallbacks: { bound: 'deny' },
  startCallAi: { ...onCall, bodyShared: { agentId: 'ai_agent' } },
  stopCallAi: onCall,
  startCallTranslation: { ...onCall, bodyShared: { translatorId: 'ai_agent' } },
  stopCallTranslation: onCall,
  getCallTranscript: onCall,
  // Compliance: the application-wide do-not-call list
  addOptOut: { unbound: 'allow', bound: 'deny' },
  getOptOut: { unbound: 'allow', bound: 'deny' },
  // Meta WhatsApp calling
  provisionMeta: mgmt({ body: { tenantId: 'tenant' } }),
  listMetaConnections: { handlerFilter: true },
  getMetaConnection: { params: { id: 'meta_connection' }, appWideRead: true },
  setMetaRoute: mgmt({ params: { id: 'meta_connection' } }),
  requestCallPermission: { params: { id: 'meta_connection' } },
  getCallPermission: { params: { id: 'meta_connection' } },
  createWhatsAppCall: { body: { connectionId: 'meta_connection', voiceAccountId: 'voice_account' } },
  relayMetaWebhook: unboundOnly,
  // Bizenly and WAapi
  listBizenlyWorkstations: { unbound: 'allow', handlerFilter: true },
  provisionBizenlyWorkstation: { unbound: 'allow' }, // the service checks the workstation against the binding
  resolveBizenlyStorefront: { unbound: 'allow' }, // the handler checks the hostname against the binding
  waapiStatus: { unbound: 'allow', handlerFilter: true },
  // 0.9.0 common call control, call data and recordings (every application kind). The service checks app, tenant and voice account again.
  // callTenantOnly: the binding checks the tenant; the service checks that a voice-account-bound token is the call's voice account, its claimer or a party.
  holdCall: { params: { id: 'call' }, body: { voiceAccountId: 'voice_account' }, callTenantOnly: true },
  resumeCall: { params: { id: 'call' }, body: { voiceAccountId: 'voice_account' }, callTenantOnly: true },
  muteCall: { params: { id: 'call' }, body: { voiceAccountId: 'voice_account' }, callTenantOnly: true },
  unmuteCall: { params: { id: 'call' }, body: { voiceAccountId: 'voice_account' }, callTenantOnly: true },
  sendCallDtmf: { params: { id: 'call' }, body: { voiceAccountId: 'voice_account' }, callTenantOnly: true },
  playCallAudio: { params: { id: 'call' }, body: { voiceAccountId: 'voice_account' }, callTenantOnly: true },
  transferCall: { params: { id: 'call' }, body: { voiceAccountId: 'voice_account' }, callTenantOnly: true }, // targetVoiceAccountId: checked by the service (same application, binding tenants)
  startAttendedTransfer: { params: { id: 'call' }, body: { voiceAccountId: 'voice_account' }, callTenantOnly: true },
  completeAttendedTransfer: onCallParty,
  cancelAttendedTransfer: onCallParty,
  forwardCall: onCallParty,
  parkCall: { params: { id: 'call' }, body: { voiceAccountId: 'voice_account' }, callTenantOnly: true },
  retrieveCall: onCallParty,
  mergeCalls: { params: { id: 'call' }, body: { otherCallId: 'call' }, callTenantOnly: true },
  createCallConference: onCallParty,
  addCallParticipant: onCallParty,
  removeCallParticipant: onCallParty,
  listCallParticipants: onCallParty,
  getCallEvents: onCallParty,
  getCallCdr: onCallParty,
  getCallQuality: onCallParty,
  getCallSummary: onCallParty,
  startCallRecording: onCallParty,
  pauseCallRecording: onCallParty,
  resumeCallRecording: onCallParty,
  stopCallRecording: onCallParty,
  listRecordings: { handlerFilter: true, query: { tenantId: 'tenant', voiceAccountId: 'voice_account' } },
  getRecording: { handlerFilter: true }, // the service loads the recording's call by app and binding
  createRecordingAccess: { handlerFilter: true },
  getRecordingAudio: { unbound: 'allow', bound: 'check' }, // no bearer token: the signed URL is the credential
  // 0.9.0 /v1/integrations/bizenly/*: resource management by Bizenly's backend (unbound tokens are always allowed, also for
  // applications whose profile requires binding). Workstation / DID / operation scoped routes are `handlerFilter`: the handler
  // MUST resolve the resource with BizenlyAccess (bizenly/access.ts), which enforces app ownership (404) and the binding
  // scope (403 binding_mismatch, audited). Application-wide inventory, management writes, webhooks and sync are closed to
  // bound tokens.
  bzGetCapabilities: { unbound: 'allow', bound: 'check' }, // flags and operationIds only, no tenant data
  bzGetHealth: unboundOnly,
  bzGetResources: unboundOnly,
  bzGetEntitlements: unboundOnly,
  bzListAgencies: unboundOnly,
  bzCreateWorkstation: unboundOnly,
  bzListWorkstations: { unbound: 'allow', handlerFilter: true, voiceAccount: 'deny' }, // BizenlyAccess.tenantFilter
  bzGetWorkstation: { unbound: 'allow', handlerFilter: true, voiceAccount: 'deny' }, // BizenlyAccess.workstation
  bzUpdateWorkstation: unboundOnly,
  bzSuspendWorkstation: unboundOnly,
  bzReactivateWorkstation: unboundOnly,
  bzArchiveWorkstation: unboundOnly,
  bzDecommissionWorkstation: unboundOnly,
  bzGetWorkstationResources: { unbound: 'allow', handlerFilter: true, voiceAccount: 'deny' },
  bzGetWorkstationUsage: { unbound: 'allow', handlerFilter: true, voiceAccount: 'deny' },
  bzListWorkstationDids: { unbound: 'allow', handlerFilter: true, voiceAccount: 'deny' },
  bzGetWorkstationChannels: { unbound: 'allow', handlerFilter: true, voiceAccount: 'deny' },
  bzSetWorkstationChannels: unboundOnly,
  bzListDids: { unbound: 'allow', handlerFilter: true, voiceAccount: 'deny' }, // BizenlyAccess.tenantFilter over did_allocations
  bzListAvailableDids: unboundOnly, // application-wide inventory
  bzListInvalidDids: { unbound: 'allow', handlerFilter: true, voiceAccount: 'deny' },
  bzGetDid: { unbound: 'allow', handlerFilter: true, voiceAccount: 'deny' }, // BizenlyAccess.did (assigned DIDs only for bound tokens)
  bzGetDidUsage: { unbound: 'allow', handlerFilter: true, voiceAccount: 'deny' }, // BizenlyAccess.didInScope + tenant filter of the binding
  bzGetDidHistory: { unbound: 'allow', handlerFilter: true, voiceAccount: 'deny' }, // rows of this application, and of the binding's tenants
  bzGetDidReplacementCandidates: unboundOnly, // lists application-wide inventory
  bzReserveDid: unboundOnly,
  bzCancelDidReservation: unboundOnly,
  bzAssignDid: unboundOnly,
  bzBulkAssignDids: unboundOnly,
  bzReleaseDid: unboundOnly,
  bzTransferDid: unboundOnly,
  bzReplaceDid: unboundOnly,
  bzVerifyDid: unboundOnly,
  bzAllocateChannels: unboundOnly,
  bzReleaseChannels: unboundOnly,
  bzChannelsUsage: { unbound: 'allow', handlerFilter: true, voiceAccount: 'deny' }, // per-workstation rows filtered by the binding scope
  bzGetUsageReport: { unbound: 'allow', handlerFilter: true, voiceAccount: 'deny' }, // Resources.usageReport: tenantFilter(scope) + workstationInScope on a named workstation
  bzCreateSipEndpoint: mgmt({ unbound: 'allow', handlerFilter: true }), // body workstationId -> BizenlyAccess.workstation
  bzListSipEndpoints: { unbound: 'allow', handlerFilter: true, voiceAccount: 'deny' },
  bzRotateSipEndpoint: mgmt({ unbound: 'allow', params: { id: 'voice_account' } }),
  bzRevokeSipEndpoint: mgmt({ unbound: 'allow', params: { id: 'voice_account' } }),
  bzProvisionWhatsappSip: mgmt({ unbound: 'allow', handlerFilter: true }), // body workstationId -> BizenlyAccess.workstation
  bzListWhatsappSipAccounts: { unbound: 'allow', handlerFilter: true, voiceAccount: 'deny' },
  bzVerifyWhatsappSip: mgmt({ unbound: 'allow', params: { id: 'meta_connection' } }),
  bzDisconnectWhatsappSip: mgmt({ unbound: 'allow', params: { id: 'meta_connection' } }),
  bzCreateWebhook: unboundOnly,
  bzListWebhooks: unboundOnly,
  bzTestWebhook: unboundOnly,
  bzListWebhookDeliveries: unboundOnly,
  bzRedeliverWebhook: unboundOnly,
  bzDisableWebhook: unboundOnly,
  bzSyncSnapshot: unboundOnly,
  bzSyncChanges: unboundOnly,
  bzSyncStatus: unboundOnly,
  bzSyncResync: unboundOnly,
  bzListOperations: { unbound: 'allow', handlerFilter: true, voiceAccount: 'deny' }, // BizenlyAccess.tenantFilter
  bzGetOperation: { unbound: 'allow', handlerFilter: true, voiceAccount: 'deny' }, // BizenlyAccess.operation
};

export function bindingRule(operationId: string): BindingRule | null {
  return Object.prototype.hasOwnProperty.call(BINDING_RULES, operationId) ? BINDING_RULES[operationId]! : null;
}
