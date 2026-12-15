import { DEFAULT_POLICY } from '../../../apps/policy.service';
import { TokenBucketLimiter } from '../../../apps/rate-limit';
import { DEFAULT_GENERAL_RATE_PER_MINUTE, DEFAULT_TOKEN_RATE_PER_MINUTE } from '../../../public-api/rate-defaults';
import { PH, fence, table, type Gen } from './gen';

export const CHANGELOG: { version: string; date: string; items: string[] }[] = [
  {
    version: '0.9.0',
    date: '2026-12',
    items: [
      'New namespace `/v1/integrations/bizenly/*` (tag "Bizenly integration"): capabilities, health, resources, entitlements, agencies, workstation lifecycle, DID inventory and lifecycle, channel allocation, SIP endpoints, WhatsApp SIP, webhooks, sync, operations.',
      'Common call control and recordings on `/v1` (hold, mute, transfer, park, merge, conference, recording control, CDR, events, quality, summary).',
      'Integration version header `X-Bizenly-Integration-Version` (current value 2026-12-01).',
      'Webhook envelopes may carry the optional top-level fields `workstationId`, `agencyId`, `resource` and `correlationId`. Existing fields are unchanged and `schemaVersion` stays 1.',
      'New scopes: integration:read, workstations:manage, numbers:manage, channels:manage.',
      'New error codes for versioning, ownership, DID lifecycle, entitlements and capacity (see the errors page).',
      'Per-application optional IP allow-list, token lifetime, owner-managed entitlements.',
    ],
  },
  {
    version: '0.8.x and earlier',
    date: 'earlier',
    items: ['`/v1/bizenly/*` routes, voice accounts, calls, webhooks, WebRTC, devices, IVR, AI, billing, compliance and Meta routes. All of them keep working unchanged.'],
  },
];

