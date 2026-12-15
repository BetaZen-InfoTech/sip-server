# Bizenly integration

Release 0.9.0 ("Bizenly deep integration", migration `0018_bizenly_integration`). This is the complete integration guide. The same material, generated from the live API contract, is served as the Bizenly documentation portal (section 17) and is downloadable as a package from the panel (**Integrations, Bizenly integration, Download Integration Package**).

**Honest status.** Everything below is IMPLEMENTED in the code and, where a spec file exists, TESTED by automated tests (real MongoDB in the test harness, a local webhook receiver, the stub for the call runtime and ARI). **Nothing is VERIFIED.** No real Bizenly backend, no real Meta account, no real operator trunk and no real phone were used. The integration is proven with the SDKs, the examples and tests only. The tracker rows BZ-01 to BZ-24 in [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) and the coverage matrix in [BIZENLY_UPGRADE_PLAN.md](BIZENLY_UPGRADE_PLAN.md) say, row by row, what is tested and what is blocked.

Bizenly is an independent application. It uses this server as a client of the `/v1` API: it never receives trunk credentials, server access, SSH or root, operator credentials or the owner's admin session.

## 1. Who owns what

```text
Bizenly                                    BetaZen Central SIP Controller (this server)
  Admin: Global App Settings                 owns: servers, SIP, trunks and operator credentials,
    IVR & Voice Calling                             the master DID inventory, physical channel capacity,
    WhatsApp SIP Calling                            call execution, media, recordings, IVR and AI runtime,
    WhatsApp Business API (messaging)               enforcement of every limit, infrastructure audit
    Internal App Communication
  Agency -> Workstation -> business apps     Bizenly owns: agencies, workstations (business view), customers,
    (Hotel, Leads, IVR, AI calling, ...)            employees, subscriptions, business permissions, IVR and AI
                                                    configuration, business routing, customer pricing and billing,
                                                    mobile push delivery, dashboards
```

The controller is the enforcement layer: Bizenly can never go beyond what the owner entitled it to, and never beyond physical or provider capacity. Bizenly's global application credential stays in Bizenly's backend and is never given to a workstation browser or a mobile app.

## 2. Bootstrap: the 14 steps

The panel (**Integrations, Bizenly integration, Setup Wizard**) shows these 14 steps live. A step turns green only from stored evidence (a token was really issued, a signed test event was really acknowledged), never from a click. Each step is tagged: **owner** (you, in the panel), **automatic** (the controller), or **external** (done in Bizenly; the controller can only observe that it happened).

| # | Step | Who | Evidence the controller records |
|---|---|---|---|
| 1 | Register Bizenly as an authorized application (kind `bizenly`) | owner | the application exists |
| 2 | Generate secure application credentials | owner | at least one active credential |
| 3 | Bizenly-specific documentation URL (`/docs/bizenly`) | automatic | needs the API host from Domains |
| 4 | API base URL and supported capabilities | automatic | needs the API host from Domains |
| 5 | Configure the API base URL and credentials in Bizenly Admin App Settings | external | first access token issued |
| 6 | Bizenly authenticates server to server (OAuth 2.0 client credentials) | external | first access token issued |
| 7 | Verify API version compatibility | external | first call of `GET /v1/integrations/bizenly/capabilities` |
| 8 | Retrieve available service capabilities | external | same call |
| 9 | Generate the Bizenly webhook endpoint and signing configuration | owner | a webhook endpoint exists |
| 10 | Register the webhook in the SIP Controller (panel, or by API when the owner allows it, see section 4) | owner | a webhook endpoint exists |
| 11 | Send a signed webhook verification event (`webhook.test`) | automatic | a delivered test event |
| 12 | Verify successful delivery and acknowledgment | automatic | Bizenly answered 2xx |
| 13 | Synchronize available resources (first full snapshot) | external | all 7 resource types read once |
| 14 | Activate the integration | owner | application status `active` |

