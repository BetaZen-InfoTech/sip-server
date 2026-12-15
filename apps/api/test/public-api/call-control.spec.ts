import { createHash, randomUUID } from 'node:crypto';
import type { ApplicationDoc } from '../../src/apps/application.service';
import { CallControlService } from '../../src/apps/call-control.service';
import type { CallSessionDoc, RecordingDoc } from '../../src/telephony/call-model';
import { OWNER_ACTOR, makeV1Harness, type TestApp, type V1Harness } from '../support/app-harness';
import { until } from '../support/call-harness';

/**
 * Common /v1 call control, call data and recordings (0.9.0). Real harness: real runtime against the ARI stub, real
 * database, real public app. The first block is the security contract (ownership, binding, state, capability, audit);
 * the second proves each command reaches the runtime with the right leg.
 */
const HOOK_MS = 180_000;
const POLICY = { mode: 'on_demand', announce: true, retentionDays: 30, minFreeGb: 1 };

let h: V1Harness;
let A: TestApp;
let B: TestApp;
let t1: string;
let t2: string;
type Va = { id: string; username: string; extension: string };
let x: Va, y: Va, z: Va, w: Va, v1: Va, bx: Va, by: Va;
let seq = 0;

async function account(app: TestApp, tenantId: string, name: string): Promise<Va> {
  const r = await app.post('/v1/voice-accounts', { tenantId, displayName: name }).expect(201);
  return { id: r.body.voiceAccount.id, username: r.body.sip.username, extension: r.body.voiceAccount.sip.extension };
}

beforeAll(async () => {
  h = await makeV1Harness();
  A = await h.mkApp('Control A');
  B = await h.mkApp('Control B');
  t1 = (await h.ctx.tenancy.createTenant(A.app, { name: 'Main', externalRef: 'ws-1' }, OWNER_ACTOR)).id;
  t2 = (await h.ctx.tenancy.createTenant(A.app, { name: 'Other', externalRef: 'ws-2' }, OWNER_ACTOR)).id;
  const tb = (await h.ctx.tenancy.createTenant(B.app, { name: 'B main', externalRef: 'b-1' }, OWNER_ACTOR)).id;
  x = await account(A, t1, 'X');
  y = await account(A, t1, 'Y');
  z = await account(A, t1, 'Z');
  w = await account(A, t1, 'W');
  v1 = await account(A, t2, 'V1');
  bx = await account(B, tb, 'BX');
  by = await account(B, tb, 'BY');
  await h.markApplied();
  await h.ctx.recordings.setPolicy(POLICY, 'owner-1');
}, HOOK_MS);
afterAll(async () => h.closeAll(), HOOK_MS);

/** An established internal call from `from` to `to` (both ends are voice accounts of one application). */
async function call(from: Va, to: Va): Promise<{ sid: string; a: string; b: string }> {
  const c = await h.startCall({ context: 'bz-internal', exten: to.extension, caller: from.extension, args: ['ep', to.username], name: `PJSIP/${from.username}-${String(++seq).padStart(8, '0')}` });
  await h.connect(c);
  return { sid: c.sid, a: c.a, b: c.b };
}
const session = async (sid: string) => (await h.session(sid)) as CallSessionDoc;
const audit = (action: string) => h.db.col('audit_logs').find({ action }).toArray();

const credentials = new Map<string, { clientId: string; clientSecret: string }>();
async function boundApi(app: TestApp, params: Record<string, unknown>) {
  let cred = credentials.get(app.app._id);
  if (!cred) {
    cred = await h.ctx.apps.createCredential(app.app._id, 'bound', 'owner-1');
    credentials.set(app.app._id, cred);
  }
  const res = await h.v1().post('/v1/auth/token').send({ grant_type: 'client_credentials', client_id: cred.clientId, client_secret: cred.clientSecret, ...params });
  expect(res.status).toBe(200);
  const auth = (r: import('supertest').Test) => r.set('Authorization', `Bearer ${res.body.access_token}`);
  return { get: (p: string) => auth(h.v1().get(p)), post: (p: string, body: object = {}) => auth(h.v1().post(p)).send(body) };
}

function service(): CallControlService {
  return new CallControlService({
    store: h.ctx.store,
    audit: h.ctx.audit,
    now: h.ctx.now,
    runtime: () => h.ctx.calls,
    recordings: () => h.ctx.recordings,
    tenancy: () => h.ctx.tenancy,
    cdr: () => h.ctx.cdr,
    ai: () => h.ctx.ai,
    application: async (id) => h.ctx.apps.get(id) as Promise<ApplicationDoc>,
  });
}

