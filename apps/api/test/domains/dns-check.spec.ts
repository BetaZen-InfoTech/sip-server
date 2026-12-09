import { checkHost, evaluateHost, isCloudflareIp, realDns, type DnsTransport, type ResolverAnswer } from '../../src/domains/dns-check';
import { normalizeDomain } from '../../src/domains/domain-roles';
import { isPublicIpv4 } from '../../src/domains/public-ip';

const IP = '93.184.216.34'; // any public address (sslip.io echoes it back)
const ans = (resolver: string, a: string[], extra: Partial<ResolverAnswer> = {}): ResolverAnswer => ({ resolver, authoritative: false, a, aaaa: [], ...extra });

/** Recorded-answer DNS: zone NS + per-server A/AAAA tables. Unknown names → NXDOMAIN. */
function fakeDns(table: Record<string, string[]>, opts: { failServers?: string[] } = {}): DnsTransport {
  return {
    async query(server, name, type) {
      if (opts.failServers?.includes(server)) throw Object.assign(new Error('timeout'), { code: 'ETIMEOUT' });
      const v = table[`${server}|${type}|${name}`] ?? table[`*|${type}|${name}`];
      if (!v) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
      return v;
    },
  };
}

describe('DNS verification (blueprint §6)', () => {
  describe('evaluateHost', () => {
    it('ok when every resolver returns exactly this server', () => {
      const v = evaluateHost('sip-admin.example.com', IP, [ans('a', [IP]), ans('b', [IP]), ans('ns1', [IP], { authoritative: true })]);
      expect(v.status).toBe('ok');
      expect(v.problems).toEqual([]);
    });

    it('missing when no resolver has an A record, with the exact record to create', () => {
      const v = evaluateHost('sip-api.example.com', IP, [ans('a', []), ans('b', [])]);
      expect(v.status).toBe('missing');
      expect(v.problems[0]).toContain(`sip-api.example.com  A  ${IP}`);
    });

    it('proxied when the answer is a Cloudflare edge address', () => {
      const v = evaluateHost('sip.example.com', IP, [ans('a', ['104.21.3.4', '172.67.1.2'])]);
      expect(v.status).toBe('proxied');
      expect(v.problems[0]).toMatch(/DNS only/);
    });

    it('wrong_ip when it points elsewhere', () => {
      const v = evaluateHost('rtc.example.com', IP, [ans('a', ['203.0.113.9']), ans('b', ['203.0.113.9'])]);
      expect(v.status).toBe('wrong_ip');
      expect(v.problems[0]).toContain('203.0.113.9');
    });

    it('partial while propagating (authoritative correct, a cache still old)', () => {
      const v = evaluateHost('turn.example.com', IP, [ans('cache', ['203.0.113.9']), ans('ns1', [IP], { authoritative: true })]);
      expect(v.status).toBe('partial');
      expect(v.problems[0]).toMatch(/propagation/);
    });

    it('flags a stale AAAA record and extra A records', () => {
      const v = evaluateHost('sip-meta.example.com', IP, [ans('a', [IP, '198.51.100.7'], { aaaa: ['2001:db8::1'] })]);
      expect(v.warnings.join(' ')).toMatch(/AAAA/);
      expect(v.warnings.join(' ')).toMatch(/More than one A record/);
    });

    it('error when no resolver answered at all', () => {
      const v = evaluateHost('x.example.com', IP, [ans('a', [], { error: 'timeout' })]);
      expect(v.status).toBe('error');
    });
  });

  it('checkHost asks public resolvers AND the zone\'s authoritative servers', async () => {
    const dns = fakeDns({
      '*|NS|example.com': ['ns1.example.net'],
      '*|A|ns1.example.net': ['192.0.2.53'],
      '*|A|sip-admin.example.com': [IP],
    });
    const v = await checkHost('sip-admin.example.com', IP, dns, { resolvers: [{ name: 'R1', ip: '1.1.1.1' }] });
    expect(v.status).toBe('ok');
    expect(v.answers.map((a) => [a.resolver, a.authoritative])).toEqual([
      ['R1', false],
      ['ns1.example.net (authoritative)', true],
    ]);
  });

  it('a timing-out resolver is reported, not fatal', async () => {
    const dns = fakeDns({ '*|A|sip.example.com': [IP] }, { failServers: ['9.9.9.9'] });
    const v = await checkHost('sip.example.com', IP, dns, {
      resolvers: [
        { name: 'R1', ip: '1.1.1.1' },
        { name: 'Q9', ip: '9.9.9.9' },
      ],
    });
    expect(v.status).toBe('ok');
    expect(v.warnings.join(' ')).toMatch(/Q9 \(timeout\)/);
  });

  it('recognises Cloudflare ranges and public addresses', () => {
    expect(isCloudflareIp('104.16.1.1')).toBe(true);
    expect(isCloudflareIp('2606:4700::1')).toBe(true);
    expect(isCloudflareIp(IP)).toBe(false);
    expect(isPublicIpv4(IP)).toBe(true);
    for (const p of ['10.1.2.3', '192.168.1.1', '100.64.0.1', '127.0.0.1', '172.20.0.1']) expect(isPublicIpv4(p)).toBe(false);
  });

  it('normalises and validates domain names', () => {
    expect(normalizeDomain(' BetaZenInfotech.com. ')).toBe('betazeninfotech.com');
    for (const bad of ['localhost', '-a.com', 'a..com', '*.example.com', 'exa mple.com', 'example.123']) expect(normalizeDomain(bad)).toBeNull();
  });

  // Real resolvers on the internet; opt-in so the suite also runs offline (BZ_LIVE_DNS=1).
  (process.env.BZ_LIVE_DNS === '1' ? it : it.skip)('live: sslip.io name resolves to the embedded IP everywhere', async () => {
    const v = await checkHost(`sip-admin.${IP.replaceAll('.', '-')}.sslip.io`, IP, realDns);
    expect(v.status).toBe('ok');
    expect(v.answers.filter((a) => a.authoritative).length).toBeGreaterThan(0);
  }, 30_000);
});
