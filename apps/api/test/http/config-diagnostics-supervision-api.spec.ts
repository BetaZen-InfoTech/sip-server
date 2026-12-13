import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createAdminApp } from '../../src/http/admin-app';
import { totpAt } from '../../src/security/totp';
import { makeV1Harness, type V1Harness } from '../support/app-harness';

const P = '/admin/v1';

describe('Configuration Center, Diagnostics, security (Phase 15) and supervision admin routes', () => {
  let h: V1Harness;
  let admin: INestApplication;
  let session = '';
  let csrf = '';
  const a = () => request(admin.getHttpServer());
  const auth = (r: request.Test) => r.set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).set('X-CSRF-Token', csrf);

  beforeEach(async () => {
    h = await makeV1Harness();
    admin = await createAdminApp(h.ctx, { logger: false, authRatePerMinute: 1000 });
    const { token } = await h.ctx.auth.issueConsoleToken('enrollment');
    const begun = await a().post(`${P}/enrollment/begin`).send({ token }).expect(200);
    const now = new Date(); // not a later time: near the end of a 30 s step it would be two steps ahead and refused
    const done = await a().post(`${P}/enrollment/complete`).send({ token, email: 'owner@example.com', password: 'Correct-Horse-Battery-Staple-42', totpCode: totpAt(begun.body.totpSecret, now) }).expect(200);
    for (const raw of done.headers['set-cookie'] as unknown as string[]) {
      const [pair] = raw.split(';');
      const [k, v] = [pair!.slice(0, pair!.indexOf('=')), decodeURIComponent(pair!.slice(pair!.indexOf('=') + 1))];
      if (k === '__Host-bz_session') session = v;
      if (k === '__Host-bz_csrf') csrf = v;
    }
  });
  afterEach(async () => {
    await admin.close();
    await h.closeAll();
  });

  it('every route needs an owner session', async () => {
    for (const p of ['/config/sets', '/config/drift', '/diagnostics/tests', '/diagnostics/runs', '/supervision/policy', '/supervision/sessions', '/security/email-otp', '/security/webauthn', '/security/alerts', '/security/alerts/settings']) {
      await a().get(`${P}${p}`).expect(401);
    }
    for (const p of ['/config/drift/scan', '/diagnostics/runs']) {
      await a().post(`${P}${p}`).send({}).expect(401);
      await a().post(`${P}${p}`).set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).send({}).expect(403);
    }
  });

  it('lists the configuration sets and the drift view', async () => {
    const sets = await auth(a().get(`${P}/config/sets`)).expect(200);
    expect(Array.isArray(sets.body)).toBe(true);
    expect(sets.body.length).toBeGreaterThan(0);
    for (const s of sets.body) expect(typeof s.id).toBe('string');
    await auth(a().get(`${P}/config/sets/does-not-exist`)).expect(404);
    await auth(a().get(`${P}/config/drift`)).expect(200);
  });

  it('serves the diagnostics catalog', async () => {
    const r = await auth(a().get(`${P}/diagnostics/tests`)).expect(200);
    expect(r.body.tests.length).toBeGreaterThanOrEqual(30);
    for (const t of r.body.tests) expect(t.explanation).toBeTruthy();
    await auth(a().get(`${P}/diagnostics/runs/not-a-uuid`)).expect(404);
  });

  it('rejects unknown diagnostics categories', async () => {
    await auth(a().post(`${P}/diagnostics/runs`)).send({ categories: ['nope'] }).expect(422);
  });

  it('supervision is off by default and cannot be enabled without the acknowledgement', async () => {
    const p = await auth(a().get(`${P}/supervision/policy`)).expect(200);
    expect(p.body.enabled).toBe(false);
    expect(p.body.acknowledgementText).toBeTruthy();
    const bad = await auth(a().put(`${P}/supervision/policy`)).send({ enabled: true, allowedModes: ['listen'], supervisorEndpointIds: [], notice: 'none', noticePromptSha256: null, allowApplicationCalls: false }).expect(422);
    expect(bad.body.error.code).toBe('validation_failed');
    await auth(a().get(`${P}/supervision/sessions`)).expect(200);
  });

  it('starting supervision on an unknown call is refused', async () => {
    const r = await auth(a().post(`${P}/supervision/calls/00000000-0000-4000-8000-000000000000/start`)).send({ mode: 'listen', supervisorEndpointId: '00000000-0000-4000-8000-000000000001' });
    expect([404, 409, 422]).toContain(r.status);
    await auth(a().post(`${P}/supervision/calls/not-a-uuid/start`)).send({ mode: 'listen', supervisorEndpointId: '00000000-0000-4000-8000-000000000001' }).expect(404);
  });

  it('email OTP and security keys report their blocked state honestly when nothing is set up', async () => {
    const e = await auth(a().get(`${P}/security/email-otp`)).expect(200);
    expect(e.body.active).toBe(false);
    const w = await auth(a().get(`${P}/security/webauthn`)).expect(200);
    expect(w.body.credentials).toEqual([]);
    const s = await auth(a().get(`${P}/security/alerts/settings`)).expect(200);
    expect(typeof s.body.enabled).toBe('boolean');
  });
});
