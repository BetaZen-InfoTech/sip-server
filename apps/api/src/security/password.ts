import { Algorithm, hash, verify } from '@node-rs/argon2';

/**
 * Argon2id parameters (SEC-02). 64 MiB memory, 3 iterations, 1 lane is above the OWASP
 * 2024 minimum (19 MiB, t=2) and costs ~100 ms on the target server.
 */
export const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 65_536,
  timeCost: 3,
  parallelism: 1,
} as const;

export const PASSWORD_MIN_LENGTH = 14;
/** Upper bound prevents hashing-cost denial of service. */
export const PASSWORD_MAX_LENGTH = 256;

export type PasswordProblem = 'too_short' | 'too_long' | 'contains_email' | 'low_variety';

/**
 * Owner password policy. Length is the main control; variety rules only reject degenerate
 * inputs such as "aaaaaaaaaaaaaa" or "12345678901234".
 */
export function checkPasswordPolicy(password: string, email?: string): PasswordProblem[] {
  const problems: PasswordProblem[] = [];
  const length = [...password].length;
  if (length < PASSWORD_MIN_LENGTH) problems.push('too_short');
  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_LENGTH) problems.push('too_long');
  if (email) {
    const local = email.split('@')[0]?.toLowerCase() ?? '';
    if (local.length >= 4 && password.toLowerCase().includes(local)) problems.push('contains_email');
  }
  if (new Set(password).size < 6) problems.push('low_variety');
  return problems;
}

export async function hashPassword(password: string): Promise<string> {
  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_LENGTH) throw new Error('password too long');
  return hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(storedHash: string, password: string): Promise<boolean> {
  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_LENGTH) return false;
  try {
    return await verify(storedHash, password);
  } catch {
    return false;
  }
}

/**
 * A valid Argon2id hash of a random value, verified when no owner exists so that
 * "unknown account" and "wrong password" take the same time.
 */
let dummyHash: Promise<string> | undefined;
export function timingDummyHash(): Promise<string> {
  dummyHash ??= hash(`dummy-${Math.random()}`, ARGON2_OPTIONS);
  return dummyHash;
}
