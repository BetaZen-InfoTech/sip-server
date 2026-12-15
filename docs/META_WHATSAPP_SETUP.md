# WhatsApp Business Calling (Meta) over SIP

Official WhatsApp calling only. Each business number is one **connection** with its own SIP trunk, credentials, routing and call
permissions, managed in the admin panel under **WhatsApp calling**. QR-linked WhatsApp sessions cannot use any of this
([WAAPI_INTEGRATION.md](WAAPI_INTEGRATION.md)).

## Status (release 0.8, Phase 11)

| Part | Status |
|---|---|
| Connection model, state machine, blockers, panel wizard | IMPLEMENTED, automated tests written |
| Graph API adapter (read checks, SIP settings, password, call permission requests) | IMPLEMENTED against Meta's documented API; **never run against a real Meta account** |
| SIP profile (TLS 5061, digest both ways, SDES or DTLS media), trunk rendering, helper validation | IMPLEMENTED, automated tests written |
| Inbound WhatsApp calls (routing to voice account, IVR, AI agent) | IMPLEMENTED; live call BLOCKED (needs a real number) |
| Business-initiated calls with permission gate | IMPLEMENTED for agent-first calls; IVR/AI mode for outbound is remaining work |
| Meta webhooks (handshake, `X-Hub-Signature-256`, dedupe, relay) | IMPLEMENTED, automated tests written |
| Meta IP ranges (RADB), `betazen-meta` firewall tag, certificate sync | IMPLEMENTED; needs a live server run |
| Live verification against Meta | **BLOCKED** (no Meta Business account, token or eligible number was available) |

No part is marked VERIFIED: that needs the live checks in [TESTING.md](TESTING.md). A connection is marked **tested** only after a real
answered WhatsApp call.

## Meta documentation used (read 2026-12-10)

| # | Page | Used for |
|---|---|---|
| M1 | <https://developers.facebook.com/docs/whatsapp/cloud-api/calling> | Eligibility, countries, codecs |
| M2 | <https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/sip> | SIP contract, digest, headers, settings JSON |
| M3 | <https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/call-settings> | Calling settings, `call_permission_mode`, response |
| M4 | <https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/user-call-permissions> | Permission requests, limits, reply webhook |
| M5 | <https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/business-initiated-calls> | Error 138006/138037, terminate webhook |
| M6 | <https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/user-initiated-calls> | `calls` webhook fields, answer window |
| M7 | <https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint> | Verification handshake, signature, retries |
| M8 | <https://developers.facebook.com/docs/whatsapp/cloud-api/webhooks> | Webhook server IP ranges (RADB AS32934) |
| M9 | <https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/faq/> | ~22 prefixes, no REGISTER, no re-INVITE |
| M10 | <https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/integration-examples> | Asterisk PJSIP example |
| M11 | <https://developers.facebook.com/documentation/business-messaging/whatsapp/support/health-status> | `can_receive_call_sip`, errors 138024/138025 |
| M12 | <https://developers.facebook.com/docs/graph-api/changelog/versions> | Graph version v26.0 |
| M13 | Meta phone number field documentation | Phone number fields, messaging limit field |

Meta changes these pages. Where Meta and this file disagree, Meta is right. The panel's Guide tab shows the same list.

### Known conflicts and unknowns (settled only by a live test)

Digest username with or without `+` (inbound accepts both; outbound form is configurable); whether business-initiated INVITEs need
DTLS/ICE/Opus instead of SDES; whether the call-permission read endpoint works while SIP is enabled (webhooks are the primary source);
`start_call` limit 5 versus 100 (the live `limits` values are used, never a constant); permission expiry field name (both parsed);
concurrent calls 1000 versus 5000; header-based identification (`x-wa-meta-phone-number-id`); the request URI without `;transport=tls`;
`PJSIP_HEADER(add,...)` through ARI originate variables; certificate reload in Asterisk.

## Meta's requirements

- The number is on the **Cloud API**, not the WhatsApp Business app. *Meta side.*
- A messaging limit of at least **2,000 unique recipients per day**. *Needs Meta approval or growth.*
- A Meta app in **Live** mode with `whatsapp_business_management` (Advanced access for business use) and `whatsapp_business_messaging`;
  the app is subscribed to the WABA and, unless SIP webhooks are used, to the `calls` field. *Needs Meta approval.*
- **User-initiated calls** work wherever the Cloud API is available. **Business-initiated calls** need the user's call permission and are
  unavailable for business numbers in the United States, Canada, Egypt, Vietnam and Nigeria. The panel refuses outbound for those prefixes
  (+1 covers the whole NANP, so Canada and the US are refused together).
- WhatsApp clients can take up to 7 days to reflect calling setting changes. Video calls are not available.

## What is automatic, what you do, what Meta decides

