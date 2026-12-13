import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentClient } from '../../src/agent/agent-client';
import { SecretOpsService, type SecretOpsDeps } from '../../src/config-center/secret-ops.service';
import { JobService, type JobDoc } from '../../src/jobs/job.service';
import { AuditLog } from '../../src/security/audit-log';
import { SecretVault, SecretVaultError, adoptKeyring, parseKeyring, type MasterKeyring, type SecretDoc } from '../../src/security/secret-vault';
import { createTestStore, type TestStore } from '../support/mongo-db';

/** AGT-02: master-key versions, secret rotation and their interruption safety (ADR-103..106). */
const b64 = () => randomBytes(32).toString('base64');

describe('adoptKeyring', () => {
  const base = (): MasterKeyring => ({ current: 1, keys: new Map([[1, randomBytes(32)]]) });

  it('moves the shared keyring forward in place and keeps every old key', () => {
    const live = base();
    const holder = live; // another holder of the same object
    const fresh: MasterKeyring = { current: 2, keys: new Map([...live.keys, [2, randomBytes(32)]]) };
    expect(adoptKeyring(live, fresh)).toBe(true);
    expect(holder.current).toBe(2);
    expect([...holder.keys.keys()]).toEqual([1, 2]);
    expect(adoptKeyring(live, fresh)).toBe(false); // idempotent
  });

  it('refuses a keyring that lost a key, changed a key or moved the current version backwards, and changes nothing', () => {
    const live: MasterKeyring = { current: 2, keys: new Map([[1, randomBytes(32)], [2, randomBytes(32)]]) };
    const snapshot = JSON.stringify([live.current, [...live.keys].map(([k, v]) => [k, v.toString('hex')])]);
    const lost: MasterKeyring = { current: 2, keys: new Map([[2, live.keys.get(2)!]]) };
    const changed: MasterKeyring = { current: 2, keys: new Map([[1, randomBytes(32)], [2, live.keys.get(2)!]]) };
    const backwards: MasterKeyring = { current: 1, keys: new Map(live.keys) };
    for (const f of [lost, changed, backwards]) expect(() => adoptKeyring(live, f)).toThrow(SecretVaultError);
    expect(JSON.stringify([live.current, [...live.keys].map(([k, v]) => [k, v.toString('hex')])])).toBe(snapshot);
  });
});

