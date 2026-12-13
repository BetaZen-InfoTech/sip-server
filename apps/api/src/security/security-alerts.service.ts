import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AlertMailer } from '../notify/mailer';
import { SmtpNotConfiguredError } from '../notify/mailer';
import { SmtpError, isMailAddress } from '../notify/smtp-client';
import type { OwnerAuthService, RequestMeta } from '../auth/owner-auth.service';
import { ApiError } from '../http/http-support';
import type { Store } from '../database/mongo';
import type { AuditDoc, AuditLog } from './audit-log';
import { getSetting, p15col, putSetting } from './p15-security';

/**
 * Security alert emails (SEC-14, ADR-78). A poller reads the audit log from a stored cursor, so a
 * change that was rolled back with its transaction can never trigger a mail and nothing hooks into
 * the audit writer. Mails contain no codes, tokens, passwords, call content or phone numbers.
 * Without SMTP the record is stored as `blocked_smtp` (the panel shows BLOCKED with the fix).
 */

export const ALERT_SETTINGS_KEY = 'security.alerts';
export const ALERT_CURSOR_KEY = 'security.alerts.cursor';
export const MAX_ALERT_MAILS_PER_HOUR = 30;
const SUBJECT_PREFIX = '[BetaZen SIP] ';

export interface SecurityAlertSettings {
  enabled: boolean;
  newLogin: boolean;
  failedMfa: boolean;
  configChange: boolean;
  to: string | null;
}
export interface SecurityAlertView {
  id: string;
  kind: string;
  state: string;
  subject: string;
  createdAt: string;
  sentAt: string | null;
  error: string | null;
}

type AlertKind = 'new_login' | 'failed_mfa' | 'config_change' | 'recovery_code_used' | 'email_otp_fallback' | 'webauthn_counter' | 'test';
type AlertState = 'pending' | 'sent' | 'blocked_smtp' | 'failed' | 'suppressed';

interface AlertDoc {
  _id: string;
  kind: AlertKind;
  state: AlertState;
  subject: string;
  created_at: Date;
  audit_ids?: number[];
  dedupe_key?: string;
  sent_at?: Date;
  error?: string;
  details?: Record<string, unknown>;
}

const DEFAULTS: SecurityAlertSettings = { enabled: true, newLogin: true, failedMfa: true, configChange: true, to: null };

const SettingsInput = z
  .object({
    enabled: z.boolean(),
    newLogin: z.boolean(),
    failedMfa: z.boolean(),
    configChange: z.boolean(),
    to: z.string().trim().max(254).nullable(),
  })
  .strict()
  .refine((v) => v.to === null || isMailAddress(v.to), { path: ['to'], message: 'must be an email address' });

const CONFIG_PREFIXES = [
  'ssh.',
  'server.service.',
  'server.reboot.',
  'security.email_otp.',
  'auth.webauthn.registered',
  'auth.webauthn.removed',
  'auth.recovery_codes.regenerated',
  'email.smtp.',
  'config.',
  'supervision.policy.',
  'calls.settings.updated',
  'security.alerts.settings_updated',
];
const CONFIG_OPS = new Set([
  'asterisk.apply',
  'asterisk.rollback',
  'domains.activate',
  'domains.deactivate',
  'rtc.apply',
  'backup.restore',
  'update.apply',
  'update.rollback',
  'service.control',
  'system.reboot',
  'ssh.key_add',
  'ssh.key_remove',
  'ssh.harden_apply',
  'ssh.harden_revert',
  'config.restore_baseline',
  'config.baseline',
  'secret.rotate',
  'vault.key_add',
]);

export interface SecurityAlertDeps {
  store: Store;
  audit: AuditLog;
  auth: OwnerAuthService;
  mailer: AlertMailer;
  now: () => Date;
  intervalMs: number;
  log: (level: 'warn' | 'error', msg: string) => void;
}

export class SecurityAlertService {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<number> | null = null;

  constructor(private readonly d: SecurityAlertDeps) {}

  private alerts() {
    return p15col<AlertDoc>(this.d.store, 'security_alerts');
  }

  private async load(): Promise<SecurityAlertSettings> {
    return { ...DEFAULTS, ...((await getSetting<Partial<SecurityAlertSettings>>(this.d.store, ALERT_SETTINGS_KEY)) ?? {}) };
  }

