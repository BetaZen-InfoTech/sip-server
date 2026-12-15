import { createHmac, timingSafeEqual } from 'node:crypto';

/** The JSON body of every webhook and every event-stream message. */
export interface EventEnvelope {
  eventId: string;
  event: string;
  timestamp: string;
  schemaVersion: number;
  sequence: number;
  applicationId: string;
  tenantId: string | null;
  data: Record<string, unknown>;
  /** 0.9.0: present only when the event concerns one workstation (Bizenly). */
  workstationId?: string;
  /** 0.9.0: present only when the agency is known (Bizenly). */
  agencyId?: string;
  /** 0.9.0: the resource and its version after the change; discard deliveries older than the version you hold. */
  resource?: { type: string; id: string; version: number };
  /** 0.9.0: copied from the request or call metadata `correlationId`. */
  correlationId?: string;
}

export class WebhookVerificationError extends Error {
  readonly reason: 'missing_header' | 'bad_timestamp' | 'stale_timestamp' | 'bad_signature' | 'bad_body' | 'no_secret';
  constructor(reason: WebhookVerificationError['reason'], message: string) {
    super(message);
    this.name = 'WebhookVerificationError';
    this.reason = reason;
  }
}

export interface VerifyWebhookInput {
  /** The exact bytes received. Verify before parsing; re-serialised JSON will not match. */
  rawBody: string | Uint8Array;
  /** Request headers (any casing; string or string[] values). */
  headers: Record<string, string | string[] | undefined> | Headers;
  /** The current signing secret, plus the previous one while the owner is rotating (either may match). */
  secrets: string[];
  /** Maximum age or clock skew of the timestamp. Default 300 s. */
  toleranceSec?: number;
  now?: () => number;
}

function header(headers: VerifyWebhookInput['headers'], name: string): string | undefined {
  if (typeof (headers as Headers).get === 'function') return (headers as Headers).get(name) ?? undefined;
  for (const [k, v] of Object.entries(headers as Record<string, string | string[] | undefined>)) {
    if (k.toLowerCase() === name) return Array.isArray(v) ? v[0] : v;
  }
  return undefined;
}

/** `v1=` + hex HMAC-SHA256(secret, `${timestamp}.${rawBody}`), exactly what the server sends. */
export function signWebhook(secret: string, timestamp: number, rawBody: string | Uint8Array): string {
  const body = typeof rawBody === 'string' ? rawBody : Buffer.from(rawBody).toString('utf8');
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`, 'utf8').digest('hex')}`;
}

function equal(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Checks X-BetaZen-Signature and X-BetaZen-Signature-Previous against every secret in constant time and
 * rejects timestamps outside the window. Returns the parsed envelope. Throws WebhookVerificationError.
 */
export function verifyWebhook(input: VerifyWebhookInput): EventEnvelope {
  // An empty secret (an unset environment variable, usually) would accept a signature anyone can compute.
  if (!input.secrets.length || input.secrets.some((s) => typeof s !== 'string' || s.length === 0)) throw new WebhookVerificationError('no_secret', 'no signing secret given, or one of them is empty');
  const ts = header(input.headers, 'x-betazen-timestamp');
  const current = header(input.headers, 'x-betazen-signature');
  const previous = header(input.headers, 'x-betazen-signature-previous');
  if (!ts || !current) throw new WebhookVerificationError('missing_header', 'signature or timestamp header missing');
  if (!/^\d{9,12}$/.test(ts)) throw new WebhookVerificationError('bad_timestamp', 'timestamp header is not a Unix time in seconds');
  const tolerance = input.toleranceSec ?? 300;
  const nowSec = Math.floor((input.now ?? Date.now)() / 1000);
  if (Math.abs(nowSec - Number(ts)) > tolerance) throw new WebhookVerificationError('stale_timestamp', 'timestamp outside the allowed window');
  const offered = [current, ...(previous ? [previous] : [])];
  let ok = false;
  // No early exit: every secret and header is compared.
  for (const secret of input.secrets) {
    const expected = signWebhook(secret, Number(ts), input.rawBody);
    for (const o of offered) if (equal(expected, o)) ok = true;
  }
  if (!ok) throw new WebhookVerificationError('bad_signature', 'signature does not match');
  try {
    const text = typeof input.rawBody === 'string' ? input.rawBody : Buffer.from(input.rawBody).toString('utf8');
    return JSON.parse(text) as EventEnvelope;
  } catch {
    throw new WebhookVerificationError('bad_body', 'body is not JSON');
  }
}
