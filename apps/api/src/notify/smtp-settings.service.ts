import { isIP } from 'node:net';
import type { ConnectionOptions } from 'node:tls';
import { z } from 'zod';
import { isBlockedAddress } from '../apps/safe-https';
import type { Store } from '../database/mongo';
import type { RequestMeta } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import type { SecretVault } from '../security/secret-vault';
import { SmtpError, isMailAddress, sendMail, type SmtpConnection } from './smtp-client';

/**
 * SMTP settings (ADR-41, section 4.4). The password lives in the vault under `smtp.password` and is
 * write-only: no API response ever contains it. The owner-login email OTP switch
 * (`security.email_otp_active`) is deliberately untouched by this module.
 */

export const SETTING_SMTP = 'smtp.config';
export const SMTP_SECRET = 'smtp.password';

export interface SmtpView {
  configured: boolean;
  host: string | null;
  port: number | null;
  security: 'starttls' | 'tls' | null;
  username: string | null;
  from: string | null;
  passwordSet: boolean;
  allowPrivate: boolean;
  verifiedAt: string | null;
}

interface StoredSmtp {
  host: string;
  port: number;
  security: 'starttls' | 'tls';
  username: string;
  from: string;
  allowPrivate: boolean;
  verifiedAt: string | null;
}

export class SmtpSettingsError extends Error {
  override readonly name = 'SmtpSettingsError';
  constructor(
    readonly status: number,
    readonly code: 'validation_failed' | 'smtp_not_configured' | 'smtp_failed' | 'smtp_tls_unavailable' | 'rate_limited',
    message: string,
    readonly fields: { path: string; message: string }[] = [],
  ) {
    super(message);
  }
}

const DNS_NAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export const SmtpInput = z
  .object({
    host: z.string().trim().toLowerCase().min(1).max(253),
    port: z.number().int().min(1).max(65535),
    security: z.enum(['starttls', 'tls']),
    username: z.string().max(254),
    password: z.string().min(1).max(512).optional(),
    from: z.string().trim().max(254),
    allowPrivate: z.boolean().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    const ip = isIP(v.host);
    if (!ip && !DNS_NAME.test(v.host)) issue('host', 'must be a DNS name or an IP address');
    if (ip && !v.allowPrivate && isBlockedAddress(v.host)) issue('host', 'private and loopback addresses are refused unless you allow them explicitly');
    if (!ip && /^(localhost|.*\.local|.*\.internal)$/.test(v.host) && !v.allowPrivate) issue('host', 'local host names are refused unless you allow them explicitly');
    if (v.security === 'tls' && v.port !== 465) issue('port', 'implicit TLS uses port 465');
    if (v.security === 'starttls' && ![587, 25, 2525].includes(v.port)) issue('port', 'STARTTLS uses port 587, 25 or 2525');
    if (!isMailAddress(v.from)) issue('from', 'must be an email address');
    if (/[\r\n\0]/.test(v.username)) issue('username', 'must not contain line breaks');
  });
export type SmtpInput = z.infer<typeof SmtpInput>;

export interface SmtpSettingsOptions {
  /** Tests: TLS options for the SMTP connection (a private CA); verification stays on. */
  tlsOptions?: ConnectionOptions;
  testLimit?: { count: number; windowMs: number };
}

export class SmtpSettingsService {
  private readonly testHits: number[] = [];
  constructor(
    private readonly store: Store,
    private readonly vault: SecretVault,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
    private readonly opts: SmtpSettingsOptions = {},
  ) {}

  private settings() {
    return this.store.col<{ _id: string; value: unknown; updated_at: Date; updated_by: string }>('server_settings');
  }

  private async stored(): Promise<StoredSmtp | null> {
    const d = await this.settings().findOne({ _id: SETTING_SMTP as never });
    return (d?.value as StoredSmtp | undefined) ?? null;
  }

  async get(): Promise<SmtpView> {
    const s = await this.stored();
    const passwordSet = (await this.vault.getByName(SMTP_SECRET)) !== null;
    if (!s) return { configured: false, host: null, port: null, security: null, username: null, from: null, passwordSet, allowPrivate: false, verifiedAt: null };
    return { configured: passwordSet || s.username === '', host: s.host, port: s.port, security: s.security, username: s.username, from: s.from, passwordSet, allowPrivate: !!s.allowPrivate, verifiedAt: s.verifiedAt };
  }

