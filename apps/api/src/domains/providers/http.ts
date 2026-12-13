import { lookup as dnsLookup } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { networkInterfaces } from 'node:os';
import { isBlockedAddress } from '../../apps/safe-https';
import { ProviderError, type HttpResult, type HttpRequestSpec, type HttpTransport } from './types';

/**
 * Outbound HTTP of the DNS provider adapters.
 *
 * Accepted PowerDNS base URL (validatePowerDnsUrl):
 *  - scheme https, or http ONLY when the host is a literal IPv4 management address
 *    (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10), e.g. a PowerDNS reachable over the VPN;
 *  - host: a DNS name with at least one dot, or a literal IPv4 address (IPv6 literals are refused);
 *  - no user name, password, path, query or fragment (origin only);
 *  - port 80 or 443 or 1024-65535 (default 443 for https, 80 for http; PowerDNS usually listens on 8081);
 *  - never loopback, link-local (169.254.0.0/16, includes cloud metadata), unspecified, multicast,
 *    reserved, documentation ranges, or any address that belongs to this server's own interfaces.
 * Names are resolved when connecting and the socket is pinned to the checked address (no DNS rebinding);
 * every resolved address is checked with the same rules.
 * The single exception is PowerDNS on this same server: exactly `http://127.0.0.1:8081` (LOCAL_POWERDNS_ORIGIN).
 * No other loopback address, port, scheme or name is accepted ("localhost", [::1], 127.0.0.2, https://127.0.0.1,
 * 127.0.0.1:8082 stay refused), and the transport for it is pinned to that one socket address.
 * No redirect is followed, the whole call times out after 10 s and the body is cut at 1 MiB.
 */

const MANAGEMENT = new BlockList();
for (const [net, bits] of [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['100.64.0.0', 10],
] as const) {
  MANAGEMENT.addSubnet(net, bits, 'ipv4');
}

export type AddressClass = 'public' | 'management' | 'forbidden';

export function classifyAddress(ip: string, localIps: readonly string[] = ownAddresses()): AddressClass {
  if (isIP(ip) === 0) return 'forbidden';
  if (localIps.includes(ip)) return 'forbidden';
  if (isIP(ip) === 4 && MANAGEMENT.check(ip, 'ipv4')) return 'management';
  return isBlockedAddress(ip) ? 'forbidden' : 'public';
}

export function ownAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) out.push(a.address);
  return out;
}

export const MAX_BODY = 1024 * 1024;
const TIMEOUT_MS = 10_000;

/** PowerDNS installed on this same single server: its API listens on loopback only. The only loopback target ever allowed. */
export const LOCAL_POWERDNS_ORIGIN = 'http://127.0.0.1:8081';

export interface ValidatedUrl {
  /** True only for LOCAL_POWERDNS_ORIGIN. */
  local?: boolean;
  /** scheme://host[:port] with no trailing slash. */
  origin: string;
  hostname: string;
  port: number;
  secure: boolean;
}

export function validatePowerDnsUrl(raw: string, localIps: readonly string[] = ownAddresses()): ValidatedUrl {
  const bad = (m: string) => new ProviderError('unsafe_url', m);
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw bad('not a valid URL (example: https://pdns.example.net:8081)');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw bad('only https:// (or http:// to a private management IPv4 address) is accepted');
  if (u.username || u.password) throw bad('credentials in the URL are not allowed; the API key is entered separately');
  if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) throw bad('enter only the address (scheme, host and optional port), no path or query');
  const secure = u.protocol === 'https:';
  const host = u.hostname;
  if (u.protocol === 'http:' && host === '127.0.0.1' && u.port === '8081') return { origin: LOCAL_POWERDNS_ORIGIN, hostname: '127.0.0.1', port: 8081, secure: false, local: true };
  if (host.startsWith('[')) throw bad('IPv6 literal addresses are not accepted; use a DNS name');
  const port = u.port ? Number(u.port) : secure ? 443 : 80;
  if (![80, 443].includes(port) && (port < 1024 || port > 65535)) throw bad('port must be 80, 443 or 1024-65535');
  if (isIP(host)) {
    const c = classifyAddress(host, localIps);
    if (c === 'forbidden') throw bad('loopback, link-local, reserved and this server\'s own addresses are not allowed');
    if (!secure && c !== 'management') throw bad('plain http:// is only accepted for a private management IPv4 address (10.x, 172.16-31.x, 192.168.x, 100.64-127.x)');
  } else {
    if (!secure) throw bad('plain http:// is only accepted for a private management IPv4 address; use https:// for a DNS name');
    if (!host.includes('.') || host === 'localhost' || /\.(local|localhost|internal|lan|home|corp)$/i.test(host)) throw bad('the host must be a fully qualified DNS name');
  }
  return { origin: `${secure ? 'https' : 'http'}://${host}${u.port ? `:${u.port}` : ''}`, hostname: host, port, secure };
}

