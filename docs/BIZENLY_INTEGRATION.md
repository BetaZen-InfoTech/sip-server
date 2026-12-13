# Bizenly integration

Bizenly is an independent application. It uses this server as a client of the `/v1` API: it never
receives trunk credentials, server access or the owner's admin session.

## Register

1. Admin panel → **Applications** → New application → kind **Bizenly**.
2. Mapping:
   - **Bizenly application ID** (required): the Bizenly installation that will call this server.
   - **Agency ID**: set it when the installation is agency-scoped.
   - **Workstation IDs**: the workstations allowed to use voice. Leave it empty to allow none.
   - **Backend URL** (optional, https): where Bizenly's backend runs, for reference.
3. Scopes: the defaults for Bizenly are `tenants:read calls:read calls:write calls:control
   numbers:read recordings:read sip:endpoints usage:read events:read`. Remove what is not needed.
   Applications created before release 0.6.0 keep their old scopes: add `tenants:read` and
   `events:read` in the panel if the application needs them.
4. **Create credential** (needs a fresh verification). Store `client_id` and `client_secret` in
   Bizenly's server environment, for example `BETAZEN_CLIENT_ID` and `BETAZEN_CLIENT_SECRET`. Never put
   them in the storefront, the CMS or the mobile app.
5. **Webhooks** → add `https://<bizenly-backend>/integrations/betazen/webhook` with the call events.
   Store the signing secret as `BETAZEN_WEBHOOK_SECRET` and press **Send test**.
6. **Activate**.

## In Bizenly's backend

```js
// token (cache it until shortly before expiry)
const r = await fetch(`${BETAZEN_URL}/v1/auth/token`, {
  method: 'POST',
  headers: { Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'),
             'Content-Type': 'application/x-www-form-urlencoded' },
  body: 'grant_type=client_credentials',
});
const { access_token } = await r.json();
// verify the setup
await fetch(`${BETAZEN_URL}/v1/me`, { headers: { Authorization: `Bearer ${access_token}` } });
```

`GET /v1/me` returns the mapping the owner configured. Bizenly can use it to confirm that it is
talking to the right server with the right identity.

## Tenants, voice accounts and numbers (release 0.6.0)

Bizenly's unit of voice isolation is the **workstation**. Each workstation is a **tenant**:

| Bizenly | This server |
|---|---|
| Agency | `agencyId` in the mapping, and on the tenant |
| Workstation | Tenant. `external_ref` = the workstation ID, which must be listed in the mapping's workstation IDs |
| Employee or voice account | Voice account (a SIP login owned by the application, inside one tenant) |

Only the owner creates tenants (Applications → Tenants; **Import from mapping** creates one per mapped workstation). If a workstation later leaves the mapping, its tenant becomes unusable: every `/v1` call on it answers `403 tenant_not_mapped`. This is checked on every request.

Owner setup, once, in Applications → **Policy & quotas**: maximum voice accounts, maximum concurrent calls, calls per minute, the extension range (the **Suggest free range** button finds one that does not overlap another application), whether outbound calling is allowed and which prefixes. The defaults allow nothing. Then Applications → **Numbers**: allocate the numbers Bizenly may use.

### Provision a voice account

```js
const r = await fetch(`${BETAZEN_URL}/v1/voice-accounts`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json',
             'Idempotency-Key': crypto.randomUUID() },
  body: JSON.stringify({ tenantId, displayName: 'Asha (agent)', externalRef: bizenlyVoiceAccountId }),
});
// 201 { voiceAccount: { id, state: 'pending_apply', … }, sip: { username, password, domain, port }, notice }
```