describe('ownership: another application never sees or controls the call', () => {
  it('every call-control, call-data and recording route answers 404 for application B on application A\'s call', async () => {
    const c = await call(x, y);
    const base = `/v1/calls/${c.sid}`;
    const leg = { legId: c.b };
    const posts: Array<[string, object]> = [
      ['hold', leg],
      ['resume', leg],
      ['mute', leg],
      ['unmute', leg],
      ['dtmf', { ...leg, digits: '1' }],
      ['play', { text: 'hi' }],
      ['transfer', { ...leg, targetVoiceAccountId: bx.id }],
      ['transfer/attended', { ...leg, targetVoiceAccountId: bx.id }],
      ['transfer/complete', {}],
      ['transfer/cancel', {}],
      ['forward', { targetVoiceAccountId: bx.id }],
      ['park', leg],
      ['retrieve', { targetVoiceAccountId: bx.id }],
      ['merge', { otherCallId: randomUUID() }],
      ['conference', { targetVoiceAccountIds: [bx.id] }],
      ['participants', { targetVoiceAccountId: bx.id }],
      [`participants/${c.b}/remove`, {}],
      ['recording/start', {}],
      ['recording/pause', {}],
      ['recording/resume', {}],
      ['recording/stop', {}],
    ];
    for (const [p, body] of posts) {
      const r = await B.post(`${base}/${p}`, body);
      expect([p, r.status, r.body.error?.code]).toEqual([p, 404, 'not_found']);
    }
    for (const p of ['participants', 'events', 'cdr', 'quality', 'summary']) {
      const r = await B.get(`${base}/${p}`);
      expect([p, r.status, r.body.error?.code]).toEqual([p, 404, 'not_found']);
    }
    // nothing reached the runtime
    expect((await session(c.sid)).state).toBe('active');
    expect(h.stub.requests.filter((q) => q.path.includes(`/channels/${c.b}/dtmf`) || q.path.includes('/hold')).length).toBe(0);
    expect(await audit('calls.hold')).toHaveLength(0);
    // and B's own targets are not usable for A either: the voice account of B is not a voice account of A
    await A.post(`${base}/transfer`, { ...leg, targetVoiceAccountId: bx.id }).expect(404);
    await A.post(`${base}/hold`, { voiceAccountId: bx.id }).expect(404);
    await A.post(`${base}/hangup`).expect(200);
  }, HOOK_MS);

  it('a call id that is not a call, or an id of the other application, is the same 404', async () => {
    await A.post(`/v1/calls/${randomUUID()}/hold`, { legId: 'x' }).expect(404);
    await A.post('/v1/calls/not-an-id/hold', { legId: 'x' }).expect(404);
  });

  it('merge needs BOTH calls to belong to the application', async () => {
    const own = await call(x, y);
    const foreign = await call(bx, by);
    const r = await A.post(`/v1/calls/${own.sid}/merge`, { otherCallId: foreign.sid });
    expect([r.status, r.body.error.code]).toEqual([404, 'not_found']);
    expect((await session(foreign.sid)).state).toBe('active');
    expect((await session(own.sid)).state).toBe('active');
    await A.post(`/v1/calls/${own.sid}/hangup`).expect(200);
    await B.post(`/v1/calls/${foreign.sid}/hangup`).expect(200);
  }, HOOK_MS);
});

describe('token binding', () => {
  it('a workstation (tenant) bound token cannot touch, list or read another workstation\'s call', async () => {
    const c = await call(x, y);
    const other = await bound(t2);
    for (const [m, p, body] of [['post', 'hold', { legId: c.b }], ['post', 'recording/start', {}], ['get', 'participants'], ['get', 'events'], ['get', 'cdr']] as const) {
      const r = m === 'get' ? await other.get(`/v1/calls/${c.sid}/${p}`) : await other.post(`/v1/calls/${c.sid}/${p}`, body);
      expect([p, r.status, r.body.error?.code]).toEqual([p, 403, 'binding_mismatch']);
    }
    // defence in depth: the service itself refuses it (a 404) even if the rule table were wrong
    await expect(service().hold({ app: A.app, scope: { tenantIds: [t2], voiceAccountId: null }, meta: {} }, c.sid, { legId: c.b }, true)).rejects.toMatchObject({ status: 404, code: 'not_found' });
    await expect(service().participants({ app: A.app, scope: { tenantIds: [t2], voiceAccountId: null }, meta: {} }, c.sid)).rejects.toMatchObject({ status: 404 });
    const mine = await bound(t1);
    await mine.post(`/v1/calls/${c.sid}/hold`, { voiceAccountId: y.id }).expect(200);
    expect((await mine.get(`/v1/calls/${c.sid}/participants`).expect(200)).body.items).toHaveLength(2);
    await A.post(`/v1/calls/${c.sid}/hangup`).expect(200);

    async function bound(tenantId: string) {
      return boundApi(A, { tenant_id: tenantId });
    }
  }, HOOK_MS);

  it('a voice-account bound token controls only its own calls', async () => {
    const mineCall = await call(x, y);
    const otherCall = await call(z, w);
    const agentY = await boundApi(A, { voice_account_id: y.id });
    await agentY.post(`/v1/calls/${mineCall.sid}/mute`, { voiceAccountId: y.id }).expect(200);
    // the callee of an internal call is not the voice account the call is stamped with, but its phone is a party: allowed
    const refused = await agentY.post(`/v1/calls/${otherCall.sid}/mute`, { legId: otherCall.a });
    expect([refused.status, refused.body.error.code]).toEqual([404, 'not_found']); // a call of the same workstation it is not part of does not exist for it
    expect((await agentY.get(`/v1/calls/${otherCall.sid}/participants`)).status).toBe(404);
    expect((await agentY.get(`/v1/calls/${mineCall.sid}/participants`)).status).toBe(200);
    const viaBody = await agentY.post(`/v1/calls/${otherCall.sid}/mute`, { voiceAccountId: z.id });
    expect([viaBody.status, viaBody.body.error.code]).toEqual([403, 'binding_mismatch']);
    // it cannot name the other voice account of its own call as the leg either
    const sibling = await agentY.post(`/v1/calls/${mineCall.sid}/mute`, { voiceAccountId: x.id });
    expect([sibling.status, sibling.body.error.code]).toEqual([403, 'binding_mismatch']);
    await agentY.post(`/v1/calls/${mineCall.sid}/mute`, { legId: mineCall.a }).expect(200); // by leg id, on its own call
    // targets stay inside the tenant of the binding
    const tenantAgent = await boundApi(A, { tenant_id: t1 });
    expect((await tenantAgent.post(`/v1/calls/${mineCall.sid}/transfer`, { legId: mineCall.b, targetVoiceAccountId: v1.id })).status).toBe(404); // v1 belongs to tenant 2: invisible to a tenant-1 token
    await A.post(`/v1/calls/${mineCall.sid}/hangup`).expect(200);
    await A.post(`/v1/calls/${otherCall.sid}/hangup`).expect(200);
  }, HOOK_MS);
});

