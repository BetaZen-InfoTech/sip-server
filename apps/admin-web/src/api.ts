/** Thin client for the owner admin API (/admin/v1), same origin, cookie session + CSRF header. */

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
  get retryAfter(): Date | null {
    return typeof this.body.retryAfter === 'string' ? new Date(this.body.retryAfter) : null;
  }
}

const BASE = '/admin/v1';

function csrfToken(): string | null {
  for (const part of document.cookie.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === '__Host-bz_csrf' || k === 'bz_csrf') return decodeURIComponent(v.join('='));
  }
  return null;
}

type Listener = (code: string) => void;
const authListeners = new Set<Listener>();
/** Notified on 401 from a protected call (session ended) so the shell can return to sign-in. */
export function onAuthLost(fn: Listener): () => void {
  authListeners.add(fn);
  return () => authListeners.delete(fn);
}

export async function api<T>(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  opts: { background?: boolean; quiet401?: boolean } = {},
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    const csrf = csrfToken();
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }
  if (opts.background) headers['X-BZ-Background'] = '1';
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
  } catch {
    throw new ApiFailure(0, 'network_error', 'Cannot reach the server. Check your connection.');
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON (e.g. proxy error page) */
  }
  if (!res.ok) {
    const err = (data as { error?: Record<string, unknown> } | null)?.error ?? {};
    const failure = new ApiFailure(
      res.status,
      String(err.code ?? `http_${res.status}`),
      String(err.message ?? (res.status >= 500 ? 'The server had a problem. Try again.' : 'Request failed.')),
      err,
    );
    if (res.status === 401 && failure.code === 'unauthenticated' && !opts.quiet401) authListeners.forEach((l) => l(failure.code));
    throw failure;
  }
  return data as T;
}

// ------------------------------------------------------------------ response types

export interface SessionView {
  email: string;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
  stepUpFreshUntil: string;
}

export interface AuthState {
  ownerExists: boolean;
  possessionMethod: 'email_otp' | 'console_token';
  authenticated: boolean;
  session: SessionView | null;
}

export interface Challenge {
  challengeToken: string;
  possessionMethod: 'email_otp' | 'console_token';
  expiresAt: string;
}

export type ChallengeResult =
  | { status: 'pending'; possessionVerified: boolean; secondFactorVerified: boolean }
  | { status: 'complete'; purpose: 'login' | 'step_up' };

export interface Overview {
  controller: { version: string; nodeId: string };
  host: {
    hostname: string;
    os: string;
    kernel: string;
    arch: string;
    cpuCount: number;
    loadAverage: number[];
    uptimeSeconds: number;
    memory: { totalBytes: number; freeBytes: number };
    nodeVersion: string;
  };
  disk: { path: string; totalBytes: number; freeBytes: number } | null;
  services: Record<string, string>;
  asterisk: { reachable: boolean; version?: string; activeChannels?: number; error?: string };
  database: {
    engine: 'MongoDB';
    mode: 'local' | 'remote';
    reachable: boolean;
    version?: string;
    replicaSet?: string | null;
    transactions?: boolean;
    host?: string;
    tls?: boolean;
    error?: string;
  };
  tls: { present: boolean; selfSigned?: boolean; validTo?: string; daysLeft?: number; subjectAltName?: string; error?: string };
  generatedAt: string;
}

export interface SetupItem {
  id: string;
  group: 'security' | 'platform' | 'telephony' | 'integrations';
  title: string;
  status: 'done' | 'action_required' | 'warning' | 'not_available';
  evidence: string;
  action?: string;
}

export interface AuditEntry {
  id: number;
  occurredAt: string;
  actorType: string;
  actorId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  result: 'success' | 'failure' | 'denied';
  ip: string | null;
  requestId: string | null;
  details: Record<string, unknown>;
}

export interface SessionRow {
  id: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string;
  absoluteExpiresAt: string;
  ip: string | null;
  userAgent: string | null;
}
