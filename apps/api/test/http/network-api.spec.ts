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

describe('Network planning over HTTP', () => {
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

  const net = (p: string) => `${P}/network${p}`;

  it('requires an owner session and CSRF', async () => {
    await a().get(net('/allocations')).expect(401);
    await a().get(net('/settings')).expect(401);
    await request(admin.getHttpServer()).post(net('/check')).set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).send({ cidrs: ['10.1.0.0/24'] }).expect(403);
    await auth(a().get(net('/allocations'))).expect(200);
    // A mistyped filter is refused instead of silently returning every row.
    await auth(a().get(net('/allocations?statu=released'))).expect(422);
  });

  it('allocates, rejects overlaps with the standard error envelope, and releases', async () => {
    const one = await auth(a().post(net('/allocations'))).send({ purpose: 'mgmt_vpn', prefixLength: 24, label: 'mgmt' }).expect(201);
    expect(one.body.cidr).toBe('10.240.10.0/24');
    const dup = await auth(a().post(net('/allocations'))).send({ purpose: 'mgmt_vpn', cidr: '10.240.10.0/24', label: 'again' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBeDefined();
    const bad = await auth(a().post(net('/allocations'))).send({ purpose: 'nope', prefixLength: 24, label: 'x' }).expect(422);
    expect(bad.body.error.code).toBe('validation_failed');
    const list = await auth(a().get(net('/allocations'))).expect(200);
    expect(list.body.items).toHaveLength(1);
    await auth(a().delete(net('/allocations/not-a-uuid'))).expect(404);
    now = new Date(now.getTime() + 6 * 60_000);
    expect((await auth(a().delete(net(`/allocations/${one.body.id}`))).expect(403)).body.error.code).toBe('step_up_required');
  });

  it('check reports bad, special and overlapping ranges per entry', async () => {
    await auth(a().post(net('/allocations'))).send({ purpose: 'mgmt_vpn', prefixLength: 24, label: 'mgmt' }).expect(201);
    const r = await auth(a().post(net('/check'))).send({ cidrs: ['10.240.10.0/25', 'garbage', '127.0.0.0/8', '10.250.0.0/24'] }).expect(200);
    expect(r.body.results).toHaveLength(4);
    expect(r.body.results[0].findings.length).toBeGreaterThan(0);
    expect(r.body.results[1].parsed).toBeNull();
    expect(r.body.results[2].error).toMatch(/loopback/i);
    expect(r.body.results[3].findings).toEqual([]);
    await auth(a().post(net('/check'))).send({ cidrs: [] }).expect(422);
  });

  it('settings: validated, step-up protected, audited', async () => {
    const got = await auth(a().get(net('/settings'))).expect(200);
    expect(got.body).toMatchObject({ rollbackSeconds: 300 });
    await auth(a().put(net('/settings'))).send({ rollbackSeconds: 120, poolCidr: '8.8.0.0/16' }).expect(422);
    await auth(a().put(net('/settings'))).send({ rollbackSeconds: 5, poolCidr: '10.240.0.0/16' }).expect(422);
    const ok = await auth(a().put(net('/settings'))).send({ rollbackSeconds: 120, poolCidr: '10.240.0.0/16' }).expect(200);
    expect(ok.body).toEqual({ rollbackSeconds: 120, poolCidr: '10.240.0.0/16' });
    expect(await db.col('audit_logs').countDocuments({ action: 'network.settings.updated' })).toBe(1);
    now = new Date(now.getTime() + 6 * 60_000);
    expect((await auth(a().put(net('/settings'))).send({ rollbackSeconds: 120, poolCidr: '10.240.0.0/16' }).expect(403)).body.error.code).toBe('step_up_required');
  });

  it('route lookup and ping validate their input before anything reaches the agent', async () => {
    await auth(a().post(net('/route-lookup'))).send({ ip: '1.2.3.4; reboot' }).expect(422);
    await auth(a().post(net('/route-lookup'))).send({}).expect(422);
    await auth(a().post(net('/ping'))).send({ ip: 'host.example.com' }).expect(422);
    await auth(a().post(net('/ping'))).send({ ip: '192.0.2.1', count: 99 }).expect(422);
  });

  it('admin access: apply needs step-up and a valid body; unknown changes are 404', async () => {
    await auth(a().post(net('/admin-access/preview'))).send({ mode: 'bogus', allow: [] }).expect(422);
    now = new Date(now.getTime() + 6 * 60_000);
    expect((await auth(a().post(net('/admin-access/apply'))).send({ mode: 'open', allow: [] }).expect(403)).body.error.code).toBe('step_up_required');
    await auth(a().get(net(`/changes/${randomUUID()}`))).expect(404);
    await auth(a().post(net(`/changes/${randomUUID()}/confirm`))).expect(404);
    await auth(a().get(net('/changes/nope'))).expect(404);
    const empty = await auth(a().get(net('/changes'))).expect(200);
    expect(empty.body.items).toEqual([]);
  });
});
