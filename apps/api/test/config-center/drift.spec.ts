import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DRIFT_STALE_SECONDS, DriftService, readDriftFile, type DriftFile } from '../../src/config-center/drift.service';
import type { DriftState } from '../../src/config-center/sets';
import { AuditLog } from '../../src/security/audit-log';
import { createTestStore, type TestStore } from '../support/mongo-db';

/** Drift ingestion, audit of detected and cleared drift, staleness (CFG-03, ADR-80). */
const SHA = 'a'.repeat(64);
const SHA2 = 'b'.repeat(64);

type F = DriftFile['files'][number];
const file = (id: string, state: DriftState, extra: Partial<F> = {}): F => ({
  id,
  path: `/etc/${id}`,
  exists: state !== 'missing',
  symlink: false,
  sha256: state === 'missing' ? null : SHA,
  size: 10,
  mode: '644',
  owner: 'root:root',
  mtime: '2026-01-01T00:00:00Z',
  marker: true,
  secret: false,
  baseline: { sha256: state === 'drifted' ? SHA2 : SHA, source: 'installer', at: '2026-01-01T00:00:00Z' },
  state,
  ...extra,
});

describe('DriftService', () => {
  let db: TestStore;
  let dir: string;
  let clock: Date;
  let audit: AuditLog;
  let svc: DriftService;
  const put = (files: F[], at = clock.toISOString()) => {
    mkdirSync(join(dir, 'p15'), { recursive: true });
    const body: DriftFile = { v: 1, at, trigger: 'timer', asterisk: { appliedRevision: null, appliedPjsipSha256: null, appliedDialplanSha256: null }, files };
    writeFileSync(join(dir, 'p15', 'drift.json'), JSON.stringify(body));
  };
  const actions = async () => (await db.col<{ action: string; target_id: string }>('audit_logs').find({ action: { $regex: '^config\\.drift' } } as never, { sort: { _id: 1 } }).toArray()).map((r) => `${r.action}:${r.target_id}`);

  beforeEach(async () => {
    db = await createTestStore();
    dir = mkdtempSync(join(tmpdir(), 'bz-drift-'));
    clock = new Date('2026-03-01T10:00:00Z');
    audit = new AuditLog(db, () => clock);
    svc = new DriftService(db, audit, dir, () => clock, () => undefined);
  });
  afterEach(async () => db.close());

  it('stores one row per known file, ignores ids it does not manage, and counts states', async () => {
    put([file('nginx.hardening', 'in_sync'), file('asterisk.rtp', 'drifted'), file('not.managed.file', 'drifted'), file('systemd.api', 'missing')]);
    await expect(svc.ingest()).resolves.toBe(3);
    const v = await svc.view();
    expect(v.files.map((f) => f.id)).toEqual(['asterisk.rtp', 'nginx.hardening', 'systemd.api']);
    expect(v.counts).toMatchObject({ in_sync: 1, drifted: 1, missing: 1 });
    expect(v.files.find((f) => f.id === 'asterisk.rtp')!.setId).toBe('asterisk.base');
    await expect(svc.summary()).resolves.toMatchObject({ drifted: 1, missing: 1 });
  });

  it('audits drift once when it appears and once when it clears, not on every scan', async () => {
    put([file('nginx.hardening', 'drifted')]);
    await svc.ingest();
    await svc.ingest();
    put([file('nginx.hardening', 'in_sync')]);
    await svc.ingest();
    await svc.ingest();
    expect(await actions()).toEqual(['config.drift.detected:nginx.hardening', 'config.drift.cleared:nginx.hardening']);
  });

  it('never stores a preview for a secret file and keeps it for others', async () => {
    const preview = { lines: ['-old', '+new'], truncated: false };
    put([file('asterisk.ari', 'drifted', { secret: true, preview }), file('asterisk.rtp', 'drifted', { preview })]);
    await svc.ingest();
    expect((await svc.row('asterisk.ari'))!.preview).toBeNull();
    expect((await svc.row('asterisk.rtp'))!.preview).toEqual(preview);
    const view = await svc.view();
    expect(view.files.find((f) => f.id === 'asterisk.ari')).not.toHaveProperty('preview');
    expect(view.files.find((f) => f.id === 'asterisk.rtp')).toHaveProperty('preview');
  });

  it('registers the Phase 5 network files: they are known, in their own sets, and the WireGuard files are secret', async () => {
    put([file('wg.bzmgmt', 'in_sync', { secret: true }), file('ufw.user_rules', 'drifted'), file('nginx.admin_access', 'unknown_baseline', { baseline: null })]);
    await svc.ingest();
    const v = await svc.view();
    const by = Object.fromEntries(v.files.map((f) => [f.id, f]));
    expect(by['wg.bzmgmt']).toMatchObject({ setId: 'network.vpn', secret: true });
    expect(by['ufw.user_rules']).toMatchObject({ setId: 'network.firewall', secret: false, state: 'drifted' });
    expect(by['nginx.admin_access']).toMatchObject({ setId: 'network.firewall', state: 'unknown_baseline' });
  });

  it('keeps at most 20 history entries and records only state changes', async () => {
    for (let i = 0; i < 30; i++) {
      put([file('asterisk.rtp', i % 2 ? 'in_sync' : 'drifted')]);
      await svc.ingest();
    }
    const row = (await svc.row('asterisk.rtp'))!;
    expect(row.history).toHaveLength(20);
    put([file('asterisk.rtp', 'drifted')]);
    await svc.ingest();
    expect((await svc.row('asterisk.rtp'))!.history).toHaveLength(20);
  });

  it('marks a scan older than three hours as stale', async () => {
    put([file('asterisk.rtp', 'in_sync')]);
    await svc.ingest();
    expect((await svc.view()).stale).toBe(false);
    clock = new Date(clock.getTime() + (DRIFT_STALE_SECONDS + 60) * 1000);
    const v = await svc.view();
    expect(v.stale).toBe(true);
    expect(v.ageSeconds).toBeGreaterThan(DRIFT_STALE_SECONDS);
  });

  it('records an acceptance in the history with who and why', async () => {
    put([file('asterisk.rtp', 'drifted')]);
    await svc.ingest();
    await svc.noteAccepted('asterisk.rtp', 'owner-1', 'moved the RTP range on purpose');
    const v = await svc.view();
    expect(v.files[0]).toMatchObject({ acceptedBy: 'owner-1' });
    expect((await svc.row('asterisk.rtp'))!.accepted_note).toBe('moved the RTP range on purpose');
  });

  it('ignores a drift file that is missing, malformed or the wrong version', async () => {
    await expect(svc.ingest()).resolves.toBe(0);
    mkdirSync(join(dir, 'p15'), { recursive: true });
    writeFileSync(join(dir, 'p15', 'drift.json'), '{not json');
    await expect(readDriftFile(dir)).resolves.toBeNull();
    writeFileSync(join(dir, 'p15', 'drift.json'), JSON.stringify({ v: 2, at: 'x', files: [] }));
    await expect(readDriftFile(dir)).resolves.toBeNull();
    put([file('asterisk.rtp', 'in_sync', { sha256: 'not-a-hash' })]);
    await expect(readDriftFile(dir)).resolves.toBeNull();
  });
});
