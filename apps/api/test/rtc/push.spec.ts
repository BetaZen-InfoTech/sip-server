import { createVerify, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { createServer as createHttpsServer, type Server } from 'node:https';
import { createSecureServer, type Http2SecureServer } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { PushService } from '../../src/rtc/push/push.service';
import type { PushMessage, PushTarget } from '../../src/rtc/contracts';
import { AuditLog } from '../../src/security/audit-log';
import { SecretVault, generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { localCert } from '../support/local-cert';
import { createTestStore, type TestStore } from '../support/mongo-db';

const tls = localCert();
const d = tls ? describe : describe.skip;
const NOW = new Date('2026-12-10T10:00:00Z');
const APP = '11111111-1111-4111-8111-111111111111';
const CALL = '22222222-2222-4222-8222-222222222222';

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const rsaPem = rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const ecPem = ec.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const serviceAccount = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ type: 'service_account', project_id: 'betazen-demo-1', client_email: 'push@betazen-demo-1.iam.gserviceaccount.com', private_key: rsaPem, private_key_id: 'k1', token_uri: 'https://evil.example/token', ...over });

const incoming: PushMessage = { type: 'bz.incoming_call', callId: CALL, applicationId: APP, tenantId: 'tenant-1', voiceAccountId: 'va-1', from: '+919876543210', did: '+911140000001', expiresAt: '2026-12-10T10:00:30.000Z' };
const fcmTarget = (token = 'fcm-token-ok-1234567890'): PushTarget => ({ deviceId: 'dev-1', platform: 'android', kind: 'fcm', token, environment: null, topic: null });
const apnsTarget = (token = 'ab'.repeat(32)): PushTarget => ({ deviceId: 'dev-2', platform: 'ios', kind: 'apns_voip', token, environment: 'sandbox', topic: 'com.example.app.voip' });

const b64uJson = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as Record<string, unknown>;

function verifyJwt(jwt: string, key: KeyObject, alg: 'RSA-SHA256' | 'SHA256', ieee = false) {
  const [h, c, s] = jwt.split('.') as [string, string, string];
  const v = createVerify(alg).update(`${h}.${c}`);
  const ok = v.verify(ieee ? { key, dsaEncoding: 'ieee-p1363' } : key, Buffer.from(s, 'base64url'));
  return { ok, head: b64uJson(h), claims: b64uJson(c) };
}