| Step | Who |
|---|---|
| Create the system user, token and read the app secret | You, at Meta |
| App review, Advanced access, business verification, messaging tier | Meta |
| DNS A record `sip-meta.<domain>` pointing to this server (no HTTP proxy) | You (or the managed DNS provider) |
| Certificate for `sip-meta`, copy to Asterisk, TLS listener, firewall for Meta ranges | Automatic (panel buttons, step-up) |
| SIP settings at Meta, reading and vaulting the SIP password, trunk render and apply | Automatic (panel, step-up) |
| Webhook callback URL and verify token in the Meta App Dashboard | You (copy from the panel) |
| First test call from a phone | You |

## The wizard (WhatsApp calling → Connect a number)

1. **Prerequisites**: read-only checklist, each item labelled Meta-side, Meta approval or this server.
2. **Application and number**: choose an application (WhatsApp Business Calling, WAapi on the official Cloud API, or Bizenly with a
   workstation tenant), enter WABA ID, phone number ID, business number (E.164), Meta app ID, direction. QR WAapi applications are listed
   but cannot be selected.
3. **Credentials** (step-up): access token and app secret. Write-only; the panel shows only "set on <date>".
4. **Verify with Meta**: reads the phone number, WABA, health status and SIP settings; compares them with your input. Changes nothing.
5. **Webhook**: callback URL `https://<api host>/v1/integrations/meta/webhook/<private key>` and the verify token (reveal needs step-up and
   is audited). In the Meta App Dashboard (WhatsApp → Configuration) paste both, verify, and subscribe to `calls` and `messages`.
   If another backend already owns the app's callback, it forwards the raw body and signature to
   `POST /v1/integrations/meta/webhook-relay` (see [API_DOCUMENTATION.md](API_DOCUMENTATION.md)).

   **The relayed `payload` must be Meta's exact request body as text.** The `payload` field is a UTF-8 string (not base64), and the HMAC
   in `signature` (`X-Hub-Signature-256`) is verified over its bytes. Forward the raw body untouched: do not parse and re-serialise the JSON,
   do not change whitespace, key order or escaping, do not add a BOM and do not re-encode it. Any byte-level change makes the signature
   check fail and the relay is refused with 422 and the field `signature`. The same applies to apps that forward through a queue or a proxy:
   keep the original body bytes (decode them as UTF-8 only to put them in the JSON string).
6. **Network and TLS**: sip-meta hostname state, Meta IP ranges (fetch, review the diff, confirm), install the TLS certificate (job log).
7. **SIP at Meta** (step-up): shows the exact JSON (no secrets), then configures Meta, vaults the password, enables the trunk. Then apply
   the SIP configuration (confirmation dialog, job log). If the number already has another SIP server, replacing it needs a typed
   confirmation (the phone number ID).
8. **Routing**: voice account (SIP or claim mode), published IVR flow or published AI voice agent.
9. **Enable calling** (step-up): sets calling to ENABLED last.
10. **Test**: call the business number from WhatsApp; the page updates until the state becomes `tested`.
11. **Activate** (step-up), and optionally allow business-initiated calls.

The SIP settings sent to Meta (no `calling.status`, so calling is untouched until step 9):

```json
{ "sip": { "status": "ENABLED", "webhook_delivery": "ENABLED", "servers": [ { "hostname": "sip-meta.<domain>", "port": "5061" } ] },
  "srtp_key_exchange_protocol": "SDES", "audio": { "additional_codecs": ["PCMA", "PCMU"] } }
```

SDES is the default because Meta's own Asterisk example uses it and it needs no ICE. Switch a connection to DTLS if Meta answers `488`.
Opus is offered only when the Asterisk Opus module is present (the check `opus` reports it); PCMA/PCMU are transcoded by Meta.

## Connection states and blockers

`pending` (credentials missing or unverified) → `verified` (Graph reads match your input) → `configured` (SIP settings written, password
vaulted, trunk applied) → `tested` (a real answered Meta call) → `active` (owner, step-up). `error` keeps the last good state;
`disabled` removes the trunk from service.

Blockers are shown as **BLOCKED** with a fix and who must act (you, Meta, server/network):
`credentials_missing`, `app_secret_missing`, `token_invalid`, `permission_missing`, `number_mismatch`, `waba_mismatch`, `not_cloud_api`,
`sip_host_missing`, `api_host_missing`, `tls_not_ready`, `meta_ip_ranges_missing`, `runtime_direct_mode`, `sip_settings_missing`,
`sip_password_missing`, `sip_server_owned_by_other_app`, `sip_apply_pending`, `calling_disabled_at_meta`, `can_receive_call_sip_blocked`,
and the warnings `webhook_not_verified`, `route_missing`.

