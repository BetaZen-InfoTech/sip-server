import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JobDoc, JobService } from '../../src/jobs/job.service';
import { JobError } from '../../src/jobs/job.service';
import { AdminAccessService } from '../../src/network/core/admin-access.service';
import { ChangeService } from '../../src/network/core/changes.service';
import { DiscoveryService } from '../../src/network/core/discovery.service';
import { FirewallService } from '../../src/network/core/firewall.service';
import { NetStatus } from '../../src/network/core/net-status';
import { NetworkPlanner } from '../../src/network/core/planner.service';
import type { NetActor, WgStatus } from '../../src/network/contracts';
import { AuditLog } from '../../src/security/audit-log';
import { createTestStore, type TestStore } from './mongo-db';

export interface FakeJob {
  op: string;
  params: Record<string, unknown>;
  payload: unknown;
  actorId: string;
  id: string;
}

export interface NetHarness {
  store: TestStore;
  dir: string;
  clock: { now: Date };
  audit: AuditLog;
  planner: NetworkPlanner;
  changes: ChangeService;
  discovery: DiscoveryService;
  status: NetStatus;
  firewall: FirewallService;
  adminAccess: AdminAccessService;
  jobs: FakeJob[];
  hooks: Map<string, (job: JobDoc) => Promise<void>>;
  /** Plays the root helper: called when a job starts (write status files here). */
  onStart: (j: FakeJob) => void | Promise<void>;
  failOps: Set<string>;
  busy: { value: boolean };
  nat: { ip: string | null };
  /** WireGuard status the firewall lock-out check sees (null = none). */
  wg: { value: WgStatus | null };
  actor(ip?: string | null): NetActor;
  writeJson(file: string, value: unknown): void;
  writeStatus(id: string, over: Record<string, unknown>): void;
  close(): Promise<void>;
}

export async function makeNetHarness(opts: { reconcileMs?: number } = {}): Promise<NetHarness> {
  const store = await createTestStore();
  const clock = { now: new Date('2026-12-12T10:00:00Z') };
  const now = () => clock.now;
  const audit = new AuditLog(store, now);
  const root = mkdtempSync(join(tmpdir(), 'bz-net-'));
  const dir = join(root, 'network');
  mkdirSync(join(dir, 'changes'), { recursive: true });
  const jobs: FakeJob[] = [];
  const docs = new Map<string, JobDoc>();
  const hooks = new Map<string, (job: JobDoc) => Promise<void>>();
  const failOps = new Set<string>();
  const busy = { value: false };
  const h = { onStart: (() => undefined) as NetHarness['onStart'] };

  const fake = {
    onSuccess: (op: string, fn: (job: JobDoc) => Promise<void>) => void hooks.set(op, fn),
    onFailure: () => undefined,
    async start(op: string, params: Record<string, unknown>, actorId: string, _meta: unknown, payload?: unknown): Promise<JobDoc> {
      if (busy.value) throw new JobError('busy', 'another privileged job is still running');
      const j: FakeJob = { op, params, payload, actorId, id: randomUUID() };
      jobs.push(j);
      const failed = failOps.has(op);
      const doc = { _id: j.id, op, params, status: failed ? 'failed' : 'succeeded', requested_by: actorId, created_at: now(), error: failed ? 'simulated failure' : null, output: [] } as unknown as JobDoc;
      docs.set(j.id, doc);
      await h.onStart(j);
      return doc;
    },
    async waitFor(id: string): Promise<JobDoc> {
      return docs.get(id)!;
    },
    async get(id: string): Promise<JobDoc | null> {
      return docs.get(id) ?? null;
    },
  } as unknown as JobService;

  const planner = new NetworkPlanner(store, audit, now);
  const status = new NetStatus(fake, dir, 5000);
  const changes = new ChangeService({ store, audit, jobs: fake, dir, now, waitMs: 5000, reconcileMs: opts.reconcileMs ?? 3_600_000, log: () => undefined });
  const nat = { ip: null as string | null };
  const discovery = new DiscoveryService({
    store, audit, jobs: fake, planner, dir, runtimeEnvFile: join(root, 'runtime.env'), now, waitMs: 5000,
    ownerPublicIp: async () => null,
    natProbe: async () => nat.ip,
    log: () => undefined,
  });
  const latest = async () => (await discovery.latest())?.data ?? null;
  const wg = { value: null as WgStatus | null };
  const firewall = new FirewallService({ store, audit, jobs: fake, changes, dir, now, waitMs: 5000, discovery: latest, wgStatus: async () => wg.value });
  const adminAccess = new AdminAccessService({ store, audit, changes, status, discovery: latest, now, log: () => undefined });
  changes.onSettled('admin_access', (c) => adminAccess.onSettled(c));

  const writeJson = (file: string, value: unknown) => writeFileSync(join(dir, file), JSON.stringify(value));
  return {
    store, dir, clock, audit, planner, changes, discovery, status, firewall, adminAccess, jobs, hooks, failOps, busy, nat, wg,
    get onStart() {
      return h.onStart;
    },
    set onStart(v) {
      h.onStart = v;
    },
    actor: (ip: string | null = '203.0.113.9') => ({ id: 'owner-1', meta: { ip, requestId: 'req-1' }, ip }),
    writeJson,
    writeStatus(id, over) {
      writeJson(`changes/${id}.json`, { v: 1, id, kind: 'firewall', state: 'awaiting_confirmation', deadline: null, appliedAt: null, finishedAt: null, rolledBackBy: null, error: null, checks: [], ...over });
    },
    close: async () => {
      changes.stop();
      await store.close();
    },
  };
}
