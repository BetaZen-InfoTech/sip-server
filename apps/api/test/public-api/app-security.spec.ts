import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import type { CredentialDoc } from '../../src/apps/application.service';
import { clientIpOfRaw, ipAllowed, normalizeCidr, normalizeCidrList } from '../../src/apps/ip-allow';
import { queryApiLogs } from '../../src/public-api/api-log';
import { makeV1Harness, type V1Harness } from '../support/app-harness';

describe('IP allow-list helpers', () => {
  it('normalises IPv4 and IPv6 networks and rejects bad entries', () => {
    expect(normalizeCidr('203.0.113.77/24')).toBe('203.0.113.0/24');
    expect(normalizeCidr('198.51.100.5')).toBe('198.51.100.5/32');
    expect(normalizeCidr('2001:DB8:0:0:0:0:0:1/32')).toBe('2001:db8::/32');
    expect(normalizeCidr('::1')).toBe('::1/128');
    expect(normalizeCidrList(['10.0.0.0/8', '10.1.2.3/8'])).toEqual(['10.0.0.0/8']);
    for (const bad of ['', 'nope', '1.2.3.4/33', '1.2.3.4/x', '300.1.1.1', '::/129', '0.0.0.0/0', '1.2.3.4/']) expect(() => normalizeCidr(bad)).toThrow();
    expect(() => normalizeCidrList(Array.from({ length: 51 }, (_, i) => `10.0.${i}.0/24`))).toThrow(/at most 50/);
  });

  it('allows, denies and treats IPv4-mapped IPv6 as IPv4; empty list means no restriction', () => {
    const list = ['203.0.113.0/24', '2001:db8::/32'];
    expect(ipAllowed(list, '203.0.113.9')).toBe(true);
    expect(ipAllowed(list, '::ffff:203.0.113.9')).toBe(true);
    expect(ipAllowed(list, '2001:db8:1::5')).toBe(true);
    expect(ipAllowed(list, '2001:db9::1')).toBe(false);
    expect(ipAllowed(list, '198.51.100.1')).toBe(false);
    expect(ipAllowed(list, null)).toBe(false);
    expect(ipAllowed([], null)).toBe(true);
    expect(ipAllowed(undefined, '1.2.3.4')).toBe(true);
  });

  it('trusts a forwarded header only from a loopback peer', () => {
    const req = (peer: string, xff?: string) => ({ socket: { remoteAddress: peer }, headers: xff ? { 'x-forwarded-for': xff } : {} }) as unknown as IncomingMessage;
    expect(clientIpOfRaw(req('127.0.0.1', '203.0.113.9'))).toBe('203.0.113.9');
    expect(clientIpOfRaw(req('::ffff:127.0.0.1', '203.0.113.9, 127.0.0.1'))).toBe('203.0.113.9');
    expect(clientIpOfRaw(req('198.51.100.7', '203.0.113.9'))).toBe('198.51.100.7'); // forged header from an outside peer is ignored
    expect(clientIpOfRaw(req('127.0.0.1', '1.1.1.1, 203.0.113.9'))).toBe('203.0.113.9'); // the hop nearest to the proxy wins, not the first value
  });
});

