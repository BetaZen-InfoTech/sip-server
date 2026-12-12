import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createAppContext, type AppContext } from '../../src/app-context';
import { loadConfig } from '../../src/config';
import { createAdminApp } from '../../src/http/admin-app';
import { THROTTLE_POLICY } from '../../src/security/login-throttle';
import { generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { totpAt } from '../../src/security/totp';
import { makeV1Harness, type V1Harness } from '../support/app-harness';
import { nextTotp } from '../support/totp-clock';
import { createTestStore, type TestStore } from '../support/mongo-db';

/**
 * TST-02 (part 2): rate limits and brute-force protection over HTTP, with a fake clock where time matters.
 * Service-level lockout details live in test/auth/owner-auth.spec.ts; this suite proves the limits are wired
 * to the public surface and that the refusals use the documented envelope and Retry-After.
 */

const P = '/admin/v1';
const EMAIL = 'owner@example.com';
const PASSWORD = 'Correct-Horse-Battery-Staple-42';

describe('owner login limits (admin API, fake clock)', () => {
  let db: TestStore;
  let ctx: AppContext;
  let app: INestApplication;
  const clock = { now: new Date('2026-12-10T10:00:00Z') };
  const used = new Set<number>();
  let totpSecret = '';
  const http = () => request(app.getHttpServer());
  const ip = (n: number) => `203.0.113.${n}`;

  beforeEach(async () => {
    db = await createTestStore();
    clock.now = new Date('2026-12-10T10:00:00Z');
    used.clear();
    ctx = await createAppContext(loadConfig({ NODE_ENV: 'test', MONGODB_URI: 'mongodb://unused', BETAZEN_TLS_CERT_FILE: '/nonexistent/server.crt' }), {
      store: db,
      keyring: parseKeyring(generateKeyringJson()),
      now: () => clock.now,
    });
    app = await createAdminApp(ctx, { logger: false, authRatePerMinute: 100_000 });
    const { token } = await ctx.auth.issueConsoleToken('enrollment');
    const begun = await http().post(`${P}/enrollment/begin`).send({ token }).expect(200);
    totpSecret = begun.body.totpSecret;
    await http().post(`${P}/enrollment/complete`).send({ token, email: EMAIL, password: PASSWORD, totpCode: totpAt(totpSecret, clock.now) }).expect(200);
    used.add(Math.floor(clock.now.getTime() / 30_000));
  }, 180_000);
  afterEach(async () => {
    await app.close();
    await db.close();
  }, 180_000);

  const wrongLogin = (from: string) => http().post(`${P}/auth/login`).set('X-Forwarded-For', from).send({ email: EMAIL, password: 'definitely-wrong-password-1' });

  it('locks a source address after 10 failures (429 with Retry-After) and releases it after the lock time', async () => {
    for (let i = 0; i < THROTTLE_POLICY.ipMaxFailures; i++) await wrongLogin(ip(7)).expect(401);
    const locked = await wrongLogin(ip(7));
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('locked');
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
    // even the right password is refused while locked, and the answer does not say which part was wrong
    const right = await http().post(`${P}/auth/login`).set('X-Forwarded-For', ip(7)).send({ email: EMAIL, password: PASSWORD });
    expect(right.status).toBe(429);
    // another address is not affected by this lock
    await http().post(`${P}/auth/login`).set('X-Forwarded-For', ip(8)).send({ email: EMAIL, password: PASSWORD }).expect(200);
    // after the lock time the first address works again
    clock.now = new Date(clock.now.getTime() + THROTTLE_POLICY.lockMs + 1000);
    await http().post(`${P}/auth/login`).set('X-Forwarded-For', ip(7)).send({ email: EMAIL, password: PASSWORD }).expect(200);
  });

  it('the failure answer is identical for a wrong password and an unknown email (no account enumeration)', async () => {
    const wrongPw = await http().post(`${P}/auth/login`).set('X-Forwarded-For', ip(20)).send({ email: EMAIL, password: 'wrong-password-value-1' });
    const unknown = await http().post(`${P}/auth/login`).set('X-Forwarded-For', ip(21)).send({ email: 'someone@else.example', password: 'wrong-password-value-1' });
    expect([wrongPw.status, unknown.status]).toEqual([401, 401]);
    expect(wrongPw.body.error).toEqual(unknown.body.error);
  });

  it('a distributed guess from many addresses hits the global owner bucket (25 failures) and locks everybody', async () => {
    for (let i = 0; i < THROTTLE_POLICY.ownerMaxFailures; i++) await wrongLogin(ip(100 + i)).expect(401);
    const fresh = await http().post(`${P}/auth/login`).set('X-Forwarded-For', ip(250)).send({ email: EMAIL, password: PASSWORD });
    expect(fresh.status).toBe(429);
    expect(fresh.body.error.code).toBe('locked');
    clock.now = new Date(clock.now.getTime() + THROTTLE_POLICY.lockMs + 1000);
    await http().post(`${P}/auth/login`).set('X-Forwarded-For', ip(250)).send({ email: EMAIL, password: PASSWORD }).expect(200);
  });

  it('caps second-factor guesses per challenge (5), then the challenge is dead even for the right code', async () => {
    const start = await http().post(`${P}/auth/login`).set('X-Forwarded-For', ip(30)).send({ email: EMAIL, password: PASSWORD }).expect(200);
    const { token } = await ctx.auth.issueConsoleToken('console_login');
    await http().post(`${P}/auth/possession`).set('X-Forwarded-For', ip(30)).send({ challengeToken: start.body.challengeToken, code: token }).expect(200);
    const code = nextTotp(totpSecret, clock, used);
    const wrong = code === '000000' ? '111111' : '000000';
    const guess = (c: string) => http().post(`${P}/auth/second-factor`).set('X-Forwarded-For', ip(30)).send({ challengeToken: start.body.challengeToken, method: 'totp', code: c });
    // five wrong guesses, and the sixth is refused without looking at the code
    for (let i = 0; i < 6; i++) {
      const r = await guess(wrong);
      expect([i, r.status, r.body.error.code]).toEqual([i, 401, 'invalid_code']);
    }
    // the challenge is now dead: the right code does not complete a login and no session cookie is set
    const right = await guess(code);
    expect(right.status).toBe(401);
    expect(right.body.error.code).toBe('invalid_challenge');
    expect(String(right.headers['set-cookie'] ?? '')).not.toContain('bz_session');
  });

  it('the per-address budget on the unauthenticated endpoints answers 429 with Retry-After', async () => {
    const limited = await createAdminApp(ctx, { logger: false, authRatePerMinute: 4 });
    try {
      const agent = () => request(limited.getHttpServer());
      const seen: number[] = [];
      for (let i = 0; i < 6; i++) seen.push((await agent().post(`${P}/auth/login`).set('X-Forwarded-For', ip(40)).send({ email: EMAIL, password: 'x'.repeat(12) })).status);
      expect(seen.slice(0, 4)).not.toContain(429);
      expect(seen.slice(4)).toEqual([429, 429]);
      const res = await agent().post(`${P}/auth/login`).set('X-Forwarded-For', ip(40)).send({ email: EMAIL, password: 'x'.repeat(12) });
      expect(res.body.error.code).toBeDefined();
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      // a different address has its own budget
      expect((await agent().post(`${P}/auth/login`).set('X-Forwarded-For', ip(41)).send({ email: EMAIL, password: 'x'.repeat(12) })).status).not.toBe(429);
    } finally {
      await limited.close();
    }
  });

  it('the general admin budget answers 429 too', async () => {
    const limited = await createAdminApp(ctx, { logger: false, authRatePerMinute: 100_000, generalRatePerMinute: 5 });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 8; i++) codes.push((await request(limited.getHttpServer()).get(`${P}/health`).set('X-Forwarded-For', ip(50))).status);
      expect(codes.filter((c) => c === 429).length).toBeGreaterThanOrEqual(3);
      expect(codes[0]).toBe(200);
    } finally {
      await limited.close();
    }
  });
});

