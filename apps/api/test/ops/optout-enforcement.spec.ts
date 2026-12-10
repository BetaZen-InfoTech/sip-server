import { makeHarness, OWNER, type Harness } from '../support/call-harness';
import { createOpsModule, type OpsModule } from '../../src/ops';

const META = {};

/** The do-not-call list wired into the real call runtime (what app-context does in production). */
describe('opt-out enforcement in the call runtime', () => {
  let h: Harness;
  let ops: OpsModule;
  const out = (dest: string) => h.startCall({ context: 'bz-out-jio-main', exten: 's', caller: '+911140000001', name: 'PJSIP/alice-0000abcd', args: ['out', 'jio-main', dest] });

  beforeEach(async () => {
    h = await makeHarness();
    ops = createOpsModule({
      store: h.db,
      audit: h.ctx.audit,
      vault: h.ctx.vault,
      keyring: h.ctx.keyring,
      jobs: h.ctx.jobs,
      calls: h.ctx.calls,
      recordings: h.ctx.recordings,
      config: h.ctx.config,
      now: h.ctx.now,
      log: () => undefined,
      opsStatusDir: '/nonexistent/ops',
      backupsDir: '/nonexistent/backups',
      releaseKeyFile: '/nonexistent/key.pub',
    });
    h.ctx.calls.attach({ optOut: ops.compliance });
  });
  afterEach(async () => {
    await ops.stop();
    await h.close();
  });

  it('refuses a dialplan-originated call to a number that opted out of everything', async () => {
    await ops.compliance.add({ number: '+919876543210', scope: 'all' }, { source: 'owner', actorId: 'o1' }, META);
    const c = await out('+919876543210');
    const d = (await h.session(c.sid))!;
    expect(d.state).toBe('failed');
    expect(d.end_reason).toBe('opt_out');
    expect(h.stub.requests.filter((r) => r.path === '/channels/create')).toHaveLength(0);
  });

  it('lets a human-placed call through when the opt-out is only for automated calls', async () => {
    await ops.compliance.add({ number: '+919876543210', scope: 'automated' }, { source: 'owner', actorId: 'o1' }, META);
    const c = await out('+919876543210');
    expect((await h.session(c.sid))!.state).not.toBe('failed');
  });

  it('originate: applications are refused for automated and all, the owner only for all', async () => {
    await ops.compliance.add({ number: '+919876543210', scope: 'automated' }, { source: 'owner', actorId: 'o1' }, META);
    await expect(h.ctx.calls.originate(h.ids.alice, '+919876543210', 'app1', META, { actorType: 'application' })).rejects.toMatchObject({ code: 'outbound_blocked' });
    await h.ctx.calls.originate(h.ids.alice, '+919876543210', OWNER, META); // owner: allowed
    await ops.compliance.add({ number: '+919876543210', scope: 'all' }, { source: 'owner', actorId: 'o1' }, META);
    await expect(h.ctx.calls.originate(h.ids.alice, '+919876543210', OWNER, META)).rejects.toMatchObject({ code: 'outbound_blocked' });
  });

  it('fails closed when the list cannot be read', async () => {
    h.ctx.calls.attach({ optOut: { isOptedOut: async () => Promise.reject(new Error('database down')) } });
    const c = await out('+919876543210');
    expect((await h.session(c.sid))!.end_reason).toBe('opt_out');
    await expect(h.ctx.calls.originate(h.ids.alice, '+919876543210', OWNER, META)).rejects.toMatchObject({ code: 'outbound_blocked' });
  });

  it('does not touch internal calls', async () => {
    const r = await h.ctx.calls.originate(h.ids.alice, '1002', OWNER, META);
    expect(r.channelId).toMatch(/^bz-o-/);
  });
});
