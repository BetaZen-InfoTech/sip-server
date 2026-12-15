# Application API (`/v1`)

The API that Bizenly, WAapi and other applications call. It is served by the controller on
`127.0.0.1:3000` and published by nginx at `https://sip-api.<domain>/v1/`, or at
`https://<server-ip>/v1/` until a domain is active. It is a separate application from the owner admin
API: admin routes do not exist on this listener.

## Authentication: OAuth 2.0 client credentials

The owner creates the application and a credential in the admin panel (Applications → Create
credential). The client secret is shown once. The server stores only a keyed hash of it.

```http
POST /v1/auth/token
Authorization: Basic base64(client_id:client_secret)
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials[&scope=calls:read calls:write]
```

The client ID and secret can also go in the body (`client_id`, `client_secret`). JSON bodies are
accepted too.

```json
{ "access_token": "bzt_…", "token_type": "Bearer", "expires_in": 3600, "scope": "calls:read calls:write" }
```

- Tokens last 1 hour. Request a new one before `expires_in` runs out. There are no refresh tokens.
- Without `scope`, the token carries every scope granted to the application. A requested scope that
  is not granted returns `invalid_scope`.
- Errors use the OAuth format: `{"error":"invalid_client","error_description":"…"}`. Bad credentials
  return 401 `invalid_client`, a disabled application 400 `unauthorized_client`, an unsupported grant
  400 `unsupported_grant_type`.
- Revoking the credential, disabling the application or changing its scopes ends its tokens at once.
- Rate limit: 30 token requests per minute per IP (nginx: 20 per minute with a burst of 10).

Call every other endpoint with `Authorization: Bearer <access_token>`.

## Conventions (release 0.6.0)

- **Ownership.** Every route is scoped to the authenticated application. Ids in a body or query (`tenantId`, `voiceAccountId`, `outboundDid`) are only selectors, looked up inside your own application. An id that is not yours answers **404 `not_found`**, never 403, so another application's ids do not leak.
- **Pagination.** `?cursor=<opaque>&limit=1..200` (default 50). Lists answer `{ "items": [...], "nextCursor": string | null }`. `GET /v1/webhooks` keeps its `{ "webhooks": [...] }` shape.
- **Idempotency.** Every POST except `/v1/auth/token` accepts `Idempotency-Key: ^[A-Za-z0-9_-]{8,128}$`. It is strongly recommended for `POST /v1/calls`. The same key with the same body and the same token binding replays the first answer (a token with a different binding never gets another binding's stored response: it answers 422 `idempotency_key_reused`) (header `Idempotent-Replayed: true`); the same key with a different body answers 422 `idempotency_key_reused`; a request still running answers 409 `idempotency_in_progress` with `Retry-After: 1`. A request that fails is not remembered, so you can retry it. Keys are kept 24 hours. **Secrets are never stored:** a replayed voice-account create or rotate answers `sip.password: null` and `secretRedacted: true`; call `/rotate` to get a new password.
- **Rate limits.** Every authenticated response carries `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` (seconds). A refusal is 429 `rate_limited` with `Retry-After`. The per-application budget is the owner's `requests_per_minute` policy (default 600). Limits are held in memory in the single API process and reset when it restarts. A per-IP limit (1200 per minute) and nginx limits stay in place.
- **Request ids.** `X-Request-Id` on every response.
- **Errors.** `{ "error": { "code", "message", ... }, "requestId" }`. See the catalogue below.

## Endpoints

| Method | Path | Scope | Idempotent | Success |
|---|---|---|---|---|
| GET | `/v1/health` | none | | 200 `{status}` |
| POST | `/v1/auth/token` | client credentials | no | 200 token |
| GET | `/v1/me` | any valid token | | 200 application, mapping, scopes, `limits` |
| GET | `/v1/openapi.json` | none | | 200 OpenAPI 3.1 (`Cache-Control: public, max-age=300`) |
| GET | `/v1/tenants` | `tenants:read` | | 200 page of Tenant |
| GET | `/v1/tenants/:id` | `tenants:read` | | 200 Tenant |
| GET | `/v1/voice-accounts?tenantId&state` | `sip:endpoints` | | 200 page of VoiceAccount |
| POST | `/v1/voice-accounts` | `sip:endpoints` | yes | **201** VoiceAccountCreated |
| GET | `/v1/voice-accounts/:id` | `sip:endpoints` | | 200 VoiceAccount |
| PATCH | `/v1/voice-accounts/:id` | `sip:endpoints` | | 200 (`displayName`, `externalRef`) |
| POST | `/v1/voice-accounts/:id/rotate` | `sip:endpoints` | yes | 200 new password, shown once |
| POST | `/v1/voice-accounts/:id/disable` | `sip:endpoints` | yes | 200 |
| POST | `/v1/voice-accounts/:id/enable` | `sip:endpoints` | yes | 200 |
| GET | `/v1/dids?tenantId` | `numbers:read` | | 200 page of Did |
| GET | `/v1/calls?state&tenantId&voiceAccountId&direction&from&to` | `calls:read` | | 200 page of PublicCallView |
| GET | `/v1/calls/active` | `calls:read` | | 200 `{items}` |
| GET | `/v1/calls/:id` | `calls:read` | | 200 PublicCallView |
| POST | `/v1/calls` | `calls:write` | yes | **202** `{callId, status: "originating"}` |
| POST | `/v1/calls/:id/hangup` | `calls:control` | yes | 200 `{ok: true}` |
| GET | `/v1/usage?from&to` | `usage:read` | | 200 `{items: UsageDay[], totals}` (at most 92 days, default last 7) |
| GET | `/v1/channels/usage` | `usage:read` | | 200 concurrency, limits, voice account count |
| GET | `/v1/webhooks` | `webhooks:manage` | | 200 the application's webhook endpoints (read-only) |
| GET (WebSocket) | `/v1/events?cursor&types` | `events:read` | | 101 upgrade, see below |

The full request and response schemas, error codes per operation and a `curl` example are in the panel's **API reference** page, and in the document at `/v1/openapi.json`. Both are generated from the same zod schemas the server validates with. The scope in the document is the scope the server enforces (one registry). New scopes in 0.6: `tenants:read` and `events:read`. Existing applications keep the scopes they have; add the new ones in the panel.

### Voice accounts

A voice account is a SIP login that belongs to your application and one tenant.

1. `POST /v1/voice-accounts` with `{tenantId, displayName, externalRef?, outboundDid?, allowedPrefixes?, codecs?, maxContacts?, dtmfMode?}` returns **201** with `{voiceAccount, sip: {username, password, domain, port, transports}, notice}`. **The password is shown once.**
2. The account starts in state **`pending_apply`**. It becomes `active` only after the owner applies the SIP configuration (panel: SIP page), or automatically when the owner turned on auto-apply (about 30 seconds after the last change). A call from a pending account answers 409 `voice_account_not_ready`.
3. Phones register only from networks the owner listed under SIP → SIP access networks (Phone networks) (the firewall opens 5060 only to those).
4. The extension comes from the range the owner set in your policy. Quota: `max_voice_accounts`; beyond it 429 `quota_exceeded` (`quota: "voice_accounts"`). App-initiated password rotations are limited to 10 per account per UTC day.
5. `outboundDid` needs the owner's `allow_outbound` policy and a DID allocated to your application. `allowedPrefixes` must stay inside the policy prefixes.
6. `dtmfMode` (`rfc4733` default, `inband`, `info`, `auto`; new in 0.9.0) is stored on the account, returned in the voice-account view and accepted by create and update. A WebRTC account must use `rfc4733` (`422 validation_failed` otherwise). Changing the mode or WebRTC on an existing account puts it into `pending_apply` until the owner applies the SIP configuration. An account without a mode renders exactly as before.

### Originate

`POST /v1/calls` with `{voiceAccountId, destination, mode?: "agent_first", metadata?}` returns **202** `{callId, status: "originating"}` after the telephony runtime accepted the channel. `callId` is the final session id; it never changes. The agent's phone rings first, then the destination is dialled.

- `mode` other than `agent_first` answers 422 `mode_not_supported` (AI and IVR modes are Phase 10).
- An internal destination (3-6 digits) must be an extension of one of your own voice accounts, otherwise 403 `destination_not_allowed`.
- An external destination must be E.164 with a leading `+`, outbound must be allowed in your policy, and the number must start with a prefix in **both** the policy and the account's allowed prefixes. The owner's outbound kill switch answers 409 `outbound_blocked`.
- Limits: `calls_per_minute` (429 `call_rate_limited` with `Retry-After`) and `max_concurrent_calls` (429 `concurrency_limit`).
- A request that is not answered within 60 seconds becomes `failed` with `endReason: "not_answered"` and a `call.failed` event.
- `metadata`: at most 10 keys matching `^[A-Za-z][A-Za-z0-9_]{0,39}$`, values up to 256 characters.

Calls between an application's voice accounts and anything it does not own (owner phones, other applications' accounts) are refused in controlled mode. This guard is enforced only while the runtime is in controlled mode, like the kill switch.

