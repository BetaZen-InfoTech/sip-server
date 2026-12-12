import { ACTIVATION_POLICY } from '../../src/auth/email-otp.service';
import { META, OWNER_EMAIL, OWNER_PASSWORD, makeSecurityHarness, type SecHarness } from '../support/p15-security-harness';

const codeFrom = (text: string) => /\b(\d{6})\b/.exec(text)![1]!;

describe('email OTP activation and use (SEC-03, ADR-78)', () => {
  let h: SecHarness;
  afterEach(async () => h.close());

  async function expectApi(p: Promise<unknown>, code: string) {
    await expect(p).rejects.toMatchObject({ code });
  }

  it('is blocked until SMTP is configured and a real test email went out', async () => {
    h = await makeSecurityHarness({ smtp: 'none' });
    const { session } = await h.enroll();
    expect((await h.sec.emailOtp.view()).blocked).toMatchObject({ code: 'smtp_not_configured', page: '#/alerts' });
    await expectApi(h.sec.emailOtp.startActivation(session, META), 'smtp_not_configured');
    h.state.smtp = 'unverified';
    expect((await h.sec.emailOtp.view()).blocked?.code).toBe('smtp_not_verified');
    await expectApi(h.sec.emailOtp.startActivation(session, META), 'smtp_not_verified');
    expect(await h.auth.isEmailOtpActive()).toBe(false);
    expect(h.otpMails).toHaveLength(0);
  });

  it('activates only after the owner types the emailed code, then every login asks for an emailed code', async () => {
    h = await makeSecurityHarness();
    const { session } = await h.enroll();
    const r = await h.sec.emailOtp.startActivation(session, META);
    expect(new Date(r.expiresAt).getTime()).toBe(h.now().getTime() + ACTIVATION_POLICY.ttlMs);
    expect(h.otpMails).toHaveLength(1);
    expect(h.otpMails[0]!.to).toBe(OWNER_EMAIL);
    const code = codeFrom(h.otpMails[0]!.text);
    // the code is stored hashed
    const stored = JSON.stringify(await h.db.col('server_settings').findOne({ _id: 'security.email_otp_activation' } as never));
    expect(stored).not.toContain(code);

    await expectApi(h.sec.emailOtp.confirmActivation(session, '000000' === code ? '111111' : '000000', META), 'invalid_code');
    expect(await h.auth.isEmailOtpActive()).toBe(false);
    const view = await h.sec.emailOtp.confirmActivation(session, code, META);
    expect(view.active).toBe(true);
    expect(view.activatedAt).not.toBeNull();
    expect(await h.auth.isEmailOtpActive()).toBe(true);
    // single use
    await expectApi(h.sec.emailOtp.confirmActivation(session, code, META), 'invalid_code');

    // a new login now emails a code and needs it plus TOTP
    const start = await h.auth.startLogin({ email: OWNER_EMAIL, password: OWNER_PASSWORD }, META);
    expect(start.possessionMethod).toBe('email_otp');
    expect(start.deliveryFailed).toBeUndefined();
    const loginMail = h.otpMails[h.otpMails.length - 1]!;
    await h.auth.verifyPossession({ challengeToken: start.challengeToken, code: codeFrom(loginMail.text) }, META);
    const done = await h.auth.verifySecondFactor({ challengeToken: start.challengeToken, method: 'totp', code: h.totpNow() }, META);
    expect(done.status).toBe('complete');
    const actions = (await h.db.col('audit_logs').find({ action: /^security\.email_otp/ }).toArray()).map((a) => a.action);
    expect([...actions].sort()).toEqual(['security.email_otp.activated', 'security.email_otp.activation_failed', 'security.email_otp.activation_started']);
  });

  it('limits wrong guesses and the resend rate, and expires the code', async () => {
    h = await makeSecurityHarness();
    const { session } = await h.enroll();
    await h.sec.emailOtp.startActivation(session, META);
    await expectApi(h.sec.emailOtp.startActivation(session, META), 'resend_cooldown');
    const code = codeFrom(h.otpMails[0]!.text);
    const wrong = code === '123456' ? '654321' : '123456';
    for (let i = 0; i < ACTIVATION_POLICY.maxAttempts - 1; i++) await expectApi(h.sec.emailOtp.confirmActivation(session, wrong, META), 'invalid_code');
    await expectApi(h.sec.emailOtp.confirmActivation(session, wrong, META), 'too_many_attempts');
    await expectApi(h.sec.emailOtp.confirmActivation(session, code, META), 'too_many_attempts'); // even the right one
    // a fresh code works again after the cooldown
    h.advance(ACTIVATION_POLICY.cooldownMs + 1);
    await h.sec.emailOtp.startActivation(session, META);
    const code2 = codeFrom(h.otpMails[1]!.text);
    h.advance(ACTIVATION_POLICY.ttlMs + 1);
    await expectApi(h.sec.emailOtp.confirmActivation(session, code2, META), 'invalid_code');
  });

  it('reports a delivery failure instead of pretending', async () => {
    h = await makeSecurityHarness();
    const { session } = await h.enroll();
    h.state.failOtpSend = true;
    await expectApi(h.sec.emailOtp.startActivation(session, META), 'delivery_failed');
    expect(await h.db.col('server_settings').findOne({ _id: 'security.email_otp_activation' } as never)).toBeNull();
  });

  it('turns off with the typed phrase, and from the console', async () => {
    h = await makeSecurityHarness();
    const { session } = await h.enroll();
    await h.sec.emailOtp.startActivation(session, META);
    await h.sec.emailOtp.confirmActivation(session, codeFrom(h.otpMails[0]!.text), META);
    await expectApi(h.sec.emailOtp.deactivate(session, 'turn off', META), 'confirmation_mismatch');
    expect((await h.sec.emailOtp.deactivate(session, 'TURN OFF EMAIL OTP', META)).active).toBe(false);
    expect(await h.sec.emailOtp.deactivateFromConsole()).toBe(false); // already off

    h.advance(ACTIVATION_POLICY.cooldownMs + 1);
    await h.sec.emailOtp.startActivation(session, META);
    await h.sec.emailOtp.confirmActivation(session, codeFrom(h.otpMails[1]!.text), META);
    expect(await h.sec.emailOtp.deactivateFromConsole()).toBe(true);
    expect(await h.auth.isEmailOtpActive()).toBe(false);
    const last = await h.db.col('audit_logs').find({ action: 'security.email_otp.deactivated' }).sort({ _id: -1 }).limit(1).toArray();
    expect(last[0]).toMatchObject({ actor_id: 'local-console' });
  });
});
