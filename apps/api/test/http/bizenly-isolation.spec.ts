import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { ApiError } from '../../src/http/http-support';
import { OWNER_ACTOR, makeV1Harness, type V1Harness } from '../support/app-harness';
import { until } from '../support/call-harness';
import { WORLD_MAPPING, bizenlyWorld, type BoundApi, type World } from '../support/bizenly-world';

let h: V1Harness;
let w: World;
beforeEach(async () => {
  h = await makeV1Harness();
  w = await bizenlyWorld(h);
});
afterEach(async () => h.closeAll());

const code = (r: { body: { error?: { code?: string } } }) => r.body.error?.code;
const forbidden = async (r: PromiseLike<{ status: number; body: any }>, expected = 'binding_mismatch') => {
  const res = await r;
  expect([res.status, code(res)]).toEqual([403, expected]);
};

/** Every resource route a workstation token must not reach for the OTHER workstation's resources. */
function crossRoutes(b: BoundApi, other: 'wsA1' | 'wsA2' | 'wsB1') {
  return [
    ['getTenant', b.get(`/v1/tenants/${w.tenant[other]}`)],
    ['getVoiceAccount', b.get(`/v1/voice-accounts/${w.va[other]}`)],
    ['updateVoiceAccount', b.patch(`/v1/voice-accounts/${w.va[other]}`, { displayName: 'Hacked' })],
    ['rotateVoiceAccount', b.post(`/v1/voice-accounts/${w.va[other]}/rotate`, {})],
    ['disableVoiceAccount', b.post(`/v1/voice-accounts/${w.va[other]}/disable`, {})],
    ['getCall', b.get(`/v1/calls/${w.call[other]}`)],
    ['hangupCall', b.post(`/v1/calls/${w.call[other]}/hangup`, {})],
    ['getCallRing', b.get(`/v1/calls/${w.call[other]}/ring`)],
    ['getCallTranscript', b.get(`/v1/calls/${w.call[other]}/transcript`)],
    ['stopCallAi', b.post(`/v1/calls/${w.call[other]}/ai/stop`, {})],
    ['getDevice', b.get(`/v1/devices/${w.device[other]}`)],
    ['revokeDevice', b.post(`/v1/devices/${w.device[other]}/revoke`, {})],
    ['getAiAgent', b.get(`/v1/ai/agents/${w.agent[other]}`)],
    ['getIvrFlow', b.get(`/v1/ivr/flows/${w.flow[other]}`)],
    ['publishIvrFlow', b.post(`/v1/ivr/flows/${w.flow[other]}/publish`, { draftRev: 1 })],
    ['createVoiceAccount', b.post('/v1/voice-accounts', { tenantId: w.tenant[other], displayName: 'Intruder' })],
    ['createCall', b.post('/v1/calls', { voiceAccountId: w.va[other], destination: '+919800000002' })],
    ['registerDevice', b.post('/v1/devices/register', { voiceAccountId: w.va[other], installationId: 'install-evil-0001', platform: 'web', push: { kind: 'none' } })],
    ['createWebrtcSession', b.post('/v1/webrtc/session', { voiceAccountId: w.va[other] })],
    ['answerCall', b.post(`/v1/calls/${w.call[other]}/answer`, { voiceAccountId: w.va[other] })],
    ['listVoiceAccounts?tenantId', b.get(`/v1/voice-accounts?tenantId=${w.tenant[other]}`)],
    ['listCalls?tenantId', b.get(`/v1/calls?tenantId=${w.tenant[other]}`)],
    ['listDids?tenantId', b.get(`/v1/dids?tenantId=${w.tenant[other]}`)],
    ['listDevices?voiceAccountId', b.get(`/v1/devices?voiceAccountId=${w.va[other]}`)],
  ] as const;
}

