import { createHmac } from 'node:crypto';
import { routeSpec } from '../../src/public-api/contract';
import { makeV1Harness, type V1Harness } from '../support/app-harness';
import { WORLD_MAPPING, bizenlyWorld, type World } from '../support/bizenly-world';
import { cert, startReceiver, until, type Receiver } from '../events/support';

/** 0.9.0 public controller (core): capabilities, health, resources, entitlements, agencies, workstations, sync, operations, webhooks. Real HTTP. */

const OWNER = { type: 'owner' as const, id: 'owner-1' };
const code = (r: { body: any }) => r.body?.error?.code as string | undefined;
const schemaOf = (id: string) => routeSpec(id).response.schema;
const WS_BASE = '/v1/integrations/bizenly';

/** Owner entitlements put (webhook self-service on) + hosts written straight to the row (the owner schema only takes FQDNs; IP literals are for the SSRF tests). */
async function allowHosts(hosts: string[]) {
  await h.ctx.bz.entitlements.put(w.a.app._id, { webhookSelfService: true, expectedVersion: 0 } as never, OWNER, {});
  await h.db.col('app_entitlements').updateOne({ _id: w.a.app._id as never }, { $set: { webhook_allowed_hosts: hosts } as never });
  h.ctx.bz.entitlements.invalidate(w.a.app._id);
}

let h: V1Harness;
let w: World;

async function boot(opts: Parameters<typeof makeV1Harness>[0] = {}) {
  h = await makeV1Harness(opts);
  w = await bizenlyWorld(h);
  await h.ctx.bz.workstations.syncFromMapping(w.a.app._id, OWNER, {});
}
afterEach(async () => h.closeAll());

describe('authentication, scopes, version, application kind', () => {
  beforeEach(() => boot());

  it('requires a bearer token on every route', async () => {
    expect((await h.v1().get(`${WS_BASE}/capabilities`)).status).toBe(401);
    expect((await h.v1().get(`${WS_BASE}/workstations`).set('Authorization', 'Bearer garbage')).status).toBe(401);
    expect((await h.v1().post(`${WS_BASE}/webhooks`).send({})).status).toBe(401);
  });

  it('refuses an unknown integration version header and accepts the current one', async () => {
    const bad = await w.a.get(`${WS_BASE}/capabilities`).set('X-Bizenly-Integration-Version', '1999-01-01');
    expect([bad.status, code(bad)]).toEqual([400, 'integration_version_unsupported']);
    const ok = await w.a.get(`${WS_BASE}/capabilities`).set('X-Bizenly-Integration-Version', '2026-12-01');
    expect(ok.status).toBe(200);
  });

  it('refuses applications that are not of kind bizenly (422 app_not_eligible)', async () => {
    const other = await h.mkApp('Generic');
    for (const path of ['capabilities', 'health', 'workstations', 'entitlements', 'sync/status', 'webhooks']) {
      const r = await other.get(`${WS_BASE}/${path}`);
      expect([path, r.status, code(r)]).toEqual([path, 422, 'app_not_eligible']);
    }
  });

  it('enforces each scope with 403 insufficient_scope', async () => {
    const cases: [string, string, 'get' | 'post' | 'patch', string][] = [
      ['integration:read', 'capabilities', 'get', 'integration:read'],
      ['integration:read', 'sync/status', 'get', 'integration:read'],
      ['integration:read', 'operations', 'get', 'integration:read'],
      ['usage:read', 'workstations/wsA1/usage', 'get', 'usage:read'],
      ['workstations:manage', 'workstations', 'post', 'workstations:manage'],
      ['webhooks:manage', 'webhooks', 'get', 'webhooks:manage'],
      ['channels:manage', 'workstations/wsA1/channels', 'patch', 'channels:manage'],
      ['numbers:read', 'workstations/wsA1/dids', 'get', 'numbers:read'],
    ];
    for (const [scope, path, method, _name] of cases) {
      void _name;
      const app = await h.mkApp(`NoScope ${scope} ${path}`, { kind: 'bizenly', mapping: { bizenlyApplicationId: `b-${Math.random().toString(36).slice(2, 8)}`, agencies: [{ agencyId: 'ag-X', workstationIds: ['wsX'] }] }, scopes: ['calls:read'] });
      const r = method === 'get' ? await app.get(`${WS_BASE}/${path}`) : method === 'post' ? await app.post(`${WS_BASE}/${path}`, {}) : await app.patch(`${WS_BASE}/${path}`, {});
      expect([scope, path, r.status, code(r)]).toEqual([scope, path, 403, 'insufficient_scope']);
    }
  });
});

