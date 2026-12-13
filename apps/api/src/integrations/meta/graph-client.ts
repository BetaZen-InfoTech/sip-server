import { createHmac } from 'node:crypto';
import { SafeRequestError, safeRequest } from '../../ops/safe-get';
import { META_GRAPH_HOST, scrub } from './model';

/**
 * Graph API client for WhatsApp Business Calling (ADR-52). Talks only to the fixed host
 * graph.facebook.com over https with certificate verification, never follows redirects, bounds time
 * and response size, sends the access token in the Authorization header together with an
 * `appsecret_proof`, and never puts a token, proof, SIP password or full URL with a query into an
 * error message or a log line. The transport is injectable so tests never reach the network.
 */

export type MetaHttpTransport = (req: { method: 'GET' | 'POST'; url: string; headers: Record<string, string>; body?: Buffer }) => Promise<{ status: number; body: Buffer }>;

export class MetaGraphError extends Error {
  override readonly name = 'MetaGraphError';
  constructor(
    readonly kind: 'network' | 'timeout' | 'too_large' | 'http' | 'graph' | 'invalid_response',
    message: string,
    readonly status: number | null,
    readonly code: number | null,
    readonly subcode: number | null,
    readonly fbtraceId: string | null,
  ) {
    super(message);
  }

  /** HTTP 401/403 or Graph code 190: the token is not (or no longer) valid. */
  get tokenInvalid(): boolean {
    return this.status === 401 || this.status === 403 || this.code === 190;
  }

  /** Graph codes 10 and 200-299: a permission is missing. */
  get permissionMissing(): boolean {
    return this.code === 10 || (this.code !== null && this.code >= 200 && this.code <= 299);
  }
}

export interface MetaSettingsRead {
  callingStatus: 'ENABLED' | 'DISABLED' | null;
  sipStatus: 'ENABLED' | 'DISABLED' | null;
  servers: { hostname: string; port: string; appId: string | null; password: string | null }[];
  srtp: string | null;
  callPermissionMode: string | null;
  callIconVisibility: string | null;
  restrictions: { type: string; expiration: string | null }[];
}

export interface MetaLivePermission {
  status: 'no_permission' | 'temporary' | 'permanent' | null;
  expiresAt: Date | null;
  startCall: { allowed: boolean | null; limits: { period: string; max: number; used: number; resetsAt: Date | null }[] };
}

export interface MetaPhoneNumberRead {
  id: string;
  display_phone_number?: string;
  verified_name?: string;
  platform_type?: string;
  quality_rating?: string;
  status?: string;
  health_status?: unknown;
}

const SEGMENT_RE = /^(\d{5,32}|settings|call_permissions|messages|phone_numbers|subscribed_apps)$/;
const VERSION_RE = /^v[0-9]{2}\.0$/;
const MAX_CONCURRENT = 4;
const MAX_WAITING = 16;

