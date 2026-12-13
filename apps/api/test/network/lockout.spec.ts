import { allowedCovering, requesterTunnelPeer, routeReplacements, specKeepsRequesterPath } from '../../src/network/core/lockout';
import type { WgStatus } from '../../src/network/contracts';

const KEY = `${'A'.repeat(42)}A=`;
const OTHER = `${'B'.repeat(42)}A=`;
const status = (endpoint: string | null): WgStatus => ({
  at: '2026-01-01T00:00:00Z',
  interfaces: [
    { name: 'wg-bzmgmt', up: true, publicKey: null, listenPort: 51820, peers: [{ publicKey: KEY, endpoint, allowedIps: ['10.240.10.2/32'], latestHandshake: 1, rxBytes: 1, txBytes: 1, keepalive: 25 }] },
  ],
});
const spec = (o: { enabled?: boolean; key?: string; allowed?: string[] }) => ({
  interfaces: [{ name: 'wg-bzmgmt', enabled: o.enabled ?? true, peers: [{ publicKey: o.key ?? KEY, allowedIps: o.allowed ?? ['10.240.10.2/32'] }] }],
});

describe('requesterTunnelPeer', () => {
  it('finds the peer owning the tunnel address and its outer address', () => {
    expect(requesterTunnelPeer('10.240.10.2', status('198.51.100.7:40000'))).toEqual({ ifname: 'wg-bzmgmt', publicKey: KEY, outerIp: '198.51.100.7' });
  });
  it('has no outer address without an IPv4 endpoint', () => {
    expect(requesterTunnelPeer('10.240.10.2', status(null))?.outerIp).toBeNull();
    expect(requesterTunnelPeer('10.240.10.2', status('[2001:db8::1]:51820'))?.outerIp).toBeNull();
  });
  it('is null for a public requester, no requester or no status', () => {
    expect(requesterTunnelPeer('203.0.113.9', status('198.51.100.7:40000'))).toBeNull();
    expect(requesterTunnelPeer(null, status(null))).toBeNull();
    expect(requesterTunnelPeer('10.240.10.2', null)).toBeNull();
  });
});

describe('specKeepsRequesterPath', () => {
  const peer = { ifname: 'wg-bzmgmt', publicKey: KEY, outerIp: '198.51.100.7' };
  it('is true while the same peer on an enabled interface still routes the requester address', () => {
    expect(specKeepsRequesterPath(spec({}), peer, '10.240.10.2')).toBe(true);
    expect(specKeepsRequesterPath(spec({ allowed: ['10.240.10.0/24'] }), peer, '10.240.10.2')).toBe(true);
  });
  it('is false when the peer is removed, the interface is disabled or the route no longer covers the address', () => {
    expect(specKeepsRequesterPath(spec({ key: OTHER }), peer, '10.240.10.2')).toBe(false);
    expect(specKeepsRequesterPath(spec({ enabled: false }), peer, '10.240.10.2')).toBe(false);
    expect(specKeepsRequesterPath(spec({ allowed: ['10.240.10.9/32'] }), peer, '10.240.10.2')).toBe(false);
    expect(specKeepsRequesterPath(null, peer, '10.240.10.2')).toBe(false);
  });
});

describe('allowedCovering', () => {
  it('lists the allowed networks that contain the address the tunnel comes from', () => {
    expect(allowedCovering(spec({ allowed: ['10.240.10.2/32', '198.51.100.0/24'] }), '198.51.100.7')).toEqual(['198.51.100.0/24']);
    expect(allowedCovering(spec({ allowed: ['10.240.10.2/32'] }), '198.51.100.7')).toEqual([]);
    expect(allowedCovering(spec({ enabled: false, allowed: ['198.51.100.0/24'] }), '198.51.100.7')).toEqual([]);
  });
});

describe('routeReplacements', () => {
  const routes = [
    { dst: 'default', dev: 'eth0', gateway: '203.0.113.1', table: 'main', protocol: 'static' },
    { dst: '198.18.0.0/15', dev: 'eth1', gateway: '10.9.9.1', table: 'main', protocol: 'static' },
    { dst: '192.0.2.5', dev: 'eth0', gateway: null, table: 'main', protocol: 'kernel' },
    { dst: '10.240.10.0/24', dev: 'wg-bzmgmt', gateway: null, table: 'main', protocol: 'kernel' },
    { dst: '172.20.0.0/16', dev: 'eth2', gateway: null, table: 'local', protocol: 'kernel' },
  ] as never;
  it('reports an allowed network that equals an existing non-WireGuard route', () => {
    const r = routeReplacements(spec({ allowed: ['10.240.10.2/32', '198.18.0.0/15', '192.0.2.5/32'] }), routes);
    expect(r).toEqual([
      { cidr: '198.18.0.0/15', dev: 'eth1', gateway: '10.9.9.1' },
      { cidr: '192.0.2.5/32', dev: 'eth0', gateway: null },
    ]);
  });
  it('ignores WireGuard routes, other tables, disabled interfaces and networks without a route', () => {
    expect(routeReplacements(spec({ allowed: ['10.240.10.0/24', '172.20.0.0/16', '100.64.0.0/10'] }), routes)).toEqual([]);
    expect(routeReplacements(spec({ enabled: false, allowed: ['198.18.0.0/15'] }), routes)).toEqual([]);
    expect(routeReplacements(spec({ allowed: ['198.18.0.0/15'] }), undefined)).toEqual([]);
    expect(routeReplacements(null, routes)).toEqual([]);
  });
});
