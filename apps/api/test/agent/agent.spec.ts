import { createHash, randomUUID } from 'node:crypto';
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
      { argv: ['tls-issue', 'staging', '-', 'sip-admin.example.com', 'sip-api.example.com'] },
      { argv: ['web-apply', 'staging', 'sip-admin.example.com', 'sip-api.example.com'] },
    ]);
    expect(() => helperSteps('domains.activate', { adminHost: 'x.com; rm -rf /', apiHost: null, staging: false, email: null })).toThrow();
    expect(() => helperSteps('domains.activate', { adminHost: 'a.example.com', apiHost: null, staging: false, email: null, extra: 1 })).toThrow();
    expect(() => helperSteps('tls.status', { anything: true })).toThrow();
  });

  describe('asterisk operations', () => {
    const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
    const files = { pjsip: '; pjsip \u00e9\n[transport-udp]\ntype = transport\n', dialplan: '[bz-internal]\nexten => 600,1,Answer()\n' };
    const params = (over: Record<string, unknown> = {}) => ({ revision: 4, sha256: { pjsip: sha(files.pjsip), dialplan: sha(files.dialplan) }, firewallCidrs: ['203.0.113.0/28', '198.51.100.7'], ...over });

    it('asterisk.apply maps to the firewall step, then the apply step (files on stdin)', () => {
      const steps = helperSteps('asterisk.apply', params(), files);
      expect(steps).toEqual([
        {
          argv: ['asterisk-validate', String(Buffer.byteLength(files.pjsip)), sha(files.pjsip), String(Buffer.byteLength(files.dialplan)), sha(files.dialplan)],
          stdin: files.pjsip + files.dialplan,
        },
        { argv: ['firewall-sip', '203.0.113.0/28', '198.51.100.7'] },
        {
          argv: ['asterisk-apply', '4', String(Buffer.byteLength(files.pjsip)), sha(files.pjsip), String(Buffer.byteLength(files.dialplan)), sha(files.dialplan)],
          stdin: files.pjsip + files.dialplan,
        },
      ]);
      // byte count is UTF-8 bytes, not characters
      expect(Buffer.byteLength(files.pjsip)).toBeGreaterThan(files.pjsip.length);
    });

    it('asterisk.apply with no networks clears the firewall list with "-" and deduplicates', () => {
      expect(helperSteps('asterisk.apply', params({ firewallCidrs: [] }), files)[1]).toEqual({ argv: ['firewall-sip', '-'] });
      expect(helperSteps('asterisk.apply', params({ firewallCidrs: ['10.0.0.0/8', '10.0.0.0/8'] }), files)[1]).toEqual({ argv: ['firewall-sip', '10.0.0.0/8'] });
    });

    it('asterisk.apply rejects a payload that does not match its hashes, or no payload', () => {
      expect(() => helperSteps('asterisk.apply', params(), { ...files, dialplan: `${files.dialplan}exten => 1,1,Hangup()\n` })).toThrow(/hashes/);
      expect(() => helperSteps('asterisk.apply', params(), { ...files, pjsip: 'tampered' })).toThrow();
      expect(() => helperSteps('asterisk.apply', params())).toThrow();
      expect(() => helperSteps('asterisk.apply', params(), { ...files, extra: 1 })).toThrow();
    });

    it('asterisk.apply rejects invalid CIDRs, revisions and unknown parameters', () => {
      for (const bad of ['0.0.0.0/0', '10.0.0.0/7', '10.0.0.0/33', '10.0.0.0/8; reboot', '999.1.1.1', 'example.com', '10.0.0.1/', '-', '::1']) {
        expect(() => helperSteps('asterisk.apply', params({ firewallCidrs: [bad] }), files)).toThrow();
      }
      expect(() => helperSteps('asterisk.apply', params({ revision: 0 }), files)).toThrow();
      expect(() => helperSteps('asterisk.apply', params({ revision: 1.5 }), files)).toThrow();
      expect(() => helperSteps('asterisk.apply', params({ extra: true }), files)).toThrow();
      expect(() => helperSteps('asterisk.apply', params({ sha256: { pjsip: 'abc', dialplan: sha(files.dialplan) } }), files)).toThrow();
    });

    it('rtc operations map to fixed turn-apply / turn-status argv and validate the relay range', () => {
      expect(helperSteps('rtc.apply', { enabled: true, relayMin: 49152, relayMax: 49999 })).toEqual([{ argv: ['turn-apply', 'enabled', '49152', '49999'] }]);
      expect(helperSteps('rtc.apply', { enabled: false, relayMin: 30000, relayMax: 30099 })).toEqual([{ argv: ['turn-apply', 'disabled', '30000', '30099'] }]);
      expect(helperSteps('rtc.status', {})).toEqual([{ argv: ['turn-status'] }]);
      for (const bad of [
        { enabled: true, relayMin: 10000, relayMax: 10200 }, // RTP range
        { enabled: true, relayMin: 5000, relayMax: 5200 }, // covers SIP 5060
        { enabled: true, relayMin: 8000, relayMax: 8100 }, // covers ARI 8088
        { enabled: true, relayMin: 500, relayMax: 700 },
        { enabled: true, relayMin: 40000, relayMax: 40050 },
        { enabled: true, relayMin: 40000.5, relayMax: 41000 },
        { enabled: 'yes', relayMin: 49152, relayMax: 49999 },
        { enabled: true, relayMin: 49152, relayMax: 49999, extra: 1 },
        { enabled: true, relayMin: 49152 },
      ]) {
        expect(() => helperSteps('rtc.apply', bad)).toThrow();
      }
      expect(() => helperSteps('rtc.status', { x: 1 })).toThrow();
      expect(() => helperSteps('rtc.apply', { enabled: true, relayMin: 49152, relayMax: 49999 }, { pjsip: 'x' })).not.toThrow(); // a payload is simply ignored here; job.start refuses it
    });

    it('other operations never need a payload; asterisk.status takes no parameters', () => {
      expect(helperSteps('tls.status', {})).toEqual([{ argv: ['tls-status'] }]);
      expect(helperSteps('asterisk.status', {})).toEqual([{ argv: ['asterisk-status'] }]);
      expect(() => helperSteps('asterisk.status', { x: 1 })).toThrow();
    });

    describe('through the agent socket', () => {
      let path: string;
      let agent: AgentServer;
      beforeEach(async () => {
        path = sockPath();
        agent = new AgentServer({ socketPath: path, helper: [process.execPath, FAKE_HELPER], log: () => undefined });
        await agent.listen();
      });
      afterEach(async () => agent.close());

      it('pipes the payload to the helper on stdin, byte for byte, then runs the firewall step', async () => {
        const req = { v: 1, id: randomUUID(), op: 'asterisk.apply', params: params(), payload: files };
        const events = await raw(path, `${JSON.stringify(req)}\n`);
        expect(events[0]).toEqual({ type: 'accepted', steps: 3 });
        const out = events.filter((e) => e.type === 'output').map((e) => (e as { line: string }).line);
        const all = Buffer.from(files.pjsip + files.dialplan, 'utf8');
        expect(out).toContain(`stdin bytes=${all.length} sha256=${createHash('sha256').update(all).digest('hex')}`);
        expect(out).toContain('helper firewall-sip 203.0.113.0/28 198.51.100.7');
        expect(events[events.length - 1]).toEqual({ type: 'done', ok: true, exitCode: 0 });
      });

      it('rejects apply requests with a missing or tampered payload before running anything', async () => {
        const noPayload = { v: 1, id: randomUUID(), op: 'asterisk.apply', params: params() };
        expect(await raw(path, `${JSON.stringify(noPayload)}\n`)).toEqual([{ type: 'rejected', error: 'invalid parameters' }]);
        const tampered = { ...noPayload, id: randomUUID(), payload: { ...files, pjsip: `${files.pjsip}x` } };
        expect(await raw(path, `${JSON.stringify(tampered)}\n`)).toEqual([{ type: 'rejected', error: 'invalid parameters' }]);
      });

      it('accepts a request line larger than the old 16 KiB limit (generated files)', async () => {
        const big = { pjsip: `${'; filler\n'.repeat(60_000)}[transport-udp]\n`, dialplan: files.dialplan };
        const p = { revision: 9, sha256: { pjsip: sha(big.pjsip), dialplan: sha(big.dialplan) }, firewallCidrs: [] };
        const events = await raw(path, `${JSON.stringify({ v: 1, id: randomUUID(), op: 'asterisk.apply', params: p, payload: big })}\n`);
        expect(events[events.length - 1]).toEqual({ type: 'done', ok: true, exitCode: 0 });
        const out = events.filter((e) => e.type === 'output').map((e) => (e as { line: string }).line);
        expect(out).toContain(`stdin bytes=${Buffer.byteLength(big.pjsip + big.dialplan)} sha256=${sha(big.pjsip + big.dialplan)}`);
      });
    });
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

    it('drops a client that sends more than the request limit, and keeps serving', async () => {
      const sock = connect(path);
      sock.on('error', () => undefined);
      const closed = new Promise<void>((r) => sock.on('close', () => r()));
      sock.write('x'.repeat(1024 * 1024));
      for (let i = 0; i < 13 && !sock.destroyed; i++) sock.write('x'.repeat(1024 * 1024), () => undefined);
      await closed;
      const final = await new AgentClient(path).run(randomUUID(), 'tls.status', {}, () => undefined);
      expect(final).toMatchObject({ type: 'done', ok: true });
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

    it('a failed audit write releases the lock instead of leaving a job that never runs', async () => {
      const failing = new AuditLog(db, () => new Date());
      const spy = jest.spyOn(failing, 'append').mockRejectedValueOnce(new Error('mongo down'));
      const j2 = new JobService(db, failing, new AgentClient(path), () => new Date());
      await expect(j2.start('tls.status', {}, 'o')).rejects.toThrow('mongo down');
      spy.mockRestore();
      expect(await db.col('privileged_jobs').countDocuments({ active_lock: true })).toBe(0);
      const ok = await j2.start('tls.status', {}, 'o');
      expect((await j2.waitFor(ok._id)).status).toBe('succeeded');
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
