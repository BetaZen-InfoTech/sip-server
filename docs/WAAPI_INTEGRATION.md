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
- **WAapi's backend**: `POST /v1/integrations/meta/provision` (scope `meta:provision`) creates the pending connection. The response lists
  what the owner still has to do (`ownerActionsRequired`); WAapi never receives the SIP password, the access token or server access.

`GET /v1/waapi/status` returns the connection type, whether WhatsApp calling is available, the connection and the notice. WAapi can request
user call permissions (`POST .../permission-requests`, scope `whatsapp:permissions`), set the routing of incoming WhatsApp calls
(`numbers:route`) and start business-initiated calls (`POST /v1/integrations/meta/calls`, scope `calls:write`); this server enforces
Meta's permission rules and country limits on every call.

## Tenants and voice accounts

A WAapi **tenant** is one WAapi account or one official phone number (`external_ref` equals the `phoneNumberId` for official numbers with
one set, otherwise the `waapiAccountId`). The owner creates tenants (Import from mapping), sets Policy & quotas and allocates numbers as for
Bizenly ([BIZENLY_INTEGRATION.md](BIZENLY_INTEGRATION.md)). A tenant built on a QR session gets ordinary SIP voice accounts: that is plain
SIP calling, **not** WhatsApp calling.

## Status

| Part | Status |
|---|---|
| Tenants, voice accounts, numbers, quotas, originate, webhooks, WebSocket, SDKs | IMPLEMENTED, tested (0.6.0) |
| Official/QR distinction, `waapi/status`, Meta provisioning, QR refusals | IMPLEMENTED, automated tests written |
| WhatsApp calling on a real official number | **BLOCKED** (no Meta account or WAapi credentials available) |
| WAapi's own backend | No credentials or endpoints exist; nothing was run against a real WAapi |
