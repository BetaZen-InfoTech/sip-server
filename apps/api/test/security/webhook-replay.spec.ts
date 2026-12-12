import { createHmac, timingSafeEqual } from 'node:crypto';
import { signWebhook } from '../../src/apps/webhook.service';
import type { DispatchDoc } from '../../src/events/event-bus';
import { cert, makeApp, makeEnv, startReceiver, until, type Env, type Receiver, type Received } from '../events/support';

/**
 * TST-02 (part 3): signed webhooks and replay protection.
 * `referenceReceiver` implements exactly the checklist of docs/WEBHOOK_DOCUMENTATION.md (and of the SDKs' verifyWebhook):
 * timestamp window, constant-time signature check against the current and the previous secret, deduplication on the event id.
 * The SDK has its own node:test suite (sdk/typescript/test); it lives outside this package's TypeScript root.
 */

const WINDOW_SEC = 300;

class ReferenceReceiver {
  private readonly seen = new Set<string>();
  constructor(private readonly secrets: string[], private readonly nowMs: () => number = () => Date.now()) {}

  handle(r: Pick<Received, 'headers' | 'body'>): 'ok' | 'duplicate' | 'stale' | 'bad_signature' | 'missing' | 'bad_timestamp' {
    const ts = String(r.headers['x-betazen-timestamp'] ?? '');
    const sig = String(r.headers['x-betazen-signature'] ?? '');
    const prev = r.headers['x-betazen-signature-previous'] ? String(r.headers['x-betazen-signature-previous']) : null;
    if (!ts || !sig) return 'missing';
    if (!/^\d{9,12}$/.test(ts)) return 'bad_timestamp';
    if (Math.abs(Math.floor(this.nowMs() / 1000) - Number(ts)) > WINDOW_SEC) return 'stale';
    let ok = false;
    for (const secret of this.secrets) {
      const expected = Buffer.from(`v1=${createHmac('sha256', secret).update(`${ts}.${r.body}`, 'utf8').digest('hex')}`);
      for (const offered of [sig, prev]) {
        if (offered === null) continue;
        const got = Buffer.from(offered);
        if (got.length === expected.length && timingSafeEqual(got, expected)) ok = true;
      }
    }
    if (!ok) return 'bad_signature';
    const id = String((JSON.parse(r.body) as { eventId?: string }).eventId);
    if (this.seen.has(id)) return 'duplicate';
    this.seen.add(id);
    return 'ok';
  }
}

