import { randomInt } from 'node:crypto';
import type { Db, Queryable } from '../database/db';
import { AuditLog } from '../security/audit-log';
import { hmacSha256Hex, randomToken, safeEqualHex, sha256Hex } from '../security/crypto-util';
import { LoginThrottle, OWNER_BUCKET, ipBucket } from '../security/login-throttle';
import { checkPasswordPolicy, hashPassword, timingDummyHash, verifyPassword, type PasswordProblem } from '../security/password';
import { SecretVault } from '../security/secret-vault';
import { generateTotpSecret, otpauthUri, verifyTotp } from '../security/totp';

/**
 * Single-owner authentication (SEC-01..SEC-04, SEC-06, SEC-07, SEC-09, SEC-13, INS-07).
 *
 * Login = password, then BOTH:
 *   possession factor : email OTP; before SMTP is verified, a single-use console_login token
 *                       printed on the server's local console instead
 *   second factor     : TOTP, or a single-use offline recovery code
 * Every step is audited. No step reveals whether the email or the password was wrong.
 */

export const AUTH_POLICY = {
  emailOtpTtlMs: 3 * 60_000,
  emailOtpMaxAttempts: 5,
  emailOtpResendCooldownMs: 60_000,
  emailOtpMaxSendsPerChallenge: 5,
  challengeTtlMs: 10 * 60_000,
  sessionIdleSeconds: 15 * 60,
  sessionAbsoluteMs: 8 * 60 * 60_000,
  stepUpMaxAgeMs: 5 * 60_000,
  enrollmentTokenTtlMs: 60 * 60_000,
  consoleLoginTokenTtlMs: 10 * 60_000,
  recoveryCodeCount: 10,
} as const;

export type AuthErrorCode =
  | 'invalid_credentials'
  | 'locked'
  | 'invalid_token'
  | 'owner_exists'
  | 'no_owner'
  | 'weak_password'
  | 'invalid_email'
  | 'invalid_challenge'
  | 'invalid_code'
  | 'too_many_attempts'
  | 'resend_cooldown'
  | 'delivery_failed'
  | 'wrong_factor';

export class AuthError extends Error {
  override readonly name = 'AuthError';
  constructor(
    readonly code: AuthErrorCode,
    message: string = code,
    readonly retryAfter?: Date,
    readonly problems?: PasswordProblem[],
  ) {
    super(message);
  }
}

export interface Mailer {
  sendOtp(to: string, code: string, info: { purpose: 'login' | 'step_up'; expiresAt: Date; ip?: string | null }): Promise<void>;
}

