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
## Phase 10: IVR, AI calling and translation

Status: written, **not run** (this section was written together with the panel; the integrator records the real results below). Nothing in Phase 10 is VERIFIED.

### Unit and integration tests (API, jest)

Run one jest process at a time: `cd apps/api && NODE_OPTIONS=--experimental-vm-modules npx jest test/voice test/ai test/database/migration-0008.spec.ts test/http/ivr-api.spec.ts test/http/ai-api.spec.ts test/http/public-v1-ivr.spec.ts test/http/public-v1-ai.spec.ts`.

| Area | Files |
|---|---|
| IVR graph, validator, engine, versions, prompts, runner, DID routes | `test/voice/ivr-graph.spec.ts`, `ivr-engine.spec.ts`, `ivr-versions.spec.ts`, `prompts.spec.ts`, `ivr-runner.spec.ts` (ARI stub), `did-routes.spec.ts` |
| Runtime hooks (managed originate parity with outbound, `auto` and aux channels, `mode_conflict`, trunk counting) | `test/voice/runtime-hooks.spec.ts` |
| Migration `0008_ai_ivr` (idempotent, settings kept, insert-only roles) | `test/database/migration-0008.spec.ts` |
| Audio engine (resampling, WAV, RTP, VAD, pacer, self-test) | `test/ai/dsp.spec.ts`, `rtp.spec.ts`, `vad.spec.ts`, `pacer.spec.ts`, `media-selftest.spec.ts` |
| Providers (fake HTTPS and WebSocket servers with a test CA), service, usage and budgets | `test/ai/providers.spec.ts`, `provider-service.spec.ts`, `usage-budgets.spec.ts` |
| Agents, sessions, translation isolation, transcripts and jobs, event mapping | `test/ai/agent-config.spec.ts`, `agent-session.spec.ts`, `translation.spec.ts`, `transcripts-jobs.spec.ts`, `event-mapping.spec.ts` |
| HTTP: admin and `/v1` (scopes, step-up, isolation, body limits, OpenAPI) | `test/http/ivr-api.spec.ts`, `ai-api.spec.ts`, `public-v1-ivr.spec.ts`, `public-v1-ai.spec.ts` |

Test fixtures use obviously fake keys (for example `sk-test-not-a-key`). No test calls a real provider.

After the API builders finish, the integrator runs `bash scripts/gen-sdk.sh` and the OpenAPI drift test.

### Browser tests (panel)

In `e2e/admin-panel.spec.ts`, run serially before the "every page loads" test:

- **IVR**: create a flow, see the `prompt_missing` check and the disabled Publish, upload a generated WAV, add and delete a node, save, publish twice, roll back, run the simulator, open Numbers and Runs.
- **AI providers**: a provider without a key shows BLOCKED and disabled Test buttons; setting the key asks for step-up; the key never appears in the page; removing it returns to BLOCKED.
- **AI agents**: a new agent whose provider has no key shows the BLOCKED banner; publishing stays unavailable.
- **Translation and AI sessions**: empty states, the Usage tab, the IVR guide.
- The five new pages are in the "every page loads" test, which also checks for horizontal overflow (phones are covered by the mobile projects).

Not covered by a browser test: the Calls page AI controls disabled state needs a live call (the local harness has no Asterisk); it is covered by the live checks. Provider tests with a real key, AI calls and translation cannot run in the harness.

Run result: _not run yet (needs the merged API)._

### Live checks on a server (after the merge and deploy)

`scripts/live/p10-live.sh` (root, no keys, no calls) automates the prerequisite checks of items 1, 2 (ports) and 10. The rest are done in the panel.

