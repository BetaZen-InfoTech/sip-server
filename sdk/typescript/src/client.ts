import type {
  ActiveCallsResponse,
  AnswerCallRequest,
  AnswerCallResponse,
  Call,
  ChannelsUsage,
  CreateCallRequest,
  CreateCallResponse,
  CreateVoiceAccountRequest,
  CreateWebrtcSessionRequest,
  CreateWebrtcSessionResponse,
  CreateWebrtcWsTicketRequest,
  CreateWebrtcWsTicketResponse,
  Device,
  ErrorCode,
  ListCallsQuery,
  ListCallsResponse,
  GetCallRingResponse,
  ListDevicesQuery,
  ListDevicesResponse,
  ListDidsQuery,
  ListDidsResponse,
  ListTenantsQuery,
  ListTenantsResponse,
  ListVoiceAccountsQuery,
  ListVoiceAccountsResponse,
  ListWebhooksResponse,
  Me,
  RegisterDeviceRequest,
  RegisterDeviceResponse,
  RejectCallRequest,
  RejectCallResponse,
  RejoinCallRequest,
  RejoinCallResponse,
  Tenant,
  UpdateDeviceTokenRequest,
  UpdateVoiceAccountRequest,
  UsageQuery,
  UsageResponse,
  VoiceAccount,
  VoiceAccountCreated,
} from './types.gen.ts';
import { AiApi, BillingApi, BizenlyApi, CallControlApi, IvrApi, MetaApi, RecordingsApi, DidRoutesApi } from './bizenly.ts';

export interface ClientOptions {
  /** API base URL, e.g. https://sip-api.example.com (no trailing path). */
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  /** Scopes to request; default: everything the application was granted. */
  scopes?: string[];
  /** Replace the global fetch (tests, proxies). */
  fetch?: typeof fetch;
  /** Retries of 429 and 503 answers. Default 2. */
  maxRetries?: number;
  /** Replace the wait between retries (tests). */
  sleep?: (ms: number) => Promise<void>;
  /** Replace the clock (tests). */
  now?: () => number;
  /** Sent as X-Bizenly-Integration-Version on every request (pins the /v1/integrations/bizenly contract). Default: the version of this SDK. */
  integrationVersion?: string;
}

export interface RequestOptions {
  /** Used for the Idempotency-Key header of a POST; generated when omitted. */
  idempotencyKey?: string;
}

/** The Bizenly integration contract version this SDK was written against. */
export const BIZENLY_INTEGRATION_VERSION = '2026-12-01';

