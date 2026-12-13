import { lookup as dnsLookup } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/**
 * Outbound HTTPS to owner-entered URLs (webhooks) without SSRF (blueprint §20):
 * - https only, no credentials in the URL, port 443 or 1024-65535;
 * - every address the name resolves to must be public; the socket connects to the address
 *   that was checked (custom lookup), so DNS rebinding between check and connect is impossible;
 * - no redirects are followed; 10 s timeout; the response body is read up to 4 KiB.
 */

const BLOCKED = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  BLOCKED.addSubnet(net, bits, 'ipv4');
}
for (const [net, bits] of [
  ['::', 128],
  ['::1', 128],
  // IPv4-mapped (::ffff:0:0/96) is NOT listed: BlockList would then match every IPv4 address.
  // Mapped addresses are unwrapped and checked against the IPv4 rules in isBlockedAddress().
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  BLOCKED.addSubnet(net, bits, 'ipv6');
}

export function isBlockedAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return BLOCKED.check(ip, 'ipv4');
  if (v === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    if (mapped) return BLOCKED.check(mapped[1]!, 'ipv4');
    return BLOCKED.check(ip, 'ipv6');
  }
  return true;
}

export class UnsafeUrlError extends Error {}

/** Static checks of a webhook URL (also run when the owner saves it). */
export function assertSafeUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError('not a valid URL');
  }
  if (url.protocol !== 'https:') throw new UnsafeUrlError('only https:// URLs are allowed');
  if (url.username || url.password) throw new UnsafeUrlError('credentials in the URL are not allowed');
  const port = url.port ? Number(url.port) : 443;
  if (port !== 443 && (port < 1024 || port > 65535)) throw new UnsafeUrlError('port must be 443 or 1024-65535');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && isBlockedAddress(host)) throw new UnsafeUrlError('private, loopback and reserved addresses are not allowed');
  if (!isIP(host) && (!host.includes('.') || /\.(local|localhost|internal|lan|home|corp)$/i.test(host) || host === 'localhost')) {
    throw new UnsafeUrlError('the host must be a public DNS name');
  }
  return url;
}

export interface SafePostOptions {
  headers: Record<string, string>;
  timeoutMs?: number;
  /** Hard limit on the whole exchange (timeoutMs only fires when the socket is idle). Unset = no total limit (webhook behaviour). */
  totalTimeoutMs?: number;
  /** Tests only: allow loopback targets and accept this CA. */
  testing?: { allowPrivate: boolean; ca?: string; lookup?: LookupFunction };
}

export interface SafePostResult {
  ok: boolean;
  status: number | null;
  /** Up to 512 characters of the response body (diagnostics). */
  snippet: string;
  durationMs: number;
  error?: string;
  /** Seconds the receiver asked us to wait (Retry-After), at most 3600. */
  retryAfterSeconds?: number;
  blocked?: boolean;
  remoteAddress?: string;
}

/** Retry-After: delta-seconds or an HTTP-date; capped at one hour. */
export function parseRetryAfter(value: string | string[] | undefined, nowMs = Date.now()): number | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return undefined;
  const v = raw.trim();
  let secs: number;
  if (/^\d{1,10}$/.test(v)) secs = Number(v);
  else {
    const t = Date.parse(v);
    if (!Number.isFinite(t)) return undefined;
    secs = Math.ceil((t - nowMs) / 1000);
  }
  return Math.max(0, Math.min(3600, secs));
}

/** Resolves every address of a name; tests may substitute the resolver (never used in production). */
function resolveAll(hostname: string, testLookup: LookupFunction | undefined, cb: (err: NodeJS.ErrnoException | null, list: { address: string; family: number }[]) => void): void {
  if (!testLookup) {
    dnsLookup(hostname, { all: true, verbatim: true }, (err, addresses) => cb(err, (addresses ?? []) as { address: string; family: number }[]));
    return;
  }
  testLookup(hostname, { all: true } as never, ((err: NodeJS.ErrnoException | null, address: string | { address: string; family: number }[], family?: number) => {
    if (err) return cb(err, []);
    cb(null, typeof address === 'string' ? [{ address, family: family ?? (isIP(address) || 4) }] : address);
  }) as never);
}

