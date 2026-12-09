import { randomUUID } from 'node:crypto';
import { createAppContext, type AppContext } from '../../src/app-context';
import { loadConfig } from '../../src/config';
import { JobError } from '../../src/jobs/job.service';
import { generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { SipError } from '../../src/telephony/sip.service';
import { createTestStore, type TestStore } from '../support/mongo-db';

const OWNER = 'owner-1';
const noAgent = process.platform === 'win32' ? '\\\\.\\pipe\\bz-no-agent' : '/nonexistent/agent.sock';

describe('SipService', () => {
  let db: TestStore;
  let ctx: AppContext;
  const sip = () => ctx.sip;

  beforeEach(async () => {
    db = await createTestStore();
    ctx = await createAppContext(loadConfig({ NODE_ENV: 'test', MONGODB_URI: 'mongodb://unused', BETAZEN_RUNTIME_ENV_FILE: '/nonexistent/runtime.env' }), {
      store: db,
      keyring: parseKeyring(generateKeyringJson()),
      agentSocket: noAgent,
    });
  });
  afterEach(async () => db.close());

  const mkTrunk = (over: Record<string, unknown> = {}) =>
    sip().createTrunk({ name: 'jio-main', operator: 'jio', authMode: 'ip', host: '203.0.113.10', matchCidrs: ['203.0.113.0/28'], ...over }, OWNER);

  it('a failed create leaves no orphaned secret (duplicate username/extension)', async () => {
    await sip().createEndpoint({ username: 'alice', extension: '1001', displayName: 'Alice' }, OWNER);
    await expect(sip().createEndpoint({ username: 'alice', extension: '1002', displayName: 'Alice' }, OWNER)).rejects.toMatchObject({ code: 'conflict' });
    await expect(sip().createEndpoint({ username: 'bob', extension: '1001', displayName: 'Bob' }, OWNER)).rejects.toMatchObject({ code: 'conflict' });
    expect(await db.col('secrets').countDocuments({ name: /^sip\.endpoint\./ })).toBe(1);
  });

  it('concurrent creates of the same username: exactly one wins, no orphan', async () => {
    const r = await Promise.allSettled([1, 2, 3].map((n) => sip().createEndpoint({ username: 'same', extension: `100${n}`, displayName: 'X' }, OWNER)));
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(r.filter((x) => x.status === 'rejected').every((x) => (x as PromiseRejectedResult).reason instanceof SipError)).toBe(true);
    expect(await db.col('secrets').countDocuments({ name: /^sip\.endpoint\./ })).toBe(1);
    expect(await db.col('sip_endpoints').countDocuments()).toBe(1);
  });

  it('render input: disabled trunks/endpoints drop out, outbound needs an enabled trunk', async () => {
    const t = (await mkTrunk()).trunk;
    const e = (await sip().createEndpoint({ username: 'alice', extension: '1001', displayName: 'Alice' }, OWNER)).endpoint;
    await sip().createDid({ number: '+911140000001', trunkId: t.id, routeEndpointId: e.id }, OWNER);
    await sip().updateEndpoint(e.id, { outboundTrunkId: t.id, outboundDid: '+911140000001', allowedPrefixes: ['+91'] }, OWNER);
    let input = await sip().buildRenderInput(1);
    expect(input.endpoints[0]!.outbound).toMatchObject({ trunkName: 'jio-main', callerE164: '+911140000001' });
    expect(input.trunks[0]!.dids[0]).toMatchObject({ e164: '+911140000001', endpointUsername: 'alice' });

    await sip().updateTrunk(t.id, { enabled: false }, OWNER);
    input = await sip().buildRenderInput(1);
    expect(input.trunks).toHaveLength(0);
    expect(input.endpoints[0]!.outbound).toBeNull();
    expect(await sip().firewallCidrs()).toEqual([]);

    await sip().updateTrunk(t.id, { enabled: true }, OWNER);
    await sip().updateEndpoint(e.id, { enabled: false }, OWNER);
    input = await sip().buildRenderInput(1);
    expect(input.endpoints).toHaveLength(0);
    expect(input.trunks[0]!.dids[0]!.endpointUsername).toBeNull(); // calls to a disabled endpoint are refused, not dialled
  });

  it('a missing vault secret blocks apply with secret_missing instead of rendering a broken file', async () => {
    const e = (await sip().createEndpoint({ username: 'alice', extension: '1001', displayName: 'Alice' }, OWNER)).endpoint;
    await ctx.vault.delete(`sip.endpoint.${e.id}`);
    await expect(sip().apply(OWNER)).rejects.toMatchObject({ code: 'secret_missing' });
    expect(await db.col('config_versions').countDocuments()).toBe(0);
    expect((await sip().overview()).config.pendingChanges).toBe(true);
  });

  it('firewall list: trunk CIDRs + IPv4 host + client networks, deduplicated; capped at 64', async () => {
    await mkTrunk({ matchCidrs: ['203.0.113.10', '203.0.113.0/28'] });
    await mkTrunk({ name: 'by-name', host: 'sip.carrier.example.com', matchCidrs: ['198.51.100.0/24'] });
    await sip().setClientNetworks(['203.0.113.10', '10.0.0.0/8'], OWNER);
    expect(await sip().firewallCidrs()).toEqual(['203.0.113.10', '203.0.113.0/28', '198.51.100.0/24', '10.0.0.0/8']);
    await sip().setClientNetworks(Array.from({ length: 20 }, (_, i) => `10.${i}.0.0/16`), OWNER);
    for (let i = 0; i < 3; i++) await mkTrunk({ name: `t-${i}`, host: `203.0.114.${i + 1}`, matchCidrs: Array.from({ length: 16 }, (_, j) => `192.0.${i * 16 + j}.0/24`) });
    await expect(sip().firewallCidrs()).rejects.toMatchObject({ code: 'too_many_networks' });
  });

  it('job payload is validated and never stored; ops without payload refuse one', async () => {
    const params = { revision: 1, sha256: { pjsip: 'a'.repeat(64), dialplan: 'b'.repeat(64) }, firewallCidrs: [] };
    await expect(ctx.jobs.start('asterisk.apply', params, OWNER)).rejects.toBeInstanceOf(JobError); // payload missing
    await expect(ctx.jobs.start('asterisk.apply', params, OWNER, {}, { pjsip: 1, dialplan: 'x' })).rejects.toBeInstanceOf(JobError);
    await expect(ctx.jobs.start('tls.status', {}, OWNER, {}, { pjsip: 'x', dialplan: 'y' })).rejects.toBeInstanceOf(JobError);
    expect(await db.col('privileged_jobs').countDocuments()).toBe(0);
    const job = await ctx.jobs.start('asterisk.apply', params, OWNER, {}, { pjsip: 'SECRET-PJSIP-BODY', dialplan: 'SECRET-DIALPLAN-BODY' });
    const done = await ctx.jobs.waitFor(job._id);
    expect(done.status).toBe('failed'); // no agent in this test
    const stored = JSON.stringify([await db.col('privileged_jobs').find().toArray(), await db.col('audit_logs').find().toArray()]);
    expect(stored).not.toContain('SECRET-');
  });

  it('recoverInterrupted fails the job and its configuration version', async () => {
    await mkTrunk();
    const jobId = randomUUID();
    await db.col('privileged_jobs').insertOne({
      _id: jobId, op: 'asterisk.apply', params: { revision: 1, sha256: { pjsip: 'a', dialplan: 'b' }, firewallCidrs: [] }, status: 'running', requested_by: OWNER, created_at: new Date(), output: [], active_lock: true,
    } as never);
    await db.col('config_versions').insertOne({ _id: randomUUID(), kind: 'asterisk', revision: 1, status: 'applying', sha256: { pjsip: 'a', dialplan: 'b' }, content_sha256: 'c', files: { pjsip: '', dialplan: '' }, job_id: jobId, created_at: new Date(), created_by: OWNER } as never);
    expect(await ctx.jobs.recoverInterrupted()).toBe(1);
    const v = await db.col('config_versions').findOne({ revision: 1 } as never);
    expect(v).toMatchObject({ status: 'failed' });
    expect((v as unknown as { error: string }).error).toMatch(/interrupted/);
    // and the owner can apply again
    expect((await sip().overview()).config.lastVersion).toMatchObject({ revision: 1, status: 'failed' });
  });

  it('pending changes ignore the revision number but notice real changes', async () => {
    await mkTrunk();
    expect((await sip().overview()).config.pendingChanges).toBe(true); // nothing applied yet
    const { job } = await sip().apply(OWNER); // no agent: job fails
    await ctx.jobs.waitFor(job._id);
    expect((await sip().overview()).config).toMatchObject({ appliedRevision: null, pendingChanges: true, lastVersion: { status: 'failed' } });
    // simulate a successful apply of the current content
    const v = await db.col('config_versions').findOne({ revision: 1 } as never);
    await db.col('config_versions').updateOne({ _id: (v as unknown as { _id: string })._id } as never, { $set: { status: 'applied' } });
    expect((await sip().overview()).config).toMatchObject({ appliedRevision: 1, pendingChanges: false });
    expect((await sip().preview()).pendingChanges).toBe(false); // preview agrees with overview (next revision number is ignored)
    await sip().updateTrunk((await db.col('sip_trunks').findOne({}) as unknown as { _id: string })._id, { maxChannels: 11 }, OWNER);
    expect((await sip().overview()).config.pendingChanges).toBe(true);
    expect((await sip().preview()).pendingChanges).toBe(true);
  });

  it('a case-only username in a PATCH is the same name; a different one is refused', async () => {
    const e = (await sip().createEndpoint({ username: 'alice', extension: '1001', displayName: 'Alice' }, OWNER)).endpoint;
    await expect(sip().updateEndpoint(e.id, { username: 'Alice', displayName: 'Alice B' }, OWNER)).resolves.toBeTruthy();
    await expect(sip().updateEndpoint(e.id, { username: 'bob' }, OWNER)).rejects.toMatchObject({ code: 'invalid' });
  });

  it('a disabled DID is no longer presented as outbound caller ID', async () => {
    const t = (await mkTrunk()).trunk;
    const e = (await sip().createEndpoint({ username: 'alice', extension: '1001', displayName: 'Alice' }, OWNER)).endpoint;
    await sip().createDid({ number: '+911140000001', trunkId: t.id, routeEndpointId: e.id }, OWNER);
    await sip().updateEndpoint(e.id, { outboundTrunkId: t.id, outboundDid: '+911140000001', allowedPrefixes: ['+91'] }, OWNER);
    await sip().updateDid('+911140000001', { enabled: false }, OWNER);
    expect((await sip().buildRenderInput(1)).endpoints[0]!.outbound).toBeNull();
  });

  it('a failed trunk update does not replace the stored carrier password', async () => {
    const t = (await mkTrunk({ name: 'reg-one', authMode: 'register', username: 'u1', password: 'OldPass1234' })).trunk;
    await mkTrunk();
    const secretId = ((await db.col('sip_trunks').findOne({ _id: t.id } as never)) as unknown as { secret_id: string }).secret_id;
    await expect(sip().updateTrunk(t.id, { name: 'jio-main', password: 'NewPass5678' }, OWNER)).rejects.toMatchObject({ code: 'conflict' });
    expect(await ctx.vault.getById(secretId)).toBe('OldPass1234');
    await sip().updateTrunk(t.id, { password: 'NewPass5678' }, OWNER);
    expect(await ctx.vault.getById(secretId)).toBe('NewPass5678');
  });
});
