import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppContext } from '../../src/app-context';
import { normalizeRecoveryCode } from '../../src/auth/owner-auth.service';
import { loadConfig } from '../../src/config';
import { importLegacyPostgres } from '../../src/database/legacy-import';
import { GENESIS_HASH, chainHash } from '../../src/security/audit-log';
import { hmacSha256Hex } from '../../src/security/crypto-util';
import { hashPassword } from '../../src/security/password';
import { SecretVault, deriveKey, generateKeyringJson, parseKeyring, type SecretDoc } from '../../src/security/secret-vault';
import { generateTotpSecret, totpAt } from '../../src/security/totp';
import { createTestStore, type TestStore } from '../support/mongo-db';

const EMAIL = 'owner@betazeninfotech.com';
const PASSWORD = 'Correct-Horse-Battery-Staple-42';
const RECOVERY = 'abcde-fghjk';

/** PostgreSQL json_agg renders timestamptz like this. */
const pgTime = (d: Date) => d.toISOString().replace('Z', '+00:00');

/**
 * Builds a directory shaped exactly like the installer's v0.2 export (one json_agg array per
 * table), with real Argon2, real AES-GCM ciphertext and a real hash chain with an id gap.
 */
async function buildExport(keyring: ReturnType<typeof parseKeyring>, scratch: TestStore, opts: { breakChain?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'bz-legacy-'));
  const totpSecret = generateTotpSecret();
  const stored = await new SecretVault(scratch, keyring).put('owner.totp', 'owner TOTP', totpSecret);
  const secret = (await scratch.col<SecretDoc>('secrets').findOne({ _id: stored.id }))!;
  const ownerId = randomUUID();
  const t0 = new Date('2026-12-09T08:00:00.123Z');

  const audit: Record<string, unknown>[] = [];
  let prev = GENESIS_HASH;
  for (const [i, id] of [1, 2, 5].entries()) {
    const row = {
      occurredAt: new Date(t0.getTime() + i * 1000),
      actorType: i === 0 ? 'system' : 'owner',
      actorId: i === 0 ? 'local-console' : ownerId,
      action: ['auth.console_token.issued', 'auth.owner.enrolled', 'auth.login.completed'][i]!,
      targetType: null,
      targetId: null,
      result: 'success',
      ip: i === 0 ? null : '203.0.113.10',
      requestId: null,
      details: i === 0 ? { purpose: 'enrollment' } : i === 2 ? { via: 'enrollment', nested: { b: 1, a: [1, 'x'] } } : {},
    };
    const hash = chainHash(prev, row);
    audit.push({
      id,
      occurred_at: pgTime(row.occurredAt),
      actor_type: row.actorType,
      actor_id: row.actorId,
      action: row.action,
      target_type: null,
      target_id: null,
      result: row.result,
      ip: row.ip,
      request_id: null,
      details: row.details,
      prev_hash: prev,
      hash: opts.breakChain && id === 2 ? 'f'.repeat(64) : hash,
    });
    prev = hash;
  }

  const files: Record<string, unknown> = {
    server_settings: [
      { key: 'node.id', value: 'primary-node', updated_at: pgTime(t0), updated_by: 'system' },
      { key: 'security.email_otp_active', value: false, updated_at: pgTime(t0), updated_by: 'system' },
    ],
    owner_account: [
      {
        id: ownerId,
        singleton: true,
        email: EMAIL,
        password_hash: await hashPassword(PASSWORD),
        password_changed_at: pgTime(t0),
        totp_secret_id: secret._id,
        totp_enrolled_at: pgTime(t0),
        totp_last_used_step: 12345, // far in the past: a fresh code must still work
        status: 'active',
        created_at: pgTime(t0),
        updated_at: pgTime(t0),
      },
    ],
    secrets_metadata: [
      { id: secret._id, name: 'owner.totp', purpose: 'owner TOTP', current_version: 1, created_at: pgTime(t0), rotated_at: null, last_accessed_at: null },
    ],
    secret_values: secret.versions.map((v) => ({ secret_id: secret._id, version: v.version, key_version: v.key_version, nonce: v.nonce, ciphertext: v.ciphertext, auth_tag: v.auth_tag, created_at: pgTime(t0) })),
    recovery_codes: [
      {
        id: randomUUID(),
        owner_id: ownerId,
        code_hash: hmacSha256Hex(deriveKey(keyring, 'recovery-code-hmac'), normalizeRecoveryCode(RECOVERY)),
        used_at: null,
        created_at: pgTime(t0),
      },
    ],
    audit_logs: audit,
  };
  for (const [table, rows] of Object.entries(files)) await writeFile(join(dir, `${table}.json`), JSON.stringify(rows));
  // A table with no rows: json_agg returns NULL, which psql prints as an empty line.
  await writeFile(join(dir, 'admin_sessions.json'), '\n');
  return { dir, totpSecret, ownerId };
}

