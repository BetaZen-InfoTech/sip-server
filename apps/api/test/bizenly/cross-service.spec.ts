import { randomUUID } from 'node:crypto';
import type request from 'supertest';
import type { ApplicationDoc } from '../../src/apps/application.service';
import type { EntitlementsInput } from '../../src/bizenly/model';
import { bizenlyJobs } from '../../src/bizenly/scheduler';
import { until } from '../support/call-harness';
import { OWNER_ACTOR, makeV1Harness, type V1Harness } from '../support/app-harness';

/**
 * 0.9.0 cross-service scenarios: the REAL Bizenly services, the real public HTTP app, the real database and the real call runtime
 * (only Asterisk is the existing ARI stub). No bizenly service is mocked. Every scenario asserts database state, the change feed
 * and the events. The clock is the application clock (`createAppContext({ now })`), moved the way did-release.spec.ts moves it.
 */

const BZ = '/v1/integrations/bizenly';
const code = (r: { body: any }) => r.body?.error?.code as string | undefined;
const HOUR = 3_600_000;

interface World {
  h: V1Harness;
  clock: { offsetMs: number };
  now(): Date;
  col(name: string): any;
  /** A DID of the inventory on the Jio trunk (the one the ARI stub's inbound context belongs to). */
  did(number: string, o?: { enabled?: boolean }): Promise<string>;
}

interface Http {
  get(p: string): request.Test;
  post(p: string, b?: object, k?: string): request.Test;
  patch(p: string, b: object): request.Test;
}

interface Party {
  app: ApplicationDoc;
  t: Http;
  tenant: Record<string, string>;
  /** A token with a binding, e.g. {workstation_id: 'w1'}. */
  bound(params: Record<string, unknown>): Promise<Http & { status: number }>;
  /** Mints a new unbound token (after the clock moved or the application was re-enabled). */
  refresh(): Promise<void>;
}

const parties: Party[] = [];

let W: World;
let seq = 0;
const key = () => `xs-${++seq}-${randomUUID().slice(0, 8)}`;

async function boot(): Promise<World> {
  const clock = { offsetMs: 0 };
  const now = () => new Date(Date.now() + clock.offsetMs);
  const h = await makeV1Harness({ appOpts: { now } });
  return {
    h,
    clock,
    now,
    col: (n) => h.db.col(n as never) as any,
    async did(number, o = {}) {
      await h.ctx.sip.createDid({ number, trunkId: h.ids.trunk, ...(o.enabled === false ? { enabled: false } : {}) }, 'owner-1');
      return ((await h.db.col<{ did_id: string }>('did_numbers').findOne({ _id: number } as never)) as any).did_id as string;
    },
  };
}

const SELF: EntitlementsInput = { didSelfService: true, didPool: 'all_available', maxDids: 20, channelSelfService: true, channelsTotal: 10, quarantineDays: 1, releaseActiveCalls: 'wait' };

/** A Bizenly application with the given workstations in its mapping (agency ag-1); the workstations are NOT provisioned yet. */
async function mkParty(name: string, ws: string[], ent: EntitlementsInput = SELF): Promise<Party> {
  const t = await W.h.mkApp(name, { kind: 'bizenly', mapping: { bizenlyApplicationId: `bz-${name}`, agencies: [{ agencyId: 'ag-1', workstationIds: ws }] } });
  await W.h.ctx.bz.entitlements.put(t.app._id, ent, OWNER_ACTOR, {});
  const cred = await W.h.ctx.apps.createCredential(t.app._id, 'xs', 'owner-1');
  let token = t.token;
  const mk = (tok: () => string): Http => {
    const auth = (r: request.Test) => r.set('Authorization', `Bearer ${tok()}`);
    return {
      get: (p) => auth(W.h.v1().get(p)),
      post: (p, b, k) => {
        const r = auth(W.h.v1().post(p)).set('Idempotency-Key', k ?? key());
        return b === undefined ? r : r.send(b);
      },
      patch: (p, b) => auth(W.h.v1().patch(p)).send(b),
    };
  };
  const mint = async (params: Record<string, unknown>) => W.h.v1().post('/v1/auth/token').send({ grant_type: 'client_credentials', client_id: cred.clientId, client_secret: cred.clientSecret, ...params });
  const P: Party = {
    app: t.app,
    t: mk(() => token),
    tenant: {},
    async bound(params) {
      const res = await mint(params);
      const tok = String(res.body.access_token ?? '');
      return { status: res.status, ...mk(() => tok) };
    },
    async refresh() {
      const res = await mint({});
      expect(res.status).toBe(200);
      token = String(res.body.access_token);
    },
  };
  parties.push(P);
  return P;
}

/** Moves the application clock and gives every party a fresh token (the old ones expire with the clock). */
async function advance(ms: number): Promise<void> {
  W.clock.offsetMs += ms;
  for (const p of parties) await p.refresh();
}

/** POST /workstations through the real public API; records the tenant. */
async function provision(P: Party, wsId: string, extra: object = {}) {
  const r = await P.t.post(`${BZ}/workstations`, { workstationId: wsId, agencyId: 'ag-1', ...extra }, key());
  expect([wsId, r.status, code(r)]).toEqual([wsId, 201, undefined]);
  P.tenant[wsId] = r.body.workstation.tenantId;
  return r.body.workstation as { id: string; tenantId: string; status: string; version: number };
}

async function assign(P: Party, didId: string, ws: string, extra: object = {}) {
  const r = await P.t.post(`${BZ}/dids/assign`, { didId, workstationId: ws, ...extra }, key());
  expect([didId, r.status, code(r)]).toEqual([didId, 200, undefined]);
  return r.body.did;
}

async function endpoint(P: Party, ws: string, name = 'Desk', extra: object = {}) {
  const r = await P.t.post(`${BZ}/sip/endpoints`, { workstationId: ws, displayName: name, ...extra }, key());
  expect([name, r.status, code(r)]).toEqual([name, 201, undefined]);
  return r.body as { endpoint: { id: string; sip: { username: string } }; sip: { password: string | null } };
}

/** Events of an application (parsed outbox rows), optionally one type. */
async function events(appId: string, type?: string): Promise<{ type: string; data: any; envelope: any }[]> {
  const rows = await W.col('event_outbox').find({ app_id: appId, ...(type ? { type } : {}) }).toArray();
  return rows.map((r: any) => ({ type: r.type, data: JSON.parse(r.body).data, envelope: JSON.parse(r.body) }));
}
const eventsFor = async (appId: string, type: string, number: string) => (await events(appId, type)).filter((e) => e.data.number === number);

async function changes(appId: string, resourceType?: string): Promise<any[]> {
  return W.col('integration_changes')
    .find({ app_id: appId, ...(resourceType ? { resource_type: resourceType } : {}) })
    .sort({ seq: 1 })
    .toArray();
}

/** The change feed of an application is gap free (1..n), its versions never go backwards per resource, and it carries no secrets. */
async function assertFeedSound(appId: string): Promise<void> {
  const all = await changes(appId);
  expect(all.map((c) => c.seq)).toEqual(all.map((_, i) => i + 1));
  const last = new Map<string, number>();
  for (const c of all) {
    const k = `${c.resource_type}:${c.resource_id}`;
    if (c.op === 'upsert') {
      expect([k, c.version >= (last.get(k) ?? 0)]).toEqual([k, true]);
      last.set(k, c.version);
    }
  }
  const dump = JSON.stringify(all);
  expect(dump).not.toMatch(/"password"\s*:\s*"[^"]/);
  expect(dump).not.toContain(W.h.ids.trunk);
}

/** Events that report on a change of the resources (not call events and not the periodic usage digests). */
const stableEvents = async (appId: string) => (await events(appId)).filter((e) => /^(did|workstation|channel|sip|whatsapp|agency|entitlements)\./.test(e.type)).map((e) => e.envelope.id ?? JSON.stringify(e.data));

/** The application's own scope for service-level calls (the HTTP route of the same name may refuse earlier). */
const appScope = (P: Party) => ({ appId: P.app._id, actor: { type: 'application' as const, id: P.app._id }, meta: {}, tenantIds: null, tokenId: `tok-${P.app._id}` });

/** Every event has a unique dedupe identity per application (nothing was published twice). */
async function assertNoDuplicateEvents(appId: string): Promise<void> {
  const rows = await W.col('event_outbox').find({ app_id: appId }).toArray();
  const ids = rows.map((r: any) => String(r._id));
  expect(new Set(ids).size).toBe(ids.length);
  const dk = rows.map((r: any) => r.dedupe_key).filter(Boolean);
  expect(new Set(dk).size).toBe(dk.length);
}

const dids = (n: string) => W.col('did_numbers').findOne({ _id: n });
const alloc = (n: string) => W.col('did_allocations').findOne({ _id: n });
const bz = () => W.h.ctx.bz;

/** One inbound call from the (stub) trunk to a DID, routed to endpoint `username`. */
const inbound = (number: string, username: string, id?: string) => ({ context: 'bz-in-jio-main', exten: number, caller: '+919000000009', args: ['ep', username], ...(id ? { id } : {}) });
const sessionOf = (a: string) => W.col('call_sessions').findOne({ a_channel_id: a });
const settled = (a: string) =>
  until(async () => {
    const d = await sessionOf(a);
    return d && ['failed', 'completed', 'canceled'].includes(d.state) ? d : null;
  });

beforeEach(async () => {
  parties.length = 0;
  W = await boot();
}, 120_000);
afterEach(async () => W.h.closeAll());

