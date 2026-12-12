import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyDiscovery, DiscoveryFile } from '../../src/network/core/classify';
import { makeNetHarness, type NetHarness } from '../support/net-harness';

const fixture = () => JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'network', 'discovery-basic.json'), 'utf8')) as Record<string, unknown>;

describe('discovery classification', () => {
  const { base, observed } = classifyDiscovery(DiscoveryFile.parse(fixture()));

  it('classifies interfaces, the default route and the SSH interface', () => {
    const byName = Object.fromEntries(base.interfaces.map((i) => [i.ifname, i]));
    expect(byName.lo!.kind).toBe('loopback');
    expect(byName.eth0).toMatchObject({ kind: 'physical', isDefaultRoute: true, carriesSsh: true, mtu: 1500, state: 'UP' });
    expect(byName.docker0!.kind).toBe('docker');
    expect(byName['wg-bzmgmt']!.kind).toBe('wireguard');
    expect(byName.wg0!.kind).toBe('wireguard');
    expect(base.defaultRoute).toEqual({ dev: 'eth0', gateway: '198.51.100.1' });
    expect(base.ssh).toEqual({ ports: [22], clients: ['203.0.113.77'] });
    expect(base.resolvers).toEqual(['127.0.0.53', '1.1.1.1']);
    expect(base.cloudInit).toEqual({ present: true, netplanFiles: ['50-cloud-init.yaml'] });
  });

  it('separates public, private and VPN addresses and the advertised addresses', () => {
    const kinds = Object.fromEntries(base.interfaceAddresses.map((a) => [`${a.ifname}:${a.address}`, a.kind]));
    expect(kinds['eth0:198.51.100.10']).toBe('public');
    expect(kinds['docker0:172.17.0.1']).toBe('private');
    expect(kinds['lo:127.0.0.1']).toBe('loopback');
    expect(base.vpnAddresses).toEqual([{ ifname: 'wg-bzmgmt', address: '10.240.10.1', prefix: 24 }]);
    expect(base.ipv6Global).toEqual(['2001:db8::10']);
    expect(base.providerPublicIp).toEqual({ value: '198.51.100.10', source: 'interface' });
    expect(base.advertisedSip.value).toBe('198.51.100.10');
    expect(base.dockerNetworks).toEqual(['172.17.0.0/16']);
  });

  it('lists observed networks without our own VPN interfaces and loopback', () => {
    expect(observed.map((o) => o.cidr).sort()).toEqual(['10.8.0.0/24', '172.17.0.0/16', '198.51.100.0/24']);
  });

  it('parses sockets and warns about never-public ports, IPv6, cloud-init and the SSH client', () => {
    const redis = base.sockets.find((s) => s.port === 6379)!;
    expect(redis).toMatchObject({ proto: 'tcp', exposure: 'all', process: 'redis-server' });
    expect(base.sockets.find((s) => s.port === 27017)!.exposure).toBe('loopback');
    expect(base.sockets.find((s) => s.port === 5353)).toMatchObject({ proto: 'udp', exposure: 'all' });
    const w = base.warnings.join('\n');
    expect(w).toMatch(/Port 6379\/tcp \(redis-server\)/);
    expect(w).not.toMatch(/Port 27017/);
    expect(w).not.toMatch(/Port 8088/);
    expect(w).toMatch(/global IPv6/);
    expect(w).toMatch(/cloud-init/);
    expect(w).not.toMatch(/No established SSH session/);
  });

  it('warns when no SSH session is visible and when the default route is a bz tunnel', () => {
    const f = fixture();
    (f.ssh as { clients: string[] }).clients = [];
    (f.defaultRoute as { dev: string }[])[0]!.dev = 'wg-bzmgmt';
    const w = classifyDiscovery(DiscoveryFile.parse(f)).base.warnings.join('\n');
    expect(w).toMatch(/No established SSH session/);
    expect(w).toMatch(/default route goes through wg-bzmgmt/);
  });

  it('rejects malformed input files', () => {
    expect(() => DiscoveryFile.parse({ ...fixture(), v: 2 })).toThrow();
    expect(() => DiscoveryFile.parse({ ...fixture(), addr: 'x' })).toThrow();
    expect(() => DiscoveryFile.parse({ ...fixture(), socketsRaw: Array(501).fill('x') })).toThrow();
  });
});

