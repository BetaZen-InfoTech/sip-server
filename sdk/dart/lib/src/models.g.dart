// GENERATED FILE. Do not edit by hand; run scripts/gen-sdk.sh (it regenerates this from /v1/openapi.json).
// API version 0.9.0
// ignore_for_file: unnecessary_cast, unnecessary_null_comparison

/// Every operation: HTTP method, path, the OAuth scope it needs and whether it accepts an Idempotency-Key.
const Map<String, Map<String, Object?>> operations = {
  "activeCalls": {'method': "get", 'path': "/v1/calls/active", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "addCallParticipant": {'method': "post", 'path': "/v1/calls/{id}/participants", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "addOptOut": {'method': "post", 'path': "/v1/compliance/opt-outs", 'scope': "compliance:write", 'idempotent': false, 'status': 201},
  "answerCall": {'method': "post", 'path': "/v1/calls/{id}/answer", 'scope': "calls:control", 'idempotent': false, 'status': 200},
  "archiveIvrFlow": {'method': "post", 'path': "/v1/ivr/flows/{id}/archive", 'scope': "ivr:manage", 'idempotent': true, 'status': 200},
  "billingSummary": {'method': "get", 'path': "/v1/billing/summary", 'scope': "billing:read", 'idempotent': false, 'status': 200},
  "bzAllocateChannels": {'method': "post", 'path': "/v1/integrations/bizenly/channels/allocate", 'scope': "channels:manage", 'idempotent': true, 'status': 200},
  "bzArchiveWorkstation": {'method': "post", 'path': "/v1/integrations/bizenly/workstations/{id}/archive", 'scope': "workstations:manage", 'idempotent': true, 'status': 200},
  "bzAssignDid": {'method': "post", 'path': "/v1/integrations/bizenly/dids/assign", 'scope': "numbers:manage", 'idempotent': true, 'status': 200},
  "bzBulkAssignDids": {'method': "post", 'path': "/v1/integrations/bizenly/dids/bulk-assign", 'scope': "numbers:manage", 'idempotent': true, 'status': 200},
  "bzCancelDidReservation": {'method': "post", 'path': "/v1/integrations/bizenly/dids/reservations/{id}/cancel", 'scope': "numbers:manage", 'idempotent': true, 'status': 200},
  "bzChannelsUsage": {'method': "get", 'path': "/v1/integrations/bizenly/channels/usage", 'scope': "usage:read", 'idempotent': false, 'status': 200},
  "bzCreateSipEndpoint": {'method': "post", 'path': "/v1/integrations/bizenly/sip/endpoints", 'scope': "sip:endpoints", 'idempotent': true, 'status': 201},
  "bzCreateWebhook": {'method': "post", 'path': "/v1/integrations/bizenly/webhooks", 'scope': "webhooks:manage", 'idempotent': false, 'status': 201},
  "bzCreateWorkstation": {'method': "post", 'path': "/v1/integrations/bizenly/workstations", 'scope': "workstations:manage", 'idempotent': true, 'status': 201},
  "bzDecommissionWorkstation": {'method': "post", 'path': "/v1/integrations/bizenly/workstations/{id}/decommission", 'scope': "workstations:manage", 'idempotent': true, 'status': 202},
  "bzDisableWebhook": {'method': "post", 'path': "/v1/integrations/bizenly/webhooks/{id}/disable", 'scope': "webhooks:manage", 'idempotent': true, 'status': 200},
  "bzDisconnectWhatsappSip": {'method': "post", 'path': "/v1/integrations/bizenly/whatsapp-sip/{id}/disconnect", 'scope': "meta:provision", 'idempotent': true, 'status': 200},
  "bzGetCapabilities": {'method': "get", 'path': "/v1/integrations/bizenly/capabilities", 'scope': "integration:read", 'idempotent': false, 'status': 200},
  "bzGetDid": {'method': "get", 'path': "/v1/integrations/bizenly/dids/{id}", 'scope': "numbers:read", 'idempotent': false, 'status': 200},
  "bzGetDidHistory": {'method': "get", 'path': "/v1/integrations/bizenly/dids/{id}/history", 'scope': "numbers:read", 'idempotent': false, 'status': 200},
  "bzGetDidReplacementCandidates": {'method': "get", 'path': "/v1/integrations/bizenly/dids/{id}/replacement-candidates", 'scope': "numbers:read", 'idempotent': false, 'status': 200},
  "bzGetDidUsage": {'method': "get", 'path': "/v1/integrations/bizenly/dids/{id}/usage", 'scope': "usage:read", 'idempotent': false, 'status': 200},
  "bzGetEntitlements": {'method': "get", 'path': "/v1/integrations/bizenly/entitlements", 'scope': "integration:read", 'idempotent': false, 'status': 200},
  "bzGetHealth": {'method': "get", 'path': "/v1/integrations/bizenly/health", 'scope': "integration:read", 'idempotent': false, 'status': 200},
  "bzGetOperation": {'method': "get", 'path': "/v1/integrations/bizenly/operations/{id}", 'scope': "integration:read", 'idempotent': false, 'status': 200},
  "bzGetResources": {'method': "get", 'path': "/v1/integrations/bizenly/resources", 'scope': "integration:read", 'idempotent': false, 'status': 200},
  "bzGetUsageReport": {'method': "get", 'path': "/v1/integrations/bizenly/usage", 'scope': "usage:read", 'idempotent': false, 'status': 200},
  "bzGetWorkstation": {'method': "get", 'path': "/v1/integrations/bizenly/workstations/{id}", 'scope': "integration:read", 'idempotent': false, 'status': 200},
  "bzGetWorkstationChannels": {'method': "get", 'path': "/v1/integrations/bizenly/workstations/{id}/channels", 'scope': "usage:read", 'idempotent': false, 'status': 200},
  "bzGetWorkstationResources": {'method': "get", 'path': "/v1/integrations/bizenly/workstations/{id}/resources", 'scope': "integration:read", 'idempotent': false, 'status': 200},
  "bzGetWorkstationUsage": {'method': "get", 'path': "/v1/integrations/bizenly/workstations/{id}/usage", 'scope': "usage:read", 'idempotent': false, 'status': 200},
  "bzListAgencies": {'method': "get", 'path': "/v1/integrations/bizenly/agencies", 'scope': "integration:read", 'idempotent': false, 'status': 200},
  "bzListAvailableDids": {'method': "get", 'path': "/v1/integrations/bizenly/dids/available", 'scope': "numbers:read", 'idempotent': false, 'status': 200},
  "bzListDids": {'method': "get", 'path': "/v1/integrations/bizenly/dids", 'scope': "numbers:read", 'idempotent': false, 'status': 200},
  "bzListInvalidDids": {'method': "get", 'path': "/v1/integrations/bizenly/dids/invalid", 'scope': "numbers:read", 'idempotent': false, 'status': 200},
  "bzListOperations": {'method': "get", 'path': "/v1/integrations/bizenly/operations", 'scope': "integration:read", 'idempotent': false, 'status': 200},
  "bzListSipEndpoints": {'method': "get", 'path': "/v1/integrations/bizenly/sip/endpoints", 'scope': "sip:endpoints", 'idempotent': false, 'status': 200},
  "bzListWebhookDeliveries": {'method': "get", 'path': "/v1/integrations/bizenly/webhooks/{id}/deliveries", 'scope': "webhooks:manage", 'idempotent': false, 'status': 200},
  "bzListWebhooks": {'method': "get", 'path': "/v1/integrations/bizenly/webhooks", 'scope': "webhooks:manage", 'idempotent': false, 'status': 200},
  "bzListWhatsappSipAccounts": {'method': "get", 'path': "/v1/integrations/bizenly/whatsapp-sip/accounts", 'scope': "meta:provision", 'idempotent': false, 'status': 200},
  "bzListWorkstationDids": {'method': "get", 'path': "/v1/integrations/bizenly/workstations/{id}/dids", 'scope': "numbers:read", 'idempotent': false, 'status': 200},
  "bzListWorkstations": {'method': "get", 'path': "/v1/integrations/bizenly/workstations", 'scope': "integration:read", 'idempotent': false, 'status': 200},
  "bzProvisionWhatsappSip": {'method': "post", 'path': "/v1/integrations/bizenly/whatsapp-sip/provision", 'scope': "meta:provision", 'idempotent': true, 'status': 201},
  "bzReactivateWorkstation": {'method': "post", 'path': "/v1/integrations/bizenly/workstations/{id}/reactivate", 'scope': "workstations:manage", 'idempotent': true, 'status': 200},
  "bzRedeliverWebhook": {'method': "post", 'path': "/v1/integrations/bizenly/webhooks/{id}/redeliver", 'scope': "webhooks:manage", 'idempotent': true, 'status': 202},
  "bzReleaseChannels": {'method': "post", 'path': "/v1/integrations/bizenly/channels/release", 'scope': "channels:manage", 'idempotent': true, 'status': 200},
  "bzReleaseDid": {'method': "post", 'path': "/v1/integrations/bizenly/dids/{id}/release", 'scope': "numbers:manage", 'idempotent': true, 'status': 202},
  "bzReplaceDid": {'method': "post", 'path': "/v1/integrations/bizenly/dids/{id}/replace", 'scope': "numbers:manage", 'idempotent': true, 'status': 202},
  "bzReserveDid": {'method': "post", 'path': "/v1/integrations/bizenly/dids/reserve", 'scope': "numbers:manage", 'idempotent': true, 'status': 201},
  "bzRevokeSipEndpoint": {'method': "post", 'path': "/v1/integrations/bizenly/sip/endpoints/{id}/revoke", 'scope': "sip:endpoints", 'idempotent': true, 'status': 200},
  "bzRotateSipEndpoint": {'method': "post", 'path': "/v1/integrations/bizenly/sip/endpoints/{id}/rotate", 'scope': "sip:endpoints", 'idempotent': true, 'status': 200},
  "bzSetWorkstationChannels": {'method': "patch", 'path': "/v1/integrations/bizenly/workstations/{id}/channels", 'scope': "channels:manage", 'idempotent': false, 'status': 200},
  "bzSuspendWorkstation": {'method': "post", 'path': "/v1/integrations/bizenly/workstations/{id}/suspend", 'scope': "workstations:manage", 'idempotent': true, 'status': 200},
  "bzSyncChanges": {'method': "get", 'path': "/v1/integrations/bizenly/sync/changes", 'scope': "integration:read", 'idempotent': false, 'status': 200},
  "bzSyncResync": {'method': "post", 'path': "/v1/integrations/bizenly/sync/resync", 'scope': "workstations:manage", 'idempotent': true, 'status': 202},
  "bzSyncSnapshot": {'method': "get", 'path': "/v1/integrations/bizenly/sync/snapshot", 'scope': "integration:read", 'idempotent': false, 'status': 200},
  "bzSyncStatus": {'method': "get", 'path': "/v1/integrations/bizenly/sync/status", 'scope': "integration:read", 'idempotent': false, 'status': 200},
  "bzTestWebhook": {'method': "post", 'path': "/v1/integrations/bizenly/webhooks/{id}/test", 'scope': "webhooks:manage", 'idempotent': true, 'status': 202},
  "bzTransferDid": {'method': "post", 'path': "/v1/integrations/bizenly/dids/{id}/transfer", 'scope': "numbers:manage", 'idempotent': true, 'status': 200},
  "bzUpdateWorkstation": {'method': "patch", 'path': "/v1/integrations/bizenly/workstations/{id}", 'scope': "workstations:manage", 'idempotent': false, 'status': 200},
  "bzVerifyDid": {'method': "post", 'path': "/v1/integrations/bizenly/dids/{id}/verify", 'scope': "numbers:manage", 'idempotent': true, 'status': 200},
  "bzVerifyWhatsappSip": {'method': "post", 'path': "/v1/integrations/bizenly/whatsapp-sip/{id}/verify", 'scope': "meta:provision", 'idempotent': true, 'status': 200},
  "cancelAttendedTransfer": {'method': "post", 'path': "/v1/calls/{id}/transfer/cancel", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "channelsUsage": {'method': "get", 'path': "/v1/channels/usage", 'scope': "usage:read", 'idempotent': false, 'status': 200},
  "completeAttendedTransfer": {'method': "post", 'path': "/v1/calls/{id}/transfer/complete", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "createAiAgent": {'method': "post", 'path': "/v1/ai/agents", 'scope': "ai:manage", 'idempotent': true, 'status': 200},
  "createCall": {'method': "post", 'path': "/v1/calls", 'scope': "calls:write", 'idempotent': true, 'status': 202},
  "createCallConference": {'method': "post", 'path': "/v1/calls/{id}/conference", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "createIvrFlow": {'method': "post", 'path': "/v1/ivr/flows", 'scope': "ivr:manage", 'idempotent': true, 'status': 200},
  "createRecordingAccess": {'method': "post", 'path': "/v1/recordings/{id}/access", 'scope': "recordings:read", 'idempotent': false, 'status': 200},
  "createVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts", 'scope': "sip:endpoints", 'idempotent': true, 'status': 201},
  "createWebrtcSession": {'method': "post", 'path': "/v1/webrtc/session", 'scope': "webrtc:session", 'idempotent': false, 'status': 200},
  "createWebrtcWsTicket": {'method': "post", 'path': "/v1/webrtc/ws-ticket", 'scope': "webrtc:session", 'idempotent': false, 'status': 200},
  "createWhatsAppCall": {'method': "post", 'path': "/v1/whatsapp/calls", 'scope': "calls:write", 'idempotent': true, 'status': 202},
  "disableVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts/{id}/disable", 'scope': "sip:endpoints", 'idempotent': true, 'status': 200},
  "enableVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts/{id}/enable", 'scope': "sip:endpoints", 'idempotent': true, 'status': 200},
  "forwardCall": {'method': "post", 'path': "/v1/calls/{id}/forward", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "getAiAgent": {'method': "get", 'path': "/v1/ai/agents/{id}", 'scope': "ai:manage", 'idempotent': false, 'status': 200},
  "getCall": {'method': "get", 'path': "/v1/calls/{id}", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "getCallCdr": {'method': "get", 'path': "/v1/calls/{id}/cdr", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "getCallEvents": {'method': "get", 'path': "/v1/calls/{id}/events", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "getCallPermission": {'method': "get", 'path': "/v1/integrations/meta/connections/{id}/permissions/{waId}", 'scope': "whatsapp:permissions", 'idempotent': false, 'status': 200},
  "getCallQuality": {'method': "get", 'path': "/v1/calls/{id}/quality", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "getCallRing": {'method': "get", 'path': "/v1/calls/{id}/ring", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "getCallSummary": {'method': "get", 'path': "/v1/calls/{id}/summary", 'scope': "transcripts:read", 'idempotent': false, 'status': 200},
  "getCallTranscript": {'method': "get", 'path': "/v1/calls/{id}/transcript", 'scope': "transcripts:read", 'idempotent': false, 'status': 200},
  "getDevice": {'method': "get", 'path': "/v1/devices/{id}", 'scope': "devices:write", 'idempotent': false, 'status': 200},
  "getIvrFlow": {'method': "get", 'path': "/v1/ivr/flows/{id}", 'scope': "ivr:manage", 'idempotent': false, 'status': 200},
  "getIvrPromptAudio": {'method': "get", 'path': "/v1/ivr/prompts/{id}/audio", 'scope': "ivr:manage", 'idempotent': false, 'status': 200},
  "getIvrRun": {'method': "get", 'path': "/v1/ivr/runs/{sessionId}", 'scope': "ivr:manage", 'idempotent': false, 'status': 200},
  "getMetaConnection": {'method': "get", 'path': "/v1/integrations/meta/connections/{id}", 'scope': "meta:provision", 'idempotent': false, 'status': 200},
  "getOptOut": {'method': "get", 'path': "/v1/compliance/opt-outs/{number}", 'scope': "compliance:write", 'idempotent': false, 'status': 200},
  "getRecording": {'method': "get", 'path': "/v1/recordings/{id}", 'scope': "recordings:read", 'idempotent': false, 'status': 200},
  "getRecordingAudio": {'method': "get", 'path': "/v1/recordings/{id}/audio", 'scope': null, 'idempotent': false, 'status': 200},
  "getStatement": {'method': "get", 'path': "/v1/billing/statements/{id}", 'scope': "billing:read", 'idempotent': false, 'status': 200},
  "getTenant": {'method': "get", 'path': "/v1/tenants/{id}", 'scope': "tenants:read", 'idempotent': false, 'status': 200},
  "getVoiceAccount": {'method': "get", 'path': "/v1/voice-accounts/{id}", 'scope': "sip:endpoints", 'idempotent': false, 'status': 200},
  "hangupCall": {'method': "post", 'path': "/v1/calls/{id}/hangup", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "health": {'method': "get", 'path': "/v1/health", 'scope': null, 'idempotent': false, 'status': 200},
  "holdCall": {'method': "post", 'path': "/v1/calls/{id}/hold", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "listAiAgents": {'method': "get", 'path': "/v1/ai/agents", 'scope': "ai:manage", 'idempotent': false, 'status': 200},
  "listAiDisclosureTemplates": {'method': "get", 'path': "/v1/ai/disclosure-templates", 'scope': "ai:manage", 'idempotent': false, 'status': 200},
  "listBizenlyWorkstations": {'method': "get", 'path': "/v1/bizenly/workstations", 'scope': "tenants:read", 'idempotent': false, 'status': 200},
  "listCallParticipants": {'method': "get", 'path': "/v1/calls/{id}/participants", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "listCalls": {'method': "get", 'path': "/v1/calls", 'scope': "calls:read", 'idempotent': false, 'status': 200},
  "listDevices": {'method': "get", 'path': "/v1/devices", 'scope': "devices:write", 'idempotent': false, 'status': 200},
  "listDidRoutes": {'method': "get", 'path': "/v1/did-routes", 'scope': "numbers:read", 'idempotent': false, 'status': 200},
  "listDids": {'method': "get", 'path': "/v1/dids", 'scope': "numbers:read", 'idempotent': false, 'status': 200},
  "listIvrCallbacks": {'method': "get", 'path': "/v1/ivr/callbacks", 'scope': "ivr:manage", 'idempotent': false, 'status': 200},
  "listIvrFlows": {'method': "get", 'path': "/v1/ivr/flows", 'scope': "ivr:manage", 'idempotent': false, 'status': 200},
  "listIvrFlowVersions": {'method': "get", 'path': "/v1/ivr/flows/{id}/versions", 'scope': "ivr:manage", 'idempotent': false, 'status': 200},
  "listIvrPrompts": {'method': "get", 'path': "/v1/ivr/flows/{id}/prompts", 'scope': "ivr:manage", 'idempotent': false, 'status': 200},
  "listIvrRuns": {'method': "get", 'path': "/v1/ivr/runs", 'scope': "ivr:manage", 'idempotent': false, 'status': 200},
  "listMetaConnections": {'method': "get", 'path': "/v1/integrations/meta/connections", 'scope': "meta:provision", 'idempotent': false, 'status': 200},
  "listRecordings": {'method': "get", 'path': "/v1/recordings", 'scope': "recordings:read", 'idempotent': false, 'status': 200},
  "listStatements": {'method': "get", 'path': "/v1/billing/statements", 'scope': "billing:read", 'idempotent': false, 'status': 200},
  "listTenants": {'method': "get", 'path': "/v1/tenants", 'scope': "tenants:read", 'idempotent': false, 'status': 200},
  "listVoiceAccounts": {'method': "get", 'path': "/v1/voice-accounts", 'scope': "sip:endpoints", 'idempotent': false, 'status': 200},
  "listWebhooks": {'method': "get", 'path': "/v1/webhooks", 'scope': "webhooks:manage", 'idempotent': false, 'status': 200},
  "me": {'method': "get", 'path': "/v1/me", 'scope': null, 'idempotent': false, 'status': 200},
  "mergeCalls": {'method': "post", 'path': "/v1/calls/{id}/merge", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "muteCall": {'method': "post", 'path': "/v1/calls/{id}/mute", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "openapi": {'method': "get", 'path': "/v1/openapi.json", 'scope': null, 'idempotent': false, 'status': 200},
  "parkCall": {'method': "post", 'path': "/v1/calls/{id}/park", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "pauseCallRecording": {'method': "post", 'path': "/v1/calls/{id}/recording/pause", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "playCallAudio": {'method': "post", 'path': "/v1/calls/{id}/play", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "provisionBizenlyWorkstation": {'method': "post", 'path': "/v1/bizenly/workstations/{workstationId}/provision", 'scope': "tenants:provision", 'idempotent': true, 'status': 200},
  "provisionMeta": {'method': "post", 'path': "/v1/integrations/meta/connections", 'scope': "meta:provision", 'idempotent': true, 'status': 200},
  "publishAiAgent": {'method': "post", 'path': "/v1/ai/agents/{id}/publish", 'scope': "ai:manage", 'idempotent': true, 'status': 200},
  "publishIvrFlow": {'method': "post", 'path': "/v1/ivr/flows/{id}/publish", 'scope': "ivr:manage", 'idempotent': true, 'status': 200},
  "registerDevice": {'method': "post", 'path': "/v1/devices/register", 'scope': "devices:write", 'idempotent': true, 'status': 200},
  "rejectCall": {'method': "post", 'path': "/v1/calls/{id}/reject", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "rejoinCall": {'method': "post", 'path': "/v1/calls/{id}/rejoin", 'scope': "calls:control", 'idempotent': false, 'status': 200},
  "relayMetaWebhook": {'method': "post", 'path': "/v1/integrations/meta/webhook-relay", 'scope': "meta:provision", 'idempotent': false, 'status': 200},
  "removeCallParticipant": {'method': "post", 'path': "/v1/calls/{id}/participants/{legId}/remove", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "requestCallPermission": {'method': "post", 'path': "/v1/integrations/meta/connections/{id}/permission-requests", 'scope': "whatsapp:permissions", 'idempotent': true, 'status': 200},
  "resolveBizenlyStorefront": {'method': "get", 'path': "/v1/bizenly/storefronts/resolve", 'scope': "tenants:read", 'idempotent': false, 'status': 200},
  "resumeCall": {'method': "post", 'path': "/v1/calls/{id}/resume", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "resumeCallRecording": {'method': "post", 'path': "/v1/calls/{id}/recording/resume", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "retrieveCall": {'method': "post", 'path': "/v1/calls/{id}/retrieve", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "revokeDevice": {'method': "post", 'path': "/v1/devices/{id}/revoke", 'scope': "devices:write", 'idempotent': true, 'status': 200},
  "rollbackIvrFlow": {'method': "post", 'path': "/v1/ivr/flows/{id}/rollback", 'scope': "ivr:manage", 'idempotent': true, 'status': 200},
  "rotateVoiceAccount": {'method': "post", 'path': "/v1/voice-accounts/{id}/rotate", 'scope': "sip:endpoints", 'idempotent': true, 'status': 200},
  "sendCallDtmf": {'method': "post", 'path': "/v1/calls/{id}/dtmf", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "setDidRoute": {'method': "post", 'path': "/v1/did-routes", 'scope': "numbers:route", 'idempotent': true, 'status': 200},
  "setMetaRoute": {'method': "patch", 'path': "/v1/integrations/meta/connections/{id}/route", 'scope': "numbers:route", 'idempotent': false, 'status': 200},
  "startAttendedTransfer": {'method': "post", 'path': "/v1/calls/{id}/transfer/attended", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "startCallAi": {'method': "post", 'path': "/v1/calls/{id}/ai/start", 'scope': "ai:control", 'idempotent': true, 'status': 200},
  "startCallRecording": {'method': "post", 'path': "/v1/calls/{id}/recording/start", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "startCallTranslation": {'method': "post", 'path': "/v1/calls/{id}/translation/start", 'scope': "ai:control", 'idempotent': true, 'status': 200},
  "stopCallAi": {'method': "post", 'path': "/v1/calls/{id}/ai/stop", 'scope': "ai:control", 'idempotent': true, 'status': 200},
  "stopCallRecording": {'method': "post", 'path': "/v1/calls/{id}/recording/stop", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "stopCallTranslation": {'method': "post", 'path': "/v1/calls/{id}/translation/stop", 'scope': "ai:control", 'idempotent': true, 'status': 200},
  "synthesizeIvrPrompt": {'method': "post", 'path': "/v1/ivr/prompts/{id}/synthesize", 'scope': "ivr:manage", 'idempotent': false, 'status': 200},
  "token": {'method': "post", 'path': "/v1/auth/token", 'scope': null, 'idempotent': false, 'status': 200},
  "transferCall": {'method': "post", 'path': "/v1/calls/{id}/transfer", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "unarchiveIvrFlow": {'method': "post", 'path': "/v1/ivr/flows/{id}/unarchive", 'scope': "ivr:manage", 'idempotent': true, 'status': 200},
  "unmuteCall": {'method': "post", 'path': "/v1/calls/{id}/unmute", 'scope': "calls:control", 'idempotent': true, 'status': 200},
  "updateAiAgentDraft": {'method': "patch", 'path': "/v1/ai/agents/{id}/draft", 'scope': "ai:manage", 'idempotent': false, 'status': 200},
  "updateDeviceToken": {'method': "post", 'path': "/v1/devices/{id}/token", 'scope': "devices:write", 'idempotent': true, 'status': 200},
  "updateIvrFlowDraft": {'method': "patch", 'path': "/v1/ivr/flows/{id}/draft", 'scope': "ivr:manage", 'idempotent': false, 'status': 200},
  "updateVoiceAccount": {'method': "patch", 'path': "/v1/voice-accounts/{id}", 'scope': "sip:endpoints", 'idempotent': false, 'status': 200},
  "uploadIvrPromptAudio": {'method': "post", 'path': "/v1/ivr/prompts/{id}/audio", 'scope': "ivr:manage", 'idempotent': false, 'status': 200},
  "usage": {'method': "get", 'path': "/v1/usage", 'scope': "usage:read", 'idempotent': false, 'status': 200},
  "validateIvrFlow": {'method': "post", 'path': "/v1/ivr/flows/{id}/validate", 'scope': "ivr:manage", 'idempotent': false, 'status': 200},
  "waapiStatus": {'method': "get", 'path': "/v1/waapi/status", 'scope': "tenants:read", 'idempotent': false, 'status': 200},
};

class ActiveCallsResponse {
  final List<Call> items;

  const ActiveCallsResponse({
    required this.items,
  });

  factory ActiveCallsResponse.fromJson(Map<String, dynamic> json) => ActiveCallsResponse(
        items: (json["items"] as List<dynamic>).map((e) => Call.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
      };
}

class AddCallParticipantRequest {
  final String targetVoiceAccountId;

  const AddCallParticipantRequest({
    required this.targetVoiceAccountId,
  });

  factory AddCallParticipantRequest.fromJson(Map<String, dynamic> json) => AddCallParticipantRequest(
        targetVoiceAccountId: json["targetVoiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "targetVoiceAccountId": targetVoiceAccountId,
      };
}

class AddOptOutRequest {
  final String number;
  final String? scope;
  final String? reason;

  const AddOptOutRequest({
    required this.number,
    this.scope,
    this.reason,
  });

  factory AddOptOutRequest.fromJson(Map<String, dynamic> json) => AddOptOutRequest(
        number: json["number"] as String,
        scope: json["scope"] == null ? null : json["scope"] as String,
        reason: json["reason"] == null ? null : json["reason"] as String,
      );

  Map<String, dynamic> toJson() => {
        "number": number,
        if (scope != null) "scope": scope!,
        if (reason != null) "reason": reason!,
      };
}

class AddedParticipant {
  final bool ok;
  final String? legId;

  const AddedParticipant({
    required this.ok,
    this.legId,
  });

  factory AddedParticipant.fromJson(Map<String, dynamic> json) => AddedParticipant(
        ok: json["ok"] as bool,
        legId: json["legId"] == null ? null : json["legId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "ok": ok,
        if (legId != null) "legId": legId!,
      };
}

/// A voice agent or translator owned by the application. Calls use the published version.
class AiAgent {
  final String id;
  final String kind;
  final String name;
  final String? tenantId;
  final int draftRev;
  final int? publishedVersion;
  final bool archived;
  final int errorCount;
  final int warningCount;
  final List<String> languages;
  final String createdAt;
  final String updatedAt;

  const AiAgent({
    required this.id,
    required this.kind,
    required this.name,
    this.tenantId,
    required this.draftRev,
    this.publishedVersion,
    required this.archived,
    required this.errorCount,
    required this.warningCount,
    required this.languages,
    required this.createdAt,
    required this.updatedAt,
  });

  factory AiAgent.fromJson(Map<String, dynamic> json) => AiAgent(
        id: json["id"] as String,
        kind: json["kind"] as String,
        name: json["name"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        draftRev: (json["draftRev"] as num).toInt(),
        publishedVersion: json["publishedVersion"] == null ? null : (json["publishedVersion"] as num).toInt(),
        archived: json["archived"] as bool,
        errorCount: (json["errorCount"] as num).toInt(),
        warningCount: (json["warningCount"] as num).toInt(),
        languages: (json["languages"] as List<dynamic>).map((e) => e as String).toList(),
        createdAt: json["createdAt"] as String,
        updatedAt: json["updatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "kind": kind,
        "name": name,
        if (tenantId != null) "tenantId": tenantId!,
        "draftRev": draftRev,
        if (publishedVersion != null) "publishedVersion": publishedVersion!,
        "archived": archived,
        "errorCount": errorCount,
        "warningCount": warningCount,
        "languages": languages.map((e) => e).toList(),
        "createdAt": createdAt,
        "updatedAt": updatedAt,
      };
}

class AiAgentDetail {
  final String id;
  final String kind;
  final String name;
  final String? tenantId;
  final int draftRev;
  final int? publishedVersion;
  final bool archived;
  final int errorCount;
  final int warningCount;
  final List<String> languages;
  final String createdAt;
  final String updatedAt;
  final Map<String, dynamic> config;
  final List<AiIssue> issues;
  final List<AiAgentVersion> versions;

  const AiAgentDetail({
    required this.id,
    required this.kind,
    required this.name,
    this.tenantId,
    required this.draftRev,
    this.publishedVersion,
    required this.archived,
    required this.errorCount,
    required this.warningCount,
    required this.languages,
    required this.createdAt,
    required this.updatedAt,
    required this.config,
    required this.issues,
    required this.versions,
  });

  factory AiAgentDetail.fromJson(Map<String, dynamic> json) => AiAgentDetail(
        id: json["id"] as String,
        kind: json["kind"] as String,
        name: json["name"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        draftRev: (json["draftRev"] as num).toInt(),
        publishedVersion: json["publishedVersion"] == null ? null : (json["publishedVersion"] as num).toInt(),
        archived: json["archived"] as bool,
        errorCount: (json["errorCount"] as num).toInt(),
        warningCount: (json["warningCount"] as num).toInt(),
        languages: (json["languages"] as List<dynamic>).map((e) => e as String).toList(),
        createdAt: json["createdAt"] as String,
        updatedAt: json["updatedAt"] as String,
        config: json["config"] as Map<String, dynamic>,
        issues: (json["issues"] as List<dynamic>).map((e) => AiIssue.fromJson(e as Map<String, dynamic>)).toList(),
        versions: (json["versions"] as List<dynamic>).map((e) => AiAgentVersion.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "kind": kind,
        "name": name,
        if (tenantId != null) "tenantId": tenantId!,
        "draftRev": draftRev,
        if (publishedVersion != null) "publishedVersion": publishedVersion!,
        "archived": archived,
        "errorCount": errorCount,
        "warningCount": warningCount,
        "languages": languages.map((e) => e).toList(),
        "createdAt": createdAt,
        "updatedAt": updatedAt,
        "config": config,
        "issues": issues.map((e) => e.toJson()).toList(),
        "versions": versions.map((e) => e.toJson()).toList(),
      };
}

class AiAgentVersion {
  final int version;
  final String createdAt;
  final String note;
  final bool published;

  const AiAgentVersion({
    required this.version,
    required this.createdAt,
    required this.note,
    required this.published,
  });

  factory AiAgentVersion.fromJson(Map<String, dynamic> json) => AiAgentVersion(
        version: (json["version"] as num).toInt(),
        createdAt: json["createdAt"] as String,
        note: json["note"] as String,
        published: json["published"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "version": version,
        "createdAt": createdAt,
        "note": note,
        "published": published,
      };
}

/// An owner-approved AI disclosure template. An agent publishes with `disclosureTemplateId` to speak its text.
class AiDisclosureTemplate {
  final String id;
  final String name;
  final int version;
  final List<String> languages;

  const AiDisclosureTemplate({
    required this.id,
    required this.name,
    required this.version,
    required this.languages,
  });

  factory AiDisclosureTemplate.fromJson(Map<String, dynamic> json) => AiDisclosureTemplate(
        id: json["id"] as String,
        name: json["name"] as String,
        version: (json["version"] as num).toInt(),
        languages: (json["languages"] as List<dynamic>).map((e) => e as String).toList(),
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "name": name,
        "version": version,
        "languages": languages.map((e) => e).toList(),
      };
}

class AiIssue {
  final String severity;
  final String code;
  final String? nodeId;
  final String path;
  final String message;

  const AiIssue({
    required this.severity,
    required this.code,
    this.nodeId,
    required this.path,
    required this.message,
  });

  factory AiIssue.fromJson(Map<String, dynamic> json) => AiIssue(
        severity: json["severity"] as String,
        code: json["code"] as String,
        nodeId: json["nodeId"] == null ? null : json["nodeId"] as String,
        path: json["path"] as String,
        message: json["message"] as String,
      );

  Map<String, dynamic> toJson() => {
        "severity": severity,
        "code": code,
        if (nodeId != null) "nodeId": nodeId!,
        "path": path,
        "message": message,
      };
}

/// Machine-generated transcript. Every segment and the summary are marked as AI generated; they may contain errors.
class AiTranscript {
  final String id;
  final String callId;
  final String source;
  final String state;
  final bool aiGenerated;
  final List<String> languages;
  final String createdAt;
  final String? completedAt;
  final List<AiTranscriptSegmentsItem> segments;
  final AiTranscriptSummary? summary;

  const AiTranscript({
    required this.id,
    required this.callId,
    required this.source,
    required this.state,
    required this.aiGenerated,
    required this.languages,
    required this.createdAt,
    this.completedAt,
    required this.segments,
    this.summary,
  });

  factory AiTranscript.fromJson(Map<String, dynamic> json) => AiTranscript(
        id: json["id"] as String,
        callId: json["callId"] as String,
        source: json["source"] as String,
        state: json["state"] as String,
        aiGenerated: json["aiGenerated"] as bool,
        languages: (json["languages"] as List<dynamic>).map((e) => e as String).toList(),
        createdAt: json["createdAt"] as String,
        completedAt: json["completedAt"] == null ? null : json["completedAt"] as String,
        segments: (json["segments"] as List<dynamic>).map((e) => AiTranscriptSegmentsItem.fromJson(e as Map<String, dynamic>)).toList(),
        summary: json["summary"] == null ? null : AiTranscriptSummary.fromJson(json["summary"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "callId": callId,
        "source": source,
        "state": state,
        "aiGenerated": aiGenerated,
        "languages": languages.map((e) => e).toList(),
        "createdAt": createdAt,
        if (completedAt != null) "completedAt": completedAt!,
        "segments": segments.map((e) => e.toJson()).toList(),
        if (summary != null) "summary": summary!.toJson(),
      };
}

class AiTranscriptSegmentsItem {
  final int seq;
  final String speaker;
  final String? lang;
  final String text;
  final AiTranscriptSegmentsItemTranslation? translation;
  final int startMs;
  final int endMs;
  final bool aiGenerated;
  final bool interrupted;

  const AiTranscriptSegmentsItem({
    required this.seq,
    required this.speaker,
    this.lang,
    required this.text,
    this.translation,
    required this.startMs,
    required this.endMs,
    required this.aiGenerated,
    required this.interrupted,
  });

  factory AiTranscriptSegmentsItem.fromJson(Map<String, dynamic> json) => AiTranscriptSegmentsItem(
        seq: (json["seq"] as num).toInt(),
        speaker: json["speaker"] as String,
        lang: json["lang"] == null ? null : json["lang"] as String,
        text: json["text"] as String,
        translation: json["translation"] == null ? null : AiTranscriptSegmentsItemTranslation.fromJson(json["translation"] as Map<String, dynamic>),
        startMs: (json["startMs"] as num).toInt(),
        endMs: (json["endMs"] as num).toInt(),
        aiGenerated: json["aiGenerated"] as bool,
        interrupted: json["interrupted"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "seq": seq,
        "speaker": speaker,
        if (lang != null) "lang": lang!,
        "text": text,
        if (translation != null) "translation": translation!.toJson(),
        "startMs": startMs,
        "endMs": endMs,
        "aiGenerated": aiGenerated,
        "interrupted": interrupted,
      };
}

class AiTranscriptSegmentsItemTranslation {
  final String lang;
  final String text;

  const AiTranscriptSegmentsItemTranslation({
    required this.lang,
    required this.text,
  });

  factory AiTranscriptSegmentsItemTranslation.fromJson(Map<String, dynamic> json) => AiTranscriptSegmentsItemTranslation(
        lang: json["lang"] as String,
        text: json["text"] as String,
      );

  Map<String, dynamic> toJson() => {
        "lang": lang,
        "text": text,
      };
}

class AiTranscriptSummary {
  final String id;
  final String text;
  final String language;
  final bool aiGenerated;
  final String label;
  final String createdAt;

  const AiTranscriptSummary({
    required this.id,
    required this.text,
    required this.language,
    required this.aiGenerated,
    required this.label,
    required this.createdAt,
  });

  factory AiTranscriptSummary.fromJson(Map<String, dynamic> json) => AiTranscriptSummary(
        id: json["id"] as String,
        text: json["text"] as String,
        language: json["language"] as String,
        aiGenerated: json["aiGenerated"] as bool,
        label: json["label"] as String,
        createdAt: json["createdAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "text": text,
        "language": language,
        "aiGenerated": aiGenerated,
        "label": label,
        "createdAt": createdAt,
      };
}

class AnswerCallRequest {
  final String voiceAccountId;
  final String? deviceId;

  const AnswerCallRequest({
    required this.voiceAccountId,
    this.deviceId,
  });

  factory AnswerCallRequest.fromJson(Map<String, dynamic> json) => AnswerCallRequest(
        voiceAccountId: json["voiceAccountId"] as String,
        deviceId: json["deviceId"] == null ? null : json["deviceId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
        if (deviceId != null) "deviceId": deviceId!,
      };
}

/// The application's own running charges for a month, from metered usage. Not a tax invoice.
class BillingSummary {
  final String period;
  final String currency;
  final List<BillingSummaryLinesItem> lines;
  final int totalMicros;
  final String total;
  final int provisional;
  final int unrated;

  const BillingSummary({
    required this.period,
    required this.currency,
    required this.lines,
    required this.totalMicros,
    required this.total,
    required this.provisional,
    required this.unrated,
  });

  factory BillingSummary.fromJson(Map<String, dynamic> json) => BillingSummary(
        period: json["period"] as String,
        currency: json["currency"] as String,
        lines: (json["lines"] as List<dynamic>).map((e) => BillingSummaryLinesItem.fromJson(e as Map<String, dynamic>)).toList(),
        totalMicros: (json["totalMicros"] as num).toInt(),
        total: json["total"] as String,
        provisional: (json["provisional"] as num).toInt(),
        unrated: (json["unrated"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "period": period,
        "currency": currency,
        "lines": lines.map((e) => e.toJson()).toList(),
        "totalMicros": totalMicros,
        "total": total,
        "provisional": provisional,
        "unrated": unrated,
      };
}

class BillingSummaryLinesItem {
  final String kind;
  final String? direction;
  final num quantity;
  final String unit;
  final int amountMicros;
  final String amount;

  const BillingSummaryLinesItem({
    required this.kind,
    this.direction,
    required this.quantity,
    required this.unit,
    required this.amountMicros,
    required this.amount,
  });

  factory BillingSummaryLinesItem.fromJson(Map<String, dynamic> json) => BillingSummaryLinesItem(
        kind: json["kind"] as String,
        direction: json["direction"] == null ? null : json["direction"] as String,
        quantity: json["quantity"] as num,
        unit: json["unit"] as String,
        amountMicros: (json["amountMicros"] as num).toInt(),
        amount: json["amount"] as String,
      );

  Map<String, dynamic> toJson() => {
        "kind": kind,
        if (direction != null) "direction": direction!,
        "quantity": quantity,
        "unit": unit,
        "amountMicros": amountMicros,
        "amount": amount,
      };
}

/// A workstation of the application mapping with its tenant and storefront hostnames.
class BizenlyWorkstation {
  final String workstationId;
  final String? agencyId;
  final String? tenantId;
  final String? tenantStatus;
  final int voiceAccounts;
  final List<String> storefronts;

  const BizenlyWorkstation({
    required this.workstationId,
    this.agencyId,
    this.tenantId,
    this.tenantStatus,
    required this.voiceAccounts,
    required this.storefronts,
  });

  factory BizenlyWorkstation.fromJson(Map<String, dynamic> json) => BizenlyWorkstation(
        workstationId: json["workstationId"] as String,
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        tenantStatus: json["tenantStatus"] == null ? null : json["tenantStatus"] as String,
        voiceAccounts: (json["voiceAccounts"] as num).toInt(),
        storefronts: (json["storefronts"] as List<dynamic>).map((e) => e as String).toList(),
      );

  Map<String, dynamic> toJson() => {
        "workstationId": workstationId,
        if (agencyId != null) "agencyId": agencyId!,
        if (tenantId != null) "tenantId": tenantId!,
        if (tenantStatus != null) "tenantStatus": tenantStatus!,
        "voiceAccounts": voiceAccounts,
        "storefronts": storefronts.map((e) => e).toList(),
      };
}

class BzAgency {
  final String agencyId;
  final String? name;
  final String status;
  final int workstations;
  final int version;
  final String createdAt;
  final String updatedAt;

  const BzAgency({
    required this.agencyId,
    this.name,
    required this.status,
    required this.workstations,
    required this.version,
    required this.createdAt,
    required this.updatedAt,
  });

  factory BzAgency.fromJson(Map<String, dynamic> json) => BzAgency(
        agencyId: json["agencyId"] as String,
        name: json["name"] == null ? null : json["name"] as String,
        status: json["status"] as String,
        workstations: (json["workstations"] as num).toInt(),
        version: (json["version"] as num).toInt(),
        createdAt: json["createdAt"] as String,
        updatedAt: json["updatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "agencyId": agencyId,
        if (name != null) "name": name!,
        "status": status,
        "workstations": workstations,
        "version": version,
        "createdAt": createdAt,
        "updatedAt": updatedAt,
      };
}

class BzAllocateChannelsRequest {
  final String? mode;
  final int channels;
  final int? burst;
  final int? inboundMax;
  final int? outboundMax;
  final int? cps;
  final int? maxCallDurationSec;
  final int? dailyMinutes;
  final int? monthlyMinutes;
  final int? aiSessions;
  final int? translationSessions;
  final int? conferenceLegs;
  final int? aiBudgetMinor;
  final int? expectedVersion;
  final String workstationId;

  const BzAllocateChannelsRequest({
    this.mode,
    required this.channels,
    this.burst,
    this.inboundMax,
    this.outboundMax,
    this.cps,
    this.maxCallDurationSec,
    this.dailyMinutes,
    this.monthlyMinutes,
    this.aiSessions,
    this.translationSessions,
    this.conferenceLegs,
    this.aiBudgetMinor,
    this.expectedVersion,
    required this.workstationId,
  });

  factory BzAllocateChannelsRequest.fromJson(Map<String, dynamic> json) => BzAllocateChannelsRequest(
        mode: json["mode"] == null ? null : json["mode"] as String,
        channels: (json["channels"] as num).toInt(),
        burst: json["burst"] == null ? null : (json["burst"] as num).toInt(),
        inboundMax: json["inboundMax"] == null ? null : (json["inboundMax"] as num).toInt(),
        outboundMax: json["outboundMax"] == null ? null : (json["outboundMax"] as num).toInt(),
        cps: json["cps"] == null ? null : (json["cps"] as num).toInt(),
        maxCallDurationSec: json["maxCallDurationSec"] == null ? null : (json["maxCallDurationSec"] as num).toInt(),
        dailyMinutes: json["dailyMinutes"] == null ? null : (json["dailyMinutes"] as num).toInt(),
        monthlyMinutes: json["monthlyMinutes"] == null ? null : (json["monthlyMinutes"] as num).toInt(),
        aiSessions: json["aiSessions"] == null ? null : (json["aiSessions"] as num).toInt(),
        translationSessions: json["translationSessions"] == null ? null : (json["translationSessions"] as num).toInt(),
        conferenceLegs: json["conferenceLegs"] == null ? null : (json["conferenceLegs"] as num).toInt(),
        aiBudgetMinor: json["aiBudgetMinor"] == null ? null : (json["aiBudgetMinor"] as num).toInt(),
        expectedVersion: json["expectedVersion"] == null ? null : (json["expectedVersion"] as num).toInt(),
        workstationId: json["workstationId"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (mode != null) "mode": mode!,
        "channels": channels,
        if (burst != null) "burst": burst!,
        if (inboundMax != null) "inboundMax": inboundMax!,
        if (outboundMax != null) "outboundMax": outboundMax!,
        if (cps != null) "cps": cps!,
        if (maxCallDurationSec != null) "maxCallDurationSec": maxCallDurationSec!,
        if (dailyMinutes != null) "dailyMinutes": dailyMinutes!,
        if (monthlyMinutes != null) "monthlyMinutes": monthlyMinutes!,
        if (aiSessions != null) "aiSessions": aiSessions!,
        if (translationSessions != null) "translationSessions": translationSessions!,
        if (conferenceLegs != null) "conferenceLegs": conferenceLegs!,
        if (aiBudgetMinor != null) "aiBudgetMinor": aiBudgetMinor!,
        if (expectedVersion != null) "expectedVersion": expectedVersion!,
        "workstationId": workstationId,
      };
}

class BzArchiveWorkstationRequest {
  final bool? endActiveCalls;
  final String? reason;

  const BzArchiveWorkstationRequest({
    this.endActiveCalls,
    this.reason,
  });

  factory BzArchiveWorkstationRequest.fromJson(Map<String, dynamic> json) => BzArchiveWorkstationRequest(
        endActiveCalls: json["endActiveCalls"] == null ? null : json["endActiveCalls"] as bool,
        reason: json["reason"] == null ? null : json["reason"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (endActiveCalls != null) "endActiveCalls": endActiveCalls!,
        if (reason != null) "reason": reason!,
      };
}

class BzAssignDidRequest {
  final String? didId;
  final String? number;
  final String? reservationId;
  final String workstationId;
  final bool? setDefaultIncoming;
  final bool? setDefaultOutgoing;
  final String? note;

  const BzAssignDidRequest({
    this.didId,
    this.number,
    this.reservationId,
    required this.workstationId,
    this.setDefaultIncoming,
    this.setDefaultOutgoing,
    this.note,
  });

  factory BzAssignDidRequest.fromJson(Map<String, dynamic> json) => BzAssignDidRequest(
        didId: json["didId"] == null ? null : json["didId"] as String,
        number: json["number"] == null ? null : json["number"] as String,
        reservationId: json["reservationId"] == null ? null : json["reservationId"] as String,
        workstationId: json["workstationId"] as String,
        setDefaultIncoming: json["setDefaultIncoming"] == null ? null : json["setDefaultIncoming"] as bool,
        setDefaultOutgoing: json["setDefaultOutgoing"] == null ? null : json["setDefaultOutgoing"] as bool,
        note: json["note"] == null ? null : json["note"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (didId != null) "didId": didId!,
        if (number != null) "number": number!,
        if (reservationId != null) "reservationId": reservationId!,
        "workstationId": workstationId,
        if (setDefaultIncoming != null) "setDefaultIncoming": setDefaultIncoming!,
        if (setDefaultOutgoing != null) "setDefaultOutgoing": setDefaultOutgoing!,
        if (note != null) "note": note!,
      };
}

class BzBulkAssignDidsRequest {
  final String workstationId;
  final List<BzBulkAssignDidsRequestItemsItem> items;
  final String? note;

  const BzBulkAssignDidsRequest({
    required this.workstationId,
    required this.items,
    this.note,
  });

  factory BzBulkAssignDidsRequest.fromJson(Map<String, dynamic> json) => BzBulkAssignDidsRequest(
        workstationId: json["workstationId"] as String,
        items: (json["items"] as List<dynamic>).map((e) => BzBulkAssignDidsRequestItemsItem.fromJson(e as Map<String, dynamic>)).toList(),
        note: json["note"] == null ? null : json["note"] as String,
      );

  Map<String, dynamic> toJson() => {
        "workstationId": workstationId,
        "items": items.map((e) => e.toJson()).toList(),
        if (note != null) "note": note!,
      };
}

class BzBulkAssignDidsRequestItemsItem {
  final String? didId;
  final String? number;
  final String? reservationId;

  const BzBulkAssignDidsRequestItemsItem({
    this.didId,
    this.number,
    this.reservationId,
  });

  factory BzBulkAssignDidsRequestItemsItem.fromJson(Map<String, dynamic> json) => BzBulkAssignDidsRequestItemsItem(
        didId: json["didId"] == null ? null : json["didId"] as String,
        number: json["number"] == null ? null : json["number"] as String,
        reservationId: json["reservationId"] == null ? null : json["reservationId"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (didId != null) "didId": didId!,
        if (number != null) "number": number!,
        if (reservationId != null) "reservationId": reservationId!,
      };
}

/// Each item succeeds or fails on its own.
class BzBulkAssignResult {
  final String operationId;
  final int succeeded;
  final int failed;
  final List<BzBulkAssignResultResultsItem> results;

  const BzBulkAssignResult({
    required this.operationId,
    required this.succeeded,
    required this.failed,
    required this.results,
  });

  factory BzBulkAssignResult.fromJson(Map<String, dynamic> json) => BzBulkAssignResult(
        operationId: json["operationId"] as String,
        succeeded: (json["succeeded"] as num).toInt(),
        failed: (json["failed"] as num).toInt(),
        results: (json["results"] as List<dynamic>).map((e) => BzBulkAssignResultResultsItem.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "operationId": operationId,
        "succeeded": succeeded,
        "failed": failed,
        "results": results.map((e) => e.toJson()).toList(),
      };
}

class BzBulkAssignResultResultsItem {
  final int index;
  final String? didId;
  final String? number;
  final bool ok;
  final BzDid? did;
  final BzBulkAssignResultResultsItemError? error;

  const BzBulkAssignResultResultsItem({
    required this.index,
    this.didId,
    this.number,
    required this.ok,
    this.did,
    this.error,
  });

  factory BzBulkAssignResultResultsItem.fromJson(Map<String, dynamic> json) => BzBulkAssignResultResultsItem(
        index: (json["index"] as num).toInt(),
        didId: json["didId"] == null ? null : json["didId"] as String,
        number: json["number"] == null ? null : json["number"] as String,
        ok: json["ok"] as bool,
        did: json["did"] == null ? null : BzDid.fromJson(json["did"] as Map<String, dynamic>),
        error: json["error"] == null ? null : BzBulkAssignResultResultsItemError.fromJson(json["error"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "index": index,
        if (didId != null) "didId": didId!,
        if (number != null) "number": number!,
        "ok": ok,
        if (did != null) "did": did!.toJson(),
        if (error != null) "error": error!.toJson(),
      };
}

class BzBulkAssignResultResultsItemError {
  final String code;
  final String message;

  const BzBulkAssignResultResultsItemError({
    required this.code,
    required this.message,
  });

  factory BzBulkAssignResultResultsItemError.fromJson(Map<String, dynamic> json) => BzBulkAssignResultResultsItemError(
        code: json["code"] as String,
        message: json["message"] as String,
      );

  Map<String, dynamic> toJson() => {
        "code": code,
        "message": message,
      };
}

/// What this server and this application can do right now, computed from real state.
class BzCapabilities {
  final String applicationId;
  final String apiVersion;
  final String integrationVersion;
  final List<String> supportedIntegrationVersions;
  final String runtimeMode;
  final BzCapabilitiesFeatures features;
  final List<String> scopes;
  final List<String> operations;
  final List<BzCapabilitiesCommonOperationsItem> commonOperations;

  const BzCapabilities({
    required this.applicationId,
    required this.apiVersion,
    required this.integrationVersion,
    required this.supportedIntegrationVersions,
    required this.runtimeMode,
    required this.features,
    required this.scopes,
    required this.operations,
    required this.commonOperations,
  });

  factory BzCapabilities.fromJson(Map<String, dynamic> json) => BzCapabilities(
        applicationId: json["applicationId"] as String,
        apiVersion: json["apiVersion"] as String,
        integrationVersion: json["integrationVersion"] as String,
        supportedIntegrationVersions: (json["supportedIntegrationVersions"] as List<dynamic>).map((e) => e as String).toList(),
        runtimeMode: json["runtimeMode"] as String,
        features: BzCapabilitiesFeatures.fromJson(json["features"] as Map<String, dynamic>),
        scopes: (json["scopes"] as List<dynamic>).map((e) => e as String).toList(),
        operations: (json["operations"] as List<dynamic>).map((e) => e as String).toList(),
        commonOperations: (json["commonOperations"] as List<dynamic>).map((e) => BzCapabilitiesCommonOperationsItem.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "applicationId": applicationId,
        "apiVersion": apiVersion,
        "integrationVersion": integrationVersion,
        "supportedIntegrationVersions": supportedIntegrationVersions.map((e) => e).toList(),
        "runtimeMode": runtimeMode,
        "features": features.toJson(),
        "scopes": scopes.map((e) => e).toList(),
        "operations": operations.map((e) => e).toList(),
        "commonOperations": commonOperations.map((e) => e.toJson()).toList(),
      };
}

class BzCapabilitiesCommonOperationsItem {
  final String operationId;
  final String method;
  final String path;
  final String? scope;
  final bool available;

  const BzCapabilitiesCommonOperationsItem({
    required this.operationId,
    required this.method,
    required this.path,
    this.scope,
    required this.available,
  });

  factory BzCapabilitiesCommonOperationsItem.fromJson(Map<String, dynamic> json) => BzCapabilitiesCommonOperationsItem(
        operationId: json["operationId"] as String,
        method: json["method"] as String,
        path: json["path"] as String,
        scope: json["scope"] == null ? null : json["scope"] as String,
        available: json["available"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "operationId": operationId,
        "method": method,
        "path": path,
        if (scope != null) "scope": scope!,
        "available": available,
      };
}

class BzCapabilitiesFeatures {
  final String workstationManagement;
  final bool didSelfService;
  final bool channelSelfService;
  final bool webhookSelfService;
  final String capacityEnforcement;
  final String whatsappCalling;
  final String ivr;
  final String aiCalling;
  final String translation;
  final String recordings;
  final String webrtc;
  final String mobilePush;

  const BzCapabilitiesFeatures({
    required this.workstationManagement,
    required this.didSelfService,
    required this.channelSelfService,
    required this.webhookSelfService,
    required this.capacityEnforcement,
    required this.whatsappCalling,
    required this.ivr,
    required this.aiCalling,
    required this.translation,
    required this.recordings,
    required this.webrtc,
    required this.mobilePush,
  });

  factory BzCapabilitiesFeatures.fromJson(Map<String, dynamic> json) => BzCapabilitiesFeatures(
        workstationManagement: json["workstationManagement"] as String,
        didSelfService: json["didSelfService"] as bool,
        channelSelfService: json["channelSelfService"] as bool,
        webhookSelfService: json["webhookSelfService"] as bool,
        capacityEnforcement: json["capacityEnforcement"] as String,
        whatsappCalling: json["whatsappCalling"] as String,
        ivr: json["ivr"] as String,
        aiCalling: json["aiCalling"] as String,
        translation: json["translation"] as String,
        recordings: json["recordings"] as String,
        webrtc: json["webrtc"] as String,
        mobilePush: json["mobilePush"] as String,
      );

  Map<String, dynamic> toJson() => {
        "workstationManagement": workstationManagement,
        "didSelfService": didSelfService,
        "channelSelfService": channelSelfService,
        "webhookSelfService": webhookSelfService,
        "capacityEnforcement": capacityEnforcement,
        "whatsappCalling": whatsappCalling,
        "ivr": ivr,
        "aiCalling": aiCalling,
        "translation": translation,
        "recordings": recordings,
        "webrtc": webrtc,
        "mobilePush": mobilePush,
      };
}

class BzChange {
  final int seq;
  final String resourceType;
  final String resourceId;
  final int version;
  final String op;
  final String? workstationId;
  final String at;
  final Map<String, dynamic>? data;

  const BzChange({
    required this.seq,
    required this.resourceType,
    required this.resourceId,
    required this.version,
    required this.op,
    this.workstationId,
    required this.at,
    this.data,
  });

  factory BzChange.fromJson(Map<String, dynamic> json) => BzChange(
        seq: (json["seq"] as num).toInt(),
        resourceType: json["resourceType"] as String,
        resourceId: json["resourceId"] as String,
        version: (json["version"] as num).toInt(),
        op: json["op"] as String,
        workstationId: json["workstationId"] == null ? null : json["workstationId"] as String,
        at: json["at"] as String,
        data: json["data"] == null ? null : json["data"] as Map<String, dynamic>,
      );

  Map<String, dynamic> toJson() => {
        "seq": seq,
        "resourceType": resourceType,
        "resourceId": resourceId,
        "version": version,
        "op": op,
        if (workstationId != null) "workstationId": workstationId!,
        "at": at,
        if (data != null) "data": data!,
      };
}

/// Ordered by seq. A cursor older than the 30-day retention answers 410 cursor_expired: take a new snapshot.
class BzChanges {
  final List<BzChange> items;
  final String nextCursor;
  final bool hasMore;
  final int latestSeq;

  const BzChanges({
    required this.items,
    required this.nextCursor,
    required this.hasMore,
    required this.latestSeq,
  });

  factory BzChanges.fromJson(Map<String, dynamic> json) => BzChanges(
        items: (json["items"] as List<dynamic>).map((e) => BzChange.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] as String,
        hasMore: json["hasMore"] as bool,
        latestSeq: (json["latestSeq"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        "nextCursor": nextCursor,
        "hasMore": hasMore,
        "latestSeq": latestSeq,
      };
}

/// Channel and session limits of one workstation and what is in use.
class BzChannelAllocation {
  final String? workstationId;
  final String tenantId;
  final String? agencyId;
  final String mode;
  final int channels;
  final int burst;
  final int? inboundMax;
  final int? outboundMax;
  final int? cps;
  final int? maxCallDurationSec;
  final int? dailyMinutes;
  final int? monthlyMinutes;
  final int? aiSessions;
  final int? translationSessions;
  final int? conferenceLegs;
  final int? aiBudgetMinor;
  final int inUse;
  final int inUseInbound;
  final int inUseOutbound;
  final int aiInUse;
  final int translationInUse;
  final int version;
  final String updatedAt;

  const BzChannelAllocation({
    this.workstationId,
    required this.tenantId,
    this.agencyId,
    required this.mode,
    required this.channels,
    required this.burst,
    this.inboundMax,
    this.outboundMax,
    this.cps,
    this.maxCallDurationSec,
    this.dailyMinutes,
    this.monthlyMinutes,
    this.aiSessions,
    this.translationSessions,
    this.conferenceLegs,
    this.aiBudgetMinor,
    required this.inUse,
    required this.inUseInbound,
    required this.inUseOutbound,
    required this.aiInUse,
    required this.translationInUse,
    required this.version,
    required this.updatedAt,
  });

  factory BzChannelAllocation.fromJson(Map<String, dynamic> json) => BzChannelAllocation(
        workstationId: json["workstationId"] == null ? null : json["workstationId"] as String,
        tenantId: json["tenantId"] as String,
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        mode: json["mode"] as String,
        channels: (json["channels"] as num).toInt(),
        burst: (json["burst"] as num).toInt(),
        inboundMax: json["inboundMax"] == null ? null : (json["inboundMax"] as num).toInt(),
        outboundMax: json["outboundMax"] == null ? null : (json["outboundMax"] as num).toInt(),
        cps: json["cps"] == null ? null : (json["cps"] as num).toInt(),
        maxCallDurationSec: json["maxCallDurationSec"] == null ? null : (json["maxCallDurationSec"] as num).toInt(),
        dailyMinutes: json["dailyMinutes"] == null ? null : (json["dailyMinutes"] as num).toInt(),
        monthlyMinutes: json["monthlyMinutes"] == null ? null : (json["monthlyMinutes"] as num).toInt(),
        aiSessions: json["aiSessions"] == null ? null : (json["aiSessions"] as num).toInt(),
        translationSessions: json["translationSessions"] == null ? null : (json["translationSessions"] as num).toInt(),
        conferenceLegs: json["conferenceLegs"] == null ? null : (json["conferenceLegs"] as num).toInt(),
        aiBudgetMinor: json["aiBudgetMinor"] == null ? null : (json["aiBudgetMinor"] as num).toInt(),
        inUse: (json["inUse"] as num).toInt(),
        inUseInbound: (json["inUseInbound"] as num).toInt(),
        inUseOutbound: (json["inUseOutbound"] as num).toInt(),
        aiInUse: (json["aiInUse"] as num).toInt(),
        translationInUse: (json["translationInUse"] as num).toInt(),
        version: (json["version"] as num).toInt(),
        updatedAt: json["updatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (workstationId != null) "workstationId": workstationId!,
        "tenantId": tenantId,
        if (agencyId != null) "agencyId": agencyId!,
        "mode": mode,
        "channels": channels,
        "burst": burst,
        if (inboundMax != null) "inboundMax": inboundMax!,
        if (outboundMax != null) "outboundMax": outboundMax!,
        if (cps != null) "cps": cps!,
        if (maxCallDurationSec != null) "maxCallDurationSec": maxCallDurationSec!,
        if (dailyMinutes != null) "dailyMinutes": dailyMinutes!,
        if (monthlyMinutes != null) "monthlyMinutes": monthlyMinutes!,
        if (aiSessions != null) "aiSessions": aiSessions!,
        if (translationSessions != null) "translationSessions": translationSessions!,
        if (conferenceLegs != null) "conferenceLegs": conferenceLegs!,
        if (aiBudgetMinor != null) "aiBudgetMinor": aiBudgetMinor!,
        "inUse": inUse,
        "inUseInbound": inUseInbound,
        "inUseOutbound": inUseOutbound,
        "aiInUse": aiInUse,
        "translationInUse": translationInUse,
        "version": version,
        "updatedAt": updatedAt,
      };
}

class BzChannelsUsage {
  final String applicationId;
  final String at;
  final int channelsTotal;
  final int channelsCommitted;
  final int inUse;
  final List<BzChannelsUsageWorkstationsItem> workstations;

  const BzChannelsUsage({
    required this.applicationId,
    required this.at,
    required this.channelsTotal,
    required this.channelsCommitted,
    required this.inUse,
    required this.workstations,
  });

  factory BzChannelsUsage.fromJson(Map<String, dynamic> json) => BzChannelsUsage(
        applicationId: json["applicationId"] as String,
        at: json["at"] as String,
        channelsTotal: (json["channelsTotal"] as num).toInt(),
        channelsCommitted: (json["channelsCommitted"] as num).toInt(),
        inUse: (json["inUse"] as num).toInt(),
        workstations: (json["workstations"] as List<dynamic>).map((e) => BzChannelsUsageWorkstationsItem.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "applicationId": applicationId,
        "at": at,
        "channelsTotal": channelsTotal,
        "channelsCommitted": channelsCommitted,
        "inUse": inUse,
        "workstations": workstations.map((e) => e.toJson()).toList(),
      };
}

class BzChannelsUsageWorkstationsItem {
  final String? workstationId;
  final String tenantId;
  final String mode;
  final int channels;
  final int burst;
  final int inUse;
  final int inUseInbound;
  final int inUseOutbound;

  const BzChannelsUsageWorkstationsItem({
    this.workstationId,
    required this.tenantId,
    required this.mode,
    required this.channels,
    required this.burst,
    required this.inUse,
    required this.inUseInbound,
    required this.inUseOutbound,
  });

  factory BzChannelsUsageWorkstationsItem.fromJson(Map<String, dynamic> json) => BzChannelsUsageWorkstationsItem(
        workstationId: json["workstationId"] == null ? null : json["workstationId"] as String,
        tenantId: json["tenantId"] as String,
        mode: json["mode"] as String,
        channels: (json["channels"] as num).toInt(),
        burst: (json["burst"] as num).toInt(),
        inUse: (json["inUse"] as num).toInt(),
        inUseInbound: (json["inUseInbound"] as num).toInt(),
        inUseOutbound: (json["inUseOutbound"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        if (workstationId != null) "workstationId": workstationId!,
        "tenantId": tenantId,
        "mode": mode,
        "channels": channels,
        "burst": burst,
        "inUse": inUse,
        "inUseInbound": inUseInbound,
        "inUseOutbound": inUseOutbound,
      };
}

class BzCreateSipEndpointRequest {
  final String workstationId;
  final String displayName;
  final String? externalRef;
  final String? outboundDidId;
  final List<String>? allowedPrefixes;
  final List<String>? codecs;
  final int? maxContacts;
  final bool? webrtc;
  final String? dtmfMode;
  final String? incomingMode;

  const BzCreateSipEndpointRequest({
    required this.workstationId,
    required this.displayName,
    this.externalRef,
    this.outboundDidId,
    this.allowedPrefixes,
    this.codecs,
    this.maxContacts,
    this.webrtc,
    this.dtmfMode,
    this.incomingMode,
  });

  factory BzCreateSipEndpointRequest.fromJson(Map<String, dynamic> json) => BzCreateSipEndpointRequest(
        workstationId: json["workstationId"] as String,
        displayName: json["displayName"] as String,
        externalRef: json["externalRef"] == null ? null : json["externalRef"] as String,
        outboundDidId: json["outboundDidId"] == null ? null : json["outboundDidId"] as String,
        allowedPrefixes: json["allowedPrefixes"] == null ? null : (json["allowedPrefixes"] as List<dynamic>).map((e) => e as String).toList(),
        codecs: json["codecs"] == null ? null : (json["codecs"] as List<dynamic>).map((e) => e as String).toList(),
        maxContacts: json["maxContacts"] == null ? null : (json["maxContacts"] as num).toInt(),
        webrtc: json["webrtc"] == null ? null : json["webrtc"] as bool,
        dtmfMode: json["dtmfMode"] == null ? null : json["dtmfMode"] as String,
        incomingMode: json["incomingMode"] == null ? null : json["incomingMode"] as String,
      );

  Map<String, dynamic> toJson() => {
        "workstationId": workstationId,
        "displayName": displayName,
        if (externalRef != null) "externalRef": externalRef!,
        if (outboundDidId != null) "outboundDidId": outboundDidId!,
        if (allowedPrefixes != null) "allowedPrefixes": allowedPrefixes!.map((e) => e).toList(),
        if (codecs != null) "codecs": codecs!.map((e) => e).toList(),
        if (maxContacts != null) "maxContacts": maxContacts!,
        if (webrtc != null) "webrtc": webrtc!,
        if (dtmfMode != null) "dtmfMode": dtmfMode!,
        if (incomingMode != null) "incomingMode": incomingMode!,
      };
}

class BzCreateWebhookRequest {
  final String url;
  final List<String> events;
  final String? description;

  const BzCreateWebhookRequest({
    required this.url,
    required this.events,
    this.description,
  });

  factory BzCreateWebhookRequest.fromJson(Map<String, dynamic> json) => BzCreateWebhookRequest(
        url: json["url"] as String,
        events: (json["events"] as List<dynamic>).map((e) => e as String).toList(),
        description: json["description"] == null ? null : json["description"] as String,
      );

  Map<String, dynamic> toJson() => {
        "url": url,
        "events": events.map((e) => e).toList(),
        if (description != null) "description": description!,
      };
}

class BzCreateWorkstationRequest {
  final String workstationId;
  final String? agencyId;
  final String? displayName;
  final String? agencyName;
  final String? externalTenantId;
  final String? subscriptionId;
  final List<String>? services;
  final Map<String, String>? metadata;

  const BzCreateWorkstationRequest({
    required this.workstationId,
    this.agencyId,
    this.displayName,
    this.agencyName,
    this.externalTenantId,
    this.subscriptionId,
    this.services,
    this.metadata,
  });

  factory BzCreateWorkstationRequest.fromJson(Map<String, dynamic> json) => BzCreateWorkstationRequest(
        workstationId: json["workstationId"] as String,
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        displayName: json["displayName"] == null ? null : json["displayName"] as String,
        agencyName: json["agencyName"] == null ? null : json["agencyName"] as String,
        externalTenantId: json["externalTenantId"] == null ? null : json["externalTenantId"] as String,
        subscriptionId: json["subscriptionId"] == null ? null : json["subscriptionId"] as String,
        services: json["services"] == null ? null : (json["services"] as List<dynamic>).map((e) => e as String).toList(),
        metadata: json["metadata"] == null ? null : (json["metadata"] as Map<String, dynamic>).map((k, v) => MapEntry(k, v as String)),
      );

  Map<String, dynamic> toJson() => {
        "workstationId": workstationId,
        if (agencyId != null) "agencyId": agencyId!,
        if (displayName != null) "displayName": displayName!,
        if (agencyName != null) "agencyName": agencyName!,
        if (externalTenantId != null) "externalTenantId": externalTenantId!,
        if (subscriptionId != null) "subscriptionId": subscriptionId!,
        if (services != null) "services": services!.map((e) => e).toList(),
        if (metadata != null) "metadata": metadata!.map((k, v) => MapEntry(k, v)),
      };
}

class BzDecommissionWorkstationRequest {
  final String? activeCalls;
  final String? reason;

  const BzDecommissionWorkstationRequest({
    this.activeCalls,
    this.reason,
  });

  factory BzDecommissionWorkstationRequest.fromJson(Map<String, dynamic> json) => BzDecommissionWorkstationRequest(
        activeCalls: json["activeCalls"] == null ? null : json["activeCalls"] as String,
        reason: json["reason"] == null ? null : json["reason"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (activeCalls != null) "activeCalls": activeCalls!,
        if (reason != null) "reason": reason!,
      };
}

/// A DID with its three separate statuses (provider, allocation, operational) and health.
class BzDid {
  final String id;
  final String number;
  final String? operator;
  final String? trunkRef;
  final String? country;
  final String? region;
  final String numberType;
  final BzDidCapabilities capabilities;
  final String providerStatus;
  final String allocationStatus;
  final String operationalStatus;
  final BzDidHealth health;
  final String sharing;
  final int? maxConcurrent;
  final int activeCalls;
  final BzDidMonthlyCost? monthlyCost;
  final BzDidAssignment? assignment;
  final BzDidReservation_? reservation;
  final String? quarantineUntil;
  final String? lastVerifiedAt;
  final String? lastSuccessAt;
  final String? channelPoolId;
  final Map<String, String> meta;
  final int version;
  final String updatedAt;

  const BzDid({
    required this.id,
    required this.number,
    this.operator,
    this.trunkRef,
    this.country,
    this.region,
    required this.numberType,
    required this.capabilities,
    required this.providerStatus,
    required this.allocationStatus,
    required this.operationalStatus,
    required this.health,
    required this.sharing,
    this.maxConcurrent,
    required this.activeCalls,
    this.monthlyCost,
    this.assignment,
    this.reservation,
    this.quarantineUntil,
    this.lastVerifiedAt,
    this.lastSuccessAt,
    this.channelPoolId,
    required this.meta,
    required this.version,
    required this.updatedAt,
  });

  factory BzDid.fromJson(Map<String, dynamic> json) => BzDid(
        id: json["id"] as String,
        number: json["number"] as String,
        operator: json["operator"] == null ? null : json["operator"] as String,
        trunkRef: json["trunkRef"] == null ? null : json["trunkRef"] as String,
        country: json["country"] == null ? null : json["country"] as String,
        region: json["region"] == null ? null : json["region"] as String,
        numberType: json["numberType"] as String,
        capabilities: BzDidCapabilities.fromJson(json["capabilities"] as Map<String, dynamic>),
        providerStatus: json["providerStatus"] as String,
        allocationStatus: json["allocationStatus"] as String,
        operationalStatus: json["operationalStatus"] as String,
        health: BzDidHealth.fromJson(json["health"] as Map<String, dynamic>),
        sharing: json["sharing"] as String,
        maxConcurrent: json["maxConcurrent"] == null ? null : (json["maxConcurrent"] as num).toInt(),
        activeCalls: (json["activeCalls"] as num).toInt(),
        monthlyCost: json["monthlyCost"] == null ? null : BzDidMonthlyCost.fromJson(json["monthlyCost"] as Map<String, dynamic>),
        assignment: json["assignment"] == null ? null : BzDidAssignment.fromJson(json["assignment"] as Map<String, dynamic>),
        reservation: json["reservation"] == null ? null : BzDidReservation_.fromJson(json["reservation"] as Map<String, dynamic>),
        quarantineUntil: json["quarantineUntil"] == null ? null : json["quarantineUntil"] as String,
        lastVerifiedAt: json["lastVerifiedAt"] == null ? null : json["lastVerifiedAt"] as String,
        lastSuccessAt: json["lastSuccessAt"] == null ? null : json["lastSuccessAt"] as String,
        channelPoolId: json["channelPoolId"] == null ? null : json["channelPoolId"] as String,
        meta: (json["meta"] as Map<String, dynamic>).map((k, v) => MapEntry(k, v as String)),
        version: (json["version"] as num).toInt(),
        updatedAt: json["updatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "number": number,
        if (operator != null) "operator": operator!,
        if (trunkRef != null) "trunkRef": trunkRef!,
        if (country != null) "country": country!,
        if (region != null) "region": region!,
        "numberType": numberType,
        "capabilities": capabilities.toJson(),
        "providerStatus": providerStatus,
        "allocationStatus": allocationStatus,
        "operationalStatus": operationalStatus,
        "health": health.toJson(),
        "sharing": sharing,
        if (maxConcurrent != null) "maxConcurrent": maxConcurrent!,
        "activeCalls": activeCalls,
        if (monthlyCost != null) "monthlyCost": monthlyCost!.toJson(),
        if (assignment != null) "assignment": assignment!.toJson(),
        if (reservation != null) "reservation": reservation!.toJson(),
        if (quarantineUntil != null) "quarantineUntil": quarantineUntil!,
        if (lastVerifiedAt != null) "lastVerifiedAt": lastVerifiedAt!,
        if (lastSuccessAt != null) "lastSuccessAt": lastSuccessAt!,
        if (channelPoolId != null) "channelPoolId": channelPoolId!,
        "meta": meta.map((k, v) => MapEntry(k, v)),
        "version": version,
        "updatedAt": updatedAt,
      };
}

class BzDidAssignment {
  final String? workstationId;
  final String? agencyId;
  final String? tenantId;
  final String? inboundVoiceAccountId;
  final String assignedAt;

  const BzDidAssignment({
    this.workstationId,
    this.agencyId,
    this.tenantId,
    this.inboundVoiceAccountId,
    required this.assignedAt,
  });

  factory BzDidAssignment.fromJson(Map<String, dynamic> json) => BzDidAssignment(
        workstationId: json["workstationId"] == null ? null : json["workstationId"] as String,
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        inboundVoiceAccountId: json["inboundVoiceAccountId"] == null ? null : json["inboundVoiceAccountId"] as String,
        assignedAt: json["assignedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (workstationId != null) "workstationId": workstationId!,
        if (agencyId != null) "agencyId": agencyId!,
        if (tenantId != null) "tenantId": tenantId!,
        if (inboundVoiceAccountId != null) "inboundVoiceAccountId": inboundVoiceAccountId!,
        "assignedAt": assignedAt,
      };
}

class BzDidCapabilities {
  final bool inbound;
  final bool outbound;
  final bool callerId;

  const BzDidCapabilities({
    required this.inbound,
    required this.outbound,
    required this.callerId,
  });

  factory BzDidCapabilities.fromJson(Map<String, dynamic> json) => BzDidCapabilities(
        inbound: json["inbound"] as bool,
        outbound: json["outbound"] as bool,
        callerId: json["callerId"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "inbound": inbound,
        "outbound": outbound,
        "callerId": callerId,
      };
}

class BzDidHealth {
  final String state;
  final String? failureClass;
  final String? failureReason;
  final String? since;

  const BzDidHealth({
    required this.state,
    this.failureClass,
    this.failureReason,
    this.since,
  });

  factory BzDidHealth.fromJson(Map<String, dynamic> json) => BzDidHealth(
        state: json["state"] as String,
        failureClass: json["failureClass"] == null ? null : json["failureClass"] as String,
        failureReason: json["failureReason"] == null ? null : json["failureReason"] as String,
        since: json["since"] == null ? null : json["since"] as String,
      );

  Map<String, dynamic> toJson() => {
        "state": state,
        if (failureClass != null) "failureClass": failureClass!,
        if (failureReason != null) "failureReason": failureReason!,
        if (since != null) "since": since!,
      };
}

/// Result of a DID verification. It does not place a call.
class BzDidHealthCheck {
  final String didId;
  final String number;
  final String at;
  final BzDidHealthCheckResult result;
  final String operationalStatus;
  final List<BzDidHealthCheckChecksItem> checks;

  const BzDidHealthCheck({
    required this.didId,
    required this.number,
    required this.at,
    required this.result,
    required this.operationalStatus,
    required this.checks,
  });

  factory BzDidHealthCheck.fromJson(Map<String, dynamic> json) => BzDidHealthCheck(
        didId: json["didId"] as String,
        number: json["number"] as String,
        at: json["at"] as String,
        result: BzDidHealthCheckResult.fromJson(json["result"] as Map<String, dynamic>),
        operationalStatus: json["operationalStatus"] as String,
        checks: (json["checks"] as List<dynamic>).map((e) => BzDidHealthCheckChecksItem.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "didId": didId,
        "number": number,
        "at": at,
        "result": result.toJson(),
        "operationalStatus": operationalStatus,
        "checks": checks.map((e) => e.toJson()).toList(),
      };
}

class BzDidHealthCheckChecksItem {
  final String name;
  final bool ok;
  final String detail;

  const BzDidHealthCheckChecksItem({
    required this.name,
    required this.ok,
    required this.detail,
  });

  factory BzDidHealthCheckChecksItem.fromJson(Map<String, dynamic> json) => BzDidHealthCheckChecksItem(
        name: json["name"] as String,
        ok: json["ok"] as bool,
        detail: json["detail"] as String,
      );

  Map<String, dynamic> toJson() => {
        "name": name,
        "ok": ok,
        "detail": detail,
      };
}

class BzDidHealthCheckResult {
  final String state;
  final String? failureClass;
  final String? failureReason;
  final String? since;

  const BzDidHealthCheckResult({
    required this.state,
    this.failureClass,
    this.failureReason,
    this.since,
  });

  factory BzDidHealthCheckResult.fromJson(Map<String, dynamic> json) => BzDidHealthCheckResult(
        state: json["state"] as String,
        failureClass: json["failureClass"] == null ? null : json["failureClass"] as String,
        failureReason: json["failureReason"] == null ? null : json["failureReason"] as String,
        since: json["since"] == null ? null : json["since"] as String,
      );

  Map<String, dynamic> toJson() => {
        "state": state,
        if (failureClass != null) "failureClass": failureClass!,
        if (failureReason != null) "failureReason": failureReason!,
        if (since != null) "since": since!,
      };
}

/// One assignment period of a DID within this application. Periods of other applications are never shown.
class BzDidHistoryEntry {
  final String id;
  final String number;
  final String? workstationId;
  final String? agencyId;
  final String startedAt;
  final String? endedAt;
  final String? endReason;
  final String? replaces;
  final String? replacedBy;

  const BzDidHistoryEntry({
    required this.id,
    required this.number,
    this.workstationId,
    this.agencyId,
    required this.startedAt,
    this.endedAt,
    this.endReason,
    this.replaces,
    this.replacedBy,
  });

  factory BzDidHistoryEntry.fromJson(Map<String, dynamic> json) => BzDidHistoryEntry(
        id: json["id"] as String,
        number: json["number"] as String,
        workstationId: json["workstationId"] == null ? null : json["workstationId"] as String,
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        startedAt: json["startedAt"] as String,
        endedAt: json["endedAt"] == null ? null : json["endedAt"] as String,
        endReason: json["endReason"] == null ? null : json["endReason"] as String,
        replaces: json["replaces"] == null ? null : json["replaces"] as String,
        replacedBy: json["replacedBy"] == null ? null : json["replacedBy"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "number": number,
        if (workstationId != null) "workstationId": workstationId!,
        if (agencyId != null) "agencyId": agencyId!,
        "startedAt": startedAt,
        if (endedAt != null) "endedAt": endedAt!,
        if (endReason != null) "endReason": endReason!,
        if (replaces != null) "replaces": replaces!,
        if (replacedBy != null) "replacedBy": replacedBy!,
      };
}

class BzDidMonthlyCost {
  final int amountMinor;
  final String currency;

  const BzDidMonthlyCost({
    required this.amountMinor,
    required this.currency,
  });

  factory BzDidMonthlyCost.fromJson(Map<String, dynamic> json) => BzDidMonthlyCost(
        amountMinor: (json["amountMinor"] as num).toInt(),
        currency: json["currency"] as String,
      );

  Map<String, dynamic> toJson() => {
        "amountMinor": amountMinor,
        "currency": currency,
      };
}

class BzDidReservation {
  final String id;
  final String didId;
  final String number;
  final String? workstationId;
  final String state;
  final String expiresAt;
  final String createdAt;

  const BzDidReservation({
    required this.id,
    required this.didId,
    required this.number,
    this.workstationId,
    required this.state,
    required this.expiresAt,
    required this.createdAt,
  });

  factory BzDidReservation.fromJson(Map<String, dynamic> json) => BzDidReservation(
        id: json["id"] as String,
        didId: json["didId"] as String,
        number: json["number"] as String,
        workstationId: json["workstationId"] == null ? null : json["workstationId"] as String,
        state: json["state"] as String,
        expiresAt: json["expiresAt"] as String,
        createdAt: json["createdAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "didId": didId,
        "number": number,
        if (workstationId != null) "workstationId": workstationId!,
        "state": state,
        "expiresAt": expiresAt,
        "createdAt": createdAt,
      };
}

class BzDidReservation_ {
  final String id;
  final String expiresAt;

  const BzDidReservation_({
    required this.id,
    required this.expiresAt,
  });

  factory BzDidReservation_.fromJson(Map<String, dynamic> json) => BzDidReservation_(
        id: json["id"] as String,
        expiresAt: json["expiresAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "expiresAt": expiresAt,
      };
}

class BzDidResult {
  final BzDid did;

  const BzDidResult({
    required this.did,
  });

  factory BzDidResult.fromJson(Map<String, dynamic> json) => BzDidResult(
        did: BzDid.fromJson(json["did"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "did": did.toJson(),
      };
}

/// Call counts, talk time and accrued rental of one DID in a day range (calls are limited to this application and, for a workstation-bound token, to its workstations).
class BzDidUsage {
  final String didId;
  final String number;
  final String from;
  final String to;
  final int activeCalls;
  final BzDidUsageCalls calls;
  final int rentalDays;
  final BzDidUsageMonthlyCost? monthlyCost;
  final BzDidUsageAccruedRental? accruedRental;

  const BzDidUsage({
    required this.didId,
    required this.number,
    required this.from,
    required this.to,
    required this.activeCalls,
    required this.calls,
    required this.rentalDays,
    this.monthlyCost,
    this.accruedRental,
  });

  factory BzDidUsage.fromJson(Map<String, dynamic> json) => BzDidUsage(
        didId: json["didId"] as String,
        number: json["number"] as String,
        from: json["from"] as String,
        to: json["to"] as String,
        activeCalls: (json["activeCalls"] as num).toInt(),
        calls: BzDidUsageCalls.fromJson(json["calls"] as Map<String, dynamic>),
        rentalDays: (json["rentalDays"] as num).toInt(),
        monthlyCost: json["monthlyCost"] == null ? null : BzDidUsageMonthlyCost.fromJson(json["monthlyCost"] as Map<String, dynamic>),
        accruedRental: json["accruedRental"] == null ? null : BzDidUsageAccruedRental.fromJson(json["accruedRental"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "didId": didId,
        "number": number,
        "from": from,
        "to": to,
        "activeCalls": activeCalls,
        "calls": calls.toJson(),
        "rentalDays": rentalDays,
        if (monthlyCost != null) "monthlyCost": monthlyCost!.toJson(),
        if (accruedRental != null) "accruedRental": accruedRental!.toJson(),
      };
}

class BzDidUsageAccruedRental {
  final int amountMinor;
  final String currency;

  const BzDidUsageAccruedRental({
    required this.amountMinor,
    required this.currency,
  });

  factory BzDidUsageAccruedRental.fromJson(Map<String, dynamic> json) => BzDidUsageAccruedRental(
        amountMinor: (json["amountMinor"] as num).toInt(),
        currency: json["currency"] as String,
      );

  Map<String, dynamic> toJson() => {
        "amountMinor": amountMinor,
        "currency": currency,
      };
}

class BzDidUsageCalls {
  final int inbound;
  final int outbound;
  final int answered;
  final int talkSeconds;

  const BzDidUsageCalls({
    required this.inbound,
    required this.outbound,
    required this.answered,
    required this.talkSeconds,
  });

  factory BzDidUsageCalls.fromJson(Map<String, dynamic> json) => BzDidUsageCalls(
        inbound: (json["inbound"] as num).toInt(),
        outbound: (json["outbound"] as num).toInt(),
        answered: (json["answered"] as num).toInt(),
        talkSeconds: (json["talkSeconds"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "inbound": inbound,
        "outbound": outbound,
        "answered": answered,
        "talkSeconds": talkSeconds,
      };
}

class BzDidUsageMonthlyCost {
  final int amountMinor;
  final String currency;

  const BzDidUsageMonthlyCost({
    required this.amountMinor,
    required this.currency,
  });

  factory BzDidUsageMonthlyCost.fromJson(Map<String, dynamic> json) => BzDidUsageMonthlyCost(
        amountMinor: (json["amountMinor"] as num).toInt(),
        currency: json["currency"] as String,
      );

  Map<String, dynamic> toJson() => {
        "amountMinor": amountMinor,
        "currency": currency,
      };
}

/// What the owner allows this application to manage by itself (all limits are set by the owner).
class BzEntitlements {
  final String applicationId;
  final String workstationManagement;
  final int maxWorkstations;
  final int maxAgencies;
  final bool didSelfService;
  final String didPool;
  final int maxDids;
  final List<String> allowedOperators;
  final List<String> allowedRegions;
  final bool channelSelfService;
  final int channelsTotal;
  final int channelsCommitted;
  final int aiSessionsTotal;
  final int translationSessionsTotal;
  final int conferenceLegsTotal;
  final int reservationTtlSeconds;
  final int quarantineDays;
  final String releaseActiveCalls;
  final bool allowCrossWorkstationInternalCalls;
  final List<String> webhookAllowedHosts;
  final bool webhookSelfService;
  final String docsAccess;
  final int version;
  final String? updatedAt;

  const BzEntitlements({
    required this.applicationId,
    required this.workstationManagement,
    required this.maxWorkstations,
    required this.maxAgencies,
    required this.didSelfService,
    required this.didPool,
    required this.maxDids,
    required this.allowedOperators,
    required this.allowedRegions,
    required this.channelSelfService,
    required this.channelsTotal,
    required this.channelsCommitted,
    required this.aiSessionsTotal,
    required this.translationSessionsTotal,
    required this.conferenceLegsTotal,
    required this.reservationTtlSeconds,
    required this.quarantineDays,
    required this.releaseActiveCalls,
    required this.allowCrossWorkstationInternalCalls,
    required this.webhookAllowedHosts,
    required this.webhookSelfService,
    required this.docsAccess,
    required this.version,
    this.updatedAt,
  });

  factory BzEntitlements.fromJson(Map<String, dynamic> json) => BzEntitlements(
        applicationId: json["applicationId"] as String,
        workstationManagement: json["workstationManagement"] as String,
        maxWorkstations: (json["maxWorkstations"] as num).toInt(),
        maxAgencies: (json["maxAgencies"] as num).toInt(),
        didSelfService: json["didSelfService"] as bool,
        didPool: json["didPool"] as String,
        maxDids: (json["maxDids"] as num).toInt(),
        allowedOperators: (json["allowedOperators"] as List<dynamic>).map((e) => e as String).toList(),
        allowedRegions: (json["allowedRegions"] as List<dynamic>).map((e) => e as String).toList(),
        channelSelfService: json["channelSelfService"] as bool,
        channelsTotal: (json["channelsTotal"] as num).toInt(),
        channelsCommitted: (json["channelsCommitted"] as num).toInt(),
        aiSessionsTotal: (json["aiSessionsTotal"] as num).toInt(),
        translationSessionsTotal: (json["translationSessionsTotal"] as num).toInt(),
        conferenceLegsTotal: (json["conferenceLegsTotal"] as num).toInt(),
        reservationTtlSeconds: (json["reservationTtlSeconds"] as num).toInt(),
        quarantineDays: (json["quarantineDays"] as num).toInt(),
        releaseActiveCalls: json["releaseActiveCalls"] as String,
        allowCrossWorkstationInternalCalls: json["allowCrossWorkstationInternalCalls"] as bool,
        webhookAllowedHosts: (json["webhookAllowedHosts"] as List<dynamic>).map((e) => e as String).toList(),
        webhookSelfService: json["webhookSelfService"] as bool,
        docsAccess: json["docsAccess"] as String,
        version: (json["version"] as num).toInt(),
        updatedAt: json["updatedAt"] == null ? null : json["updatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "applicationId": applicationId,
        "workstationManagement": workstationManagement,
        "maxWorkstations": maxWorkstations,
        "maxAgencies": maxAgencies,
        "didSelfService": didSelfService,
        "didPool": didPool,
        "maxDids": maxDids,
        "allowedOperators": allowedOperators.map((e) => e).toList(),
        "allowedRegions": allowedRegions.map((e) => e).toList(),
        "channelSelfService": channelSelfService,
        "channelsTotal": channelsTotal,
        "channelsCommitted": channelsCommitted,
        "aiSessionsTotal": aiSessionsTotal,
        "translationSessionsTotal": translationSessionsTotal,
        "conferenceLegsTotal": conferenceLegsTotal,
        "reservationTtlSeconds": reservationTtlSeconds,
        "quarantineDays": quarantineDays,
        "releaseActiveCalls": releaseActiveCalls,
        "allowCrossWorkstationInternalCalls": allowCrossWorkstationInternalCalls,
        "webhookAllowedHosts": webhookAllowedHosts.map((e) => e).toList(),
        "webhookSelfService": webhookSelfService,
        "docsAccess": docsAccess,
        "version": version,
        if (updatedAt != null) "updatedAt": updatedAt!,
      };
}

class BzGetDidHistoryResponse {
  final List<BzDidHistoryEntry> items;
  final String? nextCursor;

  const BzGetDidHistoryResponse({
    required this.items,
    this.nextCursor,
  });

  factory BzGetDidHistoryResponse.fromJson(Map<String, dynamic> json) => BzGetDidHistoryResponse(
        items: (json["items"] as List<dynamic>).map((e) => BzDidHistoryEntry.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class BzGetDidReplacementCandidatesResponse {
  final List<BzDid> items;

  const BzGetDidReplacementCandidatesResponse({
    required this.items,
  });

  factory BzGetDidReplacementCandidatesResponse.fromJson(Map<String, dynamic> json) => BzGetDidReplacementCandidatesResponse(
        items: (json["items"] as List<dynamic>).map((e) => BzDid.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
      };
}

/// Integration health as this server sees it: webhook delivery, sync lag, runtime reachability, bootstrap evidence.
class BzHealth {
  final String status;
  final String checkedAt;
  final BzHealthApplication application;
  final BzHealthWebhooks webhooks;
  final BzHealthSync sync;
  final BzHealthRuntime runtime;
  final BzHealthBootstrap bootstrap;
  final List<BzHealthIssuesItem> issues;

  const BzHealth({
    required this.status,
    required this.checkedAt,
    required this.application,
    required this.webhooks,
    required this.sync,
    required this.runtime,
    required this.bootstrap,
    required this.issues,
  });

  factory BzHealth.fromJson(Map<String, dynamic> json) => BzHealth(
        status: json["status"] as String,
        checkedAt: json["checkedAt"] as String,
        application: BzHealthApplication.fromJson(json["application"] as Map<String, dynamic>),
        webhooks: BzHealthWebhooks.fromJson(json["webhooks"] as Map<String, dynamic>),
        sync: BzHealthSync.fromJson(json["sync"] as Map<String, dynamic>),
        runtime: BzHealthRuntime.fromJson(json["runtime"] as Map<String, dynamic>),
        bootstrap: BzHealthBootstrap.fromJson(json["bootstrap"] as Map<String, dynamic>),
        issues: (json["issues"] as List<dynamic>).map((e) => BzHealthIssuesItem.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "status": status,
        "checkedAt": checkedAt,
        "application": application.toJson(),
        "webhooks": webhooks.toJson(),
        "sync": sync.toJson(),
        "runtime": runtime.toJson(),
        "bootstrap": bootstrap.toJson(),
        "issues": issues.map((e) => e.toJson()).toList(),
      };
}

class BzHealthApplication {
  final String status;
  final String? lastTokenAt;

  const BzHealthApplication({
    required this.status,
    this.lastTokenAt,
  });

  factory BzHealthApplication.fromJson(Map<String, dynamic> json) => BzHealthApplication(
        status: json["status"] as String,
        lastTokenAt: json["lastTokenAt"] == null ? null : json["lastTokenAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "status": status,
        if (lastTokenAt != null) "lastTokenAt": lastTokenAt!,
      };
}

class BzHealthBootstrap {
  final String? firstTokenAt;
  final String? firstCapabilitiesAt;
  final String? webhookVerifiedAt;
  final String? firstSnapshotAt;
  final String? activatedAt;

  const BzHealthBootstrap({
    this.firstTokenAt,
    this.firstCapabilitiesAt,
    this.webhookVerifiedAt,
    this.firstSnapshotAt,
    this.activatedAt,
  });

  factory BzHealthBootstrap.fromJson(Map<String, dynamic> json) => BzHealthBootstrap(
        firstTokenAt: json["firstTokenAt"] == null ? null : json["firstTokenAt"] as String,
        firstCapabilitiesAt: json["firstCapabilitiesAt"] == null ? null : json["firstCapabilitiesAt"] as String,
        webhookVerifiedAt: json["webhookVerifiedAt"] == null ? null : json["webhookVerifiedAt"] as String,
        firstSnapshotAt: json["firstSnapshotAt"] == null ? null : json["firstSnapshotAt"] as String,
        activatedAt: json["activatedAt"] == null ? null : json["activatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (firstTokenAt != null) "firstTokenAt": firstTokenAt!,
        if (firstCapabilitiesAt != null) "firstCapabilitiesAt": firstCapabilitiesAt!,
        if (webhookVerifiedAt != null) "webhookVerifiedAt": webhookVerifiedAt!,
        if (firstSnapshotAt != null) "firstSnapshotAt": firstSnapshotAt!,
        if (activatedAt != null) "activatedAt": activatedAt!,
      };
}

class BzHealthIssuesItem {
  final String code;
  final String message;

  const BzHealthIssuesItem({
    required this.code,
    required this.message,
  });

  factory BzHealthIssuesItem.fromJson(Map<String, dynamic> json) => BzHealthIssuesItem(
        code: json["code"] as String,
        message: json["message"] as String,
      );

  Map<String, dynamic> toJson() => {
        "code": code,
        "message": message,
      };
}

class BzHealthRuntime {
  final bool reachable;
  final String mode;

  const BzHealthRuntime({
    required this.reachable,
    required this.mode,
  });

  factory BzHealthRuntime.fromJson(Map<String, dynamic> json) => BzHealthRuntime(
        reachable: json["reachable"] as bool,
        mode: json["mode"] as String,
      );

  Map<String, dynamic> toJson() => {
        "reachable": reachable,
        "mode": mode,
      };
}

class BzHealthSync {
  final int latestSeq;
  final int? lastCursor;
  final int? lag;
  final String? lastChangesAt;
  final bool stale;

  const BzHealthSync({
    required this.latestSeq,
    this.lastCursor,
    this.lag,
    this.lastChangesAt,
    required this.stale,
  });

  factory BzHealthSync.fromJson(Map<String, dynamic> json) => BzHealthSync(
        latestSeq: (json["latestSeq"] as num).toInt(),
        lastCursor: json["lastCursor"] == null ? null : (json["lastCursor"] as num).toInt(),
        lag: json["lag"] == null ? null : (json["lag"] as num).toInt(),
        lastChangesAt: json["lastChangesAt"] == null ? null : json["lastChangesAt"] as String,
        stale: json["stale"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "latestSeq": latestSeq,
        if (lastCursor != null) "lastCursor": lastCursor!,
        if (lag != null) "lag": lag!,
        if (lastChangesAt != null) "lastChangesAt": lastChangesAt!,
        "stale": stale,
      };
}

class BzHealthWebhooks {
  final int endpoints;
  final int enabled;
  final int failing;
  final String? lastDeliveryAt;
  final int deadLast24h;

  const BzHealthWebhooks({
    required this.endpoints,
    required this.enabled,
    required this.failing,
    this.lastDeliveryAt,
    required this.deadLast24h,
  });

  factory BzHealthWebhooks.fromJson(Map<String, dynamic> json) => BzHealthWebhooks(
        endpoints: (json["endpoints"] as num).toInt(),
        enabled: (json["enabled"] as num).toInt(),
        failing: (json["failing"] as num).toInt(),
        lastDeliveryAt: json["lastDeliveryAt"] == null ? null : json["lastDeliveryAt"] as String,
        deadLast24h: (json["deadLast24h"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "endpoints": endpoints,
        "enabled": enabled,
        "failing": failing,
        if (lastDeliveryAt != null) "lastDeliveryAt": lastDeliveryAt!,
        "deadLast24h": deadLast24h,
      };
}

class BzListAgenciesResponse {
  final List<BzAgency> items;
  final String? nextCursor;

  const BzListAgenciesResponse({
    required this.items,
    this.nextCursor,
  });

  factory BzListAgenciesResponse.fromJson(Map<String, dynamic> json) => BzListAgenciesResponse(
        items: (json["items"] as List<dynamic>).map((e) => BzAgency.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class BzListAvailableDidsResponse {
  final List<BzDid> items;
  final String? nextCursor;

  const BzListAvailableDidsResponse({
    required this.items,
    this.nextCursor,
  });

  factory BzListAvailableDidsResponse.fromJson(Map<String, dynamic> json) => BzListAvailableDidsResponse(
        items: (json["items"] as List<dynamic>).map((e) => BzDid.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class BzListDidsResponse {
  final List<BzDid> items;
  final String? nextCursor;

  const BzListDidsResponse({
    required this.items,
    this.nextCursor,
  });

  factory BzListDidsResponse.fromJson(Map<String, dynamic> json) => BzListDidsResponse(
        items: (json["items"] as List<dynamic>).map((e) => BzDid.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class BzListInvalidDidsResponse {
  final List<BzDid> items;
  final String? nextCursor;

  const BzListInvalidDidsResponse({
    required this.items,
    this.nextCursor,
  });

  factory BzListInvalidDidsResponse.fromJson(Map<String, dynamic> json) => BzListInvalidDidsResponse(
        items: (json["items"] as List<dynamic>).map((e) => BzDid.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class BzListOperationsResponse {
  final List<BzOperation> items;
  final String? nextCursor;

  const BzListOperationsResponse({
    required this.items,
    this.nextCursor,
  });

  factory BzListOperationsResponse.fromJson(Map<String, dynamic> json) => BzListOperationsResponse(
        items: (json["items"] as List<dynamic>).map((e) => BzOperation.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class BzListSipEndpointsResponse {
  final List<BzSipEndpoint> items;
  final String? nextCursor;

  const BzListSipEndpointsResponse({
    required this.items,
    this.nextCursor,
  });

  factory BzListSipEndpointsResponse.fromJson(Map<String, dynamic> json) => BzListSipEndpointsResponse(
        items: (json["items"] as List<dynamic>).map((e) => BzSipEndpoint.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class BzListWebhookDeliveriesResponse {
  final List<BzWebhookDelivery> items;

  const BzListWebhookDeliveriesResponse({
    required this.items,
  });

  factory BzListWebhookDeliveriesResponse.fromJson(Map<String, dynamic> json) => BzListWebhookDeliveriesResponse(
        items: (json["items"] as List<dynamic>).map((e) => BzWebhookDelivery.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
      };
}

class BzListWebhooksResponse {
  final List<BzWebhook> items;

  const BzListWebhooksResponse({
    required this.items,
  });

  factory BzListWebhooksResponse.fromJson(Map<String, dynamic> json) => BzListWebhooksResponse(
        items: (json["items"] as List<dynamic>).map((e) => BzWebhook.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
      };
}

class BzListWhatsappSipAccountsResponse {
  final List<BzWhatsappSipAccount> items;
  final String? nextCursor;

  const BzListWhatsappSipAccountsResponse({
    required this.items,
    this.nextCursor,
  });

  factory BzListWhatsappSipAccountsResponse.fromJson(Map<String, dynamic> json) => BzListWhatsappSipAccountsResponse(
        items: (json["items"] as List<dynamic>).map((e) => BzWhatsappSipAccount.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class BzListWorkstationDidsResponse {
  final List<BzDid> items;
  final String? nextCursor;

  const BzListWorkstationDidsResponse({
    required this.items,
    this.nextCursor,
  });

  factory BzListWorkstationDidsResponse.fromJson(Map<String, dynamic> json) => BzListWorkstationDidsResponse(
        items: (json["items"] as List<dynamic>).map((e) => BzDid.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class BzListWorkstationsResponse {
  final List<BzWorkstation> items;
  final String? nextCursor;

  const BzListWorkstationsResponse({
    required this.items,
    this.nextCursor,
  });

  factory BzListWorkstationsResponse.fromJson(Map<String, dynamic> json) => BzListWorkstationsResponse(
        items: (json["items"] as List<dynamic>).map((e) => BzWorkstation.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

/// An asynchronous operation. `succeeded` only when the work is really done.
class BzOperation {
  final String id;
  final String kind;
  final String state;
  final BzOperationResource resource;
  final String? workstationId;
  final List<BzOperationStepsItem> steps;
  final Map<String, dynamic>? result;
  final BzOperationError? error;
  final String createdAt;
  final String updatedAt;

  const BzOperation({
    required this.id,
    required this.kind,
    required this.state,
    required this.resource,
    this.workstationId,
    required this.steps,
    this.result,
    this.error,
    required this.createdAt,
    required this.updatedAt,
  });

  factory BzOperation.fromJson(Map<String, dynamic> json) => BzOperation(
        id: json["id"] as String,
        kind: json["kind"] as String,
        state: json["state"] as String,
        resource: BzOperationResource.fromJson(json["resource"] as Map<String, dynamic>),
        workstationId: json["workstationId"] == null ? null : json["workstationId"] as String,
        steps: (json["steps"] as List<dynamic>).map((e) => BzOperationStepsItem.fromJson(e as Map<String, dynamic>)).toList(),
        result: json["result"] == null ? null : json["result"] as Map<String, dynamic>,
        error: json["error"] == null ? null : BzOperationError.fromJson(json["error"] as Map<String, dynamic>),
        createdAt: json["createdAt"] as String,
        updatedAt: json["updatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "kind": kind,
        "state": state,
        "resource": resource.toJson(),
        if (workstationId != null) "workstationId": workstationId!,
        "steps": steps.map((e) => e.toJson()).toList(),
        if (result != null) "result": result!,
        if (error != null) "error": error!.toJson(),
        "createdAt": createdAt,
        "updatedAt": updatedAt,
      };
}

class BzOperationAccepted {
  final BzOperation operation;

  const BzOperationAccepted({
    required this.operation,
  });

  factory BzOperationAccepted.fromJson(Map<String, dynamic> json) => BzOperationAccepted(
        operation: BzOperation.fromJson(json["operation"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "operation": operation.toJson(),
      };
}

class BzOperationError {
  final String code;
  final String message;

  const BzOperationError({
    required this.code,
    required this.message,
  });

  factory BzOperationError.fromJson(Map<String, dynamic> json) => BzOperationError(
        code: json["code"] as String,
        message: json["message"] as String,
      );

  Map<String, dynamic> toJson() => {
        "code": code,
        "message": message,
      };
}

class BzOperationResource {
  final String type_;
  final String id;

  const BzOperationResource({
    required this.type_,
    required this.id,
  });

  factory BzOperationResource.fromJson(Map<String, dynamic> json) => BzOperationResource(
        type_: json["type"] as String,
        id: json["id"] as String,
      );

  Map<String, dynamic> toJson() => {
        "type": type_,
        "id": id,
      };
}

class BzOperationStepsItem {
  final String name;
  final String state;
  final String at;
  final String? detail;

  const BzOperationStepsItem({
    required this.name,
    required this.state,
    required this.at,
    this.detail,
  });

  factory BzOperationStepsItem.fromJson(Map<String, dynamic> json) => BzOperationStepsItem(
        name: json["name"] as String,
        state: json["state"] as String,
        at: json["at"] as String,
        detail: json["detail"] == null ? null : json["detail"] as String,
      );

  Map<String, dynamic> toJson() => {
        "name": name,
        "state": state,
        "at": at,
        if (detail != null) "detail": detail!,
      };
}

class BzProvisionWhatsappSipRequest {
  final String workstationId;
  final String phoneNumberId;
  final String wabaId;
  final String businessNumber;

  const BzProvisionWhatsappSipRequest({
    required this.workstationId,
    required this.phoneNumberId,
    required this.wabaId,
    required this.businessNumber,
  });

  factory BzProvisionWhatsappSipRequest.fromJson(Map<String, dynamic> json) => BzProvisionWhatsappSipRequest(
        workstationId: json["workstationId"] as String,
        phoneNumberId: json["phoneNumberId"] as String,
        wabaId: json["wabaId"] as String,
        businessNumber: json["businessNumber"] as String,
      );

  Map<String, dynamic> toJson() => {
        "workstationId": workstationId,
        "phoneNumberId": phoneNumberId,
        "wabaId": wabaId,
        "businessNumber": businessNumber,
      };
}

class BzReactivateWorkstationRequest {
  final String? reason;

  const BzReactivateWorkstationRequest({
    this.reason,
  });

  factory BzReactivateWorkstationRequest.fromJson(Map<String, dynamic> json) => BzReactivateWorkstationRequest(
        reason: json["reason"] == null ? null : json["reason"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (reason != null) "reason": reason!,
      };
}

class BzRedeliverWebhookRequest {
  final String? eventId;
  final String? deadSince;

  const BzRedeliverWebhookRequest({
    this.eventId,
    this.deadSince,
  });

  factory BzRedeliverWebhookRequest.fromJson(Map<String, dynamic> json) => BzRedeliverWebhookRequest(
        eventId: json["eventId"] == null ? null : json["eventId"] as String,
        deadSince: json["deadSince"] == null ? null : json["deadSince"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (eventId != null) "eventId": eventId!,
        if (deadSince != null) "deadSince": deadSince!,
      };
}

class BzReleaseChannelsRequest {
  final String workstationId;
  final int? expectedVersion;

  const BzReleaseChannelsRequest({
    required this.workstationId,
    this.expectedVersion,
  });

  factory BzReleaseChannelsRequest.fromJson(Map<String, dynamic> json) => BzReleaseChannelsRequest(
        workstationId: json["workstationId"] as String,
        expectedVersion: json["expectedVersion"] == null ? null : (json["expectedVersion"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "workstationId": workstationId,
        if (expectedVersion != null) "expectedVersion": expectedVersion!,
      };
}

class BzReleaseDidRequest {
  final String? activeCalls;
  final String? reason;
  final int? expectedVersion;

  const BzReleaseDidRequest({
    this.activeCalls,
    this.reason,
    this.expectedVersion,
  });

  factory BzReleaseDidRequest.fromJson(Map<String, dynamic> json) => BzReleaseDidRequest(
        activeCalls: json["activeCalls"] == null ? null : json["activeCalls"] as String,
        reason: json["reason"] == null ? null : json["reason"] as String,
        expectedVersion: json["expectedVersion"] == null ? null : (json["expectedVersion"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        if (activeCalls != null) "activeCalls": activeCalls!,
        if (reason != null) "reason": reason!,
        if (expectedVersion != null) "expectedVersion": expectedVersion!,
      };
}

class BzReplaceDidRequest {
  final String? replacementDidId;
  final String? activeCalls;
  final String? reason;

  const BzReplaceDidRequest({
    this.replacementDidId,
    this.activeCalls,
    this.reason,
  });

  factory BzReplaceDidRequest.fromJson(Map<String, dynamic> json) => BzReplaceDidRequest(
        replacementDidId: json["replacementDidId"] == null ? null : json["replacementDidId"] as String,
        activeCalls: json["activeCalls"] == null ? null : json["activeCalls"] as String,
        reason: json["reason"] == null ? null : json["reason"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (replacementDidId != null) "replacementDidId": replacementDidId!,
        if (activeCalls != null) "activeCalls": activeCalls!,
        if (reason != null) "reason": reason!,
      };
}

class BzReserveDidRequest {
  final String? didId;
  final String? number;
  final String? workstationId;
  final int? ttlSeconds;

  const BzReserveDidRequest({
    this.didId,
    this.number,
    this.workstationId,
    this.ttlSeconds,
  });

  factory BzReserveDidRequest.fromJson(Map<String, dynamic> json) => BzReserveDidRequest(
        didId: json["didId"] == null ? null : json["didId"] as String,
        number: json["number"] == null ? null : json["number"] as String,
        workstationId: json["workstationId"] == null ? null : json["workstationId"] as String,
        ttlSeconds: json["ttlSeconds"] == null ? null : (json["ttlSeconds"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        if (didId != null) "didId": didId!,
        if (number != null) "number": number!,
        if (workstationId != null) "workstationId": workstationId!,
        if (ttlSeconds != null) "ttlSeconds": ttlSeconds!,
      };
}

/// Resource counts of one workstation, one agency or the application (spec §14).
class BzResourceCounts {
  final BzResourceCountsDid did;
  final BzResourceCountsChannels channels;
  final BzResourceCountsSipEndpoints sipEndpoints;
  final BzResourceCountsWhatsappCalling whatsappCalling;
  final BzResourceCountsAi ai;
  final BzResourceCountsTranslation translation;

  const BzResourceCounts({
    required this.did,
    required this.channels,
    required this.sipEndpoints,
    required this.whatsappCalling,
    required this.ai,
    required this.translation,
  });

  factory BzResourceCounts.fromJson(Map<String, dynamic> json) => BzResourceCounts(
        did: BzResourceCountsDid.fromJson(json["did"] as Map<String, dynamic>),
        channels: BzResourceCountsChannels.fromJson(json["channels"] as Map<String, dynamic>),
        sipEndpoints: BzResourceCountsSipEndpoints.fromJson(json["sipEndpoints"] as Map<String, dynamic>),
        whatsappCalling: BzResourceCountsWhatsappCalling.fromJson(json["whatsappCalling"] as Map<String, dynamic>),
        ai: BzResourceCountsAi.fromJson(json["ai"] as Map<String, dynamic>),
        translation: BzResourceCountsTranslation.fromJson(json["translation"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "did": did.toJson(),
        "channels": channels.toJson(),
        "sipEndpoints": sipEndpoints.toJson(),
        "whatsappCalling": whatsappCalling.toJson(),
        "ai": ai.toJson(),
        "translation": translation.toJson(),
      };
}

class BzResourceCountsAi {
  final int sessionLimit;
  final int activeSessions;

  const BzResourceCountsAi({
    required this.sessionLimit,
    required this.activeSessions,
  });

  factory BzResourceCountsAi.fromJson(Map<String, dynamic> json) => BzResourceCountsAi(
        sessionLimit: (json["sessionLimit"] as num).toInt(),
        activeSessions: (json["activeSessions"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "sessionLimit": sessionLimit,
        "activeSessions": activeSessions,
      };
}

class BzResourceCountsChannels {
  final int allocated;
  final int inUse;
  final int available;

  const BzResourceCountsChannels({
    required this.allocated,
    required this.inUse,
    required this.available,
  });

  factory BzResourceCountsChannels.fromJson(Map<String, dynamic> json) => BzResourceCountsChannels(
        allocated: (json["allocated"] as num).toInt(),
        inUse: (json["inUse"] as num).toInt(),
        available: (json["available"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "allocated": allocated,
        "inUse": inUse,
        "available": available,
      };
}

class BzResourceCountsDid {
  final int assigned;
  final int active;
  final int invalid;
  final int degraded;
  final int releasePending;

  const BzResourceCountsDid({
    required this.assigned,
    required this.active,
    required this.invalid,
    required this.degraded,
    required this.releasePending,
  });

  factory BzResourceCountsDid.fromJson(Map<String, dynamic> json) => BzResourceCountsDid(
        assigned: (json["assigned"] as num).toInt(),
        active: (json["active"] as num).toInt(),
        invalid: (json["invalid"] as num).toInt(),
        degraded: (json["degraded"] as num).toInt(),
        releasePending: (json["releasePending"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "assigned": assigned,
        "active": active,
        "invalid": invalid,
        "degraded": degraded,
        "releasePending": releasePending,
      };
}

class BzResourceCountsSipEndpoints {
  final int allocated;
  final int? online;

  const BzResourceCountsSipEndpoints({
    required this.allocated,
    this.online,
  });

  factory BzResourceCountsSipEndpoints.fromJson(Map<String, dynamic> json) => BzResourceCountsSipEndpoints(
        allocated: (json["allocated"] as num).toInt(),
        online: json["online"] == null ? null : (json["online"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "allocated": allocated,
        if (online != null) "online": online!,
      };
}

class BzResourceCountsTranslation {
  final int sessionLimit;
  final int activeSessions;

  const BzResourceCountsTranslation({
    required this.sessionLimit,
    required this.activeSessions,
  });

  factory BzResourceCountsTranslation.fromJson(Map<String, dynamic> json) => BzResourceCountsTranslation(
        sessionLimit: (json["sessionLimit"] as num).toInt(),
        activeSessions: (json["activeSessions"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "sessionLimit": sessionLimit,
        "activeSessions": activeSessions,
      };
}

class BzResourceCountsWhatsappCalling {
  final int accounts;
  final int active;

  const BzResourceCountsWhatsappCalling({
    required this.accounts,
    required this.active,
  });

  factory BzResourceCountsWhatsappCalling.fromJson(Map<String, dynamic> json) => BzResourceCountsWhatsappCalling(
        accounts: (json["accounts"] as num).toInt(),
        active: (json["active"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "accounts": accounts,
        "active": active,
      };
}

/// Application-level (or agency-level) resource dashboard.
class BzResources {
  final String applicationId;
  final String? agencyId;
  final String at;
  final BzResourcesWorkstations workstations;
  final BzResourcesCapacity capacity;
  final BzResourceCounts resources;

  const BzResources({
    required this.applicationId,
    this.agencyId,
    required this.at,
    required this.workstations,
    required this.capacity,
    required this.resources,
  });

  factory BzResources.fromJson(Map<String, dynamic> json) => BzResources(
        applicationId: json["applicationId"] as String,
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        at: json["at"] as String,
        workstations: BzResourcesWorkstations.fromJson(json["workstations"] as Map<String, dynamic>),
        capacity: BzResourcesCapacity.fromJson(json["capacity"] as Map<String, dynamic>),
        resources: BzResourceCounts.fromJson(json["resources"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "applicationId": applicationId,
        if (agencyId != null) "agencyId": agencyId!,
        "at": at,
        "workstations": workstations.toJson(),
        "capacity": capacity.toJson(),
        "resources": resources.toJson(),
      };
}

class BzResourcesCapacity {
  final int channelsTotal;
  final int channelsCommitted;
  final int maxDids;
  final int didsAssigned;

  const BzResourcesCapacity({
    required this.channelsTotal,
    required this.channelsCommitted,
    required this.maxDids,
    required this.didsAssigned,
  });

  factory BzResourcesCapacity.fromJson(Map<String, dynamic> json) => BzResourcesCapacity(
        channelsTotal: (json["channelsTotal"] as num).toInt(),
        channelsCommitted: (json["channelsCommitted"] as num).toInt(),
        maxDids: (json["maxDids"] as num).toInt(),
        didsAssigned: (json["didsAssigned"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "channelsTotal": channelsTotal,
        "channelsCommitted": channelsCommitted,
        "maxDids": maxDids,
        "didsAssigned": didsAssigned,
      };
}

class BzResourcesWorkstations {
  final int total;
  final int active;
  final int suspended;
  final int archived;
  final int decommissioned;

  const BzResourcesWorkstations({
    required this.total,
    required this.active,
    required this.suspended,
    required this.archived,
    required this.decommissioned,
  });

  factory BzResourcesWorkstations.fromJson(Map<String, dynamic> json) => BzResourcesWorkstations(
        total: (json["total"] as num).toInt(),
        active: (json["active"] as num).toInt(),
        suspended: (json["suspended"] as num).toInt(),
        archived: (json["archived"] as num).toInt(),
        decommissioned: (json["decommissioned"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "total": total,
        "active": active,
        "suspended": suspended,
        "archived": archived,
        "decommissioned": decommissioned,
      };
}

class BzRevokeSipEndpointRequest {
  final String? reason;

  const BzRevokeSipEndpointRequest({
    this.reason,
  });

  factory BzRevokeSipEndpointRequest.fromJson(Map<String, dynamic> json) => BzRevokeSipEndpointRequest(
        reason: json["reason"] == null ? null : json["reason"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (reason != null) "reason": reason!,
      };
}

class BzSetWorkstationChannelsRequest {
  final String? mode;
  final int channels;
  final int? burst;
  final int? inboundMax;
  final int? outboundMax;
  final int? cps;
  final int? maxCallDurationSec;
  final int? dailyMinutes;
  final int? monthlyMinutes;
  final int? aiSessions;
  final int? translationSessions;
  final int? conferenceLegs;
  final int? aiBudgetMinor;
  final int? expectedVersion;

  const BzSetWorkstationChannelsRequest({
    this.mode,
    required this.channels,
    this.burst,
    this.inboundMax,
    this.outboundMax,
    this.cps,
    this.maxCallDurationSec,
    this.dailyMinutes,
    this.monthlyMinutes,
    this.aiSessions,
    this.translationSessions,
    this.conferenceLegs,
    this.aiBudgetMinor,
    this.expectedVersion,
  });

  factory BzSetWorkstationChannelsRequest.fromJson(Map<String, dynamic> json) => BzSetWorkstationChannelsRequest(
        mode: json["mode"] == null ? null : json["mode"] as String,
        channels: (json["channels"] as num).toInt(),
        burst: json["burst"] == null ? null : (json["burst"] as num).toInt(),
        inboundMax: json["inboundMax"] == null ? null : (json["inboundMax"] as num).toInt(),
        outboundMax: json["outboundMax"] == null ? null : (json["outboundMax"] as num).toInt(),
        cps: json["cps"] == null ? null : (json["cps"] as num).toInt(),
        maxCallDurationSec: json["maxCallDurationSec"] == null ? null : (json["maxCallDurationSec"] as num).toInt(),
        dailyMinutes: json["dailyMinutes"] == null ? null : (json["dailyMinutes"] as num).toInt(),
        monthlyMinutes: json["monthlyMinutes"] == null ? null : (json["monthlyMinutes"] as num).toInt(),
        aiSessions: json["aiSessions"] == null ? null : (json["aiSessions"] as num).toInt(),
        translationSessions: json["translationSessions"] == null ? null : (json["translationSessions"] as num).toInt(),
        conferenceLegs: json["conferenceLegs"] == null ? null : (json["conferenceLegs"] as num).toInt(),
        aiBudgetMinor: json["aiBudgetMinor"] == null ? null : (json["aiBudgetMinor"] as num).toInt(),
        expectedVersion: json["expectedVersion"] == null ? null : (json["expectedVersion"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        if (mode != null) "mode": mode!,
        "channels": channels,
        if (burst != null) "burst": burst!,
        if (inboundMax != null) "inboundMax": inboundMax!,
        if (outboundMax != null) "outboundMax": outboundMax!,
        if (cps != null) "cps": cps!,
        if (maxCallDurationSec != null) "maxCallDurationSec": maxCallDurationSec!,
        if (dailyMinutes != null) "dailyMinutes": dailyMinutes!,
        if (monthlyMinutes != null) "monthlyMinutes": monthlyMinutes!,
        if (aiSessions != null) "aiSessions": aiSessions!,
        if (translationSessions != null) "translationSessions": translationSessions!,
        if (conferenceLegs != null) "conferenceLegs": conferenceLegs!,
        if (aiBudgetMinor != null) "aiBudgetMinor": aiBudgetMinor!,
        if (expectedVersion != null) "expectedVersion": expectedVersion!,
      };
}

/// A SIP/WebRTC endpoint of a workstation (a voice account).
class BzSipEndpoint {
  final String id;
  final String? workstationId;
  final String tenantId;
  final String displayName;
  final String? externalRef;
  final String state;
  final bool enabled;
  final bool credentialsPending;
  final bool? registered;
  final BzSipEndpointSip sip;
  final bool webrtc;
  final String dtmfMode;
  final String incomingMode;
  final BzSipEndpointOutbound? outbound;
  final String createdAt;
  final String updatedAt;

  const BzSipEndpoint({
    required this.id,
    this.workstationId,
    required this.tenantId,
    required this.displayName,
    this.externalRef,
    required this.state,
    required this.enabled,
    required this.credentialsPending,
    this.registered,
    required this.sip,
    required this.webrtc,
    required this.dtmfMode,
    required this.incomingMode,
    this.outbound,
    required this.createdAt,
    required this.updatedAt,
  });

  factory BzSipEndpoint.fromJson(Map<String, dynamic> json) => BzSipEndpoint(
        id: json["id"] as String,
        workstationId: json["workstationId"] == null ? null : json["workstationId"] as String,
        tenantId: json["tenantId"] as String,
        displayName: json["displayName"] as String,
        externalRef: json["externalRef"] == null ? null : json["externalRef"] as String,
        state: json["state"] as String,
        enabled: json["enabled"] as bool,
        credentialsPending: json["credentialsPending"] as bool,
        registered: json["registered"] == null ? null : json["registered"] as bool,
        sip: BzSipEndpointSip.fromJson(json["sip"] as Map<String, dynamic>),
        webrtc: json["webrtc"] as bool,
        dtmfMode: json["dtmfMode"] as String,
        incomingMode: json["incomingMode"] as String,
        outbound: json["outbound"] == null ? null : BzSipEndpointOutbound.fromJson(json["outbound"] as Map<String, dynamic>),
        createdAt: json["createdAt"] as String,
        updatedAt: json["updatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        if (workstationId != null) "workstationId": workstationId!,
        "tenantId": tenantId,
        "displayName": displayName,
        if (externalRef != null) "externalRef": externalRef!,
        "state": state,
        "enabled": enabled,
        "credentialsPending": credentialsPending,
        if (registered != null) "registered": registered!,
        "sip": sip.toJson(),
        "webrtc": webrtc,
        "dtmfMode": dtmfMode,
        "incomingMode": incomingMode,
        if (outbound != null) "outbound": outbound!.toJson(),
        "createdAt": createdAt,
        "updatedAt": updatedAt,
      };
}

/// The password is shown once. A replayed idempotent response shows it as null.
class BzSipEndpointCredentials {
  final BzSipEndpoint endpoint;
  final BzSipEndpointCredentialsSip sip;
  final String notice;

  const BzSipEndpointCredentials({
    required this.endpoint,
    required this.sip,
    required this.notice,
  });

  factory BzSipEndpointCredentials.fromJson(Map<String, dynamic> json) => BzSipEndpointCredentials(
        endpoint: BzSipEndpoint.fromJson(json["endpoint"] as Map<String, dynamic>),
        sip: BzSipEndpointCredentialsSip.fromJson(json["sip"] as Map<String, dynamic>),
        notice: json["notice"] as String,
      );

  Map<String, dynamic> toJson() => {
        "endpoint": endpoint.toJson(),
        "sip": sip.toJson(),
        "notice": notice,
      };
}

class BzSipEndpointCredentialsSip {
  final String username;
  final String? password;
  final String? domain;
  final int port;
  final List<String> transports;
  final String? wssUrl;

  const BzSipEndpointCredentialsSip({
    required this.username,
    this.password,
    this.domain,
    required this.port,
    required this.transports,
    this.wssUrl,
  });

  factory BzSipEndpointCredentialsSip.fromJson(Map<String, dynamic> json) => BzSipEndpointCredentialsSip(
        username: json["username"] as String,
        password: json["password"] == null ? null : json["password"] as String,
        domain: json["domain"] == null ? null : json["domain"] as String,
        port: (json["port"] as num).toInt(),
        transports: (json["transports"] as List<dynamic>).map((e) => e as String).toList(),
        wssUrl: json["wssUrl"] == null ? null : json["wssUrl"] as String,
      );

  Map<String, dynamic> toJson() => {
        "username": username,
        if (password != null) "password": password!,
        if (domain != null) "domain": domain!,
        "port": port,
        "transports": transports.map((e) => e).toList(),
        if (wssUrl != null) "wssUrl": wssUrl!,
      };
}

class BzSipEndpointOutbound {
  final String? callerIdDidId;
  final String? callerId;
  final List<String> allowedPrefixes;

  const BzSipEndpointOutbound({
    this.callerIdDidId,
    this.callerId,
    required this.allowedPrefixes,
  });

  factory BzSipEndpointOutbound.fromJson(Map<String, dynamic> json) => BzSipEndpointOutbound(
        callerIdDidId: json["callerIdDidId"] == null ? null : json["callerIdDidId"] as String,
        callerId: json["callerId"] == null ? null : json["callerId"] as String,
        allowedPrefixes: (json["allowedPrefixes"] as List<dynamic>).map((e) => e as String).toList(),
      );

  Map<String, dynamic> toJson() => {
        if (callerIdDidId != null) "callerIdDidId": callerIdDidId!,
        if (callerId != null) "callerId": callerId!,
        "allowedPrefixes": allowedPrefixes.map((e) => e).toList(),
      };
}

class BzSipEndpointSip {
  final String username;
  final String extension;

  const BzSipEndpointSip({
    required this.username,
    required this.extension,
  });

  factory BzSipEndpointSip.fromJson(Map<String, dynamic> json) => BzSipEndpointSip(
        username: json["username"] as String,
        extension: json["extension"] as String,
      );

  Map<String, dynamic> toJson() => {
        "username": username,
        "extension": extension,
      };
}

class BzSnapshot {
  final String resource;
  final List<Map<String, dynamic>> items;
  final String? nextCursor;
  final String snapshotCursor;

  const BzSnapshot({
    required this.resource,
    required this.items,
    this.nextCursor,
    required this.snapshotCursor,
  });

  factory BzSnapshot.fromJson(Map<String, dynamic> json) => BzSnapshot(
        resource: json["resource"] as String,
        items: (json["items"] as List<dynamic>).map((e) => e as Map<String, dynamic>).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
        snapshotCursor: json["snapshotCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "resource": resource,
        "items": items.map((e) => e).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
        "snapshotCursor": snapshotCursor,
      };
}

class BzSuspendWorkstationRequest {
  final bool? endActiveCalls;
  final String? reason;

  const BzSuspendWorkstationRequest({
    this.endActiveCalls,
    this.reason,
  });

  factory BzSuspendWorkstationRequest.fromJson(Map<String, dynamic> json) => BzSuspendWorkstationRequest(
        endActiveCalls: json["endActiveCalls"] == null ? null : json["endActiveCalls"] as bool,
        reason: json["reason"] == null ? null : json["reason"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (endActiveCalls != null) "endActiveCalls": endActiveCalls!,
        if (reason != null) "reason": reason!,
      };
}

class BzSyncResyncRequest {
  final List<String>? resources;
  final String? reason;

  const BzSyncResyncRequest({
    this.resources,
    this.reason,
  });

  factory BzSyncResyncRequest.fromJson(Map<String, dynamic> json) => BzSyncResyncRequest(
        resources: json["resources"] == null ? null : (json["resources"] as List<dynamic>).map((e) => e as String).toList(),
        reason: json["reason"] == null ? null : json["reason"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (resources != null) "resources": resources!.map((e) => e).toList(),
        if (reason != null) "reason": reason!,
      };
}

class BzSyncStatus {
  final String applicationId;
  final int latestSeq;
  final int? lastCursor;
  final int? lag;
  final String? lastChangesAt;
  final String? lastSnapshotAt;
  final bool stale;
  final int retentionDays;
  final BzSyncStatusLastReconcile? lastReconcile;

  const BzSyncStatus({
    required this.applicationId,
    required this.latestSeq,
    this.lastCursor,
    this.lag,
    this.lastChangesAt,
    this.lastSnapshotAt,
    required this.stale,
    required this.retentionDays,
    this.lastReconcile,
  });

  factory BzSyncStatus.fromJson(Map<String, dynamic> json) => BzSyncStatus(
        applicationId: json["applicationId"] as String,
        latestSeq: (json["latestSeq"] as num).toInt(),
        lastCursor: json["lastCursor"] == null ? null : (json["lastCursor"] as num).toInt(),
        lag: json["lag"] == null ? null : (json["lag"] as num).toInt(),
        lastChangesAt: json["lastChangesAt"] == null ? null : json["lastChangesAt"] as String,
        lastSnapshotAt: json["lastSnapshotAt"] == null ? null : json["lastSnapshotAt"] as String,
        stale: json["stale"] as bool,
        retentionDays: (json["retentionDays"] as num).toInt(),
        lastReconcile: json["lastReconcile"] == null ? null : BzSyncStatusLastReconcile.fromJson(json["lastReconcile"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "applicationId": applicationId,
        "latestSeq": latestSeq,
        if (lastCursor != null) "lastCursor": lastCursor!,
        if (lag != null) "lag": lag!,
        if (lastChangesAt != null) "lastChangesAt": lastChangesAt!,
        if (lastSnapshotAt != null) "lastSnapshotAt": lastSnapshotAt!,
        "stale": stale,
        "retentionDays": retentionDays,
        if (lastReconcile != null) "lastReconcile": lastReconcile!.toJson(),
      };
}

class BzSyncStatusLastReconcile {
  final String at;
  final String result;
  final String? detail;

  const BzSyncStatusLastReconcile({
    required this.at,
    required this.result,
    this.detail,
  });

  factory BzSyncStatusLastReconcile.fromJson(Map<String, dynamic> json) => BzSyncStatusLastReconcile(
        at: json["at"] as String,
        result: json["result"] as String,
        detail: json["detail"] == null ? null : json["detail"] as String,
      );

  Map<String, dynamic> toJson() => {
        "at": at,
        "result": result,
        if (detail != null) "detail": detail!,
      };
}

class BzTransferDidRequest {
  final String toWorkstationId;
  final String? activeCalls;
  final int? expectedVersion;

  const BzTransferDidRequest({
    required this.toWorkstationId,
    this.activeCalls,
    this.expectedVersion,
  });

  factory BzTransferDidRequest.fromJson(Map<String, dynamic> json) => BzTransferDidRequest(
        toWorkstationId: json["toWorkstationId"] as String,
        activeCalls: json["activeCalls"] == null ? null : json["activeCalls"] as String,
        expectedVersion: json["expectedVersion"] == null ? null : (json["expectedVersion"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "toWorkstationId": toWorkstationId,
        if (activeCalls != null) "activeCalls": activeCalls!,
        if (expectedVersion != null) "expectedVersion": expectedVersion!,
      };
}

class BzUpdateWorkstationRequest {
  final int? expectedVersion;
  final String? displayName;
  final String? agencyName;
  final String? externalTenantId;
  final String? subscriptionId;
  final List<String>? services;
  final Map<String, String>? metadata;
  final String? defaultIncomingDidId;
  final String? defaultOutgoingDidId;
  final String? voiceAccountId;

  const BzUpdateWorkstationRequest({
    this.expectedVersion,
    this.displayName,
    this.agencyName,
    this.externalTenantId,
    this.subscriptionId,
    this.services,
    this.metadata,
    this.defaultIncomingDidId,
    this.defaultOutgoingDidId,
    this.voiceAccountId,
  });

  factory BzUpdateWorkstationRequest.fromJson(Map<String, dynamic> json) => BzUpdateWorkstationRequest(
        expectedVersion: json["expectedVersion"] == null ? null : (json["expectedVersion"] as num).toInt(),
        displayName: json["displayName"] == null ? null : json["displayName"] as String,
        agencyName: json["agencyName"] == null ? null : json["agencyName"] as String,
        externalTenantId: json["externalTenantId"] == null ? null : json["externalTenantId"] as String,
        subscriptionId: json["subscriptionId"] == null ? null : json["subscriptionId"] as String,
        services: json["services"] == null ? null : (json["services"] as List<dynamic>).map((e) => e as String).toList(),
        metadata: json["metadata"] == null ? null : (json["metadata"] as Map<String, dynamic>).map((k, v) => MapEntry(k, v as String)),
        defaultIncomingDidId: json["defaultIncomingDidId"] == null ? null : json["defaultIncomingDidId"] as String,
        defaultOutgoingDidId: json["defaultOutgoingDidId"] == null ? null : json["defaultOutgoingDidId"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (expectedVersion != null) "expectedVersion": expectedVersion!,
        if (displayName != null) "displayName": displayName!,
        if (agencyName != null) "agencyName": agencyName!,
        if (externalTenantId != null) "externalTenantId": externalTenantId!,
        if (subscriptionId != null) "subscriptionId": subscriptionId!,
        if (services != null) "services": services!.map((e) => e).toList(),
        if (metadata != null) "metadata": metadata!.map((k, v) => MapEntry(k, v)),
        if (defaultIncomingDidId != null) "defaultIncomingDidId": defaultIncomingDidId!,
        if (defaultOutgoingDidId != null) "defaultOutgoingDidId": defaultOutgoingDidId!,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
      };
}

/// Infrastructure usage of a period per application, agency or workstation (spec §32). Quantities only, no prices: Bizenly applies its own pricing.
class BzUsageReport {
  final String applicationId;
  final String from;
  final String to;
  final String? period;
  final String groupBy;
  final String bucket;
  final String generatedAt;
  final bool truncated;
  final List<BzUsageReportRowsItem> rows;
  final BzUsageReportTotals totals;

  const BzUsageReport({
    required this.applicationId,
    required this.from,
    required this.to,
    this.period,
    required this.groupBy,
    required this.bucket,
    required this.generatedAt,
    required this.truncated,
    required this.rows,
    required this.totals,
  });

  factory BzUsageReport.fromJson(Map<String, dynamic> json) => BzUsageReport(
        applicationId: json["applicationId"] as String,
        from: json["from"] as String,
        to: json["to"] as String,
        period: json["period"] == null ? null : json["period"] as String,
        groupBy: json["groupBy"] as String,
        bucket: json["bucket"] as String,
        generatedAt: json["generatedAt"] as String,
        truncated: json["truncated"] as bool,
        rows: (json["rows"] as List<dynamic>).map((e) => BzUsageReportRowsItem.fromJson(e as Map<String, dynamic>)).toList(),
        totals: BzUsageReportTotals.fromJson(json["totals"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "applicationId": applicationId,
        "from": from,
        "to": to,
        if (period != null) "period": period!,
        "groupBy": groupBy,
        "bucket": bucket,
        "generatedAt": generatedAt,
        "truncated": truncated,
        "rows": rows.map((e) => e.toJson()).toList(),
        "totals": totals.toJson(),
      };
}

class BzUsageReportRowsItem {
  final String? workstationId;
  final String? agencyId;
  final String? bucket;
  final BzUsageReportRowsItemUsage usage;

  const BzUsageReportRowsItem({
    this.workstationId,
    this.agencyId,
    this.bucket,
    required this.usage,
  });

  factory BzUsageReportRowsItem.fromJson(Map<String, dynamic> json) => BzUsageReportRowsItem(
        workstationId: json["workstationId"] == null ? null : json["workstationId"] as String,
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        bucket: json["bucket"] == null ? null : json["bucket"] as String,
        usage: BzUsageReportRowsItemUsage.fromJson(json["usage"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        if (workstationId != null) "workstationId": workstationId!,
        if (agencyId != null) "agencyId": agencyId!,
        if (bucket != null) "bucket": bucket!,
        "usage": usage.toJson(),
      };
}

class BzUsageReportRowsItemUsage {
  final BzUsageReportRowsItemUsageDid did;
  final BzUsageReportRowsItemUsageChannels channels;
  final BzUsageReportRowsItemUsageCalls calls;
  final List<BzUsageReportRowsItemUsageOperatorsItem> operators;
  final BzUsageReportRowsItemUsageWhatsappCalling whatsappCalling;
  final BzUsageReportRowsItemUsageAi ai;
  final BzUsageReportRowsItemUsageTranslation translation;
  final BzUsageReportRowsItemUsageRecording recording;
  final BzUsageReportRowsItemUsageConference conference;

  const BzUsageReportRowsItemUsage({
    required this.did,
    required this.channels,
    required this.calls,
    required this.operators,
    required this.whatsappCalling,
    required this.ai,
    required this.translation,
    required this.recording,
    required this.conference,
  });

  factory BzUsageReportRowsItemUsage.fromJson(Map<String, dynamic> json) => BzUsageReportRowsItemUsage(
        did: BzUsageReportRowsItemUsageDid.fromJson(json["did"] as Map<String, dynamic>),
        channels: BzUsageReportRowsItemUsageChannels.fromJson(json["channels"] as Map<String, dynamic>),
        calls: BzUsageReportRowsItemUsageCalls.fromJson(json["calls"] as Map<String, dynamic>),
        operators: (json["operators"] as List<dynamic>).map((e) => BzUsageReportRowsItemUsageOperatorsItem.fromJson(e as Map<String, dynamic>)).toList(),
        whatsappCalling: BzUsageReportRowsItemUsageWhatsappCalling.fromJson(json["whatsappCalling"] as Map<String, dynamic>),
        ai: BzUsageReportRowsItemUsageAi.fromJson(json["ai"] as Map<String, dynamic>),
        translation: BzUsageReportRowsItemUsageTranslation.fromJson(json["translation"] as Map<String, dynamic>),
        recording: BzUsageReportRowsItemUsageRecording.fromJson(json["recording"] as Map<String, dynamic>),
        conference: BzUsageReportRowsItemUsageConference.fromJson(json["conference"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "did": did.toJson(),
        "channels": channels.toJson(),
        "calls": calls.toJson(),
        "operators": operators.map((e) => e.toJson()).toList(),
        "whatsappCalling": whatsappCalling.toJson(),
        "ai": ai.toJson(),
        "translation": translation.toJson(),
        "recording": recording.toJson(),
        "conference": conference.toJson(),
      };
}

class BzUsageReportRowsItemUsageAi {
  final int sessions;
  final num audioInMs;
  final num audioOutMs;
  final num inputTokens;
  final num outputTokens;
  final num ttsChars;
  final num sttMs;

  const BzUsageReportRowsItemUsageAi({
    required this.sessions,
    required this.audioInMs,
    required this.audioOutMs,
    required this.inputTokens,
    required this.outputTokens,
    required this.ttsChars,
    required this.sttMs,
  });

  factory BzUsageReportRowsItemUsageAi.fromJson(Map<String, dynamic> json) => BzUsageReportRowsItemUsageAi(
        sessions: (json["sessions"] as num).toInt(),
        audioInMs: json["audioInMs"] as num,
        audioOutMs: json["audioOutMs"] as num,
        inputTokens: json["inputTokens"] as num,
        outputTokens: json["outputTokens"] as num,
        ttsChars: json["ttsChars"] as num,
        sttMs: json["sttMs"] as num,
      );

  Map<String, dynamic> toJson() => {
        "sessions": sessions,
        "audioInMs": audioInMs,
        "audioOutMs": audioOutMs,
        "inputTokens": inputTokens,
        "outputTokens": outputTokens,
        "ttsChars": ttsChars,
        "sttMs": sttMs,
      };
}

class BzUsageReportRowsItemUsageCalls {
  final BzUsageReportRowsItemUsageCallsInbound inbound;
  final BzUsageReportRowsItemUsageCallsOutbound outbound;
  final BzUsageReportRowsItemUsageCallsInternal internal;

  const BzUsageReportRowsItemUsageCalls({
    required this.inbound,
    required this.outbound,
    required this.internal,
  });

  factory BzUsageReportRowsItemUsageCalls.fromJson(Map<String, dynamic> json) => BzUsageReportRowsItemUsageCalls(
        inbound: BzUsageReportRowsItemUsageCallsInbound.fromJson(json["inbound"] as Map<String, dynamic>),
        outbound: BzUsageReportRowsItemUsageCallsOutbound.fromJson(json["outbound"] as Map<String, dynamic>),
        internal: BzUsageReportRowsItemUsageCallsInternal.fromJson(json["internal"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "inbound": inbound.toJson(),
        "outbound": outbound.toJson(),
        "internal": internal.toJson(),
      };
}

class BzUsageReportRowsItemUsageCallsInbound {
  final int calls;
  final int answered;
  final int talkSeconds;
  final int billableSeconds;
  final num billableMinutes;

  const BzUsageReportRowsItemUsageCallsInbound({
    required this.calls,
    required this.answered,
    required this.talkSeconds,
    required this.billableSeconds,
    required this.billableMinutes,
  });

  factory BzUsageReportRowsItemUsageCallsInbound.fromJson(Map<String, dynamic> json) => BzUsageReportRowsItemUsageCallsInbound(
        calls: (json["calls"] as num).toInt(),
        answered: (json["answered"] as num).toInt(),
        talkSeconds: (json["talkSeconds"] as num).toInt(),
        billableSeconds: (json["billableSeconds"] as num).toInt(),
        billableMinutes: json["billableMinutes"] as num,
      );

  Map<String, dynamic> toJson() => {
        "calls": calls,
        "answered": answered,
        "talkSeconds": talkSeconds,
        "billableSeconds": billableSeconds,
        "billableMinutes": billableMinutes,
      };
}

class BzUsageReportRowsItemUsageCallsInternal {
  final int calls;
  final int answered;
  final int talkSeconds;
  final int billableSeconds;
  final num billableMinutes;

  const BzUsageReportRowsItemUsageCallsInternal({
    required this.calls,
    required this.answered,
    required this.talkSeconds,
    required this.billableSeconds,
    required this.billableMinutes,
  });

  factory BzUsageReportRowsItemUsageCallsInternal.fromJson(Map<String, dynamic> json) => BzUsageReportRowsItemUsageCallsInternal(
        calls: (json["calls"] as num).toInt(),
        answered: (json["answered"] as num).toInt(),
        talkSeconds: (json["talkSeconds"] as num).toInt(),
        billableSeconds: (json["billableSeconds"] as num).toInt(),
        billableMinutes: json["billableMinutes"] as num,
      );

  Map<String, dynamic> toJson() => {
        "calls": calls,
        "answered": answered,
        "talkSeconds": talkSeconds,
        "billableSeconds": billableSeconds,
        "billableMinutes": billableMinutes,
      };
}

class BzUsageReportRowsItemUsageCallsOutbound {
  final int calls;
  final int answered;
  final int talkSeconds;
  final int billableSeconds;
  final num billableMinutes;

  const BzUsageReportRowsItemUsageCallsOutbound({
    required this.calls,
    required this.answered,
    required this.talkSeconds,
    required this.billableSeconds,
    required this.billableMinutes,
  });

  factory BzUsageReportRowsItemUsageCallsOutbound.fromJson(Map<String, dynamic> json) => BzUsageReportRowsItemUsageCallsOutbound(
        calls: (json["calls"] as num).toInt(),
        answered: (json["answered"] as num).toInt(),
        talkSeconds: (json["talkSeconds"] as num).toInt(),
        billableSeconds: (json["billableSeconds"] as num).toInt(),
        billableMinutes: json["billableMinutes"] as num,
      );

  Map<String, dynamic> toJson() => {
        "calls": calls,
        "answered": answered,
        "talkSeconds": talkSeconds,
        "billableSeconds": billableSeconds,
        "billableMinutes": billableMinutes,
      };
}

class BzUsageReportRowsItemUsageChannels {
  final int allocated;
  final num channelDays;
  final String basis;

  const BzUsageReportRowsItemUsageChannels({
    required this.allocated,
    required this.channelDays,
    required this.basis,
  });

  factory BzUsageReportRowsItemUsageChannels.fromJson(Map<String, dynamic> json) => BzUsageReportRowsItemUsageChannels(
        allocated: (json["allocated"] as num).toInt(),
        channelDays: json["channelDays"] as num,
        basis: json["basis"] as String,
      );

  Map<String, dynamic> toJson() => {
        "allocated": allocated,
        "channelDays": channelDays,
        "basis": basis,
      };
}

class BzUsageReportRowsItemUsageConference {
  final int calls;
  final int talkSeconds;

  const BzUsageReportRowsItemUsageConference({
    required this.calls,
    required this.talkSeconds,
  });

  factory BzUsageReportRowsItemUsageConference.fromJson(Map<String, dynamic> json) => BzUsageReportRowsItemUsageConference(
        calls: (json["calls"] as num).toInt(),
        talkSeconds: (json["talkSeconds"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "calls": calls,
        "talkSeconds": talkSeconds,
      };
}

class BzUsageReportRowsItemUsageDid {
  final num rentalDays;
  final int distinctDids;

  const BzUsageReportRowsItemUsageDid({
    required this.rentalDays,
    required this.distinctDids,
  });

  factory BzUsageReportRowsItemUsageDid.fromJson(Map<String, dynamic> json) => BzUsageReportRowsItemUsageDid(
        rentalDays: json["rentalDays"] as num,
        distinctDids: (json["distinctDids"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "rentalDays": rentalDays,
        "distinctDids": distinctDids,
      };
}

class BzUsageReportRowsItemUsageOperatorsItem {
  final String operator;
  final int inboundBillableSeconds;
  final int outboundBillableSeconds;
  final int legs;

  const BzUsageReportRowsItemUsageOperatorsItem({
    required this.operator,
    required this.inboundBillableSeconds,
    required this.outboundBillableSeconds,
    required this.legs,
  });

  factory BzUsageReportRowsItemUsageOperatorsItem.fromJson(Map<String, dynamic> json) => BzUsageReportRowsItemUsageOperatorsItem(
        operator: json["operator"] as String,
        inboundBillableSeconds: (json["inboundBillableSeconds"] as num).toInt(),
        outboundBillableSeconds: (json["outboundBillableSeconds"] as num).toInt(),
        legs: (json["legs"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "operator": operator,
        "inboundBillableSeconds": inboundBillableSeconds,
        "outboundBillableSeconds": outboundBillableSeconds,
        "legs": legs,
      };
}

class BzUsageReportRowsItemUsageRecording {
  final int recordings;
  final num newBytes;
  final num storedBytes;

  const BzUsageReportRowsItemUsageRecording({
    required this.recordings,
    required this.newBytes,
    required this.storedBytes,
  });

  factory BzUsageReportRowsItemUsageRecording.fromJson(Map<String, dynamic> json) => BzUsageReportRowsItemUsageRecording(
        recordings: (json["recordings"] as num).toInt(),
        newBytes: json["newBytes"] as num,
        storedBytes: json["storedBytes"] as num,
      );

  Map<String, dynamic> toJson() => {
        "recordings": recordings,
        "newBytes": newBytes,
        "storedBytes": storedBytes,
      };
}

class BzUsageReportRowsItemUsageTranslation {
  final int sessions;
  final num audioInMs;
  final num audioOutMs;
  final num translateChars;

  const BzUsageReportRowsItemUsageTranslation({
    required this.sessions,
    required this.audioInMs,
    required this.audioOutMs,
    required this.translateChars,
  });

  factory BzUsageReportRowsItemUsageTranslation.fromJson(Map<String, dynamic> json) => BzUsageReportRowsItemUsageTranslation(
        sessions: (json["sessions"] as num).toInt(),
        audioInMs: json["audioInMs"] as num,
        audioOutMs: json["audioOutMs"] as num,
        translateChars: json["translateChars"] as num,
      );

  Map<String, dynamic> toJson() => {
        "sessions": sessions,
        "audioInMs": audioInMs,
        "audioOutMs": audioOutMs,
        "translateChars": translateChars,
      };
}

class BzUsageReportRowsItemUsageWhatsappCalling {
  final int calls;
  final int talkSeconds;

  const BzUsageReportRowsItemUsageWhatsappCalling({
    required this.calls,
    required this.talkSeconds,
  });

  factory BzUsageReportRowsItemUsageWhatsappCalling.fromJson(Map<String, dynamic> json) => BzUsageReportRowsItemUsageWhatsappCalling(
        calls: (json["calls"] as num).toInt(),
        talkSeconds: (json["talkSeconds"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "calls": calls,
        "talkSeconds": talkSeconds,
      };
}

class BzUsageReportTotals {
  final BzUsageReportTotalsDid did;
  final BzUsageReportTotalsChannels channels;
  final BzUsageReportTotalsCalls calls;
  final List<BzUsageReportTotalsOperatorsItem> operators;
  final BzUsageReportTotalsWhatsappCalling whatsappCalling;
  final BzUsageReportTotalsAi ai;
  final BzUsageReportTotalsTranslation translation;
  final BzUsageReportTotalsRecording recording;
  final BzUsageReportTotalsConference conference;

  const BzUsageReportTotals({
    required this.did,
    required this.channels,
    required this.calls,
    required this.operators,
    required this.whatsappCalling,
    required this.ai,
    required this.translation,
    required this.recording,
    required this.conference,
  });

  factory BzUsageReportTotals.fromJson(Map<String, dynamic> json) => BzUsageReportTotals(
        did: BzUsageReportTotalsDid.fromJson(json["did"] as Map<String, dynamic>),
        channels: BzUsageReportTotalsChannels.fromJson(json["channels"] as Map<String, dynamic>),
        calls: BzUsageReportTotalsCalls.fromJson(json["calls"] as Map<String, dynamic>),
        operators: (json["operators"] as List<dynamic>).map((e) => BzUsageReportTotalsOperatorsItem.fromJson(e as Map<String, dynamic>)).toList(),
        whatsappCalling: BzUsageReportTotalsWhatsappCalling.fromJson(json["whatsappCalling"] as Map<String, dynamic>),
        ai: BzUsageReportTotalsAi.fromJson(json["ai"] as Map<String, dynamic>),
        translation: BzUsageReportTotalsTranslation.fromJson(json["translation"] as Map<String, dynamic>),
        recording: BzUsageReportTotalsRecording.fromJson(json["recording"] as Map<String, dynamic>),
        conference: BzUsageReportTotalsConference.fromJson(json["conference"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "did": did.toJson(),
        "channels": channels.toJson(),
        "calls": calls.toJson(),
        "operators": operators.map((e) => e.toJson()).toList(),
        "whatsappCalling": whatsappCalling.toJson(),
        "ai": ai.toJson(),
        "translation": translation.toJson(),
        "recording": recording.toJson(),
        "conference": conference.toJson(),
      };
}

class BzUsageReportTotalsAi {
  final int sessions;
  final num audioInMs;
  final num audioOutMs;
  final num inputTokens;
  final num outputTokens;
  final num ttsChars;
  final num sttMs;

  const BzUsageReportTotalsAi({
    required this.sessions,
    required this.audioInMs,
    required this.audioOutMs,
    required this.inputTokens,
    required this.outputTokens,
    required this.ttsChars,
    required this.sttMs,
  });

  factory BzUsageReportTotalsAi.fromJson(Map<String, dynamic> json) => BzUsageReportTotalsAi(
        sessions: (json["sessions"] as num).toInt(),
        audioInMs: json["audioInMs"] as num,
        audioOutMs: json["audioOutMs"] as num,
        inputTokens: json["inputTokens"] as num,
        outputTokens: json["outputTokens"] as num,
        ttsChars: json["ttsChars"] as num,
        sttMs: json["sttMs"] as num,
      );

  Map<String, dynamic> toJson() => {
        "sessions": sessions,
        "audioInMs": audioInMs,
        "audioOutMs": audioOutMs,
        "inputTokens": inputTokens,
        "outputTokens": outputTokens,
        "ttsChars": ttsChars,
        "sttMs": sttMs,
      };
}

class BzUsageReportTotalsCalls {
  final BzUsageReportTotalsCallsInbound inbound;
  final BzUsageReportTotalsCallsOutbound outbound;
  final BzUsageReportTotalsCallsInternal internal;

  const BzUsageReportTotalsCalls({
    required this.inbound,
    required this.outbound,
    required this.internal,
  });

  factory BzUsageReportTotalsCalls.fromJson(Map<String, dynamic> json) => BzUsageReportTotalsCalls(
        inbound: BzUsageReportTotalsCallsInbound.fromJson(json["inbound"] as Map<String, dynamic>),
        outbound: BzUsageReportTotalsCallsOutbound.fromJson(json["outbound"] as Map<String, dynamic>),
        internal: BzUsageReportTotalsCallsInternal.fromJson(json["internal"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "inbound": inbound.toJson(),
        "outbound": outbound.toJson(),
        "internal": internal.toJson(),
      };
}

class BzUsageReportTotalsCallsInbound {
  final int calls;
  final int answered;
  final int talkSeconds;
  final int billableSeconds;
  final num billableMinutes;

  const BzUsageReportTotalsCallsInbound({
    required this.calls,
    required this.answered,
    required this.talkSeconds,
    required this.billableSeconds,
    required this.billableMinutes,
  });

  factory BzUsageReportTotalsCallsInbound.fromJson(Map<String, dynamic> json) => BzUsageReportTotalsCallsInbound(
        calls: (json["calls"] as num).toInt(),
        answered: (json["answered"] as num).toInt(),
        talkSeconds: (json["talkSeconds"] as num).toInt(),
        billableSeconds: (json["billableSeconds"] as num).toInt(),
        billableMinutes: json["billableMinutes"] as num,
      );

  Map<String, dynamic> toJson() => {
        "calls": calls,
        "answered": answered,
        "talkSeconds": talkSeconds,
        "billableSeconds": billableSeconds,
        "billableMinutes": billableMinutes,
      };
}

class BzUsageReportTotalsCallsInternal {
  final int calls;
  final int answered;
  final int talkSeconds;
  final int billableSeconds;
  final num billableMinutes;

  const BzUsageReportTotalsCallsInternal({
    required this.calls,
    required this.answered,
    required this.talkSeconds,
    required this.billableSeconds,
    required this.billableMinutes,
  });

  factory BzUsageReportTotalsCallsInternal.fromJson(Map<String, dynamic> json) => BzUsageReportTotalsCallsInternal(
        calls: (json["calls"] as num).toInt(),
        answered: (json["answered"] as num).toInt(),
        talkSeconds: (json["talkSeconds"] as num).toInt(),
        billableSeconds: (json["billableSeconds"] as num).toInt(),
        billableMinutes: json["billableMinutes"] as num,
      );

  Map<String, dynamic> toJson() => {
        "calls": calls,
        "answered": answered,
        "talkSeconds": talkSeconds,
        "billableSeconds": billableSeconds,
        "billableMinutes": billableMinutes,
      };
}

class BzUsageReportTotalsCallsOutbound {
  final int calls;
  final int answered;
  final int talkSeconds;
  final int billableSeconds;
  final num billableMinutes;

  const BzUsageReportTotalsCallsOutbound({
    required this.calls,
    required this.answered,
    required this.talkSeconds,
    required this.billableSeconds,
    required this.billableMinutes,
  });

  factory BzUsageReportTotalsCallsOutbound.fromJson(Map<String, dynamic> json) => BzUsageReportTotalsCallsOutbound(
        calls: (json["calls"] as num).toInt(),
        answered: (json["answered"] as num).toInt(),
        talkSeconds: (json["talkSeconds"] as num).toInt(),
        billableSeconds: (json["billableSeconds"] as num).toInt(),
        billableMinutes: json["billableMinutes"] as num,
      );

  Map<String, dynamic> toJson() => {
        "calls": calls,
        "answered": answered,
        "talkSeconds": talkSeconds,
        "billableSeconds": billableSeconds,
        "billableMinutes": billableMinutes,
      };
}

class BzUsageReportTotalsChannels {
  final int allocated;
  final num channelDays;
  final String basis;

  const BzUsageReportTotalsChannels({
    required this.allocated,
    required this.channelDays,
    required this.basis,
  });

  factory BzUsageReportTotalsChannels.fromJson(Map<String, dynamic> json) => BzUsageReportTotalsChannels(
        allocated: (json["allocated"] as num).toInt(),
        channelDays: json["channelDays"] as num,
        basis: json["basis"] as String,
      );

  Map<String, dynamic> toJson() => {
        "allocated": allocated,
        "channelDays": channelDays,
        "basis": basis,
      };
}

class BzUsageReportTotalsConference {
  final int calls;
  final int talkSeconds;

  const BzUsageReportTotalsConference({
    required this.calls,
    required this.talkSeconds,
  });

  factory BzUsageReportTotalsConference.fromJson(Map<String, dynamic> json) => BzUsageReportTotalsConference(
        calls: (json["calls"] as num).toInt(),
        talkSeconds: (json["talkSeconds"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "calls": calls,
        "talkSeconds": talkSeconds,
      };
}

class BzUsageReportTotalsDid {
  final num rentalDays;
  final int distinctDids;

  const BzUsageReportTotalsDid({
    required this.rentalDays,
    required this.distinctDids,
  });

  factory BzUsageReportTotalsDid.fromJson(Map<String, dynamic> json) => BzUsageReportTotalsDid(
        rentalDays: json["rentalDays"] as num,
        distinctDids: (json["distinctDids"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "rentalDays": rentalDays,
        "distinctDids": distinctDids,
      };
}

class BzUsageReportTotalsOperatorsItem {
  final String operator;
  final int inboundBillableSeconds;
  final int outboundBillableSeconds;
  final int legs;

  const BzUsageReportTotalsOperatorsItem({
    required this.operator,
    required this.inboundBillableSeconds,
    required this.outboundBillableSeconds,
    required this.legs,
  });

  factory BzUsageReportTotalsOperatorsItem.fromJson(Map<String, dynamic> json) => BzUsageReportTotalsOperatorsItem(
        operator: json["operator"] as String,
        inboundBillableSeconds: (json["inboundBillableSeconds"] as num).toInt(),
        outboundBillableSeconds: (json["outboundBillableSeconds"] as num).toInt(),
        legs: (json["legs"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "operator": operator,
        "inboundBillableSeconds": inboundBillableSeconds,
        "outboundBillableSeconds": outboundBillableSeconds,
        "legs": legs,
      };
}

class BzUsageReportTotalsRecording {
  final int recordings;
  final num newBytes;
  final num storedBytes;

  const BzUsageReportTotalsRecording({
    required this.recordings,
    required this.newBytes,
    required this.storedBytes,
  });

  factory BzUsageReportTotalsRecording.fromJson(Map<String, dynamic> json) => BzUsageReportTotalsRecording(
        recordings: (json["recordings"] as num).toInt(),
        newBytes: json["newBytes"] as num,
        storedBytes: json["storedBytes"] as num,
      );

  Map<String, dynamic> toJson() => {
        "recordings": recordings,
        "newBytes": newBytes,
        "storedBytes": storedBytes,
      };
}

class BzUsageReportTotalsTranslation {
  final int sessions;
  final num audioInMs;
  final num audioOutMs;
  final num translateChars;

  const BzUsageReportTotalsTranslation({
    required this.sessions,
    required this.audioInMs,
    required this.audioOutMs,
    required this.translateChars,
  });

  factory BzUsageReportTotalsTranslation.fromJson(Map<String, dynamic> json) => BzUsageReportTotalsTranslation(
        sessions: (json["sessions"] as num).toInt(),
        audioInMs: json["audioInMs"] as num,
        audioOutMs: json["audioOutMs"] as num,
        translateChars: json["translateChars"] as num,
      );

  Map<String, dynamic> toJson() => {
        "sessions": sessions,
        "audioInMs": audioInMs,
        "audioOutMs": audioOutMs,
        "translateChars": translateChars,
      };
}

class BzUsageReportTotalsWhatsappCalling {
  final int calls;
  final int talkSeconds;

  const BzUsageReportTotalsWhatsappCalling({
    required this.calls,
    required this.talkSeconds,
  });

  factory BzUsageReportTotalsWhatsappCalling.fromJson(Map<String, dynamic> json) => BzUsageReportTotalsWhatsappCalling(
        calls: (json["calls"] as num).toInt(),
        talkSeconds: (json["talkSeconds"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "calls": calls,
        "talkSeconds": talkSeconds,
      };
}

class BzWebhook {
  final String id;
  final String url;
  final List<String> events;
  final bool enabled;
  final String? description;
  final String createdAt;
  final String? lastDeliveryAt;
  final String? lastStatus;
  final int consecutiveFailures;

  const BzWebhook({
    required this.id,
    required this.url,
    required this.events,
    required this.enabled,
    this.description,
    required this.createdAt,
    this.lastDeliveryAt,
    this.lastStatus,
    required this.consecutiveFailures,
  });

  factory BzWebhook.fromJson(Map<String, dynamic> json) => BzWebhook(
        id: json["id"] as String,
        url: json["url"] as String,
        events: (json["events"] as List<dynamic>).map((e) => e as String).toList(),
        enabled: json["enabled"] as bool,
        description: json["description"] == null ? null : json["description"] as String,
        createdAt: json["createdAt"] as String,
        lastDeliveryAt: json["lastDeliveryAt"] == null ? null : json["lastDeliveryAt"] as String,
        lastStatus: json["lastStatus"] == null ? null : json["lastStatus"] as String,
        consecutiveFailures: (json["consecutiveFailures"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "url": url,
        "events": events.map((e) => e).toList(),
        "enabled": enabled,
        if (description != null) "description": description!,
        "createdAt": createdAt,
        if (lastDeliveryAt != null) "lastDeliveryAt": lastDeliveryAt!,
        if (lastStatus != null) "lastStatus": lastStatus!,
        "consecutiveFailures": consecutiveFailures,
      };
}

class BzWebhookAction {
  final bool ok;
  final int queued;
  final String? eventId;
  final bool? delivered;
  final int? httpStatus;

  const BzWebhookAction({
    required this.ok,
    required this.queued,
    this.eventId,
    this.delivered,
    this.httpStatus,
  });

  factory BzWebhookAction.fromJson(Map<String, dynamic> json) => BzWebhookAction(
        ok: json["ok"] as bool,
        queued: (json["queued"] as num).toInt(),
        eventId: json["eventId"] == null ? null : json["eventId"] as String,
        delivered: json["delivered"] == null ? null : json["delivered"] as bool,
        httpStatus: json["httpStatus"] == null ? null : (json["httpStatus"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "ok": ok,
        "queued": queued,
        if (eventId != null) "eventId": eventId!,
        if (delivered != null) "delivered": delivered!,
        if (httpStatus != null) "httpStatus": httpStatus!,
      };
}

/// The signing secret is returned once and is never stored in the idempotency cache.
class BzWebhookCreated {
  final BzWebhook webhook;
  final String signingSecret;
  final String notice;

  const BzWebhookCreated({
    required this.webhook,
    required this.signingSecret,
    required this.notice,
  });

  factory BzWebhookCreated.fromJson(Map<String, dynamic> json) => BzWebhookCreated(
        webhook: BzWebhook.fromJson(json["webhook"] as Map<String, dynamic>),
        signingSecret: json["signingSecret"] as String,
        notice: json["notice"] as String,
      );

  Map<String, dynamic> toJson() => {
        "webhook": webhook.toJson(),
        "signingSecret": signingSecret,
        "notice": notice,
      };
}

class BzWebhookDelivery {
  final String id;
  final String eventId;
  final String event;
  final String status;
  final int? httpStatus;
  final int? attempt;
  final int? durationMs;
  final String? error;
  final String createdAt;

  const BzWebhookDelivery({
    required this.id,
    required this.eventId,
    required this.event,
    required this.status,
    this.httpStatus,
    this.attempt,
    this.durationMs,
    this.error,
    required this.createdAt,
  });

  factory BzWebhookDelivery.fromJson(Map<String, dynamic> json) => BzWebhookDelivery(
        id: json["id"] as String,
        eventId: json["eventId"] as String,
        event: json["event"] as String,
        status: json["status"] as String,
        httpStatus: json["httpStatus"] == null ? null : (json["httpStatus"] as num).toInt(),
        attempt: json["attempt"] == null ? null : (json["attempt"] as num).toInt(),
        durationMs: json["durationMs"] == null ? null : (json["durationMs"] as num).toInt(),
        error: json["error"] == null ? null : json["error"] as String,
        createdAt: json["createdAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "eventId": eventId,
        "event": event,
        "status": status,
        if (httpStatus != null) "httpStatus": httpStatus!,
        if (attempt != null) "attempt": attempt!,
        if (durationMs != null) "durationMs": durationMs!,
        if (error != null) "error": error!,
        "createdAt": createdAt,
      };
}

/// Official WhatsApp Business Calling (Meta Cloud API) connection of a workstation. QR-linked sessions cannot call.
class BzWhatsappSipAccount {
  final String id;
  final String? workstationId;
  final String? tenantId;
  final String phoneNumberId;
  final String wabaId;
  final String businessNumber;
  final String state;
  final List<String> blockers;
  final String callingDirection;
  final bool routingActive;
  final int version;
  final String? sipHost;
  final String transport;
  final BzWhatsappSipAccountMediaEncryption mediaEncryption;
  final String? callingStatus;
  final String? callingEligibility;
  final bool outboundEnabled;
  final BzWhatsappSipAccountRoute route;
  final String? webhookVerifiedAt;
  final String? lastCheckedAt;
  final BzWhatsappSipAccountLastError? lastError;

  const BzWhatsappSipAccount({
    required this.id,
    this.workstationId,
    this.tenantId,
    required this.phoneNumberId,
    required this.wabaId,
    required this.businessNumber,
    required this.state,
    required this.blockers,
    required this.callingDirection,
    required this.routingActive,
    required this.version,
    this.sipHost,
    required this.transport,
    required this.mediaEncryption,
    this.callingStatus,
    this.callingEligibility,
    required this.outboundEnabled,
    required this.route,
    this.webhookVerifiedAt,
    this.lastCheckedAt,
    this.lastError,
  });

  factory BzWhatsappSipAccount.fromJson(Map<String, dynamic> json) => BzWhatsappSipAccount(
        id: json["id"] as String,
        workstationId: json["workstationId"] == null ? null : json["workstationId"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        phoneNumberId: json["phoneNumberId"] as String,
        wabaId: json["wabaId"] as String,
        businessNumber: json["businessNumber"] as String,
        state: json["state"] as String,
        blockers: (json["blockers"] as List<dynamic>).map((e) => e as String).toList(),
        callingDirection: json["callingDirection"] as String,
        routingActive: json["routingActive"] as bool,
        version: (json["version"] as num).toInt(),
        sipHost: json["sipHost"] == null ? null : json["sipHost"] as String,
        transport: json["transport"] as String,
        mediaEncryption: BzWhatsappSipAccountMediaEncryption.fromJson(json["mediaEncryption"] as Map<String, dynamic>),
        callingStatus: json["callingStatus"] == null ? null : json["callingStatus"] as String,
        callingEligibility: json["callingEligibility"] == null ? null : json["callingEligibility"] as String,
        outboundEnabled: json["outboundEnabled"] as bool,
        route: BzWhatsappSipAccountRoute.fromJson(json["route"] as Map<String, dynamic>),
        webhookVerifiedAt: json["webhookVerifiedAt"] == null ? null : json["webhookVerifiedAt"] as String,
        lastCheckedAt: json["lastCheckedAt"] == null ? null : json["lastCheckedAt"] as String,
        lastError: json["lastError"] == null ? null : BzWhatsappSipAccountLastError.fromJson(json["lastError"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        if (workstationId != null) "workstationId": workstationId!,
        if (tenantId != null) "tenantId": tenantId!,
        "phoneNumberId": phoneNumberId,
        "wabaId": wabaId,
        "businessNumber": businessNumber,
        "state": state,
        "blockers": blockers.map((e) => e).toList(),
        "callingDirection": callingDirection,
        "routingActive": routingActive,
        "version": version,
        if (sipHost != null) "sipHost": sipHost!,
        "transport": transport,
        "mediaEncryption": mediaEncryption.toJson(),
        if (callingStatus != null) "callingStatus": callingStatus!,
        if (callingEligibility != null) "callingEligibility": callingEligibility!,
        "outboundEnabled": outboundEnabled,
        "route": route.toJson(),
        if (webhookVerifiedAt != null) "webhookVerifiedAt": webhookVerifiedAt!,
        if (lastCheckedAt != null) "lastCheckedAt": lastCheckedAt!,
        if (lastError != null) "lastError": lastError!.toJson(),
      };
}

class BzWhatsappSipAccountLastError {
  final String code;
  final String message;
  final String at;

  const BzWhatsappSipAccountLastError({
    required this.code,
    required this.message,
    required this.at,
  });

  factory BzWhatsappSipAccountLastError.fromJson(Map<String, dynamic> json) => BzWhatsappSipAccountLastError(
        code: json["code"] as String,
        message: json["message"] as String,
        at: json["at"] as String,
      );

  Map<String, dynamic> toJson() => {
        "code": code,
        "message": message,
        "at": at,
      };
}

class BzWhatsappSipAccountMediaEncryption {
  final String protocol;
  final String keyExchange;

  const BzWhatsappSipAccountMediaEncryption({
    required this.protocol,
    required this.keyExchange,
  });

  factory BzWhatsappSipAccountMediaEncryption.fromJson(Map<String, dynamic> json) => BzWhatsappSipAccountMediaEncryption(
        protocol: json["protocol"] as String,
        keyExchange: json["keyExchange"] as String,
      );

  Map<String, dynamic> toJson() => {
        "protocol": protocol,
        "keyExchange": keyExchange,
      };
}

/// Where incoming WhatsApp calls are routed.
class BzWhatsappSipAccountRoute {
  final String kind;
  final String? voiceAccountId;
  final String? flowId;
  final String? agentId;

  const BzWhatsappSipAccountRoute({
    required this.kind,
    this.voiceAccountId,
    this.flowId,
    this.agentId,
  });

  factory BzWhatsappSipAccountRoute.fromJson(Map<String, dynamic> json) => BzWhatsappSipAccountRoute(
        kind: json["kind"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
        flowId: json["flowId"] == null ? null : json["flowId"] as String,
        agentId: json["agentId"] == null ? null : json["agentId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "kind": kind,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
        if (flowId != null) "flowId": flowId!,
        if (agentId != null) "agentId": agentId!,
      };
}

/// A Bizenly workstation and its lifecycle. Fields Bizenly owns change only by PATCH with expectedVersion.
class BzWorkstation {
  final String id;
  final String workstationId;
  final String? agencyId;
  final String? agencyName;
  final String? tenantId;
  final String? voiceAccountId;
  final String status;
  final String source;
  final String? displayName;
  final String? externalTenantId;
  final String? subscriptionId;
  final List<String> services;
  final Map<String, String> metadata;
  final String? defaultIncomingDidId;
  final String? defaultOutgoingDidId;
  final String? statusReason;
  final String? suspendedAt;
  final String? archivedAt;
  final String? decommissionedAt;
  final int version;
  final String createdAt;
  final String updatedAt;

  const BzWorkstation({
    required this.id,
    required this.workstationId,
    this.agencyId,
    this.agencyName,
    this.tenantId,
    this.voiceAccountId,
    required this.status,
    required this.source,
    this.displayName,
    this.externalTenantId,
    this.subscriptionId,
    required this.services,
    required this.metadata,
    this.defaultIncomingDidId,
    this.defaultOutgoingDidId,
    this.statusReason,
    this.suspendedAt,
    this.archivedAt,
    this.decommissionedAt,
    required this.version,
    required this.createdAt,
    required this.updatedAt,
  });

  factory BzWorkstation.fromJson(Map<String, dynamic> json) => BzWorkstation(
        id: json["id"] as String,
        workstationId: json["workstationId"] as String,
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        agencyName: json["agencyName"] == null ? null : json["agencyName"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
        status: json["status"] as String,
        source: json["source"] as String,
        displayName: json["displayName"] == null ? null : json["displayName"] as String,
        externalTenantId: json["externalTenantId"] == null ? null : json["externalTenantId"] as String,
        subscriptionId: json["subscriptionId"] == null ? null : json["subscriptionId"] as String,
        services: (json["services"] as List<dynamic>).map((e) => e as String).toList(),
        metadata: (json["metadata"] as Map<String, dynamic>).map((k, v) => MapEntry(k, v as String)),
        defaultIncomingDidId: json["defaultIncomingDidId"] == null ? null : json["defaultIncomingDidId"] as String,
        defaultOutgoingDidId: json["defaultOutgoingDidId"] == null ? null : json["defaultOutgoingDidId"] as String,
        statusReason: json["statusReason"] == null ? null : json["statusReason"] as String,
        suspendedAt: json["suspendedAt"] == null ? null : json["suspendedAt"] as String,
        archivedAt: json["archivedAt"] == null ? null : json["archivedAt"] as String,
        decommissionedAt: json["decommissionedAt"] == null ? null : json["decommissionedAt"] as String,
        version: (json["version"] as num).toInt(),
        createdAt: json["createdAt"] as String,
        updatedAt: json["updatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "workstationId": workstationId,
        if (agencyId != null) "agencyId": agencyId!,
        if (agencyName != null) "agencyName": agencyName!,
        if (tenantId != null) "tenantId": tenantId!,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
        "status": status,
        "source": source,
        if (displayName != null) "displayName": displayName!,
        if (externalTenantId != null) "externalTenantId": externalTenantId!,
        if (subscriptionId != null) "subscriptionId": subscriptionId!,
        "services": services.map((e) => e).toList(),
        "metadata": metadata.map((k, v) => MapEntry(k, v)),
        if (defaultIncomingDidId != null) "defaultIncomingDidId": defaultIncomingDidId!,
        if (defaultOutgoingDidId != null) "defaultOutgoingDidId": defaultOutgoingDidId!,
        if (statusReason != null) "statusReason": statusReason!,
        if (suspendedAt != null) "suspendedAt": suspendedAt!,
        if (archivedAt != null) "archivedAt": archivedAt!,
        if (decommissionedAt != null) "decommissionedAt": decommissionedAt!,
        "version": version,
        "createdAt": createdAt,
        "updatedAt": updatedAt,
      };
}

class BzWorkstationChannels {
  final String workstationId;
  final BzChannelAllocation? allocation;
  final String enforcement;

  const BzWorkstationChannels({
    required this.workstationId,
    this.allocation,
    required this.enforcement,
  });

  factory BzWorkstationChannels.fromJson(Map<String, dynamic> json) => BzWorkstationChannels(
        workstationId: json["workstationId"] as String,
        allocation: json["allocation"] == null ? null : BzChannelAllocation.fromJson(json["allocation"] as Map<String, dynamic>),
        enforcement: json["enforcement"] as String,
      );

  Map<String, dynamic> toJson() => {
        "workstationId": workstationId,
        if (allocation != null) "allocation": allocation!.toJson(),
        "enforcement": enforcement,
      };
}

class BzWorkstationCreated {
  final BzWorkstation workstation;
  final bool created;

  const BzWorkstationCreated({
    required this.workstation,
    required this.created,
  });

  factory BzWorkstationCreated.fromJson(Map<String, dynamic> json) => BzWorkstationCreated(
        workstation: BzWorkstation.fromJson(json["workstation"] as Map<String, dynamic>),
        created: json["created"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "workstation": workstation.toJson(),
        "created": created,
      };
}

/// Consolidated resources of one workstation (spec §14).
class BzWorkstationResources {
  final String workstationId;
  final String? voiceAccountId;
  final String? tenantId;
  final String status;
  final String at;
  final BzResourceCounts resources;

  const BzWorkstationResources({
    required this.workstationId,
    this.voiceAccountId,
    this.tenantId,
    required this.status,
    required this.at,
    required this.resources,
  });

  factory BzWorkstationResources.fromJson(Map<String, dynamic> json) => BzWorkstationResources(
        workstationId: json["workstationId"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        status: json["status"] as String,
        at: json["at"] as String,
        resources: BzResourceCounts.fromJson(json["resources"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "workstationId": workstationId,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
        if (tenantId != null) "tenantId": tenantId!,
        "status": status,
        "at": at,
        "resources": resources.toJson(),
      };
}

/// Metered call quantities of one workstation per day (no prices; Bizenly applies its own pricing).
class BzWorkstationUsage {
  final String workstationId;
  final String? tenantId;
  final String from;
  final String to;
  final List<BzWorkstationUsageDaysItem> days;
  final BzWorkstationUsageTotals totals;

  const BzWorkstationUsage({
    required this.workstationId,
    this.tenantId,
    required this.from,
    required this.to,
    required this.days,
    required this.totals,
  });

  factory BzWorkstationUsage.fromJson(Map<String, dynamic> json) => BzWorkstationUsage(
        workstationId: json["workstationId"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        from: json["from"] as String,
        to: json["to"] as String,
        days: (json["days"] as List<dynamic>).map((e) => BzWorkstationUsageDaysItem.fromJson(e as Map<String, dynamic>)).toList(),
        totals: BzWorkstationUsageTotals.fromJson(json["totals"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "workstationId": workstationId,
        if (tenantId != null) "tenantId": tenantId!,
        "from": from,
        "to": to,
        "days": days.map((e) => e.toJson()).toList(),
        "totals": totals.toJson(),
      };
}

class BzWorkstationUsageDaysItem {
  final int callsInbound;
  final int callsOutbound;
  final int callsInternal;
  final int callsAnswered;
  final int callsMissed;
  final int callsFailed;
  final int talkSeconds;
  final String day;

  const BzWorkstationUsageDaysItem({
    required this.callsInbound,
    required this.callsOutbound,
    required this.callsInternal,
    required this.callsAnswered,
    required this.callsMissed,
    required this.callsFailed,
    required this.talkSeconds,
    required this.day,
  });

  factory BzWorkstationUsageDaysItem.fromJson(Map<String, dynamic> json) => BzWorkstationUsageDaysItem(
        callsInbound: (json["callsInbound"] as num).toInt(),
        callsOutbound: (json["callsOutbound"] as num).toInt(),
        callsInternal: (json["callsInternal"] as num).toInt(),
        callsAnswered: (json["callsAnswered"] as num).toInt(),
        callsMissed: (json["callsMissed"] as num).toInt(),
        callsFailed: (json["callsFailed"] as num).toInt(),
        talkSeconds: (json["talkSeconds"] as num).toInt(),
        day: json["day"] as String,
      );

  Map<String, dynamic> toJson() => {
        "callsInbound": callsInbound,
        "callsOutbound": callsOutbound,
        "callsInternal": callsInternal,
        "callsAnswered": callsAnswered,
        "callsMissed": callsMissed,
        "callsFailed": callsFailed,
        "talkSeconds": talkSeconds,
        "day": day,
      };
}

class BzWorkstationUsageTotals {
  final int callsInbound;
  final int callsOutbound;
  final int callsInternal;
  final int callsAnswered;
  final int callsMissed;
  final int callsFailed;
  final int talkSeconds;

  const BzWorkstationUsageTotals({
    required this.callsInbound,
    required this.callsOutbound,
    required this.callsInternal,
    required this.callsAnswered,
    required this.callsMissed,
    required this.callsFailed,
    required this.talkSeconds,
  });

  factory BzWorkstationUsageTotals.fromJson(Map<String, dynamic> json) => BzWorkstationUsageTotals(
        callsInbound: (json["callsInbound"] as num).toInt(),
        callsOutbound: (json["callsOutbound"] as num).toInt(),
        callsInternal: (json["callsInternal"] as num).toInt(),
        callsAnswered: (json["callsAnswered"] as num).toInt(),
        callsMissed: (json["callsMissed"] as num).toInt(),
        callsFailed: (json["callsFailed"] as num).toInt(),
        talkSeconds: (json["talkSeconds"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "callsInbound": callsInbound,
        "callsOutbound": callsOutbound,
        "callsInternal": callsInternal,
        "callsAnswered": callsAnswered,
        "callsMissed": callsMissed,
        "callsFailed": callsFailed,
        "talkSeconds": talkSeconds,
      };
}

/// A call as the application sees it (also the `data` of call webhook events).
class Call {
  final String id;
  final String state;
  final String direction;
  final String from;
  final String to;
  final String? did;
  final String? tenantId;
  final String? voiceAccountId;
  final String createdAt;
  final String? ringingAt;
  final String? answeredAt;
  final String? endedAt;
  final int? talkSeconds;
  final String? endReason;
  final Map<String, String> metadata;
  final String channel;
  final CallWhatsapp? whatsapp;

  const Call({
    required this.id,
    required this.state,
    required this.direction,
    required this.from,
    required this.to,
    this.did,
    this.tenantId,
    this.voiceAccountId,
    required this.createdAt,
    this.ringingAt,
    this.answeredAt,
    this.endedAt,
    this.talkSeconds,
    this.endReason,
    required this.metadata,
    required this.channel,
    this.whatsapp,
  });

  factory Call.fromJson(Map<String, dynamic> json) => Call(
        id: json["id"] as String,
        state: json["state"] as String,
        direction: json["direction"] as String,
        from: json["from"] as String,
        to: json["to"] as String,
        did: json["did"] == null ? null : json["did"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
        createdAt: json["createdAt"] as String,
        ringingAt: json["ringingAt"] == null ? null : json["ringingAt"] as String,
        answeredAt: json["answeredAt"] == null ? null : json["answeredAt"] as String,
        endedAt: json["endedAt"] == null ? null : json["endedAt"] as String,
        talkSeconds: json["talkSeconds"] == null ? null : (json["talkSeconds"] as num).toInt(),
        endReason: json["endReason"] == null ? null : json["endReason"] as String,
        metadata: (json["metadata"] as Map<String, dynamic>).map((k, v) => MapEntry(k, v as String)),
        channel: json["channel"] as String,
        whatsapp: json["whatsapp"] == null ? null : CallWhatsapp.fromJson(json["whatsapp"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "state": state,
        "direction": direction,
        "from": from,
        "to": to,
        if (did != null) "did": did!,
        if (tenantId != null) "tenantId": tenantId!,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
        "createdAt": createdAt,
        if (ringingAt != null) "ringingAt": ringingAt!,
        if (answeredAt != null) "answeredAt": answeredAt!,
        if (endedAt != null) "endedAt": endedAt!,
        if (talkSeconds != null) "talkSeconds": talkSeconds!,
        if (endReason != null) "endReason": endReason!,
        "metadata": metadata.map((k, v) => MapEntry(k, v)),
        "channel": channel,
        if (whatsapp != null) "whatsapp": whatsapp!.toJson(),
      };
}

/// The call detail record of a call: the session figures and the telephony records ingested for it (empty until the call is over and the records arrived).
class CallCdr {
  final String callId;
  final String state;
  final String direction;
  final String from;
  final String to;
  final String? did;
  final String startedAt;
  final String? answeredAt;
  final String? endedAt;
  final int? talkSeconds;
  final String? endReason;
  final int? hangupCause;
  final List<CallCdrRecordsItem> records;

  const CallCdr({
    required this.callId,
    required this.state,
    required this.direction,
    required this.from,
    required this.to,
    this.did,
    required this.startedAt,
    this.answeredAt,
    this.endedAt,
    this.talkSeconds,
    this.endReason,
    this.hangupCause,
    required this.records,
  });

  factory CallCdr.fromJson(Map<String, dynamic> json) => CallCdr(
        callId: json["callId"] as String,
        state: json["state"] as String,
        direction: json["direction"] as String,
        from: json["from"] as String,
        to: json["to"] as String,
        did: json["did"] == null ? null : json["did"] as String,
        startedAt: json["startedAt"] as String,
        answeredAt: json["answeredAt"] == null ? null : json["answeredAt"] as String,
        endedAt: json["endedAt"] == null ? null : json["endedAt"] as String,
        talkSeconds: json["talkSeconds"] == null ? null : (json["talkSeconds"] as num).toInt(),
        endReason: json["endReason"] == null ? null : json["endReason"] as String,
        hangupCause: json["hangupCause"] == null ? null : (json["hangupCause"] as num).toInt(),
        records: (json["records"] as List<dynamic>).map((e) => CallCdrRecordsItem.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "callId": callId,
        "state": state,
        "direction": direction,
        "from": from,
        "to": to,
        if (did != null) "did": did!,
        "startedAt": startedAt,
        if (answeredAt != null) "answeredAt": answeredAt!,
        if (endedAt != null) "endedAt": endedAt!,
        if (talkSeconds != null) "talkSeconds": talkSeconds!,
        if (endReason != null) "endReason": endReason!,
        if (hangupCause != null) "hangupCause": hangupCause!,
        "records": records.map((e) => e.toJson()).toList(),
      };
}

class CallCdrRecordsItem {
  final String start;
  final String? answer;
  final String end;
  final int durationSeconds;
  final int billSeconds;
  final String disposition;
  final String source;
  final String destination;
  final String callerId;

  const CallCdrRecordsItem({
    required this.start,
    this.answer,
    required this.end,
    required this.durationSeconds,
    required this.billSeconds,
    required this.disposition,
    required this.source,
    required this.destination,
    required this.callerId,
  });

  factory CallCdrRecordsItem.fromJson(Map<String, dynamic> json) => CallCdrRecordsItem(
        start: json["start"] as String,
        answer: json["answer"] == null ? null : json["answer"] as String,
        end: json["end"] as String,
        durationSeconds: (json["durationSeconds"] as num).toInt(),
        billSeconds: (json["billSeconds"] as num).toInt(),
        disposition: json["disposition"] as String,
        source: json["source"] as String,
        destination: json["destination"] as String,
        callerId: json["callerId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "start": start,
        if (answer != null) "answer": answer!,
        "end": end,
        "durationSeconds": durationSeconds,
        "billSeconds": billSeconds,
        "disposition": disposition,
        "source": source,
        "destination": destination,
        "callerId": callerId,
      };
}

/// Participants are added one after the other; the first one that fails stops the rest. A participant that was added is ringing, not yet connected.
class CallConference {
  final bool ok;
  final String callId;
  final List<CallConferenceAddedItem> added;
  final List<CallConferenceFailedItem> failed;

  const CallConference({
    required this.ok,
    required this.callId,
    required this.added,
    required this.failed,
  });

  factory CallConference.fromJson(Map<String, dynamic> json) => CallConference(
        ok: json["ok"] as bool,
        callId: json["callId"] as String,
        added: (json["added"] as List<dynamic>).map((e) => CallConferenceAddedItem.fromJson(e as Map<String, dynamic>)).toList(),
        failed: (json["failed"] as List<dynamic>).map((e) => CallConferenceFailedItem.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "ok": ok,
        "callId": callId,
        "added": added.map((e) => e.toJson()).toList(),
        "failed": failed.map((e) => e.toJson()).toList(),
      };
}

class CallConferenceAddedItem {
  final String voiceAccountId;
  final String? legId;

  const CallConferenceAddedItem({
    required this.voiceAccountId,
    this.legId,
  });

  factory CallConferenceAddedItem.fromJson(Map<String, dynamic> json) => CallConferenceAddedItem(
        voiceAccountId: json["voiceAccountId"] as String,
        legId: json["legId"] == null ? null : json["legId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
        if (legId != null) "legId": legId!,
      };
}

class CallConferenceFailedItem {
  final String voiceAccountId;
  final String code;
  final String message;

  const CallConferenceFailedItem({
    required this.voiceAccountId,
    required this.code,
    required this.message,
  });

  factory CallConferenceFailedItem.fromJson(Map<String, dynamic> json) => CallConferenceFailedItem(
        voiceAccountId: json["voiceAccountId"] as String,
        code: json["code"] as String,
        message: json["message"] as String,
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
        "code": code,
        "message": message,
      };
}

class CallControlOk {
  final bool ok;

  const CallControlOk({
    required this.ok,
  });

  factory CallControlOk.fromJson(Map<String, dynamic> json) => CallControlOk(
        ok: json["ok"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "ok": ok,
      };
}

/// One entry of the call timeline. Only fields that are safe for applications are shown.
class CallEvent {
  final int seq;
  final String at;
  final String type_;
  final String? legId;
  final Map<String, String> data;

  const CallEvent({
    required this.seq,
    required this.at,
    required this.type_,
    this.legId,
    required this.data,
  });

  factory CallEvent.fromJson(Map<String, dynamic> json) => CallEvent(
        seq: (json["seq"] as num).toInt(),
        at: json["at"] as String,
        type_: json["type"] as String,
        legId: json["legId"] == null ? null : json["legId"] as String,
        data: (json["data"] as Map<String, dynamic>).map((k, v) => MapEntry(k, v as String)),
      );

  Map<String, dynamic> toJson() => {
        "seq": seq,
        "at": at,
        "type": type_,
        if (legId != null) "legId": legId!,
        "data": data.map((k, v) => MapEntry(k, v)),
      };
}

class CallEvents {
  final String callId;
  final List<CallEvent> items;
  final String? nextCursor;

  const CallEvents({
    required this.callId,
    required this.items,
    this.nextCursor,
  });

  factory CallEvents.fromJson(Map<String, dynamic> json) => CallEvents(
        callId: json["callId"] as String,
        items: (json["items"] as List<dynamic>).map((e) => CallEvent.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "callId": callId,
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

/// One party (leg) of a call. Conference calls have more than two.
class CallParticipant {
  final String legId;
  final String role;
  final String kind;
  final String state;
  final bool held;
  final bool muted;
  final String? voiceAccountId;
  final String? number;
  final String? joinedAt;
  final String? leftAt;

  const CallParticipant({
    required this.legId,
    required this.role,
    required this.kind,
    required this.state,
    required this.held,
    required this.muted,
    this.voiceAccountId,
    this.number,
    this.joinedAt,
    this.leftAt,
  });

  factory CallParticipant.fromJson(Map<String, dynamic> json) => CallParticipant(
        legId: json["legId"] as String,
        role: json["role"] as String,
        kind: json["kind"] as String,
        state: json["state"] as String,
        held: json["held"] as bool,
        muted: json["muted"] as bool,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
        number: json["number"] == null ? null : json["number"] as String,
        joinedAt: json["joinedAt"] == null ? null : json["joinedAt"] as String,
        leftAt: json["leftAt"] == null ? null : json["leftAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "legId": legId,
        "role": role,
        "kind": kind,
        "state": state,
        "held": held,
        "muted": muted,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
        if (number != null) "number": number!,
        if (joinedAt != null) "joinedAt": joinedAt!,
        if (leftAt != null) "leftAt": leftAt!,
      };
}

class CallParticipants {
  final String callId;
  final String state;
  final bool conference;
  final List<CallParticipant> items;

  const CallParticipants({
    required this.callId,
    required this.state,
    required this.conference,
    required this.items,
  });

  factory CallParticipants.fromJson(Map<String, dynamic> json) => CallParticipants(
        callId: json["callId"] as String,
        state: json["state"] as String,
        conference: json["conference"] as bool,
        items: (json["items"] as List<dynamic>).map((e) => CallParticipant.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "callId": callId,
        "state": state,
        "conference": conference,
        "items": items.map((e) => e.toJson()).toList(),
      };
}

/// Timings of the call and the RTCP media quality samples the runtime collected per leg. `not_measured` when no samples exist (for example a call that never carried media).
class CallQuality {
  final String callId;
  final CallQualityTimings timings;
  final String mediaQuality;
  final List<CallQualityLegsItem> legs;

  const CallQuality({
    required this.callId,
    required this.timings,
    required this.mediaQuality,
    required this.legs,
  });

  factory CallQuality.fromJson(Map<String, dynamic> json) => CallQuality(
        callId: json["callId"] as String,
        timings: CallQualityTimings.fromJson(json["timings"] as Map<String, dynamic>),
        mediaQuality: json["mediaQuality"] as String,
        legs: (json["legs"] as List<dynamic>).map((e) => CallQualityLegsItem.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "callId": callId,
        "timings": timings.toJson(),
        "mediaQuality": mediaQuality,
        "legs": legs.map((e) => e.toJson()).toList(),
      };
}

class CallQualityLegsItem {
  final String legId;
  final int samples;
  final bool poor;
  final CallQualityLegsItemLast? last;
  final CallQualityLegsItemWorst? worst;

  const CallQualityLegsItem({
    required this.legId,
    required this.samples,
    required this.poor,
    this.last,
    this.worst,
  });

  factory CallQualityLegsItem.fromJson(Map<String, dynamic> json) => CallQualityLegsItem(
        legId: json["legId"] as String,
        samples: (json["samples"] as num).toInt(),
        poor: json["poor"] as bool,
        last: json["last"] == null ? null : CallQualityLegsItemLast.fromJson(json["last"] as Map<String, dynamic>),
        worst: json["worst"] == null ? null : CallQualityLegsItemWorst.fromJson(json["worst"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "legId": legId,
        "samples": samples,
        "poor": poor,
        if (last != null) "last": last!.toJson(),
        if (worst != null) "worst": worst!.toJson(),
      };
}

class CallQualityLegsItemLast {
  final String at;
  final num? jitterMs;
  final num? lossPercent;
  final num? rttMs;

  const CallQualityLegsItemLast({
    required this.at,
    this.jitterMs,
    this.lossPercent,
    this.rttMs,
  });

  factory CallQualityLegsItemLast.fromJson(Map<String, dynamic> json) => CallQualityLegsItemLast(
        at: json["at"] as String,
        jitterMs: json["jitterMs"] == null ? null : json["jitterMs"] as num,
        lossPercent: json["lossPercent"] == null ? null : json["lossPercent"] as num,
        rttMs: json["rttMs"] == null ? null : json["rttMs"] as num,
      );

  Map<String, dynamic> toJson() => {
        "at": at,
        if (jitterMs != null) "jitterMs": jitterMs!,
        if (lossPercent != null) "lossPercent": lossPercent!,
        if (rttMs != null) "rttMs": rttMs!,
      };
}

class CallQualityLegsItemWorst {
  final num? jitterMs;
  final num? lossPercent;
  final num? rttMs;

  const CallQualityLegsItemWorst({
    this.jitterMs,
    this.lossPercent,
    this.rttMs,
  });

  factory CallQualityLegsItemWorst.fromJson(Map<String, dynamic> json) => CallQualityLegsItemWorst(
        jitterMs: json["jitterMs"] == null ? null : json["jitterMs"] as num,
        lossPercent: json["lossPercent"] == null ? null : json["lossPercent"] as num,
        rttMs: json["rttMs"] == null ? null : json["rttMs"] as num,
      );

  Map<String, dynamic> toJson() => {
        if (jitterMs != null) "jitterMs": jitterMs!,
        if (lossPercent != null) "lossPercent": lossPercent!,
        if (rttMs != null) "rttMs": rttMs!,
      };
}

class CallQualityTimings {
  final num? setupSeconds;
  final num? ringSeconds;
  final int? talkSeconds;

  const CallQualityTimings({
    this.setupSeconds,
    this.ringSeconds,
    this.talkSeconds,
  });

  factory CallQualityTimings.fromJson(Map<String, dynamic> json) => CallQualityTimings(
        setupSeconds: json["setupSeconds"] == null ? null : json["setupSeconds"] as num,
        ringSeconds: json["ringSeconds"] == null ? null : json["ringSeconds"] as num,
        talkSeconds: json["talkSeconds"] == null ? null : (json["talkSeconds"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        if (setupSeconds != null) "setupSeconds": setupSeconds!,
        if (ringSeconds != null) "ringSeconds": ringSeconds!,
        if (talkSeconds != null) "talkSeconds": talkSeconds!,
      };
}

/// The AI summary of a call. It is machine generated and may contain errors.
class CallSummary {
  final String callId;
  final String transcriptId;
  final bool aiGenerated;
  final String label;
  final String language;
  final String text;
  final String createdAt;

  const CallSummary({
    required this.callId,
    required this.transcriptId,
    required this.aiGenerated,
    required this.label,
    required this.language,
    required this.text,
    required this.createdAt,
  });

  factory CallSummary.fromJson(Map<String, dynamic> json) => CallSummary(
        callId: json["callId"] as String,
        transcriptId: json["transcriptId"] as String,
        aiGenerated: json["aiGenerated"] as bool,
        label: json["label"] as String,
        language: json["language"] as String,
        text: json["text"] as String,
        createdAt: json["createdAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "callId": callId,
        "transcriptId": transcriptId,
        "aiGenerated": aiGenerated,
        "label": label,
        "language": language,
        "text": text,
        "createdAt": createdAt,
      };
}

class CallWhatsapp {
  final String connectionId;
  final String phoneNumberId;
  final String? callId;

  const CallWhatsapp({
    required this.connectionId,
    required this.phoneNumberId,
    this.callId,
  });

  factory CallWhatsapp.fromJson(Map<String, dynamic> json) => CallWhatsapp(
        connectionId: json["connectionId"] as String,
        phoneNumberId: json["phoneNumberId"] as String,
        callId: json["callId"] == null ? null : json["callId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "connectionId": connectionId,
        "phoneNumberId": phoneNumberId,
        if (callId != null) "callId": callId!,
      };
}

class ChannelsUsage {
  final int activeCalls;
  final int originating;
  final int maxConcurrentCalls;
  final int callsPerMinute;
  final ChannelsUsageVoiceAccounts voiceAccounts;

  const ChannelsUsage({
    required this.activeCalls,
    required this.originating,
    required this.maxConcurrentCalls,
    required this.callsPerMinute,
    required this.voiceAccounts,
  });

  factory ChannelsUsage.fromJson(Map<String, dynamic> json) => ChannelsUsage(
        activeCalls: (json["activeCalls"] as num).toInt(),
        originating: (json["originating"] as num).toInt(),
        maxConcurrentCalls: (json["maxConcurrentCalls"] as num).toInt(),
        callsPerMinute: (json["callsPerMinute"] as num).toInt(),
        voiceAccounts: ChannelsUsageVoiceAccounts.fromJson(json["voiceAccounts"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "activeCalls": activeCalls,
        "originating": originating,
        "maxConcurrentCalls": maxConcurrentCalls,
        "callsPerMinute": callsPerMinute,
        "voiceAccounts": voiceAccounts.toJson(),
      };
}

class ChannelsUsageVoiceAccounts {
  final int count;
  final int max;

  const ChannelsUsageVoiceAccounts({
    required this.count,
    required this.max,
  });

  factory ChannelsUsageVoiceAccounts.fromJson(Map<String, dynamic> json) => ChannelsUsageVoiceAccounts(
        count: (json["count"] as num).toInt(),
        max: (json["max"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "count": count,
        "max": max,
      };
}

class CreateAiAgentRequest {
  final String kind;
  final String name;
  final String? tenantId;

  const CreateAiAgentRequest({
    required this.kind,
    required this.name,
    this.tenantId,
  });

  factory CreateAiAgentRequest.fromJson(Map<String, dynamic> json) => CreateAiAgentRequest(
        kind: json["kind"] as String,
        name: json["name"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "kind": kind,
        "name": name,
        if (tenantId != null) "tenantId": tenantId!,
      };
}

class CreateCallConferenceRequest {
  final List<String> targetVoiceAccountIds;

  const CreateCallConferenceRequest({
    required this.targetVoiceAccountIds,
  });

  factory CreateCallConferenceRequest.fromJson(Map<String, dynamic> json) => CreateCallConferenceRequest(
        targetVoiceAccountIds: (json["targetVoiceAccountIds"] as List<dynamic>).map((e) => e as String).toList(),
      );

  Map<String, dynamic> toJson() => {
        "targetVoiceAccountIds": targetVoiceAccountIds.map((e) => e).toList(),
      };
}

class CreateCallRequest {
  final String voiceAccountId;
  final String destination;
  final String? mode;
  final String? aiAgentId;
  final String? language;
  final Map<String, String>? metadata;

  const CreateCallRequest({
    required this.voiceAccountId,
    required this.destination,
    this.mode,
    this.aiAgentId,
    this.language,
    this.metadata,
  });

  factory CreateCallRequest.fromJson(Map<String, dynamic> json) => CreateCallRequest(
        voiceAccountId: json["voiceAccountId"] as String,
        destination: json["destination"] as String,
        mode: json["mode"] == null ? null : json["mode"] as String,
        aiAgentId: json["aiAgentId"] == null ? null : json["aiAgentId"] as String,
        language: json["language"] == null ? null : json["language"] as String,
        metadata: json["metadata"] == null ? null : (json["metadata"] as Map<String, dynamic>).map((k, v) => MapEntry(k, v as String)),
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
        "destination": destination,
        if (mode != null) "mode": mode!,
        if (aiAgentId != null) "aiAgentId": aiAgentId!,
        if (language != null) "language": language!,
        if (metadata != null) "metadata": metadata!.map((k, v) => MapEntry(k, v)),
      };
}

class CreateCallResponse {
  final String callId;
  final String status;

  const CreateCallResponse({
    required this.callId,
    required this.status,
  });

  factory CreateCallResponse.fromJson(Map<String, dynamic> json) => CreateCallResponse(
        callId: json["callId"] as String,
        status: json["status"] as String,
      );

  Map<String, dynamic> toJson() => {
        "callId": callId,
        "status": status,
      };
}

class CreateIvrFlowRequest {
  final String name;
  final String? description;
  final String? tenantId;
  final List<String> languages;
  final String defaultLanguage;
  final List<CreateIvrFlowRequestPromptsItem>? prompts;

  const CreateIvrFlowRequest({
    required this.name,
    this.description,
    this.tenantId,
    required this.languages,
    required this.defaultLanguage,
    this.prompts,
  });

  factory CreateIvrFlowRequest.fromJson(Map<String, dynamic> json) => CreateIvrFlowRequest(
        name: json["name"] as String,
        description: json["description"] == null ? null : json["description"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        languages: (json["languages"] as List<dynamic>).map((e) => e as String).toList(),
        defaultLanguage: json["defaultLanguage"] as String,
        prompts: json["prompts"] == null ? null : (json["prompts"] as List<dynamic>).map((e) => CreateIvrFlowRequestPromptsItem.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "name": name,
        if (description != null) "description": description!,
        if (tenantId != null) "tenantId": tenantId!,
        "languages": languages.map((e) => e).toList(),
        "defaultLanguage": defaultLanguage,
        if (prompts != null) "prompts": prompts!.map((e) => e.toJson()).toList(),
      };
}

class CreateIvrFlowRequestPromptsItem {
  final String key;
  final String lang;
  final String text;

  const CreateIvrFlowRequestPromptsItem({
    required this.key,
    required this.lang,
    required this.text,
  });

  factory CreateIvrFlowRequestPromptsItem.fromJson(Map<String, dynamic> json) => CreateIvrFlowRequestPromptsItem(
        key: json["key"] as String,
        lang: json["lang"] as String,
        text: json["text"] as String,
      );

  Map<String, dynamic> toJson() => {
        "key": key,
        "lang": lang,
        "text": text,
      };
}

class CreateVoiceAccountRequest {
  final String tenantId;
  final String displayName;
  final String? externalRef;
  final String? outboundDid;
  final List<String>? allowedPrefixes;
  final List<String>? codecs;
  final int? maxContacts;
  final bool? webrtc;
  final String? dtmfMode;
  final String? incomingMode;

  const CreateVoiceAccountRequest({
    required this.tenantId,
    required this.displayName,
    this.externalRef,
    this.outboundDid,
    this.allowedPrefixes,
    this.codecs,
    this.maxContacts,
    this.webrtc,
    this.dtmfMode,
    this.incomingMode,
  });

  factory CreateVoiceAccountRequest.fromJson(Map<String, dynamic> json) => CreateVoiceAccountRequest(
        tenantId: json["tenantId"] as String,
        displayName: json["displayName"] as String,
        externalRef: json["externalRef"] == null ? null : json["externalRef"] as String,
        outboundDid: json["outboundDid"] == null ? null : json["outboundDid"] as String,
        allowedPrefixes: json["allowedPrefixes"] == null ? null : (json["allowedPrefixes"] as List<dynamic>).map((e) => e as String).toList(),
        codecs: json["codecs"] == null ? null : (json["codecs"] as List<dynamic>).map((e) => e as String).toList(),
        maxContacts: json["maxContacts"] == null ? null : (json["maxContacts"] as num).toInt(),
        webrtc: json["webrtc"] == null ? null : json["webrtc"] as bool,
        dtmfMode: json["dtmfMode"] == null ? null : json["dtmfMode"] as String,
        incomingMode: json["incomingMode"] == null ? null : json["incomingMode"] as String,
      );

  Map<String, dynamic> toJson() => {
        "tenantId": tenantId,
        "displayName": displayName,
        if (externalRef != null) "externalRef": externalRef!,
        if (outboundDid != null) "outboundDid": outboundDid!,
        if (allowedPrefixes != null) "allowedPrefixes": allowedPrefixes!.map((e) => e).toList(),
        if (codecs != null) "codecs": codecs!.map((e) => e).toList(),
        if (maxContacts != null) "maxContacts": maxContacts!,
        if (webrtc != null) "webrtc": webrtc!,
        if (dtmfMode != null) "dtmfMode": dtmfMode!,
        if (incomingMode != null) "incomingMode": incomingMode!,
      };
}

class CreateWebrtcSessionRequest {
  final String voiceAccountId;

  const CreateWebrtcSessionRequest({
    required this.voiceAccountId,
  });

  factory CreateWebrtcSessionRequest.fromJson(Map<String, dynamic> json) => CreateWebrtcSessionRequest(
        voiceAccountId: json["voiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
      };
}

class CreateWebrtcWsTicketRequest {
  final String voiceAccountId;

  const CreateWebrtcWsTicketRequest({
    required this.voiceAccountId,
  });

  factory CreateWebrtcWsTicketRequest.fromJson(Map<String, dynamic> json) => CreateWebrtcWsTicketRequest(
        voiceAccountId: json["voiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
      };
}

class CreateWhatsAppCallRequest {
  final String connectionId;
  final String voiceAccountId;
  final String to;
  final Map<String, String>? metadata;

  const CreateWhatsAppCallRequest({
    required this.connectionId,
    required this.voiceAccountId,
    required this.to,
    this.metadata,
  });

  factory CreateWhatsAppCallRequest.fromJson(Map<String, dynamic> json) => CreateWhatsAppCallRequest(
        connectionId: json["connectionId"] as String,
        voiceAccountId: json["voiceAccountId"] as String,
        to: json["to"] as String,
        metadata: json["metadata"] == null ? null : (json["metadata"] as Map<String, dynamic>).map((k, v) => MapEntry(k, v as String)),
      );

  Map<String, dynamic> toJson() => {
        "connectionId": connectionId,
        "voiceAccountId": voiceAccountId,
        "to": to,
        if (metadata != null) "metadata": metadata!.map((k, v) => MapEntry(k, v)),
      };
}

class CreateWhatsAppCallResponse {
  final String id;
  final String state;
  final String to;
  final String connectionId;
  final String voiceAccountId;

  const CreateWhatsAppCallResponse({
    required this.id,
    required this.state,
    required this.to,
    required this.connectionId,
    required this.voiceAccountId,
  });

  factory CreateWhatsAppCallResponse.fromJson(Map<String, dynamic> json) => CreateWhatsAppCallResponse(
        id: json["id"] as String,
        state: json["state"] as String,
        to: json["to"] as String,
        connectionId: json["connectionId"] as String,
        voiceAccountId: json["voiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "state": state,
        "to": to,
        "connectionId": connectionId,
        "voiceAccountId": voiceAccountId,
      };
}

/// A phone or browser of a voice account. The push token is stored encrypted and only its last characters are shown.
class Device {
  final String id;
  final String voiceAccountId;
  final String tenantId;
  final String installationId;
  final String platform;
  final String? label;
  final String? appVersion;
  final DevicePush push;
  final String state;
  final String? revokedAt;
  final String lastSeenAt;
  final String createdAt;
  final String updatedAt;

  const Device({
    required this.id,
    required this.voiceAccountId,
    required this.tenantId,
    required this.installationId,
    required this.platform,
    this.label,
    this.appVersion,
    required this.push,
    required this.state,
    this.revokedAt,
    required this.lastSeenAt,
    required this.createdAt,
    required this.updatedAt,
  });

  factory Device.fromJson(Map<String, dynamic> json) => Device(
        id: json["id"] as String,
        voiceAccountId: json["voiceAccountId"] as String,
        tenantId: json["tenantId"] as String,
        installationId: json["installationId"] as String,
        platform: json["platform"] as String,
        label: json["label"] == null ? null : json["label"] as String,
        appVersion: json["appVersion"] == null ? null : json["appVersion"] as String,
        push: DevicePush.fromJson(json["push"] as Map<String, dynamic>),
        state: json["state"] as String,
        revokedAt: json["revokedAt"] == null ? null : json["revokedAt"] as String,
        lastSeenAt: json["lastSeenAt"] as String,
        createdAt: json["createdAt"] as String,
        updatedAt: json["updatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "voiceAccountId": voiceAccountId,
        "tenantId": tenantId,
        "installationId": installationId,
        "platform": platform,
        if (label != null) "label": label!,
        if (appVersion != null) "appVersion": appVersion!,
        "push": push.toJson(),
        "state": state,
        if (revokedAt != null) "revokedAt": revokedAt!,
        "lastSeenAt": lastSeenAt,
        "createdAt": createdAt,
        "updatedAt": updatedAt,
      };
}

class DevicePush {
  final String kind;
  final String? environment;
  final String? tokenSuffix;

  const DevicePush({
    required this.kind,
    this.environment,
    this.tokenSuffix,
  });

  factory DevicePush.fromJson(Map<String, dynamic> json) => DevicePush(
        kind: json["kind"] as String,
        environment: json["environment"] == null ? null : json["environment"] as String,
        tokenSuffix: json["tokenSuffix"] == null ? null : json["tokenSuffix"] as String,
      );

  Map<String, dynamic> toJson() => {
        "kind": kind,
        if (environment != null) "environment": environment!,
        if (tokenSuffix != null) "tokenSuffix": tokenSuffix!,
      };
}

/// A number allocated to the application.
class Did {
  final String number;
  final String? tenantId;
  final String label;
  final String? inboundVoiceAccountId;
  final bool usableAsCallerId;

  const Did({
    required this.number,
    this.tenantId,
    required this.label,
    this.inboundVoiceAccountId,
    required this.usableAsCallerId,
  });

  factory Did.fromJson(Map<String, dynamic> json) => Did(
        number: json["number"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        label: json["label"] as String,
        inboundVoiceAccountId: json["inboundVoiceAccountId"] == null ? null : json["inboundVoiceAccountId"] as String,
        usableAsCallerId: json["usableAsCallerId"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "number": number,
        if (tenantId != null) "tenantId": tenantId!,
        "label": label,
        if (inboundVoiceAccountId != null) "inboundVoiceAccountId": inboundVoiceAccountId!,
        "usableAsCallerId": usableAsCallerId,
      };
}

/// The routing of one of the application's numbers. `apply_required`: the owner must apply the SIP configuration before the route takes effect.
class DidRoute {
  final String did;
  final String label;
  final String trunk;
  final dynamic target;
  final String effective;

  const DidRoute({
    required this.did,
    required this.label,
    required this.trunk,
    this.target,
    required this.effective,
  });

  factory DidRoute.fromJson(Map<String, dynamic> json) => DidRoute(
        did: json["did"] as String,
        label: json["label"] as String,
        trunk: json["trunk"] as String,
        target: json["target"],
        effective: json["effective"] as String,
      );

  Map<String, dynamic> toJson() => {
        "did": did,
        "label": label,
        "trunk": trunk,
        "target": target,
        "effective": effective,
      };
}

/// Every failure uses this envelope.
class ErrorEnvelope {
  final ErrorEnvelopeError error;
  final String? requestId;

  const ErrorEnvelope({
    required this.error,
    this.requestId,
  });

  factory ErrorEnvelope.fromJson(Map<String, dynamic> json) => ErrorEnvelope(
        error: ErrorEnvelopeError.fromJson(json["error"] as Map<String, dynamic>),
        requestId: json["requestId"] == null ? null : json["requestId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "error": error.toJson(),
        if (requestId != null) "requestId": requestId!,
      };
}

class ErrorEnvelopeError {
  final String code;
  final String message;

  const ErrorEnvelopeError({
    required this.code,
    required this.message,
  });

  factory ErrorEnvelopeError.fromJson(Map<String, dynamic> json) => ErrorEnvelopeError(
        code: json["code"] as String,
        message: json["message"] as String,
      );

  Map<String, dynamic> toJson() => {
        "code": code,
        "message": message,
      };
}

class ForwardCallRequest {
  final String targetVoiceAccountId;

  const ForwardCallRequest({
    required this.targetVoiceAccountId,
  });

  factory ForwardCallRequest.fromJson(Map<String, dynamic> json) => ForwardCallRequest(
        targetVoiceAccountId: json["targetVoiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "targetVoiceAccountId": targetVoiceAccountId,
      };
}

class HangupCallRequest {
  final String? reason;

  const HangupCallRequest({
    this.reason,
  });

  factory HangupCallRequest.fromJson(Map<String, dynamic> json) => HangupCallRequest(
        reason: json["reason"] == null ? null : json["reason"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (reason != null) "reason": reason!,
      };
}

class HangupCallResponse {
  final bool ok;

  const HangupCallResponse({
    required this.ok,
  });

  factory HangupCallResponse.fromJson(Map<String, dynamic> json) => HangupCallResponse(
        ok: json["ok"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "ok": ok,
      };
}

class HealthResponse {
  final String status;

  const HealthResponse({
    required this.status,
  });

  factory HealthResponse.fromJson(Map<String, dynamic> json) => HealthResponse(
        status: json["status"] as String,
      );

  Map<String, dynamic> toJson() => {
        "status": status,
      };
}

class HoldCallRequest {
  final String? legId;
  final String? voiceAccountId;

  const HoldCallRequest({
    this.legId,
    this.voiceAccountId,
  });

  factory HoldCallRequest.fromJson(Map<String, dynamic> json) => HoldCallRequest(
        legId: json["legId"] == null ? null : json["legId"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (legId != null) "legId": legId!,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
      };
}

/// One RTCIceServer entry. `username`/`credential` are short-lived TURN credentials; never log or store them.
class IceServer {
  final List<String> urls;
  final String? username;
  final String? credential;

  const IceServer({
    required this.urls,
    this.username,
    this.credential,
  });

  factory IceServer.fromJson(Map<String, dynamic> json) => IceServer(
        urls: (json["urls"] as List<dynamic>).map((e) => e as String).toList(),
        username: json["username"] == null ? null : json["username"] as String,
        credential: json["credential"] == null ? null : json["credential"] as String,
      );

  Map<String, dynamic> toJson() => {
        "urls": urls.map((e) => e).toList(),
        if (username != null) "username": username!,
        if (credential != null) "credential": credential!,
      };
}

/// A call-back request stored by a callback node of the application's flow.
class IvrCallback {
  final String id;
  final String sessionId;
  final String flowId;
  final String node;
  final String number;
  final String? did;
  final String state;
  final String dueAt;
  final String createdAt;

  const IvrCallback({
    required this.id,
    required this.sessionId,
    required this.flowId,
    required this.node,
    required this.number,
    this.did,
    required this.state,
    required this.dueAt,
    required this.createdAt,
  });

  factory IvrCallback.fromJson(Map<String, dynamic> json) => IvrCallback(
        id: json["id"] as String,
        sessionId: json["sessionId"] as String,
        flowId: json["flowId"] as String,
        node: json["node"] as String,
        number: json["number"] as String,
        did: json["did"] == null ? null : json["did"] as String,
        state: json["state"] as String,
        dueAt: json["dueAt"] as String,
        createdAt: json["createdAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "sessionId": sessionId,
        "flowId": flowId,
        "node": node,
        "number": number,
        if (did != null) "did": did!,
        "state": state,
        "dueAt": dueAt,
        "createdAt": createdAt,
      };
}

/// An IVR flow owned by the application. Calls use the published version.
class IvrFlow {
  final String id;
  final String name;
  final String description;
  final String? tenantId;
  final List<String> languages;
  final String defaultLanguage;
  final int draftRev;
  final String draftUpdatedAt;
  final int? publishedVersion;
  final String? publishedAt;
  final bool archived;
  final List<String> routedDids;
  final int errorCount;
  final int warningCount;
  final String createdAt;
  final String updatedAt;

  const IvrFlow({
    required this.id,
    required this.name,
    required this.description,
    this.tenantId,
    required this.languages,
    required this.defaultLanguage,
    required this.draftRev,
    required this.draftUpdatedAt,
    this.publishedVersion,
    this.publishedAt,
    required this.archived,
    required this.routedDids,
    required this.errorCount,
    required this.warningCount,
    required this.createdAt,
    required this.updatedAt,
  });

  factory IvrFlow.fromJson(Map<String, dynamic> json) => IvrFlow(
        id: json["id"] as String,
        name: json["name"] as String,
        description: json["description"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        languages: (json["languages"] as List<dynamic>).map((e) => e as String).toList(),
        defaultLanguage: json["defaultLanguage"] as String,
        draftRev: (json["draftRev"] as num).toInt(),
        draftUpdatedAt: json["draftUpdatedAt"] as String,
        publishedVersion: json["publishedVersion"] == null ? null : (json["publishedVersion"] as num).toInt(),
        publishedAt: json["publishedAt"] == null ? null : json["publishedAt"] as String,
        archived: json["archived"] as bool,
        routedDids: (json["routedDids"] as List<dynamic>).map((e) => e as String).toList(),
        errorCount: (json["errorCount"] as num).toInt(),
        warningCount: (json["warningCount"] as num).toInt(),
        createdAt: json["createdAt"] as String,
        updatedAt: json["updatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "name": name,
        "description": description,
        if (tenantId != null) "tenantId": tenantId!,
        "languages": languages.map((e) => e).toList(),
        "defaultLanguage": defaultLanguage,
        "draftRev": draftRev,
        "draftUpdatedAt": draftUpdatedAt,
        if (publishedVersion != null) "publishedVersion": publishedVersion!,
        if (publishedAt != null) "publishedAt": publishedAt!,
        "archived": archived,
        "routedDids": routedDids.map((e) => e).toList(),
        "errorCount": errorCount,
        "warningCount": warningCount,
        "createdAt": createdAt,
        "updatedAt": updatedAt,
      };
}

class IvrFlowDetail {
  final String id;
  final String name;
  final String description;
  final String? tenantId;
  final List<String> languages;
  final String defaultLanguage;
  final int draftRev;
  final String draftUpdatedAt;
  final int? publishedVersion;
  final String? publishedAt;
  final bool archived;
  final List<String> routedDids;
  final int errorCount;
  final int warningCount;
  final String createdAt;
  final String updatedAt;
  final dynamic graph;
  final List<IvrIssue> issues;
  final List<IvrVersion> versions;

  const IvrFlowDetail({
    required this.id,
    required this.name,
    required this.description,
    this.tenantId,
    required this.languages,
    required this.defaultLanguage,
    required this.draftRev,
    required this.draftUpdatedAt,
    this.publishedVersion,
    this.publishedAt,
    required this.archived,
    required this.routedDids,
    required this.errorCount,
    required this.warningCount,
    required this.createdAt,
    required this.updatedAt,
    this.graph,
    required this.issues,
    required this.versions,
  });

  factory IvrFlowDetail.fromJson(Map<String, dynamic> json) => IvrFlowDetail(
        id: json["id"] as String,
        name: json["name"] as String,
        description: json["description"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        languages: (json["languages"] as List<dynamic>).map((e) => e as String).toList(),
        defaultLanguage: json["defaultLanguage"] as String,
        draftRev: (json["draftRev"] as num).toInt(),
        draftUpdatedAt: json["draftUpdatedAt"] as String,
        publishedVersion: json["publishedVersion"] == null ? null : (json["publishedVersion"] as num).toInt(),
        publishedAt: json["publishedAt"] == null ? null : json["publishedAt"] as String,
        archived: json["archived"] as bool,
        routedDids: (json["routedDids"] as List<dynamic>).map((e) => e as String).toList(),
        errorCount: (json["errorCount"] as num).toInt(),
        warningCount: (json["warningCount"] as num).toInt(),
        createdAt: json["createdAt"] as String,
        updatedAt: json["updatedAt"] as String,
        graph: json["graph"],
        issues: (json["issues"] as List<dynamic>).map((e) => IvrIssue.fromJson(e as Map<String, dynamic>)).toList(),
        versions: (json["versions"] as List<dynamic>).map((e) => IvrVersion.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "name": name,
        "description": description,
        if (tenantId != null) "tenantId": tenantId!,
        "languages": languages.map((e) => e).toList(),
        "defaultLanguage": defaultLanguage,
        "draftRev": draftRev,
        "draftUpdatedAt": draftUpdatedAt,
        if (publishedVersion != null) "publishedVersion": publishedVersion!,
        if (publishedAt != null) "publishedAt": publishedAt!,
        "archived": archived,
        "routedDids": routedDids.map((e) => e).toList(),
        "errorCount": errorCount,
        "warningCount": warningCount,
        "createdAt": createdAt,
        "updatedAt": updatedAt,
        "graph": graph,
        "issues": issues.map((e) => e.toJson()).toList(),
        "versions": versions.map((e) => e.toJson()).toList(),
      };
}

class IvrIssue {
  final String severity;
  final String code;
  final String? nodeId;
  final String path;
  final String message;

  const IvrIssue({
    required this.severity,
    required this.code,
    this.nodeId,
    required this.path,
    required this.message,
  });

  factory IvrIssue.fromJson(Map<String, dynamic> json) => IvrIssue(
        severity: json["severity"] as String,
        code: json["code"] as String,
        nodeId: json["nodeId"] == null ? null : json["nodeId"] as String,
        path: json["path"] as String,
        message: json["message"] as String,
      );

  Map<String, dynamic> toJson() => {
        "severity": severity,
        "code": code,
        if (nodeId != null) "nodeId": nodeId!,
        "path": path,
        "message": message,
      };
}

/// A spoken prompt of one of the application's IVR flows (text and/or audio). The audio hash and provider settings are not exposed.
class IvrPrompt {
  final String id;
  final String ownerKind;
  final String ownerId;
  final String key;
  final String lang;
  final String? text;
  final String? source;
  final bool hasAudio;
  final int? durationMs;
  final String updatedAt;

  const IvrPrompt({
    required this.id,
    required this.ownerKind,
    required this.ownerId,
    required this.key,
    required this.lang,
    this.text,
    this.source,
    required this.hasAudio,
    this.durationMs,
    required this.updatedAt,
  });

  factory IvrPrompt.fromJson(Map<String, dynamic> json) => IvrPrompt(
        id: json["id"] as String,
        ownerKind: json["ownerKind"] as String,
        ownerId: json["ownerId"] as String,
        key: json["key"] as String,
        lang: json["lang"] as String,
        text: json["text"] == null ? null : json["text"] as String,
        source: json["source"] == null ? null : json["source"] as String,
        hasAudio: json["hasAudio"] as bool,
        durationMs: json["durationMs"] == null ? null : (json["durationMs"] as num).toInt(),
        updatedAt: json["updatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "ownerKind": ownerKind,
        "ownerId": ownerId,
        "key": key,
        "lang": lang,
        if (text != null) "text": text!,
        if (source != null) "source": source!,
        "hasAudio": hasAudio,
        if (durationMs != null) "durationMs": durationMs!,
        "updatedAt": updatedAt,
      };
}

/// One execution of a flow (the call's session id).
class IvrRun {
  final String sessionId;
  final String flowId;
  final String flowName;
  final int version;
  final String startedAt;
  final String? endedAt;
  final String? outcome;
  final String lang;
  final int steps;
  final List<IvrRunPathItem> path;
  final String? error;

  const IvrRun({
    required this.sessionId,
    required this.flowId,
    required this.flowName,
    required this.version,
    required this.startedAt,
    this.endedAt,
    this.outcome,
    required this.lang,
    required this.steps,
    required this.path,
    this.error,
  });

  factory IvrRun.fromJson(Map<String, dynamic> json) => IvrRun(
        sessionId: json["sessionId"] as String,
        flowId: json["flowId"] as String,
        flowName: json["flowName"] as String,
        version: (json["version"] as num).toInt(),
        startedAt: json["startedAt"] as String,
        endedAt: json["endedAt"] == null ? null : json["endedAt"] as String,
        outcome: json["outcome"] == null ? null : json["outcome"] as String,
        lang: json["lang"] as String,
        steps: (json["steps"] as num).toInt(),
        path: (json["path"] as List<dynamic>).map((e) => IvrRunPathItem.fromJson(e as Map<String, dynamic>)).toList(),
        error: json["error"] == null ? null : json["error"] as String,
      );

  Map<String, dynamic> toJson() => {
        "sessionId": sessionId,
        "flowId": flowId,
        "flowName": flowName,
        "version": version,
        "startedAt": startedAt,
        if (endedAt != null) "endedAt": endedAt!,
        if (outcome != null) "outcome": outcome!,
        "lang": lang,
        "steps": steps,
        "path": path.map((e) => e.toJson()).toList(),
        if (error != null) "error": error!,
      };
}

class IvrRunPathItem {
  final String node;
  final String type_;
  final String at;

  const IvrRunPathItem({
    required this.node,
    required this.type_,
    required this.at,
  });

  factory IvrRunPathItem.fromJson(Map<String, dynamic> json) => IvrRunPathItem(
        node: json["node"] as String,
        type_: json["type"] as String,
        at: json["at"] as String,
      );

  Map<String, dynamic> toJson() => {
        "node": node,
        "type": type_,
        "at": at,
      };
}

class IvrVersion {
  final int version;
  final String createdAt;
  final String createdBy;
  final String note;
  final int nodeCount;
  final List<String> languages;
  final bool hasExternalTransfer;
  final bool published;

  const IvrVersion({
    required this.version,
    required this.createdAt,
    required this.createdBy,
    required this.note,
    required this.nodeCount,
    required this.languages,
    required this.hasExternalTransfer,
    required this.published,
  });

  factory IvrVersion.fromJson(Map<String, dynamic> json) => IvrVersion(
        version: (json["version"] as num).toInt(),
        createdAt: json["createdAt"] as String,
        createdBy: json["createdBy"] as String,
        note: json["note"] as String,
        nodeCount: (json["nodeCount"] as num).toInt(),
        languages: (json["languages"] as List<dynamic>).map((e) => e as String).toList(),
        hasExternalTransfer: json["hasExternalTransfer"] as bool,
        published: json["published"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "version": version,
        "createdAt": createdAt,
        "createdBy": createdBy,
        "note": note,
        "nodeCount": nodeCount,
        "languages": languages.map((e) => e).toList(),
        "hasExternalTransfer": hasExternalTransfer,
        "published": published,
      };
}

class ListAiAgentsResponse {
  final List<AiAgent> items;

  const ListAiAgentsResponse({
    required this.items,
  });

  factory ListAiAgentsResponse.fromJson(Map<String, dynamic> json) => ListAiAgentsResponse(
        items: (json["items"] as List<dynamic>).map((e) => AiAgent.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
      };
}

class ListAiDisclosureTemplatesResponse {
  final List<AiDisclosureTemplate> items;

  const ListAiDisclosureTemplatesResponse({
    required this.items,
  });

  factory ListAiDisclosureTemplatesResponse.fromJson(Map<String, dynamic> json) => ListAiDisclosureTemplatesResponse(
        items: (json["items"] as List<dynamic>).map((e) => AiDisclosureTemplate.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
      };
}

class ListBizenlyWorkstationsResponse {
  final List<BizenlyWorkstation> items;

  const ListBizenlyWorkstationsResponse({
    required this.items,
  });

  factory ListBizenlyWorkstationsResponse.fromJson(Map<String, dynamic> json) => ListBizenlyWorkstationsResponse(
        items: (json["items"] as List<dynamic>).map((e) => BizenlyWorkstation.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
      };
}

class ListCallsResponse {
  final List<Call> items;
  final String? nextCursor;

  const ListCallsResponse({
    required this.items,
    this.nextCursor,
  });

  factory ListCallsResponse.fromJson(Map<String, dynamic> json) => ListCallsResponse(
        items: (json["items"] as List<dynamic>).map((e) => Call.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class ListDevicesResponse {
  final List<Device> items;
  final String? nextCursor;

  const ListDevicesResponse({
    required this.items,
    this.nextCursor,
  });

  factory ListDevicesResponse.fromJson(Map<String, dynamic> json) => ListDevicesResponse(
        items: (json["items"] as List<dynamic>).map((e) => Device.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class ListDidRoutesResponse {
  final List<DidRoute> items;

  const ListDidRoutesResponse({
    required this.items,
  });

  factory ListDidRoutesResponse.fromJson(Map<String, dynamic> json) => ListDidRoutesResponse(
        items: (json["items"] as List<dynamic>).map((e) => DidRoute.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
      };
}

class ListDidsResponse {
  final List<Did> items;
  final String? nextCursor;

  const ListDidsResponse({
    required this.items,
    this.nextCursor,
  });

  factory ListDidsResponse.fromJson(Map<String, dynamic> json) => ListDidsResponse(
        items: (json["items"] as List<dynamic>).map((e) => Did.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class ListIvrCallbacksResponse {
  final List<IvrCallback> items;

  const ListIvrCallbacksResponse({
    required this.items,
  });

  factory ListIvrCallbacksResponse.fromJson(Map<String, dynamic> json) => ListIvrCallbacksResponse(
        items: (json["items"] as List<dynamic>).map((e) => IvrCallback.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
      };
}

class ListIvrFlowVersionsResponse {
  final List<IvrVersion> items;

  const ListIvrFlowVersionsResponse({
    required this.items,
  });

  factory ListIvrFlowVersionsResponse.fromJson(Map<String, dynamic> json) => ListIvrFlowVersionsResponse(
        items: (json["items"] as List<dynamic>).map((e) => IvrVersion.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
      };
}

class ListIvrFlowsResponse {
  final List<IvrFlow> items;
  final String? nextCursor;

  const ListIvrFlowsResponse({
    required this.items,
    this.nextCursor,
  });

  factory ListIvrFlowsResponse.fromJson(Map<String, dynamic> json) => ListIvrFlowsResponse(
        items: (json["items"] as List<dynamic>).map((e) => IvrFlow.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class ListIvrPromptsResponse {
  final List<IvrPrompt> items;

  const ListIvrPromptsResponse({
    required this.items,
  });

  factory ListIvrPromptsResponse.fromJson(Map<String, dynamic> json) => ListIvrPromptsResponse(
        items: (json["items"] as List<dynamic>).map((e) => IvrPrompt.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
      };
}

class ListIvrRunsResponse {
  final List<IvrRun> items;
  final String? nextCursor;

  const ListIvrRunsResponse({
    required this.items,
    this.nextCursor,
  });

  factory ListIvrRunsResponse.fromJson(Map<String, dynamic> json) => ListIvrRunsResponse(
        items: (json["items"] as List<dynamic>).map((e) => IvrRun.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class ListMetaConnectionsResponse {
  final List<MetaConnection> items;

  const ListMetaConnectionsResponse({
    required this.items,
  });

  factory ListMetaConnectionsResponse.fromJson(Map<String, dynamic> json) => ListMetaConnectionsResponse(
        items: (json["items"] as List<dynamic>).map((e) => MetaConnection.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
      };
}

class ListRecordingsResponse {
  final List<Recording> items;
  final String? nextCursor;

  const ListRecordingsResponse({
    required this.items,
    this.nextCursor,
  });

  factory ListRecordingsResponse.fromJson(Map<String, dynamic> json) => ListRecordingsResponse(
        items: (json["items"] as List<dynamic>).map((e) => Recording.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class ListStatementsResponse {
  final List<UsageStatement> items;
  final String? nextCursor;

  const ListStatementsResponse({
    required this.items,
    this.nextCursor,
  });

  factory ListStatementsResponse.fromJson(Map<String, dynamic> json) => ListStatementsResponse(
        items: (json["items"] as List<dynamic>).map((e) => UsageStatement.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class ListTenantsResponse {
  final List<Tenant> items;
  final String? nextCursor;

  const ListTenantsResponse({
    required this.items,
    this.nextCursor,
  });

  factory ListTenantsResponse.fromJson(Map<String, dynamic> json) => ListTenantsResponse(
        items: (json["items"] as List<dynamic>).map((e) => Tenant.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class ListVoiceAccountsResponse {
  final List<VoiceAccount> items;
  final String? nextCursor;

  const ListVoiceAccountsResponse({
    required this.items,
    this.nextCursor,
  });

  factory ListVoiceAccountsResponse.fromJson(Map<String, dynamic> json) => ListVoiceAccountsResponse(
        items: (json["items"] as List<dynamic>).map((e) => VoiceAccount.fromJson(e as Map<String, dynamic>)).toList(),
        nextCursor: json["nextCursor"] == null ? null : json["nextCursor"] as String,
      );

  Map<String, dynamic> toJson() => {
        "items": items.map((e) => e.toJson()).toList(),
        if (nextCursor != null) "nextCursor": nextCursor!,
      };
}

class ListWebhooksResponse {
  final List<ListWebhooksResponseWebhooksItem> webhooks;

  const ListWebhooksResponse({
    required this.webhooks,
  });

  factory ListWebhooksResponse.fromJson(Map<String, dynamic> json) => ListWebhooksResponse(
        webhooks: (json["webhooks"] as List<dynamic>).map((e) => ListWebhooksResponseWebhooksItem.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "webhooks": webhooks.map((e) => e.toJson()).toList(),
      };
}

class ListWebhooksResponseWebhooksItem {
  final String id;
  final String url;
  final List<String> events;
  final bool enabled;

  const ListWebhooksResponseWebhooksItem({
    required this.id,
    required this.url,
    required this.events,
    required this.enabled,
  });

  factory ListWebhooksResponseWebhooksItem.fromJson(Map<String, dynamic> json) => ListWebhooksResponseWebhooksItem(
        id: json["id"] as String,
        url: json["url"] as String,
        events: (json["events"] as List<dynamic>).map((e) => e as String).toList(),
        enabled: json["enabled"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "url": url,
        "events": events.map((e) => e).toList(),
        "enabled": enabled,
      };
}

class Me {
  final MeApplication application;
  final List<String> scopes;
  final MeBinding? binding;
  final MeProfile? profile;
  final MeLimits limits;

  const Me({
    required this.application,
    required this.scopes,
    this.binding,
    this.profile,
    required this.limits,
  });

  factory Me.fromJson(Map<String, dynamic> json) => Me(
        application: MeApplication.fromJson(json["application"] as Map<String, dynamic>),
        scopes: (json["scopes"] as List<dynamic>).map((e) => e as String).toList(),
        binding: json["binding"] == null ? null : MeBinding.fromJson(json["binding"] as Map<String, dynamic>),
        profile: json["profile"] == null ? null : MeProfile.fromJson(json["profile"] as Map<String, dynamic>),
        limits: MeLimits.fromJson(json["limits"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "application": application.toJson(),
        "scopes": scopes.map((e) => e).toList(),
        if (binding != null) "binding": binding!.toJson(),
        if (profile != null) "profile": profile!.toJson(),
        "limits": limits.toJson(),
      };
}

class MeApplication {
  final String id;
  final String name;
  final String kind;
  final String status;
  final Map<String, dynamic> mapping;

  const MeApplication({
    required this.id,
    required this.name,
    required this.kind,
    required this.status,
    required this.mapping,
  });

  factory MeApplication.fromJson(Map<String, dynamic> json) => MeApplication(
        id: json["id"] as String,
        name: json["name"] as String,
        kind: json["kind"] as String,
        status: json["status"] as String,
        mapping: json["mapping"] as Map<String, dynamic>,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "name": name,
        "kind": kind,
        "status": status,
        "mapping": mapping,
      };
}

class MeBinding {
  final String? agencyId;
  final String? workstationId;
  final String? tenantId;
  final String? voiceAccountId;

  const MeBinding({
    this.agencyId,
    this.workstationId,
    this.tenantId,
    this.voiceAccountId,
  });

  factory MeBinding.fromJson(Map<String, dynamic> json) => MeBinding(
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        workstationId: json["workstationId"] == null ? null : json["workstationId"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (agencyId != null) "agencyId": agencyId!,
        if (workstationId != null) "workstationId": workstationId!,
        if (tenantId != null) "tenantId": tenantId!,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
      };
}

class MeLimits {
  final int maxVoiceAccounts;
  final int maxConcurrentCalls;
  final int callsPerMinute;
  final int requestsPerMinute;
  final bool allowOutbound;
  final List<String> allowedPrefixes;
  final MeLimitsRing ring;

  const MeLimits({
    required this.maxVoiceAccounts,
    required this.maxConcurrentCalls,
    required this.callsPerMinute,
    required this.requestsPerMinute,
    required this.allowOutbound,
    required this.allowedPrefixes,
    required this.ring,
  });

  factory MeLimits.fromJson(Map<String, dynamic> json) => MeLimits(
        maxVoiceAccounts: (json["maxVoiceAccounts"] as num).toInt(),
        maxConcurrentCalls: (json["maxConcurrentCalls"] as num).toInt(),
        callsPerMinute: (json["callsPerMinute"] as num).toInt(),
        requestsPerMinute: (json["requestsPerMinute"] as num).toInt(),
        allowOutbound: json["allowOutbound"] as bool,
        allowedPrefixes: (json["allowedPrefixes"] as List<dynamic>).map((e) => e as String).toList(),
        ring: MeLimitsRing.fromJson(json["ring"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "maxVoiceAccounts": maxVoiceAccounts,
        "maxConcurrentCalls": maxConcurrentCalls,
        "callsPerMinute": callsPerMinute,
        "requestsPerMinute": requestsPerMinute,
        "allowOutbound": allowOutbound,
        "allowedPrefixes": allowedPrefixes.map((e) => e).toList(),
        "ring": ring.toJson(),
      };
}

class MeLimitsRing {
  final bool enabled;
  final int ringTimeoutSec;
  final int joinTimeoutSec;
  final int reconnectSec;
  final String fallback;
  final bool directPush;
  final String pushTargets;
  final int maxDevicesPerVoiceAccount;

  const MeLimitsRing({
    required this.enabled,
    required this.ringTimeoutSec,
    required this.joinTimeoutSec,
    required this.reconnectSec,
    required this.fallback,
    required this.directPush,
    required this.pushTargets,
    required this.maxDevicesPerVoiceAccount,
  });

  factory MeLimitsRing.fromJson(Map<String, dynamic> json) => MeLimitsRing(
        enabled: json["enabled"] as bool,
        ringTimeoutSec: (json["ringTimeoutSec"] as num).toInt(),
        joinTimeoutSec: (json["joinTimeoutSec"] as num).toInt(),
        reconnectSec: (json["reconnectSec"] as num).toInt(),
        fallback: json["fallback"] as String,
        directPush: json["directPush"] as bool,
        pushTargets: json["pushTargets"] as String,
        maxDevicesPerVoiceAccount: (json["maxDevicesPerVoiceAccount"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "enabled": enabled,
        "ringTimeoutSec": ringTimeoutSec,
        "joinTimeoutSec": joinTimeoutSec,
        "reconnectSec": reconnectSec,
        "fallback": fallback,
        "directPush": directPush,
        "pushTargets": pushTargets,
        "maxDevicesPerVoiceAccount": maxDevicesPerVoiceAccount,
      };
}

class MeProfile {
  final String requireBinding;

  const MeProfile({
    required this.requireBinding,
  });

  factory MeProfile.fromJson(Map<String, dynamic> json) => MeProfile(
        requireBinding: json["requireBinding"] as String,
      );

  Map<String, dynamic> toJson() => {
        "requireBinding": requireBinding,
      };
}

/// For the claiming device only. `join.token` is single use and expires at `join.expiresAt`; never log or store it. The device sends a SIP INVITE to `extension` with the header `header: <token>`.
class MediaSession {
  final String callId;
  final String state;
  final MediaSessionJoin join;
  final MediaSessionSip sip;
  final MediaSessionWsTicket? wsTicket;
  final List<IceServer> iceServers;
  final String iceTransportPolicy;
  final String credentialsExpireAt;

  const MediaSession({
    required this.callId,
    required this.state,
    required this.join,
    required this.sip,
    this.wsTicket,
    required this.iceServers,
    required this.iceTransportPolicy,
    required this.credentialsExpireAt,
  });

  factory MediaSession.fromJson(Map<String, dynamic> json) => MediaSession(
        callId: json["callId"] as String,
        state: json["state"] as String,
        join: MediaSessionJoin.fromJson(json["join"] as Map<String, dynamic>),
        sip: MediaSessionSip.fromJson(json["sip"] as Map<String, dynamic>),
        wsTicket: json["wsTicket"] == null ? null : MediaSessionWsTicket.fromJson(json["wsTicket"] as Map<String, dynamic>),
        iceServers: (json["iceServers"] as List<dynamic>).map((e) => IceServer.fromJson(e as Map<String, dynamic>)).toList(),
        iceTransportPolicy: json["iceTransportPolicy"] as String,
        credentialsExpireAt: json["credentialsExpireAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "callId": callId,
        "state": state,
        "join": join.toJson(),
        "sip": sip.toJson(),
        if (wsTicket != null) "wsTicket": wsTicket!.toJson(),
        "iceServers": iceServers.map((e) => e.toJson()).toList(),
        "iceTransportPolicy": iceTransportPolicy,
        "credentialsExpireAt": credentialsExpireAt,
      };
}

class MediaSessionJoin {
  final String token;
  final String header;
  final String extension;
  final String expiresAt;

  const MediaSessionJoin({
    required this.token,
    required this.header,
    required this.extension,
    required this.expiresAt,
  });

  factory MediaSessionJoin.fromJson(Map<String, dynamic> json) => MediaSessionJoin(
        token: json["token"] as String,
        header: json["header"] as String,
        extension: json["extension"] as String,
        expiresAt: json["expiresAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "token": token,
        "header": header,
        "extension": extension,
        "expiresAt": expiresAt,
      };
}

class MediaSessionSip {
  final String? wssUrl;
  final String domain;
  final String username;
  final String extension;
  final bool certificateTrusted;

  const MediaSessionSip({
    this.wssUrl,
    required this.domain,
    required this.username,
    required this.extension,
    required this.certificateTrusted,
  });

  factory MediaSessionSip.fromJson(Map<String, dynamic> json) => MediaSessionSip(
        wssUrl: json["wssUrl"] == null ? null : json["wssUrl"] as String,
        domain: json["domain"] as String,
        username: json["username"] as String,
        extension: json["extension"] as String,
        certificateTrusted: json["certificateTrusted"] as bool,
      );

  Map<String, dynamic> toJson() => {
        if (wssUrl != null) "wssUrl": wssUrl!,
        "domain": domain,
        "username": username,
        "extension": extension,
        "certificateTrusted": certificateTrusted,
      };
}

/// Single-use WebSocket ticket (about a minute). Connect to `wsTicket.url`; `sip.wssUrl` alone is refused. Rejoin returns a fresh one.
class MediaSessionWsTicket {
  final String ticket;
  final String url;
  final String expiresAt;
  final int ttlSeconds;

  const MediaSessionWsTicket({
    required this.ticket,
    required this.url,
    required this.expiresAt,
    required this.ttlSeconds,
  });

  factory MediaSessionWsTicket.fromJson(Map<String, dynamic> json) => MediaSessionWsTicket(
        ticket: json["ticket"] as String,
        url: json["url"] as String,
        expiresAt: json["expiresAt"] as String,
        ttlSeconds: (json["ttlSeconds"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "ticket": ticket,
        "url": url,
        "expiresAt": expiresAt,
        "ttlSeconds": ttlSeconds,
      };
}

class MergeCallsRequest {
  final String otherCallId;

  const MergeCallsRequest({
    required this.otherCallId,
  });

  factory MergeCallsRequest.fromJson(Map<String, dynamic> json) => MergeCallsRequest(
        otherCallId: json["otherCallId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "otherCallId": otherCallId,
      };
}

/// A WhatsApp Business Calling connection of the application (official Meta Cloud API). The owner enters the Meta credentials; the application never sees them.
class MetaConnection {
  final String id;
  final String phoneNumberId;
  final String wabaId;
  final String businessNumber;
  final String? tenantId;
  final String state;
  final List<String> blockers;
  final String callingDirection;
  final bool outboundEnabled;
  final dynamic route;

  const MetaConnection({
    required this.id,
    required this.phoneNumberId,
    required this.wabaId,
    required this.businessNumber,
    this.tenantId,
    required this.state,
    required this.blockers,
    required this.callingDirection,
    required this.outboundEnabled,
    this.route,
  });

  factory MetaConnection.fromJson(Map<String, dynamic> json) => MetaConnection(
        id: json["id"] as String,
        phoneNumberId: json["phoneNumberId"] as String,
        wabaId: json["wabaId"] as String,
        businessNumber: json["businessNumber"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        state: json["state"] as String,
        blockers: (json["blockers"] as List<dynamic>).map((e) => e as String).toList(),
        callingDirection: json["callingDirection"] as String,
        outboundEnabled: json["outboundEnabled"] as bool,
        route: json["route"],
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "phoneNumberId": phoneNumberId,
        "wabaId": wabaId,
        "businessNumber": businessNumber,
        if (tenantId != null) "tenantId": tenantId!,
        "state": state,
        "blockers": blockers.map((e) => e).toList(),
        "callingDirection": callingDirection,
        "outboundEnabled": outboundEnabled,
        "route": route,
      };
}

class MuteCallRequest {
  final String? legId;
  final String? voiceAccountId;

  const MuteCallRequest({
    this.legId,
    this.voiceAccountId,
  });

  factory MuteCallRequest.fromJson(Map<String, dynamic> json) => MuteCallRequest(
        legId: json["legId"] == null ? null : json["legId"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (legId != null) "legId": legId!,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
      };
}

/// A number on the opt-out list.
class OptOutEntry {
  final String number;
  final String scope;
  final String createdAt;

  const OptOutEntry({
    required this.number,
    required this.scope,
    required this.createdAt,
  });

  factory OptOutEntry.fromJson(Map<String, dynamic> json) => OptOutEntry(
        number: json["number"] as String,
        scope: json["scope"] as String,
        createdAt: json["createdAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "number": number,
        "scope": scope,
        "createdAt": createdAt,
      };
}

/// Whether calls to the number from applications are refused.
class OptOutLookup {
  final String number;
  final bool optedOut;
  final String? scope;

  const OptOutLookup({
    required this.number,
    required this.optedOut,
    this.scope,
  });

  factory OptOutLookup.fromJson(Map<String, dynamic> json) => OptOutLookup(
        number: json["number"] as String,
        optedOut: json["optedOut"] as bool,
        scope: json["scope"] == null ? null : json["scope"] as String,
      );

  Map<String, dynamic> toJson() => {
        "number": number,
        "optedOut": optedOut,
        if (scope != null) "scope": scope!,
      };
}

class ParkCallRequest {
  final String? legId;
  final String? voiceAccountId;
  final int? timeoutSeconds;

  const ParkCallRequest({
    this.legId,
    this.voiceAccountId,
    this.timeoutSeconds,
  });

  factory ParkCallRequest.fromJson(Map<String, dynamic> json) => ParkCallRequest(
        legId: json["legId"] == null ? null : json["legId"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
        timeoutSeconds: json["timeoutSeconds"] == null ? null : (json["timeoutSeconds"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        if (legId != null) "legId": legId!,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
        if (timeoutSeconds != null) "timeoutSeconds": timeoutSeconds!,
      };
}

class PlayCallAudioRequest {
  final String? url;
  final String? text;
  final String? legId;
  final String? voiceAccountId;

  const PlayCallAudioRequest({
    this.url,
    this.text,
    this.legId,
    this.voiceAccountId,
  });

  factory PlayCallAudioRequest.fromJson(Map<String, dynamic> json) => PlayCallAudioRequest(
        url: json["url"] == null ? null : json["url"] as String,
        text: json["text"] == null ? null : json["text"] as String,
        legId: json["legId"] == null ? null : json["legId"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (url != null) "url": url!,
        if (text != null) "text": text!,
        if (legId != null) "legId": legId!,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
      };
}

class ProvisionBizenlyWorkstationResponse {
  final ProvisionBizenlyWorkstationResponseTenant tenant;
  final bool created;

  const ProvisionBizenlyWorkstationResponse({
    required this.tenant,
    required this.created,
  });

  factory ProvisionBizenlyWorkstationResponse.fromJson(Map<String, dynamic> json) => ProvisionBizenlyWorkstationResponse(
        tenant: ProvisionBizenlyWorkstationResponseTenant.fromJson(json["tenant"] as Map<String, dynamic>),
        created: json["created"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "tenant": tenant.toJson(),
        "created": created,
      };
}

class ProvisionBizenlyWorkstationResponseTenant {
  final String id;
  final String name;
  final String externalRef;
  final String? agencyId;
  final String status;
  final bool usable;

  const ProvisionBizenlyWorkstationResponseTenant({
    required this.id,
    required this.name,
    required this.externalRef,
    this.agencyId,
    required this.status,
    required this.usable,
  });

  factory ProvisionBizenlyWorkstationResponseTenant.fromJson(Map<String, dynamic> json) => ProvisionBizenlyWorkstationResponseTenant(
        id: json["id"] as String,
        name: json["name"] as String,
        externalRef: json["externalRef"] as String,
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        status: json["status"] as String,
        usable: json["usable"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "name": name,
        "externalRef": externalRef,
        if (agencyId != null) "agencyId": agencyId!,
        "status": status,
        "usable": usable,
      };
}

class ProvisionMetaRequest {
  final String phoneNumberId;
  final String wabaId;
  final String businessNumber;
  final String? tenantId;

  const ProvisionMetaRequest({
    required this.phoneNumberId,
    required this.wabaId,
    required this.businessNumber,
    this.tenantId,
  });

  factory ProvisionMetaRequest.fromJson(Map<String, dynamic> json) => ProvisionMetaRequest(
        phoneNumberId: json["phoneNumberId"] as String,
        wabaId: json["wabaId"] as String,
        businessNumber: json["businessNumber"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "phoneNumberId": phoneNumberId,
        "wabaId": wabaId,
        "businessNumber": businessNumber,
        if (tenantId != null) "tenantId": tenantId!,
      };
}

class ProvisionMetaResponse {
  final MetaConnection connection;
  final bool created;
  final List<String> ownerActionsRequired;

  const ProvisionMetaResponse({
    required this.connection,
    required this.created,
    required this.ownerActionsRequired,
  });

  factory ProvisionMetaResponse.fromJson(Map<String, dynamic> json) => ProvisionMetaResponse(
        connection: MetaConnection.fromJson(json["connection"] as Map<String, dynamic>),
        created: json["created"] as bool,
        ownerActionsRequired: (json["ownerActionsRequired"] as List<dynamic>).map((e) => e as String).toList(),
      );

  Map<String, dynamic> toJson() => {
        "connection": connection.toJson(),
        "created": created,
        "ownerActionsRequired": ownerActionsRequired.map((e) => e).toList(),
      };
}

class PublishAiAgentRequest {
  final int draftRev;
  final String? note;

  const PublishAiAgentRequest({
    required this.draftRev,
    this.note,
  });

  factory PublishAiAgentRequest.fromJson(Map<String, dynamic> json) => PublishAiAgentRequest(
        draftRev: (json["draftRev"] as num).toInt(),
        note: json["note"] == null ? null : json["note"] as String,
      );

  Map<String, dynamic> toJson() => {
        "draftRev": draftRev,
        if (note != null) "note": note!,
      };
}

class PublishIvrFlowRequest {
  final int draftRev;
  final String? note;
  final String? ttsProviderId;

  const PublishIvrFlowRequest({
    required this.draftRev,
    this.note,
    this.ttsProviderId,
  });

  factory PublishIvrFlowRequest.fromJson(Map<String, dynamic> json) => PublishIvrFlowRequest(
        draftRev: (json["draftRev"] as num).toInt(),
        note: json["note"] == null ? null : json["note"] as String,
        ttsProviderId: json["ttsProviderId"] == null ? null : json["ttsProviderId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "draftRev": draftRev,
        if (note != null) "note": note!,
        if (ttsProviderId != null) "ttsProviderId": ttsProviderId!,
      };
}

/// A recording of one of the application's calls.
class Recording {
  final String id;
  final String callId;
  final String state;
  final String format;
  final String startedAt;
  final String? endedAt;
  final int? durationSeconds;
  final int? sizeBytes;
  final String? sha256;
  final RecordingConsent consent;
  final String? retentionUntil;
  final String startedBy;
  final RecordingTrack? track;

  const Recording({
    required this.id,
    required this.callId,
    required this.state,
    required this.format,
    required this.startedAt,
    this.endedAt,
    this.durationSeconds,
    this.sizeBytes,
    this.sha256,
    required this.consent,
    this.retentionUntil,
    required this.startedBy,
    this.track,
  });

  factory Recording.fromJson(Map<String, dynamic> json) => Recording(
        id: json["id"] as String,
        callId: json["callId"] as String,
        state: json["state"] as String,
        format: json["format"] as String,
        startedAt: json["startedAt"] as String,
        endedAt: json["endedAt"] == null ? null : json["endedAt"] as String,
        durationSeconds: json["durationSeconds"] == null ? null : (json["durationSeconds"] as num).toInt(),
        sizeBytes: json["sizeBytes"] == null ? null : (json["sizeBytes"] as num).toInt(),
        sha256: json["sha256"] == null ? null : json["sha256"] as String,
        consent: RecordingConsent.fromJson(json["consent"] as Map<String, dynamic>),
        retentionUntil: json["retentionUntil"] == null ? null : json["retentionUntil"] as String,
        startedBy: json["startedBy"] as String,
        track: json["track"] == null ? null : RecordingTrack.fromJson(json["track"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "callId": callId,
        "state": state,
        "format": format,
        "startedAt": startedAt,
        if (endedAt != null) "endedAt": endedAt!,
        if (durationSeconds != null) "durationSeconds": durationSeconds!,
        if (sizeBytes != null) "sizeBytes": sizeBytes!,
        if (sha256 != null) "sha256": sha256!,
        "consent": consent.toJson(),
        if (retentionUntil != null) "retentionUntil": retentionUntil!,
        "startedBy": startedBy,
        if (track != null) "track": track!.toJson(),
      };
}

/// A short-lived URL for one recording of one call. Open it with a plain GET (no Authorization header); it stops working at `expiresAt`. Never store or log it.
class RecordingAccess {
  final String url;
  final String expiresAt;
  final int expiresInSeconds;
  final String method;

  const RecordingAccess({
    required this.url,
    required this.expiresAt,
    required this.expiresInSeconds,
    required this.method,
  });

  factory RecordingAccess.fromJson(Map<String, dynamic> json) => RecordingAccess(
        url: json["url"] as String,
        expiresAt: json["expiresAt"] as String,
        expiresInSeconds: (json["expiresInSeconds"] as num).toInt(),
        method: json["method"] as String,
      );

  Map<String, dynamic> toJson() => {
        "url": url,
        "expiresAt": expiresAt,
        "expiresInSeconds": expiresInSeconds,
        "method": method,
      };
}

class RecordingConsent {
  final bool required;
  final bool announced;

  const RecordingConsent({
    required this.required,
    required this.announced,
  });

  factory RecordingConsent.fromJson(Map<String, dynamic> json) => RecordingConsent(
        required: json["required"] as bool,
        announced: json["announced"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "required": required,
        "announced": announced,
      };
}

class RecordingControl {
  final bool ok;
  final RecordingControlRecording? recording;

  const RecordingControl({
    required this.ok,
    this.recording,
  });

  factory RecordingControl.fromJson(Map<String, dynamic> json) => RecordingControl(
        ok: json["ok"] as bool,
        recording: json["recording"] == null ? null : RecordingControlRecording.fromJson(json["recording"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "ok": ok,
        if (recording != null) "recording": recording!.toJson(),
      };
}

class RecordingControlRecording {
  final String id;
  final String state;

  const RecordingControlRecording({
    required this.id,
    required this.state,
  });

  factory RecordingControlRecording.fromJson(Map<String, dynamic> json) => RecordingControlRecording(
        id: json["id"] as String,
        state: json["state"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "state": state,
      };
}

class RecordingTrack {
  final String role;
  final String party;
  final String? lang;

  const RecordingTrack({
    required this.role,
    required this.party,
    this.lang,
  });

  factory RecordingTrack.fromJson(Map<String, dynamic> json) => RecordingTrack(
        role: json["role"] as String,
        party: json["party"] as String,
        lang: json["lang"] == null ? null : json["lang"] as String,
      );

  Map<String, dynamic> toJson() => {
        "role": role,
        "party": party,
        if (lang != null) "lang": lang!,
      };
}

class RegisterDeviceRequest {
  final String voiceAccountId;
  final String installationId;
  final String platform;
  final dynamic push;
  final String? label;
  final String? appVersion;

  const RegisterDeviceRequest({
    required this.voiceAccountId,
    required this.installationId,
    required this.platform,
    this.push,
    this.label,
    this.appVersion,
  });

  factory RegisterDeviceRequest.fromJson(Map<String, dynamic> json) => RegisterDeviceRequest(
        voiceAccountId: json["voiceAccountId"] as String,
        installationId: json["installationId"] as String,
        platform: json["platform"] as String,
        push: json["push"],
        label: json["label"] == null ? null : json["label"] as String,
        appVersion: json["appVersion"] == null ? null : json["appVersion"] as String,
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
        "installationId": installationId,
        "platform": platform,
        "push": push,
        if (label != null) "label": label!,
        if (appVersion != null) "appVersion": appVersion!,
      };
}

class RegisterDeviceResponse {
  final Device device;
  final bool created;

  const RegisterDeviceResponse({
    required this.device,
    required this.created,
  });

  factory RegisterDeviceResponse.fromJson(Map<String, dynamic> json) => RegisterDeviceResponse(
        device: Device.fromJson(json["device"] as Map<String, dynamic>),
        created: json["created"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "device": device.toJson(),
        "created": created,
      };
}

class RejectCallRequest {
  final String? reason;

  const RejectCallRequest({
    this.reason,
  });

  factory RejectCallRequest.fromJson(Map<String, dynamic> json) => RejectCallRequest(
        reason: json["reason"] == null ? null : json["reason"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (reason != null) "reason": reason!,
      };
}

class RejectCallResponse {
  final bool ok;

  const RejectCallResponse({
    required this.ok,
  });

  factory RejectCallResponse.fromJson(Map<String, dynamic> json) => RejectCallResponse(
        ok: json["ok"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "ok": ok,
      };
}

class RejoinCallRequest {
  final String voiceAccountId;
  final String? deviceId;

  const RejoinCallRequest({
    required this.voiceAccountId,
    this.deviceId,
  });

  factory RejoinCallRequest.fromJson(Map<String, dynamic> json) => RejoinCallRequest(
        voiceAccountId: json["voiceAccountId"] as String,
        deviceId: json["deviceId"] == null ? null : json["deviceId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
        if (deviceId != null) "deviceId": deviceId!,
      };
}

class RelayMetaWebhookRequest {
  final String connectionId;
  final String signature;
  final String payload;

  const RelayMetaWebhookRequest({
    required this.connectionId,
    required this.signature,
    required this.payload,
  });

  factory RelayMetaWebhookRequest.fromJson(Map<String, dynamic> json) => RelayMetaWebhookRequest(
        connectionId: json["connectionId"] as String,
        signature: json["signature"] as String,
        payload: json["payload"] as String,
      );

  Map<String, dynamic> toJson() => {
        "connectionId": connectionId,
        "signature": signature,
        "payload": payload,
      };
}

class RelayMetaWebhookResponse {
  final int accepted;
  final int duplicates;

  const RelayMetaWebhookResponse({
    required this.accepted,
    required this.duplicates,
  });

  factory RelayMetaWebhookResponse.fromJson(Map<String, dynamic> json) => RelayMetaWebhookResponse(
        accepted: (json["accepted"] as num).toInt(),
        duplicates: (json["duplicates"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "accepted": accepted,
        "duplicates": duplicates,
      };
}

class RequestCallPermissionRequest {
  final String to;
  final String? kind;
  final String? bodyText;
  final RequestCallPermissionRequestTemplate? template;

  const RequestCallPermissionRequest({
    required this.to,
    this.kind,
    this.bodyText,
    this.template,
  });

  factory RequestCallPermissionRequest.fromJson(Map<String, dynamic> json) => RequestCallPermissionRequest(
        to: json["to"] as String,
        kind: json["kind"] == null ? null : json["kind"] as String,
        bodyText: json["bodyText"] == null ? null : json["bodyText"] as String,
        template: json["template"] == null ? null : RequestCallPermissionRequestTemplate.fromJson(json["template"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "to": to,
        if (kind != null) "kind": kind!,
        if (bodyText != null) "bodyText": bodyText!,
        if (template != null) "template": template!.toJson(),
      };
}

class RequestCallPermissionRequestTemplate {
  final String name;
  final String language;

  const RequestCallPermissionRequestTemplate({
    required this.name,
    required this.language,
  });

  factory RequestCallPermissionRequestTemplate.fromJson(Map<String, dynamic> json) => RequestCallPermissionRequestTemplate(
        name: json["name"] as String,
        language: json["language"] as String,
      );

  Map<String, dynamic> toJson() => {
        "name": name,
        "language": language,
      };
}

class RequestCallPermissionResponse {
  final String requestId;
  final String state;
  final String? metaMessageId;

  const RequestCallPermissionResponse({
    required this.requestId,
    required this.state,
    this.metaMessageId,
  });

  factory RequestCallPermissionResponse.fromJson(Map<String, dynamic> json) => RequestCallPermissionResponse(
        requestId: json["requestId"] as String,
        state: json["state"] as String,
        metaMessageId: json["metaMessageId"] == null ? null : json["metaMessageId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "requestId": requestId,
        "state": state,
        if (metaMessageId != null) "metaMessageId": metaMessageId!,
      };
}

class ResolveBizenlyStorefrontResponse {
  final String host;
  final String? agencyId;
  final String workstationId;
  final String? tenantId;

  const ResolveBizenlyStorefrontResponse({
    required this.host,
    this.agencyId,
    required this.workstationId,
    this.tenantId,
  });

  factory ResolveBizenlyStorefrontResponse.fromJson(Map<String, dynamic> json) => ResolveBizenlyStorefrontResponse(
        host: json["host"] as String,
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        workstationId: json["workstationId"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "host": host,
        if (agencyId != null) "agencyId": agencyId!,
        "workstationId": workstationId,
        if (tenantId != null) "tenantId": tenantId!,
      };
}

class ResumeCallRequest {
  final String? legId;
  final String? voiceAccountId;

  const ResumeCallRequest({
    this.legId,
    this.voiceAccountId,
  });

  factory ResumeCallRequest.fromJson(Map<String, dynamic> json) => ResumeCallRequest(
        legId: json["legId"] == null ? null : json["legId"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (legId != null) "legId": legId!,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
      };
}

class RetrieveCallRequest {
  final String targetVoiceAccountId;

  const RetrieveCallRequest({
    required this.targetVoiceAccountId,
  });

  factory RetrieveCallRequest.fromJson(Map<String, dynamic> json) => RetrieveCallRequest(
        targetVoiceAccountId: json["targetVoiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "targetVoiceAccountId": targetVoiceAccountId,
      };
}

/// The offer of an incoming call to the application's devices.
class RingSession {
  final String callId;
  final String state;
  final String? endCause;
  final String offeredAt;
  final String expiresAt;
  final String targetVoiceAccountId;
  final RingSessionClaim? claim;
  final String? joinExpiresAt;
  final String? connectedAt;
  final String? reconnectDeadline;

  const RingSession({
    required this.callId,
    required this.state,
    this.endCause,
    required this.offeredAt,
    required this.expiresAt,
    required this.targetVoiceAccountId,
    this.claim,
    this.joinExpiresAt,
    this.connectedAt,
    this.reconnectDeadline,
  });

  factory RingSession.fromJson(Map<String, dynamic> json) => RingSession(
        callId: json["callId"] as String,
        state: json["state"] as String,
        endCause: json["endCause"] == null ? null : json["endCause"] as String,
        offeredAt: json["offeredAt"] as String,
        expiresAt: json["expiresAt"] as String,
        targetVoiceAccountId: json["targetVoiceAccountId"] as String,
        claim: json["claim"] == null ? null : RingSessionClaim.fromJson(json["claim"] as Map<String, dynamic>),
        joinExpiresAt: json["joinExpiresAt"] == null ? null : json["joinExpiresAt"] as String,
        connectedAt: json["connectedAt"] == null ? null : json["connectedAt"] as String,
        reconnectDeadline: json["reconnectDeadline"] == null ? null : json["reconnectDeadline"] as String,
      );

  Map<String, dynamic> toJson() => {
        "callId": callId,
        "state": state,
        if (endCause != null) "endCause": endCause!,
        "offeredAt": offeredAt,
        "expiresAt": expiresAt,
        "targetVoiceAccountId": targetVoiceAccountId,
        if (claim != null) "claim": claim!.toJson(),
        if (joinExpiresAt != null) "joinExpiresAt": joinExpiresAt!,
        if (connectedAt != null) "connectedAt": connectedAt!,
        if (reconnectDeadline != null) "reconnectDeadline": reconnectDeadline!,
      };
}

class RingSessionClaim {
  final String voiceAccountId;
  final String? deviceId;
  final String claimedAt;

  const RingSessionClaim({
    required this.voiceAccountId,
    this.deviceId,
    required this.claimedAt,
  });

  factory RingSessionClaim.fromJson(Map<String, dynamic> json) => RingSessionClaim(
        voiceAccountId: json["voiceAccountId"] as String,
        deviceId: json["deviceId"] == null ? null : json["deviceId"] as String,
        claimedAt: json["claimedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
        if (deviceId != null) "deviceId": deviceId!,
        "claimedAt": claimedAt,
      };
}

class RollbackIvrFlowRequest {
  final int version;

  const RollbackIvrFlowRequest({
    required this.version,
  });

  factory RollbackIvrFlowRequest.fromJson(Map<String, dynamic> json) => RollbackIvrFlowRequest(
        version: (json["version"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "version": version,
      };
}

class SendCallDtmfRequest {
  final String? legId;
  final String? voiceAccountId;
  final String digits;

  const SendCallDtmfRequest({
    this.legId,
    this.voiceAccountId,
    required this.digits,
  });

  factory SendCallDtmfRequest.fromJson(Map<String, dynamic> json) => SendCallDtmfRequest(
        legId: json["legId"] == null ? null : json["legId"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
        digits: json["digits"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (legId != null) "legId": legId!,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
        "digits": digits,
      };
}

class SetDidRouteRequest {
  final String did;
  final dynamic target;

  const SetDidRouteRequest({
    required this.did,
    this.target,
  });

  factory SetDidRouteRequest.fromJson(Map<String, dynamic> json) => SetDidRouteRequest(
        did: json["did"] as String,
        target: json["target"],
      );

  Map<String, dynamic> toJson() => {
        "did": did,
        "target": target,
      };
}

class StartAttendedTransferRequest {
  final String? legId;
  final String? voiceAccountId;
  final String targetVoiceAccountId;

  const StartAttendedTransferRequest({
    this.legId,
    this.voiceAccountId,
    required this.targetVoiceAccountId,
  });

  factory StartAttendedTransferRequest.fromJson(Map<String, dynamic> json) => StartAttendedTransferRequest(
        legId: json["legId"] == null ? null : json["legId"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
        targetVoiceAccountId: json["targetVoiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (legId != null) "legId": legId!,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
        "targetVoiceAccountId": targetVoiceAccountId,
      };
}

class StartCallAiRequest {
  final String agentId;
  final String? agentLeg;
  final String? language;

  const StartCallAiRequest({
    required this.agentId,
    this.agentLeg,
    this.language,
  });

  factory StartCallAiRequest.fromJson(Map<String, dynamic> json) => StartCallAiRequest(
        agentId: json["agentId"] as String,
        agentLeg: json["agentLeg"] == null ? null : json["agentLeg"] as String,
        language: json["language"] == null ? null : json["language"] as String,
      );

  Map<String, dynamic> toJson() => {
        "agentId": agentId,
        if (agentLeg != null) "agentLeg": agentLeg!,
        if (language != null) "language": language!,
      };
}

class StartCallAiResponse {
  final bool ok;

  const StartCallAiResponse({
    required this.ok,
  });

  factory StartCallAiResponse.fromJson(Map<String, dynamic> json) => StartCallAiResponse(
        ok: json["ok"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "ok": ok,
      };
}

class StartCallTranslationRequest {
  final String translatorId;
  final String agentLegId;
  final String? partyLegId;

  const StartCallTranslationRequest({
    required this.translatorId,
    required this.agentLegId,
    this.partyLegId,
  });

  factory StartCallTranslationRequest.fromJson(Map<String, dynamic> json) => StartCallTranslationRequest(
        translatorId: json["translatorId"] as String,
        agentLegId: json["agentLegId"] as String,
        partyLegId: json["partyLegId"] == null ? null : json["partyLegId"] as String,
      );

  Map<String, dynamic> toJson() => {
        "translatorId": translatorId,
        "agentLegId": agentLegId,
        if (partyLegId != null) "partyLegId": partyLegId!,
      };
}

class StartCallTranslationResponse {
  final bool ok;

  const StartCallTranslationResponse({
    required this.ok,
  });

  factory StartCallTranslationResponse.fromJson(Map<String, dynamic> json) => StartCallTranslationResponse(
        ok: json["ok"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "ok": ok,
      };
}

class StopCallAiRequest {
  final Map<String, dynamic>? handoverTo;

  const StopCallAiRequest({
    this.handoverTo,
  });

  factory StopCallAiRequest.fromJson(Map<String, dynamic> json) => StopCallAiRequest(
        handoverTo: json["handoverTo"] == null ? null : json["handoverTo"] as Map<String, dynamic>,
      );

  Map<String, dynamic> toJson() => {
        if (handoverTo != null) "handoverTo": handoverTo!,
      };
}

class StopCallAiResponse {
  final bool ok;

  const StopCallAiResponse({
    required this.ok,
  });

  factory StopCallAiResponse.fromJson(Map<String, dynamic> json) => StopCallAiResponse(
        ok: json["ok"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "ok": ok,
      };
}

class StopCallTranslationResponse {
  final bool ok;

  const StopCallTranslationResponse({
    required this.ok,
  });

  factory StopCallTranslationResponse.fromJson(Map<String, dynamic> json) => StopCallTranslationResponse(
        ok: json["ok"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "ok": ok,
      };
}

class SynthesizeIvrPromptRequest {
  final String providerId;
  final String? voice;
  final String? model;

  const SynthesizeIvrPromptRequest({
    required this.providerId,
    this.voice,
    this.model,
  });

  factory SynthesizeIvrPromptRequest.fromJson(Map<String, dynamic> json) => SynthesizeIvrPromptRequest(
        providerId: json["providerId"] as String,
        voice: json["voice"] == null ? null : json["voice"] as String,
        model: json["model"] == null ? null : json["model"] as String,
      );

  Map<String, dynamic> toJson() => {
        "providerId": providerId,
        if (voice != null) "voice": voice!,
        if (model != null) "model": model!,
      };
}

/// A business unit of the application. `usable` is false when it is disabled or its externalRef left the application mapping.
class Tenant {
  final String id;
  final String name;
  final String externalRef;
  final String? agencyId;
  final String status;
  final bool usable;

  const Tenant({
    required this.id,
    required this.name,
    required this.externalRef,
    this.agencyId,
    required this.status,
    required this.usable,
  });

  factory Tenant.fromJson(Map<String, dynamic> json) => Tenant(
        id: json["id"] as String,
        name: json["name"] as String,
        externalRef: json["externalRef"] as String,
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        status: json["status"] as String,
        usable: json["usable"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "name": name,
        "externalRef": externalRef,
        if (agencyId != null) "agencyId": agencyId!,
        "status": status,
        "usable": usable,
      };
}

class TokenRequest {
  final String grantType;
  final String? clientId;
  final String? clientSecret;
  final String? scope;
  final String? tenantId;
  final String? workstationId;
  final String? agencyId;
  final String? voiceAccountId;
  final String? storefrontHost;

  const TokenRequest({
    required this.grantType,
    this.clientId,
    this.clientSecret,
    this.scope,
    this.tenantId,
    this.workstationId,
    this.agencyId,
    this.voiceAccountId,
    this.storefrontHost,
  });

  factory TokenRequest.fromJson(Map<String, dynamic> json) => TokenRequest(
        grantType: json["grant_type"] as String,
        clientId: json["client_id"] == null ? null : json["client_id"] as String,
        clientSecret: json["client_secret"] == null ? null : json["client_secret"] as String,
        scope: json["scope"] == null ? null : json["scope"] as String,
        tenantId: json["tenant_id"] == null ? null : json["tenant_id"] as String,
        workstationId: json["workstation_id"] == null ? null : json["workstation_id"] as String,
        agencyId: json["agency_id"] == null ? null : json["agency_id"] as String,
        voiceAccountId: json["voice_account_id"] == null ? null : json["voice_account_id"] as String,
        storefrontHost: json["storefront_host"] == null ? null : json["storefront_host"] as String,
      );

  Map<String, dynamic> toJson() => {
        "grant_type": grantType,
        if (clientId != null) "client_id": clientId!,
        if (clientSecret != null) "client_secret": clientSecret!,
        if (scope != null) "scope": scope!,
        if (tenantId != null) "tenant_id": tenantId!,
        if (workstationId != null) "workstation_id": workstationId!,
        if (agencyId != null) "agency_id": agencyId!,
        if (voiceAccountId != null) "voice_account_id": voiceAccountId!,
        if (storefrontHost != null) "storefront_host": storefrontHost!,
      };
}

class TokenResponse {
  final String accessToken;
  final String tokenType;
  final int expiresIn;
  final String scope;
  final TokenResponseBinding? binding;

  const TokenResponse({
    required this.accessToken,
    required this.tokenType,
    required this.expiresIn,
    required this.scope,
    this.binding,
  });

  factory TokenResponse.fromJson(Map<String, dynamic> json) => TokenResponse(
        accessToken: json["access_token"] as String,
        tokenType: json["token_type"] as String,
        expiresIn: (json["expires_in"] as num).toInt(),
        scope: json["scope"] as String,
        binding: json["binding"] == null ? null : TokenResponseBinding.fromJson(json["binding"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "access_token": accessToken,
        "token_type": tokenType,
        "expires_in": expiresIn,
        "scope": scope,
        if (binding != null) "binding": binding!.toJson(),
      };
}

class TokenResponseBinding {
  final String? agencyId;
  final String? workstationId;
  final String? tenantId;
  final String? voiceAccountId;

  const TokenResponseBinding({
    this.agencyId,
    this.workstationId,
    this.tenantId,
    this.voiceAccountId,
  });

  factory TokenResponseBinding.fromJson(Map<String, dynamic> json) => TokenResponseBinding(
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        workstationId: json["workstationId"] == null ? null : json["workstationId"] as String,
        tenantId: json["tenantId"] == null ? null : json["tenantId"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (agencyId != null) "agencyId": agencyId!,
        if (workstationId != null) "workstationId": workstationId!,
        if (tenantId != null) "tenantId": tenantId!,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
      };
}

class TransferCallRequest {
  final String? legId;
  final String? voiceAccountId;
  final String targetVoiceAccountId;

  const TransferCallRequest({
    this.legId,
    this.voiceAccountId,
    required this.targetVoiceAccountId,
  });

  factory TransferCallRequest.fromJson(Map<String, dynamic> json) => TransferCallRequest(
        legId: json["legId"] == null ? null : json["legId"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
        targetVoiceAccountId: json["targetVoiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (legId != null) "legId": legId!,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
        "targetVoiceAccountId": targetVoiceAccountId,
      };
}

class UnmuteCallRequest {
  final String? legId;
  final String? voiceAccountId;

  const UnmuteCallRequest({
    this.legId,
    this.voiceAccountId,
  });

  factory UnmuteCallRequest.fromJson(Map<String, dynamic> json) => UnmuteCallRequest(
        legId: json["legId"] == null ? null : json["legId"] as String,
        voiceAccountId: json["voiceAccountId"] == null ? null : json["voiceAccountId"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (legId != null) "legId": legId!,
        if (voiceAccountId != null) "voiceAccountId": voiceAccountId!,
      };
}

class UpdateAiAgentDraftRequest {
  final Map<String, dynamic> config;
  final int draftRev;

  const UpdateAiAgentDraftRequest({
    required this.config,
    required this.draftRev,
  });

  factory UpdateAiAgentDraftRequest.fromJson(Map<String, dynamic> json) => UpdateAiAgentDraftRequest(
        config: json["config"] as Map<String, dynamic>,
        draftRev: (json["draftRev"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "config": config,
        "draftRev": draftRev,
      };
}

class UpdateAiAgentDraftResponse {
  final int draftRev;
  final List<AiIssue> issues;

  const UpdateAiAgentDraftResponse({
    required this.draftRev,
    required this.issues,
  });

  factory UpdateAiAgentDraftResponse.fromJson(Map<String, dynamic> json) => UpdateAiAgentDraftResponse(
        draftRev: (json["draftRev"] as num).toInt(),
        issues: (json["issues"] as List<dynamic>).map((e) => AiIssue.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "draftRev": draftRev,
        "issues": issues.map((e) => e.toJson()).toList(),
      };
}

class UpdateDeviceTokenRequest {
  final dynamic push;

  const UpdateDeviceTokenRequest({
    this.push,
  });

  factory UpdateDeviceTokenRequest.fromJson(Map<String, dynamic> json) => UpdateDeviceTokenRequest(
        push: json["push"],
      );

  Map<String, dynamic> toJson() => {
        "push": push,
      };
}

class UpdateIvrFlowDraftRequest {
  final dynamic graph;
  final int draftRev;
  final List<UpdateIvrFlowDraftRequestPromptsItem>? prompts;

  const UpdateIvrFlowDraftRequest({
    this.graph,
    required this.draftRev,
    this.prompts,
  });

  factory UpdateIvrFlowDraftRequest.fromJson(Map<String, dynamic> json) => UpdateIvrFlowDraftRequest(
        graph: json["graph"],
        draftRev: (json["draftRev"] as num).toInt(),
        prompts: json["prompts"] == null ? null : (json["prompts"] as List<dynamic>).map((e) => UpdateIvrFlowDraftRequestPromptsItem.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "graph": graph,
        "draftRev": draftRev,
        if (prompts != null) "prompts": prompts!.map((e) => e.toJson()).toList(),
      };
}

class UpdateIvrFlowDraftRequestPromptsItem {
  final String key;
  final String lang;
  final String text;

  const UpdateIvrFlowDraftRequestPromptsItem({
    required this.key,
    required this.lang,
    required this.text,
  });

  factory UpdateIvrFlowDraftRequestPromptsItem.fromJson(Map<String, dynamic> json) => UpdateIvrFlowDraftRequestPromptsItem(
        key: json["key"] as String,
        lang: json["lang"] as String,
        text: json["text"] as String,
      );

  Map<String, dynamic> toJson() => {
        "key": key,
        "lang": lang,
        "text": text,
      };
}

class UpdateIvrFlowDraftResponse {
  final int draftRev;
  final List<IvrIssue> issues;

  const UpdateIvrFlowDraftResponse({
    required this.draftRev,
    required this.issues,
  });

  factory UpdateIvrFlowDraftResponse.fromJson(Map<String, dynamic> json) => UpdateIvrFlowDraftResponse(
        draftRev: (json["draftRev"] as num).toInt(),
        issues: (json["issues"] as List<dynamic>).map((e) => IvrIssue.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "draftRev": draftRev,
        "issues": issues.map((e) => e.toJson()).toList(),
      };
}

class UpdateVoiceAccountRequest {
  final String? displayName;
  final String? externalRef;
  final bool? webrtc;
  final String? dtmfMode;
  final String? incomingMode;

  const UpdateVoiceAccountRequest({
    this.displayName,
    this.externalRef,
    this.webrtc,
    this.dtmfMode,
    this.incomingMode,
  });

  factory UpdateVoiceAccountRequest.fromJson(Map<String, dynamic> json) => UpdateVoiceAccountRequest(
        displayName: json["displayName"] == null ? null : json["displayName"] as String,
        externalRef: json["externalRef"] == null ? null : json["externalRef"] as String,
        webrtc: json["webrtc"] == null ? null : json["webrtc"] as bool,
        dtmfMode: json["dtmfMode"] == null ? null : json["dtmfMode"] as String,
        incomingMode: json["incomingMode"] == null ? null : json["incomingMode"] as String,
      );

  Map<String, dynamic> toJson() => {
        if (displayName != null) "displayName": displayName!,
        if (externalRef != null) "externalRef": externalRef!,
        if (webrtc != null) "webrtc": webrtc!,
        if (dtmfMode != null) "dtmfMode": dtmfMode!,
        if (incomingMode != null) "incomingMode": incomingMode!,
      };
}

/// Counts for one UTC day. Request counters may lag by up to 10 s.
class UsageDay {
  final String day;
  final int apiRequests;
  final int apiRateLimited;
  final int callsInbound;
  final int callsOutbound;
  final int callsInternal;
  final int callsAnswered;
  final int callsMissed;
  final int callsFailed;
  final int talkSeconds;
  final int originateRequests;
  final int originateRefused;
  final int originateFailed;
  final int webhookDelivered;
  final int webhookFailedAttempts;
  final int webhookDead;
  final int wsEventsSent;

  const UsageDay({
    required this.day,
    required this.apiRequests,
    required this.apiRateLimited,
    required this.callsInbound,
    required this.callsOutbound,
    required this.callsInternal,
    required this.callsAnswered,
    required this.callsMissed,
    required this.callsFailed,
    required this.talkSeconds,
    required this.originateRequests,
    required this.originateRefused,
    required this.originateFailed,
    required this.webhookDelivered,
    required this.webhookFailedAttempts,
    required this.webhookDead,
    required this.wsEventsSent,
  });

  factory UsageDay.fromJson(Map<String, dynamic> json) => UsageDay(
        day: json["day"] as String,
        apiRequests: (json["apiRequests"] as num).toInt(),
        apiRateLimited: (json["apiRateLimited"] as num).toInt(),
        callsInbound: (json["callsInbound"] as num).toInt(),
        callsOutbound: (json["callsOutbound"] as num).toInt(),
        callsInternal: (json["callsInternal"] as num).toInt(),
        callsAnswered: (json["callsAnswered"] as num).toInt(),
        callsMissed: (json["callsMissed"] as num).toInt(),
        callsFailed: (json["callsFailed"] as num).toInt(),
        talkSeconds: (json["talkSeconds"] as num).toInt(),
        originateRequests: (json["originateRequests"] as num).toInt(),
        originateRefused: (json["originateRefused"] as num).toInt(),
        originateFailed: (json["originateFailed"] as num).toInt(),
        webhookDelivered: (json["webhookDelivered"] as num).toInt(),
        webhookFailedAttempts: (json["webhookFailedAttempts"] as num).toInt(),
        webhookDead: (json["webhookDead"] as num).toInt(),
        wsEventsSent: (json["wsEventsSent"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "day": day,
        "apiRequests": apiRequests,
        "apiRateLimited": apiRateLimited,
        "callsInbound": callsInbound,
        "callsOutbound": callsOutbound,
        "callsInternal": callsInternal,
        "callsAnswered": callsAnswered,
        "callsMissed": callsMissed,
        "callsFailed": callsFailed,
        "talkSeconds": talkSeconds,
        "originateRequests": originateRequests,
        "originateRefused": originateRefused,
        "originateFailed": originateFailed,
        "webhookDelivered": webhookDelivered,
        "webhookFailedAttempts": webhookFailedAttempts,
        "webhookDead": webhookDead,
        "wsEventsSent": wsEventsSent,
      };
}

class UsageResponse {
  final String from;
  final String to;
  final List<UsageDay> items;
  final UsageTotals totals;

  const UsageResponse({
    required this.from,
    required this.to,
    required this.items,
    required this.totals,
  });

  factory UsageResponse.fromJson(Map<String, dynamic> json) => UsageResponse(
        from: json["from"] as String,
        to: json["to"] as String,
        items: (json["items"] as List<dynamic>).map((e) => UsageDay.fromJson(e as Map<String, dynamic>)).toList(),
        totals: UsageTotals.fromJson(json["totals"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "from": from,
        "to": to,
        "items": items.map((e) => e.toJson()).toList(),
        "totals": totals.toJson(),
      };
}

/// A usage statement issued by the owner for one closed month. It is not a tax invoice.
class UsageStatement {
  final String id;
  final String number;
  final String state;
  final String period;
  final String currency;
  final List<UsageStatementLinesItem> lines;
  final int subtotalMicros;
  final String subtotal;
  final int taxBps;
  final String taxLabel;
  final int taxMicros;
  final String tax;
  final int totalMicros;
  final String total;
  final String issuedAt;
  final String? voidedAt;
  final String disclaimer;

  const UsageStatement({
    required this.id,
    required this.number,
    required this.state,
    required this.period,
    required this.currency,
    required this.lines,
    required this.subtotalMicros,
    required this.subtotal,
    required this.taxBps,
    required this.taxLabel,
    required this.taxMicros,
    required this.tax,
    required this.totalMicros,
    required this.total,
    required this.issuedAt,
    this.voidedAt,
    required this.disclaimer,
  });

  factory UsageStatement.fromJson(Map<String, dynamic> json) => UsageStatement(
        id: json["id"] as String,
        number: json["number"] as String,
        state: json["state"] as String,
        period: json["period"] as String,
        currency: json["currency"] as String,
        lines: (json["lines"] as List<dynamic>).map((e) => UsageStatementLinesItem.fromJson(e as Map<String, dynamic>)).toList(),
        subtotalMicros: (json["subtotalMicros"] as num).toInt(),
        subtotal: json["subtotal"] as String,
        taxBps: (json["taxBps"] as num).toInt(),
        taxLabel: json["taxLabel"] as String,
        taxMicros: (json["taxMicros"] as num).toInt(),
        tax: json["tax"] as String,
        totalMicros: (json["totalMicros"] as num).toInt(),
        total: json["total"] as String,
        issuedAt: json["issuedAt"] as String,
        voidedAt: json["voidedAt"] == null ? null : json["voidedAt"] as String,
        disclaimer: json["disclaimer"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "number": number,
        "state": state,
        "period": period,
        "currency": currency,
        "lines": lines.map((e) => e.toJson()).toList(),
        "subtotalMicros": subtotalMicros,
        "subtotal": subtotal,
        "taxBps": taxBps,
        "taxLabel": taxLabel,
        "taxMicros": taxMicros,
        "tax": tax,
        "totalMicros": totalMicros,
        "total": total,
        "issuedAt": issuedAt,
        if (voidedAt != null) "voidedAt": voidedAt!,
        "disclaimer": disclaimer,
      };
}

class UsageStatementLinesItem {
  final String kind;
  final String description;
  final num quantity;
  final String unit;
  final int amountMicros;
  final String amount;

  const UsageStatementLinesItem({
    required this.kind,
    required this.description,
    required this.quantity,
    required this.unit,
    required this.amountMicros,
    required this.amount,
  });

  factory UsageStatementLinesItem.fromJson(Map<String, dynamic> json) => UsageStatementLinesItem(
        kind: json["kind"] as String,
        description: json["description"] as String,
        quantity: json["quantity"] as num,
        unit: json["unit"] as String,
        amountMicros: (json["amountMicros"] as num).toInt(),
        amount: json["amount"] as String,
      );

  Map<String, dynamic> toJson() => {
        "kind": kind,
        "description": description,
        "quantity": quantity,
        "unit": unit,
        "amountMicros": amountMicros,
        "amount": amount,
      };
}

class UsageTotals {
  final int apiRequests;
  final int apiRateLimited;
  final int callsInbound;
  final int callsOutbound;
  final int callsInternal;
  final int callsAnswered;
  final int callsMissed;
  final int callsFailed;
  final int talkSeconds;
  final int originateRequests;
  final int originateRefused;
  final int originateFailed;
  final int webhookDelivered;
  final int webhookFailedAttempts;
  final int webhookDead;
  final int wsEventsSent;

  const UsageTotals({
    required this.apiRequests,
    required this.apiRateLimited,
    required this.callsInbound,
    required this.callsOutbound,
    required this.callsInternal,
    required this.callsAnswered,
    required this.callsMissed,
    required this.callsFailed,
    required this.talkSeconds,
    required this.originateRequests,
    required this.originateRefused,
    required this.originateFailed,
    required this.webhookDelivered,
    required this.webhookFailedAttempts,
    required this.webhookDead,
    required this.wsEventsSent,
  });

  factory UsageTotals.fromJson(Map<String, dynamic> json) => UsageTotals(
        apiRequests: (json["apiRequests"] as num).toInt(),
        apiRateLimited: (json["apiRateLimited"] as num).toInt(),
        callsInbound: (json["callsInbound"] as num).toInt(),
        callsOutbound: (json["callsOutbound"] as num).toInt(),
        callsInternal: (json["callsInternal"] as num).toInt(),
        callsAnswered: (json["callsAnswered"] as num).toInt(),
        callsMissed: (json["callsMissed"] as num).toInt(),
        callsFailed: (json["callsFailed"] as num).toInt(),
        talkSeconds: (json["talkSeconds"] as num).toInt(),
        originateRequests: (json["originateRequests"] as num).toInt(),
        originateRefused: (json["originateRefused"] as num).toInt(),
        originateFailed: (json["originateFailed"] as num).toInt(),
        webhookDelivered: (json["webhookDelivered"] as num).toInt(),
        webhookFailedAttempts: (json["webhookFailedAttempts"] as num).toInt(),
        webhookDead: (json["webhookDead"] as num).toInt(),
        wsEventsSent: (json["wsEventsSent"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "apiRequests": apiRequests,
        "apiRateLimited": apiRateLimited,
        "callsInbound": callsInbound,
        "callsOutbound": callsOutbound,
        "callsInternal": callsInternal,
        "callsAnswered": callsAnswered,
        "callsMissed": callsMissed,
        "callsFailed": callsFailed,
        "talkSeconds": talkSeconds,
        "originateRequests": originateRequests,
        "originateRefused": originateRefused,
        "originateFailed": originateFailed,
        "webhookDelivered": webhookDelivered,
        "webhookFailedAttempts": webhookFailedAttempts,
        "webhookDead": webhookDead,
        "wsEventsSent": wsEventsSent,
      };
}

class ValidateIvrFlowRequest {
  final dynamic graph;

  const ValidateIvrFlowRequest({
    this.graph,
  });

  factory ValidateIvrFlowRequest.fromJson(Map<String, dynamic> json) => ValidateIvrFlowRequest(
        graph: json["graph"],
      );

  Map<String, dynamic> toJson() => {
        "graph": graph,
      };
}

class ValidateIvrFlowResponse {
  final List<IvrIssue> issues;

  const ValidateIvrFlowResponse({
    required this.issues,
  });

  factory ValidateIvrFlowResponse.fromJson(Map<String, dynamic> json) => ValidateIvrFlowResponse(
        issues: (json["issues"] as List<dynamic>).map((e) => IvrIssue.fromJson(e as Map<String, dynamic>)).toList(),
      );

  Map<String, dynamic> toJson() => {
        "issues": issues.map((e) => e.toJson()).toList(),
      };
}

/// A SIP account for one agent. It works once `state` is `active` (the owner applied the SIP configuration).
class VoiceAccount {
  final String id;
  final String tenantId;
  final String? externalRef;
  final String displayName;
  final String state;
  final bool credentialsPending;
  final bool enabled;
  final VoiceAccountSip sip;
  final bool webrtc;
  final String dtmfMode;
  final String incomingMode;
  final String? agencyId;
  final String? workstationId;
  final VoiceAccountOutbound? outbound;
  final String createdAt;
  final String updatedAt;

  const VoiceAccount({
    required this.id,
    required this.tenantId,
    this.externalRef,
    required this.displayName,
    required this.state,
    required this.credentialsPending,
    required this.enabled,
    required this.sip,
    required this.webrtc,
    required this.dtmfMode,
    required this.incomingMode,
    this.agencyId,
    this.workstationId,
    this.outbound,
    required this.createdAt,
    required this.updatedAt,
  });

  factory VoiceAccount.fromJson(Map<String, dynamic> json) => VoiceAccount(
        id: json["id"] as String,
        tenantId: json["tenantId"] as String,
        externalRef: json["externalRef"] == null ? null : json["externalRef"] as String,
        displayName: json["displayName"] as String,
        state: json["state"] as String,
        credentialsPending: json["credentialsPending"] as bool,
        enabled: json["enabled"] as bool,
        sip: VoiceAccountSip.fromJson(json["sip"] as Map<String, dynamic>),
        webrtc: json["webrtc"] as bool,
        dtmfMode: json["dtmfMode"] as String,
        incomingMode: json["incomingMode"] as String,
        agencyId: json["agencyId"] == null ? null : json["agencyId"] as String,
        workstationId: json["workstationId"] == null ? null : json["workstationId"] as String,
        outbound: json["outbound"] == null ? null : VoiceAccountOutbound.fromJson(json["outbound"] as Map<String, dynamic>),
        createdAt: json["createdAt"] as String,
        updatedAt: json["updatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "id": id,
        "tenantId": tenantId,
        if (externalRef != null) "externalRef": externalRef!,
        "displayName": displayName,
        "state": state,
        "credentialsPending": credentialsPending,
        "enabled": enabled,
        "sip": sip.toJson(),
        "webrtc": webrtc,
        "dtmfMode": dtmfMode,
        "incomingMode": incomingMode,
        if (agencyId != null) "agencyId": agencyId!,
        if (workstationId != null) "workstationId": workstationId!,
        if (outbound != null) "outbound": outbound!.toJson(),
        "createdAt": createdAt,
        "updatedAt": updatedAt,
      };
}

class VoiceAccountCreated {
  final VoiceAccount voiceAccount;
  final VoiceAccountCreatedSip sip;
  final String notice;
  final bool? secretRedacted;

  const VoiceAccountCreated({
    required this.voiceAccount,
    required this.sip,
    required this.notice,
    this.secretRedacted,
  });

  factory VoiceAccountCreated.fromJson(Map<String, dynamic> json) => VoiceAccountCreated(
        voiceAccount: VoiceAccount.fromJson(json["voiceAccount"] as Map<String, dynamic>),
        sip: VoiceAccountCreatedSip.fromJson(json["sip"] as Map<String, dynamic>),
        notice: json["notice"] as String,
        secretRedacted: json["secretRedacted"] == null ? null : json["secretRedacted"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "voiceAccount": voiceAccount.toJson(),
        "sip": sip.toJson(),
        "notice": notice,
        if (secretRedacted != null) "secretRedacted": secretRedacted!,
      };
}

class VoiceAccountCreatedSip {
  final String username;
  final String? password;
  final String? domain;
  final int port;
  final List<String> transports;
  final String? wssUrl;

  const VoiceAccountCreatedSip({
    required this.username,
    this.password,
    this.domain,
    required this.port,
    required this.transports,
    this.wssUrl,
  });

  factory VoiceAccountCreatedSip.fromJson(Map<String, dynamic> json) => VoiceAccountCreatedSip(
        username: json["username"] as String,
        password: json["password"] == null ? null : json["password"] as String,
        domain: json["domain"] == null ? null : json["domain"] as String,
        port: (json["port"] as num).toInt(),
        transports: (json["transports"] as List<dynamic>).map((e) => e as String).toList(),
        wssUrl: json["wssUrl"] == null ? null : json["wssUrl"] as String,
      );

  Map<String, dynamic> toJson() => {
        "username": username,
        if (password != null) "password": password!,
        if (domain != null) "domain": domain!,
        "port": port,
        "transports": transports.map((e) => e).toList(),
        if (wssUrl != null) "wssUrl": wssUrl!,
      };
}

class VoiceAccountOutbound {
  final String callerId;
  final List<String> allowedPrefixes;

  const VoiceAccountOutbound({
    required this.callerId,
    required this.allowedPrefixes,
  });

  factory VoiceAccountOutbound.fromJson(Map<String, dynamic> json) => VoiceAccountOutbound(
        callerId: json["callerId"] as String,
        allowedPrefixes: (json["allowedPrefixes"] as List<dynamic>).map((e) => e as String).toList(),
      );

  Map<String, dynamic> toJson() => {
        "callerId": callerId,
        "allowedPrefixes": allowedPrefixes.map((e) => e).toList(),
      };
}

class VoiceAccountSip {
  final String username;
  final String extension;

  const VoiceAccountSip({
    required this.username,
    required this.extension,
  });

  factory VoiceAccountSip.fromJson(Map<String, dynamic> json) => VoiceAccountSip(
        username: json["username"] as String,
        extension: json["extension"] as String,
      );

  Map<String, dynamic> toJson() => {
        "username": username,
        "extension": extension,
      };
}

/// Whether WhatsApp calling exists for this WAapi application. Only numbers on the official WhatsApp Business Platform (Cloud API) can call.
class WaapiStatus {
  final String waapiAccountId;
  final String connectionType;
  final String whatsappCalling;
  final Map<String, dynamic>? metaConnection;
  final String notice;

  const WaapiStatus({
    required this.waapiAccountId,
    required this.connectionType,
    required this.whatsappCalling,
    this.metaConnection,
    required this.notice,
  });

  factory WaapiStatus.fromJson(Map<String, dynamic> json) => WaapiStatus(
        waapiAccountId: json["waapiAccountId"] as String,
        connectionType: json["connectionType"] as String,
        whatsappCalling: json["whatsappCalling"] as String,
        metaConnection: json["metaConnection"] == null ? null : json["metaConnection"] as Map<String, dynamic>,
        notice: json["notice"] as String,
      );

  Map<String, dynamic> toJson() => {
        "waapiAccountId": waapiAccountId,
        "connectionType": connectionType,
        "whatsappCalling": whatsappCalling,
        if (metaConnection != null) "metaConnection": metaConnection!,
        "notice": notice,
      };
}

/// Signalling and ICE details for a WebRTC client. The SIP password is never returned: the device holds the voice-account credential the application delivered to it.
class WebrtcSession {
  final String voiceAccountId;
  final WebrtcSessionSip sip;
  final List<IceServer> iceServers;
  final String iceTransportPolicy;
  final String expiresAt;
  final int ttlSeconds;
  final WebrtcSessionWsTicket wsTicket;

  const WebrtcSession({
    required this.voiceAccountId,
    required this.sip,
    required this.iceServers,
    required this.iceTransportPolicy,
    required this.expiresAt,
    required this.ttlSeconds,
    required this.wsTicket,
  });

  factory WebrtcSession.fromJson(Map<String, dynamic> json) => WebrtcSession(
        voiceAccountId: json["voiceAccountId"] as String,
        sip: WebrtcSessionSip.fromJson(json["sip"] as Map<String, dynamic>),
        iceServers: (json["iceServers"] as List<dynamic>).map((e) => IceServer.fromJson(e as Map<String, dynamic>)).toList(),
        iceTransportPolicy: json["iceTransportPolicy"] as String,
        expiresAt: json["expiresAt"] as String,
        ttlSeconds: (json["ttlSeconds"] as num).toInt(),
        wsTicket: WebrtcSessionWsTicket.fromJson(json["wsTicket"] as Map<String, dynamic>),
      );

  Map<String, dynamic> toJson() => {
        "voiceAccountId": voiceAccountId,
        "sip": sip.toJson(),
        "iceServers": iceServers.map((e) => e.toJson()).toList(),
        "iceTransportPolicy": iceTransportPolicy,
        "expiresAt": expiresAt,
        "ttlSeconds": ttlSeconds,
        "wsTicket": wsTicket.toJson(),
      };
}

class WebrtcSessionSip {
  final String wssUrl;
  final String domain;
  final String username;
  final String extension;
  final bool certificateTrusted;

  const WebrtcSessionSip({
    required this.wssUrl,
    required this.domain,
    required this.username,
    required this.extension,
    required this.certificateTrusted,
  });

  factory WebrtcSessionSip.fromJson(Map<String, dynamic> json) => WebrtcSessionSip(
        wssUrl: json["wssUrl"] as String,
        domain: json["domain"] as String,
        username: json["username"] as String,
        extension: json["extension"] as String,
        certificateTrusted: json["certificateTrusted"] as bool,
      );

  Map<String, dynamic> toJson() => {
        "wssUrl": wssUrl,
        "domain": domain,
        "username": username,
        "extension": extension,
        "certificateTrusted": certificateTrusted,
      };
}

/// Single-use WebSocket ticket (about a minute): connect to `wsTicket.url`. Use POST /webrtc/ws-ticket for a fresh one on every reconnect.
class WebrtcSessionWsTicket {
  final String ticket;
  final String url;
  final String expiresAt;
  final int ttlSeconds;

  const WebrtcSessionWsTicket({
    required this.ticket,
    required this.url,
    required this.expiresAt,
    required this.ttlSeconds,
  });

  factory WebrtcSessionWsTicket.fromJson(Map<String, dynamic> json) => WebrtcSessionWsTicket(
        ticket: json["ticket"] as String,
        url: json["url"] as String,
        expiresAt: json["expiresAt"] as String,
        ttlSeconds: (json["ttlSeconds"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "ticket": ticket,
        "url": url,
        "expiresAt": expiresAt,
        "ttlSeconds": ttlSeconds,
      };
}

/// The call permission a WhatsApp user gave to the business number, as last reported by Meta.
class WhatsAppCallPermission {
  final String waId;
  final String status;
  final String? expiresAt;
  final String source;
  final String? responseSource;
  final int consecutiveUnanswered;
  final String eventAt;
  final String updatedAt;

  const WhatsAppCallPermission({
    required this.waId,
    required this.status,
    this.expiresAt,
    required this.source,
    this.responseSource,
    required this.consecutiveUnanswered,
    required this.eventAt,
    required this.updatedAt,
  });

  factory WhatsAppCallPermission.fromJson(Map<String, dynamic> json) => WhatsAppCallPermission(
        waId: json["waId"] as String,
        status: json["status"] as String,
        expiresAt: json["expiresAt"] == null ? null : json["expiresAt"] as String,
        source: json["source"] as String,
        responseSource: json["responseSource"] == null ? null : json["responseSource"] as String,
        consecutiveUnanswered: (json["consecutiveUnanswered"] as num).toInt(),
        eventAt: json["eventAt"] as String,
        updatedAt: json["updatedAt"] as String,
      );

  Map<String, dynamic> toJson() => {
        "waId": waId,
        "status": status,
        if (expiresAt != null) "expiresAt": expiresAt!,
        "source": source,
        if (responseSource != null) "responseSource": responseSource!,
        "consecutiveUnanswered": consecutiveUnanswered,
        "eventAt": eventAt,
        "updatedAt": updatedAt,
      };
}

/// A single-use WebSocket ticket for the SIP WebRTC signalling connection. Request a new one before every (re)connect.
class WsTicket {
  final String ticket;
  final String url;
  final String expiresAt;
  final int ttlSeconds;

  const WsTicket({
    required this.ticket,
    required this.url,
    required this.expiresAt,
    required this.ttlSeconds,
  });

  factory WsTicket.fromJson(Map<String, dynamic> json) => WsTicket(
        ticket: json["ticket"] as String,
        url: json["url"] as String,
        expiresAt: json["expiresAt"] as String,
        ttlSeconds: (json["ttlSeconds"] as num).toInt(),
      );

  Map<String, dynamic> toJson() => {
        "ticket": ticket,
        "url": url,
        "expiresAt": expiresAt,
        "ttlSeconds": ttlSeconds,
      };
}