export function pageIndex(g: Gen): string {
  const nsCount = g.idsByTag('Bizenly integration').length;
  return `# Bizenly integration documentation

This documentation is generated from the live contract of the SIP Controller: every route, scope, schema, error code and event listed here is read from the running software, so it cannot drift from the implementation.

| | |
| --- | --- |
| API version | \`${g.version.api}\` |
| Integration version | \`${g.version.integration}\` (send it as \`X-Bizenly-Integration-Version\`) |
| API base URL | \`${g.baseUrl}\` (use the API host the owner gave you) |
| Integration routes | ${nsCount} under \`/v1/integrations/bizenly/*\`, plus the common \`/v1\` routes for calls, IVR, AI, WebRTC, devices and billing |

## Overview

The SIP Controller owns telephony: operator trunks, DIDs, channels, SIP and WebRTC endpoints, call routing, recording, IVR, AI and WhatsApp calling. Bizenly owns its agencies, workstations, users, billing plans and screens. Bizenly talks to the controller only through this API, with an OAuth client that has scopes and limits set by the owner. Bizenly never receives server access, operator credentials, trunk details or data of other applications.

\`\`\`
  Customer / WhatsApp user
          |
   Operator or Meta
          |
 +--------+---------------------------+          +----------------------------+
 |   SIP Controller (single server)   |  HTTPS   |  Bizenly backend           |
 |  trunks, DIDs, channels, calls     |<-------->|  agencies, workstations,   |
 |  IVR, AI, recording, WebRTC        |  webhooks|  users, billing, push      |
 +--------+---------------------------+  signed  +-------------+--------------+
          | WebRTC / SIP over WSS                              | push (FCM / APNs)
          v                                                    v
   Agent browser or phone  <------------------------  Bizenly mobile / web app
\`\`\`

Division of responsibility:

${table(
  ['The SIP Controller decides', 'Bizenly decides'],
  [
    ['What numbers, channels and features exist and which the application may use (entitlements)', 'Which workstation gets which number, channels, endpoints and features'],
    ['Infrastructure status of DIDs, trunks, calls, CDR, usage', 'Display names, agency names, external ids, subscriptions, metadata, defaults it chose'],
    ['Security, tenant isolation, rate limits, recording and AI policy', 'Users, roles, plans, invoices to its own customers'],
  ],
)}

## Reading guide

${table(
  ['Page', 'What it covers'],
  [
    [g.link('quick-start', 'Quick start'), 'First token, capabilities, first workstation, first number, first call'],
    [g.link('authentication', 'Authentication'), 'OAuth client credentials, scopes, token binding, versions, rate limits, idempotency'],
    [g.link('app-settings', 'App settings'), 'What the owner configures in the panel and what Bizenly stores in its global admin settings'],
    [g.link('workstations', 'Workstations'), 'Provision and manage the lifecycle'],
    [g.link('did-management', 'DID management'), 'Inventory, reserve, assign, release, replace, invalid numbers'],
    [g.link('channels', 'Channels'), 'Capacity allocation per workstation'],
    [g.link('sip-endpoints', 'SIP endpoints'), 'SIP and WebRTC credentials for agents'],
    [g.link('ivr', 'IVR'), 'IVR flows and routing numbers to them'],
    [g.link('ai-calling', 'AI calling'), 'AI agents on calls'],
    [g.link('translation', 'Translation'), 'Real-time translation between two parties'],
    [g.link('whatsapp-sip', 'WhatsApp SIP'), 'Official Meta WhatsApp Business Calling'],
    [g.link('incoming-calls', 'Incoming calls'), 'Webhook to answer lifecycle'],
    [g.link('mobile-calling', 'Mobile calling'), 'Flutter, push, WebRTC'],
    [g.link('call-control', 'Call control'), 'Hold, transfer, conference, recording, CDR'],
    [g.link('webhooks', 'Webhooks'), 'Events, signatures, retries'],
    [g.link('sync', 'Synchronisation'), 'Snapshot, change feed, reconciliation'],
    [g.link('internal-app-communication', 'Internal app communication'), 'Calls between workstations and agents of Bizenly'],
    [g.link('billing-usage', 'Billing and usage'), 'Usage per workstation'],
    [g.link('security', 'Security'), 'Requirements for the Bizenly side'],
    [g.link('errors', 'Errors'), 'Every error code'],
    [g.link('troubleshooting', 'Troubleshooting'), 'Common problems'],
    [g.link('changelog', 'Version history'), 'What changed'],
    [g.link('migration', 'Migration'), 'Moving an existing Bizenly integration to 0.9.0'],
  ],
)}

## Bootstrap sequence

1. The owner creates the application of kind Bizenly in the panel (Integrations), grants scopes, sets entitlements and adds the webhook host.
2. Bizenly requests a token and calls ${g.op('bzGetCapabilities')} (this records "first token" and "first capabilities call" evidence).
3. Bizenly registers a webhook and calls ${g.op('bzTestWebhook')} (records "webhook verified").
4. Bizenly takes a snapshot with ${g.op('bzSyncSnapshot')} (records "first snapshot").
5. The integration becomes active; ${g.op('bzGetHealth')} reports the checklist and any issue.
`;
}

