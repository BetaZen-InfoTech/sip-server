import { createHash } from 'node:crypto';
import { SCOPE_NAMES } from '../../src/apps/catalog';
import { ROUTES } from '../../src/public-api/contract';
import { canonicalJson } from '../../src/security/audit-log';
import { until } from '../support/call-harness';
import { OWNER_ACTOR, makeV1Harness, type TestApp, type V1Harness } from '../support/app-harness';

let h: V1Harness;
beforeEach(async () => {
  h = await makeV1Harness();
});
afterEach(async () => h.closeAll());

async function tenant(a: TestApp, ref = 'ws-1', name = 'Main workstation') {
  return h.ctx.tenancy.createTenant(a.app, { name, externalRef: ref }, OWNER_ACTOR);
}
async function voiceAccount(a: TestApp, tenantId: string, displayName = 'Agent One', extra: object = {}) {
  const r = await a.post('/v1/voice-accounts', { tenantId, displayName, ...extra }).expect(201);
  return r.body as { voiceAccount: { id: string; state: string; sip: { username: string; extension: string } }; sip: { username: string; password: string | null; domain: string | null; port: number }; notice: string };
}

describe('/v1 basics', () => {
  it('serves the OpenAPI document without authentication and adds limits to /v1/me', async () => {
    const doc = await h.v1().get('/v1/openapi.json').expect(200);
    expect(doc.body.openapi).toBe('3.1.0');
    expect(doc.headers['cache-control']).toContain('max-age=300');
    const a = await h.mkApp('Limits app', { policy: { maxVoiceAccounts: 3, maxConcurrentCalls: 2 } });
    const me = await a.get('/v1/me').expect(200);
    expect(me.body.limits).toMatchObject({ maxVoiceAccounts: 3, maxConcurrentCalls: 2, allowOutbound: true, allowedPrefixes: ['+91'] });
    expect(me.body.application.id).toBe(a.app._id);
  });

  it('every scoped route refuses a token that lacks its scope, and public routes need none', async () => {
    const onlyUsage = await h.mkApp('Usage only', { scopes: ['usage:read'] });
    const fake = '11111111-1111-4111-8111-111111111111';
    for (const r of ROUTES) {
      if (!r.scope || r.scope === 'usage:read') continue;
      const path = `/v1/${r.path.replace(':id', fake)}`;
      const res = await (r.method === 'get' ? onlyUsage.get(path) : r.method === 'patch' ? onlyUsage.patch(path, {}) : onlyUsage.post(path, {}));
      expect([r.operationId, res.status, res.body.error?.code]).toEqual([r.operationId, 403, 'insufficient_scope']);
    }
    await onlyUsage.get('/v1/usage').expect(200);
    await onlyUsage.get('/v1/channels/usage').expect(200);
    await h.v1().get('/v1/tenants').expect(401);
    await h.v1().get('/v1/health').expect(200);
  });

  it('a token of an application that is not active gets no scopes', async () => {
    const pending = await h.mkApp('Pending app', { active: false });
    const r = await pending.get('/v1/tenants').expect(403);
    expect(r.body.error.code).toBe('insufficient_scope');
  });

  it('lists tenants with a cursor', async () => {
    const a = await h.mkApp('Pager');
    for (const ref of ['t1', 't2', 't3']) await tenant(a, ref, `Tenant ${ref}`);
    const first = await a.get('/v1/tenants?limit=2').expect(200);
    expect(first.body.items).toHaveLength(2);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const second = await a.get(`/v1/tenants?limit=2&cursor=${first.body.nextCursor}`).expect(200);
    expect(second.body.items).toHaveLength(1);
    expect(second.body.nextCursor).toBeNull();
    expect([...first.body.items, ...second.body.items].map((t: { externalRef: string }) => t.externalRef)).toEqual(['t1', 't2', 't3']);
    await a.get('/v1/tenants?cursor=not-a-cursor').expect(422);
    await a.get('/v1/tenants?limit=1000').expect(422);
    await a.get('/v1/tenants/not-a-uuid').expect(404);
  });
});