export interface MetaGraphClientOptions {
  version: string;
  token: string;
  appSecret: string | null;
  transport?: MetaHttpTransport;
  timeoutMs?: number;
  maxBytes?: number;
  /** Connection id: every client of the same connection shares one concurrency gate (design: 4 concurrent Graph requests per connection). */
  gateKey?: string;
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Meta sends expirations as epoch seconds or as an ISO string; both are accepted. */
function toDate(v: unknown): Date | null {
  if (typeof v === 'number' && Number.isFinite(v)) return new Date(v < 1e11 ? v * 1000 : v);
  if (typeof v === 'string' && v) {
    if (/^\d{9,13}$/.test(v)) return toDate(Number(v));
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

class Semaphore {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  constructor(private readonly max: number, private readonly maxWaiting = Infinity) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max && this.waiting.length >= this.maxWaiting) throw new MetaGraphError('network', 'too many Graph requests in flight for this connection; try again shortly', null, null, null, null);
    if (this.active >= this.max) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
}

const GATES = new Map<string, Semaphore>();
function gateFor(key: string | undefined): Semaphore {
  if (!key) return new Semaphore(MAX_CONCURRENT, MAX_WAITING);
  let g = GATES.get(key);
  if (!g) {
    g = new Semaphore(MAX_CONCURRENT, MAX_WAITING);
    GATES.set(key, g);
  }
  return g;
}

export class MetaGraphClient {
  private readonly o: Required<Omit<MetaGraphClientOptions, 'transport' | 'gateKey'>>;
  private readonly transport: MetaHttpTransport;
  private readonly gate: Semaphore;

  constructor(o: MetaGraphClientOptions) {
    if (!VERSION_RE.test(o.version)) throw new Error('invalid Graph API version');
    if (!o.token) throw new Error('an access token is required');
    this.gate = gateFor(o.gateKey);
    this.o = { version: o.version, token: o.token, appSecret: o.appSecret, timeoutMs: o.timeoutMs ?? 10_000, maxBytes: o.maxBytes ?? 262_144 };
    this.transport =
      o.transport ??
      (async (req) => {
        try {
          const r = await safeRequest(req.url, { method: req.method, headers: req.headers, ...(req.body ? { body: req.body } : {}), maxBytes: this.o.maxBytes, timeoutMs: this.o.timeoutMs });
          return { status: r.status, body: r.body };
        } catch (err) {
          if (err instanceof SafeRequestError) throw new MetaGraphError(err.code === 'timeout' ? 'timeout' : err.code === 'too_large' ? 'too_large' : 'network', `Graph API request failed (${err.code})`, null, null, null, null);
          throw new MetaGraphError('network', 'Graph API request failed', null, null, null, null);
        }
      });
  }

  /** HMAC-SHA256 of the access token with the app secret, hex (Meta's appsecret_proof). */
  proof(): string | null {
    return this.o.appSecret ? createHmac('sha256', this.o.appSecret).update(this.o.token).digest('hex') : null;
  }

  private url(parts: string[], query: Record<string, string> = {}): string {
    for (const p of parts) if (!SEGMENT_RE.test(p)) throw new Error('invalid Graph path segment');
    const q = { ...query };
    const proof = this.proof();
    if (proof) q.appsecret_proof = proof;
    const qs = Object.entries(q)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');
    return `https://${META_GRAPH_HOST}/${this.o.version}/${parts.join('/')}${qs ? `?${qs}` : ''}`;
  }

  private async call(method: 'GET' | 'POST', parts: string[], query: Record<string, string> = {}, body?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const url = this.url(parts, query);
    const headers: Record<string, string> = { authorization: `Bearer ${this.o.token}`, accept: 'application/json' };
    let payload: Buffer | undefined;
    if (body !== undefined) {
      payload = Buffer.from(JSON.stringify(body), 'utf8');
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(payload.length);
    }
    let timer: NodeJS.Timeout | undefined;
    const res = await this.gate.run(() =>
      Promise.race([
        this.transport({ method, url, headers, ...(payload ? { body: payload } : {}) }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new MetaGraphError('timeout', 'Graph API request timed out', null, null, null, null)), this.o.timeoutMs);
          timer.unref();
        }),
      ]).finally(() => clearTimeout(timer)),
    ).catch((err: unknown) => {
      if (err instanceof MetaGraphError) throw err;
      throw new MetaGraphError('network', 'Graph API request failed', null, null, null, null);
    });
    if (res.body.length > this.o.maxBytes) throw new MetaGraphError('too_large', 'Graph API response is larger than allowed', res.status, null, null, null);
    let json: unknown = null;
    try {
      json = res.body.length ? JSON.parse(res.body.toString('utf8')) : null;
    } catch {
      json = undefined;
    }
    const root = obj(json);
    const e = obj(root?.error);
    if (e) {
      throw new MetaGraphError('graph', scrub(str(e.message) ?? 'Graph API error'), res.status, typeof e.code === 'number' ? e.code : null, typeof e.error_subcode === 'number' ? e.error_subcode : null, str(e.fbtrace_id));
    }
    if (res.status < 200 || res.status >= 300) throw new MetaGraphError('http', `Graph API answered HTTP ${res.status}`, res.status, null, null, null);
    if (!root) throw new MetaGraphError('invalid_response', 'Graph API response is not a JSON object', res.status, null, null, null);
    return root;
  }

  async getPhoneNumber(pnid: string): Promise<MetaPhoneNumberRead> {
    const r = await this.call('GET', [pnid], { fields: 'display_phone_number,verified_name,quality_rating,platform_type,status,health_status' });
    const id = str(r.id);
    if (!id) throw new MetaGraphError('invalid_response', 'the phone number response has no id', null, null, null, null);
    const out: MetaPhoneNumberRead = { id };
    for (const k of ['display_phone_number', 'verified_name', 'platform_type', 'quality_rating', 'status'] as const) {
      const v = str(r[k]);
      if (v !== null) out[k] = v;
    }
    if (r.health_status !== undefined) out.health_status = r.health_status;
    return out;
  }

  /** The messaging limit tier is deprecated at Meta and read from its successor field; any failure means "unknown". */
  async getMessagingLimit(pnid: string): Promise<string | null> {
    try {
      const r = await this.call('GET', [pnid], { fields: 'whatsapp_business_manager_messaging_limit' });
      const v = r.whatsapp_business_manager_messaging_limit;
      return typeof v === 'string' ? v : v !== undefined && v !== null ? JSON.stringify(v).slice(0, 80) : null;
    } catch {
      return null;
    }
  }

  async getWaba(wabaId: string): Promise<{ id: string; name?: string }> {
    const r = await this.call('GET', [wabaId], { fields: 'id,name' });
    const id = str(r.id);
    if (!id) throw new MetaGraphError('invalid_response', 'the WABA response has no id', null, null, null, null);
    const name = str(r.name);
    return name ? { id, name } : { id };
  }

  async listWabaPhoneNumbers(wabaId: string): Promise<string[]> {
    const r = await this.call('GET', [wabaId, 'phone_numbers'], { fields: 'id', limit: '100' });
    return arr(r.data)
      .map((d) => str(obj(d)?.id))
      .filter((v): v is string => v !== null);
  }

  /** App ids subscribed to the WABA. Both documented shapes are read (data[].id and data[].whatsapp_business_api_data.id); verify live. */
  async getSubscribedApps(wabaId: string): Promise<string[]> {
    const r = await this.call('GET', [wabaId, 'subscribed_apps']);
    const out: string[] = [];
    for (const d of arr(r.data)) {
      const o = obj(d);
      const nested = str(obj(o?.whatsapp_business_api_data)?.id);
      const flat = str(o?.id);
      if (nested) out.push(nested);
      else if (flat) out.push(flat);
    }
    return out;
  }

  async getSettings(pnid: string, includeSipCredentials: boolean): Promise<MetaSettingsRead> {
    const r = await this.call('GET', [pnid, 'settings'], includeSipCredentials ? { include_sip_credentials: 'true' } : {});
    const calling = obj(r.calling) ?? {};
    const sip = obj(calling.sip) ?? {};
    const en = (v: unknown): 'ENABLED' | 'DISABLED' | null => (v === 'ENABLED' || v === 'DISABLED' ? v : null);
    return {
      callingStatus: en(calling.status),
      sipStatus: en(sip.status),
      servers: arr(sip.servers).flatMap((s) => {
        const o = obj(s);
        const hostname = str(o?.hostname);
        if (!o || !hostname) return [];
        const port = typeof o.port === 'number' ? String(o.port) : (str(o.port) ?? '');
        return [{ hostname, port, appId: str(o.app_id) ?? (typeof o.app_id === 'number' ? String(o.app_id) : null), password: str(o.sip_user_password) }];
      }),
      srtp: str(calling.srtp_key_exchange_protocol),
      callPermissionMode: str(calling.call_permission_mode),
      callIconVisibility: str(calling.call_icon_visibility),
      restrictions: arr(obj(calling.restrictions)?.restrictions_list ?? calling.restrictions).flatMap((x) => {
        const o = obj(x);
        const type = str(o?.type);
        return type ? [{ type, expiration: str(o?.expiration) ?? (typeof o?.expiration === 'number' ? String(o.expiration) : null) }] : [];
      }),
    };
  }

  async postSettings(pnid: string, calling: Record<string, unknown>): Promise<void> {
    const r = await this.call('POST', [pnid, 'settings'], {}, { calling });
    if (r.success !== true) throw new MetaGraphError('invalid_response', 'Graph API did not confirm the settings change', null, null, null, null);
  }

  async getCallPermission(pnid: string, waDigits: string): Promise<MetaLivePermission> {
    if (!/^[1-9][0-9]{6,14}$/.test(waDigits)) throw new Error('invalid WhatsApp user number');
    const r = await this.call('GET', [pnid, 'call_permissions'], { user_wa_id: waDigits });
    const p = obj(r.permission) ?? {};
    const status = p.status === 'no_permission' || p.status === 'temporary' || p.status === 'permanent' ? p.status : null;
    // Documented as `expiration` in the table and `expiration_time` in the sample: both are read.
    const expiresAt = toDate(p.expiration ?? p.expiration_time);
    const start = arr(r.actions)
      .map(obj)
      .find((a) => a?.action_name === 'start_call');
    const limits = arr(start?.limits).flatMap((l) => {
      const o = obj(l);
      if (!o || typeof o.max_allowed !== 'number') return [];
      return [{ period: str(o.time_period) ?? '', max: o.max_allowed, used: typeof o.current_usage === 'number' ? o.current_usage : 0, resetsAt: toDate(o.limit_expiration_time) }];
    });
    return { status, expiresAt, startCall: { allowed: typeof start?.can_perform_action === 'boolean' ? start.can_perform_action : null, limits } };
  }

  async sendMessage(pnid: string, body: Record<string, unknown>): Promise<{ messageId: string | null }> {
    const r = await this.call('POST', [pnid, 'messages'], {}, body);
    return { messageId: str(obj(arr(r.messages)[0])?.id) };
  }
}
