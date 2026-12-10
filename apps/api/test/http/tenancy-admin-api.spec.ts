import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createAppContext, type AppContext } from '../../src/app-context';
import { SCOPE_NAMES } from '../../src/apps/catalog';
import { loadConfig } from '../../src/config';
import { createAdminApp } from '../../src/http/admin-app';
import { generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { totpAt } from '../../src/security/totp';
import { createTestStore, type TestStore } from '../support/mongo-db';

const P = '/admin/v1';
const POLICY = { maxVoiceAccounts: 5, maxConcurrentCalls: 3, callsPerMinute: 30, requestsPerMinute: 600, allowOutbound: false, allowedPrefixes: ['+91'], extensionRange: { from: 3000, to: 3099 } };

describe('tenants, voice accounts, numbers, policy and usage in the admin API', () => {
  let db: TestStore;
  let ctx: AppContext;
  let admin: INestApplication;
  let now: Date;
  let session = '';
  let csrf = '';
  const a = () => request(admin.getHttpServer());
  const auth = (r: request.Test) => r.set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).set('X-CSRF-Token', csrf);

  beforeEach(async () => {
    db = await createTestStore();
    now = new Date();
    ctx = await createAppContext(loadConfig({ NODE_ENV: 'test', MONGODB_URI: 'mongodb://unused', BETAZEN_TLS_CERT_FILE: '/nonexistent/server.crt' }), {
      store: db,
      keyring: parseKeyring(generateKeyringJson()),
      now: () => now,
      agentSocket: process.platform === 'win32' ? '\\\\.\\pipe\\bz-no-agent' : '/nonexistent/agent.sock',
    });
    admin = await createAdminApp(ctx, { logger: false, authRatePerMinute: 1000 });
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
    ctx.provisioning.stop();
    await admin.close();
    await db.close();
  });

  async function mkApp(name: string, kind: 'custom' | 'bizenly' = 'custom', mapping: Record<string, unknown> = {}) {
    return ctx.apps.create({ name, kind, mapping, scopes: [...SCOPE_NAMES] }, 'owner-1');
  }

  it('every route needs the owner session', async () => {
    const app = await mkApp('Auth app');
    for (const p of [`applications/${app._id}/tenants`, `applications/${app._id}/voice-accounts`, `applications/${app._id}/dids`, `applications/${app._id}/policy`, `applications/${app._id}/usage`, 'usage/summary', 'policies/extension-ranges', 'provisioning/settings', 'api-docs/openapi.json']) {
      await a().get(`${P}/${p}`).expect(401);
    }
    await a().post(`${P}/applications/${app._id}/tenants`).send({ name: 'x', externalRef: 'x' }).expect(401);
  });

  it('manages policy, tenants, voice accounts and numbers end to end', async () => {
    const app = await mkApp('Flow app');
    const base = `${P}/applications/${app._id}`;

    const put = await auth(a().put(`${base}/policy`)).send(POLICY).expect(200);
    expect(put.body.policy).toMatchObject({ maxVoiceAccounts: 5, extensionRange: { from: 3000, to: 3099 } });
    expect((await auth(a().get(`${base}/policy`)).expect(200)).body.usage).toMatchObject({ voiceAccounts: 0, activeCalls: 0 });
    const bad = await auth(a().put(`${base}/policy`)).send({ ...POLICY, maxVoiceAccounts: -1 }).expect(422);
    expect(bad.body.error.code).toBe('validation_failed');
    expect((await auth(a().get(`${P}/policies/extension-ranges`)).expect(200)).body.ranges).toEqual([{ appId: app._id, from: 3000, to: 3099 }]);

    const tenant = (await auth(a().post(`${base}/tenants`)).send({ name: 'Main', externalRef: 'ws-1' }).expect(201)).body;
    expect(tenant).toMatchObject({ name: 'Main', usable: true });
    await auth(a().post(`${base}/tenants`)).send({ name: 'Main again', externalRef: 'ws-1' }).expect(409);
    expect((await auth(a().get(`${base}/tenants`)).expect(200)).body.tenants).toHaveLength(1);

    const created = (await auth(a().post(`${base}/voice-accounts`)).send({ tenantId: tenant.id, displayName: 'Agent One' }).expect(201)).body;
    expect(created.sip.password).toEqual(expect.any(String));
    expect(created.voiceAccount).toMatchObject({ state: 'pending_apply' });
    const list = (await auth(a().get(`${base}/voice-accounts`)).expect(200)).body;
    expect(list.voiceAccounts).toHaveLength(1);
    expect(list.pendingApply).toBe(1);
    expect(JSON.stringify(list)).not.toContain(created.sip.password);

    const rotated = (await auth(a().post(`${base}/voice-accounts/${created.voiceAccount.id}/rotate`)).expect(200)).body;
    expect(rotated.sip.password).not.toBe(created.sip.password);
    await auth(a().post(`${base}/voice-accounts/${created.voiceAccount.id}/disable`)).expect(200);
    await auth(a().post(`${base}/voice-accounts/${created.voiceAccount.id}/enable`)).expect(200);

    await ctx.sip.createDid({ number: '+911140000020', trunkId: (await ctx.sip.createTrunk({ name: 'jio-t', operator: 'jio', authMode: 'ip', host: '203.0.113.10', matchCidrs: ['203.0.113.0/28'], maxChannels: 5 }, 'owner-1')).trunk.id }, 'owner-1');
    await auth(a().post(`${base}/dids`)).send({ number: '+911140000020' }).expect(201);
    expect((await auth(a().get(`${base}/dids`)).expect(200)).body.dids).toHaveLength(1);
    await auth(a().delete(`${base}/dids/911140000020`)).expect(204);
    expect((await auth(a().get(`${base}/dids`)).expect(200)).body.dids).toHaveLength(0);

    await auth(a().delete(`${base}/voice-accounts/${created.voiceAccount.id}`)).expect(204);
    await auth(a().delete(`${base}/tenants/${tenant.id}`)).expect(204);

    const usage = (await auth(a().get(`${base}/usage`)).expect(200)).body;
    expect(usage).toMatchObject({ totals: expect.any(Object), items: expect.any(Array), live: expect.any(Object) });
    expect((await auth(a().get(`${P}/usage/summary`)).expect(200)).body).toBeDefined();
    expect((await auth(a().get(`${P}/api-docs/openapi.json`)).expect(200)).body.openapi).toMatch(/^3\.1/);

    const audit = await db.col<{ action: string }>('audit_logs').find({}).toArray();
    const actions = audit.map((r) => r.action);
    for (const want of ['app_policy.updated', 'tenant.created', 'voice_account.created', 'voice_account.deleted']) expect(actions).toContain(want);
    expect(JSON.stringify(audit)).not.toContain(created.sip.password);
  });

  it('an application id never exposes another application\'s tenants, accounts or numbers', async () => {
    const A = await mkApp('Alpha app');
    const B = await mkApp('Beta app');
    await ctx.policies.put(A._id, POLICY, 'owner-1');
    const t = await ctx.tenancy.createTenant(A, { name: 'Tenant A', externalRef: 'ta' }, { type: 'owner', id: 'owner-1' });
    const v = await ctx.tenancy.createVoiceAccount(A, { tenantId: t.id, displayName: 'Agent A' }, { type: 'owner', id: 'owner-1' });
    const asB = `${P}/applications/${B._id}`;
    expect((await auth(a().get(`${asB}/tenants`)).expect(200)).body.tenants).toEqual([]);
    expect((await auth(a().get(`${asB}/voice-accounts`)).expect(200)).body.voiceAccounts).toEqual([]);
    await auth(a().patch(`${asB}/tenants/${t.id}`)).send({ status: 'disabled' }).expect(404);
    await auth(a().delete(`${asB}/tenants/${t.id}`)).expect(404);
    await auth(a().post(`${asB}/voice-accounts/${v.voiceAccount.id}/rotate`)).expect(404);
    await auth(a().post(`${asB}/voice-accounts/${v.voiceAccount.id}/disable`)).expect(404);
    await auth(a().delete(`${asB}/voice-accounts/${v.voiceAccount.id}`)).expect(404);
    await auth(a().get(`${P}/applications/11111111-1111-4111-8111-111111111111/tenants`)).expect(404);
    // B cannot create an account on A's tenant either
    await ctx.policies.put(B._id, { ...POLICY, extensionRange: { from: 3100, to: 3199 } }, 'owner-1');
    const refused = await auth(a().post(`${asB}/voice-accounts`)).send({ tenantId: t.id, displayName: 'Sneaky' }).expect(404);
    expect(refused.body.error.code).toBe('not_found');
  });

  it('critical operations need a fresh step-up; disabling does not', async () => {
    const app = await mkApp('Step app');
    const base = `${P}/applications/${app._id}`;
    await ctx.policies.put(app._id, POLICY, 'owner-1');
    const t = await ctx.tenancy.createTenant(app, { name: 'Tenant', externalRef: 't1' }, { type: 'owner', id: 'owner-1' });
    const v = await ctx.tenancy.createVoiceAccount(app, { tenantId: t.id, displayName: 'Agent' }, { type: 'owner', id: 'owner-1' });
    now = new Date(now.getTime() + 6 * 60_000);

    const denied = async (r: request.Test) => expect((await r.expect(403)).body.error.code).toBe('step_up_required');
    await denied(auth(a().post(`${base}/tenants`)).send({ name: 'New one', externalRef: 'n' }));
    await denied(auth(a().post(`${base}/tenants/import-mapping`)));
    await denied(auth(a().patch(`${base}/tenants/${t.id}`)).send({ status: 'active' }));
    await denied(auth(a().delete(`${base}/tenants/${t.id}`)));
    await denied(auth(a().post(`${base}/voice-accounts`)).send({ tenantId: t.id, displayName: 'New agent' }));
    await denied(auth(a().post(`${base}/voice-accounts/${v.voiceAccount.id}/rotate`)));
    await denied(auth(a().post(`${base}/voice-accounts/${v.voiceAccount.id}/enable`)));
    await denied(auth(a().delete(`${base}/voice-accounts/${v.voiceAccount.id}`)));
    await denied(auth(a().post(`${base}/dids`)).send({ number: '+911140000021' }));
    await denied(auth(a().put(`${base}/policy`)).send(POLICY));
    await denied(auth(a().put(`${P}/provisioning/settings`)).send({ autoApply: true }));

    // reads, disabling and turning auto-apply off stay available
    await auth(a().get(`${base}/tenants`)).expect(200);
    await auth(a().patch(`${base}/tenants/${t.id}`)).send({ status: 'disabled' }).expect(200);
    await auth(a().post(`${base}/voice-accounts/${v.voiceAccount.id}/disable`)).expect(200);
    await auth(a().put(`${P}/provisioning/settings`)).send({ autoApply: false }).expect(200);
  });

  it('auto-apply setting: read, enable after step-up, validation', async () => {
    expect((await auth(a().get(`${P}/provisioning/settings`)).expect(200)).body).toMatchObject({ autoApply: false, pending: 0 });
    await auth(a().put(`${P}/provisioning/settings`)).send({ autoApply: 'yes' }).expect(422);
    const on = await auth(a().put(`${P}/provisioning/settings`)).send({ autoApply: true }).expect(200);
    expect(on.body).toEqual({ autoApply: true });
    ctx.provisioning.stop();
    expect((await auth(a().get(`${P}/provisioning/settings`)).expect(200)).body.autoApply).toBe(true);
  });
});
