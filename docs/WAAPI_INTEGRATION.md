# WAapi integration

WAapi uses this server as an API client, in the same way as Bizenly (see [API_DOCUMENTATION.md](API_DOCUMENTATION.md)).

## Two kinds of WhatsApp connection: only one can call

| Connection | What it is | Calls through this server |
|---|---|---|
| **QR session** | A WhatsApp account linked by scanning a QR code (a web/multi-device session) | **No.** Messaging only. There is no official calling interface and no unofficial protocol is implemented here. |
| **Official Cloud API** | A number registered on the WhatsApp Business Platform (WABA + phone number ID) | **Yes**, through WhatsApp Business Calling over SIP: [META_WHATSAPP_SETUP.md](META_WHATSAPP_SETUP.md). |

The fixed notice shown in the panel and returned by the API for QR sessions: "QR-linked WhatsApp sessions cannot place or receive WhatsApp
calls through this server. WhatsApp calling needs a number on the official WhatsApp Business Platform (Cloud API)." Meta routes answer
`409 qr_session_not_supported` for QR applications; the wizard lists them as not selectable.

## Register

1. Applications → New application → kind **WAapi**.
2. Mapping: **WAapi account ID** and **connection type**. For an official number also enter the **WABA ID** and the **phone number ID**.
3. Default scopes for new applications: `tenants:read calls:read calls:write calls:control numbers:read sip:endpoints meta:provision
   whatsapp:permissions usage:read events:read`. Existing applications keep their scopes.
4. Create a credential and store it in WAapi's backend configuration. Add a webhook, send a test, then activate.

## Calling on an official number

Two ways to connect the number, both ending in the same owner-controlled connection:

- **Owner**: WhatsApp calling → Connect a number, choose the WAapi application (connection type official). The WAapi tab of the
  application shows the status (`available`, `not_configured`, or `not_supported_for_qr_sessions`).
- **WAapi's backend**: `POST /v1/integrations/meta/connections` (scope `meta:provision`) creates the pending connection. The response lists
  what the owner still has to do (`ownerActionsRequired`); WAapi never receives the SIP password, the access token or server access.

`GET /v1/waapi/status` returns the connection type, whether WhatsApp calling is available, the connection and the notice. WAapi can request
user call permissions (`POST .../permission-requests`, scope `whatsapp:permissions`), set the routing of incoming WhatsApp calls
(`numbers:route`) and start business-initiated calls (`POST /v1/whatsapp/calls`, scope `calls:write`); this server enforces
Meta's permission rules and country limits on every call.

## Tenants and voice accounts

A WAapi **tenant** is one WAapi account or one official phone number (`external_ref` equals the `phoneNumberId` for official numbers with
one set, otherwise the `waapiAccountId`). The owner creates tenants (Import from mapping), sets Policy & quotas and allocates numbers as for
Bizenly ([BIZENLY_INTEGRATION.md](BIZENLY_INTEGRATION.md)). A tenant built on a QR session gets ordinary SIP voice accounts: that is plain
SIP calling, **not** WhatsApp calling.

## Routes WAapi uses (from the route contract)

