import { z } from 'zod';

/**
 * Phase 13 (ADR-59..63): shared models of the SIP security module. Pure: no database or service imports, so the
 * migration, the services and the HTTP layer can all use the same defaults and schemas.
 */

// ---------------------------------------------------------------------------- WebSocket tickets (ADR-59)

export const WS_TICKET_SETTING = 'rtc.ws_ticket';
export const WS_TICKET_TTL_MIN = 30;
export const WS_TICKET_TTL_MAX = 300;
export const WS_MONITOR_MAX_HOURS = 168;

export interface WsTicketSettings {
  mode: 'enforce' | 'monitor';
  /** ISO time; only meaningful in monitor mode. After it the service behaves as enforce. */
  monitorUntil: string | null;
  ttlSeconds: number;
  perAppPerHour: number;
  ownerPerHour: number;
}
export const DEFAULT_WS_TICKET_SETTINGS: WsTicketSettings = { mode: 'enforce', monitorUntil: null, ttlSeconds: 60, perAppPerHour: 600, ownerPerHour: 300 };

export const WsTicketSettingsInput = z
  .object({
    mode: z.enum(['enforce', 'monitor']),
    monitorHours: z.number().int().min(1).max(WS_MONITOR_MAX_HOURS).optional(),
    ttlSeconds: z.number().int().min(WS_TICKET_TTL_MIN).max(WS_TICKET_TTL_MAX).optional(),
    perAppPerHour: z.number().int().min(10).max(100_000).optional(),
    ownerPerHour: z.number().int().min(10).max(100_000).optional(),
  })
  .strict();

// ---------------------------------------------------------------------------- fraud policy (ADR-62)

export const FRAUD_POLICY_SETTING = 'fraud.policy';
/**
 * ITU-T E.164 country codes that are not geographic and carry the revenue-share fraud: satellite networks (+870 Inmarsat,
 * +881 global mobile satellite, +882/+883 international networks), +979 international premium rate and +808 international
 * shared cost. Seeded as the owner-editable block list.
 */
export const ITU_BLOCKED_PREFIXES = ['+808', '+870', '+881', '+882', '+883', '+979'] as const;

export const PREFIX_RE = /^\+[1-9][0-9]{0,6}$/;
const prefix = z.string().trim().regex(PREFIX_RE, 'a prefix like +91, +1 or +4420');

export interface FraudPolicy {
  homeCountryCode: string;
  international: 'block' | 'allow_listed';
  internationalAllow: string[];
  blockedPrefixes: string[];
  endpointDefaults: { cps: number; maxConcurrent: number };
  appDefaults: { maxConcurrent: number | null };
  trunkInboundCps: number;
  spend: { globalDailyMicros: number | null; appDailyMicros: number | null; endpointDailyMicros: number | null; refuseUnrated: boolean; cutActiveCalls: boolean };
}

export const DEFAULT_FRAUD_POLICY: FraudPolicy = {
  homeCountryCode: '+91',
  international: 'block',
  internationalAllow: [],
  blockedPrefixes: [...ITU_BLOCKED_PREFIXES],
  endpointDefaults: { cps: 1, maxConcurrent: 4 },
  appDefaults: { maxConcurrent: null },
  trunkInboundCps: 20,
  spend: { globalDailyMicros: null, appDailyMicros: null, endpointDailyMicros: null, refuseUnrated: true, cutActiveCalls: true },
};

const micros = z.number().int().min(0).max(1e12).nullable();
export const FraudPolicyInput = z
  .object({
    homeCountryCode: prefix,
    international: z.enum(['block', 'allow_listed']),
    internationalAllow: z.array(prefix).max(200),
    blockedPrefixes: z.array(prefix).max(500),
    endpointDefaults: z.object({ cps: z.number().int().min(1).max(100), maxConcurrent: z.number().int().min(1).max(1000) }).strict(),
    appDefaults: z.object({ maxConcurrent: z.number().int().min(1).max(100_000).nullable() }).strict(),
    trunkInboundCps: z.number().int().min(1).max(500),
    spend: z.object({ globalDailyMicros: micros, appDailyMicros: micros, endpointDailyMicros: micros, refuseUnrated: z.boolean(), cutActiveCalls: z.boolean() }).strict(),
  })
  .strict();

