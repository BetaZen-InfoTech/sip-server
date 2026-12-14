import { randomInt, randomUUID } from 'node:crypto';
import { inTx, type Store, type Tx } from '../database/mongo';
import { AuditLog } from '../security/audit-log';
import { hmacSha256Hex, randomToken, safeEqualHex, sha256Hex } from '../security/crypto-util';
import { LoginThrottle, OWNER_BUCKET, ipBucket } from '../security/login-throttle';
import { checkPasswordPolicy, hashPassword, timingDummyHash, verifyPassword, type PasswordProblem } from '../security/password';
import { SecretVault } from '../security/secret-vault';
import { generateTotpSecret, otpauthUri, verifyTotp } from '../security/totp';
import { SmtpNotConfiguredError } from '../notify/mailer';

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
  secondFactorMaxAttemptsPerChallenge: 5,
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

/** Phase 15: WebAuthn security keys as an alternative second factor (ADR-79), bound late by the security module. */
export interface WebAuthnHook {
  /** Verifies an assertion for an auth challenge inside the caller's transaction; true updates the counter. */
  verifyAssertion(tx: Tx, authChallengeId: string, ownerId: string, credential: unknown, requestHost: string | null): Promise<boolean>;
  /** True when the owner has a key and the request host is the active production admin host. */
  availableFor(requestHost: string | null): Promise<boolean>;
  assertionOptions(challengeToken: string, requestHost: string | null): Promise<Record<string, unknown>>;
}

