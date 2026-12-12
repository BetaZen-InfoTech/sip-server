import { OP_SCHEMAS, OP_NAMES, PAYLOAD_SCHEMAS, helperSteps } from '../../src/agent/ops';
import { canonicalSpec, specDigest } from '../../src/network/core/net-specs';

const ID = '123e4567-e89b-12d3-a456-426614174000';
const KEY = `${'A'.repeat(42)}A=`;
const fw = { v: 1, rules: [{ key: 'allow|udp|9|192.0.2.0/24|-', action: 'allow', proto: 'udp', port: '9', from: '192.0.2.0/24', iface: null }] };
const admin = { v: 1, mode: 'restricted', allow: ['198.51.100.0/24'] };
const wg = (over: Record<string, unknown> = {}, peerOver: Record<string, unknown> = {}) => ({
  v: 1,
  interfaces: [
    {
      name: 'wg-bzmgmt', enabled: true, address: '10.240.10.1/24', listenPort: 51820, mtu: null, carrierPorts: false, adminOverTunnel: true,
      peers: [{ publicKey: KEY, presharedKey: null, allowedIps: ['10.240.10.2/32'], endpoint: null, keepalive: 25, comment: ID, ...peerOver }],
      ...over,
    },
  ],
});
const params = (spec: unknown, over: Record<string, unknown> = {}) => ({ changeId: ID, kind: 'firewall', rollbackSeconds: 300, sha256: specDigest(spec), requesterIp: '203.0.113.9', ...over });

