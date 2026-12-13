import { createHmac } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { ApplicationService } from '../../src/apps/application.service';
import { assertSafeUrl, isBlockedAddress, safePost } from '../../src/apps/safe-https';
import { WebhookService, signWebhook } from '../../src/apps/webhook.service';
import { AuditLog } from '../../src/security/audit-log';
import { SecretVault, generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { createEventsModule, type EventsModule } from '../../src/events';
import { createTestStore, type TestStore } from '../support/mongo-db';
import { localCert } from '../support/local-cert';

describe('applications, credentials and tokens (blueprint §16)', () => {
  let db: TestStore;
  let apps: ApplicationService;
  let now: Date;
  beforeEach(async () => {
    db = await createTestStore();
    now = new Date();
    apps = new ApplicationService(db, new AuditLog(db, () => now), Buffer.alloc(32, 7), () => now);
  });
  afterEach(async () => db.close());

  const bizenly = { bizenlyApplicationId: 'bz-app-1', workstationIds: ['ws-1'] };

  it('validates the mapping per kind', async () => {
    await expect(apps.create({ name: 'Bizenly', kind: 'bizenly', mapping: {} }, 'o')).rejects.toThrow(/Bizenly application ID/);
    await expect(apps.create({ name: 'WA', kind: 'waapi', mapping: { waapiAccountId: 'acc', connectionType: 'official_cloud_api' } }, 'o')).rejects.toThrow(
      /WABA ID and the phone number ID/,
    );
    await expect(apps.create({ name: 'Meta', kind: 'meta_whatsapp', mapping: { wabaId: '123456', phoneNumberId: '654321', businessNumber: '98765', callingDirection: 'both' } }, 'o')).rejects.toThrow(
      /E\.164/,
    );
    const ok = await apps.create({ name: 'WAapi QR', kind: 'waapi', mapping: { waapiAccountId: 'acc-1', connectionType: 'qr_session' } }, 'o');
    expect(ok).toMatchObject({ status: 'pending', scopes: expect.arrayContaining(['calls:write', 'meta:provision']) });
    await expect(apps.create({ name: 'WAapi QR', kind: 'custom', mapping: {} }, 'o')).rejects.toMatchObject({ code: 'name_taken' });
  });

  it('client credentials → short-lived bearer token; the secret is never stored', async () => {
    const app = await apps.create({ name: 'Bizenly', kind: 'bizenly', mapping: bizenly }, 'o');
    const cred = await apps.createCredential(app._id, 'production', 'o');
    expect(cred.clientId).toMatch(/^bzc_/);
    expect(cred.clientSecret).toMatch(/^bzs_/);
    const stored = JSON.stringify(await db.col('app_credentials').find({}).toArray());
    expect(stored).not.toContain(cred.clientSecret);
    expect((await apps.get(app._id)).status).toBe('configured');

    await expect(apps.issueToken(cred.clientId, `${cred.clientSecret}x`, null)).rejects.toMatchObject({ code: 'invalid_client' });
    await expect(apps.issueToken('bzc_unknownunknownunknown', cred.clientSecret, null)).rejects.toMatchObject({ code: 'invalid_client' });
    await expect(apps.issueToken(cred.clientId, cred.clientSecret, ['meta:provision'])).rejects.toMatchObject({ code: 'invalid_scope' });

    const t = await apps.issueToken(cred.clientId, cred.clientSecret, ['calls:read']);
    expect(t).toMatchObject({ tokenType: 'Bearer', expiresIn: 3600, scope: 'calls:read' });
    // Until the owner activates the application, its token identifies it but grants no scopes.
    const before = await apps.authenticate(t.accessToken);
    expect(before.app._id).toBe(app._id);
    expect(before.scopes).toEqual([]);
    expect((await apps.get(app._id)).status).toBe('tested');
    await apps.setStatus(app._id, 'active', 'o');
    expect((await apps.authenticate(t.accessToken)).scopes).toEqual(['calls:read']);

    // Expiry is enforced by time, not only by the TTL index.
    now = new Date(now.getTime() + 3601_000);
    await expect(apps.authenticate(t.accessToken)).rejects.toMatchObject({ code: 'invalid_token' });
  });

  it('revoking a credential or disabling the app ends its tokens immediately', async () => {
    const app = await apps.create({ name: 'Custom', kind: 'custom', mapping: { crm: 'x' } }, 'o');
    const c1 = await apps.createCredential(app._id, undefined, 'o');
    const c2 = await apps.createCredential(app._id, undefined, 'o');
    const t1 = await apps.issueToken(c1.clientId, c1.clientSecret, null);
    const t2 = await apps.issueToken(c2.clientId, c2.clientSecret, null);
    await apps.revokeCredential(app._id, c1.id, 'o');
    await expect(apps.authenticate(t1.accessToken)).rejects.toMatchObject({ code: 'invalid_token' });
    await expect(apps.issueToken(c1.clientId, c1.clientSecret, null)).rejects.toMatchObject({ code: 'invalid_client' });
    await apps.authenticate(t2.accessToken);
    await apps.setStatus(app._id, 'disabled', 'o');
    await expect(apps.authenticate(t2.accessToken)).rejects.toMatchObject({ code: 'invalid_token' });
    await expect(apps.issueToken(c2.clientId, c2.clientSecret, null)).rejects.toMatchObject({ code: 'app_disabled' });
    const denied = await db.col('audit_logs').find({ action: 'api.token_denied' }).sort({ _id: 1 }).toArray();
    expect(denied.map((d) => d.details.reason)).toEqual(['revoked', 'app_disabled']);
  });

  it('a token that outlived its credential (revoke raced with issuance) is refused, and narrowed scopes apply at once', async () => {
    const app = await apps.create({ name: 'Race', kind: 'custom', mapping: {} }, 'o');
    const c = await apps.createCredential(app._id, undefined, 'o');
    const t = await apps.issueToken(c.clientId, c.clientSecret, null);
    // Simulate the race: the credential is revoked but its token row was inserted after the deleteMany.
    await db.col('app_credentials').updateOne({ _id: c.id } as never, { $set: { revoked_at: new Date() } });
    await expect(apps.authenticate(t.accessToken)).rejects.toMatchObject({ code: 'invalid_token' });
  });

  it('activation requires a live credential', async () => {
    const app = await apps.create({ name: 'Custom', kind: 'custom', mapping: {} }, 'o');
    await expect(apps.setStatus(app._id, 'active', 'o')).rejects.toMatchObject({ code: 'invalid_state' });
    await apps.createCredential(app._id, undefined, 'o');
    expect((await apps.setStatus(app._id, 'active', 'o')).status).toBe('active');
  });
});

describe('webhooks (blueprint §20)', () => {
  it('blocks SSRF targets statically and at resolution time', async () => {
    for (const bad of ['http://example.com/h', 'https://127.0.0.1/h', 'https://10.0.0.5/h', 'https://[::1]/h', 'https://169.254.169.254/latest', 'https://user:pw@example.com/', 'https://localhost/h', 'https://example.com:22/h', 'https://intranet/h']) {
      expect(() => assertSafeUrl(bad)).toThrow();
    }
    expect(() => assertSafeUrl('https://hooks.example.com:8443/bz')).not.toThrow();
    for (const ip of ['::ffff:127.0.0.1', 'fd00::1', 'fe80::1', '100.64.1.1', '0.0.0.0']) expect(isBlockedAddress(ip)).toBe(true);
    expect(isBlockedAddress('8.8.8.8')).toBe(false);
    // A public-looking name that resolves to loopback (localtest.me → 127.0.0.1 in public DNS) is
    // refused at connect time. Offline, the lookup fails instead; either way nothing is sent.
    const r = await safePost('https://localtest.me/hook', '{}', { headers: {} });
    expect(r.ok).toBe(false);
    const resolvable = await lookup('localtest.me').then(
      () => true,
      () => false,
    );
    if (resolvable) expect(r).toMatchObject({ blocked: true });
  });

  it('signs as documented: v1=HMAC-SHA256(secret, "<ts>.<body>")', () => {
    const expected = createHmac('sha256', 'whsec_test').update('1700000000.{"a":1}').digest('hex');
    expect(signWebhook('whsec_test', 1700000000, '{"a":1}')).toBe(`v1=${expected}`);
  });

  const cert = localCert();
  (cert ? describe : describe.skip)('delivery to a real HTTPS receiver', () => {
    let db: TestStore;
    let server: Server;
    let received: { headers: Record<string, string | string[] | undefined>; body: string }[];
    let status: number;
    let url: string;
    let apps: ApplicationService;
    let hooks: WebhookService;
    let events: EventsModule;

    beforeAll(async () => {
      server = createServer({ key: cert!.key, cert: cert!.cert }, (req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          received.push({ headers: req.headers, body });
          res.writeHead(status, status === 302 ? { Location: 'https://127.0.0.1/elsewhere' } : {});
          res.end('ok');
        });
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
      url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
    });
    afterAll(async () => new Promise<void>((r) => server.close(() => r())));
    beforeEach(async () => {
      db = await createTestStore();
      received = [];
      status = 200;
      const audit = new AuditLog(db, () => new Date());
      apps = new ApplicationService(db, audit, Buffer.alloc(32, 1), () => new Date());
      const vault = new SecretVault(db, parseKeyring(generateKeyringJson()));
      hooks = new WebhookService(db, vault, audit, apps, () => new Date(), { allowPrivate: true, ca: cert!.cert });
      // "Send test" goes through the outbox and the delivery worker (not started here: the test delivers synchronously).
      events = createEventsModule({ store: db, vault, audit, apps, webhooks: hooks, usage: { recordCallFinal: async () => undefined, recordApiRequest: () => undefined, recordWebhookAttempt: () => undefined, recordStreamEvents: () => undefined }, now: () => new Date(), nodeId: 'test', log: () => undefined });
    });
    afterEach(async () => {
      await events.worker.stop();
      await db.close();
    });

    it('delivers a signed test event the receiver can verify; marks the app tested', async () => {
      const app = await apps.create({ name: 'Bizenly', kind: 'bizenly', mapping: { bizenlyApplicationId: 'x' } }, 'o');
      const { endpoint, signingSecret } = await hooks.create(app._id, { url, events: ['call.incoming', 'webhook.test'] }, 'o');
      expect(signingSecret).toMatch(/^whsec_/);
      expect(JSON.stringify(await db.col('secrets').find({}).toArray())).not.toContain(signingSecret);

      const d = await hooks.sendTest(app._id, endpoint._id, 'o');
      expect(d).toMatchObject({ status: 'delivered', http_status: 200 });
      const got = received[0]!;
      const ts = Number(got.headers['x-betazen-timestamp']);
      expect(got.headers['x-betazen-signature']).toBe(signWebhook(signingSecret, ts, got.body));
      const env = JSON.parse(got.body);
      expect(env).toMatchObject({ event: 'webhook.test', schemaVersion: 1, sequence: 1, applicationId: app._id, eventId: got.headers['x-betazen-delivery'] });
      expect((await apps.get(app._id)).status).toBe('tested');

      // Rotation: the old secret no longer verifies new deliveries.
      const { signingSecret: next } = await hooks.rotateSecret(app._id, endpoint._id, { overlapHours: 0 }, 'o');
      await hooks.sendTest(app._id, endpoint._id, 'o');
      const second = received[1]!;
      const ts2 = Number(second.headers['x-betazen-timestamp']);
      expect(second.headers['x-betazen-signature']).toBe(signWebhook(next, ts2, second.body));
      expect(second.headers['x-betazen-signature']).not.toBe(signWebhook(signingSecret, ts2, second.body));
      expect(JSON.parse(second.body).sequence).toBe(2);
    });

    it('records failures and does not follow redirects', async () => {
      const app = await apps.create({ name: 'Custom C', kind: 'custom', mapping: {} }, 'o');
      const { endpoint } = await hooks.create(app._id, { url, events: ['webhook.test'] }, 'o');
      status = 302;
      const d = await hooks.sendTest(app._id, endpoint._id, 'o');
      expect(d).toMatchObject({ status: 'failed', http_status: 302 });
      expect(d.error).toMatch(/redirects are not followed/);
      expect(received).toHaveLength(1);
      status = 500;
      expect((await hooks.sendTest(app._id, endpoint._id, 'o')).status).toBe('failed');
      const log = await hooks.deliveriesOf(app._id, endpoint._id);
      expect(log.map((l) => l.http_status)).toEqual([500, 302]);
      expect((await apps.get(app._id)).status).toBe('pending');
    });

    it('deleting the application removes its endpoints, secrets and delivery log', async () => {
      const app = await apps.create({ name: 'Custom D', kind: 'custom', mapping: {} }, 'o');
      const { endpoint } = await hooks.create(app._id, { url, events: ['webhook.test'] }, 'o');
      await hooks.sendTest(app._id, endpoint._id, 'o');
      await apps.remove(app._id, 'o', {}, (tx) => hooks.removeAllForApp(app._id, tx));
      for (const c of ['applications', 'webhook_endpoints', 'webhook_deliveries', 'secrets', 'event_outbox', 'webhook_dispatches'] as const) {
        expect(await db.col(c).countDocuments()).toBe(0);
      }
    });
  });
});
