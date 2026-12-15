import { DEFAULT_SCOPES, WEBHOOK_EVENTS } from '../../../apps/catalog';
import { ERROR_CODES } from '../../../public-api/contract';
import { table, type Gen } from './gen';

export const PACKAGE_FILE_NAMES = [
  'BIZENLY_MASTER_INTEGRATION.md',
  'BIZENLY_APP_SETTINGS_SETUP.md',
  'BIZENLY_IVR_APP_INTEGRATION.md',
  'BIZENLY_WHATSAPP_SIP_INTEGRATION.md',
  'BIZENLY_WORKSTATION_RESOURCE_MANAGEMENT.md',
  'BIZENLY_DID_MANAGEMENT.md',
  'BIZENLY_CHANNEL_MANAGEMENT.md',
  'BIZENLY_INTERNAL_APP_COMMUNICATION.md',
  'BIZENLY_AI_CALLING_INTEGRATION.md',
  'BIZENLY_MOBILE_CALLING_INTEGRATION.md',
  'BIZENLY_WEBHOOK_INTEGRATION.md',
  'BIZENLY_SECURITY_REQUIREMENTS.md',
  'BIZENLY_CLAUDE_IMPLEMENTATION_PROMPT.md',
  'openapi.json',
  'openapi.yaml',
  'bizenly-postman-collection.json',
  'bizenly-postman-environment.example.json',
  'bizenly-integration-config.example.json',
] as const;

/** BIZENLY_CLAUDE_IMPLEMENTATION_PROMPT.md: every endpoint it names is read from the live registry (Gen throws on an unknown one). */
export function buildPrompt(g: Gen): string {
  return checkPromptLiterals(buildPromptText(g));
}

/** Backticked tokens in the prompt that are not event names or error codes (config keys, file names, fields). */
const NOT_EVENTS = new Set(['resource.version', 'openapi.json', 'openapi.yaml']);

/**
 * Every event name and error code the prompt mentions is checked against the live registries (WEBHOOK_EVENTS, ERROR_CODES),
 * like Gen.route does for operationIds: renaming one without updating the prompt throws instead of drifting silently.
 */
export function checkPromptLiterals(text: string): string {
  const events = new Set<string>(WEBHOOK_EVENTS);
  const codes = new Set<string>(ERROR_CODES);
  for (const m of text.matchAll(/`([a-z][a-z_]*(?:\.[a-z_.]+)?)`/g)) {
    const t = m[1]!;
    if (t.includes('.')) {
      if (NOT_EVENTS.has(t) || t.startsWith('features.')) continue;
      if (!events.has(t)) throw new Error(`docs: prompt names unknown webhook event ${t}`);
    } else if (t.includes('_') && !codes.has(t)) {
      throw new Error(`docs: prompt names unknown error code ${t}`);
    }
  }
  return text;
}