describe('1. provision -> reserve -> assign -> channels -> SIP endpoint -> dashboard', () => {
  it('every step lands in the database, the change feed and the events, and the dashboard numbers agree with the rows', async () => {
    const A = await mkParty('Xs1A', ['w1', 'w2']);
    const B = await mkParty('Xs1B', ['b1']);
    const w1 = await provision(A, 'w1');
    await provision(A, 'w2');
    expect(w1).toMatchObject({ status: 'active' });
    const row = await W.col('external_workstations').findOne({ app_id: A.app._id, workstation_id: 'w1' });
    expect(row).toMatchObject({ tenant_id: A.tenant.w1, status: 'active', agency_id: 'ag-1' });
    expect(await W.col('tenants').findOne({ _id: A.tenant.w1 })).toMatchObject({ app_id: A.app._id });
    // provisioning twice answers the same workstation (no second row, no second tenant)
    const again = await A.t.post(`${BZ}/workstations`, { workstationId: 'w1', agencyId: 'ag-1' }, key());
    expect(again.status).toBe(201);
    expect(again.body.created).toBe(false);
    expect(await W.col('external_workstations').countDocuments({ app_id: A.app._id, workstation_id: 'w1' })).toBe(1);

    const d1 = await W.did('+911140700001');
    const d2 = await W.did('+911140700002');
    // reserve -> the number leaves the pool for others, then assign with the reservation
    const rsv = await A.t.post(`${BZ}/dids/reserve`, { didId: d1, workstationId: 'w1' }, key());
    expect(rsv.status).toBe(201);
    expect(await dids('+911140700001')).toMatchObject({ allocation_status: 'reserved', reservation_id: rsv.body.id });
    const poolB = await B.t.get(`${BZ}/dids/available`);
    expect(poolB.body.items.map((x: any) => x.id)).not.toContain(d1);
    expect(poolB.body.items.map((x: any) => x.id)).toContain(d2);
    const taken = await B.t.post(`${BZ}/dids/assign`, { didId: d1, workstationId: 'b1' }, key());
    expect(taken.status).toBe(404); // b1 is not provisioned for B yet: nothing is revealed
    await provision(B, 'b1');
    const taken2 = await B.t.post(`${BZ}/dids/assign`, { didId: d1, workstationId: 'b1' }, key());
    expect([taken2.status, code(taken2)]).toEqual([404, 'not_found']); // another application's number is never revealed

    const view = await assign(A, d1, 'w1', { reservationId: rsv.body.id, setDefaultIncoming: true, setDefaultOutgoing: true });
    expect(view).toMatchObject({ id: d1, allocationStatus: 'assigned', assignment: { workstationId: 'w1', tenantId: A.tenant.w1 } });
    expect(await dids('+911140700001')).toMatchObject({ allocation_status: 'assigned', reservation_id: null });
    expect(await alloc('+911140700001')).toMatchObject({ app_id: A.app._id, tenant_id: A.tenant.w1 });
    expect(await W.col('did_reservations').findOne({ _id: rsv.body.id })).toMatchObject({ state: 'consumed' });
    expect(await W.col('did_assignment_history').countDocuments({ did: '+911140700001', ended_at: null })).toBe(1);
    expect(await W.col('external_workstations').findOne({ app_id: A.app._id, workstation_id: 'w1' })).toMatchObject({ default_incoming_did_id: d1, default_outgoing_did_id: d1 });
    await assign(A, d2, 'w1');

    // channels: dedicated 3 + burst 1; the application's committed counter follows
    const ch = await A.t.post(`${BZ}/channels/allocate`, { workstationId: 'w1', channels: 3, burst: 1 }, key());
    expect([ch.status, code(ch)]).toEqual([200, undefined]);
    expect((await W.col('app_entitlements').findOne({ _id: A.app._id })).channels_committed).toBe(3);
    expect(await W.col('channel_allocations').findOne({ _id: A.tenant.w1 })).toMatchObject({ app_id: A.app._id, channels: 3, burst: 1, in_use: 0 });

    // SIP endpoint with caller ID = d1
    const ep = await endpoint(A, 'w1', 'Front', { outboundDidId: d1, allowedPrefixes: ['+91'] });
    const va = await W.col('voice_accounts').findOne({ _id: ep.endpoint.id });
    expect(va).toMatchObject({ app_id: A.app._id, tenant_id: A.tenant.w1, workstation_id: 'w1' });
    expect(await W.col('sip_endpoints').findOne({ _id: va.endpoint_id })).toMatchObject({ outbound_did: '+911140700001', app_id: A.app._id });

    // dashboard (application) and workstation views agree with the rows
    const dash = (await A.t.get(`${BZ}/resources`).expect(200)).body;
    expect(dash.workstations).toMatchObject({ total: 2, active: 2, suspended: 0, archived: 0, decommissioned: 0 });
    expect(dash.capacity).toMatchObject({ channelsTotal: 10, channelsCommitted: 3, maxDids: 20, didsAssigned: 2 });
    expect(dash.resources.did).toMatchObject({ assigned: 2, active: 2, invalid: 0, degraded: 0, releasePending: 0 });
    expect(dash.resources.channels).toMatchObject({ allocated: 3, inUse: 0, available: 3 });
    expect(dash.resources.sipEndpoints.allocated).toBe(1);
    expect(dash.resources.whatsappCalling).toEqual({ accounts: 0, active: 0 });
    const wsRes = (await A.t.get(`${BZ}/workstations/w1/resources`).expect(200)).body;
    expect(wsRes.resources.did.assigned).toBe(2);
    expect(wsRes.resources.channels.allocated).toBe(3);
    const w2Res = (await A.t.get(`${BZ}/workstations/w2/resources`).expect(200)).body;
    expect(w2Res.resources.did.assigned).toBe(0);
    expect(w2Res.resources.channels.allocated).toBe(0);
    expect(w2Res.resources.sipEndpoints.allocated).toBe(0);
    const usage = (await A.t.get(`${BZ}/channels/usage`).expect(200)).body;
    expect(usage.channelsCommitted).toBe(3);
    // another application sees none of it
    const dashB = (await B.t.get(`${BZ}/resources`).expect(200)).body;
    expect(dashB.resources.did.assigned).toBe(0);
    expect(dashB.resources.channels.allocated).toBe(0);
    expect(dashB.resources.sipEndpoints.allocated).toBe(0);
    expect(dashB.capacity.channelsCommitted).toBe(0);
    // a workstation-bound token sees only its own numbers
    const b1 = await A.bound({ workstation_id: 'w1' });
    expect(b1.status).toBe(200);
    expect((await b1.get(`${BZ}/workstations/w1/resources`).expect(200)).body.resources.did.assigned).toBe(2);
    expect((await b1.get(`${BZ}/workstations/w2/resources`)).status).toBe(403);
    const b2 = await A.bound({ workstation_id: 'w2' });
    expect((await b2.get(`${BZ}/workstations/w2/resources`).expect(200)).body.resources.did.assigned).toBe(0);

    // change feed + events
    await assertFeedSound(A.app._id);
    const types = (await changes(A.app._id)).map((c) => c.resource_type);
    expect(types).toEqual(expect.arrayContaining(['workstation', 'did', 'channel_allocation', 'sip_endpoint']));
    expect((await events(A.app._id, 'did.reserved')).length).toBe(1);
    expect((await events(A.app._id, 'did.assigned')).map((e) => e.data.number).sort()).toEqual(['+911140700001', '+911140700002']);
    expect((await events(A.app._id, 'workstation.provisioned')).length).toBe(2); // w1 once (the repeat announces nothing), w2
    expect((await events(A.app._id, 'sip.endpoint.created')).length).toBe(1);
    await assertNoDuplicateEvents(A.app._id);
    // nothing of A reached B's feed or events
    expect((await events(B.app._id, 'did.assigned')).length).toBe(0);
    expect((await changes(B.app._id, 'channel_allocation')).length).toBe(0);
  });
});

// ----------------------------------------------------------------------------------------------------------------------------------
// shared set-up of the following scenarios

interface Desk {
  P: Party;
  ws: string;
  number: string;
  didId: string;
  epId: string;
  username: string;
  endpointRowId: string;
}

/** A workstation that is fully set up: provisioned, a number assigned and routed to a SIP endpoint, a fallback schedule on the number. */
async function desk(P: Party, ws: string, number: string, o: { provision?: boolean } = {}): Promise<Desk> {
  if (o.provision !== false) await provision(P, ws);
  const didId = await W.did(number);
  await assign(P, didId, ws);
  const ep = await endpoint(P, ws, `Desk ${ws}`, { outboundDidId: didId, allowedPrefixes: ['+91'] });
  const va = await W.col('voice_accounts').findOne({ _id: ep.endpoint.id });
  await W.h.markApplied(); // the endpoint is live in Asterisk's eyes
  await W.h.ctx.sip.updateDid(number, { routeEndpointId: va.endpoint_id }, 'owner-1');
  await W.h.ctx.voice.didRoutes.setFallback(number, { afterSec: 30, onBusy: { kind: 'reject' } }, 'owner-1');
  return { P, ws, number, didId, epId: ep.endpoint.id, username: ep.endpoint.sip.username, endpointRowId: va.endpoint_id };
}

async function liveCall(d: Desk): Promise<{ a: string; sid: string; b: string }> {
  const c = await W.h.startCall(inbound(d.number, d.username));
  await W.h.connect(c);
  return c;
}
const endCall = async (c: { a: string; sid: string; b: string }) => {
  W.h.stub.hangup(c.b);
  return until(async () => {
    const s = await W.col('call_sessions').findOne({ _id: c.sid });
    return s && s.state === 'completed' ? s : null;
  });
};
const refusedCall = async (number: string, username = 'bob') => {
  const a = W.h.stub.inbound(inbound(number, username));
  const s = await until(async () => W.col('call_sessions').findOne({ a_channel_id: a }));
  const done = await settled(a);
  return { a, s: done };
};

const opOf = async (P: Party, id: string) => (await P.t.get(`${BZ}/operations/${id}`).expect(200)).body;