describe('workstation-bound token', () => {
  it('is refused (403 binding_mismatch) on every resource route of another workstation, in its own and in another agency', async () => {
    const b = await w.token({ workstation_id: 'wsA1' });
    expect(b.status).toBe(200);
    for (const other of ['wsA2', 'wsB1'] as const) {
      for (const [name, req] of crossRoutes(b, other)) {
        const res = await req;
        expect([name, other, res.status, code(res)]).toEqual([name, other, 403, 'binding_mismatch']);
      }
    }
  });

  it('reaches its own resources', async () => {
    const b = await w.token({ workstation_id: 'wsA1' });
    await b.get(`/v1/tenants/${w.tenant.wsA1}`).expect(200);
    await b.get(`/v1/voice-accounts/${w.va.wsA1}`).expect(200);
    await b.get(`/v1/calls/${w.call.wsA1}`).expect(200);
    await b.get(`/v1/devices/${w.device.wsA1}`).expect(200);
    expect((await b.get(`/v1/ai/agents/${w.agent.wsA1}`)).status).not.toBe(403);
    expect((await b.get(`/v1/ivr/flows/${w.flow.wsA1}`)).status).not.toBe(403);
    await b.get('/v1/me').expect(200);
    const created = await b.post('/v1/voice-accounts', { tenantId: w.tenant.wsA1, displayName: 'Mine' }).expect(201);
    expect(created.body.voiceAccount.workstationId).toBe('wsA1');
    expect(created.body.voiceAccount.agencyId).toBe('ag-A');
  });

  it('list routes return only its own rows (the tenant filter is forced) and refuse a foreign filter', async () => {
    const b = await w.token({ workstation_id: 'wsA1' });
    const vas = await b.get('/v1/voice-accounts').expect(200);
    expect(vas.body.items.map((v: { id: string }) => v.id)).toEqual([w.va.wsA1]);
    const calls = await b.get('/v1/calls').expect(200);
    expect(calls.body.items.map((c: { id: string }) => c.id)).toEqual([w.call.wsA1]);
    const active = await b.get('/v1/calls/active').expect(200);
    expect(active.body.items.map((c: { id: string }) => c.id)).toEqual([w.call.wsA1]);
    const tenants = await b.get('/v1/tenants').expect(200);
    expect(tenants.body.items.map((t: { id: string }) => t.id)).toEqual([w.tenant.wsA1]);
    // devices need the voice account
    expect(code(await b.get('/v1/devices').expect(422))).toBe('validation_failed');
    const devices = await b.get(`/v1/devices?voiceAccountId=${w.va.wsA1}`).expect(200);
    expect(devices.body.items.map((d: { id: string }) => d.id)).toEqual([w.device.wsA1]);
    await b.get('/v1/dids').expect(200);
    // the unbound token sees everything
    const all = await (await w.token()).get('/v1/calls').expect(200);
    expect(all.body.items).toHaveLength(3);
  });

  it('application-wide routes are closed to it: usage, billing, webhooks, lists without a tenant filter', async () => {
    const b = await w.token({ workstation_id: 'wsA1' });
    for (const p of ['/v1/usage', '/v1/channels/usage', '/v1/webhooks', '/v1/billing/summary', '/v1/billing/statements', '/v1/did-routes', '/v1/ai/agents', '/v1/ivr/flows']) {
      await forbidden(b.get(p), 'binding_not_allowed');
    }
  });

  it('shared (application-wide) AI agents can be read and used, not changed', async () => {
    const b = await w.token({ workstation_id: 'wsA1' });
    expect((await b.get(`/v1/ai/agents/${w.sharedAgent}`)).status).not.toBe(403);
    await forbidden(b.patch(`/v1/ai/agents/${w.sharedAgent}/draft`, { draftRev: 1, config: {} }));
    // using a shared agent in createCall is not a binding refusal; another workstation's agent is
    const own = await b.post('/v1/calls', { voiceAccountId: w.va.wsA1, destination: '+919800000002', mode: 'ai_agent', aiAgentId: w.sharedAgent });
    expect(code(own)).not.toBe('binding_mismatch');
    await forbidden(b.post('/v1/calls', { voiceAccountId: w.va.wsA1, destination: '+919800000002', mode: 'ai_agent', aiAgentId: w.agent.wsA2 }));
    await forbidden(b.post(`/v1/calls/${w.call.wsA1}/ai/start`, { agentId: w.agent.wsB1 }));
  });

  it('cannot ring another workstation: an internal destination must be inside its own tenants', async () => {
    const ext = (await h.db.col('sip_endpoints').findOne({ _id: (await h.db.col('voice_accounts').findOne({ _id: w.va.wsA2 as never }))!.endpoint_id as never }))!.extension as string;
    const own = (await h.db.col('sip_endpoints').findOne({ _id: (await h.db.col('voice_accounts').findOne({ _id: w.va.wsA1 as never }))!.endpoint_id as never }))!.extension as string;
    const b = await w.token({ workstation_id: 'wsA1' });
    const r = await b.post('/v1/calls', { voiceAccountId: w.va.wsA1, destination: ext });
    expect([r.status, code(r)]).toEqual([403, 'destination_not_allowed']);
    // the same destination is fine for the unbound token (it reaches the runtime, not a refusal about the destination)
    const u = await (await w.token()).post('/v1/calls', { voiceAccountId: w.va.wsA1, destination: ext });
    expect(code(u)).not.toBe('destination_not_allowed');
    void own;
  });
});

