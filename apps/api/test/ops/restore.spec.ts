import { makeOpsHarness, type OpsHarness, type StartedJob } from '../support/ops-harness';

const META = { ip: '127.0.0.1', requestId: 'r1' };

async function until<T>(fn: () => Promise<T | null | false>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe('restore', () => {
  let h: OpsHarness;
  beforeEach(async () => {
    h = await makeOpsHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  /** Plays the root helper for backup.restore: running first, the final status a little later. */
  function helper(final: (id: string) => Record<string, unknown>, afterStart?: () => Promise<void>) {
    h.onStart = async (j: StartedJob) => {
      if (j.op !== 'backup.restore') return;
      const id = j.params.runId as string;
      const meta = { backupId: j.params.backupId, scope: j.params.scope };
      h.writeStatus(id, { op: 'restore', step: 'restore', meta });
      await afterStart?.();
      setTimeout(() => h.writeStatus(id, { op: 'restore', meta, finishedAt: h.clock.now.toISOString(), ...final(id) }), 60);
    };
  }

  it('checks the confirmation, the schema and where the backup is', async () => {
    const id = await h.seedBackup();
    await expect(h.ops.restores.restore(id, { scope: ['database'], confirm: 'RESTORE' }, 'o1', META)).rejects.toMatchObject({ code: 'confirmation_mismatch' });
    const newer = await h.seedBackup({ migrations: ['9999_future'] });
    await expect(h.ops.restores.restore(newer, { scope: ['database'], confirm: `RESTORE ${newer}` }, 'o1', META)).rejects.toMatchObject({ code: 'newer_schema' });
    await expect(h.ops.restores.restore(id, { scope: ['master_key'], confirm: `RESTORE ${id}` }, 'o1', META)).rejects.toMatchObject({ code: 'validation_failed' });
    expect(h.started.filter((j) => j.op === 'backup.restore')).toHaveLength(0);
  });

  it('encrypted recordings: refuses a scope that would leave them without their master key', async () => {
    const recordings = { name: 'recordings' as const, files: 3, encrypted: 2 };
    const mk = [{ type: 'server' as const, fingerprint: 'f'.repeat(16) }, { type: 'owner_passphrase' as const, fingerprint: 'e'.repeat(16) }];
    const parts = [{ name: 'database' as const, files: 1 }, { name: 'config' as const, files: 3 }];
    const run = (id: string, scope: string[]) => h.ops.restores.restore(id, { scope, confirm: `RESTORE ${id}`, passphrase: 'x'.repeat(16), acceptUnauthenticated: true, drainTimeoutS: 0 }, 'o1', META);
    // Another server's recordings without its key.
    const foreign = await h.seedBackup({ recipients: mk, components: [...parts, recordings] });
    await expect(run(foreign, ['database', 'recordings'])).rejects.toMatchObject({ code: 'recordings_need_master_key', message: expect.stringContaining('2 encrypted recording(s)') });
    // With the key, or without encrypted recordings in it, this check lets it pass (the passphrase is wrong here, so it ends there).
    await expect(run(foreign, ['database', 'recordings', 'master_key'])).rejects.not.toMatchObject({ code: expect.stringMatching(/^recordings_need/) });
    const older = await h.seedBackup({ recipients: mk, components: [...parts, { name: 'recordings', files: 3 }] });
    await expect(run(older, ['database', 'recordings'])).rejects.not.toMatchObject({ code: expect.stringMatching(/^recordings_need/) });
    // This server's own recordings are encrypted with the key that the scope would replace.
    const deps = (h.ops.restores as unknown as { d: { recordings: { encryption: unknown } } }).d;
    deps.recordings.encryption = { filesUnderThisKey: async () => 4 };
    await expect(run(foreign, ['database', 'recordings', 'master_key'])).rejects.toMatchObject({ code: 'recordings_need_current_key', message: expect.stringContaining('4 recording(s)') });
    // A backup of this server brings no other key: no refusal.
    const own = await h.seedBackup({ components: [...parts, recordings] });
    helper(() => ({ state: 'succeeded', result: { outcome: 'succeeded' } }));
    const r = await run(own, ['database', 'recordings']);
    await until(async () => ((await h.ops.restores.get(r.id)).state === 'succeeded' ? true : null));
    expect(h.started.filter((j) => j.op === 'backup.restore')).toHaveLength(1);
  });

  it('restores: identities travel only in the payload, maintenance mode is entered and left', async () => {
    const id = await h.seedBackup();
    helper(() => ({ state: 'succeeded', result: { outcome: 'succeeded', preSnapshotId: 'bk-20261210T100000Z-aaaaaa' } }));
    const run = await h.ops.restores.restore(id, { scope: ['database'], confirm: `RESTORE ${id}`, drainTimeoutS: 0 }, 'o1', META);
    expect(run.mode).toBe('restore');
    const done = await until(async () => {
      const r = await h.ops.restores.get(run.id);
      return r.state === 'succeeded' ? r : null;
    });
    expect(done.preSnapshotId).toBe('bk-20261210T100000Z-aaaaaa');
    const job = h.started.find((j) => j.op === 'backup.restore')!;
    expect(JSON.stringify(job.params)).not.toContain('AGE-SECRET-KEY');
    const payload = job.payload as { restoreIdentity: string; serverIdentity: string };
    expect(payload.restoreIdentity).toMatch(/^AGE-SECRET-KEY-1/);
    expect(payload.serverIdentity).toMatch(/^AGE-SECRET-KEY-1/);
    expect((await h.ops.restores.maintenance()).active).toBe(false);
    expect(await h.store.col('restore_runs').countDocuments({ active_lock: true } as never)).toBe(0);
    // The kill switch is given back after the drain when the database was not what carried it.
    expect(h.calls.blocked).toBe(true); // database scope: the restored data decides
    const audit = JSON.stringify(await h.store.col('audit_logs').find({}).toArray());
    expect(audit).not.toContain('AGE-SECRET-KEY');
  });

  it('gives the kill switch back when the database was not restored', async () => {
    const id = await h.seedBackup();
    helper(() => ({ state: 'succeeded', result: { outcome: 'succeeded' } }));
    const run = await h.ops.restores.restore(id, { scope: ['asterisk'], confirm: `RESTORE ${id}`, drainTimeoutS: 0 }, 'o1', META);
    await until(async () => ((await h.ops.restores.get(run.id)).state === 'succeeded' ? true : null));
    expect(h.calls.blocked).toBe(false);
  });

  it('reports an automatic rollback and releases the kill switch', async () => {
    const id = await h.seedBackup();
    helper(() => ({ state: 'failed', error: 'migration failed; restored the snapshot', result: { outcome: 'rolled_back', preSnapshotId: 'bk-20261210T100000Z-bbbbbb' } }));
    const run = await h.ops.restores.restore(id, { scope: ['database'], confirm: `RESTORE ${id}`, drainTimeoutS: 0 }, 'o1', META);
    const done = await until(async () => {
      const r = await h.ops.restores.get(run.id);
      return r.state === 'rolled_back' ? r : null;
    });
    expect(done.error).toContain('restored the snapshot');
    expect(h.calls.blocked).toBe(false);
    expect((await h.ops.restores.maintenance()).active).toBe(false);
  });

  it('rebuilds the run from the status file when the restore replaced the database', async () => {
    const id = await h.seedBackup();
    helper(
      () => ({ state: 'succeeded', result: { outcome: 'succeeded' } }),
      async () => {
        await h.store.col('restore_runs').deleteMany({});
      },
    );
    const run = await h.ops.restores.restore(id, { scope: ['database'], confirm: `RESTORE ${id}`, drainTimeoutS: 0 }, 'o1', META);
    const done = await until(async () => {
      const r = await h.ops.restores.get(run.id).catch(() => null);
      return r?.state === 'succeeded' ? r : null;
    });
    expect(done.backupId).toBe(id);
    expect(done.scope).toEqual(['database']);
  });

  it('waits for the owner when calls do not end, and cancel unblocks outbound', async () => {
    const id = await h.seedBackup();
    h.calls.active = 2;
    const run = await h.ops.restores.restore(id, { scope: ['database'], confirm: `RESTORE ${id}`, drainTimeoutS: 0 }, 'o1', META);
    await until(async () => ((await h.ops.restores.get(run.id)).state === 'drain_timeout' ? true : null));
    expect(h.calls.blocked).toBe(true);
    expect(h.started.filter((j) => j.op === 'backup.restore')).toHaveLength(0);
    await expect(h.ops.restores.restore(id, { scope: ['database'], confirm: `RESTORE ${id}` }, 'o1', META)).rejects.toMatchObject({ code: 'restore_in_progress' });
    const c = await h.ops.restores.cancel(run.id, 'o1', META);
    expect(c.state).toBe('canceled');
    expect(h.calls.blocked).toBe(false);
    expect((await h.ops.restores.maintenance()).active).toBe(false);
  });

  it('stands down with no orphan lock if an update claims its lock in the race window', async () => {
    const id = await h.seedBackup();
    // The update guard and the insert of our own run are not one atomic step across the two
    // collections. Make update_runs look empty to the guard but occupied once our own restore run
    // exists, reproducing an update that raced in; the re-check must delete our run and throw.
    const realCol = h.store.col.bind(h.store);
    const spy = jest.spyOn(h.store, 'col').mockImplementation(((name: string) => {
      const c = realCol(name as never);
      if (name === 'update_runs') {
        const realFindOne = c.findOne.bind(c);
        (c as { findOne: unknown }).findOne = async (q: unknown) => {
          const weExist = await realCol('restore_runs' as never).findOne({ active_lock: true } as never);
          return weExist ? { _id: 'uX', active_lock: true } : realFindOne(q as never);
        };
      }
      return c;
    }) as never);
    await expect(h.ops.restores.restore(id, { scope: ['database'], confirm: `RESTORE ${id}`, drainTimeoutS: 0 }, 'o1', META)).rejects.toMatchObject({ code: 'update_in_progress' });
    spy.mockRestore();
    expect(await h.store.col('restore_runs').countDocuments({ active_lock: true } as never)).toBe(0);
    expect((await h.ops.restores.maintenance()).active).toBe(false);
  });

  it('can force past the drain timeout', async () => {
    const id = await h.seedBackup();
    h.calls.active = 1;
    helper(() => ({ state: 'succeeded', result: { outcome: 'succeeded' } }));
    const run = await h.ops.restores.restore(id, { scope: ['asterisk'], confirm: `RESTORE ${id}`, drainTimeoutS: 0 }, 'o1', META);
    await until(async () => ((await h.ops.restores.get(run.id)).state === 'drain_timeout' ? true : null));
    await h.ops.restores.force(run.id, 'o1', META);
    await until(async () => ((await h.ops.restores.get(run.id)).state === 'succeeded' ? true : null));
    expect(h.calls.blocked).toBe(false); // the earlier prior value (not blocked) was kept across the force
  });

  it('runs a verification drill and records the result on the backup', async () => {
    const id = await h.seedBackup();
    h.onStart = (j) => {
      if (j.op === 'backup.verify') h.writeStatus(j.params.runId as string, { op: 'verify', state: 'succeeded', finishedAt: h.clock.now.toISOString(), result: { mode: 'scratch_restore' } });
    };
    const run = await h.ops.restores.verify(id, {}, 'o1', META);
    expect(run.mode).toBe('drill');
    await until(async () => ((await h.ops.backups.get(id)).verify.state === 'ok' ? true : null));
    expect(h.started.find((j) => j.op === 'backup.verify')!.payload).toMatchObject({ identity: expect.stringMatching(/^AGE-SECRET-KEY-1/) });
  });
});
