# WebRTC and the browser test softphone

Status: IMPLEMENTED (documentation written from the code). WebRTC media, the browser softphone and the relay have local specs; a real browser audio call and the relay from outside are checked only by the live checks in [TESTING.md](../TESTING.md) and are BLOCKED on a deployed server with DNS and a certificate. See also [mobile incoming calls](mobile-calling.md) and [MOBILE_CALLING_INTEGRATION.md](../MOBILE_CALLING_INTEGRATION.md).

## Purpose

Turn on browser and mobile calling (secure WebSocket signalling and the TURN relay) and prove it with the test softphone in the panel.

## Prerequisites

- A domain with the WebRTC hostnames resolving directly to this server (no HTTP proxy): `rtc` and `turn` at least ([DNS records](dns.md)) and a valid certificate ([TLS](tls.md)).
- The installer stages `s118_webrtc` and `s145_turn_tls` have run (the upgrade from 0.7.0 runs them).
- At least one endpoint created for WebRTC on the SIP page, and the SIP configuration applied.
- A browser with a microphone. The panel allows the microphone for its own origin only.

## Where it runs

Panel page: WebRTC & Devices (tabs Status, Devices, Ring sessions, Relay quotas, Softphone (test)), and the SIP page for the endpoint.

## Steps

1. **Status tab.** Read the four real probes (WebSocket path, relay, certificate, ports). Enable WebRTC and apply with confirmation (step-up). Nothing is shown green without a probe.
2. **Relay quotas tab.** Set the bandwidth your VPS can really carry and the per-application limits (the relay is reconfigured by a job; a brief restart of the relay).
3. **SIP page.** Create an endpoint with WebRTC enabled; copy the password once; Apply configuration. WebSocket access needs a single-use ticket the panel obtains for you (valid 60 seconds).
4. **Softphone (test) tab.** Choose the endpoint, enter the password (it is never stored by the panel), Register.
5. **Echo test.** Dial `600`. You should hear yourself with a short delay.
6. **Relay path.** Tick "force relay" and call again; the media statistics show a relay candidate. This proves coturn works for users behind strict networks.
7. **Incoming call.** Place a call to the endpoint from the Calls page or from an outside phone and answer it in the browser.

## Expected result

Registered state in the softphone, audio both ways on `600`, a relay candidate when forced, and the call in Calls and CDR.

## Validation

The Status probes, the softphone's media statistics (packets, jitter), and Diagnostics (media tests).

## Common errors

| Error | What to do |
|---|---|
| WebSocket handshake fails (401 or 403) | The ticket is single use and expires after 60 seconds; reload the softphone tab. A desk phone cannot use the WebSocket path. |
| Registers but no audio | Check that the media probes are green, the RTP range is open for the relay only, and the public IP is the one in the SDP. Try "force relay". |
| Microphone blocked | Allow the microphone for the panel origin in the browser. |
| Relay credentials refused | A relay quota is reached; raise it in Relay quotas or wait for the hourly window. |
| Probes red after DNS change | The `rtc` or `turn` name does not resolve to this server or the certificate does not cover it. Fix DNS and TLS first. |

## Rollback

Disable WebRTC on the Status tab (apply with confirmation); delete the test endpoint on the SIP page.

## Evidence to export

The Status probe results, the softphone statistics and the CDR of the test call.