export function safePost(rawUrl: string, body: string, opts: SafePostOptions): Promise<SafePostResult> {
  const started = Date.now();
  const done = (r: Omit<SafePostResult, 'durationMs'>): SafePostResult => ({ ...r, durationMs: Date.now() - started });
  let url: URL;
  try {
    url = opts.testing?.allowPrivate ? new URL(rawUrl) : assertSafeUrl(rawUrl);
    if (url.protocol !== 'https:') throw new UnsafeUrlError('only https:// URLs are allowed');
  } catch (err) {
    return Promise.resolve(done({ ok: false, status: null, snippet: '', blocked: true, error: (err as Error).message }));
  }
  const allowPrivate = opts.testing?.allowPrivate === true;
  let blockedReason: string | null = null;
  let totalExpired = false;

  const lookup: LookupFunction = (hostname, options, callback) => {
    resolveAll(hostname, opts.testing?.lookup, (err, list) => {
      if (err) return callback(err, '', 4);
      const bad = list.find((a) => isBlockedAddress(a.address));
      if (!allowPrivate && (bad || list.length === 0)) {
        blockedReason = `${hostname} resolves to a non-public address (${bad?.address ?? 'none'})`;
        const e = Object.assign(new Error(blockedReason), { code: 'EBLOCKED' });
        return callback(e, '', 4);
      }
      const pick = list[0]!;
      if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: typeof list) => void)(null, [pick]);
      callback(null, pick.address, pick.family);
    });
  };

  return new Promise((resolve) => {
    const req = request(
      {
        protocol: 'https:',
        hostname: url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port || 443,
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        headers: { ...opts.headers, 'Content-Length': Buffer.byteLength(body).toString() },
        lookup,
        timeout: opts.timeoutMs ?? 10_000,
        agent: false,
        ...(opts.testing?.ca ? { ca: opts.testing.ca } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          if (size < 4096) chunks.push(c);
          size += c.length;
          if (size > 65536) res.destroy();
        });
        const finish = () => {
          if (totalExpired) return resolve(done({ ok: false, status: null, snippet: '', error: 'ETIMEDOUT: total time limit reached' }));
          const status = res.statusCode ?? 0;
          const snippet = Buffer.concat(chunks).toString('utf8').slice(0, 512).replace(/[^\x20-\x7e\n\t]/g, '?');
          resolve(
            done({
              ok: status >= 200 && status < 300,
              status,
              snippet,
              remoteAddress: res.socket?.remoteAddress,
              ...(parseRetryAfter(res.headers['retry-after']) !== undefined ? { retryAfterSeconds: parseRetryAfter(res.headers['retry-after']) } : {}),
              ...(status >= 300 && status < 400 ? { error: 'redirects are not followed; use the final URL' } : status >= 300 ? { error: `HTTP ${status}` } : {}),
            }),
          );
        };
        res.on('end', finish);
        res.on('close', () => !res.complete && finish());
      },
    );
    req.on('timeout', () => req.destroy(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })));
    if (opts.totalTimeoutMs && opts.totalTimeoutMs > 0) {
      const total = setTimeout(() => {
        totalExpired = true;
        req.destroy(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }));
      }, opts.totalTimeoutMs);
      total.unref();
      req.on('close', () => clearTimeout(total));
    }
    req.on('error', (err: NodeJS.ErrnoException) => {
      if (blockedReason) return resolve(done({ ok: false, status: null, snippet: '', blocked: true, error: blockedReason }));
      resolve(done({ ok: false, status: null, snippet: '', error: err.code === 'ETIMEDOUT' ? 'timed out after 10 s' : `${err.code ?? 'error'}: ${err.message}` }));
    });
    req.end(body);
  });
}