### WebSocket `/v1/events`

Authenticate with `Authorization: Bearer <token>`, or, from a client that cannot set headers, the subprotocol list `bz.events.v1, bz.bearer.<token>`. The token needs `events:read`.

- Query: `cursor` (the last `sequence` you processed; rows with a larger sequence are replayed in batches of 100, then the stream goes live) and `types` (comma separated, `*` suffix wildcards such as `call.*`). Without a cursor the stream starts live.
- Server frames (JSON text): `{"type":"ready","latestSequence","oldestSequence","resumedFrom"}`, `{"type":"event","sequence":N,"event":<envelope>}`, `{"type":"heartbeat","at","latestSequence"}` every 25 s and `{"type":"resync_required","oldestSequence"}`. The `event` is the same envelope as a webhook body. Client messages are ignored (frames over 4 KiB close the connection).
- Limits: 5 connections per application, 500 in total. A protocol ping every 25 s; the connection is dropped without a pong after 60 s.
- Close codes: 1001 server shutdown, 1009 frame too big, 4400 invalid cursor, 4401 token invalid, revoked or expired (the token is re-checked every 30 s), 4409 resync required (events older than 30 days are gone), 4429 consumer too slow. Reconnect with your last `sequence` as `cursor`.
- Handshake refusals are HTTP: 401 `invalid_token`, 403 `insufficient_scope`, 429 `rate_limited`, 503 when the server is full, 400 for a bad query.
- nginx forwards the upgrade at `/v1/events` with a 75 s read timeout.

### WebRTC, devices and incoming-call claim (release 0.7.0, Phase 9)

Full guide: [MOBILE_CALLING_INTEGRATION.md](MOBILE_CALLING_INTEGRATION.md). These routes answer 404 on a server older than 0.7.0.

| Route | Scope | Idempotent | Purpose |
|---|---|---|---|
| `POST /v1/webrtc/session` `{ voiceAccountId }` | `webrtc:session` | no | WSS URL, SIP domain and username, time-limited TURN credentials. Never returns the SIP password. 503 `webrtc_unavailable`, 422 when the voice account is not WebRTC-enabled, 429 at 30 per minute per voice account |
| `POST /v1/devices/register` | `devices:write` | yes | Register or update a device (upsert by `installationId`); push token stored encrypted |
| `GET /v1/devices`, `GET /v1/devices/:id` | `devices:write` | no | Your devices only |
| `POST /v1/devices/:id/token` | `devices:write` | yes | Rotate the push token |
| `POST /v1/devices/:id/revoke` | `devices:write` | yes | Delete the token, refuse future claims |
| `POST /v1/calls/:id/answer` `{ voiceAccountId, deviceId? }` | `calls:control` | no (naturally safe to repeat) | Claim a ringing call, returns a `MediaSession` with a single-use join token |
| `POST /v1/calls/:id/reject` `{ reason }` | `calls:control` | yes | Decline for this voice account (`busy`, `declined`) |
| `POST /v1/calls/:id/rejoin` | `calls:control` | no | A new `MediaSession` after a dropped device leg |
| `GET /v1/calls/:id/ring` | `calls:read` | no | The ring session |

Responses that carry a join token or TURN credentials are not stored by the idempotency layer, and any that were would have both redacted. Voice accounts gain `webrtc` and `incomingMode` (`sip` default, or `claim`); `VoiceAccountCreated.sip` gains `wssUrl`. New error codes: `already_answered` (409), `ring_not_active` (409), `device_revoked` (409), `not_eligible` (403), `webrtc_unavailable` (503). Status: IMPLEMENTED (RTC-01 to RTC-03), not yet run against a live server.

### Not in release 0.7.0

These routes are **not registered** and answer 404, so nothing mocks them: other live call controls beyond answer, reject and rejoin; the `ai_agent` and `ivr` modes (Phase 10); `POST /v1/integrations/meta/connections` (Phase 11, Meta account needed, BLOCKED); `/v1/recordings` and `/v1/cdr` (Phase 12); `/v1/conferences` and `/v1/sip/endpoints`.

Later releases added some of these: the `ai_agent` and `ivr` call modes, AI agent, IVR and transcript routes, and the Meta WhatsApp routes (`/v1/integrations/meta/...`) now exist (see the sections below and the generated OpenAPI document). This list describes release 0.7.0 only.

## Limits

| Item | Value |
|---|---|
| Request body | 64 KiB |
| Page size | 1 to 200, default 50 |
| Idempotency key | 8-128 characters `[A-Za-z0-9_-]`, kept 24 hours |
| Per-IP requests | 1200 per minute (plus nginx 10 r/s, burst 40) |
| Per-application requests | policy 60 to 6000 per minute, default 600; bucket capacity max(10, rpm/4) |
| Per-application originate | policy 1 to 600 per minute, default 10 |
| Concurrent calls / voice accounts | policy; defaults 0 and 0 until the owner sets them |
| Password rotations by the application | 10 per voice account per UTC day |
| Webhook endpoints per application | 10 |
| WebSocket | 5 per application, 500 total |

## Scopes

| Scope | Grants |
|---|---|
| `tenants:read` | List the application's tenants |
| `calls:read` | Call state and history |
| `calls:write` | Originate calls |
| `calls:control` | Hang up calls, answer, reject and rejoin ringing calls |
| `numbers:read` | DIDs allocated to the application |
| `recordings:read` | Recordings of the application's calls (Phase 12) |
| `sip:endpoints` | Voice accounts (dedicated SIP endpoints) |
| `meta:provision` | WhatsApp Business Calling SIP configuration (Phase 11) |
| `webhooks:manage` | The application's webhook endpoints |
| `usage:read` | Usage and channel limits |
| `events:read` | The WebSocket event stream |
| `ivr:manage` | The application's IVR flows (Phase 10) |
| `ai:manage` | The application's AI agents and translators (Phase 10) |
| `ai:control` | Start and stop AI and translation on the application's calls (Phase 10) |
| `transcripts:read` | Transcripts and AI summaries of the application's calls; also needs the application's AI policy (Phase 10) |
| `numbers:route` | Route the application's allocated numbers to its IVR flows or AI agents (Phase 10) |

## Errors

```json
{ "error": { "code": "insufficient_scope", "message": "this token lacks the webhooks:manage scope" }, "requestId": "…" }
```

| Status | Code | Meaning |
|---|---|---|
| 400 | `invalid_json` | The body is not JSON |
| 401 | `unauthenticated` / `invalid_token` | Missing, unknown or expired token (`WWW-Authenticate` explains which) |
| 403 | `insufficient_scope` | The token lacks the endpoint's scope. An application that is not active gets tokens with no scopes, so every scoped route answers this |
| 403 | `tenant_disabled`, `tenant_not_mapped` | The tenant is disabled, or its external reference left the application mapping (checked on every request) |
| 403 | `outbound_not_allowed`, `destination_not_allowed` | Policy or allow-list |
| 404 | `not_found` | Unknown id, or an id that belongs to another application |
| 409 | `voice_account_not_ready`, `voice_account_disabled`, `call_state_changed`, `endpoint_offline`, `outbound_blocked`, `extension_range_missing`, `idempotency_in_progress`, `in_use` | State conflicts |
| 413 | `payload_too_large` | Body over 64 KiB |
| 422 | `validation_failed` (`fields[]`), `idempotency_key_reused`, `mode_not_supported` | |
| 422 | Phase 10: `graph_invalid` (`issues[]`), `prompt_missing` (`missing[]`), `target_not_allowed`, `capability_not_supported`, `audio_invalid` | IVR and AI validation |
| 409 | Phase 10: `draft_conflict`, `flow_not_published`, `mode_conflict`, `ai_disabled`, `compliance_ack_required`, `provider_key_missing` (BLOCKED), `provider_disabled`, `transcript_not_available` | State conflicts |
| 403 | Phase 10: `provider_not_allowed` | The application's policy does not allow the provider |
| 429 | `rate_limited`, `call_rate_limited`, `concurrency_limit`, `quota_exceeded` (`quota`), Phase 10: `ai_capacity`, `ai_budget_exceeded` | Respect `Retry-After` when present |
| 503 | `runtime_unavailable`, Phase 10: `media_unavailable` | The telephony runtime or the AI media engine is not available |

