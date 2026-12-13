import { randomInt } from 'node:crypto';
import type { Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import { hmacSha256Hex, safeEqualHex } from '../security/crypto-util';
import type { SmtpSettingsService } from '../notify/smtp-settings.service';
import { SmtpNotConfiguredError } from '../notify/mailer';
import { SmtpError } from '../notify/smtp-client';
import { ApiError } from '../http/http-support';
import { getSetting, putSetting } from '../security/p15-security';
import type { OwnerAuthService, RequestMeta, SessionInfo } from './owner-auth.service';
import type { SmtpOtpMailer } from './otp-mailer';

/**
 * Owner email OTP activation (SEC-03, ADR-78). Activation needs a verified SMTP account (a real
 * test email went out) and a code mailed to the owner and typed back in the panel, which proves the
 * owner can read that mailbox. After activation the existing login flow asks for the emailed code.
 */

export const OTP_ACTIVE_KEY = 'security.email_otp_active';
const ACTIVATION_KEY = 'security.email_otp_activation';
const META_KEY = 'security.email_otp_meta';

export const ACTIVATION_POLICY = { ttlMs: 10 * 60_000, maxAttempts: 5, cooldownMs: 60_000 } as const;

export interface EmailOtpView {
  active: boolean;
  activatedAt: string | null;
  smtp: { configured: boolean; verifiedAt: string | null; changedSinceActivation: boolean };
  pendingActivation: { expiresAt: string } | null;
  lastFallback: { at: string; count: number } | null;
  blocked: { code: 'smtp_not_configured' | 'smtp_not_verified'; text: string; page: string } | null;
}

interface Pending {
  hash: string;
  expiresAt: string;
  sentAt: string;
  attempts: number;
}
interface OtpMeta {
  activatedAt?: string | null;
  activatedBy?: string | null;
  smtpVerifiedAtActivation?: string | null;
  lastFallbackAt?: string | null;
  fallbackCount?: number;
}

export interface EmailOtpDeps {
  store: Store;
  audit: AuditLog;
  auth: OwnerAuthService;
  smtp: SmtpSettingsService;
  mailer: SmtpOtpMailer;
  hmacKey: Buffer;
  now: () => Date;
}

export class EmailOtpService {
  constructor(private readonly d: EmailOtpDeps) {}

  private hash(code: string): string {
    return hmacSha256Hex(this.d.hmacKey, `activation:${code}`);
  }

  async view(): Promise<EmailOtpView> {
    const [active, smtp, meta, pending] = await Promise.all([
      this.d.auth.isEmailOtpActive(),
      this.d.smtp.get(),
      getSetting<OtpMeta>(this.d.store, META_KEY),
      getSetting<Pending>(this.d.store, ACTIVATION_KEY),
    ]);
    const now = this.d.now().getTime();
    const livePending = pending && new Date(pending.expiresAt).getTime() > now ? { expiresAt: pending.expiresAt } : null;
    let blocked: EmailOtpView['blocked'] = null;
    if (!active) {
      if (!smtp.configured) blocked = { code: 'smtp_not_configured', text: 'Email codes need an SMTP account. Enter it on the Alerts page and send a test email.', page: '#/alerts' };
      else if (!smtp.verifiedAt) blocked = { code: 'smtp_not_verified', text: 'Send a test email from the Alerts page first so the system knows the account works.', page: '#/alerts' };
    }
    return {
      active,
      activatedAt: active ? (meta?.activatedAt ?? null) : null,
      smtp: {
        configured: smtp.configured,
        verifiedAt: smtp.verifiedAt,
        changedSinceActivation: active && !!meta?.smtpVerifiedAtActivation && smtp.verifiedAt !== meta.smtpVerifiedAtActivation,
      },
      pendingActivation: livePending,
      lastFallback: meta?.lastFallbackAt ? { at: meta.lastFallbackAt, count: meta.fallbackCount ?? 1 } : null,
      blocked,
    };
  }

  async summary(): Promise<{ active: boolean; smtpConfigured: boolean; smtpVerifiedAt: string | null }> {
    const [active, smtp] = await Promise.all([this.d.auth.isEmailOtpActive(), this.d.smtp.get()]);
    return { active, smtpConfigured: smtp.configured, smtpVerifiedAt: smtp.verifiedAt };
  }

  async startActivation(session: SessionInfo, meta: RequestMeta): Promise<{ expiresAt: string }> {
    if (await this.d.auth.isEmailOtpActive()) throw new ApiError(409, 'email_otp_active', 'email codes are already active');
    const smtp = await this.d.smtp.get();
    if (!smtp.configured) throw new ApiError(409, 'smtp_not_configured', 'configure SMTP first (Alerts page)');
    if (!smtp.verifiedAt) throw new ApiError(409, 'smtp_not_verified', 'send a test email first (Alerts page)');
    const now = this.d.now();
    const prev = await getSetting<Pending>(this.d.store, ACTIVATION_KEY);
    if (prev && now.getTime() - new Date(prev.sentAt).getTime() < ACTIVATION_POLICY.cooldownMs) {
      throw new ApiError(429, 'resend_cooldown', 'please wait before requesting another code', { retryAfter: Math.ceil((ACTIVATION_POLICY.cooldownMs - (now.getTime() - new Date(prev.sentAt).getTime())) / 1000) });
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = new Date(now.getTime() + ACTIVATION_POLICY.ttlMs);
    try {
      await this.d.mailer.sendActivation(session.email, code, expiresAt);
    } catch (err) {
      await this.d.audit.append({ actorType: 'owner', actorId: session.ownerId, action: 'security.email_otp.activation_failed', result: 'failure', ip: meta.ip, requestId: meta.requestId, details: { reason: err instanceof SmtpError ? err.code : err instanceof SmtpNotConfiguredError ? 'smtp_not_configured' : 'error' } });
      throw new ApiError(502, 'delivery_failed', 'the activation email could not be sent');
    }
    const pending: Pending = { hash: this.hash(code), expiresAt: expiresAt.toISOString(), sentAt: now.toISOString(), attempts: 0 };
    await putSetting(this.d.store, ACTIVATION_KEY, pending, session.ownerId, now);
    await this.d.audit.append({ actorType: 'owner', actorId: session.ownerId, action: 'security.email_otp.activation_started', result: 'success', ip: meta.ip, requestId: meta.requestId });
    return { expiresAt: expiresAt.toISOString() };
  }

  async confirmActivation(session: SessionInfo, code: string, meta: RequestMeta): Promise<EmailOtpView> {
    const now = this.d.now();
    const pending = await getSetting<Pending>(this.d.store, ACTIVATION_KEY);
    if (!pending || new Date(pending.expiresAt) <= now) throw new ApiError(422, 'invalid_code', 'the activation code is not valid or has expired');
    if (pending.attempts >= ACTIVATION_POLICY.maxAttempts) throw new ApiError(429, 'too_many_attempts', 'too many wrong codes; request a new one');
    // Count the attempt first and atomically (conditional on the cap and the stored hash), so parallel guesses cannot exceed the limit.
    const counted = await this.d.store.db.collection('server_settings').findOneAndUpdate(
      { _id: ACTIVATION_KEY as never, 'value.hash': pending.hash, 'value.attempts': { $lt: ACTIVATION_POLICY.maxAttempts } },
      { $inc: { 'value.attempts': 1 } },
      { returnDocument: 'after' },
    );
    if (!counted) throw new ApiError(429, 'too_many_attempts', 'too many wrong codes; request a new one');
    const attemptsNow = (counted as unknown as { value: { attempts: number } }).value.attempts;
    const ok = /^\d{6}$/.test(code.trim()) && safeEqualHex(this.hash(code.trim()), pending.hash);
    if (!ok) {
      await this.d.audit.append({ actorType: 'owner', actorId: session.ownerId, action: 'security.email_otp.activation_failed', result: 'failure', ip: meta.ip, requestId: meta.requestId, details: { reason: 'wrong_code' } });
      throw new ApiError(attemptsNow >= ACTIVATION_POLICY.maxAttempts ? 429 : 422, attemptsNow >= ACTIVATION_POLICY.maxAttempts ? 'too_many_attempts' : 'invalid_code', 'the activation code is not valid');
    }
    const smtp = await this.d.smtp.get();
    await this.d.store.transaction(async (tx) => {
      const settings = this.d.store.db.collection('server_settings');
      const used = await settings.deleteOne({ _id: ACTIVATION_KEY as never, 'value.hash': pending.hash }, { session: tx });
      if (used.deletedCount !== 1) throw new ApiError(422, 'invalid_code', 'the activation code was already used');
      await settings.updateOne({ _id: OTP_ACTIVE_KEY as never }, { $set: { value: true, updated_at: now, updated_by: session.ownerId } }, { upsert: true, session: tx });
      await settings.updateOne(
        { _id: META_KEY as never },
        { $set: { 'value.activatedAt': now.toISOString(), 'value.activatedBy': session.ownerId, 'value.smtpVerifiedAtActivation': smtp.verifiedAt, updated_at: now, updated_by: session.ownerId } },
        { upsert: true, session: tx },
      );
      await this.d.audit.append({ actorType: 'owner', actorId: session.ownerId, action: 'security.email_otp.activated', result: 'success', ip: meta.ip, requestId: meta.requestId }, tx);
    });
    return this.view();
  }

  async deactivate(session: SessionInfo, confirm: string, meta: RequestMeta): Promise<EmailOtpView> {
    if (confirm !== 'TURN OFF EMAIL OTP') throw new ApiError(422, 'confirmation_mismatch', 'type TURN OFF EMAIL OTP to confirm');
    await this.turnOff(session.ownerId, 'owner', meta);
    return this.view();
  }

  /** Local console only (CLI). Returns false when it was already off. */
  async deactivateFromConsole(): Promise<boolean> {
    return this.turnOff('local-console', 'system', {});
  }

  private async turnOff(actorId: string, actorType: 'owner' | 'system', meta: RequestMeta): Promise<boolean> {
    const now = this.d.now();
    return this.d.store.transaction(async (tx) => {
      const r = await this.d.store.db.collection('server_settings').updateOne({ _id: OTP_ACTIVE_KEY as never, 'value': true }, { $set: { value: false, updated_at: now, updated_by: actorId } }, { session: tx });
      if (r.modifiedCount !== 1) return false;
      await this.d.audit.append({ actorType, actorId, action: 'security.email_otp.deactivated', result: 'success', ip: meta.ip, requestId: meta.requestId }, tx);
      return true;
    });
  }
}
