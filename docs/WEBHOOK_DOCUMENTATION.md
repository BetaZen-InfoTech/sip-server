# Webhooks

The owner adds webhook endpoints per application (Applications → Webhooks). Each endpoint has its
own signing secret, which is shown once and stored encrypted in the vault.

## Delivery

```http
POST <your https URL>
Content-Type: application/json
User-Agent: BetaZen-SIP-Webhooks/1
X-BetaZen-Event: call.incoming
X-BetaZen-Delivery: evt_6f1c…          (event ID, unique; use it to drop duplicates)
X-BetaZen-Attempt: 1                   (1 for the first try, 2 for the first retry, …)
X-BetaZen-Timestamp: 1765274400        (Unix seconds, set again on every attempt)
X-BetaZen-Signature: v1=5d41402abc4b2a76b9719d911017c592…
X-BetaZen-Signature-Previous: v1=…     (only during a secret rotation overlap)

{"eventId":"evt_6f1c…","event":"call.incoming","timestamp":"2026-12-09T10:00:00.000Z",
 "schemaVersion":1,"sequence":42,"applicationId":"…","tenantId":null,"data":{…}}
```

- Answer with any **2xx within 10 seconds**. Do slow work after you acknowledge.
- 3xx is a failure: redirects are not followed. Configure the final URL.
- `sequence` increases by one per application with no gaps, in commit order. Use it to detect gaps. Retries can arrive out of order, so do not impose strict ordering on processing.
- The body is built once when the event is published, so every attempt and every replay sends the same bytes with the same `eventId`. Deduplicate on `eventId`.
- `timestamp` in the body is when the event happened. `X-BetaZen-Timestamp` is when this attempt was signed.

## How delivery works (release 0.6.0)

Events are written to a **transactional outbox in MongoDB**, in the same transaction as the call event that caused them: a crash can never leave an event without its webhook, or a webhook without its event. An in-process worker with database leases then delivers them (no extra service, nothing to install; a restart picks up where it stopped).

- A delivery that does not answer 2xx within 10 s is retried with exponential backoff and jitter: about 10 s, 20 s, 40 s, … capped at 1 hour, up to **15 attempts** (about 3 to 6.5 hours in total; longer when the receiver sends `Retry-After`). A `Retry-After` header (up to 1 hour) is honoured. An event older than 24 hours is not delivered any more.
- An address that fails the SSRF check, or a receiver answering **410 Gone**, stops retrying at once.
- A paused endpoint, or a disabled application, holds its events without using attempts.
- An event that uses every attempt becomes a **dead letter**. It stays visible for 30 days (Applications → Deliveries), with its attempts and the event as sent. **Replay** delivers it again (same `eventId`), singly or for all dead events of an endpoint (at most 1000 at a time). Replays are audited.
- Retention: events and finished deliveries 30 days, the attempt log 30 days.
- Limits: 8 deliveries in flight, 2 per endpoint.
- The checks run again on every attempt against the endpoint's current URL, so changing a URL to a private address blocks the next attempt.

## Verifying the signature

`signature = "v1=" + hex(HMAC-SHA256(signing_secret, timestamp + "." + raw_body))`

1. Take the raw body bytes exactly as received, before any JSON parsing.
2. Reject the request if `|now - timestamp| > 300` seconds (replay window).
3. Compute the signature with every secret you accept (the current one, and the previous one during a rotation overlap) and compare it with **both** `X-BetaZen-Signature` and `X-BetaZen-Signature-Previous`, using a constant-time function. Accept if any pair matches.
4. Deduplicate on `eventId` (replays and retries repeat it).

Node.js:

```js
const sigs = [req.get('X-BetaZen-Signature'), req.get('X-BetaZen-Signature-Previous')].filter(Boolean);
const ok = secrets.some((secret) => {
  const expected = 'v1=' + crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  return sigs.some((sig) => sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)));
});
```

Python:

```python
sigs = [s for s in (headers.get('X-BetaZen-Signature'), headers.get('X-BetaZen-Signature-Previous')) if s]
ok = False
for secret in secrets:
    expected = 'v1=' + hmac.new(secret.encode(), ts.encode() + b'.' + raw_body, hashlib.sha256).hexdigest()
    ok = any(hmac.compare_digest(sig, expected) for sig in sigs) or ok
```

PHP:

```php
$ok = false;
foreach ($secrets as $secret) {
  $expected = 'v1=' . hash_hmac('sha256', $ts . '.' . $raw, $secret);
  foreach ($sigs as $sig) { if (hash_equals($expected, $sig)) { $ok = true; } }
}
```

The admin panel's Integration guides page has complete handlers for Express, Flask and plain PHP, and both SDKs (`sdk/typescript`, `sdk/dart`) have a `verifyWebhook` that checks both headers against a list of secrets and the replay window. Both verifiers refuse an empty secret or an empty list of secrets (`no_secret`), so an unset environment variable cannot make every signature valid. A delivery attempt is cut off at 30 s.

## Events

The list below is the full catalogue (`GET /admin/v1/applications/catalog`); the 0.9.0 rows (generated from the catalogue of events the in-panel documentation portal uses) cover the Bizenly integration events. The status column says in which release an event appeared and whether it is emitted at all.