describe('voice accounts', () => {
  it('create returns the password once; the account is pending until the owner applies', async () => {
    const a = await h.mkApp('Bizenly-like');
    const t = await tenant(a);
    const created = await voiceAccount(a, t.id, 'Agent One', { externalRef: 'emp-7' });
    expect(created.voiceAccount.state).toBe('pending_apply');
    expect(created.sip.username).toMatch(/^va[a-z0-9]{10}$/);
    expect(created.sip.password).toMatch(/^[A-Za-z0-9]{24}$/);
    expect(created.sip).toMatchObject({ port: 5060, transports: ['udp', 'tcp'] });
    expect(created.voiceAccount.sip.extension).toMatch(/^20\d\d$/);
    expect(created.notice).toContain('Client networks');
    // the password is never returned again
    const again = await a.get(`/v1/voice-accounts/${created.voiceAccount.id}`).expect(200);
    expect(JSON.stringify(again.body)).not.toContain(created.sip.password!);
    // not in any log: the audit record carries no secret
    const audits = await h.db.col('audit_logs').find({}).toArray();
    expect(JSON.stringify(audits)).not.toContain(created.sip.password!);
    expect(audits.some((x) => x.action === 'voice_account.created' && x.actor_type === 'application')).toBe(true);

    await h.markApplied();
    expect((await a.get(`/v1/voice-accounts/${created.voiceAccount.id}`).expect(200)).body).toMatchObject({ state: 'active', credentialsPending: false, enabled: true, externalRef: 'emp-7' });
    // owner SIP page sees the endpoint, owned by the application
    const ep = await h.db.col('sip_endpoints').findOne({ username: created.sip.username });
    expect(ep?.app_id).toBe(a.app._id);
  });

  it('assigns the lowest free extension of the range, one account per extension', async () => {
    const a = await h.mkApp('Ext app');
    const t = await tenant(a);
    const x = await voiceAccount(a, t.id, 'A');
    const y = await voiceAccount(a, t.id, 'B');
    expect(x.voiceAccount.sip.extension).toBe('2000');
    expect(y.voiceAccount.sip.extension).toBe('2001');
  });

  it('refuses beyond the quota, without a range, and outbound without permission', async () => {
    const a = await h.mkApp('Small', { policy: { maxVoiceAccounts: 1 } });
    const t = await tenant(a);
    await voiceAccount(a, t.id);
    const over = await a.post('/v1/voice-accounts', { tenantId: t.id, displayName: 'Two' }).expect(429);
    expect(over.body.error).toMatchObject({ code: 'quota_exceeded', quota: 'voice_accounts', limit: 1 });
    expect(over.headers['retry-after']).toBeUndefined();

    const noRange = await h.mkApp('No range', { policy: { maxVoiceAccounts: 5, extensionRange: null as never } });
    const t2 = await tenant(noRange, 'x1');
    expect((await noRange.post('/v1/voice-accounts', { tenantId: t2.id, displayName: 'A' }).expect(409)).body.error.code).toBe('extension_range_missing');

    const noOut = await h.mkApp('No outbound', { policy: { allowOutbound: false } });
    const t3 = await tenant(noOut, 'y1');
    expect((await noOut.post('/v1/voice-accounts', { tenantId: t3.id, displayName: 'A', outboundDid: '+911140000002' }).expect(403)).body.error.code).toBe('outbound_not_allowed');
  });

  it('validates input and refuses an extension range that overlaps nothing but is exhausted', async () => {
    const a = await h.mkApp('Tiny range', { policy: { extensionRange: { from: 2500, to: 2500 } } });
    const t = await tenant(a);
    const bad = await a.post('/v1/voice-accounts', { tenantId: t.id, displayName: '<script>' }).expect(422);
    expect(bad.body.error.code).toBe('validation_failed');
    await a.post('/v1/voice-accounts', { tenantId: t.id, displayName: 'ok', unknownField: 1 }).expect(422);
    await voiceAccount(a, t.id, 'one');
    expect((await a.post('/v1/voice-accounts', { tenantId: t.id, displayName: 'two' }).expect(409)).body.error.code).toBe('extension_range_exhausted');
  });

  it('rotate: new password once, credentials pending until applied, at most 10 per day for an application', async () => {
    const a = await h.mkApp('Rotator');
    const t = await tenant(a);
    const c = await voiceAccount(a, t.id);
    const id = c.voiceAccount.id;
    await h.markApplied();
    const r = await a.post(`/v1/voice-accounts/${id}/rotate`).expect(200);
    expect(r.body.sip.password).toMatch(/^[A-Za-z0-9]{24}$/);
    expect(r.body.sip.password).not.toBe(c.sip.password);
    expect(r.body.voiceAccount).toMatchObject({ credentialsPending: true, state: 'pending_apply' });
    await h.markApplied();
    expect((await a.get(`/v1/voice-accounts/${id}`)).body).toMatchObject({ credentialsPending: false, state: 'active' });
    for (let i = 0; i < 9; i++) await a.post(`/v1/voice-accounts/${id}/rotate`).expect(200);
    const refused = await a.post(`/v1/voice-accounts/${id}/rotate`).expect(429);
    expect(refused.body.error).toMatchObject({ code: 'quota_exceeded', quota: 'rotations' });
    // the owner is not limited
    await h.ctx.tenancy.rotateVoiceAccount(a.app, id, OWNER_ACTOR);
  });

  it('disable and enable follow the apply; enabling in a disabled tenant is refused', async () => {
    const a = await h.mkApp('Toggler');
    const t = await tenant(a);
    const c = await voiceAccount(a, t.id);
    const id = c.voiceAccount.id;
    await h.markApplied();
    const off = await a.post(`/v1/voice-accounts/${id}/disable`).expect(200);
    expect(off.body).toMatchObject({ enabled: false, state: 'pending_apply' });
    await h.markApplied();
    expect((await a.get(`/v1/voice-accounts/${id}`)).body).toMatchObject({ enabled: false, state: 'disabled' });
    const ep = await h.db.col('sip_endpoints').findOne({ username: c.sip.username });
    expect(ep?.enabled).toBe(false);
    await h.ctx.tenancy.updateTenant(a.app, t.id, { status: 'disabled' }, OWNER_ACTOR);
    expect((await a.post(`/v1/voice-accounts/${id}/enable`).expect(403)).body.error.code).toBe('tenant_disabled');
    await h.ctx.tenancy.updateTenant(a.app, t.id, { status: 'active' }, OWNER_ACTOR);
    expect((await a.post(`/v1/voice-accounts/${id}/enable`).expect(200)).body.enabled).toBe(true);
  });

  it('patch: rename and the application\'s own reference (unique per application)', async () => {
    const a = await h.mkApp('Patcher');
    const t = await tenant(a);
    const x = await voiceAccount(a, t.id, 'First', { externalRef: 'e1' });
    const y = await voiceAccount(a, t.id, 'Second');
    const p = await a.patch(`/v1/voice-accounts/${x.voiceAccount.id}`, { displayName: 'Renamed', externalRef: 'e9' }).expect(200);
    expect(p.body).toMatchObject({ displayName: 'Renamed', externalRef: 'e9' });
    await a.patch(`/v1/voice-accounts/${y.voiceAccount.id}`, { externalRef: 'e9' }).expect(409);
    await a.patch(`/v1/voice-accounts/${x.voiceAccount.id}`, { externalRef: null }).expect(200);
    await a.patch(`/v1/voice-accounts/${x.voiceAccount.id}`, { password: 'x' }).expect(422);
  });

  it('the tenant must stay in the application mapping (Bizenly workstations)', async () => {
    const a = await h.mkApp('Bizenly', { kind: 'bizenly', mapping: { bizenlyApplicationId: 'biz-1', agencyId: 'ag-1', workstationIds: ['ws-1'] } });
    await expect(tenant(a, 'ws-other')).rejects.toMatchObject({ status: 422 });
    const t = await tenant(a, 'ws-1');
    expect(t.agencyId).toBe('ag-1');
    const c = await voiceAccount(a, t.id);
    await h.markApplied();
    // the workstation leaves the mapping: everything of that tenant stops at once (not cached)
    await h.ctx.apps.update(a.app._id, { mapping: { bizenlyApplicationId: 'biz-1', agencyId: 'ag-1', workstationIds: [] } }, 'owner-1');
    expect((await a.get(`/v1/tenants/${t.id}`).expect(200)).body.usable).toBe(false);
    expect((await a.post('/v1/voice-accounts', { tenantId: t.id, displayName: 'B' }).expect(403)).body.error.code).toBe('tenant_not_mapped');
    expect((await a.post('/v1/calls', { voiceAccountId: c.voiceAccount.id, destination: '2050' }).expect(403)).body.error.code).toBe('tenant_not_mapped');
  });
});

