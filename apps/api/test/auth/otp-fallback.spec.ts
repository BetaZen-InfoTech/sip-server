import { META, OWNER_EMAIL, OWNER_PASSWORD, makeSecurityHarness, type SecHarness } from '../support/p15-security-harness';

describe('email OTP never locks the owner out (ADR-78)', () => {
  let h: SecHarness;
  beforeEach(async () => {
    h = await makeSecurityHarness();
  });
  afterEach(async () => h.close());

  async function activate() {
    const { session } = await h.enroll();
    await h.sec.emailOtp.startActivation(session, META);
    await h.sec.emailOtp.confirmActivation(session, /\b(\d{6})\b/.exec(h.otpMails[0]!.text)![1]!, META);
    return session;
  }

  it('falls back to the console token when the email cannot be sent, then completes the login', async () => {
    await activate();
    h.state.failOtpSend = true;
    const start = await h.auth.startLogin({ email: OWNER_EMAIL, password: OWNER_PASSWORD }, META);
    expect(start.deliveryFailed).toBe(true);
    expect(start.possessionMethod).toBe('console_token');
    const ch = await h.db.col('auth_challenges').findOne({});
    expect(ch).toMatchObject({ possession_method: 'console_token' });
    expect(await h.db.col('otp_challenges').countDocuments({ invalidated_at: null })).toBe(0);

    const fb = await h.db.col('audit_logs').findOne({ action: 'auth.otp.fallback_console' });
    expect(fb).toMatchObject({ result: 'failure', details: { purpose: 'login', reason: 'smtp_error' } });
    const meta = await h.db.col('server_settings').findOne({ _id: 'security.email_otp_meta' } as never);
    expect(meta).toMatchObject({ value: { fallbackCount: 1 } });
    const v = await h.sec.emailOtp.view();
    expect(v.lastFallback).toMatchObject({ count: 1 });

    // the owner runs `betazen-sip login-token` on the console and signs in
    const { token } = await h.auth.issueConsoleToken('console_login');
    await h.auth.verifyPossession({ challengeToken: start.challengeToken, code: token }, META);
    const done = await h.auth.verifySecondFactor({ challengeToken: start.challengeToken, method: 'totp', code: h.totpNow() }, META);
    expect(done).toMatchObject({ status: 'complete', purpose: 'login' });
  });

  it('also falls back for a step-up, and records SMTP-not-configured as the reason', async () => {
    const session = await activate();
    h.state.smtp = 'none';
    const r = await h.auth.startStepUp(session, META);
    expect(r).toMatchObject({ deliveryFailed: true, possessionMethod: 'console_token' });
    const fb = await h.db.col('audit_logs').find({ action: 'auth.otp.fallback_console' }).sort({ _id: -1 }).limit(1).toArray();
    expect(fb[0]).toMatchObject({ details: { purpose: 'step_up', reason: 'smtp_not_configured' } });
  });

  it('keeps asking the owner mailbox when sending works', async () => {
    await activate();
    const start = await h.auth.startLogin({ email: OWNER_EMAIL, password: OWNER_PASSWORD }, META);
    expect(start).toMatchObject({ possessionMethod: 'email_otp' });
    expect(await h.db.col('audit_logs').countDocuments({ action: 'auth.otp.fallback_console' })).toBe(0);
  });
});