describe('capabilities, health, entitlements, resources, agencies, workstations', () => {
  beforeEach(() => boot());

  it('answers exactly the contract schema, records first_capabilities evidence', async () => {
    const caps = await w.a.get(`${WS_BASE}/capabilities`).expect(200);
    schemaOf('bzGetCapabilities').parse(caps.body);
    expect((await h.ctx.bz.integration.bootstrapState(w.a.app._id))?.first_capabilities_at).toBeTruthy();
    schemaOf('bzGetHealth').parse((await w.a.get(`${WS_BASE}/health`).expect(200)).body);
    schemaOf('bzGetEntitlements').parse((await w.a.get(`${WS_BASE}/entitlements`).expect(200)).body);
    schemaOf('bzGetResources').parse((await w.a.get(`${WS_BASE}/resources`).expect(200)).body);
    schemaOf('bzListAgencies').parse((await w.a.get(`${WS_BASE}/agencies`).expect(200)).body);
    const list = await w.a.get(`${WS_BASE}/workstations`).expect(200);
    schemaOf('bzListWorkstations').parse(list.body);
    expect(list.body.items.map((x: any) => x.workstationId).sort()).toEqual(['wsA1', 'wsA2', 'wsB1']);
    const one = await w.a.get(`${WS_BASE}/workstations/wsA1`).expect(200);
    schemaOf('bzGetWorkstation').parse(one.body);
    expect(one.body.tenantId).toBe(w.tenant.wsA1);
    schemaOf('bzGetWorkstationResources').parse((await w.a.get(`${WS_BASE}/workstations/wsA1/resources`).expect(200)).body);
    schemaOf('bzGetWorkstationUsage').parse((await w.a.get(`${WS_BASE}/workstations/wsA1/usage`).expect(200)).body);
    // Usage report (spec 32): per application, per agency, per workstation per day; a foreign workstation is not visible.
    const rep = schemaOf('bzGetUsageReport').parse((await w.a.get(`${WS_BASE}/usage`).expect(200)).body) as { groupBy: string; rows: unknown[] };
    expect(rep.groupBy).toBe('application');
    schemaOf('bzGetUsageReport').parse((await w.a.get(`${WS_BASE}/usage?groupBy=workstation&bucket=day&workstationId=wsA1`).expect(200)).body);
    await w.a.get(`${WS_BASE}/usage?groupBy=nope`).expect(422);
    await w.a.get(`${WS_BASE}/usage?workstationId=does-not-exist`).expect(404);
    schemaOf('bzGetWorkstationChannels').parse((await w.a.get(`${WS_BASE}/workstations/wsA1/channels`).expect(200)).body);
    schemaOf('bzListWorkstationDids').parse((await w.a.get(`${WS_BASE}/workstations/wsA1/dids`).expect(200)).body);
    expect((await w.a.get(`${WS_BASE}/workstations/nope`).expect(404)).body.error.code).toBe('not_found');
  });

  it('PATCH enforces expectedVersion, refuses controller-owned fields and lifecycle changes go through the contract', async () => {
    const ws = (await w.a.get(`${WS_BASE}/workstations/wsA1`)).body;
    const ro = await w.a.patch(`${WS_BASE}/workstations/wsA1`, { status: 'active' });
    expect([ro.status, code(ro)]).toEqual([422, 'field_not_writable']);
    const ok = await w.a.patch(`${WS_BASE}/workstations/wsA1`, { expectedVersion: ws.version, displayName: 'Front desk' }).expect(200);
    schemaOf('bzUpdateWorkstation').parse(ok.body);
    expect(ok.body.displayName).toBe('Front desk');
    const stale = await w.a.patch(`${WS_BASE}/workstations/wsA1`, { expectedVersion: ws.version, displayName: 'x' });
    expect([stale.status, code(stale)]).toEqual([409, 'version_conflict']);
    const sus = await w.a.post(`${WS_BASE}/workstations/wsA1/suspend`, {}, 'idem-suspend-0001').expect(200);
    expect(sus.body.status).toBe('suspended');
    const back = await w.a.post(`${WS_BASE}/workstations/wsA1/reactivate`, {}, 'idem-reactive-0001').expect(200);
    expect(back.body.status).toBe('active');
  });

  it('operations: 202 decommission answers an operation that the application can read', async () => {
    const r = await w.a.post(`${WS_BASE}/workstations/wsA2/decommission`, {}, 'idem-decom-0001');
    expect(r.status).toBe(202);
    schemaOf('bzDecommissionWorkstation').parse(r.body);
    const id = r.body.operation.id as string;
    const got = await w.a.get(`${WS_BASE}/operations/${id}`).expect(200);
    schemaOf('bzGetOperation').parse(got.body);
    schemaOf('bzListOperations').parse((await w.a.get(`${WS_BASE}/operations`).expect(200)).body);
    const missing = await w.a.get(`${WS_BASE}/operations/00000000-0000-4000-8000-000000000000`);
    expect([missing.status, code(missing)]).toEqual([404, 'operation_not_found']);
  });

  it('sync: snapshot, changes, status and resync follow the contract', async () => {
    const snap = await w.a.get(`${WS_BASE}/sync/snapshot?resource=workstations`).expect(200);
    schemaOf('bzSyncSnapshot').parse(snap.body);
    const ch = await w.a.get(`${WS_BASE}/sync/changes?cursor=0`).expect(200);
    schemaOf('bzSyncChanges').parse(ch.body);
    schemaOf('bzSyncStatus').parse((await w.a.get(`${WS_BASE}/sync/status`).expect(200)).body);
    const rs = await w.a.post(`${WS_BASE}/sync/resync`, {}, 'idem-resync-0001');
    expect(rs.status).toBe(202);
    schemaOf('bzSyncResync').parse(rs.body);
  });
});

