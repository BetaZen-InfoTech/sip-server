import { createHash, createHmac } from 'node:crypto';
import { safeRequest, type SafeResponse } from './safe-get';

/**
 * Minimal S3-compatible client (AWS Signature V4, service "s3"): put, head, get (small objects),
 * delete and list. Used for off-site copies of the already-encrypted backups (ADR-47/45): only
 * ciphertext and the public sidecar ever leave the server. The transport is injectable for tests.
 */

export const MAX_SINGLE_PUT = 5 * 1024 ** 3;

export interface S3Request {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: Buffer | { file: string };
  maxBytes: number;
  allowPrivate: boolean;
}
export interface S3Transport {
  send(req: S3Request): Promise<SafeResponse>;
}

export const defaultS3Transport: S3Transport = {
  send: (r) => safeRequest(r.url, { method: r.method, headers: r.headers, body: r.body, maxBytes: r.maxBytes, allowPrivate: r.allowPrivate, timeoutMs: 20_000, totalMs: 6 * 3600_000, idleMs: 120_000 }),
};

export class S3Error extends Error {
  override readonly name = 'S3Error';
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  pathStyle: boolean;
  allowPrivateEndpoint: boolean;
}
export interface S3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
}

const sha256hex = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data, 'utf8').digest();

/** RFC 3986 encoding as AWS requires; `/` is kept in paths. */
export function awsEncode(s: string, keepSlash = false): string {
  let out = '';
  for (const b of Buffer.from(s, 'utf8')) {
    const c = String.fromCharCode(b);
    if (/[A-Za-z0-9_.~-]/.test(c) || (keepSlash && c === '/')) out += c;
    else out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

export interface SignInput {
  method: string;
  host: string;
  path: string;
  query: [string, string][];
  headers: Record<string, string>;
  payloadHash: string;
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
  amzDate: string;
}

/** Returns the headers to send, including x-amz-date and Authorization. */
export function signV4(i: SignInput): { headers: Record<string, string>; canonicalRequest: string; signature: string } {
  const date = i.amzDate.slice(0, 8);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...i.headers, host: i.host, 'x-amz-date': i.amzDate })) headers[k.toLowerCase()] = v.trim().replace(/\s+/g, ' ');
  if (!headers['x-amz-content-sha256']) headers['x-amz-content-sha256'] = i.payloadHash;
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((n) => `${n}:${headers[n]}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalQuery = [...i.query]
    .map(([k, v]) => [awsEncode(k), awsEncode(v)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const canonicalRequest = [i.method, i.path, canonicalQuery, canonicalHeaders, signedHeaders, i.payloadHash].join('\n');
  const scope = `${date}/${i.region}/${i.service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', i.amzDate, scope, sha256hex(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${i.secretAccessKey}`, date);
  const kRegion = hmac(kDate, i.region);
  const kService = hmac(kRegion, i.service);
  const kSigning = hmac(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(toSign, 'utf8').digest('hex');
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${i.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { headers, canonicalRequest, signature };
}

const amzDateOf = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');

export interface S3Object {
  key: string;
  size: number;
  lastModified: string | null;
}

const xmlDecode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

export class S3Client {
  constructor(
    private readonly cfg: S3Config,
    private readonly creds: S3Credentials,
    private readonly transport: S3Transport = defaultS3Transport,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Where a key lives: virtual-hosted (bucket.host/key) or path style (host/bucket/key). */
  target(key: string): { url: string; host: string; path: string } {
    const ep = new URL(this.cfg.endpoint);
    const host = this.cfg.pathStyle ? ep.host : `${this.cfg.bucket}.${ep.host}`;
    const path = this.cfg.pathStyle ? `/${awsEncode(this.cfg.bucket)}${key ? `/${awsEncode(key, true)}` : '/'}` : `/${awsEncode(key, true)}`;
    return { url: `https://${host}${path}`, host, path };
  }

  private async call(method: string, key: string, o: { query?: [string, string][]; headers?: Record<string, string>; body?: Buffer | { file: string }; payloadHash?: string; maxBytes?: number } = {}): Promise<SafeResponse> {
    const t = this.target(key);
    const query = o.query ?? [];
    const payloadHash = o.payloadHash ?? sha256hex(Buffer.alloc(0));
    const signed = signV4({ method, host: t.host, path: t.path, query, headers: o.headers ?? {}, payloadHash, region: this.cfg.region, service: 's3', ...this.creds, amzDate: amzDateOf(this.now()) });
    const qs = query.length ? `?${query.map(([k, v]) => `${awsEncode(k)}=${awsEncode(v)}`).join('&')}` : '';
    const send = { ...signed.headers };
    delete send.host;
    const res = await this.transport.send({ method, url: `${t.url}${qs}`, headers: send, body: o.body, maxBytes: o.maxBytes ?? 1_048_576, allowPrivate: this.cfg.allowPrivateEndpoint });
    if (res.status >= 300 && !(method === 'HEAD' && res.status === 404) && !(method === 'GET' && res.status === 404)) {
      const text = res.body.toString('utf8');
      const code = /<Code>([A-Za-z0-9]{1,64})<\/Code>/.exec(text)?.[1] ?? `http_${res.status}`;
      throw new S3Error(res.status, code, `the storage service answered ${res.status} ${code}`);
    }
    return res;
  }

  async put(key: string, filePath: string, bytes: number, sha256Hex: string): Promise<void> {
    if (bytes > MAX_SINGLE_PUT) throw new S3Error(413, 'too_large', 'objects over 5 GiB need multipart upload, which is not implemented');
    await this.call('PUT', key, {
      headers: { 'content-length': String(bytes), 'content-type': 'application/octet-stream', 'x-amz-content-sha256': sha256Hex, 'x-amz-meta-sha256': sha256Hex },
      body: { file: filePath },
      payloadHash: sha256Hex,
    });
  }

  async putBuffer(key: string, data: Buffer, meta: Record<string, string> = {}): Promise<void> {
    const h = sha256hex(data);
    const headers: Record<string, string> = { 'content-length': String(data.length), 'content-type': 'application/octet-stream', 'x-amz-content-sha256': h };
    for (const [k, v] of Object.entries(meta)) headers[`x-amz-meta-${k}`] = v;
    await this.call('PUT', key, { headers, body: data, payloadHash: h });
  }

  async head(key: string): Promise<{ bytes: number; sha256: string | null } | null> {
    const r = await this.call('HEAD', key);
    if (r.status === 404) return null;
    const len = Number(r.headers['content-length']);
    const meta = r.headers['x-amz-meta-sha256'];
    return { bytes: Number.isFinite(len) ? len : 0, sha256: typeof meta === 'string' ? meta : null };
  }

  async get(key: string, maxBytes: number): Promise<Buffer | null> {
    const r = await this.call('GET', key, { maxBytes });
    return r.status === 404 ? null : r.body;
  }

  async delete(key: string): Promise<void> {
    await this.call('DELETE', key);
  }

  async list(prefix: string, maxKeys = 1000): Promise<S3Object[]> {
    const r = await this.call('GET', '', { query: [['list-type', '2'], ['max-keys', String(Math.min(1000, maxKeys))], ['prefix', prefix]], maxBytes: 4 * 1024 * 1024 });
    const xml = r.body.toString('utf8');
    const out: S3Object[] = [];
    for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const c = m[1]!;
      const key = /<Key>([^<]{1,1024})<\/Key>/.exec(c)?.[1];
      const size = Number(/<Size>([0-9]{1,15})<\/Size>/.exec(c)?.[1]);
      if (key && Number.isFinite(size)) out.push({ key: xmlDecode(key), size, lastModified: /<LastModified>([^<]{1,40})<\/LastModified>/.exec(c)?.[1] ?? null });
    }
    return out;
  }
}