1. `s118_voice_media` output: modules loaded, the `/var/lib/asterisk/sounds/bz-prompts` link, Asterisk can read the prompts directory, and the `prompts_dir_writable` self-test passes inside the service sandbox.
2. Panel > AI providers > audio engine self-test: passes, byte order detected (`be` expected), delay recorded. `ss -lunp` shows the 40000-40999 ports only on 127.0.0.1.
3. Upload a 5 MB WAV through nginx on the admin site and play the preview.
4. IVR on a number **with** an endpoint (no apply needed) and on one **without** (apply, then `Stasis did`): greeting, DTMF menu (RFC 4733 from the trunk and from a SIP phone), invalid and timeout retries, language menu, hours node, transfer to an extension with ring tone, transfer failure, caller hangup mid-prompt.
5. IVR test call from the panel rings the owner's phone and runs the draft.
6. API restart during an IVR call: the caller hears the fallback path and no channels or bridges leak (`asterisk -rx "bridge show all"`).
7. IVR external transfer through a trunk: capacity counted; the kill switch refuses it. Needs a live trunk (BLOCKED on a carrier).
8. With provider keys:
   - Test and Deep test for each provider kind;
   - an AI agent test call: disclosure first, greeting, p50 and p95 delay over 10 turns recorded, barge-in, handover to an extension, budget limit, fallback from realtime to cascade after revoking a key;
   - translation between two phones (for example bn and en or hi): isolation, echo guard, delay per direction, recording paused and resumed;
   - post-call transcription and summary of a recording;
   - `ai.*`, `translation.*` and `transcript.ready` webhooks delivered to a test receiver.
9. Capacity: parallel self-tests plus AI sessions; record CPU and event-loop delay, set `ai.limits` from the measurement and record it in AI_INTEGRATION.md.
10. Firewall: no new public port; the admin and public body limits behave as designed.

Live run result: _not run yet._
## Phase 12 tests and live checks

Automated tests written for release 0.7.x (not yet run together; the integration run decides TESTED):

| Area | Test files |
|---|---|
| Monitoring, Prometheus, RTP, alerts | `apps/api/test/monitoring/*.spec.ts` |
| SMTP client | `apps/api/test/notify/smtp-client.spec.ts` |
| Billing money, rating, rater, invoices | `apps/api/test/billing/*.spec.ts` |
| Migration 0009 and role limits | `apps/api/test/database/migration-0009.spec.ts` |
| Admin monitoring and billing API, `/v1/billing` | `apps/api/test/http/monitoring-billing-api.spec.ts`, `apps/api/test/public-api/v1-billing.spec.ts` |
| Backups, restore, updates, drain, compliance | `apps/api/test/ops/*.spec.ts`, `apps/api/test/agent/ops-phase12.spec.ts`, `helper-ops.spec.ts`, `apps/api/test/http/ops-api.spec.ts`, `apps/api/test/public-api/v1-compliance.spec.ts` |
| Panel (browser) | `e2e/admin-panel.spec.ts`: Phase 12 tests and the extended "every page loads" test (written, **not run**; they run after the merge) |

### Phase 12 live checks (to run on the dev server; none has run)

1. Installer upgrade to the merged release: `s150_ops` installs `age` and `mongodb-database-tools`; directories and modes; backup timer present and disabled; health shows 9464 loopback-only; an external scan still shows only 22, 80 and 443.
2. `curl -s 127.0.0.1:9464/metrics` on the server: host, service, Asterisk, trunk and TLS expiry series present; a request with `X-Forwarded-For` returns 403; the port is not reachable from outside.
3. The Monitoring page shows the same values; CPU and memory agree with `top` and `free`.
4. RTP: during a live test call `CHANNEL(rtcp,...)` returns values, `call_quality` rows appear, and the parser handles Asterisk 22's real format (adjust if not).
5. Alerts: stop `fail2ban` (harmless), `service.down` fires after 60 s with `blocked_smtp`, start it again and it resolves. Quiet hours are unit-tested only.
6. Billing: create cost and price cards with test rates (label them as test), make an outbound and an inbound test call: leg records provisional, CDR merged, final, ledger entries; invoice preview; idempotency after an API restart.
7. Backups: set the owner passphrase; Back up now gives `.tar.age` and meta (0640, root:betazen-api); `age -d` with the derived identity lists the expected files and **no** `mongodb-root.env` or `letsencrypt`; drill into a scratch database (counts match, scratch database dropped); retention prune with keepLast=2; scheduled run (set the schedule two minutes ahead).
8. Restore on the dev server: change a setting, restore the earlier backup (database scope): the API restarts, the change is reverted, the pre-restore snapshot exists; force a failure (asterisk scope with a corrupted test backup): automatic rollback.
9. Update Center with a **test** key: build two releases, sign them, put them in the inbox, check, upgrade with drain, health, succeeded; an upgrade whose health fails rolls back; code rollback to the previous release.
10. Recovery: SIP revision rollback to the previous kept revision, Asterisk verified, drift shown; firewall inspect.
11. Compliance: opt out a test number, `/v1` originate returns 403 `destination_opted_out`, a SIP phone's outbound is refused (scope all); erasure of a test number redacts sessions and CDRs and deletes its recordings.
12. Restart `betazen-api` during a running backup and during an upgrade: the runs resume and finish correctly.

