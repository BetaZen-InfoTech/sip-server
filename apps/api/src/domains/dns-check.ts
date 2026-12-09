import { Resolver } from 'node:dns/promises';
import { BlockList, isIPv4, isIPv6 } from 'node:net';

/**
 * Real DNS verification (blueprint §6): every hostname is resolved through several independent
 * public resolvers AND directly at the domain's authoritative name servers, so the owner sees
 * both "is it published" and "has it propagated". Nothing is cached or assumed.
 */

export interface ResolverSpec {
  name: string;
  ip: string;
}

export const PUBLIC_RESOLVERS: readonly ResolverSpec[] = [
  { name: 'Cloudflare 1.1.1.1', ip: '1.1.1.1' },
  { name: 'Google 8.8.8.8', ip: '8.8.8.8' },
  { name: 'Quad9 9.9.9.9', ip: '9.9.9.9' },
  { name: 'OpenDNS 208.67.222.222', ip: '208.67.222.222' },
];

/** Cloudflare's published edge ranges (cloudflare.com/ips): an A record here means "proxied". */
const CLOUDFLARE_V4 = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22'];
const CLOUDFLARE_V6 = ['2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32'];
const cloudflare = new BlockList();
for (const c of CLOUDFLARE_V4) cloudflare.addSubnet(c.split('/')[0]!, Number(c.split('/')[1]), 'ipv4');
for (const c of CLOUDFLARE_V6) cloudflare.addSubnet(c.split('/')[0]!, Number(c.split('/')[1]), 'ipv6');

export function isCloudflareIp(ip: string): boolean {
  if (isIPv4(ip)) return cloudflare.check(ip, 'ipv4');
  if (isIPv6(ip)) return cloudflare.check(ip, 'ipv6');
  return false;
}

/** What one resolver said about one name. */
export interface ResolverAnswer {
  resolver: string;
  authoritative: boolean;
  a: string[];
  aaaa: string[];
  /** NXDOMAIN / NODATA are answers (the name has no record), not errors. */
  error?: 'timeout' | 'refused' | 'servfail' | 'unreachable';
}

export type HostStatus = 'ok' | 'missing' | 'wrong_ip' | 'proxied' | 'partial' | 'error';

export interface HostVerdict {
  fqdn: string;
  status: HostStatus;
  /**
   * A certificate can be requested now: every resolver agrees ("ok"), or the domain's own name
   * servers all answer exactly this server while some public caches still hold an old answer
   * ("partial"). Let's Encrypt resolves through its own resolvers from the authoritative servers,
   * so another provider's cache (often a cached "no record" from before the record existed, kept
   * for the zone's negative TTL, 30 min on Cloudflare) does not affect validation.
   */
  certReady: boolean;
  /** Plain-language problems, most important first. */
  problems: string[];
  warnings: string[];
  answers: ResolverAnswer[];
}

/** One CAA record (RFC 8659): which certificate authorities may issue for a name. */
export interface CaaRecord {
  tag: string;
  value: string;
  critical: boolean;
}

/** The transport a check uses; the default talks real DNS (UDP/TCP 53). */
export interface DnsTransport {
  query(server: string, name: string, type: 'A' | 'AAAA' | 'NS'): Promise<string[]>;
  /** CAA records of exactly this name. Optional: without it the CAA check is skipped. */
  caa?(server: string, name: string): Promise<CaaRecord[]>;
}

function classify(err: unknown): ResolverAnswer['error'] | 'empty' {
  const code = (err as { code?: string })?.code;
  if (code === 'ENOTFOUND' || code === 'ENODATA') return 'empty';
  if (code === 'ETIMEOUT') return 'timeout';
  if (code === 'EREFUSED') return 'refused';
  if (code === 'ESERVFAIL') return 'servfail';
  return 'unreachable';
}

