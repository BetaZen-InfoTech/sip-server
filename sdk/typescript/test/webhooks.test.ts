import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { signWebhook, verifyWebhook, WebhookVerificationError } from '../src/webhooks.ts';

const vectors = JSON.parse(readFileSync(new URL('./vectors.json', import.meta.url), 'utf8')) as { secret: string; timestamp: number; body: string; signature: string }[];

test('signWebhook reproduces the server vectors', () => {
  for (const v of vectors) assert.equal(signWebhook(v.secret, v.timestamp, v.body), v.signature);
});

test('verifyWebhook accepts a valid delivery, from a Headers object or a plain map', () => {
  const v = vectors[0]!;
  const now = () => v.timestamp * 1000 + 1000;
  const h = { 'X-BetaZen-Signature': v.signature, 'X-BetaZen-Timestamp': String(v.timestamp) };
  assert.equal(verifyWebhook({ rawBody: v.body, headers: h, secrets: [v.secret], now }).eventId, 'evt_1');
  assert.equal(verifyWebhook({ rawBody: Buffer.from(v.body), headers: new Headers(h), secrets: [v.secret], now }).event, 'call.completed');
});

test('accepts the previous secret via the previous-signature header or secrets list', () => {
  const [a, b] = vectors as [(typeof vectors)[0], (typeof vectors)[0]];
  const ts = a.timestamp;
  const bSig = signWebhook(b.secret, ts, a.body);
  const headers = { 'x-betazen-signature': bSig, 'x-betazen-signature-previous': a.signature, 'x-betazen-timestamp': String(ts) };
  verifyWebhook({ rawBody: a.body, headers, secrets: [a.secret], now: () => ts * 1000 });
  verifyWebhook({ rawBody: a.body, headers, secrets: [b.secret], now: () => ts * 1000 });
});

test('rejects tampering, wrong secrets, stale and malformed timestamps, missing headers', () => {
  const v = vectors[0]!;
  const ts = String(v.timestamp);
  const base = { 'x-betazen-signature': v.signature, 'x-betazen-timestamp': ts };
  const now = () => v.timestamp * 1000;
  const reason = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      return (e as WebhookVerificationError).reason;
    }
    return 'accepted';
  };
  assert.equal(reason(() => verifyWebhook({ rawBody: v.body + ' ', headers: base, secrets: [v.secret], now })), 'bad_signature');
  assert.equal(reason(() => verifyWebhook({ rawBody: v.body, headers: base, secrets: ['other'], now })), 'bad_signature');
  assert.equal(reason(() => verifyWebhook({ rawBody: v.body, headers: base, secrets: [v.secret], now: () => now() + 301_000 })), 'stale_timestamp');
  assert.equal(reason(() => verifyWebhook({ rawBody: v.body, headers: { ...base, 'x-betazen-timestamp': 'abc' }, secrets: [v.secret], now })), 'bad_timestamp');
  assert.equal(reason(() => verifyWebhook({ rawBody: v.body, headers: {}, secrets: [v.secret], now })), 'missing_header');
  assert.equal(reason(() => verifyWebhook({ rawBody: v.body, headers: base, secrets: [], now })), 'no_secret');
  // An empty secret is refused even next to a real one, and even when the signature was made with the empty key.
  assert.equal(reason(() => verifyWebhook({ rawBody: v.body, headers: base, secrets: [v.secret, ''], now })), 'no_secret');
  assert.equal(reason(() => verifyWebhook({ rawBody: v.body, headers: { ...base, 'x-betazen-signature': signWebhook('', Number(base['x-betazen-timestamp']), v.body) }, secrets: [''], now })), 'no_secret');
});

test('a replayed delivery verifies again with the same eventId: the verifier is stateless, so a receiver deduplicates on eventId', () => {
  const v = vectors[0]!;
  const headers = { 'x-betazen-signature': v.signature, 'x-betazen-timestamp': String(v.timestamp) };
  const now = () => v.timestamp * 1000 + 1000;
  const seen = new Set<string>();
  const receive = (): 'processed' | 'duplicate' => {
    const e = verifyWebhook({ rawBody: v.body, headers, secrets: [v.secret], now });
    if (seen.has(e.eventId)) return 'duplicate';
    seen.add(e.eventId);
    return 'processed';
  };
  assert.equal(receive(), 'processed');
  assert.equal(receive(), 'duplicate');
});

test('a captured request is refused after the window in both directions, also with the previous signature header', () => {
  const [a, b] = vectors as [(typeof vectors)[0], (typeof vectors)[0]];
  const headers = { 'x-betazen-signature': signWebhook(b.secret, a.timestamp, a.body), 'x-betazen-signature-previous': a.signature, 'x-betazen-timestamp': String(a.timestamp) };
  const at = a.timestamp * 1000;
  for (const now of [at + 301_000, at - 301_000]) {
    assert.throws(() => verifyWebhook({ rawBody: a.body, headers, secrets: [a.secret], now: () => now }), (e: unknown) => (e as WebhookVerificationError).reason === 'stale_timestamp');
  }
});