export function pageQuickStart(g: Gen): string {
  return `# Quick start

Everything below is server to server. Keep the client secret on the Bizenly backend only; never ship it in a browser or mobile app.

## 1. Get a token

${fence('bash', 'curl -sS -X POST "$BASE_URL/v1/auth/token" \\\n  -u "<CLIENT_ID>:<CLIENT_SECRET>" \\\n  -d grant_type=client_credentials')}

The answer holds \`access_token\`, \`token_type\`, \`expires_in\` and \`scope\`. Cache the token until shortly before it expires.

TypeScript:

${fence('ts', `import { BetaZenClient } from './sdk/typescript/src/index.ts';

const client = new BetaZenClient({
  baseUrl: process.env.SIP_API_URL!, // ${g.baseUrl}
  clientId: process.env.SIP_CLIENT_ID!,
  clientSecret: process.env.SIP_CLIENT_SECRET!,
});`)}

Dart:

${fence('dart', `import 'package:betazen_sip/betazen_sip.dart';

final client = BetaZenClient(
  baseUrl: const String.fromEnvironment('SIP_API_URL'),
  clientId: clientId, // read from your backend configuration, never hard-coded
  clientSecret: clientSecret,
);`)}

(Mobile apps should not hold the client secret at all: your backend calls the API and hands the app only short-lived data.)

## 2. Ask what is available

${g.samples('bzGetCapabilities')}

The answer lists feature flags computed from real state (for example whether WhatsApp calling is configured and whether capacity is enforced), the granted scopes and the operationIds available to you.

## 3. Provision a workstation

${g.samples('bzCreateWorkstation', { body: { workstationId: PH.ws, agencyId: PH.agency, displayName: 'Support desk' } })}

With owner-managed workstations the workstation must already be in the application mapping, otherwise you receive \`workstation_not_mapped\`.

## 4. Take a number

Reserve, then assign (or assign directly):

${g.samples('bzAssignDid', { body: { number: PH.e164, workstationId: PH.ws } })}

## 5. Create an agent endpoint

${g.samples('bzCreateSipEndpoint', { body: { workstationId: PH.ws, displayName: 'Agent Asha', webrtc: true } })}

Creating a workstation provisions its tenant (the isolation container) only; the workstation's voiceAccountId is the first endpoint you create here (it is null until then), and services is descriptive metadata that provisions nothing. Credentials are shown only once, so they are never created inside the idempotent workstation call.

The SIP password is shown once in this answer. Store it in your secret store immediately; it is never returned again and is not replayed from the idempotency cache.

## 6. Receive the first call

Register a webhook (${g.ep('bzCreateWebhook')}), verify the signature (see ${g.link('webhooks', 'Webhooks')}), and handle \`call.incoming\` as described in ${g.link('incoming-calls', 'Incoming calls')}.

## 7. Make the first call

${g.samples('createCall', { body: { voiceAccountId: PH.uuid, destination: PH.e164 } })}
`;
}

export function pageAuthentication(g: Gen): string {
  const cap = TokenBucketLimiter.capacityFor(DEFAULT_POLICY.requestsPerMinute);
  return `# Authentication, limits and idempotency

## OAuth 2.0 client credentials

Request a token with ${g.ep('token')}. Send \`grant_type=client_credentials\` and the client id and secret, either in an HTTP Basic header or in the body (JSON or form encoded). Errors use the OAuth error format (\`invalid_client\`, \`invalid_scope\`, \`invalid_target\`, \`unauthorized_client\`, \`ip_not_allowed\`).

${g.reference(['token'])}

Use the token as \`Authorization: Bearer <access_token>\`. Ask the controller who you are with ${g.ep('me')}.

### Token binding

A token can be bound to one scope of ownership by adding \`workstation_id\`, \`agency_id\`, \`tenant_id\`, \`voice_account_id\` or \`storefront_host\` to the token request. A bound token can only see and change that workstation, tenant or voice account; anything outside is answered with \`binding_mismatch\`. Use bound tokens for anything that acts on behalf of one workstation (for example a service that handles one workstation's calls). Writes that affect the whole application (provisioning, DID inventory, channel pool) need an unbound token.

### Scopes

${g.scopesTable(['integration:read', 'workstations:manage', 'numbers:read', 'numbers:manage', 'channels:manage', 'usage:read', 'sip:endpoints', 'webhooks:manage', 'meta:provision', 'calls:read', 'calls:write', 'calls:control', 'recordings:read', 'transcripts:read', 'ivr:manage', 'ai:manage', 'ai:control', 'numbers:route', 'devices:write', 'webrtc:session', 'events:read', 'tenants:read', 'tenants:provision', 'billing:read'])}

A token never has more than the scopes the owner granted; requesting more answers \`invalid_scope\`.

### Network restrictions

The owner may set an IP allow-list on the application and a token lifetime. A request from another address answers \`ip_not_allowed\` (403), at token issuance and on every request.

## Integration version

Send \`X-Bizenly-Integration-Version: ${g.version.integration}\` on integration requests. Supported values: ${g.version.supported.map((v) => `\`${v}\``).join(', ')}. When the header is missing the current version is used; an unknown value answers \`integration_version_unsupported\` (400). The API version (\`${g.version.api}\`) is in \`info.version\` of the OpenAPI document.

## Rate limits

${table(
  ['Limit', 'Value'],
  [
    ['Per client address, all /v1 routes', `${DEFAULT_GENERAL_RATE_PER_MINUTE} requests per minute`],
    ['Per client address, token endpoint', `${DEFAULT_TOKEN_RATE_PER_MINUTE} requests per minute`],
    ['Per application (default, owner adjustable 60 to 6000)', `${DEFAULT_POLICY.requestsPerMinute} requests per minute, bucket capacity ${cap} (token bucket, refills continuously)`],
    ['Calls started per minute (default policy)', `${DEFAULT_POLICY.callsPerMinute}`],
    ['Front proxy (installer default)', '10 requests per second per address with a burst of 40; token endpoint 20 per minute with a burst of 10'],
  ],
)}

Authenticated responses carry \`RateLimit-Limit\`, \`RateLimit-Remaining\` and \`RateLimit-Reset\`. A refused request answers 429 \`rate_limited\` with \`Retry-After\`. The SDK retries 429 and 503 answers automatically; if you write your own client, wait for \`Retry-After\` and use exponential backoff with jitter.

## Idempotency

Every route marked idempotent accepts \`Idempotency-Key\` (8 to 128 characters of letters, digits, \`-\` and \`_\`). Repeating a request with the same key and body returns the stored result instead of acting twice; the result is kept 24 hours. The same key with a different body answers \`idempotency_key_reused\` (409); a still-running request answers \`idempotency_in_progress\` (409, retry after \`Retry-After\`). Responses that contain secrets (a SIP password, a join token, a webhook secret) are never stored: a replay shows the secret field as null. Generate the key once per business action and reuse it for every retry of that action.

## Pagination

List routes take \`limit\` and an opaque \`cursor\` and return \`nextCursor\` (null at the end). Never build a cursor yourself.

## Errors

Every error answers with the same envelope and a stable \`code\`. See ${g.link('errors', 'Errors')} for the full list. Validation errors list each problem under \`fields\`.
`;
}

