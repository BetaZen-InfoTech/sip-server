import { createHmac } from 'node:crypto';
import { parseRetryAfter } from '../../src/apps/safe-https';
import { WebhookError, signWebhook } from '../../src/apps/webhook.service';
import { cert, makeApp, makeEnv, startReceiver, type Env, type Receiver } from './support';

describe('webhook signing helpers', () => {
  it('signature v1 is HMAC-SHA256 over "<ts>.<body>", unchanged since v0.4', () => {
    const want = createHmac('sha256', 'whsec_x').update('1700000000.{"a":1}').digest('hex');
    expect(signWebhook('whsec_x', 1700000000, '{"a":1}')).toBe(`v1=${want}`);
    expect(signWebhook('whsec_y', 1700000000, '{"a":1}')).not.toBe(`v1=${want}`);
    expect(signWebhook('whsec_x', 1700000001, '{"a":1}')).not.toBe(`v1=${want}`);
    expect(signWebhook('whsec_x', 1700000000, '{"a":2}')).not.toBe(`v1=${want}`);
  });

  it('parses Retry-After as seconds or an HTTP date and caps it at one hour', () => {
    expect(parseRetryAfter('7')).toBe(7);
    expect(parseRetryAfter('999999')).toBe(3600);
    expect(parseRetryAfter(undefined)).toBeUndefined();
    expect(parseRetryAfter('soon')).toBeUndefined();
    const now = Date.parse('2026-12-10T10:00:00Z');
    expect(parseRetryAfter('Thu, 10 Dec 2026 10:00:30 GMT', now)).toBe(30);
    expect(parseRetryAfter('Thu, 10 Dec 2026 09:00:00 GMT', now)).toBe(0);
    expect(parseRetryAfter('Fri, 11 Dec 2026 10:00:00 GMT', now)).toBe(3600);
  });
});