describe('Phase 5 agent operations', () => {
  it('are registered in the operation list', () => {
    for (const op of ['net.discover', 'net.route_get', 'net.ping', 'firewall.inspect', 'vpn.status', 'net.stage', 'net.confirm', 'net.rollback']) expect(OP_NAMES).toContain(op);
    expect(PAYLOAD_SCHEMAS['net.stage']).toBeDefined();
  });

  it('maps read-only operations 1:1 to fixed helper arguments', () => {
    expect(helperSteps('net.discover', {})).toEqual([{ argv: ['net-discover'] }]);
    expect(helperSteps('firewall.inspect', {})).toEqual([{ argv: ['fw-inspect'] }]);
    expect(helperSteps('vpn.status', {})).toEqual([{ argv: ['vpn-status'] }]);
    expect(helperSteps('net.route_get', { reqId: ID, ip: '203.0.113.5' })).toEqual([{ argv: ['net-route-get', ID, '203.0.113.5'] }]);
    expect(helperSteps('net.ping', { reqId: ID, ip: '203.0.113.5', count: 3 })).toEqual([{ argv: ['net-ping', ID, '203.0.113.5', '3'] }]);
    expect(helperSteps('net.confirm', { changeId: ID })).toEqual([{ argv: ['net-confirm', ID] }]);
    expect(helperSteps('net.rollback', { changeId: ID })).toEqual([{ argv: ['net-rollback', ID] }]);
  });

  it('rejects unknown, missing and shell-looking parameters (strict schemas)', () => {
    expect(() => helperSteps('net.discover', { extra: 1 })).toThrow();
    expect(() => helperSteps('net.route_get', { reqId: ID, ip: '203.0.113.5; rm -rf /' })).toThrow();
    expect(() => helperSteps('net.route_get', { reqId: 'x', ip: '203.0.113.5' })).toThrow();
    expect(() => helperSteps('net.ping', { reqId: ID, ip: '203.0.113.5', count: 9 })).toThrow();
    expect(() => helperSteps('net.ping', { reqId: ID, ip: '999.1.1.1', count: 1 })).toThrow();
    expect(() => helperSteps('net.confirm', { changeId: '../etc' })).toThrow();
    expect(OP_SCHEMAS['net.stage'].safeParse({ ...params(fw), extra: true }).success).toBe(false);
  });

  it('net.stage sends only the canonical spec on stdin, with the digest in argv', () => {
    const steps = helperSteps('net.stage', params(fw), { spec: fw });
    expect(steps).toHaveLength(1);
    expect(steps[0]!.argv).toEqual(['net-stage', ID, 'firewall', '300', specDigest(fw), '203.0.113.9']);
    expect(steps[0]!.stdin).toBe(`${canonicalSpec(fw)}\n`);
    expect(JSON.stringify(steps[0]!.argv)).not.toContain('allow');
    expect(helperSteps('net.stage', params(admin, { kind: 'admin_access', requesterIp: null }), { spec: admin })[0]!.argv[5]).toBe('-');
  });

  it('net.stage refuses a payload that does not match its digest or schema', () => {
    expect(() => helperSteps('net.stage', params(fw), { spec: { ...fw, rules: [] } })).toThrow(/hash/);
    expect(() => helperSteps('net.stage', params(fw), { spec: fw, other: 1 })).toThrow();
    expect(() => helperSteps('net.stage', params(fw))).toThrow();
    const bad = { v: 1, rules: [{ key: 'k1k', action: 'deny', proto: 'tcp', port: '22', from: 'any', iface: null }] };
    expect(() => helperSteps('net.stage', params(bad), { spec: bad })).toThrow();
    // key-order differences do not change the digest
    const reordered = { rules: fw.rules.map((r) => ({ iface: null, from: r.from, port: r.port, proto: r.proto, action: r.action, key: r.key })), v: 1 };
    expect(specDigest(reordered)).toBe(specDigest(fw));
  });

  it('the rollback window is 60-1800 s, and 0 only for WireGuard', () => {
    expect(OP_SCHEMAS['net.stage'].safeParse(params(fw, { rollbackSeconds: 59 })).success).toBe(false);
    expect(OP_SCHEMAS['net.stage'].safeParse(params(fw, { rollbackSeconds: 1801 })).success).toBe(false);
    expect(OP_SCHEMAS['net.stage'].safeParse(params(fw, { rollbackSeconds: 0 })).success).toBe(false);
    expect(OP_SCHEMAS['net.stage'].safeParse(params(fw, { rollbackSeconds: 60 })).success).toBe(true);
    const w = wg();
    expect(OP_SCHEMAS['net.stage'].safeParse(params(w, { kind: 'wireguard', rollbackSeconds: 0 })).success).toBe(true);
    expect(helperSteps('net.stage', params(w, { kind: 'wireguard', rollbackSeconds: 0 }), { spec: w })[0]!.argv[3]).toBe('0');
    expect(OP_SCHEMAS['net.stage'].safeParse(params(admin, { kind: 'admin_access', rollbackSeconds: 0 })).success).toBe(false);
  });

  it('validates WireGuard specs: keys, default routes, reserved ports', () => {
    const go = (spec: unknown) => () => helperSteps('net.stage', params(spec, { kind: 'wireguard', rollbackSeconds: 300 }), { spec });
    expect(go(wg())).not.toThrow();
    expect(go(wg({}, { publicKey: 'short' }))).toThrow();
    expect(go(wg({}, { allowedIps: ['0.0.0.0/0'] }))).toThrow();
    expect(go(wg({}, { allowedIps: ['10.0.0.0/7'] }))).toThrow();
    expect(go(wg({}, { allowedIps: ['10.240.10.2/24'] }))).toThrow();
    expect(go(wg({}, { endpoint: 'bad endpoint' }))).toThrow();
    expect(go(wg({}, { endpoint: 'vpn.example.com:51820' }))).not.toThrow();
    expect(go(wg({}, { keepalive: 500 }))).toThrow();
    for (const port of [5060, 5071, 5079, 10000, 15000, 3478, 27017, 80, 70000]) expect(go(wg({ listenPort: port }))).toThrow();
    expect(go(wg({ listenPort: 51830 }))).not.toThrow();
    expect(go(wg({ mtu: 1000 }))).toThrow();
    expect(go(wg({ carrierPorts: true }))).toThrow();
  });

  it('validates firewall specs: deny needs a source, ports must be sane', () => {
    const go = (rules: unknown[]) => () => helperSteps('net.stage', params({ v: 1, rules }, { kind: 'firewall' }), { spec: { v: 1, rules } });
    const r = (o: Record<string, unknown>) => ({ key: `k-${JSON.stringify(o)}`.slice(0, 100), action: 'allow', proto: 'tcp', port: '443', from: 'any', iface: null, ...o });
    expect(go([r({})])).not.toThrow();
    expect(go([r({ action: 'deny' })])).toThrow();
    expect(go([r({ port: '0' })])).toThrow();
    expect(go([r({ port: '2000:1000' })])).toThrow();
    expect(go([r({ port: '70000' })])).toThrow();
    expect(go([r({ port: '80', proto: 'any' })])).toThrow();
    expect(go([r({ from: '10.0.0.1/24' })])).toThrow();
    expect(go([r({ iface: 'eth0' })])).toThrow();
    expect(go([r({}), r({})])).toThrow();
  });
});