(cert ? describe : describe.skip)('webhook signing and replay', () => {
  let env: Env;
  let rx: Receiver;
  beforeEach(async () => {
    env = await makeEnv();
    rx = await startReceiver();
  }, 180_000);
  afterEach(async () => {
    await env.close();
    await rx.close();
  }, 180_000);

  const dispatches = () => env.db.col<DispatchDoc>('webhook_dispatches');
  const setup = async () => {
    const app = await makeApp(env);
    const { endpoint, signingSecret } = await env.webhooks.create(app._id, { url: rx.url, events: ['call.incoming'] }, 'o');
    return { app, endpoint, secret: signingSecret };
  };
  const publish = (appId: string) => env.events.bus.publish({ appId, tenantId: null, type: 'call.incoming', data: { id: 'c1' } });
  const delivered = async (eventId: string) => until(async () => ((await dispatches().findOne({ event_id: eventId }))?.state === 'delivered' ? true : null));

  it('a delivered request verifies; a body, timestamp or secret change does not', async () => {
    const { app, secret } = await setup();
    const e = (await publish(app._id))!;
    env.events.worker.start();
    await delivered(e.eventId);
    const got = rx.received[0]!;
    const rec = (s: string[]) => new ReferenceReceiver(s);
    expect(rec([secret]).handle(got)).toBe('ok');
    expect(rec([secret]).handle({ ...got, body: got.body.replace('c1', 'c2') })).toBe('bad_signature');
    expect(rec(['whsec_wrong']).handle(got)).toBe('bad_signature');
    const ts = Number(got.headers['x-betazen-timestamp']);
    // moving the timestamp inside the window still breaks the signature (it covers "<ts>.<body>")
    expect(rec([secret]).handle({ ...got, headers: { ...got.headers, 'x-betazen-timestamp': String(ts + 5) } })).toBe('bad_signature');
    expect(rec([secret]).handle({ ...got, headers: { ...got.headers, 'x-betazen-signature': undefined } })).toBe('missing');
    expect(rec([secret]).handle({ ...got, headers: { ...got.headers, 'x-betazen-timestamp': 'yesterday' } })).toBe('bad_timestamp');
  });

  it('a captured request is refused outside the 300 s window, in both directions, even though its signature is valid', async () => {
    const { app, secret } = await setup();
    const e = (await publish(app._id))!;
    env.events.worker.start();
    await delivered(e.eventId);
    const got = rx.received[0]!;
    const at = Number(got.headers['x-betazen-timestamp']) * 1000;
    expect(new ReferenceReceiver([secret], () => at + 299_000).handle(got)).toBe('ok');
    expect(new ReferenceReceiver([secret], () => at + 301_000).handle(got)).toBe('stale');
    expect(new ReferenceReceiver([secret], () => at - 301_000).handle(got)).toBe('stale');
  });

  it('the same event delivered twice (retry or owner replay) is deduplicated by the receiver on its event id', async () => {
    const { app, secret } = await setup();
    const e = (await publish(app._id))!;
    env.events.worker.start();
    await delivered(e.eventId);
    const first = rx.received[0]!;
    const d = (await dispatches().findOne({ event_id: e.eventId }))!;
    await new Promise((r) => setTimeout(r, 1100)); // a replay is signed at its own time: the timestamp must move
    await env.events.admin.replay(app._id, d._id, 'o', { ip: '127.0.0.1', requestId: 'r-replay' });
    await until(() => rx.received.length >= 2);
    const second = rx.received[1]!;
    expect(second.body).toBe(first.body); // the stored bytes, never rebuilt
    expect(second.headers['x-betazen-delivery']).toBe(first.headers['x-betazen-delivery']);
    expect(Number(second.headers['x-betazen-timestamp'])).toBeGreaterThan(Number(first.headers['x-betazen-timestamp']));
    const receiver = new ReferenceReceiver([secret]);
    expect(receiver.handle(first)).toBe('ok');
    expect(receiver.handle(second)).toBe('duplicate');
    // an attacker re-sending the captured first request is a duplicate too
    expect(receiver.handle(first)).toBe('duplicate');
  });

  it('an owner replay is audited, and an old capture never becomes valid again because of it', async () => {
    const { app, secret } = await setup();
    const e = (await publish(app._id))!;
    env.events.worker.start();
    await delivered(e.eventId);
    const first = rx.received[0]!;
    const d = (await dispatches().findOne({ event_id: e.eventId }))!;
    await env.events.admin.replay(app._id, d._id, 'o', { ip: '127.0.0.1', requestId: 'r-replay' });
    const audit = await env.db.col('audit_logs').find({ action: 'webhook.dispatch_replayed' }).toArray();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ target_id: d._id });
    expect(JSON.stringify(audit[0])).not.toContain(secret);
    // the first capture, presented 10 minutes later, is still refused by a receiver
    const at = Number(first.headers['x-betazen-timestamp']) * 1000;
    expect(new ReferenceReceiver([secret], () => at + 600_000).handle(first)).toBe('stale');
    // a delivery that is not "dead/delivered/canceled" cannot be replayed
    await expect(env.events.admin.replay(app._id, 'not-a-dispatch', 'o')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('rotation overlap: the old secret still verifies through X-BetaZen-Signature-Previous, and stops after the overlap ends', async () => {
    const { app, endpoint, secret: v1 } = await setup();
    const r = await env.webhooks.rotateSecret(app._id, endpoint._id, { overlapHours: 24 }, 'o');
    const e = (await publish(app._id))!;
    env.events.worker.start();
    await delivered(e.eventId);
    const got = rx.received[0]!;
    const ts = Number(got.headers['x-betazen-timestamp']);
    expect(got.headers['x-betazen-signature']).toBe(signWebhook(r.signingSecret, ts, got.body));
    expect(got.headers['x-betazen-signature-previous']).toBe(signWebhook(v1, ts, got.body));
    expect(new ReferenceReceiver([v1]).handle(got)).toBe('ok'); // a receiver that has not switched yet
    expect(new ReferenceReceiver([r.signingSecret]).handle(got)).toBe('ok'); // one that has
    await env.webhooks.endOverlap(app._id, endpoint._id, 'o');
    const e2 = (await publish(app._id))!;
    await delivered(e2.eventId);
    const later = rx.received.at(-1)!;
    expect(later.headers['x-betazen-signature-previous']).toBeUndefined();
    expect(new ReferenceReceiver([v1]).handle(later)).toBe('bad_signature'); // the revoked secret no longer verifies
  });

  it('the signing secret is never in the delivery log, the dispatch row or the audit trail', async () => {
    const { app, endpoint, secret } = await setup();
    const e = (await publish(app._id))!;
    env.events.worker.start();
    await delivered(e.eventId);
    const dump = JSON.stringify([
      await env.db.col('webhook_dispatches').find({}).toArray(),
      await env.db.col('webhook_deliveries').find({}).toArray(),
      await env.db.col('audit_logs').find({}).toArray(),
      await env.webhooks.deliveriesOf(app._id, endpoint._id),
    ]);
    expect(dump).not.toContain(secret);
  });
});