  /** The connection settings with the password, or null when SMTP is not configured. Internal use only. */
  async resolve(): Promise<SmtpConnection | null> {
    const s = await this.stored();
    if (!s) return null;
    const password = (await this.vault.getByName(SMTP_SECRET)) ?? '';
    if (s.username && !password) return null;
    return { host: s.host, port: s.port, security: s.security, username: s.username, password, from: s.from, tlsOptions: this.opts.tlsOptions };
  }

  async put(raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<SmtpView> {
    const parsed = SmtpInput.safeParse(raw ?? {});
    if (!parsed.success) throw new SmtpSettingsError(422, 'validation_failed', 'SMTP settings are invalid', parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    const v = parsed.data;
    const prev = await this.stored();
    const hasPassword = (await this.vault.getByName(SMTP_SECRET)) !== null;
    if (v.username && !v.password && !hasPassword) throw new SmtpSettingsError(422, 'validation_failed', 'a password is required', [{ path: 'password', message: 'required when a username is set' }]);
    if (v.password) await this.vault.put(SMTP_SECRET, 'SMTP account password for alert and OTP mail', v.password);
    if (!v.username) await this.vault.delete(SMTP_SECRET);
    const changed = !prev || prev.host !== v.host || prev.port !== v.port || prev.security !== v.security || prev.username !== v.username || prev.from !== v.from || !!v.password;
    const value: StoredSmtp = { host: v.host, port: v.port, security: v.security, username: v.username, from: v.from, allowPrivate: !!v.allowPrivate, verifiedAt: changed ? null : (prev?.verifiedAt ?? null) };
    await this.settings().updateOne({ _id: SETTING_SMTP as never }, { $set: { value, updated_at: this.now(), updated_by: actorId } }, { upsert: true });
    await this.audit.append({
      actorType: 'owner',
      actorId,
      action: 'email.smtp.updated',
      targetType: 'smtp',
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { host: v.host, port: v.port, security: v.security, username: v.username, from: v.from, passwordChanged: !!v.password },
    });
    return this.get();
  }

  async delete(actorId: string, meta: RequestMeta = {}): Promise<void> {
    await this.settings().deleteOne({ _id: SETTING_SMTP as never });
    await this.vault.delete(SMTP_SECRET);
    await this.audit.append({ actorType: 'owner', actorId, action: 'email.smtp.deleted', targetType: 'smtp', result: 'success', ip: meta.ip, requestId: meta.requestId });
  }

  /** Sends a real message. The result (or the error code) is the evidence; nothing is simulated. */
  async test(to: string | null, defaultTo: string | null, actorId: string, meta: RequestMeta = {}): Promise<{ sentAt: string }> {
    const lim = this.opts.testLimit ?? { count: 3, windowMs: 600_000 };
    const t = this.now().getTime();
    while (this.testHits.length && this.testHits[0]! <= t - lim.windowMs) this.testHits.shift();
    if (this.testHits.length >= lim.count) throw new SmtpSettingsError(429, 'rate_limited', 'too many test emails; try again in a few minutes');
    const conn = await this.resolve();
    if (!conn) throw new SmtpSettingsError(409, 'smtp_not_configured', 'SMTP is not configured');
    const recipient = to ?? defaultTo;
    if (!recipient || !isMailAddress(recipient)) throw new SmtpSettingsError(422, 'validation_failed', 'no valid recipient address', [{ path: 'to', message: 'a recipient email address is required' }]);
    this.testHits.push(t);
    const audit = (result: 'success' | 'failure', details: Record<string, unknown>) =>
      this.audit.append({ actorType: 'owner', actorId, action: 'email.smtp.tested', targetType: 'smtp', result, ip: meta.ip, requestId: meta.requestId, details });
    try {
      await sendMail(conn, { to: recipient, subject: 'BetaZen SIP Controller: test email', text: 'This is a test message from your BetaZen SIP Controller.\nIf you can read it, alert emails can reach you.\n' }, this.now());
    } catch (err) {
      const e = err instanceof SmtpError ? err : new SmtpError('smtp_failed', 'sending failed');
      await audit('failure', { code: e.code });
      throw new SmtpSettingsError(502, e.code === 'smtp_tls_unavailable' ? 'smtp_tls_unavailable' : 'smtp_failed', e.message);
    }
    const sentAt = this.now();
    const cur = await this.stored();
    if (cur) await this.settings().updateOne({ _id: SETTING_SMTP as never }, { $set: { value: { ...cur, verifiedAt: sentAt.toISOString() }, updated_at: sentAt, updated_by: actorId } });
    await audit('success', {});
    return { sentAt: sentAt.toISOString() };
  }
}