describe('2. release with policy wait while a call is live, quarantine, and the next holders', () => {
  it('stays release_pending and takes no new call, finishes after the call, is quarantined, then becomes available; the next holders see nothing of the previous one', async () => {
    const A = await mkParty('Xs2A', ['w1', 'w2']);
    const B = await mkParty('Xs2B', ['b1']);
    await provision(B, 'b1');
    await provision(A, 'w2');
    const NUM = '+911140710001';
    const d = await desk(A, 'w1', NUM);
    const call = await liveCall(d);
    const sess = await W.col('call_sessions').findOne({ _id: call.sid });
    expect(sess).toMatchObject({ app_id: A.app._id, tenant_id: A.tenant.w1, did: NUM, state: 'active' });
    // a recording of that call (the row the recorder would have written) and a CDR line
    const recId = randomUUID();
    await W.col('recordings').insertOne({ _id: recId, session_id: call.sid, name: `bz-${call.sid}-1`, format: 'wav', state: 'completed', started_by: 'policy', actor_id: null, consent: { required: false, announced: false }, started_at: W.now(), ended_at: W.now(), duration_s: 5, size_bytes: 1000, sha256: 'x'.repeat(64), retention_until: null, error: null, deleted_at: null, delete_reason: null });

    // ---- release with wait
    const rel = await A.t.post(`${BZ}/dids/${d.didId}/release`, { activeCalls: 'wait' }, key());
    expect([rel.status, code(rel)]).toEqual([202, undefined]);
    const opId = rel.body.operation.id;
    expect(await dids(NUM)).toMatchObject({ allocation_status: 'release_pending' });
    expect(await W.col('did_release_jobs').findOne({ did: NUM })).toMatchObject({ state: 'waiting_calls', active_calls: 'wait' });
    expect((await opOf(A, opId)).state).toBe('waiting');
    // the number takes no new call, the running one is untouched
    const r1 = await refusedCall(NUM, d.username);
    expect(r1.s).toMatchObject({ state: 'failed', end_reason: 'rejected' });
    expect(await W.col('call_sessions').findOne({ _id: call.sid })).toMatchObject({ state: 'active' });
    // the scheduler does not finish a release that still waits for the call
    await W.h.ctx.bzScheduler.runOnce();
    expect(await dids(NUM)).toMatchObject({ allocation_status: 'release_pending' });
    expect(await alloc(NUM)).not.toBeNull();
    expect((await opOf(A, opId)).state).toBe('waiting');
    expect(await eventsFor(A.app._id, 'did.release.completed', NUM)).toHaveLength(0);
    expect(await eventsFor(A.app._id, 'did.release.requested', NUM)).toHaveLength(1);

    // ---- the call ends -> the next tick finishes the release
    await endCall(call);
    await W.h.ctx.bzScheduler.runOnce();
    const d1 = await dids(NUM);
    expect(d1).toMatchObject({ allocation_status: 'quarantined', route_endpoint_id: null });
    expect(d1.quarantine_until.getTime()).toBeGreaterThan(W.now().getTime() + 23 * HOUR);
    expect(await alloc(NUM)).toBeNull();
    expect(await W.col('did_routing').findOne({ _id: NUM })).toBeNull(); // schedule/fallback must not leak to the next holder
    expect(await W.col('did_routes').findOne({ _id: NUM })).toBeNull();
    expect((await W.col('sip_endpoints').findOne({ _id: d.endpointRowId })).outbound_did).toBeNull();
    expect(await W.col('external_workstations').findOne({ app_id: A.app._id, workstation_id: 'w1' })).toMatchObject({ default_incoming_did_id: null, default_outgoing_did_id: null });
    expect((await opOf(A, opId)).state).toBe('succeeded');
    expect(await W.col('did_release_jobs').findOne({ did: NUM })).toMatchObject({ state: 'quarantined' });
    expect(await W.col('did_quarantine_records').countDocuments({ did: NUM, ended_at: null })).toBe(1);
    const hist = await W.col('did_assignment_history').find({ did: NUM }).toArray();
    expect(hist).toHaveLength(1);
    expect(hist[0]).toMatchObject({ app_id: A.app._id, end_reason: 'released', workstation_id: 'w1' });
    expect(hist[0].ended_at).toBeInstanceOf(Date);
    // still no new call while quarantined; the finished call and its recording are untouched
    expect((await refusedCall(NUM, d.username)).s).toMatchObject({ state: 'failed', end_reason: 'rejected' });
    expect(await W.col('call_sessions').findOne({ _id: call.sid })).toMatchObject({ state: 'completed', app_id: A.app._id, tenant_id: A.tenant.w1 });
    expect(await W.col('recordings').findOne({ _id: recId })).toMatchObject({ state: 'completed' });
    for (const t of ['did.release.requested', 'did.release.completed', 'did.quarantined', 'billing.reconciled']) expect([t, (await eventsFor(A.app._id, t, NUM)).length]).toEqual([t, 1]);
    // quarantine has not elapsed: more ticks change nothing
    await advance(10 * HOUR);
    await W.h.ctx.bzScheduler.runOnce();
    expect(await dids(NUM)).toMatchObject({ allocation_status: 'quarantined' });
    expect((await A.t.post(`${BZ}/dids/assign`, { didId: d.didId, workstationId: 'w2' }, key())).status).toBe(409);
    expect((await B.t.post(`${BZ}/dids/assign`, { didId: d.didId, workstationId: 'b1' }, key())).status).toBe(409);

    // ---- quarantine elapses -> available (and announced to the applications that may take it)
    await advance(16 * HOUR);
    await W.h.ctx.bzScheduler.runOnce();
    expect(await dids(NUM)).toMatchObject({ allocation_status: 'available', quarantine_until: null });
    expect(await W.col('did_quarantine_records').findOne({ did: NUM })).toMatchObject({ outcome: 'available' });
    expect(await W.col('did_release_jobs').findOne({ did: NUM })).toMatchObject({ state: 'completed' });
    expect((await events(A.app._id, 'did.available')).filter((e) => e.data.number === NUM)).toHaveLength(1);
    expect((await events(B.app._id, 'did.available')).filter((e) => e.data.number === NUM)).toHaveLength(1);

    // ---- another workstation of the SAME application takes it
    await assign(A, d.didId, 'w2');
    const w2 = await A.bound({ workstation_id: 'w2' });
    expect(w2.status).toBe(200);
    const mine = (await w2.get(`${BZ}/dids/${d.didId}`).expect(200)).body;
    expect(mine).toMatchObject({ allocationStatus: 'assigned', assignment: { workstationId: 'w2' } });
    expect(mine.inboundVoiceAccountId ?? null).toBeNull();
    const hist2 = (await w2.get(`${BZ}/dids/${d.didId}/history`).expect(200)).body.items;
    expect(hist2).toHaveLength(1);
    expect(hist2[0]).toMatchObject({ workstationId: 'w2', endedAt: null });
    expect(JSON.stringify(hist2)).not.toContain('w1');
    // the application as a whole (unbound) keeps its own two periods, in order
    const histApp = (await A.t.get(`${BZ}/dids/${d.didId}/history`).expect(200)).body.items;
    expect(histApp).toHaveLength(2);
    expect(histApp.map((x: any) => x.workstationId)).toEqual(['w2', 'w1']);
    // routing of the previous holder is gone
    expect(await dids(NUM)).toMatchObject({ route_endpoint_id: null });
    expect(await W.col('did_routing').findOne({ _id: NUM })).toBeNull();
    expect(await W.col('did_routes').findOne({ _id: NUM })).toBeNull();
    // the previous holder's calls, CDR and recordings are not visible to the w2 token
    const callsW2 = await w2.get('/v1/calls');
    if (callsW2.status === 200) expect(JSON.stringify(callsW2.body)).not.toContain(call.sid);
    else expect(callsW2.status).toBe(403);
    for (const p of [`/v1/calls/${call.sid}`, `/v1/calls/${call.sid}/cdr`, `/v1/recordings/${recId}`]) {
      const r = await w2.get(p);
      expect([p, [403, 404].includes(r.status)]).toEqual([p, true]);
    }
    const recsW2 = await w2.get('/v1/recordings');
    if (recsW2.status === 200) expect(JSON.stringify(recsW2.body)).not.toContain(recId);
    // while the previous workstation's owner (unbound token) still reads them
    expect((await A.t.get(`/v1/calls/${call.sid}`)).status).toBe(200);
    expect((await A.t.get(`/v1/recordings/${recId}`)).status).toBe(200);

    // ---- give it back, quarantine again, and now ANOTHER application takes it
    const rel2 = await A.t.post(`${BZ}/dids/${d.didId}/release`, {}, key());
    expect(rel2.status).toBe(202);
    await W.h.ctx.bzScheduler.runOnce();
    expect(await dids(NUM)).toMatchObject({ allocation_status: 'quarantined' });
    await advance(25 * HOUR);
    await W.h.ctx.bzScheduler.runOnce();
    expect(await dids(NUM)).toMatchObject({ allocation_status: 'available' });
    await assign(B, d.didId, 'b1');
    expect(await alloc(NUM)).toMatchObject({ app_id: B.app._id, tenant_id: B.tenant.b1 });
    const histB = (await B.t.get(`${BZ}/dids/${d.didId}/history`).expect(200)).body.items;
    expect(histB).toHaveLength(1);
    expect(histB[0]).toMatchObject({ workstationId: 'b1', endedAt: null });
    // nothing of A in B's reads, change feed or events
    expect(JSON.stringify(histB)).not.toMatch(/w1|w2/);
    const callsB = await B.t.get('/v1/calls');
    expect(callsB.status).toBe(200);
    expect(JSON.stringify(callsB.body)).not.toContain(call.sid);
    for (const p of [`/v1/calls/${call.sid}`, `/v1/calls/${call.sid}/cdr`, `/v1/calls/${call.sid}/events`, `/v1/recordings/${recId}`]) {
      const r = await B.t.get(p);
      expect([p, r.status]).toEqual([p, 404]);
    }
    expect(JSON.stringify((await B.t.get('/v1/recordings').expect(200)).body)).not.toContain(recId);
    // historical recording ownership: the DID changed hands twice, the recording still belongs to A and only A reaches it
    expect((await B.t.post(`/v1/recordings/${recId}/access`, {})).status).toBe(404);
    expect((await B.t.get(`/v1/recordings?callId=${call.sid}`).expect(200)).body.items).toHaveLength(0);
    expect((await A.t.get('/v1/recordings').expect(200)).body.items.map((r: { id: string }) => r.id)).toContain(recId);
    expect((await A.t.get(`/v1/recordings/${recId}`).expect(200)).body).toMatchObject({ id: recId, callId: call.sid });
    expect(await W.col('call_sessions').findOne({ _id: call.sid })).toMatchObject({ app_id: A.app._id, tenant_id: A.tenant.w1 });
    const bAbout = (await events(B.app._id)).filter((e) => JSON.stringify(e.data).includes(NUM)).map((e) => e.type);
    expect(bAbout.sort()).toEqual(['did.assigned', 'did.available', 'did.available']); // B's pool announcements (one per time it became free) and its own assignment; none of A's release events
    expect((await events(B.app._id)).filter((e) => e.type.startsWith('did.release') || e.type === 'did.quarantined')).toEqual([]);
    const bFeed = JSON.stringify(await changes(B.app._id));
    expect(bFeed).not.toContain(A.tenant.w1);
    expect(bFeed).not.toContain(A.tenant.w2);
    expect(bFeed).not.toContain(d.epId);
    // the DID view of B carries no routing of the earlier holders
    const viewB = (await B.t.get(`${BZ}/dids/${d.didId}`).expect(200)).body;
    expect(viewB.inboundVoiceAccountId ?? null).toBeNull();
    expect(await W.col('did_assignment_history').countDocuments({ did: NUM })).toBe(3);
    expect(await W.col('did_assignment_history').countDocuments({ did: NUM, ended_at: null })).toBe(1);
    // A's history still names its own two periods only
    const histA = (await W.h.ctx.bz.didInventory.history(appScope(A), d.didId, { limit: 50 })).items;
    expect(histA).toHaveLength(2);
    await assertFeedSound(A.app._id);
    await assertFeedSound(B.app._id);
    await assertNoDuplicateEvents(A.app._id);
    await assertNoDuplicateEvents(B.app._id);
  });
});

