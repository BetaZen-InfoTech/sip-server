import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import request from 'supertest';
import { AgentServer } from '../../src/agent/agent-server';
import { createAppContext, type AppContext } from '../../src/app-context';
import { loadConfig } from '../../src/config';
import { createAdminApp } from '../../src/http/admin-app';
import { generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { totpAt } from '../../src/security/totp';
import { createTestStore, type TestStore } from '../support/mongo-db';

const P = '/admin/v1';
const FAKE_HELPER = join(__dirname, '..', 'support', 'sip-helper.cjs');
const sockPath = () => (process.platform === 'win32' ? `\\\\.\\pipe\\bz-sip-${randomUUID()}` : join(tmpdir(), `bz-sip-${randomUUID().slice(0, 8)}.sock`));

describe('SIP infrastructure over HTTP (endpoints, trunks, DIDs, configuration)', () => {
  let db: TestStore;
  let ctx: AppContext;
  let admin: INestApplication;
  let agent: AgentServer;
  let ari: Server | null = null;
  let now: Date;
  let session = '';
  let csrf = '';
  const a = () => request(admin.getHttpServer());
  const auth = (r: request.Test) => r.set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).set('X-CSRF-Token', csrf);
  const envFile = join(tmpdir(), `bz-runtime-${randomUUID().slice(0, 8)}.env`);

  beforeEach(async () => {
    db = await createTestStore();
    now = new Date();
    const path = sockPath();
    agent = new AgentServer({ socketPath: path, helper: [process.execPath, FAKE_HELPER], log: () => undefined });
    await agent.listen();
    const config = loadConfig({ NODE_ENV: 'test', MONGODB_URI: 'mongodb://unused', BETAZEN_TLS_CERT_FILE: '/nonexistent/server.crt', BETAZEN_RUNTIME_ENV_FILE: envFile });
    ctx = await createAppContext(config, { store: db, keyring: parseKeyring(generateKeyringJson()), now: () => now, agentSocket: path });
    admin = await createAdminApp(ctx, { logger: false, authRatePerMinute: 1000 });
    const { token } = await ctx.auth.issueConsoleToken('enrollment');
    const begun = await a().post(`${P}/enrollment/begin`).send({ token }).expect(200);
    now = new Date(now.getTime() + 31_000);
    const done = await a()
      .post(`${P}/enrollment/complete`)
      .send({ token, email: 'owner@example.com', password: 'Correct-Horse-Battery-Staple-42', totpCode: totpAt(begun.body.totpSecret, now) })
      .expect(200);
    for (const raw of done.headers['set-cookie'] as unknown as string[]) {
      const [pair] = raw.split(';');
      const [k, v] = [pair!.slice(0, pair!.indexOf('=')), decodeURIComponent(pair!.slice(pair!.indexOf('=') + 1))];
      if (k === '__Host-bz_session') session = v;
      if (k === '__Host-bz_csrf') csrf = v;
    }
  });
  afterEach(async () => {
    await admin.close();
    await agent.close();
    if (ari) await new Promise((r) => ari!.close(r));
    ari = null;
    await db.close();
  });

  function trunk(over: Record<string, unknown> = {}) {
    return auth(a().post(`${P}/sip/trunks`)).send({ name: 'jio-main', operator: 'jio', authMode: 'ip', host: '203.0.113.10', matchCidrs: ['203.0.113.0/28'], numberFormat: 'national0', ...over });
  }
  function endpoint(over: Record<string, unknown> = {}) {
    return auth(a().post(`${P}/sip/endpoints`)).send({ username: 'alice', extension: '1001', displayName: 'Alice', ...over });
  }

  it('requires an owner session and CSRF', async () => {
    await a().get(`${P}/sip/overview`).expect(401);
    await request(admin.getHttpServer()).post(`${P}/sip/endpoints`).set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).send({}).expect(403); // no CSRF header
    const ov = await auth(a().get(`${P}/sip/overview`)).expect(200);
    expect(ov.body).toMatchObject({ endpoints: [], trunks: [], dids: [], clientNetworks: [], config: { appliedRevision: null, pendingChanges: false, lastVersion: null } });
    expect(ov.body.operators.map((o: { id: string }) => o.id)).toEqual(['jio', 'airtel', 'vi', 'bsnl', 'generic']);
    expect(ov.body.numberFormats.map((o: { id: string }) => o.id)).toContain('national0');
  });

  it('endpoints: password shown once, stored encrypted only; rotate needs step-up; 409s', async () => {
    const created = await endpoint().expect(201);
    expect(created.body.password).toMatch(/^[A-Za-z0-9]{24}$/);
    expect(created.body.endpoint).toMatchObject({ username: 'alice', extension: '1001', displayName: 'Alice', codecs: ['alaw', 'ulaw'], maxContacts: 1, enabled: true, outboundTrunkId: null });
    const id = created.body.endpoint.id;

    const ov = await auth(a().get(`${P}/sip/overview`)).expect(200);
    expect(JSON.stringify(ov.body)).not.toContain(created.body.password);
    expect(JSON.stringify(await db.col('sip_endpoints').find().toArray())).not.toContain(created.body.password);
    expect(JSON.stringify(await db.col('secrets').find().toArray())).not.toContain(created.body.password);
    expect(await ctx.vault.getByName(`sip.endpoint.${id}`)).toBe(created.body.password);
    expect(JSON.stringify(await db.col('audit_logs').find().toArray())).not.toContain(created.body.password);

    await endpoint({ extension: '1002' }).expect(409); // username
    await endpoint({ username: 'bob' }).expect(409); // extension
    expect((await db.col('secrets').countDocuments({ name: /^sip\.endpoint\./ }))).toBe(1); // failed creates leave no secret
    const bad = await endpoint({ username: 'x\ny', extension: '1003' }).expect(422);
    expect(bad.body.error.code).toBe('validation_failed');

    const patched = await auth(a().patch(`${P}/sip/endpoints/${id}`)).send({ displayName: 'Alice B', maxContacts: 2 }).expect(200);
    expect(patched.body.endpoint).toMatchObject({ displayName: 'Alice B', maxContacts: 2, extension: '1001' });
    await auth(a().patch(`${P}/sip/endpoints/${id}`)).send({ username: 'other' }).expect(422);
    await auth(a().patch(`${P}/sip/endpoints/${randomUUID()}`)).send({}).expect(404);
    await auth(a().patch(`${P}/sip/endpoints/not-a-uuid`)).send({}).expect(404);

    const rotated = await auth(a().post(`${P}/sip/endpoints/${id}/rotate`)).expect(200);
    expect(rotated.body.password).toMatch(/^[A-Za-z0-9]{24}$/);
    expect(rotated.body.password).not.toBe(created.body.password);
    expect(await ctx.vault.getByName(`sip.endpoint.${id}`)).toBe(rotated.body.password);
    now = new Date(now.getTime() + 6 * 60_000); // step-up window closed
    expect((await auth(a().post(`${P}/sip/endpoints/${id}/rotate`)).expect(403)).body.error.code).toBe('step_up_required');
    await auth(a().delete(`${P}/sip/endpoints/${id}`)).expect(204); // not critical
    expect(await ctx.vault.getByName(`sip.endpoint.${id}`)).toBeNull();
    await auth(a().delete(`${P}/sip/endpoints/${id}`)).expect(404);
  });

  it('endpoint creation, outbound widening and DID changes need a fresh step-up', async () => {
    const trunkId = (await trunk().expect(201)).body.trunk.id;
    const id = (await endpoint().expect(201)).body.endpoint.id;
    now = new Date(now.getTime() + 6 * 60_000); // step-up window closed
    const stale = async (r: request.Test) => expect((await r.expect(403)).body.error.code).toBe('step_up_required');
    await stale(endpoint({ username: 'bob', extension: '1002' }));
    await stale(auth(a().patch(`${P}/sip/endpoints/${id}`)).send({ outboundTrunkId: trunkId }));
    await stale(auth(a().patch(`${P}/sip/endpoints/${id}`)).send({ allowedPrefixes: ['+91'] }));
    await stale(auth(a().patch(`${P}/sip/endpoints/${id}`)).send({ enabled: true }));
    await stale(auth(a().post(`${P}/sip/dids`)).send({ number: '+911234567890', trunkId }));
    await stale(auth(a().patch(`${P}/sip/dids/${encodeURIComponent('+911234567890')}`)).send({ enabled: false }));
    await stale(auth(a().delete(`${P}/sip/dids/${encodeURIComponent('+911234567890')}`)));
    // Cosmetic edits and disabling stay free.
    await auth(a().patch(`${P}/sip/endpoints/${id}`)).send({ displayName: 'Alice C' }).expect(200);
    await auth(a().patch(`${P}/sip/endpoints/${id}`)).send({ enabled: false }).expect(200);
  });

  it('trunks: step-up, secrets never returned, validation, in_use', async () => {
    const reg = await trunk({ name: 'reg-one', authMode: 'register', username: 'carrieruser', password: 'CarrierPass99', matchCidrs: [] }).expect(201);
    expect(reg.body.trunk).toMatchObject({ name: 'reg-one', authMode: 'register', hasPassword: true, username: 'carrieruser' });
    expect(JSON.stringify(reg.body)).not.toContain('CarrierPass99');
    expect(JSON.stringify(await db.col('sip_trunks').find().toArray())).not.toContain('CarrierPass99');
    expect(await ctx.vault.getByName(`sip.trunk.${reg.body.trunk.id}`)).toBe('CarrierPass99');

    await trunk({ name: 'reg-two', authMode: 'register', username: 'u', matchCidrs: [] }).expect(422); // password required
    await trunk({ name: 'reg-three', password: 'CarrierPass99' }).expect(422); // ip mode has no password
    await trunk({ name: 'reg-four', authMode: 'register', username: 'u', password: 'bad;pass', matchCidrs: [] }).expect(422);
    await trunk({ name: 'ip-bad', matchCidrs: [] }).expect(422);
    const ok = await trunk().expect(201);
    expect(ok.body.trunk).toMatchObject({ name: 'jio-main', hasPassword: false, port: 5060, transport: 'udp', maxChannels: 10 });
    await trunk().expect(409);

    // keep the password when omitted, replace when given
    const kept = await auth(a().patch(`${P}/sip/trunks/${reg.body.trunk.id}`)).send({ maxChannels: 20 }).expect(200);
    expect(kept.body.trunk).toMatchObject({ maxChannels: 20, hasPassword: true });
    expect(await ctx.vault.getByName(`sip.trunk.${reg.body.trunk.id}`)).toBe('CarrierPass99');
    await auth(a().patch(`${P}/sip/trunks/${reg.body.trunk.id}`)).send({ password: 'NewCarrier77' }).expect(200);
    expect(await ctx.vault.getByName(`sip.trunk.${reg.body.trunk.id}`)).toBe('NewCarrier77');
    // switching to IP auth drops the stored carrier password
    const toIp = await auth(a().patch(`${P}/sip/trunks/${reg.body.trunk.id}`)).send({ authMode: 'ip', matchCidrs: ['198.51.100.0/28'] }).expect(200);
    expect(toIp.body.trunk.hasPassword).toBe(false);
    expect(await ctx.vault.getByName(`sip.trunk.${reg.body.trunk.id}`)).toBeNull();

    // DID + endpoint reference the trunk -> 409 in_use
    const tid = ok.body.trunk.id;
    await auth(a().post(`${P}/sip/dids`)).send({ number: '+911140000001', trunkId: tid }).expect(201);
    expect((await auth(a().delete(`${P}/sip/trunks/${tid}`)).expect(409)).body.error.code).toBe('in_use');
    await auth(a().delete(`${P}/sip/dids/${encodeURIComponent('+911140000001')}`)).expect(204);
    await auth(a().delete(`${P}/sip/trunks/${tid}`)).expect(204);

    now = new Date(now.getTime() + 6 * 60_000);
    expect((await trunk({ name: 'late-one' }).expect(403)).body.error.code).toBe('step_up_required');
    await auth(a().patch(`${P}/sip/trunks/${reg.body.trunk.id}`)).send({}).expect(403);
    await auth(a().delete(`${P}/sip/trunks/${reg.body.trunk.id}`)).expect(403);
    await auth(a().put(`${P}/sip/client-networks`)).send({ cidrs: ['10.0.0.1'] }).expect(403);
    await auth(a().post(`${P}/sip/config/apply`)).expect(403);
  });

  it('DIDs and endpoint references are validated; in_use protects routing and caller IDs', async () => {
    const t = (await trunk().expect(201)).body.trunk;
    const t2 = (await trunk({ name: 'other', host: '203.0.113.50', matchCidrs: ['203.0.113.48/29'] }).expect(201)).body.trunk;
    const e = (await endpoint().expect(201)).body.endpoint;

    await auth(a().post(`${P}/sip/dids`)).send({ number: '+911140000001', trunkId: randomUUID() }).expect(422);
    await auth(a().post(`${P}/sip/dids`)).send({ number: '+911140000001', trunkId: t.id, routeEndpointId: randomUUID() }).expect(422);
    await auth(a().post(`${P}/sip/dids`)).send({ number: '12345', trunkId: t.id }).expect(422);
    const did = await auth(a().post(`${P}/sip/dids`)).send({ number: '+91 11 4000 0001', trunkId: t.id, routeEndpointId: e.id, label: 'Main line' }).expect(201);
    expect(did.body.did).toMatchObject({ number: '+911140000001', trunkId: t.id, routeEndpointId: e.id, label: 'Main line', enabled: true });
    await auth(a().post(`${P}/sip/dids`)).send({ number: '+911140000001', trunkId: t.id }).expect(409);
    await auth(a().post(`${P}/sip/dids`)).send({ number: '+911140000002', trunkId: t2.id }).expect(201);

    // endpoint deletion blocked while a DID routes to it
    expect((await auth(a().delete(`${P}/sip/endpoints/${e.id}`)).expect(409)).body.error.code).toBe('in_use');

    // outbound settings: trunk must exist, DID must belong to that trunk
    await auth(a().patch(`${P}/sip/endpoints/${e.id}`)).send({ outboundTrunkId: randomUUID(), outboundDid: '+911140000001', allowedPrefixes: ['+91'] }).expect(422);
    await auth(a().patch(`${P}/sip/endpoints/${e.id}`)).send({ outboundTrunkId: t.id, outboundDid: '+911140000002', allowedPrefixes: ['+91'] }).expect(422); // DID of the other trunk
    await auth(a().patch(`${P}/sip/endpoints/${e.id}`)).send({ outboundTrunkId: t.id, allowedPrefixes: ['+91'] }).expect(422); // caller ID required
    await auth(a().patch(`${P}/sip/endpoints/${e.id}`)).send({ allowedPrefixes: ['+91'] }).expect(422); // prefixes need a trunk
    const out = await auth(a().patch(`${P}/sip/endpoints/${e.id}`)).send({ outboundTrunkId: t.id, outboundDid: '+911140000001', allowedPrefixes: ['+91'] }).expect(200);
    expect(out.body.endpoint).toMatchObject({ outboundTrunkId: t.id, outboundDid: '+911140000001', allowedPrefixes: ['+91'] });

    // caller-ID DID cannot be deleted or moved while in use
    expect((await auth(a().delete(`${P}/sip/dids/${encodeURIComponent('+911140000001')}`)).expect(409)).body.error.code).toBe('in_use');
    await auth(a().patch(`${P}/sip/dids/${encodeURIComponent('+911140000001')}`)).send({ trunkId: t2.id }).expect(409);
    const upd = await auth(a().patch(`${P}/sip/dids/${encodeURIComponent('+911140000001')}`)).send({ label: 'Reception', routeEndpointId: null }).expect(200);
    expect(upd.body.did).toMatchObject({ label: 'Reception', routeEndpointId: null });
    await auth(a().patch(`${P}/sip/dids/${encodeURIComponent('+911140000001')}`)).send({ number: '+911140000009' }).expect(422);
    await auth(a().patch(`${P}/sip/dids/${encodeURIComponent('+919999999999')}`)).send({}).expect(404);
    // trunk in use by the endpoint's outbound setting
    expect((await auth(a().delete(`${P}/sip/trunks/${t.id}`)).expect(409)).body.error.code).toBe('in_use');
  });

  it('client networks: step-up, validation, dedupe; stored in server_settings', async () => {
    const r = await auth(a().put(`${P}/sip/client-networks`)).send({ cidrs: ['10.0.0.0/24', '10.0.0.0/24', '198.51.100.7'] }).expect(200);
    expect(r.body).toEqual({ clientNetworks: ['10.0.0.0/24', '198.51.100.7'] });
    expect((await db.col('server_settings').findOne({ _id: 'sip.client_networks' as never }))?.value).toEqual(['10.0.0.0/24', '198.51.100.7']);
    await auth(a().put(`${P}/sip/client-networks`)).send({ cidrs: ['0.0.0.0/0'] }).expect(422);
    await auth(a().put(`${P}/sip/client-networks`)).send({ cidrs: 'nope' }).expect(422);
    await auth(a().put(`${P}/sip/client-networks`)).send({}).expect(422);
    expect((await auth(a().get(`${P}/sip/overview`)).expect(200)).body.clientNetworks).toEqual(['10.0.0.0/24', '198.51.100.7']);
  });

  it('preview is redacted; apply sends the real files as payload only; versions go applying -> applied -> superseded', async () => {
    const t = (await trunk({ name: 'reg-one', authMode: 'register', username: 'carrieruser', password: 'CarrierPass99', matchCidrs: ['203.0.113.0/28'] }).expect(201)).body.trunk;
    await auth(a().post(`${P}/sip/dids`)).send({ number: '+911140000001', trunkId: t.id }).expect(201);
    const e = await endpoint({ outboundTrunkId: t.id, outboundDid: '+911140000001', allowedPrefixes: ['+91'] }).expect(201);
    await auth(a().put(`${P}/sip/client-networks`)).send({ cidrs: ['10.1.0.0/16'] }).expect(200);

    const prev = await auth(a().get(`${P}/sip/config/preview`)).expect(200);
    expect(prev.body).toMatchObject({ revision: 1, pendingChanges: true, firewallCidrs: ['203.0.113.0/28', '203.0.113.10', '10.1.0.0/16'] });
    expect(prev.body.pjsip).toContain('<redacted>');
    expect(JSON.stringify(prev.body)).not.toContain('CarrierPass99');
    expect(JSON.stringify(prev.body)).not.toContain(e.body.password);
    expect(prev.body.dialplan).toContain('[bz-in-reg-one]');

    const started = await auth(a().post(`${P}/sip/config/apply`)).expect(202);
    expect(started.body).toMatchObject({ revision: 1, job: { op: 'asterisk.apply', status: 'queued', params: { revision: 1 } } });
    expect(JSON.stringify(started.body)).not.toContain('CarrierPass99');
    const job = await ctx.jobs.waitFor(started.body.job.id);
    expect(job.status).toBe('succeeded');
    // The payload went to the agent (hash-verified) but is in neither the job nor the audit log nor the version.
    const out = job.output.map((l) => l.l);
    expect(out).toEqual(expect.arrayContaining([expect.stringMatching(/^pjsip sha256=\w+ matches=true$/), expect.stringMatching(/^dialplan sha256=\w+ matches=true$/)]));
    expect(out).toContain('plaintext-credentials-in-stdin=true'); // carrier password in the real file only
    const all = JSON.stringify([await db.col('privileged_jobs').find().toArray(), await db.col('audit_logs').find().toArray(), await db.col('config_versions').find().toArray()]);
    expect(all).not.toContain('CarrierPass99');
    expect(all).not.toMatch(/password = (?!<redacted>)/);
    expect(job.params).not.toHaveProperty('pjsip');
    expect(Object.keys(job.params).sort()).toEqual(['firewallCidrs', 'revision', 'sha256']);

    let ov = (await auth(a().get(`${P}/sip/overview`)).expect(200)).body;
    expect(ov.config).toMatchObject({ appliedRevision: 1, pendingChanges: false, lastVersion: { revision: 1, status: 'applied', jobId: job._id } });
    expect((await db.col('server_settings').findOne({ _id: 'sip.applied_revision' as never }))?.value).toBe(1);

    // a change creates pending changes; no-op edits do not
    await auth(a().patch(`${P}/sip/endpoints/${e.body.endpoint.id}`)).send({ displayName: 'Alice' }).expect(200);
    expect((await auth(a().get(`${P}/sip/overview`))).body.config.pendingChanges).toBe(false);
    await auth(a().patch(`${P}/sip/endpoints/${e.body.endpoint.id}`)).send({ displayName: 'Alice Two' }).expect(200);
    expect((await auth(a().get(`${P}/sip/overview`))).body.config.pendingChanges).toBe(true);

    const second = await auth(a().post(`${P}/sip/config/apply`)).expect(202);
    expect(second.body.revision).toBe(2);
    await ctx.jobs.waitFor(second.body.job.id);
    const versions = (await auth(a().get(`${P}/sip/config/versions`)).expect(200)).body.versions;
    expect(versions.map((v: { revision: number; status: string }) => [v.revision, v.status])).toEqual([
      [2, 'applied'],
      [1, 'superseded'],
    ]);
    expect(versions[0]).toMatchObject({ createdBy: expect.any(String), jobId: second.body.job.id });
    ov = (await auth(a().get(`${P}/sip/overview`)).expect(200)).body;
    expect(ov.config).toMatchObject({ appliedRevision: 2, pendingChanges: false });
  });

  it('a failed apply marks the version failed and keeps the previously applied one', async () => {
    await trunk().expect(201);
    const first = await auth(a().post(`${P}/sip/config/apply`)).expect(202);
    expect((await ctx.jobs.waitFor(first.body.job.id)).status).toBe('succeeded');
    await auth(a().put(`${P}/sip/client-networks`)).send({ cidrs: ['198.51.100.99'] }).expect(200); // the fake helper refuses this one
    const bad = await auth(a().post(`${P}/sip/config/apply`)).expect(202);
    const job = await ctx.jobs.waitFor(bad.body.job.id);
    expect(job.status).toBe('failed');
    const versions = (await auth(a().get(`${P}/sip/config/versions`)).expect(200)).body.versions;
    expect(versions.map((v: { revision: number; status: string }) => [v.revision, v.status])).toEqual([
      [2, 'failed'],
      [1, 'applied'],
    ]);
    expect((await auth(a().get(`${P}/sip/overview`))).body.config).toMatchObject({ appliedRevision: 1, pendingChanges: true });
    // the next apply reuses the revision number after the failed one
    await auth(a().put(`${P}/sip/client-networks`)).send({ cidrs: [] }).expect(200);
    const retry = await auth(a().post(`${P}/sip/config/apply`)).expect(202);
    expect(retry.body.revision).toBe(3);
    await ctx.jobs.waitFor(retry.body.job.id);
  });

  it('apply while another job runs is refused with 409 and leaves no version behind', async () => {
    await trunk().expect(201);
    await db.col('privileged_jobs').insertOne({ _id: randomUUID(), op: 'tls.status', params: {}, status: 'running', requested_by: 'x', created_at: now, output: [], active_lock: true } as never);
    const r = await auth(a().post(`${P}/sip/config/apply`)).expect(409);
    expect(r.body.error.code).toBe('busy');
    expect(await db.col('config_versions').countDocuments()).toBe(0);
  });

  it('versions left "applying" by an interrupted job are failed when read', async () => {
    await trunk().expect(201);
    const job = await ctx.jobs.start('asterisk.apply', { revision: 1, sha256: { pjsip: 'a'.repeat(64), dialplan: 'b'.repeat(64) }, firewallCidrs: [] }, 'o', {}, { pjsip: 'x', dialplan: 'y' });
    await ctx.jobs.waitFor(job._id); // fails: hashes do not match the payload (agent rejects)
    await db.col('config_versions').insertOne({ _id: randomUUID(), kind: 'asterisk', revision: 1, status: 'applying', sha256: { pjsip: 'a', dialplan: 'b' }, content_sha256: 'c', files: { pjsip: '', dialplan: '' }, job_id: job._id, created_at: now, created_by: 'o' } as never);
    const v = (await auth(a().get(`${P}/sip/config/versions`)).expect(200)).body.versions;
    expect(v[0]).toMatchObject({ revision: 1, status: 'failed' });
  });

  it('live status over ARI: not configured, then real endpoint states', async () => {
    const off = await auth(a().get(`${P}/sip/status`)).expect(200);
    expect(off.body).toEqual({ reachable: false, error: 'ARI is not configured', endpoints: [] });
    ari = createServer((req, res) => {
      if (req.headers.authorization !== `Basic ${Buffer.from('ari:ari-pass').toString('base64')}`) return void res.writeHead(401).end();
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify([{ technology: 'PJSIP', resource: 'alice', state: 'online', channel_ids: ['c1', 'c2'] }, { technology: 'PJSIP', resource: 'bob', state: 'offline', channel_ids: [] }]));
    });
    await new Promise<void>((r) => ari!.listen(0, '127.0.0.1', r));
    const port = (ari.address() as { port: number }).port;
    writeFileSync(envFile, `ARI_URL=http://127.0.0.1:${port}/ari\nARI_USER=ari\nARI_PASSWORD=ari-pass\n`);
    const live = await auth(a().get(`${P}/sip/status`)).expect(200);
    expect(live.body).toEqual({
      reachable: true,
      endpoints: [
        { resource: 'alice', state: 'online', channelCount: 2 },
        { resource: 'bob', state: 'offline', channelCount: 0 },
      ],
    });
    const insp = await auth(a().post(`${P}/sip/status/inspect`)).expect(202);
    expect(insp.body.job).toMatchObject({ op: 'asterisk.status' });
    await ctx.jobs.waitFor(insp.body.job.id);
  });
});
