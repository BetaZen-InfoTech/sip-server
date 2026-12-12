import { OwnerAuthService, type IssuedSession, type SessionInfo } from '../../src/auth/owner-auth.service';
import { SmtpOtpMailer } from '../../src/auth/otp-mailer';
import { AuditLog } from '../../src/security/audit-log';
import { LoginThrottle } from '../../src/security/login-throttle';
import { createSecurityP15Module, type SecurityP15Module } from '../../src/security/p15-security';
import { SecretVault, deriveKey, generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { totpAt } from '../../src/security/totp';
import { SmtpNotConfiguredError, type AlertMailer } from '../../src/notify/mailer';
import { SmtpError, type SmtpConnection } from '../../src/notify/smtp-client';
import { createTestStore, type TestStore } from './mongo-db';

export const OWNER_EMAIL = 'owner@betazeninfotech.com';
export const OWNER_PASSWORD = 'Correct-Horse-Battery-Staple-42';
export const META = { ip: '203.0.113.10', userAgent: 'jest', requestId: 'req-1' };

export interface SentMail {
  to: string;
  subject: string;
  text: string;
}

export interface SecHarness {
  db: TestStore;
  auth: OwnerAuthService;
  audit: AuditLog;
  sec: SecurityP15Module;
  /** Mails the OTP mailer would have sent. */
  otpMails: SentMail[];
  /** Mails the alert mailer would have sent. */
  alertMails: SentMail[];
  state: { smtp: 'verified' | 'unverified' | 'none'; failOtpSend: boolean; failAlertSend: 'none' | 'not_configured' | 'smtp_error'; adminHost: string | null };
  now(): Date;
  advance(ms: number): void;
  totpNow(): string;
  /** Enrolls the owner and returns a session valid for registrations and step-up. */
  enroll(): Promise<{ session: SessionInfo; issued: IssuedSession; recoveryCodes: string[] }>;
  close(): Promise<void>;
}

export async function makeSecurityHarness(init: Partial<SecHarness['state']> = {}): Promise<SecHarness> {
  const db = await createTestStore();
  let now = new Date('2026-12-09T10:00:10Z');
  const keyring = parseKeyring(generateKeyringJson());
  const audit = new AuditLog(db, () => now);
  const state: SecHarness['state'] = { smtp: 'verified', failOtpSend: false, failAlertSend: 'none', adminHost: 'admin.example.test', ...init };
  const otpMails: SentMail[] = [];
  const alertMails: SentMail[] = [];
  const otpMailer = new SmtpOtpMailer(
    () => now,
    async (_c: SmtpConnection, m) => {
      if (state.failOtpSend) throw new SmtpError('smtp_failed', 'sending failed');
      otpMails.push({ to: m.to, subject: m.subject, text: m.text });
    },
  );
  const smtp = {
    async get() {
      return { configured: state.smtp !== 'none', verifiedAt: state.smtp === 'verified' ? now.toISOString() : null };
    },
    async resolve(): Promise<SmtpConnection | null> {
      return state.smtp === 'none' ? null : { host: 'smtp.test', port: 465, security: 'tls', username: '', password: '', from: 'noreply@example.test' };
    },
  };
  otpMailer.bind(smtp as never);
  const auth = new OwnerAuthService(
    db,
    new SecretVault(db, keyring),
    audit,
    new LoginThrottle(db, () => now),
    otpMailer,
    { otpHmacKey: deriveKey(keyring, 'otp'), recoveryHmacKey: deriveKey(keyring, 'recovery') },
    () => now,
  );
  const alertMailer: AlertMailer = {
    async send(m) {
      if (state.failAlertSend === 'not_configured') throw new SmtpNotConfiguredError();
      if (state.failAlertSend === 'smtp_error') throw new SmtpError('smtp_failed', 'sending failed');
      alertMails.push(m);
    },
  };
  const sec = createSecurityP15Module({
    store: db,
    audit,
    auth,
    keyring,
    otpMailer,
    smtp: smtp as never,
    alertMailer,
    now: () => now,
    activeAdminHost: async () => state.adminHost,
    alertsIntervalMs: 3_600_000,
  });
  let totpSecret = '';
  const h: SecHarness = {
    db,
    auth,
    audit,
    sec,
    otpMails,
    alertMails,
    state,
    now: () => now,
    advance(ms) {
      now = new Date(now.getTime() + ms);
    },
    totpNow: () => totpAt(totpSecret, now),
    async enroll() {
      const { token } = await auth.issueConsoleToken('enrollment');
      const begun = await auth.beginEnrollment(token);
      totpSecret = begun.totpSecret;
      const done = await auth.completeEnrollment({ token, email: OWNER_EMAIL, password: OWNER_PASSWORD, totpCode: totpAt(totpSecret, now) }, META);
      h.advance(31_000);
      const session = (await auth.validateSession(done.session.sessionToken))!;
      return { session, issued: done.session, recoveryCodes: done.recoveryCodes };
    },
    async close() {
      await sec.stop();
      await db.close();
    },
  };
  return h;
}
