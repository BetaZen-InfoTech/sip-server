import { randomBytes } from 'node:crypto';
import { AuditLog, type AuditDoc } from '../../src/security/audit-log';
import { LoginThrottle, OWNER_BUCKET, THROTTLE_POLICY } from '../../src/security/login-throttle';
import { SecretVault, SecretVaultError, deriveKey, generateKeyringJson, parseKeyring, type MasterKeyring, type SecretDoc } from '../../src/security/secret-vault';
import { createTestStore, type TestStore } from '../support/mongo-db';

describe('SecretVault (SEC-11)', () => {
  let store: TestStore;
  let keyring: MasterKeyring;
  beforeEach(async () => {
    store = await createTestStore();
    keyring = parseKeyring(generateKeyringJson());
  });
  afterEach(async () => store.close());

  it('stores ciphertext only and decrypts the current version', async () => {
    const vault = new SecretVault(store, keyring);
    await vault.put('smtp.password', 'SMTP', 'hunter2-very-secret');
    const raw = await store.col('secrets').find().toArray();
    expect(JSON.stringify(raw)).not.toContain('hunter2');
    await expect(vault.getByName('smtp.password')).resolves.toBe('hunter2-very-secret');
    const v2 = await vault.put('smtp.password', 'SMTP', 'rotated-value');
    expect(v2.version).toBe(2);
    await expect(vault.getByName('smtp.password')).resolves.toBe('rotated-value');
    await expect(vault.getByName('missing.secret')).resolves.toBeNull();
    const doc = await store.col<SecretDoc>('secrets').findOne({ name: 'smtp.password' });
    expect(doc!.versions.map((v) => v.version)).toEqual([1, 2]);
  });

  it('detects tampered ciphertext', async () => {
    const vault = new SecretVault(store, keyring);
    await vault.put('a.secret', 'test', 'value-a');
    const doc = (await store.col<SecretDoc>('secrets').findOne({ name: 'a.secret' }))!;
    const ct = doc.versions[0]!.ciphertext;
    await store.col<SecretDoc>('secrets').updateOne({ _id: doc._id }, { $set: { 'versions.0.ciphertext': `AAAA${ct.slice(4)}` } });
    await expect(vault.getByName('a.secret')).rejects.toBeInstanceOf(SecretVaultError);
  });

  it('binds ciphertext to its secret (copying a value to another secret fails)', async () => {
    const vault = new SecretVault(store, keyring);
    await vault.put('a.secret', 'test', 'value-a');
    await vault.put('b.secret', 'test', 'value-b');
    const a = (await store.col<SecretDoc>('secrets').findOne({ name: 'a.secret' }))!;
    await store.col<SecretDoc>('secrets').updateOne({ name: 'b.secret' }, { $set: { versions: a.versions } });
    await expect(vault.getByName('b.secret')).rejects.toThrow(/failed authentication/);
  });

  it('HMAC subkeys (recovery codes, client secrets, OTPs) survive master key rotation', () => {
    const rotated: MasterKeyring = { current: 2, keys: new Map([...keyring.keys, [2, randomBytes(32)]]) };
    for (const purpose of ['recovery-code-hmac', 'app-credential-hmac', 'email-otp-hmac']) {
      expect(deriveKey(rotated, purpose).equals(deriveKey(keyring, purpose))).toBe(true);
    }
  });

  it('re-encrypts everything after master key rotation', async () => {
    await new SecretVault(store, keyring).put('a.secret', 'test', 'value-a');
    const rotated: MasterKeyring = { current: 2, keys: new Map([...keyring.keys, [2, randomBytes(32)]]) };
    const vault2 = new SecretVault(store, rotated);
    await expect(vault2.reencryptToCurrentKey()).resolves.toBe(1);
    const doc = (await store.col<SecretDoc>('secrets').findOne({ name: 'a.secret' }))!;
    expect(doc.versions[0]!.key_version).toBe(2);
    // Old key can be removed from the keyring after re-encryption.
    const onlyNew: MasterKeyring = { current: 2, keys: new Map([[2, rotated.keys.get(2)!]]) };
    await expect(new SecretVault(store, onlyNew).getByName('a.secret')).resolves.toBe('value-a');
  });

  it('re-encrypts and counts a secret that holds both an old-key and a current-key version', async () => {
    const vault1 = new SecretVault(store, keyring);
    await vault1.put('mixed.secret', 'test', 'v-one');
    const rotated: MasterKeyring = { current: 2, keys: new Map([...keyring.keys, [2, randomBytes(32)]]) };
    const vault2 = new SecretVault(store, rotated);
    await vault2.put('mixed.secret', 'test', 'v-two'); // new version under key 2, old version still under key 1
    const doc = (await store.col<SecretDoc>('secrets').findOne({ name: 'mixed.secret' }))!;
    expect(new Set(doc.versions.map((v) => v.key_version))).toEqual(new Set([1, 2]));
    await expect(vault2.staleCount()).resolves.toBeGreaterThanOrEqual(1);
    await expect(vault2.reencryptToCurrentKey()).resolves.toBe(1);
    const after = (await store.col<SecretDoc>('secrets').findOne({ name: 'mixed.secret' }))!;
    expect(after.versions.every((v) => v.key_version === 2)).toBe(true);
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
  let store: TestStore;
  beforeEach(async () => {
    store = await createTestStore();
  });
  afterEach(async () => store.close());

  const rows = () => store.col<AuditDoc>('audit_logs').find({}, { sort: { _id: 1 } }).toArray();

  it('chains entries, redacts details and verifies', async () => {
    const audit = new AuditLog(store);
    await audit.append({ actorType: 'system', action: 'test.first', result: 'success', details: { password: 'x', note: 'ok', missing: undefined } });
    await audit.append({ actorType: 'owner', actorId: 'o1', action: 'test.second', result: 'denied', ip: '10.0.0.1' });
    const r = await rows();
    expect(r.map((x) => x._id)).toEqual([1, 2]);
    expect(r[0]!.prev_hash).toBe('GENESIS');
    expect(r[1]!.prev_hash).toBe(r[0]!.hash);
    expect(r[0]!.details).toEqual({ password: '[REDACTED]', note: 'ok' });
    await expect(audit.verifyChain()).resolves.toEqual({ ok: true, checked: 2 });
  });

  it('keeps one unbroken chain under concurrent appends', async () => {
    const audit = new AuditLog(store);
    await Promise.all(Array.from({ length: 25 }, (_, i) => audit.append({ actorType: 'system', action: 'test.concurrent', result: 'success', details: { i } })));
    const r = await rows();
    expect(r.map((x) => x._id)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    await expect(audit.verifyChain()).resolves.toEqual({ ok: true, checked: 25 });
  });

  it('rolls the entry back together with a failed transaction', async () => {
    const audit = new AuditLog(store);
    await expect(
      store.transaction(async (tx) => {
        await audit.append({ actorType: 'system', action: 'test.rolled_back', result: 'success' }, tx);
        throw new Error('business step failed');
      }),
    ).rejects.toThrow('business step failed');
    expect(await rows()).toHaveLength(0);
    await audit.append({ actorType: 'system', action: 'test.after', result: 'success' });
    await expect(audit.verifyChain()).resolves.toEqual({ ok: true, checked: 1 });
  });

  it('detects an edited, a deleted and a truncated entry', async () => {
    const audit = new AuditLog(store);
    await audit.append({ actorType: 'system', action: 'test.first', result: 'success' });
    const second = await audit.append({ actorType: 'system', action: 'test.second', result: 'failure' });
    await audit.append({ actorType: 'system', action: 'test.third', result: 'success' });
    const col = store.col<AuditDoc>('audit_logs');

    // Edited (someone with database admin rights bypassing the service role).
    await col.updateOne({ _id: second.id }, { $set: { result: 'success' } });
    expect(await audit.verifyChain()).toMatchObject({ ok: false, brokenAtId: second.id });
    await col.updateOne({ _id: second.id }, { $set: { result: 'failure' } });
    await expect(audit.verifyChain()).resolves.toMatchObject({ ok: true });

    // Truncated tail: the chain head still remembers 3 entries.
    const last = (await col.findOne({ _id: 3 }))!;
    await col.deleteOne({ _id: 3 });
    expect(await audit.verifyChain()).toMatchObject({ ok: false });
    await col.insertOne(last);

    // Deleted from the middle.
    await col.deleteOne({ _id: 1 });
    expect(await audit.verifyChain()).toMatchObject({ ok: false, brokenAtId: 2 });
  });
});

describe('LoginThrottle (SEC-13)', () => {
  let store: TestStore;
  let now: Date;
  beforeEach(async () => {
    store = await createTestStore();
    now = new Date('2026-12-09T10:00:00Z');
  });
  afterEach(async () => store.close());

  it('locks an IP after the limit and unlocks after the lock period', async () => {
    const t = new LoginThrottle(store, () => now);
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
    const t = new LoginThrottle(store, () => now);
    for (let i = 0; i < THROTTLE_POLICY.ipMaxFailures - 1; i++) await t.recordFailure(['ip:a']);
    now = new Date(now.getTime() + THROTTLE_POLICY.windowMs + 1000);
    await t.recordFailure(['ip:a']);
    await expect(t.lockedUntil(['ip:a'])).resolves.toBeNull();
  });

  it('uses a higher limit for the global owner bucket', async () => {
    const t = new LoginThrottle(store, () => now);
    for (let i = 0; i < THROTTLE_POLICY.ipMaxFailures; i++) await t.recordFailure([OWNER_BUCKET]);
    await expect(t.lockedUntil([OWNER_BUCKET])).resolves.toBeNull();
  });
});