  async settings(): Promise<SecurityAlertSettings & { effectiveTo: string | null; smtpConfigured: boolean }> {
    const s = await this.load();
    const owner = await this.d.auth.ownerProfile();
    const smtp = await getSetting(this.d.store, 'smtp.config');
    return { ...s, effectiveTo: s.to ?? owner?.email ?? null, smtpConfigured: smtp !== null };
  }

  async updateSettings(raw: unknown, actorId: string, meta: RequestMeta): Promise<SecurityAlertSettings> {
    const p = SettingsInput.safeParse(raw);
    if (!p.success) throw p.error;
    await putSetting(this.d.store, ALERT_SETTINGS_KEY, p.data, actorId, this.d.now());
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'security.alerts.settings_updated', result: 'success', ip: meta.ip, requestId: meta.requestId, details: { ...p.data } });
    return p.data;
  }

  private view(a: AlertDoc): SecurityAlertView {
    return {
      id: a._id,
      kind: a.kind,
      state: a.state,
      subject: a.subject,
      createdAt: new Date(a.created_at).toISOString(),
      sentAt: a.sent_at ? new Date(a.sent_at).toISOString() : null,
      error: a.error ?? null,
    };
  }

  async list(cursor: string | undefined, limit: number): Promise<{ items: SecurityAlertView[]; nextCursor: string | null }> {
    const n = Math.min(Math.max(1, Math.trunc(limit) || 25), 100);
    let filter: Record<string, unknown> = {};
    if (cursor) {
      const m = /^(\d{10,16})_([0-9a-f-]{36})$/.exec(cursor);
      if (!m) throw new ApiError(422, 'validation_failed', 'invalid cursor');
      const at = new Date(Number(m[1]));
      filter = { $or: [{ created_at: { $lt: at } }, { created_at: at, _id: { $lt: m[2]! } }] };
    }
    const rows = await this.alerts()
      .find(filter as never)
      .sort({ created_at: -1, _id: -1 })
      .limit(n + 1)
      .toArray();
    const page = rows.slice(0, n);
    const last = page[page.length - 1];
    return { items: page.map((a) => this.view(a)), nextCursor: rows.length > n && last ? `${new Date(last.created_at).getTime()}_${last._id}` : null };
  }

  // ------------------------------------------------------------------ sending

  private async sentLastHour(): Promise<number> {
    return this.alerts().countDocuments({ state: 'sent', created_at: { $gt: new Date(this.d.now().getTime() - 3_600_000) } });
  }

  /** Stores the record, then tries to mail it. Never throws on mail problems. */
  private async deliver(kind: AlertKind, subject: string, body: string, extra: { auditIds?: number[]; dedupeKey?: string; details?: Record<string, unknown>; forceTo?: string }): Promise<AlertDoc | null> {
    if (extra.dedupeKey && (await this.alerts().findOne({ dedupe_key: extra.dedupeKey }))) return null;
    const doc: AlertDoc = {
      _id: randomUUID(),
      kind,
      state: 'pending',
      subject: (SUBJECT_PREFIX + subject).slice(0, 200),
      created_at: this.d.now(),
      ...(extra.auditIds?.length ? { audit_ids: extra.auditIds.slice(0, 100) } : {}),
      ...(extra.dedupeKey ? { dedupe_key: extra.dedupeKey } : {}),
      ...(extra.details ? { details: extra.details } : {}),
    };
    await this.alerts().insertOne(doc);
    const set = async (state: AlertState, error?: string) => {
      doc.state = state;
      if (state === 'sent') doc.sent_at = this.d.now();
      if (error) doc.error = error.slice(0, 300);
      await this.alerts().updateOne({ _id: doc._id }, { $set: { state, ...(state === 'sent' ? { sent_at: doc.sent_at } : {}), ...(error ? { error: doc.error } : {}) } });
    };
    if (kind !== 'test' && (await this.sentLastHour()) >= MAX_ALERT_MAILS_PER_HOUR) {
      await set('suppressed', 'hourly alert mail limit reached');
      return doc;
    }
    const s = await this.load();
    const to = extra.forceTo ?? s.to ?? (await this.d.auth.ownerProfile())?.email ?? null;
    if (!to) {
      await set('failed', 'no recipient address');
      return doc;
    }
    try {
      await this.d.mailer.send({ to, subject: doc.subject, text: body });
      await set('sent');
    } catch (err) {
      if (err instanceof SmtpNotConfiguredError) await set('blocked_smtp', 'SMTP is not configured');
      else await set('failed', err instanceof SmtpError ? err.code : 'mail_failed');
    }
    return doc;
  }

  async sendTest(actorId: string, meta: RequestMeta): Promise<SecurityAlertView> {
    const doc = await this.deliver(
      'test',
      'Test security alert',
      'This is a test of the BetaZen SIP Controller security alerts.\nIf you can read it, alert emails can reach you.\n',
      {},
    );
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'security.alerts.test', result: doc?.state === 'sent' ? 'success' : 'failure', ip: meta.ip, requestId: meta.requestId, details: { state: doc?.state ?? 'unknown' } });
    return this.view(doc!);
  }

  // ------------------------------------------------------------------ polling

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick().catch((e) => this.d.log('warn', `security alert pass failed: ${e instanceof Error ? e.message : String(e)}`));
    }, this.d.intervalMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running?.catch(() => undefined);
  }

  tick(): Promise<number> {
    // Passes never overlap (a slow SMTP server must not stack them up).
    if (!this.running) {
      this.running = this.pass().finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  private auditCol() {
    return this.d.store.col<AuditDoc>('audit_logs');
  }

  /** One pass: returns how many alert records were created. */
  private async pass(): Promise<number> {
    const cursorDoc = await getSetting<{ lastAuditId: number }>(this.d.store, ALERT_CURSOR_KEY);
    if (!cursorDoc) {
      // First run without a migration seed: start from "now" so history is never mailed.
      const newest = await this.auditCol().find({}, { projection: { _id: 1 } }).sort({ _id: -1 }).limit(1).toArray();
      await putSetting(this.d.store, ALERT_CURSOR_KEY, { lastAuditId: newest[0]?._id ?? 0 }, 'system', this.d.now());
      return 0;
    }
    const rows = await this.auditCol().find({ _id: { $gt: cursorDoc.lastAuditId } }).sort({ _id: 1 }).limit(500).toArray();
    if (rows.length === 0) return 0;
    const settings = await this.load();
    let created = 0;
    if (settings.enabled) created += await this.process(rows, settings);
    await putSetting(this.d.store, ALERT_CURSOR_KEY, { lastAuditId: rows[rows.length - 1]!._id }, 'system', this.d.now());
    return created;
  }

  private async process(rows: AuditDoc[], s: SecurityAlertSettings): Promise<number> {
    let created = 0;
    const count = (d: AlertDoc | null) => {
      if (d) created++;
    };
    const mfaFails: AuditDoc[] = [];
    let passwordFails = 0;
    const configRows: AuditDoc[] = [];
    for (const r of rows) {
      const action = r.action;
      if (action === 'auth.login.completed' && r.result === 'success') {
        if (!s.newLogin) continue;
        const ua = r.target_id ? ((await this.d.store.col<{ _id: string; user_agent?: string | null }>('admin_sessions').findOne({ _id: r.target_id }, { projection: { user_agent: 1 } }))?.user_agent ?? null) : null;
        count(
          await this.deliver(
            'new_login',
            'New sign-in to the admin panel',
            [
              'The owner account signed in to the BetaZen SIP Controller admin panel.',
              '',
              `Time: ${new Date(r.occurred_at).toISOString()}`,
              `IP address: ${r.ip ?? 'unknown'}`,
              `Browser: ${(ua ?? 'unknown').slice(0, 120)}`,
              `Session: ${(r.target_id ?? '').slice(0, 8) || 'unknown'}`,
              '',
              'If this was not you: sign in, end all sessions on the Security page, change the password and review the audit log.',
              '',
            ].join('\n'),
            { auditIds: [r._id], dedupeKey: `new_login:${r._id}` },
          ),
        );
      } else if (/^auth\.(login|step_up)\.(possession|totp|webauthn)$/.test(action) && r.result !== 'success') {
        mfaFails.push(r);
      } else if (action === 'auth.login.password' && r.result === 'failure') {
        passwordFails++;
        mfaFails.push(r);
      } else if (action === 'auth.recovery_code.used' && r.result === 'success') {
        count(
          await this.deliver('recovery_code_used', 'A recovery code was used', `A one-time recovery code was used to sign in.\n\nTime: ${new Date(r.occurred_at).toISOString()}\nIP address: ${r.ip ?? 'unknown'}\n\nGenerate a new set of recovery codes on the Security page if this was you; investigate immediately if it was not.\n`, { auditIds: [r._id], dedupeKey: `recovery:${r._id}` }),
        );
      } else if (action === 'auth.webauthn.counter_regression') {
        count(
          await this.deliver('webauthn_counter', 'Security key counter went backwards', `A security key assertion was refused because its signature counter did not increase. This can mean the key was cloned.\n\nTime: ${new Date(r.occurred_at).toISOString()}\nIP address: ${r.ip ?? 'unknown'}\n\nRemove the key on the Security page and register a new one.\n`, { auditIds: [r._id], dedupeKey: `webauthn_counter:${r._id}` }),
        );
      } else if (action === 'auth.otp.fallback_console') {
        const reason = String((r.details as { reason?: unknown } | undefined)?.reason ?? 'unknown');
        count(
          await this.deliver('email_otp_fallback', 'Email code could not be sent; console sign-in used', `A sign-in code could not be emailed, so the sign-in switched to the one-time code printed on the server console (reason: ${reason}).\n\nTime: ${new Date(r.occurred_at).toISOString()}\n\nCheck the SMTP account on the Alerts page.\n`, { auditIds: [r._id], dedupeKey: `otp_fallback:${r._id}`, details: { reason } }),
        );
      } else if (this.isConfigChange(r)) {
        configRows.push(r);
      }
    }
    if (s.failedMfa && mfaFails.length > 0) {
      const bucket = Math.floor(new Date(mfaFails[0]!.occurred_at).getTime() / (15 * 60_000));
      const recentPw = passwordFails
        ? await this.auditCol().countDocuments({ action: 'auth.login.password', result: 'failure', occurred_at: { $gt: new Date(this.d.now().getTime() - 15 * 60_000) } })
        : 0;
      const nonPw = mfaFails.filter((r) => r.action !== 'auth.login.password');
      if (nonPw.length > 0 || recentPw >= 5) {
        const ips = [...new Set(mfaFails.map((r) => r.ip ?? 'unknown'))].slice(0, 5).join(', ');
        count(
          await this.deliver(
            'failed_mfa',
            'Failed sign-in verification attempts',
            `There were failed sign-in verification attempts.\n\nSecond-factor or email-code failures: ${nonPw.length}\nPassword failures in the last 15 minutes: ${recentPw}\nFrom: ${ips}\n\nRepeated failures lock the account automatically. Review the audit log if this was not you.\n`,
            { auditIds: mfaFails.map((r) => r._id), dedupeKey: `failed_mfa:${bucket}` },
          ),
        );
      }
    }
    if (s.configChange && configRows.length > 0) {
      const minute = Math.floor(new Date(configRows[0]!.occurred_at).getTime() / 60_000);
      const lines = configRows.slice(0, 30).map((r) => `- ${new Date(r.occurred_at).toISOString()}  ${this.describe(r)}  (${r.result})`);
      count(
        await this.deliver(
          'config_change',
          `Configuration change${configRows.length > 1 ? 's' : ''} (${configRows.length})`,
          `Configuration changes were made on the server:\n\n${lines.join('\n')}\n${configRows.length > 30 ? `\n... and ${configRows.length - 30} more\n` : ''}\nIf you did not make these changes, review the audit log and end all sessions.\n`,
          { auditIds: configRows.map((r) => r._id), dedupeKey: `config:${minute}:${configRows[0]!._id}` },
        ),
      );
    }
    return created;
  }

  private isConfigChange(r: AuditDoc): boolean {
    if (r.action === 'job.requested') return CONFIG_OPS.has(String((r.details as { op?: unknown } | undefined)?.op ?? ''));
    return CONFIG_PREFIXES.some((p) => (p.endsWith('.') ? r.action.startsWith(p) : r.action === p));
  }

  private describe(r: AuditDoc): string {
    if (r.action === 'job.requested') return `privileged job ${String((r.details as { op?: unknown } | undefined)?.op ?? '')}`;
    return r.action;
  }
}
