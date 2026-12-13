import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MANAGED_FILES } from '../../src/agent/ops-p15';
import { ConfigCenterService } from '../../src/config-center/config-center.service';
import { allConfigSets, findConfigSet, findFileSet } from '../../src/config-center/sets';
import { ApiError } from '../../src/http/http-support';
import { JobError, type JobDoc } from '../../src/jobs/job.service';
import { AuditLog } from '../../src/security/audit-log';
import { createTestStore, type TestStore } from '../support/mongo-db';

/** The set registry, Validate (affected services and live calls) and the per-file download (UI-13). */
describe('configuration set registry', () => {
  it('every managed file belongs to exactly one set, and it is the set the helper table names', () => {
    for (const m of MANAGED_FILES) {
      const owners = allConfigSets().filter((s) => s.fileIds.includes(m.id));
      expect(owners.map((s) => s.id)).toEqual([m.set]);
      expect(findFileSet(m.id)!.secretIds.includes(m.id)).toBe(m.secret);
    }
    const listed = new Set(allConfigSets().flatMap((s) => s.fileIds));
    for (const id of listed) expect(MANAGED_FILES.some((m) => m.id === id)).toBe(true);
  });

  it('registers the network, VPN and firewall files and never offers a baseline restore for them', () => {
    const vpn = findConfigSet('network.vpn')!;
    const fw = findConfigSet('network.firewall')!;
    expect(vpn.fileIds).toEqual(['wg.bzmgmt', 'wg.bzoffice', 'asterisk.wg_dropin']);
    expect(fw.fileIds).toEqual(['nginx.admin_access', 'ufw.user_rules', 'ufw.user6_rules']);
    expect(vpn.secretIds).toEqual(['wg.bzmgmt', 'wg.bzoffice']);
    for (const s of [vpn, fw]) {
      expect(s.baselineRestorable).toEqual([]);
      expect(s.page).toMatch(/^#\//);
      expect(s.services!.length).toBeGreaterThan(0);
    }
  });

  it('baseline-restorable files are exactly the non-secret files the helper restores from a baseline copy', () => {
    const restorable = allConfigSets().flatMap((s) => s.baselineRestorable).sort();
    expect(restorable).toEqual(MANAGED_FILES.filter((m) => m.reconcile === 'baseline' && !m.secret).map((m) => m.id).sort());
  });
});

describe('ConfigCenterService validate and download', () => {
  let db: TestStore;
  let svc: ConfigCenterService;
  const started: string[] = [];
  let sipFail = false;
  let validationError: Error | null = null;
  let calls: { status(): Promise<{ activeCalls: number }> } | undefined;
  const auditRows = async (prefix: string) => db.col<{ action: string; result: string; target_id: string; details: Record<string, unknown> }>('audit_logs').find({ action: { $regex: `^${prefix}` } } as never, { sort: { _id: 1 } }).toArray();

  beforeEach(async () => {
    db = await createTestStore();
    started.length = 0;
    sipFail = false;
    validationError = null;
    calls = { status: async () => ({ activeCalls: 2 }) };
    const jobs = { onSuccess: () => undefined, start: async (op: string) => (started.push(op), { _id: 'job-1', op } as JobDoc) };
    const sip = {
      hasPendingChanges: async () => false,
      preview: async () => {
        if (sipFail) throw new Error('a secret is missing');
        return { revision: 7, pjsip: '[x]\ntype=endpoint\npassword=REDACTED\n', dialplan: 'exten => s,1,Hangup()\n', sha256: { pjsip: 'p', dialplan: 'd' }, firewallCidrs: [], pendingChanges: true };
      },
      startValidation: async () => {
        if (validationError) throw validationError;
        return { job: { _id: 'job-9' } as JobDoc, revision: 7 };
      },
    };
    svc = new ConfigCenterService({
      store: db,
      audit: new AuditLog(db, () => new Date()),
      jobs: jobs as never,
      sip: sip as never,
      ops: {} as never,
      calls: { status: () => calls!.status() },
      opsDir: mkdtempSync(join(tmpdir(), 'bz-cc-')),
      now: () => new Date(),
      log: () => undefined,
    });
  });
  afterEach(async () => db.close());

  it('Validate on the generated Asterisk set names the services, the live call count and the helper check', async () => {
    const v = await svc.validate('asterisk.generated', 'owner-1', {});
    expect(v).toMatchObject({ ok: true, problems: [], affectedServices: ['asterisk'], activeCalls: 2, helperCheck: { state: 'started', jobId: 'job-9' } });
    expect(v.callImpact).toMatch(/2 call\(s\) are in progress/);
    expect(v.callImpact).toMatch(/interrupt/);
    const rows = await auditRows('config.set.validated');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ result: 'success', target_id: 'asterisk.generated' });
  });

  it('says so when no call is running, when the count cannot be read, and for sets that carry no media', async () => {
    calls = { status: async () => ({ activeCalls: 0 }) };
    expect((await svc.validate('asterisk.generated', 'o', {})).callImpact).toBe('No calls are in progress.');
    calls = { status: async () => { throw new Error('ARI down'); } };
    const v = await svc.validate('asterisk.generated', 'o', {});
    expect(v.activeCalls).toBeNull();
    expect(v.callImpact).toMatch(/could not be read/);
    calls = { status: async () => ({ activeCalls: 3 }) };
    expect((await svc.validate('ssh', 'o', {})).callImpact).toMatch(/does not carry call media/);
    expect((await svc.validate('network.vpn', 'o', {})).affectedServices).toEqual(['wireguard', 'asterisk']);
  });

  it('reports a render failure as not ok without starting a helper job, and a busy agent honestly', async () => {
    sipFail = true;
    const bad = await svc.validate('asterisk.generated', 'o', {});
    expect(bad).toMatchObject({ ok: false, helperCheck: null, activeCalls: 2 });
    expect(bad.problems[0]).toContain('secret is missing');
    expect((await auditRows('config.set.validated')).at(-1)!.result).toBe('failure');
    sipFail = false;
    validationError = new JobError('busy', 'another privileged job is still running');
    const busy = await svc.validate('asterisk.generated', 'o', {});
    expect(busy.ok).toBe(true);
    expect(busy.helperCheck).toEqual({ state: 'unavailable', reason: 'another privileged job is still running' });
  });

  it('Validate of an unscanned set lists what is not scanned and does not claim a syntax check', async () => {
    const v = await svc.validate('nginx', 'o', {});
    expect(v.ok).toBe(false);
    expect(v.problems.length).toBeGreaterThan(0);
    expect(JSON.stringify(v.preview)).toContain('not run by Validate');
    await expect(svc.validate('no.such.set', 'o', {})).rejects.toBeInstanceOf(ApiError);
  });

  it('download of a secret file exports only its hash and metadata, and is audited', async () => {
    await db.db.collection('configuration_drift').insertOne({ _id: 'wg.bzmgmt' as never, path: '/etc/wireguard/wg-bzmgmt.conf', state: 'in_sync', scanned_at: new Date('2026-03-01T00:00:00Z'), current: { exists: true, sha256: 'c'.repeat(64), size: 321, mode: '600', owner: 'root:root', mtime: null, symlink: false, marker: true } });
    const d = await svc.download('network.vpn', 'wg.bzmgmt', 'current', 'owner-1', { ip: '203.0.113.9', requestId: 'r1' });
    expect(d.mode).toBe('hash_only');
    expect(d.filename).toBe('wg-bzmgmt.conf.hash.txt');
    expect(d.content).toContain('c'.repeat(64));
    expect(d.content).toContain('never exported');
    expect(d.content).not.toMatch(/PrivateKey|PresharedKey|PublicKey/);
    const rows = await auditRows('config.file.downloaded');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ result: 'success', target_id: 'wg.bzmgmt', details: { set: 'network.vpn', mode: 'hash_only' } });
  });

  it('download of a generated non-secret file returns its text with a hash; the generated PJSIP file is hash-only', async () => {
    const d = await svc.download('asterisk.generated', 'asterisk.betazen_extensions', 'current', 'owner-1', {});
    expect(d).toMatchObject({ mode: 'full', content: 'exten => s,1,Hangup()\n' });
    expect(d.sha256).toMatch(/^[0-9a-f]{64}$/);
    const p = await svc.download('asterisk.generated', 'asterisk.betazen_pjsip', 'current', 'owner-1', {});
    expect(p.mode).toBe('hash_only');
    expect(p.content).not.toContain('type=endpoint');
  });

  it('download refuses unknown files, files of another set, directories and unreadable paths', async () => {
    await expect(svc.download('nginx', 'asterisk.rtp', 'current', 'o', {})).rejects.toMatchObject({ status: 404 });
    await expect(svc.download('asterisk.generated', 'asterisk.betazen_dir', 'current', 'o', {})).rejects.toMatchObject({ status: 422 });
    await expect(svc.download('nginx', 'nginx.hardening', 'current', 'o', {})).rejects.toMatchObject({ status: 404 }); // not scanned yet
    await db.db.collection('configuration_drift').insertOne({ _id: 'nginx.hardening' as never, path: '/home/evil/../../etc/shadow', state: 'in_sync', scanned_at: new Date() });
    await expect(svc.download('nginx', 'nginx.hardening', 'current', 'o', {})).rejects.toMatchObject({ status: 404 });
    expect(await auditRows('config.file.downloaded')).toHaveLength(0);
  });
});
