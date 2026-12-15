# Bizenly backend example (TypeScript)

Example code for the server side of a Bizenly integration. It is not an app scaffold: copy the parts you need.
It imports the SDK in `sdk/typescript` (no other dependency; Node >= 22.18 runs the `.ts` files directly).

| File | What it shows |
| --- | --- |
| `src/client.ts` | One `BetaZenClient` per process. The client caches and refreshes its OAuth token and sends `X-Bizenly-Integration-Version`. |
| `src/webhook-receiver.ts` | Raw-body signature verification (current and previous secret), duplicate suppression by `eventId`, stale-version discard by `resource.version`, fast 2xx. |
| `src/provisioning.ts` | Provision a workstation, create its SIP endpoint, assign a DID, release a DID and wait for the asynchronous operation. |
| `src/sync-loop.ts` | Snapshot then change feed, with the cursor persisted by your own store. |
| `src/mobile-api.ts` | The three endpoints a mobile app calls: answer, reject, WebRTC session. They authenticate YOUR user, then call the controller with YOUR client credentials. |

Rules this example follows
- The client secret lives only in the backend environment (`BETAZEN_CLIENT_ID`, `BETAZEN_CLIENT_SECRET`, `BETAZEN_WEBHOOK_SECRETS`). The mobile device never receives it, nor the SIP trunk or any infrastructure detail.
- Every POST carries an `Idempotency-Key` (the SDK generates one per logical request and reuses it on retries). Pass your own key when you retry at a higher level.
- Webhook handlers must be idempotent: the same `eventId` can arrive twice, and events can arrive out of order. Use `resource.version`.
- A 410 `cursor_expired` from the change feed means: take a new snapshot (the sync helper does this).
- The webhook registered with `webhooks.create` returns its signing secret once. Store it at once; it is not replayed.
