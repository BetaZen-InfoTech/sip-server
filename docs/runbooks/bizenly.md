# Bizenly integration

Status: IMPLEMENTED (documentation written from the code). Tested only against local fakes and isolation specs. No real Bizenly backend or credentials exist in this project, so a live Bizenly call is BLOCKED on Bizenly's own backend. Details: [BIZENLY_INTEGRATION.md](../BIZENLY_INTEGRATION.md).

## Purpose

Let the Bizenly backend use this server's voice service for its agencies and workstations, without ever giving Bizenly server access, trunk credentials or your admin session.

## Prerequisites

- A working trunk and at least one number ([first trunk and test call](sip-first-trunk-and-test-call.md) or a carrier runbook).
- The Bizenly installation id, and (if agency scoped) the agency id and the workstation ids that may use voice. These come from Bizenly; the panel does not guess them.
- A public HTTPS webhook URL on Bizenly's backend.
- A fresh verification (step-up) for creating credentials and webhooks.

## Where it runs

Panel page: Applications (tabs Overview, Tenants, Voice accounts, Numbers, Policy & quotas, Webhooks). Bizenly's own backend holds the credentials.

## Steps

1. **Register** (Applications, New application, kind Bizenly). Mapping: Bizenly application id (required), agency id, workstation ids (an empty list allows none), optional backend URL.
2. **Scopes.** Keep the defaults (`calls:read calls:write calls:control numbers:read recordings:read sip:endpoints usage:read tenants:read events:read webrtc:session devices:write tenants:provision`) and remove what Bizenly does not need.
3. **Create the credential.** `client_id` and `client_secret` are shown once. Bizenly stores them in its server environment only, never in the storefront, the CMS or a mobile app.
4. **Tenants.** One tenant per workstation: Tenants tab, Import from mapping (or Bizenly calls `POST /v1/bizenly/workstations/:workstationId/provision`, scope `tenants:provision`, for a workstation you mapped).
5. **Numbers and quotas.** Allocate numbers to the application and, if wanted, to one tenant (Numbers tab); set maximum concurrent calls and calls per second in Policy & quotas. The application's own limits apply on top of the trunk limit.
6. **Voice accounts.** Bizenly provisions voice accounts for its agents through the API, or you create them in the Voice accounts tab. Choose how a call reaches the agent: plain SIP registration, or push ring (claim) for mobile; see [mobile incoming calls](mobile-calling.md).
7. **Profile (optional).** Applications, the Bizenly tab: require token binding, default incoming mode, a limit of voice accounts per workstation. With binding required, a token must be bound to an agency or workstation; an unbound token is refused with `binding_required`.
8. **Webhook.** Webhooks tab: add Bizenly's URL with the call events, store the signing secret on Bizenly's side, press Send test, then Activate.
9. **Test.** Bizenly calls `GET /v1/me` (returns the mapping you set), then places an outbound call with `POST /v1/calls`. Place an inbound call to an allocated number and watch the events.

## Expected result

`GET /v1/me` returns your mapping, a call from a bound token sees and controls only its own workstation's calls and voice accounts, the webhook test is signed and acknowledged, and the call appears in Calls and in the application's usage.

## Validation

Applications > Webhooks (Deliveries tab shows each attempt), the binding tester in the profile (shows what a token would be bound to without issuing one), and the CDR of the test call.

## Common errors

| Error | What to do |
|---|---|
| 401 on `/v1/auth/token` | Wrong `client_id` or `client_secret`, or the credential was revoked or rotated. Create a new one. |
| 403 `binding_required` | The profile requires binding and the token has none. Issue the token with the agency or workstation. |
| 404 on another workstation's data | Isolation by design: a bound token cannot see other workstations. |
| Webhook test fails | The URL must be public HTTPS; private addresses and redirects are refused. Check the Deliveries tab for the status and the reason. |
| `endpoint_offline` | The voice account is in SIP mode and not registered; register the phone or use claim mode. |

## Rollback

Disable the application (its endpoints are suspended and its calls end; enabling restores exactly those), rotate or revoke the credential, or deactivate the webhook.

## Evidence to export

The audit entries of the application, the webhook delivery log and the usage statement.
