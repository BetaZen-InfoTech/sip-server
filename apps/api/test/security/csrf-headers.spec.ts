import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { ADMIN_PREFIX, makeSecurityHarness, type SecurityHarness } from '../support/security-harness';

/**
 * TST-02 (part 1): request-forgery defences and response headers, on the real admin and /v1 applications.
 * The CSP check is static on purpose: the policy that the browser tests (e2e/local-server.cjs) run under must be the
 * policy install.sh ships.
 */

let h: SecurityHarness;
beforeAll(async () => {
  h = await makeSecurityHarness();
}, 120_000);
afterAll(async () => h?.close());

const root = join(__dirname, '..', '..', '..', '..');

describe('CSRF and content types (admin)', () => {
  it('refuses form-encoded and text/plain mutations with 415 (a cross-site HTML form cannot send JSON)', async () => {
    for (const type of ['application/x-www-form-urlencoded', 'text/plain', 'multipart/form-data; boundary=x', 'application/xml']) {
      const res = await h.a().post(`${ADMIN_PREFIX}/auth/login`).set('Content-Type', type).send('email=a%40b.c&password=x');
      expect([type, res.status, res.body.error?.code]).toEqual([type, 415, 'unsupported_media_type']);
      const owner = await h.a().post(`${ADMIN_PREFIX}/applications`).set('Cookie', h.owner.cookie()).set('X-CSRF-Token', h.owner.csrf).set('Content-Type', type).send('name=x');
      expect([type, owner.status]).toEqual([type, 415]);
    }
  });

  it('a request from another origin with the owner cookie but without the token is refused (SameSite + double submit)', async () => {
    for (const origin of ['https://evil.example', 'null', 'http://localhost']) {
      const res = await h.a().post(`${ADMIN_PREFIX}/applications`).set('Origin', origin).set('Cookie', h.owner.cookie()).send({ name: 'forged', kind: 'custom', mapping: {}, scopes: [] });
      expect([origin, res.status, res.body.error?.code]).toEqual([origin, 403, 'csrf_failed']);
    }
    expect(await h.v1.db.col('applications').countDocuments({ name: 'forged' })).toBe(0);
  });

  it('the CSRF refusal is audited with the path, never with the token', async () => {
    await h.a().post(`${ADMIN_PREFIX}/applications`).set('Cookie', h.owner.cookie()).send({}).expect(403);
    const rows = await h.v1.db.col('audit_logs').find({ action: 'security.csrf.rejected' }).toArray();
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain(h.owner.csrf);
  });

  it('answers malformed and oversized bodies with the error envelope, never a stack trace', async () => {
    const bad = await h.a().post(`${ADMIN_PREFIX}/auth/login`).set('Content-Type', 'application/json').send('{"email":');
    expect(bad.status).toBeLessThan(500);
    expect(bad.body.error).toBeDefined();
    const big = await h.a().post(`${ADMIN_PREFIX}/auth/login`).set('Content-Type', 'application/json').send(JSON.stringify({ email: 'x'.repeat(200_000), password: 'y' }));
    expect(big.status).toBe(413);
    for (const res of [bad, big]) {
      const text = JSON.stringify(res.body) + JSON.stringify(res.headers);
      expect(text).not.toMatch(/at \S+ \(|node_modules|\.ts:\d+|Error:/);
    }
  });
});

describe('response headers', () => {
  const baseline = (headers: Record<string, unknown>) => {
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['referrer-policy']).toBe('no-referrer');
    expect(headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(headers['content-security-policy']).toBe("default-src 'none'; frame-ancestors 'none'");
    expect(headers['x-powered-by']).toBeUndefined();
    expect(headers['server']).toBeUndefined();
    expect(String(headers['x-request-id'])).toMatch(/^[0-9a-f-]{36}$/);
  };

  it('admin responses carry the hardening headers and are never cached, also errors and 404', async () => {
    for (const res of [await h.a().get(`${ADMIN_PREFIX}/health`), await h.a().get(`${ADMIN_PREFIX}/nope`), await h.a().get(`${ADMIN_PREFIX}/applications`), await h.owner.auth(h.a().get(`${ADMIN_PREFIX}/applications`))]) {
      baseline(res.headers);
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });

  it('/v1 responses carry the hardening headers; secret-bearing responses are no-store', async () => {
    const pub = request(h.v1.pub.getHttpServer());
    baseline((await pub.get('/v1/health')).headers);
    baseline((await pub.get('/v1/me')).headers); // 401
    const created = await h.A.app.post('/v1/voice-accounts', { tenantId: h.A.tenantId, displayName: 'Header check' }).expect(201);
    expect(created.headers['cache-control']).toBe('no-store');
    expect(created.body.sip.password).toBeTruthy();
    baseline(created.headers);
    const doc = await pub.get('/v1/openapi.json').expect(200);
    expect(doc.headers['cache-control']).toContain('max-age=300'); // public, no secret in it
    expect(JSON.stringify(doc.body)).not.toContain(h.A.secrets['app.token']);
    const tok = await pub.post('/v1/auth/token').set('Content-Type', 'application/json').send({ grant_type: 'client_credentials', client_id: 'nope', client_secret: 'nope' });
    expect(tok.status).toBe(401);
    expect(tok.headers['cache-control']).toBe('no-store');
  });

  it('the one-time owner enrollment response (recovery codes) is no-store', async () => {
    expect(h.owner.enrollmentHeaders['cache-control']).toBe('no-store');
  });

  it('the session cookie is __Host- prefixed, HttpOnly, Secure and SameSite=Strict; the CSRF cookie is readable by the panel but Secure and Strict', () => {
    const session = h.owner.setCookie.find((c) => c.startsWith('__Host-bz_session='))!;
    const csrf = h.owner.setCookie.find((c) => c.startsWith('__Host-bz_csrf='))!;
    for (const c of [session, csrf]) {
      expect(c).toMatch(/; Secure/i);
      expect(c).toMatch(/; SameSite=Strict/i);
      expect(c).toMatch(/; Path=\//);
      expect(c).not.toMatch(/; Domain=/i); // __Host- cookies never carry a Domain
    }
    expect(session).toMatch(/; HttpOnly/i);
    expect(csrf).not.toMatch(/; HttpOnly/i);
  });
});

describe('the shipped CSP is the tested CSP', () => {
  const installCsp = (): { csp: string; permissions: string } => {
    const text = readFileSync(join(root, 'install.sh'), 'utf8');
    const csp = /add_header Content-Security-Policy "([^"]+)" always;/.exec(text)?.[1];
    const permissions = /add_header Permissions-Policy "([^"]+)" always;/.exec(text)?.[1];
    if (!csp || !permissions) throw new Error('install.sh: CSP or Permissions-Policy header not found');
    return { csp, permissions };
  };

  it('install.sh and e2e/local-server.cjs use the same Content-Security-Policy and Permissions-Policy', () => {
    const server = readFileSync(join(root, 'e2e', 'local-server.cjs'), 'utf8');
    const fn = /const cspFor = \(host\) =>([\s\S]*?);\n/.exec(server)?.[1];
    const pp = /const PERMISSIONS_POLICY = '([^']+)'/.exec(server)?.[1];
    expect(fn).toBeTruthy();
    expect(pp).toBeTruthy();
    const e2eCsp = new Function('host', `return (${fn});`)('HOST') as string;
    const shipped = installCsp();
    expect(shipped.csp.replace('$host', 'HOST')).toBe(e2eCsp);
    expect(shipped.permissions).toBe(pp);
  });

  it('the policy has no unsafe-inline, unsafe-eval or wildcard sources', () => {
    const { csp } = installCsp();
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|\*|data:(?!\s|;|$)/);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'none'");
  });
});
