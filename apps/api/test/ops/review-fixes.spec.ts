import { createHmac, randomUUID } from 'node:crypto';
import { deriveKey } from '../../src/security/secret-vault';
import { makeOpsHarness, type OpsHarness } from '../support/ops-harness';

const META = { ip: '127.0.0.1', requestId: 'r1' };
const OWNER = { source: 'owner' as const, actorId: 'o1' };

async function until<T>(fn: () => Promise<T | null | false>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe('phase 12 review fixes', () => {
  let h: OpsHarness;
  beforeEach(async () => {
    h = await makeOpsHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it('a restore canceled while draining never reaches the helper', async () => {
    const id = await h.seedBackup();
    h.calls.active = 3;
    const run = await h.ops.restores.restore(id, { scope: ['database'], confirm: `RESTORE ${id}`, drainTimeoutS: 600 }, 'o1', META);
    await until(async () => ((await h.ops.restores.get(run.id)).state === 'draining' ? true : null));
    await h.ops.restores.cancel(run.id, 'o1', META);
    h.calls.active = 0; // the drain now finishes
    await new Promise((r) => setTimeout(r, 300));
    expect(h.started.filter((j) => j.op === 'backup.restore')).toHaveLength(0);
    expect((await h.ops.restores.get(run.id)).state).toBe('canceled');
    // the lock is free: a new restore can be started
    await expect(h.ops.restores.restore(id, { scope: ['asterisk'], confirm: `RESTORE ${id}`, drainTimeoutS: 0 }, 'o1', META)).resolves.toBeDefined();
  });

  describe('update rollback', () => {
    const releases = () =>
      h.writeJson('releases.json', {
        current: '0.7.0-aaaaaaaaaaaa',
        previous: '0.6.1-bbbbbbbbbbbb',
        available: [
          { dir: '0.7.0-aaaaaaaaaaaa', version: '0.7.0', deployedAt: null },
          { dir: '0.6.1-bbbbbbbbbbbb', version: '0.6.1', deployedAt: null },
        ],
      });

    it('refuses a code rollback when the target release migrations cannot be determined (no manifest row, nothing on disk)', async () => {
      releases();
      await expect(h.ops.updates.rollback({ mode: 'code', releaseDir: '0.6.1-bbbbbbbbbbbb', confirm: 'ROLLBACK', drainTimeoutS: 0 }, 'o1', META)).rejects.toMatchObject({ code: 'rollback_needs_restore' });
      expect(h.started).toHaveLength(0);
    });

    it('reads the migration list of a kept release from disk when no manifest is stored', async () => {
      releases();
      const { mkdirSync, writeFileSync } = await import('node:fs');
      const { join } = await import('node:path');
      const prefix = join(h.dir, 'app');
      const dir = join(prefix, 'releases', '0.6.1-bbbbbbbbbbbb', 'apps', 'api', 'dist', 'database');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'migrations.js'), "exports.MIGRATIONS = [{ id: '0001_security_foundation' }, { id: '0002_domains_jobs_applications' }];");
      (h.ops.updates as unknown as { d: { host: { appPrefix?: string } } }).d.host.appPrefix = prefix;
      await h.store.col('schema_migrations').insertOne({ _id: '0003_sip_core', applied_at: new Date() } as never).catch(() => undefined);
      await expect(h.ops.updates.rollback({ mode: 'code', releaseDir: '0.6.1-bbbbbbbbbbbb', confirm: 'ROLLBACK', drainTimeoutS: 0 }, 'o1', META)).rejects.toMatchObject({ code: 'rollback_needs_restore' });
    });

    it('a restoring rollback needs ROLLBACK <backup id>', async () => {
      releases();
      const id = await h.seedBackup();
      await h.store.col('update_runs').insertOne({ _id: randomUUID(), kind: 'upgrade', state: 'succeeded', backup_id: id, from_version: '0.6.1', to_version: '0.7.0', steps: [], created_at: new Date(), updated_at: new Date(), finished_at: new Date(), requested_by: 'o1', migrations_before: [], migrations_after: [], error: null, drain: null } as never);
      await expect(h.ops.updates.rollback({ mode: 'restore', releaseDir: '0.6.1-bbbbbbbbbbbb', confirm: 'ROLLBACK' }, 'o1', META)).rejects.toMatchObject({ code: 'confirmation_mismatch' });
    });
  });

  describe('offsite retention', () => {
    it('deletes the object under the key stored at upload time, not one rebuilt from today settings', async () => {
      const old = await h.seedBackup({ id: 'bk-20250101T000000Z-aaaaaa' });
      const newest = await h.seedBackup({ id: 'bk-20261201T000000Z-bbbbbb' });
      const rows = h.store.col('backup_jobs');
      await rows.updateOne({ _id: old } as never, { $set: { started_at: new Date('2025-01-01T00:00:00Z'), 'offsite.state': 'uploaded', 'offsite.key': `a/${old}.tar.age` } });
      await rows.updateOne({ _id: newest } as never, { $set: { started_at: new Date('2026-12-01T00:00:00Z'), 'offsite.state': 'uploaded', 'offsite.key': `a/${newest}.tar.age` } });
      const deleted: string[] = [];
      const off = h.ops.offsite as unknown as Record<string, unknown>;
      off.settings = async () => ({ keepDays: 30, prefix: 'b/' });
      off.client = async () => ({ s3: { delete: async (k: string) => void deleted.push(k) }, cfg: { keepDays: 30, prefix: 'b/' } });
      off.key = (_c: unknown, name: string) => `b/${name}`;
      await (off.retention as () => Promise<void>).call(off);
      expect(deleted).toEqual([`a/${old}.tar.age`, `a/${old}.meta.json`]);
    });
  });

  describe('compliance', () => {
    const hmac = (n: string) => createHmac('sha256', deriveKey((h.ops.compliance as unknown as { d: { keyring: never } }).d.keyring, 'billing-number-hmac')).update(n).digest('hex');
    const session = (over: Record<string, unknown> = {}) => ({ _id: randomUUID(), state: 'completed', direction: 'inbound', a_channel_id: 'c' + randomUUID(), from: '+919876543210', to: '+911140000001', did: '+911140000001', caller_id_presented: null, legs: [], created_at: new Date('2026-12-01T00:00:00Z'), ended_at: new Date('2026-12-01T00:05:00Z'), version: 1, ...over });

    it('erases national and 00 number forms and clears the billing pseudonym', async () => {
      const a = session({ from: '09876543210' });
      const b = session({ from: '9876543210' });
      const c = session({ from: '00919876543210' });
      await h.store.col('call_sessions').insertMany([a, b, c] as never[]);
      const u = { _id: 'leg:ch1:a', kind: 'call_leg', source: 'runtime', occurred_at: new Date(), period: '2026-12', number_prefix: '+91987', number_hmac: hmac('+919876543210'), quantity: 5, quantity_unit: 'second', status: 'final', rating_rev: 0, created_at: new Date(), updated_at: new Date(), flags: [], rating: { cost: null, price: null } };
      await h.store.col('usage_records').insertOne(u as never);
      const r = await h.ops.compliance.createRequest({ type: 'erasure', number: '+919876543210', confirm: 'ERASE 3210' }, 'o1', META);
      expect(r.state).toBe('completed');
      for (const s of [a, b, c]) expect(((await h.store.col('call_sessions').findOne({ _id: s._id } as never)) as unknown as { from: string }).from).toMatch(/^redacted:/);
      expect(await h.store.col('usage_records').findOne({ _id: 'leg:ch1:a' } as never)).toMatchObject({ number_hmac: null, number_prefix: null });
    });

    it('purges export contents once the download window has passed', async () => {
      await h.store.col('call_sessions').insertOne(session() as never);
      const r = await h.ops.compliance.createRequest({ type: 'export', number: '+919876543210' }, 'o1', META);
      expect(((await h.store.col('compliance_requests').findOne({ _id: r.id } as never)) as unknown as { export_data: string | null }).export_data).not.toBeNull();
      h.clock.now = new Date(h.clock.now.getTime() + 11 * 60_000);
      expect(await h.ops.compliance.purgeExpiredExports()).toBe(1);
      expect(await h.store.col('compliance_requests').findOne({ _id: r.id } as never)).toMatchObject({ export_data: null, export_token_hash: null });
    });

    it('an application opt-out is automated only, private to that application and capped by scope', async () => {
      const c = h.ops.compliance;
      await expect(c.add({ number: '+919000000001', scope: 'all' }, { source: 'application', actorId: 'app1', appId: 'app1' }, META)).rejects.toMatchObject({ code: 'validation_failed' });
      await c.add({ number: '+919000000001', scope: 'automated' }, { source: 'application', actorId: 'app1', appId: 'app1' }, META);
      expect(await c.isOptedOut('+919000000001', 'automated', 'app1')).toMatchObject({ optedOut: true });
      expect(await c.isOptedOut('+919000000001', 'automated', 'app2')).toMatchObject({ optedOut: false });
      expect(await c.isOptedOut('+919000000001', 'any')).toMatchObject({ optedOut: false }); // human and panel calls are not affected
      expect(await c.find('+919000000001', 'app2')).toBeNull();
      expect(await c.find('+919000000001', 'app1')).not.toBeNull();
      // the owner list is visible and binding for everyone
      await c.add({ number: '+919000000002', scope: 'all' }, OWNER, META);
      expect(await c.isOptedOut('+919000000002', 'automated', 'app2')).toMatchObject({ optedOut: true });
      expect(await c.find('+919000000002', 'app2')).not.toBeNull();
    });
  });
});