describe('selectors, state and capabilities', () => {
  it('exactly one of legId and voiceAccountId; unknown or foreign legs are 404; strict bodies', async () => {
    const c = await call(x, y);
    const url = `/v1/calls/${c.sid}/hold`;
    expect((await A.post(url, {}).expect(422)).body.error.code).toBe('validation_failed');
    expect((await A.post(url, { legId: c.b, voiceAccountId: y.id }).expect(422)).body.error.code).toBe('validation_failed');
    expect((await A.post(url, { legId: c.b, extra: 1 }).expect(422)).body.error.code).toBe('validation_failed');
    expect((await A.post(url, { legId: 'no-such-leg' }).expect(404)).body.error.code).toBe('not_found');
    expect((await A.post(url, { voiceAccountId: z.id }).expect(404)).body.error.code).toBe('not_found'); // z is not on this call
    expect((await A.post(`/v1/calls/${c.sid}/dtmf`, { legId: c.b, digits: 'xyz' }).expect(422)).body.error.code).toBe('validation_failed');
    await A.post(`/v1/calls/${c.sid}/hangup`).expect(200);
  }, HOOK_MS);

  it('a call that ended or never started refuses commands with 409 call_state_changed', async () => {
    const c = await call(x, y);
    await A.post(`/v1/calls/${c.sid}/hangup`).expect(200);
    await until(async () => (await session(c.sid)).state === 'completed');
    await h.ctx.calls.idle();
    for (const [p, body] of [['hold', { legId: c.b }], ['recording/start', {}], ['transfer/complete', {}]] as const) {
      const r = await A.post(`/v1/calls/${c.sid}/${p}`, body);
      expect([p, r.status, r.body.error.code]).toEqual([p, 409, 'call_state_changed']);
    }
    // a request that has no session yet
    await h.db.col('call_requests').insertOne({ _id: '99999999-9999-4999-8999-999999999999', app_id: A.app._id, tenant_id: t1, voice_account_id: x.id, endpoint_id: 'e', from: '1', destination: '2', direction: 'internal', state: 'originating', metadata: null, created_at: new Date(), expires_at: new Date(Date.now() + 60_000) } as never);
    expect((await A.post('/v1/calls/99999999-9999-4999-8999-999999999999/hold', { legId: 'a' }).expect(409)).body.error.code).toBe('call_state_changed');
  }, HOOK_MS);

  it('state rules: no consultation to complete, nothing parked, hold needs an established call', async () => {
    const c = await call(x, y);
    expect((await A.post(`/v1/calls/${c.sid}/transfer/complete`, {}).expect(409)).body.error.code).toBe('call_state_changed');
    expect((await A.post(`/v1/calls/${c.sid}/transfer/cancel`, {}).expect(409)).body.error.code).toBe('call_state_changed');
    expect((await A.post(`/v1/calls/${c.sid}/retrieve`, { targetVoiceAccountId: z.id }).expect(409)).body.error.code).toBe('call_state_changed');
    await A.post(`/v1/calls/${c.sid}/hangup`).expect(200);
  }, HOOK_MS);

  it('playback, quality-less media and WhatsApp legs answer capability_not_supported, and the attempt is audited', async () => {
    const c = await call(x, y);
    const before = (await audit('api.call_play')).length;
    const r = await A.post(`/v1/calls/${c.sid}/play`, { text: 'hello' }).expect(422);
    expect(r.body.error.code).toBe('capability_not_supported');
    expect((await audit('api.call_play')).length).toBe(before + 1);
    expect(await h.db.col('audit_logs').findOne({ action: 'api.call_play', actor_type: 'application', result: 'denied' })).toMatchObject({ actor_id: A.app._id, target_id: c.sid });
    // forwarding is for inbound calls that are established
    expect((await A.post(`/v1/calls/${c.sid}/forward`, { targetVoiceAccountId: z.id }).expect(422)).body.error.code).toBe('capability_not_supported');
    await A.post(`/v1/calls/${c.sid}/hangup`).expect(200);

    // a WhatsApp call (Meta calling has no DTMF, transfer, park, merge or participants)
    const wa = randomUUID();
    await h.db.col('call_sessions').insertOne({
      _id: wa, state: 'active', direction: 'inbound', a_channel_id: 'wa-ch', legs: [], created_at: new Date(), version: 1, app_id: A.app._id, tenant_id: t1, voice_account_id: x.id,
      from: '+919800000001', to: '1001', did: null, ringing_at: null, answered_at: new Date(), ended_at: null, talk_seconds: null, end_reason: null, channel: 'whatsapp',
    } as never);
    for (const [p, body] of [['dtmf', { legId: 'a', digits: '1' }], ['transfer', { legId: 'a', targetVoiceAccountId: z.id }], ['park', { legId: 'a' }], ['merge', { otherCallId: randomUUID() }], ['participants', { targetVoiceAccountId: z.id }], ['forward', { targetVoiceAccountId: z.id }]] as const) {
      const res = await A.post(`/v1/calls/${wa}/${p}`, body);
      expect([p, res.status, res.body.error.code]).toEqual([p, 422, 'capability_not_supported']);
    }
    // an inbound call that still rings cannot be forwarded either
    const ringing = randomUUID();
    await h.db.col('call_sessions').insertOne({
      _id: ringing, state: 'ringing', direction: 'inbound', a_channel_id: 'r-ch', legs: [], created_at: new Date(), version: 1, app_id: A.app._id, tenant_id: t1, voice_account_id: x.id,
      from: '+919800000001', to: '1001', did: null, ringing_at: new Date(), answered_at: null, ended_at: null, talk_seconds: null, end_reason: null,
    } as never);
    expect((await A.post(`/v1/calls/${ringing}/forward`, { targetVoiceAccountId: z.id }).expect(422)).body.error.code).toBe('capability_not_supported');
  }, HOOK_MS);
});

