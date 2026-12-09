import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentClient } from '../../src/agent/agent-client';
import { AgentServer } from '../../src/agent/agent-server';
import { helperSteps, type AgentEvent } from '../../src/agent/ops';
import { JobService } from '../../src/jobs/job.service';
import { AuditLog } from '../../src/security/audit-log';
import { createTestStore, type TestStore } from '../support/mongo-db';

const FAKE_HELPER = join(__dirname, '..', 'support', 'fake-helper.cjs');
const sockPath = () => (process.platform === 'win32' ? `\\\\.\\pipe\\bz-agent-${randomUUID()}` : join(tmpdir(), `bz-agent-${randomUUID().slice(0, 8)}.sock`));

/** Sends a raw line and collects the replies (protocol-level tests). */
function raw(path: string, line: string): Promise<AgentEvent[]> {
  return new Promise((resolve, reject) => {
    const s = connect(path);
    let buf = '';
    s.setEncoding('utf8');
    s.on('connect', () => s.write(line));
    s.on('data', (d: string) => (buf += d));
    s.on('error', reject);
    s.on('close', () => resolve(buf.split('\n').filter(Boolean).map((l) => JSON.parse(l) as AgentEvent)));
  });
}

describe('privileged agent (ADR-12)', () => {
  it('maps operations to fixed helper argv, never a shell string', () => {
    expect(helperSteps('domains.activate', { adminHost: 'sip-admin.example.com', apiHost: 'sip-api.example.com', staging: true, email: null })).toEqual([
      ['tls-issue', 'staging', '-', 'sip-admin.example.com', 'sip-api.example.com'],
      ['web-apply', 'staging', 'sip-admin.example.com', 'sip-api.example.com'],
    ]);
    expect(() => helperSteps('domains.activate', { adminHost: 'x.com; rm -rf /', apiHost: null, staging: false, email: null })).toThrow();
    expect(() => helperSteps('domains.activate', { adminHost: 'a.example.com', apiHost: null, staging: false, email: null, extra: 1 })).toThrow();
    expect(() => helperSteps('tls.status', { anything: true })).toThrow();
  });

  describe('socket server', () => {
    let path: string;
    let agent: AgentServer;
    beforeEach(async () => {
      path = sockPath();
      agent = new AgentServer({ socketPath: path, helper: [process.execPath, FAKE_HELPER], log: () => undefined });
      await agent.listen();
    });
    afterEach(async () => agent.close());

    it('runs every step and streams stdout/stderr', async () => {
      const events: AgentEvent[] = [];
      const final = await new AgentClient(path).run(randomUUID(), 'domains.activate', { adminHost: 'a.example.com', apiHost: null, staging: true, email: null }, (e) => events.push(e));
      expect(final).toEqual({ type: 'done', ok: true, exitCode: 0 });
      expect(events[0]).toEqual({ type: 'accepted', steps: 2 });
      const out = events.filter((e) => e.type === 'output').map((e) => (e as { line: string }).line);
      expect(out).toContain('helper tls-issue staging - a.example.com');
      expect(out).toContain('helper web-apply staging a.example.com -');
      expect(out).toContain('progress on stderr');
      expect(out).toContain('last line without newline');
    });

    it('stops at the first failing step', async () => {
      const events: AgentEvent[] = [];
      const final = await new AgentClient(path).run(randomUUID(), 'domains.activate', { adminHost: 'fail-a.example.com', apiHost: null, staging: false, email: null }, (e) => events.push(e));
      expect(final).toMatchObject({ type: 'done', ok: false, exitCode: 3 });
      expect(events.filter((e) => e.type === 'step')).toHaveLength(1);
    });

    it('rejects malformed requests, unknown operations and bad parameters', async () => {
      expect(await raw(path, 'not json\n')).toEqual([{ type: 'rejected', error: 'malformed request' }]);
      expect(await raw(path, `${JSON.stringify({ v: 1, id: randomUUID(), op: 'shell.exec', params: { cmd: 'id' } })}\n`)).toEqual([
        { type: 'rejected', error: 'unknown operation shell.exec' },
      ]);
      expect(await raw(path, `${JSON.stringify({ v: 1, id: randomUUID(), op: 'domains.activate', params: { adminHost: '../../etc' } })}\n`)).toEqual([
        { type: 'rejected', error: 'invalid parameters' },
      ]);
      expect(await raw(path, `${JSON.stringify({ v: 1, id: randomUUID(), op: 'tls.status', params: {}, extra: 'x' })}\n`)).toEqual([
        { type: 'rejected', error: 'malformed request' },
      ]);
    });

    it('runs one job at a time and refuses a second caller while busy', async () => {
      const slow = new AgentClient(path).run(randomUUID(), 'domains.activate', { adminHost: 'slow-a.example.com', apiHost: null, staging: true, email: null }, () => undefined);
      await new Promise((r) => setTimeout(r, 300));
      const second = `${JSON.stringify({ v: 1, id: randomUUID(), op: 'tls.status', params: {} })}\n`;
      expect(await raw(path, second)).toEqual([{ type: 'rejected', error: 'busy: another privileged job is running' }]);
      expect(await slow).toMatchObject({ type: 'done', ok: true });
    }, 15_000);
  });

  it('kills a step that runs past its time limit and reports the job failed', async () => {
    const path = sockPath();
    const agent = new AgentServer({ socketPath: path, helper: [process.execPath, FAKE_HELPER], stepTimeoutMs: 300, log: () => undefined });
    await agent.listen();
    try {
      const final = await new AgentClient(path).run(randomUUID(), 'domains.activate', { adminHost: 'slow-a.example.com', apiHost: null, staging: true, email: null }, () => undefined);
      expect(final).toEqual({ type: 'done', ok: false, exitCode: null, error: 'step timed out' });
    } finally {
      await agent.close();
    }
  }, 15_000);

  describe('JobService', () => {
    let db: TestStore;
    let path: string;
    let agent: AgentServer;
    let jobs: JobService;
    let audit: AuditLog;
    beforeEach(async () => {
      db = await createTestStore();
      path = sockPath();
      agent = new AgentServer({ socketPath: path, helper: [process.execPath, FAKE_HELPER], log: () => undefined });
      await agent.listen();
      audit = new AuditLog(db, () => new Date());
      jobs = new JobService(db, audit, new AgentClient(path), () => new Date());
    });
    afterEach(async () => {
      await agent.close();
      await db.close();
    });

    it('records the job, its output and the outcome; runs the success hook; audits both ends', async () => {
      const hook = jest.fn(async () => undefined);
      jobs.onSuccess('domains.activate', hook);
      const job = await jobs.start('domains.activate', { adminHost: 'a.example.com', apiHost: null, staging: true, email: null }, 'owner-1');
      expect(job.status).toBe('queued');
      const done = await jobs.waitFor(job._id);
      expect(done.status).toBe('succeeded');
      expect(done.exit_code).toBe(0);
      expect(done.output.map((o) => o.l)).toEqual(expect.arrayContaining(['--- step 1: tls-issue', 'helper tls-issue staging - a.example.com', '--- step 2: web-apply']));
      expect(done.active_lock).toBeUndefined();
      expect(hook).toHaveBeenCalledTimes(1);
      const actions = (await db.col('audit_logs').find({}).sort({ _id: 1 }).toArray()).map((a) => `${a.action}:${a.result}`);
      expect(actions).toEqual(['job.requested:success', 'job.finished:success']);
    });

    it('allows one unfinished job at a time', async () => {
      const first = await jobs.start('tls.status', {}, 'o');
      await expect(jobs.start('tls.status', {}, 'o')).rejects.toMatchObject({ code: 'busy' });
      await jobs.waitFor(first._id);
      const second = await jobs.start('tls.status', {}, 'o');
      expect((await jobs.waitFor(second._id)).status).toBe('succeeded');
    });

    it('rejects invalid parameters before anything runs', async () => {
      await expect(jobs.start('domains.activate', { adminHost: 'UPPER.example.com', apiHost: null, staging: true, email: null }, 'o')).rejects.toMatchObject({
        code: 'invalid_params',
      });
      expect(await db.col('privileged_jobs').countDocuments()).toBe(0);
    });

    it('reports a failed job when the agent is not running', async () => {
      const offline = new JobService(db, audit, new AgentClient(sockPath()), () => new Date());
      const job = await offline.start('tls.status', {}, 'o');
      const done = await offline.waitFor(job._id);
      expect(done.status).toBe('failed');
      expect(done.error).toMatch(/not reachable.*betazen-agent/);
    });

    it('marks jobs interrupted by a restart as failed and frees the lock', async () => {
      await db.col('privileged_jobs').insertOne({
        _id: randomUUID(),
        op: 'tls.status',
        params: {},
        status: 'running',
        requested_by: 'o',
        created_at: new Date(),
        output: [],
        active_lock: true,
      } as never);
      expect(await jobs.recoverInterrupted()).toBe(1);
      const j = await jobs.start('tls.status', {}, 'o');
      expect((await jobs.waitFor(j._id)).status).toBe('succeeded');
    });
  });
});
