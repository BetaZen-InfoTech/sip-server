import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createAppContext, type AppContext } from '../../src/app-context';
import { loadConfig } from '../../src/config';
import { createAdminApp } from '../../src/http/admin-app';
import { generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { totpAt } from '../../src/security/totp';
import { createTestStore, type TestStore } from '../support/mongo-db';

const P = '/admin/v1';

describe('webhook events, delivery log, replay and secret rotation over the admin API', () => {
  let db: TestStore;
  let ctx: AppContext;
  let admin: INestApplication;
  let offsetMs = 0;
  let session = '';
  let csrf = '';
  const now = () => new Date(Date.now() + offsetMs);
  const a = () => request(admin.getHttpServer());
  const auth = (r: request.Test) => r.set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).set('X-CSRF-Token', csrf);
  const until = async <T>(fn: () => Promise<T | false | null>, ms = 8000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error('condition not met in time');
      await new Promise((r) => setTimeout(r, 30));
    }
  };

  beforeEach(async () => {
    db = await createTestStore();
    offsetMs = 0;
    const config = loadConfig({ NODE_ENV: 'test', MONGODB_URI: 'mongodb://unused', BETAZEN_TLS_CERT_FILE: '/nonexistent/server.crt' });
    ctx = await createAppContext(config, {
      store: db,
      keyring: parseKeyring(generateKeyringJson()),
      now,
      agentSocket: process.platform === 'win32' ? '\\\\.\\pipe\\bz-no-agent' : '/nonexistent/agent.sock',
      events: { pollMs: 40, backoffBaseMs: 20, backoffCapMs: 40, maxAttempts: 2, random: () => 0.5 },
    });
    admin = await createAdminApp(ctx, { logger: false, authRatePerMinute: 1000 });
    const { token } = await ctx.auth.issueConsoleToken('enrollment');
    const begun = await a().post(`${P}/enrollment/begin`).send({ token }).expect(200);
    offsetMs += 31_000;
    const done = await a()
      .post(`${P}/enrollment/complete`)
      .send({ token, email: 'owner@example.com', password: 'Correct-Horse-Battery-Staple-42', totpCode: totpAt(begun.body.totpSecret, now()) })
      .expect(200);
    for (const raw of done.headers['set-cookie'] as unknown as string[]) {
      const [pair] = raw.split(';');
      const [k, v] = [pair!.slice(0, pair!.indexOf('=')), decodeURIComponent(pair!.slice(pair!.indexOf('=') + 1))];
      if (k === '__Host-bz_session') session = v;
      if (k === '__Host-bz_csrf') csrf = v;
    }
  });
  afterEach(async () => {
    await ctx.events.worker.stop();
    await admin.close();
    await db.close();
  });

  async function appWithHook() {
    const app = await auth(a().post(`${P}/applications`)).send({ name: 'Custom hooks', kind: 'custom', mapping: {} }).expect(201);
    const hook = await auth(a().post(`${P}/applications/${app.body.id}/webhooks`)).send({ url: 'https://hooks.example.invalid/x', events: ['call.incoming'] }).expect(201);
    return { appId: app.body.id as string, hookId: hook.body.id as string, secret: hook.body.signingSecret as string };
  }

  it('requires an owner session', async () => {
    await a().get(`${P}/events/status`).expect(401);
    await a().get(`${P}/applications/00000000-0000-4000-8000-000000000000/events`).expect(401);
    await a().post(`${P}/applications/00000000-0000-4000-8000-000000000000/dispatches/00000000-0000-4000-8000-000000000001/replay`).expect(401);
  });

  it('a failing test send is logged, retried, becomes dead, and can be replayed', async () => {
    const { appId, hookId } = await appWithHook();
    const sent = await auth(a().post(`${P}/applications/${appId}/webhooks/${hookId}/test`)).expect(200);
    expect(sent.body).toMatchObject({ event: 'webhook.test', status: 'failed', attempt: 1 });
    expect(sent.body.dispatchId).toMatch(/^[0-9a-f-]{36}$/);

    const list1 = await auth(a().get(`${P}/applications/${appId}/dispatches`)).expect(200);
    expect(list1.body.dispatches).toHaveLength(1);
    expect(list1.body.dispatches[0]).toMatchObject({ id: sent.body.dispatchId, event: 'webhook.test', state: 'retrying', attempts: 1, maxAttempts: 2, endpointId: hookId });
    expect(list1.body.dispatches[0].nextAttemptAt).not.toBeNull();

    ctx.events.worker.start();
    await until(async () => (await db.col('webhook_dispatches').findOne({ _id: sent.body.dispatchId }))?.state === 'dead');
    const detail = await auth(a().get(`${P}/applications/${appId}/dispatches/${sent.body.dispatchId}`)).expect(200);
    expect(detail.body).toMatchObject({ state: 'dead', deadReason: 'max_attempts', attempts: 2, nextAttemptAt: null });
    expect(detail.body.attemptLog.map((x: { attempt: number }) => x.attempt)).toEqual([1, 2]);
    expect(detail.body.attemptLog[0]).toMatchObject({ status: 'failed', signedWith: 'current' });
    expect(detail.body.envelope).toMatchObject({ event: 'webhook.test', applicationId: appId, sequence: 1, data: { synthetic: true } });

    const deliveries = await auth(a().get(`${P}/applications/${appId}/webhooks/${hookId}/deliveries`)).expect(200);
    expect(deliveries.body.deliveries[0]).toMatchObject({ dispatchId: sent.body.dispatchId, attempt: 2 });
    const hooks = await auth(a().get(`${P}/applications/${appId}`)).expect(200);
    expect(hooks.body.webhooks[0]).toMatchObject({ consecutiveFailures: 2, previousSecretValidUntil: null });

    const dead = await auth(a().get(`${P}/applications/${appId}/dispatches?state=dead`)).expect(200);
    expect(dead.body.dispatches).toHaveLength(1);
    expect((await auth(a().get(`${P}/applications/${appId}/dispatches?state=delivered`)).expect(200)).body.dispatches).toHaveLength(0);

    await ctx.events.worker.stop();
    const replay = await auth(a().post(`${P}/applications/${appId}/dispatches/${sent.body.dispatchId}/replay`)).expect(200);
    expect(replay.body).toMatchObject({ state: 'pending', attempts: 0, replays: 1 });
    // A pending delivery cannot be replayed again.
    await auth(a().post(`${P}/applications/${appId}/dispatches/${sent.body.dispatchId}/replay`)).expect(409);
    expect(await db.col('audit_logs').countDocuments({ action: 'webhook.dispatch_replayed' })).toBe(1);

    await db.col('webhook_dispatches').updateOne({ _id: sent.body.dispatchId }, { $set: { state: 'dead', dead_reason: 'max_attempts' } });
    const bulk = await auth(a().post(`${P}/applications/${appId}/webhooks/${hookId}/replay-dead`)).send({}).expect(200);
    expect(bulk.body).toEqual({ replayed: 1, limit: 1000 });
    expect(await db.col('audit_logs').findOne({ action: 'webhook.dead_replayed' })).toMatchObject({ details: { appId, count: 1 } });
    await auth(a().post(`${P}/applications/${appId}/webhooks/${hookId}/replay-dead`)).send({ since: 'yesterday' }).expect(422);
  });

  it('lists the published events (newest first, paged) and reports worker and stream status', async () => {
    const { appId } = await appWithHook();
    for (let i = 0; i < 3; i++) await ctx.events.bus.publish({ appId, tenantId: null, type: 'call.incoming', data: { i } });
    const page1 = await auth(a().get(`${P}/applications/${appId}/events?limit=2`)).expect(200);
    expect(page1.body.events.map((e: { sequence: number }) => e.sequence)).toEqual([3, 2]);
    expect(page1.body.events[0].envelope).toMatchObject({ event: 'call.incoming', sequence: 3 });
    const page2 = await auth(a().get(`${P}/applications/${appId}/events?limit=2&cursor=${page1.body.nextCursor}`)).expect(200);
    expect(page2.body.events.map((e: { sequence: number }) => e.sequence)).toEqual([1]);
    expect(page2.body.nextCursor).toBeNull();
    await auth(a().get(`${P}/applications/${appId}/events?type=call.incoming`)).expect(200);
    await auth(a().get(`${P}/applications/${appId}/events?limit=0`)).expect(422);

    const status = await auth(a().get(`${P}/events/status`)).expect(200);
    expect(status.body.worker).toMatchObject({ running: false, pending: 3 });
    expect(status.body.streams).toEqual({ connections: 0, byApp: {} });
  });

  it('is scoped to the application in the URL: another application\'s dispatches and events are 404', async () => {
    const one = await appWithHook();
    const sent = await auth(a().post(`${P}/applications/${one.appId}/webhooks/${one.hookId}/test`)).expect(200);
    const other = await auth(a().post(`${P}/applications`)).send({ name: 'Other app', kind: 'custom', mapping: {} }).expect(201);
    await auth(a().get(`${P}/applications/${other.body.id}/dispatches/${sent.body.dispatchId}`)).expect(404);
    await auth(a().post(`${P}/applications/${other.body.id}/dispatches/${sent.body.dispatchId}/replay`)).expect(404);
    await auth(a().post(`${P}/applications/${other.body.id}/webhooks/${one.hookId}/replay-dead`)).send({}).expect(404);
    expect((await auth(a().get(`${P}/applications/${other.body.id}/dispatches`)).expect(200)).body.dispatches).toEqual([]);
    expect((await auth(a().get(`${P}/applications/${other.body.id}/events`)).expect(200)).body.events).toEqual([]);
    await auth(a().get(`${P}/applications/not-a-uuid/events`)).expect(404);
  });

  it('rotates the signing secret with an overlap (step-up), shows the previous secret deadline, and ends the overlap', async () => {
    const { appId, hookId, secret } = await appWithHook();
    const rot = await auth(a().post(`${P}/applications/${appId}/webhooks/${hookId}/rotate-secret`)).send({ overlapHours: 6 }).expect(200);
    expect(rot.body.signingSecret).toMatch(/^whsec_/);
    expect(rot.body.signingSecret).not.toBe(secret);
    expect(Date.parse(rot.body.previousValidUntil)).toBeGreaterThan(Date.now() + 5.9 * 3_600_000);
    expect(rot.body.notice).toMatch(/X-BetaZen-Signature-Previous/);
    const hooks = await auth(a().get(`${P}/applications/${appId}`)).expect(200);
    expect(hooks.body.webhooks[0].previousSecretValidUntil).toBe(rot.body.previousValidUntil);
    expect(JSON.stringify(hooks.body)).not.toContain(rot.body.signingSecret);

    await auth(a().post(`${P}/applications/${appId}/webhooks/${hookId}/end-overlap`)).expect(200);
    expect((await auth(a().get(`${P}/applications/${appId}`)).expect(200)).body.webhooks[0].previousSecretValidUntil).toBeNull();

    await auth(a().post(`${P}/applications/${appId}/webhooks/${hookId}/rotate-secret`)).send({ overlapHours: 169 }).expect(422);
    // Default overlap and the old behaviour (0 = immediate).
    const def = await auth(a().post(`${P}/applications/${appId}/webhooks/${hookId}/rotate-secret`)).send({}).expect(200);
    expect(def.body.previousValidUntil).not.toBeNull();
    const zero = await auth(a().post(`${P}/applications/${appId}/webhooks/${hookId}/rotate-secret`)).send({ overlapHours: 0 }).expect(200);
    expect(zero.body.previousValidUntil).toBeNull();
    expect(zero.body.notice).toMatch(/stops working immediately/);

    // Rotation needs a fresh step-up; ending an overlap is protective and does not.
    offsetMs += 6 * 60_000;
    const refused = await auth(a().post(`${P}/applications/${appId}/webhooks/${hookId}/rotate-secret`)).send({ overlapHours: 1 }).expect(403);
    expect(refused.body.error.code).toBe('step_up_required');
    await auth(a().post(`${P}/applications/${appId}/webhooks/${hookId}/end-overlap`)).expect(200);
    const audits = await db.col('audit_logs').find({ action: { $in: ['webhook.secret_rotated', 'webhook.previous_secret_ended'] } }).toArray();
    expect(JSON.stringify(audits)).not.toMatch(/whsec_/);
  });

  it('deleting the application removes its events, dispatches and webhook secrets', async () => {
    const { appId, hookId } = await appWithHook();
    await auth(a().post(`${P}/applications/${appId}/webhooks/${hookId}/test`)).expect(200);
    expect(await db.col('event_outbox').countDocuments({ app_id: appId })).toBe(1);
    await auth(a().delete(`${P}/applications/${appId}`)).expect(200);
    expect(await db.col('event_outbox').countDocuments({ app_id: appId })).toBe(0);
    expect(await db.col('webhook_dispatches').countDocuments({ app_id: appId })).toBe(0);
    expect(await db.col('webhook_endpoints').countDocuments({ app_id: appId })).toBe(0);
  });
});
