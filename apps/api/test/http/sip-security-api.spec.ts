import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createAdminApp } from '../../src/http/admin-app';
import { totpAt } from '../../src/security/totp';
import { DEFAULT_FRAUD_POLICY } from '../../src/security/security-model';
import { makeV1Harness, type V1Harness } from '../support/app-harness';

const P = '/admin/v1';

describe('SIP security admin API', () => {
  let h: V1Harness;
  let admin: INestApplication;
  let session = '';
  let csrf = '';
  const a = () => request(admin.getHttpServer());
  const auth = (r: request.Test) => r.set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).set('X-CSRF-Token', csrf);
  const stale = () => h.db.col('admin_sessions').updateMany({}, { $set: { mfa_verified_at: new Date(Date.now() - 3_600_000) } });

  beforeEach(async () => {
    h = await makeV1Harness();
    admin = await createAdminApp(h.ctx, { logger: false, authRatePerMinute: 1000 });
    const { token } = await h.ctx.auth.issueConsoleToken('enrollment');
    const begun = await a().post(`${P}/enrollment/begin`).send({ token }).expect(200);
    const done = await a().post(`${P}/enrollment/complete`).send({ token, email: 'owner@example.com', password: 'Correct-Horse-Battery-Staple-42', totpCode: totpAt(begun.body.totpSecret, new Date()) }).expect(200);
    for (const raw of done.headers['set-cookie'] as unknown as string[]) {
      const [pair] = raw.split(';');
      const k = pair!.slice(0, pair!.indexOf('='));
      const v = decodeURIComponent(pair!.slice(pair!.indexOf('=') + 1));
      if (k === '__Host-bz_session') session = v;
      if (k === '__Host-bz_csrf') csrf = v;
    }
  });
  afterEach(async () => {
    await admin.close();
    await h.closeAll();
  });

  it('every route needs an owner session', async () => {
    for (const p of ['/security/sip', '/security/fraud-policy', '/security/fraud-limits', '/security/fraud-events', '/security/spend', '/security/bans', '/security/ban-settings', '/security/orphans']) await a().get(`${P}${p}`).expect(401);
    for (const [m, p] of [['put', '/security/fraud-policy'], ['put', '/security/fraud-limits/endpoint:alice'], ['delete', '/security/fraud-limits/endpoint:alice'], ['post', '/security/bans'], ['delete', '/security/bans/1.2.3.4'], ['put', '/security/ban-settings'], ['post', '/security/orphans/sweep'], ['delete', '/security/orphans/x']] as const) {
      await a()[m](`${P}${p}`).send({}).expect(401);
    }
  });

  it('mutations without the CSRF header are refused', async () => {
    await a().put(`${P}/security/fraud-policy`).set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).send(DEFAULT_FRAUD_POLICY).expect(403);
  });

  it('overview reports real state', async () => {
    const r = await auth(a().get(`${P}/security/sip`)).expect(200);
    expect(r.body.fraud).toMatchObject({ international: 'block', homeCountryCode: '+91' });
    expect(r.body.fraud.blockedPrefixes).toBeGreaterThan(0);
    expect(r.body).toMatchObject({ orphans: 0, suspendedEndpoints: 0, bans: { active: 0 } });
    expect(r.body.wsAuth).toMatchObject({ ok: 0, denied401: 0 });
  });

  it('fraud policy: read, validate, save with step-up, step-up required when the session is stale', async () => {
    const g = await auth(a().get(`${P}/security/fraud-policy`)).expect(200);
    expect(g.body.blockedPrefixes).toContain('+979');
    await auth(a().put(`${P}/security/fraud-policy`)).send({ ...g.body, homeCountryCode: '91' }).expect(422);
    await auth(a().put(`${P}/security/fraud-policy`)).send({ ...g.body, surprise: true }).expect(422);
    await auth(a().put(`${P}/security/fraud-policy`)).send({ ...g.body, international: 'allow_listed', internationalAllow: ['+44'] }).expect(200);
    expect((await auth(a().get(`${P}/security/fraud-policy`)).expect(200)).body.internationalAllow).toEqual(['+44']);
    await stale();
    const need = await auth(a().put(`${P}/security/fraud-policy`)).send(g.body);
    expect(need.body.error.code).toBe('step_up_required');
  });

  it('spend caps without a cost rate card answer 422 spend_needs_cost_card', async () => {
    const g = (await auth(a().get(`${P}/security/fraud-policy`)).expect(200)).body;
    const r = await auth(a().put(`${P}/security/fraud-policy`)).send({ ...g, spend: { ...g.spend, appDailyMicros: 5_000_000 } }).expect(422);
    expect(r.body.error.code).toBe('spend_needs_cost_card');
    const s = await auth(a().get(`${P}/security/spend`)).expect(200);
    expect(s.body.unratedTrunks).toContain('jio-main');
  });

  it('limits: create, list, validate, delete', async () => {
    await auth(a().put(`${P}/security/fraud-limits/endpoint:alice`)).send({ cps: 2, maxConcurrent: 3 }).expect(200);
    const l = await auth(a().get(`${P}/security/fraud-limits?kind=endpoint`)).expect(200);
    expect(l.body.items).toHaveLength(1);
    expect(l.body.items[0]).toMatchObject({ key: 'endpoint:alice', cps: 2, maxConcurrent: 3 });
    await auth(a().put(`${P}/security/fraud-limits/endpoint:ghost`)).send({ cps: 2 }).expect(404);
    await auth(a().put(`${P}/security/fraud-limits/endpoint:alice`)).send({ cps: 0 }).expect(422);
    await auth(a().put(`${P}/security/fraud-limits/junk`)).send({ cps: 1 }).expect(404);
    await auth(a().delete(`${P}/security/fraud-limits/endpoint:alice`)).expect(200);
    await auth(a().delete(`${P}/security/fraud-limits/endpoint:alice`)).expect(404);
  });

  it('events list is paged and filterable and never exposes full numbers', async () => {
    h.ctx.fraud.recordRefusal({ path: 'managed_dial', sessionId: 's', endpointUsername: 'alice', appId: null, trunkName: 'jio-main', destination: '+97912345678' }, 'destination_blocked');
    const r = await auth(a().get(`${P}/security/fraud-events?reason=destination_blocked&limit=10`)).expect(200);
    expect(r.body.items).toHaveLength(1);
    expect(JSON.stringify(r.body)).not.toContain('+97912345678');
    await auth(a().get(`${P}/security/fraud-events?limit=0`)).expect(422);
    await auth(a().get(`${P}/security/fraud-events?reason=BAD`)).expect(422);
  });

  it('bans: addresses are validated before any privileged job starts; loopback and carriers cannot be banned', async () => {
    await auth(a().post(`${P}/security/bans`)).send({ ip: 'nope', reason: 'x' }).expect(422);
    await auth(a().post(`${P}/security/bans`)).send({ ip: '127.0.0.1', reason: 'x' }).expect(422);
    await auth(a().post(`${P}/security/bans`)).send({ ip: '203.0.113.10', reason: 'carrier' }).expect(422); // the jio-main trunk host
    await auth(a().post(`${P}/security/bans`)).send({ ip: '198.51.100.9' }).expect(422); // reason required
    expect(await h.db.col('privileged_jobs').countDocuments({ op: 'sipguard.ban' })).toBe(0);
    const l = await auth(a().get(`${P}/security/bans`)).expect(200);
    expect(l.body.items).toEqual([]);
  });

  it('ban settings: validation and the effective ignore list contains the trunk addresses', async () => {
    const g = await auth(a().get(`${P}/security/ban-settings`)).expect(200);
    expect(g.body).toMatchObject({ maxRetry: 5, findTimeMin: 10, banTimeMin: 60 });
    expect(g.body.effectiveIgnore).toEqual(expect.arrayContaining(['203.0.113.10']));
    await h.db.col('server_settings').updateOne({ _id: 'sip.client_networks' } as never, { $set: { value: ['198.51.100.0/24'], updated_at: new Date(), updated_by: 'test' } } as never, { upsert: true });
    const g2 = await auth(a().get(`${P}/security/ban-settings`)).expect(200);
    expect(g2.body.effectiveIgnore).toEqual(expect.arrayContaining(['203.0.113.10', '198.51.100.0/24']));
    await auth(a().put(`${P}/security/ban-settings`)).send({ maxRetry: 1, findTimeMin: 10, banTimeMin: 60, ignoreCidrs: [] }).expect(422);
    await auth(a().put(`${P}/security/ban-settings`)).send({ maxRetry: 5, findTimeMin: 10, banTimeMin: 60, ignoreCidrs: ['127.0.0.1'] }).expect(422);
    await auth(a().put(`${P}/security/ban-settings`)).send({ maxRetry: 5, findTimeMin: 10, banTimeMin: 60, ignoreCidrs: ['not-an-ip'] }).expect(422);
  });

  it('orphans: list, sweep, typed confirmation is required to delete', async () => {
    const r = await auth(a().get(`${P}/security/orphans`)).expect(200);
    expect(r.body).toMatchObject({ endpoints: [], accountsWithoutEndpoint: [] });
    const s = await auth(a().post(`${P}/security/orphans/sweep`)).send({}).expect(200);
    expect(s.body).toMatchObject({ flagged: 0 });
    await auth(a().delete(`${P}/security/orphans/${h.ids.alice}`)).send({}).expect(422);
    await auth(a().delete(`${P}/security/orphans/${h.ids.alice}`)).send({ confirm: 'nope' }).expect(422);
    await auth(a().delete(`${P}/security/orphans/${h.ids.alice}`)).send({ confirm: 'DELETE ORPHAN' }).expect(409); // not flagged
  });
});