export interface RequestMeta {
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

export interface AuthKeys {
  /** HMAC key for email OTP hashes (derived from the master key). */
  otpHmacKey: Buffer;
  /** HMAC key for recovery code hashes. */
  recoveryHmacKey: Buffer;
}

export interface IssuedSession {
  sessionId: string;
  sessionToken: string;
  csrfToken: string;
  absoluteExpiresAt: Date;
}

export interface SessionInfo {
  sessionId: string;
  ownerId: string;
  email: string;
  mfaVerifiedAt: Date;
  absoluteExpiresAt: Date;
  idleExpiresAt: Date;
  csrfTokenHash: string;
}

export type ChallengeState =
  | { status: 'pending'; possessionVerified: boolean; secondFactorVerified: boolean }
  | { status: 'complete'; purpose: 'login'; session: IssuedSession }
  | { status: 'complete'; purpose: 'step_up'; sessionId: string };

interface OwnerRow {
  id: string;
  email: string;
  password_hash: string;
  totp_secret_id: string | null;
  totp_last_used_step: string | number | null;
  status: 'active' | 'locked';
}

interface ChallengeRow {
  id: string;
  owner_id: string;
  purpose: 'login' | 'step_up';
  session_id: string | null;
  possession_method: 'email_otp' | 'console_token';
  possession_verified_at: Date | null;
  second_factor_verified_at: Date | null;
  expires_at: Date;
  consumed_at: Date | null;
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,63}$/;
const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o/1/l/i

export function normalizeRecoveryCode(code: string): string {
  return code.toLowerCase().replace(/[\s-]/g, '');
}

export class OwnerAuthService {
  constructor(
    private readonly db: Db,
    private readonly vault: SecretVault,
    private readonly audit: AuditLog,
    private readonly throttle: LoginThrottle,
    private readonly mailer: Mailer,
    private readonly keys: AuthKeys,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // ------------------------------------------------------------------ helpers

  private later(ms: number): Date {
    return new Date(this.now().getTime() + ms);
  }

  private async getOwner(q: Queryable = this.db, lock = false): Promise<OwnerRow | null> {
    const r = await q.query<OwnerRow>(`SELECT * FROM owner_account LIMIT 1${lock ? ' FOR UPDATE' : ''}`);
    return r.rows[0] ?? null;
  }

  async ownerExists(): Promise<boolean> {
    return (await this.getOwner()) !== null;
  }

  async isEmailOtpActive(q: Queryable = this.db): Promise<boolean> {
    const r = await q.query<{ value: unknown }>("SELECT value FROM server_settings WHERE key = 'security.email_otp_active'");
    return r.rows[0]?.value === true;
  }

  private otpHash(challengeId: string, code: string): string {
    return hmacSha256Hex(this.keys.otpHmacKey, `${challengeId}:${code}`);
  }

  private recoveryHash(code: string): string {
    return hmacSha256Hex(this.keys.recoveryHmacKey, normalizeRecoveryCode(code));
  }

  private generateRecoveryCode(): string {
    let s = '';
    for (let i = 0; i < 10; i++) s += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  }

  private async issueRecoveryCodes(tx: Queryable, ownerId: string): Promise<string[]> {
    await tx.query('DELETE FROM recovery_codes WHERE owner_id = $1', [ownerId]);
    const codes: string[] = [];
    for (let i = 0; i < AUTH_POLICY.recoveryCodeCount; i++) {
      const code = this.generateRecoveryCode();
      codes.push(code);
      await tx.query('INSERT INTO recovery_codes (owner_id, code_hash) VALUES ($1, $2)', [ownerId, this.recoveryHash(code)]);
    }
    return codes;
  }

  // ------------------------------------------------------------------ console tokens

  /**
   * Issues a single-use token for the local console (root shell on the server). Never exposed
   * over HTTP: the CLI calls this directly against the database.
   */
  async issueConsoleToken(purpose: 'enrollment' | 'console_login'): Promise<{ token: string; expiresAt: Date }> {
    return this.db.transaction(async (tx) => {
      const owner = await this.getOwner(tx);
      if (purpose === 'enrollment' && owner) throw new AuthError('owner_exists', 'an owner account already exists');
      if (purpose === 'console_login' && !owner) throw new AuthError('no_owner', 'no owner account exists yet');
      // Only the newest token of each purpose is valid.
      await tx.query('UPDATE console_tokens SET expires_at = $2 WHERE purpose = $1 AND used_at IS NULL AND expires_at > $2', [
        purpose,
        this.now(),
      ]);
      const token = randomToken(24);
      const expiresAt = this.later(
        purpose === 'enrollment' ? AUTH_POLICY.enrollmentTokenTtlMs : AUTH_POLICY.consoleLoginTokenTtlMs,
      );
      await tx.query('INSERT INTO console_tokens (purpose, token_hash, expires_at) VALUES ($1, $2, $3)', [
        purpose,
        sha256Hex(token),
        expiresAt,
      ]);
      await this.audit.append(
        { actorType: 'system', actorId: 'local-console', action: `auth.console_token.issued`, result: 'success', details: { purpose } },
        tx,
      );
      return { token, expiresAt };
    });
  }

  private async findEnrollmentToken(tx: Queryable, token: string) {
    const r = await tx.query<{ id: string; enrollment_totp_secret_id: string | null }>(
      `SELECT id, enrollment_totp_secret_id FROM console_tokens
        WHERE purpose = 'enrollment' AND token_hash = $1 AND used_at IS NULL AND expires_at > $2 FOR UPDATE`,
      [sha256Hex(token), this.now()],
    );
    return r.rows[0] ?? null;
  }

  // ------------------------------------------------------------------ enrollment

  /** Step 1: validates the enrollment token and stages a TOTP secret for the authenticator app. */
  async beginEnrollment(token: string): Promise<{ totpSecret: string; otpauthUri: string }> {
    return this.db.transaction(async (tx) => {
      if (await this.getOwner(tx)) throw new AuthError('owner_exists');
      const row = await this.findEnrollmentToken(tx, token);
      if (!row) throw new AuthError('invalid_token', 'enrollment token is invalid, used or expired');
      let secret: string | null = null;
      if (row.enrollment_totp_secret_id) secret = await this.vault.getById(row.enrollment_totp_secret_id, tx);
      if (!secret) {
        secret = generateTotpSecret();
        const stored = await this.vault.put(`enrollment.totp.${row.id}`, 'owner TOTP (pending enrollment)', secret, tx);
        await tx.query('UPDATE console_tokens SET enrollment_totp_secret_id = $2 WHERE id = $1', [row.id, stored.id]);
      }
      return { totpSecret: secret, otpauthUri: otpauthUri(secret, 'owner') };
    });
  }

  /**
   * Step 2: creates the single owner. The TOTP code proves the authenticator was set up.
   * Returns the offline recovery codes exactly once.
   */
  async completeEnrollment(
    input: { token: string; email: string; password: string; totpCode: string },
    meta: RequestMeta = {},
  ): Promise<{ ownerId: string; recoveryCodes: string[]; session: IssuedSession }> {
    const email = input.email.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) throw new AuthError('invalid_email');
    const problems = checkPasswordPolicy(input.password, email);
    if (problems.length) throw new AuthError('weak_password', 'password does not meet the policy', undefined, problems);
    const passwordHash = await hashPassword(input.password);

    return this.db.transaction(async (tx) => {
      if (await this.getOwner(tx)) throw new AuthError('owner_exists');
      const row = await this.findEnrollmentToken(tx, input.token);
      if (!row || !row.enrollment_totp_secret_id) throw new AuthError('invalid_token', 'enrollment token is invalid, used or expired');
      const secret = await this.vault.getById(row.enrollment_totp_secret_id, tx);
      const check = secret ? verifyTotp(secret, input.totpCode.trim(), this.now(), null) : { ok: false };
      if (!check.ok) throw new AuthError('invalid_code', 'authenticator code is not valid');

      await tx.query("UPDATE secrets_metadata SET name = 'owner.totp', purpose = 'owner TOTP' WHERE id = $1", [
        row.enrollment_totp_secret_id,
      ]);
      const owner = await tx.query<{ id: string }>(
        `INSERT INTO owner_account (email, password_hash, totp_secret_id, totp_enrolled_at, totp_last_used_step)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [email, passwordHash, row.enrollment_totp_secret_id, this.now(), check.step],
      );
      const ownerId = owner.rows[0]!.id;
      await tx.query('UPDATE console_tokens SET used_at = $2 WHERE id = $1', [row.id, this.now()]);
      await tx.query("UPDATE console_tokens SET expires_at = $1 WHERE purpose = 'enrollment' AND used_at IS NULL", [this.now()]);
      const recoveryCodes = await this.issueRecoveryCodes(tx, ownerId);
      await this.audit.append(
        { actorType: 'owner', actorId: ownerId, action: 'auth.owner.enrolled', result: 'success', ip: meta.ip, requestId: meta.requestId },
        tx,
      );
      // Enrollment already proved all three factors (console token = possession, password,
      // TOTP), so the first session is issued directly.
      const session = await this.createSession(tx, ownerId, meta, this.now(), this.later(AUTH_POLICY.sessionAbsoluteMs));
      await this.audit.append(
        { actorType: 'owner', actorId: ownerId, action: 'auth.login.completed', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'admin_session', targetId: session.sessionId, details: { via: 'enrollment' } },
        tx,
      );
      return { ownerId, recoveryCodes, session };
    });
  }

  // ------------------------------------------------------------------ challenges

  private async createChallenge(
    ownerId: string,
    email: string,
    purpose: 'login' | 'step_up',
    sessionId: string | null,
    meta: RequestMeta,
  ): Promise<{ challengeToken: string; possessionMethod: 'email_otp' | 'console_token'; expiresAt: Date }> {
    const challengeToken = randomToken();
    const expiresAt = this.later(AUTH_POLICY.challengeTtlMs);
    const { challengeId, possessionMethod, otp } = await this.db.transaction(async (tx) => {
      const method = (await this.isEmailOtpActive(tx)) ? 'email_otp' : 'console_token';
      const c = await tx.query<{ id: string }>(
        `INSERT INTO auth_challenges (token_hash, owner_id, purpose, session_id, possession_method, expires_at, ip, user_agent)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [sha256Hex(challengeToken), ownerId, purpose, sessionId, method, expiresAt, meta.ip ?? null, meta.userAgent ?? null],
      );
      const id = c.rows[0]!.id;
      const code = method === 'email_otp' ? await this.createOtp(tx, id) : null;
      return { challengeId: id, possessionMethod: method as 'email_otp' | 'console_token', otp: code };
    });
    if (otp) await this.deliverOtp(challengeId, email, otp, purpose, meta);
    return { challengeToken, possessionMethod, expiresAt };
  }