describe('tenant isolation: one application never sees or acts on another\'s data', () => {
  it('tenants, voice accounts, numbers and calls of A are invisible to B (404, empty lists)', async () => {
    const A = await h.mkApp('App A');
    const B = await h.mkApp('App B');
    const tA = await tenant(A, 'a-ws');
    const tB = await tenant(B, 'b-ws');
    const va = await voiceAccount(A, tA.id, 'A agent');
    const vb = await voiceAccount(B, tB.id, 'B agent');
    await h.markApplied();
    await h.ctx.sip.createDid({ number: '+911140000002', trunkId: h.ids.trunk }, 'owner-1');
    await h.ctx.tenancy.allocateDid(A.app, { number: '+911140000002', tenantId: tA.id }, OWNER_ACTOR);
    const call = await A.post('/v1/calls', { voiceAccountId: va.voiceAccount.id, destination: va.voiceAccount.sip.extension });
    expect([202, 403]).toContain(call.status); // internal to itself is fine or refused; either way a request exists below

    // reads
    await B.get(`/v1/tenants/${tA.id}`).expect(404);
    await B.get(`/v1/voice-accounts/${va.voiceAccount.id}`).expect(404);
    expect((await B.get('/v1/tenants').expect(200)).body.items.map((t: { id: string }) => t.id)).toEqual([tB.id]);
    expect((await B.get('/v1/voice-accounts').expect(200)).body.items.map((v: { id: string }) => v.id)).toEqual([vb.voiceAccount.id]);
    expect((await B.get('/v1/dids').expect(200)).body.items).toEqual([]);
    expect((await A.get('/v1/dids').expect(200)).body.items).toMatchObject([{ number: '+911140000002', tenantId: tA.id, usableAsCallerId: true }]);
    expect((await B.get('/v1/calls').expect(200)).body.items).toEqual([]);
    expect((await B.get('/v1/calls/active').expect(200)).body.items).toEqual([]);
    expect((await B.get('/v1/channels/usage').expect(200)).body.activeCalls).toBe(0);
    expect((await B.get(`/v1/voice-accounts?tenantId=${tA.id}`).expect(200)).body.items).toEqual([]);

    // writes
    await B.patch(`/v1/voice-accounts/${va.voiceAccount.id}`, { displayName: 'Hacked' }).expect(404);
    await B.post(`/v1/voice-accounts/${va.voiceAccount.id}/rotate`).expect(404);
    await B.post(`/v1/voice-accounts/${va.voiceAccount.id}/disable`).expect(404);
    await B.post(`/v1/voice-accounts/${va.voiceAccount.id}/enable`).expect(404);
    await B.post('/v1/voice-accounts', { tenantId: tA.id, displayName: 'In A tenant' }).expect(404); // body ids are selectors only
    await B.post('/v1/voice-accounts', { tenantId: tB.id, displayName: 'Own', outboundDid: '+911140000002' }).expect(404); // A's number
    await B.post('/v1/calls', { voiceAccountId: va.voiceAccount.id, destination: vb.voiceAccount.sip.extension }).expect(404);
    await B.post('/v1/calls', { voiceAccountId: vb.voiceAccount.id, destination: va.voiceAccount.sip.extension }).expect(403); // not B's extension
    const aCalls = (await A.get('/v1/calls/active').expect(200)).body.items;
    for (const c of aCalls) {
      await B.get(`/v1/calls/${c.id}`).expect(404);
      await B.post(`/v1/calls/${c.id}/hangup`, {}).expect(404);
    }
    // A's data is untouched
    expect((await A.get(`/v1/voice-accounts/${va.voiceAccount.id}`).expect(200)).body.displayName).toBe('A agent');
  });

  it('the owner cannot route a number allocated to A to an endpoint of B', async () => {
    const A = await h.mkApp('Alloc A');
    const B = await h.mkApp('Alloc B');
    const tB = await tenant(B, 'b');
    const vb = await voiceAccount(B, tB.id);
    await h.ctx.sip.createDid({ number: '+911140000003', trunkId: h.ids.trunk }, 'owner-1');
    await h.ctx.tenancy.allocateDid(A.app, { number: '+911140000003' }, OWNER_ACTOR);
    const ep = await h.db.col('sip_endpoints').findOne({ username: vb.sip.username });
    await expect(h.ctx.sip.updateDid('+911140000003', { routeEndpointId: ep!._id }, 'owner-1')).rejects.toMatchObject({ code: 'invalid' });
    await expect(h.ctx.sip.deleteDid('+911140000003', 'owner-1')).rejects.toMatchObject({ code: 'in_use' });
    // the same number cannot be allocated twice
    await expect(h.ctx.tenancy.allocateDid(B.app, { number: '+911140000003' }, OWNER_ACTOR)).rejects.toMatchObject({ status: 409 });
  });
});

