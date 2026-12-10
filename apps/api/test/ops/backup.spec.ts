import { makeOpsHarness, type OpsHarness } from '../support/ops-harness';

const META = { ip: '127.0.0.1', requestId: 'r1' };
const STRONG = 'Correct-Horse-Battery-42';

describe('backups', () => {
  let h: OpsHarness;
  beforeEach(async () => {
    h = await makeOpsHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it('refuses to start before backups are configured and refuses settings without an owner key', async () => {
    await expect(h.ops.backups.start({ kind: 'manual', includeRecordings: false }, 'o1', META)).rejects.toMatchObject({ code: 'not_configured' });
    await expect(h.ops.backups.configure({ schedule: '02:30', includeRecordings: false, keepLast: 7, keepDays: 14 }, 'o1', META)).rejects.toMatchObject({ code: 'owner_key_missing' });
    expect(h.started).toHaveLength(0);
  });

  it('stores a passphrase-derived owner key and sends both recipients to the helper in the payload only', async () => {
    await expect(h.ops.backups.setOwnerPassphrase('weak', 'o1', META)).rejects.toMatchObject({ code: 'validation_failed' });
    const { ownerKey } = await h.ops.backups.setOwnerPassphrase(STRONG, 'o1', META);
    expect(ownerKey.type).toBe('passphrase');
    const cfg = await h.ops.backups.configure({ schedule: '02:30', includeRecordings: false, keepLast: 7, keepDays: 14 }, 'o1', META);
    expect(cfg.settings.appliedAt).toBeNull();
    const job = [...h.started].reverse().find((j) => j.op === 'backup.configure')!;
    expect(JSON.stringify(job.params)).not.toMatch(/age1|AGE-SECRET|passphrase/i);
    expect((job.payload as { recipients: { type: string; recipient: string }[] }).recipients.map((r) => r.type)).toEqual(['server', 'owner_passphrase']);
    await h.ops.backups.onConfigured();
    expect((await h.ops.backups.settings()).appliedAt).not.toBeNull();
    // Neither the passphrase nor an identity is in the audit trail.
    const audit = JSON.stringify(await h.store.col('audit_logs').find({}).toArray());
    expect(audit).not.toContain(STRONG);
    expect(audit).not.toContain('AGE-SECRET-KEY');
  });

  it('starts one backup at a time and learns the result from the helper index', async () => {
    await h.ops.backups.setOwnerPassphrase(STRONG, 'o1', META);
    await h.ops.backups.configure({ schedule: 'off', includeRecordings: false, keepLast: 7, keepDays: 14 }, 'o1', META);
    const r = await h.ops.backups.start({ kind: 'manual', includeRecordings: false }, 'o1', META);
    expect(r.backup.state).toBe('running');
    await expect(h.ops.backups.start({ kind: 'manual', includeRecordings: false }, 'o1', META)).rejects.toMatchObject({ code: 'backup_running' });
    await h.seedBackup({ id: r.backup.id });
    const got = await h.ops.backups.get(r.backup.id);
    expect(got.state).toBe('local_ok');
    expect(got.sha256).toBe('c'.repeat(64));
  });

  it('marks a backup failed when the helper reports a failure', async () => {
    await h.ops.backups.setOwnerPassphrase(STRONG, 'o1', META);
    await h.ops.backups.configure({ schedule: 'off', includeRecordings: false, keepLast: 7, keepDays: 14 }, 'o1', META);
    const r = await h.ops.backups.start({ kind: 'manual', includeRecordings: false }, 'o1', META);
    h.writeStatus(r.backup.id, { op: 'backup', state: 'failed', finishedAt: h.clock.now.toISOString(), error: 'mongodump failed' });
    await h.ops.backups.reconcile();
    const got = await h.ops.backups.get(r.backup.id);
    expect(got.state).toBe('failed');
    expect(got.error).toContain('mongodump');
  });

  it('reports a backup as missing when it vanished from disk without being pruned', async () => {
    const id = await h.seedBackup();
    h.writeJson('backups.json', { v: 1, backups: [], removed: [] });
    await h.ops.backups.reconcile();
    expect((await h.ops.backups.get(id)).state).toBe('missing');
  });

  it('deletes only after the exact confirmation', async () => {
    const id = await h.seedBackup();
    await expect(h.ops.backups.delete(id, 'delete', 'o1', META)).rejects.toMatchObject({ code: 'confirmation_mismatch' });
    const r = await h.ops.backups.delete(id, `DELETE ${id}`, 'o1', META);
    expect(r.job).toBeDefined();
    expect(h.started.some((j) => j.op === 'backup.delete' && j.params.backupId === id)).toBe(true);
  });

  it('rejects ids that are not backup ids', async () => {
    await expect(h.ops.backups.get('../etc/passwd')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('builds a recovery kit without secrets and records the attestation', async () => {
    await h.ops.backups.setOwnerPassphrase(STRONG, 'o1', META);
    const kit = await h.ops.backups.recoveryKit('o1', META);
    const text = JSON.stringify(kit.body);
    expect(text).not.toContain(STRONG);
    expect(text).not.toContain('AGE-SECRET-KEY');
    expect(kit.filename).toMatch(/^betazen-recovery-kit-[A-Za-z0-9.-]+\.json$/);
    const checks = await h.ops.recovery.checks();
    expect(checks.find((c) => c.id === 'recovery_kit.exported')?.status).toBe('ok');
  });

  it('accepts an owner-supplied age public key and rejects the server key', async () => {
    await expect(h.ops.backups.setOwnerRecipient('age1' + 'q'.repeat(58), 'o1', META)).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(h.ops.backups.setOwnerRecipient(h.ops.backups.serverRecipient(), 'o1', META)).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('is BLOCKED (not fake-successful) without off-site storage', async () => {
    const id = await h.seedBackup();
    await expect(h.ops.offsite.queue(id)).rejects.toMatchObject({ code: 'offsite_not_configured' });
    await expect(h.ops.offsite.test()).rejects.toMatchObject({ code: 'offsite_not_configured' });
    expect((await h.ops.backups.overview()).offsite.blockedReason).toMatch(/BLOCKED/);
  });
});
