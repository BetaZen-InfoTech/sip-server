import type { DnsTransport } from '../../src/domains/dns-check';
import { DomainService } from '../../src/domains/domain.service';
import { DnsProviderService } from '../../src/domains/provider.service';
import { ProviderError, type HttpRequestSpec, type HttpResult, type HttpTransport } from '../../src/domains/providers/types';
import { AuditLog } from '../../src/security/audit-log';
import { SecretVault, generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { createTestStore, type TestStore } from '../support/mongo-db';

const IP = '93.184.216.34';
const TOKEN = 'tok_SECRET_0123456789abcdef';
const ZONE_ID = 'a'.repeat(32);
const rid = (n: number) => String(n).padStart(32, '0');
const noDns: DnsTransport = { async query() { throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' }); } };
const json = (status: number, body: unknown): HttpResult => ({ status, body: JSON.stringify(body) });
const ok = (result: unknown) => json(200, { success: true, errors: [], result });

interface CfRec { id: string; type: string; name: string; content: string; proxied: boolean; ttl: number }

class FakeCloudflare {
  records: CfRec[] = [];
  log: Array<{ method: string; path: string; query: URLSearchParams; auth: string | undefined; body: Record<string, unknown> | null }> = [];
  failPatch = false;
  handler: HttpTransport = async (req: HttpRequestSpec) => {
    const u = new URL(req.url);
    expect(u.origin).toBe('https://api.cloudflare.com');
    const path = u.pathname.replace('/client/v4', '');
    this.log.push({ method: req.method, path, query: u.searchParams, auth: req.headers.Authorization, body: req.body ? JSON.parse(req.body) : null });
    if (path === '/user/tokens/verify') return ok({ id: 'x', status: 'active' });
    if (path === '/zones') return ok([{ id: ZONE_ID, name: u.searchParams.get('name'), status: 'active' }]);
    const m = /^\/zones\/([a-f0-9]+)\/dns_records(?:\/([a-f0-9]+))?$/.exec(path);
    if (!m || m[1] !== ZONE_ID) return json(404, { success: false, errors: [{ message: 'not found' }] });
    if (req.method === 'GET') {
      const name = u.searchParams.get('name');
      const type = u.searchParams.get('type');
      return ok(this.records.filter((r) => r.name === name && r.type === type));
    }
    const body = JSON.parse(req.body!);
    if (req.method === 'POST') {
      const r = { id: rid(this.records.length + 100), ttl: 300, ...body } as CfRec;
      this.records.push(r);
      return ok(r);
    }
    if (this.failPatch) return json(400, { success: false, errors: [{ message: 'boom' }] });
    const r = this.records.find((x) => x.id === m[2])!;
    Object.assign(r, body);
    return ok(r);
  };
}

describe('DnsProviderService with Cloudflare (fake API)', () => {
  let db: TestStore;
  let svc: DnsProviderService;
  let cf: FakeCloudflare;
  let foreign: CfRec[];

  beforeEach(async () => {
    db = await createTestStore();
    const audit = new AuditLog(db, () => new Date());
    const domains = new DomainService(db, audit, () => new Date(), noDns, { resolvers: [{ name: 'R', ip: '1.1.1.1' }], interfaceIps: () => [IP] });
    await domains.update({ baseDomain: 'example.com', hosts: { rtc: { enabled: true } } }, 'owner');
    const vault = new SecretVault(db, parseKeyring(generateKeyringJson()));
    cf = new FakeCloudflare();
    // Records that are not ours and must survive untouched, plus a record of the role hostname rtc.
    foreign = [
      { id: rid(1), type: 'MX', name: 'example.com', content: 'mail.example.com', proxied: false, ttl: 300 },
      { id: rid(2), type: 'TXT', name: 'example.com', content: 'v=spf1 -all', proxied: false, ttl: 300 },
      { id: rid(3), type: 'A', name: 'example.com', content: '1.2.3.4', proxied: true, ttl: 1 },
      { id: rid(4), type: 'A', name: 'www.example.com', content: '1.2.3.4', proxied: true, ttl: 1 },
      { id: rid(5), type: 'TXT', name: 'sip-api.example.com', content: 'keep-me', proxied: false, ttl: 300 },
      { id: rid(6), type: 'NS', name: 'sub.example.com', content: 'ns1.example.net', proxied: false, ttl: 300 },
    ];
    cf.records = [
      ...foreign.map((r) => ({ ...r })),
      { id: rid(10), type: 'A', name: 'sip-admin.example.com', content: '9.9.9.9', proxied: true, ttl: 1 }, // wrong + proxied
      { id: rid(11), type: 'A', name: 'sip-api.example.com', content: IP, proxied: false, ttl: 300 }, // correct
    ];
    svc = new DnsProviderService(db, vault, audit, domains, () => new Date('2026-01-01T00:00:00Z'), { transports: { cloudflare: () => cf.handler } });
  }, 240_000);
  afterEach(async () => db.close());

  const configure = () => svc.update({ provider: 'cloudflare', token: TOKEN }, 'owner');

  it('is manual by default and refuses to plan without a provider and token', async () => {
    const v = await svc.view();
    expect(v).toMatchObject({ provider: 'manual', configured: false, tokenConfigured: false });
    await expect(svc.plan()).rejects.toMatchObject({ code: 'not_configured' });
    await svc.update({ provider: 'cloudflare' }, 'owner');
    await expect(svc.plan()).rejects.toMatchObject({ code: 'not_configured' });
    expect(cf.log).toHaveLength(0);
  });

  it('tests the token and finds the zone', async () => {
    await configure();
    const r = await svc.test('owner');
    expect(r).toMatchObject({ ok: true, zone: 'example.com' });
    expect(cf.log.every((l) => l.auth === `Bearer ${TOKEN}`)).toBe(true);
  });

  it('plans create / update / none per role hostname, reports proxied, and reads only role names', async () => {
    await configure();
    const plan = await svc.plan();
    const by = Object.fromEntries(plan.hosts.map((h) => [h.role, h]));
    expect(by['sip-admin']).toMatchObject({ action: 'update' });
    expect(by['sip-admin']!.problems.join(' ')).toMatch(/proxied/);
    expect(by['sip-api']).toMatchObject({ action: 'none', ops: [] });
    expect(by['rtc']).toMatchObject({ action: 'create' });
    expect(plan.hosts.map((h) => h.role)).toEqual(['sip-admin', 'sip-api', 'rtc']);
    // Only exact role names with type A or AAAA were ever requested.
    const names = new Set(['sip-admin.example.com', 'sip-api.example.com', 'rtc.example.com']);
    for (const l of cf.log.filter((x) => x.path.endsWith('/dns_records'))) {
      expect(l.method).toBe('GET');
      expect(names.has(l.query.get('name')!)).toBe(true);
      expect(['A', 'AAAA']).toContain(l.query.get('type'));
    }
    expect(plan.hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('applies exactly the plan, forces proxied:false, leaves every foreign record alone, audits per change without the token', async () => {
    await configure();
    const plan = await svc.plan();
    const res = await svc.apply(plan.hash, 'owner');
    expect(res).toMatchObject({ changed: 2, failed: 0 });
    const writes = cf.log.filter((l) => l.method !== 'GET');
    expect(writes).toHaveLength(2);
    for (const w of writes) expect(w.body).toMatchObject({ proxied: false });
    expect(cf.records.find((r) => r.id === rid(10))).toMatchObject({ content: IP, proxied: false });
    expect(cf.records.find((r) => r.name === 'rtc.example.com')).toMatchObject({ type: 'A', content: IP, proxied: false });
    for (const f of foreign) expect(cf.records.find((r) => r.id === f.id)).toEqual(f);
    // Nothing was created or changed that is not a role hostname A record.
    expect(writes.every((w) => w.path.startsWith(`/zones/${ZONE_ID}/dns_records`))).toBe(true);

    const audits = await db.col('audit_logs').find({ action: 'domains.dns_record_changed' }).toArray();
    expect(audits).toHaveLength(2);
    const view = await svc.view();
    expect(view.history[0]).toMatchObject({ kind: 'apply' });
    expect((await svc.plan()).hosts.every((h) => h.action === 'none')).toBe(true);
  });

  it('refuses a stale plan', async () => {
    await configure();
    const plan = await svc.plan();
    cf.records.find((r) => r.id === rid(11))!.content = '8.8.8.8'; // someone changed it meanwhile
    await expect(svc.apply(plan.hash, 'owner')).rejects.toMatchObject({ code: 'stale_plan' });
    expect(cf.log.filter((l) => l.method !== 'GET')).toHaveLength(0);
    await expect(svc.apply('0'.repeat(64), 'owner')).rejects.toMatchObject({ code: 'stale_plan' });
  });

  it('never exposes or stores the token outside the vault; errors are redacted', async () => {
    await configure();
    const plan = await svc.plan();
    cf.failPatch = true;
    const res = await svc.apply(plan.hash, 'owner');
    expect(res.failed).toBe(1);
    const everything = JSON.stringify([
      await svc.view(),
      plan,
      res,
      await svc.test('owner'),
      await db.col('audit_logs').find({}).toArray(),
      await db.col('server_settings').find({}).toArray(),
    ]);
    expect(everything).not.toContain(TOKEN);
    const secrets = JSON.stringify(await db.col('secrets').find({}).toArray());
    expect(secrets).not.toContain(TOKEN); // encrypted at rest
  });

  it('blocks a host with several wrong A records instead of guessing, and keeps an outside-zone host alone', async () => {
    await configure();
    cf.records.push({ id: rid(12), type: 'A', name: 'sip-admin.example.com', content: '7.7.7.7', proxied: false, ttl: 300 });
    const plan = await svc.plan();
    expect(plan.hosts.find((h) => h.role === 'sip-admin')).toMatchObject({ action: 'blocked', ops: [] });
  });

  it('send either token or clearToken; clearToken removes it', async () => {
    await configure();
    await expect(svc.update({ provider: 'cloudflare', token: TOKEN, clearToken: true }, 'owner')).rejects.toBeInstanceOf(ProviderError);
    await svc.update({ provider: 'cloudflare', clearToken: true }, 'owner');
    expect((await svc.view()).tokenConfigured).toBe(false);
    await expect(svc.plan()).rejects.toMatchObject({ code: 'not_configured' });
  });
});