Blocked until the owner provides input: SMTP account (alert email), S3-compatible storage (off-site), release signing key and hosting URL, real rate sheets, legal review; network and VPN rollback needs Phase 5.

## Phase 11 tests and live checks

Automated (written; the integration run after the merge decides TESTED):

- `apps/api/test/meta/`: `graph-client` (URL, headers, `appsecret_proof`, error scrubbing, size and time limits), `ip-ranges` (RADB parsing, merge, limits, confirmation), `connection` (rules per application kind, write-only credentials, state machine, configuration order), `webhook` (handshake, signatures over raw bytes, dedupe, minimisation, relay), `permissions` (gate matrix, request limits, revocation, country list), `render` (SDES/DTLS, header and IP identify, redaction, byte-identical output without Meta), `runtime` (inbound to a number that is also a PSTN DID, claim, IVR, header mismatch, outbound only when pre-authorized, revoked between request and dial), `v1-meta`, `admin-meta`.
- `test/agent/helper-validator-meta.spec.ts`, `test/database/migration-0010.spec.ts`, Bizenly specs (`test/apps/binding.spec.ts`, `bizenly-mapping.spec.ts`, `profiles.spec.ts`, `test/public-api/binding-rules.spec.ts`, `test/http/bizenly-isolation.spec.ts`, `waapi-status.spec.ts`).
- Browser (`e2e/admin-panel.spec.ts`, written, not run before the merge): WhatsApp calling page with honest BLOCKED states, wizard validation, QR WAapi cannot be chosen, credentials and IP ranges need step-up, the SIP page shows the Meta trunk as managed, Bizenly mapping validation and binding tester.

Live checks after the merge on the dev server (each with the expected result; **none has been run**):

1. `apply` with an IVR-routed DID passes the helper (the `Stasis(bz-calls,did,...)` fix).
2. sip-meta A record; `meta-tls-sync` issues or extends the certificate; files in `/etc/asterisk/betazen-tls`; `META_SIP_TLS_HOST` set; `openssl s_client -verify_hostname <host> -connect <host>:5061` succeeds.
3. RADB fetch returns about 22 prefixes; confirm; `ufw status` shows `betazen-meta` rules for 5061/tcp and the RTP range only.
4. With a real number: checks pass; configure SIP; Meta settings show our hostname and app id; password vaulted; apply; `pjsip show endpoint trunk-wa-...` loaded; `can_receive_call_sip` AVAILABLE.
5. Inbound WhatsApp call: INVITE identified by the header, digest answered by Meta (record the username form), media both ways, audio beyond 60 s, hold/mute without re-INVITE to Meta, BYE both ways, WACID stored, `calls` webhooks correlated, state `tested`.
6. Claim mode: a WhatsApp call rings the Flutter/WebRTC device and is answered within the 25 s window.
7. IVR and AI agent routes on the WhatsApp number (Opus/PCMA negotiation).
8. Call permission request, reply webhook, record; `GET call_permissions` while SIP is enabled (record whether Meta allows it).
9. Business-initiated call: 407 then authenticated INVITE accepted with SDES (or record that Meta needs DTLS/ICE/Opus and switch the connection to DTLS); the messaging account header reaches Meta; refusal without permission.
10. Certificate renewal dry run (`certbot renew --dry-run --cert-name betazen-domains`) runs the deploy hook; Asterisk restarts only when idle.
11. A signature from Meta verifies against the app secret on the raw body; relay from a test backend.
12. Bizenly: bound tokens against the real server (`/v1/me`, cross-workstation 403), WebSocket filtering.

Blocked until the owner provides input: Meta Business account, WABA, Cloud API number with messaging limit of at least 2,000, Live app with Advanced access, system-user token, app secret; Meta pricing for business-initiated calls (no rates are invented: billing shows Meta legs unrated until the owner adds a rate card); real Bizenly and WAapi backends.
