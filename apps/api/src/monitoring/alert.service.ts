import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { z } from 'zod';
import type { Store } from '../database/mongo';
import { isDuplicateKey } from '../database/mongo';
import type { RequestMeta } from '../jobs/job.service';
import { SmtpNotConfiguredError, type AlertMailer } from '../notify/mailer';
import { SmtpError, isMailAddress } from '../notify/smtp-client';
import type { AuditLog } from '../security/audit-log';
import { decodeCursor, encodeCursor } from '../telephony/recording.service';
import { EVALUATORS, fmtValue, type EvalContext, type RuleResult, type Severity } from './alert-rules';
import type { MetricsCollector } from './collector';
import { ALERT_RULE_DEFS, RULE_BY_ID, dedupeKey, type AlertRuleDef, type Comparator, type MetricUnit } from './model';

/**
 * Alerts (ADR-44). Per (rule, labels): pending -> firing -> resolved with a for-duration before
 * opening and two consecutive healthy evaluations before closing. One open event per dedupe key is
 * guaranteed by a partial unique index. Mail goes through an injected mailer; until SMTP is set up
 * every notification is recorded as `blocked_smtp`.
 */

export interface AlertRuleDoc {
  _id: string;
  kind: string;
  enabled: boolean;
  notify: boolean;
  warn: number | null;
  crit: number | null;
  for_s: number;
  repeat_s: number;
  updated_at: Date;
  updated_by: string;
}

type NotifyKind = 'firing' | 'repeat' | 'escalated' | 'resolved';
type NotifyState = 'pending' | 'sent' | 'blocked_smtp' | 'failed' | 'suppressed_quiet' | 'suppressed_maintenance' | 'disabled';

interface NotificationEntry {
  at: Date;
  kind: NotifyKind;
  result: string;
  error: string | null;
}

export interface AlertEventDoc {
  _id: string;
  rule_id: string;
  dedupe_key: string;
  labels: Record<string, string>;
  state: 'firing' | 'resolved';
  severity: Severity;
  value: number | null;
  threshold: number | null;
  summary: string;
  started_at: Date;
  last_seen_at: Date;
  resolved_at: Date | null;
  acked_at: Date | null;
  acked_by: string | null;
  notify_state: NotifyState;
  notifications: NotificationEntry[];
  expires_at: Date | null;
}

export interface AlertSettings {
  emailTo: string | null;
  quietHours: { enabled: boolean; start: string; end: string; tz: string };
  criticalBypassQuiet: boolean;
  maxEmailsPerHour: number;
}

export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  emailTo: null,
  quietHours: { enabled: false, start: '22:00', end: '07:00', tz: 'Asia/Kolkata' },
  criticalBypassQuiet: true,
  maxEmailsPerHour: 20,
};