export const realDns: DnsTransport = {
  async query(server, name, type) {
    const r = new Resolver({ timeout: 2500, tries: 2 });
    r.setServers([server]);
    if (type === 'A') return r.resolve4(name);
    if (type === 'AAAA') return r.resolve6(name);
    return r.resolveNs(name);
  },
  async caa(server, name) {
    const r = new Resolver({ timeout: 2500, tries: 2 });
    r.setServers([server]);
    // Node returns e.g. { critical: 0, type: 'CAA', issue: 'pki.goog' }: the tag is the key that is neither of the two.
    return (await r.resolveCaa(name)).map((rec) => {
      const { critical, type: _type, ...rest } = rec as unknown as Record<string, unknown>;
      const [tag = '', value = ''] = Object.entries(rest)[0] ?? [];
      return { tag, value: String(value), critical: Boolean(critical) };
    });
  },
};

/**
 * Let's Encrypt is refused when CAA records exist for the name and none allows it. RFC 8659: the
 * closest name with a CAA set decides (the hostname, then each parent up to the zone apex). An
 * unanswered lookup is not treated as a block; the certificate request then reports the real reason.
 */
export async function letsEncryptCaaProblem(dns: DnsTransport, fqdn: string, via = PUBLIC_RESOLVERS[0]!.ip): Promise<string | null> {
  if (!dns.caa) return null;
  const labels = fqdn.split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    const name = labels.slice(i).join('.');
    let set: CaaRecord[];
    try {
      set = await dns.caa(via, name);
    } catch (err) {
      if (classify(err) === 'empty') continue;
      return null;
    }
    if (!set.length) continue;
    const issue = set.filter((r) => r.tag.toLowerCase() === 'issue');
    if (!issue.length) return null; // only iodef / issuewild: ordinary certificates are not restricted
    if (issue.some((r) => r.value.split(';')[0]!.trim().toLowerCase() === 'letsencrypt.org')) return null;
    return `CAA records on ${name} allow only ${issue.map((r) => r.value || '(no CA)').join(', ')}, so Let's Encrypt will refuse the certificate. Add a CAA record: ${name}  CAA  0 issue "letsencrypt.org".`;
  }
  return null;
}

async function ask(dns: DnsTransport, server: string, name: string, type: 'A' | 'AAAA'): Promise<{ ips: string[]; error?: ResolverAnswer['error'] }> {
  try {
    return { ips: (await dns.query(server, name, type)).sort() };
  } catch (err) {
    const c = classify(err);
    return c === 'empty' ? { ips: [] } : { ips: [], error: c };
  }
}

/** Authoritative name servers of the zone containing `fqdn` (walks up the labels), with their IPv4s. */
export async function authoritativeServers(dns: DnsTransport, fqdn: string, via = PUBLIC_RESOLVERS[0]!.ip): Promise<ResolverSpec[]> {
  const labels = fqdn.split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    const zone = labels.slice(i).join('.');
    let ns: string[] = [];
    try {
      ns = await dns.query(via, zone, 'NS');
    } catch {
      continue;
    }
    if (!ns.length) continue;
    const out: ResolverSpec[] = [];
    for (const host of ns.sort().slice(0, 2)) {
      try {
        const ip = (await dns.query(via, host, 'A'))[0];
        if (ip) out.push({ name: `${host} (authoritative)`, ip });
      } catch {
        /* an unreachable NS is reported by its absence */
      }
    }
    return out;
  }
  return [];
}

