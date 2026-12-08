import { checkPasswordPolicy, hashPassword, verifyPassword } from '../../src/security/password';
import { base32Decode, base32Encode, generateTotpSecret, hotp, otpauthUri, totpAt, verifyTotp } from '../../src/security/totp';
import { canonicalJson, redact } from '../../src/security/audit-log';
import { safeEqualHex, sha256Hex } from '../../src/security/crypto-util';

describe('TOTP (SEC-04)', () => {
  // RFC 6238 Appendix B, SHA-1, 8 digits, ASCII secret "12345678901234567890".
  const rfcSecret = Buffer.from('12345678901234567890', 'ascii');
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ])('matches RFC 6238 vector at T=%i', (t, expected) => {
    expect(hotp(rfcSecret, BigInt(Math.floor(t / 30)), 8)).toBe(expected);
  });

  it('base32 matches RFC 4648 vectors and round-trips', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Encode(Buffer.from('f'))).toBe('MY');
    expect(base32Decode('MZXW6YTBOI').toString()).toBe('foobar');
    const s = generateTotpSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Encode(base32Decode(s))).toBe(s);
  });

  it('accepts ±1 step drift, rejects replay and malformed codes', () => {
    const secret = generateTotpSecret();
    const t = new Date('2026-12-09T10:00:15Z');
    const code = totpAt(secret, t);
    const ok = verifyTotp(secret, code, t, null);
    expect(ok.ok).toBe(true);
    expect(verifyTotp(secret, totpAt(secret, new Date(t.getTime() - 30_000)), t, null).ok).toBe(true);
    expect(verifyTotp(secret, totpAt(secret, new Date(t.getTime() - 90_000)), t, null).ok).toBe(false);
    expect(verifyTotp(secret, code, t, ok.step!)).toEqual({ ok: false, reason: 'replay' });
    expect(verifyTotp(secret, '12345', t, null).reason).toBe('format');
    expect(verifyTotp(secret, 'abcdef', t, null).reason).toBe('format');
  });

  it('builds an otpauth URI for authenticator apps', () => {
    const uri = otpauthUri('JBSWY3DPEHPK3PXP', 'owner');
    expect(uri.startsWith('otpauth://totp/BetaZen%20SIP%20Controller%3Aowner?')).toBe(true);
    expect(uri).toContain('secret=JBSWY3DPEHPK3PXP');
    expect(uri).toContain('period=30');
  });
});

describe('password (SEC-02)', () => {
  it('enforces length, variety and email rules', () => {
    expect(checkPasswordPolicy('short')).toContain('too_short');
    expect(checkPasswordPolicy('aaaaaaaaaaaaaaaaaa')).toContain('low_variety');
    expect(checkPasswordPolicy('sayantan-strong-pass-99', 'sayantan@example.com')).toContain('contains_email');
    expect(checkPasswordPolicy('x'.repeat(300))).toContain('too_long');
    expect(checkPasswordPolicy('correct horse battery staple')).toEqual([]);
  });

  it('hashes with Argon2id and verifies', async () => {
    const h = await hashPassword('correct horse battery staple');
    expect(h.startsWith('$argon2id$v=19$m=65536,t=3,p=1$')).toBe(true);
    await expect(verifyPassword(h, 'correct horse battery staple')).resolves.toBe(true);
    await expect(verifyPassword(h, 'correct horse battery stapl3')).resolves.toBe(false);
    await expect(verifyPassword('not-a-hash', 'x')).resolves.toBe(false);
  });
});

describe('redaction and canonical JSON (SEC-12)', () => {
  it('redacts secrets at any depth but keeps harmless fields', () => {
    const out = redact({
      password: 'p',
      nested: { apiKey: 'k', token: 't', statusCode: 403, code: '123456' },
      list: [{ secret: 's', name: 'n' }],
    }) as Record<string, any>;
    expect(out.password).toBe('[REDACTED]');
    expect(out.nested.apiKey).toBe('[REDACTED]');
    expect(out.nested.token).toBe('[REDACTED]');
    expect(out.nested.code).toBe('[REDACTED]');
    expect(out.nested.statusCode).toBe(403);
    expect(out.list[0]).toEqual({ secret: '[REDACTED]', name: 'n' });
  });

  it('produces key-order independent JSON', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 1, e: 0 }] } })).toBe('{"a":{"c":[3,{"e":0,"f":1}],"d":2},"b":1}');
  });

  it('compares hex in constant time and rejects length mismatch', () => {
    const h = sha256Hex('x');
    expect(safeEqualHex(h, h)).toBe(true);
    expect(safeEqualHex(h, sha256Hex('y'))).toBe(false);
    expect(safeEqualHex(h, h.slice(2))).toBe(false);
    expect(safeEqualHex('', '')).toBe(false);
  });
});
