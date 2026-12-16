# Testing

Three layers of tests. A release is pushed only after layers 1 and 2 pass. It is marked VERIFIED in
[IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) only after layer 3 passes on a real server.

## 1. Unit and integration tests (API)

```bash
npm run typecheck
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

Run one jest process at a time: `cd apps/api && NODE_OPTIONS=--experimental-vm-modules npx jest test/voice test/ai test/database/migration-0008.spec.ts test/http/ivr-api.spec.ts test/http/ai-hardening-api.spec.ts test/http/public-v1-ivr.spec.ts test/http/public-v1.spec.ts`.

| Area | Files |
|---|---|
| IVR graph, validator, engine, versions, prompts, runner, DID routes | `test/voice/ivr-graph.spec.ts`, `ivr-engine.spec.ts`, `ivr-versions.spec.ts`, `prompts.spec.ts`, `ivr-runner.spec.ts` (ARI stub), `did-routes.spec.ts` |
| Runtime hooks (managed originate parity with outbound, `auto` and aux channels, `mode_conflict`, trunk counting) | `test/voice/runtime-hooks.spec.ts` |
| Migration `0008_ai_ivr` (idempotent, settings kept, insert-only roles) | `test/database/migration-0008.spec.ts` |
| Audio engine (resampling, WAV, RTP, VAD, pacer, self-test) | `test/ai/dsp.spec.ts`, `rtp.spec.ts`, `vad-pacer.spec.ts`, `test/ai/media-engine.spec.ts` |
| Providers (fake HTTPS and WebSocket servers with a test CA), service, usage and budgets | `test/ai/providers.spec.ts`, `provider-service.spec.ts`, `usage-budgets.spec.ts` |
| Agents, sessions, translation isolation, transcripts and jobs, event mapping | `test/ai/agent-config.spec.ts`, `test/ai/agent-config.spec.ts`, `test/ai/translation-tracks.spec.ts`, `test/ai/transcript-policy.spec.ts`, `event-mapping.spec.ts` |
| HTTP: admin and `/v1` (scopes, step-up, isolation, body limits, OpenAPI) | `test/http/ivr-api.spec.ts`, `test/http/ai-hardening-api.spec.ts`, `public-v1-ivr.spec.ts`, `test/http/public-v1.spec.ts` |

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

### Live checks on a server (after deploy)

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

Automated tests for release 0.7.x (targeted runs are listed under "Reported targeted runs"; no full run is recorded):

| Area | Test files |
|---|---|
| Monitoring, Prometheus, RTP, alerts | `apps/api/test/monitoring/*.spec.ts` |
| SMTP client | (no spec file exists for this) |
| Billing money, rating, rater, invoices | `apps/api/test/billing/*.spec.ts` |
| Migration 0009 and role limits | `apps/api/test/database/migration-0009.spec.ts` |
| Admin monitoring and billing API, `/v1/billing` | (no spec file exists for this) |
| Backups, restore, updates, drain, compliance | `apps/api/test/ops/*.spec.ts`, `apps/api/test/agent/ops-phase12.spec.ts`, `helper-ops.spec.ts`, (no spec file exists for this) |
| Panel (browser) | `e2e/admin-panel.spec.ts`: Phase 12 tests and the extended "every page loads" test (written, **not run**: Playwright has not been run since the merge) |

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

## Encryption of recordings (SEC-17, ADR-123)

Automated (written, no run recorded yet): `test/telephony/recording-crypto.spec.ts` (file format: tampering, truncation, reordering, swapping, ranges, rotation), `test/telephony/recording-encryption.spec.ts` (a crash at every step, both kinds of file through every reader, errors, conversion, rotation, restore), `test/agent/helper-recordings.spec.ts` (shell functions of backup and restore), and additions to `calls-api`, `restore`, `secret-ops` and `migrator`.

Live checks on the dev server (none has run):

1. After the upgrade `/var/lib/betazen-recordings` is 0700 `betazen-api`, and existing recordings still play.
2. Record a test call: the row becomes "encrypted" within seconds, the `.wav` is gone from `/var/spool/asterisk/recording`, the `.bzrec` is there, it plays, and the player can seek.
3. Run the conversion of older recordings, also while a call is live; restart `betazen-api` in the middle: it continues and every recording plays.
4. Back up with recordings while a call is being recorded; run a drill; restore the recordings scope after deleting one `.bzrec` file by hand: it plays again.
5. Add a master key version, press Re-encrypt now: older recordings play, and the page shows only the versions that are needed.

## Phase 11 tests and live checks

Automated (targeted runs are listed under "Reported targeted runs"; no full run is recorded):

- `apps/api/test/meta/`: `graph-client` (URL, headers, `appsecret_proof`, error scrubbing, size and time limits), `ip-ranges` (RADB parsing, merge, limits, confirmation), `connection` (rules per application kind, write-only credentials, state machine, configuration order), `webhook` (handshake, signatures over raw bytes, dedupe, minimisation, relay), `permissions` (gate matrix, request limits, revocation, country list), `render` (SDES/DTLS, header and IP identify, redaction, byte-identical output without Meta), `runtime` (inbound to a number that is also a PSTN DID, claim, IVR, header mismatch, outbound only when pre-authorized, revoked between request and dial), `v1-meta`, `admin-meta`.
- `test/agent/helper-validator-meta.spec.ts`, `test/database/migration-0010.spec.ts`, Bizenly specs (`test/apps/binding.spec.ts`, `bizenly-mapping.spec.ts`, `profiles.spec.ts`, `test/public-api/binding-rules.spec.ts`, `test/http/bizenly-isolation.spec.ts`, `waapi-status.spec.ts`).
- Browser (`e2e/admin-panel.spec.ts`, written, not run): WhatsApp calling page with honest BLOCKED states, wizard validation, QR WAapi cannot be chosen, credentials and IP ranges need step-up, the SIP page shows the Meta trunk as managed, Bizenly mapping validation and binding tester.

Live checks on the dev server (each with the expected result; **none has been run**):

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

## Phase 13: security hardening, testing and performance

Status: the tests below are **written**. Which of them pass is recorded in "Recorded runs" at the end of this section; anything not recorded there has not been run. Nothing in Phase 13 is VERIFIED.

### Security test suite

| File | Covers |
|---|---|
| `apps/api/test/security/authz-matrix.spec.ts` | TST-01. Every admin route Nest registers: no cookie 401, forged cookie 401, no CSRF header 403 on mutations, stale step-up 403 on `@RequireStepUp` routes; unguarded routes must be on a short allow-list. Every `/v1` route: no token 401, no scope 403, application B on application A's ids 404; the real controllers and `ROUTES` must agree. `KNOWN_EXCEPTIONS` (with a written reason) is printed. |
| `apps/api/test/security/csrf-headers.spec.ts` | TST-02. 415 for form and text bodies, cross-origin request without the token 403, error envelopes without stack traces, hardening headers and `no-store`, CSP and Permissions-Policy of `install.sh` equal to `e2e/local-server.cjs`. |
| `apps/api/test/security/rate-limits.spec.ts` | TST-02. Login lockout per address and global (fake clock), second-factor cap, auth and general limiters, `/v1` token limiter, per-application budget and headers, WebSocket ticket lockout (registered only when `src/security/ws-ticket.service.ts` exists). |
| `apps/api/test/security/webhook-replay.spec.ts` | TST-02. 300 s window, signature checks with the current and previous secret, deduplication on the event id, audited owner replay, secrets absent from logs. The receiver in the test follows the checklist in [WEBHOOK_DOCUMENTATION.md](WEBHOOK_DOCUMENTATION.md); the SDK's own `verifyWebhook` is tested by `sdk/typescript/test` (`node --test`), outside this package's TypeScript root. |
| `apps/api/test/security/fuzz-schemas.spec.ts` | TST-03. Seeded fuzzing (default seed 20261210; `BZ_FUZZ_SEED=n` to vary it; the seed is printed with every run) of every `/v1` route, the admin POST/PUT/PATCH routes (except restore, update, recovery and apply routes, which start privileged jobs) and every exported `*Input`/`*Query` zod schema. Time-boxed to 45 s per suite. |
| `apps/api/test/security/secret-leak.spec.ts` | TST-04. Creates every kind of one-time secret, then scans all collections, later GET responses and captured console output. |
| `apps/api/test/support/{security-harness,route-registry,totp-clock}.ts` | Shared helpers: two seeded applications plus an application without scopes, the route registry reader, deterministic TOTP. |

Run one file, serially:

```bash
cd apps/api
NODE_OPTIONS=--experimental-vm-modules npx jest test/security/authz-matrix.spec.ts
NODE_OPTIONS=--experimental-vm-modules npx jest test/security          # all of them
```

**When you add a route** (admin or `/v1`) nothing needs to change in the matrix: an admin route without `OwnerSessionGuard` fails "every unguarded one is on the allow-list", and a `/v1` route must be in `ROUTES` with the `@Route(operationId)` decorator. Add a seeded resource to `security-harness.ts` only when a new kind of id appears in a path (then extend `kindOf` and `idOf` in the matrix).

### Dependency audit (SEC-30)

```bash
bash scripts/security/npm-audit.sh                  # needs registry access
bash scripts/security/npm-audit.sh --offline-self-test
```

It prints package, severity, advisory, fix available and exception, and exits non-zero for a high or critical advisory that is not in `docs/security/npm-audit-exceptions.json` (`{"advisories":[{"id":"GHSA-...","package":"...","reason":"...","expires":"YYYY-MM-DD"}]}`) or whose exception has expired. The file starts empty. **The audit has not been run in this phase** (no registry access in the build environment). Run it at integration and write the date, the counts and every exception used in "Recorded runs".

### Test reliability (TST-05)

Root causes found and fixed:

1. **TOTP code two steps ahead.** `rtc-api`, `calls-api` and `ivr-api` specs computed the enrollment code at `Date.now() + 31 s` while the server used the real clock. The server accepts steps -1 to +1, so when the real second was 29 or 59 of a 30 s step the code was two steps ahead and enrollment failed about one run in fifteen. They now use the current step (`new Date()`); specs with an injected clock were already deterministic. New helpers `test/support/totp-clock.ts` (`freshTotp`, `nextTotp`) pick an unused step instead of a fixed offset; use them for new tests.
2. **Restore teardown.** `RestoreService.execute` ran in the background; when the test finished and the database was closed, its error path (`fail()`) hit a closed store and rejected unhandled (seen in `review-fixes.spec.ts` "a restore canceled while draining never reaches the helper"). After `stop()` the background run now ends quietly, and a failure to record a failure is logged instead of thrown. Only the cleanup lines of `src/ops/restore.service.ts` changed.
3. **Shared lock.** Builders and the integrator run jest through one lock (`mkdir` on a lock directory, stale after 40 minutes) so two runs never compete for the CPU and the test database.

### Load and performance (TST-06, OPS-06)

Scripts (all refuse to run unless `BZ_PERF_ACK=dev-server-only` is set; they refuse every address listed in `BZ_PERF_FORBIDDEN_HOSTS` (comma-separated; set it to the production hosts that must never be a target), also through DNS, refuse loopback without `--local`, print the plan and wait 5 seconds):

| Script | Use |
|---|---|
| `scripts/perf/api-load.mjs --target https://HOST --scenario me\|calls-list\|webrtc-session\|ws-ticket\|token --concurrency N --duration S --rate RPS [--json out.json]` | HTTP load on `/v1` with keep-alive. Credentials from `BZ_PERF_CLIENT_ID` and `BZ_PERF_CLIENT_SECRET` (never argv). The `token` scenario stops when the limiter answers 429 and reports after how many requests. |
| `scripts/perf/ws-upgrade-load.mjs --target https://HOST [--wss-host H] --count N --rate R [--lockout]` | Ticketed WebSocket upgrades through nginx (101 expected); `--lockout` then sends 12 invalid tickets and expects ten 401 followed by 403. **This locks the generator's address for 15 minutes.** |
| `scripts/perf/sipp/run-sipp.sh register\|calls --target HOST --users users.csv ...` with `register.xml`, `uac-echo.xml`, `uas.xml` | SIPp REGISTER with digest and call setup to the echo extension 600. `users.csv` comes from the panel (see `users.csv.example`) and is git-ignored. The load generator's address must be allowed in the SIP firewall and ignored by fail2ban for the run, and removed afterwards. |

**Targets to measure** on the dev server (they are targets, not results; record CPU, memory and event-loop delay of the server during each run):

| What | Target |
|---|---|
| `GET /v1/me` | p95 <= 50 ms at 200 req/s |
| `GET /v1/calls?limit=50` | p95 <= 150 ms at 100 req/s |
| `POST /v1/webrtc/session` | p95 <= 150 ms at 20 req/s |
| ws-auth (ticket check plus upgrade) | p95 <= 20 ms at 50 upgrades/s |
| SIP REGISTER | 50/s for 60 s, 0 failures |
| Call setup to echo 600 | 5 calls/s, 50 concurrent, 0 failures, 180/200 latency p95 <= 500 ms |

After a measured run set `calls.limits` (`cpsPerTrunk`, `maxActiveCalls`) and the fraud defaults from the numbers (blueprint section 4: "enforce safe measured limits"). Calls through a carrier trunk stay **BLOCKED** (no carrier).

### Phase 13 specs of the other builders

| Area | Files |
|---|---|
| WebSocket tickets, ws-auth listener, TURN quotas, ticket and quota routes | `test/security/ws-ticket.spec.ts`, `test/http/ws-auth-listener.spec.ts`, `test/http/rtc-hardening-api.spec.ts`, `test/rtc/turn-quotas.spec.ts` |
| Fraud guard, runtime hooks, rendering, helper validators | `test/security/fraud-guard.spec.ts`, `test/telephony/fraud-runtime.spec.ts`, `test/telephony/render-hardening.spec.ts`, `test/agent/helper-sipguard.spec.ts` |
| Suspension, orphans, migration 0011, SIP security routes | `test/apps/app-suspension.spec.ts`, `test/security/orphan-sweeper.spec.ts`, `test/database/migration-0011.spec.ts`, `test/http/sip-security-api.spec.ts` |
| Backups (HMAC, holds, prompts), AI breaker, transcript policy, disclosure, APNs topic, gauges | the specs under (`test/ops/*`, `test/ai/*`, `test/rtc/*`, `test/monitoring/*`) |
| Panel (browser) | `e2e/admin-panel.spec.ts`: the Security and testing guide test and the extended "every page loads" test (written, **not run**: Playwright has not been run since the merge; five browsers) |

### Phase 13 live checks (dev server only; none has run)

1. Upgrade run: `s152_sip_guard` and `s155_hardening` succeed; `nginx -t`; `nginx -V` shows `http_auth_request_module`; `ss -tlnp` shows 3002 on 127.0.0.1 only; an external scan still shows only the ports of before.
2. WSS: `/rtc/ws` without a ticket 401; with a fresh ticket 101 (subprotocol `sip`); the same ticket again 401; the access log line has no `bzt=`; Asterisk sees `127.0.0.2`; ten bad tickets from one address then 403 for 15 minutes.
3. A desk-phone endpoint cannot register over WSS (ACL) while UDP or TCP from its LAN works; the p7 live test is still 31 of 31.
4. Panel softphone on desktop Chrome and Android Chrome with tickets: register, echo 600, reconnect after a network drop through a new ticket; the Flutter sample on a device (BLOCKED if no Android build environment exists).
5. TURN: `nft list table inet betazen_turn` shows the RTP range in force and the meter (`nft -c -f` accepts it); the coturn configuration has the quota values; a relay to a port outside the RTP range carries no traffic; a flood above about 400 packets per second is dropped; 3002 and 9464 are refused as relay ranges.
6. fail2ban: `fail2ban-client status betazen-asterisk`; five wrong REGISTERs from an allowed test address are banned on 5060 and 5061 only (HTTPS still reachable from it); unban from the panel; trunk addresses are in `ignoreip`.
7. Fraud: an outbound call from a SIP phone to `+979...` or `+881...` is refused `fraud_blocked`; international refused in `block` mode; endpoint CPS 1 and concurrency 4 hold under a burst; in direct mode `bz-eplimit` is accepted by the helper validator and by Asterisk (`dialplan show bz-eplimit`).
8. Application disable: its endpoints are disabled, the registration is gone after apply, a live call ends with `app_disabled`, enable restores; the orphan sweeper flags a hand-made orphan (create it in the database of the dev server only).
9. Backups: the archive lists `var/lib/betazen-prompts/...`; restore scope `prompts` restores a deleted prompt with the right owner and mode; a held backup survives prune with keepLast=1; a fetched sidecar with a changed `sha256` is refused (409).
10. Systemd: `systemd-analyze security` scores before and after for `betazen-api`, `betazen-agent`, `asterisk`, `coturn`, `mongod`; every service is active after the upgrade; an apply job, a backup and a TURN apply still work; the monitoring page still shows service states.
11. TLS: `openssl s_client -tls1_2 -cipher 'AES128-SHA'` is refused; the cipher list matches the policy; the `Server:` header has no version.
12. Performance runs (above) recorded here, then `calls.limits` and the fraud defaults set from the measurements.
13. A five-browser e2e run of the new panel pages (SIP security, WebRTC quotas tab, disclosure templates, backup badges, the Security and testing guide).

Blocked until the owner provides input: cost rate cards (spend caps), AI provider keys (breaker against real providers), S3-compatible storage (hold release), SMTP (alert email), an APNs `.p8` key and an iOS build, registry access (`npm audit`), a carrier trunk (trunk-side limits and load).

### Recorded runs

See the section **Recorded runs** at the end of this document (PENDING: the coordinator records the full-suite and browser runs there).

## Phase 15 tests and live checks

Status: IMPLEMENTED. Targeted specs passed (see "Reported targeted runs"); nothing is VERIFIED until the live checks below.

| Area | Specs |
|---|---|
| Setup wizard, readiness report | `apps/api/test/setup/wizard.spec.ts`, `report.spec.ts` |
| Server discovery, exposure, services | `apps/api/test/server/discovery.spec.ts`, `exposure.spec.ts`, (no spec file exists for this) |
| SSH keys and hardening | `apps/api/test/server/ssh-keys.spec.ts`, `ssh-service.spec.ts`, `apps/api/test/agent/ops-p15.spec.ts`, `helper-p15.spec.ts` |
| Logging, `.env.example`, migration 0013 | `apps/api/test/logging/json-console.spec.ts`, `test/system/env-example.spec.ts`, `test/database/migration-0013.spec.ts` |
| Admin API (setup, server, SSH) | `apps/api/test/http/setup-server-ssh-api.spec.ts` |
| Email OTP and fallback, alerts | `apps/api/test/auth/email-otp.spec.ts`, `otp-fallback.spec.ts`, `test/http/config-diagnostics-supervision-api.spec.ts` (default state only; the alert service itself has no spec file), (no spec file exists for this) |
| WebAuthn | `apps/api/test/auth/webauthn.spec.ts`, `cbor-cose.spec.ts` (software authenticator in `test/support/soft-authenticator.ts`) |
| Configuration Center and drift | `apps/api/test/config-center/diff.spec.ts`, `drift.spec.ts`, `config-center.spec.ts`, `test/http/config-diagnostics-api.spec.ts` |
| Secret rotation, master-key versions, validate-only Asterisk check (AGT-02) | `apps/api/test/config-center/secret-ops.spec.ts` (key add and re-encryption interrupted at every step, nothing unreadable), `test/agent/helper-agt02.spec.ts` (real helper functions in bash, argv mapping, no secret in output), `test/http/config-diagnostics-api.spec.ts` (step-up, typed phrase, no secret in the job parameters) |
| Diagnostics | `apps/api/test/diagnostics/sip-options.spec.ts`, `diagnostics.spec.ts` (catalog invariants and the runner's time limits) |
| Supervision | `test/http/config-diagnostics-supervision-api.spec.ts` (settings only; the supervision actions have no spec file), `test/http/config-diagnostics-supervision-api.spec.ts` (settings only; the supervision actions have no spec file) |
| Panel (browser) | `e2e/admin-panel.spec.ts`: the Phase 15 tests and the extended "every page loads" test (written, **not run**: Playwright has not been run since the merge) |

The panel is checked in this phase by `npm run build -w @betazen/admin-web` (type check and bundle) only. There is no unit test runner for the panel code; the Markdown renderer and the search are exercised by the browser tests.

How to run: `cd apps/api && NODE_OPTIONS=--experimental-vm-modules npx jest --maxWorkers=3`; browser tests as described above for the other phases. One jest run at a time.

### Phase 15 live checks (dev server only; none has run)

1. Migration 0013 applies twice; the service role cannot remove `security_alerts`.
2. Setup wizard "Check all" on the real server: evidence matches reality (OS, NTP, services, DNS, TLS, SIP runtime); the readiness report contains no secrets.
3. Discovery job: the snapshot is produced, listeners show process names, no unexpected public listener (27017, 6379, 8088, 5038, 9464, 3000, 3001 closed or loopback).
4. Service control: restart coturn, fail2ban and nginx (nginx -t first); an Asterisk restart with an active call is refused without the typed phrase; a `betazen-api` restart reconnects the panel.
5. Reboot: schedule and cancel only, unless the owner approves a real reboot.
6. SSH: key fingerprints match `ssh-keygen -lf`; add a test key, verify login, harden, confirm with a new login; second run: let the timer expire and see the automatic rollback; revert; access log summary. Needs the owner's key and presence. Never on the production server.
7. Email OTP (needs SMTP): activation code received, sign-in asks email code and TOTP; break SMTP and the console-token fallback works; alert mails for new sign-in, failed verification and a configuration change.
8. WebAuthn (needs a production admin hostname and an authenticator): register, sign in with the key, step-up with the key, counter increases, remove.
9. Configuration Center: Asterisk revision diff; hand-edit a non-secret managed file and see drift by the timer and by scan; accept one file and reconcile another.
10. Diagnostics: run all; SIP OPTIONS answered by Asterisk; results and fixes are sensible; report download.
11. Supervision (needs two registered phones): internal call, listen, whisper (agent hears, caller does not), barge, stop; notice prompt played; refused for an application call by default; nothing in the application's webhooks.
12. JSON logs in `journalctl -u betazen-api -o cat` contain no secret values; `logrotate -d` passes; the journald drop-in is applied.
13. Documentation Center: all documents listed, search works, deep links from the wizard and the diagnostics work, the CSP shows zero violations.
14. `sudo bash install.sh --uninstall --dry-run` prints the plan on the dev server (dry run only; never a real uninstall without the owner's approval).

Blocked until the owner provides input: SMTP account, production admin hostname, an authenticator, SSH key, two SIP phones, a carrier trunk, S3-compatible storage.

## Phase 5 tests and live checks

Status: targeted runs reported (see "Reported targeted runs"); no full run recorded. Nothing below is VERIFIED.

Automated (jest, full suite once by the integrator with `--maxWorkers=3`): `test/network/{cidr,planner,discovery,changes,firewall,admin-access,wg-keys,vpn,sip-probe,hardware,handoff,routeros-gen,routeros-parse,routeros-api,artifacts,carrier-transport}.spec.ts`, `test/agent/{ops-network,helper-network}.spec.ts`, `test/database/migration-0012.spec.ts`, `test/http/{network-api,infra-api}.spec.ts`, `test/public-api/no-network-routes.spec.ts`.
Browser (Playwright, in `e2e/admin-panel.spec.ts`, not run yet): the network pages are in "every page loads" (no console error, no sideways scroll); one test for Network & VPN, Planner and Firewall (empty states, host-bits message, overlap refusal, deny-without-source, SSH and never-public guards); one for Hardware, MikroTik, VPN and Downloads (carrier fields start empty and marked, generated file shows "Runs on: MikroTik Terminal" and the `/import` command, API card BLOCKED, public key validation).
Panel build: `npm run build` in `apps/admin-web` (typecheck plus Vite).

Live checks on the dev server (none run yet):

1. Discovery shows the real interface, default route, sshd port(s) and your SSH client address; `discovery.json` and `wg.json` contain no private keys or pre-shared keys.
2. Firewall: add `allow udp 9 from 192.0.2.0/24`, apply with 120 s, let it expire: the rule is gone and the SSH session lives; apply again and confirm: it stays; a deny covering your own address is refused.
3. The rollback survives `systemctl restart betazen-api` during the countdown.
4. Management VPN: enable, apply, confirm; server-generated owner peer; download once (second attempt 410); import on a laptop; handshake under 3 minutes; open the panel through the tunnel; diagnostics green.
5. Revoke the peer: handshake stops and ping fails; rotate works.
6. Admin access restricted to the management VPN and your current address: apply from the VPN and confirm; the panel from another address is refused; `/v1` and the ACME challenge stay reachable; a list that excludes you is refused; an unconfirmed change restores open access by timer.
7. Office VPN with a RouterOS CHR (or a Linux peer): the generated `.rsc` imports cleanly twice, handshake, route lookup of a test carrier network through `wg-bzoffice`, paste verification shows verified.
8. Carrier transport: with a test handoff (test network on the CHR side and a SIPp responder), the SIP page shows pending, apply binds `10.240.20.1:5071`, the SIP OPTIONS probe is answered.
9. Reboot: `wg-quick@wg-bz*` up and Asterisk's carrier transport bound after WireGuard.
10. `install.sh` re-run leaves `wg-bz*.conf`, keys and the admin-access snippet unchanged; `bash -n` clean; `ufw status` unchanged.
11. External port scan: only 22, 80, 443 and the WireGuard UDP ports.
12. Backup note: WireGuard keys are not in backups; after a restore onto a new server, re-apply the VPN and re-issue the peer files.

Blocked until the owner or others provide input: operator handoff sheets and written VPN-carriage permission, the physical CRS326/CCR2004 (or a RouterOS CHR), dedicated read-only router credentials, an authorized test number for the bidirectional RTP test.

## Spec inventory (generated from the tree)

This list is the content of `apps/api/test/**/*.spec.ts` on `main` when this section was written (210 spec files in 25 folders), plus the browser file `e2e/admin-panel.spec.ts`, the helper tests (bash functions extracted from `deploy/bz-helper`, in `test/agent/helper-*.spec.ts`), the SDK tests (`sdk/typescript/test`, `sdk/dart/test`) and the shell tests (`scripts/test-installer-flags.sh`). A spec file named elsewhere in the documents that is not in this list does not exist; earlier versions of the documents named several that were never created (for example specs for the SMTP client, the supervision actions, the security alert service, the `/v1/billing` and `/v1/compliance` routes, the admin monitoring and billing API, and the barge-in logic). Those areas are listed as not covered by a dedicated spec in the tracker.

| Folder | Specs |
|---|---|
| `test/agent` (14) | `agent`, `helper-agt02`, `helper-backup-hardening`, `helper-installer-bughunt`, `helper-network`, `helper-network-lockout`, `helper-ops`, `helper-p15`, `helper-sipguard`, `helper-validator`, `helper-validator-meta`, `ops-network`, `ops-p15`, `ops-phase12` |
| `test/ai` (15) | `agent-config`, `circuit-breaker`, `disclosure-templates`, `dsp`, `event-mapping`, `media-engine`, `provider-service`, `providers`, `providers-azure-google`, `rtp`, `transcript-crypto`, `transcript-policy`, `translation-tracks`, `usage-budgets`, `vad-pacer` |
| `test/apps` (10) | `app-suspension`, `applications`, `binding`, `bizenly-mapping`, `profiles`, `rate-limit`, `review-fixes`, `safe-post-total-timeout`, `tenancy`, `usage` |
| `test/auth` (5) | `cbor-cose`, `email-otp`, `otp-fallback`, `owner-auth`, `webauthn` |
| `test/billing` (3) | `money`, `rating`, `review-fixes` |
| `test/config-center` (4) | `config-center`, `diff`, `drift`, `secret-ops` |
| `test/database` (9) | `legacy-import`, `migration-0008`, `migration-0009`, `migration-0010`, `migration-0011`, `migration-0012`, `migration-0013`, `migration-0014`, `migrator` |
| `test/diagnostics` (2) | `diagnostics`, `sip-options` |
| `test/domains` (7) | `collector-tls`, `dns-check`, `dns-provider`, `dns-provider-powerdns`, `domain-service`, `tls-renew`, `tls-test` |
| `test/events` (6) | `backoff`, `call-event-router`, `event-stream`, `outbox`, `signing`, `webhook-worker` |
| `test/http` (25) | `admin-api`, `ai-hardening-api`, `bizenly-isolation`, `calls-api`, `command-center-api`, `config-diagnostics-api`, `config-diagnostics-supervision-api`, `events-admin-api`, `hardening`, `infra-api`, `integrations-api`, `ivr-api`, `network-api`, `public-v1`, `public-v1-ivr`, `public-v1-rtc`, `rtc-api`, `rtc-hardening-api`, `setup-server-ssh-api`, `sip-api`, `sip-security-api`, `sip-wp2-api`, `tenancy-admin-api`, `waapi-status`, `ws-auth-listener` |
| `test/jobs` (3) | `job-service-page`, `op-labels`, `redact` |
| `test/logging` (1) | `json-console` |
| `test/meta` (10) | `calls`, `connection`, `followup`, `fraud-seam`, `model`, `ops-meta`, `render`, `route-scope`, `v1-meta`, `webhook-permissions` |
| `test/monitoring` (5) | `hardening-gauges`, `host-metrics`, `metrics-server`, `prometheus`, `rtp-quality` |
| `test/network` (19) | `admin-access`, `artifacts`, `carrier-transport`, `changes`, `cidr`, `discovery`, `firewall`, `handoff`, `hardware`, `lockout`, `mikrotik-service`, `planner`, `routeros-api`, `routeros-gen`, `routeros-parse`, `sip-probe`, `vpn`, `vpn-lockout`, `wg-keys` |
| `test/ops` (14) | `age-keys`, `backup`, `backup-hardening`, `compliance`, `drain`, `import-setting-key`, `optout-enforcement`, `recovery`, `release-manifest`, `release-pipeline`, `restore`, `review-fixes`, `s3-client`, `update` |
| `test/public-api` (4) | `binding-rules`, `idempotency`, `no-network-routes`, `openapi` |
| `test/rtc` (7) | `apns-topic`, `devices`, `ice`, `push`, `ring-runtime`, `turn-probe`, `turn-quotas` |
| `test/security` (12) | `authz-matrix`, `csrf-headers`, `fraud-guard`, `fuzz-schemas`, `orphan-sweeper`, `primitives`, `rate-limits`, `secret-leak`, `spend-watcher-managed`, `storage`, `webhook-replay`, `ws-ticket` |
| `test/server` (4) | `discovery`, `exposure`, `ssh-keys`, `ssh-service` |
| `test/setup` (2) | `report`, `wizard` |
| `test/system` (4) | `env-example`, `install-hardening`, `self-test`, `system-info` |
| `test/telephony` (11) | `ari-client`, `call-model`, `call-runtime`, `cdr-ingest`, `did-policy-runtime`, `fraud-runtime`, `recording`, `render`, `render-hardening`, `sip-service`, `sip-wp2` |
| `test/voice` (14) | `did-routes`, `did-routing`, `ivr-engine`, `ivr-graph`, `ivr-nodes`, `ivr-nodes-live`, `ivr-runner`, `ivr-tasks`, `ivr-versions`, `orchestrator-fixes`, `prompts`, `review-fixes`, `ring-handover`, `runtime-hooks` |

### Specs added in the gap round (0.7.0 to the next release)

| Area | Specs |
|---|---|
| Release pipeline (INS-11) | `test/ops/release-pipeline.spec.ts` (throwaway key, sign, publish, bootstrap over file://, the installer chain, traversal, link and tamper refusals, channel pointer), `test/ops/release-manifest.spec.ts`, `test/ops/update.spec.ts` |
| Installer flags (INS-08) | `scripts/test-installer-flags.sh` (bash only, no root; 33 cases at the last report) |
| Trunks, numbers, routing, channels | `test/telephony/sip-wp2.spec.ts`, `test/http/sip-wp2-api.spec.ts`, `test/voice/did-routing.spec.ts`, `test/telephony/did-policy-runtime.spec.ts`, `test/database/migration-0014.spec.ts` |
| IVR nodes, handover | `test/voice/ivr-nodes.spec.ts`, `ivr-nodes-live.spec.ts`, `ivr-tasks.spec.ts`, `ring-handover.spec.ts`, `test/apps/safe-post-total-timeout.spec.ts` |
| Command Center, admin contract | `test/jobs/*.spec.ts`, `test/http/command-center-api.spec.ts` |
| Configuration Center, secrets | `test/config-center/*.spec.ts`, `test/http/config-diagnostics-api.spec.ts`, `test/agent/helper-agt02.spec.ts`, `test/diagnostics/diagnostics.spec.ts` |
| TLS and DNS | `test/domains/tls-renew.spec.ts`, `tls-test.spec.ts` (a real handshake against a local TLS server; skipped when `openssl` is missing), `dns-provider-powerdns.spec.ts`, `collector-tls.spec.ts` |
| AI | `test/ai/providers-azure-google.spec.ts`, `translation-tracks.spec.ts`, `transcript-crypto.spec.ts` |

### Reported targeted runs (from the work reports; not a recorded full run)

All runs went through the shared locked runner on a heavily loaded machine; several suites needed a long `--testTimeout` because the in-memory MongoDB did not start within the 60 s hook limit. Counts are as the reporting agent gave them. None of them is a full-suite run.

| Run | Result |
|---|---|
| `test/database/migration-0008, 0012, 0013, 0014` (documentation work, 2026-12-13) | 4 suites passed, 17 tests passed |
| Phase 13 fix: `ws-ticket` and `fraud-guard` | 2 suites, 31 tests passed |
| Phase 5: `migration-0012` + `admin-access` | 13 of 13; `planner` + `changes` 22 of 22; `handoff`, `vpn`, `hardware`, `artifacts`, `mikrotik-service` 5 suites, 69 tests (after the fix 68 of 69 passed in the last Phase 5 fix run; one failure was open) |
| Phase 11: `fraud-seam`, `binding-rules`, `helper-validator-meta` | 3 suites, 25 tests passed; `test/meta` + `binding.spec` 77 of 79 before the last stub fix, then `calls` + `fraud-seam` 14 of 14; six application suites 67 of 67 |
| Phase 15: `helper-p15` + `ssh-service` | 2 suites, 14 tests passed (final); broad run 13 suites, 75 tests, 70 passed before the fixes |
| Release pipeline: `release-pipeline`, `update`, `release-manifest` | 3 suites, 31 tests passed (final); `scripts/test-installer-flags.sh` 33 passed |
| SIP: `did-routing` 8, `sip-wp2` 15, `migration-0014` 1, `did-policy-runtime` 9, `sip-wp2-api` 5; after the fix run 4 suites, 50 tests | passed. `sip-api.spec` had one failure at the time (job output redaction changed a line the test expected; reported to the owner of that work) |
| IVR and handover: `ivr-nodes` 17, graph + engine + tasks 33, `ring-runtime` + `ivr-runner` 36, `ivr-nodes-live` + `ring-handover` passed | passed. `runtime-hooks` had one failure (`fraud_blocked` instead of `conflict`) that was not resolved in the reports |
| Command Center: `test/jobs` 12 tests, `command-center-api` 10 tests | passed |
| Configuration Center and agent ops: `config-center`, `helper-p15`, `helper-agt02`, `ops-p15`, `jobs` | 10 suites, 69 tests passed; the fix round ran 17 suites, 148 passed, 2 skipped, 0 failed (`jobs`, `command-center-api`, `config-center`, `domains`, `helper-agt02`, `agent`) |
| TLS: `tls-renew` 6, plus `dns-provider-powerdns`, `tls-test`, `collector-tls` | passed (24 passed, 0 skipped in the combined run after the fake was fixed) |
| AI: `transcript-crypto` 4, `providers-azure-google` + `providers` 30, `translation-tracks` 6, `recording` | passed; the `providers` retry change and the later recording changes were not all re-run |

Typecheck: the reports show `tsc` clean for `apps/api` and `apps/admin-web` at the end of each package; the integrator re-runs both.

**Not run (all pending, no result exists):** the full jest suite, Playwright (any browser, including every test added to `e2e/admin-panel.spec.ts` by the gap round), every live check listed in this document, `scripts/live/ins13-drill.sh`, the helper tests that need `jq` and `flock` (skipped on the Windows build machine), and the load scripts.

## Recorded runs

Recorded on the Windows build machine for release 0.8.0 (2026-12-13). The machine was fully loaded (other builds were running), so timings are long and a few tests hit their time limit; those suites were run again on their own. TST-05 asks for three consecutive green full runs with `--maxWorkers=3`: that was reached on GitHub Actions (last rows of the table). Nothing here is a live check; no row in the tracker is VERIFIED by these runs.

| Date | What | Result |
|---|---|---|
| 2026-12-13 | `npm run typecheck` (api and admin-web), after every change of the day | clean |
| 2026-12-13 | Playwright, chromium (whole `e2e/admin-panel.spec.ts`, fresh build) | 36 passed, 2 skipped, 0 failed (25.7 min) |
| 2026-12-13 | Playwright, firefox | 36 passed, 2 skipped, 0 failed (27.5 min) |
| 2026-12-13 | Playwright, webkit | 36 passed, 2 skipped, 0 failed (30.9 min) |
| 2026-12-13 | Playwright, mobile-chrome | 36 passed, 2 skipped, 0 failed (25.6 min) |
| 2026-12-13 | Playwright, mobile-safari | 36 passed, 2 skipped, 0 failed (30.2 min) |
| 2026-12-13 | Full jest suite, run 1 (211 files in 6 chunks, `--maxWorkers=2`) | 1919 passed, 13 skipped, 11 failed. The failures: 3 test-timing faults fixed in the tests (TOTP window, a suite compiled before an edit), 1 real defect fixed (TURN quota burst admitted nobody), 1 source check updated for the new installer restart rule, 1 fixture label the job-log redactor rightly hid (renamed), and 5 ring-handover timeouts under load (run again below) |
| 2026-12-13 | Suites that failed in run 1, and suites changed after it, run again on their own | All passed: helper-installer-bughunt2 8/8, ring-handover 5/5, runtime-hooks 14/14, fraud-guard 21/21, call-runtime 40/40, admin-api 15/15, webhook-permissions 13/13, ring-runtime 25/25, authz-matrix 12/12, command-center-api and redact 30/30, mikrotik-defaults and routeros-gen 23/23. Earlier tries of some of these failed only on setup timeouts: every test built a new database, which took minutes on a machine at 100% CPU. Tests now reuse migrated databases (`test/support/mongo-db.ts`, checked by `test-store-pool.spec.ts`, 3/3) |
| 2026-12-13 | Full jest suite, run 2 (213 files in 6 chunks). **Not a green run**, and source files changed while it ran | 1887 passed, 13 skipped, 7 failed, and 5 files did not run: `meta/calls`, `meta/route-scope`, `call-runtime`, `waapi-status`, `legacy-import` were compiled in the middle of an edit. The 7 failures: `migrator` (its own mongod took over 10 s to start), `ring-runtime` (checked before the loser of a race was refused), `webhook-worker` (30 ms test backoff used up before the check), `email-otp` (MongoDB's TTL monitor deleted the token of a test on a fixed clock; now off in the shared test database), `devices` (14 requests outlasted the one-minute limit window), `update` and `ivr-nodes-live` (8 s and 4 s test limits; that load alone was the cause is not proven). All seven tests are changed; the re-run of all 12 files is pending |
| 2026-12-13 | GitHub Actions (Ubuntu 24.04) on commit `e8467da`: full jest suite in four shards. **Not a green run** | 1969 passed, 2 skipped, 1 failed. The failure (`ops/release-pipeline`) was a real security defect that shows only on Linux: an archive with a link near its start and thousands of entries after it passed the archive check. Fixed in 0.8.1. This run includes the new `call.failed` cases (`meta/calls`, `meta/fraud-seam`) and every file that failed or did not compile in run 2. Open-stream count of job events: no test reproduces that failure, the fix is from reading the code |
| 2026-12-13 | GitHub Actions on commit `e8467da`: Playwright on chromium, firefox, webkit, mobile-chrome and mobile-safari | each browser: 32 passed, 5 skipped, 1 failed (the Hardware page MikroTik test, the same on all five: the Device selector had no exact accessible name). Changed in 0.8.1, run again by the next push |
| 2026-12-13 | GitHub Actions on commit `00c0b73` (0.8.1): full jest suite and Playwright on five browsers. **Not a green run** | Playwright: each browser 36 passed, 2 skipped. Jest: 2102 passed, 2 skipped, 2 failed. Both failures were races in the tests themselves (`events/call-event-router-call03` looked for an event in the moment between the state and the event; `database/test-store-pool` assumed no other jest worker uses the pool) |
| 2026-12-13 | GitHub Actions on commit `0cd12a0` (same product code as release 0.8.1, the two tests corrected). **First green full run** | Jest: 2104 passed, 2 skipped, 0 failed (220 files). Playwright: chromium, firefox, webkit, mobile-chrome, mobile-safari: each 36 passed, 2 skipped, 0 failed, 0 flaky |
| 2026-12-13 | **Live:** upgrade of the development server from 0.8.0 to 0.8.1 (`install.sh`) | completed in one run: migration 0017, 17 migrations, audit chain intact, all services active, panel, `/v1` and TURN over TLS reachable from outside with trusted certificates, the new routes answer 401 without a login. Not tried live: a call, a recording, an attended transfer, park |
| 2026-12-13 | **Live:** upgrade of the development server from 0.6.1 to 0.8.0 (`install.sh`, Ubuntu 24.04, no calls in progress) | First run stopped in `s130_admin_site` (invalid nginx rule) and could not enable coturn (wrong wildcard check). With both faults corrected in the bundle (the fixes are in 0.8.1) the second run completed: 16 migrations, audit chain intact, all services active, panel and `/v1` answer 200 over trusted HTTPS from outside, coturn on 3478 and 5349. Warning left: `/rtc/ws` did not answer 101, because no WebRTC endpoint exists yet. No call was made |
| 2026-12-13 | GitHub Actions on commit `9dba00a` (0.8.2, the new sidebar) | Jest: 2104 passed, 2 skipped, 0 failed. Playwright: chromium, firefox and webkit 36 passed each; mobile-chrome and mobile-safari 33 passed, 1 failed each: the new scroll-position check read the position before the new page was shown. The panel itself was measured on both phone sizes: all 39 pages open at their top and none is too wide |
| 2026-12-13 | GitHub Actions on commit `867ff69` (same product code as release 0.8.2, that check corrected). **Green** | Jest: 2104 passed, 2 skipped, 0 failed. Playwright: each of the five browsers 36 passed, 2 skipped, 0 failed, 0 flaky |
| 2026-12-13 | **Live:** upgrade of the development server from 0.8.1 to 0.8.2 (`install.sh`) | completed in one run, no migration; all services active, the public panel serves the new build |
| 2026-12-13 | Backend suite, three consecutive finished green runs (TST-05) | **3 of 3**: `0cd12a0`, `9dba00a`, `867ff69` (a run in between, `391c26f`, was cancelled by a newer push) |
| 2026-12-14 | Test harness fix (local runs inside an AI coding tool): the MongoDB 7.x driver added `env.agent` to the hello metadata when it saw `CLAUDECODE`/`AI_AGENT`/etc., and the mongod 8.0 binary rejected the handshake, so every spec that connects failed on this machine (not in CI). Fixed by `apps/api/test/support/no-agent-metadata.cjs` (jest `setupFiles` + required by the global setup); a no-op in CI/production | local DB specs that had been failing now pass: `migrator` 13/13, `migration-0008` 4/4 |
| 2026-12-14 | 0.8.3 fixes verified locally (Windows machine, after the harness fix above): the install-health ARI abort and the update/restore race | `ops/update.spec` + `ops/restore.spec`: 20/20 passed, including the two new race tests ("stands down with no orphan lock if a restore/update claims its lock in the race window"). Typecheck (api + admin-web) clean. Full five-browser + four-shard run is on GitHub Actions for the 0.8.3 push |
| 2026-12-14 | GitHub Actions on `db55a62` (0.8.3). **Not green** (superseded by 0.8.4) | Five browsers 36 passed each (0 failed); jest shards 1/2/4 green; shard 3 failed one test: `public-api/openapi.spec` — the generated Dart SDK model file still carried an old API version while the TS SDK had been bumped, so the SDK-match check tripped. Fixed in 0.8.4 (both SDK files now carry the release version) |
| 2026-12-14 | Three adversarial bug-hunt rounds (read-only subagents, each finding verified by a second) on the installer/deploy/ops/security surface: round 1 install.sh + bz-helper + scripts + ops/server/security; round 2 auth/crypto + /v1 authz + tenant isolation; round 3 agent allowlist + job queue + config-center | 3 real bugs found and fixed (installer health abort, update/restore race, owner-lockout recovery); every other candidate refuted or clean. `auth/owner-auth.spec` 24/24 including the new SEC-13 `owner unlock` test |
| 2026-12-14 | Fourth bug-hunt round covering the rest of the repo: call runtime (telephony/voice/rtc), the admin-web React frontend (52 pages), and the remaining backend modules (network, domains, billing, diagnostics, monitoring, notify, integrations, meta, setup, system) | rest-backend clean; 2 low-severity fixes: the in-panel docs TOC/anchor for repeated headings (`admin-web/src/docs/markdown.tsx`, CONFIRMED) and fail-closed ordering of the supervision barge notice (`telephony/supervision.service.ts`, consistency hardening). Typecheck (api + admin-web) clean; `public-api/openapi.spec` 6/6 for the SDK bump. 0.8.5 |
| 2026-12-15 | Release 0.9.0 (Bizenly deep integration), local run on the development PC (Windows, MongoDB of the test harness, stubs for ARI, Meta and push) | **jest on the final code, two runs that together cover `test/bizenly`, `public-api`, `apps`, `events`, `billing`, `database`, `security`, `ai`, `http`, `meta`, `rtc`, `telephony`, `voice`: 156 suites, 1674 tests, 0 failed.** The other groups (`auth`, `agent`, `config-center`, `diagnostics`, `domains`, `jobs`, `logging`, `monitoring`, `network`, `ops`, `server`, `setup`, `system`) ran earlier the same day, before the last review fixes: 100 of 101 suites passed (903 tests); the one failure was the authorization matrix, whose table had no valid request bodies for the new call-control routes and expected a bearer check on the `?t=` recording audio route; the test was extended and passes (12 of 12). These groups were not re-run locally after the last fixes; GitHub Actions runs everything. Typecheck of the API, the panel and the TypeScript SDK: clean. SDK tests: TypeScript 20 of 20, Dart analyze clean and 11 of 11. Panel `vite build`: ok. Playwright on chromium, whole suite: 50 passed, 0 failed, 2 skipped. Review: three multi-agent rounds (82 findings in the first, 7 in an independent re-review of the fixes), see CHANGELOG `[0.9.0]` | Not run: firefox, webkit and the mobile projects locally; any live check (no Bizenly backend, Meta account, trunk, phone, AI key) |
| 2026-12-15 | GitHub Actions on `ffdda6b` (0.9.0). **Not green**: only the new Bizenly browser specs failed | jest shards 1 to 4 green (621 + 629 + 613 + 611 = 2474 passed, 0 failed); typecheck, audit, shell, build-web green; chromium and webkit 50 passed each. firefox failed 3 (the specs asked for the `microphone` permission, which firefox does not know), mobile-chrome and mobile-safari failed 2 each (the specs clicked the side list of sections, which phones replace by a "Section" select). Both are faults of the test files, fixed in the next commit; locally the Bizenly specs then pass on firefox, mobile-chrome and mobile-safari (13 passed, 1 skipped each) | See the next GitHub Actions run |
| 2026-12-15 | GitHub Actions on `681a20b` (0.9.0). **Green** (run 49533611426) | jest shards 1 to 4: 2474 passed, 0 failed (245 files); five browsers (chromium, firefox, webkit, mobile-chrome, mobile-safari): 50 passed, 0 failed, 2 skipped each; typecheck, audit, shell, build-web green | Not covered by CI: any live check (Bizenly backend, Meta, trunk, phone, AI keys), the upgrade of a real 0.8.x server |
| 2026-12-16 | Release 0.9.1, local run on the development PC (Windows, Git Bash): `apps/api/test/ops/online-install.spec.ts` (the online mode of `install.sh` against a fake signed and unsigned release over `file://`) | 15 tests passed |
| 2026-12-16 | Release 0.9.1, same machine: `apps/api/test/system/installer-helpers.spec.ts` (`fmt_dur`, the apt lock wrapper and update retry, the build step with its progress line, `build_jobs`, retried downloads) | 11 tests passed |
| 2026-12-16 | Release 0.9.1, same machine: `bash scripts/test-installer-flags.sh` | 33 passed |
| 2026-12-16 | Release 0.9.1: `scripts/test-online-install.sh` (real pipe, root, systemd `--detach`, second command attaching to a running run) | Linux, root and systemd are needed, so it did not run on the Windows machine. It runs in CI as the job `installer-online` (next rows) |
| 2026-12-16 | GitHub Actions on `52d7e07` (0.9.1). **Not green** | The job `installer-online` failed: piped from another program, bash stopped reading the script at `exit`, so the sending side ended with a broken pipe (status 141; `curl` would print a write error at the end of an installation). The other finished jobs were green; the run was then cancelled by the next push. Fixed in `ed58946`: the online mode reads the rest of the piped script before the long work; a test for it was added to `online-install.spec.ts` |
| 2026-12-16 | GitHub Actions on `ed58946` (0.9.1). **Green** (run 49764498004) | jest shards 1 to 4: 621 + 644 + 624 + 611 = 2500 passed, 2 skipped, 0 failed (247 files); five browsers (chromium, firefox, webkit, mobile-chrome, mobile-safari) 50 passed and 2 skipped each, 0 failed, 0 flaky; `shell` (with `bash -n` of the scripts and `test-installer-flags.sh`), `typecheck`, `build-web`, `audit` and `installer-online` (`scripts/test-online-install.sh`: real pipe, root, systemd `--detach`) succeeded |
| 2026-12-16 | Release workflow after that run (run 49769660551): first GitHub release | `v0.9.1` published at 09:59 UTC, **unsigned** (the workflow warned that `RELEASE_SIGNING_KEY` is not set). Files: `release-manifest.json`, `betazen-sip-0.9.1.tar.gz` (2300897 bytes), `install.sh`, `SHA256SUMS`; no `release-manifest.json.sig` and no `release-signing.pub` (both answer 404). The published `install.sh` has the same SHA-256 as the one in `main` and as `installerSha256` in the manifest |
| 2026-12-16 | Download path of the one-command line against the real release, from the development PC (Windows, Git Bash): the script piped from `raw.githubusercontent.com`, with the test switches so that it needs no root, unpacks into a temporary directory and stops before the bundled installer starts. **Not an installation** | newest release found (0.9.1), warning that it is not signed, archive size and SHA-256 match the manifest, unpacked; both sides of the pipe ended with status 0 |
| (pending) | Live checks on the dev server (sections 3 and the phase live checks) | only the three upgrades above; the checks themselves are not run |
| 2026-12-13 | Helper tests that need `jq` and `flock` (Linux only) | run by GitHub Actions since `e8467da` (part of the jest run above) |

## Release 0.9.0: Bizenly deep integration tests and live checks

Status rule (ADR-121 applies): a row is TESTED only when a spec file exists and a targeted run of it was reported as passing; the full local run of the final 0.9.0 code is the 2026-12-15 row of the run log above; **no live run of 0.9.0 exists**, so nothing is VERIFIED. The numbers below are the test cases the builders reported for their last targeted run (one spec file at a time, from `apps/api`, with the real MongoDB of the test harness and stubs for ARI, Meta and the push providers).

### Specs added or changed (API, jest)

| Spec file | Covers | Last reported targeted run |
|---|---|---|
| `test/bizenly/foundation.spec.ts` | registries, model transitions and helpers, contract invariants, scopes and error codes | written (wave 0) |
| `test/database/migration-0018.spec.ts` | the migration: collections, validators, indexes, backfills, idempotent re-run | written (wave 0) |
| `test/public-api/app-security.spec.ts` | IP allow-list at token issue and per request, token lifetime, credential rotation with overlap, API request log (no bodies) | written (wave 0) |
| `test/public-api/call-control.spec.ts` | call-control and recording routes: state checks, ownership, capability answers | written (wave 0) |
| `test/public-api/openapi.spec.ts` | every route has a handler, SDK files are current, infra-word path check (changed to include the new controllers) | written |
| `test/bizenly/workstations.spec.ts` | provision (owner and application modes, caps, concurrent duplicate creates), isolation, optimistic update, suspend, archive, reactivate, decommission (with MOCKED neighbour services) | 21 of 21 passed at the last run (review round included) |
| `test/bizenly/did-lifecycle.spec.ts`, `did-inventory.spec.ts` | reserve, expiry, assign, bulk assign, transfer, defaults, owner assign and release, sharing rule, lists, filters, history, usage, CSV | 20 of 20 and 8 of 8 passed (lifecycle at the review round; inventory at the first run) |
| `test/bizenly/did-release.spec.ts` | release flow, live calls (wait, terminate, deadline), crash resume after each step, concurrent workers, the D9 gate, quarantine end, isolation of the next holder | 24 passed |
| `test/bizenly/did-health.spec.ts` | classification thresholds, trunk down, verify, recommend, replace (with minimal fake neighbour services), binding | 29 of 29 passed |
| `test/bizenly/capacity.spec.ts` | allocation commit, gate admit and release, direction and per-DID limits, cps, minutes, AI sessions, tick repairs | 23 of 23 passed at the last run |
| `test/bizenly/resources.spec.ts` | resource dashboard counts, usage report, `usage.updated`, `billing.reconciled`, rental by history (rater) | 8 of 8 passed |
| `test/bizenly/sync.spec.ts`, `integration.spec.ts` | snapshot, changes, cursor expiry, reconciliation repairs, resync, capabilities, health transitions, bootstrap evidence | 10 of 10 and 6 of 6 passed |
| `test/bizenly/api-core.spec.ts` | HTTP: authentication, version header, `app_not_eligible`, scope enforcement, contract-schema parsing, bound tokens, cross-application isolation, webhook self-service (SSRF, host allow-list, signature, redelivery, no secret replay) | 15 of 15 passed |
| `test/bizenly/api-dids.spec.ts`, `api-resources.spec.ts` | HTTP: DID routes, channels, SIP endpoint facade (no password in any store), WhatsApp facade | 10 of 10 and 14 of 14 passed |
| `test/bizenly/events-parity.spec.ts` | new event names and optional envelope fields, `call.rejected`, IVR and AI session events | 7 of 7 passed |
| `test/events/call-event-router.spec.ts` | changed: two assertions now expect `call.rejected` as well | 14 of 14 passed |
| `test/bizenly/docs-portal.spec.ts`, `docs-portal-http.spec.ts`, `docs-utils.spec.ts` | pages, package, prompt checked against the route registry in both directions, Basic auth, CSP nonce, markdown, YAML and zip helpers | 22 and 6 passed at the last run; docs-utils written |
| `test/bizenly/admin-api.spec.ts` | owner admin API: overview, setup evidence, entitlements, workstations, DIDs, channels, usage, sync, logs, docs wiring | 22 of 22 passed at the last run (review round) |
| `test/apps/bizenly-mapping.spec.ts`, `test/apps/tenancy.spec.ts` | changed: agencies limit is 1000; tenancy keeps its contract with the lifecycle owner port | 44 passed with one then-known failure (the old 100-agency expectation), since updated |
| `test/telephony/call-runtime.spec.ts`, `test/rtc/ring-runtime.spec.ts`, `test/voice/did-routes.spec.ts`, `did-routing.spec.ts`, `test/billing/rating.spec.ts`, `review-fixes.spec.ts`, `test/ai/translation-tracks.spec.ts` | existing specs re-run after the hooks (capacity gate, D9 gate, rater) | 40, 25, 7, 9, 6, 5, 6 passed |

#### Specs added or extended in the review round

Each is a targeted run reported by the fixer that wrote it; **no full-suite run is recorded here** (the release process records it) and nothing is VERIFIED.

| Spec | What the review round added |
|---|---|
| `test/bizenly/workstations.spec.ts` | an application cannot undo an owner suspension or archive (`suspended_by_owner`); a tenant disabled because its workstation left the mapping is restored when it returns; the owner's tenant enable and disable move the workstation row; the inbound gate cache is dropped on suspend, reactivate and decommission; the SIP endpoint change feed after a suspend and after a voice-account disable (and not in another application's feed) |
| `test/public-api/app-security.spec.ts` | lowering the token lifetime shortens issued tokens (the whole file passed in the full local run of 2026-12-15) |
| `test/bizenly/capacity.spec.ts`, `test/ai/modes-capacity.spec.ts` (new) | refused calls give their channel back, AI and translation slots admitted before answer and dial, the token against the stop and start race, shared and burst with no remainder, the per-DID count of outbound calls, the history rows of the allocation, merge chains, the AI budget, the failure policy (fail open) |
| `test/public-api/call-control.spec.ts`, `test/bizenly/cross-service.spec.ts` | mandatory recordings cannot be paused or stopped by an application, a real pagination walk, conference legs limited and released, a recording stays with the first holder after two hand-overs |
| `test/bizenly/did-lifecycle.spec.ts`, `did-release.spec.ts`, `did-health.spec.ts`, `api-dids.spec.ts`, `admin-api.spec.ts` | 404 for numbers of other applications, owner release superseding an open job, a stale job writing nothing, a failed job of a previous holder, replace not blocked by `maxDids`, `ownerAssign` refusing disabled numbers, transfer counting outbound calls, the owner maintenance flag, policy refusals not counted as operator failures, the DID usage route, the panel release through the workflow, step-up on release control and maintenance. Not covered by a dedicated test: the replace compensation, the resume of `release_old`, `recordCallOutcome` wiring, the `busy` operational status |
| `test/bizenly/public-controllers-fixes.spec.ts` (new), `api-resources.spec.ts`, `docs-portal.spec.ts`, `docs-portal-http.spec.ts` | idempotency per binding, recording and voice-account binding rules, `sync/resync` scope, scheduler shutdown deadline, the webhook policy job, the `dtmfMode` create and refusal, WhatsApp account fields and `whatsapp.sip.activated`, `billing.adjusted`, a disabled application and its IVR numbers, the registry check of the prompt, per-/64 Basic-auth limiting, the package base URL |
| `test/http/public-v1-ivr.spec.ts`, `test/voice/ivr-runner.spec.ts`, `test/security/webhook-replay.spec.ts` | the eleven IVR application routes; stored IVR execution events from a real flow; the shipped SDK `verifyWebhook` against the bytes the API delivered (fresh, stale both ways, tampered, wrong secret, replay) |
| `test/telephony/render.spec.ts`, `render-hardening.spec.ts`, `sip-wp2.spec.ts` | the DTMF mode renders per endpoint and never for a WebRTC one; an absent mode is byte-identical to `rfc4733` |
| `test/database/migration-0018.spec.ts`, `test/bizenly/resources.spec.ts`, `sync.spec.ts` | the settle sweep after a 0.8.5 race, channel days from history, the reconciler closing history rows without an allocation |
| `test/agent/installer-nginx-v1-log.spec.ts` (new) | the nginx `/v1/` location logs without the query string |
| `sdk/typescript/test/webhooks.test.ts` | duplicate by event id and stale with the previous signature |

Two things to know about these runs: `test/public-api/openapi.spec.ts` (and the SDK drift check inside it) fails until the generated SDK files are regenerated for the contract changes of the review round (see CHANGELOG), and the suites that use a local certificate now fail instead of skipping when `openssl` is missing and `BZ_REQUIRE_OPENSSL=1` or `CI=true` (set in the `test-api` CI job). Reported timing flakes when several runs shared one machine: `runtime-hooks.spec.ts` (1-second CPS test), `call-runtime.spec.ts` (back-off test) and, once, the call-park spec `call-attended-park.spec.ts` (a retrieval that is not answered leaves the call parked), which was not investigated.

Known gaps in the specs: DID replace and workstation decommission were tested against **mocked neighbour services** (the real lifecycle, release and inventory services together are not exercised in one test); the Idempotency-Key HTTP layer for the DID routes is covered at service level (a repeated assign returns the same result and leaves one allocation); `GET dids/:ref/recommend`, `POST dids/:ref/verify` and `transfer` of the **owner admin API** are not tested separately (`release`, `release/:action` and `maintenance` are, in `admin-api.spec.ts`); `test/http/public-v1.spec.ts` and the generated authorization-matrix, fuzz and secret-leak specs pick the new routes up automatically and were not run after the controllers were finished.

### Coverage of the specification's mandatory tests (section 34)

| Required test | Where |
|---|---|
| Application authentication, scope enforcement | `api-core.spec.ts`, `app-security.spec.ts` |
| Workstation provisioning, cross-workstation access denial | `workstations.spec.ts`, `api-core.spec.ts`, `api-dids.spec.ts` |
| DID allocation, concurrent DID assignment, reservation expiration | `did-lifecycle.spec.ts` |
| DID release during active calls, quarantine, historical recording ownership | `did-release.spec.ts` (isolation of the next holder is checked on call history and recordings queries) |
| Invalid DID replacement | `did-health.spec.ts` (fake neighbours) |
| Channel capacity enforcement | `capacity.spec.ts` |
| SIP endpoint provisioning, credential rotation | `api-resources.spec.ts`, `app-security.spec.ts` |
| Webhook signatures, replay protection, duplicate event handling | existing `test/events/signing.spec.ts`, `webhook-worker.spec.ts` and `outbox.spec.ts`, `api-core.spec.ts` (signature, timestamp), `events-parity.spec.ts` |
| Synchronization conflicts | `sync.spec.ts`, `workstations.spec.ts` (`version_conflict`) |
| Incoming call routing, concurrent call acceptance | existing `test/rtc/ring-runtime.spec.ts`, `test/voice/ring-handover.spec.ts` and `test/telephony/call-runtime.spec.ts` |
| IVR execution, AI session limits, translation session limits | existing IVR specs; `capacity.spec.ts` (AI and translation admission); `events-parity.spec.ts` |
| WhatsApp SIP provisioning contracts | `api-resources.spec.ts` (stubbed Meta adapter) |
| Billing idempotency | `resources.spec.ts`, `test/billing/rating.spec.ts` |
| Application suspension, workstation decommissioning | existing `test/apps/app-suspension.spec.ts`, `workstations.spec.ts` |

### Other suites

- `sdk/typescript/test/bizenly.test.ts` (7 tests) and `sdk/dart/test/bizenly_test.dart` (3 tests): `node --test` passed 18 of 18 in the TypeScript package including the existing tests; `dart test` passed 11 of 11 and `dart analyze --fatal-infos` was clean. `examples/bizenly-backend-ts` was typechecked once; the Flutter example was **not** analysed.
- Playwright (`e2e/bizenly-admin-sections.spec.ts`, `e2e/bizenly-dids.spec.ts`, `e2e/bizenly-resources.spec.ts`): run on **chromium locally** on the final 0.9.0 build (2026-12-15, the whole browser suite, `npx playwright test -c e2e --project=chromium`): 50 passed, 0 failed, 2 skipped (the two long-standing skips of `admin-panel.spec.ts` that need real DNS and a WebRTC softphone). An earlier run had found three defects (a nested form in the entitlements editor, a 422 on a workstation without an agency, date `min`/`max` hiding the custom message), all fixed before this run. The specs are self-contained (they enroll a fresh owner in the local harness and create their own Bizenly application); the other four browsers ran in GitHub Actions (green on `681a20b`). Typecheck of the panel and `vite build` passed for the Bizenly pages.
- Typecheck: `tsc` of `apps/api` and `apps/admin-web` was reported clean at the last builder run; `bash -n install.sh` is clean; `shellcheck` is not installed here.

### What is automated and what is pending live

| Automated (stubs, real MongoDB) | Pending: needs real systems, none has been run |
|---|---|
| everything in the table above | A real Bizenly backend connecting, authenticating, receiving signed webhooks over the internet and running the 14 bootstrap steps |
| the migration on a fresh and on an upgraded test database | The migration on a copy of the real production database (take the backup first, [DEPLOYMENT.md](DEPLOYMENT.md)) |
| the capacity gate with the runtime stub | Channel enforcement with real calls on a real trunk, in controlled mode |
| DID release, quarantine, replace with stubbed runtime hangup | A release with a live call on a real DID; the nginx `/docs/bizenly` location and its CSP behaviour through the real nginx |
| WhatsApp facade with a stubbed Meta adapter | Provision, verify and disconnect against a real Meta account |
| SDK against a local receiver | Flutter and push on real devices (FCM, APNs, PushKit, CallKit) |
| docs portal HTTP behaviour in-process | The five-browser Playwright run of the new panel pages (chromium ran once, see above) |

### Live checks after deployment (dev server, none has run)

1. Upgrade from 0.8.5 with the Update Center: pre-upgrade backup, migration 0018 applies, health checks pass, the old `/v1/bizenly/*` routes and every old test call still work.
2. `curl https://<api-host>/docs/bizenly` returns the portal with a nonce CSP and HSTS; a second request has a different nonce; the quick-start page lists only routes that `GET /v1/openapi.json` also has.
3. Create a Bizenly application, run the wizard to step 14 with a local receiver standing in for Bizenly (it proves the controller side, not Bizenly).
4. Allocate a test DID, assign it, place a test call, release it, confirm the DID stays out of service for the quarantine period.
5. Set a channel allocation of 1, place two simultaneous calls, confirm the second ends busy and `channel.limit.reached` arrives.
6. Download the package and the prompt and check them for secrets (they must contain placeholders only).

## Release 0.9.1: one-command install and installer reliability (INS-14, INS-15)

### Specs and scripts

| Item | What it covers |
|---|---|
| `apps/api/test/ops/online-install.spec.ts` (15 tests) | The online mode of `install.sh` run from a pipe against a fake release in the layout of GitHub Releases, over `file://` with a throwaway key: signed and unsigned releases, `--require-signature`, `--key-sha256`, the built-in key, a server that pins another key, a changed manifest, archive or installer, `--release` and the refusal of an older release than the installed one, the exit status of the bundled installer, a download cut off in the middle of the script, option parsing, piped `--help` and `--version`, and the file layout of `release-assets.sh` |
| `apps/api/test/system/installer-helpers.spec.ts` (11 tests) | The new installer helpers run in a shell: `fmt_dur`, the `apt-get` wrapper (lock wait, `update` retried up to ten times, a failing install not retried), `run_build_step` (output to the build log, failure status, the once-a-minute line), `build_jobs`, and source checks that the Asterisk build uses them, shows the build log on failure and that downloads are retried and https-only. The swap file, hostname fix, domain question and dpkg recovery have no test of their own |
| `scripts/test-installer-flags.sh` | Flag parsing of the installer (33 passed; it has no case for the online options, those are in `online-install.spec.ts`) |
| `scripts/test-online-install.sh` | Linux, root and systemd: a real pipe, `--detach` as the unit `betazen-install`, the exit status of a failed run, a second command that attaches to a run in progress. CI job `installer-online` |
| The `release` workflow | Before it publishes, it runs the installer of the commit in its verify-only mode against exactly the files it is about to publish (`BZ_ONLINE_NO_RUN=1`); it publishes nothing if that fails |

### What is automated and what is pending live

Automated (fake release, no install): the verification chain, option handling, refusal cases and the helper decisions. Against the real release `v0.9.1` only the download, verification and unpack steps have run (from the development PC, see the run log of 2026-12-16). **Not run anywhere:** a complete install from it on a real Ubuntu 24.04 server, a signed release (the secret is not set), and on a real server the swap file, dpkg recovery, hostname fix, apt lock wait and `--detach` paths.

### Live checks after the first release (clean disposable Ubuntu 24.04 server, none has run)

1. Run the one-command line; the installation completes, the summary and `install.log` show the stage counter, and the panel answers.
2. Run it again: it reports the installed version, upgrades or changes nothing, and keeps the data.
3. With `--detach`, close the SSH session during the Asterisk build, log in again, run the command again: it attaches to the running unit.
4. On a server with under 6 GB RAM and no swap, the 2 GB `/swapfile` is created and the build finishes; check `swapon --show` and `/etc/fstab`.
5. On a fresh server right after boot, the package stage waits for the apt lock instead of failing.
6. With the repository secret set, the release is signed; the install prints "manifest signed by the release key" with the expected fingerprint; an unsigned release is then refused on that server.