  private async createOtp(tx: Queryable, challengeId: string): Promise<{ code: string; expiresAt: Date }> {
    await tx.query(
      'UPDATE otp_challenges SET invalidated_at = $2 WHERE auth_challenge_id = $1 AND consumed_at IS NULL AND invalidated_at IS NULL',
      [challengeId, this.now()],
    );
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = this.later(AUTH_POLICY.emailOtpTtlMs);
    await tx.query(
      'INSERT INTO otp_challenges (auth_challenge_id, code_hash, max_attempts, expires_at, sent_at) VALUES ($1, $2, $3, $4, $5)',
      [challengeId, this.otpHash(challengeId, code), AUTH_POLICY.emailOtpMaxAttempts, expiresAt, this.now()],
    );
    return { code, expiresAt };
  }

  private async deliverOtp(
    challengeId: string,
    email: string,
    otp: { code: string; expiresAt: Date },
    purpose: 'login' | 'step_up',
    meta: RequestMeta,
  ): Promise<void> {
    try {
      await this.mailer.sendOtp(email, otp.code, { purpose, expiresAt: otp.expiresAt, ip: meta.ip });
    } catch (err) {
      await this.db.query('UPDATE otp_challenges SET invalidated_at = $2 WHERE auth_challenge_id = $1 AND invalidated_at IS NULL', [
        challengeId,
        this.now(),
      ]);
      await this.audit.append({
        actorType: 'system',
        action: 'auth.otp.delivery_failed',
        result: 'failure',
        targetType: 'auth_challenge',
        targetId: challengeId,
        details: { error: err instanceof Error ? err.message : String(err) },
      });
      throw new AuthError('delivery_failed', 'the verification email could not be sent');
    }
  }