describe('3. decommission of a workstation that holds numbers, channels, endpoints and a WhatsApp SIP account', () => {
  it('reaches succeeded through scheduler ticks, leaves nothing routable, keeps history readable and cannot be provisioned again', async () => {
    const A = await mkParty('Xs3A', ['w1', 'w2']);
    const N1 = '+911140720001';
    const N2 = '+911140720002';
    const N3 = '+911140720003';
    const d1 = await desk(A, 'w1', N1);
    const id2 = await W.did(N2);
    await assign(A, id2, 'w1');
    const d3 = await desk(A, 'w2', N3); // control workstation: must stay untouched
    expect((await A.t.post(`${BZ}/channels/allocate`, { workstationId: 'w1', channels: 3 }, key())).status).toBe(200);
    expect((await A.t.post(`${BZ}/channels/allocate`, { workstationId: 'w2', channels: 2 }, key())).status).toBe(200);
    expect((await W.col('app_entitlements').findOne({ _id: A.app._id })).channels_committed).toBe(5);
    const wa = await A.t.post(`${BZ}/whatsapp-sip/provision`, { workstationId: 'w1', phoneNumberId: '110000000070001', wabaId: '220000000070001', businessNumber: '+919810070001' }, key());
    expect([wa.status, code(wa)]).toEqual([201, undefined]);
    const waControl = await A.t.post(`${BZ}/whatsapp-sip/provision`, { workstationId: 'w2', phoneNumberId: '110000000070002', wabaId: '220000000070002', businessNumber: '+919810070002' }, key());
    expect(waControl.status).toBe(201);
    const secretBefore = await W.h.ctx.vault.getByName(`sip.endpoint.${d1.endpointRowId}`);
    const call = await liveCall(d1);
    const callId = call.sid;

    // ---- request: the live call keeps the operation waiting; the workstation takes nothing new
    const dec = await A.t.post(`${BZ}/workstations/w1/decommission`, { activeCalls: 'wait', reason: 'closing' }, key());
    expect([dec.status, code(dec)]).toEqual([202, undefined]);
    const opId = dec.body.operation.id;
    expect(await W.col('external_workstations').findOne({ app_id: A.app._id, workstation_id: 'w1' })).toMatchObject({ status: 'decommissioning' });
    await W.h.ctx.bzScheduler.runOnce();
    expect((await opOf(A, opId)).state).toBe('waiting');
    expect(await W.col('call_sessions').findOne({ _id: callId })).toMatchObject({ state: 'active' });
    expect((await refusedCall(N2, d1.username)).s).toMatchObject({ state: 'failed', end_reason: 'rejected' });
    const late = await A.t.post(`${BZ}/dids/assign`, { didId: await W.did('+911140720009'), workstationId: 'w1' }, key());
    expect(late.status).toBe(409);
    const lateEp = await A.t.post(`${BZ}/sip/endpoints`, { workstationId: 'w1', displayName: 'Late' }, key());
    expect(lateEp.status).toBe(409);

    // ---- the call ends; a few ticks finish the operation
    await endCall(call);
    let ticks = 0;
    for (; ticks < 6; ticks++) {
      await W.h.ctx.bzScheduler.runOnce();
      if ((await opOf(A, opId)).state === 'succeeded') break;
    }
    const op = await opOf(A, opId);
    expect([op.state, op.error ?? null]).toEqual(['succeeded', null]);
    expect(ticks).toBeLessThanOrEqual(3);
    expect(op.steps.map((s: any) => [s.name, s.state])).toEqual(expect.arrayContaining([['block_new_calls', 'done'], ['release_dids', 'done'], ['release_channels', 'done'], ['disconnect_whatsapp', 'done'], ['revoke_credentials', 'done'], ['remove_mapping', 'done']]));

    // ---- the workstation
    const ws = await W.col('external_workstations').findOne({ app_id: A.app._id, workstation_id: 'w1' });
    expect(ws).toMatchObject({ status: 'decommissioned', default_incoming_did_id: null, default_outgoing_did_id: null });
    expect(ws.decommissioned_at).toBeInstanceOf(Date);
    expect(await W.col('tenants').findOne({ _id: A.tenant.w1 })).toMatchObject({ status: 'disabled' });
    const app = await W.h.ctx.apps.get(A.app._id);
    expect(JSON.stringify(app.mapping)).not.toContain('"w1"');
    expect(JSON.stringify(app.mapping)).toContain('"w2"');
    // ---- numbers: quarantined, no allocation, no routing, history closed with the reason
    for (const n of [N1, N2]) {
      expect([n, await alloc(n)]).toEqual([n, null]);
      expect(await dids(n)).toMatchObject({ allocation_status: 'quarantined', route_endpoint_id: null });
      expect(await W.col('did_routing').findOne({ _id: n })).toBeNull();
      expect(await W.col('did_routes').findOne({ _id: n })).toBeNull();
      expect(await W.col('did_assignment_history').findOne({ did: n, app_id: A.app._id })).toMatchObject({ end_reason: 'decommissioned', workstation_id: 'w1' });
      expect(await W.col('did_assignment_history').countDocuments({ did: n, ended_at: null })).toBe(0);
      expect((await W.h.ctx.voice.didRoutes.admission({ trunk: 'jio-main', exten: n })).action).toBe('reject');
      expect([n, (await refusedCall(n, d1.username)).s]).toEqual([n, expect.objectContaining({ state: 'failed', end_reason: 'rejected' })]);
      for (const t of ['did.release.completed', 'did.quarantined']) expect([t, (await eventsFor(A.app._id, t, n)).length]).toEqual([t, 1]);
    }
    // ---- channels
    expect(await W.col('channel_allocations').findOne({ _id: A.tenant.w1 })).toBeNull();
    expect((await W.col('app_entitlements').findOne({ _id: A.app._id })).channels_committed).toBe(2);
    expect(await W.col('channel_reservations').countDocuments({ tenant_id: A.tenant.w1 })).toBe(0);
    // ---- endpoints: off, password replaced, accounts pending
    const va = await W.col('voice_accounts').findOne({ _id: d1.epId });
    expect(va).toMatchObject({ desired_enabled: false });
    expect(await W.col('sip_endpoints').findOne({ _id: d1.endpointRowId })).toMatchObject({ enabled: false });
    expect(await W.h.ctx.vault.getByName(`sip.endpoint.${d1.endpointRowId}`)).not.toBe(secretBefore);
    const stillEp = await refusedCall(N3, d1.username); // the endpoint of w1 takes no call even when addressed directly
    expect(stillEp.s.state).toBe('failed');
    // ---- WhatsApp: connection disabled and out of routing; control untouched
    expect(await W.col('meta_connections').findOne({ _id: wa.body.id })).toMatchObject({ state: 'disabled', route: { kind: 'none' }, outbound_enabled: false });
    expect(await W.col('meta_connections').findOne({ _id: waControl.body.id })).not.toMatchObject({ state: 'disabled' });
    // ---- the control workstation is untouched
    expect(await dids(N3)).toMatchObject({ allocation_status: 'assigned' });
    expect(await alloc(N3)).toMatchObject({ tenant_id: A.tenant.w2 });
    expect(await W.col('sip_endpoints').findOne({ _id: d3.endpointRowId })).toMatchObject({ enabled: true });
    expect(await W.col('channel_allocations').findOne({ _id: A.tenant.w2 })).toMatchObject({ channels: 2 });
    expect(await W.col('external_workstations').findOne({ app_id: A.app._id, workstation_id: 'w2' })).toMatchObject({ status: 'active' });
    // ---- history stays readable; the id is gone for good
    const got = await A.t.get(`${BZ}/workstations/w1`);
    expect([got.status, got.body.status]).toEqual([200, 'decommissioned']);
    const hist = await W.h.ctx.bz.didInventory.history(appScope(A), d1.didId, { limit: 50 });
    expect(hist.items[0]).toMatchObject({ workstationId: 'w1', endReason: 'decommissioned' });
    expect((await A.t.get(`/v1/calls/${callId}`)).status).toBe(200);
    expect((await A.t.get(`${BZ}/workstations/w1/usage`)).status).toBe(200);
    const again = await A.t.post(`${BZ}/workstations`, { workstationId: 'w1', agencyId: 'ag-1' }, key());
    expect([again.status, code(again)]).toEqual([409, 'workstation_decommissioned']);
    expect(await W.col('external_workstations').countDocuments({ app_id: A.app._id, workstation_id: 'w1' })).toBe(1);
    const again2 = await A.t.post(`${BZ}/workstations/w1/decommission`, {}, key());
    expect([again2.status, code(again2)]).toEqual([409, 'workstation_decommissioned']);
    // ---- feed and events: the decommission is announced once; nothing was published twice
    expect((await events(A.app._id, 'workstation.decommissioned')).filter((e) => e.data.workstationId === 'w1' || JSON.stringify(e.data).includes('w1'))).toHaveLength(1);
    await assertFeedSound(A.app._id);
    await assertNoDuplicateEvents(A.app._id);
    const lastWs = (await changes(A.app._id, 'workstation')).filter((c) => c.workstation_id === 'w1').pop();
    expect(lastWs.data).toMatchObject({ status: 'decommissioned' });
    // ticks after the end change nothing
    const nEvents = await stableEvents(A.app._id);
    const nChanges = (await changes(A.app._id)).length;
    await W.h.ctx.bzScheduler.runOnce();
    await W.h.ctx.bzScheduler.runOnce();
    expect(await stableEvents(A.app._id)).toEqual(nEvents);
    expect((await changes(A.app._id)).length).toBe(nChanges);
  });
});