d('PushService', () => {
  let db: TestStore;
  let svc: PushService;
  let vault: SecretVault;
  let google: Server;
  let apple: Http2SecureServer;
  const seen = { tokenPosts: 0, tokenAssertions: [] as string[], sends: [] as { auth: string | undefined; path: string; body: Record<string, unknown> }[], apns: [] as { headers: Record<string, unknown>; body: Record<string, unknown> }[] };
  let base: string;
  let appleBase: string;

  beforeAll(async () => {
    google = createHttpsServer({ key: tls!.key, cert: tls!.cert }, (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (req.url === '/token') {
          seen.tokenPosts++;
          const form = new URLSearchParams(body);
          seen.tokenAssertions.push(form.get('assertion') ?? '');
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(form.get('grant_type') === 'urn:ietf:params:oauth:grant-type:jwt-bearer' ? { access_token: `tok${seen.tokenPosts}`, expires_in: 3600, token_type: 'Bearer' } : { error: 'invalid_grant' }));
          return;
        }
        const parsed = JSON.parse(body) as { message: { token: string } };
        seen.sends.push({ auth: req.headers.authorization, path: req.url ?? '', body: parsed as unknown as Record<string, unknown> });
        res.setHeader('content-type', 'application/json');
        if (parsed.message.token.startsWith('fcm-token-dead')) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: { code: 404, status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }));
        } else if (parsed.message.token.startsWith('fcm-token-quota')) {
          res.statusCode = 429;
          res.end(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED' } }));
        } else {
          res.end(JSON.stringify({ name: 'projects/p/messages/1' }));
        }
      });
    });
    await new Promise<void>((r) => google.listen(0, '127.0.0.1', r));
    base = `https://127.0.0.1:${(google.address() as AddressInfo).port}`;

    apple = createSecureServer({ key: tls!.key, cert: tls!.cert });
    apple.on('stream', (stream, headers) => {
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('end', () => {
        seen.apns.push({ headers: { ...headers }, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown> });
        const path = String(headers[':path']);
        if (path.endsWith('dead'.repeat(16))) {
          stream.respond({ ':status': 410, 'content-type': 'application/json' });
          stream.end(JSON.stringify({ reason: 'Unregistered' }));
        } else if (path.endsWith('bad0'.repeat(16))) {
          stream.respond({ ':status': 400, 'content-type': 'application/json' });
          stream.end(JSON.stringify({ reason: 'BadDeviceToken' }));
        } else {
          stream.respond({ ':status': 200 });
          stream.end();
        }
      });
    });
    await new Promise<void>((r) => apple.listen(0, '127.0.0.1', r));
    appleBase = `https://127.0.0.1:${(apple.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    google.close();
    apple.close();
  });

  beforeEach(async () => {
    db = await createTestStore();
    vault = new SecretVault(db, parseKeyring(generateKeyringJson()));
    svc = new PushService({ store: db, vault, audit: new AuditLog(db, () => NOW), now: () => NOW }, { ca: tls!.cert, timeoutMs: 3000, fcm: { tokenUrl: `${base}/token`, sendBaseUrl: base }, apns: { productionUrl: appleBase, sandboxUrl: appleBase } });
    seen.tokenPosts = 0;
    seen.tokenAssertions = [];
    seen.sends = [];
    seen.apns = [];
  });
  afterEach(async () => db.close());

  describe('credentials', () => {
    it('stores FCM and APNs credentials encrypted in the vault and never returns or logs the private key', async () => {
      expect(await svc.status(APP)).toEqual({ fcm: null, apns: null, apnsTopicMismatch: 0 });
      expect(await svc.configured(APP)).toEqual({ fcm: false, apns: false });
      const s1 = await svc.setFcm(APP, { serviceAccountJson: serviceAccount() }, 'owner-1');
      expect(s1.fcm).toMatchObject({ configured: true, projectId: 'betazen-demo-1', clientEmail: 'push@betazen-demo-1.iam.gserviceaccount.com', updatedAt: NOW.toISOString() });
      const s2 = await svc.setApns(APP, { keyId: 'ABC123DEFG', teamId: 'TEAM123456', bundleId: 'com.example.app', privateKeyPem: ecPem, environment: 'sandbox' }, 'owner-1');
      expect(s2.apns).toMatchObject({ configured: true, keyId: 'ABC123DEFG', teamId: 'TEAM123456', bundleId: 'com.example.app', environment: 'sandbox' });
      expect(await svc.configured(APP)).toEqual({ fcm: true, apns: true });
      const everything = JSON.stringify([s1, s2, await db.col('server_settings').find().toArray(), await db.col('audit_logs').find().toArray(), await db.col('secrets').find().toArray()]);
      expect(everything).not.toContain('PRIVATE KEY');
      expect(everything).not.toContain('MIIE'); // base64 of PKCS#8 RSA keys
      expect(everything).not.toContain('evil.example'); // the token_uri of the JSON is ignored
      const audit = await db.col<{ action: string }>('audit_logs').find({ action: /^push\./ }).toArray();
      expect(audit.map((a) => a.action).sort()).toEqual(['push.apns.configured', 'push.fcm.configured']);
    });

    it('rejects malformed credentials with a field-level error', async () => {
      const bad: Array<[string, () => Promise<unknown>]> = [
        ['not json', () => svc.setFcm(APP, { serviceAccountJson: '{nope' }, 'o')],
        ['wrong type', () => svc.setFcm(APP, { serviceAccountJson: serviceAccount({ type: 'authorized_user' }) }, 'o')],
        ['bad project id', () => svc.setFcm(APP, { serviceAccountJson: serviceAccount({ project_id: 'X' }) }, 'o')],
        ['ec key as service account key', () => svc.setFcm(APP, { serviceAccountJson: serviceAccount({ private_key: ecPem }) }, 'o')],
        ['garbage key', () => svc.setFcm(APP, { serviceAccountJson: serviceAccount({ private_key: 'x' }) }, 'o')],
        ['rsa key as apns key', () => svc.setApns(APP, { keyId: 'ABC123DEFG', teamId: 'TEAM123456', bundleId: 'com.example.app', privateKeyPem: rsaPem, environment: 'production' }, 'o')],
      ];
      for (const [name, fn] of bad) await expect(fn()).rejects.toMatchObject({ status: 422, code: 'validation_failed' }).catch((e) => { throw new Error(`${name}: ${String(e)}`); });
      for (const input of [{ keyId: 'abc', teamId: 'TEAM123456', bundleId: 'com.example.app', privateKeyPem: ecPem, environment: 'sandbox' }, { keyId: 'ABC123DEFG', teamId: 'TEAM123456', bundleId: 'com example', privateKeyPem: ecPem, environment: 'sandbox' }, { keyId: 'ABC123DEFG', teamId: 'TEAM123456', bundleId: 'com.example.app', privateKeyPem: ecPem, environment: 'staging' }]) {
        await expect(svc.setApns(APP, input, 'o')).rejects.toThrow();
      }
      await expect(svc.setFcm(APP, { serviceAccountJson: 'x'.repeat(17_000) }, 'o')).rejects.toThrow();
      expect(await svc.configured(APP)).toEqual({ fcm: false, apns: false });
    });

    it('removes credentials, also when the application is deleted', async () => {
      await svc.setFcm(APP, { serviceAccountJson: serviceAccount() }, 'o');
      await svc.setApns(APP, { keyId: 'ABC123DEFG', teamId: 'TEAM123456', bundleId: 'com.example.app', privateKeyPem: ecPem, environment: 'production' }, 'o');
      expect((await svc.remove(APP, 'fcm', 'o')).fcm).toBeNull();
      expect(await vault.getByName(`push.fcm.${APP.replace(/-/g, "_")}`)).toBeNull();
      expect(await vault.getByName(`push.apns.${APP.replace(/-/g, "_")}`)).not.toBeNull();
      await db.transaction(async (tx) => svc.removeForApp(APP, tx));
      expect(await svc.status(APP)).toEqual({ fcm: null, apns: null, apnsTopicMismatch: 0 });
      expect(await vault.getByName(`push.apns.${APP.replace(/-/g, "_")}`)).toBeNull();
    });
  });

  describe('FCM HTTP v1', () => {
    beforeEach(async () => {
      await svc.setFcm(APP, { serviceAccountJson: serviceAccount() }, 'o');
    });

    it('signs an RS256 assertion, sends a high-priority data message and caches the access token', async () => {
      const [r1] = await svc.send(APP, [fcmTarget()], incoming, 30);
      expect(r1).toEqual({ deviceId: 'dev-1', ok: true, status: 200, error: null, tokenInvalid: false });
      const { ok, head, claims } = verifyJwt(seen.tokenAssertions[0]!, rsa.publicKey, 'RSA-SHA256');
      expect(ok).toBe(true);
      expect(head).toEqual({ alg: 'RS256', typ: 'JWT' });
      expect(claims).toMatchObject({ iss: 'push@betazen-demo-1.iam.gserviceaccount.com', scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: `${base}/token`, iat: NOW.getTime() / 1000, exp: NOW.getTime() / 1000 + 3600 });
      const sent = seen.sends[0]!;
      expect(sent.auth).toBe('Bearer tok1');
      expect(sent.path).toBe('/v1/projects/betazen-demo-1/messages:send');
      expect(sent.body).toEqual({
        message: {
          token: 'fcm-token-ok-1234567890',
          android: { priority: 'HIGH', ttl: '30s', collapse_key: `bzcall-${CALL}` },
          data: { type: 'bz.incoming_call', v: '1', callId: CALL, applicationId: APP, tenantId: 'tenant-1', voiceAccountId: 'va-1', from: '+919876543210', did: '+911140000001', expiresAt: '2026-12-10T10:00:30.000Z', sentAt: NOW.toISOString() },
        },
      });
      await svc.send(APP, [fcmTarget()], incoming, 30);
      expect(seen.tokenPosts).toBe(1); // cached until 60 s before expiry
      expect(seen.sends).toHaveLength(2);
    });

    it('sends cancellation and test messages with the same collapse key rules; payloads hold ids only', async () => {
      await svc.send(APP, [fcmTarget()], { type: 'bz.call_cancelled', callId: CALL, applicationId: APP, reason: 'answered_elsewhere' }, 30);
      const m = (seen.sends[0]!.body as { message: { android: { collapse_key: string }; data: Record<string, string> } }).message;
      expect(m.android.collapse_key).toBe(`bzcall-${CALL}`);
      expect(m.data).toEqual({ type: 'bz.call_cancelled', v: '1', callId: CALL, applicationId: APP, reason: 'answered_elsewhere', sentAt: NOW.toISOString() });
      await svc.send(APP, [fcmTarget()], { type: 'bz.test', applicationId: APP, sentAt: NOW.toISOString() }, 60);
      expect((seen.sends[1]!.body as { message: { android: { collapse_key: string } } }).message.android.collapse_key).toBe('bztest');
      const all = JSON.stringify(seen.sends);
      expect(all).not.toMatch(/password|secret|join|bzj_|credential/i);
    });

    it('marks an unregistered token invalid and reports other failures without throwing', async () => {
      const results = await svc.send(APP, [fcmTarget('fcm-token-dead-1234567890'), fcmTarget('fcm-token-quota-1234567890'), fcmTarget()], incoming, 30);
      expect(results[0]).toMatchObject({ ok: false, status: 404, error: 'UNREGISTERED', tokenInvalid: true });
      expect(results[1]).toMatchObject({ ok: false, status: 429, error: 'RESOURCE_EXHAUSTED', tokenInvalid: false });
      expect(results[2]).toMatchObject({ ok: true });
    });

    it('reports a network failure as a result', async () => {
      const dead = new PushService({ store: db, vault, audit: new AuditLog(db, () => NOW), now: () => NOW }, { ca: tls!.cert, timeoutMs: 800, fcm: { tokenUrl: 'https://127.0.0.1:1/token', sendBaseUrl: 'https://127.0.0.1:1' } });
      const [r] = await dead.send(APP, [fcmTarget()], incoming, 30);
      expect(r).toMatchObject({ ok: false, status: null, tokenInvalid: false });
      expect(r!.error).toBeTruthy();
    });
  });

  describe('APNs VoIP', () => {
    beforeEach(async () => {
      await svc.setApns(APP, { keyId: 'ABC123DEFG', teamId: 'TEAM123456', bundleId: 'com.example.app', privateKeyPem: ecPem, environment: 'sandbox' }, 'o');
    });

    it('sends a voip push with the required headers and an ES256 provider token', async () => {
      const [r] = await svc.send(APP, [apnsTarget()], incoming, 30);
      expect(r).toEqual({ deviceId: 'dev-2', ok: true, status: 200, error: null, tokenInvalid: false });
      const req = seen.apns[0]!;
      expect(req.headers[':method']).toBe('POST');
      expect(req.headers[':path']).toBe(`/3/device/${'ab'.repeat(32)}`);
      expect(req.headers['apns-push-type']).toBe('voip');
      expect(req.headers['apns-topic']).toBe('com.example.app.voip');
      expect(req.headers['apns-priority']).toBe('10');
      expect(req.headers['apns-collapse-id']).toBe(CALL);
      expect(Number(req.headers['apns-expiration'])).toBe(NOW.getTime() / 1000 + 30);
      const auth = String(req.headers.authorization);
      expect(auth).toMatch(/^bearer /);
      const { ok, head, claims } = verifyJwt(auth.slice(7), ec.publicKey, 'SHA256', true);
      expect(ok).toBe(true);
      expect(head).toEqual({ alg: 'ES256', kid: 'ABC123DEFG' });
      expect(claims).toEqual({ iss: 'TEAM123456', iat: NOW.getTime() / 1000 });
      expect(req.body).toEqual({ aps: {}, bz: { type: 'bz.incoming_call', v: '1', callId: CALL, applicationId: APP, tenantId: 'tenant-1', voiceAccountId: 'va-1', from: '+919876543210', did: '+911140000001', expiresAt: '2026-12-10T10:00:30.000Z', sentAt: NOW.toISOString() } });
      // the provider token is reused
      await svc.send(APP, [apnsTarget()], incoming, 30);
      expect(seen.apns[1]!.headers.authorization).toBe(auth);
    });

    it('never sends a VoIP push for a cancellation (iOS requires CallKit for every VoIP push)', async () => {
      const [r] = await svc.send(APP, [apnsTarget()], { type: 'bz.call_cancelled', callId: CALL, applicationId: APP, reason: 'caller_hangup' }, 30);
      expect(r).toEqual({ deviceId: 'dev-2', ok: false, status: null, error: 'skipped_voip_cancel', tokenInvalid: false });
      expect(seen.apns).toHaveLength(0);
    });

    it('marks dead and malformed device tokens invalid', async () => {
      const results = await svc.send(APP, [apnsTarget('dead'.repeat(16)), apnsTarget('bad0'.repeat(16))], incoming, 30);
      expect(results[0]).toMatchObject({ ok: false, status: 410, error: 'Unregistered', tokenInvalid: true });
      expect(results[1]).toMatchObject({ ok: false, status: 400, error: 'BadDeviceToken', tokenInvalid: true });
    });
  });

  it('refuses to send without credentials (no mock success) and mixes platforms in one call', async () => {
    const none = await svc.send(APP, [fcmTarget(), apnsTarget()], incoming, 30);
    expect(none.map((r) => [r.ok, r.status])).toEqual([[false, null], [false, null]]);
    expect(none[0]!.error).toContain('push_not_configured');
    expect(none[1]!.error).toContain('push_not_configured');
    expect(seen.sends).toHaveLength(0);
    await svc.setFcm(APP, { serviceAccountJson: serviceAccount() }, 'o');
    const mixed = await svc.send(APP, [fcmTarget(), apnsTarget()], incoming, 30);
    expect(mixed[0]!.ok).toBe(true);
    expect(mixed[1]!.error).toContain('push_not_configured');
    expect(await svc.send(APP, [], incoming, 30)).toEqual([]);
  });
});
