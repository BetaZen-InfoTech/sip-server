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
