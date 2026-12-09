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
X-BetaZen-Timestamp: 1765274400        (Unix seconds)
X-BetaZen-Signature: v1=5d41402abc4b2a76b9719d911017c592…

{"eventId":"evt_6f1c…","event":"call.incoming","timestamp":"2026-12-09T10:00:00.000Z",
 "schemaVersion":1,"sequence":42,"applicationId":"…","tenantId":null,"data":{…}}
```

- Answer with any **2xx within 10 seconds**. Do slow work after you acknowledge.
- 3xx is a failure: redirects are not followed. Configure the final URL.
- `sequence` increases per application. Use it to detect gaps, not to impose strict ordering.

## Verifying the signature

`signature = "v1=" + hex(HMAC-SHA256(signing_secret, timestamp + "." + raw_body))`

1. Take the raw body bytes exactly as received, before any JSON parsing.
2. Reject the request if `|now - timestamp| > 300` seconds (replay window).
3. Compare with a constant-time function.

Node.js:

```js
const expected = 'v1=' + crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
const ok = sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
```

Python:

```python
mac = hmac.new(secret.encode(), ts.encode() + b'.' + raw_body, hashlib.sha256).hexdigest()
ok = hmac.compare_digest(sig, 'v1=' + mac)
```

PHP:

```php
$ok = hash_equals('v1=' . hash_hmac('sha256', $ts . '.' . $raw, $secret), $sig);
```

The admin panel's Integration guides page has complete handlers for Express, Flask and plain PHP.

## Events

`call.incoming`, `call.created`, `call.ringing`, `call.answered`, `call.held`, `call.resumed`,
`call.transferred`, `call.merged`, `call.missed`, `call.completed`, `call.failed`,
`conference.participant.joined`, `conference.participant.left`, `recording.started`,
`recording.completed`, `transcript.ready`, `summary.ready`, `ai.started`, `ai.completed`,
`translation.started`, `translation.completed`, `trunk.status.changed`, `channel.limit.reached`, and
`webhook.test`, which the **Send test** button sends. The call events start flowing with the
telephony phases. `webhook.test` works now.

## Rules for endpoint URLs (SSRF protection)

- `https://` only. No user name or password in the URL. Port 443 or 1024–65535.
- The host must be a public DNS name or a public IP. On every delivery the server resolves the name
  itself and refuses it if any address is private, loopback, link-local, CGNAT, multicast, reserved,
  or a cloud metadata address (for example 169.254.169.254). It then connects to the exact address it
  checked, so DNS rebinding is not possible.
- The response body is read up to 4 KiB, and the first 512 characters are kept in the delivery log
  for 30 days.

## Rotation

**Rotate secret** issues a new secret, and it takes effect immediately. There is no overlap period:
update your receiver right after rotating. During a planned rotation, have the receiver accept both
the old and the new secret for a few minutes.

## Testing

**Send test** delivers a signed `webhook.test` event and shows the HTTP status and duration. A 2xx
moves the application from *configured* to *tested*. The **Delivery log** shows recent attempts,
including blocked ones.