describe('workstation-bound token', () => {
  beforeEach(() => boot());

  it('reads and changes only its own workstation; other workstations are 403 binding_mismatch', async () => {
    const b = await w.token({ workstation_id: 'wsA1' });
    expect(b.status).toBe(200);
    expect((await b.get(`${WS_BASE}/workstations/wsA1`)).status).toBe(200);
    expect((await b.get(`${WS_BASE}/workstations/wsA1/resources`)).status).toBe(200);
    for (const other of ['wsA2', 'wsB1']) {
      for (const path of ['', '/resources', '/usage', '/dids', '/channels']) {
        const r = await b.get(`${WS_BASE}/workstations/${other}${path}`);
        expect([other, path, r.status, code(r)]).toEqual([other, path, 403, 'binding_mismatch']);
      }
      // writes are unbound-only (binding rules): a bound token cannot change any workstation, not even by naming it
      const p = await b.patch(`${WS_BASE}/workstations/${other}`, { displayName: 'hacked' });
      expect([p.status, code(p)]).toEqual([403, 'binding_not_allowed']);
      const s = await b.post(`${WS_BASE}/workstations/${other}/suspend`, {});
      expect(s.status).toBe(403);
    }
    const list = await b.get(`${WS_BASE}/workstations`).expect(200);
    expect(list.body.items.map((x: any) => x.workstationId)).toEqual(['wsA1']);
  });

  it('cannot use application-wide routes', async () => {
    const b = await w.token({ workstation_id: 'wsA1' });
    for (const [method, path] of [
      ['get', 'health'],
      ['get', 'resources'],
      ['get', 'entitlements'],
      ['get', 'agencies'],
      ['get', 'sync/status'],
      ['get', 'sync/snapshot?resource=workstations'],
      ['get', 'webhooks'],
      ['post', 'sync/resync'],
      ['post', 'workstations/wsA1/decommission'],
      ['post', 'workstations'],
    ] as const) {
      const r = method === 'get' ? await b.get(`${WS_BASE}/${path}`) : await b.post(`${WS_BASE}/${path}`, {});
      expect([method, path, r.status]).toEqual([method, path, 403]);
    }
  });
});

