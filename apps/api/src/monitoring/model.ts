/**
 * Monitoring model (ADR-43, ADR-44): metric units, the built-in alert rule definitions with their
 * seeded thresholds, RTP quality limits and the Q.850 to SIP table. Pure data and functions only.
 */

export type MetricUnit = 'ratio' | 'bytes' | 'seconds' | 'ms' | 'pct' | 'count' | 'bool';
export type Comparator = '>=' | '<=' | '==';

export interface AlertRuleDef {
  id: string;
  title: string;
  description: string;
  unit: MetricUnit;
  comparator: Comparator;
  /** Seeded, owner-editable thresholds. `null` disables that level. */
  warn: number | null;
  crit: number | null;
  forS: number;
  repeatS: number;
  /** Rules that do not open new events while the owner has put the server in maintenance (restore, upgrade). */
  maintenanceSuppressed?: boolean;
}

const DAY = 86_400;
const HOUR = 3_600;

export const ALERT_RULE_DEFS: readonly AlertRuleDef[] = [
  { id: 'host.cpu', title: 'High CPU usage', description: 'Host CPU usage ratio (0..1) stays above the threshold.', unit: 'ratio', comparator: '>=', warn: 0.85, crit: 0.95, forS: 300, repeatS: 6 * HOUR },
  { id: 'host.memory', title: 'Low available memory', description: 'Available memory as a share of total memory falls below the threshold.', unit: 'ratio', comparator: '<=', warn: 0.1, crit: 0.05, forS: 300, repeatS: 6 * HOUR },
  { id: 'host.disk', title: 'Low free disk space', description: 'Free space as a share of the filesystem (per mount) falls below the threshold.', unit: 'ratio', comparator: '<=', warn: 0.15, crit: 0.07, forS: 60, repeatS: 6 * HOUR },
  { id: 'service.down', title: 'Service down', description: 'A managed system service is not active.', unit: 'bool', comparator: '==', warn: null, crit: 1, forS: 60, repeatS: HOUR, maintenanceSuppressed: true },
  { id: 'asterisk.down', title: 'Asterisk not reachable', description: 'The Asterisk REST interface does not answer.', unit: 'bool', comparator: '==', warn: null, crit: 1, forS: 60, repeatS: HOUR, maintenanceSuppressed: true },
  { id: 'runtime.disconnected', title: 'Call runtime disconnected', description: 'The call runtime lost its connection to Asterisk.', unit: 'bool', comparator: '==', warn: null, crit: 1, forS: 120, repeatS: HOUR, maintenanceSuppressed: true },
  { id: 'trunk.down', title: 'SIP trunk offline', description: 'Asterisk reports the trunk endpoint as not online.', unit: 'bool', comparator: '==', warn: 1, crit: null, forS: 120, repeatS: 6 * HOUR, maintenanceSuppressed: true },
  { id: 'rtp.poor', title: 'Poor call quality', description: 'Number of live call legs with high jitter, packet loss or round-trip time.', unit: 'count', comparator: '>=', warn: 1, crit: 5, forS: 120, repeatS: 6 * HOUR },
  { id: 'calls.failure_ratio', title: 'High call failure ratio', description: 'Failed calls as a share of calls started in the last 5 minutes (needs at least 10 calls).', unit: 'ratio', comparator: '>=', warn: 0.5, crit: 0.8, forS: 300, repeatS: 6 * HOUR, maintenanceSuppressed: true },
  { id: 'webhook.dead', title: 'Webhooks given up', description: 'Webhook deliveries that exhausted their retries in the last 24 hours.', unit: 'count', comparator: '>=', warn: 1, crit: 50, forS: 0, repeatS: DAY },
  { id: 'webhook.backlog', title: 'Webhook backlog', description: 'Age of the oldest webhook delivery that is still waiting.', unit: 'seconds', comparator: '>=', warn: 900, crit: 3600, forS: 0, repeatS: 6 * HOUR },
  { id: 'cdr.lag', title: 'CDR ingestion lag', description: 'Time since the last call detail record was ingested while the runtime is on.', unit: 'seconds', comparator: '>=', warn: 600, crit: 3600, forS: 0, repeatS: 6 * HOUR },
  { id: 'tls.expiry', title: 'TLS certificate expiring', description: 'Seconds until the certificate served for a host expires.', unit: 'seconds', comparator: '<=', warn: 14 * DAY, crit: 3 * DAY, forS: 0, repeatS: DAY },
  { id: 'backup.age', title: 'Backup too old', description: 'Age of the newest successful local backup.', unit: 'seconds', comparator: '>=', warn: 26 * HOUR, crit: 50 * HOUR, forS: 0, repeatS: 12 * HOUR },
  { id: 'backup.offsite', title: 'Off-site backup too old', description: 'Age of the newest backup uploaded to off-site storage (only when off-site is configured).', unit: 'seconds', comparator: '>=', warn: 50 * HOUR, crit: 7 * DAY, forS: 0, repeatS: 12 * HOUR },
  { id: 'backup.verify', title: 'Backup not verified recently', description: 'Age of the newest successfully verified backup (restore drill).', unit: 'seconds', comparator: '>=', warn: 30 * DAY, crit: null, forS: 0, repeatS: 7 * DAY },
  { id: 'auth.failures', title: 'Many failed sign-ins', description: 'Failed or denied authentication events in the last hour.', unit: 'count', comparator: '>=', warn: 20, crit: 100, forS: 0, repeatS: HOUR },
  { id: 'recording.failures', title: 'Recording failures', description: 'Recordings that failed in the last 24 hours.', unit: 'count', comparator: '>=', warn: 1, crit: 10, forS: 0, repeatS: DAY },
  { id: 'billing.unrated', title: 'Unrated usage', description: 'Usage records that no rate card rule matched.', unit: 'count', comparator: '>=', warn: 1, crit: null, forS: HOUR, repeatS: DAY },
  // Phase 13 (ADR-62..65)
  { id: 'fraud.refusals', title: 'Calls refused by fraud protection', description: 'Calls refused by the destination, rate or spend rules in the last hour.', unit: 'count', comparator: '>=', warn: 10, crit: 100, forS: 0, repeatS: HOUR },
  { id: 'fraud.spend_cut', title: 'Calls ended by a spend cap', description: 'Live calls ended because a daily spend cap was reached (last 24 hours).', unit: 'count', comparator: '>=', warn: 1, crit: null, forS: 0, repeatS: 6 * HOUR },
  { id: 'sip.bans', title: 'SIP addresses banned', description: 'Addresses currently banned for failed SIP authentication.', unit: 'count', comparator: '>=', warn: 5, crit: 50, forS: 0, repeatS: 6 * HOUR },
  { id: 'sip.orphans', title: 'Orphaned SIP endpoints', description: 'Application endpoints without an application or voice account (disabled by the sweeper).', unit: 'count', comparator: '>=', warn: 1, crit: null, forS: 0, repeatS: DAY },
  { id: 'backup.offsite_pending', title: 'Backup waiting for off-site upload', description: 'Age of the oldest local backup that is held until it is uploaded off-site.', unit: 'seconds', comparator: '>=', warn: 26 * HOUR, crit: 72 * HOUR, forS: 0, repeatS: 12 * HOUR },
  { id: 'ai.circuit_open', title: 'AI provider circuit open', description: 'Provider capabilities whose circuit breaker is open (repeated failures).', unit: 'count', comparator: '>=', warn: 1, crit: null, forS: 120, repeatS: 6 * HOUR },
  { id: 'rtc.ws_denied', title: 'Refused WebRTC connections', description: 'WebSocket connections refused for a missing, used or expired ticket in the last hour.', unit: 'count', comparator: '>=', warn: 50, crit: 500, forS: 0, repeatS: HOUR },
];