/** Pure decision from the collected answers (unit-tested with recorded answers). */
export function evaluateHost(fqdn: string, expectedIpv4: string, answers: ResolverAnswer[], opts: { ipv6?: string | null } = {}): HostVerdict {
  const problems: string[] = [];
  const warnings: string[] = [];
  const usable = answers.filter((a) => !a.error);
  const authoritative = usable.filter((a) => a.authoritative);
  const allIps = [...new Set(usable.flatMap((a) => a.a))];
  const proxied = allIps.filter(isCloudflareIp);
  const correct = usable.filter((a) => a.a.length === 1 && a.a[0] === expectedIpv4);

  let status: HostStatus;
  if (usable.length === 0) {
    status = 'error';
    problems.push('No resolver answered. Check this server\'s outbound DNS (UDP/TCP 53) and try again.');
  } else if (proxied.length) {
    status = 'proxied';
    problems.push(
      `Resolves to ${proxied.join(', ')}, which is Cloudflare's proxy. Set this record to "DNS only" (grey cloud): SIP, media, TURN and the panel's own certificate cannot work through the proxy.`,
    );
  } else if (usable.every((a) => a.a.length === 0)) {
    status = 'missing';
    problems.push(`No A record found. Create: ${fqdn}  A  ${expectedIpv4}  (TTL 300).`);
  } else if (correct.length === usable.length) {
    status = 'ok';
  } else if (correct.length > 0 || authoritative.some((a) => a.a.length === 1 && a.a[0] === expectedIpv4)) {
    status = 'partial';
    const behind = usable.filter((a) => !(a.a.length === 1 && a.a[0] === expectedIpv4)).map((a) => `${a.resolver}: ${a.a.join(', ') || 'no record'}`);
    problems.push(`Not visible everywhere yet (propagation or caching). Still different at ${behind.join('; ')}. Wait for the TTL to pass and check again.`);
  } else {
    status = 'wrong_ip';
    problems.push(`Points to ${allIps.join(', ')}, not this server (${expectedIpv4}). Change the A record to ${expectedIpv4}.`);
  }
  const extra = usable.filter((a) => a.a.length > 1 && a.a.includes(expectedIpv4));
  if (extra.length && status !== 'proxied') {
    warnings.push('More than one A record exists for this name; remove every address except this server\'s.');
  }
  const v6 = [...new Set(usable.flatMap((a) => a.aaaa))];
  if (v6.length && !(opts.ipv6 && v6.length === 1 && v6[0] === opts.ipv6)) {
    warnings.push(
      `An AAAA (IPv6) record exists (${v6.join(', ')}). This server is not configured for IPv6 end to end: delete the AAAA record, otherwise IPv6 clients fail.`,
    );
  }
  const failed = answers.filter((a) => a.error);
  if (failed.length && usable.length) warnings.push(`No answer from ${failed.map((a) => `${a.resolver} (${a.error})`).join(', ')}.`);
  if (answers.some((a) => a.authoritative) && authoritative.length === 0) warnings.push('The domain\'s own name servers did not answer.');
  const authoritativeCorrect = authoritative.length > 0 && authoritative.every((a) => a.a.length === 1 && a.a[0] === expectedIpv4);
  const certReady = status === 'ok' || (status === 'partial' && authoritativeCorrect);
  if (status === 'partial' && certReady) {
    warnings.unshift('Your domain\'s own name servers already answer with this server, so the certificate can be issued now: Let\'s Encrypt asks them, not these caches.');
  }
  return { fqdn, status, certReady, problems, warnings, answers };
}

/** Full check of one name: public resolvers + authoritative servers. */
export async function checkHost(fqdn: string, expectedIpv4: string, dns: DnsTransport = realDns, opts: { ipv6?: string | null; resolvers?: readonly ResolverSpec[] } = {}): Promise<HostVerdict> {
  const resolvers = opts.resolvers ?? PUBLIC_RESOLVERS;
  const [auth, caa] = await Promise.all([
    authoritativeServers(dns, fqdn).catch(() => []),
    letsEncryptCaaProblem(dns, fqdn, resolvers[0]?.ip).catch(() => null),
  ]);
  const targets = [...resolvers.map((r) => ({ ...r, authoritative: false })), ...auth.map((r) => ({ ...r, authoritative: true }))];
  const answers = await Promise.all(
    targets.map(async (t): Promise<ResolverAnswer> => {
      const [a, aaaa] = await Promise.all([ask(dns, t.ip, fqdn, 'A'), ask(dns, t.ip, fqdn, 'AAAA')]);
      return { resolver: t.name, authoritative: t.authoritative, a: a.ips, aaaa: aaaa.ips, ...(a.error ? { error: a.error } : {}) };
    }),
  );
  const verdict = evaluateHost(fqdn, expectedIpv4, answers, opts);
  if (caa) verdict.warnings.unshift(caa);
  return verdict;
}