describe('4. DID replace through the real lifecycle, release and inventory services', () => {
  it('moves routing, defaults and caller ID to the replacement, quarantines the old number, and announces each thing once', async () => {
    const A = await mkParty('Xs4A', ['w1']);
    const OLD = '+911140730001';
    const NEW = '+911140730002';
    const d = await desk(A, 'w1', OLD);
    const newId = await W.did(NEW);
    await A.t.patch(`${BZ}/workstations/w1`, { defaultIncomingDidId: d.didId, defaultOutgoingDidId: d.didId }).expect(200);
    expect(await W.col('did_routing').findOne({ _id: OLD })).not.toBeNull();
    const r = await A.t.post(`${BZ}/dids/${d.didId}/replace`, { replacementDidId: newId, reason: 'number blocked' }, key());
    expect([r.status, code(r)]).toEqual([202, undefined]);
    const opId = r.body.operation.id;
    for (let i = 0; i < 4 && (await opOf(A, opId)).state !== 'succeeded'; i++) await W.h.ctx.bzScheduler.runOnce();
    const op = await opOf(A, opId);
    expect([op.state, op.error ?? null]).toEqual(['succeeded', null]);
    expect(op.steps.map((s: any) => [s.name, s.state])).toEqual(expect.arrayContaining([['select', 'done'], ['assign', 'done'], ['copy_routing', 'done'], ['release_old', 'done'], ['complete', 'done']]));
    // routing moved
    expect(await dids(NEW)).toMatchObject({ allocation_status: 'assigned', route_endpoint_id: d.endpointRowId });
    expect(await dids(OLD)).toMatchObject({ allocation_status: 'quarantined', route_endpoint_id: null });
    expect(await alloc(NEW)).toMatchObject({ app_id: A.app._id, tenant_id: A.tenant.w1 });
    expect(await alloc(OLD)).toBeNull();
    expect(await W.col('did_routing').findOne({ _id: NEW })).toMatchObject({ fallback: { after_sec: 30 } });
    expect(await W.col('did_routing').findOne({ _id: OLD })).toBeNull();
    // defaults and caller ID moved
    expect(await W.col('external_workstations').findOne({ app_id: A.app._id, workstation_id: 'w1' })).toMatchObject({ default_incoming_did_id: newId, default_outgoing_did_id: newId });
    expect(await W.col('sip_endpoints').findOne({ _id: d.endpointRowId })).toMatchObject({ outbound_did: NEW });
    // history: old period closed as replaced and linked, new period open and linked back
    expect(await W.col('did_assignment_history').findOne({ did: OLD })).toMatchObject({ end_reason: 'replaced', replaced_by: NEW });
    expect(await W.col('did_assignment_history').findOne({ did: NEW })).toMatchObject({ ended_at: null, replaces: OLD });
    // the number really takes the call now (inbound to NEW reaches the endpoint), the old one refuses
    const c = await W.h.startCall(inbound(NEW, d.username));
    await W.h.connect(c);
    expect(await W.col('call_sessions').findOne({ _id: c.sid })).toMatchObject({ did: NEW, app_id: A.app._id, tenant_id: A.tenant.w1 });
    await endCall(c);
    expect((await refusedCall(OLD, d.username)).s).toMatchObject({ state: 'failed', end_reason: 'rejected' });
    // events once each
    expect((await eventsFor(A.app._id, 'did.release.completed', OLD)).length).toBe(1);
    expect((await eventsFor(A.app._id, 'did.quarantined', OLD)).length).toBe(1);
    expect((await eventsFor(A.app._id, 'did.release.requested', OLD)).length).toBe(1);
    expect((await events(A.app._id, 'did.replacement.completed')).filter((e) => e.data.newNumber === NEW && e.data.oldNumber === OLD)).toHaveLength(1);
    expect((await eventsFor(A.app._id, 'did.assigned', NEW)).length).toBe(1);
    await assertFeedSound(A.app._id);
    await assertNoDuplicateEvents(A.app._id);
    const before = await stableEvents(A.app._id);
    await W.h.ctx.bzScheduler.runOnce();
    expect(await stableEvents(A.app._id)).toEqual(before);
    // asking again for the number that was already replaced is refused (it is not this workstation's any more), no second job
    const second = await A.t.post(`${BZ}/dids/${d.didId}/replace`, { replacementDidId: newId }, key());
    expect(second.status).toBe(404);
    expect(await W.col('did_release_jobs').countDocuments({ did: OLD })).toBe(1);
  });

  it('a replace whose replacement is taken by another application in between fails cleanly and changes nothing of the old number', async () => {
    const A = await mkParty('Xs4B', ['w1']);
    const B = await mkParty('Xs4C', ['b1']);
    await provision(B, 'b1');
    const OLD = '+911140731001';
    const TAKEN = '+911140731002';
    const d = await desk(A, 'w1', OLD);
    const takenId = await W.did(TAKEN);
    await A.t.patch(`${BZ}/workstations/w1`, { defaultIncomingDidId: d.didId }).expect(200);
    const snapshot = async () => ({
      did: await dids(OLD),
      alloc: await alloc(OLD),
      routing: await W.col('did_routing').findOne({ _id: OLD }),
      ep: await W.col('sip_endpoints').findOne({ _id: d.endpointRowId }),
      ws: await W.col('external_workstations').findOne({ app_id: A.app._id, workstation_id: 'w1' }),
      hist: await W.col('did_assignment_history').find({ did: OLD }).toArray(),
    });
    const before = await snapshot();
    // the interleaving: B takes the replacement right after A's replace validated it and before its assign step
    const ops = W.h.ctx.bz.operations as any;
    const orig = ops.step.bind(ops);
    let fired = false;
    ops.step = async (...a: any[]) => {
      if (!fired && a[1] === 'assign' && a[2] === 'running') {
        fired = true;
        await assign(B, takenId, 'b1');
      }
      return orig(...a);
    };
    let r: request.Response;
    try {
      r = await A.t.post(`${BZ}/dids/${d.didId}/replace`, { replacementDidId: takenId }, key());
    } finally {
      ops.step = orig;
    }
    expect(fired).toBe(true);
    expect([r.status, code(r)]).toEqual([202, undefined]);
    const op = await opOf(A, r.body.operation.id);
    expect(op.state).toBe('failed');
    expect(op.error).toMatchObject({ code: 'did_not_available' });
    // B holds it, nothing of A's changed
    expect(await alloc(TAKEN)).toMatchObject({ app_id: B.app._id });
    const after = await snapshot();
    expect(after.did).toEqual(before.did);
    expect(after.alloc).toEqual(before.alloc);
    expect(after.routing).toEqual(before.routing);
    expect(after.ep).toEqual(before.ep);
    expect(after.ws).toEqual(before.ws);
    expect(after.hist).toEqual(before.hist);
    expect(await W.col('did_release_jobs').countDocuments({ did: OLD })).toBe(0);
    expect(await W.col('did_assignment_history').countDocuments({ did: TAKEN, app_id: A.app._id })).toBe(0);
    expect((await events(A.app._id, 'did.replacement.completed')).length).toBe(0);
    expect((await events(A.app._id, 'did.release.requested')).length).toBe(0);
    // and a second ask is refused up front
    const again = await A.t.post(`${BZ}/dids/${d.didId}/replace`, { replacementDidId: takenId }, key());
    expect(again.status).toBe(404); // another application's number is not revealed
    // the old number still takes calls
    const c = await W.h.startCall(inbound(OLD, d.username));
    await W.h.connect(c);
    await endCall(c);
    // the scheduler leaves the failed operation alone
    await W.h.ctx.bzScheduler.runOnce();
    expect((await opOf(A, r.body.operation.id)).state).toBe('failed');
    await assertFeedSound(A.app._id);
    await assertFeedSound(B.app._id);
  });
});