/** Any non-2xx answer from the API. */
export class BetaZenApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode | string;
  readonly requestId: string | undefined;
  readonly fields: { path: string; message: string }[];
  readonly retryAfter: number | undefined;
  readonly details: Record<string, unknown>;

  constructor(status: number, code: string, message: string, requestId?: string, fields: { path: string; message: string }[] = [], retryAfter?: number, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'BetaZenApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.fields = fields;
    this.retryAfter = retryAfter;
    this.details = details;
  }
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function queryString(q: object | undefined): string {
  if (!q) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

export class BetaZenClient {
  readonly #baseUrl: string;
  readonly #clientId: string;
  readonly #clientSecret: string;
  readonly #scopes: string[] | undefined;
  readonly #fetch: typeof fetch;
  readonly #maxRetries: number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #now: () => number;
  readonly #integrationVersion: string;
  #token: { value: string; expiresAt: number } | null = null;
  #tokenInFlight: Promise<string> | null = null;

  constructor(o: ClientOptions) {
    this.#baseUrl = o.baseUrl.replace(/\/+$/, '');
    this.#clientId = o.clientId;
    this.#clientSecret = o.clientSecret;
    this.#scopes = o.scopes;
    this.#fetch = o.fetch ?? globalThis.fetch.bind(globalThis);
    this.#maxRetries = o.maxRetries ?? 2;
    this.#sleep = o.sleep ?? defaultSleep;
    this.#now = o.now ?? Date.now;
    this.#integrationVersion = o.integrationVersion ?? BIZENLY_INTEGRATION_VERSION;
  }

  // ------------------------------------------------------------------ token

  /** The current access token; fetched or refreshed when it expires within 60 s. */
  async getAccessToken(): Promise<string> {
    if (this.#token && this.#token.expiresAt - 60_000 > this.#now()) return this.#token.value;
    this.#tokenInFlight ??= this.#fetchToken().finally(() => {
      this.#tokenInFlight = null;
    });
    return this.#tokenInFlight;
  }

  async #fetchToken(): Promise<string> {
    const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: this.#clientId, client_secret: this.#clientSecret });
    if (this.#scopes?.length) body.set('scope', this.#scopes.join(' '));
    const res = await this.#fetch(`${this.#baseUrl}/v1/auth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body });
    const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
    if (!res.ok || !json.access_token) {
      throw new BetaZenApiError(res.status, json.error ?? 'token_error', json.error_description ?? 'could not get an access token', res.headers.get('x-request-id') ?? undefined);
    }
    this.#token = { value: json.access_token, expiresAt: this.#now() + (json.expires_in ?? 3600) * 1000 };
    return json.access_token;
  }

  // ------------------------------------------------------------------ transport

  async request<T>(method: 'GET' | 'POST' | 'PATCH', path: string, o: { query?: object; body?: unknown; idempotencyKey?: string; noIdempotency?: boolean } = {}): Promise<T> {
    const url = `${this.#baseUrl}/v1/${path}${queryString(o.query)}`;
    // One key per logical request: retries reuse it, so a retried POST never acts twice.
    const key = method === 'POST' && !o.noIdempotency ? (o.idempotencyKey ?? crypto.randomUUID()) : undefined;
    let tokenRetried = false;
    for (let attempt = 0; ; attempt++) {
      const token = await this.getAccessToken();
      const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: 'application/json', 'x-bizenly-integration-version': this.#integrationVersion };
      if (o.body !== undefined) headers['content-type'] = 'application/json';
      if (key) headers['idempotency-key'] = key;
      const res = await this.#fetch(url, { method, headers, ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}) });
      if (res.ok) {
        if (res.status === 204) return undefined as T;
        return (await res.json()) as T;
      }
      const parsed = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string; fields?: { path: string; message: string }[] } & Record<string, unknown>; requestId?: string };
      const retryAfterHeader = Number(res.headers.get('retry-after'));
      const retryAfter = Number.isFinite(retryAfterHeader) && retryAfterHeader > 0 ? retryAfterHeader : undefined;
      if (res.status === 401 && parsed.error?.code === 'invalid_token' && !tokenRetried) {
        tokenRetried = true;
        this.#token = null;
        continue;
      }
      if ((res.status === 429 || res.status === 503) && attempt < this.#maxRetries) {
        await this.#sleep(retryAfter ? retryAfter * 1000 : 500 * 2 ** attempt);
        continue;
      }
      const { code, message, fields, ...rest } = parsed.error ?? {};
      throw new BetaZenApiError(res.status, code ?? `http_${res.status}`, message ?? res.statusText, parsed.requestId ?? res.headers.get('x-request-id') ?? undefined, fields ?? [], retryAfter, rest);
    }
  }

  // ------------------------------------------------------------------ resources

  me(): Promise<Me> {
    return this.request('GET', 'me');
  }

  readonly tenants = {
    list: (q?: ListTenantsQuery): Promise<ListTenantsResponse> => this.request('GET', 'tenants', { query: q }),
    get: (id: string): Promise<Tenant> => this.request('GET', `tenants/${encodeURIComponent(id)}`),
  };

  readonly voiceAccounts = {
    list: (q?: ListVoiceAccountsQuery): Promise<ListVoiceAccountsResponse> => this.request('GET', 'voice-accounts', { query: q }),
    /** The SIP password in the answer is shown once. */
    create: (input: CreateVoiceAccountRequest, o?: RequestOptions): Promise<VoiceAccountCreated> => this.request('POST', 'voice-accounts', { body: input, ...o }),
    get: (id: string): Promise<VoiceAccount> => this.request('GET', `voice-accounts/${encodeURIComponent(id)}`),
    update: (id: string, input: UpdateVoiceAccountRequest): Promise<VoiceAccount> => this.request('PATCH', `voice-accounts/${encodeURIComponent(id)}`, { body: input }),
    rotate: (id: string, o?: RequestOptions): Promise<VoiceAccountCreated> => this.request('POST', `voice-accounts/${encodeURIComponent(id)}/rotate`, { body: {}, ...o }),
    disable: (id: string, o?: RequestOptions): Promise<VoiceAccount> => this.request('POST', `voice-accounts/${encodeURIComponent(id)}/disable`, { body: {}, ...o }),
    enable: (id: string, o?: RequestOptions): Promise<VoiceAccount> => this.request('POST', `voice-accounts/${encodeURIComponent(id)}/enable`, { body: {}, ...o }),
  };

  readonly dids = {
    list: (q?: ListDidsQuery): Promise<ListDidsResponse> => this.request('GET', 'dids', { query: q }),
  };

  readonly calls = {
    list: (q?: ListCallsQuery): Promise<ListCallsResponse> => this.request('GET', 'calls', { query: q }),
    active: (): Promise<ActiveCallsResponse> => this.request('GET', 'calls/active'),
    get: (id: string): Promise<Call> => this.request('GET', `calls/${encodeURIComponent(id)}`),
    /** Answers 202 with the final call id; follow the call through webhooks, the event stream or `get`. */
    create: (input: CreateCallRequest, o?: RequestOptions): Promise<CreateCallResponse> => this.request('POST', 'calls', { body: input, ...o }),
    hangup: (id: string, input: { reason?: 'normal' | 'busy' | 'rejected' } = {}, o?: RequestOptions): Promise<{ ok: true }> => this.request('POST', `calls/${encodeURIComponent(id)}/hangup`, { body: input, ...o }),
    /** The answer carries a single-use join token; it is never replayed from the idempotency cache. */
    answer: (id: string, input: AnswerCallRequest): Promise<AnswerCallResponse> => this.request('POST', `calls/${encodeURIComponent(id)}/answer`, { body: input }),
    reject: (id: string, input: RejectCallRequest = {}): Promise<RejectCallResponse> => this.request('POST', `calls/${encodeURIComponent(id)}/reject`, { body: input }),
    rejoin: (id: string, input: RejoinCallRequest): Promise<RejoinCallResponse> => this.request('POST', `calls/${encodeURIComponent(id)}/rejoin`, { body: input }),
    ring: (id: string): Promise<GetCallRingResponse> => this.request('GET', `calls/${encodeURIComponent(id)}/ring`),
  };

  readonly devices = {
    register: (input: RegisterDeviceRequest, o?: RequestOptions): Promise<RegisterDeviceResponse> => this.request('POST', 'devices/register', { body: input, ...o }),
    list: (q?: ListDevicesQuery): Promise<ListDevicesResponse> => this.request('GET', 'devices', { query: q }),
    get: (id: string): Promise<Device> => this.request('GET', `devices/${encodeURIComponent(id)}`),
    updateToken: (id: string, input: UpdateDeviceTokenRequest): Promise<Device> => this.request('POST', `devices/${encodeURIComponent(id)}/token`, { body: input }),
    revoke: (id: string, o?: RequestOptions): Promise<Device> => this.request('POST', `devices/${encodeURIComponent(id)}/revoke`, { body: {}, ...o }),
  };

  /** Browser or app media session (ICE servers with short-lived TURN credentials). */
  readonly webrtc = {
    createSession: (input: CreateWebrtcSessionRequest): Promise<CreateWebrtcSessionResponse> => this.request('POST', 'webrtc/session', { body: input }),
    /** Single-use WebSocket ticket for the signalling connection: request a fresh one before every (re)connect. */
    createWsTicket: (input: CreateWebrtcWsTicketRequest): Promise<CreateWebrtcWsTicketResponse> => this.request('POST', 'webrtc/ws-ticket', { body: input }),
  };

  readonly usage = {
    daily: (q?: UsageQuery): Promise<UsageResponse> => this.request('GET', 'usage', { query: q }),
    channels: (): Promise<ChannelsUsage> => this.request('GET', 'channels/usage'),
  };

  readonly webhooks = {
    list: (): Promise<ListWebhooksResponse> => this.request('GET', 'webhooks'),
  };

  // ------------------------------------------------------------------ 0.9.0 wrappers (hand-written, see bizenly.ts)

  /** `/v1/integrations/bizenly/*`: workstations, DIDs, channels, SIP endpoints, WhatsApp SIP, webhooks, sync, operations. */
  readonly bizenly = new BizenlyApi(this);
  /** Hold, mute, transfer, park, merge, conference, DTMF, participants, call data and live recording control. */
  readonly callControl = new CallControlApi(this);
  readonly recordings = new RecordingsApi(this);
  readonly ivr = new IvrApi(this);
  readonly ai = new AiApi(this);
  readonly billing = new BillingApi(this);
  readonly meta = new MetaApi(this);
  readonly didRoutes = new DidRoutesApi(this);
}
