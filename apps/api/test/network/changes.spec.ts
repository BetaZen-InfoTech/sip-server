import { specDigest } from '../../src/network/core/net-specs';
import type { StageInput } from '../../src/network/contracts';
import { ChangeService } from '../../src/network/core/changes.service';
import { makeNetHarness, type NetHarness } from '../support/net-harness';

const spec = { v: 1, rules: [{ key: 'allow|udp|9|192.0.2.0/24|-', action: 'allow', proto: 'udp', port: '9', from: '192.0.2.0/24', iface: null }] };
const preview = { lines: [{ op: '+' as const, text: 'allow' }], warnings: [], blocks: [], affects: [] };
const input = (over: Partial<StageInput<unknown>> = {}): StageInput<unknown> => ({ kind: 'firewall', spec, specRedacted: spec, preview, rollbackSeconds: 120, summary: 'Firewall: 1 owner rule(s)', ...over });

describe('staged network changes', () => {
  let h: NetHarness;
  beforeEach(async () => (h = await makeNetHarness()));
  afterEach(async () => h.close());

  it('stage starts net.stage with the digest in params and the spec only as payload', async () => {
    const v = await h.changes.stage(input(), h.actor('203.0.113.9'));
    expect(v.state).toBe('staging');
    expect(h.jobs).toHaveLength(1);
    const j = h.jobs[0]!;
    expect(j.op).toBe('net.stage');
    expect(j.params).toEqual({ changeId: v.id, kind: 'firewall', rollbackSeconds: 120, sha256: specDigest(spec), requesterIp: '203.0.113.9' });
    expect(j.payload).toEqual({ spec });
    expect(JSON.stringify(j.params)).not.toContain('192.0.2.0');
    const row = await h.store.col('net_changes').findOne({ _id: v.id as never });
    expect(row).toMatchObject({ active_lock: true, spec_sha256: specDigest(spec), requester_ip: '203.0.113.9' });
    expect(v.jobIds.stage).toBe(j.id);
  });

  it('maps an IPv4-mapped IPv6 requester address and ignores IPv6', async () => {
    await h.changes.stage(input(), h.actor('::ffff:203.0.113.9'));
    expect(h.jobs[0]!.params.requesterIp).toBe('203.0.113.9');
    h.writeStatus(h.jobs[0]!.params.changeId as string, { state: 'committed' });
    await h.changes.reconcile();
    await h.changes.stage(input(), h.actor('2001:db8::1'));
    expect(h.jobs[1]!.params.requesterIp).toBeNull();
  });

  it('validates the window, the preview blocks and the spec before anything starts', async () => {
    await expect(h.changes.stage(input({ rollbackSeconds: 30 }), h.actor())).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(h.changes.stage(input({ rollbackSeconds: 0 }), h.actor())).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(h.changes.stage(input({ rollbackSeconds: 2000 }), h.actor())).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(h.changes.stage(input({ preview: { ...preview, blocks: ['this would lock you out'] } }), h.actor())).rejects.toMatchObject({ code: 'lockout_risk' });
    await expect(h.changes.stage(input({ preview: { ...preview, blocks: ['ufw is inactive'] } }), h.actor())).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(h.changes.stage(input({ spec: { v: 1, rules: [{ key: 'bad', action: 'deny', proto: 'tcp', port: '22', from: 'any', iface: null }] } }), h.actor())).rejects.toThrow();
    expect(h.jobs).toHaveLength(0);
    expect(await h.store.col('net_changes').countDocuments({})).toBe(0);
  });

  it('allows one pending change at a time, and frees the slot when the job cannot start', async () => {
    h.busy.value = true;
    await expect(h.changes.stage(input(), h.actor())).rejects.toMatchObject({ code: 'busy' });
    expect(await h.changes.pending()).toBeNull();
    h.busy.value = false;
    await h.changes.stage(input(), h.actor());
    await expect(h.changes.stage(input(), h.actor())).rejects.toMatchObject({ code: 'change_pending' });
    const dup = { _id: '11111111-1111-4111-8111-111111111111', kind: 'firewall', state: 'staging', summary: 'x', preview: {}, spec_redacted: {}, spec_sha256: 'a'.repeat(64), rollback_seconds: 60, created_by: 'o', created_at: new Date(), updated_at: new Date(), active_lock: true };
    await expect(h.store.col('net_changes').insertOne(dup as never)).rejects.toMatchObject({ code: 11000 });
  });

  it('reconciles awaiting_confirmation from the status file, then confirm commits and fires the hook once', async () => {
    const settled: string[] = [];
    h.changes.onSettled('firewall', async (c) => void settled.push(c.state));
    const v = await h.changes.stage(input(), h.actor());
    const deadline = new Date(h.clock.now.getTime() + 120_000).toISOString();
    h.writeStatus(v.id, { state: 'awaiting_confirmation', deadline, checks: [{ name: 'default route unchanged', ok: true, detail: 'same' }] });
    await h.changes.reconcile();
    const w = (await h.changes.get(v.id))!;
    expect(w).toMatchObject({ state: 'awaiting_confirmation', deadline });
    expect(w.checks[0]!.name).toBe('default route unchanged');
    expect(await h.changes.pending()).toMatchObject({ id: v.id });

    h.onStart = (j) => {
      if (j.op === 'net.confirm') h.writeStatus(v.id, { state: 'committed', deadline, finishedAt: deadline });
    };
    const c = await h.changes.confirm(v.id, h.actor());
    expect(c.state).toBe('committed');
    expect(c.finishedAt).not.toBeNull();
    expect(h.jobs.at(-1)).toMatchObject({ op: 'net.confirm', params: { changeId: v.id } });
    await h.changes.reconcile();
    await Promise.all([h.changes.reconcile(), h.changes.reconcile()]);
    expect(settled).toEqual(['committed']);
    expect(await h.store.col('net_changes').findOne({ _id: v.id as never })).not.toHaveProperty('active_lock');
    expect(await h.changes.pending()).toBeNull();
    // confirming again is refused
    await expect(h.changes.confirm(v.id, h.actor())).rejects.toMatchObject({ code: 'change_not_pending' });
  });

  it('a rollback by the helper timer is picked up (also by a fresh service after an API restart)', async () => {
    const v = await h.changes.stage(input(), h.actor());
    const deadline = new Date(h.clock.now.getTime() + 60_000).toISOString();
    h.writeStatus(v.id, { state: 'awaiting_confirmation', deadline });
    await h.changes.reconcile();
    // API restart: a new service instance on the same database and status directory
    const settled: string[] = [];
    const restarted = new ChangeService({ store: h.store, audit: h.audit, jobs: h.changes['d'].jobs, dir: h.dir, now: () => h.clock.now, waitMs: 1000, reconcileMs: 3_600_000, log: () => undefined });
    restarted.onSettled('firewall', async (c) => void settled.push(`${c.state}:${c.rolledBackBy}`));
    h.writeStatus(v.id, { state: 'rolled_back', deadline, rolledBackBy: 'timer', finishedAt: deadline });
    await restarted.reconcile();
    await restarted.reconcile();
    expect(settled).toEqual(['rolled_back:timer']);
    expect(await restarted.pending()).toBeNull();
    expect((await restarted.get(v.id))!.rolledBackBy).toBe('timer');
    // a new change can start again
    await restarted.stage(input(), h.actor());
  });

  it('confirm is refused after the deadline and after an unnoticed rollback', async () => {
    const v = await h.changes.stage(input(), h.actor());
    const deadline = new Date(h.clock.now.getTime() + 60_000).toISOString();
    h.writeStatus(v.id, { state: 'awaiting_confirmation', deadline });
    await h.changes.reconcile();
    h.clock.now = new Date(h.clock.now.getTime() + 61_000);
    h.writeStatus(v.id, { state: 'rolled_back', deadline, rolledBackBy: 'timer' });
    await expect(h.changes.confirm(v.id, h.actor())).rejects.toMatchObject({ code: 'change_not_pending' });
    expect((await h.changes.get(v.id))!.state).toBe('rolled_back');
    expect(h.jobs.filter((j) => j.op === 'net.confirm')).toHaveLength(0);
  });

  it('a confirm that reaches an already rolled back change reports it', async () => {
    const v = await h.changes.stage(input(), h.actor());
    const deadline = new Date(h.clock.now.getTime() + 600_000).toISOString();
    h.writeStatus(v.id, { state: 'awaiting_confirmation', deadline });
    await h.changes.reconcile();
    h.failOps.add('net.confirm');
    h.onStart = (j) => {
      if (j.op === 'net.confirm') h.writeStatus(v.id, { state: 'rolled_back', deadline, rolledBackBy: 'timer' });
    };
    await expect(h.changes.confirm(v.id, h.actor())).rejects.toMatchObject({ code: 'change_not_pending' });
    expect((await h.changes.get(v.id))!).toMatchObject({ state: 'rolled_back', rolledBackBy: 'timer' });
  });

  it('a busy agent keeps the change confirmable (the panel retries)', async () => {
    const v = await h.changes.stage(input(), h.actor());
    h.writeStatus(v.id, { state: 'awaiting_confirmation', deadline: new Date(h.clock.now.getTime() + 600_000).toISOString() });
    await h.changes.reconcile();
    h.busy.value = true;
    await expect(h.changes.confirm(v.id, h.actor())).rejects.toMatchObject({ code: 'busy' });
    expect((await h.changes.get(v.id))!.state).toBe('awaiting_confirmation');
  });

  it('owner rollback runs net.rollback and settles as rolled back by the owner', async () => {
    const v = await h.changes.stage(input(), h.actor());
    const deadline = new Date(h.clock.now.getTime() + 600_000).toISOString();
    h.writeStatus(v.id, { state: 'awaiting_confirmation', deadline });
    await h.changes.reconcile();
    h.onStart = (j) => {
      if (j.op === 'net.rollback') h.writeStatus(v.id, { state: 'rolled_back', deadline, rolledBackBy: 'owner' });
    };
    const r = await h.changes.rollback(v.id, h.actor());
    expect(r).toMatchObject({ state: 'rolled_back', rolledBackBy: 'owner' });
    await expect(h.changes.rollback(v.id, h.actor())).rejects.toMatchObject({ code: 'change_not_pending' });
  });

  it('a failed job without a status file fails the change; verify failures keep the helper error', async () => {
    h.failOps.add('net.stage');
    const v = await h.changes.stage(input(), h.actor());
    await h.changes.reconcile();
    expect(await h.changes.get(v.id)).toMatchObject({ state: 'failed', error: 'simulated failure' });
    h.failOps.clear();
    const w = await h.changes.stage(input(), h.actor());
    h.writeStatus(w.id, { state: 'failed', error: 'the change could not be applied or verified; the previous state was restored', rolledBackBy: 'verify_failed', checks: [{ name: 'sshd still listening', ok: false, detail: 'x' }] });
    await h.changes.reconcile();
    expect(await h.changes.get(w.id)).toMatchObject({ state: 'failed', rolledBackBy: 'verify_failed' });
    expect((await h.changes.get(w.id))!.checks[0]).toMatchObject({ ok: false });
  });

  it('a change the helper never reports is failed after ten minutes; ignores status files of another id', async () => {
    const v = await h.changes.stage(input(), h.actor());
    h.writeStatus('11111111-1111-4111-8111-111111111111', { state: 'committed' });
    h.writeJson(`changes/${v.id}.json`, { v: 1, id: '11111111-1111-4111-8111-111111111111', kind: 'firewall', state: 'committed', deadline: null, rolledBackBy: null, error: null, checks: [] });
    await h.changes.reconcile();
    expect((await h.changes.get(v.id))!.state).toBe('staging');
    h.clock.now = new Date(h.clock.now.getTime() + 11 * 60_000);
    await h.changes.reconcile();
    expect((await h.changes.get(v.id))!.state).toBe('failed');
  });

  it('records the staged specification redacted in the audit log and the database', async () => {
    const wg = { v: 1, interfaces: [] };
    void wg;
    const v = await h.changes.stage(input({ specRedacted: { v: 1, peers: [{ presharedKey: 'SECRETSECRETSECRET', name: 'x' }] } }), h.actor());
    const row = (await h.store.col('net_changes').findOne({ _id: v.id as never }))!;
    expect(JSON.stringify(row)).not.toContain('SECRETSECRET');
    const audit = await h.store.col('audit_logs').findOne({ action: 'network.change.staged' });
    expect(JSON.stringify(audit)).not.toContain('SECRETSECRET');
  });
});