  private async loadChallenge(tx: Queryable, challengeToken: string): Promise<ChallengeRow> {
    const r = await tx.query<ChallengeRow>(
      'SELECT * FROM auth_challenges WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > $2 FOR UPDATE',
      [sha256Hex(challengeToken), this.now()],
    );
    if (!r.rows[0]) throw new AuthError('invalid_challenge', 'verification session is invalid or expired');
    return r.rows[0];
  }

  // ------------------------------------------------------------------ login

  async startLogin(
    input: { email: string; password: string },
    meta: RequestMeta = {},
  ): Promise<{ challengeToken: string; possessionMethod: 'email_otp' | 'console_token'; expiresAt: Date }> {
    const buckets = [ipBucket(meta.ip), OWNER_BUCKET];
    const lockedUntil = await this.throttle.lockedUntil(buckets);
    if (lockedUntil) throw new AuthError('locked', 'too many failed attempts; try again later', lockedUntil);

    const owner = await this.getOwner();
    const email = input.email.trim().toLowerCase();
    // Always run Argon2 so response time does not reveal whether an owner/email exists.
    const passwordOk = await verifyPassword(owner?.password_hash ?? (await timingDummyHash()), input.password);
    if (!owner || owner.email !== email || !passwordOk || owner.status !== 'active') {
      await this.throttle.recordFailure(buckets);
      await this.audit.append({
        actorType: 'anonymous',
        action: 'auth.login.password',
        result: 'failure',
        ip: meta.ip,
        requestId: meta.requestId,
        details: { reason: owner?.status === 'locked' ? 'owner_locked' : 'invalid_credentials' },
      });
      throw new AuthError('invalid_credentials', 'email or password is incorrect');
    }
    const result = await this.createChallenge(owner.id, owner.email, 'login', null, meta);
    await this.audit.append({
      actorType: 'owner',
      actorId: owner.id,
      action: 'auth.login.password',
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { possessionMethod: result.possessionMethod },
    });
    return result;
  }