describe('application security (IP allow-list, token lifetime, rotation, API log)', () => {
  let h: V1Harness;
  beforeEach(async () => {
    h = await makeV1Harness();
  });
  afterEach(async () => h.closeAll());

  const XFF = 'X-Forwarded-For';

  async function withClient(name: string) {
    const a = await h.mkApp(name);
    const cred = await h.ctx.apps.createCredential(a.app._id, 'second', 'owner-1');
    const tokenReq = (ip?: string) => {
      const r = h.v1().post('/v1/auth/token').send({ grant_type: 'client_credentials', client_id: cred.clientId, client_secret: cred.clientSecret });
      return ip ? r.set(XFF, ip) : r;
    };
    return { a, cred, tokenReq };
  }

  it('token issuance honours the allow-list (IPv4 and IPv6) and audits the refusal once per minute', async () => {
    const { a, tokenReq } = await withClient('Allow tokens');
    await tokenReq('198.51.100.1').expect(200); // no list yet
    await h.ctx.apps.updateSecurity(a.app._id, { allowedCidrs: ['203.0.113.0/24', '2001:db8::/32'] }, 'owner-1');
    await tokenReq('203.0.113.50').expect(200);
    await tokenReq('2001:db8:abcd::1').expect(200);
    const denied = await tokenReq('198.51.100.1').expect(403);
    expect(denied.body.error).toBe('ip_not_allowed');
    await tokenReq('198.51.100.1').expect(403);
    await tokenReq('2001:db9::1').expect(403);
    const rows = await h.db.col('audit_logs').find({ action: 'api.ip_denied' }).toArray();
    expect(rows.filter((r) => r.ip === '198.51.100.1')).toHaveLength(1); // throttled
    expect(rows.some((r) => r.ip === '2001:db9::1')).toBe(true);
    expect(rows[0]!.actor_id).toBe(a.app._id);
    // a wrong secret still answers invalid_client and never reveals the list
    const bad = await h.v1().post('/v1/auth/token').set(XFF, '198.51.100.1').send({ grant_type: 'client_credentials', client_id: 'bzc_aaaaaaaaaaaaaaaaaaaa', client_secret: 'x' }).expect(401);
    expect(bad.body.error).toBe('invalid_client');
  });

  it('lowering the token lifetime also shortens tokens that are already issued', async () => {
    const { a, cred } = await withClient('Ttl cap');
    await h.ctx.apps.updateSecurity(a.app._id, { tokenTtlSeconds: 86400 }, 'owner-1');
    const tok = (await h.ctx.apps.issueToken(cred.clientId, cred.clientSecret, null)).accessToken;
    await h.ctx.apps.authenticate(tok);
    await h.ctx.apps.updateSecurity(a.app._id, { tokenTtlSeconds: 300 }, 'owner-1');
    const row = await h.db.col<{ expires_at: Date }>('app_access_tokens').findOne({ app_id: a.app._id as never });
    expect(row!.expires_at.getTime() - Date.now()).toBeLessThanOrEqual(300_000 + 5000);
    await h.ctx.apps.authenticate(tok); // still valid for now
  });

  it('every bearer request is checked against the list; an empty list removes the restriction', async () => {
    const a = await h.mkApp('Allow requests');
    await h.ctx.apps.updateSecurity(a.app._id, { allowedCidrs: ['203.0.113.0/24'] }, 'owner-1');
    await a.get('/v1/me').set(XFF, '203.0.113.9').expect(200);
    const r = await a.get('/v1/me').set(XFF, '198.51.100.9').expect(403);
    expect(r.body.error.code).toBe('ip_not_allowed');
    await a.get('/v1/me').expect(403); // loopback client is not in the list either
    await h.ctx.apps.updateSecurity(a.app._id, { allowedCidrs: [] }, 'owner-1');
    await a.get('/v1/me').set(XFF, '198.51.100.9').expect(200);
    expect((await h.ctx.apps.get(a.app._id)).allowed_cidrs).toEqual([]);
    await expect(h.ctx.apps.updateSecurity(a.app._id, { allowedCidrs: ['not-an-ip'] }, 'owner-1')).rejects.toThrow(/not a valid/);
  });

  it('the WebSocket event stream and the ticket route refuse an address outside the list', async () => {
    const a = await h.mkApp('Allow stream');
    await h.pub.listen(0, '127.0.0.1');
    const base = `ws://127.0.0.1:${(h.pub.getHttpServer().address() as AddressInfo).port}/v1/events`;
    h.ctx.events.stream.attach(h.pub.getHttpServer());
    try {
      await h.ctx.apps.updateSecurity(a.app._id, { allowedCidrs: ['203.0.113.0/24'] }, 'owner-1');
      const attempt = (ip: string) =>
        new Promise<{ status: number; code?: string } | 'open'>((resolve) => {
          const ws = new WebSocket(base, { headers: { Authorization: `Bearer ${a.token}`, [XFF]: ip } });
          ws.on('unexpected-response', (_q, res) => {
            let body = '';
            res.on('data', (c) => (body += c));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, code: (JSON.parse(body) as { error: { code: string } }).error.code }));
          });
          ws.on('open', () => {
            ws.terminate();
            resolve('open');
          });
          ws.on('error', () => undefined);
        });
      expect(await attempt('198.51.100.1')).toEqual({ status: 403, code: 'ip_not_allowed' });
      expect(await attempt('203.0.113.4')).toBe('open');
      const t = await a.post('/v1/webrtc/ws-ticket', { voiceAccountId: '11111111-1111-4111-8111-111111111111' }).set(XFF, '198.51.100.1');
      expect([t.status, t.body.error.code]).toEqual([403, 'ip_not_allowed']);
    } finally {
      await h.ctx.events.stream.close();
    }
  });

  it('token lifetime is per application and bounded', async () => {
    const { a, cred } = await withClient('Short tokens');
    expect((await h.ctx.apps.issueToken(cred.clientId, cred.clientSecret, null)).expiresIn).toBe(3600);
    await h.ctx.apps.updateSecurity(a.app._id, { tokenTtlSeconds: 600 }, 'owner-1');
    const t = await h.v1().post('/v1/auth/token').send({ grant_type: 'client_credentials', client_id: cred.clientId, client_secret: cred.clientSecret }).expect(200);
    expect(t.body.expires_in).toBe(600);
    const doc = await h.db.col('app_access_tokens').findOne({ app_id: a.app._id }, { sort: { created_at: -1 } });
    expect(Math.round((doc!.expires_at.getTime() - doc!.created_at.getTime()) / 1000)).toBe(600);
    for (const bad of [299, 86_401, 1.5]) await expect(h.ctx.apps.updateSecurity(a.app._id, { tokenTtlSeconds: bad }, 'owner-1')).rejects.toThrow(/between 300 and 86400/);
    const audit = await h.db.col('audit_logs').findOne({ action: 'application.security_updated' });
    expect(JSON.stringify(audit!.details)).toContain('600');
  });

  it('rotation: new credential now, old one stops at the stored time, with no timer involved', async () => {
    const { a, cred: oldCred } = await withClient('Rotation');
    const oldTok = (await h.ctx.apps.issueToken(oldCred.clientId, oldCred.clientSecret, null)).accessToken;
    const authOld = () => h.v1().get('/v1/me').set('Authorization', `Bearer ${oldTok}`);
    await authOld().expect(200);

    const r = await h.ctx.apps.rotateCredential(a.app._id, oldCred.id, { overlapHours: 2 }, 'owner-1');
    expect(r.clientSecret).toMatch(/^bzs_/);
    expect(r.oldCredentialRevokesAt.getTime() - Date.now()).toBeGreaterThan(1.9 * 3_600_000);
    const stored = await h.db.col<CredentialDoc>('app_credentials').findOne({ _id: oldCred.id });
    expect(stored!.revoke_at).toBeInstanceOf(Date);
    expect(stored!.revoked_at).toBeNull();
    // during the overlap both work
    await authOld().expect(200);
    await h.ctx.apps.issueToken(oldCred.clientId, oldCred.clientSecret, null);
    const newTok = (await h.ctx.apps.issueToken(r.clientId, r.clientSecret, null)).accessToken;
    await h.v1().get('/v1/me').set('Authorization', `Bearer ${newTok}`).expect(200);

    // the overlap ends (state lives only in the database): the old credential is refused before any sweeper ran
    await h.db.col<CredentialDoc>('app_credentials').updateOne({ _id: oldCred.id }, { $set: { revoke_at: new Date(Date.now() - 1000) } });
    await authOld().expect(401);
    await expect(h.ctx.apps.issueToken(oldCred.clientId, oldCred.clientSecret, null)).rejects.toThrow();
    await h.v1().get('/v1/me').set('Authorization', `Bearer ${newTok}`).expect(200);
    // the sweeper then records the revocation and ends the old credential's tokens; repeating is harmless
    expect(await h.ctx.apps.sweepScheduledRevocations()).toBe(1);
    expect(await h.ctx.apps.sweepScheduledRevocations()).toBe(0);
    const swept = await h.db.col<CredentialDoc>('app_credentials').findOne({ _id: oldCred.id });
    expect(swept!.revoked_at).toBeInstanceOf(Date);
    expect(await h.db.col('app_access_tokens').countDocuments({ credential_id: oldCred.id })).toBe(0);
    expect(await h.db.col('audit_logs').countDocuments({ action: 'application.credential_rotated' })).toBe(1);
    // the new secret is never in the audit log
    expect(JSON.stringify(await h.db.col('audit_logs').find({}).toArray())).not.toContain(r.clientSecret);
  });

  it('rotation with overlap 0 revokes the old credential at once and ends its tokens', async () => {
    const { a, cred } = await withClient('Rotation now');
    const tok = (await h.ctx.apps.issueToken(cred.clientId, cred.clientSecret, null)).accessToken;
    await h.ctx.apps.rotateCredential(a.app._id, cred.id, { overlapHours: 0 }, 'owner-1');
    await h.v1().get('/v1/me').set('Authorization', `Bearer ${tok}`).expect(401);
    await expect(h.ctx.apps.rotateCredential(a.app._id, cred.id, { overlapHours: 0 }, 'owner-1')).rejects.toThrow(/not found/);
  });

  it('logs one metadata row per authenticated request (also 403 and 429), never sensitive data, and only for its own application', async () => {
    const a = await h.mkApp('Logged');
    const b = await h.mkApp('Other logged');
    await a.get('/v1/me?secret=querystring-value').set('X-Secret-Header', 'header-value').set(XFF, '203.0.113.9').expect(200);
    await a.get('/v1/voice-accounts/not-a-uuid').expect(404);
    await b.get('/v1/me').expect(200);
    await h.v1().get('/v1/me').expect(401); // unauthenticated: no application to attribute
    await h.ctx.apps.updateSecurity(a.app._id, { allowedCidrs: ['192.0.2.0/24'] }, 'owner-1');
    await a.get('/v1/me').set(XFF, '198.51.100.1').expect(403);
    // flush through the real path: closing the public app flushes; here read after the periodic flush
    const q = async () => {
      for (let i = 0; i < 40; i++) {
        const r = await queryApiLogs(h.db, a.app._id, { limit: 50 });
        if (r.items.length >= 3) return r;
        await new Promise((res) => setTimeout(res, 100));
      }
      return queryApiLogs(h.db, a.app._id, { limit: 50 });
    };
    const res = await q();
    expect(res.items).toHaveLength(3);
    const byStatus = res.items.map((x) => x.status).sort();
    expect(byStatus).toEqual([200, 403, 404]);
    const ok = res.items.find((x) => x.status === 200)!;
    expect(ok).toMatchObject({ method: 'GET', route: 'me', pathTemplate: '/v1/me', ip: '203.0.113.9', errorCode: null });
    expect(res.items.find((x) => x.status === 403)!.errorCode).toBe('ip_not_allowed');
    const raw = JSON.stringify(await h.db.col('integration_api_logs').find({}).toArray());
    for (const s of ['querystring-value', 'header-value', 'Bearer', a.token]) expect(raw).not.toContain(s);
    expect(raw).not.toContain('not-a-uuid');
    // application b only sees its own row
    const other = await queryApiLogs(h.db, b.app._id, { limit: 50 });
    expect(other.items).toHaveLength(1);
    expect(other.items[0]!.requestId).not.toBe(ok.requestId);
    // filters and cursor
    expect((await queryApiLogs(h.db, a.app._id, { limit: 50, statusClass: '4xx' })).items).toHaveLength(2);
    expect((await queryApiLogs(h.db, a.app._id, { limit: 50, route: 'me' })).items).toHaveLength(2);
    const p1 = await queryApiLogs(h.db, a.app._id, { limit: 2 });
    expect(p1.nextCursor).toEqual(expect.any(String));
    const p2 = await queryApiLogs(h.db, a.app._id, { limit: 2, cursor: p1.nextCursor! });
    expect(p2.items).toHaveLength(1);
    expect(new Set([...p1.items, ...p2.items].map((x) => x.id)).size).toBe(3);
    await expect(queryApiLogs(h.db, a.app._id, { limit: 2, cursor: 'bad' })).rejects.toThrow();
  });

  it('a rate-limited request is logged with status 429', async () => {
    const small = await makeV1Harness({ appRateOverride: 1 });
    try {
      const a = await small.mkApp('Limited');
      for (let i = 0; i < 10; i++) await a.get('/v1/me').expect(200); // bucket capacity is 10
      await a.get('/v1/me').expect(429);
      let items: { status: number; errorCode: string | null }[] = [];
      for (let i = 0; i < 40 && items.length < 11; i++) {
        items = (await queryApiLogs(small.db, a.app._id, { limit: 50 })).items;
        if (items.length < 11) await new Promise((r) => setTimeout(r, 100));
      }
      expect(items.filter((x) => x.status === 200)).toHaveLength(10);
      expect(items.filter((x) => x.status === 429)).toHaveLength(1);
      expect(items.find((x) => x.status === 429)!.errorCode).toBe('rate_limited');
    } finally {
      await small.closeAll();
    }
  });
});
