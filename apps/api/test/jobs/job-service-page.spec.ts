import { randomUUID } from 'node:crypto';
import type { AgentClient } from '../../src/agent/agent-client';
import { JobService, type JobDoc } from '../../src/jobs/job.service';
import { combinedRuns } from '../../src/jobs/runs-view';
import { AuditLog } from '../../src/security/audit-log';
import { createTestStore, type TestStore } from '../support/mongo-db';

function stubAgent(lines: string[], error?: string): AgentClient {
  return {
    run: async (_id: string, _op: string, _p: unknown, cb: (e: unknown) => void) => {
      for (const line of lines) cb({ type: 'output', stream: 'stdout', line });
      return { type: 'done', ok: !error, exitCode: error ? 1 : 0, error };
    },
  } as unknown as AgentClient;
}

describe('JobService: pages, redaction and event lines (UI-14)', () => {
  let db: TestStore;
  beforeEach(async () => {
    db = await createTestStore();
  });
  afterEach(async () => {
    await db.close();
  });

  const seed = async (n: number) => {
    const col = db.col<JobDoc>('privileged_jobs');
    const base = Date.UTC(2026, 0, 1);
    for (let i = 0; i < n; i++) {
      await col.insertOne({ _id: randomUUID(), op: i % 2 ? 'backup.start' : 'tls.status', params: {}, status: i % 3 ? 'succeeded' : 'failed', requested_by: 'o', created_at: new Date(base + i * 1000), output: [] } as JobDoc);
    }
  };

  it('pages newest first with a cursor, no row twice, and a total order for equal timestamps', async () => {
    const jobs = new JobService(db, new AuditLog(db, () => new Date()), stubAgent([]), () => new Date());
    await seed(7);
    await db.col<JobDoc>('privileged_jobs').insertOne({ _id: randomUUID(), op: 'tls.status', params: {}, status: 'succeeded', requested_by: 'o', created_at: new Date(Date.UTC(2026, 0, 1)), output: [] } as JobDoc);
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 10; guard++) {
      const p = await jobs.page({ limit: 3, cursor });
      seen.push(...p.jobs.map((j) => j._id));
      if (!p.nextCursor) break;
      cursor = p.nextCursor;
    }
    expect(seen.length).toBe(8);
    expect(new Set(seen).size).toBe(8);
  });

  it('filters by operation, operation prefix, status and time', async () => {
    const jobs = new JobService(db, new AuditLog(db, () => new Date()), stubAgent([]), () => new Date());
    await seed(6);
    expect((await jobs.page({ limit: 50, op: 'backup.start' })).jobs.every((j) => j.op === 'backup.start')).toBe(true);
    expect((await jobs.page({ limit: 50, op: 'backup.' })).jobs.length).toBe(3);
    expect((await jobs.page({ limit: 50, status: 'failed' })).jobs.every((j) => j.status === 'failed')).toBe(true);
    const from = new Date(Date.UTC(2026, 0, 1, 0, 0, 2));
    const to = new Date(Date.UTC(2026, 0, 1, 0, 0, 4));
    expect((await jobs.page({ limit: 50, from, to })).jobs.length).toBe(3);
    await expect(jobs.page({ limit: 5, cursor: 'not-a-cursor' })).rejects.toMatchObject({ code: 'invalid_params' });
  });

  it('stores output with secrets redacted and numbers the lines for the event stream', async () => {
    const jobs = new JobService(db, new AuditLog(db, () => new Date()), stubAgent(['start', 'DB_PASSWORD=hunter2', '-----BEGIN PRIVATE KEY-----', 'AAAA', '-----END PRIVATE KEY-----', 'done'], 'failed with token=abc123456789'), () => new Date());
    const job = await jobs.start('tls.status', {}, 'o');
    const done = await jobs.waitFor(job._id);
    const text = done.output.map((o) => o.l).join('\n');
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('AAAA');
    expect(text).toContain('start');
    expect(done.error).not.toContain('abc123456789');
    expect(done.output_total).toBe(6);
    const all = await jobs.linesAfter(job._id, 0);
    expect(all!.lines.map((l) => l.seq)).toEqual([0, 1, 2, 3, 4, 5]);
    const tail = await jobs.linesAfter(job._id, 4);
    expect(tail!.lines.map((l) => l.seq)).toEqual([4, 5]);
    expect(tail!.status).toBe('failed');
    expect(await jobs.linesAfter(randomUUID(), 0)).toBeNull();
  });

  it('combines runs of the other collections read-only', async () => {
    const at = new Date('2026-03-01T10:00:00Z');
    await db.col('ssh_operations').insertOne({ _id: 'ssh-1', kind: 'harden', state: 'pending_confirm', user: 'root', started_at: at, created_by: 'o', active: true } as never, { bypassDocumentValidation: true });
    await db.col('backup_jobs').insertOne({ _id: 'bk-1', kind: 'manual', state: 'local_ok', started_at: new Date('2026-03-01T11:00:00Z'), finished_at: new Date('2026-03-01T11:05:00Z'), error: null } as never, { bypassDocumentValidation: true });
    const rows = await combinedRuns(db);
    expect(rows.map((r) => r.id)).toEqual(['bk-1', 'ssh-1']);
    expect(rows.find((r) => r.id === 'ssh-1')).toMatchObject({ kind: 'ssh', active: true, page: 'ssh' });
    expect(rows.find((r) => r.id === 'bk-1')).toMatchObject({ kind: 'backup', active: false });
    expect((await combinedRuns(db, { kinds: ['ssh'] })).length).toBe(1);
  });
});