`sip_apply_pending` is raised when the trunk is missing from the latest applied Asterisk revision, and also when the saved connection no longer matches what
was applied: a SIP password reset, a changed hostname, channel limit, codec list, SRTP mode, username form or identify mode. The panel then shows
that the running Asterisk configuration differs from the saved one until the next SIP apply. Connections applied before this check existed carry no
signature and are not flagged until their next apply.

## Call permissions (business-initiated calls)

A business may call a user only with permission: an interactive `call_permission_request` message inside the 24-hour service window, or a
template with a `call_permission_request` component outside it. Limits: 1 request per 24 hours and 2 per 7 days per user (reset by any
connected call). Temporary permission lasts 7 days; Meta sends no event on expiry, so it is treated as expired locally. Two unanswered calls
in a row show the user a reconsider message; four revoke the permission, and this server marks it revoked. Permissions arrive from signed
webhooks; before every business-initiated call the gate runs again (connection active, outbound enabled, country, opt-out, permission,
Meta limits). Any error fails closed. The Permissions tab lists records, deletes them (privacy) and sends a test request.

## Network

Meta connects to TCP **5061** (TLS) and sends RTP from Meta's address ranges (AS32934, about 22 IPv4 prefixes). The panel fetches them from
RADB, merges them (at most 64), and saves them **only after you confirm** the exact list. They feed the `betazen-meta` firewall tag
(5061/tcp and the RTP range) and the fallback "identify by IP" mode. Ranges change from time to time: fetch again periodically (the
checks warn when the confirmed list is older than 30 days).

## Related

[BIZENLY_INTEGRATION.md](BIZENLY_INTEGRATION.md), [WAAPI_INTEGRATION.md](WAAPI_INTEGRATION.md), [SECURITY.md](SECURITY.md) section 8f,
[TROUBLESHOOTING.md](TROUBLESHOOTING.md) (WhatsApp calling), [TESTING.md](TESTING.md) (live checks).

## Release 0.9.0: the WhatsApp SIP facade for Bizenly

Bizenly's Admin App Settings has a "WhatsApp SIP Calling" profile. It reaches the connection model described above through a facade, `/v1/integrations/bizenly/whatsapp-sip/*` (scope `meta:provision`): `POST provision`, `GET accounts`, `POST :id/verify`, `POST :id/disconnect`. The facade adds no new Meta behaviour. Everything Meta-specific (Graph calls, SIP password handling, TLS, SDES or DTLS media, IP ranges, webhooks, permissions) is the existing, unchanged Meta module; nothing about Meta's API was invented for 0.9.0, and every statement about what a number can do is whatever Meta's API reports for that account at that moment.

| Step | Who | What happens |
|---|---|---|
| Messaging account, WABA, eligible number, access token | the customer and Bizenly, with Meta | outside this server; WhatsApp **messaging** stays with Bizenly's and WAapi's own messaging providers and uses no SIP credential |
| `POST whatsapp-sip/provision` | Bizenly (unbound backend token, or a token bound to the workstation) | creates a connection for the workstation's tenant from the WABA id, phone number id and business number; idempotent per phone number; `whatsapp.sip.provisioned` only for a new connection. The workstation must be active (`409 workstation_not_active`) and the Meta module configured (`meta_not_ready`) |
| Meta-side settings, SIP password, certificate and firewall | owner, in the panel (WhatsApp calling wizard) | unchanged; the SIP host is always the owner's `sip-meta` name over TLS on 5061 |
| `POST whatsapp-sip/:id/verify` | Bizenly or the owner | re-checks the account against Meta; the blockers in the answer are computed live; `whatsapp.sip.failed` only when the state turns to error |
| Routing to IVR, AI agent or a voice account | Bizenly | the existing `PATCH /v1/integrations/meta/connections/:id/route` |
| `POST whatsapp-sip/:id/disconnect` | Bizenly or the owner | removes the account from routing and disables the connection including the Meta calling status. **It never deletes the WABA or the messaging account.** A repeat is a no-op; `whatsapp.sip.disconnected` |

A suspended Bizenly workstation has its WhatsApp routes set to none and its connections disabled for routing (reactivation restores them); a decommissioned workstation disconnects WhatsApp calling as one of its steps. Neither deletes a WABA.

The facade's account view carries the SIP host, transport, media encryption (SRTP key exchange), calling status and eligibility as of the last check, outgoing calling, the incoming route, webhook verification time, last check time and last error. `whatsapp.sip.activated` is emitted when the owner activates the connection (and every owner-side change of a connection updates the `whatsapp_account` feed row).

Status: IMPLEMENTED; TESTED against stubs (`test/bizenly/api-resources.spec.ts`); **never run against a real Meta account**, and not VERIFIED. Blocked on the owner and the customer: a Meta Business account, an eligible Cloud API number and a live answered call. See [BIZENLY_INTEGRATION.md](BIZENLY_INTEGRATION.md) section 13.