export function pageAppSettings(g: Gen): string {
  return `# App settings

Two places hold settings: the owner panel of the SIP Controller, and the global admin App Settings screen inside Bizenly. This page says who sets what.

## In the SIP Controller panel (owner)

The owner opens Integrations, Bizenly integration, and sets:

${table(
  ['Setting', 'Effect'],
  [
    ['Application and credentials', 'OAuth client id and secret. The secret is shown once; rotation overlaps the old credential for a chosen number of hours.'],
    ['Scopes', 'Which routes the application can call.'],
    ['Entitlements', 'Workstation management (owner or application), maximum workstations and agencies, DID self-service, DID pool, maximum DIDs, allowed operators and regions, channel self-service, channel pool, AI, translation and conference limits, reservation time, quarantine days, release policy, cross-workstation internal calls.'],
    ['Webhooks', 'Allowed webhook hosts and whether the application may register its own endpoints.'],
    ['Network', 'IP allow-list, token lifetime.'],
    ['Documentation access', 'Public documentation, or protected with HTTP Basic (user `bizenly-docs`, generated password shown once).'],
  ],
)}

Read your own entitlements at any time with ${g.ep('bzGetEntitlements')}.

${g.reference(['bzGetEntitlements'])}

## In Bizenly (global admin App Settings)

Store these in Bizenly's own encrypted settings, never in client code and never in logs:

${table(
  ['Setting', 'Value'],
  [
    ['SIP API base URL', `The API host the owner gives you, for example \`${g.baseUrl}\``],
    ['Client id', 'Issued by the owner (placeholder `<CLIENT_ID>` in this documentation).'],
    ['Client secret', 'Issued by the owner (placeholder `<CLIENT_SECRET>`); encrypt at rest.'],
    ['Webhook signing secret', 'Returned once when the webhook is created (placeholder `<WEBHOOK_SECRET>`); keep the previous one while the owner rotates.'],
    ['Integration version', `\`${g.version.integration}\``],
    ['Features', 'IVR, AI calling, translation, WhatsApp SIP, mobile calling: show each only when ' + g.op('bzGetCapabilities') + ' says it is available.'],
  ],
)}

## Verify the setup

