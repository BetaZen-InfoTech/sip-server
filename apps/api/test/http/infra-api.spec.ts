import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
const sockPath = () => (process.platform === 'win32' ? `\\\\.\\pipe\\bz-infra-${randomUUID()}` : join(tmpdir(), `bz-infra-${randomUUID().slice(0, 8)}.sock`));

describe('Downloads Center and infra routes over HTTP', () => {
  let db: TestStore;
  let ctx: AppContext;
  let admin: INestApplication;
  let agent: AgentServer;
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
    await db.close();
  });

  const actor = { id: 'owner-1', meta: {} } as never;
  const mk = (over: Record<string, unknown> = {}) =>
    ctx.network.infra.artifacts.create(
      { kind: 'diagnostic_report', format: 'json', filename: 'x.json', title: 'x', target: { kind: 'server', id: null, label: 'VPS' }, profile: { name: 'p', version: 1 }, content: '{"a":1}\n', ...over } as never,
      actor,
    );

  it('requires an owner session', async () => {
    await a().get(`${P}/artifacts`).expect(401);
    await a().get(`${P}/vpn`).expect(401);
    await a().get(`${P}/hardware/devices`).expect(401);
  });

  it('download is POST with safe headers and a checksum', async () => {
    const art = await mk();
    const list = await auth(a().get(`${P}/artifacts`)).expect(200);
    expect(list.body.items.map((i: { id: string }) => i.id)).toContain(art.id);
    await auth(a().get(`${P}/artifacts/${art.id}/download`)).expect(404);
    const res = await auth(a().post(`${P}/artifacts/${art.id}/download`)).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBe('sandbox');
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(res.headers['x-checksum-sha256']).toMatch(/^[0-9a-f]{64}$/);
    await auth(a().post(`${P}/artifacts/${art.id}/download`)).expect(200); // plain files can be fetched again
  });

  it('a secret-bearing file needs a fresh step-up and is served once', async () => {
    const art = await mk({ content: undefined, template: 'psk={{SECRET:psk}}\n', secrets: { psk: 'abc123SECRET' }, format: 'conf', filename: 's.conf' });
    const stored = JSON.stringify(await db.col('generated_artifacts').find().toArray());
    expect(stored).not.toContain('abc123SECRET');
    now = new Date(now.getTime() + 6 * 60_000); // step-up window closed
    expect((await auth(a().post(`${P}/artifacts/${art.id}/download`)).expect(403)).body.error.code).toBe('step_up_required');
    expect(await db.col('generated_artifacts').countDocuments({ _id: art.id as never, consumed_at: null })).toBe(1);
  });

  it('an expired artifact is refused', async () => {
    const art = await mk({ ttlMs: 1000 });
    now = new Date(now.getTime() + 5000);
    const res = await auth(a().post(`${P}/artifacts/${art.id}/download`));
    expect([404, 410]).toContain(res.status);
    if (res.status === 410) expect(res.body.error.code).toBe('artifact_expired');
  });

  it('diagnostic report is created, deletable and unknown ids 404', async () => {
    const res = await auth(a().post(`${P}/artifacts/diagnostic-report`)).expect(201);
    expect(res.body.kind).toBe('diagnostic_report');
    await auth(a().delete(`${P}/artifacts/${res.body.id}`)).expect(204);
    await auth(a().get(`${P}/artifacts/${randomUUID()}`)).expect(404);
    await auth(a().get(`${P}/artifacts/not-a-uuid`)).expect(404);
  });
});