describe('agency-bound token', () => {
  it('reaches the workstations of its agency and nothing of the other agency', async () => {
    const b = await w.token({ agency_id: 'ag-A' });
    for (const own of ['wsA1', 'wsA2'] as const) {
      await b.get(`/v1/tenants/${w.tenant[own]}`).expect(200);
      await b.get(`/v1/voice-accounts/${w.va[own]}`).expect(200);
      await b.get(`/v1/calls/${w.call[own]}`).expect(200);
    }
    for (const [name, req] of crossRoutes(b, 'wsB1')) {
      const res = await req;
      expect([name, res.status, code(res)]).toEqual([name, 403, 'binding_mismatch']);
    }
    const tenants = await b.get('/v1/tenants').expect(200);
    expect(tenants.body.items.map((t: { externalRef: string }) => t.externalRef).sort()).toEqual(['wsA1', 'wsA2']);
    const active = await b.get('/v1/calls/active').expect(200);
    expect(active.body.items.map((c: { id: string }) => c.id).sort()).toEqual([w.call.wsA1, w.call.wsA2].sort());
    const ws = await b.get('/v1/bizenly/workstations').expect(200);
    expect(ws.body.items.map((x: { workstationId: string }) => x.workstationId)).toEqual(['wsA1', 'wsA2']);
  });

  it('list routes need an explicit tenantId when several tenants are reachable', async () => {
    const b = await w.token({ agency_id: 'ag-A' });
    const r = await b.get('/v1/voice-accounts').expect(422);
    expect(r.body.error.message).toMatch(/tenantId required for an agency-bound token/);
    const ok = await b.get(`/v1/voice-accounts?tenantId=${w.tenant.wsA2}`).expect(200);
    expect(ok.body.items.map((v: { id: string }) => v.id)).toEqual([w.va.wsA2]);
  });
});

describe('voice-account-bound token', () => {
  it('sees only its own account, calls and devices; management routes are closed', async () => {
    const second = await w.a.post('/v1/voice-accounts', { tenantId: w.tenant.wsA1, displayName: 'Colleague' }).expect(201);
    const colleague = second.body.voiceAccount.id as string;
    await h.markApplied();
    const b = await w.token({ voice_account_id: w.va.wsA1 });
    expect(b.body.binding).toMatchObject({ workstationId: 'wsA1', voiceAccountId: w.va.wsA1 });
    await b.get(`/v1/voice-accounts/${w.va.wsA1}`).expect(200);
    await forbidden(b.get(`/v1/voice-accounts/${colleague}`));
    await b.get(`/v1/calls/${w.call.wsA1}`).expect(200);
    await b.get(`/v1/devices/${w.device.wsA1}`).expect(200);
    for (const [name, req] of [
      ['createVoiceAccount', b.post('/v1/voice-accounts', { tenantId: w.tenant.wsA1, displayName: 'X' })],
      ['rotateVoiceAccount', b.post(`/v1/voice-accounts/${w.va.wsA1}/rotate`, {})],
      ['updateVoiceAccount', b.patch(`/v1/voice-accounts/${w.va.wsA1}`, { displayName: 'Y' })],
      ['listVoiceAccounts', b.get('/v1/voice-accounts')],
    ] as const) {
      const res = await req;
      expect([name, res.status, code(res)]).toEqual([name, 403, 'binding_not_allowed']);
    }
    // injected filters: its own calls and devices only
    expect((await b.get('/v1/calls').expect(200)).body.items.map((c: { id: string }) => c.id)).toEqual([w.call.wsA1]);
    expect((await b.get('/v1/devices').expect(200)).body.items.map((d: { id: string }) => d.id)).toEqual([w.device.wsA1]);
    await forbidden(b.get(`/v1/devices?voiceAccountId=${colleague}`));
    // a call of a colleague of the same workstation is not its call
    const colleagueCall = (await h.db.col('call_sessions').insertOne({
      _id: '22222222-2222-4222-8222-222222222222', state: 'active', direction: 'inbound', a_channel_id: 'c2', legs: [], created_at: new Date(), version: 1,
      app_id: w.a.app._id, tenant_id: w.tenant.wsA1, voice_account_id: colleague, from: '+919800000009', to: '1', did: null, ringing_at: null, answered_at: null, ended_at: null, talk_seconds: null, end_reason: null,
    } as never)).insertedId as unknown as string;
    await forbidden(b.get(`/v1/calls/${colleagueCall}`));
  });

  it('a voice account the owner disabled ends the token at once', async () => {
    const b = await w.token({ voice_account_id: w.va.wsA1 });
    await b.get(`/v1/voice-accounts/${w.va.wsA1}`).expect(200);
    await h.ctx.tenancy.setVoiceAccountEnabled(w.a.app, w.va.wsA1, false, OWNER_ACTOR);
    await forbidden(b.get(`/v1/voice-accounts/${w.va.wsA1}`));
  });
});

