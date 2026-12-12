import { DISK_MOUNT_BY_SLUG } from './prometheus';
import { RULE_BY_ID, type MetricUnit } from './model';

/**
 * Built-in alert rules (ADR-44): fixed kinds with owner-editable thresholds, no expression language.
 * Each evaluator turns a metric snapshot into one result per labelled instance. `severity: null`
 * means "healthy"; an instance whose source is missing from the snapshot produces no result at all
 * (an unmeasured thing is neither firing nor resolved).
 */

export type Severity = 'warning' | 'critical';

export interface Thresholds {
  warn: number | null;
  crit: number | null;
}

export interface RuleResult {
  labels: Record<string, string>;
  value: number | null;
  threshold: number | null;
  severity: Severity | null;
  summary: string;
  /** Snapshot key this result describes (used to colour the live summary). */
  key?: string;
}

export interface EvalContext {
  backupSchedule: string;
  offsiteConfigured: boolean;
}

type Snapshot = Record<string, number>;

/** Level of `value` against the thresholds. `<=` rules fire when the value falls to or below a limit. */
export function levelOf(value: number, comparator: '>=' | '<=' | '==', th: Thresholds): { severity: Severity | null; threshold: number | null } {
  const hit = (limit: number | null) => limit !== null && (comparator === '<=' ? value <= limit : value >= limit);
  if (hit(th.crit)) return { severity: 'critical', threshold: th.crit };
  if (hit(th.warn)) return { severity: 'warning', threshold: th.warn };
  return { severity: null, threshold: th.warn ?? th.crit };
}

export function fmtValue(unit: MetricUnit, v: number): string {
  switch (unit) {
    case 'ratio':
      return `${(v * 100).toFixed(1)}%`;
    case 'seconds': {
      if (v >= 172_800) return `${(v / 86_400).toFixed(1)} days`;
      if (v >= 7_200) return `${(v / 3600).toFixed(1)} hours`;
      if (v >= 120) return `${Math.round(v / 60)} minutes`;
      return `${Math.round(v)} s`;
    }
    case 'bool':
      return v ? 'yes' : 'no';
    default:
      return String(Number.isInteger(v) ? v : Number(v.toFixed(2)));
  }
}

const mk = (ruleId: string, g: { labels: Record<string, string>; value: number | null; key?: string }, th: Thresholds, text: (v: number, limit: number | null) => string): RuleResult => {
  const def = RULE_BY_ID.get(ruleId)!;
  if (g.value === null) return { labels: g.labels, value: null, threshold: null, severity: null, summary: text(0, null), key: g.key };
  const { severity, threshold } = levelOf(g.value, def.comparator === '==' ? '>=' : def.comparator, th);
  return { labels: g.labels, value: g.value, threshold, severity, summary: text(g.value, threshold).slice(0, 300), key: g.key };
};

type Evaluator = (g: Snapshot, th: Thresholds, ctx: EvalContext) => RuleResult[];

const direct =
  (ruleId: string, key: string, text: (v: number, limit: number | null) => string, extra: (g: Snapshot) => boolean = () => true): Evaluator =>
  (g, th) =>
    typeof g[key] === 'number' && extra(g) ? [mk(ruleId, { labels: {}, value: g[key]!, key }, th, text)] : [];

/** One result per key matching `re`; the first capture group is the label value. */
const perKey =
  (ruleId: string, re: RegExp, label: string, value: (v: number, g: Snapshot, m: RegExpExecArray) => number | null, text: (id: string, v: number, limit: number | null) => string, labelOf: (s: string) => string = (s) => s): Evaluator =>
  (g, th) => {
    const out: RuleResult[] = [];
    for (const key of Object.keys(g).sort()) {
      const m = re.exec(key);
      if (!m) continue;
      const v = value(g[key]!, g, m);
      if (v === null) continue;
      out.push(mk(ruleId, { labels: { [label]: labelOf(m[1]!) }, value: v, key }, th, (val, limit) => text(labelOf(m[1]!), val, limit)));
    }
    return out;
  };

const pct = (v: number) => fmtValue('ratio', v);
const dur = (v: number) => fmtValue('seconds', v);
const lim = (limit: number | null, f: (n: number) => string) => (limit === null ? '' : ` (limit ${f(limit)})`);

