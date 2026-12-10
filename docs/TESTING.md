# Testing

Three layers of tests. A release is pushed only after layers 1 and 2 pass. It is marked VERIFIED in
[IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) only after layer 3 passes on a real server.

## 1. Unit and integration tests (API)

```bash
npm run typecheck && npm run lint
cd apps/api && npm test        # jest; MongoDB runs in memory, Asterisk is replaced by an ARI stub
```

- The call runtime, recordings and CDR ingestion are tested against `test/support/ari-stub.ts`. This is an HTTP and WebSocket stand-in for Asterisk's ARI.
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
- Every new `window.confirm` in the panel needs a dialog handler in the test.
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