  /** Re-sends the email OTP (60 s cooldown, max sends per challenge). */
  async resendEmailOtp(challengeToken: string, meta: RequestMeta = {}): Promise<{ expiresAt: Date }> {
    const { challengeId, email, purpose, otp } = await this.db.transaction(async (tx) => {
      const c = await this.loadChallenge(tx, challengeToken);
      if (c.possession_method !== 'email_otp') throw new AuthError('wrong_factor', 'this verification does not use email');
      if (c.possession_verified_at) throw new AuthError('wrong_factor', 'email code already verified');
      const sent = await tx.query<{ n: string; last: Date }>(
        'SELECT count(*) AS n, max(sent_at) AS last FROM otp_challenges WHERE auth_challenge_id = $1',
        [c.id],
      );
      const n = Number(sent.rows[0]?.n ?? 0);
      if (n >= AUTH_POLICY.emailOtpMaxSendsPerChallenge) throw new AuthError('too_many_attempts', 'start the login again');
      const last = sent.rows[0]?.last ? new Date(sent.rows[0].last) : null;
      if (last && this.now().getTime() - last.getTime() < AUTH_POLICY.emailOtpResendCooldownMs) {
        throw new AuthError('resend_cooldown', 'please wait before requesting a new code', new Date(last.getTime() + AUTH_POLICY.emailOtpResendCooldownMs));
      }
      const owner = (await this.getOwner(tx))!;
      return { challengeId: c.id, email: owner.email, purpose: c.purpose, otp: await this.createOtp(tx, c.id) };
    });
    await this.deliverOtp(challengeId, email, otp, purpose, meta);
    return { expiresAt: otp.expiresAt };
  }