- Store `sip.password` straight away: it is shown once. If a response was lost, rotate (`POST /v1/voice-accounts/:id/rotate`).
- The account is **`pending_apply`** until the owner applies the SIP configuration (SIP page, or the owner's opt-in auto-apply, about 30 seconds). Bizenly should poll `GET /v1/voice-accounts/:id` or wait for the first call to succeed. Do not tell an agent the account is ready before `state` is `active`.
- A phone registers only from a network the owner has allowed under SIP → SIP access networks (Phone networks).

### Start a call and follow it

```js
// 202 { callId, status: 'originating' }: the agent's phone rings, then the customer is dialled
await fetch(`${BETAZEN_URL}/v1/calls`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
  body: JSON.stringify({ voiceAccountId, destination: '+919876543210', metadata: { crmLeadId: '42' } }),
});
```

Follow it with `call.*` webhooks, the `/v1/events` WebSocket (resume with `cursor`), or `GET /v1/calls/:id`. `POST /v1/calls/:id/hangup` ends it. Every id Bizenly sends must belong to its own application; anything else is a 404.

### SDKs

`sdk/typescript` (`@betazen/sip-sdk`, no dependencies) and `sdk/dart` (`betazen_sip`) wrap the token handling, idempotency keys, retries, webhook verification and the event stream. Server-side only: never ship the client secret in the storefront, the CMS or the Flutter app.

## Agencies, workstations, storefronts and token binding (release 0.8)

The owner controls the mapping in Applications → the application → **Bizenly** tab. It now has structured parts, all validated:

| Mapping part | Meaning |
|---|---|
| `agencies[]` | Each agency with its workstation IDs. A workstation appears once across the whole mapping |
| `storefronts[]` | Storefront hostname → one mapped workstation (lowercase FQDN, unique) |
| `agencyId` + `workstationIds` | The release 0.6 form. Still valid and shown read-only; the owner can move it into `agencies` with one button |

Every tenant valid in 0.7 stays valid. Tenants and voice accounts carry `agency_id` and `workstation_id` (copied at creation, immutable).

**Token binding.** `POST /v1/auth/token` accepts `workstation_id`, `agency_id`, `tenant_id`, `voice_account_id` and `storefront_host`
(a storefront host is resolved to its workstation through the mapping). The binding is stored on the token and **re-validated on every
request** against the live mapping and the database. A token bound to workstation W1 gets `403 binding_mismatch` on any resource of W2 or
of another agency; an agency-bound token reaches only the workstations of that agency; a voice-account-bound token cannot use management
routes; list routes return only the bound rows; the WebSocket stream delivers only events of the bound tenants. Removing a workstation
from the mapping makes the next request fail with `403 tenant_not_mapped`. A route that has no binding rule is refused for bound tokens.

```js
const r = await fetch(`${BETAZEN_URL}/v1/auth/token`, { method: 'POST',
  headers: { Authorization: 'Basic ' + basic, 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'client_credentials', workstation_id: 'ws-a1' }) });
// { access_token, expires_in, binding: { agencyId, workstationId, tenantId, voiceAccountId } }
```

Profile (Bizenly tab): **require token binding** (recommended `workstation`: unbound tokens are then refused on resource routes but may call
`/v1/me`, `GET /v1/tenants`, usage), allow Bizenly to create the tenant of a mapped workstation itself
(`POST /v1/bizenly/workstations/:id/provision`, scope `tenants:provision`), default incoming mode (SIP or claim), and a limit of voice
accounts per workstation. The **binding tester** shows what a token with given parameters would be bound to, without issuing one.

Bizenly routes: `GET /v1/bizenly/workstations`, `POST /v1/bizenly/workstations/:workstationId/provision`,
`GET /v1/bizenly/storefronts/resolve?host=`. See [API_DOCUMENTATION.md](API_DOCUMENTATION.md).

**WhatsApp calling for a Bizenly workstation.** A Bizenly application can own Meta connections: the owner (or Bizenly with
`meta:provision`) creates a connection for the workstation's tenant, see [META_WHATSAPP_SETUP.md](META_WHATSAPP_SETUP.md). A
workstation-bound token only sees and uses its own workstation's connection.

Status: IMPLEMENTED with automated isolation tests (two agencies, two workstations). No real Bizenly backend or credentials exist, so
the integration is proven with the SDKs and tests only; nothing is VERIFIED against Bizenly.

## Isolation rules

- The workstation and agency always come from the authenticated mapping. A `workstationId` in a
  request body is only accepted if it is in the mapping. Ownership is never inferred from a
  workstation ID alone.
- Bizenly storefront and CMS hostnames, and their isolation, are unchanged by this server.
- Agent phones and browsers get short-lived call sessions, which Bizenly requests on their behalf.
  They never get the client secret.

## Incoming call flow

Customer call, operator, SIP server, account identification, routing, **webhook** (done in 0.6.0), then Bizenly's backend, mobile push, the native incoming-call screen, the agent accepts, an authorised WebRTC/SIP connection, audio bridge, CDR and recording.

| Step | Status |
|---|---|
| Operator to SIP server, number allocated to the application, routing to the voice account | Available in 0.6.0 (the number must be routed to a voice account of Bizenly) |
| Signed `call.incoming` webhook and WebSocket event with retries, dead letters and replay | Implemented and tested in 0.6.0 |
| Push notification (FCM, APNs PushKit) and native call screen | **Phase 9, not available yet** |
| Answer/reject (`/v1/calls/:id/answer`, atomic first-agent-wins) and WebRTC session for the agent's device | **Phase 9, not available yet** (those routes return 404 today) |
| Bizenly's own backend and mobile app | Not part of this repository. No Bizenly credentials or endpoints have been provided, so the integration is proven with the SDKs and a local receiver only |

See [WEBHOOK_DOCUMENTATION.md](WEBHOOK_DOCUMENTATION.md) and [API_DOCUMENTATION.md](API_DOCUMENTATION.md).
