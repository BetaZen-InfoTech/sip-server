import { generateKeyPairSync, sign } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { makeOpsHarness, type OpsHarness, type StartedJob } from '../support/ops-harness';

const META = { ip: '127.0.0.1', requestId: 'r1' };
const BASE = 'https://releases.example.com/betazen';

const manifest = (over: Record<string, unknown> = {}) => ({
  schema: 1,
  product: 'betazen-sip-controller',
  version: '0.7.0',
  channel: 'stable',
  publishedAt: '2026-12-01T00:00:00Z',
  minUpgradeFrom: '0.6.0',
  os: ['ubuntu-24.04'],
  arch: ['x86_64'],
  artifact: { file: 'betazen-sip-0.7.0.tar.gz', bytes: 1234, sha256: 'a'.repeat(64) },
  installerSha256: 'b'.repeat(64),
  migrations: ['0001_security_foundation'],
  irreversibleMigrations: [],
  disruptive: false,
  restartsAsterisk: false,
  changelog: 'notes',
  rollbackNotes: 'none',
  ...over,
});

async function until<T>(fn: () => Promise<T | null | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe('update center', () => {
  let h: OpsHarness;
  const kp = generateKeyPairSync('ed25519');
  const pem = kp.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const host = { os: 'ubuntu-24.04', arch: 'x86_64', version: '0.6.1' };
  let served: Record<string, Buffer>;

  const publish = (m: Record<string, unknown>) => {
    const raw = Buffer.from(JSON.stringify(m));
    served[`${BASE}/stable/release-manifest.json`] = raw;
    served[`${BASE}/stable/release-manifest.json.sig`] = Buffer.from(sign(null, raw, kp.privateKey).toString('base64'));
  };

  beforeEach(async () => {
    served = {};
    h = await makeOpsHarness({
      host,
      httpsGet: async (url) => (served[url] ? { status: 200, body: served[url]! } : { status: 404, body: Buffer.alloc(0) }),
    });
    host.version = '0.6.1';
    writeFileSync(h.keyFile, pem);
    await h.ops.updates.setSettings({ releaseBaseUrl: BASE, channel: 'stable' }, 'o1', META);
    await h.ops.updates.onConfigured();
    await h.ops.backups.setOwnerPassphrase('Correct-Horse-Battery-42', 'o1', META);
    await h.ops.backups.configure({ schedule: 'off', includeRecordings: false, keepLast: 7, keepDays: 14 }, 'o1', META);
    // The helper: stage writes the stage status, the backup appears in the index, apply reports and the "new process" runs the new version.
    h.onStart = async (j: StartedJob) => {
      const runId = j.params.runId as string;
      if (j.op === 'update.stage') h.writeStatus(runId, { op: 'stage', state: 'succeeded', finishedAt: h.clock.now.toISOString(), result: { verified: true } });
      if (j.op === 'backup.start') await h.seedBackup({ id: j.params.backupId as string, kind: 'pre_upgrade' });
      if (j.op === 'update.apply') {
        host.version = j.params.version as string;
        h.writeStatus(runId, { op: 'upgrade', state: 'succeeded', finishedAt: h.clock.now.toISOString(), result: { rolledBack: false } });
      }
    };
  });
  afterEach(async () => {
    await h.close();
  });

  it('is BLOCKED without a pinned key and without a release URL', async () => {
    const { rmSync } = await import('node:fs');
    rmSync(h.keyFile);
    await expect(h.ops.updates.check({ source: 'url' }, 'o1', META)).rejects.toMatchObject({ code: 'signing_key_missing' });
    expect((await h.ops.updates.overview()).blocked).toContain('signing_key_missing');
    writeFileSync(h.keyFile, pem);
    await h.ops.updates.setSettings({ releaseBaseUrl: null, channel: 'stable' }, 'o1', META);
    await expect(h.ops.updates.check({ source: 'url' }, 'o1', META)).rejects.toMatchObject({ code: 'release_url_not_set' });
  });

  it('checks a signed manifest and rejects a forged one', async () => {
    publish(manifest());
    const r = await h.ops.updates.check({ source: 'url' }, 'o1', META);
    expect(r.manifest).toMatchObject({ version: '0.7.0', newer: true, compatible: true, source: 'url' });
    served[`${BASE}/stable/release-manifest.json`] = Buffer.from(JSON.stringify(manifest({ version: '0.7.1' })));
    await expect(h.ops.updates.check({ source: 'url' }, 'o1', META)).rejects.toMatchObject({ code: 'signature_invalid' });
    delete served[`${BASE}/stable/release-manifest.json`];
    await expect(h.ops.updates.check({ source: 'url' }, 'o1', META)).rejects.toMatchObject({ code: 'release_fetch_failed' });
  });

  it('flags incompatible releases', async () => {
    publish(manifest({ minUpgradeFrom: '0.6.5' }));
    const r = await h.ops.updates.check({ source: 'url' }, 'o1', META);
    expect(r.manifest?.compatible).toBe(false);
    await expect(h.ops.updates.start({ version: '0.7.0', confirm: 'UPGRADE 0.7.0' }, 'o1', META)).rejects.toMatchObject({ code: 'upgrade_path_unsupported' });
    publish(manifest({ os: ['ubuntu-24.04'], version: '0.6.1' }));
    await h.ops.updates.check({ source: 'url' }, 'o1', META);
    await expect(h.ops.updates.start({ version: '0.6.1', confirm: 'UPGRADE 0.6.1' }, 'o1', META)).rejects.toMatchObject({ code: 'not_newer' });
  });

  it('requires a checked version and the exact confirmation', async () => {
    await expect(h.ops.updates.start({ version: '0.7.0', confirm: 'UPGRADE 0.7.0' }, 'o1', META)).rejects.toMatchObject({ code: 'not_found' });
    publish(manifest());
    await h.ops.updates.check({ source: 'url' }, 'o1', META);
    await expect(h.ops.updates.start({ version: '0.7.0', confirm: 'yes' }, 'o1', META)).rejects.toMatchObject({ code: 'confirmation_mismatch' });
  });

  it('stages, backs up, applies and verifies the new version', async () => {
    publish(manifest());
    await h.ops.updates.check({ source: 'url' }, 'o1', META);
    const run = await h.ops.updates.start({ version: '0.7.0', confirm: 'UPGRADE 0.7.0' }, 'o1', META);
    await expect(h.ops.updates.start({ version: '0.7.0', confirm: 'UPGRADE 0.7.0' }, 'o1', META)).rejects.toMatchObject({ code: 'update_in_progress' });
    const done = await until(async () => {
      const r = await h.ops.updates.get(run.id);
      return r.state === 'succeeded' ? r : null;
    });
    expect(done.backupId).toMatch(/^bk-/);
    expect(h.started.map((j) => j.op).filter((o) => (o.startsWith('update.') && o !== 'update.configure') || o === 'backup.start')).toEqual(['update.stage', 'backup.start', 'update.apply']);
    expect(h.calls.history).toEqual([]); // not disruptive: no drain
    expect((await h.ops.restores.maintenance()).active).toBe(false);
  });

  it('stands down with no orphan lock if a restore claims its lock in the race window', async () => {
    publish(manifest());
    await h.ops.updates.check({ source: 'url' }, 'o1', META);
    // guardLocks() and the insert of our own run are not one atomic step across the two collections.
    // Make restore_runs look empty to the guard but occupied by the time the post-insert re-check
    // runs (once our own update run exists), reproducing a restore that raced in. The re-check must
    // delete our run and throw, leaving no orphan lock and maintenance off.
    const realCol = h.store.col.bind(h.store);
    const spy = jest.spyOn(h.store, 'col').mockImplementation(((name: string) => {
      const c = realCol(name as never);
      if (name === 'restore_runs') {
        const realFindOne = c.findOne.bind(c);
        (c as { findOne: unknown }).findOne = async (q: unknown) => {
          const weExist = await realCol('update_runs' as never).findOne({ active_lock: true } as never);
          return weExist ? { _id: 'rX', active_lock: true } : realFindOne(q as never);
        };
      }
      return c;
    }) as never);
    await expect(h.ops.updates.start({ version: '0.7.0', confirm: 'UPGRADE 0.7.0' }, 'o1', META)).rejects.toMatchObject({ code: 'restore_in_progress' });
    spy.mockRestore();
    expect(await h.store.col('update_runs').countDocuments({ active_lock: true } as never)).toBe(0);
    expect((await h.ops.restores.maintenance()).active).toBe(false);
  });

  it('reports an automatic rollback by the helper', async () => {
    publish(manifest());
    await h.ops.updates.check({ source: 'url' }, 'o1', META);
    const base = h.onStart;
    h.onStart = async (j) => {
      if (j.op === 'update.apply') {
        h.writeStatus(j.params.runId as string, { op: 'upgrade', state: 'failed', error: 'the upgrade did not complete; the previous release was restored', finishedAt: h.clock.now.toISOString(), result: { rolledBack: true } });
        return;
      }
      await base(j);
    };
    const run = await h.ops.updates.start({ version: '0.7.0', confirm: 'UPGRADE 0.7.0' }, 'o1', META);
    const done = await until(async () => {
      const r = await h.ops.updates.get(run.id);
      return r.state === 'rolled_back' ? r : null;
    });
    expect(done.error).toContain('previous release was restored');
    expect(host.version).toBe('0.6.1');
  });

  it('fails clean when staging fails: nothing was changed', async () => {
    publish(manifest());
    await h.ops.updates.check({ source: 'url' }, 'o1', META);
    h.onStart = (j) => {
      if (j.op === 'update.stage') h.writeStatus(j.params.runId as string, { op: 'stage', state: 'failed', error: 'sha256 mismatch', finishedAt: h.clock.now.toISOString() });
    };
    const run = await h.ops.updates.start({ version: '0.7.0', confirm: 'UPGRADE 0.7.0' }, 'o1', META);
    const done = await until(async () => {
      const r = await h.ops.updates.get(run.id);
      return r.state === 'failed' ? r : null;
    });
    expect(done.error).toContain('sha256');
    expect(h.started.some((j) => j.op === 'update.apply')).toBe(false);
  });

  it('drains for a disruptive release and lets the owner cancel', async () => {
    publish(manifest({ disruptive: true }));
    await h.ops.updates.check({ source: 'url' }, 'o1', META);
    h.calls.active = 1;
    const run = await h.ops.updates.start({ version: '0.7.0', confirm: 'UPGRADE 0.7.0', drainTimeoutS: 0 }, 'o1', META);
    await until(async () => ((await h.ops.updates.get(run.id)).state === 'drain_timeout' ? true : null));
    expect(h.calls.blocked).toBe(true);
    const c = await h.ops.updates.cancel(run.id, 'o1', META);
    expect(c.state).toBe('canceled');
    expect(h.calls.blocked).toBe(false);
    expect(h.started.some((j) => j.op === 'update.apply')).toBe(false);
  });

  it('refuses a code rollback when the database is ahead of the old release', async () => {
    h.writeJson('releases.json', {
      current: '0.7.0-aaaaaaaaaaaa',
      previous: '0.6.1-bbbbbbbbbbbb',
      available: [
        { dir: '0.7.0-aaaaaaaaaaaa', version: '0.7.0', deployedAt: null },
        { dir: '0.6.1-bbbbbbbbbbbb', version: '0.6.1', deployedAt: null },
      ],
    });
    await h.store.col('release_manifests').insertOne({ _id: '0.6.1', raw: JSON.stringify(manifest({ version: '0.6.1', migrations: ['0001_security_foundation'] })), signature: 'x', key_fingerprint: 'f'.repeat(64), verified_at: new Date(), source: 'url', source_url: null, channel: 'stable', fetched_at: new Date() } as never);
    await expect(h.ops.updates.rollback({ mode: 'code', releaseDir: '0.6.1-bbbbbbbbbbbb', confirm: 'ROLLBACK', drainTimeoutS: 0 }, 'o1', META)).rejects.toMatchObject({ code: 'rollback_needs_restore' });
    await expect(h.ops.updates.rollback({ mode: 'code', releaseDir: '0.7.0-aaaaaaaaaaaa', confirm: 'ROLLBACK' }, 'o1', META)).rejects.toMatchObject({ code: 'no_previous_release' });
    await expect(h.ops.updates.rollback({ mode: 'restore', releaseDir: '0.6.1-bbbbbbbbbbbb', confirm: 'ROLLBACK' }, 'o1', META)).rejects.toMatchObject({ code: 'not_found' });
  });
});