function buildPromptText(g: Gen): string {
  const nsOps = g.idsByTag('Bizenly integration');
  const defaultScopes = DEFAULT_SCOPES.bizenly.map((s) => `\`${s}\``).join(', ');
  return `# Bizenly implementation prompt for Claude Code

You are a Claude Code session working inside the **Bizenly repository**. Your task is to integrate Bizenly with the BetaZen SIP Controller exactly as its contract describes. This prompt was generated from the running controller.

| | |
| --- | --- |
| Controller API version | \`${g.version.api}\` |
| Integration version | \`${g.version.integration}\` (header \`X-Bizenly-Integration-Version\`; supported: ${g.version.supported.map((v) => `\`${v}\``).join(', ')}) |
| API base URL | \`${g.baseUrl}\` (the real value comes from the global admin App Settings) |
| Integration namespace | \`/v1/integrations/bizenly/*\` (${nsOps.length} routes) |
| Default Bizenly scopes | ${defaultScopes} |

## Capabilities of this controller

${g.ep('bzGetCapabilities')} answers with the fields below; the values are computed from real state at call time, so read them at runtime instead of assuming.

${g.schemaTable(g.responseSchema('bzGetCapabilities'))}

## Authoritative inputs (read them first, do not guess)

The integration package that came with this prompt contains:

${table(['File', 'Use it for'], [
    ['`openapi.json` / `openapi.yaml`', 'The exact paths, schemas, scopes and errors. If this prompt and the OpenAPI document disagree, the OpenAPI document wins.'],
    ['`bizenly-postman-collection.json`, `bizenly-postman-environment.example.json`', 'Trying calls by hand against a test controller.'],
    ['`bizenly-integration-config.example.json`', 'The shape of the settings Bizenly stores.'],
    ['`BIZENLY_MASTER_INTEGRATION.md`', 'Overview, authentication, errors, migration.'],
    ['`BIZENLY_APP_SETTINGS_SETUP.md`', 'The global admin App Settings.'],
    ['`BIZENLY_WORKSTATION_RESOURCE_MANAGEMENT.md`, `BIZENLY_DID_MANAGEMENT.md`, `BIZENLY_CHANNEL_MANAGEMENT.md`', 'Workstations, numbers, channels, endpoints.'],
    ['`BIZENLY_INTERNAL_APP_COMMUNICATION.md`', 'Calls between agents.'],
    ['`BIZENLY_IVR_APP_INTEGRATION.md`, `BIZENLY_AI_CALLING_INTEGRATION.md`, `BIZENLY_WHATSAPP_SIP_INTEGRATION.md`', 'IVR, AI, translation, WhatsApp.'],
    ['`BIZENLY_MOBILE_CALLING_INTEGRATION.md`', 'Incoming calls, push, WebRTC, call control.'],
    ['`BIZENLY_WEBHOOK_INTEGRATION.md`', 'Events, signature verification, synchronisation.'],
    ['`BIZENLY_SECURITY_REQUIREMENTS.md`', 'Security rules for the Bizenly side.'],
  ])}

Rules that apply to everything below:

- Use only the operationIds and paths named in this prompt or present in \`openapi.json\`. **Never invent an endpoint.** If something you need is missing, stop and report it instead of working around it.
- The controller is the source of truth for telephony infrastructure (numbers, channels, endpoints, calls, usage). Bizenly is the source of truth for agencies, workstations, users, plans and screens.
- The client secret, SIP passwords, join tokens and webhook secrets live only in Bizenly's server-side encrypted settings. Never put them in client code, logs, fixtures, tests or the repository.
- Preserve existing functionality: do not break or remove existing Bizenly features. Add behind feature flags driven by ${g.op('bzGetCapabilities')}; keep every existing flow working.
- Every write to the controller sends an \`Idempotency-Key\` (stable per business action) and handles the errors of its route (see \`openapi.json\`).
- Write tests for each step (unit tests for mapping and signature code, integration tests against a mocked controller built from the OpenAPI document). Run them. Report honestly what passes and what could not be verified without a live controller.

## Step 0: inspect the Bizenly project

Before changing anything: read the repository structure, the existing voice, telephony, workstation, agency, DID, webhook and settings code, and the data model. List what already exists, what is missing, and any conflicts with this contract. Write the plan and the file list you will touch. Keep existing behaviour.

## Step 1: global Admin App Settings

Add (or extend) the global admin App Settings page with: API base URL, client id, client secret (encrypted, write-only in the UI), webhook signing secret(s) (current and previous), integration version, and feature switches. Add a "Test connection" button that requests a token (${g.ep('token')}), calls ${g.ep('me')} and ${g.ep('bzGetCapabilities')}, and shows ${g.ep('bzGetHealth')} issues. Cache the token until shortly before expiry; handle 401 by requesting a new one once.

## Step 2: voice service layer

Create one server-side module (for example \`voice-controller-client\`) that is the only code allowed to call the controller: token handling, retries of 429/503 with \`Retry-After\`, request ids in errors, idempotency keys, typed errors by \`code\`, and the \`X-Bizenly-Integration-Version\` header. A TypeScript SDK is provided in \`sdk/typescript\` (class \`BetaZenClient\`, generic \`request\` method) and a Dart SDK in \`sdk/dart\`; reuse them rather than writing a second client. Read ${g.ep('bzGetEntitlements')} to know what Bizenly may do and hide the rest in the UI.

## Step 3: workstation provisioning and ownership

- When a workstation is created in Bizenly, provision it with ${g.ep('bzCreateWorkstation')}; keep the returned \`tenantId\` and \`version\`.
- Mirror lifecycle: ${g.ep('bzSuspendWorkstation')}, ${g.ep('bzReactivateWorkstation')}, ${g.ep('bzArchiveWorkstation')}, ${g.ep('bzDecommissionWorkstation')} (asynchronous; follow the operation with ${g.ep('bzGetOperation')}). Update Bizenly-owned fields with ${g.ep('bzUpdateWorkstation')} and \`expectedVersion\`; on \`version_conflict\` re-read and retry.
- **Enforce ownership in Bizenly on every request**: agency, workstation and voice-account ownership are checked in Bizenly before any controller call; never forward an id taken from a browser. Use tokens bound to the workstation for per-workstation work.

## Step 4: DID and channel management

- Inventory and assignment: ${g.ep('bzListAvailableDids')}, ${g.ep('bzReserveDid')}, ${g.ep('bzAssignDid')}, ${g.ep('bzBulkAssignDids')}, ${g.ep('bzTransferDid')}, ${g.ep('bzGetDidHistory')}.
- Release is asynchronous: ${g.ep('bzReleaseDid')} then follow the operation and the events \`did.release.completed\` and \`did.quarantined\`.
- Invalid numbers: show ${g.ep('bzListInvalidDids')}, offer ${g.ep('bzVerifyDid')}, ${g.ep('bzGetDidReplacementCandidates')} and ${g.ep('bzReplaceDid')}; react to \`did.invalid\`, \`did.degraded\`, \`did.restored\`.
- Channels: ${g.ep('bzAllocateChannels')}, ${g.ep('bzSetWorkstationChannels')}, ${g.ep('bzReleaseChannels')}, ${g.ep('bzChannelsUsage')}. Respect \`capacity_exceeded\` and \`self_service_disabled\`.
- SIP endpoints for agents: ${g.ep('bzCreateSipEndpoint')}, ${g.ep('bzRotateSipEndpoint')}, ${g.ep('bzRevokeSipEndpoint')}. The password appears once: forward it straight to the device and do not store it.
- Resource dashboards: ${g.ep('bzGetResources')}, ${g.ep('bzGetWorkstationResources')}, ${g.ep('bzGetWorkstationUsage')}.

## Step 5: internal application communication

Calls between agents use ${g.ep('createCall')} with a destination that is a voice account (internal extension) of the same application, with \`metadata\` (\`module\`, \`entityType\`, \`entityId\`, \`initiatedBy\`, \`correlationId\`). Allow cross-workstation internal calls only if ${g.op('bzGetEntitlements')} says the owner enabled them.

## Step 6: IVR and AI calling

- IVR: ${g.ep('createIvrFlow')}, ${g.ep('updateIvrFlowDraft')}, ${g.ep('publishIvrFlow')}, ${g.ep('rollbackIvrFlow')}, then route numbers with ${g.ep('setDidRoute')}.
- AI: ${g.ep('listAiDisclosureTemplates')}, ${g.ep('createAiAgent')}, ${g.ep('updateAiAgentDraft')}, ${g.ep('publishAiAgent')}, ${g.ep('startCallAi')}, ${g.ep('stopCallAi')}. Translation: ${g.ep('startCallTranslation')}, ${g.ep('stopCallTranslation')}. Read ${g.ep('getCallTranscript')} and ${g.ep('getCallSummary')}.
- Show each feature only when the capabilities answer allows it, and surface owner refusals (\`ai_disabled\`, \`ai_budget_exceeded\`, \`provider_key_missing\`) as clear messages.

## Step 7: official WhatsApp SIP

Use only the official Meta WhatsApp Business Calling path: ${g.ep('bzProvisionWhatsappSip')}, ${g.ep('bzVerifyWhatsappSip')}, ${g.ep('bzListWhatsappSipAccounts')}, ${g.ep('bzDisconnectWhatsappSip')}; for permission-based outbound calls ${g.ep('requestCallPermission')}, ${g.ep('getCallPermission')} and ${g.ep('createWhatsAppCall')}. Do not build QR-session based WhatsApp calling. Show the \`blockers\` list to the user and tell them which steps Meta requires; check Meta's current documentation for account eligibility.

## Step 8: incoming-call webhooks

Implement one public HTTPS endpoint that verifies every webhook (see \`BIZENLY_WEBHOOK_INTEGRATION.md\`: raw body, headers \`X-BetaZen-Signature\` and \`X-BetaZen-Timestamp\`, five minute tolerance, current and previous secret, constant-time compare), stores the event by \`eventId\` first (unique key), answers 2xx quickly, and processes asynchronously. Register it with ${g.ep('bzCreateWebhook')} if the owner enabled self-service, otherwise give the owner the URL; confirm with ${g.ep('bzTestWebhook')}. Handle at least: \`call.incoming\`, \`call.answered\`, \`call.ring_cancelled\`, \`call.claimed\`, \`call.missed\`, \`call.completed\`, \`call.failed\`, \`recording.completed\`, \`transcript.ready\`, \`workstation.*\`, \`did.*\`, \`channel.*\`, \`sip.endpoint.*\`, \`whatsapp.sip.*\`, \`integration.resync.requested\`. Ignore unknown events and unknown fields.

## Step 9: mobile notification routing

On \`call.incoming\`: resolve the workstation and agents in Bizenly (ownership check), send an FCM or APNs VoIP push containing only the \`callId\` and display data, and let the app answer through Bizenly's backend with ${g.ep('answerCall')}. Register devices with ${g.ep('registerDevice')} (and ${g.ep('updateDeviceToken')}, ${g.ep('revokeDevice')}). Treat \`already_answered\` and \`ring_not_active\` as normal outcomes; cancel notifications on \`call.ring_cancelled\` and \`call.claimed\`; reconnect with ${g.ep('rejoinCall')}. The Flutter app uses \`sdk/dart\` and WebRTC with ${g.ep('createWebrtcSession')}; the app never holds the client secret. Android needs a high priority FCM message and a full-screen call notification; iOS needs PushKit and CallKit.

## Step 10: call management

Expose in the agent UI, through the backend: ${g.ep('holdCall')}, ${g.ep('resumeCall')}, ${g.ep('muteCall')}, ${g.ep('unmuteCall')}, ${g.ep('sendCallDtmf')}, ${g.ep('transferCall')}, ${g.ep('startAttendedTransfer')}, ${g.ep('completeAttendedTransfer')}, ${g.ep('forwardCall')}, ${g.ep('parkCall')}, ${g.ep('retrieveCall')}, ${g.ep('mergeCalls')}, ${g.ep('createCallConference')}, ${g.ep('addCallParticipant')}, ${g.ep('hangupCall')}, recording control (${g.ep('startCallRecording')}, ${g.ep('stopCallRecording')}), and call data (${g.ep('listCallParticipants')}, ${g.ep('getCallEvents')}, ${g.ep('getCallCdr')}, ${g.ep('listRecordings')}, ${g.ep('createRecordingAccess')}). Follow the recording consent rules of the owner and the law.

## Step 11: synchronisation and reconciliation

Keep a local mirror of workstations, DIDs, channels, SIP endpoints and WhatsApp accounts: initial load with ${g.ep('bzSyncSnapshot')}, then ${g.ep('bzSyncChanges')} from the snapshot cursor, applying changes by \`resource.version\`. On \`cursor_expired\` or \`integration.resync.requested\` take a new snapshot. Show ${g.ep('bzSyncStatus')} and ${g.ep('bzGetHealth')} in the admin screen. Run a periodic reconciliation job in Bizenly that compares its records with the snapshot, and ask for a controller side check with ${g.ep('bzSyncResync')} when drift is found. The controller wins for infrastructure status, DID allocation, channel use, calls and usage; Bizenly wins for names, external ids, services, metadata and its own defaults.

## Step 12: usage and billing

Import usage from ${g.ep('bzGetUsageReport')} (per application, agency or workstation; daily or monthly) and ${g.ep('bzGetWorkstationUsage')}, and \`usage.updated\` / \`billing.reconciled\` events into Bizenly's own billing, idempotently by period.

## Step 13: security and tenancy

Follow \`BIZENLY_SECURITY_REQUIREMENTS.md\`. In particular: encrypted secrets, bound tokens, ownership checks before every controller call, signature and replay checks on webhooks, no secrets in logs, least-privilege scopes (ask the owner only for the scopes you use).

## Step 14: test and report

Implement the complete integration and test it: signature verification (valid, wrong secret, old timestamp, tampered body), duplicate event handling, idempotent retries, \`version_conflict\` handling, ownership denial, sync after \`cursor_expired\`, incoming call race (\`already_answered\`), release and replace flows with operations. Use the Postman collection against a test controller for the live checks you can perform. Finish with a report: what was implemented, which files changed, tests run with results, and anything blocked by missing owner configuration or credentials.
`;
}