describe('commands reach the runtime with the right leg and are audited as the application', () => {
  it('hold and resume move the named party to the holding bridge and back; mute, unmute and dtmf use its channel', async () => {
    const c = await call(x, y);
    await A.post(`/v1/calls/${c.sid}/hold`, { voiceAccountId: y.id }).expect(200);
    await until(async () => (await session(c.sid)).state === 'held');
    expect(h.stub.bridges.get(`bz-${c.sid}-hold`)!.channels).toEqual([c.b]);
    await A.post(`/v1/calls/${c.sid}/resume`, { legId: c.b }).expect(200);
    await until(async () => (await session(c.sid)).state === 'active');
    expect(h.stub.bridges.get(`bz-${c.sid}-hold`)).toBeUndefined();

    await A.post(`/v1/calls/${c.sid}/mute`, { voiceAccountId: x.id }).expect(200);
    expect((await session(c.sid)).legs.find((l) => l.channel_id === c.a)!.muted).toBe(true);
    expect(h.stub.requests.some((q) => q.method === 'POST' && q.path === `/channels/${c.a}/mute`)).toBe(true);
    await A.post(`/v1/calls/${c.sid}/unmute`, { voiceAccountId: x.id }).expect(200);
    expect((await session(c.sid)).legs.find((l) => l.channel_id === c.a)!.muted).toBe(false);

    await A.post(`/v1/calls/${c.sid}/dtmf`, { voiceAccountId: y.id, digits: '12#' }).expect(200);
    expect(h.stub.requests.find((q) => q.method === 'POST' && q.path === `/channels/${c.b}/dtmf`)!.query.dtmf).toBe('12#');

    for (const action of ['calls.hold', 'calls.unhold', 'calls.mute', 'calls.unmute', 'calls.dtmf']) {
      const rows = (await audit(action)).filter((r) => r.target_id === c.sid);
      expect([action, rows.length, rows[0]?.actor_type, rows[0]?.actor_id]).toEqual([action, 1, 'application', A.app._id]);
    }
    await A.post(`/v1/calls/${c.sid}/hangup`).expect(200);
  }, HOOK_MS);

  it('participants list names the voice account of every leg', async () => {
    const c = await call(x, y);
    const r = await A.get(`/v1/calls/${c.sid}/participants`).expect(200);
    expect(r.body).toMatchObject({ callId: c.sid, state: 'active', conference: false });
    const byLeg = Object.fromEntries(r.body.items.map((i: { legId: string; voiceAccountId: string; kind: string }) => [i.legId, i]));
    expect(byLeg[c.a]).toMatchObject({ voiceAccountId: x.id, kind: 'voice_account', role: 'caller', state: 'up' });
    expect(byLeg[c.b]).toMatchObject({ voiceAccountId: y.id, kind: 'voice_account', role: 'callee', state: 'up' });
    expect(JSON.stringify(r.body)).not.toMatch(/trunk|username|channel/i);
    await A.post(`/v1/calls/${c.sid}/hangup`).expect(200);
  }, HOOK_MS);

  it('blind transfer rings the target through the runtime; targets of another workstation need the owner\'s entitlement', async () => {
    const c = await call(x, y);
    const refused = await A.post(`/v1/calls/${c.sid}/transfer`, { legId: c.b, targetVoiceAccountId: v1.id });
    expect([refused.status, refused.body.error.code]).toEqual([403, 'destination_not_allowed']); // v1 is a voice account of workstation 2
    expect(h.stub.requests.some((q) => q.path === '/channels/create' && q.query.endpoint === `PJSIP/${v1.username}`)).toBe(false);
    await A.post(`/v1/calls/${c.sid}/transfer`, { legId: c.b, targetVoiceAccountId: z.id }).expect(200);
    const create = h.stub.requests.filter((q) => q.path === '/channels/create').pop()!;
    expect(create.query).toMatchObject({ endpoint: `PJSIP/${z.username}`, originator: c.a });
    expect((await session(c.sid)).state).toBe('transferring');
    expect((await audit('calls.transfer')).filter((r) => r.target_id === c.sid)[0]).toMatchObject({ actor_type: 'application', actor_id: A.app._id });
    await A.post(`/v1/calls/${c.sid}/hangup`).expect(200);

    // the owner allows calls between workstations of this application: the same request now works
    await h.db.col('app_entitlements').updateOne({ _id: A.app._id } as never, { $set: { allow_cross_workstation_internal_calls: true }, $setOnInsert: { workstation_management: 'owner', did_pool: 'offered_only', channels_total: 0, channels_committed: 0, version: 1, updated_at: new Date(), updated_by: 'test' } }, { upsert: true });
    const c2 = await call(x, y);
    await A.post(`/v1/calls/${c2.sid}/transfer`, { legId: c2.b, targetVoiceAccountId: v1.id }).expect(200);
    expect(h.stub.requests.filter((q) => q.path === '/channels/create').pop()!.query.endpoint).toBe(`PJSIP/${v1.username}`);
    await A.post(`/v1/calls/${c2.sid}/hangup`).expect(200);
    await h.db.col('app_entitlements').deleteOne({ _id: A.app._id } as never);
  }, HOOK_MS);

  it('attended transfer: start, cancel returns the call; start again and complete connects the target', async () => {
    const c = await call(x, y);
    await A.post(`/v1/calls/${c.sid}/transfer/attended`, { legId: c.b, targetVoiceAccountId: z.id }).expect(200);
    let d = await session(c.sid);
    expect(d.state).toBe('transferring');
    expect(d.consult).toMatchObject({ agent_leg: c.b, held_leg: c.a });
    expect((await A.post(`/v1/calls/${c.sid}/transfer/complete`, {}).expect(409)).body.error.code).toBe('conflict'); // the target has not answered
    await A.post(`/v1/calls/${c.sid}/transfer/cancel`, {}).expect(200);
    d = await session(c.sid);
    expect(d).toMatchObject({ state: 'active', consult: null });

    await A.post(`/v1/calls/${c.sid}/transfer/attended`, { legId: c.b, targetVoiceAccountId: z.id }).expect(200);
    const target = (await session(c.sid)).consult!.target_leg;
    h.stub.answer(target);
    await until(async () => ((await session(c.sid)).consult?.answered ? true : null));
    await A.post(`/v1/calls/${c.sid}/transfer/complete`, {}).expect(200);
    d = await session(c.sid);
    expect(d).toMatchObject({ state: 'active', consult: null });
    expect(d.legs.find((l) => l.channel_id === target)).toMatchObject({ state: 'up', role: 'callee' });
    await A.post(`/v1/calls/${c.sid}/hangup`).expect(200);
  }, HOOK_MS);

  it('park and retrieve', async () => {
    const c = await call(x, y);
    await A.post(`/v1/calls/${c.sid}/park`, { legId: c.b, timeoutSeconds: 300 }).expect(200);
    const d = await session(c.sid);
    expect(d.park).toMatchObject({ parker_leg: c.b, held_leg: c.a });
    await A.post(`/v1/calls/${c.sid}/retrieve`, { targetVoiceAccountId: z.id }).expect(200);
    expect((await session(c.sid)).park?.pending_kind).toBe('retrieve');
    expect((await audit('calls.park')).filter((r) => r.target_id === c.sid)[0]).toMatchObject({ actor_type: 'application' });
    await A.post(`/v1/calls/${c.sid}/hangup`).expect(200);
  }, HOOK_MS);

  it('merge joins the parties of the other call; the other call ends', async () => {
    const first = await call(x, y);
    const second = await call(z, w);
    await A.post(`/v1/calls/${first.sid}/merge`, { otherCallId: second.sid }).expect(200);
    await until(async () => (await session(second.sid)).state === 'completed');
    const d = await session(first.sid);
    expect(d.state).toBe('conference');
    expect(d.legs.filter((l) => l.state !== 'gone')).toHaveLength(4);
    const list = await A.get(`/v1/calls/${first.sid}/participants`).expect(200);
    expect(list.body.conference).toBe(true);
    expect(list.body.items.filter((i: { state: string }) => i.state !== 'gone')).toHaveLength(4);
    expect((await audit('calls.merge')).filter((r) => r.target_id === first.sid)[0]).toMatchObject({ actor_type: 'application' });
    await A.post(`/v1/calls/${first.sid}/hangup`).expect(200);
  }, HOOK_MS);

  it('conference: create, add and remove a participant, list participants', async () => {
    const c = await call(x, y);
    const added = await A.post(`/v1/calls/${c.sid}/participants`, { targetVoiceAccountId: z.id }).expect(200);
    expect(added.body.legId).toEqual(expect.any(String));
    h.stub.answer(added.body.legId);
    await until(async () => (await session(c.sid)).state === 'conference');
    const list = await A.get(`/v1/calls/${c.sid}/participants`).expect(200);
    expect(list.body.items.find((i: { legId: string }) => i.legId === added.body.legId)).toMatchObject({ role: 'participant', voiceAccountId: z.id });

    // the original parties are not participants: they cannot be removed this way
    expect((await A.post(`/v1/calls/${c.sid}/participants/${c.b}/remove`, {}).expect(422)).body.error.code).toBe('validation_failed');
    await A.post(`/v1/calls/${c.sid}/participants/${added.body.legId}/remove`, {}).expect(200);
    await until(async () => (await session(c.sid)).legs.find((l) => l.channel_id === added.body.legId)?.state === 'gone');
    expect((await A.post(`/v1/calls/${c.sid}/participants/not-a-leg/remove`, {}).expect(404)).body.error.code).toBe('not_found');

    // createCallConference validates every target before anybody rings
    const bad = await A.post(`/v1/calls/${c.sid}/conference`, { targetVoiceAccountIds: [w.id, bx.id] });
    expect(bad.status).toBe(404);
    const before = h.stub.requests.filter((q) => q.path === '/channels/create').length;
    const ok = await A.post(`/v1/calls/${c.sid}/conference`, { targetVoiceAccountIds: [w.id] }).expect(200);
    expect(ok.body).toMatchObject({ ok: true, callId: c.sid, failed: [] });
    expect(ok.body.added).toEqual([{ voiceAccountId: w.id, legId: expect.any(String) }]);
    expect(h.stub.requests.filter((q) => q.path === '/channels/create').length).toBe(before + 1);
    await A.post(`/v1/calls/${c.sid}/hangup`).expect(200);
  }, HOOK_MS);

  it('conference legs are limited by the workstation allocation (spec 13) and given back when a leg leaves', async () => {
    const allocs = h.db.col('channel_allocations');
    const resv = h.db.col('channel_reservations');
    await allocs.insertOne(
      { _id: t1, app_id: A.app._id, tenant_id: t1, mode: 'dedicated', channels: 5, burst: 0, in_use: 0, in_use_inbound: 0, in_use_outbound: 0, ai_sessions: 0, translation_sessions: 0, conference_legs: 1, ai_in_use: 0, translation_in_use: 0, version: 1, updated_at: new Date() } as never,
      { bypassDocumentValidation: true },
    );
    try {
      const c = await call(x, y);
      const first = await A.post(`/v1/calls/${c.sid}/participants`, { targetVoiceAccountId: z.id }).expect(200);
      expect(await resv.countDocuments({ tenant_id: t1, kind: 'conference_leg' })).toBe(1);
      expect(await resv.findOne({ tenant_id: t1, kind: 'conference_leg' })).toMatchObject({ session_id: c.sid, leg_id: first.body.legId });
      const refused = await A.post(`/v1/calls/${c.sid}/participants`, { targetVoiceAccountId: w.id }).expect(429);
      expect(refused.body.error.code).toBe('concurrency_limit');
      expect(refused.body.error).toMatchObject({ quota: 'conference_legs' });
      const conf = await A.post(`/v1/calls/${c.sid}/conference`, { targetVoiceAccountIds: [w.id] });
      expect(conf.status).toBe(429);
      expect(await resv.countDocuments({ tenant_id: t1, kind: 'conference_leg' })).toBe(1);
      await A.post(`/v1/calls/${c.sid}/participants/${first.body.legId}/remove`, {}).expect(200);
      expect(await resv.countDocuments({ tenant_id: t1, kind: 'conference_leg' })).toBe(0);
      await A.post(`/v1/calls/${c.sid}/participants`, { targetVoiceAccountId: w.id }).expect(200);
      await A.post(`/v1/calls/${c.sid}/hangup`).expect(200);
    } finally {
      await allocs.deleteOne({ _id: t1 } as never);
      await resv.deleteMany({ tenant_id: t1, kind: 'conference_leg' } as never);
    }
  }, HOOK_MS);
});