| Event | Status | Emitted when |
|---|---|---|
| `call.incoming` | emitted | An inbound call is created (once per call) |
| `call.created` | emitted | An outbound or internal call is created |
| `call.ringing` | emitted | The call starts ringing |
| `call.answered` | emitted | The call is answered |
| `call.claimed` | emitted (0.7.0) | A device claimed a ringing call (`claim`: voiceAccountId, deviceId, joinExpiresAt; never the token) |
| `call.ring_cancelled` | emitted (0.7.0) | Ringing stopped: `ring.reason` is `answered_elsewhere`, `caller_hangup`, `timeout`, `rejected` or `join_timeout`; `ring.fallback` is `sip` when the SIP phone is rung next |
| `call.reconnecting`, `call.reconnected` | emitted (0.7.0) | The answering device lost its connection (`reconnect.deadline`), then rejoined |
| `call.held`, `call.resumed` | emitted | A leg is put on hold or resumed (`legId` in `data`) |
| `call.transferred` | emitted | A transfer completes (`attended: true` for an attended transfer, including one completed because the agent hung up with the target on the line) |
| `call.consult_started` | emitted (0.8.1) | An attended transfer started: the other party is on hold and the agent is talking to the target (`target` is the target's endpoint name) |
| `call.transfer_failed` | emitted (0.8.1) | A transfer did not happen: `reason` is `busy`, `no_answer`, `rejected`, `failed`, `target_hangup`, `canceled` or `call_ended`; `attended` says which kind. A failed blind transfer is reported too (reason absent) |
| `call.parked` | emitted (0.8.1) | The call was parked (`park.expiresAt`) |
| `call.park_retrieved` | emitted (0.8.1) | Someone took the parked call (`ringback: true` when it was the parking phone rung back after the timeout) |
| `call.park_timeout` | emitted (0.8.1) | The park time ran out: `action` is `ringback` (the parking phone is being rung) or `end` (the call ends; `call.failed` follows with `endReason: "park_timeout"`) |
| `call.merged` | emitted | Two calls are merged (`mergedWith` only when both are yours) |
| `call.completed` | emitted | An answered call ends normally |
| `call.missed` | emitted | An inbound call ends unanswered (no answer, busy, canceled, rejected) |
| `call.failed` | emitted | Any other end, a refused call, or an originate that was not answered in 60 s |
| `call.rejected` | emitted (0.9.0) | An unanswered call was rejected (an agent or the application rejected it, a DID fallback rejected it) or refused by policy (closed hours, cross-application internal call, fraud block, opt-out, spend cap). Sent IN ADDITION to `call.missed` / `call.failed`; `data.reason` is the reason (once per call) |
| `ivr.execution.started`, `ivr.execution.completed` | emitted (0.9.0) | An IVR flow starts or ends on a call (fields below) |
| `ai.session.started`, `ai.session.completed`, `ai.session.failed` | emitted (0.9.0) | Same moments as `ai.started` / `ai.completed` (which are still sent); `failed` replaces `completed` when the provider or media failed (`provider_error`, `media_lost`, `disclosure_failed`, `disclosure_timeout`) |
| `conference.participant.joined`, `conference.participant.left` | emitted | A participant joins or leaves a conference |
| `recording.started`, `recording.completed` | emitted | A recording starts, or finishes (`recordingId`, `durationSeconds`) |
| `channel.limit.reached` | emitted | A call is refused for capacity or call rate, or your concurrency policy is hit |
| `webhook.test` | emitted | **Send test** in the panel (marked `synthetic`, shown as "test") |
| `transcript.ready`, `summary.ready` | emitted (Phase 10) | A transcript or an AI summary is ready (see below) |
| `ai.started`, `ai.completed`, `translation.started`, `translation.completed` | emitted (Phase 10) | An AI agent or a translation session starts or ends (see below) |
| `voicemail.ready` | emitted | A caller left a voicemail in an IVR flow (`voicemail`: `recordingId, durationSeconds, flowId, node`) |
| `callback.requested` | emitted | A caller asked for a callback in an IVR flow (`callback`: `id, flowId, node, number, dueAt`). The number is the one the carrier presented and is not verified; the server dials nothing, the application places the call |
| `trunk.status.changed` | not emitted | Declared, but operator trunk identity and state are not exposed to applications; use the DID health fields and `did.degraded` / `did.restored`. Nothing is faked |
| `sip.endpoint.registered`, `sip.endpoint.unregistered` | emitted (0.9.0) | An endpoint of a Bizenly application changed registration state in Asterisk (polled every 30 s, transitions only; the first observation after a controller restart is not announced). Data: endpointId, workstationId, extension, registered |
| `billing.adjusted` | emitted (0.9.0) | The owner added a billing adjustment (credit or debit) on the PRICE side of this application. Adjustments of the cost side are internal and never sent. Re-rating of usage is reported by `usage.updated`. Data: entryId, period, currency, amountMicros (negative = credit) |
| `whatsapp.call_permission.updated` | emitted (0.9.0) | A WhatsApp user changed call permission. Data: connection and user permission state |
| `whatsapp.connection.updated` | emitted (0.9.0) | A WhatsApp calling connection changed state. Data: connection state |
| `integration.connected` | emitted (0.9.0) | The integration HEALTH changed to connected (healthy), for example after an outage. It is not an activation event. Data: state, previous, reasons[], changedAt |
| `integration.disconnected` | emitted (0.9.0) | The integration HEALTH changed to disconnected (down, for example a runtime outage). The integration stays active; do not disable sync permanently on it. Data: state, previous, reasons[], changedAt |
| `integration.degraded` | emitted (0.9.0) | The integration HEALTH changed to degraded (webhook delivery, sync lag or runtime health). Data: state, previous, reasons[], changedAt |
| `integration.resync.requested` | emitted (0.9.0) | A resync was requested (by you or the owner). Re-read a snapshot. Data: requestedBy, operationId |
| `workstation.provisioned` | emitted (0.9.0) | A workstation was provisioned. Data: the workstation view |
| `workstation.updated` | emitted (0.9.0) | A workstation changed. Data: the workstation view |
| `workstation.suspended` | emitted (0.9.0) | A workstation was suspended. Data: the workstation view |
| `workstation.reactivated` | emitted (0.9.0) | A workstation was reactivated. Data: the workstation view |
| `workstation.archived` | emitted (0.9.0) | A workstation was archived. Data: the workstation view |
| `workstation.decommissioned` | emitted (0.9.0) | A workstation was decommissioned. Data: the workstation view |
| `did.available` | emitted (0.9.0) | A DID became available to the application. Data: DID view |
| `did.reserved` | emitted (0.9.0) | A DID was reserved. Data: reservationId, expiresAt |
| `did.assigned` | emitted (0.9.0) | A DID was assigned to a workstation. Data: workstationId, agencyId, tenantId |
| `did.updated` | emitted (0.9.0) | DID fields changed. Data: didId, number, changed |
| `did.invalid` | emitted (0.9.0) | A DID is invalid (provider status or hard configuration mismatch). Data: didId, failureClass, failureReason |
| `did.replacement.completed` | emitted (0.9.0) | A replace operation finished. Data: old and new DID ids, operationId |
| `did.release.requested` | emitted (0.9.0) | A release started. Data: didId, jobId |
| `did.release.completed` | emitted (0.9.0) | A release finished (or a DID was transferred away). Data: didId, number, reason, quarantineUntil |
| `did.release.failed` | emitted (0.9.0) | A release could not finish (for example live calls for too long). Data: didId, reason |
| `did.quarantined` | emitted (0.9.0) | A released DID entered quarantine. Data: didId, quarantineUntil |
| `channel.allocated` | emitted (0.9.0) | Channel allocation of a workstation changed. Data: channel allocation view |
| `channel.released` | emitted (0.9.0) | Channel allocation was released. Data: workstationId, channels |
| `channel.usage.updated` | emitted (0.9.0) | Channel use crossed a reporting threshold. Data: in-use counters |
| `sip.endpoint.created` | emitted (0.9.0) | A SIP endpoint was created. Data: endpoint view (never the password) |
| `sip.endpoint.revoked` | emitted (0.9.0) | An endpoint was revoked. Data: endpointId, workstationId, reason |
| `whatsapp.sip.provisioned` | emitted (0.9.0) | WhatsApp calling was requested for a workstation. Data: accountId, workstationId, phoneNumberId, state |
| `whatsapp.sip.activated` | emitted (0.9.0) | The WhatsApp calling connection of a workstation of a Bizenly application changed to active (the owner's activation in the panel). Sent on the transition only. Data: accountId, workstationId, phoneNumberId, state |
| `whatsapp.sip.failed` | emitted (0.9.0) | WhatsApp calling verification failed. Data: accountId, workstationId, state, blockers |
| `whatsapp.sip.disconnected` | emitted (0.9.0) | WhatsApp calling was disconnected from routing. Data: accountId, workstationId |
| `billing.reconciled` | emitted (0.9.0) | The daily billing reconciliation ran. Data: day, period, status, counts |


### Optional envelope fields (0.9.0)

Call events (`call.*`) carry, only when known, `workstationId` and `agencyId` (the workstation of the call's tenant, Bizenly applications) and `correlationId` (the `correlationId` key of the call `metadata`). When unknown they are absent, never null. The call `metadata` keys `module`, `entityType`, `entityId`, `initiatedBy` and `correlationId` (each at most 128 characters) are plain data: they never change ownership or routing.

`data` for call events is the app-safe call view: `id, state, direction, from, to, did, tenantId, voiceAccountId, createdAt, ringingAt, answeredAt, endedAt, talkSeconds, endReason, metadata`. It never contains trunk names, SIP Call-IDs, channel or bridge ids, or another application's data. Events go only to the application that owns the call (inbound calls through a number allocated to it, calls from or to its voice accounts, and calls it originated). Each runtime event is published at most once (a deduplication key per call and event).

### Incoming calls for devices (release 0.7.0)

For a voice account in `claim` mode, `call.ringing` carries `data.ring = { mode: "claim", expiresAt, targetVoiceAccountId, answerPath }`. That is your signal to notify the employee's devices. `call.ringing` without `ring` keeps the 0.6 meaning (the callee's SIP phone is ringing).

Order for a normal claimed call: `call.incoming` then `call.ringing` then `call.claimed` then `call.ring_cancelled` (`answered_elsewhere`, so other devices stop) then `call.answered` then later `call.completed`. A caller who hangs up while ringing gives `call.ring_cancelled` (`caller_hangup`) and `call.missed`. Final events carry `ring: { state, endCause }` when a ring session existed. Dedupe on `eventId`; on devices, dedupe pushes on `callId`. Envelope v1 and signature v1 are unchanged. Webhook endpoints created before 0.7.0 receive the four new events only after you subscribe them. Guide: [MOBILE_CALLING_INTEGRATION.md](MOBILE_CALLING_INTEGRATION.md).

## Realtime stream

The same envelopes are available over a WebSocket, `GET /v1/events` (scope `events:read`), with a resume cursor. See [API_DOCUMENTATION.md](API_DOCUMENTATION.md) for the protocol, close codes and limits. A webhook and the stream see the same `sequence` numbers.

## Rules for endpoint URLs (SSRF protection)

- `https://` only. No user name or password in the URL. Port 443 or 1024–65535.
- The host must be a public DNS name or a public IP. On every delivery the server resolves the name
  itself and refuses it if any address is private, loopback, link-local, CGNAT, multicast, reserved,
  or a cloud metadata address (for example 169.254.169.254). It then connects to the exact address it
  checked, so DNS rebinding is not possible.
- The response body is read up to 4 KiB, and the first 512 characters are kept in the delivery log
  for 30 days.

## Rotation with overlap

**Rotate secret** (Applications → Webhooks, needs a fresh verification) asks how long the old secret stays valid: 0, 1, 24 (default), 72 or 168 hours.

- `X-BetaZen-Signature` always carries the **new** secret, in the unchanged `v1=` format.
- While the overlap lasts, `X-BetaZen-Signature-Previous` carries the same signature made with the **old** secret. A receiver that still has only the old secret can check that header; a receiver on the new secret can ignore it.
- Deploy the new secret to the receiver, then press **End overlap now** (no verification needed, because it only removes access), or wait for the end time. Expired previous secrets are deleted from the vault by a sweeper every minute.
- A second rotation during an overlap replaces the "previous" secret with the one that was current: at most two secrets are valid at any time.
- With 0 hours the switch is immediate, as in earlier releases.
- Rotations and ends are audited (`webhook.secret_rotated`, `webhook.previous_secret_ended`).

## Testing

**Send test** publishes a signed `webhook.test` event through the same outbox as real events (it takes a real sequence number and is marked `synthetic`), delivers it at once and shows the HTTP status and duration. A 2xx moves the application from *configured* to *tested*. If the test fails it keeps retrying like any event. The **Delivery log** (per webhook) and the **Deliveries** tab (all dispatches, with state, attempts, next attempt, last HTTP status, the stored event, replay) show every attempt, including blocked ones.

## Phase 10 events (IVR, AI, translation)

These events are mapped from the call runtime (`events/call-event-router.ts`). `data` is the app-safe call view plus the fields below. The deduplication key is `<callId>:<sequence>`. **Transcript text is never sent in a webhook**: fetch it with the `transcripts:read` scope (and the application's AI policy).

| Event | Extra `data` fields |
|---|---|
| `ai.started` | `aiSessionId`, `agentId`, `agentVersion`, `origin` (`ivr`, `did_route`, `api`, `owner`, `outbound`) |
| `ai.completed` | `aiSessionId`, `endReason`, `handover` (`{targetKind, result}` or null), `usage` (`audioInMs`, `audioOutMs`) |
| `ai.session.started` / `ai.session.completed` / `ai.session.failed` (0.9.0) | the same fields as `ai.started` (started) or `ai.completed` (completed, failed) |
| `ivr.execution.started` (0.9.0) | `ivr`: `{ flowId, version, entryDid }` |
| `ivr.execution.completed` (0.9.0) | `ivr`: `{ flowId, version, entryDid, outcome, durationMs }` (`outcome`: `transferred`, `ai`, `hangup`, `caller_hangup`, `error`, `limit`, `translation`) |
| `translation.started` | `translationSessionId`, `languages` (`agent`, `party`) |
| `translation.completed` | `translationSessionId`, `endReason` |
| `transcript.ready` | `transcriptId`, `source`, `aiGenerated` (always true), `segmentCount` |
| `summary.ready` | `summaryId`, `transcriptId`, `aiGenerated` (always true) |

Call views gain `mode` (`human`, `ivr`, `ai_agent`, `translation`). An IVR call is an ordinary call: `call.incoming`, `call.answered` and `call.completed` are emitted as for any call.

## Phase 11 events (WhatsApp calling)

| Event | Payload |
|---|---|
| `whatsapp.call_permission.updated` | `connectionId`, `waId` (E.164), `status` (`permanent`, `temporary`, `rejected`, `revoked`, `expired`), `expiresAt`, `source` (`webhook`, `relay`, `meta_live`, `unanswered_limit`) |
| `whatsapp.connection.updated` | `connectionId`, `phoneNumberId`, `state`, `blockers` |

Call events of WhatsApp calls (`call.incoming`, `call.answered`, `call.completed`, `call.missed`, `call.failed`) carry two additive fields:
`channel: 'whatsapp'` (`'voice'` otherwise) and `whatsapp: { connectionId, phoneNumberId, callId }` (the WhatsApp call id, null until Meta sends
it). Receivers that ignore unknown fields need no change. Dedupe keys: `perm:<connectionId>:<digits>:<ms>` and `conn:<id>:<version>`.
A workstation-bound token or webhook only sees events of its own tenants.

## Bizenly integration events (release 0.9.0)

These events come from the integration services (workstations, DIDs, channels, SIP endpoints, WhatsApp SIP, health, sync, usage). They use the same envelope, signature, retry and replay rules as every other event; `schemaVersion` stays `1`. An application receives only events about its own resources. Webhooks can be registered by the owner in the panel, or, when the owner allows it (`webhookSelfService` and an allowed host), by the application with `POST /v1/integrations/bizenly/webhooks`.

### Optional envelope fields

The envelope may carry four more top-level fields. They are appended **after** the existing keys and only when set, so an envelope without them is byte-identical to the old format and existing verifiers keep working (the signature covers the raw body, as always). Treat them as optional.

| Field | Meaning |
|---|---|
| `workstationId` | Bizenly's workstation id of the resource or of the call's tenant |
| `agencyId` | the workstation's agency |
| `resource` | `{ "type": "workstation" or "did" or "channel_allocation" or "sip_endpoint" or "whatsapp_account" or "agency" or "entitlements", "id": "...", "version": 7 }`. `version` is the resource version after the change, the same number the change feed carries |
| `correlationId` | for call events, the `correlationId` key of the call metadata (at most 128 characters) |

### Event catalogue

| Event | Emitted when | Notes |
|---|---|---|
| `integration.connected`, `integration.degraded`, `integration.disconnected` | the integration health changes between healthy, degraded and down (webhook failures, dead events, sync lag, runtime unreachable, application disabled) | once per transition; the first state of an application that never had a token is stored without an event |
| `integration.resync.requested` | the owner or the application asked for a resync | reconcile and take a new snapshot |
| `workstation.provisioned`, `workstation.updated`, `workstation.suspended`, `workstation.reactivated`, `workstation.archived`, `workstation.decommissioned` | the workstation lifecycle changes | `resource.type` is `workstation` |
| `did.available` | a DID became available (quarantine ended, or a reservation expired or was cancelled) | only to applications that can see the DID |
| `did.reserved`, `did.assigned`, `did.updated` | reservation, assignment (including bulk and transfer) or an attribute change | |
| `did.degraded`, `did.invalid`, `did.restored` | the health of an assigned DID changed | `data` has the failure class and reason; one failed call never triggers these |
| `did.release.requested`, `did.release.completed`, `did.release.failed` | the release workflow started, finished (also for a transfer or a replacement, with the reason), or failed (the wait for live calls ran out) | on `completed` the DID is no longer yours |
| `did.quarantined` | the released DID entered quarantine | `data` has the end of the quarantine |
| `did.replacement.completed` | a replacement operation finished | the old and new DID ids |
| `channel.allocated`, `channel.released` | a workstation's channel allocation was set or removed | |
| `channel.usage.updated` | usage of a workstation's channels changed | throttled |
| `channel.limit.reached` | a call was refused for capacity (existing event; now also for the workstation allocation) | `limit` is `workstation_channels`, `did_concurrency` or `direction` for the new limits, at most once a minute per workstation and limit |
| `sip.endpoint.created`, `sip.endpoint.revoked` | an endpoint was created or revoked through the integration | never contains a password |
| `sip.endpoint.registered`, `sip.endpoint.unregistered` | a phone of one of the application's endpoints registered or lost its registration in Asterisk | from a 30-second presence job: real transitions only, the first observation after a controller restart and an unreadable ARI publish nothing; a `sip_endpoint` change-feed row goes with it |
| `whatsapp.sip.provisioned`, `whatsapp.sip.activated`, `whatsapp.sip.failed`, `whatsapp.sip.disconnected` | WhatsApp calling was provisioned (new connection only), became active (the owner activated it), a verification turned the state to error, or it was disconnected | every owner-side change of the connection also writes a `whatsapp_account` change-feed row |
| `billing.adjusted` | the owner added a billing adjustment on the price side of the application | amount, period and entry id only; the reason and cost-side adjustments are never sent; re-rating is reported by `usage.updated` |
| `usage.updated` | the period's usage changed | per application, digest-deduplicated, at most every 10 minutes |
| `billing.reconciled` | a closed UTC day was reconciled (`ok` or `drift`), or a DID release closed its billing period | |
| `call.rejected` | an unanswered call was rejected or refused by policy | sent in addition to `call.missed` or `call.failed` |
| `ivr.execution.started`, `ivr.execution.completed` | an IVR flow starts or ends on a call | flow id, version, entry DID, outcome, duration |
| `ai.session.started`, `ai.session.completed`, `ai.session.failed` | same moments as `ai.started` and `ai.completed` (which are still sent) | `failed` for provider or media failures |

Events that are declared but **not emitted**, because the server has no signal to emit them from: `trunk.status.changed` (trunk identity and state are not exposed to applications). Nothing fakes them. `sip.endpoint.registered` and `sip.endpoint.unregistered` come from a 30-second poll of Asterisk and are announced on real transitions only.

### Rules for the consumer

- **Delivery is at least once.** The same `eventId` can arrive more than once, also after a manual redelivery. Deduplicate on `eventId`.
- **Ordering is not globally guaranteed.** `sequence` increases per application in commit order, but retries, redeliveries and parallel delivery mean events can arrive out of order. Do not rely on arrival order. For resources, compare `resource.version` with the version you stored and ignore an older one; for the full state use `sync/changes` (ordered by sequence) or `sync/snapshot`.
- **The event is a hint, the API is the truth.** After a missed event or a gap in `sequence`, read `GET /v1/integrations/bizenly/sync/changes?cursor=<last>`. A `410 cursor_expired` means take a new snapshot.
- Answer 2xx within 10 seconds, then do the slow work.
- Retries: up to 15 attempts with exponential backoff from 10 seconds, capped at one hour; after that the delivery is dead and can be redelivered (`POST /v1/integrations/bizenly/webhooks/:id/redeliver` with an `eventId`, or for every dead delivery since a time; the panel's Webhook Logs page does the same).
- Verify the signature on the raw body (see above) and reject a stale `X-BetaZen-Timestamp`.
- API-registered webhooks: the URL must be https, must pass the SSRF check (no private or metadata addresses, no redirects) and its host must be on the owner's allow-list; the signing secret is shown once.
