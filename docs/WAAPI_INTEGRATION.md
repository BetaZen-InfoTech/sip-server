# WAapi integration

WAapi uses this server as an API client, in the same way as Bizenly (see
[API_DOCUMENTATION.md](API_DOCUMENTATION.md)).

## Two kinds of WhatsApp connection: only one can call

| Connection | What it is | Calls through this server |
|---|---|---|
| **QR session** | A WhatsApp account linked by scanning a QR code (a web/multi-device session) | **No.** It is messaging only, and there is no official calling interface. |
| **Official Cloud API** | A number registered on the WhatsApp Business Platform (WABA + phone number ID) | **Yes**, through WhatsApp Business Calling with SIP. See [META_WHATSAPP_SETUP.md](META_WHATSAPP_SETUP.md). |

The admin panel records which one each WAapi account uses, and does not offer calling for QR
sessions.

## Register

1. Applications → New application → kind **WAapi**.
2. Mapping: **WAapi account ID** and **connection type**. For an official number also enter the
   **WABA ID** and the **phone number ID** (WhatsApp Manager → Phone numbers). Both are required for
   the official type.
3. Default scopes: `tenants:read calls:read calls:write calls:control numbers:read sip:endpoints
   meta:provision usage:read events:read`. Applications created before release 0.6.0 keep their
   old scopes; add `tenants:read` and `events:read` in the panel if needed.
4. Create a credential and store it in WAapi's backend configuration. Add a webhook to WAapi's
   backend, send a test, then activate.

## Calling on an official number

Also create a **WhatsApp Business Calling (Meta)** application for the number, or use the
`meta:provision` scope from WAapi once that endpoint exists. Then follow
[META_WHATSAPP_SETUP.md](META_WHATSAPP_SETUP.md). Meta's call permission rules apply to
business-initiated calls, and this server enforces them. Do not advertise outbound WhatsApp calling
until the number's permissions and the destination country are confirmed.

## Tenants, voice accounts and events (release 0.6.0)

A WAapi **tenant** is one WAapi account, or one official phone number:

| WAapi mapping | Tenant `external_ref` must equal |
|---|---|
| Official number with `phoneNumberId` set | the `phoneNumberId` |
| Otherwise | the `waapiAccountId` |

The owner creates tenants in Applications → Tenants (Import from mapping creates the one that matches the mapping), sets Policy & quotas and allocates numbers, exactly as described for Bizenly in [BIZENLY_INTEGRATION.md](BIZENLY_INTEGRATION.md). WAapi then uses the same `/v1` routes: voice accounts (SIP logins, `pending_apply` until the owner applies the SIP configuration), `POST /v1/calls`, call webhooks and the `/v1/events` WebSocket.

**QR-linked sessions cannot call.** The panel records the connection type, but a tenant built on a QR session gets SIP voice accounts like any other tenant; that is ordinary SIP calling, **not** WhatsApp calling. Calls over WhatsApp need the official Cloud API number and Meta's calling features.

## Status

| Part | Status |
|---|---|
| Tenants, voice accounts, numbers, quotas, originate, webhooks, WebSocket, SDKs for a WAapi backend | Implemented and tested in 0.6.0 |
| WhatsApp Business Calling through Meta (`/v1/integrations/meta/provision`, Meta SIP settings, call permissions) | **BLOCKED**: needs a Meta Business account, a WABA with calling enabled and the owner's approval. Phase 11; the route is not registered |
| WAapi's own backend | No credentials or endpoints have been provided, so nothing was run against a real WAapi |