describe('application API limits (/v1)', () => {
  let h: V1Harness;
  afterEach(async () => h?.closeAll(), 180_000);

  it('the token endpoint has its own per-address budget (OAuth error format, Retry-After)', async () => {
    h = await makeV1Harness();
    const { createPublicApp } = await import('../../src/public-api/public-app');
    const limited = await createPublicApp(h.ctx, { logger: false, tokenRatePerMinute: 3, generalRatePerMinute: 1000 });
    try {
      const bad = () => request(limited.getHttpServer()).post('/v1/auth/token').set('Content-Type', 'application/json').send({ grant_type: 'client_credentials', client_id: 'x', client_secret: 'y' });
      const codes: number[] = [];
      for (let i = 0; i < 5; i++) codes.push((await bad()).status);
      expect(codes).toEqual([401, 401, 401, 429, 429]);
      const limitedRes = await bad();
      expect(Number(limitedRes.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      await limited.close();
    }
  });

  it('each application has its own request budget (token bucket: capacity max(10, rpm/4)), announced in RateLimit-* headers, and one cannot starve the other', async () => {
    h = await makeV1Harness({ appRateOverride: 40 });
    const A = await h.mkApp('Budget A');
    const B = await h.mkApp('Budget B');
    const first = await A.get('/v1/me').expect(200);
    expect(first.headers['ratelimit-limit']).toBe('40');
    expect(first.headers['ratelimit-remaining']).toBe('9');
    let ok = 1;
    let refused = first;
    for (let i = 0; i < 14 && refused.status === 200; i++) {
      refused = await A.get('/v1/me');
      if (refused.status === 200) ok++;
    }
    expect(refused.status).toBe(429);
    expect(ok).toBeGreaterThanOrEqual(10);
    expect(ok).toBeLessThanOrEqual(12); // 10 in the bucket plus what refilled while the loop ran
    expect(refused.body.error.code).toBe('rate_limited');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    expect(refused.headers['ratelimit-remaining']).toBe('0');
    await B.get('/v1/me').expect(200);
  });

  it('the policy value (requests per minute, minimum 60) is the default budget', async () => {
    h = await makeV1Harness();
    const A = await h.mkApp('Policy budget', { policy: { requestsPerMinute: 60 } });
    let last = await A.get('/v1/me');
    expect(last.status).toBe(200);
    expect(last.headers['ratelimit-limit']).toBe('60');
    let ok = 1;
    for (let i = 0; i < 20 && last.status === 200; i++) {
      last = await A.get('/v1/me');
      if (last.status === 200) ok++;
    }
    expect(last.status).toBe(429);
    expect(ok).toBeGreaterThanOrEqual(15); // capacity 15
    expect(ok).toBeLessThanOrEqual(20); // capacity 15 plus refill while a loaded machine runs the loop
  });
});

// The ticket service belongs to Phase 13 builder A; the test is registered only when that file exists in the tree.
const hasWsTickets = existsSync(join(__dirname, '..', '..', 'src', 'security', 'ws-ticket.service.ts'));
(hasWsTickets ? describe : describe.skip)('WebSocket ticket lockout (ADR-59)', () => {
  let h: V1Harness;
  beforeEach(async () => {
    h = await makeV1Harness();
  }, 180_000);
  afterEach(async () => h.closeAll(), 180_000);

  it('10 refused tickets from one address lock it out (403), another address is unaffected', async () => {
    const svc = (h.ctx as unknown as { wsTickets: { authorize(x: { originalUri: string; clientIp: string }): Promise<number> } }).wsTickets;
    const bogus = `/rtc/ws?bzt=bzw_${'A'.repeat(43)}`;
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push(await svc.authorize({ originalUri: bogus, clientIp: '198.51.100.9' }));
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes.slice(10)).toEqual([403, 403]);
    expect(await svc.authorize({ originalUri: bogus, clientIp: '198.51.100.10' })).toBe(401);
    // a missing ticket is a failure too, and a malformed one never reaches the database
    expect(await svc.authorize({ originalUri: '/rtc/ws', clientIp: '198.51.100.11' })).toBe(401);
    expect(await svc.authorize({ originalUri: '/rtc/ws?bzt=short', clientIp: '198.51.100.11' })).toBe(401);
  });
});
