import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createAdminApp } from '../../src/http/admin-app';
import { totpAt } from '../../src/security/totp';
import { makeHarness, type Harness } from '../support/call-harness';

const P = '/admin/v1';

describe('AI hardening admin API', () => {
  let h: Harness;
  let admin: INestApplication;
  let session = '';
  let csrf = '';
  const a = () => request(admin.getHttpServer());
  const auth = (r: request.Test) => r.set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).set('X-CSRF-Token', csrf);
  const staleStepUp = () => h.db.col('admin_sessions').updateMany({}, { $set: { mfa_verified_at: new Date(Date.now() - 3_600_000) } });

  beforeEach(async () => {
    h = await makeHarness({ start: false });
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
    await h.close();
  });

  it('every route needs a session', async () => {
    await a().get(`${P}/ai/circuits`).expect(401);
    await a().get(`${P}/ai/disclosure-templates`).expect(401);
    await a().get(`${P}/ai/disclosure-settings`).expect(401);
    await a().post(`${P}/ai/disclosure-templates`).send({}).expect(401);
  });

  it('lists no open circuits on a fresh server', async () => {
    const r = await auth(a().get(`${P}/ai/circuits`)).expect(200);
    expect(r.body).toEqual({ items: [] });
  });

  it('template lifecycle: create, edit, approve (step-up), version, retire (step-up)', async () => {
    const c = await auth(a().post(`${P}/ai/disclosure-templates`)).send({ name: 'Standard', texts: { en: 'This is an AI assistant.' } }).expect(201);
    const id = c.body.id as string;
    expect(c.body).toMatchObject({ state: 'draft', version: 1 });
    await auth(a().post(`${P}/ai/disclosure-templates`)).send({ name: 'Bad', texts: {} }).expect(422);
    await auth(a().patch(`${P}/ai/disclosure-templates/${id}`)).send({ texts: { en: 'You are talking to an AI.', hi: 'AI सहायक' } }).expect(200);

    await staleStepUp();
    await auth(a().post(`${P}/ai/disclosure-templates/${id}/approve`)).send({}).expect(403);
    expect((await auth(a().get(`${P}/ai/disclosure-templates?state=approved`)).expect(200)).body.items).toHaveLength(0);

    // a fresh step-up: restore the session's MFA time (the real flow re-verifies TOTP)
    await h.db.col('admin_sessions').updateMany({}, { $set: { mfa_verified_at: new Date() } });
    const ap = await auth(a().post(`${P}/ai/disclosure-templates/${id}/approve`)).send({}).expect(200);
    expect(ap.body.state).toBe('approved');
    await auth(a().patch(`${P}/ai/disclosure-templates/${id}`)).send({ name: 'x' }).expect(409);

    const v2 = await auth(a().post(`${P}/ai/disclosure-templates/${id}/new-version`)).send({}).expect(201);
    expect(v2.body).toMatchObject({ version: 2, state: 'draft' });
    await auth(a().post(`${P}/ai/disclosure-templates/${id}/retire`)).send({}).expect(200);
    await auth(a().get(`${P}/ai/disclosure-templates/not-a-uuid`)).expect(404);
  });

  it('settings: default on, change needs step-up, strict body', async () => {
    expect((await auth(a().get(`${P}/ai/disclosure-settings`)).expect(200)).body).toEqual({ requireTemplateForApps: true });
    await auth(a().put(`${P}/ai/disclosure-settings`)).send({ requireTemplateForApps: 'no' }).expect(422);
    await auth(a().put(`${P}/ai/disclosure-settings`)).send({ requireTemplateForApps: false }).expect(200);
    expect((await auth(a().get(`${P}/ai/disclosure-settings`)).expect(200)).body).toEqual({ requireTemplateForApps: false });
    await staleStepUp();
    await auth(a().put(`${P}/ai/disclosure-settings`)).send({ requireTemplateForApps: true }).expect(403);
  });
});