Call ${g.ep('bzGetHealth')}. It reports the bootstrap evidence (first token, first capabilities call, webhook verified, first snapshot) and every issue that stops the integration from being active.

${g.reference(['bzGetCapabilities', 'bzGetHealth'])}
`;
}

export function pageErrors(g: Gen): string {
  return `# Error codes

Errors have the form:

${fence('json', JSON.stringify({ error: { code: 'validation_failed', message: 'request failed validation', requestId: '<request id>', fields: [{ path: 'field', message: 'what is wrong' }] } }, null, 2))}

Quote \`requestId\` when you contact the owner. Handle errors by \`code\`, never by message text. Retry only \`rate_limited\`, \`idempotency_in_progress\` and server errors (5xx); everything else needs a change of the request or of the state.

${g.allErrors()}
`;
}

export function pageSecurity(g: Gen): string {
  return `# Security requirements for the Bizenly side

${table(
  ['Requirement', 'Why'],
  [
    ['Keep the client secret and webhook secrets in an encrypted secret store on the backend only.', 'A leaked secret gives full access to the application scopes.'],
    ['Never log tokens, SIP passwords, join tokens, webhook secrets or recording URLs.', 'These are bearer secrets.'],
    ['Use bound tokens for per-workstation work.', 'A bound token cannot touch another workstation even through a bug.'],
    ['Check workstation ownership in Bizenly before every call to the API, and again never trust ids from the browser.', 'The controller enforces ownership too, but Bizenly must not forward foreign ids.'],
    ['Verify the signature and the timestamp of every webhook over the raw body; process each `eventId` once.', 'Prevents forged and replayed events.'],
    ['Send an `Idempotency-Key` on every idempotent write and reuse it on retries.', 'Prevents duplicate numbers, endpoints and calls.'],
    ['Pass SIP passwords and join tokens to the one device that needs them, over TLS, and do not store them.', 'They are shown once.'],
    ['Do not expose controller error details to end users.', 'Messages can name internal states.'],
    ['Honour recording consent and AI disclosure rules of your jurisdiction.', 'The controller enforces the owner policy; the legal duty stays with the application.'],
    ['Rotate the client credential on staff changes and on any suspicion.', 'Rotation overlaps by the hours the owner chooses.'],
  ],
)}

## What the controller guarantees

- Every request is limited to your application; other applications' resources answer \`not_found\`.
- Trunk identity, operator credentials, vault references and addresses are never returned.
- Workstation isolation is enforced by tenant on every read and write; a bound token is confined to its binding.
- Every write is audited, every state change is announced by a signed event.
- Webhook hosts must be allowed by the owner and must resolve to public addresses.

## Webhook signature (summary)

Header \`X-BetaZen-Signature\` carries \`v1=\` and the hex HMAC-SHA256 of \`<timestamp>.<raw body>\` using the endpoint secret; \`X-BetaZen-Timestamp\` is Unix seconds. Details in ${g.link('webhooks', 'Webhooks')}.

## Scopes needed by area

${g.scopesTable(['integration:read', 'workstations:manage', 'numbers:manage', 'channels:manage', 'sip:endpoints', 'webhooks:manage', 'calls:control', 'recordings:read'])}
`;
}