describe('history of a number the application released', () => {
  it('stays readable over HTTP after the release (the service documents it: "a DID this application released still has its history here")', async () => {
    const A = await mkParty('XsHist', ['w1']);
    const d = await desk(A, 'w1', '+911140740001');
    expect((await A.t.post(`${BZ}/dids/${d.didId}/release`, {}, key())).status).toBe(202);
    await W.h.ctx.bzScheduler.runOnce();
    expect(await dids('+911140740001')).toMatchObject({ allocation_status: 'quarantined' });
    // the service answers
    const viaService = await W.h.ctx.bz.didInventory.history(appScope(A), d.didId, { limit: 50 });
    expect(viaService.items).toHaveLength(1);
    // the public route must answer the same
    const r = await A.t.get(`${BZ}/dids/${d.didId}/history`);
    expect([r.status, code(r)]).toEqual([200, undefined]);
    expect(r.body.items).toHaveLength(1);
    expect(r.body.items[0]).toMatchObject({ workstationId: 'w1', endReason: 'released' });
  });
});

describe('5. suspended workstation and suspended application', () => {
  it('a suspended workstation blocks inbound calls and writes, and reactivation restores exactly the earlier state', async () => {
    const A = await mkParty('Xs5A', ['w1', 'w2']);
    const NUM = '+911140750001';
    const d = await desk(A, 'w1', NUM);
    await provision(A, 'w2');
    // a second endpoint the owner switched off before: it must stay off through suspend and reactivate
    const ep2 = await endpoint(A, 'w1', 'Owner off');
    await W.h.ctx.tenancy.setVoiceAccountEnabled(A.app, ep2.endpoint.id, false, { type: 'owner', id: 'owner-1' });
    expect((await A.t.post(`${BZ}/channels/allocate`, { workstationId: 'w1', channels: 2 }, key())).status).toBe(200);
    const wa = await A.t.post(`${BZ}/whatsapp-sip/provision`, { workstationId: 'w1', phoneNumberId: '110000000075001', wabaId: '220000000075001', businessNumber: '+919810075001' }, key());
    expect(wa.status).toBe(201);
    // give the connection a real route (a voice account of the workstation) so that suspend has something to take away and restore
    const routed = await W.h.ctx.meta.connections.setRoute(wa.body.id, { kind: 'voice_account', voiceAccountId: d.epId }, { type: 'owner', id: 'owner-1' }, {}, { appId: A.app._id }).catch((e: Error) => e);
    const routeBefore = (await W.col('meta_connections').findOne({ _id: wa.body.id })).route;
    const accounts = async () => (await W.col('voice_accounts').find({ app_id: A.app._id }).sort({ _id: 1 }).toArray()).map((a: any) => [a._id, a.desired_enabled, a.disabled_by ?? null]);
    const endpoints = async () => (await W.col('sip_endpoints').find({ app_id: A.app._id }).sort({ _id: 1 }).toArray()).map((e: any) => [e._id, e.enabled]);
    const accBefore = await accounts();
    const epBefore = await endpoints();
    const allocBefore = await W.col('channel_allocations').findOne({ _id: A.tenant.w1 });
    const didBefore = await dids(NUM);
    void didBefore; // the version is not compared: a successful call refreshes last_success_at through the health hook
    const allocDidBefore = await alloc(NUM);
    const wsBefore = await W.col('external_workstations').findOne({ app_id: A.app._id, workstation_id: 'w1' });
    const call0 = await W.h.startCall(inbound(NUM, d.username)); // admitted while active
    await W.h.connect(call0);
    await endCall(call0);

    const sus = await A.t.post(`${BZ}/workstations/w1/suspend`, { reason: 'unpaid' }, key());
    expect([sus.status, sus.body.status]).toEqual([200, 'suspended']);
    W.h.ctx.voice.didRoutes.invalidate(); // see the test "suspend and reactivate reach the inbound gate at once" for why this scenario does it by hand
    // inbound gate
    expect((await W.h.ctx.voice.didRoutes.admission({ trunk: 'jio-main', exten: NUM })).action).toBe('reject');
    expect((await refusedCall(NUM, d.username)).s).toMatchObject({ state: 'failed', end_reason: 'rejected' });
    // everything of the workstation is off, nothing was released or deleted
    expect(await dids(NUM)).toMatchObject({ allocation_status: 'assigned' });
    expect(await alloc(NUM)).toEqual(allocDidBefore);
    expect(await W.col('channel_allocations').findOne({ _id: A.tenant.w1 })).toEqual(allocBefore);
    expect((await W.col('sip_endpoints').findOne({ _id: d.endpointRowId })).enabled).toBe(false);
    expect((await W.col('meta_connections').findOne({ _id: wa.body.id })).route.kind).toBe('none');
    // writes of the suspended workstation are refused
    const w = async (r: request.Test) => {
      const x = await r;
      return [x.status, code(x)];
    };
    expect(await w(A.t.post(`${BZ}/dids/assign`, { didId: await W.did('+911140750009'), workstationId: 'w1' }, key()))).toEqual([409, 'workstation_not_active']);
    expect(await w(A.t.post(`${BZ}/sip/endpoints`, { workstationId: 'w1', displayName: 'X' }, key()))).toEqual([409, 'workstation_not_active']);
    expect((await w(A.t.post(`${BZ}/whatsapp-sip/provision`, { workstationId: 'w1', phoneNumberId: '110000000075009', wabaId: '220000000075001', businessNumber: '+919810075009' }, key())))[0]).toBe(409);
    // a token bound to the suspended workstation can not place or change anything
    const tok = await A.bound({ workstation_id: 'w1' });
    if (tok.status === 200) {
      const wr = await tok.post('/v1/calls', { from: d.epId, to: '+919811111111' });
      expect([wr.status >= 400, wr.status]).toEqual([true, wr.status]);
    }
    // the other workstation of the same application keeps working
    expect((await W.col('external_workstations').findOne({ app_id: A.app._id, workstation_id: 'w2' })).status).toBe('active');
    expect((await A.t.post(`${BZ}/dids/assign`, { didId: await W.did('+911140750010'), workstationId: 'w2' }, key())).status).toBe(200);
    // suspending again is a no-op
    expect((await A.t.post(`${BZ}/workstations/w1/suspend`, {}, key())).status).toBe(200);
    expect((await events(A.app._id, 'workstation.suspended')).filter((e) => JSON.stringify(e.data).includes('w1'))).toHaveLength(1);

    // ---- reactivate: exactly the earlier state
    const rea = await A.t.post(`${BZ}/workstations/w1/reactivate`, {}, key());
    expect([rea.status, rea.body.status]).toEqual([200, 'active']);
    W.h.ctx.voice.didRoutes.invalidate();
    expect(await accounts()).toEqual(accBefore);
    expect(await endpoints()).toEqual(epBefore);
    expect((await W.col('meta_connections').findOne({ _id: wa.body.id })).route).toEqual(routeBefore);
    expect(await W.col('channel_allocations').findOne({ _id: A.tenant.w1 })).toEqual(allocBefore);
    expect(await dids(NUM)).toMatchObject({ allocation_status: 'assigned' });
    expect(await alloc(NUM)).toEqual(allocDidBefore);
    const wsAfter = await W.col('external_workstations').findOne({ app_id: A.app._id, workstation_id: 'w1' });
    expect(wsAfter).toMatchObject({ status: 'active', default_incoming_did_id: wsBefore.default_incoming_did_id, default_outgoing_did_id: wsBefore.default_outgoing_did_id, suspended_at: null });
    expect(wsAfter.suspension ?? null).toBeNull();
    expect((await W.col('sip_endpoints').findOne({ _id: ep2.endpoint.id })) ?? null).toBeDefined();
    const c = await W.h.startCall(inbound(NUM, d.username)); // takes calls again
    await W.h.connect(c);
    await endCall(c);
    expect((await events(A.app._id, 'workstation.reactivated')).filter((e) => JSON.stringify(e.data).includes('w1'))).toHaveLength(1);
    void routed;
    await assertFeedSound(A.app._id);
    await assertNoDuplicateEvents(A.app._id);
  });

  it('a disabled application loses its tokens and its endpoints take no call; enabling it restores exactly the earlier state', async () => {
    const A = await mkParty('Xs5B', ['w1']);
    const B = await mkParty('Xs5C', ['b1']);
    await provision(B, 'b1');
    const NUM = '+911140751001';
    const d = await desk(A, 'w1', NUM);
    const ep2 = await endpoint(A, 'w1', 'Owner off');
    await W.h.ctx.tenancy.setVoiceAccountEnabled(A.app, ep2.endpoint.id, false, { type: 'owner', id: 'owner-1' });
    const dB = await desk(B, 'b1', '+911140751002', { provision: false });
    const endpoints = async (appId: string) => (await W.col('sip_endpoints').find({ app_id: appId }).sort({ _id: 1 }).toArray()).map((e: any) => [e._id, e.enabled, e.suspended_by ?? null]);
    const aBefore = await endpoints(A.app._id);
    const bBefore = await endpoints(B.app._id);
    const live = await liveCall(d); // a running call is ended by the disable
    expect((await A.t.get(`${BZ}/resources`)).status).toBe(200);

    await W.h.ctx.apps.setStatus(A.app._id, 'disabled', 'owner-1');
    // token refused, writes refused
    for (const r of [await A.t.get(`${BZ}/resources`), await A.t.post(`${BZ}/dids/assign`, { didId: d.didId, workstationId: 'w1' }, key()), await A.t.get(`${BZ}/dids`)]) expect(r.status).toBe(401);
    const mint = await W.h.v1().post('/v1/auth/token').send({ grant_type: 'client_credentials', client_id: 'x', client_secret: 'y' });
    expect(mint.status).toBeGreaterThanOrEqual(400);
    // the inbound gate: the endpoints are switched off, the running call ended, the number takes no call
    const ended = await until(async () => {
      const s = await W.col('call_sessions').findOne({ _id: live.sid });
      return s && ['completed', 'failed'].includes(s.state) ? s : null;
    });
    expect(ended.app_id).toBe(A.app._id);
    expect((await W.col('sip_endpoints').findOne({ _id: d.endpointRowId })).enabled).toBe(false);
    const r1 = await refusedCall(NUM, d.username);
    expect(r1.s.state).toBe('failed');
    expect(r1.s.legs ?? []).toHaveLength(1); // only the caller leg ever existed: nothing was dialled
    // the other application is unaffected
    expect(await endpoints(B.app._id)).toEqual(bBefore);
    expect((await B.t.get(`${BZ}/resources`)).status).toBe(200);
    const cB = await W.h.startCall(inbound('+911140751002', dB.username));
    await W.h.connect(cB);
    await endCall(cB);
    // the scheduler works through a disabled application without harm and without events about it
    const evBefore = await stableEvents(A.app._id);
    await W.h.ctx.bzScheduler.runOnce();
    expect(await stableEvents(A.app._id)).toEqual(evBefore);
    expect(await dids(NUM)).toMatchObject({ allocation_status: 'assigned' });
    expect(await alloc(NUM)).toMatchObject({ app_id: A.app._id });

    // ---- enable again: exactly the earlier state (the owner-disabled endpoint stays off)
    await W.h.ctx.apps.setStatus(A.app._id, 'active', 'owner-1');
    await A.refresh();
    expect(await endpoints(A.app._id)).toEqual(aBefore);
    expect((await A.t.get(`${BZ}/resources`)).status).toBe(200);
    const c = await W.h.startCall(inbound(NUM, d.username));
    await W.h.connect(c);
    await endCall(c);
    await assertFeedSound(A.app._id);
    await assertNoDuplicateEvents(A.app._id);
  });
});