export const EVALUATORS: Record<string, Evaluator> = {
  'host.cpu': direct('host.cpu', 'host.cpu_ratio', (v, l) => `CPU usage ${pct(v)}${lim(l, pct)}`),
  'host.memory': (g, th) =>
    typeof g['host.mem_total'] === 'number' && g['host.mem_total'] > 0 && typeof g['host.mem_available'] === 'number'
      ? [mk('host.memory', { labels: {}, value: g['host.mem_available'] / g['host.mem_total'], key: 'host.mem_available' }, th, (v, l) => `Available memory ${pct(v)}${lim(l, pct)}`)]
      : [],
  'host.disk': (g, th) => {
    const out: RuleResult[] = [];
    for (const key of Object.keys(g).sort()) {
      const m = /^disk\.([a-z0-9_-]+)\.total$/.exec(key);
      if (!m || !(g[key]! > 0) || typeof g[`disk.${m[1]}.free`] !== 'number') continue;
      const mount = DISK_MOUNT_BY_SLUG[m[1]!] ?? m[1]!;
      out.push(mk('host.disk', { labels: { mount }, value: g[`disk.${m[1]}.free`]! / g[key]!, key: `disk.${m[1]}.free` }, th, (v, l) => `Free space on ${mount} ${pct(v)}${lim(l, pct)}`));
    }
    return out;
  },
  'service.down': perKey('service.down', /^service\.([a-z0-9_-]+)$/, 'service', (v) => (v === 0 ? 1 : 0), (id, v) => (v ? `Service ${id} is not active` : `Service ${id} is active`)),
  'asterisk.down': (g, th) => (typeof g['asterisk.up'] === 'number' ? [mk('asterisk.down', { labels: {}, value: g['asterisk.up'] === 0 ? 1 : 0, key: 'asterisk.up' }, th, (v) => (v ? 'Asterisk does not answer on its REST interface' : 'Asterisk answers'))] : []),
  'runtime.disconnected': (g, th) =>
    typeof g['runtime.connected'] === 'number' ? [mk('runtime.disconnected', { labels: {}, value: g['runtime.connected'] === 0 ? 1 : 0, key: 'runtime.connected' }, th, (v) => (v ? 'The call runtime is not connected to Asterisk' : 'The call runtime is connected'))] : [],
  'trunk.down': perKey('trunk.down', /^trunk\.([a-z0-9_-]+)\.up$/, 'trunk', (v) => (v === 0 ? 1 : 0), (id, v) => (v ? `Trunk ${id} is not online` : `Trunk ${id} is online`)),
  'rtp.poor': direct('rtp.poor', 'rtp.poor_legs', (v, l) => `${v} live call leg(s) with poor audio quality${lim(l, String)}`),
  'calls.failure_ratio': (g, th) => {
    const started = g['calls.started_5m'];
    const failed = g['calls.failed_5m'];
    if (typeof started !== 'number' || typeof failed !== 'number') return [];
    // Below ten calls the ratio is noise: report healthy so an open event can resolve.
    if (started < 10) return [{ labels: {}, value: null, threshold: null, severity: null, summary: 'Too few calls for a failure ratio', key: 'calls.failed_5m' }];
    return [mk('calls.failure_ratio', { labels: {}, value: failed / started, key: 'calls.failed_5m' }, th, (v, l) => `${pct(v)} of the last ${started} calls failed${lim(l, pct)}`)];
  },
  'webhook.dead': direct('webhook.dead', 'webhook.dead_24h', (v, l) => `${v} webhook delivery(ies) gave up in the last 24 hours${lim(l, String)}`),
  'webhook.backlog': direct('webhook.backlog', 'webhook.oldest_pending_s', (v, l) => `Oldest waiting webhook delivery is ${dur(v)} old${lim(l, dur)}`),
  'cdr.lag': direct('cdr.lag', 'cdr.lag_s', (v, l) => `Call detail records are ${dur(v)} behind${lim(l, dur)}`),
  'tls.expiry': perKey('tls.expiry', /^tls\.([a-z0-9.-]+)\.expiry_s$/, 'host', (v) => v, (id, v, l) => (v <= 0 ? `Certificate for ${id} has expired` : `Certificate for ${id} expires in ${dur(v)}${lim(l, dur)}`)),
  'backup.age': (g, th, ctx) => {
    if (typeof g['backup.last_ok_age_s'] === 'number') return [mk('backup.age', { labels: {}, value: g['backup.last_ok_age_s'], key: 'backup.last_ok_age_s' }, th, (v, l) => `Newest successful backup is ${dur(v)} old${lim(l, dur)}`)];
    if (ctx.backupSchedule === 'off') return [{ labels: {}, value: null, threshold: null, severity: null, summary: 'Scheduled backups are off', key: 'backup.last_ok_age_s' }];
    return th.warn === null && th.crit === null ? [] : [{ labels: {}, value: null, threshold: null, severity: 'warning', summary: 'No successful backup yet although a schedule is set', key: 'backup.last_ok_age_s' }];
  },
  'backup.offsite': (g, th, ctx) => {
    if (!ctx.offsiteConfigured) return [{ labels: {}, value: null, threshold: null, severity: null, summary: 'Off-site storage is not configured', key: 'backup.offsite_age_s' }];
    if (typeof g['backup.offsite_age_s'] === 'number') return [mk('backup.offsite', { labels: {}, value: g['backup.offsite_age_s'], key: 'backup.offsite_age_s' }, th, (v, l) => `Newest off-site upload is ${dur(v)} old${lim(l, dur)}`)];
    return typeof g['backup.last_ok_age_s'] === 'number' ? [{ labels: {}, value: null, threshold: null, severity: 'warning', summary: 'No backup has been uploaded off-site yet', key: 'backup.offsite_age_s' }] : [];
  },
  'backup.verify': (g, th) => {
    if (typeof g['backup.last_verify_age_s'] === 'number') return [mk('backup.verify', { labels: {}, value: g['backup.last_verify_age_s'], key: 'backup.last_verify_age_s' }, th, (v, l) => `Newest verified backup is ${dur(v)} old${lim(l, dur)}`)];
    return typeof g['backup.last_ok_age_s'] === 'number' ? [{ labels: {}, value: null, threshold: null, severity: 'warning', summary: 'No backup has been verified yet (run a restore drill)', key: 'backup.last_verify_age_s' }] : [];
  },
  'auth.failures': direct('auth.failures', 'auth.failures_1h', (v, l) => `${v} failed sign-in event(s) in the last hour${lim(l, String)}`),
  'recording.failures': direct('recording.failures', 'recording.failed_24h', (v, l) => `${v} recording(s) failed in the last 24 hours${lim(l, String)}`),
  'billing.unrated': direct('billing.unrated', 'billing.unrated', (v, l) => `${v} usage record(s) have no matching rate${lim(l, String)}`),
  // Phase 13 (ADR-62..65)
  'fraud.refusals': direct('fraud.refusals', 'fraud.refusals_1h', (v, l) => `${v} call(s) refused by fraud protection in the last hour${lim(l, String)}`),
  'fraud.spend_cut': direct('fraud.spend_cut', 'fraud.cuts_24h', (v, l) => `${v} live call(s) ended by a spend cap in the last 24 hours${lim(l, String)}`),
  'sip.bans': direct('sip.bans', 'sip.bans_active', (v, l) => `${v} SIP address(es) currently banned${lim(l, String)}`),
  'sip.orphans': direct('sip.orphans', 'sip.orphans', (v, l) => `${v} orphaned SIP endpoint(s) were disabled${lim(l, String)}`),
  'backup.offsite_pending': direct('backup.offsite_pending', 'backup.offsite_pending_age', (v, l) => `A backup has waited ${dur(v)} for its off-site upload${lim(l, dur)}`),
  'ai.circuit_open': direct('ai.circuit_open', 'ai.circuits_open', (v, l) => `${v} AI provider circuit(s) open${lim(l, String)}`),
  'rtc.ws_denied': direct('rtc.ws_denied', 'rtc.ws_auth_denied_1h', (v, l) => `${v} WebSocket connection(s) refused in the last hour${lim(l, String)}`),
};

const SEVERITY_RANK = { warning: 1, critical: 2 } as const;
export const worse = (a: Severity | null, b: Severity | null): Severity | null => ((a ? SEVERITY_RANK[a] : 0) >= (b ? SEVERITY_RANK[b] : 0) ? a : b);
