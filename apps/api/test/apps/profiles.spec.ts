import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createAppContext, type AppContext } from '../../src/app-context';
import { SCOPE_NAMES } from '../../src/apps/catalog';
import { loadConfig } from '../../src/config';
import { createAdminApp } from '../../src/http/admin-app';
import { generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { totpAt } from '../../src/security/totp';
import { OWNER_ACTOR, makeV1Harness, type V1Harness } from '../support/app-harness';
import { WORLD_MAPPING, bizenlyWorld, type World } from '../support/bizenly-world';
import { createTestStore, type TestStore } from '../support/mongo-db';

describe('Bizenly profile (service and /v1 behaviour)', () => {
  let h: V1Harness;
  beforeEach(async () => {
    h = await makeV1Harness();
  });
  afterEach(async () => h.closeAll());
  const owner = { id: 'owner-1' };

  it('a missing profile means the 0.7 behaviour; other kinds have none', async () => {
    const a = await h.mkApp('Bizenly', { kind: 'bizenly', mapping: WORLD_MAPPING });
    expect(await h.ctx.profiles.bizenly(a.app._id)).toEqual({ requireBinding: 'none', allowTenantProvisioning: false, defaultIncomingMode: 'sip', maxVoiceAccountsPerWorkstation: null });
    expect(await h.ctx.profiles.get(a.app)).toEqual({ kind: 'bizenly', bizenly: await h.ctx.profiles.bizenly(a.app._id) });
    expect(await h.ctx.profiles.exists(a.app._id)).toBe(false);
    const c = await h.mkApp('Custom', { kind: 'custom' });
    expect(await h.ctx.profiles.get(c.app)).toBeNull();
    await expect(h.ctx.profiles.save(c.app, { bizenly: {} }, owner)).rejects.toMatchObject({ code: 'app_not_eligible' });
  });

  it('a new application (no tenants) starts strict when its profile is first saved; a running one keeps its behaviour', async () => {
    const fresh = await h.mkApp('Fresh', { kind: 'bizenly', mapping: WORLD_MAPPING });
    await h.ctx.profiles.save(fresh.app, { bizenly: { allowTenantProvisioning: true } }, owner);
    expect(await h.ctx.profiles.bizenly(fresh.app._id)).toMatchObject({ requireBinding: 'workstation', allowTenantProvisioning: true });

    const running = await h.mkApp('Running', { kind: 'bizenly', mapping: WORLD_MAPPING });
    await h.ctx.tenancy.importFromMapping(running.app, OWNER_ACTOR);
    await h.ctx.profiles.save(running.app, { bizenly: { defaultIncomingMode: 'claim' } }, owner);
    expect(await h.ctx.profiles.bizenly(running.app._id)).toMatchObject({ requireBinding: 'none', defaultIncomingMode: 'claim' });
  });

  it('merges partial saves, validates strictly, caches for 10 s and invalidates on save', async () => {
    const a = await h.mkApp('Merge', { kind: 'bizenly', mapping: WORLD_MAPPING });
    await h.ctx.profiles.save(a.app, { bizenly: { requireBinding: 'none', maxVoiceAccountsPerWorkstation: 3 } }, owner);
    await h.ctx.profiles.save(a.app, { bizenly: { allowTenantProvisioning: true } }, owner);
    expect(await h.ctx.profiles.bizenly(a.app._id)).toEqual({ requireBinding: 'none', allowTenantProvisioning: true, defaultIncomingMode: 'sip', maxVoiceAccountsPerWorkstation: 3 });
    await expect(h.ctx.profiles.save(a.app, { bizenly: { maxVoiceAccountsPerWorkstation: 0 } }, owner)).rejects.toThrow();
    await expect(h.ctx.profiles.save(a.app, { bizenly: { nope: true } }, owner)).rejects.toThrow();
    await expect(h.ctx.profiles.save(a.app, { waapi: { notes: 'x' } }, owner)).rejects.toMatchObject({ code: 'validation_failed' });
    // direct database change is only seen after the cache window; saving invalidates at once
    await h.db.col('app_profiles').updateOne({ _id: a.app._id as never }, { $set: { 'bizenly.max_voice_accounts_per_workstation': 7 } });
    expect((await h.ctx.profiles.bizenly(a.app._id)).maxVoiceAccountsPerWorkstation).toBe(3);
    await h.ctx.profiles.save(a.app, { bizenly: { allowTenantProvisioning: false } }, owner);
    expect((await h.ctx.profiles.bizenly(a.app._id)).maxVoiceAccountsPerWorkstation).toBe(7);
  });

  it('audits the save without any secret and deletes the profile with the application data', async () => {
    const a = await h.mkApp('Audit', { kind: 'bizenly', mapping: WORLD_MAPPING });
    await h.ctx.profiles.save(a.app, { bizenly: { requireBinding: 'workstation' } }, owner);
    const rows = await h.db.col('audit_logs').find({ action: 'application.profile_saved' }).toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.details).toMatchObject({ kind: 'bizenly', requireBinding: 'workstation' });
    await h.db.transaction(async (tx) => h.ctx.tenancy.removeAllForApp(a.app._id, tx));
    expect(await h.db.col('app_profiles').countDocuments({ _id: a.app._id as never })).toBe(0);
  });

  describe('voice accounts', () => {
    let w: World;
    beforeEach(async () => {
      w = await bizenlyWorld(h);
    });

    it('the per-workstation limit refuses the next account of that workstation only', async () => {
      await h.ctx.profiles.save(w.a.app, { bizenly: { maxVoiceAccountsPerWorkstation: 2 } }, owner);
      await w.a.post('/v1/voice-accounts', { tenantId: w.tenant.wsA1, displayName: 'Second' }).expect(201); // the world already has one
      const over = await w.a.post('/v1/voice-accounts', { tenantId: w.tenant.wsA1, displayName: 'Third' }).expect(429);
      expect(over.body.error).toMatchObject({ code: 'quota_exceeded', quota: 'voice_accounts_per_workstation', limit: 2 });
      await w.a.post('/v1/voice-accounts', { tenantId: w.tenant.wsA2, displayName: 'Other workstation' }).expect(201);
    });

    it('the default incoming mode applies to new accounts unless the request says otherwise', async () => {
      const before = await w.a.post('/v1/voice-accounts', { tenantId: w.tenant.wsA1, displayName: 'Before' }).expect(201);
      expect(before.body.voiceAccount.incomingMode).toBe('sip');
      await h.ctx.profiles.save(w.a.app, { bizenly: { defaultIncomingMode: 'claim' } }, owner);
      const claim = await w.a.post('/v1/voice-accounts', { tenantId: w.tenant.wsA1, displayName: 'Claim' }).expect(201);
      expect(claim.body.voiceAccount.incomingMode).toBe('claim');
      const sip = await w.a.post('/v1/voice-accounts', { tenantId: w.tenant.wsA1, displayName: 'Sip', incomingMode: 'sip' }).expect(201);
      expect(sip.body.voiceAccount.incomingMode).toBe('sip');
      // accounts keep the agency and workstation of their tenant
      expect(claim.body.voiceAccount).toMatchObject({ agencyId: 'ag-A', workstationId: 'wsA1' });
      const listed = await w.a.get('/v1/voice-accounts?workstationId=wsA2').expect(200);
      expect(listed.body.items.map((v: { id: string }) => v.id)).toEqual([w.va.wsA2]);
    });
  });

  describe('Bizenly routes', () => {
    let w: World;
    beforeEach(async () => {
      w = await bizenlyWorld(h, { mapping: { ...WORLD_MAPPING, agencies: [...WORLD_MAPPING.agencies, { agencyId: 'ag-C', workstationIds: ['wsC1', 'wsC2'] }] } });
      // the owner imported every mapped workstation; agency C has not been provisioned yet
      await h.db.col('tenants').deleteMany({ app_id: w.a.app._id, external_ref: { $in: ['wsC1', 'wsC2'] } });
    });

    it('lists the mapped workstations with tenant, voice accounts and storefronts', async () => {
      const r = await w.a.get('/v1/bizenly/workstations').expect(200);
      const by = Object.fromEntries(r.body.items.map((i: { workstationId: string }) => [i.workstationId, i]));
      expect(Object.keys(by).sort()).toEqual(['wsA1', 'wsA2', 'wsB1', 'wsC1', 'wsC2']);
      expect(by.wsA1).toMatchObject({ agencyId: 'ag-A', tenantId: w.tenant.wsA1, tenantStatus: 'active', voiceAccounts: 1, storefronts: ['shop.a1.example.com'] });
    });

    it('provisioning needs the owner to allow it, creates the tenant once and keeps the agency of the mapping', async () => {
      await w.a.post('/v1/bizenly/workstations/wsC1/provision', {}).expect(403).then((r) => expect(r.body.error.code).toBe('provisioning_not_allowed'));
      await h.ctx.profiles.save(w.a.app, { bizenly: { allowTenantProvisioning: true } }, owner);
      const first = await w.a.post('/v1/bizenly/workstations/wsC1/provision', {}, 'prov-key-00001').expect(200);
      expect(first.body).toMatchObject({ created: true, tenant: { externalRef: 'wsC1', agencyId: 'ag-C', status: 'active', usable: true } });
      const again = await w.a.post('/v1/bizenly/workstations/wsC1/provision', {}).expect(200);
      expect(again.body).toMatchObject({ created: false, tenant: { id: first.body.tenant.id } });
      const replay = await w.a.post('/v1/bizenly/workstations/wsC1/provision', {}, 'prov-key-00001').expect(200);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect((await w.a.post('/v1/bizenly/workstations/wsZZ/provision', {}).expect(404)).body.error.code).toBe('workstation_not_mapped');
      expect((await w.a.post('/v1/bizenly/workstations/bad%20id/provision', {}).expect(404)).body.error.code).toBe('workstation_not_mapped');
      const audits = await h.db.col('audit_logs').find({ action: 'tenant.created', actor_type: 'application' }).toArray();
      expect(audits).toHaveLength(1);
    });

    it('a bound token provisions only inside its binding', async () => {
      await h.ctx.profiles.save(w.a.app, { bizenly: { allowTenantProvisioning: true } }, owner);
      const ag = await w.token({ agency_id: 'ag-A' });
      expect((await ag.post('/v1/bizenly/workstations/wsC2/provision', {}).expect(403)).body.error.code).toBe('binding_mismatch');
      const ws = await w.token({ workstation_id: 'wsA1' });
      expect((await ws.post('/v1/bizenly/workstations/wsA2/provision', {}).expect(403)).body.error.code).toBe('binding_mismatch');
      expect((await ws.post('/v1/bizenly/workstations/wsA1/provision', {}).expect(200)).body.created).toBe(false);
      const va = await w.token({ voice_account_id: w.va.wsA1 });
      expect((await va.post('/v1/bizenly/workstations/wsA1/provision', {}).expect(403)).body.error.code).toBe('binding_not_allowed');
    });

    it('resolves storefront hostnames; unknown ones and non-Bizenly applications are refused', async () => {
      const r = await w.a.get('/v1/bizenly/storefronts/resolve?host=Shop.A1.example.com').expect(200);
      expect(r.body).toEqual({ host: 'shop.a1.example.com', agencyId: 'ag-A', workstationId: 'wsA1', tenantId: w.tenant.wsA1 });
      expect((await w.a.get('/v1/bizenly/storefronts/resolve?host=nope.example.com').expect(404)).body.error.code).toBe('storefront_not_mapped');
      expect((await w.a.get('/v1/bizenly/storefronts/resolve?host=bad_host').expect(422)).body.error.code).toBe('validation_failed');
      const ws = await w.token({ workstation_id: 'wsA1' });
      await ws.get('/v1/bizenly/storefronts/resolve?host=shop.a1.example.com').expect(200);
      expect((await ws.get('/v1/bizenly/storefronts/resolve?host=shop.b1.example.com').expect(403)).body.error.code).toBe('binding_mismatch');
      const custom = await h.mkApp('Custom', { kind: 'custom' });
      expect((await custom.get('/v1/bizenly/workstations').expect(422)).body.error.code).toBe('app_not_eligible');
      expect((await custom.get('/v1/waapi/status').expect(422)).body.error.code).toBe('app_not_eligible');
    });
  });
});

