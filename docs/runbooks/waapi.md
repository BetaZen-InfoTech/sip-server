# WAapi integration

Status: IMPLEMENTED (documentation written from the code). The official Meta WhatsApp calling path has not been run against a real Meta account and WAapi has no backend here: live WhatsApp calls are BLOCKED. Details: [WAAPI_INTEGRATION.md](../WAAPI_INTEGRATION.md) and [Meta WhatsApp Business Calling](meta-whatsapp.md).

## Purpose

Connect WAapi as a client of this server, and be clear about which WhatsApp connections can call.

## The one rule

- A number on the **official WhatsApp Business Platform (Cloud API)** can use WhatsApp calling through this server (Meta SIP mode).
- A **QR-linked** WhatsApp session cannot place or receive WhatsApp calls through this server. The panel and the API say so (`not_supported_for_qr_sessions`, and `409 qr_session_not_supported` on Meta routes). A QR application can still get ordinary SIP voice accounts; that is plain SIP calling, not WhatsApp calling.

## Prerequisites

- WAapi's account id, and for an official number the WABA id and the phone number id.
- For WhatsApp calling: an eligible Meta business account, a registered number, a Live Meta app and the other inputs listed in [Meta WhatsApp Business Calling](meta-whatsapp.md). These come from Meta; the panel cannot create them.
- A public HTTPS webhook URL on WAapi's backend.

## Where it runs

Panel pages: Applications (kind WAapi), WhatsApp calling. WAapi's backend holds its credentials.

## Steps

1. **Register** (Applications, New application, kind WAapi). Mapping: WAapi account id and the connection type (`official_cloud_api` or `qr_session`). The official type needs the WABA id and the phone number id.
2. **Scopes.** Defaults: `calls:read calls:write calls:control numbers:read sip:endpoints meta:provision usage:read tenants:read events:read webrtc:session devices:write whatsapp:permissions`.
3. **Create the credential** (step-up), store it in WAapi's backend, add the webhook, press Send test, Activate.
4. **Tenants and numbers.** A tenant is one WAapi account or one official phone number. Create it (Tenants tab, Import from mapping), set quotas and allocate numbers as for Bizenly ([Bizenly runbook](bizenly.md)).
5. **Check the status.** WAapi calls `GET /v1/waapi/status`; it returns the connection type, whether WhatsApp calling is `available`, `not_configured` or `not_supported_for_qr_sessions`, and a fixed notice for QR sessions.
6. **Connect the official number** (either way ends in the same owner-controlled connection): you, in WhatsApp calling, Connect a number and pick the WAapi application; or WAapi's backend calls `POST /v1/integrations/meta/connections` (scope `meta:provision`), which creates a **pending** connection and lists `ownerActionsRequired`. WAapi never receives the SIP password, the access token or any server access.
7. **Finish the Meta side** with the wizard in WhatsApp calling (credentials, verify token and webhook, SIP settings, TLS, permission, test); every Meta-side step is yours.
8. **Permissions and calls.** For business-initiated calls WAapi requests the user's call permission (`POST /v1/integrations/meta/connections/:id/permission-requests`, scope `whatsapp:permissions`), then `POST /v1/whatsapp/calls` (scope `calls:write`). The server re-checks Meta's permission rules and country limits on every call.

## Expected result

Status `available` for an official number whose connection is tested or active; `not_supported_for_qr_sessions` for QR sessions; a call permission request is accepted or refused by Meta with the reason shown.

## Validation

WhatsApp calling > the connection's tabs and checks, Applications > WAapi tab (status), Deliveries tab for webhooks.

## Common errors

| Error | What to do |
|---|---|
| `409 qr_session_not_supported` | The application is a QR session. Register an official Cloud API number or use plain SIP voice accounts. |
| `meta_not_ready` | The connection is not active or outbound is not enabled; finish the wizard. On the webhook relay (409) or as Meta's webhook answering 503 it means the connection's app secret is not stored: enter it under WhatsApp calling > the connection. |
| `whatsapp_permission_required` | The user has not granted call permission yet; request it and wait. |
| `business_initiated_unavailable` | Meta does not offer business-initiated calls for that business number or country. |
| 403 `binding_required` | The profile requires token binding; issue the token bound to the tenant. |

## Rollback

Disconnect the number in WhatsApp calling (the trunk is removed from the next apply), disable the application, or revoke its credential.

## Evidence to export

The connection's check results, the call permission records, the webhook deliveries and the CDR. Secrets are never included.