describe('legacy PostgreSQL import (v0.2 → MongoDB upgrade)', () => {
  let target: TestStore;
  let scratch: TestStore;
  const keyring = parseKeyring(generateKeyringJson());
  beforeEach(async () => {
    target = await createTestStore();
    scratch = await createTestStore();
  });
  afterEach(async () => {
    await target.close();
    await scratch.close();
  });

  it('carries the owner over: same password, same authenticator, same recovery codes, intact audit chain', async () => {
    const { dir, totpSecret, ownerId } = await buildExport(keyring, scratch);
    const summary = await importLegacyPostgres(target, dir);
    expect(summary).toEqual({ settings: 2, owner: true, secrets: 1, recoveryCodes: 1, auditEntries: 3 });

    let now = new Date();
    const ctx = await createAppContext(loadConfig({ NODE_ENV: 'test', MONGODB_URI: 'mongodb://unused' }), { store: target, keyring, now: () => now });
    await expect(ctx.audit.verifyChain()).resolves.toEqual({ ok: true, checked: 3 });
    expect((await target.col('audit_logs').find({}, { sort: { _id: 1 } }).toArray()).map((d) => [d._id, d.legacy_pg_id])).toEqual([
      [1, 1],
      [2, 2],
      [3, 5],
    ]);

    // Sign in exactly as before the upgrade: password + console token + TOTP.
    const start = await ctx.auth.startLogin({ email: EMAIL, password: PASSWORD }, { ip: '203.0.113.10' });
    const { token } = await ctx.auth.issueConsoleToken('console_login');
    await ctx.auth.verifyPossession({ challengeToken: start.challengeToken, code: token });
    const done = await ctx.auth.verifySecondFactor({ challengeToken: start.challengeToken, method: 'totp', code: totpAt(totpSecret, now) });
    expect(done).toMatchObject({ status: 'complete', purpose: 'login' });
    if (done.status === 'complete' && done.purpose === 'login') {
      expect((await ctx.auth.validateSession(done.session.sessionToken))?.ownerId).toBe(ownerId);
    }

    // The recovery code from before the upgrade still works once.
    now = new Date(now.getTime() + 31_000);
    const again = await ctx.auth.startLogin({ email: EMAIL, password: PASSWORD }, { ip: '203.0.113.10' });
    const t2 = await ctx.auth.issueConsoleToken('console_login');
    await ctx.auth.verifyPossession({ challengeToken: again.challengeToken, code: t2.token });
    await expect(
      ctx.auth.verifySecondFactor({ challengeToken: again.challengeToken, method: 'recovery_code', code: RECOVERY.toUpperCase() }),
    ).resolves.toMatchObject({ status: 'complete' });

    // New entries extend the imported chain.
    await expect(ctx.audit.verifyChain()).resolves.toMatchObject({ ok: true });
    expect((await ctx.audit.verifyChain()).checked).toBeGreaterThan(3);

    // Running the import again is a no-op.
    await expect(importLegacyPostgres(target, dir)).resolves.toMatchObject({ skipped: 'already_imported' });
  });

  it('refuses a source whose audit chain is broken and writes nothing', async () => {
    const { dir } = await buildExport(keyring, scratch, { breakChain: true });
    await expect(importLegacyPostgres(target, dir)).rejects.toThrow(/broken at entry 2/);
    expect(await target.col('owner_account').countDocuments()).toBe(0);
    expect(await target.col('audit_logs').countDocuments()).toBe(0);
  });

  it('refuses to import over an existing owner', async () => {
    const { dir } = await buildExport(keyring, scratch);
    await target.col('owner_account').insertOne({
      _id: randomUUID(),
      singleton: true,
      email: 'other@example.com',
      password_hash: 'x'.repeat(40),
      status: 'active',
      created_at: new Date(),
    } as never);
    await expect(importLegacyPostgres(target, dir)).rejects.toThrow(/already has an owner/);
    expect(await target.col('audit_logs').countDocuments()).toBe(0);
  });
});