export interface ChallengeStart {
  challengeToken: string;
  possessionMethod: 'email_otp' | 'console_token';
  expiresAt: Date;
  /** The email code could not be sent, so the challenge uses the console token instead (never a lock-out). */
  deliveryFailed?: boolean;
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


/** Stored owner (singleton). */
export interface OwnerDoc {
  _id: string;
  singleton: true;
  email: string;
  password_hash: string;
  password_changed_at: Date;
  totp_secret_id: string | null;
  totp_enrolled_at: Date | null;
  totp_last_used_step: number | null;
  status: 'active' | 'locked';
  created_at: Date;
  updated_at: Date;
}

export interface ConsoleTokenDoc {
  _id: string;
  purpose: 'enrollment' | 'console_login';
  token_hash: string;
  enrollment_totp_secret_id: string | null;
  expires_at: Date;
  used_at: Date | null;
  created_by: string;
  created_at: Date;
}

export interface ChallengeDoc {
  _id: string;
  token_hash: string;
  owner_id: string;
  purpose: 'login' | 'step_up';
  session_id: string | null;
  possession_method: 'email_otp' | 'console_token';
  possession_verified_at: Date | null;
  second_factor_method: 'totp' | 'recovery_code' | 'webauthn' | null;
  second_factor_verified_at: Date | null;
  /** Second-factor guesses made against this challenge (capped, SEC-13). */
  second_factor_attempts?: number;
  expires_at: Date;
  consumed_at: Date | null;
  ip: string | null;
  user_agent: string | null;
  created_at: Date;
}

export interface OtpDoc {
  _id: string;
  auth_challenge_id: string;
  code_hash: string;
  attempts: number;
  max_attempts: number;
  expires_at: Date;
  consumed_at: Date | null;
  invalidated_at: Date | null;
  sent_at: Date;
  created_at: Date;
}

export interface RecoveryCodeDoc {
  _id: string;
  owner_id: string;
  code_hash: string;
  used_at: Date | null;
  created_at: Date;
}

export interface SessionDoc {
  _id: string;
  token_hash: string;
  csrf_token_hash: string;
  owner_id: string;
  created_at: Date;
  last_seen_at: Date;
  idle_timeout_sec: number;
  absolute_expires_at: Date;
  mfa_verified_at: Date;
  revoked_at: Date | null;
  revoke_reason: string | null;
  rotated_from: string | null;
  ip: string | null;
  user_agent: string | null;
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,63}$/;
const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o/1/l/i

export function normalizeRecoveryCode(code: string): string {
  return code.toLowerCase().replace(/[\s-]/g, '');
}

/**
 * Concurrency: every "check then consume" step is a single conditional update (e.g. set used_at
 * only where used_at is null), so two concurrent requests can never both consume the same token,
 * code or challenge. Multi-document steps run in transactions; conflicting transactions are
 * retried by the driver.
 */
export class OwnerAuthService {
  constructor(
    private readonly store: Store,
    private readonly vault: SecretVault,
    private readonly audit: AuditLog,
    private readonly throttle: LoginThrottle,
    private readonly mailer: Mailer,
    private readonly keys: AuthKeys,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private webauthnHook: WebAuthnHook | null = null;

  /** Phase 15: enables the 'webauthn' second factor. Called once by the security module. */
  useWebAuthn(hook: WebAuthnHook): void {
    this.webauthnHook = hook;
  }

  webauthn(): WebAuthnHook | null {
    return this.webauthnHook;
  }

  // ------------------------------------------------------------------ helpers

  private later(ms: number): Date {
    return new Date(this.now().getTime() + ms);
  }

  private get owners() {
    return this.store.col<OwnerDoc>('owner_account');
  }
  private get tokens() {
    return this.store.col<ConsoleTokenDoc>('console_tokens');
  }
  private get challenges() {
    return this.store.col<ChallengeDoc>('auth_challenges');
  }
  private get otps() {
    return this.store.col<OtpDoc>('otp_challenges');
  }
  private get recovery() {
    return this.store.col<RecoveryCodeDoc>('recovery_codes');
  }
  private get sessions() {
    return this.store.col<SessionDoc>('admin_sessions');
  }

  private async getOwner(tx?: Tx): Promise<OwnerDoc | null> {
    return this.owners.findOne({}, inTx(tx));
  }

  async ownerExists(): Promise<boolean> {
    return (await this.getOwner()) !== null;
  }

  /** The owner's public profile (no hashes), or null before enrollment. */
  async ownerProfile(): Promise<{ id: string; email: string; status: string; createdAt: Date; totpEnrolledAt: Date | null } | null> {
    const o = await this.getOwner();
    return o ? { id: o._id, email: o.email, status: o.status, createdAt: o.created_at, totpEnrolledAt: o.totp_enrolled_at } : null;
  }

  async isEmailOtpActive(tx?: Tx): Promise<boolean> {
    const s = await this.store
      .col<{ _id: string; value: unknown }>('server_settings')
      .findOne({ _id: 'security.email_otp_active' }, inTx(tx));
    return s?.value === true;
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

  private async issueRecoveryCodes(tx: Tx, ownerId: string): Promise<string[]> {
    await this.recovery.deleteMany({ owner_id: ownerId }, { session: tx });
    const codes: string[] = [];
    const docs: RecoveryCodeDoc[] = [];
    for (let i = 0; i < AUTH_POLICY.recoveryCodeCount; i++) {
      const code = this.generateRecoveryCode();
      codes.push(code);
      docs.push({ _id: randomUUID(), owner_id: ownerId, code_hash: this.recoveryHash(code), used_at: null, created_at: this.now() });
    }
    await this.recovery.insertMany(docs, { session: tx });
    return codes;
  }

  // ------------------------------------------------------------------ console tokens

  /**
   * Issues a single-use token for the local console (root shell on the server). Never exposed
   * over HTTP: the CLI calls this directly against the database.
   */
  async issueConsoleToken(purpose: 'enrollment' | 'console_login'): Promise<{ token: string; expiresAt: Date }> {
    return this.store.transaction(async (tx) => {
      const owner = await this.getOwner(tx);
      if (purpose === 'enrollment' && owner) throw new AuthError('owner_exists', 'an owner account already exists');
      if (purpose === 'console_login' && !owner) throw new AuthError('no_owner', 'no owner account exists yet');
      const now = this.now();
      // Only the newest token of each purpose is valid.
      await this.tokens.updateMany({ purpose, used_at: null, expires_at: { $gt: now } }, { $set: { expires_at: now } }, { session: tx });
      const token = randomToken(24);
      const expiresAt = this.later(purpose === 'enrollment' ? AUTH_POLICY.enrollmentTokenTtlMs : AUTH_POLICY.consoleLoginTokenTtlMs);
      await this.tokens.insertOne(
        {
          _id: randomUUID(),
          purpose,
          token_hash: sha256Hex(token),
          enrollment_totp_secret_id: null,
          expires_at: expiresAt,
          used_at: null,
          created_by: 'local-console',
          created_at: now,
        },
        { session: tx },
      );
      await this.audit.append(
        { actorType: 'system', actorId: 'local-console', action: `auth.console_token.issued`, result: 'success', details: { purpose } },
        tx,
      );
      return { token, expiresAt };
    });
  }

  private async findEnrollmentToken(tx: Tx, token: string): Promise<ConsoleTokenDoc | null> {
    return this.tokens.findOne(
      { purpose: 'enrollment', token_hash: sha256Hex(token), used_at: null, expires_at: { $gt: this.now() } },
      { session: tx },
    );
  }

  // ------------------------------------------------------------------ enrollment

  /** Step 1: validates the enrollment token and stages a TOTP secret for the authenticator app. */
  async beginEnrollment(token: string): Promise<{ totpSecret: string; otpauthUri: string }> {
    return this.store.transaction(async (tx) => {
      if (await this.getOwner(tx)) throw new AuthError('owner_exists');
      const row = await this.findEnrollmentToken(tx, token);
      if (!row) throw new AuthError('invalid_token', 'enrollment token is invalid, used or expired');
      let secret: string | null = null;
      if (row.enrollment_totp_secret_id) secret = await this.vault.getById(row.enrollment_totp_secret_id, tx);
      if (!secret) {
        secret = generateTotpSecret();
        const stored = await this.vault.put(`enrollment.totp.${row._id}`, 'owner TOTP (pending enrollment)', secret, tx);
        await this.tokens.updateOne({ _id: row._id }, { $set: { enrollment_totp_secret_id: stored.id } }, { session: tx });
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

    return this.store.transaction(async (tx) => {
      if (await this.getOwner(tx)) throw new AuthError('owner_exists');
      const row = await this.findEnrollmentToken(tx, input.token);
      if (!row || !row.enrollment_totp_secret_id) throw new AuthError('invalid_token', 'enrollment token is invalid, used or expired');
      const secret = await this.vault.getById(row.enrollment_totp_secret_id, tx);
      const check = secret ? verifyTotp(secret, input.totpCode.trim(), this.now(), null) : { ok: false as const };
      if (!check.ok) throw new AuthError('invalid_code', 'authenticator code is not valid');
      const now = this.now();

      const used = await this.tokens.updateOne({ _id: row._id, used_at: null }, { $set: { used_at: now } }, { session: tx });
      if (used.modifiedCount !== 1) throw new AuthError('invalid_token', 'enrollment token is invalid, used or expired');
      await this.tokens.updateMany({ purpose: 'enrollment', used_at: null }, { $set: { expires_at: now } }, { session: tx });
      await this.store
        .col('secrets')
        .updateOne({ _id: row.enrollment_totp_secret_id as never }, { $set: { name: 'owner.totp', purpose: 'owner TOTP' } }, { session: tx });
      const ownerId = randomUUID();
      await this.owners.insertOne(
        {
          _id: ownerId,
          singleton: true,
          email,
          password_hash: passwordHash,
          password_changed_at: now,
          totp_secret_id: row.enrollment_totp_secret_id,
          totp_enrolled_at: now,
          totp_last_used_step: check.step ?? null,
          status: 'active',
          created_at: now,
          updated_at: now,
        },
        { session: tx },
      );
      const recoveryCodes = await this.issueRecoveryCodes(tx, ownerId);
      await this.audit.append(
        { actorType: 'owner', actorId: ownerId, action: 'auth.owner.enrolled', result: 'success', ip: meta.ip, requestId: meta.requestId },
        tx,
      );
      // Enrollment already proved all three factors (console token = possession, password,
      // TOTP), so the first session is issued directly.
      const session = await this.createSession(tx, ownerId, meta, now, this.later(AUTH_POLICY.sessionAbsoluteMs));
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
  ): Promise<ChallengeStart> {
    const challengeToken = randomToken();
    const expiresAt = this.later(AUTH_POLICY.challengeTtlMs);
    const { challengeId, possessionMethod, otp } = await this.store.transaction(async (tx) => {
      const method: 'email_otp' | 'console_token' = (await this.isEmailOtpActive(tx)) ? 'email_otp' : 'console_token';
      const id = randomUUID();
      await this.challenges.insertOne(
        {
          _id: id,
          token_hash: sha256Hex(challengeToken),
          owner_id: ownerId,
          purpose,
          session_id: sessionId,
          possession_method: method,
          possession_verified_at: null,
          second_factor_method: null,
          second_factor_verified_at: null,
          expires_at: expiresAt,
          consumed_at: null,
          ip: meta.ip ?? null,
          user_agent: meta.userAgent ?? null,
          created_at: this.now(),
        },
        { session: tx },
      );
      const code = method === 'email_otp' ? await this.createOtp(tx, id) : null;
      return { challengeId: id, possessionMethod: method, otp: code };
    });
    if (!otp) return { challengeToken, possessionMethod, expiresAt };
    try {
      await this.deliverOtp(challengeId, email, otp, purpose, meta);
      return { challengeToken, possessionMethod, expiresAt };
    } catch (err) {
      if (!(err instanceof AuthError) || err.code !== 'delivery_failed') throw err;
      // Never lock the owner out: root access on the server console is a stronger possession factor.
      await this.fallbackToConsoleToken(challengeId, purpose, err, meta);
      return { challengeToken, possessionMethod: 'console_token', expiresAt, deliveryFailed: true };
    }
  }

  private async fallbackToConsoleToken(challengeId: string, purpose: 'login' | 'step_up', err: AuthError, meta: RequestMeta): Promise<void> {
    await this.challenges.updateOne(
      { _id: challengeId, possession_method: 'email_otp', possession_verified_at: null },
      { $set: { possession_method: 'console_token' } },
    );
    const cause = (err as { cause?: unknown }).cause;
    const reason = cause instanceof SmtpNotConfiguredError ? 'smtp_not_configured' : 'smtp_error';
    const now = this.now();
    await this.store.db.collection('server_settings').updateOne(
      { _id: 'security.email_otp_meta' as never },
      { $set: { 'value.lastFallbackAt': now.toISOString(), updated_at: now, updated_by: 'system' }, $inc: { 'value.fallbackCount': 1 } },
      { upsert: true },
    );
    await this.audit.append({
      actorType: 'system',
      action: 'auth.otp.fallback_console',
      result: 'failure',
      ip: meta.ip,
      requestId: meta.requestId,
      targetType: 'auth_challenge',
      targetId: challengeId,
      details: { purpose, reason },
    });
  }

  private async createOtp(tx: Tx, challengeId: string): Promise<{ code: string; expiresAt: Date }> {
    const now = this.now();
    await this.otps.updateMany(
      { auth_challenge_id: challengeId, consumed_at: null, invalidated_at: null },
      { $set: { invalidated_at: now } },
      { session: tx },
    );
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = this.later(AUTH_POLICY.emailOtpTtlMs);
    await this.otps.insertOne(
      {
        _id: randomUUID(),
        auth_challenge_id: challengeId,
        code_hash: this.otpHash(challengeId, code),
        attempts: 0,
        max_attempts: AUTH_POLICY.emailOtpMaxAttempts,
        expires_at: expiresAt,
        consumed_at: null,
        invalidated_at: null,
        sent_at: now,
        created_at: now,
      },
      { session: tx },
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
      await this.otps.updateMany({ auth_challenge_id: challengeId, invalidated_at: null }, { $set: { invalidated_at: this.now() } });
      await this.audit.append({
        actorType: 'system',
        action: 'auth.otp.delivery_failed',
        result: 'failure',
        targetType: 'auth_challenge',
        targetId: challengeId,
        details: { error: err instanceof Error ? err.message : String(err) },
      });
      const failed = new AuthError('delivery_failed', 'the verification email could not be sent');
      (failed as { cause?: unknown }).cause = err;
      throw failed;
    }
  }

  /** Refuses verification steps while the IP or owner bucket is locked (SEC-13). */
  private async assertNotLocked(meta: RequestMeta): Promise<void> {
    const lockedUntil = await this.throttle.lockedUntil([ipBucket(meta.ip), OWNER_BUCKET]);
    if (lockedUntil) throw new AuthError('locked', 'too many failed attempts; try again later', lockedUntil);
  }

  private async loadChallenge(tx: Tx, challengeToken: string): Promise<ChallengeDoc> {
    const c = await this.challenges.findOne(
      { token_hash: sha256Hex(challengeToken), consumed_at: null, expires_at: { $gt: this.now() } },
      { session: tx },
    );
    if (!c) throw new AuthError('invalid_challenge', 'verification session is invalid or expired');
    return c;
  }

  // ------------------------------------------------------------------ login

  async startLogin(
    input: { email: string; password: string },
    meta: RequestMeta = {},
  ): Promise<ChallengeStart> {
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
    const result = await this.createChallenge(owner._id, owner.email, 'login', null, meta);
    await this.audit.append({
      actorType: 'owner',
      actorId: owner._id,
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
    await this.assertNotLocked(meta);
    const { challengeId, email, purpose, otp } = await this.store.transaction(async (tx) => {
      const c = await this.loadChallenge(tx, challengeToken);
      if (c.possession_method !== 'email_otp') throw new AuthError('wrong_factor', 'this verification does not use email');
      if (c.possession_verified_at) throw new AuthError('wrong_factor', 'email code already verified');
      const n = await this.otps.countDocuments({ auth_challenge_id: c._id }, { session: tx });
      if (n >= AUTH_POLICY.emailOtpMaxSendsPerChallenge) throw new AuthError('too_many_attempts', 'start the login again');
      const lastDoc = await this.otps.findOne({ auth_challenge_id: c._id }, { sort: { sent_at: -1 }, session: tx });
      const last = lastDoc ? new Date(lastDoc.sent_at) : null;
      if (last && this.now().getTime() - last.getTime() < AUTH_POLICY.emailOtpResendCooldownMs) {
        throw new AuthError('resend_cooldown', 'please wait before requesting a new code', new Date(last.getTime() + AUTH_POLICY.emailOtpResendCooldownMs));
      }
      const owner = (await this.getOwner(tx))!;
      return { challengeId: c._id, email: owner.email, purpose: c.purpose, otp: await this.createOtp(tx, c._id) };
    });
    await this.deliverOtp(challengeId, email, otp, purpose, meta);
    return { expiresAt: otp.expiresAt };
  }

  /** Verifies the possession factor: email OTP, or console_login token before SMTP is active. */
  async verifyPossession(input: { challengeToken: string; code: string }, meta: RequestMeta = {}): Promise<ChallengeState> {
    await this.assertNotLocked(meta);
    type Outcome = { challenge: ChallengeDoc; ok: true } | { challenge: ChallengeDoc; ok: false; error: AuthErrorCode };
    const outcome = await this.store.transaction<Outcome>(async (tx) => {
      const c = await this.loadChallenge(tx, input.challengeToken);
      if (c.possession_verified_at) return { challenge: c, ok: true };
      const code = input.code.trim();
      const now = this.now();

      if (c.possession_method === 'email_otp') {
        const otp = await this.otps.findOne(
          { auth_challenge_id: c._id, consumed_at: null, invalidated_at: null },
          { sort: { created_at: -1 }, session: tx },
        );
        if (!otp || new Date(otp.expires_at) <= now) return { challenge: c, ok: false, error: 'invalid_code' };
        if (otp.attempts >= otp.max_attempts) return { challenge: c, ok: false, error: 'too_many_attempts' };
        const match = /^\d{6}$/.test(code) && safeEqualHex(this.otpHash(c._id, code), otp.code_hash);
        if (!match) {
          const attempts = otp.attempts + 1;
          await this.otps.updateOne(
            { _id: otp._id },
            { $set: { attempts, invalidated_at: attempts >= otp.max_attempts ? now : null } },
            { session: tx },
          );
          return { challenge: c, ok: false, error: attempts >= otp.max_attempts ? 'too_many_attempts' : 'invalid_code' };
        }
        const consumed = await this.otps.updateOne({ _id: otp._id, consumed_at: null }, { $set: { consumed_at: now } }, { session: tx });
        if (consumed.modifiedCount !== 1) return { challenge: c, ok: false, error: 'invalid_code' };
      } else {
        const t = await this.tokens.findOneAndUpdate(
          { purpose: 'console_login', token_hash: sha256Hex(code), used_at: null, expires_at: { $gt: now } },
          { $set: { used_at: now } },
          { session: tx },
        );
        if (!t) return { challenge: c, ok: false, error: 'invalid_code' };
      }
      await this.challenges.updateOne({ _id: c._id }, { $set: { possession_verified_at: now } }, { session: tx });
      return { challenge: { ...c, possession_verified_at: now }, ok: true };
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
    input: { challengeToken: string; method: 'totp' | 'recovery_code' | 'webauthn'; code: string; credential?: unknown; requestHost?: string | null },
    meta: RequestMeta = {},
  ): Promise<ChallengeState> {
    await this.assertNotLocked(meta);
    const outcome = await this.store.transaction(async (tx) => {
      const c = await this.loadChallenge(tx, input.challengeToken);
      if (c.second_factor_verified_at) return { challenge: c, ok: true };
      // Every guess is counted atomically before it is checked; the challenge dies at the cap.
      const counted = await this.challenges.findOneAndUpdate(
        { _id: c._id, consumed_at: null, second_factor_attempts: { $not: { $gte: AUTH_POLICY.secondFactorMaxAttemptsPerChallenge } } },
        { $inc: { second_factor_attempts: 1 } },
        { session: tx, returnDocument: 'after' },
      );
      if (!counted) {
        await this.challenges.updateOne({ _id: c._id, consumed_at: null }, { $set: { consumed_at: this.now() } }, { session: tx });
        return { challenge: c, ok: false };
      }
      const owner = (await this.getOwner(tx))!;
      const now = this.now();
      let ok = false;
      if (input.method === 'webauthn') {
        ok = this.webauthnHook ? await this.webauthnHook.verifyAssertion(tx, c._id, owner._id, input.credential, input.requestHost ?? null) : false;
      } else if (input.method === 'totp') {
        const secret = owner.totp_secret_id ? await this.vault.getById(owner.totp_secret_id, tx) : null;
        const last = owner.totp_last_used_step === null || owner.totp_last_used_step === undefined ? null : Number(owner.totp_last_used_step);
        const check = secret ? verifyTotp(secret, input.code.trim(), now, last) : { ok: false as const };
        if (check.ok && check.step !== undefined) {
          // Conditional on the step still being newer: two concurrent submissions of the same
          // code cannot both pass (replay protection, SEC-04).
          const r = await this.owners.updateOne(
            { _id: owner._id, $or: [{ totp_last_used_step: null }, { totp_last_used_step: { $lt: check.step } }] },
            { $set: { totp_last_used_step: check.step } },
            { session: tx },
          );
          ok = r.modifiedCount === 1;
        }
      } else {
        const used = await this.recovery.findOneAndUpdate(
          { owner_id: owner._id, code_hash: this.recoveryHash(input.code), used_at: null },
          { $set: { used_at: now } },
          { session: tx },
        );
        ok = used !== null;
      }
      if (ok) {
        await this.challenges.updateOne(
          { _id: c._id },
          { $set: { second_factor_method: input.method, second_factor_verified_at: now } },
          { session: tx },
        );
      }
      return { challenge: c, ok };
    });

    await this.audit.append({
      actorType: 'owner',
      actorId: outcome.challenge.owner_id,
      action: input.method === 'recovery_code' ? 'auth.recovery_code.used' : `auth.${outcome.challenge.purpose}.${input.method === 'webauthn' ? 'webauthn' : 'totp'}`,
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
    const state = await this.store.transaction<ChallengeState>(async (tx) => {
      const c = await this.loadChallenge(tx, challengeToken);
      if (!c.possession_verified_at || !c.second_factor_verified_at) {
        return { status: 'pending', possessionVerified: !!c.possession_verified_at, secondFactorVerified: !!c.second_factor_verified_at };
      }
      const now = this.now();
      const consumed = await this.challenges.updateOne({ _id: c._id, consumed_at: null }, { $set: { consumed_at: now } }, { session: tx });
      if (consumed.modifiedCount !== 1) throw new AuthError('invalid_challenge', 'verification session is invalid or expired');
      if (c.purpose === 'step_up') {
        const r = await this.sessions.updateOne({ _id: c.session_id!, revoked_at: null }, { $set: { mfa_verified_at: now } }, { session: tx });
        if (r.matchedCount === 0) throw new AuthError('invalid_challenge', 'session ended before step-up completed');
        await this.audit.append(
          { actorType: 'owner', actorId: c.owner_id, action: 'auth.step_up.granted', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'admin_session', targetId: c.session_id },
          tx,
        );
        return { status: 'complete', purpose: 'step_up', sessionId: c.session_id! };
      }
      const session = await this.createSession(tx, c.owner_id, meta, now, this.later(AUTH_POLICY.sessionAbsoluteMs));
      await this.audit.append(
        { actorType: 'owner', actorId: c.owner_id, action: 'auth.login.completed', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'admin_session', targetId: session.sessionId },
        tx,
      );
      return { status: 'complete', purpose: 'login', session };
    });
    if (state.status === 'complete' && state.purpose === 'login') {
      await this.throttle.reset([ipBucket(meta.ip), OWNER_BUCKET]);
    }
    return state;
  }

  // ------------------------------------------------------------------ sessions

  private async createSession(
    tx: Tx,
    ownerId: string,
    meta: RequestMeta,
    mfaVerifiedAt: Date,
    absoluteExpiresAt: Date,
    rotatedFrom: string | null = null,
  ): Promise<IssuedSession> {
    const sessionToken = randomToken();
    const csrfToken = randomToken();
    const id = randomUUID();
    const now = this.now();
    await this.sessions.insertOne(
      {
        _id: id,
        token_hash: sha256Hex(sessionToken),
        csrf_token_hash: sha256Hex(csrfToken),
        owner_id: ownerId,
        created_at: now,
        last_seen_at: now,
        idle_timeout_sec: AUTH_POLICY.sessionIdleSeconds,
        absolute_expires_at: absoluteExpiresAt,
        mfa_verified_at: mfaVerifiedAt,
        revoked_at: null,
        revoke_reason: null,
        rotated_from: rotatedFrom,
        ip: meta.ip ?? null,
        user_agent: meta.userAgent ?? null,
      },
      { session: tx },
    );
    return { sessionId: id, sessionToken, csrfToken, absoluteExpiresAt };
  }

  /** Returns the live session or null. Idle-expired sessions are revoked on the spot. */
  async validateSession(sessionToken: string, opts: { touch?: boolean } = {}): Promise<SessionInfo | null> {
    if (!sessionToken || sessionToken.length > 200) return null;
    const s = await this.sessions.findOne({ token_hash: sha256Hex(sessionToken) });
    if (!s || s.revoked_at) return null;
    const owner = await this.owners.findOne({ _id: s.owner_id }, { projection: { email: 1, status: 1 } });
    if (!owner || owner.status !== 'active') return null;
    const now = this.now();
    const absolute = new Date(s.absolute_expires_at);
    const idleExpires = new Date(new Date(s.last_seen_at).getTime() + s.idle_timeout_sec * 1000);
    if (absolute <= now || idleExpires <= now) {
      await this.revokeSession(s._id, absolute <= now ? 'absolute_timeout' : 'idle_timeout');
      return null;
    }
    if (opts.touch !== false) {
      await this.sessions.updateOne({ _id: s._id, revoked_at: null }, { $set: { last_seen_at: now } });
    }
    const lastSeen = opts.touch !== false ? now : new Date(s.last_seen_at);
    return {
      sessionId: s._id,
      ownerId: s.owner_id,
      email: owner.email,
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
    return this.store.transaction(async (tx) => {
      const revoked = await this.sessions.updateOne(
        { _id: current.sessionId, revoked_at: null },
        { $set: { revoked_at: this.now(), revoke_reason: 'rotated' } },
        { session: tx },
      );
      if (revoked.modifiedCount === 0) return null;
      return this.createSession(tx, current.ownerId, meta, current.mfaVerifiedAt, current.absoluteExpiresAt, current.sessionId);
    });
  }

  async revokeSession(sessionId: string, reason: string, meta: RequestMeta = {}): Promise<void> {
    const s = await this.sessions.findOneAndUpdate(
      { _id: sessionId, revoked_at: null },
      { $set: { revoked_at: this.now(), revoke_reason: reason } },
      { projection: { owner_id: 1 } },
    );
    if (s) {
      await this.audit.append({
        actorType: reason === 'logout' ? 'owner' : 'system',
        actorId: s.owner_id,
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
    const r = await this.sessions.updateMany(
      { revoked_at: null, ...(exceptSessionId ? { _id: { $ne: exceptSessionId } } : {}) },
      { $set: { revoked_at: this.now(), revoke_reason: reason } },
    );
    await this.audit.append({ actorType: 'owner', action: 'auth.session.revoked_all', result: 'success', details: { reason, count: r.modifiedCount } });
    return r.modifiedCount;
  }

  /** Starts re-authentication for a critical action on an existing session. */
  async startStepUp(session: SessionInfo, meta: RequestMeta = {}): Promise<ChallengeStart> {
    return this.createChallenge(session.ownerId, session.email, 'step_up', session.sessionId, meta);
  }

  /**
   * LOCAL CONSOLE ONLY (CLI `owner reset --confirm`): removes the owner account, its sessions,
   * TOTP secret and recovery codes so a new owner can enroll. The audit log is kept.
   */
  async resetOwner(): Promise<boolean> {
    return this.store.transaction(async (tx) => {
      const owner = await this.getOwner(tx);
      if (!owner) return false;
      const now = this.now();
      const challengeIds = (await this.challenges.find({ owner_id: owner._id }, { projection: { _id: 1 }, session: tx }).toArray()).map((c) => c._id);
      await this.otps.deleteMany({ auth_challenge_id: { $in: challengeIds } }, { session: tx });
      await this.challenges.deleteMany({ owner_id: owner._id }, { session: tx });
      await this.sessions.deleteMany({ owner_id: owner._id }, { session: tx });
      await this.recovery.deleteMany({ owner_id: owner._id }, { session: tx });
      await this.owners.deleteOne({ _id: owner._id }, { session: tx });
      const secrets = this.store.col<{ _id: string; name: string }>('secrets');
      if (owner.totp_secret_id) await secrets.deleteOne({ _id: owner.totp_secret_id }, { session: tx });
      await secrets.deleteMany({ name: { $regex: '^enrollment\\.totp\\.' } }, { session: tx });
      await this.tokens.updateMany({ used_at: null, expires_at: { $gt: now } }, { $set: { expires_at: now } }, { session: tx });
      await this.store.col('login_throttle').deleteMany({}, { session: tx });
      await this.audit.append(
        { actorType: 'system', actorId: 'local-console', action: 'auth.owner.reset', result: 'success', targetType: 'owner_account', targetId: owner._id },
        tx,
      );
      return true;
    });
  }

  /**
   * Clears the login brute-force locks and counters (SEC-13 recovery). The owner bucket is global,
   * so a flood of failed passwords from several addresses can deny the sole owner a fresh login for
   * the lock window — including the console-token path, because that also begins with startLogin.
   * Root on the server console is the designated stronger factor, so this gives a non-destructive
   * way back in (unlike `resetOwner`, which clears the throttle only by deleting the account). It
   * does not change the throttle policy, so distributed-guess protection is unchanged for attackers.
   */
  async unlockLogin(): Promise<void> {
    await this.throttle.clearAll();
    await this.audit.append({
      actorType: 'system',
      actorId: 'local-console',
      action: 'auth.login.unlock',
      result: 'success',
      targetType: 'login_throttle',
      targetId: 'all',
    });
  }

  async remainingRecoveryCodes(ownerId: string): Promise<number> {
    return this.recovery.countDocuments({ owner_id: ownerId, used_at: null });
  }

  /** Replaces all recovery codes (requires a fresh step-up in the controller layer). */
  async regenerateRecoveryCodes(session: SessionInfo, meta: RequestMeta = {}): Promise<string[]> {
    return this.store.transaction(async (tx) => {
      const codes = await this.issueRecoveryCodes(tx, session.ownerId);
      await this.audit.append(
        { actorType: 'owner', actorId: session.ownerId, action: 'auth.recovery_codes.regenerated', result: 'success', ip: meta.ip, requestId: meta.requestId },
        tx,
      );
      return codes;
    });
  }

  /** Active (not revoked, not expired) sessions of the owner, newest activity first. */
  async listSessions(ownerId: string): Promise<SessionDoc[]> {
    const now = this.now();
    const docs = await this.sessions
      .find({ owner_id: ownerId, revoked_at: null, absolute_expires_at: { $gt: now } }, { sort: { last_seen_at: -1 } })
      .toArray();
    return docs.filter((s) => new Date(s.last_seen_at).getTime() + s.idle_timeout_sec * 1000 > now.getTime());
  }

  async countOpenSessions(): Promise<number> {
    return this.sessions.countDocuments({ revoked_at: null, absolute_expires_at: { $gt: this.now() } });
  }

  async sessionBelongsTo(sessionId: string, ownerId: string): Promise<boolean> {
    return (await this.sessions.countDocuments({ _id: sessionId, owner_id: ownerId, revoked_at: null })) > 0;
  }
}
