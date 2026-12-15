import { hashDocsPassword } from '../../src/bizenly/admin-views';
import { DEFAULT_ENTITLEMENTS } from '../../src/bizenly/model';
import { makeV1Harness, type V1Harness } from '../support/app-harness';

/** The public portal over HTTP: CSP, caching, search index, optional HTTP Basic protection. */

describe('Bizenly docs portal (HTTP)', () => {
  let h: V1Harness;
  beforeEach(async () => {
    h = await makeV1Harness();
  });
  afterEach(async () => h.closeAll());

  async function setBasic(appId: string, hash: string | null): Promise<void> {
    const now = h.ctx.now();
    await h.ctx.store.col('app_entitlements' as never).insertOne({ _id: appId, ...DEFAULT_ENTITLEMENTS, docs_access: 'basic', version: 1, updated_at: now, updated_by: 'owner-1' } as never);
    await h.ctx.store.col('integration_state' as never).updateOne(
      { _id: appId } as never,
      { $set: { docs_basic_hash: hash, docs_basic_set_at: hash ? now : null, updated_at: now }, $setOnInsert: { first_token_at: null, first_capabilities_at: null, webhook_verified_at: null, webhook_verified_endpoint_id: null, first_snapshot_at: null, activated_at: null } } as never,
      { upsert: true },
    );
  }

  const csp = (r: { headers: Record<string, string> }) => r.headers['content-security-policy'] ?? '';

  it('serves the index and a page outside /v1 with a nonce CSP and cache headers, without any token', async () => {
    const r = await h.v1().get('/docs/bizenly').expect(200);
    expect(r.headers['content-type']).toContain('text/html');
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp(r))![1]!;
    expect(csp(r)).toContain(`style-src 'nonce-${nonce}'`);
    expect(csp(r)).toContain("default-src 'none'");
    expect(csp(r)).toContain("frame-ancestors 'none'");
    expect(csp(r)).not.toContain('unsafe-inline');
    expect(r.text).toContain(`<script nonce="${nonce}">`);
    expect(r.headers['cache-control']).toContain('max-age=300');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    const other = await h.v1().get('/docs/bizenly/quick-start').expect(200);
    expect(other.text).toContain('Quick start');
    expect(/nonce-([^']+)'/.exec(csp(other))![1]).not.toBe(nonce); // fresh nonce per response
    await h.v1().get('/docs/bizenly/webhooks/').expect(200);
  });

  it('answers 404 for unknown pages and 405 for other methods, with the CSP', async () => {
    const nf = await h.v1().get('/docs/bizenly/does-not-exist').expect(404);
    expect(csp(nf)).toContain("default-src 'none'");
    await h.v1().get('/docs/bizenly/..%2f..%2fetc').expect(404);
    const post = await h.v1().post('/docs/bizenly').send({}).expect(405);
    expect(post.headers['allow']).toBe('GET, HEAD');
  });

  it('serves the search index as JSON', async () => {
    const r = await h.v1().get('/docs/bizenly/search-index.json').expect(200);
    expect(r.headers['content-type']).toContain('application/json');
    expect(csp(r)).toContain("default-src 'none'");
    const body = JSON.parse(r.text) as { page: string; title: string }[];
    expect(body.length).toBeGreaterThan(100);
    expect(body.some((e) => e.page === 'did-management')).toBe(true);
  });

  it('with docs_access basic: requires user bizenly-docs and the generated password, never caches, throttles failures', async () => {
    const app = await h.ctx.apps.create({ name: 'Bz docs', kind: 'bizenly', mapping: { bizenlyApplicationId: 'bz-docs', agencies: [{ agencyId: 'ag-A', workstationIds: ['wsA1'] }] }, scopes: ['integration:read'] }, 'owner-1');
    const password = 'Docs-Pass-For-Test-1';
    const now = h.ctx.now();
    await setBasic(app._id, hashDocsPassword(password));
    const basic = (u: string, p: string) => `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`;

    // the mode is cached for 10 seconds: a fresh portal instance reads it, so build one through the app (new harness request path)
    const none = await h.v1().get('/docs/bizenly').expect(401);
    expect(none.headers['www-authenticate']).toContain('Basic');
    expect(none.text).not.toContain('Bizenly integration documentation</');
    await h.v1().get('/docs/bizenly').set('Authorization', basic('bizenly-docs', 'wrong')).expect(401);
    await h.v1().get('/docs/bizenly').set('Authorization', basic('someone', password)).expect(401);
    await h.v1().get('/docs/bizenly/search-index.json').expect(401);
    const ok = await h.v1().get('/docs/bizenly/security').set('Authorization', basic('bizenly-docs', password)).expect(200);
    expect(ok.headers['cache-control']).toContain('no-store');
    expect(ok.text).toContain('Security requirements');
    await h.v1().get('/docs/bizenly/search-index.json').set('Authorization', basic('bizenly-docs', password)).expect(200);

    // brute force: after 10 failures the address is locked, even for the right password
    for (let i = 0; i < 10; i++) await h.v1().get('/docs/bizenly').set('Authorization', basic('bizenly-docs', `bad${i}`));
    const locked = await h.v1().get('/docs/bizenly').set('Authorization', basic('bizenly-docs', password)).expect(429);
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('basic mode with no password set fails closed', async () => {
    const app = await h.ctx.apps.create({ name: 'Bz docs 2', kind: 'bizenly', mapping: { bizenlyApplicationId: 'bz-docs2', agencies: [{ agencyId: 'ag-A', workstationIds: ['wsA1'] }] }, scopes: ['integration:read'] }, 'owner-1');
    await setBasic(app._id, null);
    await h.v1().get('/docs/bizenly').set('Authorization', `Basic ${Buffer.from('bizenly-docs:').toString('base64')}`).expect(401);
    await h.v1().get('/docs/bizenly').expect(401);
  });

  it('groups the IPv6 sources of one /64 for the failure lockout and accepts the right password from another network', async () => {
    const app = await h.ctx.apps.create({ name: 'Bz docs 3', kind: 'bizenly', mapping: { bizenlyApplicationId: 'bz-docs3', agencies: [{ agencyId: 'ag-A', workstationIds: ['wsA1'] }] }, scopes: ['integration:read'] }, 'owner-1');
    const password = 'Docs-Pass-For-Test-2';
    await setBasic(app._id, hashDocsPassword(password));
    const basic = (u: string, p: string) => `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`;
    // trust proxy is loopback, so X-Forwarded-For is the client address; every wrong try comes from a NEW address of the same /64
    for (let i = 0; i < 10; i++) await h.v1().get('/docs/bizenly').set('X-Forwarded-For', `2001:db8:1:2::${i + 1}`).set('Authorization', basic('bizenly-docs', `bad${i}`)).expect(401);
    await h.v1().get('/docs/bizenly').set('X-Forwarded-For', '2001:db8:1:2::ffff').set('Authorization', basic('bizenly-docs', password)).expect(429);
    // another network is unaffected; the same valid header is then accepted from a second address (cached verification)
    await h.v1().get('/docs/bizenly').set('X-Forwarded-For', '2001:db8:9:9::1').set('Authorization', basic('bizenly-docs', password)).expect(200);
    await h.v1().get('/docs/bizenly').set('X-Forwarded-For', '2001:db8:9:9::2').set('Authorization', basic('bizenly-docs', password)).expect(200);
  });
});
