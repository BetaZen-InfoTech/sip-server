import { readEnvFile } from '../config';

/**
 * Asterisk REST Interface client (loopback only). REST calls use fetch with a hard timeout; the
 * event stream uses Node's built-in WebSocket. Every path value is validated and encoded, every
 * query string is built with URLSearchParams, so nothing a caller or a channel name carries can
 * change which ARI resource is addressed.
 */

export interface AriConfig {
  baseUrl: string; // http://127.0.0.1:8088/ari
  user: string;
  password: string;
}

const LOOPBACK_BASE = /^http:\/\/(127\.\d+\.\d+\.\d+|localhost|\[::1\])(:\d+)?(\/|$)/i;

export type AriConfigResult = { ok: true; config: AriConfig } | { ok: false; error: string };

/** ARI settings from runtime.env; never returns credentials for a non-loopback URL. */
export function loadAriConfig(envFile: string): AriConfigResult {
  const env = readEnvFile(envFile);
  if (!env.ARI_URL || !env.ARI_USER || !env.ARI_PASSWORD) return { ok: false, error: 'ARI is not configured' };
  const base = env.ARI_URL.replace(/\/+$/, '');
  if (!LOOPBACK_BASE.test(`${base}/`)) return { ok: false, error: 'ARI_URL must point to loopback' };
  return { ok: true, config: { baseUrl: base, user: env.ARI_USER, password: env.ARI_PASSWORD } };
}

export class AriError extends Error {
  override readonly name = 'AriError';
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** ARI identifiers: channel and bridge ids we generate, Asterisk unique ids, recording names. */
const SEGMENT_RE = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,128}$/;
export function seg(value: string): string {
  // 400, not 0: a bad identifier is the caller's mistake, not an unreachable Asterisk.
  if (!SEGMENT_RE.test(value)) throw new AriError(400, 'invalid identifier');
  return encodeURIComponent(value);
}

export type Query = Record<string, string | number | boolean | undefined>;

export interface AriEvent {
  type: string;
  [key: string]: unknown;
}

export interface AriSocketHandlers {
  onOpen(): void;
  onEvent(ev: AriEvent): void;
  onClose(reason: string): void;
}

export interface AriSocket {
  close(): void;
}

export interface AriClientOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class AriClient {
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(
    readonly config: AriConfig,
    opts: AriClientOptions = {},
  ) {
    this.timeoutMs = opts.timeoutMs ?? 5000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { authorization: `Basic ${Buffer.from(`${this.config.user}:${this.config.password}`).toString('base64')}`, ...extra };
  }

  private url(path: string, query?: Query): string {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) qs.set(k, String(v));
    const s = qs.toString();
    return `${this.config.baseUrl}${path}${s ? `?${s}` : ''}`;
  }

  /** One REST call. 2xx returns the parsed JSON body (or undefined for 204); anything else throws AriError. */
  async request<T = unknown>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, query?: Query, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.url(path, query), {
        method,
        headers: this.headers(body === undefined ? {} : { 'content-type': 'application/json' }),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new AriError(0, `ARI unreachable (${err instanceof Error ? err.name : 'error'})`);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let msg = `ARI responded ${res.status}`;
      try {
        const m = (JSON.parse(text) as { message?: unknown }).message;
        if (typeof m === 'string') msg = `${msg}: ${m.slice(0, 200)}`;
      } catch {
        /* not JSON */
      }
      throw new AriError(res.status, msg);
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new AriError(res.status, 'ARI returned a response that is not JSON');
    }
  }

  /** Raw response for a binary body (stored recording file). The caller must consume or cancel the body. */
  async stream(path: string, query?: Query): Promise<Response> {
    let res: Response;
    // The deadline covers the response headers only: a recording can be hundreds of megabytes and
    // must not be cut off while its body is still flowing.
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      res = await this.fetchImpl(this.url(path, query), { method: 'GET', headers: this.headers(), signal: ctl.signal });
    } catch (err) {
      throw new AriError(0, `ARI unreachable (${err instanceof Error ? err.name : 'error'})`);
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new AriError(res.status, `ARI responded ${res.status}`);
    }
    return res;
  }

  /** Subscribes to this Stasis application's events. `subscribeAll` stays false: only our own channels are delivered. */
  connectSocket(app: string, h: AriSocketHandlers): AriSocket {
    const wsBase = this.config.baseUrl.replace(/^http:/, 'ws:');
    const qs = new URLSearchParams({ app, subscribeAll: 'false', api_key: `${this.config.user}:${this.config.password}` });
    const ws = new WebSocket(`${wsBase}/events?${qs.toString()}`);
    let closed = false;
    const done = (reason: string) => {
      if (closed) return;
      closed = true;
      h.onClose(reason);
    };
    ws.onopen = () => h.onOpen();
    ws.onmessage = (m) => {
      if (typeof m.data !== 'string') return;
      try {
        const ev = JSON.parse(m.data) as unknown;
        if (ev && typeof ev === 'object' && typeof (ev as { type?: unknown }).type === 'string') h.onEvent(ev as AriEvent);
      } catch {
        /* a malformed event is dropped, never fatal */
      }
    };
    ws.onerror = () => done('socket error');
    ws.onclose = (e) => done(`socket closed (${e.code})`);
    return {
      close: () => {
        closed = true;
        try {
          ws.close();
        } catch {
          /* already closed */
        }
      },
    };
  }

  // ---- thin typed helpers used by more than one caller

  info(): Promise<{ system?: { entity_id?: string }; status?: { startup_time?: string } }> {
    return this.request('GET', '/asterisk/info');
  }
  channels(): Promise<AriChannel[]> {
    return this.request('GET', '/channels');
  }
  bridges(): Promise<AriBridge[]> {
    return this.request('GET', '/bridges');
  }
  hangup(channelId: string, reasonCode?: number): Promise<void> {
    return this.request('DELETE', `/channels/${seg(channelId)}`, reasonCode === undefined ? undefined : { reason_code: reasonCode });
  }
}

export interface AriChannel {
  id: string;
  name: string;
  state: string;
  caller?: { name?: string; number?: string };
  connected?: { name?: string; number?: string };
  dialplan?: { context?: string; exten?: string; priority?: number; app_name?: string; app_data?: string };
  creationtime?: string;
  [k: string]: unknown;
}
export interface AriBridge {
  id: string;
  bridge_type?: string;
  channels?: string[];
  [k: string]: unknown;
}
