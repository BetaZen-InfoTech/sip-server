import { redact } from '../security/audit-log';

/**
 * Redaction for log lines (FND-06, ADR-81). Applied to every string that reaches the JSON logger,
 * on top of the key-based redaction the audit log already uses for structured fields.
 */
export const MAX_LINE = 8 * 1024;

const RULES: [RegExp, string | ((m: string, ...g: string[]) => string)][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[REDACTED PRIVATE KEY]'],
  [/AGE-SECRET-KEY-1[0-9A-Z]{20,}/g, '[REDACTED AGE KEY]'],
  // Opaque BetaZen secrets: application secrets (bzs_), access tokens (bzt_). Client ids (bzc_) are public identifiers and stay.
  [/\bbz[st]_[A-Za-z0-9_-]{8,}/g, '[REDACTED TOKEN]'],
  [/(mongodb(?:\+srv)?:\/\/)[^\s@/]+@/gi, '$1***@'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer [REDACTED]'],
  [/\bBasic\s+[A-Za-z0-9+/=]{6,}/g, 'Basic [REDACTED]'],
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, '[REDACTED JWT]'],
  [/\b(password|passwd|secret|token|otp|code|api[_-]?key)=\S+/gi, '$1=[REDACTED]'],
  [/(X-BZ-Join:\s*)\S+/gi, '$1[REDACTED]'],
];

export function redactText(s: string): string {
  let out = String(s);
  for (const [re, to] of RULES) out = out.replace(re, to as string);
  return out.length > MAX_LINE ? `${out.slice(0, MAX_LINE)}...[truncated]` : out;
}

/** Structured values: sensitive keys by name (shared with the audit log), then every string by pattern. */
export function redactFields(v: unknown, depth = 0): unknown {
  const keyed = depth === 0 ? redact(v) : v;
  if (typeof keyed === 'string') return redactText(keyed);
  if (Array.isArray(keyed)) return keyed.map((x) => redactFields(x, depth + 1));
  if (keyed && typeof keyed === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(keyed as Record<string, unknown>)) out[k] = redactFields(x, depth + 1);
    return out;
  }
  return keyed;
}