  /** Verifies the possession factor: email OTP, or console_login token before SMTP is active. */
  async verifyPossession(input: { challengeToken: string; code: string }, meta: RequestMeta = {}): Promise<ChallengeState> {
    const outcome = await this.db.transaction(async (tx) => {
      const c = await this.loadChallenge(tx, input.challengeToken);
      if (c.possession_verified_at) return { challenge: c, ok: true as const };
      const code = input.code.trim();

      if (c.possession_method === 'email_otp') {
        const r = await tx.query<{ id: string; code_hash: string; attempts: number; max_attempts: number; expires_at: Date }>(
          `SELECT id, code_hash, attempts, max_attempts, expires_at FROM otp_challenges
            WHERE auth_challenge_id = $1 AND consumed_at IS NULL AND invalidated_at IS NULL
            ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
          [c.id],
        );
        const otp = r.rows[0];
        if (!otp || new Date(otp.expires_at) <= this.now()) return { challenge: c, ok: false as const, error: 'invalid_code' as const };
        if (otp.attempts >= otp.max_attempts) return { challenge: c, ok: false as const, error: 'too_many_attempts' as const };
        const match = /^\d{6}$/.test(code) && safeEqualHex(this.otpHash(c.id, code), otp.code_hash);
        if (!match) {
          const attempts = otp.attempts + 1;
          await tx.query(
            `UPDATE otp_challenges SET attempts = $2, invalidated_at = CASE WHEN $2 >= max_attempts THEN $3::timestamptz ELSE NULL END WHERE id = $1`,
            [otp.id, attempts, this.now()],
          );
          return { challenge: c, ok: false as const, error: (attempts >= otp.max_attempts ? 'too_many_attempts' : 'invalid_code') as AuthErrorCode };
        }
        await tx.query('UPDATE otp_challenges SET consumed_at = $2 WHERE id = $1', [otp.id, this.now()]);
      } else {
        const t = await tx.query<{ id: string }>(
          `UPDATE console_tokens SET used_at = $3
            WHERE purpose = 'console_login' AND token_hash = $1 AND used_at IS NULL AND expires_at > $2 RETURNING id`,
          [sha256Hex(code), this.now(), this.now()],
        );
        if (!t.rows[0]) return { challenge: c, ok: false as const, error: 'invalid_code' as const };
      }
      await tx.query('UPDATE auth_challenges SET possession_verified_at = $2 WHERE id = $1', [c.id, this.now()]);
      return { challenge: { ...c, possession_verified_at: this.now() }, ok: true as const };
    });

    await this.audit.append({
      actorType: 'owner',
      actorId: outcome.challenge.owner_id,
      action: `auth.${outcome.challenge.purpose}.possession`,
      result: outcome.ok ? 'success' : 'failure',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { method: outcome.challenge.possession_method },
    });
    if (!outcome.ok) {
      await this.throttle.recordFailure([ipBucket(meta.ip), OWNER_BUCKET]);
      throw new AuthError(outcome.error, outcome.error === 'too_many_attempts' ? 'too many wrong codes; request a new one' : 'code is not valid');
    }
    return this.maybeComplete(input.challengeToken, meta);
  }

  /** Verifies the second factor: TOTP code, or a single-use offline recovery code. */
  async verifySecondFactor(
    input: { challengeToken: string; method: 'totp' | 'recovery_code'; code: string },
    meta: RequestMeta = {},
  ): Promise<ChallengeState> {
    const outcome = await this.db.transaction(async (tx) => {
      const c = await this.loadChallenge(tx, input.challengeToken);
      if (c.second_factor_verified_at) return { challenge: c, ok: true as const };
      // Lock the owner row so two concurrent submissions of the same TOTP code cannot both pass.
      const owner = (await this.getOwner(tx, true))!;
      let ok = false;
      if (input.method === 'totp') {
        const secret = owner.totp_secret_id ? await this.vault.getById(owner.totp_secret_id, tx) : null;
        const last = owner.totp_last_used_step === null ? null : Number(owner.totp_last_used_step);
        const check = secret ? verifyTotp(secret, input.code.trim(), this.now(), last) : { ok: false as const };
        if (check.ok) {
          await tx.query('UPDATE owner_account SET totp_last_used_step = $2 WHERE id = $1', [owner.id, check.step]);
          ok = true;
        }
      } else {
        const used = await tx.query<{ id: string }>(
          'UPDATE recovery_codes SET used_at = $3 WHERE owner_id = $1 AND code_hash = $2 AND used_at IS NULL RETURNING id',
          [owner.id, this.recoveryHash(input.code), this.now()],
        );
        ok = used.rows.length === 1;
      }
      if (ok) {
        await tx.query('UPDATE auth_challenges SET second_factor_method = $2, second_factor_verified_at = $3 WHERE id = $1', [
          c.id,
          input.method,
          this.now(),
        ]);
      }
      return { challenge: c, ok };
    });

    await this.audit.append({
      actorType: 'owner',
      actorId: outcome.challenge.owner_id,
      action: input.method === 'recovery_code' ? 'auth.recovery_code.used' : `auth.${outcome.challenge.purpose}.totp`,
      result: outcome.ok ? 'success' : 'failure',
      ip: meta.ip,
      requestId: meta.requestId,
    });
    if (!outcome.ok) {
      await this.throttle.recordFailure([ipBucket(meta.ip), OWNER_BUCKET]);
      throw new AuthError('invalid_code', 'code is not valid');
    }
    return this.maybeComplete(input.challengeToken, meta);
  }

  /** Finishes the challenge once both factors are verified: issues a session or grants step-up. */
  private async maybeComplete(challengeToken: string, meta: RequestMeta): Promise<ChallengeState> {
    const state = await this.db.transaction<ChallengeState>(async (tx) => {
      const c = await this.loadChallenge(tx, challengeToken);
      if (!c.possession_verified_at || !c.second_factor_verified_at) {
        return { status: 'pending', possessionVerified: !!c.possession_verified_at, secondFactorVerified: !!c.second_factor_verified_at };
      }
      await tx.query('UPDATE auth_challenges SET consumed_at = $2 WHERE id = $1', [c.id, this.now()]);
      if (c.purpose === 'step_up') {
        const r = await tx.query(
          'UPDATE admin_sessions SET mfa_verified_at = $2 WHERE id = $1 AND revoked_at IS NULL RETURNING id',
          [c.session_id, this.now()],
        );
        if (r.rowCount === 0) throw new AuthError('invalid_challenge', 'session ended before step-up completed');
        await this.audit.append(
          { actorType: 'owner', actorId: c.owner_id, action: 'auth.step_up.granted', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'admin_session', targetId: c.session_id },
          tx,
        );
        return { status: 'complete', purpose: 'step_up', sessionId: c.session_id! };
      }
      const session = await this.createSession(tx, c.owner_id, meta, this.now(), this.later(AUTH_POLICY.sessionAbsoluteMs));
      await this.audit.append(
        { actorType: 'owner', actorId: c.owner_id, action: 'auth.login.completed', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'admin_session', targetId: session.sessionId },
        tx,
      );
      return { status: 'complete', purpose: 'login', session };
    });
    // Outside the transaction: the throttle uses its own connection (never nest connections
    // inside a transaction; with a single-connection engine that deadlocks).
    if (state.status === 'complete' && state.purpose === 'login') {
      await this.throttle.reset([ipBucket(meta.ip), OWNER_BUCKET]);
    }
    return state;
  }

  // ------------------------------------------------------------------ sessions

  private async createSession(
    tx: Queryable,
    ownerId: string,
    meta: RequestMeta,
    mfaVerifiedAt: Date,
    absoluteExpiresAt: Date,
    rotatedFrom: string | null = null,
  ): Promise<IssuedSession> {
    const sessionToken = randomToken();
    const csrfToken = randomToken();
    const r = await tx.query<{ id: string }>(
      `INSERT INTO admin_sessions (token_hash, csrf_token_hash, owner_id, created_at, last_seen_at, idle_timeout_sec,
                                   absolute_expires_at, mfa_verified_at, rotated_from, ip, user_agent)
       VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        sha256Hex(sessionToken),
        sha256Hex(csrfToken),
        ownerId,
        this.now(),
        AUTH_POLICY.sessionIdleSeconds,
        absoluteExpiresAt,
        mfaVerifiedAt,
        rotatedFrom,
        meta.ip ?? null,
        meta.userAgent ?? null,
      ],
    );
    return { sessionId: r.rows[0]!.id, sessionToken, csrfToken, absoluteExpiresAt };
  }

  /** Returns the live session or null. Idle-expired sessions are revoked on the spot. */
  async validateSession(sessionToken: string, opts: { touch?: boolean } = {}): Promise<SessionInfo | null> {
    if (!sessionToken || sessionToken.length > 200) return null;
    const r = await this.db.query<{
      id: string;
      owner_id: string;
      email: string;
      last_seen_at: Date;
      idle_timeout_sec: number;
      absolute_expires_at: Date;
      mfa_verified_at: Date;
      revoked_at: Date | null;
      csrf_token_hash: string;
      status: string;
    }>(
      `SELECT s.id, s.owner_id, o.email, o.status, s.last_seen_at, s.idle_timeout_sec, s.absolute_expires_at,
              s.mfa_verified_at, s.revoked_at, s.csrf_token_hash
         FROM admin_sessions s JOIN owner_account o ON o.id = s.owner_id WHERE s.token_hash = $1`,
      [sha256Hex(sessionToken)],
    );
    const s = r.rows[0];
    if (!s || s.revoked_at || s.status !== 'active') return null;
    const now = this.now();
    const absolute = new Date(s.absolute_expires_at);
    const idleExpires = new Date(new Date(s.last_seen_at).getTime() + s.idle_timeout_sec * 1000);
    if (absolute <= now || idleExpires <= now) {
      await this.revokeSession(s.id, absolute <= now ? 'absolute_timeout' : 'idle_timeout');
      return null;
    }
    if (opts.touch !== false) {
      await this.db.query('UPDATE admin_sessions SET last_seen_at = $2 WHERE id = $1', [s.id, now]);
    }
    const lastSeen = opts.touch !== false ? now : new Date(s.last_seen_at);
    return {
      sessionId: s.id,
      ownerId: s.owner_id,
      email: s.email,
      mfaVerifiedAt: new Date(s.mfa_verified_at),
      absoluteExpiresAt: absolute,
      idleExpiresAt: new Date(lastSeen.getTime() + s.idle_timeout_sec * 1000),
      csrfTokenHash: s.csrf_token_hash,
    };
  }

  verifyCsrf(session: SessionInfo, csrfToken: string | undefined | null): boolean {
    if (!csrfToken || csrfToken.length > 200) return false;
    return safeEqualHex(sha256Hex(csrfToken), session.csrfTokenHash);
  }

  /** Critical actions require MFA within the last AUTH_POLICY.stepUpMaxAgeMs (SEC-09). */
  isStepUpFresh(session: SessionInfo): boolean {
    return this.now().getTime() - session.mfaVerifiedAt.getTime() <= AUTH_POLICY.stepUpMaxAgeMs;
  }

  /** Issues a new token for the same session lifetime (never extends the absolute limit). */
  async rotateSession(sessionToken: string, meta: RequestMeta = {}): Promise<IssuedSession | null> {
    const current = await this.validateSession(sessionToken, { touch: false });
    if (!current) return null;
    return this.db.transaction(async (tx) => {
      const revoked = await tx.query(
        "UPDATE admin_sessions SET revoked_at = $2, revoke_reason = 'rotated' WHERE id = $1 AND revoked_at IS NULL RETURNING id",
        [current.sessionId, this.now()],
      );
      if (revoked.rowCount === 0) return null;
      return this.createSession(tx, current.ownerId, meta, current.mfaVerifiedAt, current.absoluteExpiresAt, current.sessionId);
    });
  }

  async revokeSession(sessionId: string, reason: string, meta: RequestMeta = {}): Promise<void> {
    const r = await this.db.query<{ owner_id: string }>(
      'UPDATE admin_sessions SET revoked_at = $2, revoke_reason = $3 WHERE id = $1 AND revoked_at IS NULL RETURNING owner_id',
      [sessionId, this.now(), reason],
    );
    if (r.rows[0]) {
      await this.audit.append({
        actorType: reason === 'logout' ? 'owner' : 'system',
        actorId: r.rows[0].owner_id,
        action: 'auth.session.revoked',
        result: 'success',
        targetType: 'admin_session',
        targetId: sessionId,
        ip: meta.ip,
        requestId: meta.requestId,
        details: { reason },
      });
    }
  }

  /** Revokes every session (e.g. after password change), optionally keeping the current one. */
  async revokeAllSessions(reason: string, exceptSessionId?: string): Promise<number> {
    const r = await this.db.query(
      'UPDATE admin_sessions SET revoked_at = $1, revoke_reason = $2 WHERE revoked_at IS NULL AND ($3::uuid IS NULL OR id <> $3::uuid) RETURNING id',
      [this.now(), reason, exceptSessionId ?? null],
    );
    await this.audit.append({ actorType: 'owner', action: 'auth.session.revoked_all', result: 'success', details: { reason, count: r.rowCount } });
    return r.rowCount;
  }

  /** Starts re-authentication for a critical action on an existing session. */
  async startStepUp(session: SessionInfo, meta: RequestMeta = {}) {
    return this.createChallenge(session.ownerId, session.email, 'step_up', session.sessionId, meta);
  }

  /**
   * LOCAL CONSOLE ONLY (CLI `owner reset --confirm`): removes the owner account, its sessions,
   * TOTP secret and recovery codes so a new owner can enroll. The audit log is kept.
   */
  async resetOwner(): Promise<boolean> {
    const removed = await this.db.transaction(async (tx) => {
      const owner = await this.getOwner(tx, true);
      if (!owner) return false;
      await tx.query('DELETE FROM owner_account WHERE id = $1', [owner.id]);
      if (owner.totp_secret_id) await tx.query('DELETE FROM secrets_metadata WHERE id = $1', [owner.totp_secret_id]);
      await tx.query("DELETE FROM secrets_metadata WHERE name LIKE 'enrollment.totp.%'");
      await tx.query('UPDATE console_tokens SET expires_at = $1 WHERE used_at IS NULL AND expires_at > $1', [this.now()]);
      await tx.query('DELETE FROM login_throttle');
      await this.audit.append(
        { actorType: 'system', actorId: 'local-console', action: 'auth.owner.reset', result: 'success', targetType: 'owner_account', targetId: owner.id },
        tx,
      );
      return true;
    });
    return removed;
  }

  async remainingRecoveryCodes(ownerId: string): Promise<number> {
    const r = await this.db.query<{ n: string }>('SELECT count(*) AS n FROM recovery_codes WHERE owner_id = $1 AND used_at IS NULL', [ownerId]);
    return Number(r.rows[0]?.n ?? 0);
  }

  /** Replaces all recovery codes (requires a fresh step-up in the controller layer). */
  async regenerateRecoveryCodes(session: SessionInfo, meta: RequestMeta = {}): Promise<string[]> {
    return this.db.transaction(async (tx) => {
      const codes = await this.issueRecoveryCodes(tx, session.ownerId);
      await this.audit.append(
        { actorType: 'owner', actorId: session.ownerId, action: 'auth.recovery_codes.regenerated', result: 'success', ip: meta.ip, requestId: meta.requestId },
        tx,
      );
      return codes;
    });
  }
}