describe('call data', () => {
  it('events, cdr and quality come from the application\'s own call and leave out infrastructure', async () => {
    const c = await call(x, y);
    await A.post(`/v1/calls/${c.sid}/mute`, { voiceAccountId: x.id }).expect(200);
    const ev = await A.get(`/v1/calls/${c.sid}/events`).expect(200);
    expect(ev.body.items.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(['answered', 'mute']));
    const page = await A.get(`/v1/calls/${c.sid}/events?limit=1`).expect(200);
    expect(page.body.items).toHaveLength(1);
    expect(page.body.nextCursor).toEqual(expect.any(String));
    expect((await A.get(`/v1/calls/${c.sid}/events?cursor=${page.body.nextCursor}&limit=1`).expect(200)).body.items[0].seq).toBeGreaterThan(page.body.items[0].seq);
    await A.get(`/v1/calls/${c.sid}/events?cursor=abc`).expect(422);

    await h.db.col('cdr_records').insertOne({
      _id: createHash('sha256').update(c.sid).digest('hex'), uniqueid: 'u1', linkedid: 'l1', sequence: 1, start: new Date(), answer: new Date(), end: new Date(), duration: 12, billsec: 9, disposition: 'ANSWERED', src: x.extension, dst: y.extension,
      dcontext: 'bz-trunk-secret', clid: x.extension, channel: 'PJSIP/jio-main-0001', dstchannel: 'PJSIP/jio-main-0002', lastapp: 'Dial', lastdata: '', amaflags: '', accountcode: '', userfield: '', session_id: c.sid, ingested_at: new Date(),
    } as never);
    const cdr = await A.get(`/v1/calls/${c.sid}/cdr`).expect(200);
    expect(cdr.body).toMatchObject({ callId: c.sid, direction: 'internal' });
    expect(cdr.body.records).toHaveLength(1);
    expect(cdr.body.records[0]).toMatchObject({ durationSeconds: 12, billSeconds: 9, disposition: 'ANSWERED', source: x.extension, destination: y.extension });
    expect(JSON.stringify(cdr.body)).not.toMatch(/jio-main|bz-trunk-secret|PJSIP/);

    const none = await A.get(`/v1/calls/${c.sid}/quality`).expect(200);
    expect(none.body).toMatchObject({ callId: c.sid, mediaQuality: 'not_measured', legs: [] });
    await h.db.col('call_quality').insertOne({ _id: randomUUID(), session_id: c.sid, channel_id: c.a, trunk: 'jio-main', endpoint: x.username, samples: 3, last: { at: new Date(), jitter_ms: 4, loss_pct: 0.5, rtt_ms: 20 }, worst: { jitter_ms: 9, loss_pct: 1, rtt_ms: 40 }, poor: false, updated_at: new Date() } as never);
    const q = await A.get(`/v1/calls/${c.sid}/quality`).expect(200);
    expect(q.body.mediaQuality).toBe('measured');
    expect(q.body.legs[0]).toMatchObject({ legId: c.a, samples: 3, poor: false, last: { jitterMs: 4, lossPercent: 0.5, rttMs: 20 } });
    expect(JSON.stringify(q.body)).not.toMatch(/jio-main/);
    await A.post(`/v1/calls/${c.sid}/hangup`).expect(200);
  }, HOOK_MS);

  it('summary: needs the owner\'s transcript access and an existing summary; never invented', async () => {
    const c = await call(x, y);
    expect((await A.get(`/v1/calls/${c.sid}/summary`).expect(403)).body.error.code).toBe('insufficient_scope'); // transcripts are off by default
    await h.ctx.ai.policies.put(A.app._id, { enabled: true, allowedProviderIds: [], allowedAgentIds: [], outboundAiAllowed: false, maxConcurrent: 0, transcriptsAccess: true }, 'owner-1');
    expect((await A.get(`/v1/calls/${c.sid}/summary`).expect(409)).body.error.code).toBe('transcript_not_available');
    await A.post(`/v1/calls/${c.sid}/hangup`).expect(200);
  }, HOOK_MS);
});

