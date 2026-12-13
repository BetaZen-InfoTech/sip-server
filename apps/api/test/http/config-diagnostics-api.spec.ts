import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createAdminApp } from '../../src/http/admin-app';
import { totpAt } from '../../src/security/totp';
import { makeV1Harness, type V1Harness } from '../support/app-harness';

const P = '/admin/v1';

/** Configuration Center routes added by UI-13 and AGT-02: download, validate, rotation, master-key versions. */
describe('Configuration Center admin routes (download, validate, secret rotation, vault)', () => {
  let h: V1Harness;
  let admin: INestApplication;
  let session = '';
  let csrf = '';
  const a = () => request(admin.getHttpServer());
  const auth = (r: request.Test) => r.set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).set('X-CSRF-Token', csrf);
  const staleStepUp = () => h.db.col('admin_sessions').updateMany({}, { $set: { mfa_verified_at: new Date(Date.now() - 3_600_000) } });

  beforeEach(async () => {
    h = await makeV1Harness();
    admin = await createAdminApp(h.ctx, { logger: false, authRatePerMinute: 1000 });
    const { token } = await h.ctx.auth.issueConsoleToken('enrollment');
    const begun = await a().post(`${P}/enrollment/begin`).send({ token }).expect(200);
    const done = await a().post(`${P}/enrollment/complete`).send({ token, email: 'owner@example.com', password: 'Correct-Horse-Battery-Staple-42', totpCode: totpAt(begun.body.totpSecret, new Date(Date.now() + 31_000)) }).expect(200);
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

  it('lists the Phase 5 sets with their services', async () => {
    const sets = (await auth(a().get(`${P}/config/sets`)).expect(200)).body as { id: string }[];
    expect(sets.map((s) => s.id)).toEqual(expect.arrayContaining(['network.vpn', 'network.firewall', 'asterisk.generated']));
    const one = await auth(a().get(`${P}/config/sets/network.vpn`)).expect(200);
    expect(one.body.files.map((f: { id: string; secret: boolean }) => [f.id, f.secret])).toEqual([['wg.bzmgmt', true], ['wg.bzoffice', true], ['asterisk.wg_dropin', false]]);
  });

  it('download needs a session, is never cached, is an attachment and is audited', async () => {
    const path = `${P}/config/sets/asterisk.generated/files/asterisk.betazen_extensions/download`;
    await a().get(path).expect(401);
    const r = await auth(a().get(path)).expect(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['content-disposition']).toMatch(/^attachment; filename="[A-Za-z0-9._-]+"$/);
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['content-type']).toContain('text/plain');
    expect(r.headers['x-bz-export-mode']).toBe('full');
    const rows = await h.db.col<{ action: string }>('audit_logs').find({ action: 'config.file.downloaded' }).toArray();
    expect(rows).toHaveLength(1);
  });

  it('download of a secret file is hash-only, bad ids and queries are refused', async () => {
    const r = await auth(a().get(`${P}/config/sets/asterisk.generated/files/asterisk.betazen_pjsip/download`)).expect(200);
    expect(r.headers['x-bz-export-mode']).toBe('hash_only');
    expect(r.text).toContain('never exported');
    await auth(a().get(`${P}/config/sets/asterisk.generated/files/NOPE!/download`)).expect(404);
    await auth(a().get(`${P}/config/sets/Bad%20Set/files/asterisk.rtp/download`)).expect(404);
    await auth(a().get(`${P}/config/sets/asterisk.generated/files/asterisk.betazen_extensions/download?bogus=1`)).expect(422);
    await auth(a().get(`${P}/config/sets/nginx/files/asterisk.rtp/download`)).expect(404);
  });

  it('validate returns the affected services and the call count', async () => {
    const r = await auth(a().post(`${P}/config/sets/network.firewall/validate`)).send({}).expect(200);
    expect(r.body).toMatchObject({ affectedServices: ['ufw', 'nginx'], activeCalls: expect.anything() });
    expect(typeof r.body.callImpact).toBe('string');
    await auth(a().post(`${P}/config/sets/network.firewall/validate`)).send({ x: 1 }).expect(422);
  });

  it('rotation and key routes need a session, CSRF, step-up and the typed confirmation', async () => {
    for (const [p, body] of [['/config/secrets/rotate', { target: 'ari', confirm: 'ROTATE ARI' }], ['/config/vault/key', { confirm: 'ADD KEY' }], ['/config/vault/reencrypt', {}]] as const) {
      await a().post(`${P}${p}`).send(body).expect(401);
      await a().post(`${P}${p}`).set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).send(body).expect(403);
    }
    await auth(a().post(`${P}/config/secrets/rotate`)).send({ target: 'ari', confirm: 'rotate ari' }).expect(422);
    await auth(a().post(`${P}/config/secrets/rotate`)).send({ target: 'sip', confirm: 'ROTATE SIP' }).expect(422);
    await auth(a().post(`${P}/config/secrets/rotate`)).send({ target: 'ari', confirm: 'ROTATE ARI', extra: 1 }).expect(422);
    await auth(a().post(`${P}/config/vault/key`)).send({ confirm: 'yes' }).expect(422);
    await staleStepUp();
    for (const [p, body] of [['/config/secrets/rotate', { target: 'turn', confirm: 'ROTATE TURN' }], ['/config/vault/key', { confirm: 'ADD KEY' }], ['/config/vault/reencrypt', {}]] as const) {
      const r = await auth(a().post(`${P}${p}`)).send(body).expect(403);
      expect(r.body.error.code).toBe('step_up_required');
    }
    expect(await h.db.col('privileged_jobs').countDocuments({ op: { $in: ['secret.rotate', 'vault.key_add'] } })).toBe(0);
  });

  it('a fresh step-up starts the job (with only the target as parameter) and audits it', async () => {
    const r = await auth(a().post(`${P}/config/secrets/rotate`)).send({ target: 'turn', confirm: 'ROTATE TURN' }).expect(202);
    expect(r.body.job).toMatchObject({ op: 'secret.rotate' });
    const job = await h.db.col<{ op: string; params: unknown }>('privileged_jobs').findOne({ op: 'secret.rotate' });
    expect(job!.params).toEqual({ target: 'turn' });
    const rows = await h.db.col<{ action: string }>('audit_logs').find({ action: 'config.secret.rotate_requested' }).toArray();
    expect(rows).toHaveLength(1);
  });

  it('vault status shows key versions and the number of values not under the current key, never key material', async () => {
    const r = await auth(a().get(`${P}/config/vault`)).expect(200);
    expect(r.body).toMatchObject({ currentVersion: expect.any(Number), versions: expect.any(Array), staleSecrets: 0 });
    expect(JSON.stringify(r.body)).not.toMatch(/[A-Za-z0-9+/]{43}=/);
    await a().get(`${P}/config/vault`).expect(401);
  });
});