describe('SecretOpsService: vault.key_add (re-encryption never makes data unreadable)', () => {
  let db: TestStore;
  let dir: string;
  let keyFile: string;
  let keyring: MasterKeyring;
  let vault: SecretVault;
  let audit: AuditLog;
  const calls: string[] = [];

  const writeKeyring = (current: number, keys: Record<string, string>) => writeFileSync(keyFile, JSON.stringify({ current, keys }), { mode: 0o600 });
  const fileKeys = () => JSON.parse(readFileSync(keyFile, 'utf8')) as { current: number; keys: Record<string, string> };

  /** Stand-in for the root helper: appends one key version to the file like `vault-key-add` does. */
  const helper = (fail = false): AgentClient =>
    ({
      run: async (_id: string, op: string, _p: unknown, cb: (e: unknown) => void) => {
        calls.push(op);
        if (fail) return { type: 'done', ok: false, exitCode: 2, error: 'simulated helper failure' };
        if (op === 'vault.key_add') {
          const f = fileKeys();
          const next = Math.max(...Object.keys(f.keys).map(Number)) + 1;
          writeKeyring(next, { ...f.keys, [String(next)]: b64() });
          cb({ type: 'output', stream: 'stdout', line: 'master key version added' });
        }
        return { type: 'done', ok: true, exitCode: 0 };
      },
    }) as unknown as AgentClient;

  const wait = async (jobs: JobService, id: string): Promise<JobDoc> => {
    for (let i = 0; i < 200; i++) {
      const j = await jobs.get(id);
      if (j && (j.status === 'succeeded' || j.status === 'failed')) return j;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('job did not finish');
  };

  const build = (agent: AgentClient, opts: Partial<Pick<SecretOpsDeps, 'readKeyring' | 'recordings'>> = {}) => {
    const jobs = new JobService(db, audit, agent, () => new Date());
    const ops = new SecretOpsService({ audit, jobs, vault, keyring, keyFile, now: () => new Date(), log: () => undefined, ...opts });
    return { jobs, ops };
  };

  const secretValues: Record<string, string> = { 'a.one': 'value-one', 'b.two': 'value-two', 'c.three': 'value-three' };
  const readAll = async (v: SecretVault) => Object.fromEntries(await Promise.all(Object.keys(secretValues).map(async (n) => [n, await v.getByName(n)])));
  const versionsOf = async () => Object.fromEntries((await db.col<SecretDoc>('secrets').find({}).toArray()).map((d) => [d.name, d.versions.map((v) => v.key_version)]));

  beforeEach(async () => {
    calls.length = 0;
    db = await createTestStore();
    audit = new AuditLog(db, () => new Date());
    dir = mkdtempSync(join(tmpdir(), 'bz-vault-'));
    keyFile = join(dir, 'master.key');
    const k1 = b64();
    writeKeyring(1, { '1': k1 });
    keyring = parseKeyring(readFileSync(keyFile, 'utf8'));
    vault = new SecretVault(db, keyring);
    for (const [n, v] of Object.entries(secretValues)) await vault.put(n, 'test', v);
  });
  afterEach(async () => db.close());

  it('adds a version, re-encrypts every secret under it and keeps the old key', async () => {
    const { jobs, ops } = build(helper());
    const job = await ops.addKey('owner-1', {});
    expect(job.op).toBe('vault.key_add');
    const done = await wait(jobs, job._id);
    expect(done.status).toBe('succeeded');
    expect(keyring.current).toBe(2);
    expect([...keyring.keys.keys()]).toEqual([1, 2]);
    expect(Object.values(await versionsOf()).flat()).toEqual([2, 2, 2]);
    expect(await readAll(vault)).toEqual(secretValues);
    await expect(vault.staleCount()).resolves.toBe(0);
    expect((await ops.status()).lastRekey).toMatchObject({ reencrypted: 3, remaining: 0 });
    const rows = await db.col<{ action: string; details: Record<string, unknown> }>('audit_logs').find({ action: { $regex: '^config\\.vault' } } as never).toArray();
    expect(rows.map((r) => r.action).sort()).toEqual(['config.vault.key_add_requested', 'config.vault.rekey']);
    // no key material in the audit entries
    expect(JSON.stringify(rows)).not.toMatch(/[A-Za-z0-9+/]{43}=/);
  });

  it('re-wraps the recording keys as well, and names the versions that are still needed', async () => {
    let stale = 5;
    const recordings = {
      rewrapAll: async () => ((stale = 2), { rewrapped: 3, remaining: 2 }),
      staleCount: async () => stale,
      versionsInUse: async () => (stale ? [2, 3] : [3]),
    };
    const { jobs, ops } = build(helper(), { recordings });
    await wait(jobs, (await ops.addKey('owner-1', {}))._id);
    await wait(jobs, (await ops.addKey('owner-1', {}))._id);
    expect(await ops.rekey('owner-1', {})).toMatchObject({ currentVersion: 3, recordings: { rewrapped: 3, remaining: 2 } });
    // 1: HMACs and the backup identity derive from the oldest; 2: recordings not done yet; 3: the current one.
    expect(await ops.status()).toMatchObject({ staleSecrets: 0, staleRecordings: 2, neededVersions: [1, 2, 3] });
    stale = 0;
    expect((await ops.status()).neededVersions).toEqual([1, 3]);
    expect([...keyring.keys.keys()]).toEqual([1, 2, 3]);
  });

  it('a failing helper changes nothing: the keyring file and memory keep the old version and all data is readable', async () => {
    const before = readFileSync(keyFile, 'utf8');
    const { jobs, ops } = build(helper(true));
    const done = await wait(jobs, (await ops.addKey('owner-1', {}))._id);
    expect(done.status).toBe('failed');
    expect(readFileSync(keyFile, 'utf8')).toBe(before);
    expect(keyring.current).toBe(1);
    expect(await readAll(vault)).toEqual(secretValues);
  });

  it('interrupted between the helper and the re-encryption: nothing is unreadable, and a retry finishes', async () => {
    let attempts = 0;
    const { jobs, ops } = build(helper(), {
      readKeyring: async (p) => {
        if (attempts++ === 0) throw new Error('the API was restarted before it read the file'); // the crash window
        return parseKeyring(readFileSync(p, 'utf8'));
      },
    });
    const done = await wait(jobs, (await ops.addKey('owner-1', {}))._id);
    expect(done.status).toBe('failed');
    // The file already has version 2 as current; the running process still has version 1 only.
    expect(fileKeys().current).toBe(2);
    expect(keyring.current).toBe(1);
    expect(await readAll(vault)).toEqual(secretValues);
    // A process restarted now loads the file (both keys, current 2): old values still decrypt, new writes use version 2.
    const restarted = new SecretVault(db, parseKeyring(readFileSync(keyFile, 'utf8')));
    expect(await readAll(restarted)).toEqual(secretValues);
    await restarted.put('d.four', 'test', 'value-four');
    expect(await restarted.getByName('d.four')).toBe('value-four');
    // Retry: adopt the file and re-encrypt.
    const r = await ops.rekey('owner-1', {});
    expect(r).toMatchObject({ remaining: 0, currentVersion: 2 });
    expect(r.reencrypted).toBe(3);
    expect(await readAll(vault)).toEqual(secretValues);
    expect(await vault.getByName('d.four')).toBe('value-four');
  });

  it('a failure in the middle of the re-encryption rolls the whole transaction back; every value stays readable; fixing the cause and retrying finishes', async () => {
    const { jobs, ops } = build(helper());
    // Corrupt the last secret so the re-encryption fails after it already processed the others in the same transaction.
    const docs = await db.col<SecretDoc>('secrets').find({}).toArray();
    const victim = docs[docs.length - 1]!;
    const good = victim.versions[0]!.ciphertext;
    await db.col<SecretDoc>('secrets').updateOne({ _id: victim._id }, { $set: { 'versions.0.ciphertext': `AAAA${good.slice(4)}` } });
    const done = await wait(jobs, (await ops.addKey('owner-1', {}))._id);
    expect(done.status).toBe('failed');
    expect(keyring.current).toBe(2);
    // Rolled back: nothing was half-converted, the intact secrets are still under version 1 and still readable.
    const v = await versionsOf();
    expect(Object.values(v).flat()).toEqual([1, 1, 1]);
    for (const d of docs.slice(0, -1)) expect(await vault.getByName(d.name)).toBe(secretValues[d.name]);
    // Repair the damaged value (as a restore would) and retry.
    await db.col<SecretDoc>('secrets').updateOne({ _id: victim._id }, { $set: { 'versions.0.ciphertext': good } });
    const r = await ops.rekey('owner-1', {});
    expect(r).toMatchObject({ reencrypted: 3, remaining: 0 });
    expect(await readAll(vault)).toEqual(secretValues);
  });

  it('refuses a keyring file that lost the old key (nothing in memory changes, data stays readable)', async () => {
    const { ops } = build(helper(), { readKeyring: async () => ({ current: 2, keys: new Map([[2, randomBytes(32)]]) }) });
    await expect(ops.rekey('owner-1', {})).rejects.toBeInstanceOf(SecretVaultError);
    expect(keyring.current).toBe(1);
    expect(await readAll(vault)).toEqual(secretValues);
  });

  it('secret.rotate starts the helper job with only the target, never a secret, and audits request and result', async () => {
    const seen: unknown[] = [];
    const agent = { run: async (_i: string, op: string, p: unknown) => (seen.push([op, p]), { type: 'done', ok: true, exitCode: 0 }) } as unknown as AgentClient;
    const { jobs, ops } = build(agent);
    const job = await ops.rotate('ari', 'owner-1', {});
    expect((await wait(jobs, job._id)).status).toBe('succeeded');
    expect(seen).toEqual([['secret.rotate', { target: 'ari' }]]);
    const rows = await db.col<{ action: string }>('audit_logs').find({ action: { $regex: '^config\\.secret' } } as never).toArray();
    expect(rows.map((r) => r.action).sort()).toEqual(['config.secret.rotate_requested', 'config.secret.rotated']);
  });
});
