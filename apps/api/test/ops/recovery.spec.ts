import { randomUUID } from 'node:crypto';
import { makeOpsHarness, type OpsHarness } from '../support/ops-harness';

const META = { ip: '127.0.0.1', requestId: 'r1' };

describe('recovery center', () => {
  let h: OpsHarness;
  beforeEach(async () => {
    h = await makeOpsHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it('reports what is missing honestly, including BLOCKED items', async () => {
    const checks = await h.ops.recovery.checks();
    const by = Object.fromEntries(checks.map((c) => [c.id, c.status]));
    expect(by['backup.recent']).toBe('fail');
    expect(by['backup.verified']).toBe('fail');
    expect(by['backup.offsite']).toBe('blocked');
    expect(by['release.signing_key']).toBe('blocked');
    expect(by['backup.owner_key']).toBe('fail');
    expect(by['owner.totp']).toBe('fail');
    expect(checks).toHaveLength(13);
  });

  it('turns green with a recent verified backup', async () => {
    const id = await h.seedBackup();
    await h.store.col('backup_jobs').updateOne({ _id: id } as never, { $set: { 'verify.state': 'ok', 'verify.at': h.clock.now } });
    const by = Object.fromEntries((await h.ops.recovery.runChecks()).map((c) => [c.id, c.status]));
    expect(by['backup.recent']).toBe('ok');
    expect(by['backup.verified']).toBe('ok');
  });

  it('lets the owner attest only what the server cannot measure', async () => {
    await expect(h.ops.recovery.attest('backup.recent', {}, 'o1', META)).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(h.ops.recovery.attest('nope', {}, 'o1', META)).rejects.toMatchObject({ code: 'not_found' });
    const checks = await h.ops.recovery.attest('console.access', { note: 'tested 2026-12-10' }, 'o1', META);
    const c = checks.find((x) => x.id === 'console.access')!;
    expect(c.status).toBe('ok');
    expect(c.attestedAt).not.toBeNull();
    // The attestation expires.
    h.clock.now = new Date(h.clock.now.getTime() + 91 * 86_400_000);
    expect((await h.ops.recovery.runChecks()).find((x) => x.id === 'console.access')!.status).toBe('warn');
  });

  it('lists SIP revisions and rolls back only a kept, non-applied one', async () => {
    const mk = (revision: number, status: string) => ({ _id: randomUUID(), kind: 'asterisk', revision, status, sha256: { pjsip: 'x', dialplan: 'y' }, content_sha256: 'z', files: { pjsip: '', dialplan: '' }, job_id: null, created_at: new Date(2026, 11, revision), created_by: 't' });
    await h.store.col('config_versions').insertMany([mk(1, 'superseded'), mk(2, 'superseded'), mk(3, 'applied')] as never[]);
    const revs = await h.ops.recovery.sipRevisions();
    expect(revs.map((r) => [r.revision, r.applied])).toEqual([[3, true], [2, false], [1, false]]);
    await expect(h.ops.recovery.rollbackSip(2, { confirm: 'ROLLBACK 3' }, 'o1', META)).rejects.toMatchObject({ code: 'confirmation_mismatch' });
    await expect(h.ops.recovery.rollbackSip(3, { confirm: 'ROLLBACK 3' }, 'o1', META)).rejects.toMatchObject({ code: 'conflict' });
    await expect(h.ops.recovery.rollbackSip(9, { confirm: 'ROLLBACK 9' }, 'o1', META)).rejects.toMatchObject({ code: 'not_found' });
    await h.ops.recovery.rollbackSip(2, { confirm: 'ROLLBACK 2' }, 'o1', META);
    expect(h.started.find((j) => j.op === 'asterisk.rollback')!.params).toEqual({ revision: 2 });
  });

  it('shows the network rollback as not available', async () => {
    const o = await h.ops.recovery.overview();
    expect(o.networkRollback.available).toBe(false);
    expect(o.maintenance.active).toBe(false);
  });
});