export class AlertError extends Error {
  override readonly name = 'AlertError';
  constructor(
    readonly status: number,
    readonly code: 'not_found' | 'validation_failed' | 'conflict',
    message: string,
    readonly fields: { path: string; message: string }[] = [],
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------- views

export interface AlertRuleView {
  id: string;
  title: string;
  description: string;
  unit: MetricUnit;
  comparator: Comparator;
  enabled: boolean;
  notify: boolean;
  warn: number | null;
  crit: number | null;
  forS: number;
  repeatS: number;
  updatedAt: string;
  updatedBy: string;
}

export interface AlertEventView {
  id: string;
  ruleId: string;
  title: string;
  labels: Record<string, string>;
  state: 'firing' | 'resolved';
  severity: Severity;
  value: number | null;
  threshold: number | null;
  summary: string;
  startedAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
  ackedAt: string | null;
  notifyState: string;
  notifications: { at: string; kind: string; result: string; error: string | null }[];
}

export interface AlertSettingsView extends AlertSettings {
  effectiveEmailTo: string | null;
  smtpConfigured: boolean;
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export function ruleView(def: AlertRuleDef, doc: AlertRuleDoc | null): AlertRuleView {
  return {
    id: def.id,
    title: def.title,
    description: def.description,
    unit: def.unit,
    comparator: def.comparator,
    enabled: doc?.enabled ?? true,
    notify: doc?.notify ?? true,
    warn: doc ? doc.warn : def.warn,
    crit: doc ? doc.crit : def.crit,
    forS: doc?.for_s ?? def.forS,
    repeatS: doc?.repeat_s ?? def.repeatS,
    updatedAt: (doc?.updated_at ?? new Date(0)).toISOString(),
    updatedBy: doc?.updated_by ?? 'system',
  };
}

export function eventView(e: AlertEventDoc): AlertEventView {
  return {
    id: e._id,
    ruleId: e.rule_id,
    title: RULE_BY_ID.get(e.rule_id)?.title ?? e.rule_id,
    labels: e.labels,
    state: e.state,
    severity: e.severity,
    value: e.value,
    threshold: e.threshold,
    summary: e.summary,
    startedAt: e.started_at.toISOString(),
    lastSeenAt: e.last_seen_at.toISOString(),
    resolvedAt: iso(e.resolved_at),
    ackedAt: iso(e.acked_at),
    notifyState: e.notify_state,
    notifications: e.notifications.map((n) => ({ at: n.at.toISOString(), kind: n.kind, result: n.result, error: n.error })),
  };
}

// ---------------------------------------------------------------------------- inputs

const HHMM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const validTz = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};
const finite = z.number().finite().min(-1e15).max(1e15);

export const RulePatch = z
  .object({
    enabled: z.boolean().optional(),
    notify: z.boolean().optional(),
    warn: finite.nullable().optional(),
    crit: finite.nullable().optional(),
    forS: z.number().int().min(0).max(86_400).optional(),
    repeatS: z.number().int().min(300).max(604_800).optional(),
  })
  .strict();

export const AlertSettingsInput = z
  .object({
    emailTo: z.string().trim().max(254).nullable(),
    quietHours: z.object({ enabled: z.boolean(), start: z.string().regex(HHMM), end: z.string().regex(HHMM), tz: z.string().max(64) }).strict(),
    criticalBypassQuiet: z.boolean(),
    maxEmailsPerHour: z.number().int().min(1).max(100),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.emailTo !== null && !isMailAddress(v.emailTo)) ctx.addIssue({ code: 'custom', path: ['emailTo'], message: 'must be an email address' });
    if (!validTz(v.quietHours.tz)) ctx.addIssue({ code: 'custom', path: ['quietHours', 'tz'], message: 'unknown time zone' });
  });

export const EventsQuery = z.object({
  state: z.enum(['firing', 'resolved']).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

// ---------------------------------------------------------------------------- quiet hours

/** Local minutes since midnight in `tz`. */
export function localMinutes(at: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return (h % 24) * 60 + m;
}

export function inQuietHours(at: Date, q: AlertSettings['quietHours']): boolean {
  if (!q.enabled) return false;
  const cur = localMinutes(at, q.tz);
  const [sh, sm] = q.start.split(':').map(Number) as [number, number];
  const [eh, em] = q.end.split(':').map(Number) as [number, number];
  const s = sh * 60 + sm;
  const e = eh * 60 + em;
  if (s === e) return false;
  return s < e ? cur >= s && cur < e : cur >= s || cur < e;
}

// ---------------------------------------------------------------------------- service

export interface AlertServiceDeps {
  store: Store;
  audit: AuditLog;
  collector: Pick<MetricsCollector, 'latest'>;
  mailer: () => AlertMailer;
  now: () => Date;
  log: (level: 'warn' | 'error', msg: string) => void;
  /** Whether the SMTP account is configured (for the settings view). */
  smtpConfigured: () => Promise<boolean>;
  hostname?: string;
}

interface SettingDoc {
  _id: string;
  value: unknown;
}

const HOUR_MS = 3_600_000;

export class AlertService {
  private timer: NodeJS.Timeout | null = null;
  private readonly pendingSince = new Map<string, number>();
  private readonly healthyCount = new Map<string, number>();
  private evaluating = false;

  constructor(private readonly d: AlertServiceDeps) {}

  start(intervalMs = 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.evaluate().catch((e) => this.d.log('warn', `alert evaluation failed: ${e instanceof Error ? e.message : String(e)}`)), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private rulesCol() {
    return this.d.store.col<AlertRuleDoc>('alert_rules');
  }
  private eventsCol() {
    return this.d.store.col<AlertEventDoc>('alert_events');
  }
  private async setting<T>(id: string): Promise<T | null> {
    return ((await this.d.store.col<SettingDoc>('server_settings').findOne({ _id: id as never }))?.value as T | undefined) ?? null;
  }

  // ------------------------------------------------------------------ owner-facing reads and writes

  async rules(): Promise<AlertRuleView[]> {
    const docs = new Map((await this.rulesCol().find({}).toArray()).map((r) => [r._id, r]));
    return ALERT_RULE_DEFS.map((def) => ruleView(def, docs.get(def.id) ?? null));
  }

  async updateRule(id: string, raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<AlertRuleView> {
    const def = RULE_BY_ID.get(id);
    if (!def) throw new AlertError(404, 'not_found', 'unknown rule');
    const parsed = RulePatch.safeParse(raw ?? {});
    if (!parsed.success) throw new AlertError(422, 'validation_failed', 'rule settings are invalid', parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    const p = parsed.data;
    const cur = (await this.rulesCol().findOne({ _id: id })) ?? null;
    const before = ruleView(def, cur);
    const warn = p.warn !== undefined ? p.warn : before.warn;
    const crit = p.crit !== undefined ? p.crit : before.crit;
    if (warn !== null && crit !== null && (def.comparator === '<=' ? warn < crit : warn > crit)) {
      throw new AlertError(422, 'validation_failed', 'warning and critical thresholds are inconsistent', [{ path: 'crit', message: def.comparator === '<=' ? 'critical must be at or below warning' : 'critical must be at or above warning' }]);
    }
    const set: Partial<AlertRuleDoc> = { warn, crit, updated_at: this.d.now(), updated_by: actorId };
    if (p.enabled !== undefined) set.enabled = p.enabled;
    if (p.notify !== undefined) set.notify = p.notify;
    if (p.forS !== undefined) set.for_s = p.forS;
    if (p.repeatS !== undefined) set.repeat_s = p.repeatS;
    // MongoDB refuses a path that is in both $set and $setOnInsert, so the insert defaults only cover fields not being set.
    const onInsert: Record<string, unknown> = { kind: id, enabled: true, notify: true, for_s: def.forS, repeat_s: def.repeatS, builtin: true };
    for (const k of Object.keys(set)) delete onInsert[k];
    await this.rulesCol().updateOne({ _id: id }, { $set: set, $setOnInsert: onInsert as never }, { upsert: true });
    const after = ruleView(def, await this.rulesCol().findOne({ _id: id }));
    await this.d.audit.append({
      actorType: 'owner',
      actorId,
      action: 'alerts.rule.updated',
      targetType: 'alert_rule',
      targetId: id,
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { before: { enabled: before.enabled, notify: before.notify, warn: before.warn, crit: before.crit, forS: before.forS, repeatS: before.repeatS }, after: { enabled: after.enabled, notify: after.notify, warn: after.warn, crit: after.crit, forS: after.forS, repeatS: after.repeatS } },
    });
    return after;
  }

  async events(rawQuery: unknown): Promise<{ items: AlertEventView[]; nextCursor: string | null }> {
    const q = EventsQuery.parse(rawQuery ?? {});
    const and: Record<string, unknown>[] = [];
    if (q.state) and.push({ state: q.state });
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      if (!c) throw new AlertError(422, 'validation_failed', 'invalid cursor');
      and.push({ $or: [{ started_at: { $lt: c.t } }, { started_at: c.t, _id: { $lt: c.id } }] });
    }
    const rows = await this.eventsCol()
      .find(and.length ? { $and: and } : {}, { sort: { started_at: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return { items: page.map(eventView), nextCursor: rows.length > q.limit && last ? encodeCursor(last.started_at, last._id) : null };
  }

  async ack(id: string, actorId: string, meta: RequestMeta = {}): Promise<AlertEventView> {
    const ev = await this.eventsCol().findOne({ _id: id });
    if (!ev) throw new AlertError(404, 'not_found', 'alert not found');
    if (ev.state !== 'firing') throw new AlertError(409, 'conflict', 'the alert is already resolved');
    if (!ev.acked_at) {
      const at = this.d.now();
      await this.eventsCol().updateOne({ _id: id, acked_at: null }, { $set: { acked_at: at, acked_by: actorId } });
      await this.d.audit.append({ actorType: 'owner', actorId, action: 'alerts.event.acked', targetType: 'alert_event', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { rule: ev.rule_id } });
    }
    return eventView((await this.eventsCol().findOne({ _id: id }))!);
  }

  async firingCount(): Promise<number> {
    return this.eventsCol().countDocuments({ state: 'firing' });
  }

  async settings(): Promise<AlertSettingsView> {
    const s = await this.loadSettings();
    const owner = await this.ownerEmail();
    return { ...s, effectiveEmailTo: s.emailTo ?? owner, smtpConfigured: await this.d.smtpConfigured() };
  }

  async putSettings(raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<AlertSettingsView> {
    const parsed = AlertSettingsInput.safeParse(raw ?? {});
    if (!parsed.success) throw new AlertError(422, 'validation_failed', 'alert settings are invalid', parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    const v = parsed.data;
    await this.d.store.col<SettingDoc & { updated_at: Date; updated_by: string }>('server_settings').updateOne({ _id: 'alerts.settings' as never }, { $set: { value: v, updated_at: this.d.now(), updated_by: actorId } }, { upsert: true });
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'alerts.settings.updated', targetType: 'alert_settings', result: 'success', ip: meta.ip, requestId: meta.requestId, details: { emailTo: v.emailTo, quietHours: v.quietHours, criticalBypassQuiet: v.criticalBypassQuiet, maxEmailsPerHour: v.maxEmailsPerHour } });
    return this.settings();
  }

  private async loadSettings(): Promise<AlertSettings> {
    const s = (await this.setting<Partial<AlertSettings>>('alerts.settings')) ?? {};
    return { ...DEFAULT_ALERT_SETTINGS, ...s, quietHours: { ...DEFAULT_ALERT_SETTINGS.quietHours, ...(s.quietHours ?? {}) } };
  }

  private async ownerEmail(): Promise<string | null> {
    return (await this.d.store.col<{ email: string }>('owner_account').findOne({}))?.email ?? null;
  }

  /** Health of each snapshot key that a rule covers, using the current thresholds. Keys no rule covers are absent. */
  async statusByKey(g: Record<string, number>): Promise<Map<string, 'ok' | 'warning' | 'critical'>> {
    const [docs, backupCfg, offsiteCfg] = await Promise.all([this.rulesCol().find({}).toArray(), this.setting<{ schedule?: string }>('backup.settings'), this.setting<unknown>('backup.offsite')]);
    const byId = new Map(docs.map((r) => [r._id, r]));
    const ctx: EvalContext = { backupSchedule: backupCfg?.schedule ?? 'off', offsiteConfigured: offsiteCfg !== null };
    const out = new Map<string, 'ok' | 'warning' | 'critical'>();
    for (const def of ALERT_RULE_DEFS) {
      const doc = byId.get(def.id);
      if (doc && !doc.enabled) continue;
      for (const r of EVALUATORS[def.id]?.(g, { warn: doc ? doc.warn : def.warn, crit: doc ? doc.crit : def.crit }, ctx) ?? []) {
        if (!r.key) continue;
        const cur = out.get(r.key) ?? 'ok';
        const next = r.severity ?? 'ok';
        out.set(r.key, cur === 'critical' || next === 'critical' ? 'critical' : cur === 'warning' || next === 'warning' ? 'warning' : 'ok');
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ evaluation

  /** One evaluation pass over the latest snapshot. Safe to call concurrently: the unique index arbitrates. */
  async evaluate(): Promise<void> {
    const snap = this.d.collector.latest();
    if (!snap) return;
    const now = this.d.now();
    const t = now.getTime();
    const [ruleDocs, settings, maint, backupCfg, offsiteCfg, open] = await Promise.all([
      this.rulesCol().find({}).toArray(),
      this.loadSettings(),
      this.setting<{ active?: boolean }>('ops.maintenance'),
      this.setting<{ schedule?: string }>('backup.settings'),
      this.setting<unknown>('backup.offsite'),
      this.eventsCol().find({ state: 'firing' }, { limit: 500 }).toArray(),
    ]);
    const docs = new Map(ruleDocs.map((r) => [r._id, r]));
    const openByKey = new Map(open.map((e) => [e.dedupe_key, e]));
    const maintenance = !!maint?.active;
    const ctx: EvalContext = { backupSchedule: backupCfg?.schedule ?? 'off', offsiteConfigured: offsiteCfg !== null };
    const touched: { ev: AlertEventDoc; flag: 'opened' | 'escalated' | 'resolved' | 'open' }[] = [];

    for (const def of ALERT_RULE_DEFS) {
      const doc = docs.get(def.id);
      const enabled = doc?.enabled ?? true;
      if (!enabled) {
        for (const ev of open.filter((e) => e.rule_id === def.id)) {
          const r = await this.resolve(ev, now, 'rule disabled');
          if (r) touched.push({ ev: r, flag: 'resolved' });
        }
        continue;
      }
      const th = { warn: doc ? doc.warn : def.warn, crit: doc ? doc.crit : def.crit };
      const forS = doc?.for_s ?? def.forS;
      let results: RuleResult[];
      try {
        results = EVALUATORS[def.id]?.(snap.g, th, ctx) ?? [];
      } catch (err) {
        this.d.log('warn', `rule ${def.id} could not be evaluated: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      for (const r of results) {
        const key = dedupeKey(def.id, r.labels);
        const existing = openByKey.get(key);
        if (r.severity) {
          this.healthyCount.delete(key);
          if (existing) {
            const escalated = r.severity === 'critical' && existing.severity === 'warning';
            await this.eventsCol().updateOne({ _id: existing._id, state: 'firing' }, { $set: { last_seen_at: now, value: r.value, threshold: r.threshold, summary: r.summary, ...(escalated ? { severity: r.severity } : {}) } });
            touched.push({ ev: { ...existing, severity: escalated ? r.severity : existing.severity, summary: r.summary, value: r.value, threshold: r.threshold, last_seen_at: now }, flag: escalated ? 'escalated' : 'open' });
            continue;
          }
          if (maintenance && def.maintenanceSuppressed) continue;
          const since = this.pendingSince.get(key) ?? t;
          this.pendingSince.set(key, since);
          if (t - since < forS * 1000) continue;
          const ev: AlertEventDoc = {
            _id: randomUUID(),
            rule_id: def.id,
            dedupe_key: key,
            labels: r.labels,
            state: 'firing',
            severity: r.severity,
            value: r.value,
            threshold: r.threshold,
            summary: r.summary,
            started_at: now,
            last_seen_at: now,
            resolved_at: null,
            acked_at: null,
            acked_by: null,
            notify_state: 'pending',
            notifications: [],
            expires_at: null,
          };
          try {
            await this.eventsCol().insertOne(ev);
            openByKey.set(key, ev);
            this.pendingSince.delete(key);
            touched.push({ ev, flag: 'opened' });
          } catch (err) {
            // Another evaluation opened it first: refresh and treat it as open.
            if (!isDuplicateKey(err)) throw err;
            await this.eventsCol().updateOne({ dedupe_key: key, state: 'firing' }, { $set: { last_seen_at: now } });
          }
        } else {
          this.pendingSince.delete(key);
          if (!existing) continue;
          const n = (this.healthyCount.get(key) ?? 0) + 1;
          if (n >= 2) {
            this.healthyCount.delete(key);
            const done = await this.resolve(existing, now, existing.summary);
            if (done) {
              openByKey.delete(key);
              touched.push({ ev: done, flag: 'resolved' });
            }
          } else {
            this.healthyCount.set(key, n);
          }
        }
      }
    }
    await this.notify(touched, settings, maintenance, now);
  }

  private async resolve(ev: AlertEventDoc, now: Date, summary: string): Promise<AlertEventDoc | null> {
    const expires = new Date(now.getTime() + 180 * 86_400_000);
    const r = await this.eventsCol().findOneAndUpdate({ _id: ev._id, state: 'firing' }, { $set: { state: 'resolved', resolved_at: now, expires_at: expires, last_seen_at: now, summary: summary.slice(0, 300) } }, { returnDocument: 'after' });
    return r;
  }

  // ------------------------------------------------------------------ notifications

  private async notify(touched: { ev: AlertEventDoc; flag: 'opened' | 'escalated' | 'resolved' | 'open' }[], settings: AlertSettings, maintenance: boolean, now: Date): Promise<void> {
    const t = now.getTime();
    const immediate: { ev: AlertEventDoc; kind: NotifyKind }[] = [];
    const digest: AlertEventDoc[] = [];
    for (const { ev, flag } of touched) {
      const doc = (await this.rulesCol().findOne({ _id: ev.rule_id })) ?? null;
      const def = RULE_BY_ID.get(ev.rule_id)!;
      const repeatMs = (doc?.repeat_s ?? def.repeatS) * 1000;
      const notifyOn = doc?.notify ?? true;
      const sentBefore = ev.notifications.some((n) => n.result === 'sent');
      if (flag === 'resolved') {
        if (notifyOn && sentBefore) immediate.push({ ev, kind: 'resolved' });
        continue;
      }
      if (!notifyOn) {
        if (ev.notify_state !== 'disabled') await this.eventsCol().updateOne({ _id: ev._id }, { $set: { notify_state: 'disabled' } });
        continue;
      }
      const suppressedMaintenance = maintenance && !!def.maintenanceSuppressed;
      const quiet = inQuietHours(now, settings.quietHours) && !(ev.severity === 'critical' && settings.criticalBypassQuiet);
      const deferredBefore = ev.notify_state === 'suppressed_quiet' || ev.notify_state === 'pending' || ev.notify_state === 'suppressed_maintenance' || ev.notify_state === 'disabled';
      const last = ev.notifications[ev.notifications.length - 1];
      let kind: NotifyKind | null = null;
      if (flag === 'opened') kind = 'firing';
      else if (flag === 'escalated') kind = 'escalated';
      else if (deferredBefore && !last) kind = 'firing';
      else if (!ev.acked_at && last && t - last.at.getTime() >= repeatMs) kind = 'repeat';
      if (!kind) continue;
      if (suppressedMaintenance) {
        await this.setNotifyState(ev, 'suppressed_maintenance');
        continue;
      }
      if (quiet) {
        await this.setNotifyState(ev, 'suppressed_quiet');
        continue;
      }
      // Released from a deferral: several events go out as one digest.
      if (deferredBefore && flag === 'open') digest.push(ev);
      else immediate.push({ ev, kind });
    }
    for (const x of immediate) await this.sendOne(x.ev, x.kind, settings, now);
    if (digest.length) await this.sendDigest(digest, settings, now);
  }

  private async setNotifyState(ev: AlertEventDoc, state: NotifyState): Promise<void> {
    if (ev.notify_state !== state) await this.eventsCol().updateOne({ _id: ev._id }, { $set: { notify_state: state } });
  }

  /** Counts a mail against the hourly cap. False when the cap is reached. */
  private async takeMailSlot(settings: AlertSettings, now: Date): Promise<boolean> {
    const id = `alert_mail:${Math.floor(now.getTime() / HOUR_MS)}`;
    const col = this.d.store.col<{ _id: string; n: number }>('counters');
    const cur = await col.findOne({ _id: id });
    if ((cur?.n ?? 0) >= settings.maxEmailsPerHour) return false;
    await col.updateOne({ _id: id }, { $inc: { n: 1 } }, { upsert: true });
    return true;
  }

  private async recipient(settings: AlertSettings): Promise<string | null> {
    return settings.emailTo ?? (await this.ownerEmail());
  }

  private async mailBody(events: { ev: AlertEventDoc; kind: NotifyKind }[], now: Date, tz: string): Promise<string> {
    const active = await this.setting<{ adminHost?: string }>('domains.active');
    const local = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, dateStyle: 'medium', timeStyle: 'medium' }).format(d);
    const lines: string[] = [];
    for (const { ev, kind } of events) {
      const def = RULE_BY_ID.get(ev.rule_id);
      const labels = Object.entries(ev.labels).map(([k, v]) => `${k}=${v}`).join(', ');
      lines.push(
        `${kind === 'resolved' ? 'RESOLVED' : ev.severity.toUpperCase()}: ${def?.title ?? ev.rule_id}${labels ? ` (${labels})` : ''}`,
        `  ${ev.summary}`,
        ...(ev.value !== null && def ? [`  Value: ${fmtValue(def.unit, ev.value)}${ev.threshold !== null ? `   Threshold: ${fmtValue(def.unit, ev.threshold)}` : ''}`] : []),
        `  Started: ${ev.started_at.toISOString()} (UTC) / ${local(ev.started_at)} (${tz})`,
        '',
      );
    }
    lines.push(`Server: ${this.d.hostname ?? os.hostname()}`, `Sent: ${now.toISOString()}`);
    if (active?.adminHost) lines.push(`Panel: https://${active.adminHost}/#/alerts`);
    return lines.join('\n');
  }

  private async sendOne(ev: AlertEventDoc, kind: NotifyKind, settings: AlertSettings, now: Date): Promise<void> {
    const def = RULE_BY_ID.get(ev.rule_id);
    const labels = Object.entries(ev.labels).map(([k, v]) => `${k}=${v}`).join(',');
    const subject = `[BetaZen SIP] ${kind === 'resolved' ? 'RESOLVED' : ev.severity.toUpperCase()}: ${def?.title ?? ev.rule_id}${labels ? ` (${labels})` : ''}`.slice(0, 200);
    const to = await this.recipient(settings);
    if (!to) return this.recordResult(ev, kind, 'failed', 'no recipient address', now);
    if (!(await this.takeMailSlot(settings, now))) {
      // Hourly cap: the event waits for the next digest.
      return void (await this.setNotifyState(ev, 'pending'));
    }
    try {
      await this.d.mailer().send({ to, subject, text: await this.mailBody([{ ev, kind }], now, settings.quietHours.tz) });
      await this.recordResult(ev, kind, 'sent', null, now);
    } catch (err) {
      await this.recordFailure(ev, kind, err, now);
    }
  }

  private async sendDigest(events: AlertEventDoc[], settings: AlertSettings, now: Date): Promise<void> {
    const to = await this.recipient(settings);
    if (!to) return;
    if (!(await this.takeMailSlot(settings, now))) return;
    const subject = `[BetaZen SIP] ${events.length} alert(s) still active`;
    try {
      await this.d.mailer().send({ to, subject, text: await this.mailBody(events.map((ev) => ({ ev, kind: 'firing' as const })), now, settings.quietHours.tz) });
      for (const ev of events) await this.recordResult(ev, 'firing', 'sent', null, now);
    } catch (err) {
      for (const ev of events) await this.recordFailure(ev, 'firing', err, now);
    }
  }

  private async recordFailure(ev: AlertEventDoc, kind: NotifyKind, err: unknown, now: Date): Promise<void> {
    if (err instanceof SmtpNotConfiguredError) return this.recordResult(ev, kind, 'blocked_smtp', null, now);
    const msg = err instanceof SmtpError ? `${err.code}: ${err.message}` : 'sending failed';
    return this.recordResult(ev, kind, 'failed', msg.slice(0, 200), now);
  }

  private async recordResult(ev: AlertEventDoc, kind: NotifyKind, result: 'sent' | 'blocked_smtp' | 'failed', error: string | null, now: Date): Promise<void> {
    const entry: NotificationEntry = { at: now, kind, result, error };
    await this.eventsCol().updateOne({ _id: ev._id }, { $set: { notify_state: result }, $push: { notifications: { $each: [entry], $slice: -20 } } });
  }
}