/** Merges a stored (possibly older or partial) value over the defaults. */
export function fraudPolicyOf(stored: unknown): FraudPolicy {
  const s = (stored && typeof stored === 'object' ? stored : {}) as Partial<FraudPolicy>;
  return {
    ...DEFAULT_FRAUD_POLICY,
    ...s,
    endpointDefaults: { ...DEFAULT_FRAUD_POLICY.endpointDefaults, ...(s.endpointDefaults ?? {}) },
    appDefaults: { ...DEFAULT_FRAUD_POLICY.appDefaults, ...(s.appDefaults ?? {}) },
    spend: { ...DEFAULT_FRAUD_POLICY.spend, ...(s.spend ?? {}) },
  };
}

// ---------------------------------------------------------------------------- per-subject overrides

export const FRAUD_LIMIT_KEY_RE = /^(endpoint:[a-z0-9][a-z0-9_.-]{2,31}|app:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|trunk:[a-z0-9][a-z0-9-]{1,30})$/;
export type FraudLimitKind = 'endpoint' | 'app' | 'trunk';
export const kindOfLimitKey = (key: string): FraudLimitKind => key.split(':', 1)[0] as FraudLimitKind;

export const FraudLimitInput = z
  .object({
    cps: z.number().int().min(1).max(100).nullable().optional(),
    maxConcurrent: z.number().int().min(1).max(1000).nullable().optional(),
    dailySpend: z
      .string()
      .trim()
      .regex(/^[0-9]{1,6}(\.[0-9]{1,6})?$/, 'a decimal amount like 500 or 1250.50')
      .nullable()
      .optional(),
    inboundCps: z.number().int().min(1).max(500).nullable().optional(),
  })
  .strict();

export interface FraudLimitDoc {
  _id: string;
  kind: FraudLimitKind;
  cps: number | null;
  max_concurrent: number | null;
  daily_spend_micros: number | null;
  inbound_cps: number | null;
  updated_at: Date;
  updated_by: string;
}

export const FraudLimitsQuery = z.object({ kind: z.enum(['endpoint', 'app', 'trunk']).optional(), cursor: z.string().max(100).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });
export const FraudEventsQuery = z.object({
  reason: z.string().regex(/^[a-z_]{3,40}$/).optional(),
  appId: z.string().uuid().optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  cursor: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

// ---------------------------------------------------------------------------- SIP guard (fail2ban)

export const SIPGUARD_SETTING = 'security.sipguard';
export interface SipGuardSettings {
  maxRetry: number;
  findTimeMin: number;
  banTimeMin: number;
  ignoreCidrs: string[];
}
export const DEFAULT_SIPGUARD_SETTINGS: SipGuardSettings = { maxRetry: 5, findTimeMin: 10, banTimeMin: 60, ignoreCidrs: [] };

export const BanSettingsInput = z
  .object({
    maxRetry: z.number().int().min(3).max(50),
    findTimeMin: z.number().int().min(1).max(1440),
    banTimeMin: z.number().int().min(5).max(10_080),
    ignoreCidrs: z.array(z.string().trim()).max(100),
  })
  .strict();
export const BanInput = z.object({ ip: z.string().trim(), reason: z.string().trim().min(1).max(200) }).strict();
export const BansQuery = z.object({ state: z.enum(['active', 'released']).optional(), source: z.enum(['fail2ban', 'manual', 'ws_auth']).optional(), cursor: z.string().max(100).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });
export const OrphanDeleteInput = z.object({ confirm: z.literal('DELETE ORPHAN') }).strict();

export interface SecurityBanDoc {
  _id: string;
  ip: string;
  source: 'fail2ban' | 'manual' | 'ws_auth';
  state: 'active' | 'released';
  banned_at: Date;
  until: Date | null;
  released_at: Date | null;
  reason: string;
  by: string;
}

export interface FraudEventDoc {
  _id: string;
  at: Date;
  kind: 'refused' | 'cut' | 'alert';
  reason: string;
  path: string | null;
  app_id: string | null;
  endpoint: string | null;
  trunk: string | null;
  session_id: string | null;
  number_prefix: string | null;
  number_hmac: string | null;
  details: Record<string, unknown> | null;
}

export const SECURITY_SIPGUARD_NOTE = 'Only SIP ports are banned; loopback and carrier addresses are always ignored.';
