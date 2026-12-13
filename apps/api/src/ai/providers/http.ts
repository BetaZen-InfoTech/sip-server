import { request as httpsRequest } from 'node:https';
import type { IncomingMessage } from 'node:http';
import WebSocket from 'ws';
import type { ProviderKind } from '../contracts';
import { PROVIDER_CATALOG } from './catalog';
import { ProviderError } from './types';

export const MAX_JSON_BYTES = 2 * 1024 * 1024;
export const MAX_AUDIO_BYTES = 50 * 1024 * 1024;

export interface ProviderHttpOptions {
  /** Azure OpenAI only: the owner's resource host. Must match the catalog host pattern; never used for any other kind. */
  host?: string;
  /** Internal: a sibling client for another fixed origin of the same kind (see forOrigin). */
  origin?: string;
  /** Tests only (AiModuleOptions.testing): fake origin and a CA for it. Never taken from config, the database or the API. */
  testOrigin?: string;
  ca?: string;
}

/** Removes the key and anything shaped like a secret, and caps the length. */
export function scrub(text: string, key?: string): string {
  let t = text;
  if (key && key.length >= 4) t = t.split(key).join('***');
  t = t.replace(/\b(sk|pk|xi|AIza)[-_A-Za-z0-9]{8,}/g, '***').replace(/(bearer|token)\s+[A-Za-z0-9._-]{8,}/gi, '$1 ***');
  return t.replace(/\s+/g, ' ').slice(0, 300);
}

export interface CallOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

export function mapStatus(status: number, body: string, retryAfter: string | undefined, key: string): ProviderError {
  const msg = scrub(body, key);
  const wait = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : null;
  if (status === 401 || status === 403) return new ProviderError('auth_failed', `the provider rejected the API key (${status})`, status);
  if (status === 429) return new ProviderError('rate_limited', 'the provider rate limit was hit', status, wait);
  if (status === 404 && /model/i.test(body)) return new ProviderError('model_not_found', `model not found: ${msg}`, status);
  if (status >= 500) return new ProviderError('unavailable', `the provider is unavailable (${status})`, status);
  return new ProviderError('bad_request', `the provider refused the request (${status}): ${msg}`, status);
}

/**
 * HTTPS and WebSocket client for one provider key. Origin from the catalog only, key only in headers,
 * redirects are never followed, timeouts and size caps apply to every call (ADR-39).
 */
export class ProviderHttp {
  private readonly base: URL;

  constructor(
    private readonly kind: ProviderKind,
    private readonly apiKey: string,
    private readonly o: ProviderHttpOptions = {},
  ) {
    const entry = PROVIDER_CATALOG[kind];
    let origin: string;
    if (entry.hostPattern) {
      // The origin is owner-entered for this kind, so it is checked against the documented pattern every time (ADR-39, ADR-115).
      if (!o.host || !entry.hostPattern.test(o.host)) throw new ProviderError('bad_request', `the endpoint host must look like ${entry.hostExample}`);
      origin = o.testOrigin ?? `https://${o.host}`;
    } else {
      origin = o.testOrigin ?? o.origin ?? entry.origins.find((x) => x.startsWith('https://'))!;
      if (!o.testOrigin && !entry.origins.includes(origin)) throw new ProviderError('bad_request', 'origin is not one of the provider origins');
    }
    this.base = new URL(origin);
  }

  /** Client for another fixed origin of the same provider kind (Google Cloud has one host per API). */
  forOrigin(origin: string): ProviderHttp {
    return new ProviderHttp(this.kind, this.apiKey, { ...this.o, origin });
  }

  private authHeaders(): Record<string, string> {
    return PROVIDER_CATALOG[this.kind].authHeader(this.apiKey);
  }

  /** Low-level request; resolves with the response once headers arrived. The caller must consume the body. */
  async open(method: string, path: string, body: Buffer | string | undefined, opts: CallOptions = {}): Promise<IncomingMessage> {
    const st = { reused: false };
    try {
      return await this.openOnce(method, path, body, opts, st);
    } catch (e) {
      // Only a REUSED kept-alive socket that the provider had already closed is reset before any response; one fresh attempt is
      // safe then. A reset on a fresh connection may have reached the provider, so it is never repeated (no double billing).
      if (st.reused && e instanceof ProviderError && e.code === 'unreachable' && /ECONNRESET|EPIPE/.test(e.message) && !opts.signal?.aborted) return this.openOnce(method, path, body, opts, { reused: false });
      throw e;
    }
  }