Every response carries `X-Request-Id`. Quote it when reporting a problem.

SDKs: `sdk/typescript` and `sdk/dart` wrap these routes (token caching, automatic idempotency keys, 429 retries, webhook verification, event stream). Their types are generated from the OpenAPI document. They are for server-side use: never put the client secret in a browser or mobile app.

## Tenant identity

The application's identity and its mapping (Bizenly application / agency / workstations, WAapi
account, WABA and phone number IDs) are bound to the credential. They are never taken from a request
body. See [BIZENLY_INTEGRATION.md](BIZENLY_INTEGRATION.md) and [WAAPI_INTEGRATION.md](WAAPI_INTEGRATION.md).

## Owner call routes (`/admin/v1`, Phase 7)

These routes belong to the owner panel, not to the application API above. They need an owner session
(cookie) and, for every change, the CSRF header. Every change is written to the audit log. The Calls page is
their only client; applications use the `/v1` call routes above.

| Method | Path | Step-up | Purpose |
|---|---|---|---|
| GET | `/calls/active` | no | Runtime status, active sessions, uncontrolled channels (polled every 2 s with `X-BZ-Background`) |
| GET | `/calls/history?cursor&limit&state&direction&q` | no | Finished calls, newest first, cursor pagination |
| GET | `/calls/:id` | no | One call with events, recordings and linked CDR rows |
| GET, PUT | `/calls/settings` | PUT yes | `{runtimeMode, cpsPerTrunk, maxActiveCalls}` |
| POST | `/calls/outbound/block` | no (emergency) | Kill switch on |
| POST | `/calls/outbound/unblock` | yes | Kill switch off |
| POST | `/calls/originate` | only for an external destination | `{endpointId, destination}` |
| POST | `/calls/:id/hangup` | no | `{legId?, reason?: normal, busy, rejected}` |
| POST | `/calls/:id/legs/:legId/{hold,unhold,mute,unmute}` | no | Leg control |
| POST | `/calls/:id/legs/:legId/dtmf` | no | `{digits}` matching `^[0-9*#A-D]{1,32}$` |
| POST | `/calls/:id/transfer` | no | `{legId, targetEndpointId}`, internal endpoints only |
| POST | `/calls/:id/transfer/attended` | no | CALL-03. `{legId, targetEndpointId}`: the other party goes on hold, `legId` (the transferring agent, an internal phone) talks to the target. The call must be `active` with exactly two connected parties. Then `transfer/complete` or `transfer/cancel` |
| POST | `/calls/:id/transfer/complete` | no | Connects the held party to the target and drops the agent. `409 conflict` while the target has not answered; `409 call_state_changed` when there is nothing to complete (also a second complete, or complete after cancel) |
| POST | `/calls/:id/transfer/cancel` | no | Drops the target and returns the held party to the agent. Same `409` rules |
| POST | `/calls/:id/park` | no | CALL-03. `{legId, timeoutSeconds?}` (default 180, 30 to 3600): the other party waits on hold music, `legId` (an internal phone) leaves the call. `422` for a trunk leg or a time out of range |
| POST | `/calls/:id/retrieve` | no | `{targetEndpointId}`: rings an internal endpoint to take the parked call; one at a time (`409 conflict`) |
| GET | `/calls/parked` | no | `{parked: CallSessionView[]}`, oldest first; each view has `park: {heldLegId, parkerEndpoint, parkedAt, expiresAt, retrieving}` |
| POST | `/calls/:id/merge` | no | `{otherSessionId}` |
| POST | `/calls/:id/participants` | no | `{endpointId}` |
| POST | `/calls/:id/recording/{start,pause,resume,stop}` | no | Recording control |
| GET | `/recordings?cursor&limit&sessionId` | no | Recording list |
| POST | `/recordings/:id/playback` | yes | Returns `{url, expiresAt}`; audited as `recording.playback_granted` |
| GET | `/recordings/:id/audio?t=<token>&download=0\|1` | token | Audio stream (5-minute token bound to session and recording; once used it stays valid for the length of the recording). Supports one `Range` (206, 416); several ranges, or a request with `If-Range`, get the whole file. 409 `recording_unreadable` when the file is damaged or its master key is not on this server |
| GET | `/recordings/encryption` | no | Encryption at rest: counts, problems, conversion progress, master-key versions in use |
| POST | `/recordings/encryption/conversion` | yes | `{action: "start" \| "pause"}`: conversion of recordings made before encryption; returns the same view |
| DELETE | `/recordings/:id` | yes | Delete the recording file and mark it deleted |
| GET, PUT | `/recordings/policy` | PUT yes | `{mode, announce, retentionDays 1-3650, minFreeGb 1-1000}` |
| POST | `/recordings/retention/run` | no | Run the retention sweeper now |
| GET | `/cdr?cursor&limit&from&to&disposition&q` | no | Call detail records |
| GET | `/cdr/status` | no | Ingestion status |

Errors: `503 runtime_unavailable` (ARI not connected), `409 call_state_changed`, `409 endpoint_offline`,
`409 consent_prompt_missing`, `422 validation_failed`, `507 insufficient_storage`.

## Owner application routes (`/admin/v1`, release 0.6.0)

Owner session (cookie) and the CSRF header on every change. All changes are audited.

| Method | Path | Step-up | Purpose |
|---|---|---|---|
| GET | `/applications/:id/tenants` | no | List tenants |
| POST | `/applications/:id/tenants` | yes | `{name, externalRef, agencyId?}` |
| POST | `/applications/:id/tenants/import-mapping` | yes | Create a tenant for each mapped entry (Bizenly workstations, WAapi account or phone number, Meta phone number) |
| PATCH | `/applications/:id/tenants/:tid` | only to `active` | `{name?, status?}` |
| DELETE | `/applications/:id/tenants/:tid` | yes | Refused while voice accounts exist |
| GET | `/applications/:id/voice-accounts?tenantId` | no | |
| POST | `/applications/:id/voice-accounts` | yes | Same body as `/v1`; the password is returned once |
| POST | `/applications/:id/voice-accounts/:vid/rotate` | yes | |
| POST | `/applications/:id/voice-accounts/:vid/disable` | no | |
| POST | `/applications/:id/voice-accounts/:vid/enable` | yes | |
| DELETE | `/applications/:id/voice-accounts/:vid` | yes | Refused (409 `in_use`) while a number routes to it |
| GET | `/applications/:id/dids` | no | Allocated numbers |
| POST | `/applications/:id/dids` | yes | `{number, tenantId?, note?}` |
| DELETE | `/applications/:id/dids/:number` | no | URL-encode the `+`; refused while in use |
| GET, PUT | `/applications/:id/policy` | PUT yes | Quotas and permissions |
| GET | `/applications/:id/usage?from&to` | no | At most 92 days |
| GET | `/usage/summary?date` | no | All applications for one day |
| GET | `/policies/extension-ranges` | no | Every application's range (the panel's "Suggest free range") |
| GET, PUT | `/provisioning/settings` | PUT enabling: yes | `{autoApply}` |
| GET | `/api-docs/openapi.json` | no | The same document as `/v1/openapi.json` |
| GET | `/applications/:id/events?cursor&limit&type` | no | Stored event envelopes |
| GET | `/applications/:id/dispatches?state&endpointId&cursor&limit` | no | Delivery list with retry state |
| GET | `/applications/:id/dispatches/:did` | no | One dispatch with its attempts and event |
| POST | `/applications/:id/dispatches/:did/replay` | no (audited) | Deliver an event again |
| POST | `/applications/:id/webhooks/:wid/replay-dead` | no (audited) | `{since?}`, at most 1000 |
| POST | `/applications/:id/webhooks/:wid/rotate-secret` | yes | `{overlapHours?: 0..168}` returns `{signingSecret, previousValidUntil, notice}` |
| POST | `/applications/:id/webhooks/:wid/end-overlap` | no | Revoke the previous secret now |
| GET | `/events/status` | no | Delivery worker and stream status |