describe('the binding is re-validated on every request', () => {
  it('removing the workstation from the mapping stops its token on the next request', async () => {
    const b = await w.token({ workstation_id: 'wsA2' });
    await b.get(`/v1/tenants/${w.tenant.wsA2}`).expect(200);
    await h.ctx.apps.update(w.a.app._id, { mapping: { ...WORLD_MAPPING, agencies: [{ agencyId: 'ag-A', workstationIds: ['wsA1'] }, WORLD_MAPPING.agencies[1]] } }, 'owner-1');
    await forbidden(b.get(`/v1/tenants/${w.tenant.wsA2}`), 'tenant_not_mapped');
    await forbidden(b.get('/v1/me'), 'tenant_not_mapped');
  });

  it('removing the agency stops the agency token; a disabled tenant stops the workstation token', async () => {
    const ag = await w.token({ agency_id: 'ag-B' });
    const ws = await w.token({ workstation_id: 'wsA1' });
    await ag.get('/v1/tenants').expect(200);
    await h.ctx.apps.update(w.a.app._id, { mapping: { ...WORLD_MAPPING, agencies: [WORLD_MAPPING.agencies[0]], storefronts: [WORLD_MAPPING.storefronts[0]] } }, 'owner-1');
    await forbidden(ag.get('/v1/tenants'), 'agency_not_mapped');
    await ws.get('/v1/me').expect(200);
    await h.db.col('tenants').updateOne({ _id: w.tenant.wsA1 as never }, { $set: { status: 'disabled' } });
    await forbidden(ws.get('/v1/me'), 'tenant_disabled');
  });

  it('a revoked credential or disabled application ends the token as before', async () => {
    const b = await w.token({ workstation_id: 'wsA1' });
    await h.ctx.apps.setStatus(w.a.app._id, 'disabled', 'owner-1');
    await b.get('/v1/me').expect(401);
  });

  it('denials are audited, at most once per token and reason per minute, without secrets', async () => {
    const b = await w.token({ workstation_id: 'wsA1' });
    for (let i = 0; i < 3; i++) await forbidden(b.get(`/v1/tenants/${w.tenant.wsA2}`));
    await forbidden(b.get('/v1/usage'), 'binding_not_allowed');
    const rows = await h.db.col('audit_logs').find({ action: 'api.binding_denied' }).toArray();
    expect(rows.map((r) => r.details.reason).sort()).toEqual(['binding_mismatch', 'binding_not_allowed']);
    expect(rows.find((r) => r.details.reason === 'binding_mismatch')!.details.operationId).toBe('getTenant');
    expect(JSON.stringify(rows)).not.toContain(b.token);
  });

  it('a route without a rule is refused for a bound token (fail closed), and for unbound ones when binding is required', async () => {
    const bound = await h.ctx.apps.authenticate((await w.token({ workstation_id: 'wsA1' })).token);
    const mkReq = (auth: typeof bound) => ({ application: auth, method: 'GET', params: {}, query: {}, body: {}, ip: '127.0.0.1', requestId: 'r1' }) as never;
    await expect(h.ctx.binding.enforce(mkReq(bound), 'someNewRoute')).rejects.toMatchObject({ status: 403, code: 'binding_not_allowed' });
    const unbound = await h.ctx.apps.authenticate((await w.token()).token);
    await expect(h.ctx.binding.enforce(mkReq(unbound), 'someNewRoute')).resolves.toBeUndefined();
    await h.ctx.profiles.save(w.a.app, { bizenly: { requireBinding: 'workstation' } }, { id: 'owner-1' });
    await expect(h.ctx.binding.enforce(mkReq(unbound), 'someNewRoute')).rejects.toBeInstanceOf(ApiError);
    await expect(h.ctx.binding.enforce(mkReq(unbound), 'someNewRoute')).rejects.toMatchObject({ code: 'binding_required' });
  });
});

