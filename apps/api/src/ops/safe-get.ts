import { createReadStream } from 'node:fs';
import { lookup } from 'node:dns/promises';
import { request, type RequestOptions } from 'node:https';
import { isIP } from 'node:net';
import { isBlockedAddress } from '../apps/safe-https';

/**
 * Outbound HTTPS for the ops module (release manifests, S3-compatible storage): TLS verification
 * on, https only, the resolved address is checked against private and reserved ranges (SSRF) and
 * then used for the connection (so DNS cannot change between check and use), no redirects,
 * bounded response size and time.
 */

export interface SafeRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  /** Buffer body, or a file streamed from disk (size must be given in content-length). */
  body?: Buffer | { file: string };
  maxBytes: number;
  /** Connect plus whole-request ceiling for small requests. */
  timeoutMs?: number;
  /** Whole-request ceiling for large transfers (defaults to timeoutMs). */
  totalMs?: number;
  /** Socket idle timeout (large uploads). */
  idleMs?: number;
  /** Owner opt-in (for example MinIO over the VPN): private addresses are allowed. */
  allowPrivate?: boolean;
  /** Tests only: extra CA and address override. */
  testing?: { ca?: string; address?: string };
}

export interface SafeResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

export type HttpsGetFn = (url: string, o: { maxBytes: number; timeoutMs?: number }) => Promise<{ status: number; body: Buffer }>;

export class SafeRequestError extends Error {
  override readonly name = 'SafeRequestError';
  constructor(
    readonly code: 'unsafe_url' | 'blocked_address' | 'timeout' | 'too_large' | 'network',
    message: string,
  ) {
    super(message);
  }
}

export async function resolveSafe(host: string, allowPrivate: boolean): Promise<string> {
  const bare = host.replace(/^\[|\]$/g, '');
  if (isIP(bare)) {
    if (!allowPrivate && isBlockedAddress(bare)) throw new SafeRequestError('blocked_address', 'private, loopback and reserved addresses are not allowed');
    return bare;
  }
  let addrs: { address: string }[];
  try {
    addrs = await lookup(bare, { all: true });
  } catch {
    throw new SafeRequestError('network', `could not resolve ${bare}`);
  }
  if (!addrs.length) throw new SafeRequestError('network', `could not resolve ${bare}`);
  if (!allowPrivate && addrs.some((a) => isBlockedAddress(a.address))) throw new SafeRequestError('blocked_address', `${bare} resolves to a private or reserved address`);
  return addrs[0]!.address;
}

export async function safeRequest(rawUrl: string, o: SafeRequestOptions): Promise<SafeResponse> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SafeRequestError('unsafe_url', 'not a valid URL');
  }
  if (url.protocol !== 'https:') throw new SafeRequestError('unsafe_url', 'only https:// URLs are allowed');
  if (url.username || url.password) throw new SafeRequestError('unsafe_url', 'credentials in the URL are not allowed');
  const address = o.testing?.address ?? (await resolveSafe(url.hostname, o.allowPrivate === true));
  const timeoutMs = o.timeoutMs ?? 30_000;
  const opts: RequestOptions = {
    method: o.method ?? 'GET',
    host: address,
    port: url.port ? Number(url.port) : 443,
    path: `${url.pathname}${url.search}`,
    servername: isIP(url.hostname.replace(/^\[|\]$/g, '')) ? undefined : url.hostname,
    headers: { host: url.host, 'user-agent': 'betazen-sip-controller', ...(o.headers ?? {}) },
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
    agent: false,
    ...(o.testing?.ca ? { ca: o.testing.ca } : {}),
  };
  return new Promise<SafeResponse>((resolve, reject) => {
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(total);
      fn();
    };
    const req = request(opts, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > o.maxBytes) {
          finish(() => reject(new SafeRequestError('too_large', 'the response is larger than allowed')));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => finish(() => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) })));
      res.on('error', (e) => finish(() => reject(new SafeRequestError('network', e.message))));
    });
    const total = setTimeout(() => {
      finish(() => reject(new SafeRequestError('timeout', 'the request timed out')));
      req.destroy();
    }, o.totalMs ?? timeoutMs);
    total.unref();
    if (o.idleMs) req.setTimeout(o.idleMs, () => req.destroy(new Error('idle timeout')));
    req.on('error', (e) => finish(() => reject(new SafeRequestError('network', e.message))));
    if (o.body && 'file' in o.body) {
      const rs = createReadStream(o.body.file);
      rs.on('error', (e) => {
        req.destroy();
        finish(() => reject(new SafeRequestError('network', `could not read the file: ${e.message}`)));
      });
      rs.pipe(req);
    } else {
      req.end(o.body);
    }
  });
}

/** GET with the limits the release check needs. */
export const safeGet: HttpsGetFn = async (url, o) => {
  const r = await safeRequest(url, { maxBytes: o.maxBytes, timeoutMs: o.timeoutMs ?? 15_000 });
  return { status: r.status, body: r.body };
};