Activation runs seven checks computed from real state. A failed check blocks activation (`409 activation_blocked`) unless the owner explicitly acknowledges the incomplete state; that acknowledgement is audited. The wizard offers copyable values, a `.env` template and a JSON configuration template with placeholders only (`<CLIENT_ID>`, `<CLIENT_SECRET>`, `<WEBHOOK_SIGNING_SECRET>`): live secrets are never put in a URL or in a downloadable file. Manual and API-based webhook registration are both supported (API registration needs the owner's `webhookSelfService` entitlement and an allowed host, see section 4).

### Register (the manual part, step by step)

1. Admin panel, **Applications**, New application, kind **Bizenly**.
2. Mapping:
   - **Bizenly application ID** (required): the Bizenly installation that will call this server.
   - **Agency ID**: set it when the installation is agency-scoped.
   - **Workstation IDs**: the workstations allowed to use voice. Leave it empty to allow none.
   - **Backend URL** (optional, https): where Bizenly's backend runs, for reference.
3. Scopes: the defaults for Bizenly are `calls:read calls:write calls:control numbers:read recordings:read sip:endpoints usage:read tenants:read events:read webrtc:session devices:write tenants:provision integration:read workstations:manage numbers:manage channels:manage`. Remove what is not needed. Applications created before release 0.9.0 keep their old scopes: grant `integration:read`, `workstations:manage`, `numbers:manage` and `channels:manage` on the **Permissions** page (needs a fresh verification) when the application should use the new namespace.
4. **Create credential** (needs a fresh verification). Store `client_id` and `client_secret` in Bizenly's server environment, for example `BETAZEN_CLIENT_ID` and `BETAZEN_CLIENT_SECRET`. Never put them in the storefront, the CMS or the mobile app.
5. **Webhooks**: add `https://<bizenly-backend>/integrations/betazen/webhook` with the events you need. Store the signing secret as `BETAZEN_WEBHOOK_SECRET` and press **Send test** (or use step 11 of the wizard).
6. Set the **integration settings** (entitlements, section 4) on the Overview page, then **Activate**.

### In Bizenly's backend

```js
// token (cache it until shortly before expiry)
const r = await fetch(`${BETAZEN_URL}/v1/auth/token`, {
  method: 'POST',
  headers: { Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'),
             'Content-Type': 'application/x-www-form-urlencoded' },
  body: 'grant_type=client_credentials',
});
const { access_token } = await r.json();
// verify the setup, then learn what this server and this application can do right now
await fetch(`${BETAZEN_URL}/v1/me`, { headers: { Authorization: `Bearer ${access_token}` } });
await fetch(`${BETAZEN_URL}/v1/integrations/bizenly/capabilities`, { headers: { Authorization: `Bearer ${access_token}` } });
```

`GET /v1/me` returns the mapping the owner configured. `GET .../capabilities` returns the API version, the integration version, per-feature flags computed from real state (`available`, `not_configured` or `not_granted`), the granted scopes, the operation ids of the namespace and the common `/v1` routes Bizenly uses. Send `X-Bizenly-Integration-Version: 2026-12-01` to pin the contract; an unknown value answers `400 integration_version_unsupported`.

## 3. The API surfaces

| Surface | Prefix | What it holds |
|---|---|---|
| Resource management (new in 0.9.0) | `/v1/integrations/bizenly/*` | capabilities, health, resources, entitlements, agencies, workstations, DIDs, channels, SIP endpoints, WhatsApp SIP, webhooks, sync, operations, usage report (and the usage of one DID). 57 routes, tag "Bizenly integration". Only for applications of kind `bizenly` (else `422 app_not_eligible`) |
| Common application API | `/v1/*` | calls, call control, recordings, voice accounts, WebRTC, devices, IVR, AI, translation, billing, Meta calling, events. Shared with every application |
| Release 0.8 Bizenly routes (unchanged) | `/v1/bizenly/*` | `GET workstations`, `POST workstations/:id/provision`, `GET storefronts/resolve` |

IVR, AI, translation, call control, recordings, WebRTC, devices and billing are deliberately **not duplicated** under the Bizenly namespace (no second copy of telephony logic). `GET capabilities` lists them as links and the portal documents them for Bizenly. See [API_DOCUMENTATION.md](API_DOCUMENTATION.md) for the full route tables.

## 4. Entitlements: what the owner lets Bizenly manage

Bizenly never decides its own limits. The owner sets them per application (Overview, **Integration settings**, step-up required; stored in `app_entitlements`). Defaults deny everything.

| Setting | Meaning |
|---|---|
| `workstationManagement` | `owner` (default): a workstation must already be in the mapping; `application`: Bizenly may create new ones |
| `maxWorkstations`, `maxAgencies` | caps for application-managed workstations |
| `didSelfService`, `didPool`, `maxDids` | whether Bizenly may reserve and assign DIDs, which DIDs it can see (`offered_only` or `all_available`) and how many it may hold |
| `allowedOperators`, `allowedRegions` | restrict the DIDs it can see (empty list = no restriction) |
| `channelSelfService`, `channelsTotal` | whether Bizenly may allocate channels, and the application-wide pool |
| `aiSessionsTotal`, `translationSessionsTotal`, `conferenceLegsTotal` | session caps |
| `reservationTtlSeconds`, `quarantineDays`, `releaseActiveCalls` | reservation lifetime (60 to 86400 s), quarantine after a release (0 to 365 days), what a release does about live calls (`wait` or `terminate`) |
| `allowCrossWorkstationInternalCalls` | internal calls between workstations of the application (existing Bizenly applications keep `true` after the migration; new applications default to `false`) |
| `webhookSelfService`, `webhookAllowedHosts` | whether Bizenly may register webhooks by API, and to which hosts |
| `docsAccess` | `public` or `basic` for the documentation portal (section 17) |

`GET /v1/integrations/bizenly/entitlements` shows Bizenly what it was granted. Every setting is optimistic-locked with a version.

## 5. App Settings profiles (spec section 6)

Bizenly's Admin App Settings has separate profiles. They map onto this server as follows. Each profile uses its own credentials and APIs; SIP credentials are never WhatsApp messaging credentials.

### 5.1 IVR & Voice Calling

| Need | Where it is |
|---|---|
| DID inventory and allocation | sections 8 and 9 (`/v1/integrations/bizenly/dids/*`) |
| Channel allocation | section 11 |
| SIP endpoint management | section 12 |
| Incoming and outgoing PSTN calling | common `/v1/calls`, voice accounts, and the incoming flow in section 14 |
| IVR workflow execution, DID-to-IVR mapping | common `/v1/ivr/flows/*` (create, draft, publish, rollback) and `/v1/did-routes`; each call uses the published version it started with. See [AI_INTEGRATION.md](AI_INTEGRATION.md) |
| AI voice calling, translation, conference | common `/v1/ai/*` and the call-control routes; session limits come from the channel allocation |
| Recording, history, CDR | common `/v1/recordings/*`, `/v1/calls/:id/cdr` |
| WebRTC | common `/v1/webrtc/*`, `/v1/devices/*` |
| Usage reporting | `GET /v1/integrations/bizenly/usage` and per-workstation `usage` |

### 5.2 WhatsApp SIP Calling

Official Meta WhatsApp Business Calling only, through `/v1/integrations/bizenly/whatsapp-sip/*`, a facade over the Meta connection model. See section 13 and [META_WHATSAPP_SETUP.md](META_WHATSAPP_SETUP.md). Not every account is eligible; the capability flags and the connection blockers say so, and nothing here is assumed to work for all numbers.

### 5.3 WhatsApp Business messaging (separate)

Messages, templates, chatbots and automation stay with Bizenly's and WAapi's own messaging providers. This server does not send or receive WhatsApp messages and does not store messaging credentials. A SIP credential is not a messaging API credential. The server offers events as hooks for post-call messaging and missed-call follow-up (`call.missed`, `call.completed`, `summary.ready`, `callback.requested`, `voicemail.ready`); Bizenly decides what to send. See [WAAPI_INTEGRATION.md](WAAPI_INTEGRATION.md).

### 5.4 Internal App Communication

Hotel, Lead, Sales, Restaurant, Booking, Support, IVR and AI apps never hold SIP credentials. They call Bizenly's internal communication service, which calls this server with the workstation's voice account:

```text
Hotel app -> Bizenly Internal Communication Service -> workstation voice account -> this API -> telephony / WhatsApp / IVR / AI runtime
```

Call metadata carries the business reference: `module`, `entityType`, `entityId`, `initiatedBy`, `correlationId` (each at most 128 characters) plus up to 10 custom keys. It is stored as plain data and echoed in events (`correlationId` also in the envelope). It can never change ownership, permissions or routing. Calls between workstations are refused unless `allowCrossWorkstationInternalCalls` is true; within one workstation they are allowed.

## 6. Tenants, voice accounts and numbers (release 0.6.0)

Bizenly's unit of voice isolation is the **workstation**. Each workstation is a **tenant**:

| Bizenly | This server |
|---|---|
| Agency | `agencyId` in the mapping, on the tenant, and an `external_agencies` row |
| Workstation | Tenant, plus an `external_workstations` row (lifecycle, section 7). `external_ref` = the workstation ID, which must be in the mapping |
| Employee or voice account | Voice account (a SIP login owned by the application, inside one tenant) |

If a workstation later leaves the mapping, its tenant becomes unusable: every `/v1` call on it answers `403 tenant_not_mapped`, checked on every request, and the workstation becomes `suspended` with reason `removed_from_application_mapping` (re-adding it reactivates it).

Owner setup, once, in Applications, **Policy & quotas**: maximum voice accounts, maximum concurrent calls, calls per minute, the extension range (the **Suggest free range** button finds one that does not overlap another application), whether outbound calling is allowed and which prefixes. The defaults allow nothing.

### Provision a voice account

```js
const r = await fetch(`${BETAZEN_URL}/v1/voice-accounts`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json',
             'Idempotency-Key': crypto.randomUUID() },
  body: JSON.stringify({ tenantId, displayName: 'Asha (agent)', externalRef: bizenlyVoiceAccountId }),
});
// 201 { voiceAccount: { id, state: 'pending_apply', ... }, sip: { username, password, domain, port }, notice }
```

- Store `sip.password` straight away: it is shown once. If a response was lost, rotate (`POST /v1/voice-accounts/:id/rotate`).
- The account is **`pending_apply`** until the owner applies the SIP configuration (SIP page, or the owner's opt-in auto-apply, about 30 seconds). Poll `GET /v1/voice-accounts/:id`. Do not tell an agent the account is ready before `state` is `active`.
- A phone registers only from a network the owner has allowed under SIP, SIP access networks.
- The simpler path for endpoints created for a workstation is the SIP endpoint facade (section 12).

### Start a call and follow it

```js
// 202 { callId, status: 'originating' }: the agent's phone rings, then the customer is dialled
await fetch(`${BETAZEN_URL}/v1/calls`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
  body: JSON.stringify({ voiceAccountId, destination: '+919876543210',
    metadata: { module: 'hotel_crm', entityType: 'booking', entityId: 'booking_001', correlationId: 'request_001' } }),
});
```

Follow it with `call.*` webhooks, the `/v1/events` WebSocket (resume with `cursor`), or `GET /v1/calls/:id`. `POST /v1/calls/:id/hangup` ends it. Every id Bizenly sends must belong to its own application; anything else is a 404. Since 0.9.0 the common API also has the call-control routes (hold, resume, mute, unmute, DTMF, blind and attended transfer, forward, park, merge, conference, participants, recording start, pause, resume and stop, CDR, quality, summary); see [API_DOCUMENTATION.md](API_DOCUMENTATION.md). Each validates the call state, ownership and capability and answers `422 capability_not_supported` for what the runtime cannot do (for example audio playback into a human call).

## 7. Workstation lifecycle

Provision, update, suspend, reactivate, archive, decommission: `/v1/integrations/bizenly/workstations*`. The workstation id in the path is Bizenly's external `workstationId`; it is unique within the application and is **never trusted from a body or a browser**: it is checked against the owner's mapping and against the token binding on every request.

```json
{ "applicationId": "app_bizenly", "agencyId": "agency_001", "workstationId": "ws_001", "externalTenantId": "tenant_001",
  "voiceAccountId": "voice_001", "subscriptionId": "subscription_001", "status": "active" }
```

`voiceAccountId` is the workstation's primary voice account (the first one created for it, or set by `PATCH`). The isolation container is the tenant (`tenantId` is returned too).

| State | Meaning |
|---|---|
| `active` | normal |
| `suspended` | tenant disabled; every voice account of the tenant disabled (marker `disabled_by: workstation`), devices and tickets invalid, Meta connections taken out of routing (not deleted, the WABA is untouched), DIDs stay assigned but inbound is refused. `endActiveCalls: true` hangs up live calls. Reactivate reverses exactly what suspend did; an account the owner disabled earlier stays disabled |
| `archived` | like suspended, plus `archived_at`; can be reactivated |
| `decommissioning` | asynchronous operation running (below) |
| `decommissioned` | final. The id can never be provisioned again (`409 workstation_decommissioned`) |

Decommission is an **operation** (`202`, poll `GET operations/:id`). Steps: `block_new_calls`, `release_dids` (the section 9 workflow, with `activeCalls: wait|terminate`), `release_channels`, `disconnect_whatsapp`, `revoke_credentials`, `remove_mapping`. CDR, recordings, usage and history are kept. A release that is still draining leaves the operation `waiting`; the scheduler resumes it. The operation is `succeeded` only when the last step really finished.

Provisioning by `POST workstations`: with `workstationManagement: owner` the workstation must already be in the mapping (`404 workstation_not_mapped`; `403 agency_not_mapped` for an agency mismatch). With `application` it adds a new workstation within `maxWorkstations` and `maxAgencies`, in one transaction (mapping, tenant, agency, row, change feed, event). Repeating a create returns the existing workstation with `created: false`.

**Optimistic concurrency and field ownership.** Every mutable resource has an integer `version`. `PATCH` takes `expectedVersion`; a stale write answers `409 version_conflict` with the current version. Bizenly may only write the Bizenly-owned fields (section 15); a controller-owned field answers `422 field_not_writable`. `defaultIncomingDidId` and `defaultOutgoingDidId` must be DIDs assigned to that workstation (outgoing also needs the caller-ID capability).

### Release 0.8 mapping, storefronts and token binding

The owner controls the mapping in Applications, the application, **Bizenly** tab:

| Mapping part | Meaning |
|---|---|
| `agencies[]` | Each agency with its workstation IDs. A workstation appears once across the whole mapping (up to 1000 agencies, 5000 workstations in total since 0.9.0) |
| `storefronts[]` | Storefront hostname to one mapped workstation (lowercase FQDN, unique) |
| `agencyId` + `workstationIds` | The release 0.6 form. Still valid and shown read-only; the owner can move it into `agencies` with one button |

**Token binding.** `POST /v1/auth/token` accepts `workstation_id`, `agency_id`, `tenant_id`, `voice_account_id` and `storefront_host` (a storefront host is resolved to its workstation through the mapping). The binding is stored on the token and **re-validated on every request** against the live mapping and the database. A token bound to workstation W1 gets `403 binding_mismatch` on any resource of W2 or of another agency; an agency-bound token reaches only that agency's workstations; a voice-account-bound token cannot use management routes; list routes return only the bound rows; the WebSocket stream delivers only events of the bound tenants. Removing a workstation from the mapping makes the next request fail with `403 tenant_not_mapped`. A route without a binding rule is refused for bound tokens. In the new namespace every write except SIP endpoint create, rotate and revoke and the WhatsApp provision, verify and disconnect routes is for **unbound** tokens only (`403 binding_not_allowed` otherwise). Use bound tokens for per-workstation reads, and the unbound backend token for management.

```js
const r = await fetch(`${BETAZEN_URL}/v1/auth/token`, { method: 'POST',
  headers: { Authorization: 'Basic ' + basic, 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'client_credentials', workstation_id: 'ws-a1' }) });
// { access_token, expires_in, binding: { agencyId, workstationId, tenantId, voiceAccountId } }
```

Profile (Bizenly tab): **require token binding** (recommended `workstation`: unbound tokens are then refused on resource routes but may call `/v1/me`, `GET /v1/tenants`, usage), allow Bizenly to create the tenant of a mapped workstation itself (`POST /v1/bizenly/workstations/:id/provision`, scope `tenants:provision`), default incoming mode (SIP or claim), and a limit of voice accounts per workstation. The **binding tester** shows what a token with given parameters would be bound to, without issuing one.

**WhatsApp calling for a Bizenly workstation.** A Bizenly application can own Meta connections: the owner (or Bizenly with `meta:provision`) creates a connection for the workstation's tenant, see [META_WHATSAPP_SETUP.md](META_WHATSAPP_SETUP.md). A workstation-bound token only sees and uses its own workstation's connection.

## 8. DIDs: three separate statuses

A DID has three independent statuses plus health (`ok`, `degraded`, `invalid`). They are never merged into one field: a DID can be assigned and temporarily unreachable; it can be available and still not allocatable because the operator suspended it.

| Status | Values |
|---|---|
| Provider status (set by the owner or the health check) | `pending_activation`, `active`, `suspended`, `invalid`, `disconnected`, `unknown` |
| Allocation status | `available`, `reserved`, `assigned`, `release_pending`, `quarantined`, `released`, `retired` |
| Operational status | `ready`, `busy`, `degraded`, `unreachable`, `maintenance`, `unknown` |

A DID is **assignable** only when it is enabled by the owner, its provider status is `active` and its allocation status is `available` (or `reserved` by the same application's unexpired reservation), **and** it is visible to the application (`didPool` and the operator and region lists). The DID view Bizenly receives has the E.164 number, an internal DID id (uuid, the path parameter), operator (enum name only), a one-way `trunkRef` (never a trunk id, host or credential), country, region, number type, inbound, outbound and caller-ID capabilities, the three statuses, health, `maxConcurrent`, current active calls, last successful call, last verification, failure reason, monthly cost, the assignment and `metadata`. History and release history are `GET dids/:id/history`; usage and cost of one DID are `GET dids/:id/usage` (scope `usage:read`, a day range, filtered to the calls of the requesting workstation) and the usage report. List, filter, search, sort and cursor paging are on every list route; the owner panel also exports CSV (cells starting with `=`, `+`, `-` or `@` are prefixed so a spreadsheet does not run them).

Existing DIDs after the migration: enabled DIDs get provider status `active` (the owner had put them in service; recorded as source `migration`), disabled ones `unknown`, allocation status `assigned` when an allocation existed else `available`, operational `unknown`, sharing `dedicated`, all capabilities true, one open assignment-history row per allocation.

**Shared DIDs.** `sharing: shared` is set by the owner only, and only with explicit tenant routing (a `did_routes` IVR or AI target, or a route endpoint). A shared DID has no tenant on its allocation; the inbound tenant is the tenant of the routed target. Bizenly cannot make a DID shared. Sharing across applications is not supported. A dedicated DID can be assigned to exactly one workstation at a time: the allocation id is the number itself, so a second assignment fails at the database.

## 9. DID reservation, assignment, transfer, release, quarantine, replacement

All writes are transactional, idempotent with `Idempotency-Key`, audited, and emit events and a change-feed row.

| Operation | Route | Notes |
|---|---|---|
| Reserve | `POST dids/reserve` | conditional update `available` to `reserved` plus a reservation row; lifetime `reservationTtlSeconds`; expiry by a 30 s sweeper and a lazy check returns the DID to `available`. `POST dids/reservations/:id/cancel` frees it |
| Assign | `POST dids/assign` | needs `didSelfService`; checks `maxDids` inside the transaction; the workstation must be `active`. Writes allocation, history row, change, `did.assigned` |
| Bulk assign | `POST dids/bulk-assign` | up to 100 numbers; each item succeeds or fails on its own (`results[]`); the whole call is idempotent |
| Transfer | `POST dids/:id/transfer` | between workstations of the same application; refused with `409 did_busy` while calls are live unless `activeCalls: terminate`; routing of the old workstation is cleaned; no quarantine (same application) |
| Release | `POST dids/:id/release` | asynchronous (`202` plus an operation), below |
| Verify | `POST dids/:id/verify` | runs the health checks now; **places no call**; stores a check row |
| Candidates | `GET dids/:id/replacement-candidates` | same operator first, then region, then country; invalid and not-visible DIDs left out |
| Replace | `POST dids/:id/replace` | asynchronous operation, below |

**Release workflow** (`did_release_jobs`; one idempotent step function, resumed after a crash; every effect is written in the same transaction as its step marker). The request validates that the DID is assigned to the requesting application and workstation, then in one transaction creates the job and operation and sets `release_pending`, so **new calls stop at once**. Policy `wait` keeps the job `waiting_calls` until live calls end (after 4 hours it fails with `did.release.failed` and stays `release_pending` for the owner or Bizenly to retry or force); policy `terminate` hangs the calls up. Then: delete the DID's IVR/AI route and business-hours routing; clear the DID as the presented number of the tenant's endpoints (the SIP configuration is then marked pending apply); cancel ring sessions and pending call requests for the DID; close the history row (CDR and recordings stay stamped with their original application and workstation, so the next holder never sees them); billing reconciliation marker plus `billing.reconciled`; delete the allocation; set `quarantined` with `quarantine_until` (`quarantineDays`); emit `did.release.completed` and `did.quarantined`. When the quarantine ends the DID becomes `available` **only** if it is enabled and its provider status is `active`; otherwise it stays quarantined with the reason. `did.available` is sent to applications that can see it. Nothing here touches the operator subscription: **releasing from a workstation and disconnecting from the operator are separate**. Permanent disconnection is an owner action (`retire`: allocation `retired`, provider `disconnected`). The owner can also retry, force (switch to terminate) or cancel (before cleanup) a job, and force a quarantined DID to available. In the panel (Released DIDs) these are the buttons of `POST /admin/v1/bizenly/:appId/dids/:ref/release/:action` (`retry`, `force`, `cancel`; step-up, audited) next to the live progress of the operation. A DID can also be put into owner **maintenance** (`POST /admin/v1/bizenly/:appId/dids/:ref/maintenance`, step-up): the flag `owner_maintenance` keeps the operational status `maintenance` (the health check does not overwrite it) and the number is not offered for reservation or assignment until the owner switches it off.

The owner's existing allocate and release routes (`POST` and `DELETE /admin/v1/applications/:id/dids`) keep their contract and now go through the same lifecycle service: they write the statuses, the history and the change feed. That legacy owner release is **immediate** (no quarantine, no waiting for calls), as before; if an open or failed D8 release job exists for the number it is cancelled in the same transaction, and the workflow steps re-check inside their transaction that the allocation is still the job's, so a stale job can never act on the next holder's number. The release button of the **Bizenly panel** (`POST /admin/v1/bizenly/:appId/dids/:ref/release`) is different: it runs the D8 workflow (live-call policy `wait` or `terminate`, cleanup, quarantine) with reason `owner_released` and returns the job and its operation.

**Replacement** (`did_replace` operation: select, assign, copy_routing, release_old, complete): assigns the new DID to the same tenant, moves the IVR/AI route, DID routing, route endpoint, endpoints' presented number (and their outbound trunk when the new DID is on another trunk) and the workstation defaults, links the history rows both ways (`replaces`, `replaced_by`), quarantines the old DID (or retires it when its provider status is `disconnected`) and emits `did.replacement.completed`. The replacement number does not count against `maxDids` while it replaces the old one. If `copy_routing` fails definitively (an API error), nothing was moved (it is one transaction), so the unused replacement is given back (an owner release with the reason `replacement failed`), but only while it is still this workstation's and carries no call, and the operation fails. If `release_old` fails definitively, the workstation already runs on the replacement: it is never taken away, the operation fails with both numbers assigned, and the owner or the application releases the old number again. An infrastructure error leaves the operation `waiting` and the scheduler retries the remaining steps. The operation shows which step failed. The compensation has no dedicated test.

## 10. Invalid and degraded DIDs

The health check combines evidence: the owner's provider status, the trunk (enabled and live state), call outcomes of the DID, configuration (trunk disabled or missing, endpoint presenting a DID that is not allocated to it, tenant no longer mapped), and entitlement (workstation suspended or decommissioned).

Failure classes: `operator_suspension`, `invalid_provider_assignment`, `trunk_failure`, `unauthorised_caller_id`, `repeated_routing_failures`, `provider_rejection`, `configuration_mismatch`, `expired_entitlement`, `workstation_mapping_mismatch`.

Rules: **one failed call never changes health.** A trunk outage makes the DID `unreachable` and health `degraded`, never `invalid`. A DID becomes `invalid` only when the owner or provider status is suspended, invalid or disconnected, or when at least 5 provider-rejection failures on at least 3 distinct calls over at least 15 minutes happened with no success while the trunk was up, or on a hard configuration mismatch. A successful call or a passing manual verify restores it (`did.restored`); the evaluation runs every 5 minutes, so recovery after a successful call can take up to 5 minutes (the call-event router now reports each answered call with a DID to the health service). Refusals made by the controller's own policy (CPS limit, capacity, kill switch, closed hours, cross-application call, number not routed) are not counted as operator failures; this relies on the stored end reasons and hangup texts, so a new, unlisted refusal text would still count. Events: `did.degraded`, `did.invalid`, `did.restored`. `GET dids/invalid` lists affected DIDs with the affected workstation; the panel has an **Invalid DIDs** page (classification text, verify, recommendations, replace workflow) and **Released DIDs**.

## 11. Channels and capacity

`channel_allocations` holds one allocation per workstation: dedicated or shared mode, dedicated `channels`, `burst` from the shared remainder, inbound and outbound limits, calls per second, maximum call duration, daily and monthly minutes, AI, translation and conference limits, AI budget, and live counters. The sum of dedicated channels may not exceed `channelsTotal` of the application (a guarded atomic increment inside the transaction: `409 capacity_exceeded`). The owner screen also warns when the sum of all applications' totals exceeds the enabled trunks' `max_channels`; trunk limits are still enforced by the runtime and the dialplan, so physical capacity can never be exceeded.

Routes: `POST channels/allocate`, `POST channels/release`, `GET channels/usage`, `GET` and `PATCH workstations/:id/channels`. They need `channelSelfService` and an active workstation. Capacity accounting is separate for: operator trunk channels, DID restrictions, workstation, application, SIP endpoint capacity, media processing (existing global limit), AI sessions, translation sessions, conference legs and Meta calling.

**Live enforcement is authoritative and atomic.** The capacity gate is attached to the call runtime, the call-request service and the AI start path. A new call is admitted by one guarded increment on the tenant's allocation (in use below channels plus available burst, direction limits, per-DID `maxConcurrent`) plus a reservation row keyed by the call session id; a refused call ends busy and emits `channel.limit.reached` (`workstation_channels`, `did_concurrency` or `direction`; at most once a minute per workstation and limit). A call refused by the runtime after its request was accepted gives its channel back at once. Shared channels and burst need a shared remainder (`channelsTotal` above the committed dedicated channels); otherwise the allocation is refused with `409 capacity_exceeded`. An inbound call routed to an AI agent, and an outbound AI call before it is dialled, also take the workstation's AI session slot first, so a call over the AI limit ends busy (inbound) or is refused `429 ai_capacity` (API) instead of being answered and cut off. A 30 s tick frees reservations whose call is final or gone for more than 90 s (a merged call keeps its channel while the last call of its merge chain is live), repairs counter drift, and hangs up calls over the maximum duration. Workstations without an allocation row are not limited by the gate (previous behaviour: application, trunk and global limits). In **direct** runtime mode inbound capacity cannot be enforced; `capabilities.features.capacityEnforcement` reports `controlled_mode_only`. **Conference legs and AI budget.** `conferenceLegs` of the allocation is enforced live: adding a participant, creating a conference and merging calls ask the gate before anything rings, and a refusal is `429 concurrency_limit` with quota `conference_legs` (a merge takes one slot per live leg of the other call, all or nothing; the slot is released on failure, merge error and `removeParticipant`; the reconciler frees a slot whose leg is gone after 90 s). A workstation without an allocation row is not limited. The monthly AI budget (`aiBudgetMinor`) is enforced at admission and by the running budget watch (see [AI_INTEGRATION.md](AI_INTEGRATION.md)). `aiSessions`, `translationSessions` and `conferenceLegs` that are left out of an allocate request keep the current value (an explicit `0` means none). Every refused or failed admission gives its reservation back (a refused API call no longer leaks its channel), and allocation changes run on the application's serial chain so concurrent creates and deletes cannot skip the pool check. Known limits: internal calls are not counted against channels; per-DID limits count every call on the number: inbound calls to it and outbound calls presenting it as caller ID (API calls and calls dialled from a SIP phone alike); the pool check across workstations is exact within the one API process (single-server design) while each workstation's own limit is guarded in the database.

## 12. SIP endpoints

`/v1/integrations/bizenly/sip/endpoints` (scope `sip:endpoints`) is a facade over the voice accounts of a workstation: create, list, rotate, revoke. The workstation must be active; the presented number must be a DID assigned to that workstation with the caller-ID capability (`409 did_not_assigned` otherwise, `404` for another application's DID). The password appears **only** in the create and rotate response (idempotent replays show `sip.password: null`); tests confirm it is absent from audit rows, the event outbox, the change feed, the idempotency store and the stored documents. Revoke disables the account, replaces the password with one nobody receives, revokes the devices and is audited; an owner or workstation disable is never overwritten.

**DTMF mode.** `dtmfMode` (`rfc4733` default, `inband`, `info`, `auto`) can be sent on create (`POST sip/endpoints`, the voice-account routes and the owner SIP page) and is returned in the endpoint view (`BzSipEndpoint.dtmfMode`, always present). A WebRTC endpoint must use `rfc4733` (any other value answers `422 validation_failed`). Changing the mode of an existing account is a voice-account update (`/v1/voice-accounts/:id` or the owner page); it puts the account into `pending_apply` like a WebRTC change; the Bizenly facade has no update route of its own. An endpoint that never set a mode renders exactly as before. Nothing was checked against a real Asterisk or phone. The owner's applications VoiceAccounts form has no DTMF control.

Limits in the code, not hidden: there is no device association in the endpoint view; the registration state is read live from Asterisk and is `null` when ARI cannot be read; `sip.endpoint.registered` and `sip.endpoint.unregistered` are emitted by the `sip.presence` scheduler job from a 30-second poll of that live state, on real transitions only (the first observation after a controller restart and an unreadable ARI publish nothing; the state is in memory), each with a `sip_endpoint` change-feed row; `trunk.status.changed` is still not emitted; browser and mobile sessions use short-lived WebRTC tickets and TURN credentials from the common `/v1/webrtc/*` routes, never the master or trunk credentials.

## 13. WhatsApp SIP (official Meta calling only)

`/v1/integrations/bizenly/whatsapp-sip/*` (scope `meta:provision`): provision, list, verify, disconnect. It is a facade over the Meta connection model of release 0.8: a WABA ID, the Meta phone number ID and the business number are mapped to a workstation's tenant, the SIP side always uses the owner's `sip-meta` host over TLS, and the SIP password and Meta tokens live in the encrypted vault. Provisioning is idempotent per phone number. Verify re-checks the account against Meta and reports blockers computed live. Disconnect takes the account out of routing and disables the connection including the Meta calling status; **it never deletes the WABA or any messaging account**, and a repeat is a no-op. A suspended workstation has its WhatsApp routes switched off and restored on reactivation. Routing to an IVR flow, an AI agent or a voice account is the existing `PATCH /v1/integrations/meta/connections/:id/route` route.

What is not claimed: nothing Meta-specific beyond the existing adapter is invented. Calling eligibility, permissions and SIP details are whatever Meta's own API reports for that account at that moment. The facade's account view carries `sipHost`, `transport`, `mediaEncryption`, `callingStatus`, `callingEligibility`, `outboundEnabled`, `route`, `webhookVerifiedAt`, `lastCheckedAt` and `lastError` (additive fields). `whatsapp.sip.activated` is emitted on the transition to `active` (a Bizenly application only), and any owner-side change of the connection writes a `whatsapp_account` change-feed row. There is still no dedicated Bizenly WhatsApp wizard beyond the existing Meta one. Nothing was run against a real Meta account. See [META_WHATSAPP_SETUP.md](META_WHATSAPP_SETUP.md).

## 14. Incoming calls, decision deadlines and fallback

```text
Customer calls a DID or the WhatsApp number
  -> operator or Meta -> SIP server -> account identification (DID allocation -> application -> workstation -> voice account)
  -> original call session created (one session id for the whole life of the call)
  -> routing from configuration (DID route to IVR or AI, business hours, DID fallback, voice account in sip or claim mode)
  -> signed call.incoming webhook (and call.ringing with the ring data in claim mode)
  -> Bizenly identifies the business app and employee -> Bizenly sends the mobile push
  -> employee accepts -> Bizenly calls the answer route -> controller creates the media session (WebRTC or SIP)
  -> the original customer call is bridged -> call.* events, CDR, recording, transcript -> synchronised to Bizenly
```

Facts, from the code:

- A webhook never originates a duplicate customer call; the customer call is one session, whose id is the `callId` in every event.
- The controller **does not wait for Bizenly to decide the route.** Routing is preconfigured and the webhook is asynchronous. The "decision deadline" is the existing ring time: `ringTimeoutSec` of the voice account policy (default 30 s), `joinTimeoutSec` (20 s) after a claim, and the DID fallback rules (business hours, `after_sec`, on busy, on no answer, on offline; targets endpoint, voice account, IVR or reject). With fallback `sip` the voice account's SIP phone is rung for 30 s when no device claimed. A push that never arrived is not an error: the ring simply times out and the call follows the fallback or ends missed (`call.missed`).
- **Not built:** a synchronous application callback in which Bizenly returns the routing decision per call. The routing choices available are the preconfigured ones: IVR runtime, AI runtime, voice account (SIP or claim), direct extension and WebRTC agent.
- Simultaneous acceptance is resolved by an atomic claim: the first agent wins and the others receive `409`; the others get `call.ring_cancelled` (`answered_elsewhere`) so their devices stop ringing.
- A suspended workstation refuses inbound at the routing gate, and a DID in `release_pending`, `quarantined`, `released` or `retired` refuses new inbound calls (controlled runtime mode).

See [MOBILE_CALLING_INTEGRATION.md](MOBILE_CALLING_INTEGRATION.md) and [WEBHOOK_DOCUMENTATION.md](WEBHOOK_DOCUMENTATION.md). Webhooks registered by Bizenly through the API (needs the owner's entitlement) go through `POST /v1/integrations/bizenly/webhooks`; the signing secret is returned once.

## 15. Synchronization and field ownership

The controller is authoritative for infrastructure state, DID allocation, channel enforcement and in-use counters, call state, CDR and infrastructure usage. Bizenly is authoritative for the business data below. There is no last-write-wins.

| Field or resource | Authority | How it changes |
|---|---|---|
| Workstation `status`, `tenantId`, `agencyId`, `voiceAccountId`, version, timestamps | controller | lifecycle routes only; sending them answers `422 field_not_writable` |
| Workstation `displayName`, `agencyName`, `externalTenantId`, `subscriptionId`, `services`, `metadata`, default DIDs | Bizenly | `PATCH` with `expectedVersion` |
| Requested channel numbers | Bizenly asks, controller grants | within the entitlement; `capacity_exceeded` otherwise |
| DID allocation, `allocationStatus`, `providerStatus`, `operationalStatus`, health, in-use counters | controller | never accepted from Bizenly |
| Call state, CDR, recordings, usage records | controller | read only for Bizenly |
| Subscriptions, employees, customer pricing | Bizenly | not stored here |

**Initial full sync.** `GET sync/snapshot?resource=<type>` for each of the 7 resource types (`workstation`, `agency`, `did`, `channel_allocation`, `sip_endpoint`, `whatsapp_account`, `entitlements`), paging with `cursor`. Each page carries `snapshotCursor`, the change-feed position read **before** paging started. Then **incremental**: `GET sync/changes?cursor=<seq>`, ordered by sequence, until caught up, then again on every webhook or periodically. A cursor older than the 30-day retention answers `410 cursor_expired`: take a new snapshot. `GET sync/status` shows the stored cursor, lag and the stale indicator. Apply changes idempotently using the resource `version`: ignore a change whose version is not newer than the stored one.

**Reconciliation.** The controller reconciles itself hourly (and on the owner's button) by comparing derived truth: DID allocation status against allocations, committed channels and in-use counters against reservations, workstation rows against the mapping and tenants. It repairs drift by compare-and-set (audited, with a change row; also an open assignment-history row with no allocation, which it closes after re-checking in one transaction, counter `assignment_history_closed`, and the five channel counters) and only reports what it cannot safely repair (over-committed channels, a missing tenant). `POST sync/resync` (and the owner button) creates an operation, emits `integration.resync.requested` and reconciles inline. Failed syncs are in `integration_sync_logs`. SIP endpoint and WhatsApp account views are built from current state in the snapshot. Their change rows are written on create and revoke, on every voice-account update, credential rotation, enable, disable and delete, on workstation suspend, reactivate and decommission, on the DID release, transfer, replace and owner-release cleanups, on registration transitions and on owner-side WhatsApp connection changes. A deleted voice account does not get its own `delete` row (the feed publishes the remaining accounts of the tenant); a periodic snapshot read stays the safe way to notice it.

## 16. Failure handling

| Situation | Behaviour | Where to look |
|---|---|---|
| Bizenly is offline | webhook deliveries retry (up to 15 attempts, exponential backoff from 10 s, capped at 1 h), then dead-letter; calls are not held: routing is preconfigured and the ring timeout and fallback decide. Integration health becomes `degraded`, then `down` (`integration.degraded`, `integration.disconnected`) | Webhook Logs, Overview |
| The controller API is unavailable | Bizenly retries with the same `Idempotency-Key`; an operation that was accepted continues server side | `GET operations/:id` |
| A webhook fails or is delivered twice | at-least-once delivery; the consumer deduplicates by `eventId` and orders by resource `version`; manual redelivery by event id or for all dead deliveries since a time | `POST webhooks/:id/redeliver` |
| A workstation is suspended | section 7; outbound and inbound stop, nothing is deleted | workstation detail |
| A DID becomes invalid | section 10; events, affected workstation shown, replacement offered | Invalid DIDs |
| A DID release is interrupted | the job resumes on the next tick; each step re-checks state; the operation stays `running` or `waiting`, `failed` after the 4-hour wait with the DID kept `release_pending` | Operations |
| A channel limit is reached | the call is refused busy, `channel.limit.reached` is emitted | Channel Allocations |
| A telecom trunk is offline | DIDs become `unreachable` and `degraded`, not invalid; fallback routing applies | DID Inventory |
| Meta rejects provisioning | `whatsapp.sip.failed` on a verify that turns the state to error; blockers listed in the account view; nothing is deleted | WhatsApp SIP |
| An AI provider fails | circuit breakers and fallback providers of the AI runtime; `ai.session.failed` | [AI_INTEGRATION.md](AI_INTEGRATION.md) |
| A mobile notification is delayed or lost | the ring window decides; `call.ring_cancelled` or `call.missed` follow; Bizenly owns push delivery | [MOBILE_CALLING_INTEGRATION.md](MOBILE_CALLING_INTEGRATION.md) |
| Several agents accept at once | the atomic claim lets one win | `call.claimed` |
| An API credential expires or is rotated | rotation keeps the old credential for `overlapHours` (0 to 168), then revokes it; an expired token answers `401 invalid_token` and Bizenly fetches a new one | API Credentials |
| A synchronization conflict | `409 version_conflict` on a write; on reads the higher version wins and the controller's value is authoritative for controller-owned fields | Synchronization |

A route that answers `202` returns an **operation**; it becomes `succeeded` only when the authoritative work has really finished (`GET operations/:id`; states `pending`, `running`, `waiting`, `succeeded`, `failed`, `cancelled`, with the steps). The SDK has `operations.wait`.

## 17. Documentation portal, package and prompt generator

- **Portal** (public, contract-only, no account data, no secrets): `https://<api-host>/docs/bizenly` with the pages index, quick-start, authentication, app-settings, workstations, did-management, channels, sip-endpoints, ivr, ai-calling, translation, whatsapp-sip, incoming-calls, mobile-calling, call-control, webhooks, sync, internal-app-communication, billing-usage, security, errors, troubleshooting, changelog and migration. It is generated from the live route registry, scopes, error codes, webhook events and rate-limit constants, so it cannot drift from the code. Client-side search and copy buttons, a per-response CSP nonce, no external assets. The owner can put HTTP Basic auth in front (`docsAccess: basic`, user `bizenly-docs`, generated password shown once, only a scrypt hash is stored). The URLs are routes of this server; they exist after deployment and must be checked on the real host. The portal mode is global: if any Bizenly application is set to `basic`, the whole portal requires Basic auth.
- **Package** (panel, **Download Integration Package**, or `GET /admin/v1/bizenly/:appId/package.zip`): the 13 `BIZENLY_*.md` guides, `openapi.json`, `openapi.yaml`, a Postman collection and example environment, and `bizenly-integration-config.example.json`. Placeholders only, never real secrets, SIP passwords, private keys or customer data. Each download is audited.
- **Prompt generator** (**Generate Bizenly Integration Prompt**): `BIZENLY_CLAUDE_IMPLEMENTATION_PROMPT.md`, a 15-step prompt for a separate coding session inside the Bizenly repository, built from the live contract; every route it names exists in the route registry (a test checks the pages and the prompt against the registry).

The public portal pages use `https://sip-api.betazeninfotech.com` as the documented base URL; replace it with your own API host. The package, the generated prompt and their zip, downloaded from the owner panel, use the API host of the active domain instead (an origin that is not plain https falls back to the default). The portal itself rate-limits failed Basic-auth attempts per client (an IPv6 /64 counts as one source, the failure table is capped) and verifies the password without blocking the event loop.

## 18. Security

See [SECURITY.md](SECURITY.md) section 17 for the controls in detail. In short: scoped machine credentials (OAuth 2.0 client credentials), short-lived tokens (owner-set lifetime), credential rotation with overlap, per-application IP allow-list enforced at token issue and on every request, rate limits, idempotency, workstation and agency ownership checked on every request, signed webhooks with timestamp and replay protection, SSRF-safe webhook URLs plus an owner host allow-list for API-registered webhooks, an API request log without bodies, an append-only audit, and the owner-only, step-up protected administration. Bizenly never receives root, SSH, trunk or operator credentials, AI provider secrets, or other applications' data.

## 19. Isolation rules

- The workstation and agency always come from the authenticated mapping. A `workstationId` in a request body is only accepted if it is in the mapping. Ownership is never inferred from a workstation ID alone.
- Another application's resource is always `404`, never `403`, so existence is not revealed.
- Bizenly storefront and CMS hostnames, and their isolation, are unchanged by this server.
- Agent phones and browsers get short-lived call sessions, which Bizenly requests on their behalf. They never get the client secret.
- Previous holders' call history and recordings are never visible to the next holder of a DID.

## 20. SDKs and examples

`sdk/typescript` (`@betazen/sip-sdk`, no dependencies) and `sdk/dart` (`betazen_sip`) wrap token handling, idempotency keys, retries, webhook verification and the event stream; since 0.9.0 they also wrap the Bizenly namespace (`client.bizenly.*`), call control, recordings, IVR, AI, billing and Meta, plus `operations.wait`, `syncOnce` and `syncLoop`. The wrapper types are local interfaces mirroring the contract (open, so new server fields do not break a build). Examples: `examples/bizenly-backend-ts/` (token cache, raw-body signature verification, provisioning, sync loop, the answer, reject and WebRTC endpoints a mobile app calls) and `examples/bizenly-flutter/` (push payload parsing, duplicate suppression, answer and reject through the Bizenly backend; the device never holds the client secret). The Flutter example imports the `http` package, which is not part of the SDK, and was not analysed here. Server-side only: never ship the client secret in the storefront, the CMS or the Flutter app. This repository has no Flutter app (the app is built in Bizenly).

## 21. Route reference of the Bizenly namespace

All paths are under `/v1/integrations/bizenly`. `W` = workstation id (Bizenly's), other `:id` = uuid.

| Method and path | Scope | Notes |
|---|---|---|
| `GET capabilities`, `GET health`, `GET resources`, `GET entitlements`, `GET agencies` | `integration:read` | |
| `POST workstations` | `workstations:manage` | 201; idempotent |
| `GET workstations`, `GET workstations/W`, `GET workstations/W/resources` | `integration:read` | |
| `PATCH workstations/W` | `workstations:manage` | `expectedVersion` |
| `POST workstations/W/suspend`, `/reactivate`, `/archive` | `workstations:manage` | idempotent |
| `POST workstations/W/decommission` | `workstations:manage` | 202 operation |
| `GET workstations/W/usage`, `GET workstations/W/channels` | `usage:read` | |
| `PATCH workstations/W/channels` | `channels:manage` | |
| `GET workstations/W/dids` | `numbers:read` | |
| `GET dids`, `dids/available`, `dids/invalid`, `dids/:id`, `dids/:id/history`, `dids/:id/replacement-candidates` | `numbers:read` | |
| `GET dids/:id/usage` | `usage:read` | call counts, talk seconds and accrued rental of one number |
| `POST dids/reserve`, `dids/reservations/:id/cancel`, `dids/assign`, `dids/bulk-assign` | `numbers:manage` | |
| `POST dids/:id/release`, `/transfer`, `/replace`, `/verify` | `numbers:manage` | release and replace are 202 |
| `POST channels/allocate`, `channels/release` | `channels:manage` | |
| `GET channels/usage`, `GET usage` | `usage:read` | usage report |
| `POST sip/endpoints`, `GET sip/endpoints`, `POST sip/endpoints/:id/rotate`, `/revoke` | `sip:endpoints` | |
| `POST whatsapp-sip/provision`, `GET whatsapp-sip/accounts`, `POST whatsapp-sip/:id/verify`, `/disconnect` | `meta:provision` | |
| `POST webhooks`, `GET webhooks`, `POST webhooks/:id/test`, `GET webhooks/:id/deliveries`, `POST webhooks/:id/redeliver`, `POST webhooks/:id/disable` | `webhooks:manage` | create is not idempotent (the secret is shown once) |
| `GET sync/snapshot`, `sync/changes`, `sync/status` | `integration:read` | |
| `POST sync/resync` | `workstations:manage` | a write (operation, webhook event, reconciliation) |
| `GET operations`, `GET operations/:id` | `integration:read` | |

## 22. Panel pages

**Integrations, Bizenly integration** has the 25 sections of the spec plus **Operations**: Overview, Setup Wizard, API Credentials, Permissions, Webhooks, Agencies, Workstations, Voice Accounts, DID Inventory, DID Assignments, Invalid DIDs, Released DIDs, Channel Allocations, SIP Endpoints, IVR Integration, AI Integration, WhatsApp SIP, Live Calls, Usage & Billing, Synchronization, API Logs, Webhook Logs, Operations, Documentation, Download Integration Package, Generate Bizenly Integration Prompt. Every page reads real data from `/admin/v1/bizenly/:appId/...` (owner session, step-up on sensitive writes, audit); Live Calls and WhatsApp SIP list only this application's calls and connections (the Live Calls control buttons act only on calls of that list; the owner-wide `/calls/:id/*` and `/meta/connections/:id` routes they call have no per-application check of their own, which is acceptable only because the panel is owner-only). The Playwright specs for these pages exist and were run on chromium locally (10 passed, 2 failed on defects that were then fixed; not yet re-run since); they need an enrolled owner and are skipped without credentials, and the other browsers were not run.

## 23. What is not available yet

| Item | Reason |
|---|---|
| Push notification delivery and the native call screens | Bizenly owns device tokens and push; this server offers events, the claim and WebRTC session routes, and optional direct push that needs the owner's Firebase and Apple credentials |
| A real Bizenly backend or mobile app | not part of this repository; no Bizenly endpoints or credentials exist |
| Synchronous per-call routing callback | not built (section 14) |
| `trunk.status.changed` event | trunk identity and state are not exposed to applications |
| Typed per-event payload schemas | payloads are built at the emit sites; the docs list the keys of each event, not field types |
| Audio playback into a human call | `capability_not_supported`; no safe runtime command |
| Documentation portal mode per application | the mode is global |
| Counting internal calls against channels; inbound capacity in direct runtime mode | not built |
| Channel recurring charges in the rater | usage report `channels.channelDays` follows `channel_allocation_history` (periods written with every allocate / resize / release; basis `allocation_history`); allocations that predate the history are held for the whole range; not yet billed by the rater |
| Live verification of anything in this document | needs a real Bizenly, a real Meta account and a real trunk |

### Webhook self-service rules (0.9.0 review fixes)

- `POST webhooks/:id/test` answers `202 { ok: true, queued: 1, eventId, delivered, httpStatus }`. `ok: true` only means the test was attempted; `delivered` (and `httpStatus`) say whether the synchronous delivery got a 2xx answer. An endpoint that answered 500 shows `delivered: false`.
- The owner's `webhookAllowedHosts` list and the `webhookSelfService` switch apply for the whole life of an endpoint registered through this namespace, not only when it is created. When the owner removes a host or turns self-service off, the scheduler disables the affected endpoints within a minute (audit `integration.webhook.disabled_policy`), and `test` / `redeliver` on such an endpoint answer `403 webhook_host_not_allowed`. Endpoints the owner created in the panel are not touched.
- `whatsapp.sip.activated` is published when the owner activates the connection, together with a `whatsapp_account` change-feed row for every owner-side change (calling enabled, disabled, route, check results).
- `sip.endpoint.registered` / `sip.endpoint.unregistered` are published on real registration transitions seen in Asterisk (30-second poll); `billing.adjusted` on an owner adjustment of the price side.
- Workstation channel allocations: `aiSessions`, `translationSessions` and `conferenceLegs` left out of a PUT/PATCH keep the current value; on a new allocation they start as `null`, which means the workstation sets no limit of its own (exactly as before it had an allocation); send `null` to remove a limit. An explicit `0` means none allowed. The application totals bound the sum of the explicit limits only.

### Review fixes of 0.9.0 (what behaves differently from the first draft)

A review round after the first implementation fixed these points. They are in the code and covered by targeted specs; nothing here was run against a real Bizenly, Meta account, trunk or phone.

- **An application cannot undo an owner suspension.** `suspend` and `archive` store who did it (`suspended_by`, owner, application or system). An application that calls `reactivate` on a workstation suspended or archived by the owner (or by the system) gets `403 suspended_by_owner`. An owner repeating a suspension takes it over; an owner or system suspension is never weakened to an application one. Rows created before 0.9.0 have no marker and stay reactivatable. Suspend, reactivate and decommission also drop the inbound gate cache at once.
- **The mapping and the tenant stay in step.** When the mapping sync suspends a workstation whose tenant was active, it records `mapping_disabled_tenant` and restores exactly that tenant when the workstation returns to the mapping (a tenant the owner disabled for another reason is left alone). The owner's tenant enable or disable in Applications now moves the workstation row too (`409 tenant_not_mapped` when it is no longer in the mapping), so the reconciler no longer undoes it.
- **Lowering the token lifetime shortens tokens already issued.** `updateSecurity` caps every outstanding token of the application at the new lifetime.
- **Recordings need a bound token when binding is required.** `GET /v1/recordings`, `GET /v1/recordings/:id` and the access-link route no longer allow unbound tokens when the application requires binding; the handler filters by the binding. Voice-account tokens are refused on 17 workstation-wide Bizenly read routes. A mandatory recording (started by policy, or owner policy mode `always`) cannot be paused or stopped by an application (`409 conflict`, audited as denied). Recording playback streams are counted per token and per grant, with a 30-minute total limit for application streams.
- **Idempotency keys are per token binding.** The binding is part of the request hash, so a differently bound token reusing a key gets `422 idempotency_key_reused` and never another binding's stored response.
- **`POST sync/resync` needs `workstations:manage`** (it is a write: operation, webhook event, reconciliation), not only `integration:read`.
- **No information leak on DIDs.** Reserving or assigning by number answers `404` for a number another application holds or that is not visible; `409` details are only given for numbers the application may see.
- **A disabled application stops its IVR- and AI-routed numbers** (they kept starting their flow before); enabling restores them.
- **Release and replace.** See sections 9 and 10: owner release in the panel runs the workflow; owner release supersedes an open job; stale jobs cannot act on the next holder; failed jobs of a previous holder are cancelled; transfer counts live calls both ways; `ownerAssign` refuses disabled or non-active numbers; the replacement compensates.
- **Webhook self-service.** The host policy is re-checked for the life of the endpoint (the `webhooks.policy` scheduler job, every minute). The scheduler's `stop` waits at most 2 seconds for running jobs, so a shutdown is not blocked.
- **Channel recurring usage** follows the new append-only `channel_allocation_history` collection (basis `allocation_history`, was `current_allocation`); a released workstation still shows its past days.
- **Migration 0018 tolerates a running 0.8.5 API** during the upgrade: a final sweep resets DIDs left `assigned` without an allocation and closes migration history rows without an allocation.
- **Documentation portal and package.** The Basic-auth limiter is keyed per /64, the failure table is capped, verification is asynchronous; the installer's nginx `location /v1/` writes its access log without the query string (so a recording token in `?t=` is not logged); the prompt generator throws if it names an event or error code that is not in the registries.
- **Not fixed by design:** typed per-event payload schemas (payloads are built at the emit sites; the docs list the keys per event), and the owner-wide call and Meta connection routes the panel uses (section 22).
