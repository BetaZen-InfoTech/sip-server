# Testing

Three layers of tests. A release is pushed only after layers 1 and 2 pass. It is marked VERIFIED in
[IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) only after layer 3 passes on a real server.

## 1. Unit and integration tests (API)

```bash
npm run typecheck && npm run lint
cd apps/api && npm test        # jest; MongoDB runs in memory, Asterisk is replaced by an ARI stub
```

- The call runtime, recordings and CDR ingestion are tested against `test/support/ari-stub.ts`. This is an HTTP and WebSocket stand-in for Asterisk's ARI.
- **Phase 8 specs (release 0.6.0):**
  - `test/events/` (`outbox`, `webhook-worker`, `signing`, `call-event-router`, `event-stream`, `backoff`) and `test/http/events-admin-api.spec.ts`: outbox atomicity, leased retries, dead letters, replay, SSRF on every attempt, rotation overlap, WebSocket auth, resume and backpressure;
  - `test/apps/` (`tenancy`, `usage`, `rate-limit`) and `test/http/` (`public-v1`, `tenancy-admin-api`): isolation between two applications (every foreign id is a 404), scopes per route, quotas, originate limits, idempotency, 429 headers, step-up on admin routes;
  - `test/public-api/` (`openapi`, `idempotency`): the OpenAPI document matches the registered routes and enforced scopes, and the generated SDK files are not stale;
  - `test/database/migrator.spec.ts`: migration `0006` is idempotent, keeps existing application scopes, and the service role can insert into `event_outbox` but not update it.
- **SDK tests** (no network beyond a local stub):
  - TypeScript: `cd sdk/typescript && npm test` (`node --test`, Node 24 type stripping);
  - Dart: `cd sdk/dart && dart pub get --offline && dart test`. If offline resolution fails, try online once; if that also fails, record it below as "not run here" with the reason. Never record a run that did not happen.
  - Regenerate the SDK types after an API change with `bash scripts/gen-sdk.sh`.
- The root helper's content validators are extracted from `deploy/bz-helper` and tested in `test/agent/helper-validator.spec.ts`.

## 2. Browser tests (admin panel)

```bash
npm run build
bash scripts/e2e-all.sh                       # all five projects, one at a time
bash scripts/e2e-all.sh chromium webkit       # selected projects
```

- **Projects:**
  - desktop Chrome, Firefox and Safari (WebKit);
  - an Android phone (Pixel 7);
  - an iPhone (iPhone 14).
- Each project gets its own local server (`scripts/e2e-server.sh`) with a fresh in-memory database and the call runtime switched off.
- Every new `window.confirm` in the panel needs a dialog handler in the test (`page.once('dialog', ...)` immediately before the click).
- **Phase 8 panel tests** (in `e2e/admin-panel.spec.ts`, run serially after the SIP test): policy validation and save with step-up; tenant from a mapped workstation; voice account (password shown once, state `pending apply`, application badge on the SIP page, Delete disabled there); number allocation and release; webhook secret rotation with an overlap and ending it; a failing webhook that is retried until it is dead, shows the stored event and is replayed; the Usage tab; the API reference listing `POST /v1/calls` with scope `calls:write`. The local harness (`e2e/local-server.cjs`) starts the delivery worker with fast retries (200 ms base, 2 attempts); on a real server the retry test is skipped because retries last hours. Every page, including the API reference, is also in the "every page loads" test with the horizontal-overflow check.
- The Let's Encrypt staging test runs only when its environment variables point at a real domain.

## 3. Live tests on a server

These need root on an installed server. They change the live Asterisk configuration for a few minutes and restore it afterwards. Run them on a development server, never during production traffic.

**Phase 7 call runtime** (`scripts/live/p7-live.sh`):

1. Copy `scripts/live/*` to a root-only directory, for example `/root/bzp7`.
2. Run `bash /root/bzp7/p7-live.sh`.

The script adds two test endpoints, to the database and to Asterisk, and places real SIP calls with RTP using `sipua.py`. It checks:

- the s117 prerequisites;
- Stasis routing and bridging;
- audio both ways;
- the CDR row and its link to the session;
- that a call survives an API restart in the middle;
- that outbound is refused when the database does not allow it;
- the direct fallback for internal calls and the fail-closed outbound when the runtime is stopped.

At the end it removes the test endpoints, sessions, events and CDR rows from the database, and restores the previous Asterisk configuration. CDR lines written by the test calls stay in the CDR CSV file.

Last run: 0.5.3 on the dev server, 31 of 31 passed.

**Phase 8 live checks** (release 0.6.0) are listed in the Phase 8 design and have **not** been run yet: migration 0006 as the admin role, `/v1/openapi.json` through nginx, voice-account provisioning to a registered SIP phone, `POST /v1/calls` between two voice accounts, the WebSocket through nginx with a resume cursor, retries and dead letters to an unreachable name, rate-limit headers, the cross-application call refusal and the five-browser run against the real server. Until they pass, nothing in Phase 8 is marked VERIFIED.

