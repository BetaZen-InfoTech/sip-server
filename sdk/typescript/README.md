# @betazen/sip-sdk (TypeScript)

Client for the BetaZen SIP Controller application API (`/v1`). **For server-side use only.** Never put the
client secret in a browser or a mobile app: whoever holds it can create voice accounts and place calls
for your application. Mobile and web clients get short-lived sessions from your own backend (the session
API arrives with the mobile calling phase).

No runtime dependencies. Needs Node 22.18 or newer (the sources are plain TypeScript that Node runs directly).

```ts
import { BetaZenClient, verifyWebhook, connectEvents } from '@betazen/sip-sdk';

const client = new BetaZenClient({ baseUrl: 'https://sip-api.example.com', clientId, clientSecret });

const tenants = await client.tenants.list();
const account = await client.voiceAccounts.create({ tenantId: tenants.items[0].id, displayName: 'Agent One' });
// account.sip.password is shown once: store it in your own secret store.
const call = await client.calls.create({ voiceAccountId: account.voiceAccount.id, destination: '+919876543210' });
```

* Tokens are fetched and refreshed automatically (60 s before expiry).
* Every POST carries an `Idempotency-Key` (generated, or pass `{ idempotencyKey }`), so a retry never acts twice.
  A replayed create/rotate response shows `sip.password: null` and `secretRedacted: true`; call `rotate` for a new one.
* 429 and 503 answers are retried at most twice, honouring `Retry-After`.
* Failures throw `BetaZenApiError` with `status`, `code`, `message`, `requestId` and `fields`.

## Webhooks

```ts
const event = verifyWebhook({ rawBody, headers: req.headers, secrets: [currentSecret, previousSecret].filter(Boolean) });
```

Verify the **raw** body. During a secret rotation overlap the server also sends
`X-BetaZen-Signature-Previous`; pass both secrets and either header may match. Deduplicate on `event.eventId`
(a replay reuses it). The timestamp must be within 300 s.

## Event stream

```ts
const stream = connectEvents({ baseUrl, getToken: () => client.getAccessToken(), types: ['call.*'], cursor: lastSequence,
  onEvent: (e) => { handle(e); lastSequence = e.sequence; }, onResync: () => { /* refetch state, then continue */ } });
```

`src/types.gen.ts` is generated: run `bash scripts/gen-sdk.sh` from the repository root. Tests: `npm test` in this directory.
