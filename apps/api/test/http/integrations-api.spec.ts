import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createAppContext, type AppContext } from '../../src/app-context';
import { loadConfig } from '../../src/config';
import type { DnsTransport } from '../../src/domains/dns-check';
import { createAdminApp } from '../../src/http/admin-app';
import { createPublicApp } from '../../src/public-api/public-app';
import { generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { totpAt } from '../../src/security/totp';
import { createTestStore, type TestStore } from '../support/mongo-db';

const P = '/admin/v1';
const IP = '93.184.216.34'; // any public address (sslip.io echoes it back)

describe('domains, TLS jobs, applications and the public /v1 API over HTTP', () => {
  let db: TestStore;
  let ctx: AppContext;
  let admin: INestApplication;
  let pub: INestApplication;
  let now: Date;
  let session = '';
  let csrf = '';
  const records: Record<string, string> = {};

  const dns: DnsTransport = {
    async query(_s, name, type) {
      if (type === 'A' && records[name]) return [records[name]!];
      throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' });
    },
  };
  const a = () => request(admin.getHttpServer());
  const v1 = () => request(pub.getHttpServer());
  const auth = (r: request.Test) => r.set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).set('X-CSRF-Token', csrf);

  beforeEach(async () => {
    db = await createTestStore();
    now = new Date();
    const config = loadConfig({ NODE_ENV: 'test', MONGODB_URI: 'mongodb://unused', BETAZEN_TLS_CERT_FILE: '/nonexistent/server.crt' });
    ctx = await createAppContext(config, {
      store: db,
      keyring: parseKeyring(generateKeyringJson()),
      now: () => now,
      dns: { transport: dns, resolvers: [{ name: 'R1', ip: '1.1.1.1' }], interfaceIps: () => [IP] },
      agentSocket: process.platform === 'win32' ? '\\\\.\\pipe\\bz-no-agent' : '/nonexistent/agent.sock',
    });
    admin = await createAdminApp(ctx, { logger: false, authRatePerMinute: 1000 });
    pub = await createPublicApp(ctx, { logger: false, tokenRatePerMinute: 1000 });
    // Enrollment completes MFA, so the new session starts with a fresh step-up window.
    const { token } = await ctx.auth.issueConsoleToken('enrollment');
    const begun = await a().post(`${P}/enrollment/begin`).send({ token }).expect(200);
    now = new Date(now.getTime() + 31_000);
    const done = await a()
      .post(`${P}/enrollment/complete`)
      .send({ token, email: 'owner@example.com', password: 'Correct-Horse-Battery-Staple-42', totpCode: totpAt(begun.body.totpSecret, now) })
      .expect(200);
    for (const raw of done.headers['set-cookie'] as unknown as string[]) {
      const [pair] = raw.split(';');
      const [k, v] = [pair!.slice(0, pair!.indexOf('=')), decodeURIComponent(pair!.slice(pair!.indexOf('=') + 1))];
      if (k === '__Host-bz_session') session = v;
      if (k === '__Host-bz_csrf') csrf = v;
    }
  });
  afterEach(async () => {
    await admin.close();
    await pub.close();
    await db.close();
  });

  it('domains: save (step-up), verify, export; activation refused until DNS points here', async () => {
    const saved = await auth(a().put(`${P}/domains`)).send({ baseDomain: 'example.com' }).expect(200);
    expect(saved.body.hosts[0]).toMatchObject({ role: 'sip-admin', fqdn: 'sip-admin.example.com' });
    // A hosts map naming only some roles is a partial update, not a validation error.
    await auth(a().put(`${P}/domains`)).send({ baseDomain: 'example.com', hosts: { 'sip-admin': { enabled: true } } }).expect(200);

    await auth(a().post(`${P}/tls/activate`)).send({ staging: true }).expect(409);

    records['sip-admin.example.com'] = IP;
    const checked = await auth(a().post(`${P}/domains/verify`)).expect(200);
    expect(checked.body.results.find((r: { role: string }) => r.role === 'sip-admin').status).toBe('ok');

    const zone = await auth(a().get(`${P}/domains/zone?format=csv`)).expect(200);
    expect(zone.headers['content-disposition']).toContain('betazen-dns.csv');
    expect(zone.text).toContain(`sip-admin.example.com,A,${IP},300,false`);

    // DNS verified: the job is created; the agent is not running here, so it fails visibly.
    const started = await auth(a().post(`${P}/tls/activate`)).send({ staging: true }).expect(202);
    expect(started.body.job).toMatchObject({ op: 'domains.activate', status: 'queued', params: { adminHost: 'sip-admin.example.com', apiHost: null, staging: true } });
    expect(started.body.skippedApiHost).toBe('sip-api.example.com');
    const job = await ctx.jobs.waitFor(started.body.job.id);
    expect(job.status).toBe('failed');
    const view = await auth(a().get(`${P}/jobs/${job._id}`)).expect(200);
    expect(view.body.error).toMatch(/agent not reachable/);

    // Six minutes later the step-up window has closed: critical changes are refused.
    now = new Date(now.getTime() + 6 * 60_000);
    const refused = await auth(a().put(`${P}/domains`)).send({ baseDomain: 'example.net' }).expect(403);
    expect(refused.body.error.code).toBe('step_up_required');
    await auth(a().post(`${P}/domains/verify`)).expect(200); // read-only checks stay available
  });

  it('applications: credential (shown once) → OAuth token on /v1 → scoped access', async () => {
    const cat = await auth(a().get(`${P}/applications/catalog`)).expect(200);
    expect(cat.body.kinds.map((k: { kind: string }) => k.kind)).toEqual(['bizenly', 'waapi', 'meta_whatsapp', 'custom']);

    const created = await auth(a().post(`${P}/applications`))
      .send({ name: 'Bizenly production', kind: 'bizenly', mapping: { bizenlyApplicationId: 'bz-1', workstationIds: ['ws-7'] } })
      .expect(201);
    const appId = created.body.id;
    const cred = await auth(a().post(`${P}/applications/${appId}/credentials`)).send({ label: 'prod' }).expect(201);
    expect(cred.body.clientSecret).toMatch(/^bzs_/);
    const detail = await auth(a().get(`${P}/applications/${appId}`)).expect(200);
    expect(JSON.stringify(detail.body)).not.toContain(cred.body.clientSecret);

    await v1().get('/v1/health').expect(200, { status: 'ok' });
    const bad = await v1().post('/v1/auth/token').type('form').send({ grant_type: 'client_credentials', client_id: cred.body.clientId, client_secret: 'wrong' }).expect(401);
    expect(bad.body).toEqual({ error: 'invalid_client', error_description: 'invalid client credentials' });

    const malformed = Buffer.from('%E0%A4%A:x').toString('base64');
    const mal = await v1().post('/v1/auth/token').set('Authorization', `Basic ${malformed}`).type('form').send({ grant_type: 'client_credentials' }).expect(401);
    expect(mal.body.error).toBe('invalid_client');

    const basic = Buffer.from(`${cred.body.clientId}:${cred.body.clientSecret}`).toString('base64');
    const tok = await v1().post('/v1/auth/token').set('Authorization', `Basic ${basic}`).type('form').send({ grant_type: 'client_credentials' }).expect(200);
    expect(tok.headers['cache-control']).toBe('no-store');
    expect(tok.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600 });

    const me = await v1().get('/v1/me').set('Authorization', `Bearer ${tok.body.access_token}`).expect(200);
    expect(me.body.application).toMatchObject({ id: appId, kind: 'bizenly', mapping: { bizenlyApplicationId: 'bz-1' } });
    const noScope = await v1().get('/v1/webhooks').set('Authorization', `Bearer ${tok.body.access_token}`).expect(403);
    expect(noScope.body.error.code).toBe('insufficient_scope');
    await v1().get('/v1/me').expect(401);
    await v1().get('/v1/me').set('Authorization', 'Bearer bzt_forged').expect(401);

    // The public listener has no admin routes, even with a valid token.
    await v1().get('/admin/v1/system/overview').set('Authorization', `Bearer ${tok.body.access_token}`).expect(404);
    await v1().get('/admin/v1/applications').expect(404);

    // JSON body works too.
    await v1().post('/v1/auth/token').send({ grant_type: 'client_credentials', client_id: cred.body.clientId, client_secret: cred.body.clientSecret }).expect(200);

    // Disabling cuts access at once.
    await auth(a().post(`${P}/applications/${appId}/status`)).send({ status: 'disabled' }).expect(200);
    await v1().get('/v1/me').set('Authorization', `Bearer ${tok.body.access_token}`).expect(401);

    // Unsafe webhook URLs are refused.
    const unsafe = await auth(a().post(`${P}/applications/${appId}/webhooks`)).send({ url: 'https://10.0.0.1/hook', events: ['call.incoming'] }).expect(422);
    expect(unsafe.body.error.code).toBe('unsafe_url');

    // Credentials need a fresh step-up.
    now = new Date(now.getTime() + 6 * 60_000);
    await auth(a().post(`${P}/applications/${appId}/credentials`)).send({}).expect(403);
  });
});