export const RULE_IDS = ALERT_RULE_DEFS.map((r) => r.id);
export const RULE_BY_ID = new Map(ALERT_RULE_DEFS.map((r) => [r.id, r]));

/** RTP quality limits (ADR-43 section 4.2). A leg is "poor" when any limit is exceeded. */
export const POOR_JITTER_MS = 30;
export const POOR_LOSS_PCT = 3;
export const POOR_RTT_MS = 300;

/** RFC 3398 equivalents of ISDN (Q.850) cause codes. Derived, not observed SIP responses. */
const Q850_TO_SIP: Record<number, string> = {
  1: '404',
  3: '404',
  16: '200',
  17: '486',
  18: '408',
  19: '480',
  21: '603',
  27: '502',
  28: '484',
  31: '480',
  34: '503',
  38: '503',
  41: '503',
  42: '503',
  44: '503',
  58: '488',
  88: '488',
  102: '504',
  127: '500',
};
export function sipForQ850(cause: number): string {
  return Q850_TO_SIP[cause] ?? 'other';
}

export const METRIC_RANGES = { '1h': 3600, '6h': 6 * 3600, '24h': 24 * 3600, '7d': 7 * 24 * 3600 } as const;
export type MetricRange = keyof typeof METRIC_RANGES;
export const MAX_SERIES_POINTS = 360;

const UNIT_RULES: [RegExp, MetricUnit][] = [
  [/^host\.cpu_ratio$/, 'ratio'],
  [/^(host\.(mem_total|mem_available|swap_used)|disk\..+\.(total|free)|net\..+\.(rx|tx)|proc\.rss)$/, 'bytes'],
  [/(\.rtt_ms\.|\.jitter_ms\.|collector\.duration_ms$)/, 'ms'],
  [/loss_pct/, 'pct'],
  [/(_s$|_s_5m$)/, 'seconds'],
  [/^backup\.offsite_pending_age$/, 'seconds'],
  [/^(service\..+|asterisk\.up|runtime\.connected|trunk\..+\.up|maintenance\.active)$/, 'bool'],
];

/** Unit of a snapshot key (used by the live summary). */
export function unitOfKey(key: string): MetricUnit {
  for (const [re, unit] of UNIT_RULES) if (re.test(key)) return unit;
  return 'count';
}

/** Whole-minute bucket id of a sample document. */
export function sampleId(at: Date): string {
  return `m:${Math.floor(at.getTime() / 60_000)}`;
}

/** A dedupe key: `<rule>|<k=v,...>` with sorted labels. */
export function dedupeKey(ruleId: string, labels: Record<string, string>): string {
  const parts = Object.keys(labels)
    .sort()
    .map((k) => `${k}=${labels[k]}`);
  return `${ruleId}|${parts.join(',')}`.slice(0, 200);
}

export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
