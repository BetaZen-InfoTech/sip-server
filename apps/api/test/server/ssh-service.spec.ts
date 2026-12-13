import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JobDoc, JobService } from '../../src/jobs/job.service';
import { AuditLog } from '../../src/security/audit-log';
import { SshService } from '../../src/server/ssh.service';
import { ServerServicesService } from '../../src/server/services.service';
import { createTestStore, type TestStore } from '../support/mongo-db';

const FP = `SHA256:${'A'.repeat(43)}`;
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const str = (b: Buffer) => Buffer.concat([u32(b.length), b]);
const newKey = (seed: number) => `ssh-ed25519 ${Buffer.concat([str(Buffer.from('ssh-ed25519')), str(Buffer.alloc(32, seed))]).toString('base64')} t@x`;
const meta = { ip: '203.0.113.1', requestId: 'r' };

describe('server SSH and service operations', () => {
  let store: TestStore;
  let dir: string;
  let ssh: SshService;
  let svc: ServerServicesService;
  let clock = new Date('2026-12-10T10:00:00Z');
  let calls = 0;
  const started: { op: string; params: Record<string, unknown>; payload?: unknown }[] = [];
  const jobs = {
    onSuccess: () => undefined,
    onFailure: () => undefined,
    async start(op: string, params: Record<string, unknown>, actor: string, _m: unknown, payload?: unknown) {
      started.push({ op, params, payload });
      return { _id: randomUUID(), op, params, status: 'queued', requested_by: actor } as unknown as JobDoc;
    },
  } as unknown as JobService;

  const writeJson = (file: string, v: unknown) => writeFileSync(join(dir, 'p15', file), JSON.stringify(v));
  const status = (keys: string[] = [FP], pw = 'yes') => ({
    v: 1, at: clock.toISOString(),
    effective: { passwordAuthentication: pw, permitRootLogin: 'yes', pubkeyAuthentication: 'yes', kbdInteractiveAuthentication: 'no', authenticationMethods: null, ports: [22] },
    dropins: [],
    users: [{ user: 'root', uid: 0, shell: '/bin/bash', passwordLocked: false, authorizedKeysFile: 'ok', keys: keys.map((fingerprint) => ({ type: 'ssh-ed25519', bits: null, fingerprint, comment: '', managed: false, hasOptions: false })) }],
    access: { since: clock.toISOString(), accepted: [], acceptedCount: {}, failedCount: 0, topFailedIps: [], fail2ban: { active: true, banned: 0 } },
  });

  beforeEach(async () => {
    store = await createTestStore();
    dir = mkdtempSync(join(tmpdir(), 'bz-ssh-'));
    mkdirSync(join(dir, 'p15'));
    started.length = 0;
    calls = 0;
    const audit = new AuditLog(store, () => clock);
    ssh = new SshService({ store, audit, jobs, opsDir: dir, now: () => clock, serverAddress: async () => '203.0.113.9' });
    svc = new ServerServicesService({ store, audit, jobs, opsDir: dir, runtimeEnvFile: join(dir, 'runtime.env'), now: () => clock, activeCalls: async () => calls, hostname: () => 'host1' });
  });
  afterEach(async () => store.close());

  it('refuses key operations until the SSH state was read', async () => {
    await expect(ssh.addKey({ user: 'root', publicKey: newKey(1), label: '' }, 'owner', meta)).rejects.toMatchObject({ code: 'snapshot_missing' });
  });

  it('addKey sends the key on stdin only, rejects duplicates and bad keys', async () => {
    writeJson('ssh.json', status([]));
    const key = newKey(2);
    const r = await ssh.addKey({ user: 'root', publicKey: key, label: 'laptop' }, 'owner', meta);
    expect(r.fingerprint).toMatch(/^SHA256:/);
    expect(started[0]!.op).toBe('ssh.key_add');
    expect(JSON.stringify(started[0]!.params)).not.toContain('AAAA');
    expect((started[0]!.payload as { publicKey: string }).publicKey).toContain('ssh-ed25519');
    writeJson('ssh.json', status([r.fingerprint]));
    await expect(ssh.addKey({ user: 'root', publicKey: key, label: '' }, 'owner', meta)).rejects.toMatchObject({ code: 'ssh_key_exists' });
    await expect(ssh.addKey({ user: 'root', publicKey: 'garbage', label: '' }, 'owner', meta)).rejects.toBeDefined();
    await expect(ssh.addKey({ user: 'mallory', publicKey: newKey(3), label: '' }, 'owner', meta)).rejects.toBeDefined();
  });

  it('refuses to remove the last key when password login is off', async () => {
    writeJson('ssh.json', status([FP], 'no'));
    await expect(ssh.removeKey({ user: 'root', fingerprint: FP }, 'owner', meta)).rejects.toMatchObject({ code: 'ssh_last_key' });
  });

  it('hardening requires a verified key login, the typed phrase and console acknowledgement', async () => {
    writeJson('ssh.json', status());
    await expect(ssh.applyHardening({ verifyRunId: randomUUID(), permitRootLogin: 'prohibit-password', acknowledgeConsoleRecovery: true, confirm: 'nope' }, 'owner', meta)).rejects.toMatchObject({ code: 'confirmation_mismatch' });
    await expect(ssh.applyHardening({ verifyRunId: randomUUID(), permitRootLogin: 'prohibit-password', acknowledgeConsoleRecovery: true, confirm: 'HARDEN SSH' }, 'owner', meta)).rejects.toMatchObject({ code: 'ssh_login_not_verified' });
    await expect(ssh.applyHardening({ verifyRunId: randomUUID(), permitRootLogin: 'prohibit-password', confirm: 'HARDEN SSH' }, 'owner', meta)).rejects.toBeDefined();
    expect(started).toHaveLength(0);
  });

  it('full flow: verify login, apply, confirm; one active run only; root lockout refused', async () => {
    writeJson('ssh.json', status());
    const v = await ssh.startVerify({ user: 'root', fingerprint: FP }, 'owner', meta);
    expect(v.state).toBe('waiting_login');
    expect(v.instructions?.join(' ')).toContain('203.0.113.9');
    writeJson(`ssh-login-${v.id}.json`, { v: 1, runId: v.id, found: true, checkedAt: clock.toISOString(), at: clock.toISOString(), ip: '198.51.100.4' });
    const body = { verifyRunId: v.id, permitRootLogin: 'prohibit-password', acknowledgeConsoleRecovery: true, confirm: 'HARDEN SSH' };
    await expect(ssh.applyHardening({ ...body, permitRootLogin: 'no' }, 'owner', meta)).rejects.toMatchObject({ code: 'ssh_root_lockout' });
    const a = await ssh.applyHardening(body, 'owner', meta);
    expect(started.at(-1)!.op).toBe('ssh.harden_apply');
    await expect(ssh.applyHardening(body, 'owner', meta)).rejects.toMatchObject({ code: 'ssh_hardening_active' });
    writeJson(`ssh-harden-${a.run.id}.json`, { v: 1, runId: a.run.id, state: 'pending_confirm', user: 'root', fingerprint: FP, permitRootLogin: 'prohibit-password', appliedAt: clock.toISOString(), appliedEpoch: Math.floor(clock.getTime() / 1000), deadline: new Date(clock.getTime() + 300_000).toISOString(), rollbackSeconds: 300, timerUnit: 'x.timer' });
    const c = await ssh.confirm(a.run.id, 'owner', meta);
    expect(c.job.op).toBe('ssh.harden_confirm');
    writeJson(`ssh-harden-${a.run.id}.json`, { v: 1, runId: a.run.id, state: 'confirmed', user: 'root', fingerprint: FP, permitRootLogin: 'prohibit-password', appliedAt: clock.toISOString(), appliedEpoch: Math.floor(clock.getTime() / 1000), deadline: clock.toISOString(), rollbackSeconds: 300, timerUnit: 'x.timer', confirmedAt: clock.toISOString() });
    const view = await ssh.run(a.run.id);
    expect(view.state).toBe('confirmed');
    await expect(ssh.confirm(a.run.id, 'owner', meta)).rejects.toMatchObject({ code: 'ssh_run_not_pending' });
  });

  it('service control: allowlist, typed phrase when calls are active, reboot phrase', async () => {
    await expect(svc.control('sshd', 'restart', {}, 'owner', meta)).rejects.toMatchObject({ code: 'unit_not_allowed' });
    await expect(svc.control('nginx', 'stop', {}, 'owner', meta)).rejects.toMatchObject({ code: 'action_not_allowed' });
    await svc.control('asterisk', 'restart', {}, 'owner', meta);
    expect(started.at(-1)!.op).toBe('service.control');
    calls = 2;
    await expect(svc.control('asterisk', 'restart', {}, 'owner', meta)).rejects.toMatchObject({ code: 'active_calls' });
    await expect(svc.control('asterisk', 'restart', { force: true, confirm: 'wrong' }, 'owner', meta)).rejects.toMatchObject({ code: 'confirmation_mismatch' });
    await svc.control('asterisk', 'restart', { force: true, confirm: 'RESTART ASTERISK' }, 'owner', meta);
    await expect(svc.control('betazen-api', 'restart', {}, 'owner', meta)).rejects.toMatchObject({ code: 'active_calls' });
    await svc.control('betazen-api', 'restart', { force: true, confirm: 'RESTART API' }, 'owner', meta);
    await expect(svc.reboot({ confirm: 'REBOOT other' }, 'owner', meta)).rejects.toMatchObject({ code: 'confirmation_mismatch' });
    await expect(svc.reboot({ confirm: 'REBOOT host1' }, 'owner', meta)).rejects.toMatchObject({ code: 'active_calls' });
    await svc.reboot({ confirm: 'REBOOT host1', force: true, delaySeconds: 120 }, 'owner', meta);
    expect(started.at(-1)).toMatchObject({ op: 'system.reboot', params: { delaySeconds: 120 } });
  });
});