describe('profile admin API', () => {
  let db: TestStore;
  let ctx: AppContext;
  let admin: INestApplication;
  let now: Date;
  let session = '';
  let csrf = '';
  const P = '/admin/v1';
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
    const done = await a().post(`${P}/enrollment/complete`).send({ token, email: 'owner@example.com', password: 'Correct-Horse-Battery-Staple-42', totpCode: totpAt(begun.body.totpSecret, now) }).expect(200);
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
  const mk = (name: string, kind: 'bizenly' | 'waapi' | 'custom', mapping: Record<string, unknown>) => ctx.apps.create({ name, kind, mapping, scopes: [...SCOPE_NAMES] }, 'owner-1');

  it('every route needs the owner session', async () => {
    const app = await mk('Auth', 'bizenly', WORLD_MAPPING);
    await a().get(`${P}/applications/${app._id}/profile`).expect(401);
    await a().put(`${P}/applications/${app._id}/profile`).send({}).expect(401);
    await a().get(`${P}/applications/${app._id}/bizenly/workstations`).expect(401);
    await a().post(`${P}/applications/${app._id}/bizenly/binding-test`).send({}).expect(401);
  });

  it('reads and saves the profile; lowering the binding requirement needs a fresh step-up', async () => {
    const app = await mk('Profile', 'bizenly', WORLD_MAPPING);
    const base = `${P}/applications/${app._id}/profile`;
    expect((await auth(a().get(base)).expect(200)).body).toEqual({ kind: 'bizenly', bizenly: { requireBinding: 'none', allowTenantProvisioning: false, defaultIncomingMode: 'sip', maxVoiceAccountsPerWorkstation: null }, waapi: null });
    const saved = await auth(a().put(base)).send({ bizenly: { requireBinding: 'workstation', allowTenantProvisioning: true } }).expect(200);
    expect(saved.body.bizenly).toMatchObject({ requireBinding: 'workstation', allowTenantProvisioning: true });
    await auth(a().put(base)).send({ bizenly: { requireBinding: 'weird' } }).expect(422);
    await auth(a().put(base)).send({ waapi: { notes: 'x' } }).expect(422);
    // stricter and unrelated changes never need step-up; relaxing does
    now = new Date(now.getTime() + 6 * 60_000);
    await auth(a().put(base)).send({ bizenly: { maxVoiceAccountsPerWorkstation: 4 } }).expect(200);
    const denied = await auth(a().put(base)).send({ bizenly: { requireBinding: 'none' } }).expect(403);
    expect(denied.body.error.code).toBe('step_up_required');
    expect((await auth(a().get(base)).expect(200)).body.bizenly.requireBinding).toBe('workstation');
  });

  it('lists workstations and dry-runs a token binding without issuing a token', async () => {
    const app = await mk('Dry run', 'bizenly', WORLD_MAPPING);
    await ctx.tenancy.importFromMapping(app, { type: 'owner', id: 'owner-1' });
    const ws = await auth(a().get(`${P}/applications/${app._id}/bizenly/workstations`)).expect(200);
    expect(ws.body.items).toHaveLength(3);
    expect(ws.body.items[0]).toMatchObject({ workstationId: 'wsA1', tenantName: 'Workstation wsA1', agencyId: 'ag-A' });
    const ok = await auth(a().post(`${P}/applications/${app._id}/bizenly/binding-test`)).send({ storefrontHost: 'shop.b1.example.com' }).expect(200);
    expect(ok.body).toMatchObject({ ok: true, error: null, binding: { workstationId: 'wsB1', agencyId: 'ag-B' } });
    expect(ok.body.tenantIds).toHaveLength(1);
    const ag = await auth(a().post(`${P}/applications/${app._id}/bizenly/binding-test`)).send({ agencyId: 'ag-A' }).expect(200);
    expect(ag.body.tenantIds).toHaveLength(2);
    const bad = await auth(a().post(`${P}/applications/${app._id}/bizenly/binding-test`)).send({ workstationId: 'wsZ' }).expect(200);
    expect(bad.body).toMatchObject({ ok: false, binding: null, error: { code: 'workstation_not_mapped' }, tenantIds: [] });
    await auth(a().post(`${P}/applications/${app._id}/bizenly/binding-test`)).send({ nope: 1 }).expect(422);
    expect(await db.col('app_access_tokens').countDocuments({})).toBe(0);
    const custom = await mk('Custom', 'custom', {});
    await auth(a().post(`${P}/applications/${custom._id}/bizenly/binding-test`)).send({}).expect(422);
  });

  it('the WAapi profile reports the WhatsApp calling state and saves notes', async () => {
    const qr = await mk('QR', 'waapi', { waapiAccountId: 'w-1', connectionType: 'qr_session' });
    const r = await auth(a().get(`${P}/applications/${qr._id}/profile`)).expect(200);
    expect(r.body).toMatchObject({ kind: 'waapi', bizenly: null, waapi: { connectionType: 'qr_session', whatsappCalling: 'not_supported_for_qr_sessions', metaConnectionId: null, notes: null } });
    expect(r.body.waapi.notice).toMatch(/QR-linked WhatsApp sessions cannot place or receive WhatsApp calls/);
    const put = await auth(a().put(`${P}/applications/${qr._id}/profile`)).send({ waapi: { notes: 'owner note' } }).expect(200);
    expect(put.body.waapi.notes).toBe('owner note');
    expect((await auth(a().get(`${P}/applications/${qr._id}/profile`)).expect(200)).body.waapi.notes).toBe('owner note');
    const c = await mk('Custom2', 'custom', {});
    expect((await auth(a().get(`${P}/applications/${c._id}/profile`)).expect(200)).body).toEqual({ kind: 'custom', bizenly: null, waapi: null });
    await auth(a().get(`${P}/applications/not-a-uuid/profile`)).expect(404);
  });
});
