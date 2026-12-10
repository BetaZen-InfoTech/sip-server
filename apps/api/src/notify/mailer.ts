import { sendMail } from './smtp-client';
import type { SmtpSettingsService } from './smtp-settings.service';

/** Thrown by a mailer when no SMTP account has been entered yet (the BLOCKED state, never a fake success). */
export class SmtpNotConfiguredError extends Error {
  override readonly name = 'SmtpNotConfiguredError';
  constructor() {
    super('SMTP is not configured');
  }
}

export interface AlertMailer {
  /** Throws SmtpNotConfiguredError or SmtpError. */
  send(msg: { to: string; subject: string; text: string }): Promise<void>;
}

export function createAlertMailer(smtp: SmtpSettingsService, now: () => Date = () => new Date()): AlertMailer {
  return {
    async send(msg) {
      const conn = await smtp.resolve();
      if (!conn) throw new SmtpNotConfiguredError();
      await sendMail(conn, msg, now());
    },
  };
}