The panel (Applications → tabs, API reference page) is the client of these routes.

## IVR, AI and translation routes (Phase 10)

The panel uses the owner routes below. They are IN PROGRESS: implemented by the API builders in the `phase10` branch and listed here from the design contract; confirm against `/v1/openapi.json` and the OpenAPI drift test after integration. Every change is audited. "SU" means a fresh verification (step-up) is required.

### Owner routes (`/admin/v1`)

| Method | Path | Notes |
|---|---|---|
| GET, POST | `/ivr/flows` | list (`q, archived, appId, cursor, limit`), create `{name, languages, defaultLanguage, appId?, tenantId?}` |
| GET, PATCH | `/ivr/flows/:id` | detail with graph, issues and versions; rename |
| PUT | `/ivr/flows/:id/draft` | `{graph, draftRev}`; `409 draft_conflict` |
| POST | `/ivr/flows/:id/validate` | `{graph?}` returns `{issues}` |
| POST | `/ivr/flows/:id/publish`, `/rollback` | `{draftRev, note?}` / `{version}`; SU when the flow has an external transfer; `422 graph_invalid`, `422 prompt_missing` |
| POST | `/ivr/flows/:id/archive`, `/unarchive` | `409 in_use` while a number or an agent still points to the flow |
| GET | `/ivr/flows/:id/versions`, `/versions/:v`, `/export?version=draft\|N` | |
| POST | `/ivr/flows/import`, `/ivr/flows/:id/simulate`, `/ivr/flows/:id/test-call` | simulate makes no call; test call rings an owner endpoint |
| GET | `/ivr/runs`, `/ivr/runs/:sessionId` | |
| GET, PUT | `/ivr/settings` | PUT SU |
| GET, POST | `/voice-prompts` | `ownerKind, ownerId` filter; create `{ownerKind, ownerId, key, lang, text?}` |
| PATCH, DELETE | `/voice-prompts/:id` | |
| PUT | `/voice-prompts/:id/audio` | raw `audio/wav`, at most 6 MB; `415`, `413`, `422 audio_invalid` |
| GET | `/voice-prompts/:id/audio` | `audio/wav` preview |
| POST | `/voice-prompts/:id/synthesize` | `{providerId, voice?, model?}`; `409 provider_key_missing` |
| GET, PUT, DELETE | `/did-routes`, `/did-routes/:did` | route a number to a flow or agent (`:did` URL-encoded) |
| GET | `/ai/overview`, `/ai/provider-kinds` | status, blockers, compliance text |
| GET, PUT | `/ai/settings` | PUT SU when enabling, raising limits or changing transcription |
| POST | `/ai/compliance/acknowledge` | `{version}`, SU |
| POST | `/ai/media/self-test` | at most once a minute; `503` when ARI is down |
| GET, POST, PATCH, DELETE | `/ai/providers`, `/ai/providers/:id` | DELETE SU, `409 in_use` |
| PUT, DELETE | `/ai/providers/:id/key` | `{apiKey}` 8-400 characters; SU; never echoed |
| POST | `/ai/providers/:id/test` | `{deep?}`; at most 6 per minute |
| GET, POST, PATCH | `/ai/agents`, `/ai/agents/:id` | `kind` is `voice_agent` or `translator` |
| PUT | `/ai/agents/:id/draft` | `{config, draftRev}` |
| POST | `/ai/agents/:id/validate`, `/publish`, `/rollback`, `/archive`, `/unarchive`, `/test-call` | publish SU when the handover target is external |
| GET | `/ai/sessions`, `/ai/translation-sessions`, `/ai/usage`, `/ai/jobs` | usage: `from, to, groupBy` |
| GET, DELETE | `/ai/transcripts/:id` | SU, audited |
| POST | `/calls/:id/ai/start`, `/ai/stop`, `/translation/start`, `/translation/stop` | `409 mode_conflict` |
| GET | `/calls/:id/transcripts` | SU; without segments |
| POST | `/calls/:id/transcribe` | `{providerId?}` |
| GET, PUT | `/applications/:id/ai-policy` | PUT SU |

CALL-03: call views gain `consultation` (`agentLegId, heldLegId, targetLegId, targetEndpoint, targetAnswered, startedAt`, or `null`) and `park` (or `null`). During a consultation or a park, hold, blind transfer, merge, add-participant and a second attended transfer or park answer `409 conflict`. A parked call that nobody takes by `expiresAt` rings the parking phone once and otherwise ends with `endReason: "park_timeout"`. The target of a consultation that is busy, does not answer or hangs up ends the consultation (event `transfer_failed` with `reason`: `busy`, `no_answer`, `rejected`, `failed`, `target_hangup`, `canceled`, `call_ended`) and the agent has the party back. Not on `/v1`: applications hear these events; call control stays with the owner.

Phase 7 hold, transfer, merge and add-participant answer `409 mode_conflict` while the call is in IVR, AI agent or translation mode. Call views gain `mode` (`human`, `ivr`, `ai_agent`, `translation`).

### Application routes (`/v1`)