describe('discovery service', () => {
  let h: NetHarness;
  beforeEach(async () => (h = await makeNetHarness()));
  afterEach(async () => h.close());

  it('start runs net.discover; the commit hook stores the snapshot and the observed networks', async () => {
    h.writeJson('discovery.json', fixture());
    const { jobId } = await h.discovery.start(h.actor());
    expect(h.jobs[0]).toMatchObject({ op: 'net.discover', params: {}, id: jobId });
    expect(await h.discovery.latest()).toBeNull();
    await h.discovery.commit({ _id: jobId, requested_by: 'owner-1' } as never);
    const latest = (await h.discovery.latest())!;
    expect(latest.data.defaultRoute!.dev).toBe('eth0');
    expect(latest.at).toBe('2026-12-12T10:00:00.000Z');
    expect((await h.planner.list({ purpose: 'observed' })).map((a) => a.cidr).sort()).toEqual(['10.8.0.0/24', '172.17.0.0/16', '198.51.100.0/24']);
    // a second run replaces the observed facts instead of duplicating them
    await h.discovery.commit({ _id: jobId, requested_by: 'owner-1' } as never);
    expect(await h.planner.list({ purpose: 'observed' })).toHaveLength(3);
  });

  it('classify overlays the owner public IP, the NAT probe (cached), carriers and advertised media', async () => {
    h.writeJson('discovery.json', fixture());
    await h.discovery.commit({ _id: 'j1', requested_by: 'owner-1' } as never);
    h.nat.ip = '198.51.100.99';
    h.discovery.useCarrierInfo(async () => [{ handoffId: 'h1', operator: 'jio', label: 'JIO', customerIp: '203.0.113.5', signalling: ['203.0.113.0/28'], media: ['203.0.113.0/28'], transport: { bind: '10.240.20.1:5071', name: 'transport-carrier-jio' }, active: true }]);
    const c = (await h.discovery.classify())!;
    expect(c.natEgressIp).toMatchObject({ value: '198.51.100.99', matchesInterface: false, error: null });
    expect(c.warnings.join('\n')).toMatch(/differs from the public address/);
    expect(c.carriers).toHaveLength(1);
    h.nat.ip = '198.51.100.10';
    expect((await h.discovery.classify())!.natEgressIp.value).toBe('198.51.100.99'); // cached 10 minutes
    h.clock.now = new Date(h.clock.now.getTime() + 11 * 60_000);
    expect((await h.discovery.classify())!.natEgressIp).toMatchObject({ value: '198.51.100.10', matchesInterface: true });
  });

  it('route lookup and ping read the helper result of this request only', async () => {
    h.onStart = (j) => {
      if (j.op === 'net.route_get') h.writeJson('route-get.json', { reqId: j.params.reqId, ip: j.params.ip, result: { dst: '203.0.113.5', gateway: '10.240.20.2', dev: 'wg-bzoffice', prefsrc: '10.240.20.1' } });
      if (j.op === 'net.ping') h.writeJson('ping.json', { reqId: j.params.reqId, ip: j.params.ip, sent: 3, received: 2, rttAvgMs: 12.5 });
    };
    expect(await h.discovery.routeLookup('203.0.113.5', h.actor())).toMatchObject({ dev: 'wg-bzoffice', gateway: '10.240.20.2', src: '10.240.20.1', viaWireguard: true });
    expect(await h.discovery.ping('203.0.113.5', 3, h.actor())).toEqual({ ip: '203.0.113.5', sent: 3, received: 2, rttAvgMs: 12.5 });
    // a stale file from another request is never returned
    h.onStart = () => undefined;
    await expect(h.discovery.routeLookup('203.0.113.6', h.actor())).rejects.toMatchObject({ code: 'agent_failed' });
  });

  it('refuses special and invalid probe targets and surfaces job failures', async () => {
    for (const ip of ['127.0.0.1', '224.0.0.1', '0.0.0.0', 'x.y', '10.0.0.256']) await expect(h.discovery.routeLookup(ip, h.actor())).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(h.discovery.ping('169.254.1.1', 2, h.actor())).rejects.toMatchObject({ code: 'validation_failed' });
    expect(h.jobs).toHaveLength(0);
    h.failOps.add('net.route_get');
    await expect(h.discovery.routeLookup('203.0.113.5', h.actor())).rejects.toMatchObject({ code: 'agent_failed' });
  });
});
