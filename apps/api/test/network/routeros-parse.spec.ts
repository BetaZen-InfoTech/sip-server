import { parseAddresses, parseBridgePorts, parseBridgeVlans, parseBridges, parseResource, parseRoutes, parseTerse, parseWgPeers, proposePorts, stripSecrets } from '../../src/network/routeros/parse-print';

const IFACES = `Flags: D - DYNAMIC; X - DISABLED; R - RUNNING; S - SLAVE
Columns: NAME, TYPE, MTU
 0  R  name=ether1 default-name=ether1 type=ether mtu=1500 mac-address=78:9A:18:00:00:01
 1  R  name=ether2 default-name=ether2 type=ether mtu=1500
 2     name=ether3 default-name=ether3 type=ether mtu=1500
 3 X    name="sfp-sfpplus1" type=ether mtu=1500
 4  R  name=bridge type=bridge mtu=1500
 5  R  name=vlan10-mgmt type=vlan mtu=1500
 6  R  name=wg-betazen type=wg mtu=1420`;

describe('RouterOS pasted output parsers', () => {
  it('reads terse rows, flags and quoted values', () => {
    const rows = parseTerse(IFACES);
    expect(rows).toHaveLength(7);
    expect(rows[0]!.name).toBe('ether1');
    expect(rows[0]!['.flags']).toBe('R');
    expect(rows[3]!.name).toBe('sfp-sfpplus1');
    expect(rows[3]!['.flags']).toBe('X');
  });

  it('joins rows wrapped by a narrow terminal', () => {
    const rows = parseTerse(' 0  R  name=ether1 type=ether\n    mtu=1500 l2mtu=1592\n 1  R  name=ether2 type=ether');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.mtu).toBe('1500');
  });

  it('proposes only physical ports', () => {
    const ports = proposePorts(IFACES);
    expect(ports.map((p) => p.name)).toEqual(['ether1', 'ether2', 'ether3', 'sfp-sfpplus1']);
    expect(ports.every((p) => p.role === 'unused')).toBe(true);
  });

  it('parses the resource print', () => {
    const r = parseResource('                   uptime: 3d1h\n                  version: 7.14.1 (stable)\n               board-name: CCR2004-16G-2S+\n        architecture-name: arm64');
    expect(r).toEqual({ version: '7.14.1', board: 'CCR2004-16G-2S+', architecture: 'arm64' });
  });

  it('parses bridge ports, VLAN tables with ranges, bridges, addresses and routes', () => {
    expect(parseBridgePorts(' 0 bridge=bridge interface=ether1 pvid=101 frame-types=admit-only-untagged-and-priority-tagged')).toEqual([{ bridge: 'bridge', interface: 'ether1', pvid: 101, frameTypes: 'admit-only-untagged-and-priority-tagged' }]);
    const v = parseBridgeVlans(' 0 bridge=bridge vlan-ids=10,20-22 tagged=bridge,sfp-sfpplus1 untagged=ether2');
    expect(v[0]!.ids).toEqual([10, 20, 21, 22]);
    expect(v[0]!.tagged).toEqual(['bridge', 'sfp-sfpplus1']);
    expect(parseBridges(' 0 R name=bridge vlan-filtering=yes')).toEqual([{ name: 'bridge', vlanFiltering: true }]);
    expect(parseAddresses(' 0 address=198.51.100.2/30 network=198.51.100.0 interface=vlan101-jio')).toEqual([{ address: '198.51.100.2/30', interface: 'vlan101-jio' }]);
    expect(parseRoutes(' 0 As dst-address=203.0.113.0/28 gateway=198.51.100.1 distance=1')[0]).toEqual({ dst: '203.0.113.0/28', gateway: '198.51.100.1' });
  });

  it('drops private and preshared keys before parsing and says so', () => {
    const text = ' 0 interface=wg-betazen public-key="AAAA" private-key="SECRETSECRET" preshared-key="PSKPSKPSK" allowed-address=10.240.20.1/32 endpoint-address=203.0.113.10 endpoint-port=51821';
    const s = stripSecrets(text);
    expect(s.text).not.toMatch(/SECRETSECRET|PSKPSKPSK|private-key|preshared-key/);
    expect(s.dropped).toBe(2);
    const w = parseWgPeers(text);
    expect(w.ignoredSecrets).toBe(2);
    expect(w.peers[0]).toMatchObject({ interface: 'wg-betazen', publicKey: 'AAAA', allowedAddress: ['10.240.20.1/32'], endpoint: '203.0.113.10:51821' });
    expect(JSON.stringify(w)).not.toMatch(/SECRET|PSKPSK/);
  });
});