describe('recordings', () => {
  it('start, pause, resume, stop through the runtime; consent and policy are the runtime\'s', async () => {
    const c = await call(x, y);
    const start = await A.post(`/v1/calls/${c.sid}/recording/start`, {}).expect(200);
    expect(start.body.recording).toMatchObject({ state: 'recording' });
    const rid = start.body.recording.id as string;
    expect(await h.db.col<RecordingDoc>('recordings').findOne({ _id: rid })).toMatchObject({ session_id: c.sid, consent: { required: true, announced: true }, started_by: 'owner' });
    expect(h.stub.requests.find((q) => q.path === `/bridges/bz-${c.sid}/play`)!.query.media).toBe('sound:custom/bz-recording-notice');
    expect((await A.post(`/v1/calls/${c.sid}/recording/start`, {}).expect(409)).body.error.code).toBe('conflict');
    expect((await A.post(`/v1/calls/${c.sid}/recording/pause`, {}).expect(200)).body.recording.state).toBe('paused');
    expect((await A.post(`/v1/calls/${c.sid}/recording/resume`, {}).expect(200)).body.recording.state).toBe('recording');
    await A.post(`/v1/calls/${c.sid}/recording/stop`, {}).expect(200);
    await until(async () => ((await h.db.col<RecordingDoc>('recordings').findOne({ _id: rid }))?.state === 'completed' ? true : null));
    expect((await A.post(`/v1/calls/${c.sid}/recording/pause`, {}).expect(409)).body.error.code).toBe('call_state_changed');
    for (const action of ['recording.started', 'recording.pause', 'recording.resume', 'recording.stop']) {
      const rows = (await audit(action)).filter((r) => r.target_id === rid);
      expect([action, rows[0]?.actor_type, rows[0]?.actor_id]).toEqual([action, 'application', A.app._id]);
    }

    // a recording the owner's policy made mandatory cannot be paused or stopped by the application
    const cm = await call(bx, by);
    const mrid = (await B.post(`/v1/calls/${cm.sid}/recording/start`, {}).expect(200)).body.recording.id as string;
    await h.db.col<RecordingDoc>('recordings').updateOne({ _id: mrid }, { $set: { started_by: 'policy' } });
    for (const action of ['pause', 'stop']) expect((await B.post(`/v1/calls/${cm.sid}/recording/${action}`, {}).expect(409)).body.error.code).toBe('conflict');
    expect((await h.db.col<RecordingDoc>('recordings').findOne({ _id: mrid }))?.state).toBe('recording');
    expect((await audit('recording.stop')).filter((r) => r.target_id === mrid)[0]?.result).toBe('denied');
    await h.db.col<RecordingDoc>('recordings').updateOne({ _id: mrid }, { $set: { started_by: 'owner' } });
    await h.ctx.recordings.setPolicy({ ...POLICY, mode: 'always' }, 'owner-1');
    expect((await B.post(`/v1/calls/${cm.sid}/recording/stop`, {}).expect(409)).body.error.code).toBe('conflict');
    await h.ctx.recordings.setPolicy(POLICY, 'owner-1');
    await B.post(`/v1/calls/${cm.sid}/recording/stop`, {}).expect(200);
    await B.post(`/v1/calls/${cm.sid}/hangup`).expect(200);

    // the policy is respected: switched off = refused
    const c2 = await call(z, w);
    await h.ctx.recordings.setPolicy({ ...POLICY, mode: 'off' }, 'owner-1');
    expect((await A.post(`/v1/calls/${c2.sid}/recording/start`, {}).expect(409)).body.error.code).toBe('recording_disabled');
    await h.ctx.recordings.setPolicy(POLICY, 'owner-1');
    await A.post(`/v1/calls/${c2.sid}/hangup`).expect(200);
    await A.post(`/v1/calls/${c.sid}/hangup`).expect(200);
  }, HOOK_MS);

  it('only the application\'s recordings are listed, read and downloadable; the access URL is short-lived and bound', async () => {
    const own = await call(x, y);
    const foreign = await call(bx, by);
    const ownRec = (await A.post(`/v1/calls/${own.sid}/recording/start`, {}).expect(200)).body.recording.id as string;
    const foreignRec = (await B.post(`/v1/calls/${foreign.sid}/recording/start`, {}).expect(200)).body.recording.id as string;
    await A.post(`/v1/calls/${own.sid}/recording/stop`, {}).expect(200);
    await B.post(`/v1/calls/${foreign.sid}/recording/stop`, {}).expect(200);
    for (const id of [ownRec, foreignRec]) await until(async () => ((await h.db.col<RecordingDoc>('recordings').findOne({ _id: id }))?.state === 'completed' ? true : null));

    const listA = await A.get('/v1/recordings').expect(200);
    expect(listA.body.items.map((r: { id: string }) => r.id)).toContain(ownRec);
    expect(listA.body.items.map((r: { id: string }) => r.id)).not.toContain(foreignRec);
    const listB = await B.get('/v1/recordings').expect(200);
    expect(listB.body.items.map((r: { id: string }) => r.id)).toContain(foreignRec);
    expect(listB.body.items.map((r: { id: string }) => r.id)).not.toContain(ownRec);
    expect(Object.keys(listA.body.items[0]).sort()).toEqual(['callId', 'consent', 'durationSeconds', 'endedAt', 'format', 'id', 'retentionUntil', 'sha256', 'sizeBytes', 'startedAt', 'startedBy', 'state', 'track']);
    expect((await A.get(`/v1/recordings?callId=${own.sid}`).expect(200)).body.items).toHaveLength(1);
    expect((await A.get(`/v1/recordings?callId=${foreign.sid}`).expect(200)).body.items).toHaveLength(0); // never by id alone
    expect((await A.get(`/v1/recordings?tenantId=${t2}`).expect(200)).body.items).toHaveLength(0);
    {
      // cursor paging: limit=1 walks every recording of the application exactly once, newest first, and ends with no cursor
      const all = listA.body.items.map((r: { id: string }) => r.id) as string[];
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < all.length + 2; i++) {
        const page: { body: { items: { id: string }[]; nextCursor: string | null } } = await A.get(`/v1/recordings?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`).expect(200);
        expect(page.body.items.length).toBeLessThanOrEqual(1);
        seen.push(...page.body.items.map((r) => r.id));
        cursor = page.body.nextCursor;
        if (!cursor) break;
        expect(page.body.items).toHaveLength(1);
      }
      expect(cursor).toBeNull();
      expect(seen).toEqual(all);
    }

    expect((await A.get(`/v1/recordings/${ownRec}`).expect(200)).body).toMatchObject({ id: ownRec, callId: own.sid, state: 'completed' });
    expect((await B.get(`/v1/recordings/${ownRec}`).expect(404)).body.error.code).toBe('not_found');
    expect((await B.post(`/v1/recordings/${ownRec}/access`, {}).expect(404)).body.error.code).toBe('not_found');

    // a workstation-bound token only sees its workstation's recordings
    const other = await boundApi(A, { tenant_id: t2 });
    expect((await other.get('/v1/recordings').expect(200)).body.items).toHaveLength(0);
    expect((await other.get(`/v1/recordings/${ownRec}`).expect(404)).body.error.code).toBe('not_found');
    expect((await other.post(`/v1/recordings/${ownRec}/access`, {}).expect(404)).body.error.code).toBe('not_found');
    const mine = await boundApi(A, { tenant_id: t1 });
    expect((await mine.get('/v1/recordings').expect(200)).body.items.map((r: { id: string }) => r.id)).toContain(ownRec);

    const grant = await A.post(`/v1/recordings/${ownRec}/access`, {}).expect(200);
    expect(grant.body).toMatchObject({ method: 'GET', expiresInSeconds: expect.any(Number) });
    expect(grant.body.expiresInSeconds).toBeGreaterThan(0);
    expect(grant.body.expiresInSeconds).toBeLessThanOrEqual(300);
    expect(grant.body.url).toMatch(new RegExp(`^/v1/recordings/${ownRec}/audio\\?t=\\d+\\.[A-Za-z0-9_-]{43}$`));
    const bytes = (url: string) =>
      h
        .v1()
        .get(url)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (d: Buffer) => chunks.push(d));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
    const name = (await h.db.col<RecordingDoc>('recordings').findOne({ _id: ownRec }))!.name;
    const audio = await bytes(grant.body.url).expect(200);
    expect(audio.headers['content-type']).toContain('audio/wav');
    expect(audio.headers['cache-control']).toBe('no-store');
    expect((audio.body as Buffer).toString()).toBe(`RIFF-stub-${name}`);
    // the token works for this recording only
    const token = new URL(grant.body.url, 'http://x').searchParams.get('t')!;
    expect((await h.v1().get(`/v1/recordings/${foreignRec}/audio?t=${token}`).expect(404)).body.error.code).toBe('not_found');
    expect((await h.v1().get(`/v1/recordings/${ownRec}/audio?t=${token.slice(0, -2)}AA`).expect(404)).body.error.code).toBe('not_found');
    await h.v1().get(`/v1/recordings/${ownRec}/audio`).expect(422);
    // a stolen grant dies with the application
    await A.post(`/v1/calls/${own.sid}/hangup`).expect(200);
    await B.post(`/v1/calls/${foreign.sid}/hangup`).expect(200);
    await h.ctx.apps.setStatus(A.app._id, 'disabled', 'owner-1');
    await bytes(grant.body.url).expect(404);
    await h.ctx.apps.setStatus(A.app._id, 'active', 'owner-1');
    // audited as the application
    expect((await audit('recording.playback_granted')).filter((r) => r.target_id === ownRec)[0]).toMatchObject({ actor_type: 'application', actor_id: A.app._id });
    expect((await audit('recording.audio_served')).filter((r) => r.target_id === ownRec)[0]).toMatchObject({ actor_type: 'application' });
  }, HOOK_MS);
});
