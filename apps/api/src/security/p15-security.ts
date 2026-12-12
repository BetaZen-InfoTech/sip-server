import type { Collection, Document } from 'mongodb';
import type { Store } from '../database/mongo';
import type { MasterKeyring } from './secret-vault';
import { deriveKey } from './secret-vault';
import type { AuditLog } from './audit-log';
import type { OwnerAuthService } from '../auth/owner-auth.service';
import type { SmtpOtpMailer } from '../auth/otp-mailer';
import type { SmtpSettingsService } from '../notify/smtp-settings.service';
import type { AlertMailer } from '../notify/mailer';
import { EmailOtpService } from '../auth/email-otp.service';
import { WebAuthnService } from '../auth/webauthn/webauthn.service';
import { SecurityAlertService } from './security-alerts.service';

/**
 * Phase 15 security module (B): email OTP activation, WebAuthn security keys and security alert
 * mails, built on the Phase 12 SMTP account. Collections added by migration 0013 are reached with
 * the raw database handle so this module does not depend on the shared COLLECTIONS list.
 */

export function p15col<T extends Document = Document>(store: Store, name: string): Collection<T> {
  return store.db.collection<T>(name);
}

interface SettingDoc {
  _id: string;
  value: unknown;
  updated_at: Date;
  updated_by: string;
}

export async function getSetting<T>(store: Store, key: string): Promise<T | null> {
  const d = await p15col<SettingDoc>(store, 'server_settings').findOne({ _id: key });
  return d ? (d.value as T) : null;
}

export async function putSetting(store: Store, key: string, value: unknown, by: string, now: Date): Promise<void> {
  await p15col<SettingDoc>(store, 'server_settings').updateOne(
    { _id: key },
    { $set: { value, updated_at: now, updated_by: by } },
    { upsert: true },
  );
}

export interface SecurityP15Deps {
  store: Store;
  audit: AuditLog;
  auth: OwnerAuthService;
  keyring: MasterKeyring;
  otpMailer: SmtpOtpMailer;
  smtp: SmtpSettingsService;
  alertMailer: AlertMailer;
  now: () => Date;
  /** The active production admin host: `domains.active` with staging === false, else null. */
  activeAdminHost: () => Promise<string | null>;
  alertsIntervalMs?: number;
  webauthn?: { rpIdOverride?: string; originOverride?: string };
  log?: (level: 'warn' | 'error', msg: string) => void;
}

export interface SecurityP15Module {
  emailOtp: EmailOtpService;
  webauthn: WebAuthnService;
  alerts: SecurityAlertService;
  start(): void;
  stop(): Promise<void>;
}

export function createSecurityP15Module(d: SecurityP15Deps): SecurityP15Module {
  const log = d.log ?? (() => undefined);
  const emailOtp = new EmailOtpService({
    store: d.store,
    audit: d.audit,
    auth: d.auth,
    smtp: d.smtp,
    mailer: d.otpMailer,
    hmacKey: deriveKey(d.keyring, 'email-otp-activation'),
    now: d.now,
  });
  const webauthn = new WebAuthnService({
    store: d.store,
    audit: d.audit,
    auth: d.auth,
    now: d.now,
    activeAdminHost: d.activeAdminHost,
    hmacKey: deriveKey(d.keyring, 'webauthn-challenge'),
    override: d.webauthn,
  });
  d.auth.useWebAuthn({
    verifyAssertion: (tx, challengeId, ownerId, credential, host) => webauthn.verifyAssertion(tx, challengeId, ownerId, credential, host),
    availableFor: (host) => webauthn.availableFor(host),
    assertionOptions: (token, host) => webauthn.assertionOptions(token, host) as unknown as Promise<Record<string, unknown>>,
  });
  const alerts = new SecurityAlertService({
    store: d.store,
    audit: d.audit,
    auth: d.auth,
    mailer: d.alertMailer,
    now: d.now,
    intervalMs: d.alertsIntervalMs ?? 15_000,
    log,
  });
  return {
    emailOtp,
    webauthn,
    alerts,
    start: () => alerts.start(),
    stop: () => alerts.stop(),
  };
}
