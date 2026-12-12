import { addressExposure, classifyListeners, DEFAULT_RTP_RANGE } from '../../src/server/exposure';

const ctx = { trunks: 0, endpoints: 0, turnEnabled: false, wireguard: false, rtpRange: DEFAULT_RTP_RANGE };
const l = (proto: 'tcp' | 'udp', address: string, port: number, process: string | null = null) => ({ proto, address, port, process });

describe('exposure classification', () => {
  it('classifies addresses', () => {
    expect(addressExposure('127.0.0.1')).toBe('loopback');
    expect(addressExposure('::1')).toBe('loopback');
    expect(addressExposure('10.1.2.3')).toBe('private');
    expect(addressExposure('172.20.0.1')).toBe('private');
    expect(addressExposure('172.32.0.1')).toBe('public');
    expect(addressExposure('0.0.0.0')).toBe('public');
    expect(addressExposure('203.0.113.9')).toBe('public');
  });

  it('flags public MongoDB and Redis as unexpected with a risk note', () => {
    const out = classifyListeners([l('tcp', '0.0.0.0', 27017, 'mongod'), l('tcp', '0.0.0.0', 6379, 'redis-server'), l('tcp', '0.0.0.0', 443, 'nginx')] as never, ctx);
    const by = (p: number) => out.find((x) => x.port === p)!;
    expect(by(27017)).toMatchObject({ expected: false, exposure: 'public' });
    expect(by(27017).note).toMatch(/loopback/);
    expect(by(6379).expected).toBe(false);
    expect(by(443).expected).toBe(true);
  });

  it('keeps loopback listeners expected and sorts public first', () => {
    const out = classifyListeners([l('tcp', '127.0.0.1', 3001, 'node'), l('tcp', '0.0.0.0', 22, 'sshd')] as never, ctx);
    expect(out[0]!.port).toBe(22);
    expect(out[1]).toMatchObject({ exposure: 'loopback', expected: true });
  });

  it('SIP is expected only when trunks or endpoints exist', () => {
    const sip = [l('udp', '0.0.0.0', 5060, 'asterisk')] as never;
    expect(classifyListeners(sip, ctx)[0]!.expected).toBe(false);
    expect(classifyListeners(sip, { ...ctx, trunks: 1 })[0]!.expected).toBe(true);
  });
});