describe('cross-application isolation', () => {
  beforeEach(() => boot());

  it('application B never sees application A workstations, operations or webhooks', async () => {
    const op = await w.a.post(`${WS_BASE}/workstations/wsA2/decommission`, {}, 'idem-decom-iso-1');
    expect(op.status).toBe(202);
    const hook = await h.ctx.webhooks.create(w.a.app._id, { url: 'https://hooks.example.com/a', events: ['call.answered'] }, 'owner-1');
    const b = await h.mkApp('Bizenly B', { kind: 'bizenly', mapping: { bizenlyApplicationId: 'biz-b', agencies: [{ agencyId: 'ag-B2', workstationIds: ['wsB9'] }] } });
    await h.ctx.tenancy.importFromMapping(b.app, OWNER);
    await h.ctx.bz.workstations.syncFromMapping(b.app._id, OWNER, {});
    const list = await b.get(`${WS_BASE}/workstations`).expect(200);
    expect(list.body.items.map((x: any) => x.workstationId)).toEqual(['wsB9']);
    for (const ws of ['wsA1', 'wsA2', 'wsB1']) expect((await b.get(`${WS_BASE}/workstations/${ws}`)).status).toBe(404);
    expect((await b.patch(`${WS_BASE}/workstations/wsA1`, { displayName: 'x' })).status).toBe(404);
    expect((await b.post(`${WS_BASE}/workstations/wsA1/suspend`, {})).status).toBe(404);
    const opGet = await b.get(`${WS_BASE}/operations/${op.body.operation.id}`);
    expect([opGet.status, code(opGet)]).toEqual([404, 'operation_not_found']);
    expect((await b.get(`${WS_BASE}/operations`).expect(200)).body.items).toHaveLength(0);
    expect((await b.get(`${WS_BASE}/webhooks`).expect(200)).body.items).toHaveLength(0);
    for (const [m, p] of [['get', `webhooks/${hook.endpoint._id}/deliveries`], ['post', `webhooks/${hook.endpoint._id}/test`], ['post', `webhooks/${hook.endpoint._id}/disable`], ['post', `webhooks/${hook.endpoint._id}/redeliver`]] as const) {
      const r = m === 'get' ? await b.get(`${WS_BASE}/${p}`) : await b.post(`${WS_BASE}/${p}`, m === 'post' && p.endsWith('redeliver') ? { deadSince: new Date(0).toISOString() } : {});
      expect([p, r.status]).toEqual([p, 404]);
    }
    expect((await h.ctx.webhooks.get(w.a.app._id, hook.endpoint._id)).enabled).toBe(true);
  });
});

describe('webhook self-service: policy', () => {
  beforeEach(() => boot());

  it('is refused until the owner enables it, and the host must be on the allow-list', async () => {
    const off = await w.a.post(`${WS_BASE}/webhooks`, { url: 'https://hooks.example.com/x', events: ['call.answered'] });
    expect([off.status, code(off)]).toEqual([403, 'self_service_disabled']);
    await allowHosts(['hooks.example.com']);
    const host = await w.a.post(`${WS_BASE}/webhooks`, { url: 'https://evil.example.org/x', events: ['call.answered'] });
    expect([host.status, code(host)]).toEqual([422, 'webhook_host_not_allowed']);
    const bad = await w.a.post(`${WS_BASE}/webhooks`, { url: 'https://hooks.example.com/x', events: ['no.such.event'] });
    expect([bad.status, code(bad)]).toEqual([422, 'validation_failed']);
  });

  it('SSRF: an allow-listed private or non-https target is still refused by assertSafeUrl', async () => {
    await allowHosts(['10.0.0.5', '169.254.169.254', 'hooks.example.com']);
    for (const url of ['https://10.0.0.5/hook', 'https://169.254.169.254/latest', 'http://hooks.example.com/x']) {
      const r = await w.a.post(`${WS_BASE}/webhooks`, { url, events: ['call.answered'] });
      expect([url, r.status, code(r)]).toEqual([url, 422, 'validation_failed']);
    }
    expect((await w.a.get(`${WS_BASE}/webhooks`)).body.items).toHaveLength(0);
  });

  it('enforces the per-application endpoint cap', async () => {
    await allowHosts(['hooks.example.com']);
    for (let i = 0; i < 10; i++) await w.a.post(`${WS_BASE}/webhooks`, { url: `https://hooks.example.com/${i}`, events: ['call.answered'] }).expect(201);
    const r = await w.a.post(`${WS_BASE}/webhooks`, { url: 'https://hooks.example.com/11', events: ['call.answered'] });
    expect([r.status, code(r)]).toEqual([429, 'quota_exceeded']);
  });
});