describe('Idempotency-Key', () => {
  it('a repeated create returns the stored result, creates nothing twice and never stores the password', async () => {
    const a = await h.mkApp('Idem');
    const t = await tenant(a);
    const body = { tenantId: t.id, displayName: 'Once' };
    const first = await a.post('/v1/voice-accounts', body, 'key-create-0001').expect(201);
    const second = await a.post('/v1/voice-accounts', body, 'key-create-0001').expect(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.voiceAccount.id).toBe(first.body.voiceAccount.id);
    expect(second.body.sip.password).toBeNull();
    expect(second.body.secretRedacted).toBe(true);
    expect((await a.get('/v1/voice-accounts')).body.items).toHaveLength(1);
    const stored = JSON.stringify(await h.db.col('idempotency_keys').find({}).toArray());
    expect(stored).not.toContain(first.body.sip.password);
    expect(stored).toContain(first.body.voiceAccount.id);
  });

  it('the same key with a different request is refused; keys are per application', async () => {
    const a = await h.mkApp('Idem A');
    const b = await h.mkApp('Idem B');
    const ta = await tenant(a);
    const tb = await tenant(b);
    await a.post('/v1/voice-accounts', { tenantId: ta.id, displayName: 'One' }, 'shared-key-0001').expect(201);
    const clash = await a.post('/v1/voice-accounts', { tenantId: ta.id, displayName: 'Other' }, 'shared-key-0001').expect(422);
    expect(clash.body.error.code).toBe('idempotency_key_reused');
    // B using the same key string is a different request space
    const r = await b.post('/v1/voice-accounts', { tenantId: tb.id, displayName: 'One' }, 'shared-key-0001').expect(201);
    expect(r.headers['idempotent-replayed']).toBeUndefined();
  });

  it('a failed request is forgotten so the client can retry with the same key', async () => {
    const a = await h.mkApp('Idem fail', { policy: { maxVoiceAccounts: 0 } });
    const t = await tenant(a);
    await a.post('/v1/voice-accounts', { tenantId: t.id, displayName: 'One' }, 'retry-key-0001').expect(429);
    await h.ctx.policies.put(a.app._id, { maxVoiceAccounts: 5, maxConcurrentCalls: 1, callsPerMinute: 10, requestsPerMinute: 600, allowOutbound: false, allowedPrefixes: [], extensionRange: { from: 3000, to: 3010 } }, 'owner-1');
    await a.post('/v1/voice-accounts', { tenantId: t.id, displayName: 'One' }, 'retry-key-0001').expect(201);
  });

  it('a request still in progress answers 409 with Retry-After; an abandoned marker is taken over', async () => {
    const a = await h.mkApp('Idem busy');
    const t = await tenant(a);
    const body = { tenantId: t.id, displayName: 'Busy' };
    const id = createHash('sha256').update(`${a.app._id}:busy-key-00001`).digest('hex');
    const hash = createHash('sha256').update(`POST /v1/voice-accounts ${canonicalJson(body)}`).digest('hex');
    const col = h.db.col('idempotency_keys');
    await col.insertOne({ _id: id, app_id: a.app._id, method: 'POST', path: '/v1/voice-accounts', request_hash: hash, state: 'in_progress', created_at: new Date() } as never);
    const busy = await a.post('/v1/voice-accounts', body, 'busy-key-00001').expect(409);
    expect(busy.body.error.code).toBe('idempotency_in_progress');
    expect(busy.headers['retry-after']).toBe('1');
    await col.updateOne({ _id: id } as never, { $set: { created_at: new Date(Date.now() - 10 * 60_000) } });
    await a.post('/v1/voice-accounts', body, 'busy-key-00001').expect(201);
  });

  it('rejects malformed keys', async () => {
    const a = await h.mkApp('Idem bad');
    const t = await tenant(a);
    await a.post('/v1/voice-accounts', { tenantId: t.id, displayName: 'x' }, 'short').expect(422);
  });
});

