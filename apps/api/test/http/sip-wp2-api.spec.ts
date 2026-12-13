import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createAppContext, type AppContext } from '../../src/app-context';
import { loadConfig } from '../../src/config';
import { createAdminApp } from '../../src/http/admin-app';
import { generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { totpAt } from '../../src/security/totp';
import { createTestStore, type TestStore } from '../support/mongo-db';

const P = '/admin/v1';
const noAgent = process.platform === 'win32' ? '\\\\.\\pipe\\bz-no-agent' : '/nonexistent/agent.sock';

describe('WP2 owner routes: handoff trunk, DID import/export, DID routing, channels', () => {
  let db: TestStore;
  let ctx: AppContext;
  let admin: INestApplication;
  let now: Date;
  let session = '';
  let csrf = '';
  const a = () => request(admin.getHttpServer());
  const auth = (r: request.Test) => r.set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).set('X-CSRF-Token', csrf);

  beforeEach(async () => {
    db = await createTestStore();
    now = new Date();
    ctx = await createAppContext(loadConfig({ NODE_ENV: 'test', MONGODB_URI: 'mongodb://unused', BETAZEN_TLS_CERT_FILE: '/nonexistent/server.crt' }), { store: db, keyring: parseKeyring(generateKeyringJson()), now: () => now, agentSocket: noAgent });
    admin = await createAdminApp(ctx, { logger: false, authRatePerMinute: 1000 });
    const { token } = await ctx.auth.issueConsoleToken('enrollment');
    const begun = await a().post(`${P}/enrollment/begin`).send({ token }).expect(200);
    now = new Date(now.getTime() + 31_000);
    const done = await a().post(`${P}/enrollment/complete`).send({ token, email: 'owner@example.com', password: 'Correct-Horse-Battery-Staple-42', totpCode: totpAt(begun.body.totpSecret, now) }).expect(200);
    for (const raw of done.headers['set-cookie'] as unknown as string[]) {
      const [pair] = raw.split(';');
      const [k, v] = [pair!.slice(0, pair!.indexOf('=')), decodeURIComponent(pair!.slice(pair!.indexOf('=') + 1))];
      if (k === '__Host-bz_session') session = v;
      if (k === '__Host-bz_csrf') csrf = v;
    }
  });
  afterEach(async () => {
    await admin.close();
    await db.close();
  });

  const mkTrunk = async () => (await ctx.sip.createTrunk({ name: 'jio-main', operator: 'jio', authMode: 'ip', host: '203.0.113.10', matchCidrs: ['203.0.113.0/28'] }, 'owner-1')).trunk;

  it('every new route needs an owner session', async () => {
    await a().get(`${P}/sip/channels`).expect(401);
    await a().get(`${P}/sip/dids/export`).expect(401);
    await a().post(`${P}/sip/dids/import`).expect(401);
    await a().get(`${P}/sip/trunks/from-handoff/${randomUUID()}`).expect(401);
    await a().get(`${P}/did-routes/routing`).expect(401);
    await a().put(`${P}/did-routes/%2B911140000001/schedule`).expect(401);
  });

  it('a trunk from a handoff: preview, refusal envelope, creation (step-up) and a 404 for an unknown handoff', async () => {
    const id = randomUUID();
    const t = new Date();
    await db.col('carrier_handoffs').insertOne({
      _id: id, operator: 'airtel', label: 'airtel-hq', handoff_type: 'carrier_cloud_sip', local_vlan: null,
      carrier: { vlanTag: null, customerIp: null, prefix: null, gateway: null, sipProxy: '203.0.113.50', registrar: null, authType: 'ip', signallingCidrs: ['203.0.113.48/29'], mediaCidrs: [], dns: [], codecs: ['alaw'], dtmf: null, didRange: null, cliRules: null, channels: 12, cps: null, natPolicy: null, vpnPermission: 'unknown', contact: null, reference: null },
      carrier_reference: null, switch: null, router: null, transport_port: null, activated: false, activated_at: null, verified_at: null, last_diagnostic: null, created_at: t, updated_at: t,
    } as never);
    const prev = await auth(a().get(`${P}/sip/trunks/from-handoff/${id}`)).expect(200);
    expect(prev.body).toMatchObject({ ok: true, prefill: { host: '203.0.113.50', port: 5060, maxChannels: 12, dtmfMode: 'rfc4733' } });
    const made = await auth(a().post(`${P}/sip/trunks/from-handoff/${id}`)).send({ name: 'airtel-main' }).expect(201);
    expect(made.body.trunk).toMatchObject({ name: 'airtel-main', handoffId: id, enabled: false });
    await auth(a().post(`${P}/sip/trunks/from-handoff/${id}`)).send({ name: 'airtel-two', unknown: 1 }).expect(422);
    await auth(a().get(`${P}/sip/trunks/from-handoff/${randomUUID()}`)).expect(404);
    await auth(a().get(`${P}/sip/trunks/from-handoff/nope`)).expect(404);
    now = new Date(now.getTime() + 6 * 60_000);
    expect((await auth(a().post(`${P}/sip/trunks/from-handoff/${id}`)).send({ name: 'airtel-late' }).expect(403)).body.error.code).toBe('step_up_required');
  });

  it('DID import: a dry run needs no step-up, writing does; export returns the CSV', async () => {
    const trunk = await mkTrunk();
    const body = { trunkId: trunk.id, csv: 'number,label\n+911140000001,Main\n09876543210,Sales\n' };
    const dry = await auth(a().post(`${P}/sip/dids/import`)).send({ ...body, dryRun: true }).expect(200);
    expect(dry.body).toMatchObject({ dryRun: true, wouldCreate: 2, created: 0 });
    now = new Date(now.getTime() + 6 * 60_000);
    expect((await auth(a().post(`${P}/sip/dids/import`)).send({ ...body, dryRun: true }).expect(200)).body.dryRun).toBe(true);
    expect((await auth(a().post(`${P}/sip/dids/import`)).send(body).expect(403)).body.error.code).toBe('step_up_required');
    expect(await db.col('did_numbers').countDocuments()).toBe(0);
    // fresh step-up through the owner session
    await ctx.sip.importDids(body, 'owner-1');
    const ex = await auth(a().get(`${P}/sip/dids/export`)).expect(200);
    expect(ex.body.csv).toContain('+919876543210,jio-main,,Sales,yes');
    expect((await auth(a().get(`${P}/sip/dids/export?trunkId=not-uuid`)).expect(404)).body.error.code).toBe('not_found');
  });

  it('DID routing routes: validation 422, unknown number 404, step-up, audit, and the list', async () => {
    const trunk = await mkTrunk();
    await ctx.sip.createDid({ number: '+911140000001', trunkId: trunk.id }, 'owner-1');
    const sched = { tz: 'Asia/Kolkata', weekly: [{ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }], closedTarget: { kind: 'reject' } };
    const ok = await auth(a().put(`${P}/did-routes/%2B911140000001/schedule`)).send(sched).expect(200);
    expect(ok.body.schedule).toMatchObject({ tz: 'Asia/Kolkata', closedTarget: { kind: 'reject' } });
    expect((await auth(a().put(`${P}/did-routes/%2B911140000001/schedule`)).send({ ...sched, tz: 'Nowhere/Land' }).expect(422)).body.error.code).toBe('validation_failed');
    await auth(a().put(`${P}/did-routes/%2B919999999999/fallback`)).send({ onBusy: { kind: 'reject' } }).expect(404);
    await auth(a().put(`${P}/did-routes/%2B911140000001/fallback`)).send({ afterSec: 30, onNoAnswer: { kind: 'reject' } }).expect(200);
    const list = await auth(a().get(`${P}/did-routes/routing`)).expect(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ did: '+911140000001', fallback: { afterSec: 30 } });
    expect(await db.col('audit_logs').countDocuments({ action: { $in: ['sip.did.schedule_set', 'sip.did.fallback_set'] } })).toBe(2);
    await auth(a().delete(`${P}/did-routes/%2B911140000001/fallback`)).expect(200);
    now = new Date(now.getTime() + 6 * 60_000);
    expect((await auth(a().put(`${P}/did-routes/%2B911140000001/schedule`)).send(sched).expect(403)).body.error.code).toBe('step_up_required');
  });

  it('channels: lists every trunk with its limits', async () => {
    await mkTrunk();
    const r = await auth(a().get(`${P}/sip/channels`)).expect(200);
    expect(r.body.trunks).toEqual([expect.objectContaining({ name: 'jio-main', inUse: 0, limit: 10, cps: expect.objectContaining({ own: false }) })]);
    expect(r.body.global).toMatchObject({ inUse: 0, max: 100 });
  });
});