## 4. Phase 9: WebRTC, ring sessions, devices, push, panel (release 0.7.0)

Written for this phase (run results are recorded by the integrator, not here):

- API specs: `test/rtc/ice.spec.ts` (TURN credentials, TTL, force relay, WSS URL), `test/rtc/turn-probe.spec.ts` with `test/support/turn-stub.ts` (STUN binding and the TURN allocation handshake against a local stand-in), `test/rtc/push.spec.ts` (FCM and APNs against local TLS stand-ins), `test/rtc/ring-runtime.spec.ts` (claim race, replay, timeouts, fallback, rejoin, restart), `test/rtc/devices.spec.ts`, `test/http/rtc-api.spec.ts`, `test/http/public-v1-rtc.spec.ts`, `test/events/call-event-router.spec.ts`, `test/telephony/render.spec.ts`, `test/agent/helper-validator.spec.ts`, the migrator and OpenAPI specs.
- Browser tests (`e2e/admin-panel.spec.ts`, serial, local harness): the incoming-call policy (validation, save with step-up, persisted values, the direct-push warning), voice account edit (WebRTC and claim badges, the "no ring notification route" warning), the Push tab (invalid Firebase JSON and APNs fields refused in the browser), the WebRTC & Devices page (honest "not installed" state on the harness, settings validation, apply needs a confirmation and step-up and a declined confirmation sends nothing, empty Devices and Ring sessions lists, unavailable softphone) and "every page loads" including the new page with the horizontal-overflow check. The local harness serves the same CSP `connect-src 'self' wss://<host>` and `Permissions-Policy` as nginx. Chromium projects get a synthetic microphone.
- **Remote-only softphone test** (skipped unless `E2E_BASE_URL`, `E2E_RTC_ENDPOINT_ID` and `E2E_RTC_PASSWORD` are set, Chromium only): registers a WebRTC endpoint from the panel, calls the echo test 600, expects the received byte counter to leave zero, then repeats with Force TURN relay and expects a relay path. Firefox and WebKit cannot supply a synthetic microphone in Playwright; they are exercised by hand.
- **Not written:** a browser test that registers a device through `/v1` with a credential created in the panel. It needs an active voice account (a live apply) and is left to the live run below.
- **Flutter sample** (`examples/flutter_calling`): `flutter pub get`, `flutter analyze`, `flutter test`. The tests cover push parsing, the MediaSession shape and the call controller state machine with fakes. They do not touch SIP, CallKit, Firebase or a device. The APK build result is in the sample's README. iOS cannot be built on Windows.

### Phase 9 live checks (dev server, after deploy; none has been run)

1. Upgrade run: `s118` and `s145` succeed; `systemctl is-active coturn betazen-turn-egress`; `ss -ulpn` shows turnserver only on the public IPv4 port 3478; `nft list table inet betazen_turn`; ufw has 3478/udp, 3478/tcp (and 5349/tcp with TLS) and **no** rule for the relay range; 8088 only on 127.0.0.1; `rtp.conf` and `http.conf` accepted without warnings; whether this server's public IPv4 is on an interface.
2. Open-relay attempts from an outside host with `turnutils_uclient`: no credentials gives 401; expired credentials 401; peer 8.8.8.8 gives 403; peers 127.0.0.1, 10.0.0.1 and 169.254.169.254 give 403; peer `<public>:5060` and `<public>:<relay port>` carry no traffic (the nftables drop counter rises); peer `<public>:<RTP port>` is allowed.
3. TURN over TLS (when DNS is ready): `openssl s_client -connect turn.<domain>:5349 -servername turn.<domain>`; `certbot renew --dry-run` runs the deploy hook.
4. WSS: `wss://<sip-api host>/rtc/ws` answers 101 with subprotocol `sip`; `/ari/...` through nginx is never Asterisk; the panel's four checks are green.
5. Apply a revision with a WebRTC endpoint: the helper accepts the WebSocket transport, `webrtc = yes`, `rtp_timeout` and `bzjoin`; one Asterisk restart (transport change); `pjsip show transports`; SDP candidates contain only the public IP.
6. Panel softphone on desktop Chrome and Android Chrome: register, call 600 with audio both ways, force relay shows a relay path, answer an incoming call placed from the Calls page; the remote Playwright test above.
7. Ring flow with two plain-SIP voice accounts (caller `sip`, callee `claim`) and a real HTTPS webhook receiver: `call.ringing` with `ring`; two parallel `answer` calls give one 200 and one 409; the join INVITE with the token gives RTP both ways and events in order; caller cancel; timeout; fallback `sip`; reject; rejoin; token reuse refused; an API restart while ringing re-arms the timer.
8. Five-browser run of the new pages (Firefox, Safari and iPhone included).
9. Migration 0007 as the admin role; the service role can read and write `devices` and `ring_sessions`.

Until 1 to 7 pass, RTC-01 to RTC-03 stay IMPLEMENTED, not TESTED or VERIFIED, and RTC-04 stays BLOCKED for live push and real devices.
