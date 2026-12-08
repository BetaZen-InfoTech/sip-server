import { randomBytes } from 'node:crypto';
import { AuditLog } from '../../src/security/audit-log';
import { LoginThrottle, OWNER_BUCKET, THROTTLE_POLICY } from '../../src/security/login-throttle';
import { SecretVault, SecretVaultError, deriveKey, generateKeyringJson, parseKeyring, type MasterKeyring } from '../../src/security/secret-vault';
import { createTestDb, type PGliteDb } from '../support/pglite-db';

describe('SecretVault (SEC-11)', () => {
  let db: PGliteDb;
  let keyring: MasterKeyring;
  beforeEach(async () => {
    db = await createTestDb();
    keyring = parseKeyring(generateKeyringJson());
  });
  afterEach(async () => db.close());

  it('stores ciphertext only and decrypts the current version', async () => {
    const vault = new SecretVault(db, keyring);
    await vault.put('smtp.password', 'SMTP', 'hunter2-very-secret');
    const raw = await db.query<{ ciphertext: string }>('SELECT ciphertext FROM secret_values');
    expect(JSON.stringify(raw.rows)).not.toContain('hunter2');
    await expect(vault.getByName('smtp.password')).resolves.toBe('hunter2-very-secret');
    const v2 = await vault.put('smtp.password', 'SMTP', 'rotated-value');
    expect(v2.version).toBe(2);
    await expect(vault.getByName('smtp.password')).resolves.toBe('rotated-value');
    await expect(vault.getByName('missing.secret')).resolves.toBeNull();
  });

  it('detects tampered ciphertext', async () => {
    const vault = new SecretVault(db, keyring);
    await vault.put('a.secret', 'test', 'value-a');
    await db.query("UPDATE secret_values SET ciphertext = 'AAAA' || substr(ciphertext, 5)");
    await expect(vault.getByName('a.secret')).rejects.toBeInstanceOf(SecretVaultError);
  });

  it('binds ciphertext to its row (swapping rows fails)', async () => {
    const vault = new SecretVault(db, keyring);
    const a = await vault.put('a.secret', 'test', 'value-a');
    const b = await vault.put('b.secret', 'test', 'value-b');
    await db.query(
      `UPDATE secret_values SET nonce = src.nonce, ciphertext = src.ciphertext, auth_tag = src.auth_tag
         FROM (SELECT nonce, ciphertext, auth_tag FROM secret_values WHERE secret_id = $1) src WHERE secret_id = $2`,
      [a.id, b.id],
    );
    await expect(vault.getByName('b.secret')).rejects.toThrow(/failed authentication/);
  });

  it('re-encrypts everything after master key rotation', async () => {
    await new SecretVault(db, keyring).put('a.secret', 'test', 'value-a');
    const rotated: MasterKeyring = {
      current: 2,
      keys: new Map([...keyring.keys, [2, randomBytes(32)]]),
    };
    const vault2 = new SecretVault(db, rotated);
    await expect(vault2.reencryptToCurrentKey()).resolves.toBe(1);
    const kv = await db.query<{ key_version: number }>('SELECT key_version FROM secret_values');
    expect(kv.rows[0]!.key_version).toBe(2);
    // Old key can be removed from the keyring after re-encryption.
    const onlyNew: MasterKeyring = { current: 2, keys: new Map([[2, rotated.keys.get(2)!]]) };
    await expect(new SecretVault(db, onlyNew).getByName('a.secret')).resolves.toBe('value-a');
  });

  it('validates keyring files and derives distinct purpose keys', () => {
    expect(() => parseKeyring('{}')).toThrow(SecretVaultError);
    expect(() => parseKeyring('{"current":1,"keys":{"1":"c2hvcnQ="}}')).toThrow(/32 bytes/);
    expect(() => parseKeyring('{"current":2,"keys":{"1":"' + randomBytes(32).toString('base64') + '"}}')).toThrow(/missing/);
    expect(deriveKey(keyring, 'otp').equals(deriveKey(keyring, 'recovery'))).toBe(false);
    expect(deriveKey(keyring, 'otp')).toHaveLength(32);
  });
});

