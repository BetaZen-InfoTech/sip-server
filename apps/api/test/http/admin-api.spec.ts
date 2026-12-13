import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createAppContext, type AppContext } from '../../src/app-context';
import { loadConfig } from '../../src/config';
import { createAdminApp } from '../../src/http/admin-app';
import { generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { totpAt } from '../../src/security/totp';
import { createTestStore, type TestStore } from '../support/mongo-db';

const EMAIL = 'owner@betazeninfotech.com';
const PASSWORD = 'Correct-Horse-Battery-Staple-42';
const P = '/admin/v1';

/** Minimal cookie jar: name → value from Set-Cookie headers (Secure cookies over test HTTP). */
function cookiesFrom(res: request.Response): Record<string, { value: string; raw: string }> {
  const out: Record<string, { value: string; raw: string }> = {};
  const set = res.headers['set-cookie'] as unknown as string[] | undefined;
  for (const raw of set ?? []) {
    const [pair] = raw.split(';');
    const i = pair!.indexOf('=');
    out[pair!.slice(0, i)] = { value: decodeURIComponent(pair!.slice(i + 1)), raw };
  }
  return out;
}

describe('admin API over HTTP', () => {
  let db: TestStore;
  let ctx: AppContext;
  let app: INestApplication;
  let now: Date;
  let totpSecret: string;
  let session: string;
  let csrf: string;

  const advance = (ms: number) => {
    now = new Date(now.getTime() + ms);
  };
  const http = () => request(app.getHttpServer());
  const cookieHeader = () => `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`;
  const totp = () => {
    advance(31_000); // a fresh TOTP step each time (replay protection)
    return totpAt(totpSecret, now);
  };
  const adopt = (res: request.Response) => {
    const c = cookiesFrom(res);
    session = c['__Host-bz_session']!.value;
    csrf = c['__Host-bz_csrf']!.value;
  };

  async function enroll() {
    const { token } = await ctx.auth.issueConsoleToken('enrollment');
    const begun = await http().post(`${P}/enrollment/begin`).send({ token }).expect(200);
    totpSecret = begun.body.totpSecret;
    const done = await http()
      .post(`${P}/enrollment/complete`)
      .send({ token, email: EMAIL, password: PASSWORD, totpCode: totp() })
      .expect(200);
    adopt(done);
    return done;
  }

  async function consoleLogin() {
    const start = await http().post(`${P}/auth/login`).send({ email: EMAIL, password: PASSWORD }).expect(200);
    expect(start.body.possessionMethod).toBe('console_token');
    const { token } = await ctx.auth.issueConsoleToken('console_login');
    const pos = await http().post(`${P}/auth/possession`).send({ challengeToken: start.body.challengeToken, code: token }).expect(200);
    expect(pos.body).toMatchObject({ status: 'pending', possessionVerified: true });
    const done = await http()
      .post(`${P}/auth/second-factor`)
      .send({ challengeToken: start.body.challengeToken, method: 'totp', code: totp() })
      .expect(200);
    expect(done.body).toEqual({ status: 'complete', purpose: 'login' });
    adopt(done);
  }

  beforeEach(async () => {
    db = await createTestStore();
    now = new Date();
    const config = loadConfig({ NODE_ENV: 'test', MONGODB_URI: 'mongodb://unused', BETAZEN_TLS_CERT_FILE: '/nonexistent/server.crt' });
    ctx = await createAppContext(config, { store: db, keyring: parseKeyring(generateKeyringJson()), now: () => now });
    app = await createAdminApp(ctx, { logger: false, authRatePerMinute: 1000 });
  });

  afterEach(async () => {
    await app.close();
    await db.close();
  });

  it('serves health with security headers and a request id, without leaking versions', async () => {
    const res = await http().get(`${P}/health`).expect(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('returns JSON 404 for unknown routes', async () => {
    const res = await http().get(`${P}/nope`).expect(404);
    expect(res.body.error.code).toBe('not_found');
  });

  it('enrolls the owner, sets hardened cookies and returns recovery codes once', async () => {
    const state = await http().get(`${P}/auth/state`).expect(200);
    expect(state.body).toMatchObject({ ownerExists: false, authenticated: false, possessionMethod: 'console_token' });

    const done = await enroll();
    expect(done.body.recoveryCodes).toHaveLength(10);
    const c = cookiesFrom(done);
    expect(c['__Host-bz_session']!.raw).toMatch(/HttpOnly/i);
    expect(c['__Host-bz_session']!.raw).toMatch(/Secure/i);
    expect(c['__Host-bz_session']!.raw).toMatch(/SameSite=Strict/i);
    expect(c['__Host-bz_session']!.raw).toMatch(/Path=\//);
    expect(c['__Host-bz_session']!.raw).not.toMatch(/Domain=/i);
    expect(c['__Host-bz_csrf']!.raw).not.toMatch(/HttpOnly/i);
    // The session token itself is never in a response body.
    expect(JSON.stringify(done.body)).not.toContain(session);

    const after = await http().get(`${P}/auth/state`).set('Cookie', cookieHeader()).expect(200);
    expect(after.body).toMatchObject({ ownerExists: true, authenticated: true, session: { email: EMAIL } });

    // A second enrollment is refused.
    await expect(ctx.auth.issueConsoleToken('enrollment')).rejects.toMatchObject({ code: 'owner_exists' });
  });

  it('rejects a reused or invalid enrollment token', async () => {
    await http().post(`${P}/enrollment/begin`).send({ token: 'x'.repeat(32) }).expect(401);
    const res = await http().post(`${P}/enrollment/begin`).send({}).expect(422);
    expect(res.body.error.code).toBe('validation_failed');
  });

  it('requires a session, and CSRF on mutations', async () => {
    await enroll();
    const anon = await http().get(`${P}/auth/session`).expect(401);
    expect(anon.body.error.code).toBe('unauthenticated');
    await http().get(`${P}/auth/session`).set('Cookie', cookieHeader()).expect(200);

    const noCsrf = await http().post(`${P}/auth/logout`).set('Cookie', cookieHeader()).expect(403);
    expect(noCsrf.body.error.code).toBe('csrf_failed');
    await http().post(`${P}/auth/logout`).set('Cookie', cookieHeader()).set('X-CSRF-Token', 'wrong').expect(403);

    const out = await http().post(`${P}/auth/logout`).set('Cookie', cookieHeader()).set('X-CSRF-Token', csrf).expect(200);
    expect(cookiesFrom(out)['__Host-bz_session']!.value).toBe('');
    await http().get(`${P}/auth/session`).set('Cookie', cookieHeader()).expect(401);

    const audit = await db.col('audit_logs').countDocuments({ action: 'security.csrf.rejected' });
    expect(audit).toBe(2);
  });

  it('signs in with password + console token + TOTP, with generic failures', async () => {
    await enroll();
    const wrong = await http().post(`${P}/auth/login`).send({ email: EMAIL, password: 'not-the-password-123' }).expect(401);
    expect(wrong.body.error).toEqual({ code: 'invalid_credentials', message: 'email or password is incorrect' });
    const unknown = await http().post(`${P}/auth/login`).send({ email: 'x@example.com', password: PASSWORD }).expect(401);
    expect(unknown.body.error).toEqual(wrong.body.error);

    await consoleLogin();
    await http().get(`${P}/auth/session`).set('Cookie', cookieHeader()).expect(200);
  });

  it('rejects an invalid possession code and a wrong TOTP', async () => {
    await enroll();
    const start = await http().post(`${P}/auth/login`).send({ email: EMAIL, password: PASSWORD }).expect(200);
    const bad = await http().post(`${P}/auth/possession`).send({ challengeToken: start.body.challengeToken, code: 'not-a-token' }).expect(401);
    expect(bad.body.error.code).toBe('invalid_code');
    const badTotp = await http()
      .post(`${P}/auth/second-factor`)
      .send({ challengeToken: start.body.challengeToken, method: 'totp', code: '000000' })
      .expect(401);
    expect(badTotp.body.error.code).toBe('invalid_code');
  });

  it('enforces JSON-only mutations and body limits', async () => {
    const form = await http().post(`${P}/auth/login`).type('form').send('email=a&password=b').expect(415);
    expect(form.body.error.code).toBe('unsupported_media_type');
    const text = await http().post(`${P}/auth/login`).set('Content-Type', 'text/plain').send('{"email":"a"}').expect(415);
    expect(text.body.error.code).toBe('unsupported_media_type');
    const broken = await http().post(`${P}/auth/login`).set('Content-Type', 'application/json').send('{"email":').expect(400);
    expect(broken.body.error.code).toBe('invalid_json');
    const big = await http()
      .post(`${P}/auth/login`)
      .send({ email: EMAIL, password: 'x'.repeat(40_000) })
      .expect(413);
    expect(big.body.error.code).toBe('payload_too_large');
  });

  it('requires step-up for recovery code regeneration and rotates the session on step-up', async () => {
    await enroll();
    advance(6 * 60_000);
    const denied = await http()
      .post(`${P}/recovery-codes/regenerate`)
      .set('Cookie', cookieHeader())
      .set('X-CSRF-Token', csrf)
      .expect(403);
    expect(denied.body.error.code).toBe('step_up_required');

    const start = await http().post(`${P}/auth/step-up/start`).set('Cookie', cookieHeader()).set('X-CSRF-Token', csrf).expect(200);
    const { token } = await ctx.auth.issueConsoleToken('console_login');
    await http().post(`${P}/auth/possession`).send({ challengeToken: start.body.challengeToken, code: token }).expect(200);
    const oldSession = session;
    const done = await http()
      .post(`${P}/auth/second-factor`)
      .set('Cookie', cookieHeader())
      .send({ challengeToken: start.body.challengeToken, method: 'totp', code: totp() })
      .expect(200);
    expect(done.body).toEqual({ status: 'complete', purpose: 'step_up' });
    adopt(done);
    expect(session).not.toBe(oldSession);
    await http().get(`${P}/auth/session`).set('Cookie', `__Host-bz_session=${oldSession}`).expect(401);

    const ok = await http().post(`${P}/recovery-codes/regenerate`).set('Cookie', cookieHeader()).set('X-CSRF-Token', csrf).expect(200);
    expect(ok.body.recoveryCodes).toHaveLength(10);
  });

  it('expires idle sessions; background polling does not extend them', async () => {
    await enroll();
    advance(10 * 60_000);
    await http().get(`${P}/auth/session`).set('Cookie', cookieHeader()).set('X-BZ-Background', '1').expect(200);
    advance(6 * 60_000); // 16 min since last foreground activity
    await http().get(`${P}/auth/session`).set('Cookie', cookieHeader()).expect(401);
  });

  it('lists and revokes sessions', async () => {
    await enroll();
    const first = { session, csrf };
    await consoleLogin();
    const list = await http().get(`${P}/sessions`).set('Cookie', cookieHeader()).expect(200);
    expect(list.body.sessions).toHaveLength(2);
    expect(list.body.sessions.filter((s: { current: boolean }) => s.current)).toHaveLength(1);

    await http().post(`${P}/sessions/not-a-uuid/revoke`).set('Cookie', cookieHeader()).set('X-CSRF-Token', csrf).expect(404);
    const r = await http().post(`${P}/sessions/revoke-others`).set('Cookie', cookieHeader()).set('X-CSRF-Token', csrf).expect(200);
    expect(r.body.revoked).toBe(1);
    await http().get(`${P}/auth/session`).set('Cookie', `__Host-bz_session=${first.session}`).expect(401);
    await http().get(`${P}/auth/session`).set('Cookie', cookieHeader()).expect(200);
  });

  it('serves audit entries without secrets and verifies the chain', async () => {
    const done = await enroll();
    const res = await http().get(`${P}/audit?limit=100`).set('Cookie', cookieHeader()).expect(200);
    const actions = res.body.entries.map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['auth.console_token.issued', 'auth.owner.enrolled', 'auth.login.completed']));
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(session);
    expect(text).not.toContain(totpSecret);
    expect(text).not.toContain(done.body.recoveryCodes[0]);

    const filtered = await http().get(`${P}/audit?action=auth.owner&result=success`).set('Cookie', cookieHeader()).expect(200);
    expect(filtered.body.entries.every((e: { action: string }) => e.action.startsWith('auth.owner'))).toBe(true);
    await http().get(`${P}/audit?limit=100000`).set('Cookie', cookieHeader()).expect(422);
    await http().get(`${P}/audit?action=x';drop`).set('Cookie', cookieHeader()).expect(422);

    const verify = await http().get(`${P}/audit/verify`).set('Cookie', cookieHeader()).expect(200);
    expect(verify.body.ok).toBe(true);
  });

  it('serves system overview and setup status from real probes', async () => {
    await enroll();
    const o = await http().get(`${P}/system/overview`).set('Cookie', cookieHeader()).expect(200);
    expect(o.body.host.cpuCount).toBeGreaterThan(0);
    expect(o.body.host.memory.totalBytes).toBeGreaterThan(0);
    expect(o.body.database).toMatchObject({ engine: 'MongoDB', mode: 'local', reachable: true, transactions: true });
    expect(o.body.database.version).toMatch(/^MongoDB 8\./);
    expect(JSON.stringify(o.body.database)).not.toMatch(/unused|:\/\/[^*]*@/); // never leaks credentials
    expect(o.body.tls).toEqual({ present: false });
    expect(Object.keys(o.body.services)).toContain('asterisk');

    const s = await http().get(`${P}/setup/status`).set('Cookie', cookieHeader()).expect(200);
    const byId = Object.fromEntries(s.body.items.map((i: { id: string; status: string }) => [i.id, i.status]));
    expect(byId['owner.mfa']).toBe('done');
    expect(byId['owner.recovery_codes']).toBe('done');
    expect(byId['smtp.email_otp']).toBe('action_required');
    expect(byId['tls.certificate']).toBe('action_required');
    expect(byId['audit.chain']).toBe('done');
    expect(byId['telephony.trunks']).toBe('action_required'); // no operator trunk yet
    expect(byId['integrations.whatsapp']).toBe('optional');
    expect(byId['integrations.ai']).toBe('optional');
    expect(byId['telephony.vpn']).toBe('optional');
    expect(byId['security.ws_tickets']).toBe('done'); // a fresh install enforces tickets from the start
  });

  it('rate-limits the auth endpoints per IP', async () => {
    await app.close();
    app = await createAdminApp(ctx, { logger: false, authRatePerMinute: 3 });
    for (let i = 0; i < 3; i++) await http().post(`${P}/auth/login`).send({ email: EMAIL, password: 'x' });
    const limited = await http().post(`${P}/auth/login`).send({ email: EMAIL, password: 'x' }).expect(429);
    expect(limited.body.error.code).toBe('rate_limited');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('locks login after repeated password failures', async () => {
    await enroll();
    let last: request.Response | undefined;
    for (let i = 0; i < 11; i++) last = await http().post(`${P}/auth/login`).send({ email: EMAIL, password: `wrong-password-${i}` });
    expect(last!.status).toBe(429);
    expect(last!.body.error.code).toBe('locked');
    expect(Number(last!.headers['retry-after'])).toBeGreaterThan(0);
  });
});