  private openOnce(method: string, path: string, body: Buffer | string | undefined, opts: CallOptions = {}, st: { reused: boolean } = { reused: false }): Promise<IncomingMessage> {
    if (!path.startsWith('/')) throw new ProviderError('bad_request', 'invalid path');
    const timeoutMs = opts.timeoutMs ?? 20_000;
    return new Promise((resolve, reject) => {
      const req = httpsRequest(
        {
          protocol: 'https:',
          hostname: this.base.hostname,
          port: this.base.port || 443,
          path,
          method,
          ca: this.o.ca,
          headers: { ...this.authHeaders(), ...(body !== undefined ? { 'content-length': String(Buffer.byteLength(body)) } : {}), ...(opts.headers ?? {}) },
          timeout: 5000, // connect/idle socket timeout
          signal: opts.signal,
        },
        (res) => {
          clearTimeout(deadline);
          const st = res.statusCode ?? 0;
          if (st >= 300 && st < 400) {
            res.resume();
            reject(new ProviderError('bad_response', 'the provider tried to redirect; redirects are refused'));
            return;
          }
          resolve(res);
        },
      );
      const deadline = setTimeout(() => req.destroy(new ProviderError('timeout', 'the provider did not answer in time')), timeoutMs);
      req.on('timeout', () => req.destroy(new ProviderError('timeout', 'connection to the provider timed out')));
      req.on('error', (e) => {
        clearTimeout(deadline);
        if (e instanceof ProviderError) reject(e);
        else if (opts.signal?.aborted) reject(new ProviderError('timeout', 'request aborted'));
        else reject(new ProviderError('unreachable', `cannot reach the provider (${(e as NodeJS.ErrnoException).code ?? 'error'})`));
      });
      req.on('socket', () => {
        st.reused = req.reusedSocket === true;
      });
      if (body !== undefined) req.write(body);
      req.end();
    });
  }

  static async readAll(res: IncomingMessage, maxBytes: number): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let n = 0;
    for await (const c of res) {
      n += (c as Buffer).length;
      if (n > maxBytes) {
        res.destroy();
        throw new ProviderError('bad_response', 'the provider response is too large');
      }
      chunks.push(c as Buffer);
    }
    return Buffer.concat(chunks);
  }

  /** Reads the error body of a non-2xx response and throws the mapped ProviderError. */
  private async fail(res: IncomingMessage): Promise<never> {
    const text = (await ProviderHttp.readAll(res, 16 * 1024).catch(() => Buffer.alloc(0))).toString('utf8');
    const ra = res.headers['retry-after'];
    throw mapStatus(res.statusCode ?? 0, text, Array.isArray(ra) ? ra[0] : ra, this.apiKey);
  }

  async json<T>(method: string, path: string, body?: unknown, opts: CallOptions = {}): Promise<T> {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const res = await this.open(method, path, payload, { ...opts, headers: { accept: 'application/json', ...(payload !== undefined ? { 'content-type': 'application/json' } : {}), ...(opts.headers ?? {}) } });
    if ((res.statusCode ?? 0) >= 400) return this.fail(res);
    const raw = await ProviderHttp.readAll(res, opts.maxBytes ?? MAX_JSON_BYTES);
    try {
      return JSON.parse(raw.toString('utf8')) as T;
    } catch {
      throw new ProviderError('bad_response', 'the provider returned a response that is not JSON');
    }
  }

  async bytes(method: string, path: string, body: Buffer | string | undefined, opts: CallOptions = {}): Promise<Buffer> {
    const res = await this.open(method, path, body, opts);
    if ((res.statusCode ?? 0) >= 400) return this.fail(res);
    return ProviderHttp.readAll(res, opts.maxBytes ?? MAX_AUDIO_BYTES);
  }

  /** Streaming body (audio or SSE). The caller iterates the result; non-2xx throws before any chunk. */
  async stream(method: string, path: string, body: Buffer | string | undefined, opts: CallOptions = {}): Promise<AsyncIterable<Buffer>> {
    const res = await this.open(method, path, body, opts);
    if ((res.statusCode ?? 0) >= 400) return this.fail(res);
    const max = opts.maxBytes ?? MAX_AUDIO_BYTES;
    return (async function* () {
      let n = 0;
      for await (const c of res) {
        n += (c as Buffer).length;
        if (n > max) {
          res.destroy();
          throw new ProviderError('bad_response', 'the provider response is too large');
        }
        yield c as Buffer;
      }
    })();
  }

  /** WebSocket to the provider (same origin rule). The key travels in a header, never in the URL. */
  ws(path: string, headers: Record<string, string> = {}): WebSocket {
    if (!path.startsWith('/')) throw new ProviderError('bad_request', 'invalid path');
    const url = `wss://${this.base.host}${path}`;
    return new WebSocket(url, { headers: { ...this.authHeaders(), ...headers }, handshakeTimeout: 5000, maxPayload: 4 * 1024 * 1024, ca: this.o.ca, followRedirects: false });
  }

  get keyForScrub(): string {
    return this.apiKey;
  }
}