describe('AuditLog hash chain (SEC-12)', () => {
  let db: PGliteDb;
  beforeEach(async () => {
    db = await createTestDb();
  });
  afterEach(async () => db.close());

  it('chains entries, redacts details and verifies', async () => {
    const audit = new AuditLog(db);
    await audit.append({ actorType: 'system', action: 'test.first', result: 'success', details: { password: 'x', note: 'ok' } });
    await audit.append({ actorType: 'owner', actorId: 'o1', action: 'test.second', result: 'denied', ip: '10.0.0.1' });
    const rows = await db.query<{ prev_hash: string; hash: string; details: any }>('SELECT * FROM audit_logs ORDER BY id');
    expect(rows.rows[0]!.prev_hash).toBe('GENESIS');
    expect(rows.rows[1]!.prev_hash).toBe(rows.rows[0]!.hash);
    expect(rows.rows[0]!.details).toEqual({ password: '[REDACTED]', note: 'ok' });
    await expect(audit.verifyChain()).resolves.toEqual({ ok: true, checked: 2 });
  });

  it('detects a row edited by someone bypassing the trigger', async () => {
    const audit = new AuditLog(db);
    await audit.append({ actorType: 'system', action: 'test.first', result: 'success' });
    const second = await audit.append({ actorType: 'system', action: 'test.second', result: 'failure' });
    await audit.append({ actorType: 'system', action: 'test.third', result: 'success' });
    // Simulates a privileged attacker: disables the trigger and rewrites history.
    await db.exec(`ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_no_update;
                   UPDATE audit_logs SET result = 'success' WHERE id = ${second.id};
                   ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_no_update;`);
    const v = await audit.verifyChain();
    expect(v.ok).toBe(false);
    expect(v.brokenAtId).toBe(second.id);
  });
});

describe('LoginThrottle (SEC-13)', () => {
  let db: PGliteDb;
  let now: Date;
  beforeEach(async () => {
    db = await createTestDb();
    now = new Date('2026-12-09T10:00:00Z');
  });
  afterEach(async () => db.close());

  it('locks an IP after the limit and unlocks after the lock period', async () => {
    const t = new LoginThrottle(db, () => now);
    const buckets = ['ip:198.51.100.7'];
    for (let i = 0; i < THROTTLE_POLICY.ipMaxFailures - 1; i++) await t.recordFailure(buckets);
    await expect(t.lockedUntil(buckets)).resolves.toBeNull();
    await t.recordFailure(buckets);
    const locked = await t.lockedUntil(buckets);
    expect(locked?.getTime()).toBe(now.getTime() + THROTTLE_POLICY.lockMs);
    now = new Date(now.getTime() + THROTTLE_POLICY.lockMs + 1000);
    await expect(t.lockedUntil(buckets)).resolves.toBeNull();
  });

  it('forgets failures older than the window', async () => {
    const t = new LoginThrottle(db, () => now);
    for (let i = 0; i < THROTTLE_POLICY.ipMaxFailures - 1; i++) await t.recordFailure(['ip:a']);
    now = new Date(now.getTime() + THROTTLE_POLICY.windowMs + 1000);
    await t.recordFailure(['ip:a']);
    await expect(t.lockedUntil(['ip:a'])).resolves.toBeNull();
  });

  it('uses a higher limit for the global owner bucket', async () => {
    const t = new LoginThrottle(db, () => now);
    for (let i = 0; i < THROTTLE_POLICY.ipMaxFailures; i++) await t.recordFailure([OWNER_BUCKET]);
    await expect(t.lockedUntil([OWNER_BUCKET])).resolves.toBeNull();
  });
});