describe('suspend and reactivate reach the inbound gate at once', () => {
  it('a suspended workstation stops taking calls immediately and a reactivated one takes them again immediately (no 10 s cache window)', async () => {
    const A = await mkParty('XsGate', ['w1']);
    const NUM = '+911140752001';
    const d = await desk(A, 'w1', NUM);
    const gate = () => W.h.ctx.voice.didRoutes.admission({ trunk: 'jio-main', exten: NUM });
    expect((await gate()).action).toBe('continue'); // warms the gate's cache, like any call that came in before
    expect((await A.t.post(`${BZ}/workstations/w1/suspend`, {}, key())).status).toBe(200);
    expect((await gate()).action).toBe('reject');
    expect((await refusedCall(NUM, d.username)).s).toMatchObject({ state: 'failed', end_reason: 'rejected' });
    expect((await A.t.post(`${BZ}/workstations/w1/reactivate`, {}, key())).status).toBe(200);
    expect((await gate()).action).toBe('continue');
  });
});

describe('6. concurrency across services', () => {
  it('ten parallel assigns of one number from two applications end with exactly one holder, one history row and one event', async () => {
    const A = await mkParty('Xs6A', ['w1', 'w2']);
    const B = await mkParty('Xs6B', ['b1', 'b2']);
    await provision(A, 'w1');
    await provision(A, 'w2');
    await provision(B, 'b1');
    await provision(B, 'b2');
    const NUM = '+911140760001';
    const id = await W.did(NUM);
    const v0 = (await dids(NUM)).version;
    const calls = [
      ...[0, 1, 2, 3, 4].map(() => A.t.post(`${BZ}/dids/assign`, { didId: id, workstationId: 'w1' }, key())),
      ...[0, 1, 2, 3, 4].map(() => B.t.post(`${BZ}/dids/assign`, { didId: id, workstationId: 'b1' }, key())),
    ];
    const res = await Promise.all(calls);
    expect(res.map((r) => r.status).filter((s) => s >= 500)).toEqual([]);
    const ok = res.map((r, i) => [i < 5 ? 'A' : 'B', r.status] as const).filter(([, s]) => s === 200);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(new Set(ok.map(([w]) => w)).size).toBe(1); // only one application ever got a 200
    const winner = ok[0]![0] === 'A' ? A : B;
    const loser = winner === A ? B : A;
    for (const r of res.filter((_, i) => (i < 5 ? 'A' : 'B') !== (winner === A ? 'A' : 'B'))) expect([r.status, code(r)]).toEqual([404, 'not_found']); // the loser is another application: it cannot tell the number is held
    expect(await W.col('did_allocations').countDocuments({ _id: NUM })).toBe(1);
    expect(await alloc(NUM)).toMatchObject({ app_id: winner.app._id, tenant_id: winner.tenant[winner === A ? 'w1' : 'b1'] });
    expect(await W.col('did_assignment_history').countDocuments({ did: NUM })).toBe(1);
    expect(await W.col('did_assignment_history').countDocuments({ did: NUM, ended_at: null, app_id: winner.app._id })).toBe(1);
    expect((await dids(NUM)).version).toBe(v0 + 1);
    expect((await events(winner.app._id, 'did.assigned')).filter((e) => e.data.number === NUM)).toHaveLength(1);
    expect((await events(loser.app._id)).filter((e) => JSON.stringify(e.data).includes(NUM) && e.type !== 'did.available')).toEqual([]);
    expect((await changes(winner.app._id, 'did')).length).toBe(1);
    expect((await changes(loser.app._id, 'did')).length).toBe(0);
    await assertFeedSound(A.app._id);
    await assertFeedSound(B.app._id);
    await assertNoDuplicateEvents(winner.app._id);

    // the same, one application, two different workstations: one wins, the other is told to use transfer
    const NUM2 = '+911140760002';
    const id2 = await W.did(NUM2);
    const two = await Promise.all([A.t.post(`${BZ}/dids/assign`, { didId: id2, workstationId: 'w1' }, key()), A.t.post(`${BZ}/dids/assign`, { didId: id2, workstationId: 'w2' }, key())]);
    expect(two.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await W.col('did_assignment_history').countDocuments({ did: NUM2 })).toBe(1);
    expect((await events(A.app._id, 'did.assigned')).filter((e) => e.data.number === NUM2)).toHaveLength(1);
  });

  it('parallel channel allocations of workstations against a total that only fits some of them never overcommit', async () => {
    const A = await mkParty('Xs6C', ['w1', 'w2', 'w3', 'w4'], { ...SELF, channelsTotal: 5 });
    for (const w of ['w1', 'w2', 'w3', 'w4']) await provision(A, w);
    // two workstations of 4 channels against a total of 5: exactly one fits
    const two = await Promise.all([A.t.post(`${BZ}/channels/allocate`, { workstationId: 'w1', channels: 4 }, key()), A.t.post(`${BZ}/channels/allocate`, { workstationId: 'w2', channels: 4 }, key())]);
    expect(two.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(two.find((r) => r.status === 409)!.body.error.code).toBe('capacity_exceeded');
    expect((await W.col('app_entitlements').findOne({ _id: A.app._id })).channels_committed).toBe(4);
    expect(await W.col('channel_allocations').countDocuments({ app_id: A.app._id })).toBe(1);
    const sum = async () => (await W.col('channel_allocations').find({ app_id: A.app._id }).toArray()).reduce((n: number, a: any) => n + a.channels, 0);
    expect(await sum()).toBe(4);
    // release the winner and race four workstations of 2 channels against 5: exactly two fit
    const winnerWs = (two[0]!.status === 200 ? 'w1' : 'w2') as string;
    expect((await A.t.post(`${BZ}/channels/release`, { workstationId: winnerWs }, key())).status).toBe(200);
    expect((await W.col('app_entitlements').findOne({ _id: A.app._id })).channels_committed).toBe(0);
    const four = await Promise.all(['w1', 'w2', 'w3', 'w4'].map((w) => A.t.post(`${BZ}/channels/allocate`, { workstationId: w, channels: 2 }, key())));
    expect(four.map((r) => r.status).filter((s) => s >= 500)).toEqual([]);
    expect(four.filter((r) => r.status === 200)).toHaveLength(2);
    expect(four.filter((r) => r.status !== 200).every((r) => r.status === 409 && r.body.error.code === 'capacity_exceeded')).toBe(true);
    expect((await W.col('app_entitlements').findOne({ _id: A.app._id })).channels_committed).toBe(4);
    expect(await sum()).toBe(4);
    // the reconciler agrees (no drift to repair)
    await W.h.ctx.bzScheduler.runOnce();
    expect((await W.col('app_entitlements').findOne({ _id: A.app._id })).channels_committed).toBe(4);
    // the dashboard shows the same figures
    const dash = (await A.t.get(`${BZ}/resources`).expect(200)).body;
    expect(dash.capacity).toMatchObject({ channelsTotal: 5, channelsCommitted: 4 });
    expect(dash.resources.channels.allocated).toBe(4);
    await assertFeedSound(A.app._id);
  });
});

describe('7. billing idempotency', () => {
  const ymd = (d: Date) => d.toISOString().slice(0, 10);
  /** Moves the clock to 12:00 UTC of the day `days` after the current one. */
  const toNoon = async (days: number) => {
    const n = W.now();
    await advance(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + days, 12) - n.getTime());
  };
  const snapshot = async (appIds: string[]) => ({
    usage: (await W.col('usage_records').find({}).sort({ _id: 1 }).toArray()).map((r: any) => [r._id, r.kind, r.quantity, r.app_id, r.status]),
    events: await Promise.all(appIds.map(async (a) => (await W.col('event_outbox').find({ app_id: a, type: { $in: ['usage.updated', 'billing.reconciled'] } }).toArray()).map((r: any) => String(r._id)).sort())),
    cursor: await W.col('server_settings').findOne({ _id: 'billing.cursor' }),
  });
  const pass = async () => {
    await W.h.ctx.billing.rater.run();
    await W.h.ctx.bz.resources.tick();
  };

  it('running resources.tick() and the rater twice for the same days creates no duplicate usage records and no duplicate events', async () => {
    const A = await mkParty('Xs7A', ['w1'], { ...SELF, quarantineDays: 0 });
    const B = await mkParty('Xs7B', ['b1']);
    await provision(B, 'b1');
    const NUM = '+911140770001';
    const d = await desk(A, 'w1', NUM);
    const call = await liveCall(d);
    await endCall(call);
    const A_APP = A.app._id;
    await toNoon(2);
    const day1 = ymd(new Date(W.now().getTime() - 24 * HOUR));

    await pass();
    const s1 = await snapshot([A_APP, B.app._id]);
    const rental = (await W.col('usage_records').find({ kind: 'did_rental', app_id: A_APP }).toArray()) as any[];
    expect(rental.map((r) => r._id)).toEqual([`did:${NUM}:${day1}`]);
    expect(rental[0]).toMatchObject({ quantity: 1, tenant_id: A.tenant.w1, quantity_unit: 'day' });
    const legs = (await W.col('usage_records').find({ kind: 'call_leg', session_id: call.sid }).toArray()) as any[];
    expect(legs.length).toBeGreaterThanOrEqual(2);
    expect(new Set(legs.map((l) => l._id)).size).toBe(legs.length);
    expect(legs.every((l) => l.app_id === A_APP && l.tenant_id === A.tenant.w1)).toBe(true);
    expect((await W.col('usage_records').find({ app_id: B.app._id }).toArray()).length).toBe(0); // nothing billed to another application
    // a first reconciliation of the closed day says ok
    const rec1 = (await events(A_APP, 'billing.reconciled')).filter((e) => e.data.day === day1);
    expect(rec1.map((e) => e.data.status)).toEqual(['ok']);
    expect(rec1[0]!.data).toMatchObject({ didRentalExpected: 1, didRentalRecorded: 1, didRentalMissing: 0 });
    expect((await events(A_APP, 'usage.updated')).length).toBe(1);

    // the same again, by every path that can run it: rater, resources, the scheduler
    await pass();
    await W.h.ctx.bzScheduler.runOnce();
    await pass();
    await Promise.all([W.h.ctx.billing.rater.run(), W.h.ctx.bz.resources.tick(), W.h.ctx.bz.resources.tick()]);
    const s2 = await snapshot([A_APP, B.app._id]);
    expect(s2.usage).toEqual(s1.usage);
    expect(s2.events).toEqual(s1.events);
    // the usage report counts the rental once
    const rep = await A.t.get(`${BZ}/usage?from=${day1}&to=${day1}`);
    expect([rep.status, code(rep)]).toEqual([200, undefined]);
    expect(rep.body.totals.did.rentalDays).toBe(1);

    // ---- hand-over inside one day: the number goes to another application at noon (quarantine of 0 days)
    expect((await A.t.post(`${BZ}/dids/${d.didId}/release`, {}, key())).status).toBe(202);
    await W.h.ctx.bzScheduler.runOnce();
    await W.h.ctx.bzScheduler.runOnce();
    expect(await dids(NUM)).toMatchObject({ allocation_status: 'available' });
    await assign(B, d.didId, 'b1');
    const day2 = ymd(W.now());
    await toNoon(1);
    await pass();
    const rentals2 = (await W.col('usage_records').find({ kind: 'did_rental', occurred_at: new Date(`${day2}T00:00:00.000Z`) }).toArray()) as any[];
    expect(rentals2).toHaveLength(2);
    expect(rentals2.map((r) => r._id).every((id: string) => id.startsWith(`ext:didrent:${NUM.replace('+', '')}:${day2}:`))).toBe(true);
    expect(rentals2.map((r) => r.app_id).sort()).toEqual([A_APP, B.app._id].sort());
    const total = rentals2.reduce((n, r) => n + r.quantity, 0);
    expect(total).toBeGreaterThan(0.99);
    expect(total).toBeLessThanOrEqual(1.000001); // never more than one day for one number
    const s3 = await snapshot([A_APP, B.app._id]);
    await pass();
    await W.h.ctx.bzScheduler.runOnce();
    await pass();
    expect(await snapshot([A_APP, B.app._id])).toEqual(s3);
    for (const P of [A, B]) {
      const rec = (await events(P.app._id, 'billing.reconciled')).filter((e) => e.data.day === day2);
      expect([P.app.name, rec.map((e) => e.data.status)]).toEqual([P.app.name, ['ok']]);
    }
    await assertNoDuplicateEvents(A_APP);
    await assertNoDuplicateEvents(B.app._id);
  });
});