describe('POST /v1/calls', () => {
  async function twoAgents(a: TestApp, ref = 'ws-1') {
    const t = await tenant(a, ref);
    const x = await voiceAccount(a, t.id, 'Agent X');
    const y = await voiceAccount(a, t.id, 'Agent Y');
    await h.markApplied();
    return { t, x, y };
  }

  it('returns 202 with the final call id; the runtime session keeps that id and is stamped with the application', async () => {
    const A = await h.mkApp('Caller app');
    const { t, x, y } = await twoAgents(A);
    const r = await A.post('/v1/calls', { voiceAccountId: x.voiceAccount.id, destination: y.voiceAccount.sip.extension, metadata: { ticket: 'T-1' } }, 'call-key-0001').expect(202);
    expect(r.body).toMatchObject({ status: 'originating' });
    const callId = r.body.callId as string;
    const ariReq = h.stub.requests.find((q) => q.method === 'POST' && q.path === '/channels')!;
    expect(ariReq.query).toMatchObject({ endpoint: `PJSIP/${x.sip.username}`, extension: y.voiceAccount.sip.extension, channelId: `bz-o-${callId}` });
    // before the channel enters Stasis the call is visible as originating
    const early = await A.get(`/v1/calls/${callId}`).expect(200);
    expect(early.body).toMatchObject({ id: callId, state: 'originating', direction: 'internal', tenantId: t.id, voiceAccountId: x.voiceAccount.id, metadata: { ticket: 'T-1' } });
    expect((await A.get('/v1/calls/active')).body.items.map((c: { id: string }) => c.id)).toContain(callId);
    // replay of the same request does not start a second call
    const replay = await A.post('/v1/calls', { voiceAccountId: x.voiceAccount.id, destination: y.voiceAccount.sip.extension, metadata: { ticket: 'T-1' } }, 'call-key-0001').expect(202);
    expect(replay.body.callId).toBe(callId);
    expect(h.stub.requests.filter((q) => q.method === 'POST' && q.path === '/channels')).toHaveLength(1);

    // the dialplan puts the channel into Stasis
    h.stub.inbound({ context: 'bz-internal', exten: y.voiceAccount.sip.extension, caller: x.voiceAccount.sip.extension, args: ['ep', y.sip.username], name: `PJSIP/${x.sip.username}-00000001`, id: `bz-o-${callId}` });
    const session = await until(() => h.db.col('call_sessions').findOne({ _id: callId } as never));
    expect(session).toMatchObject({ _id: callId, app_id: A.app._id, tenant_id: t.id, voice_account_id: x.voiceAccount.id, direction: 'internal', app_metadata: { ticket: 'T-1' } });
    const view = await A.get(`/v1/calls/${callId}`).expect(200);
    expect(view.body).toMatchObject({ id: callId, tenantId: t.id, voiceAccountId: x.voiceAccount.id, metadata: { ticket: 'T-1' } });
    expect(Object.keys(view.body).sort()).toEqual(['answeredAt', 'channel', 'createdAt', 'did', 'direction', 'endReason', 'endedAt', 'from', 'id', 'metadata', 'ringingAt', 'state', 'talkSeconds', 'tenantId', 'to', 'voiceAccountId', 'whatsapp']);
    expect((await A.get('/v1/calls?state=active')).body.items.map((c: { id: string }) => c.id)).toContain(callId);

    // hang up through the API
    await A.post(`/v1/calls/${callId}/hangup`, {}, 'hangup-key-0001').expect(200, { ok: true });
    const ended = await until(async () => {
      const s = await h.db.col('call_sessions').findOne({ _id: callId } as never);
      return s && ['completed', 'failed', 'canceled'].includes(s.state as string) ? s : null;
    });
    expect(ended.app_id).toBe(A.app._id);
    await h.ctx.calls.idle();
    expect((await A.post(`/v1/calls/${callId}/hangup`, {}).expect(409)).body.error.code).toBe('call_state_changed');
    expect((await A.get('/v1/calls?state=ended')).body.items.map((c: { id: string }) => c.id)).toContain(callId);
    // the request row was linked to the session
    expect((await h.db.col('call_requests').findOne({ _id: callId } as never))?.state).toBe('linked');
  });

  it('refuses destinations of other applications and unknown extensions; the cross-application guard holds in the runtime too', async () => {
    const A = await h.mkApp('Guard A');
    const B = await h.mkApp('Guard B');
    const a = await twoAgents(A, 'a');
    const b = await twoAgents(B, 'b');
    const res = await A.post('/v1/calls', { voiceAccountId: a.x.voiceAccount.id, destination: b.x.voiceAccount.sip.extension }).expect(403);
    expect(res.body.error.code).toBe('destination_not_allowed');
    await A.post('/v1/calls', { voiceAccountId: a.x.voiceAccount.id, destination: '1002' }).expect(403); // an owner endpoint
    // the dialplan route is refused by the runtime as well (controlled mode)
    expect(await h.ctx.tenancy.internalCallAllowed(a.x.sip.username, b.x.sip.username)).toBe(false);
    expect(await h.ctx.tenancy.internalCallAllowed(a.x.sip.username, 'bob')).toBe(false);
    expect(await h.ctx.tenancy.internalCallAllowed(a.x.sip.username, a.y.sip.username)).toBe(true);
    expect(await h.ctx.tenancy.internalCallAllowed('alice', b.x.sip.username)).toBe(true); // owner endpoints may call anyone
    const sid = h.stub.inbound({ context: 'bz-internal', exten: b.x.voiceAccount.sip.extension, caller: a.x.voiceAccount.sip.extension, args: ['ep', b.x.sip.username], name: `PJSIP/${a.x.sip.username}-00000002` });
    const doc = await until(() => h.db.col('call_sessions').findOne({ a_channel_id: sid }));
    expect(doc.state).toBe('failed');
    expect(doc.end_reason).toBe('rejected');
    await until(() => !h.stub.channels.has(sid));
  });

  it('state and policy checks: not ready, disabled, offline, outbound rules, kill switch, mode', async () => {
    const A = await h.mkApp('Rules');
    const t = await tenant(A);
    const out = await voiceAccount(A, t.id, 'Outbound agent');
    const peer = await voiceAccount(A, t.id, 'Peer');
    // not applied yet
    expect((await A.post('/v1/calls', { voiceAccountId: out.voiceAccount.id, destination: peer.voiceAccount.sip.extension }).expect(409)).body.error.code).toBe('voice_account_not_ready');
    await h.markApplied();
    // no outbound settings on the account
    expect((await A.post('/v1/calls', { voiceAccountId: out.voiceAccount.id, destination: '+919876543210' }).expect(403)).body.error.code).toBe('outbound_not_allowed');
    // an account with an allocated caller ID may call allowed prefixes only
    await h.ctx.sip.createDid({ number: '+911140000004', trunkId: h.ids.trunk }, 'owner-1');
    await h.ctx.tenancy.allocateDid(A.app, { number: '+911140000004', tenantId: t.id }, OWNER_ACTOR);
    const caller = await voiceAccount(A, t.id, 'Caller', { outboundDid: '+911140000004', allowedPrefixes: ['+91'] });
    await h.markApplied();
    expect(caller.voiceAccount.state).toBe('pending_apply');
    await A.post('/v1/calls', { voiceAccountId: caller.voiceAccount.id, destination: '+919876543210' }).expect(202);
    expect((await A.post('/v1/calls', { voiceAccountId: caller.voiceAccount.id, destination: '+442071234567' }).expect(403)).body.error.code).toBe('destination_not_allowed');
    await h.ctx.calls.setOutboundBlocked(true, 'owner-1');
    expect((await A.post('/v1/calls', { voiceAccountId: caller.voiceAccount.id, destination: '+919876543211' }).expect(409)).body.error.code).toBe('outbound_blocked');
    await h.ctx.calls.setOutboundBlocked(false, 'owner-1');
    // prefixes outside the application's policy cannot be given to an account
    expect((await A.post('/v1/voice-accounts', { tenantId: t.id, displayName: 'Wide', outboundDid: '+911140000004', allowedPrefixes: ['+44'] }).expect(422)).body.error.code).toBe('validation_failed');
    // modes of later phases are refused, never faked
    expect((await A.post('/v1/calls', { voiceAccountId: caller.voiceAccount.id, destination: '+919876543210', mode: 'ai_agent' }).expect(422)).body.error.code).toBe('mode_not_supported');
    // an offline phone
    h.stub.offline.add(peer.sip.username);
    expect((await A.post('/v1/calls', { voiceAccountId: peer.voiceAccount.id, destination: out.voiceAccount.sip.extension }).expect(409)).body.error.code).toBe('endpoint_offline');
    // disabled accounts cannot call
    await A.post(`/v1/voice-accounts/${out.voiceAccount.id}/disable`).expect(200);
    expect((await A.post('/v1/calls', { voiceAccountId: out.voiceAccount.id, destination: peer.voiceAccount.sip.extension }).expect(409)).body.error.code).toBe('voice_account_disabled');
    // bad destination
    await A.post('/v1/calls', { voiceAccountId: peer.voiceAccount.id, destination: '9876543210' }).expect(422);
  });

  it('concurrency and call-rate limits answer 429 with their own codes', async () => {
    const A = await h.mkApp('Limits', { policy: { maxConcurrentCalls: 2, callsPerMinute: 60 } });
    const { x, y } = await twoAgents(A);
    const call = () => A.post('/v1/calls', { voiceAccountId: x.voiceAccount.id, destination: y.voiceAccount.sip.extension });
    await call().expect(202);
    await call().expect(202);
    const third = await call().expect(429);
    expect(third.body.error).toMatchObject({ code: 'concurrency_limit', quota: 'concurrent_calls', limit: 2 });
    expect((await A.get('/v1/channels/usage')).body).toMatchObject({ originating: 2, maxConcurrentCalls: 2, voiceAccounts: { count: 2, max: 10 } });
    const limitEvent = await h.db.col('event_outbox').findOne({ app_id: A.app._id, type: 'channel.limit.reached' });
    expect(limitEvent).not.toBeNull();

    const B = await h.mkApp('Rate', { policy: { maxConcurrentCalls: 1000, callsPerMinute: 1 } });
    const b = await twoAgents(B, 'rate');
    let last = 0;
    let retryAfter: string | undefined;
    for (let i = 0; i < 12 && last !== 429; i++) {
      const r = await B.post('/v1/calls', { voiceAccountId: b.x.voiceAccount.id, destination: b.y.voiceAccount.sip.extension });
      last = r.status;
      retryAfter = r.headers['retry-after'];
      if (r.status === 429) expect(r.body.error.code).toBe('call_rate_limited');
    }
    expect(last).toBe(429);
    expect(Number(retryAfter)).toBeGreaterThan(0);
  });

  it('requests nobody picks up end as failed (not_answered) and publish call.failed once', async () => {
    const A = await h.mkApp('Sweep');
    const { x, y } = await twoAgents(A);
    const r = await A.post('/v1/calls', { voiceAccountId: x.voiceAccount.id, destination: y.voiceAccount.sip.extension }).expect(202);
    await h.db.col('call_requests').updateOne({ _id: r.body.callId } as never, { $set: { expires_at: new Date(Date.now() - 1000) } });
    expect(await h.ctx.callRequests.sweepOnce()).toBe(1);
    expect(await h.ctx.callRequests.sweepOnce()).toBe(0);
    const view = await A.get(`/v1/calls/${r.body.callId}`).expect(200);
    expect(view.body).toMatchObject({ state: 'failed', endReason: 'not_answered' });
    expect(await h.db.col('event_outbox').countDocuments({ app_id: A.app._id, type: 'call.failed', dedupe_key: `req:${r.body.callId}:failed` })).toBe(1);
    // an originating request can be hung up before the call reaches Asterisk's dialplan
    const r2 = await A.post('/v1/calls', { voiceAccountId: x.voiceAccount.id, destination: y.voiceAccount.sip.extension }).expect(202);
    await A.post(`/v1/calls/${r2.body.callId}/hangup`, {}).expect(200);
    expect((await A.get(`/v1/calls/${r2.body.callId}`)).body.state).toBe('canceled');
  });
});