export interface TransportOptions {
  /** Hosts this transport may talk to: exactly one. */
  allowHost: string;
  allowPort: number;
  secure: boolean;
  /** Management (private) addresses may be dialled (PowerDNS over the VPN); Cloudflare never. */
  allowManagement: boolean;
  /** Exactly http://127.0.0.1:8081 may be dialled (PowerDNS on this server); no other loopback address. */
  allowLocalPowerDns?: boolean;
  /** Tests only. */
  testing?: { allowLoopback?: boolean; maxBody?: number; timeoutMs?: number };
  lookup?: LookupFunction;
}

/** The real transport. Every request URL must be on the one allowed host and port. */
export function createTransport(opts: TransportOptions): HttpTransport {
  return (spec: HttpRequestSpec) =>
    new Promise<HttpResult>((resolve, reject) => {
      let url: URL;
      try {
        url = new URL(spec.url);
      } catch {
        return reject(new Error('invalid URL'));
      }
      const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
      if ((url.protocol === 'https:') !== opts.secure || url.hostname !== opts.allowHost || port !== opts.allowPort) {
        return reject(new Error(`refused: ${url.origin} is not the configured provider address`));
      }
      const local = () => ownAddresses();
      const pdnsLoopback = opts.allowLocalPowerDns === true && url.protocol === 'http:' && url.hostname === '127.0.0.1' && port === 8081;
      const literal = isIP(url.hostname) ? classifyAddress(url.hostname, local()) : null;
      if (literal && !pdnsLoopback && !(opts.testing?.allowLoopback && url.hostname === '127.0.0.1') && (literal === 'forbidden' || (literal === 'management' && !opts.allowManagement))) {
        return reject(new Error(`${url.hostname} is an address that is not allowed`));
      }
      const lookup: LookupFunction = (hostname, options, callback) => {
        const done = (err: NodeJS.ErrnoException | null, list: { address: string; family: number }[]) => {
          if (err) return callback(err, '', 4);
          const bad = list.find((a) => {
            const c = classifyAddress(a.address, local());
            if (pdnsLoopback && a.address === '127.0.0.1') return false;
            if (opts.testing?.allowLoopback && (a.address === '127.0.0.1' || a.address === '::1')) return false;
            return c === 'forbidden' || (c === 'management' && !opts.allowManagement);
          });
          if (!list.length || bad) return callback(Object.assign(new Error(`${hostname} resolves to an address that is not allowed (${bad?.address ?? 'none'})`), { code: 'EBLOCKED' }), '', 4);
          const pick = list[0]!;
          if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: typeof list) => void)(null, [pick]);
          callback(null, pick.address, pick.family);
        };
        if (isIP(hostname)) return done(null, [{ address: hostname, family: isIP(hostname) }]);
        if (opts.lookup) {
          return opts.lookup(hostname, { all: true } as never, ((e: NodeJS.ErrnoException | null, a: string | { address: string; family: number }[], f?: number) =>
            done(e, typeof a === 'string' ? [{ address: a, family: f ?? 4 }] : (a ?? []))) as never);
        }
        dnsLookup(hostname, { all: true, verbatim: true }, (e, a) => done(e, (a ?? []) as { address: string; family: number }[]));
      };
      const limit = opts.testing?.maxBody ?? MAX_BODY;
      const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
        {
          hostname: url.hostname,
          port,
          path: `${url.pathname}${url.search}`,
          method: spec.method,
          headers: { ...spec.headers, ...(spec.body ? { 'Content-Length': Buffer.byteLength(spec.body).toString() } : {}) },
          lookup,
          agent: false,
          timeout: opts.testing?.timeoutMs ?? TIMEOUT_MS,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (c: Buffer) => {
            size += c.length;
            if (size > limit) {
              res.destroy(new Error(`response larger than ${limit} bytes`));
              return;
            }
            chunks.push(c);
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
          res.on('error', reject);
        },
      );
      req.on('timeout', () => req.destroy(new Error('timed out')));
      req.on('error', reject);
      req.end(spec.body);
    });
}

export const cloudflareTransport = (): HttpTransport => createTransport({ allowHost: 'api.cloudflare.com', allowPort: 443, secure: true, allowManagement: false });

export function powerDnsTransport(v: ValidatedUrl): HttpTransport {
  return createTransport({ allowHost: v.hostname, allowPort: v.port, secure: v.secure, allowManagement: true, allowLocalPowerDns: v.local === true });
}