| operationId | Method and path | Scope | Idempotent |
|---|---|---|---|
| `listIvrFlows` | GET `/v1/ivr/flows` | `ivr:manage` | |
| `createIvrFlow` | POST `/v1/ivr/flows` | `ivr:manage` | yes |
| `getIvrFlow` | GET `/v1/ivr/flows/:id` | `ivr:manage` | |
| `updateIvrFlowDraft` | PATCH `/v1/ivr/flows/:id/draft` | `ivr:manage` | |
| `publishIvrFlow`, `rollbackIvrFlow` | POST `/v1/ivr/flows/:id/publish`, `/rollback` | `ivr:manage` | yes |
| `archiveIvrFlow`, `unarchiveIvrFlow` | POST `/v1/ivr/flows/:id/archive`, `/unarchive` | `ivr:manage` | yes |
| `validateIvrFlow` | POST `/v1/ivr/flows/:id/validate` `{graph?}` returns `{issues}` | `ivr:manage` | |
| `listIvrFlowVersions`, `listIvrPrompts` | GET `/v1/ivr/flows/:id/versions`, `/prompts` | `ivr:manage` | |
| `uploadIvrPromptAudio`, `synthesizeIvrPrompt`, `getIvrPromptAudio` | POST `/v1/ivr/prompts/:id/audio` (raw `audio/wav` body, 6 MB), POST `.../synthesize` `{providerId}`, GET `.../audio` (wav) | `ivr:manage` | |
| `listIvrRuns`, `getIvrRun` | GET `/v1/ivr/runs`, `/runs/:sessionId` (execution logs of the application's flows) | `ivr:manage` | |
| `listIvrCallbacks` | GET `/v1/ivr/callbacks` (`flowId?, state?, limit`) | `ivr:manage` | |
| `listDidRoutes` | GET `/v1/did-routes` | `numbers:read` | |
| `setDidRoute` | POST `/v1/did-routes` | `numbers:route` | yes |
| `listAiAgents`, `createAiAgent`, `getAiAgent`, `updateAiAgentDraft`, `publishAiAgent` | `/v1/ai/agents...` | `ai:manage` | writes yes |
| `startCallAi`, `stopCallAi`, `startCallTranslation`, `stopCallTranslation` | POST `/v1/calls/:id/ai/start`, `/ai/stop`, `/translation/start`, `/translation/stop` | `ai:control` | yes |
| `getCallTranscript` | GET `/v1/calls/:id/transcript` | `transcripts:read` | |
| `createCall` (extended) | POST `/v1/calls` with `mode: "ai_agent"`, `aiAgentId`, `language?` | `calls:write` | yes |

Rules for applications: IVR flows made over `/v1` use text prompts only (`prompts: [{key, lang, text}]`, spoken by an allowed provider at publish; prompt audio can also be uploaded as a raw WAV with `POST /v1/ivr/prompts/:id/audio`), may not use external transfers, and may route only numbers allocated to the application. Another application's ids answer 404. `mode: "ai_agent"` needs the application's `outbound_ai_allowed` and an allowed agent. `getCallTranscript` also needs `transcripts_access` in the AI policy.

## Phase 12 additions to `/v1`

New scopes (never part of the default scopes; grant them per application):

| Scope | Meaning |
|---|---|
| `billing:read` | Read the application's own usage charges and usage statements |
| `compliance:write` | Add numbers to the opt-out list and read an opt-out entry |

| operationId | Method and path | Scope | Notes |
|---|---|---|---|
| `billingSummary` | `GET /v1/billing/summary?period=YYYY-MM` | `billing:read` | price side only: lines by kind and direction, total, counts of provisional and unrated records |
| `listStatements` | `GET /v1/billing/statements` | `billing:read` | cursor paging |
| `getStatement` | `GET /v1/billing/statements/{id}` | `billing:read` | issued or void statement with lines |
| `addOptOut` | `POST /v1/compliance/opt-outs` | `compliance:write` | `{number, scope?: "automated"\|"all", reason?}`; 201 on create, 200 with the existing entry (natural idempotency) |
| `getOptOut` | `GET /v1/compliance/opt-outs/{number}` | `compliance:write` | `{number, optedOut, scope}` |

Every billing query is filtered by the calling application; cost, margin and trunk data are never returned. Applications cannot remove opt-out entries.

New error code `destination_opted_out` (HTTP 403): `POST /v1/calls` refuses a destination on the opt-out list.

The owner-facing routes of Phase 12 live under `/admin/v1`: `monitoring/*`, `alerts/*`, `email/smtp`, `billing/*`, `backups/*`, `restore-runs/*`, `updates/*`, `recovery/*`, `compliance/*`. They need the owner session; routes that change settings, keys, cards, statements, restores, upgrades or opt-outs additionally need a fresh MFA verification, and destructive ones a typed confirmation phrase.

## Phase 11: WhatsApp calling, Bizenly, WAapi, token binding

### New scopes, events, error codes

Scopes: `whatsapp:permissions` (request and read WhatsApp call permissions), `tenants:provision` (create tenants for owner-mapped Bizenly workstations). New applications get them by default (Meta and WAapi: `whatsapp:permissions`; Meta also `numbers:route`; Bizenly: `tenants:provision`); existing applications keep their scopes. Events: `whatsapp.call_permission.updated`, `whatsapp.connection.updated`. Error codes: `binding_required`, `binding_mismatch`, `binding_not_allowed`, `workstation_not_mapped`, `agency_not_mapped`, `storefront_not_mapped`, `provisioning_not_allowed`, `qr_session_not_supported`, `app_not_eligible`, `meta_not_ready`, `meta_api_error`, `whatsapp_permission_required`, `permission_request_limited`, `business_initiated_unavailable`, `opted_out`.

### Meta routes

| Operation | Route | Scope |
|---|---|---|
| `provisionMeta` | `POST /v1/integrations/meta/connections` (idempotent per application and phone number id) | `meta:provision` |
| `listMetaConnections`, `getMetaConnection` | `GET /v1/integrations/meta/connections[/:id]` | `meta:provision` |
| `setMetaRoute` | `PATCH /v1/integrations/meta/connections/:id/route` | `numbers:route` |
| `requestCallPermission` | `POST /v1/integrations/meta/connections/:id/permission-requests` (202) | `whatsapp:permissions` |
| `getCallPermission` | `GET /v1/integrations/meta/connections/:id/permissions/:waId` (digits, no `+`) | `whatsapp:permissions` |
| `createWhatsAppCall` | `POST /v1/whatsapp/calls` (202, idempotent) | `calls:write` |
| `relayMetaWebhook` | `POST /v1/integrations/meta/webhook-relay` | `meta:provision` |

`provision` body: `{ phoneNumberId, wabaId, businessNumber, tenantId? }` (for Meta and WAapi they must equal the mapping; a QR WAapi application gets `409 qr_session_not_supported`; Bizenly needs a workstation `tenantId`). The response has the connection (`id, phoneNumberId, wabaId, businessNumber, tenantId, state, blockers, callingDirection, outboundEnabled, route`), the SIP facts (`hostname`, port 5061, TLS, the endpoint identifier, a secret reference, never the password) and `ownerActionsRequired`. The application never receives the Meta token, the SIP password or server access; the owner finishes the setup in the panel.

`createWhatsAppCall` body: `{ connectionId, voiceAccountId, to, metadata? }`. Checks in order: connection of the application and of the token's binding (404), state active and outbound enabled (409 `meta_not_ready`), business number country (403 `business_initiated_unavailable`), voice account, destination, opt-out (403 `opted_out`), user permission (403 `whatsapp_permission_required` with `status` and `expiresAt`), per-application call rate (429 `call_rate_limited`). 202 `{ callId, status: 'originating' }`: the agent's phone rings first, then the WhatsApp user is called. IVR or AI first is not available for outbound WhatsApp in this release.

`relayMetaWebhook` body: `{ connectionId, signature, payload }` where `payload` is the **raw** webhook body in base64 (at most 700000 characters) and `signature` is Meta's `X-Hub-Signature-256` header value. The signature is checked with the connection's app secret; a bad one answers `422 validation_failed` with field `signature`. Response `{ accepted, duplicates, ignored }`. When the connection has no stored app secret the route answers `409 meta_not_ready`; the Meta calling webhook itself (not this route) answers `503` until the app secret is stored, so Meta retries.

The Meta calling webhook itself (`GET|POST /v1/integrations/meta/webhook/:hookKey`) is called by Meta, has no token and is not in the OpenAPI document.

### Bizenly and WAapi routes

| Operation | Route | Scope |
|---|---|---|
| `listBizenlyWorkstations` | `GET /v1/bizenly/workstations` | `tenants:read` |
| `provisionBizenlyWorkstation` | `POST /v1/bizenly/workstations/:workstationId/provision` (idempotent) | `tenants:provision` |
| `resolveBizenlyStorefront` | `GET /v1/bizenly/storefronts/resolve?host=` | `tenants:read` |
| `waapiStatus` | `GET /v1/waapi/status` | `tenants:read` |

### Token binding

`POST /v1/auth/token` accepts the optional parameters `tenant_id`, `workstation_id`, `agency_id`, `voice_account_id` (uuid or mapped ids) and `storefront_host`. An invalid target answers `400 { error: 'invalid_target', error_description }`. The response adds `binding: { agencyId, workstationId, tenantId, voiceAccountId } | null`; `GET /v1/me` returns it too, with `profile: { requireBinding }` for Bizenly. A bound token is re-validated on every request (`403 binding_mismatch`, `agency_not_mapped`, `tenant_not_mapped`), list routes return only the bound rows, and routes without a binding rule are refused (`binding_not_allowed`). When the Bizenly profile requires binding, unbound tokens get `403 binding_required` on resource routes (including the recording routes `listRecordings`, `getRecording` and `createRecordingAccess`) but may use `me`, `listTenants` and `usage`. A voice-account-bound token is refused (`403 binding_not_allowed`) on the workstation-wide `/v1/integrations/bizenly/*` reads (SIP endpoints, WhatsApp accounts, usage, DIDs, operations, workstations): it sees its own voice account only.

### Additive changes

Call views (webhooks, WebSocket, `/v1/calls`) add `channel: 'voice' | 'whatsapp'` and `whatsapp: { connectionId, phoneNumberId, callId } | null`. Voice accounts add `agencyId` and `workstationId`; `GET /v1/voice-accounts` accepts `workstationId`.

### Owner routes (`/admin/v1`)

`meta/*` (overview, connections, credentials, verify token, check, configure-sip, enable-calling, reset-sip-password, disable, activate, route, permissions, permission-requests, activity, ip-ranges, tls/sync) and `applications/:id/profile`, `applications/:id/bizenly/workstations`, `applications/:id/bizenly/binding-test`. Secrets and Meta-side changes need a fresh verification (step-up).

## Phase 13 additions: WebSocket tickets, fraud protection

WebSocket access to SIP signalling (`/rtc/ws`) now needs a single-use ticket. The check runs in nginx before the connection reaches Asterisk; a connection without a valid ticket gets 401, a locked address or a disabled subject gets 403.

| Route | Scope | Idempotent | Purpose |
|---|---|---|---|
| `POST /v1/webrtc/ws-ticket` `{ voiceAccountId }` | `webrtc:session` | no | Returns `WsTicket { ticket, url, expiresAt, ttlSeconds }`. Connect to `url` (it already carries `?bzt=<ticket>`). Valid once, for about 60 seconds (owner setting 30 to 300). 60 per minute per voice account |
| `POST /v1/webrtc/session` | `webrtc:session` | no | Response gains `wsTicket` (same shape). `sip.wssUrl` alone is refused by the server |
| `POST /v1/calls/:id/answer`, `/rejoin` | `calls:control` | no | `MediaSession` gains an optional `wsTicket` for the join connection; `rejoin` returns a fresh one |

The same ticket check applies to every client: request a new ticket for every connection attempt, never reuse one, never log it. Reconnect logic must not retry the old URL.

New error codes on `POST /v1/calls`: `fraud_blocked` (403, the destination is a blocked or non-allowed country, or the endpoint exceeded its calls per second or concurrent calls), `spend_cap_reached` (403, a daily spend cap is used up or the call cannot be priced while a cap is set; a cap is not a rate limit, so retry only after the UTC day rolls over or the owner raises the cap). `POST /v1/webrtc/session` answers 429 `rate_limited` with `Retry-After` when an hourly TURN credential quota (per application, per voice account) is used up. Calls ended by policy carry the end reasons `fraud_blocked`, `spend_cap` and `app_disabled`.

Owner routes (`/admin/v1`, owner session; every change needs step-up and is audited):

| Route | Purpose |
|---|---|
| `POST /rtc/ws-ticket` `{ endpointId }` | Ticket for an owner endpoint (bound to the requesting address), 30 per minute |
| `GET`/`PUT /rtc/ws-ticket/settings` | Mode (`enforce`, or `monitor` for a limited time while old apps are updated), lifetime, hourly caps |
| `GET`/`PUT /rtc/quotas` | TURN credential quotas and the relay limits applied to coturn; `PUT` returns `{ settings, jobId }` |
| `POST /rtc/ice-servers` | Response gains `wsTicket` |
| `GET /security/sip` | Overview of fraud refusals, bans, orphans, suspended endpoints, WebSocket refusals |
| `GET`/`PUT /security/fraud-policy` | Home country, international mode and allow list, blocked prefixes, default limits, spend caps. 422 `spend_needs_cost_card` when a cap is set but a trunk has no cost rate card |
| `GET /security/fraud-limits`, `PUT`/`DELETE /security/fraud-limits/:key` | Overrides per `endpoint:<name>`, `app:<id>`, `trunk:<name>` |
| `GET /security/fraud-events`, `GET /security/spend` | Refusals (paged, filtered) and today's spend against the caps |
| `GET`/`POST /security/bans`, `DELETE /security/bans/:ip`, `GET`/`PUT /security/ban-settings` | Address bans and fail2ban rules (privileged jobs) |
| `GET /security/orphans`, `POST /security/orphans/sweep`, `DELETE /security/orphans/:endpointId` `{ confirm: "DELETE ORPHAN" }` | Orphan endpoints; deleting needs the typed phrase and step-up |

## Owner admin API: Phase 15 routes (`/admin/v1`)

Owner session and CSRF header on every mutation. "Confirm" means the call needs a fresh verification (step-up). Errors use the usual envelope `{ error: { code, message }, requestId }`. Job routes answer 202 with `{ job }`. No `/v1` change.

| Method and path | Confirm | Purpose |
|---|---|---|
| `GET /setup/wizard`, `POST /setup/wizard/check` | | wizard state (stored) and a fresh check of all steps |
| `GET /setup/steps/:id`, `POST /setup/steps/:id/check\|defer\|resume\|attest` | | one step; defer needs a reason, attest records "confirmed by you" |
| `GET /setup/report?format=json\|md` | | readiness report download (no secrets) |
| `GET /server/overview`, `GET /server/discovery`, `POST /server/discover` | | facts, the last privileged snapshot, a new snapshot job |
| `POST /server/services/:unit/:action` | yes | allowed service action; `active_calls` (409) needs `{ force, confirm }` |
| `POST /server/reboot`, `POST /server/reboot/cancel` | reboot yes | delayed reboot (`confirm: "REBOOT <hostname>"`), cancel |
| `GET /server/uninstall` | | the uninstall plan (the uninstall itself is console-only) |
| `GET /ssh`, `POST /ssh/refresh`, `GET /ssh/runs/:id` | | keys, effective settings, access log; runs |
| `POST /ssh/keys`, `POST /ssh/keys/remove` | yes | add or remove a public key |
| `POST /ssh/verify-login`, `POST /ssh/verify-login/:id/check` | | prove a key login |
| `POST /ssh/hardening/apply` | yes | `confirm: "HARDEN SSH"`, `acknowledgeConsoleRecovery: true` |
| `POST /ssh/hardening/:id/confirm`, `POST /ssh/hardening/:id/rollback` | | confirm after a new login; roll back now |
| `POST /ssh/hardening/revert` | yes | `confirm: "REVERT SSH HARDENING"` |
| `GET /security/email-otp`, `POST /security/email-otp/activation/start\|confirm`, `POST /security/email-otp/deactivate` | start, confirm, deactivate | email code activation (`confirm: "TURN OFF EMAIL OTP"`) |
| `GET\|PUT /security/alerts/settings`, `GET /security/alerts`, `POST /security/alerts/test` | PUT | alert mails |
| `GET /security/webauthn`, `POST /security/webauthn/register/options\|verify`, `PATCH\|DELETE /security/webauthn/:id` | register, delete | security keys |
| `POST /auth/webauthn/options`, `POST /auth/second-factor` (`method: "webauthn"`), `GET /auth/state` (`webauthnAvailable`) | | sign-in with a key |
| `GET /config/sets`, `GET /config/sets/:id`, `GET /config/sets/:id/diff`, `GET /config/sets/:id/files/:fileId` | | configuration sets (secret files: 403 `secret_file`) |
| `POST /config/sets/:id/validate\|apply\|rollback` | apply, rollback | validate; apply; rollback (typed confirmation) |
| `GET /config/drift`, `POST /config/drift/scan`, `POST /config/drift/:fileId/accept\|reconcile` | accept, reconcile | drift; `confirm: "ACCEPT <fileId>"` |
| `GET /diagnostics/tests`, `POST /diagnostics/runs`, `GET /diagnostics/runs`, `GET /diagnostics/runs/:id`, `GET /diagnostics/runs/:id/report` | | diagnostics |
| `GET\|PUT /supervision/policy`, `GET /supervision/sessions`, `POST /supervision/calls/:callId/start`, `POST /supervision/sessions/:id/mode\|stop` | PUT, start, mode | supervision |

New error codes: `step_not_found`, `step_not_deferrable`, `attestation_unknown`, `check_rate_limited`, `unit_not_allowed`, `action_not_allowed`, `active_calls`, `confirmation_mismatch`, `snapshot_missing`, `ssh_key_invalid`, `ssh_key_weak`, `ssh_user_not_allowed`, `ssh_key_exists`, `ssh_last_key`, `ssh_login_not_verified`, `ssh_verification_expired`, `ssh_no_login_yet`, `ssh_hardening_active`, `ssh_run_not_pending`, `ssh_no_new_login`, `ssh_root_lockout`, `smtp_not_configured`, `smtp_not_verified`, `delivery_failed`, `invalid_code`, `too_many_attempts`, `resend_cooldown`, `email_otp_active`, `webauthn_unavailable`, `webauthn_invalid`, `webauthn_challenge_expired`, `webauthn_credential_exists`, `webauthn_limit`, `config_set_unknown`, `drift_not_found`, `reconcile_unsupported`, `revision_not_kept`, `secret_file`, `diagnostics_running`, `rate_limited`, `supervision_disabled`, `supervision_mode_not_allowed`, `supervisor_endpoint_not_allowed`, `endpoint_offline`, `supervision_active`, `supervision_limit`, `notice_prompt_missing`, `app_call_not_allowed`, `mode_conflict`.

## Admin API: network (Phase 5)

Owner-only, under `/admin/v1` (session cookie plus CSRF; step-up where noted). **Not part of `/v1`**: applications have no scope for any of it and `/v1/network/...` does not exist.

| Area | Routes |
|---|---|
| Network | `GET /network/overview`, `POST /network/discovery`, `GET /network/discovery/latest`, allocations (`GET/POST/DELETE /network/allocations`), `POST /network/check`, `GET /network/conflicts`, `GET /network/changes[/:id]`, `POST /network/changes/:id/confirm` and `/rollback`, `POST /network/route-lookup`, `POST /network/ping`, `GET/PUT /network/settings`, `GET /network/admin-access`, `POST /network/admin-access/preview` and `/apply` |
| Firewall | `GET /firewall`, `POST /firewall/inspect`, `GET/POST /firewall/rules`, `PATCH/DELETE /firewall/rules/:id`, `POST /firewall/preview`, `POST /firewall/apply` |
| VPN | `GET /vpn`, `PUT /vpn/interfaces/:kind`, `POST /vpn/peers`, `PATCH /vpn/peers/:id`, `POST /vpn/peers/:id/rotate` `/revoke` `/diagnose` `/artifacts`, `POST /vpn/apply`, `POST /vpn/status/refresh`, `POST /vpn/sip-probe` |
| Hardware | `GET /hardware/catalog`, devices, ports, `POST /hardware/devices/:id/interfaces-paste`, cables, `GET /hardware/topology`, `POST /hardware/wiring-diagram` and `/labels`, handoffs with `readiness`, `activate`, `deactivate`, `handoff-sheet` |
| MikroTik | `GET /mikrotik/devices`, `POST /mikrotik/devices/:id/generate` `/import-report` `/verify`, `GET /mikrotik/devices/:id/configurations`, `PUT/DELETE /mikrotik/devices/:id/api`, `POST /mikrotik/devices/:id/api/test` |
| Downloads | `GET /artifacts`, `GET /artifacts/:id`, `POST /artifacts/:id/download` (POST on purpose), `DELETE /artifacts/:id`, `POST /artifacts/export-plan`, `/import-plan/preview` and `/apply`, `/netplan-secondary`, `/firewall-diff`, `/diagnostic-report` |

MikroTik generate: `profiles` is optional. Omitted, the device's default files are produced best-effort and the response lists the others in `skipped` (`profile`, `code`, `reason`); given, every listed profile must be producible or the request fails with that profile's error. The response also carries `warnings` (for example stage 2 for a switch without a management VLAN). `verify` by paste takes the kinds `resource`, `bridges`, `bridge_ports`, `bridge_vlans`, `wg_peers`, `addresses`, `routes`. These routes are not part of the public `/v1` OpenAPI document.

Errors use the usual envelope. Network error codes include `cidr_overlap` (409), `change_pending` (409), `lockout_risk` (422), `protected_port` (422), `managed_elsewhere` (422), `carrier_fields_missing` (409), `carrier_overlap` (409), `routeros_unsupported` (422), `artifact_expired` (410) and `secret_consumed` (410).

## Admin API additions in the gap round (owner routes under `/admin/v1`, not `/v1`)

`/v1` and the SDK did not change for these routes, except the webhook event list (`voicemail.ready`, `callback.requested`) and the optional `ring.handover` field of `call.ringing`; the SDK is regenerated by the coordinator. All routes need the owner session; changes need step-up and are audited. `GET /admin/v1/openapi.json` lists every route found in the controllers (request schemas only where registered, others are marked `x-schema: not-registered`).

| Route | Purpose |
|---|---|
| `GET /sip/trunks/from-handoff/:id`, `POST /sip/trunks/from-handoff/:id` | preview and create a disabled trunk from a carrier handoff (SIP-01) |
| `POST /sip/dids/import` (dry run needs no step-up), `GET /sip/dids/export?trunkId=` | bulk numbers (SIP-03) |
| `GET /did-routes/routing`, `GET /did-routes/:did/routing`, `PUT\|DELETE /did-routes/:did/schedule`, `PUT\|DELETE /did-routes/:did/fallback` | business hours and fallback (SIP-06) |
| `GET /sip/channels` | channel usage against limits (DB-05) |
| `GET /jobs?op=&status=&from=&to=&cursor=&limit=`, `GET /jobs/:id/events` (SSE, `Last-Event-ID`), `GET /jobs/:id/audit`, `GET /operations/runs?kind=`, `GET /operations/catalog`, `GET /operations/manual-commands` | Command Center (UI-14) |
| `GET /config/sets/:id/files/:fileId/download`, `POST /config/secrets/rotate`, `POST /config/vault/key`, `POST /config/vault/reencrypt`, `GET /config/vault` | Configuration Center and secret operations (UI-13, AGT-02) |
| `POST /domains/tls/renew`, `POST /domains/tls-test`, `GET\|PUT /domains/provider`, `POST /domains/provider/test\|plan\|apply` | TLS renewal and DNS provider (SSL-02, DNS-03) |
| `GET /ivr/callbacks` | call-back requests of the IVR call-back node (503 when the service is not wired) |

Headers (API-03): `Idempotency-Key` on job-starting mutations (a repeat returns the first response with `Idempotent-Replayed: true`; the same key with another request gives 422 `idempotency_key_reused`; if the first request started a job and then failed, for example because its audit entry could not be written, it answers 500, and a repeat starts nothing and returns `{ job, jobId, warning: { code: "request_incomplete" } }`); `If-Match` with the `ETag` of `GET /config/sets/asterisk.generated` on its apply (a stale value gives 412 `precondition_failed`).

## Release 0.9.0: the Bizenly namespace, call control and recordings

Everything in this section is **additive**: no existing route, response shape, scope, error code, token format or webhook field name changed. The OpenAPI document (`GET /v1/openapi.json`) and the SDKs describe all of it; the Bizenly documentation portal (`/docs/bizenly`) renders the same registry for Bizenly. The guide for the integration is [BIZENLY_INTEGRATION.md](BIZENLY_INTEGRATION.md).

### Bizenly integration namespace (`/v1/integrations/bizenly`, tag "Bizenly integration")

57 routes, only for applications of kind `bizenly` (`422 app_not_eligible` otherwise). The complete table with scopes is in [BIZENLY_INTEGRATION.md](BIZENLY_INTEGRATION.md) section 21. Groups: capabilities, health, resources, entitlements and agencies (read); workstations (create, list, get, update, suspend, reactivate, archive, decommission, resources, usage, DIDs, channels); DIDs (list, available, invalid, get, history, usage of one DID, replacement candidates, reserve, cancel a reservation, assign, bulk assign, release, transfer, replace, verify); channels (allocate, release, usage) and the usage report; SIP endpoints (create, list, rotate, revoke); WhatsApp SIP (provision, list, verify, disconnect); webhooks (create, list, test, deliveries, redeliver, disable); sync (snapshot, changes, status, resync; `resync` is a write and needs `workstations:manage`); operations (list, get).

Conventions of this namespace:

- **Path ids.** The workstation `:id` is Bizenly's external `workstationId` (a string); every other `:id` is a uuid. A DID is addressed by its `did_id`, never by its number.
- **Version header.** Optional `X-Bizenly-Integration-Version`. The only supported value is `2026-12-01` (`INTEGRATION_VERSION`); an unknown value answers `400 integration_version_unsupported`. `GET capabilities` returns `apiVersion` (the package version), `integrationVersion` and the supported list.
- **Optimistic concurrency.** Mutable resources carry `version`; `PATCH` takes `expectedVersion` (`409 version_conflict` with `currentVersion`). Controller-owned fields in a `PATCH` answer `422 field_not_writable`.
- **Asynchronous operations.** Release, replace, decommission and resync answer `202` with `{ operation }`. Poll `GET operations/:id` (another application's id is `404 operation_not_found`). Do not treat the work as done until `state` is `succeeded`.
- **Idempotency.** Every write has `Idempotency-Key` support except webhook creation (the signing secret is returned once and never replayed). A replay of a SIP endpoint create or rotate returns `sip.password: null`.
- **Binding.** Reads accept workstation-bound tokens (filtered to their tenants, `403 binding_mismatch` outside) but not voice-account-bound tokens (17 workstation-wide reads refuse them); management writes need an unbound token (`403 binding_not_allowed` for a bound one), except SIP endpoint create, rotate and revoke and the WhatsApp provision, verify and disconnect routes. The recording routes (`listRecordings`, `getRecording`, `createRecordingAccess`) no longer allow an unbound token when the application requires binding. Idempotency replays are per binding (see Conventions).
- **Workstation suspension.** An application that calls `POST workstations/:id/reactivate` on a workstation the owner suspended or archived gets `403 suspended_by_owner` (a code the service returns; it is not in the OpenAPI error list).
- **Isolation.** A DID or workstation of another application is `404`, never `403`.
- **Paging.** Lists answer `{ items, nextCursor }` (keyset cursor); the owner panel's DID lists use offset cursors with a total.

Examples:

```js
// assign a DID (after listing GET dids/available)
await fetch(`${BASE}/v1/integrations/bizenly/dids/assign`, { method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
  body: JSON.stringify({ didId, workstationId: 'ws_001' }) });

// release it: 202 { operation }, then poll
const { operation } = await (await fetch(`${BASE}/v1/integrations/bizenly/dids/${didId}/release`, { method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': key2 },
  body: JSON.stringify({ activeCalls: 'wait' }) })).json();
```

### Call control (common `/v1`, scope `calls:control`, wave 0 of 0.9.0)

All are `POST`, idempotent and validate the call state, ownership and capability; a call whose state changed answers `409 call_state_changed`; an unsupported operation answers `422 capability_not_supported`; AI, IVR and translation calls answer `409 mode_conflict` for human-only operations. Events follow the existing call events (`call.held`, `call.resumed`, `call.transferred`, `call.consult_started`, `call.transfer_failed`, `call.parked`, `call.park_retrieved`, `call.park_timeout`, `call.merged`).

| Route | Operation id | Notes |
|---|---|---|
| `calls/:id/hold`, `resume`, `mute`, `unmute` | `holdCall`, `resumeCall`, `muteCall`, `unmuteCall` | one named party (`LegBody`) |
| `calls/:id/dtmf` | `sendCallDtmf` | digits `0-9 * # A-D`, at most 32; not on WhatsApp calls |
| `calls/:id/play` | `playCallAudio` | answers `422 capability_not_supported` for human calls: the runtime has no safe playback command (prompts are played by IVR and AI) |
| `calls/:id/transfer` | `transferCall` | blind transfer to an internal voice account |
| `calls/:id/transfer/attended`, `transfer/complete`, `transfer/cancel` | `startAttendedTransfer`, `completeAttendedTransfer`, `cancelAttendedTransfer` | attended transfer inside the one call session |
| `calls/:id/forward` | `forwardCall` | a blind transfer of an established inbound call; forwarding while ringing is not supported |
| `calls/:id/park`, `retrieve` | `parkCall`, `retrieveCall` | park with ring-back once at the expiry |
| `calls/:id/merge` | `mergeCalls` | two established human calls of the same workstation into one conference |
| `calls/:id/conference`, `participants`, `participants/:legId/remove` | `createCallConference`, `addCallParticipant`, `removeCallParticipant` | internal voice accounts only; the workstation's `conferenceLegs` limit applies (`429 concurrency_limit`, quota `conference_legs`), as it does for `merge` |
| `calls/:id/recording/start`, `pause`, `resume`, `stop` | `startCallRecording`, `pauseCallRecording`, `resumeCallRecording`, `stopCallRecording` | start honours the recording policy, consent notice and free disk space (`recording_disabled`, `consent_prompt_missing`, `insufficient_storage`, `media_unavailable`); pause and stop of a mandatory recording (started by policy, or owner policy `always`) answer `409 conflict` for an application |
| `GET calls/:id/participants`, `events`, `cdr`, `quality` | `listCallParticipants`, `getCallEvents`, `getCallCdr`, `getCallQuality` | scope `calls:read` |
| `GET calls/:id/summary` | `getCallSummary` | only when the owner enabled transcript access; AI generated (`transcript_not_available` otherwise) |
| `GET recordings`, `GET recordings/:id`, `POST recordings/:id/access`, `GET recordings/:id/audio` | `listRecordings`, `getRecording`, `createRecordingAccess`, `getRecordingAudio` | scope `recordings:read`; the access route returns a short-lived URL (open it with a plain GET, no Authorization header, never store or log it) |

AI activation, translation activation and human handover use the existing Phase 10 routes (`/v1/ai/*`), see below. Call origination and hangup are the existing `POST /v1/calls` and `POST /v1/calls/:id/hangup`.

### New scopes, error codes, events

- Scopes: `integration:read`, `workstations:manage`, `numbers:manage`, `channels:manage`. They are in `DEFAULT_SCOPES` for newly created Bizenly applications; existing applications keep their scopes until the owner grants them (step-up).
- Error codes: `version_conflict` (409), `field_not_writable` (422), `workstation_decommissioned` (409), `workstation_not_active` (409), `did_not_available` (409), `did_not_eligible` (409), `did_busy` (409), `did_not_assigned` (409), `reservation_expired` (409), `entitlement_exceeded` (403), `self_service_disabled` (403), `capacity_exceeded` (409), `cursor_expired` (410), `ip_not_allowed` (403), `webhook_host_not_allowed` (422), `operation_not_found` (404), `integration_version_unsupported` (400). Others used by the namespace already existed (`not_found`, `binding_mismatch`, `workstation_not_mapped`, `agency_not_mapped`, `app_not_eligible`, `quota_exceeded`, `conflict`, `meta_not_ready`).
- Events: see [WEBHOOK_DOCUMENTATION.md](WEBHOOK_DOCUMENTATION.md).
- Request limits: 1200 requests a minute per client address on all `/v1` routes and 30 a minute on `POST /v1/auth/token` (constants in `public-api/rate-defaults.ts`, also read by the generated portal). A refused request is `429 rate_limited` with `Retry-After`.

### Application security routes (owner, `/admin/v1/applications/:id`)

| Route | Purpose |
|---|---|
| `GET security`, `PATCH security` (step-up) | the application's IP allow-list (`allowedCidrs`, at most 50, IPv4 or IPv6 CIDR; empty means no restriction) and token lifetime (`tokenTtlSeconds`, 300 to 86400) |
| `POST credentials/:cid/rotate` (step-up) | a new credential now; the old one is revoked after `overlapHours` (0 to 168, default 24; 0 revokes at once) |
| `GET api-logs` | the application's request log (metadata only: method, operation id, path template, status, duration, tenant, workstation, address, request id, error code, token id) |

A request from an address outside the allow-list is `403 ip_not_allowed`, both at token issue and on every bearer request and for the event stream; the refusal is audited at most once a minute per key.

### Owner admin API for the integration (`/admin/v1/bizenly/:appId/...`)

Owner session, CSRF, audit; step-up on sensitive writes. A non-Bizenly application id answers `422 app_not_eligible`, an unknown or malformed one `404`. The panel calls only these.

| Area | Routes |
|---|---|
| Overview and setup | `GET overview`, `GET setup`, `POST setup/verify-webhook`, `POST setup/activate` (step-up; `409 activation_blocked` unless `acknowledgeIncomplete`), `POST setup/suspend` |
| Entitlements | `GET entitlements`, `PUT entitlements` (step-up, `expectedVersion`) |
| Agencies and workstations | `GET agencies`, `GET workstations`, `POST workstations` (step-up), `GET workstations/:workstationId` and `/detail`, `PATCH`, `POST .../suspend`, `.../reactivate` (step-up), `.../archive`, `.../decommission` (step-up), `GET .../resources`, `.../usage`, `.../voice-accounts`, `.../channels`, `PUT .../channels` |
| Voice, SIP, WhatsApp, calls | `GET voice-accounts`, `GET sip-endpoints`, `GET whatsapp-sip`, `GET live-calls` |
| DIDs | `GET dids`, `dids/summary`, `dids/export.csv`, `dids/assignments`, `dids/history`, `dids/invalid`, `dids/released`, `dids/:ref`, `PATCH dids/:ref` (step-up for provider status, sharing, offered applications), `POST dids/assign` (step-up), `dids/:ref/verify`, `recommend`, `replace` (step-up), `release` (step-up; runs the release workflow with reason `owner_released` and returns `{ job, operation }`), `release/:action` (step-up; `retry`, `force` or `cancel`), `maintenance` (step-up; `{ on, reason }`), `transfer` (step-up), `force-available` (step-up), `retire` (step-up). `:ref` is a DID uuid or the number |
| Channels, usage | `GET channels`, `POST channels/release`, `GET usage` |
| Sync | `GET sync`, `GET sync/logs`, `POST sync/reconcile`, `POST sync/resync` |
| Logs and operations | `GET api-logs`, `GET webhooks`, `GET webhook-logs`, `GET operations`, `GET operations/:operationId` |
| Documentation and package | `GET docs`, `docs/access`, `PUT docs/access` (step-up), `docs/search-index`, `docs/pages/:name`, `GET package`, `package/files/:name`, `package.zip`, `GET prompt` (each download audited) |

### Public documentation portal

`GET /docs/bizenly`, `/docs/bizenly/<page>`, `/docs/bizenly/search-index.json` (GET and HEAD only, outside the `v1` prefix). Contract-only content; optional HTTP Basic (user `bizenly-docs`) when the owner sets `docsAccess: basic`. See [BIZENLY_INTEGRATION.md](BIZENLY_INTEGRATION.md) section 17 and [SECURITY.md](SECURITY.md) section 17.