describe('usage and rate limits', () => {
  it('usage counts requests and originates per application and day', async () => {
    const A = await h.mkApp('Usage A');
    const B = await h.mkApp('Usage B');
    await A.get('/v1/me');
    await A.get('/v1/tenants');
    const u = await A.get('/v1/usage').expect(200);
    expect(u.body.items).toHaveLength(7);
    expect(u.body.totals.apiRequests).toBeGreaterThanOrEqual(3);
    expect((await B.get('/v1/usage')).body.totals.apiRequests).toBe(1);
    await A.get('/v1/usage?from=2020-01-01&to=2026-12-31').expect(422);
    await A.get('/v1/usage?from=bad').expect(422);
  });

  it('the per-application budget answers 429 with RateLimit headers and Retry-After', async () => {
    const limited = await makeV1Harness({ appRateOverride: 40 });
    try {
      const a = await limited.mkApp('Throttled');
      const first = await a.get('/v1/me').expect(200);
      expect(first.headers['ratelimit-limit']).toBe('40');
      expect(Number(first.headers['ratelimit-remaining'])).toBe(9);
      let refused = first;
      for (let i = 0; i < 12 && refused.status === 200; i++) refused = await a.get('/v1/me');
      expect(refused.status).toBe(429);
      expect(refused.body.error.code).toBe('rate_limited');
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
      expect(refused.headers['ratelimit-remaining']).toBe('0');
      // another application has its own budget
      const other = await limited.mkApp('Other');
      await other.get('/v1/me').expect(200);
      const day = await limited.ctx.usage.daily(a.app._id);
      expect(day.totals.apiRateLimited).toBeGreaterThanOrEqual(1);
    } finally {
      await limited.closeAll();
    }
  });
});

describe('scopes list', () => {
  it('the new scopes exist', () => {
    expect(SCOPE_NAMES).toEqual(expect.arrayContaining(['tenants:read', 'events:read']));
  });
});