(cert ? describe : describe.skip)('secret rotation with overlap', () => {
  let env: Env;
  let rx: Receiver;
  beforeEach(async () => {
    env = await makeEnv();
    rx = await startReceiver();
  });
  afterEach(async () => {
    await env.close();
    await rx.close();
  });

  const create = async () => {
    const app = await makeApp(env);
    const { endpoint, signingSecret } = await env.webhooks.create(app._id, { url: rx.url, events: ['call.incoming'] }, 'o');
    return { app, endpoint, v1: signingSecret };
  };
  const secretNames = async () => (await env.db.col('secrets').find({}).toArray()).map((s) => s.name as string);
  const verify = (r: (typeof rx.received)[number], secret: string) => {
    const ts = Number(r.headers['x-betazen-timestamp']);
    return [r.headers['x-betazen-signature'], r.headers['x-betazen-signature-previous']].includes(signWebhook(secret, ts, r.body));
  };

  it('signs with the newest secret and also sends the old one as X-BetaZen-Signature-Previous during the overlap', async () => {
    const { app, endpoint, v1 } = await create();
    const r = await env.webhooks.rotateSecret(app._id, endpoint._id, { overlapHours: 24 }, 'o');
    expect(r.signingSecret).toMatch(/^whsec_/);
    expect(r.signingSecret).not.toBe(v1);
    expect(r.previousValidUntil!.getTime()).toBeGreaterThan(Date.now() + 23 * 3_600_000);
    await env.webhooks.sendTest(app._id, endpoint._id, 'o');
    const got = rx.received[0]!;
    const ts = Number(got.headers['x-betazen-timestamp']);
    // The main header is a plain single v1= value that a receiver on the new secret can compare as a whole.
    expect(got.headers['x-betazen-signature']).toBe(signWebhook(r.signingSecret, ts, got.body));
    expect(got.headers['x-betazen-signature-previous']).toBe(signWebhook(v1, ts, got.body));
    expect(verify(got, v1)).toBe(true);
    expect(verify(got, r.signingSecret)).toBe(true);
    expect(verify(got, 'whsec_unrelated')).toBe(false);
    expect((await env.webhooks.deliveriesOf(app._id, endpoint._id))[0]!.signed_with).toBe('current+previous');
  });

  it('keeps at most two secrets valid: a second rotation replaces the previous one', async () => {
    const { app, endpoint, v1 } = await create();
    const r2 = await env.webhooks.rotateSecret(app._id, endpoint._id, { overlapHours: 24 }, 'o');
    const r3 = await env.webhooks.rotateSecret(app._id, endpoint._id, { overlapHours: 24 }, 'o');
    await env.webhooks.sendTest(app._id, endpoint._id, 'o');
    const got = rx.received[0]!;
    expect(verify(got, r3.signingSecret)).toBe(true);
    expect(verify(got, r2.signingSecret)).toBe(true);
    expect(verify(got, v1)).toBe(false);
  });

  it('overlap 0 revokes the old secret at once', async () => {
    const { app, endpoint, v1 } = await create();
    const r = await env.webhooks.rotateSecret(app._id, endpoint._id, { overlapHours: 0 }, 'o');
    expect(r.previousValidUntil).toBeNull();
    await env.webhooks.sendTest(app._id, endpoint._id, 'o');
    const got = rx.received[0]!;
    expect(got.headers['x-betazen-signature-previous']).toBeUndefined();
    expect(verify(got, v1)).toBe(false);
    expect(await secretNames()).not.toContain(`webhook:${endpoint._id}:previous`);
  });

  it('end-overlap deletes the previous secret now; the sweeper deletes it after expiry; both are audited without secrets', async () => {
    const { app, endpoint, v1 } = await create();
    await env.webhooks.rotateSecret(app._id, endpoint._id, { overlapHours: 1 }, 'o');
    expect(await secretNames()).toContain(`webhook:${endpoint._id}:previous`);
    await env.webhooks.endOverlap(app._id, endpoint._id, 'o');
    expect(await secretNames()).not.toContain(`webhook:${endpoint._id}:previous`);
    expect((await env.webhooks.get(app._id, endpoint._id)).previous_secret_expires_at).toBeNull();

    await env.webhooks.rotateSecret(app._id, endpoint._id, { overlapHours: 1 }, 'o');
    expect(await env.webhooks.sweepExpiredOverlaps()).toBe(0);
    env.clock.offsetMs = 2 * 3_600_000;
    await env.webhooks.sendTest(app._id, endpoint._id, 'o'); // after expiry the header is no longer sent, even before the sweep
    expect(rx.received.at(-1)!.headers['x-betazen-signature-previous']).toBeUndefined();
    expect(await env.webhooks.sweepExpiredOverlaps()).toBe(1);
    expect(await secretNames()).not.toContain(`webhook:${endpoint._id}:previous`);
    expect(await env.webhooks.sweepExpiredOverlaps()).toBe(0);

    const audits = await env.db.col('audit_logs').find({ action: { $in: ['webhook.secret_rotated', 'webhook.previous_secret_ended'] } }).toArray();
    expect(audits.map((a) => a.action).sort()).toEqual(['webhook.previous_secret_ended', 'webhook.secret_rotated', 'webhook.secret_rotated']);
    expect(audits.find((a) => a.action === 'webhook.secret_rotated')!.details).toEqual({ appId: app._id, overlapHours: 1 });
    expect(JSON.stringify(audits)).not.toContain(v1);
  });

  it('never stores a signing secret in clear and rejects out-of-range overlaps', async () => {
    const { app, endpoint, v1 } = await create();
    const r = await env.webhooks.rotateSecret(app._id, endpoint._id, { overlapHours: 5 }, 'o');
    const dump = JSON.stringify([await env.db.col('secrets').find({}).toArray(), await env.db.col('webhook_endpoints').find({}).toArray(), await env.db.col('audit_logs').find({}).toArray()]);
    expect(dump).not.toContain(v1);
    expect(dump).not.toContain(r.signingSecret);
    await expect(env.webhooks.rotateSecret(app._id, endpoint._id, { overlapHours: 169 }, 'o')).rejects.toBeInstanceOf(WebhookError);
    await expect(env.webhooks.rotateSecret(app._id, endpoint._id, { overlapHours: -1 }, 'o')).rejects.toBeInstanceOf(WebhookError);
  });

  it('removing an endpoint removes both secrets', async () => {
    const { app, endpoint } = await create();
    await env.webhooks.rotateSecret(app._id, endpoint._id, { overlapHours: 3 }, 'o');
    await env.webhooks.remove(app._id, endpoint._id, 'o');
    expect((await secretNames()).filter((n) => n.startsWith('webhook:'))).toEqual([]);
  });
});
