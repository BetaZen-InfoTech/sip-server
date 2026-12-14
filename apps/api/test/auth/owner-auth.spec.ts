import { AUTH_POLICY, AuthError, OwnerAuthService, type Mailer } from '../../src/auth/owner-auth.service';
import { AuditLog } from '../../src/security/audit-log';
import { LoginThrottle, THROTTLE_POLICY } from '../../src/security/login-throttle';
import { SecretVault, deriveKey, generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { totpAt } from '../../src/security/totp';
import { createTestStore, type TestStore } from '../support/mongo-db';

/** Test double that records what would have been emailed. */
class CapturingMailer implements Mailer {
  sent: { to: string; code: string; purpose: string }[] = [];
  fail = false;
  async sendOtp(to: string, code: string, info: { purpose: 'login' | 'step_up' }) {
    if (this.fail) throw new Error('SMTP connection refused');
    this.sent.push({ to, code, purpose: info.purpose });
  }
  last() {
    return this.sent[this.sent.length - 1]!;
  }
}

const EMAIL = 'owner@betazeninfotech.com';
const PASSWORD = 'Correct-Horse-Battery-Staple-42';
const META = { ip: '203.0.113.10', userAgent: 'jest', requestId: 'req-1' };

describe('OwnerAuthService', () => {
  let db: TestStore;
  let now: Date;
  let mailer: CapturingMailer;
  let auth: OwnerAuthService;
  let audit: AuditLog;
  let totpSecret: string;
  let recoveryCodes: string[];

  const advance = (ms: number) => {
    now = new Date(now.getTime() + ms);
  };
  const totpNow = () => totpAt(totpSecret, now);
  const expectAuthError = async (p: Promise<unknown>, code: string) => {
    await expect(p).rejects.toMatchObject({ name: 'AuthError', code });
  };

  async function enroll() {
    const { token } = await auth.issueConsoleToken('enrollment');
    const begun = await auth.beginEnrollment(token);
    totpSecret = begun.totpSecret;
    const done = await auth.completeEnrollment({ token, email: EMAIL, password: PASSWORD, totpCode: totpNow() }, META);
    recoveryCodes = done.recoveryCodes;
    advance(31_000); // next TOTP step, so login codes are not replays of the enrollment code
    return done;
  }

  async function activateEmailOtp() {
    await db.col<{ _id: string; value: unknown }>('server_settings').updateOne({ _id: 'security.email_otp_active' }, { $set: { value: true } });
  }

  /** Full email-OTP login, returns the issued session. */
  async function login() {
    const start = await auth.startLogin({ email: EMAIL, password: PASSWORD }, META);
    await auth.verifyPossession({ challengeToken: start.challengeToken, code: mailer.last().code }, META);
    const done = await auth.verifySecondFactor({ challengeToken: start.challengeToken, method: 'totp', code: totpNow() }, META);
    if (done.status !== 'complete' || done.purpose !== 'login') throw new Error('login did not complete');
    advance(31_000);
    return done.session;
  }

  beforeEach(async () => {
    db = await createTestStore();
    now = new Date('2026-12-09T10:00:10Z');
    mailer = new CapturingMailer();
    const keyring = parseKeyring(generateKeyringJson());
    audit = new AuditLog(db, () => now);
    auth = new OwnerAuthService(
      db,
      new SecretVault(db, keyring),
      audit,
      new LoginThrottle(db, () => now),
      mailer,
      { otpHmacKey: deriveKey(keyring, 'otp'), recoveryHmacKey: deriveKey(keyring, 'recovery') },
      () => now,
    );
  });
  afterEach(async () => db.close());

  describe('enrollment (INS-07, SEC-01)', () => {
    it('creates exactly one owner from a console token, with TOTP and recovery codes', async () => {
      const { token } = await auth.issueConsoleToken('enrollment');
      const a = await auth.beginEnrollment(token);
      const b = await auth.beginEnrollment(token);
      expect(b.totpSecret).toBe(a.totpSecret); // refreshing the page shows the same QR code
      totpSecret = a.totpSecret;

      await expectAuthError(auth.completeEnrollment({ token, email: EMAIL, password: PASSWORD, totpCode: '000000' }), 'invalid_code');
      await expectAuthError(auth.completeEnrollment({ token, email: EMAIL, password: 'short', totpCode: totpNow() }), 'weak_password');
      await expectAuthError(auth.completeEnrollment({ token, email: 'not-an-email', password: PASSWORD, totpCode: totpNow() }), 'invalid_email');

      const done = await auth.completeEnrollment({ token, email: EMAIL.toUpperCase(), password: PASSWORD, totpCode: totpNow() }, META);
      expect(done.recoveryCodes).toHaveLength(AUTH_POLICY.recoveryCodeCount);
      expect(done.recoveryCodes[0]).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
      const owner = await db.col('owner_account').find({}, { projection: { _id: 0, email: 1 } }).toArray();
      expect(owner).toEqual([{ email: EMAIL }]);

      await expectAuthError(auth.beginEnrollment(token), 'owner_exists');
      await expectAuthError(auth.issueConsoleToken('enrollment'), 'owner_exists');

      // Enrollment proved all factors, so it opens the first session directly.
      expect(await auth.validateSession(done.session.sessionToken)).toMatchObject({ email: EMAIL });
    });

    it('owner reset (local console) removes the owner, sessions, TOTP and recovery codes so a new owner can enroll', async () => {
      const done = await enroll();
      expect(await auth.resetOwner()).toBe(true);
      expect(await auth.validateSession(done.session.sessionToken)).toBeNull();
      for (const name of ['owner_account', 'admin_sessions', 'recovery_codes', 'auth_challenges'] as const) {
        expect(await db.col(name).countDocuments()).toBe(0);
      }
      expect(await db.col('secrets').countDocuments({ name: { $regex: 'totp' } })).toBe(0);
      expect(await db.col('audit_logs').countDocuments({ action: 'auth.owner.reset' })).toBe(1);
      expect((await audit.verifyChain()).ok).toBe(true);
      expect(await auth.resetOwner()).toBe(false);
      await enroll(); // a new owner can enroll again
    });

    it('rejects expired and superseded enrollment tokens', async () => {
      const first = await auth.issueConsoleToken('enrollment');
      const second = await auth.issueConsoleToken('enrollment');
      await expectAuthError(auth.beginEnrollment(first.token), 'invalid_token');
      advance(AUTH_POLICY.enrollmentTokenTtlMs + 1);
      await expectAuthError(auth.beginEnrollment(second.token), 'invalid_token');
    });
  });

  describe('login before SMTP is verified (console token replaces email OTP)', () => {
    it('requires password + console_login token + TOTP', async () => {
      await enroll();
      const start = await auth.startLogin({ email: EMAIL, password: PASSWORD }, META);
      expect(start.possessionMethod).toBe('console_token');
      expect(mailer.sent).toHaveLength(0);

      const pending = await auth.verifySecondFactor({ challengeToken: start.challengeToken, method: 'totp', code: totpNow() }, META);
      expect(pending).toEqual({ status: 'pending', possessionVerified: false, secondFactorVerified: true });

      await expectAuthError(auth.verifyPossession({ challengeToken: start.challengeToken, code: 'wrong-token' }, META), 'invalid_code');
      const { token } = await auth.issueConsoleToken('console_login');
      const done = await auth.verifyPossession({ challengeToken: start.challengeToken, code: token }, META);
      expect(done.status).toBe('complete');
      // The console token is single-use.
      const again = await auth.startLogin({ email: EMAIL, password: PASSWORD }, META);
      await expectAuthError(auth.verifyPossession({ challengeToken: again.challengeToken, code: token }, META), 'invalid_code');
    });
  });

  describe('login with email OTP (SEC-03)', () => {
    beforeEach(async () => {
      await enroll();
      await activateEmailOtp();
    });

    it('issues a session only after password, email OTP and TOTP', async () => {
      const session = await login();
      expect(session.sessionToken).toHaveLength(43);
      expect(mailer.last()).toMatchObject({ to: EMAIL, purpose: 'login' });
      const info = await auth.validateSession(session.sessionToken);
      expect(info?.email).toBe(EMAIL);
      await expect(audit.verifyChain()).resolves.toMatchObject({ ok: true });
    });

    it('returns the same generic error for wrong email and wrong password', async () => {
      await expectAuthError(auth.startLogin({ email: 'other@example.com', password: PASSWORD }, META), 'invalid_credentials');
      await expectAuthError(auth.startLogin({ email: EMAIL, password: 'Wrong-Password-1234' }, META), 'invalid_credentials');
    });

    it('invalidates the OTP after 5 wrong attempts', async () => {
      const start = await auth.startLogin({ email: EMAIL, password: PASSWORD }, META);
      const real = mailer.last().code;
      const wrong = real === '000000' ? '111111' : '000000';
      for (let i = 0; i < AUTH_POLICY.emailOtpMaxAttempts - 1; i++) {
        await expectAuthError(auth.verifyPossession({ challengeToken: start.challengeToken, code: wrong }, META), 'invalid_code');
      }
      await expectAuthError(auth.verifyPossession({ challengeToken: start.challengeToken, code: wrong }, META), 'too_many_attempts');
      await expectAuthError(auth.verifyPossession({ challengeToken: start.challengeToken, code: real }, META), 'invalid_code');
    });

    it('expires the OTP after 3 minutes and enforces the resend cooldown', async () => {
      const start = await auth.startLogin({ email: EMAIL, password: PASSWORD }, META);
      await expectAuthError(auth.resendEmailOtp(start.challengeToken, META), 'resend_cooldown');
      advance(AUTH_POLICY.emailOtpTtlMs + 1);
      await expectAuthError(auth.verifyPossession({ challengeToken: start.challengeToken, code: mailer.last().code }, META), 'invalid_code');
      await auth.resendEmailOtp(start.challengeToken, META);
      const state = await auth.verifyPossession({ challengeToken: start.challengeToken, code: mailer.last().code }, META);
      expect(state).toMatchObject({ status: 'pending', possessionVerified: true });
    });

    it('rejects a TOTP code that was already used (replay)', async () => {
      const start1 = await auth.startLogin({ email: EMAIL, password: PASSWORD }, META);
      const code = totpNow();
      await auth.verifySecondFactor({ challengeToken: start1.challengeToken, method: 'totp', code }, META);
      const start2 = await auth.startLogin({ email: EMAIL, password: PASSWORD }, META);
      await expectAuthError(auth.verifySecondFactor({ challengeToken: start2.challengeToken, method: 'totp', code }, META), 'invalid_code');
    });

    it('lets only one of two simultaneous submissions of the same TOTP code pass', async () => {
      const a = await auth.startLogin({ email: EMAIL, password: PASSWORD }, META);
      const b = await auth.startLogin({ email: EMAIL, password: PASSWORD }, META);
      const code = totpNow();
      const results = await Promise.allSettled([
        auth.verifySecondFactor({ challengeToken: a.challengeToken, method: 'totp', code }, META),
        auth.verifySecondFactor({ challengeToken: b.challengeToken, method: 'totp', code }, META),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'invalid_code' } });
    });

    it('issues exactly one session when the last factor is submitted twice at once', async () => {
      const start = await auth.startLogin({ email: EMAIL, password: PASSWORD }, META);
      await auth.verifySecondFactor({ challengeToken: start.challengeToken, method: 'totp', code: totpNow() }, META);
      const code = mailer.last().code;
      const results = await Promise.allSettled([
        auth.verifyPossession({ challengeToken: start.challengeToken, code }, META),
        auth.verifyPossession({ challengeToken: start.challengeToken, code }, META),
      ]);
      const sessions = results.filter((r) => r.status === 'fulfilled' && r.value.status === 'complete');
      expect(sessions).toHaveLength(1);
      // enrollment session + this one
      expect(await db.col('admin_sessions').countDocuments()).toBe(2);
    });

    it('accepts each recovery code once in place of TOTP', async () => {
      const start = await auth.startLogin({ email: EMAIL, password: PASSWORD }, META);
      await auth.verifyPossession({ challengeToken: start.challengeToken, code: mailer.last().code }, META);
      const done = await auth.verifySecondFactor(
        { challengeToken: start.challengeToken, method: 'recovery_code', code: recoveryCodes[0]!.toUpperCase() },
        META,
      );
      expect(done.status).toBe('complete');
      const start2 = await auth.startLogin({ email: EMAIL, password: PASSWORD }, META);
      await expectAuthError(
        auth.verifySecondFactor({ challengeToken: start2.challengeToken, method: 'recovery_code', code: recoveryCodes[0]! }, META),
        'invalid_code',
      );
    });

    it('locks the source IP after repeated failures, even with the right password', async () => {
      for (let i = 0; i < THROTTLE_POLICY.ipMaxFailures; i++) {
        await expectAuthError(auth.startLogin({ email: EMAIL, password: 'Wrong-Password-1234' }, META), 'invalid_credentials');
      }
      await expectAuthError(auth.startLogin({ email: EMAIL, password: PASSWORD }, META), 'locked');
      // A different IP is not affected by this IP's lock.
      await expect(auth.startLogin({ email: EMAIL, password: PASSWORD }, { ...META, ip: '198.51.100.20' })).resolves.toBeDefined();
    });

    it('owner unlock clears a global (owner-bucket) lockout so the owner can sign in again (SEC-13)', async () => {
      // Fail from several distinct IPs, each below its own per-IP limit, until the global owner
      // bucket locks (an attacker can do this without knowing the owner email or any password).
      let ownerLocked = false;
      for (let ip = 0; ip < 5 && !ownerLocked; ip++) {
        for (let i = 0; i < THROTTLE_POLICY.ipMaxFailures - 1; i++) {
          const code = await auth
            .startLogin({ email: EMAIL, password: 'Wrong-Password-1234' }, { ...META, ip: `203.0.113.${ip}` })
            .then(() => 'ok', (e) => (e as AuthError).code);
          if (code === 'locked') { ownerLocked = true; break; }
        }
      }
      expect(ownerLocked).toBe(true);
      // The lock is global: an IP that never failed is still refused a fresh login with the right password.
      await expectAuthError(auth.startLogin({ email: EMAIL, password: PASSWORD }, { ...META, ip: '198.51.100.30' }), 'locked');
      // Root clears it from the console (betazen-sip owner unlock) without destroying the account.
      await auth.unlockLogin();
      await expect(auth.startLogin({ email: EMAIL, password: PASSWORD }, { ...META, ip: '198.51.100.30' })).resolves.toBeDefined();
    });

    it('refuses verification steps while locked and caps second-factor guesses per challenge', async () => {
      const start = await auth.startLogin({ email: EMAIL, password: PASSWORD }, META);
      for (let i = 0; i < 5; i++) {
        await expectAuthError(auth.verifySecondFactor({ challengeToken: start.challengeToken, method: 'totp', code: '000000' }, META), 'invalid_code');
      }
      // The sixth guess is refused without checking the code; the challenge is dead even for the right one.
      await expectAuthError(auth.verifySecondFactor({ challengeToken: start.challengeToken, method: 'totp', code: totpNow() }, META), 'invalid_code');
      await expectAuthError(auth.verifySecondFactor({ challengeToken: start.challengeToken, method: 'totp', code: totpNow() }, META), 'invalid_challenge');

      // An open challenge cannot be used to keep guessing once the IP is locked.
      const open = await auth.startLogin({ email: EMAIL, password: PASSWORD }, { ...META, ip: '198.51.100.77' });
      for (let i = 0; i < THROTTLE_POLICY.ipMaxFailures; i++) {
        await expectAuthError(auth.startLogin({ email: EMAIL, password: 'Wrong-Password-1234' }, { ...META, ip: '198.51.100.77' }), 'invalid_credentials');
      }
      await expectAuthError(auth.verifySecondFactor({ challengeToken: open.challengeToken, method: 'totp', code: totpNow() }, { ...META, ip: '198.51.100.77' }), 'locked');
      await expectAuthError(auth.verifyPossession({ challengeToken: open.challengeToken, code: '123456' }, { ...META, ip: '198.51.100.77' }), 'locked');
      await expectAuthError(auth.resendEmailOtp(open.challengeToken, { ...META, ip: '198.51.100.77' }), 'locked');
    });

    it('falls back to the console token when the email cannot be sent and leaves no usable OTP (Phase 15, ADR-78)', async () => {
      mailer.fail = true;
      const start = await auth.startLogin({ email: EMAIL, password: PASSWORD }, META);
      expect(start.deliveryFailed).toBe(true);
      expect(start.possessionMethod).toBe('console_token');
      expect(await db.col('otp_challenges').countDocuments({ invalidated_at: null })).toBe(0);
      // resending the email keeps failing explicitly
      await expectAuthError(auth.resendEmailOtp(start.challengeToken, META), 'wrong_factor');
    });

    it('rejects an expired challenge', async () => {
      const start = await auth.startLogin({ email: EMAIL, password: PASSWORD }, META);
      advance(AUTH_POLICY.challengeTtlMs + 1);
      await expectAuthError(auth.verifyPossession({ challengeToken: start.challengeToken, code: mailer.last().code }, META), 'invalid_challenge');
    });
  });

  describe('sessions (SEC-07) and step-up (SEC-09)', () => {
    beforeEach(async () => {
      await enroll();
      await activateEmailOtp();
    });

    it('expires after 15 minutes idle', async () => {
      const s = await login();
      advance(14 * 60_000);
      expect(await auth.validateSession(s.sessionToken)).not.toBeNull();
      advance(15 * 60_000 + 1);
      expect(await auth.validateSession(s.sessionToken)).toBeNull();
      // (enrollment also opens a session, so select the one under test)
      const row = await db.col<{ _id: string; revoke_reason: string }>('admin_sessions').findOne({ _id: s.sessionId });
      expect(row!.revoke_reason).toBe('idle_timeout');
    });

    it('expires after 8 hours even when active', async () => {
      const s = await login();
      for (let elapsed = 0; elapsed < AUTH_POLICY.sessionAbsoluteMs - 10 * 60_000; elapsed += 10 * 60_000) {
        advance(10 * 60_000);
        expect(await auth.validateSession(s.sessionToken)).not.toBeNull();
      }
      advance(11 * 60_000);
      expect(await auth.validateSession(s.sessionToken)).toBeNull();
    });

    it('rotates the token without extending the absolute lifetime, and checks CSRF', async () => {
      const s = await login();
      const info = (await auth.validateSession(s.sessionToken))!;
      expect(auth.verifyCsrf(info, s.csrfToken)).toBe(true);
      expect(auth.verifyCsrf(info, 'forged')).toBe(false);
      expect(auth.verifyCsrf(info, undefined)).toBe(false);

      const rotated = (await auth.rotateSession(s.sessionToken, META))!;
      expect(rotated.absoluteExpiresAt.getTime()).toBe(s.absoluteExpiresAt.getTime());
      expect(await auth.validateSession(s.sessionToken)).toBeNull();
      expect(await auth.validateSession(rotated.sessionToken)).not.toBeNull();
    });

    it('revokes on logout and revokes all other sessions', async () => {
      const a = await login();
      const b = await login();
      const aInfo = (await auth.validateSession(a.sessionToken))!;
      await auth.revokeAllSessions('password_changed', aInfo.sessionId);
      expect(await auth.validateSession(b.sessionToken)).toBeNull();
      await auth.revokeSession(aInfo.sessionId, 'logout', META);
      expect(await auth.validateSession(a.sessionToken)).toBeNull();
    });

    it('requires fresh MFA for critical actions and grants it via step-up', async () => {
      const s = await login();
      let info = (await auth.validateSession(s.sessionToken))!;
      expect(auth.isStepUpFresh(info)).toBe(true);
      advance(AUTH_POLICY.stepUpMaxAgeMs + 1);
      info = (await auth.validateSession(s.sessionToken))!;
      expect(auth.isStepUpFresh(info)).toBe(false);

      const step = await auth.startStepUp(info, META);
      expect(mailer.last().purpose).toBe('step_up');
      await auth.verifyPossession({ challengeToken: step.challengeToken, code: mailer.last().code }, META);
      const done = await auth.verifySecondFactor({ challengeToken: step.challengeToken, method: 'totp', code: totpNow() }, META);
      expect(done).toEqual({ status: 'complete', purpose: 'step_up', sessionId: info.sessionId });
      expect(auth.isStepUpFresh((await auth.validateSession(s.sessionToken))!)).toBe(true);
    });
  });

  it('records the whole story in a valid audit chain without secrets', async () => {
    await enroll();
    await activateEmailOtp();
    await login();
    const rows = await db.col<{ _id: number; action: string; details: unknown }>('audit_logs').find({}, { sort: { _id: 1 } }).toArray();
    const actions = rows.map((r) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining(['auth.console_token.issued', 'auth.owner.enrolled', 'auth.login.password', 'auth.login.possession', 'auth.login.totp', 'auth.login.completed']),
    );
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(PASSWORD);
    expect(dump).not.toContain(totpSecret);
    await expect(audit.verifyChain()).resolves.toMatchObject({ ok: true });
  });

  it('AuthError carries a machine-readable code', () => {
    const e = new AuthError('locked', 'x', new Date(0));
    expect(e.code).toBe('locked');
    expect(e.retryAfter?.getTime()).toBe(0);
  });
});
