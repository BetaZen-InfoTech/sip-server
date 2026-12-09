import { checkHost, evaluateHost, isCloudflareIp, letsEncryptCaaProblem, realDns, type CaaRecord, type DnsTransport, type ResolverAnswer } from '../../src/domains/dns-check';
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

    it('certificate readiness: authoritative servers decide, public caches may lag', () => {
      const auth = (a: string[]) => ans('ns', a, { authoritative: true });
      // Fresh record: caches still hold a negative answer, both name servers already right.
      const fresh = evaluateHost('sip-admin.example.com', IP, [ans('Quad9', []), ans('OpenDNS', []), ans('CF', [IP]), auth([IP]), { ...auth([IP]), resolver: 'ns2' }]);
      expect(fresh.status).toBe('partial');
      expect(fresh.certReady).toBe(true);
      expect(fresh.warnings[0]).toMatch(/can be issued now/);
      expect(evaluateHost('a.example.com', IP, [ans('CF', [IP])]).certReady).toBe(true); // ok
      // One name server still old, or none answered, or a cache right but the zone wrong: not ready.
      expect(evaluateHost('b.example.com', IP, [ans('CF', [IP]), auth([IP]), { ...auth(['203.0.113.9']), resolver: 'ns2' }]).certReady).toBe(false);
      expect(evaluateHost('c.example.com', IP, [ans('CF', [IP]), ans('G', [])]).certReady).toBe(false);
      expect(evaluateHost('d.example.com', IP, [ans('CF', [IP]), auth(['203.0.113.9'])]).certReady).toBe(false);
      expect(evaluateHost('e.example.com', IP, [ans('CF', ['104.16.1.1']), auth(['104.16.1.1'])]).certReady).toBe(false); // proxied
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

  describe('CAA (Let\'s Encrypt allowed?)', () => {
    const withCaa = (caa: Record<string, CaaRecord[]>): DnsTransport => ({
      ...fakeDns({ '*|A|sip-admin.example.com': [IP] }),
      async caa(_server, name) {
        const v = caa[name];
        if (!v) throw Object.assign(new Error('nodata'), { code: 'ENODATA' });
        return v;
      },
    });
    const issue = (value: string): CaaRecord => ({ tag: 'issue', value, critical: false });

    it('no CAA anywhere: no warning', async () => {
      expect(await letsEncryptCaaProblem(withCaa({}), 'sip-admin.example.com')).toBeNull();
    });

    it('the apex allows only another CA: warns with the record to add', async () => {
      const dns = withCaa({ 'example.com': [issue('digicert.com'), { tag: 'iodef', value: 'mailto:x@example.com', critical: false }] });
      const p = await letsEncryptCaaProblem(dns, 'sip-admin.example.com');
      expect(p).toContain('digicert.com');
      expect(p).toContain('example.com  CAA  0 issue "letsencrypt.org"');
      const v = await checkHost('sip-admin.example.com', IP, dns, { resolvers: [{ name: 'R1', ip: '1.1.1.1' }] });
      expect(v.status).toBe('ok'); // DNS points here; the CAA problem is a warning for the certificate step
      expect(v.warnings[0]).toMatch(/Let's Encrypt will refuse/);
    });

    it('allowed with parameters, or only iodef/issuewild present: no warning', async () => {
      expect(await letsEncryptCaaProblem(withCaa({ 'example.com': [issue('digicert.com'), issue('letsencrypt.org; validationmethods=http-01')] }), 'sip-admin.example.com')).toBeNull();
      expect(await letsEncryptCaaProblem(withCaa({ 'example.com': [{ tag: 'issuewild', value: ';', critical: false }] }), 'sip-admin.example.com')).toBeNull();
    });

    it('the closest name decides (hostname CAA overrides the apex)', async () => {
      const dns = withCaa({ 'sip-admin.example.com': [issue('letsencrypt.org')], 'example.com': [issue(';')] });
      expect(await letsEncryptCaaProblem(dns, 'sip-admin.example.com')).toBeNull();
      expect(await letsEncryptCaaProblem(dns, 'sip-api.example.com')).toMatch(/\(no CA\)|;/);
    });

    it('a failed lookup does not block (the certificate step reports the real reason)', async () => {
      const dns: DnsTransport = { ...fakeDns({}), caa: async () => Promise.reject(Object.assign(new Error('t'), { code: 'ETIMEOUT' })) };
      expect(await letsEncryptCaaProblem(dns, 'sip-admin.example.com')).toBeNull();
    });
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

  (process.env.BZ_LIVE_DNS === '1' ? it : it.skip)('live: real CAA lookups (a domain restricted to other CAs is flagged)', async () => {
    // google.com publishes CAA "issue pki.goog" only.
    expect(await letsEncryptCaaProblem(realDns, 'www.google.com')).toMatch(/pki\.goog/);
    expect(await letsEncryptCaaProblem(realDns, `sip-admin.${IP.replaceAll('.', '-')}.sslip.io`)).toBeNull();
  }, 30_000);
});
