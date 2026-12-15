import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createAppContext, type AppContext } from '../../src/app-context';
import { SCOPE_NAMES } from '../../src/apps/catalog';
import { loadConfig } from '../../src/config';
import { createAdminApp } from '../../src/http/admin-app';
import { hashDocsPassword, verifyDocsPassword } from '../../src/bizenly/admin-views';
import { generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { totpAt } from '../../src/security/totp';
import { createTestStore, type TestStore } from '../support/mongo-db';

/**
 * Owner admin API of the Bizenly integration (/admin/v1/bizenly/:appId/...): session, step-up, eligibility, real data
 * in every list, package without secrets, audit rows.
 */

const P = '/admin/v1/bizenly';
const OWNER = { type: 'owner' as const, id: 'owner-1' };
const MAPPING = { bizenlyApplicationId: 'bz-admin', agencies: [{ agencyId: 'ag-A', workstationIds: ['wsA1', 'wsA2'] }] };

describe('Bizenly owner admin API', () => {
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
    ctx = await createAppContext(loadConfig({ NODE_ENV: 'test', MONGODB_URI: 'mongodb://unused', BETAZEN_TLS_CERT_FILE: '/nonexistent/server.crt' }), {
      store: db,
      keyring: parseKeyring(generateKeyringJson()),
      now: () => now,
      agentSocket: process.platform === 'win32' ? '\\\\.\\pipe\\bz-no-agent' : '/nonexistent/agent.sock',
    });
    admin = await createAdminApp(ctx, { logger: false, authRatePerMinute: 1000 });
    const { token } = await ctx.auth.issueConsoleToken('enrollment');
    const begun = await a().post('/admin/v1/enrollment/begin').send({ token }).expect(200);
    now = new Date(now.getTime() + 31_000);
    const done = await a()
      .post('/admin/v1/enrollment/complete')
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
    ctx.provisioning.stop();
    await admin.close();
    await db.close();
  });

  async function bizenly(name = 'Bizenly admin', mapping: Record<string, unknown> = MAPPING) {
    const app = await ctx.apps.create({ name, kind: 'bizenly', mapping, scopes: [...SCOPE_NAMES] }, 'owner-1');
    await ctx.tenancy.importFromMapping(app, OWNER);
    return app;
  }

  async function trunk() {
    return (await ctx.sip.createTrunk({ name: `jio-${randomUUID().slice(0, 6)}`, operator: 'jio', authMode: 'ip', host: '203.0.113.10', matchCidrs: ['203.0.113.0/28'], maxChannels: 5 }, 'owner-1')).trunk.id as string;
  }

  /** A DID created through the SIP service, then given the 0018 lifecycle fields the way the migration backfill does. */
  async function did(number: string, trunkId: string, fields: Record<string, unknown> = {}) {
    await ctx.sip.createDid({ number, trunkId }, 'owner-1');
    const didId = randomUUID();
    await db.col('did_numbers').updateOne({ _id: number } as never, {
      $set: {
        did_id: didId,
        provider_status: 'active',
        provider_status_source: 'migration',
        allocation_status: 'available',
        operational_status: 'unknown',
        country: 'IN',
        region: 'Delhi',
        number_type: 'geographic',
        capabilities: { inbound: true, outbound: true, caller_id: true },
        sharing: 'dedicated',
        offered_app_ids: [],
        version: 1,
        ...fields,
      },
    } as never);
    return didId;
  }

  async function assign(appId: string, number: string, tenantId: string | null, wsId: string | null = null) {
    const t = new Date();
    await db.col('did_allocations').insertOne({ _id: number, app_id: appId, tenant_id: tenantId, note: '', allocated_at: t, allocated_by: 'owner-1' } as never);
    await db.col('did_numbers').updateOne({ _id: number } as never, { $set: { allocation_status: 'assigned' } } as never);
    await db.col('did_assignment_history').insertOne({ _id: randomUUID(), did: number, did_id: null, app_id: appId, tenant_id: tenantId, workstation_id: wsId, agency_id: 'ag-A', started_at: t, started_by: OWNER, ended_at: null, ended_by: null, end_reason: null, release_job_id: null, replaces: null, replaced_by: null, billing_reconciled_at: null, source: 'lifecycle' } as never);
  }

  async function actions(): Promise<string[]> {
    return (await db.col<{ action: string }>('audit_logs').find({}).toArray()).map((r) => r.action);
  }

  // ------------------------------------------------------------------ session, step-up, eligibility

  it('every route needs the owner session and mutations need CSRF', async () => {
    const app = await bizenly();
    for (const p of ['overview', 'setup', 'entitlements', 'agencies', 'workstations', 'voice-accounts', 'dids', 'dids/summary', 'channels', 'sip-endpoints', 'whatsapp-sip', 'live-calls', 'usage', 'sync', 'sync/logs', 'api-logs', 'webhooks', 'webhook-logs', 'operations', 'docs', 'docs/access', 'package', 'package.zip', 'prompt']) {
      await a().get(`${P}/${app._id}/${p}`).expect(401);
    }
    await a().put(`${P}/${app._id}/entitlements`).send({}).expect(401);
    await a().post(`${P}/${app._id}/dids/assign`).send({}).expect(401);
    // session but no CSRF header
    await a().put(`${P}/${app._id}/entitlements`).set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).send({ maxDids: 1 }).expect(403);
  });

  it('refuses an application that is not a Bizenly application, an unknown id and a malformed id', async () => {
    const custom = await ctx.apps.create({ name: 'Custom app', kind: 'custom', mapping: {}, scopes: [...SCOPE_NAMES] }, 'owner-1');
    for (const p of ['overview', 'workstations', 'dids', 'channels', 'docs', 'package.zip']) {
      const r = await auth(a().get(`${P}/${custom._id}/${p}`)).expect(422);
      expect(r.body.error.code).toBe('app_not_eligible');
    }
    await auth(a().get(`${P}/11111111-1111-4111-8111-111111111111/overview`)).expect(404);
    await auth(a().get(`${P}/not-a-uuid/overview`)).expect(404);
  });

  it('step-up: critical writes need a fresh step-up, reads and protective actions do not', async () => {
    const app = await bizenly();
    const t = await trunk();
    const number = '+911140000101';
    await did(number, t);
    now = new Date(now.getTime() + 6 * 60_000);
    const denied = async (r: request.Test) => expect((await r.expect(403)).body.error.code).toBe('step_up_required');
    const base = `${P}/${app._id}`;
    await denied(auth(a().put(`${base}/entitlements`)).send({ maxDids: 5 }));
    await denied(auth(a().post(`${base}/workstations`)).send({ workstationId: 'wsNew', agencyId: 'ag-A' }));
    await denied(auth(a().post(`${base}/workstations/wsA1/reactivate`)).send({}));
    await denied(auth(a().post(`${base}/workstations/wsA1/decommission`)).send({}));
    await denied(auth(a().post(`${base}/setup/activate`)).send({}));
    await denied(auth(a().post(`${base}/dids/assign`)).send({ number }));
    await denied(auth(a().post(`${base}/dids/${number}/release`)).send({}));
    await denied(auth(a().post(`${base}/dids/${number}/force-available`)).send({ confirm: true }));
    await denied(auth(a().post(`${base}/dids/${number}/retire`)).send({ confirm: true }));
    await denied(auth(a().post(`${base}/dids/${number}/maintenance`)).send({ on: true }));
    for (const act of ['retry', 'force', 'cancel']) await denied(auth(a().post(`${base}/dids/${number}/release/${act}`)).send({}));
    await denied(auth(a().put(`${base}/docs/access`)).send({ mode: 'basic' }));
    await denied(auth(a().patch(`${base}/dids/${number}`)).send({ providerStatus: 'suspended' }));
    // reads and protective actions stay available
    await auth(a().get(`${base}/overview`)).expect(200);
    await auth(a().get(`${base}/dids`)).expect(200);
    await auth(a().post(`${base}/setup/suspend`)).expect(200);
  });

  // ------------------------------------------------------------------ overview and setup

  it('overview reports real counts, URLs from the active API host and the 14 bootstrap steps', async () => {
    const app = await bizenly();
    const base = `${P}/${app._id}`;
    let o = (await auth(a().get(`${base}/overview`)).expect(200)).body;
    expect(o.application).toMatchObject({ id: app._id, kind: 'bizenly', status: app.status });
    expect(o.urls).toMatchObject({ apiHost: null, apiBaseUrl: null, docsUrl: null });
    expect(o.steps).toHaveLength(14);
    expect(o.steps.find((s: { key: string }) => s.key === 'api_base_url').state).toBe('blocked');
    expect(o.steps.find((s: { key: string }) => s.key === 'credentials').state).toBe('pending');
    expect(o.versions).toMatchObject({ integrationVersion: '2026-12-01', supportedIntegrationVersions: ['2026-12-01'] });
    expect(o.counts.workstations.total).toBeGreaterThanOrEqual(0);

    await db.col('server_settings').insertOne({ _id: 'domains.active', value: { adminHost: 'sip-admin.betazeninfotech.com', apiHost: 'sip-api.betazeninfotech.com' }, updated_at: new Date(), updated_by: 'test' } as never);
    await ctx.apps.createCredential(app._id, 'bizenly', 'owner-1');
    o = (await auth(a().get(`${base}/overview`)).expect(200)).body;
    expect(o.urls).toMatchObject({ apiBaseUrl: 'https://sip-api.betazeninfotech.com/v1', docsUrl: 'https://sip-api.betazeninfotech.com/docs/bizenly', tokenUrl: 'https://sip-api.betazeninfotech.com/v1/auth/token' });
    expect(o.steps.find((s: { key: string }) => s.key === 'credentials').state).toBe('done');
    expect(o.steps.find((s: { key: string }) => s.key === 'docs_url').state).toBe('done');
    // nothing was invented: steps that need Bizenly's own calls stay pending
    expect(o.steps.find((s: { key: string }) => s.key === 'webhook_verified' || s.key === 'delivery_ack').state).toBe('pending');
    expect(o.steps.find((s: { key: string }) => s.key === 'sync_resources').state).toBe('pending');
    expect(o.counts.credentials.active).toBe(1);
    expect(JSON.stringify(o)).not.toMatch(/bzs_/);

    const setup = (await auth(a().get(`${base}/setup`)).expect(200)).body;
    expect(setup.template.values.clientSecret).toBe('<CLIENT_SECRET>');
    expect(setup.steps).toHaveLength(14);
  });

  it('setup actions: verification without a webhook is refused, suspend works and is audited', async () => {
    const app = await bizenly();
    const base = `${P}/${app._id}`;
    const r = await auth(a().post(`${base}/setup/verify-webhook`)).send({}).expect(409);
    expect(r.body.error.code).toBe('invalid_state');
    await auth(a().post(`${base}/setup/verify-webhook`)).send({ webhookId: 'nope' }).expect(422);
    await ctx.apps.createCredential(app._id, 'c', 'owner-1');
    await ctx.apps.setStatus(app._id, 'active', 'owner-1');
    const s = (await auth(a().post(`${base}/setup/suspend`)).expect(200)).body;
    expect(s.status).toBe('disabled');
    expect((await ctx.apps.get(app._id)).status).toBe('disabled');
    expect(await actions()).toEqual(expect.arrayContaining([expect.stringMatching(/application\.disabled/)]));
  });

  it('entitlements: defaults, validation, step-up write, audit and a view that matches', async () => {
    const app = await bizenly();
    const base = `${P}/${app._id}/entitlements`;
    const d = (await auth(a().get(base)).expect(200)).body;
    expect(d).toMatchObject({ applicationId: app._id, workstationManagement: 'owner', didSelfService: false, channelsTotal: 0, version: 0 });
    await auth(a().put(base)).send({ maxDids: -1 }).expect(422);
    await auth(a().put(base)).send({ unknownField: 1 }).expect(422);
    const put = (await auth(a().put(base)).send({ maxDids: 25, didSelfService: true, channelsTotal: 8, webhookAllowedHosts: ['hooks.example.com'], expectedVersion: 0 }).expect(200)).body;
    expect(put).toMatchObject({ maxDids: 25, didSelfService: true, channelsTotal: 8, webhookAllowedHosts: ['hooks.example.com'], version: 1 });
    expect((await auth(a().get(base)).expect(200)).body.version).toBe(1);
    const stale = await auth(a().put(base)).send({ maxDids: 1, expectedVersion: 0 }).expect(409);
    expect(stale.body.error.code).toBe('version_conflict');
    expect((await actions()).some((x) => /entitlement/i.test(x))).toBe(true);
  });

  // ------------------------------------------------------------------ agencies, workstations, voice accounts

  it('lists agencies and workstations, shows details, updates, suspends and reactivates through the services', async () => {
    const app = await bizenly();
    const other = await bizenly('Other Bizenly', { bizenlyApplicationId: 'bz-other', agencies: [{ agencyId: 'ag-Z', workstationIds: ['wsZ1'] }] });
    const base = `${P}/${app._id}`;
    const list = (await auth(a().get(`${base}/workstations`)).expect(200)).body;
    expect(list.items.map((w: { workstationId: string }) => w.workstationId).sort()).toEqual(['wsA1', 'wsA2']);
    expect(list.items[0]).toMatchObject({ agencyId: 'ag-A', status: 'active' });
    expect((await auth(a().get(`${base}/workstations?status=suspended`)).expect(200)).body.items).toEqual([]);
    expect((await auth(a().get(`${base}/agencies`)).expect(200)).body.items.map((x: { agencyId: string }) => x.agencyId)).toEqual(['ag-A']);

    const one = (await auth(a().get(`${base}/workstations/wsA1`)).expect(200)).body;
    expect(one).toMatchObject({ workstationId: 'wsA1', status: 'active', version: expect.any(Number) });
    const detail = (await auth(a().get(`${base}/workstations/wsA1/detail`)).expect(200)).body;
    expect(detail.workstation.workstationId).toBe('wsA1');
    expect(Array.isArray(detail.voiceAccounts)).toBe(true);

    await auth(a().get(`${base}/workstations/wsZ1`)).expect(404); // another application's workstation
    await auth(a().get(`${P}/${other._id}/workstations/wsA1`)).expect(404);

    const patched = (await auth(a().patch(`${base}/workstations/wsA1`)).send({ displayName: 'Delhi desk', expectedVersion: one.version }).expect(200)).body;
    expect(patched).toMatchObject({ displayName: 'Delhi desk', version: one.version + 1 });
    const conflict = await auth(a().patch(`${base}/workstations/wsA1`)).send({ displayName: 'x', expectedVersion: one.version }).expect(409);
    expect(conflict.body.error.code).toBe('version_conflict');

    const suspended = (await auth(a().post(`${base}/workstations/wsA1/suspend`)).send({ reason: 'billing' }).expect(200)).body;
    expect(suspended.status).toBe('suspended');
    expect((await auth(a().get(`${base}/workstations?status=suspended`)).expect(200)).body.items).toHaveLength(1);
    const back = (await auth(a().post(`${base}/workstations/wsA1/reactivate`)).send({}).expect(200)).body;
    expect(back.status).toBe('active');
    const acts = await actions();
    expect(acts.filter((x) => /workstation/i.test(x)).length).toBeGreaterThanOrEqual(2);
  });

  it('voice accounts and SIP endpoints are listed per workstation with the live registration state unknown when the runtime is unreachable', async () => {
    const app = await bizenly();
    await ctx.policies.put(app._id, { maxVoiceAccounts: 5, maxConcurrentCalls: 3, callsPerMinute: 30, requestsPerMinute: 600, allowOutbound: false, allowedPrefixes: ['+91'], extensionRange: { from: 3000, to: 3099 } }, 'owner-1');
    const tenant = (await ctx.tenancy.listTenants(app)).find((x) => x.externalRef === 'wsA1')!;
    const va = await ctx.tenancy.createVoiceAccount(app, { tenantId: tenant.id, displayName: 'Agent One' }, OWNER);
    const base = `${P}/${app._id}`;
    const all = (await auth(a().get(`${base}/voice-accounts`)).expect(200)).body;
    expect(all.items).toHaveLength(1);
    expect(all.items[0]).toMatchObject({ id: va.voiceAccount.id, workstationId: 'wsA1' });
    expect((await auth(a().get(`${base}/voice-accounts?workstationId=wsA2`)).expect(200)).body.items).toEqual([]);
    expect((await auth(a().get(`${base}/workstations/wsA1/voice-accounts`)).expect(200)).body.items).toHaveLength(1);
    const sip = (await auth(a().get(`${base}/sip-endpoints`)).expect(200)).body;
    expect(sip.items).toHaveLength(1);
    expect(sip.registrationAvailable).toBe(false);
    expect(sip.items[0].registered).toBeNull();
    expect(JSON.stringify(sip)).not.toContain(va.sip.password);
  });

  // ------------------------------------------------------------------ DIDs

  it('DID inventory: filters, search, sorting, pagination, assignments, history, CSV export', async () => {
    const app = await bizenly();
    const base = `${P}/${app._id}`;
    const t = await trunk();
    const tenant = (await ctx.tenancy.listTenants(app)).find((x) => x.externalRef === 'wsA1')!;
    await did('+911140000201', t);
    await did('+911140000202', t, { region: 'Mumbai' });
    await did('+911140000203', t, { region: 'Mumbai', offered_app_ids: [app._id] });
    await assign(app._id, '+911140000201', tenant.id, 'wsA1');
    await db.col('did_numbers').updateOne({ _id: '+911140000203' } as never, { $set: { label: '=HYPERLINK("x")' } } as never);

    const all = (await auth(a().get(`${base}/dids`)).expect(200)).body;
    expect(all.total).toBe(3);
    expect(all.items.map((d: { number: string }) => d.number)).toEqual(['+911140000201', '+911140000202', '+911140000203']);
    expect(all.items[0]).toMatchObject({ operator: 'jio', allocationStatus: 'assigned', allocation: { thisApplication: true, workstationId: 'wsA1' } });
    expect(all.items[0].health).toEqual({ state: 'ok', failureClass: null, failureReason: null, since: null });
    expect((await auth(a().get(`${base}/dids?region=Mumbai`)).expect(200)).body.total).toBe(2);
    expect((await auth(a().get(`${base}/dids?allocationStatus=available&operator=jio`)).expect(200)).body.total).toBe(2);
    expect((await auth(a().get(`${base}/dids?scope=mine`)).expect(200)).body.items.map((d: { number: string }) => d.number)).toEqual(['+911140000201']);
    expect((await auth(a().get(`${base}/dids?scope=offered`)).expect(200)).body.items.map((d: { number: string }) => d.number)).toEqual(['+911140000203']);
    expect((await auth(a().get(`${base}/dids?search=0202`)).expect(200)).body.items).toHaveLength(1);
    expect((await auth(a().get(`${base}/dids?sort=-number&limit=2`)).expect(200)).body.items.map((d: { number: string }) => d.number)).toEqual(['+911140000203', '+911140000202']);
    const p1 = (await auth(a().get(`${base}/dids?limit=2`)).expect(200)).body;
    expect(p1.nextCursor).toBe('o2');
    const p2 = (await auth(a().get(`${base}/dids?limit=2&cursor=${p1.nextCursor}`)).expect(200)).body;
    expect(p2.items).toHaveLength(1);
    expect(p2.nextCursor).toBeNull();
    await auth(a().get(`${base}/dids?cursor=bad`)).expect(422);
    await auth(a().get(`${base}/dids?limit=0`)).expect(422);

    const summary = (await auth(a().get(`${base}/dids/summary`)).expect(200)).body;
    expect(summary).toMatchObject({ total: 3, byAllocationStatus: { assigned: 1, available: 2 }, thisApplication: { assigned: 1, offered: 1 } });

    const assignments = (await auth(a().get(`${base}/dids/assignments`)).expect(200)).body;
    expect(assignments.items).toHaveLength(1);
    expect(assignments.items[0]).toMatchObject({ number: '+911140000201', workstationId: 'wsA1', allocationStatus: 'assigned' });
    expect((await auth(a().get(`${base}/dids/assignments?workstationId=wsA2`)).expect(200)).body.items).toEqual([]);
    const hist = (await auth(a().get(`${base}/dids/history`)).expect(200)).body;
    expect(hist.items).toHaveLength(1);
    expect(hist.items[0]).toMatchObject({ number: '+911140000201', workstationId: 'wsA1', endedAt: null });

    const csv = await auth(a().get(`${base}/dids/export.csv?region=Mumbai`)).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.headers['content-disposition']).toMatch(/attachment/);
    const lines = csv.text.trim().split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^number,did_id,label,operator/);
    expect(csv.text).toContain("'=HYPERLINK");
    expect(csv.text).not.toMatch(/,=HYPERLINK/);
    expect(await actions()).toContain('bizenly.did_inventory.exported');

    const detail = (await auth(a().get(`${base}/dids/${encodeURIComponent('+911140000201')}`)).expect(200)).body;
    expect(detail.did.number).toBe('+911140000201');
    expect(detail.history).toHaveLength(1);
  });

  it('DID details by internal id, owner edits, another application\'s DID is 404, invalid DIDs list their workstations', async () => {
    const app = await bizenly();
    const other = await bizenly('Other Bizenly', { bizenlyApplicationId: 'bz-other', agencies: [{ agencyId: 'ag-Z', workstationIds: ['wsZ1'] }] });
    const base = `${P}/${app._id}`;
    const t = await trunk();
    const tenant = (await ctx.tenancy.listTenants(app)).find((x) => x.externalRef === 'wsA1')!;
    const otherTenant = (await ctx.tenancy.listTenants(other))[0]!;
    const mine = await did('+911140000301', t);
    await did('+911140000302', t);
    await assign(app._id, '+911140000301', tenant.id, 'wsA1');
    await assign(other._id, '+911140000302', otherTenant.id, 'wsZ1');

    expect((await auth(a().get(`${base}/dids/${mine}`)).expect(200)).body.did.number).toBe('+911140000301');
    await auth(a().get(`${base}/dids/+911140000302`)).expect(404);
    await auth(a().get(`${base}/dids/911140000302`)).expect(404);
    await auth(a().get(`${base}/dids/not-a-did`)).expect(404);
    await auth(a().post(`${base}/dids/+911140000302/release`)).send({}).expect(404);
    await auth(a().post(`${base}/dids/+911140000302/force-available`)).send({ confirm: true }).expect(404);

    const edited = (await auth(a().patch(`${base}/dids/${mine}`)).send({ region: 'Pune', expectedVersion: 1 }).expect(200)).body;
    expect(edited.did.region).toBe('Pune');
    await auth(a().patch(`${base}/dids/${mine}`)).send({ region: 'x', bogus: 1 }).expect(422);

    // invalid: health marked by the owner's evidence
    await db.col('did_numbers').updateOne({ _id: '+911140000301' } as never, { $set: { 'health.state': 'invalid', 'health.failure_class': 'operator_suspension', 'health.failure_reason': 'operator suspended the number', 'health.since': new Date(), provider_status: 'suspended' } } as never);
    await db.col('external_workstations').updateOne({ app_id: app._id, workstation_id: 'wsA2' } as never, { $set: { default_outgoing_did_id: mine } } as never);
    const invalid = (await auth(a().get(`${base}/dids/invalid`)).expect(200)).body;
    expect(invalid.items).toHaveLength(1);
    expect(invalid.items[0]).toMatchObject({ number: '+911140000301', health: { state: 'invalid', failureClass: 'operator_suspension' }, providerStatus: 'suspended' });
    expect(invalid.items[0].affectedWorkstations.map((w: { workstationId: string; reason: string }) => `${w.workstationId}:${w.reason}`).sort()).toEqual(['wsA1:assigned', 'wsA2:default_outgoing']);
    expect(JSON.stringify(invalid)).not.toContain('+911140000302');
  });

  it('owner release goes through the D8 workflow: operation, owner_released reason, never straight to available', async () => {
    const app = await bizenly();
    const base = `${P}/${app._id}`;
    const t = await trunk();
    const tenant = (await ctx.tenancy.listTenants(app)).find((x) => x.externalRef === 'wsA1')!;
    await did('+911140000351', t);
    await assign(app._id, '+911140000351', tenant.id, 'wsA1');
    const r = (await auth(a().post(`${base}/dids/${encodeURIComponent('+911140000351')}/release`)).send({ activeCalls: 'wait' }).expect(202)).body;
    expect(r.operation).not.toBeNull();
    const job = await db.col('did_release_jobs').findOne({ did: '+911140000351' } as never) as unknown as { reason: string; active_calls: string; operation_id: string | null; state: string } | null;
    expect(job).toMatchObject({ reason: 'owner_released', active_calls: 'wait' });
    expect(job!.operation_id).toBeTruthy();
    const doc = await db.col('did_numbers').findOne({ _id: '+911140000351' } as never) as unknown as { allocation_status: string };
    expect(['release_pending', 'quarantined']).toContain(doc.allocation_status);
  });

  it('released and quarantined DIDs: list, force available and retire with audit and the change feed', async () => {
    const app = await bizenly();
    const base = `${P}/${app._id}`;
    const t = await trunk();
    const q = await did('+911140000401', t, { allocation_status: 'quarantined', quarantine_until: new Date(Date.now() + 86_400_000) });
    await did('+911140000402', t, { allocation_status: 'quarantined' });
    await did('+911140000403', t, { allocation_status: 'assigned' });
    const started = new Date(Date.now() - 3_600_000);
    for (const n of ['+911140000401', '+911140000402']) {
      await db.col('did_assignment_history').insertOne({ _id: randomUUID(), did: n, did_id: null, app_id: app._id, tenant_id: null, workstation_id: 'wsA1', agency_id: 'ag-A', started_at: started, started_by: OWNER, ended_at: new Date(), ended_by: OWNER, end_reason: 'released', release_job_id: null, replaces: null, replaced_by: null, billing_reconciled_at: null, source: 'lifecycle' } as never);
      await db.col('did_quarantine_records').insertOne({ _id: randomUUID(), did: n, did_id: null, app_id: app._id, tenant_id: null, release_job_id: null, started_at: new Date(), until: new Date(Date.now() + 86_400_000), ended_at: null, outcome: null, reason: null } as never);
    }
    const released = (await auth(a().get(`${base}/dids/released`)).expect(200)).body;
    expect(released.items.map((d: { number: string }) => d.number).sort()).toEqual(['+911140000401', '+911140000402']);
    expect(released.items[0].quarantine).toMatchObject({ outcome: null });
    expect(released.items[0].lastAssignment).toMatchObject({ workstationId: 'wsA1', endReason: 'released' });

    await auth(a().post(`${base}/dids/${q}/force-available`)).send({}).expect(422); // confirmation is required
    const fa = (await auth(a().post(`${base}/dids/${q}/force-available`)).send({ confirm: true, reason: 'operator confirmed number is clean' }).expect(200)).body;
    expect(fa.did).toMatchObject({ number: '+911140000401', allocationStatus: 'available', quarantineUntil: null, version: 2 });
    const rec = await db.col<{ outcome: string | null }>('did_quarantine_records').findOne({ did: '+911140000401' } as never);
    expect(rec?.outcome).toBe('available');
    // a second call is refused: it is no longer quarantined
    expect((await auth(a().post(`${base}/dids/${q}/force-available`)).send({ confirm: true }).expect(409)).body.error.code).toBe('did_not_available');
    // an assigned DID cannot be retired
    expect((await auth(a().post(`${base}/dids/+911140000403/retire`)).send({ confirm: true }).expect(409)).body.error.code).toBe('did_busy');
    const ret = (await auth(a().post(`${base}/dids/+911140000402/retire`)).send({ confirm: true }).expect(200)).body;
    expect(ret.did).toMatchObject({ allocationStatus: 'retired', providerStatus: 'disconnected' });
    expect((await auth(a().get(`${base}/dids/released?state=retired`)).expect(200)).body.items).toHaveLength(1);
    const changes = await db.col<{ resource_type: string; op: string }>('integration_changes').find({ app_id: app._id } as never).toArray();
    expect(changes.filter((c) => c.resource_type === 'did')).toHaveLength(2);
    const acts = await actions();
    expect(acts).toEqual(expect.arrayContaining(['bizenly.did.forced_available', 'bizenly.did.retired']));
  });

  it('owner assigns a DID to a workstation (step-up) and the assignment shows up', async () => {
    const app = await bizenly();
    const base = `${P}/${app._id}`;
    const t = await trunk();
    await did('+911140000501', t);
    const r = await auth(a().post(`${base}/dids/assign`)).send({ number: '+911140000501', workstationId: 'wsA1' });
    expect([200, 201]).toContain(r.status);
    expect(r.body.did).toMatchObject({ number: '+911140000501', allocation: { thisApplication: true, workstationId: 'wsA1' } });
    expect((await auth(a().get(`${base}/dids/assignments`)).expect(200)).body.items).toHaveLength(1);
    await auth(a().post(`${base}/dids/assign`)).send({ number: '+911140000501', didId: randomUUID() }).expect(422);
  });

  // ------------------------------------------------------------------ channels, live calls, WhatsApp

  it('channels: utilisation, workstation allocation and the trunk capacity warning', async () => {
    const app = await bizenly();
    const base = `${P}/${app._id}`;
    await trunk(); // 5 channels
    await auth(a().put(`${base}/entitlements`)).send({ channelsTotal: 8, channelSelfService: true }).expect(200);
    const o = (await auth(a().get(`${base}/channels`)).expect(200)).body;
    expect(o.entitlements).toMatchObject({ channelsTotal: 8, channelsCommitted: 0 });
    expect(o.trunkCapacity).toMatchObject({ enabledTrunks: 1, trunkChannels: 5, allApplicationsChannelsTotal: 8, overcommitted: true });
    expect(o.trunkCapacity.warning).toMatch(/exceed/);
    const put = (await auth(a().put(`${base}/workstations/wsA1/channels`)).send({ channels: 3, burst: 1 }).expect(200)).body;
    expect(put.allocation).toMatchObject({ channels: 3, burst: 1, workstationId: 'wsA1' });
    const after = (await auth(a().get(`${base}/channels`)).expect(200)).body;
    expect(after.entitlements.channelsCommitted).toBe(3);
    expect(after.allocations).toHaveLength(1);
    expect((await auth(a().get(`${base}/workstations/wsA1/channels`)).expect(200)).body.allocation.channels).toBe(3);
    const over = await auth(a().put(`${base}/workstations/wsA2/channels`)).send({ channels: 9 });
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('capacity_exceeded');
    const rel = (await auth(a().post(`${base}/channels/release`)).send({ workstationId: 'wsA1' }).expect(200)).body;
    expect(rel.allocation).toBeNull();
  });

  it('live calls of the application only, WhatsApp SIP list', async () => {
    const app = await bizenly();
    const other = await bizenly('Other Bizenly', { bizenlyApplicationId: 'bz-other', agencies: [{ agencyId: 'ag-Z', workstationIds: ['wsZ1'] }] });
    const tenant = (await ctx.tenancy.listTenants(app)).find((x) => x.externalRef === 'wsA1')!;
    const otherTenant = (await ctx.tenancy.listTenants(other))[0]!;
    const mk = (appId: string, tenantId: string) => ({ _id: randomUUID(), state: 'active', direction: 'inbound', a_channel_id: `ch-${randomUUID()}`, legs: [], created_at: new Date(), version: 1, app_id: appId, tenant_id: tenantId, voice_account_id: null, from: '+919800000001', to: '1001', did: null, ringing_at: null, answered_at: new Date(), ended_at: null, talk_seconds: null, end_reason: null });
    const mine = mk(app._id, tenant.id);
    await db.col('call_sessions').insertMany([mine, mk(other._id, otherTenant.id)] as never);
    const live = (await auth(a().get(`${P}/${app._id}/live-calls`)).expect(200)).body;
    expect(live.items).toHaveLength(1);
    expect(live.items[0]).toMatchObject({ id: mine._id, applicationId: app._id, workstationId: 'wsA1' });
    const wa = (await auth(a().get(`${P}/${app._id}/whatsapp-sip`)).expect(200)).body;
    expect(wa.items).toEqual([]);
    expect(wa.note).toMatch(/QR/);
  });

  // ------------------------------------------------------------------ usage, sync, logs, operations

  it('usage and billing: calls per workstation, agency and application, daily and monthly, with the ledger', async () => {
    const app = await bizenly();
    const base = `${P}/${app._id}`;
    const ta = (await ctx.tenancy.listTenants(app)).find((x) => x.externalRef === 'wsA1')!;
    const tb = (await ctx.tenancy.listTenants(app)).find((x) => x.externalRef === 'wsA2')!;
    const day = new Date();
    const call = (tenantId: string, dir: string, talk: number, answered: boolean) => ({ _id: randomUUID(), state: 'completed', direction: dir, a_channel_id: randomUUID(), legs: [], created_at: day, version: 1, app_id: app._id, tenant_id: tenantId, from: '+91', to: '1', did: null, ringing_at: null, answered_at: answered ? day : null, ended_at: day, talk_seconds: talk, end_reason: 'normal' });
    await db.col('call_sessions').insertMany([call(ta.id, 'inbound', 60, true), call(ta.id, 'outbound', 30, true), call(tb.id, 'inbound', 0, false)] as never);
    const period = day.toISOString().slice(0, 7);
    await db.col('usage_ledger').insertMany([
      { _id: randomUUID(), usage_id: null, side: 'price', entry_type: 'charge', kind: 'call_leg', created_by: 'test', app_id: app._id, tenant_id: ta.id, period, currency: 'INR', amount_micros: 1_500_000, units: 3, created_at: day },
      { _id: randomUUID(), usage_id: null, side: 'cost', entry_type: 'charge', kind: 'call_leg', created_by: 'test', app_id: app._id, tenant_id: ta.id, period, currency: 'INR', amount_micros: 900_000, units: 3, created_at: day },
    ] as never);
    const ws = (await auth(a().get(`${base}/usage?level=workstation`)).expect(200)).body;
    expect(ws.calls.totals).toMatchObject({ calls: 3, inbound: 2, outbound: 1, answered: 2, talkSeconds: 90 });
    expect(ws.calls.series.map((r: { key: string; calls: number }) => `${r.key}:${r.calls}`).sort()).toEqual(['wsA1:2', 'wsA2:1']);
    expect(ws.billing.rows).toEqual([expect.objectContaining({ key: 'wsA1', currency: 'INR', priceMicros: 1_500_000, costMicros: 900_000 })]);
    const ag = (await auth(a().get(`${base}/usage?level=agency&granularity=monthly`)).expect(200)).body;
    expect(ag.calls.series).toEqual([expect.objectContaining({ key: 'ag-A', calls: 3, bucket: period })]);
    const app1 = (await auth(a().get(`${base}/usage?level=application`)).expect(200)).body;
    expect(app1.calls.series).toHaveLength(1);
    expect((await auth(a().get(`${base}/usage?level=workstation&workstationId=wsA2`)).expect(200)).body.calls.totals.calls).toBe(1);
    await auth(a().get(`${base}/usage?from=2026-12-10&to=2026-01-01`)).expect(422);
  });

  it('sync logs, API logs, webhook logs and operations come from real rows of this application only', async () => {
    const app = await bizenly();
    const other = await bizenly('Other Bizenly', { bizenlyApplicationId: 'bz-other', agencies: [{ agencyId: 'ag-Z', workstationIds: ['wsZ1'] }] });
    const base = `${P}/${app._id}`;
    const t = new Date();
    for (const id of [app._id, other._id]) {
      await db.col('integration_sync_logs').insertOne({ _id: randomUUID(), app_id: id, at: t, kind: 'reconcile', result: id === app._id ? 'drift' : 'ok', resource: null, detail: 'x', counts: { repaired: 1 }, operation_id: null, actor: OWNER } as never);
      await db.col('integration_api_logs').insertOne({ _id: randomUUID(), app_id: id, at: t, method: 'GET', route: 'bzCapabilities', path_template: '/v1/integrations/bizenly/capabilities', status: 200, duration_ms: 4, tenant_id: null, workstation_id: null, ip: '192.0.2.1', request_id: 'r', error_code: null, token_id: null } as never);
    }
    const logs = (await auth(a().get(`${base}/sync/logs`)).expect(200)).body;
    expect(logs.items).toHaveLength(1);
    expect(logs.items[0]).toMatchObject({ kind: 'reconcile', result: 'drift' });
    expect((await auth(a().get(`${base}/sync/logs?result=ok`)).expect(200)).body.items).toEqual([]);
    const api = (await auth(a().get(`${base}/api-logs`)).expect(200)).body;
    expect(api.items).toHaveLength(1);
    expect(api.items[0]).toMatchObject({ route: 'bzCapabilities', status: 200 });

    const hook = await ctx.webhooks.create(app._id, { url: 'https://hooks.example.com/bz', events: ['call.started'] }, 'owner-1').catch(() => null);
    if (hook) {
      await db.col('webhook_deliveries').insertOne({ _id: randomUUID(), endpoint_id: hook.endpoint._id, app_id: app._id, event: 'call.started', event_id: 'e1', status: 'failed', http_status: 500, error: 'status 500', duration_ms: 12, response_snippet: '', created_at: t, attempt: 1 } as never);
      const wl = (await auth(a().get(`${base}/webhook-logs`)).expect(200)).body;
      expect(wl.items).toHaveLength(1);
      expect(wl.items[0]).toMatchObject({ event: 'call.started', status: 'failed', endpointUrl: 'https://hooks.example.com/bz' });
      expect((await auth(a().get(`${base}/webhooks`)).expect(200)).body.items).toHaveLength(1);
    }

    const op = await ctx.bz.operations.create({ appId: app._id, kind: 'resync', resource: { type: 'entitlements', id: app._id }, tenantId: null, workstationId: null, steps: ['plan'] }, OWNER);
    await ctx.bz.operations.create({ appId: other._id, kind: 'resync', resource: { type: 'entitlements', id: other._id }, tenantId: null, workstationId: null }, OWNER);
    const ops = (await auth(a().get(`${base}/operations`)).expect(200)).body;
    expect(ops.items).toHaveLength(1);
    expect(ops.items[0].id).toBe(op._id);
    expect((await auth(a().get(`${base}/operations/${op._id}`)).expect(200)).body.operation).toMatchObject({ id: op._id, kind: 'resync', state: 'pending' });
    const foreign = await auth(a().get(`${P}/${other._id}/operations/${op._id}`)).expect(404);
    expect(foreign.body.error.code).toBe('operation_not_found');
  });

  // ------------------------------------------------------------------ documentation, package, prompt

  it('documentation pages, package files, package.zip without secrets and the prompt', async () => {
    const app = await bizenly();
    const base = `${P}/${app._id}`;
    await ctx.apps.createCredential(app._id, 'c', 'owner-1');
    const docs = (await auth(a().get(`${base}/docs`)).expect(200)).body;
    expect(docs.pages.length).toBeGreaterThan(5);
    expect(docs.access).toMatchObject({ mode: 'public', basicUsername: null });
    const first = docs.pages[0].name as string;
    const page = (await auth(a().get(`${base}/docs/pages/${first}`)).expect(200)).body;
    expect(page.markdown.length).toBeGreaterThan(20);
    expect(page.html).toContain('<');
    await auth(a().get(`${base}/docs/pages/does-not-exist`)).expect(404);

    const pkg = (await auth(a().get(`${base}/package`)).expect(200)).body;
    expect(pkg.files.map((f: { name: string }) => f.name)).toEqual(expect.arrayContaining(['openapi.json']));
    expect(pkg.files[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    const single = await auth(a().get(`${base}/package/files/openapi.json`)).expect(200);
    expect(single.headers['content-disposition']).toMatch(/attachment/);
    await auth(a().get(`${base}/package/files/..%2Fsecret`)).expect(404);
    await auth(a().get(`${base}/package/files/nope.txt`)).expect(404);

    const zip = await auth(a().get(`${base}/package.zip`)).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(zip.status).toBe(200);
    expect(zip.headers['content-type']).toMatch(/application\/zip/);
    const body = zip.body as Buffer;
    expect(body.subarray(0, 2).toString()).toBe('PK');
    // stored (not compressed) entries or text: no real credential material may appear anywhere
    expect(body.toString('latin1')).not.toMatch(/bzs_[A-Za-z0-9_-]{16,}/);
    for (const f of ctx.bz.docs.packageFiles()) expect(f.content).not.toMatch(/bzs_[A-Za-z0-9_-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY/);

    const prompt = (await auth(a().get(`${base}/prompt`)).expect(200)).body;
    expect(prompt.filename).toBe('BIZENLY_CLAUDE_IMPLEMENTATION_PROMPT.md');
    expect(prompt.markdown).toContain('/integrations/bizenly');
    expect(await actions()).toEqual(expect.arrayContaining(['bizenly.package.downloaded', 'bizenly.prompt.generated']));
  });

  it('package, page and prompt routes stream exactly what the docs service returns and audit the download (wiring)', async () => {
    const app = await bizenly();
    const base = `${P}/${app._id}`;
    const docs = ctx.bz.docs;
    const files = [
      { name: 'openapi.json', content: '{"openapi":"3.1.0","note":"<CLIENT_ID>"}' },
      { name: 'BIZENLY_API.md', content: '# Bizenly API\nUse <CLIENT_SECRET>.' },
    ];
    const zipBytes = Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.from('placeholder-bytes')]);
    jest.spyOn(docs, 'packageFiles').mockReturnValue(files);
    jest.spyOn(docs, 'zip').mockReturnValue(zipBytes);
    jest.spyOn(docs, 'pages').mockReturnValue([{ name: 'index', title: 'Index', markdown: '# Index\ntext' }]);
    jest.spyOn(docs, 'page').mockImplementation((n: string) => (n === 'index' ? { name: 'index', title: 'Index', markdown: '# Index\n\nHello `code`.' } : null));
    jest.spyOn(docs, 'prompt').mockReturnValue('# Prompt\nCall /v1/integrations/bizenly/capabilities');
    jest.spyOn(docs, 'searchIndex').mockReturnValue([{ page: 'index', title: 'Index', heading: 'Index', anchor: 'index', text: 'Hello' }]);

    const o = (await auth(a().get(`${base}/docs`)).expect(200)).body;
    expect(o.pages).toEqual([{ name: 'index', title: 'Index' }]);
    const page = (await auth(a().get(`${base}/docs/pages/index`)).expect(200)).body;
    expect(page).toMatchObject({ name: 'index', title: 'Index' });
    expect(page.html).toContain('<h1');
    await auth(a().get(`${base}/docs/pages/missing`)).expect(404);
    expect((await auth(a().get(`${base}/docs/search-index`)).expect(200)).body.entries).toHaveLength(1);
    const pkg = (await auth(a().get(`${base}/package`)).expect(200)).body;
    expect(pkg.files).toHaveLength(2);
    expect(pkg.files[0]).toMatchObject({ name: 'openapi.json', contentType: expect.stringContaining('json') });
    const single = await auth(a().get(`${base}/package/files/BIZENLY_API.md`)).expect(200);
    expect(single.text).toContain('<CLIENT_SECRET>');
    expect(single.headers['content-disposition']).toMatch(/attachment; filename="BIZENLY_API.md"/);
    await auth(a().get(`${base}/package/files/..%2F..%2Fetc%2Fpasswd`)).expect(404);
    const zip = await auth(a().get(`${base}/package.zip`)).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(zip.status).toBe(200);
    expect(zip.headers['content-type']).toMatch(/application\/zip/);
    expect(zip.headers['content-disposition']).toMatch(/bizenly-integration-package\.zip/);
    expect((zip.body as Buffer).equals(zipBytes)).toBe(true);
    const prompt = (await auth(a().get(`${base}/prompt`)).expect(200)).body;
    expect(prompt).toEqual({ filename: 'BIZENLY_CLAUDE_IMPLEMENTATION_PROMPT.md', markdown: expect.stringContaining('/integrations/bizenly/capabilities') });
    expect(await actions()).toEqual(expect.arrayContaining(['bizenly.package.downloaded', 'bizenly.prompt.generated']));
    jest.restoreAllMocks();
  });

  it('docs access: public or Basic with a one-time generated password, only a hash is stored, audited', async () => {
    const app = await bizenly();
    const base = `${P}/${app._id}`;
    expect((await auth(a().get(`${base}/docs/access`)).expect(200)).body).toMatchObject({ mode: 'public', basicUsername: null, basicPasswordSet: false });
    const set = (await auth(a().put(`${base}/docs/access`)).send({ mode: 'basic' }).expect(200)).body;
    expect(set).toMatchObject({ mode: 'basic', basicUsername: 'bizenly-docs' });
    expect(set.basicPassword).toEqual(expect.any(String));
    const state = await db.col<{ docs_basic_hash: string }>('integration_state').findOne({ _id: app._id } as never);
    expect(state?.docs_basic_hash).toBeTruthy();
    expect(state?.docs_basic_hash).not.toContain(set.basicPassword);
    expect(verifyDocsPassword(set.basicPassword, state!.docs_basic_hash)).toBe(true);
    expect(verifyDocsPassword('wrong-password', state!.docs_basic_hash)).toBe(false);
    const shown = (await auth(a().get(`${base}/docs/access`)).expect(200)).body;
    expect(shown).toMatchObject({ mode: 'basic', basicPasswordSet: true });
    expect(JSON.stringify(shown)).not.toContain(set.basicPassword);
    // setting basic again keeps the password unless a new one is asked for
    expect((await auth(a().put(`${base}/docs/access`)).send({ mode: 'basic' }).expect(200)).body.basicPassword).toBeNull();
    const again = (await auth(a().put(`${base}/docs/access`)).send({ mode: 'basic', regeneratePassword: true }).expect(200)).body;
    expect(again.basicPassword).not.toBe(set.basicPassword);
    expect((await auth(a().put(`${base}/docs/access`)).send({ mode: 'public' }).expect(200)).body.basicPassword).toBeNull();
    expect((await db.col<{ docs_basic_hash: string | null }>('integration_state').findOne({ _id: app._id } as never))?.docs_basic_hash).toBeNull();

    const acts = await actions();
    expect(acts).toContain('bizenly.docs_access.updated');
    expect(JSON.stringify(await db.col('audit_logs').find({}).toArray())).not.toContain(set.basicPassword);
  });

  it('docs password hashing round-trips and never stores the clear text', () => {
    const h = hashDocsPassword('correct horse');
    expect(h.startsWith('scrypt$')).toBe(true);
    expect(h).not.toContain('correct horse');
    expect(verifyDocsPassword('correct horse', h)).toBe(true);
    expect(verifyDocsPassword('Correct horse', h)).toBe(false);
    expect(verifyDocsPassword('x', null)).toBe(false);
    expect(verifyDocsPassword('x', 'garbage')).toBe(false);
  });

  // ------------------------------------------------------------------ synchronization

  it('synchronization: status, reconcile and manual resync go through the sync service', async () => {
    const app = await bizenly();
    const base = `${P}/${app._id}`;
    const s = (await auth(a().get(`${base}/sync`)).expect(200)).body;
    expect(s.status).toMatchObject({ applicationId: app._id, stale: expect.any(Boolean) });
    expect(s.bootstrap).toMatchObject({ firstSnapshotAt: null });
    const rec = (await auth(a().post(`${base}/sync/reconcile`)).expect(200)).body;
    expect(['ok', 'drift', 'failed']).toContain(rec.result);
    const re = await auth(a().post(`${base}/sync/resync`)).send({ reason: 'owner requested' }).expect(202);
    expect(re.body.operation).toMatchObject({ kind: 'resync' });
    const logs = (await auth(a().get(`${base}/sync/logs`)).expect(200)).body;
    expect(logs.items.length).toBeGreaterThanOrEqual(1);
  });
});
