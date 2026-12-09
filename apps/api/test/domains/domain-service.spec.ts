import type { DnsTransport } from '../../src/domains/dns-check';
import { DomainService } from '../../src/domains/domain.service';
import { interfacePublicIpv4 } from '../../src/domains/public-ip';
import { AuditLog } from '../../src/security/audit-log';
import { createTestStore, type TestStore } from '../support/mongo-db';

const IP = '93.184.216.34'; // any public address (sslip.io echoes it back)

function dnsWith(records: Record<string, string>): DnsTransport {
  return {
    async query(_server, name, type) {
      if (type === 'NS') throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' });
      if (type === 'AAAA') throw Object.assign(new Error('nodata'), { code: 'ENODATA' });
      const ip = records[name];
      if (!ip) throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' });
      return [ip];
    },
  };
}

describe('DomainService', () => {
  let db: TestStore;
  let audit: AuditLog;
  let records: Record<string, string>;
  let svc: DomainService;

  beforeEach(async () => {
    db = await createTestStore();
    audit = new AuditLog(db, () => new Date());
    records = {};
    svc = new DomainService(db, audit, () => new Date(), dnsWith(records), { resolvers: [{ name: 'R1', ip: '1.1.1.1' }], interfaceIps: () => [IP] });
  });
  afterEach(async () => db.close());

  it('starts unconfigured, with every role listed and the detected public IP', async () => {
    const o = await svc.overview();
    expect(o.baseDomain).toBeNull();
    expect(o.publicIpv4).toEqual({ detected: [IP], override: null, effective: IP });
    expect(o.hosts.map((h) => h.role)).toEqual(['sip-admin', 'sip-api', 'sip', 'sip-meta', 'rtc', 'turn', 'sip-events', 'sip-media']);
    await expect(svc.verify('owner')).rejects.toMatchObject({ code: 'not_configured' });
  });

  it('saves the base domain, derives hostnames, verifies DNS for real answers and audits it', async () => {
    const o = await svc.update({ baseDomain: 'Example.COM' }, 'owner');
    expect(o.baseDomain).toBe('example.com');
    const admin = o.hosts.find((h) => h.role === 'sip-admin')!;
    expect(admin).toMatchObject({ fqdn: 'sip-admin.example.com', enabled: true, dnsStatus: 'unknown' });
    expect(o.hosts.find((h) => h.role === 'turn')!.enabled).toBe(false);

    records['sip-admin.example.com'] = IP;
    records['sip-api.example.com'] = '104.18.2.2'; // proxied (orange cloud)
    const r = await svc.verify('owner');
    expect(Object.fromEntries(r.results.map((x) => [x.role, x.status]))).toEqual({ 'sip-admin': 'ok', 'sip-api': 'proxied' });

    const after = await svc.overview();
    expect(after.hosts.find((h) => h.role === 'sip-admin')!.dnsStatus).toBe('ok');
    expect(after.lastCheckedAt).not.toBeNull();
    expect((await svc.verifiedHosts()).map((h) => h.fqdn)).toEqual(['sip-admin.example.com']);

    const actions = (await db.col('audit_logs').find({}).toArray()).map((a) => a.action);
    expect(actions).toEqual(['domains.updated', 'domains.dns_verified']);
    expect((await audit.verifyChain()).ok).toBe(true);
  });

  it('custom hostnames survive a base-domain change; default ones follow it; status resets on change', async () => {
    await svc.update({ baseDomain: 'example.com', hosts: { 'sip-meta': { fqdn: 'wa-calls.example.org', enabled: true } } }, 'owner');
    records['sip-admin.example.com'] = IP;
    await svc.verify('owner');
    const o = await svc.update({ baseDomain: 'example.net' }, 'owner');
    expect(o.hosts.find((h) => h.role === 'sip-admin')).toMatchObject({ fqdn: 'sip-admin.example.net', dnsStatus: 'unknown' });
    expect(o.hosts.find((h) => h.role === 'sip-meta')).toMatchObject({ fqdn: 'wa-calls.example.org', enabled: true });
  });

  it('certificate readiness is stored; changing the server address resets every verdict', async () => {
    await svc.update({ baseDomain: 'example.com' }, 'owner');
    records['sip-admin.example.com'] = IP;
    records['sip-api.example.com'] = IP;
    await svc.verify('owner');
    let o = await svc.overview();
    expect(o.hosts.filter((h) => h.enabled).map((h) => [h.role, h.dnsStatus, h.certReady])).toEqual([
      ['sip-admin', 'ok', true],
      ['sip-api', 'ok', true],
    ]);
    // Same domain, new public IP: the earlier "ok" no longer says anything about this address.
    o = await svc.update({ baseDomain: 'example.com', publicIpv4: '93.184.216.40' }, 'owner');
    expect(o.hosts.filter((h) => h.enabled).map((h) => [h.dnsStatus, h.certReady])).toEqual([
      ['unknown', false],
      ['unknown', false],
    ]);
    expect(await svc.verifiedHosts()).toEqual([]);
    // Saving again with the same address keeps the verdicts.
    await svc.update({ baseDomain: 'example.com', publicIpv4: '93.184.216.40' }, 'owner');
    records['sip-admin.example.com'] = '93.184.216.40';
    await svc.verify('owner');
    await svc.update({ baseDomain: 'example.com', publicIpv4: '93.184.216.40' }, 'owner');
    expect((await svc.verifiedHosts()).map((h) => h.role)).toEqual(['sip-admin']);
  });

  it('a host stored before cert_ready existed is ready only when fully verified', async () => {
    await svc.update({ baseDomain: 'example.com' }, 'owner');
    await db.col<{ _id: string }>('domain_hosts').updateOne({ _id: 'sip-admin' }, { $set: { dns_status: 'ok' }, $unset: { cert_ready: '' } });
    await db.col<{ _id: string }>('domain_hosts').updateOne({ _id: 'sip-api' }, { $set: { dns_status: 'partial' }, $unset: { cert_ready: '' } });
    expect((await svc.verifiedHosts()).map((h) => h.role)).toEqual(['sip-admin']);
  });

  it('rejects invalid input: bad domain, private IP override, duplicate hostnames', async () => {
    await expect(svc.update({ baseDomain: 'not a domain' }, 'o')).rejects.toMatchObject({ code: 'invalid_domain' });
    await expect(svc.update({ baseDomain: 'example.com', publicIpv4: '192.168.1.10' }, 'o')).rejects.toMatchObject({ code: 'invalid_ip' });
    await expect(svc.update({ baseDomain: 'example.com', hosts: { sip: { fqdn: 'sip-admin.example.com' } } }, 'o')).rejects.toMatchObject({ code: 'duplicate_fqdn' });
  });

  it('still answers when the sandbox refuses interface listing, using the resolver fallback', async () => {
    // Real failure seen on the server: systemd RestrictAddressFamilies without AF_NETLINK makes
    // os.networkInterfaces() throw "uv_interface_addresses returned Unknown system error 97".
    const sandboxError = () => {
      throw Object.assign(new Error('A system error occurred: uv_interface_addresses returned Unknown system error 97'), { code: 'ERR_SYSTEM_ERROR' });
    };
    records['myip.opendns.com'] = IP;
    const sandboxed = new DomainService(db, audit, () => new Date(), dnsWith(records), { interfaceIps: sandboxError });
    const o = await sandboxed.overview();
    expect(o.publicIpv4).toEqual({ detected: [IP], override: null, effective: IP });
    expect(interfacePublicIpv4(sandboxError)).toEqual([]);

    // Neither source available: no 500, the owner is asked to enter the IP.
    const offline = new DomainService(db, audit, () => new Date(), dnsWith({}), { interfaceIps: sandboxError });
    expect((await offline.overview()).publicIpv4).toEqual({ detected: [], override: null, effective: null });
  });

  it('an IP override is used for checks and the zone export, and can be cleared', async () => {
    await svc.update({ baseDomain: 'example.com', publicIpv4: '203.0.114.10' }, 'owner');
    expect((await svc.publicIpv4()).effective).toBe('203.0.114.10');
    const zone = await svc.zoneExport('bind');
    expect(zone.body).toContain('sip-admin.example.com.');
    expect(zone.body).toMatch(/300 {2}IN {2}A {2}203\.0\.114\.10/);
    const csv = await svc.zoneExport('csv');
    expect(csv.body.split('\n')[0]).toBe('name,type,value,ttl,proxied');
    const json = JSON.parse((await svc.zoneExport('json')).body);
    expect(json.records[0]).toMatchObject({ name: 'sip-admin.example.com', type: 'A', value: '203.0.114.10', proxied: false });
    await svc.update({ baseDomain: 'example.com', publicIpv4: null }, 'owner');
    expect((await svc.publicIpv4()).effective).toBe(IP);
  });
});
