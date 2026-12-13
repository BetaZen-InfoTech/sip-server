import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../src/config';
import type { JobDoc, JobService } from '../../src/jobs/job.service';
import { createOpsModule, type OpsModule } from '../../src/ops';
import { recipientFingerprint } from '../../src/ops/age-keys';
import { newBackupId, type BackupMeta, type OpsDeps } from '../../src/ops/model';
import { AuditLog } from '../../src/security/audit-log';
import { SecretVault, generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { createTestStore, type TestStore } from './mongo-db';

export interface StartedJob {
  op: string;
  params: Record<string, unknown>;
  payload: unknown;
  actorId: string;
}

export interface OpsHarness {
  store: TestStore;
  ops: OpsModule;
  dir: string;
  statusDir: string;
  backupsDir: string;
  keyFile: string;
  started: StartedJob[];
  /** Ops that fail when started (job status failed). */
  failOps: Set<string>;
  /** Called when a job starts; used to play the helper (write status files). */
  onStart: (j: StartedJob) => void | Promise<void>;
  calls: { active: number; blocked: boolean; history: boolean[] };
  clock: { now: Date };
  logs: string[];
  deleted: string[];
  sessionRow(id: string): Promise<unknown>;
  writeStatus(id: string, over: Record<string, unknown>): void;
  writeJson(file: string, value: unknown): void;
  /** A backup that exists on disk and in the index, encrypted to this server's key. */
  seedBackup(over?: Partial<BackupMeta>): Promise<string>;
  close(): Promise<void>;
}

export async function makeOpsHarness(extra: Partial<OpsDeps> = {}): Promise<OpsHarness> {
  const store = await createTestStore();
  const keyring = parseKeyring(generateKeyringJson());
  const clock = { now: new Date('2026-12-10T10:00:00Z') };
  const now = () => clock.now;
  const audit = new AuditLog(store, now);
  const vault = new SecretVault(store, keyring);
  const dir = mkdtempSync(join(tmpdir(), 'bz-ops-'));
  const statusDir = join(dir, 'ops');
  const backupsDir = join(dir, 'backups');
  mkdirSync(join(statusDir, 'status'), { recursive: true });
  mkdirSync(backupsDir, { recursive: true });
  const keyFile = join(dir, 'release-signing.pub');
  const started: StartedJob[] = [];
  const failOps = new Set<string>();
  const calls = { active: 0, blocked: false, history: [] as boolean[] };
  const logs: string[] = [];
  const deleted: string[] = [];
  const h = { onStart: (() => undefined) as OpsHarness['onStart'] };

  const jobs = {
    onSuccess: () => undefined,
    onFailure: () => undefined,
    async start(op: string, params: Record<string, unknown>, actorId: string, _meta: unknown, payload?: unknown): Promise<JobDoc> {
      const j: StartedJob = { op, params, payload, actorId };
      started.push(j);
      await h.onStart(j);
      return { _id: randomUUID(), op, params, status: failOps.has(op) ? 'failed' : 'succeeded', requested_by: actorId, created_at: now(), error: failOps.has(op) ? 'simulated failure' : null, output: [] } as unknown as JobDoc;
    },
    async waitFor(id: string): Promise<JobDoc> {
      void id;
      const last = started[started.length - 1];
      return { _id: id, op: last?.op, params: last?.params ?? {}, status: last && failOps.has(last.op) ? 'failed' : 'succeeded', error: last && failOps.has(last.op) ? 'simulated failure' : null, output: [] } as unknown as JobDoc;
    },
  } as unknown as JobService;

  const deps: OpsDeps = {
    store,
    audit,
    vault,
    keyring,
    jobs,
    calls: {
      settings: async () => ({ runtimeMode: 'controlled', outboundBlocked: calls.blocked, cpsPerTrunk: 5, maxActiveCalls: 100 }),
      setOutboundBlocked: async (b: boolean) => {
        calls.blocked = b;
        calls.history.push(b);
      },
      status: async () => ({ activeCalls: calls.active }),
    } as never,
    recordings: {
      policy: async () => ({ mode: 'off', announce: true, retentionDays: 90, minFreeGb: 1, promptAvailable: true }),
      delete: async (id: string) => {
        deleted.push(id);
      },
      encryption: null,
    } as never,
    config: loadConfig({ NODE_ENV: 'test', MONGODB_URI: 'mongodb://unused' }),
    now,
    log: (_l, m) => logs.push(m),
    opsStatusDir: statusDir,
    backupsDir,
    releaseKeyFile: keyFile,
    host: { os: 'ubuntu-24.04', arch: 'x86_64', version: '0.6.1' },
    tuning: { scryptN: 1024, pollMs: 10, drainPollMs: 5 },
    ...extra,
  };
  const ops = createOpsModule(deps);

  const self: OpsHarness = {
    store,
    ops,
    dir,
    statusDir,
    backupsDir,
    keyFile,
    started,
    failOps,
    get onStart() {
      return h.onStart;
    },
    set onStart(fn) {
      h.onStart = fn;
    },
    calls,
    clock,
    logs,
    deleted,
    sessionRow: (id) => store.col('call_sessions').findOne({ _id: id } as never),
    writeStatus(id, over) {
      const base = { v: 1, id, op: 'restore', state: 'running', step: null, steps: [], startedAt: now().toISOString(), finishedAt: null, error: null, result: null, seq: 1, meta: null };
      writeFileSync(join(statusDir, 'status', `${id}.json`), JSON.stringify({ ...base, ...over }));
    },
    writeJson(file, value) {
      writeFileSync(join(statusDir, file), JSON.stringify(value));
    },
    async seedBackup(over = {}) {
      const id = over.id ?? newBackupId(now());
      const meta: BackupMeta = {
        v: 1,
        id,
        kind: 'manual',
        createdAt: now().toISOString(),
        finishedAt: now().toISOString(),
        release: '0.6.1',
        migrations: ['0001_security_foundation'],
        components: [{ name: 'database', bytes: 10, files: 1 }],
        recipients: [{ type: 'server', fingerprint: recipientFingerprint(ops.backups.serverRecipient()) }],
        encryption: 'age',
        bytes: 1234,
        sha256: 'c'.repeat(64),
        ...over,
      };
      const cur = (await ops.status.backupsIndexFull())?.backups ?? [];
      writeFileSync(join(statusDir, 'backups.json'), JSON.stringify({ v: 1, backups: [...cur, meta], removed: [] }));
      await ops.backups.reconcile();
      return id;
    },
    async close() {
      await ops.stop();
      await store.close();
    },
  };
  return self;
}
