import type { Mailer } from './owner-auth.service';
import { SmtpNotConfiguredError } from '../notify/mailer';
import { sendMail as realSendMail } from '../notify/smtp-client';
import type { SmtpSettingsService } from '../notify/smtp-settings.service';

/**
 * Sends the owner's email OTP through the Phase 12 SMTP account (ADR-78). The SMTP service is bound
 * late because the auth service is built before the monitoring module. Nothing is simulated:
 * without a configured account the call throws SmtpNotConfiguredError, which the auth service turns
 * into the console-token fallback.
 */
export class SmtpOtpMailer implements Mailer {
  private smtp: SmtpSettingsService | null = null;

  /** `send` is replaceable for tests only; production uses the TLS-only SMTP client. */
  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly send: typeof realSendMail = realSendMail,
  ) {}

  bind(smtp: SmtpSettingsService): void {
    this.smtp = smtp;
  }

  private async conn() {
    if (!this.smtp) throw new SmtpNotConfiguredError();
    const c = await this.smtp.resolve();
    if (!c) throw new SmtpNotConfiguredError();
    return c;
  }

  async sendOtp(to: string, code: string, info: { purpose: 'login' | 'step_up'; expiresAt: Date; ip?: string | null }): Promise<void> {
    const conn = await this.conn();
    const what = info.purpose === 'login' ? 'sign-in' : 'confirmation of a sensitive action';
    const minutes = Math.max(1, Math.round((info.expiresAt.getTime() - this.now().getTime()) / 60_000));
    const text = [
      `Your BetaZen SIP Controller ${what} code is:`,
      '',
      `    ${code}`,
      '',
      `It expires in ${minutes} minutes and works once.`,
      info.ip ? `The request came from ${info.ip}.` : '',
      'If you did not try to sign in, do not enter the code: change your password and review the audit log.',
      '',
    ]
      .filter((l, i, a) => l !== '' || a[i - 1] !== '')
      .join('\n');
    await this.send(conn, { to, subject: `BetaZen SIP Controller: your ${info.purpose === 'login' ? 'sign-in' : 'confirmation'} code`, text }, this.now());
  }

  async sendActivation(to: string, code: string, expiresAt: Date): Promise<void> {
    const conn = await this.conn();
    const minutes = Math.max(1, Math.round((expiresAt.getTime() - this.now().getTime()) / 60_000));
    const text = [
      'You asked to turn on email verification for owner sign-in.',
      '',
      `Activation code: ${code}`,
      '',
      `Enter it in the panel within ${minutes} minutes. After that, every new sign-in asks for a code sent to this address.`,
      'If you did not ask for this, ignore this message.',
      '',
    ].join('\n');
    await this.send(conn, { to, subject: 'BetaZen SIP Controller: email verification activation code', text }, this.now());
  }
}
