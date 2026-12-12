import { containsIp, formatIpv4, hostAt, isPrivate, nextFreeHost, nextFreeSubnet, overlaps, parseCidr, parseIpv4, relation, specialRange } from '../../src/network/core/cidr';

const c = (s: string) => parseCidr(s)!;

describe('IPv4 parsing', () => {
  it('accepts strict dotted quads only', () => {
    expect(parseIpv4('10.0.0.1')).toBe(167772161);
    expect(formatIpv4(167772161)).toBe('10.0.0.1');
    for (const bad of ['10.0.0', '10.0.0.256', '10.0.0.01', '01.0.0.1', '10.0.0.1.1', ' 10.0.0.1', '10.0.0.1 ', '10.0.0.-1', '1e1.0.0.1', '', '::1', '10.0.0.0x1']) expect(parseIpv4(bad)).toBeNull();
    expect(parseIpv4('255.255.255.255')).toBe(4294967295);
    expect(parseIpv4('0.0.0.0')).toBe(0);
  });

  it('parses CIDRs strictly: host bits must be zero, prefix 0-32, no leading zeros', () => {
    expect(parseCidr('10.240.10.0/24')).toMatchObject({ cidr: '10.240.10.0/24', network: '10.240.10.0', broadcast: '10.240.10.255', mask: '255.255.255.0', firstHost: '10.240.10.1', lastHost: '10.240.10.254', usable: 254 });
    expect(parseCidr('10.240.10.1/24')).toBeNull();
    expect(parseCidr('10.240.10.1/24', { strict: false })!.cidr).toBe('10.240.10.0/24');
    expect(parseCidr('10.0.0.0/33')).toBeNull();
    expect(parseCidr('10.0.0.0/024')).toBeNull();
    expect(parseCidr('10.0.0.0/')).toBeNull();
    expect(parseCidr('10.0.0.0/8/8')).toBeNull();
    expect(parseCidr('10.0.0.1')).toBeNull();
    expect(parseCidr('10.0.0.1', { allowHost: true })).toMatchObject({ cidr: '10.0.0.1/32', usable: 1 });
  });

  it('handles /0, /31 and /32 without shift overflow', () => {
    expect(parseCidr('0.0.0.0/0')).toMatchObject({ start: 0, end: 4294967295, mask: '0.0.0.0', usable: 4294967294 });
    expect(parseCidr('10.0.0.0/31')).toMatchObject({ firstHost: '10.0.0.0', lastHost: '10.0.0.1', usable: 2 });
    expect(parseCidr('10.0.0.5/32')).toMatchObject({ firstHost: '10.0.0.5', lastHost: '10.0.0.5', usable: 1 });
    expect(parseCidr('10.0.0.0/30')).toMatchObject({ firstHost: '10.0.0.1', lastHost: '10.0.0.2', usable: 2 });
    expect(parseCidr('255.255.255.255/32')).toMatchObject({ end: 4294967295 });
  });
});

describe('relations', () => {
  it('classifies equal, contains, inside, overlaps and disjoint', () => {
    expect(relation(c('10.0.0.0/24'), c('10.0.0.0/24'))).toBe('equal');
    expect(relation(c('10.0.0.0/16'), c('10.0.5.0/24'))).toBe('contains');
    expect(relation(c('10.0.5.0/24'), c('10.0.0.0/16'))).toBe('inside');
    expect(relation(c('10.0.0.0/24'), c('10.0.1.0/24'))).toBe('disjoint');
    expect(overlaps(c('10.0.0.0/24'), c('10.0.0.128/25'))).toBe(true);
    expect(overlaps(c('10.0.0.0/25'), c('10.0.0.128/25'))).toBe(false);
  });

  it('containsIp and hostAt', () => {
    expect(containsIp(c('10.0.0.0/24'), '10.0.0.77')).toBe(true);
    expect(containsIp(c('10.0.0.0/24'), '10.0.1.1')).toBe(false);
    expect(containsIp(c('10.0.0.0/24'), 'nope')).toBe(false);
    expect(hostAt(c('10.0.0.0/24'), 1)).toBe('10.0.0.1');
    expect(hostAt(c('10.0.0.0/24'), 254)).toBe('10.0.0.254');
    expect(hostAt(c('10.0.0.0/24'), 255)).toBeNull();
    expect(hostAt(c('10.0.0.0/24'), 0)).toBeNull();
    expect(hostAt(c('10.0.0.0/31'), 2)).toBe('10.0.0.1');
    expect(hostAt(c('10.0.0.0/31'), 3)).toBeNull();
  });
});

describe('allocation helpers', () => {
  it('nextFreeSubnet returns the lowest aligned free block', () => {
    const pool = c('10.240.0.0/16');
    expect(nextFreeSubnet(pool, 24, [])!.cidr).toBe('10.240.0.0/24');
    expect(nextFreeSubnet(pool, 24, [c('10.240.0.0/24'), c('10.240.1.0/24')])!.cidr).toBe('10.240.2.0/24');
    // a /30 taken inside the first /24 pushes a /24 to the next aligned block, not to .0.4
    expect(nextFreeSubnet(pool, 24, [c('10.240.0.0/30')])!.cidr).toBe('10.240.1.0/24');
    expect(nextFreeSubnet(pool, 30, [c('10.240.0.0/30')])!.cidr).toBe('10.240.0.4/30');
    expect(nextFreeSubnet(pool, 30, [c('10.240.0.0/24')])!.cidr).toBe('10.240.1.0/30');
    expect(nextFreeSubnet(pool, 16, [c('10.240.9.0/24')])).toBeNull();
    expect(nextFreeSubnet(pool, 8, [])).toBeNull();
    const small = c('10.240.0.0/30');
    expect(nextFreeSubnet(small, 30, [c('10.240.0.0/31')])).toBeNull();
    // taken blocks outside the pool are ignored
    expect(nextFreeSubnet(pool, 24, [c('192.168.0.0/16')])!.cidr).toBe('10.240.0.0/24');
  });

  it('nextFreeHost skips the server address and used hosts', () => {
    const net = c('10.240.10.0/24');
    expect(nextFreeHost(net, [])).toBe('10.240.10.2');
    expect(nextFreeHost(net, ['10.240.10.2', '10.240.10.3'])).toBe('10.240.10.4');
    expect(nextFreeHost(net, [], 0)).toBe('10.240.10.1');
    expect(nextFreeHost(c('10.240.20.0/30'), ['10.240.20.2'])).toBeNull();
    expect(nextFreeHost(c('10.240.20.0/30'), [])).toBe('10.240.20.2');
  });

  it('specialRange and isPrivate', () => {
    expect(specialRange(c('127.0.0.0/8'))).toBe('loopback');
    expect(specialRange(c('224.0.0.0/24'))).toBe('multicast');
    expect(specialRange(c('169.254.1.0/24'))).toBe('link-local');
    expect(specialRange(c('0.0.0.0/8'))).toBe('this network');
    expect(specialRange(c('240.0.0.0/8'))).toBe('reserved');
    expect(specialRange(c('0.0.0.0/0'))).toBe('reserved');
    expect(specialRange(c('203.0.113.0/24'))).toBeNull();
    expect(isPrivate(c('10.1.0.0/16'))).toBe(true);
    expect(isPrivate(c('172.16.0.0/12'))).toBe(true);
    expect(isPrivate(c('172.32.0.0/16'))).toBe(false);
    expect(isPrivate(c('100.64.0.0/10'))).toBe(true);
    expect(isPrivate(c('8.8.8.0/24'))).toBe(false);
    expect(isPrivate(c('10.0.0.0/7'))).toBe(false);
  });
});