describe('8. the scheduler jobs', () => {
  const NAMES = ['sip.presence', 'did.reservations', 'did.release', 'capacity', 'workstations', 'integration.health', 'did.health', 'usage', 'webhooks.policy', 'sync.reconcile'];

  async function runAllJobs(): Promise<string[]> {
    const noise: string[] = [];
    const spy = jest.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void noise.push(a.map(String).join(' ')));
    try {
      const jobs = bizenlyJobs(W.h.ctx.bz);
      expect(jobs.map((j) => j.name)).toEqual(NAMES);
      for (let round = 0; round < 2; round++) for (const j of jobs) await expect(j.run().then(() => j.name)).resolves.toBe(j.name); // none throws, twice
      await W.h.ctx.bzScheduler.runOnce();
      await W.h.ctx.bzScheduler.runOnce();
    } finally {
      spy.mockRestore();
    }
    return noise;
  }

  it('every job runs without throwing and without logging a failure on an EMPTY database', async () => {
    expect(await W.col('applications').countDocuments({})).toBe(0);
    expect(await W.col('external_workstations').countDocuments({})).toBe(0);
    const noise = await runAllJobs();
    expect(noise.filter((n) => /bizenly scheduler|\[api\] (error|warn)/.test(n))).toEqual([]);
    expect(await W.col('event_outbox').countDocuments({})).toBe(0);
    expect(await W.col('integration_changes').countDocuments({})).toBe(0);
  });

  it('every job runs without throwing and without logging a failure on a populated database, in the middle of releases, decommissions and expired reservations', async () => {
    const A = await mkParty('Xs8A', ['w1', 'w2', 'w3'], { ...SELF, reservationTtlSeconds: 60 });
    const B = await mkParty('Xs8B', ['b1']);
    await provision(B, 'b1');
    const d1 = await desk(A, 'w1', '+911140780001');
    const d2 = await desk(A, 'w2', '+911140780002');
    await provision(A, 'w3');
    const dB = await desk(B, 'b1', '+911140780003', { provision: false });
    expect((await A.t.post(`${BZ}/channels/allocate`, { workstationId: 'w1', channels: 2 }, key())).status).toBe(200);
    expect((await A.t.post(`${BZ}/whatsapp-sip/provision`, { workstationId: 'w1', phoneNumberId: '110000000078001', wabaId: '220000000078001', businessNumber: '+919810078001' }, key())).status).toBe(201);
    const rsv = await A.t.post(`${BZ}/dids/reserve`, { didId: await W.did('+911140780009'), workstationId: 'w3' }, key());
    expect(rsv.status).toBe(201);
    // live calls hold a release (w1) and a decommission (w2) open
    const live1 = await liveCall(d1);
    const live2 = await liveCall(d2);
    expect((await A.t.post(`${BZ}/dids/${d1.didId}/release`, { activeCalls: 'wait' }, key())).status).toBe(202);
    expect((await A.t.post(`${BZ}/workstations/w2/decommission`, { activeCalls: 'wait' }, key())).status).toBe(202);
    expect((await A.t.post(`${BZ}/workstations/w3/suspend`, {}, key())).status).toBe(200);
    await advance(2 * HOUR); // the reservation has run out, the closed days start to count
    const cB = await liveCall(dB);

    let noise = await runAllJobs();
    expect(noise.filter((n) => /bizenly scheduler|\[api\] error/.test(n))).toEqual([]);
    expect(await W.col('did_reservations').findOne({ _id: rsv.body.id })).toMatchObject({ state: 'expired' });
    expect(await dids('+911140780009')).toMatchObject({ allocation_status: 'available' });
    expect(await dids('+911140780001')).toMatchObject({ allocation_status: 'release_pending' }); // still waits for its call
    // the calls end; the jobs finish what they were waiting for
    await endCall(live1);
    await endCall(live2);
    await endCall(cB);
    noise = await runAllJobs();
    expect(noise.filter((n) => /bizenly scheduler|\[api\] error/.test(n))).toEqual([]);
    expect(await dids('+911140780001')).toMatchObject({ allocation_status: 'quarantined' });
    expect(await dids('+911140780002')).toMatchObject({ allocation_status: 'quarantined' });
    expect(await W.col('external_workstations').findOne({ app_id: A.app._id, workstation_id: 'w2' })).toMatchObject({ status: 'decommissioned' });
    expect(await dids('+911140780003')).toMatchObject({ allocation_status: 'assigned' }); // B untouched
    await assertFeedSound(A.app._id);
    await assertFeedSound(B.app._id);
    await assertNoDuplicateEvents(A.app._id);
    await assertNoDuplicateEvents(B.app._id);
    // the jobs of an application that does not exist any more are harmless too
    await W.h.ctx.apps.setStatus(B.app._id, 'disabled', 'owner-1');
    noise = await runAllJobs();
    expect(noise.filter((n) => /bizenly scheduler|\[api\] error/.test(n))).toEqual([]);
  });
});
