import type { DnsTransport } from '../../src/domains/dns-check';
import { DomainService } from '../../src/domains/domain.service';
import { DnsProviderService } from '../../src/domains/provider.service';
import { createTransport, classifyAddress, validatePowerDnsUrl } from '../../src/domains/providers/http';
import type { HttpRequestSpec, HttpResult } from '../../src/domains/providers/types';
import { AuditLog } from '../../src/security/audit-log';
import { SecretVault, generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { createTestStore, type TestStore } from '../support/mongo-db';
import { createServer, type Server } from 'node:http';

const IP = '93.184.216.34';
const KEY = 'pdns_API_KEY_0123456789';
const noDns: DnsTransport = { async query() { throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' }); } };

interface Rr { name: string; type: string; ttl: number; records: Array<{ content: string; disabled: boolean }> }

class FakePdns {
  rrsets: Rr[] = [];
  log: Array<{ method: string; url: URL; key: string | undefined; body: { rrsets: Array<Record<string, unknown>> } | null }> = [];
  handler = async (req: HttpRequestSpec): Promise<HttpResult> => {
    const u = new URL(req.url);
    expect(u.origin).toBe('https://pdns.example.net:8081');
    this.log.push({ method: req.method, url: u, key: req.headers['X-API-Key'], body: req.body ? JSON.parse(req.body) : null });
    if (u.pathname !== '/api/v1/servers/localhost/zones/example.com.') return { status: 404, body: JSON.stringify({ error: 'Could not find domain' }) };
    if (req.method === 'PATCH') {
      for (const c of JSON.parse(req.body!).rrsets) {
        this.rrsets = this.rrsets.filter((r) => !(r.name === c.name && r.type === c.type));
        if (c.changetype === 'REPLACE') this.rrsets.push({ name: c.name, type: c.type, ttl: c.ttl, records: c.records });
      }
      return { status: 204, body: '' };
    }
    if (u.searchParams.get('rrsets') === 'false') return { status: 200, body: JSON.stringify({ name: 'example.com.', kind: 'Native' }) };
    const n = u.searchParams.get('rrset_name');
    const t = u.searchParams.get('rrset_type');
    return { status: 200, body: JSON.stringify({ name: 'example.com.', rrsets: this.rrsets.filter((r) => r.name === n && r.type === t) }) };
  };
}

describe('DnsProviderService with PowerDNS (fake API)', () => {
  let db: TestStore;
  let svc: DnsProviderService;
  let pdns: FakePdns;
  let foreign: Rr[];

  beforeEach(async () => {
    db = await createTestStore();
    const audit = new AuditLog(db, () => new Date());
    const domains = new DomainService(db, audit, () => new Date(), noDns, { resolvers: [{ name: 'R', ip: '1.1.1.1' }], interfaceIps: () => [IP] });
    await domains.update({ baseDomain: 'example.com' }, 'owner');
    pdns = new FakePdns();
    foreign = [
      { name: 'example.com.', type: 'MX', ttl: 300, records: [{ content: '10 mail.example.com.', disabled: false }] },
      { name: 'example.com.', type: 'NS', ttl: 300, records: [{ content: 'ns1.example.net.', disabled: false }] },
      { name: 'sip-admin.example.com.', type: 'TXT', ttl: 300, records: [{ content: '"x"', disabled: false }] },
      { name: 'www.example.com.', type: 'A', ttl: 300, records: [{ content: '1.1.1.1', disabled: false }] },
    ];
    pdns.rrsets = [...foreign.map((r) => ({ ...r })), { name: 'sip-admin.example.com.', type: 'A', ttl: 300, records: [{ content: '9.9.9.9', disabled: false }] }];
    svc = new DnsProviderService(db, new SecretVault(db, parseKeyring(generateKeyringJson())), audit, domains, () => new Date('2026-01-01T00:00:00Z'), {
      transports: { powerdns: () => pdns.handler },
      localIps: ['10.9.9.9'],
    });
  }, 240_000);
  afterEach(async () => db.close());

  const configure = () => svc.update({ provider: 'powerdns', baseUrl: 'https://pdns.example.net:8081', token: KEY }, 'owner');

  it('needs a base URL, plans, applies REPLACE on role names only, and keeps foreign rrsets', async () => {
    await expect(svc.update({ provider: 'powerdns', token: KEY }, 'owner')).rejects.toMatchObject({ code: 'invalid_config' });
    await configure();
    expect(await svc.test('owner')).toMatchObject({ ok: true });
    const plan = await svc.plan();
    expect(plan.hosts.map((h) => [h.role, h.action])).toEqual([['sip-admin', 'update'], ['sip-api', 'create']]);
    const res = await svc.apply(plan.hash, 'owner');
    expect(res).toMatchObject({ changed: 2, failed: 0 });
    const patches = pdns.log.filter((l) => l.method === 'PATCH');
    expect(patches).toHaveLength(2);
    for (const p of patches) {
      const rr = p.body!.rrsets;
      expect(rr).toHaveLength(1);
      expect(rr[0]).toMatchObject({ type: 'A', changetype: 'REPLACE' });
      expect(['sip-admin.example.com.', 'sip-api.example.com.']).toContain(rr[0]!.name);
      expect(p.key).toBe(KEY);
    }
    for (const f of foreign) expect(pdns.rrsets).toContainEqual(f);
    expect(pdns.rrsets.find((r) => r.name === 'sip-api.example.com.')!.records).toEqual([{ content: IP, disabled: false }]);
    expect((await svc.plan()).hosts.every((h) => h.action === 'none')).toBe(true);
  });

  it('refuses a stale plan and never leaks the API key', async () => {
    await configure();
    const plan = await svc.plan();
    pdns.rrsets.push({ name: 'sip-api.example.com.', type: 'A', ttl: 60, records: [{ content: '5.5.5.5', disabled: false }] });
    await expect(svc.apply(plan.hash, 'owner')).rejects.toMatchObject({ code: 'stale_plan' });
    expect(pdns.log.filter((l) => l.method === 'PATCH')).toHaveLength(0);
    const all = JSON.stringify([await svc.view(), plan, await db.col('audit_logs').find({}).toArray(), await db.col('server_settings').find({}).toArray()]);
    expect(all).not.toContain(KEY);
  });

  it('refuses unsafe base URLs when saving', async () => {
    for (const bad of ['http://127.0.0.1:8082', 'http://127.0.0.1', 'http://127.0.0.2:8081', 'http://localhost:8081', 'http://[::1]:8081', 'http://0.0.0.0:8081', 'http://127.0.0.1:8081/api', 'http://127.0.0.1:8081/?x=1', 'http://user@127.0.0.1:8081', 'https://127.0.0.1:8081', 'https://127.0.0.1', 'https://169.254.169.254', 'http://pdns.example.net:8081', 'ftp://x.example.net', 'https://user:pw@pdns.example.net', 'https://pdns.example.net/api', 'https://[::1]:8081', 'https://localhost', 'https://pdns', 'http://10.9.9.9:8081', 'https://0.0.0.0', 'http://8.8.8.8:8081', 'https://pdns.example.net:22']) {
      await expect(svc.update({ provider: 'powerdns', baseUrl: bad, token: KEY }, 'owner')).rejects.toMatchObject({ code: 'unsafe_url' });
    }
    expect((await svc.view()).provider).toBe('manual');
    await expect(svc.update({ provider: 'powerdns', baseUrl: 'http://10.0.0.5:8081', token: KEY }, 'owner')).resolves.toMatchObject({ provider: 'powerdns', baseUrl: 'http://10.0.0.5:8081' });
    await expect(svc.update({ provider: 'powerdns', baseUrl: 'https://203.0.114.7', token: KEY }, 'owner')).resolves.toMatchObject({ baseUrl: 'https://203.0.114.7' });
  });

  it('the service saves the local PowerDNS and rebuilds the same pinned origin on use', async () => {
    await expect(svc.update({ provider: 'powerdns', baseUrl: 'http://127.0.0.1:8081', token: KEY }, 'owner')).resolves.toMatchObject({ provider: 'powerdns', baseUrl: 'http://127.0.0.1:8081' });
    await expect(svc.update({ provider: 'powerdns', baseUrl: 'http://127.0.0.1:9000', token: KEY }, 'owner')).rejects.toMatchObject({ code: 'unsafe_url' });
  });
});

describe('PowerDNS URL policy and transport', () => {
  it('classifies addresses', () => {
    expect(classifyAddress('127.0.0.1', [])).toBe('forbidden');
    expect(classifyAddress('169.254.169.254', [])).toBe('forbidden');
    expect(classifyAddress('10.1.2.3', [])).toBe('management');
    expect(classifyAddress('100.64.0.9', [])).toBe('management');
    expect(classifyAddress('10.1.2.3', ['10.1.2.3'])).toBe('forbidden');
    expect(classifyAddress('93.184.216.34', [])).toBe('public');
    expect(validatePowerDnsUrl('https://pdns.example.net', []).origin).toBe('https://pdns.example.net');
  });

  it('PowerDNS on this same server: exactly http://127.0.0.1:8081 is accepted, nothing else on loopback', async () => {
    const v = validatePowerDnsUrl('http://127.0.0.1:8081', ['127.0.0.1']);
    expect(v).toMatchObject({ origin: 'http://127.0.0.1:8081', hostname: '127.0.0.1', port: 8081, secure: false, local: true });
    expect(validatePowerDnsUrl('  http://127.0.0.1:8081/ ', []).origin).toBe('http://127.0.0.1:8081');
    for (const bad of ['http://127.0.0.1:8082', 'http://127.0.0.1:80', 'http://127.1:8081x', 'http://127.0.0.2:8081', 'http://localhost:8081', 'http://[::1]:8081', 'https://127.0.0.1:8081', 'http://127.0.0.1:8081/api/v1']) {
      expect(() => validatePowerDnsUrl(bad, [])).toThrow(/./);
    }
    expect(validatePowerDnsUrl('https://pdns.example.net', []).local).toBeUndefined();
  });

  it('the local PowerDNS transport dials only 127.0.0.1:8081 and only when it was validated as local', async () => {
    const spec = (url: string) => ({ method: 'GET' as const, url, headers: {} });
    // Not validated as local: loopback stays refused, even on port 8081.
    await expect(createTransport({ allowHost: '127.0.0.1', allowPort: 8081, secure: false, allowManagement: true })(spec('http://127.0.0.1:8081/'))).rejects.toThrow(/not allowed/);
    // Validated as local, other port or host: refused.
    const t = (host: string, port: number) => createTransport({ allowHost: host, allowPort: port, secure: false, allowManagement: true, allowLocalPowerDns: true });
    await expect(t('127.0.0.1', 8082)(spec('http://127.0.0.1:8082/'))).rejects.toThrow(/not allowed/);
    await expect(t('127.0.0.2', 8081)(spec('http://127.0.0.2:8081/'))).rejects.toThrow(/not allowed/);
    await expect(t('127.0.0.1', 8081)(spec('http://127.0.0.1:8082/'))).rejects.toThrow(/not the configured/);
    await expect(t('127.0.0.1', 8081)(spec('http://localhost:8081/'))).rejects.toThrow(/not the configured/);
    // The allowed target is actually dialled: the error (if any) is a connection error, not a policy refusal.
    const r = await t('127.0.0.1', 8081)(spec('http://127.0.0.1:8081/')).then(() => null, (e: Error) => e);
    if (r) expect(r.message).not.toMatch(/not allowed|not the configured/);
  });

  describe('real transport against a local server', () => {
    let server: Server;
    let port: number;
    beforeAll(async () => {
      server = createServer((req, res) => {
        if (req.url === '/redir') {
          res.writeHead(302, { Location: 'http://127.0.0.1:1/' });
          return res.end();
        }
        if (req.url === '/big') return res.end('x'.repeat(5000));
        res.end('{"ok":true}');
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      port = (server.address() as { port: number }).port;
    });
    afterAll(() => new Promise<void>((r) => server.close(() => r())));

    const t = (testing: { allowLoopback?: boolean; maxBody?: number } = { allowLoopback: true }) => createTransport({ allowHost: '127.0.0.1', allowPort: port, secure: false, allowManagement: true, testing });

    it('does not follow redirects', async () => {
      expect(await t()({ method: 'GET', url: `http://127.0.0.1:${port}/redir`, headers: {} })).toMatchObject({ status: 302 });
    });
    it('cuts oversized responses', async () => {
      await expect(t({ allowLoopback: true, maxBody: 1000 })({ method: 'GET', url: `http://127.0.0.1:${port}/big`, headers: {} })).rejects.toThrow(/larger/);
    });
    it('dials only the configured host and port, and never loopback in production mode', async () => {
      await expect(t()({ method: 'GET', url: `http://127.0.0.1:${port + 1}/`, headers: {} })).rejects.toThrow(/not the configured/);
      await expect(t()({ method: 'GET', url: 'http://169.254.169.254/', headers: {} })).rejects.toThrow(/not the configured/);
      await expect(t({})({ method: 'GET', url: `http://127.0.0.1:${port}/`, headers: {} })).rejects.toThrow(/not allowed/);
    });
  });
});