describe('profile requireBinding: workstation', () => {
  it('refuses unbound tokens on resource routes but keeps me, listTenants and application-wide reads', async () => {
    await h.ctx.profiles.save(w.a.app, { bizenly: { requireBinding: 'workstation' } }, { id: 'owner-1' });
    const u = await w.token();
    await u.get('/v1/me').expect(200);
    await u.get('/v1/tenants').expect(200);
    await u.get('/v1/usage').expect(200);
    await u.get('/v1/webhooks').expect(200);
    for (const p of [`/v1/tenants/${w.tenant.wsA1}`, '/v1/voice-accounts', `/v1/calls/${w.call.wsA1}`, '/v1/calls', '/v1/devices', '/v1/dids']) {
      await forbidden(u.get(p), 'binding_required');
    }
    await forbidden(u.post('/v1/voice-accounts', { tenantId: w.tenant.wsA1, displayName: 'Z' }), 'binding_required');
    const b = await w.token({ workstation_id: 'wsA1' });
    await b.get(`/v1/tenants/${w.tenant.wsA1}`).expect(200);
    expect((await b.get('/v1/me').expect(200)).body.profile).toEqual({ requireBinding: 'workstation' });
  });

  it('other applications are not affected by a profile', async () => {
    const other = await h.mkApp('Other', { kind: 'custom' });
    await other.get('/v1/tenants').expect(200);
    await other.get('/v1/voice-accounts').expect(200);
  });
});

describe('event stream', () => {
  let server: Server;
  const sockets: WebSocket[] = [];
  beforeEach(async () => {
    server = createServer((_q, r) => r.end('x'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    h.ctx.events.stream.attach(server);
  });
  afterEach(async () => {
    for (const s of sockets.splice(0)) s.terminate();
    await h.ctx.events.stream.close();
    await new Promise<void>((r) => server.close(() => r()));
  });
  const open = (token: string) =>
    new Promise<{ events: { event: { tenantId: string | null; data: Record<string, unknown>; event: string } }[]; ws: WebSocket }>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/v1/events`, { headers: { Authorization: `Bearer ${token}` } });
      const events: { event: { tenantId: string | null; data: Record<string, unknown>; event: string } }[] = [];
      sockets.push(ws);
      ws.on('message', (d) => {
        const f = JSON.parse(String(d)) as { type: string; event?: never };
        if (f.type === 'event') events.push(f as never);
      });
      ws.on('unexpected-response', (_r, res) => reject(new Error(`status ${res.statusCode}`)));
      ws.on('open', () => resolve({ events, ws }));
      ws.on('error', () => undefined);
    });
  const publish = (tenantId: string | null, data: Record<string, unknown> = {}) => h.ctx.events.bus.publish({ appId: w.a.app._id, tenantId, type: 'call.created', data });

  it('a workstation token never receives another workstation\'s or application-wide events', async () => {
    const ws1 = await open((await w.token({ workstation_id: 'wsA1' })).token);
    const agency = await open((await w.token({ agency_id: 'ag-A' })).token);
    const all = await open((await w.token()).token);
    await new Promise((r) => setTimeout(r, 100));
    await publish(w.tenant.wsA2, { id: 'for-a2' });
    await publish(w.tenant.wsB1, { id: 'for-b1' });
    await publish(null, { id: 'app-wide' });
    await publish(w.tenant.wsA1, { id: 'for-a1' });
    await until(() => all.events.length >= 4);
    expect(all.events.map((e) => e.event.data.id)).toEqual(['for-a2', 'for-b1', 'app-wide', 'for-a1']);
    await until(() => agency.events.length >= 2);
    expect(agency.events.map((e) => e.event.data.id)).toEqual(['for-a2', 'for-a1']);
    await until(() => ws1.events.length >= 1);
    await new Promise((r) => setTimeout(r, 150));
    expect(ws1.events.map((e) => e.event.data.id)).toEqual(['for-a1']);
  });

  it('a voice-account token only receives events about its own account', async () => {
    const va = await open((await w.token({ voice_account_id: w.va.wsA1 })).token);
    await new Promise((r) => setTimeout(r, 100));
    await publish(w.tenant.wsA1, { id: 'other-agent', voiceAccountId: 'someone-else' });
    await publish(w.tenant.wsA1, { id: 'no-account' });
    await publish(w.tenant.wsA1, { id: 'mine', voiceAccountId: w.va.wsA1 });
    await until(() => va.events.length >= 1);
    await new Promise((r) => setTimeout(r, 150));
    expect(va.events.map((e) => e.event.data.id)).toEqual(['mine']);
  });
});