| Operation | Route | Scope | Notes |
|---|---|---|---|
| `waapiStatus` | `GET /v1/waapi/status` | `tenants:read` | Returns `waapiAccountId`, `connectionType`, `whatsappCalling` (`available`, `not_configured`, `not_supported_for_qr_sessions`), the application's Meta connection (or null) and the fixed notice. Allowed with an unbound token; the answer is filtered to the token's binding |
| `provisionMeta` | `POST /v1/integrations/meta/connections` | `meta:provision` | Creates (or returns, per phone number id) the connection and its SIP trunk in the **pending** state, with `ownerActionsRequired`. A QR application gets `409 qr_session_not_supported` |
| `listMetaConnections`, `getMetaConnection` | `GET /v1/integrations/meta/connections[/:id]` | `meta:provision` | Only the application's own connections |
| `setMetaRoute` | `PATCH /v1/integrations/meta/connections/:id/route` | `numbers:route` | Where incoming WhatsApp calls go (voice account, IVR flow, AI agent). WAapi's default scopes do not include `numbers:route`; the owner adds it |
| `requestCallPermission`, `getCallPermission` | `POST .../connections/:id/permission-requests`, `GET .../connections/:id/permissions/:waId` | `whatsapp:permissions` | Meta's user call permission |
| `createWhatsAppCall` | `POST /v1/whatsapp/calls` | `calls:write` | Business-initiated call, 202, idempotent. Errors include `meta_not_ready`, `business_initiated_unavailable`, `whatsapp_permission_required`, `call_rate_limited`, `opted_out`, `voice_account_not_ready` |
| `relayMetaWebhook` | `POST /v1/integrations/meta/webhook-relay` | `meta:provision` | For a WAapi that already receives Meta's webhook: forward the raw body and the `X-Hub-Signature-256` header (exact UTF-8 text, see [META_WHATSAPP_SETUP.md](META_WHATSAPP_SETUP.md)) |

Application profile: a WAapi application has only a free-text `notes` profile (Applications, WAapi tab). Whether a token must be bound is the application's binding rule ([BIZENLY_INTEGRATION.md](BIZENLY_INTEGRATION.md) section on token binding); WAapi tokens are normally bound to the tenant of one account or one number.

## What WAapi never gets

The Meta access token, the app secret, the verify token, the Meta-generated SIP password, any trunk credential, the owner session and any server or agent access. Those stay in the secret vault and the owner's panel.

## Runbook and evidence

The step-by-step setup is [runbook: WAapi](runbooks/waapi.md). The connection checks and call permission records are in the panel (WhatsApp calling); webhook deliveries are in Applications, Deliveries.

## Status

| Part | Status |
|---|---|
| Tenants, voice accounts, numbers, quotas, originate, webhooks, WebSocket, SDKs | IMPLEMENTED, tested (0.6.0) |
| Official/QR distinction, `waapi/status`, Meta provisioning, QR refusals | IMPLEMENTED, automated tests written |
| WhatsApp calling on a real official number | **BLOCKED** (no Meta account or WAapi credentials available) |
| Meta webhook relay, connection lifecycle follow-ups (apply pending, binding of events) | IMPLEMENTED, targeted specs passed in the Phase 11 reports (`test/meta`, `test/apps/binding.spec.ts`) |
| WAapi's own backend | No credentials or endpoints exist; nothing was run against a real WAapi |

## Release 0.9.0: messaging stays separate from SIP calling

The Bizenly upgrade changes nothing for WAapi. Two rules apply to both Bizenly and WAapi, and the integration enforces them by design:

1. **WhatsApp messaging is not part of this server.** Messages, templates, chatbots and automation use WAapi's or Bizenly's own messaging providers and credentials. This server neither sends nor receives WhatsApp messages and stores no messaging API credential. SIP credentials (SIP username and password, the Meta SIP password in the vault) are not messaging credentials and must never be used as such.
2. **Only the official Meta path can carry a call.** The QR-linked WhatsApp session of a messaging connection cannot place or receive calls here. The facade `/v1/integrations/bizenly/whatsapp-sip/*` and the Meta routes of this document apply only to official WhatsApp Business Calling.

For post-call messaging, missed-call follow-up and approved automation the server only provides **hooks**: signed events (`call.missed`, `call.completed`, `call.rejected`, `summary.ready`, `transcript.ready`, `callback.requested`, `voicemail.ready`, and for WhatsApp calls the `whatsapp.sip.*` events) and the call data routes. The application decides whether and what to send through its own messaging provider.

The new namespace `/v1/integrations/bizenly/*` is for applications of kind `bizenly` only; WAapi applications keep the routes listed above (`422 app_not_eligible` otherwise). A WAapi application that needs workstation-level resource management has no equivalent namespace in 0.9.0. Status of the 0.9.0 additions for WAapi: none; nothing was run against a real WAapi installation.