const describeTls = cert ? describe : describe.skip;
describeTls('webhook self-service: delivery', () => {
  let rcv: Receiver;
  beforeEach(async () => {
    rcv = await startReceiver();
    await boot({ appOpts: { webhookTesting: { allowPrivate: true, ca: cert!.cert } } });
    await allowHosts(['127.0.0.1']);
  });
  afterEach(async () => rcv.close());

  it('returns the secret once, never stores it for replay, sends a signed test event to that endpoint only', async () => {
    const body = { url: rcv.url, events: ['call.answered'], description: 'main' };
    const c1 = await w.a.post(`${WS_BASE}/webhooks`, body, 'idem-hook-create-1').expect(201);
    schemaOf('bzCreateWebhook').parse(c1.body);
    const secret = c1.body.signingSecret as string;
    expect(secret).toMatch(/^whsec_/);
    // not idempotent: nothing of it lands in the idempotency cache, and no list/get shows the secret again
    const keys = await h.db.col('idempotency_keys').find({ app_id: w.a.app._id }).toArray();
    expect(JSON.stringify(keys)).not.toContain(secret);
    expect(JSON.stringify((await w.a.get(`${WS_BASE}/webhooks`)).body)).not.toContain(secret);
    const c2 = await w.a.post(`${WS_BASE}/webhooks`, body, 'idem-hook-create-1').expect(201);
    expect(c2.body.signingSecret).not.toBe(secret);
    expect(c2.headers['idempotent-replayed']).toBeUndefined();

    const id = c1.body.webhook.id as string;
    const t = await w.a.post(`${WS_BASE}/webhooks/${id}/test`, {}, 'idem-hook-test-0001');
    expect(t.status).toBe(202);
    schemaOf('bzTestWebhook').parse(t.body);
    const hit = await until(() => rcv.received.find((r) => r.headers['x-betazen-event'] === 'webhook.test'));
    // replay protection headers + signature verification with the secret from creation
    const ts = String(hit.headers['x-betazen-timestamp']);
    expect(ts).toMatch(/^\d+$/);
    expect(hit.headers['x-betazen-delivery']).toMatch(/^evt_/);
    const expected = `v1=${createHmac('sha256', secret).update(`${ts}.${hit.body}`, 'utf8').digest('hex')}`;
    expect(hit.headers['x-betazen-signature']).toBe(expected);
    expect(JSON.parse(hit.body)).toMatchObject({ event: 'webhook.test', applicationId: w.a.app._id });
    // only the tested endpoint received it (the second endpoint has the same URL but must not have been called)
    expect(rcv.received.filter((r) => r.headers['x-betazen-event'] === 'webhook.test')).toHaveLength(1);
    expect((await h.ctx.bz.integration.bootstrapState(w.a.app._id))?.webhook_verified_at).toBeTruthy();

    const dl = await w.a.get(`${WS_BASE}/webhooks/${id}/deliveries`).expect(200);
    schemaOf('bzListWebhookDeliveries').parse(dl.body);
    expect(dl.body.items[0]).toMatchObject({ event: 'webhook.test', status: 'delivered', httpStatus: 200 });

    // redeliver the same event again (same eventId)
    const eventId = dl.body.items[0].eventId as string;
    const rd = await w.a.post(`${WS_BASE}/webhooks/${id}/redeliver`, { eventId }, 'idem-hook-redel-001');
    expect(rd.status).toBe(202);
    schemaOf('bzRedeliverWebhook').parse(rd.body);
    expect(rd.body).toMatchObject({ ok: true, queued: 1, eventId });
    const both = await w.a.post(`${WS_BASE}/webhooks/${id}/redeliver`, { eventId, deadSince: new Date(0).toISOString() });
    expect(both.status).toBe(422);
    const unknownEvent = await w.a.post(`${WS_BASE}/webhooks/${id}/redeliver`, { eventId: 'evt_00000000-0000-4000-8000-000000000000' });
    expect(unknownEvent.status).toBe(404);
    const dead = await w.a.post(`${WS_BASE}/webhooks/${id}/redeliver`, { deadSince: new Date(0).toISOString() });
    expect(dead.status).toBe(202);
    expect(dead.body.queued).toBe(0);

    const off = await w.a.post(`${WS_BASE}/webhooks/${id}/disable`, {}, 'idem-hook-off-00001').expect(200);
    schemaOf('bzDisableWebhook').parse(off.body);
    expect(off.body.enabled).toBe(false);
    expect(await h.db.col('audit_logs').countDocuments({ action: 'integration.webhook.created', actor_type: 'application', actor_id: w.a.app._id } as never)).toBeGreaterThanOrEqual(1);
  });
});