export function pageTroubleshooting(g: Gen): string {
  return `# Troubleshooting

${table(
  ['Symptom', 'Likely cause', 'What to do'],
  [
    ['401 \`invalid_token\`', 'The token expired or the credential was rotated or revoked.', 'Request a new token; check which credential the owner currently has active.'],
    ['403 \`insufficient_scope\`', 'The route needs a scope the token does not have.', `Check the scope of the route in this documentation and compare with ${g.ep('me')}. The owner grants scopes.`],
    ['403 \`ip_not_allowed\`', 'The owner set an IP allow-list.', 'Call from an allowed address or ask the owner to add yours.'],
    ['400 \`integration_version_unsupported\`', 'Unknown `X-Bizenly-Integration-Version`.', `Send ${g.version.supported.map((v) => `\`${v}\``).join(' or ')} or omit the header.`],
    ['422 \`app_not_eligible\`', 'The application is not of kind Bizenly.', 'The owner must create a Bizenly application.'],
    ['404 \`workstation_not_mapped\`', 'Owner-managed workstations: the workstation is not in the mapping.', 'Ask the owner to add it, or have application-managed workstations enabled.'],
    ['403 \`entitlement_exceeded\` / \`self_service_disabled\`', 'The owner has not allowed this amount or function.', `Read ${g.ep('bzGetEntitlements')}; ask the owner to change it.`],
    ['409 \`version_conflict\`', 'Someone changed the resource since you read it.', 'Re-read, merge your change, retry with the new `expectedVersion`.'],
    ['409 \`did_busy\`', 'Calls are live on the DID.', 'Wait, or release with the terminate policy where allowed.'],
    ['Webhooks not arriving', 'Endpoint disabled, host not allowed, or your endpoint answers non-2xx.', `Check ${g.ep('bzListWebhookDeliveries')}; use ${g.ep('bzTestWebhook')}; redeliver with ${g.ep('bzRedeliverWebhook')}.`],
    ['Signature check fails', 'You parsed the JSON before verifying, or used the wrong secret.', 'Verify the exact raw bytes; try the current and previous secret.'],
    ['`cursor_expired` on sync', 'The feed cursor is older than the retention window.', `Take a new snapshot with ${g.ep('bzSyncSnapshot')}.`],
    ['Incoming call does not ring the app', 'No webhook endpoint for `call.incoming`, workstation not active, or DID routed elsewhere.', `Check ${g.ep('bzGetHealth')} and the workstation status with ${g.ep('bzGetWorkstation')}.`],
    ['SIP endpoint does not register', 'Wrong credential, endpoint revoked, workstation suspended, or the device cannot reach the WSS address.', `List endpoints with ${g.ep('bzListSipEndpoints')}; rotate with ${g.ep('bzRotateSipEndpoint')}.`],
  ],
)}

If the table does not help, call ${g.ep('bzGetHealth')} and give the owner the \`requestId\` of a failing request.
`;
}

export function pageChangelog(_g: Gen): string {
  return `# Version history

${CHANGELOG.map((c) => `## ${c.version} (${c.date})\n\n${c.items.map((i) => `- ${i}`).join('\n')}`).join('\n\n')}

Integration versions: ${_g.version.supported.map((v) => `\`${v}\``).join(', ')}. A new integration version is announced here before it is accepted by the server.
`;
}

export function pageMigration(g: Gen): string {
  return `# Migration to 0.9.0

An existing Bizenly integration keeps working: the three \`/v1/bizenly/*\` routes, voice accounts, calls, webhooks and tokens are unchanged, and webhook envelopes keep their fields. Migrate step by step.

1. **Scopes.** Existing applications keep their scopes. Ask the owner to grant \`integration:read\`, \`workstations:manage\`, \`numbers:manage\` and \`channels:manage\` where you want to use the new routes (the owner confirms with a step-up).
2. **Entitlements.** The upgrade created an entitlement record for your application. Existing behaviour is kept (calls between workstations stay allowed); new applications start with everything denied. Read it with ${g.ep('bzGetEntitlements')}.
3. **Workstations.** Existing mapped workstations appear in ${g.ep('bzListWorkstations')} with status active. The owner still manages the mapping unless application-managed workstations are enabled.
4. **DIDs.** Numbers already allocated to you keep their allocation. The DID view now has three statuses (provider, allocation, operational) and a health block. Existing numbers that the owner had enabled start as provider status active.
5. **Webhooks.** Add handling for the new optional envelope fields and the new event names. Old names (for example \`ai.started\`) are still emitted next to the new ones (\`ai.session.started\`); deduplicate by \`eventId\` and migrate to the new names, then ignore the old ones.
6. **Sync.** Take a first snapshot with ${g.ep('bzSyncSnapshot')} and then follow ${g.ep('bzSyncChanges')}. Reconcile on every \`integration.resync.requested\`.
7. **Replace polling.** Use \`${'call.incoming'}\` and the other events instead of polling ${g.ep('activeCalls')}.

Nothing in 0.9.0 requires a change before you choose to adopt a feature.
`;
}
