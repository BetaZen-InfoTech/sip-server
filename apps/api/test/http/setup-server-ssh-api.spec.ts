import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createAdminApp } from '../../src/http/admin-app';
import { totpAt } from '../../src/security/totp';
import { makeV1Harness, type V1Harness } from '../support/app-harness';

const P = '/admin/v1';

describe('setup wizard, server and SSH admin routes', () => {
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

  it('every route needs an owner session; mutations also need the CSRF header', async () => {
    for (const p of ['/setup/wizard', '/server/overview', '/server/uninstall', '/ssh']) await a().get(`${P}${p}`).expect(401);
    for (const p of ['/setup/wizard/check', '/server/discover', '/server/reboot', '/ssh/keys', '/ssh/hardening/apply']) {
      await a().post(`${P}${p}`).send({}).expect(401);
      await a().post(`${P}${p}`).set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).send({}).expect(403);
    }
  });

  it('the wizard view lists 14 steps without running probes', async () => {
    const r = await auth(a().get(`${P}/setup/wizard`)).expect(200);
    expect(r.body.steps).toHaveLength(14);
    expect(r.body.productionReady).toBe(false);
  });

  it('required steps cannot be deferred; unknown steps are 404; attest validates the item', async () => {
    const d = await auth(a().post(`${P}/setup/steps/tls/defer`)).send({ reason: 'later' }).expect(409);
    expect(d.body.error.code).toBe('step_not_deferrable');
    await auth(a().get(`${P}/setup/steps/nope`)).expect(404);
    await auth(a().post(`${P}/setup/steps/tls/attest`)).send({ itemId: 'nope', confirmed: true }).expect(422);
  });

  it('the readiness report downloads as JSON and Markdown', async () => {
    const j = await auth(a().get(`${P}/setup/report?format=json`)).expect(200);
    expect(j.headers['content-disposition']).toMatch(/attachment/);
    const m = await auth(a().get(`${P}/setup/report?format=md`)).expect(200);
    expect(m.headers['content-type']).toMatch(/markdown/);
  });

  it('server overview and the console-only uninstall plan', async () => {
    const o = await auth(a().get(`${P}/server/overview`)).expect(200);
    expect(Array.isArray(o.body.services)).toBe(true);
    const u = await auth(a().get(`${P}/server/uninstall`)).expect(200);
    expect(u.body.command).toBe('sudo bash install.sh --uninstall');
  });

  it('privileged mutations need a fresh step-up', async () => {
    await h.db.col('admin_sessions').updateMany({}, { $set: { mfa_verified_at: new Date(Date.now() - 3_600_000) } });
    for (const [p, body] of [['/server/services/nginx/reload', {}], ['/server/reboot', { confirm: 'x' }], ['/ssh/keys', {}], ['/ssh/keys/remove', {}], ['/ssh/hardening/apply', {}], ['/ssh/hardening/revert', {}]] as const) {
      const r = await auth(a().post(`${P}${p}`)).send(body).expect(403);
      expect(r.body.error.code).toBe('step_up_required');
    }
  });

  it('ssh view works without a snapshot and states the console recovery advice', async () => {
    const r = await auth(a().get(`${P}/ssh`)).expect(200);
    expect(JSON.stringify(r.body)).toMatch(/console/i);
  });
});
