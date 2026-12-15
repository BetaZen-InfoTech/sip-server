import { routeSpec } from '../../src/public-api/contract';
import type { DidEnv } from './did-support';
import { BZ, boot, code, party, type Party } from './api-bz-support';

/** 0.9.0 public controller: SIP endpoints (facade over voice accounts) and WhatsApp SIP (facade over Meta connections). Real HTTP. */

const schemaOf = (id: string) => routeSpec(id).response.schema;
const SELF = { didSelfService: true, didPool: 'all_available', maxDids: 20 } as const;

let e: DidEnv;
let A: Party;
let B: Party;
beforeEach(async () => {
  e = await boot();
  A = await party(e, 'ResA', ['w1', 'w2'], SELF);
  B = await party(e, 'ResB', ['b1'], SELF);
}, 120_000);
afterEach(async () => e.close());

const col = (n: string) => e.h.db.col(n as never) as any;
const eventTypes = async (appId: string): Promise<string[]> => (await col('event_outbox').find({ app_id: appId }).toArray()).map((r: any) => r.type as string);

async function endpoint(P: Party, ws: string, name = 'Desk', extra: object = {}, key = `idem-sip-${Math.random().toString(36).slice(2, 12)}`) {
  const r = await P.t.post(`${BZ}/sip/endpoints`, { workstationId: ws, displayName: name, ...extra }, key);
  expect([name, r.status, code(r)]).toEqual([name, 201, undefined]);
  return r.body as { endpoint: { id: string; sip: { username: string } }; sip: { password: string | null } };
}

describe('SIP endpoints: scopes, kind, validation', () => {
  it('needs a token, the sip:endpoints scope and a Bizenly application', async () => {
    expect((await e.h.v1().get(`${BZ}/sip/endpoints`)).status).toBe(401);
    const id = '11111111-1111-4111-8111-111111111111';
    const noScope = await e.h.mkApp('NoScope sip', { kind: 'bizenly', mapping: { bizenlyApplicationId: 'b-ns', agencies: [{ agencyId: 'ag-X', workstationIds: ['wsX'] }] }, scopes: ['calls:read'] });
    for (const [m, p] of [['get', 'sip/endpoints'], ['post', 'sip/endpoints'], ['post', `sip/endpoints/${id}/rotate`], ['post', `sip/endpoints/${id}/revoke`], ['post', 'whatsapp-sip/provision'], ['get', 'whatsapp-sip/accounts'], ['post', `whatsapp-sip/${id}/verify`], ['post', `whatsapp-sip/${id}/disconnect`]] as const) {
      const r = m === 'get' ? await noScope.get(`${BZ}/${p}`) : await noScope.post(`${BZ}/${p}`, {});
      expect([p, r.status, code(r)]).toEqual([p, 403, 'insufficient_scope']);
    }
    const other = await e.h.mkApp('Generic sip');
    for (const p of ['sip/endpoints', 'whatsapp-sip/accounts']) {
      const r = await other.get(`${BZ}/${p}`);
      expect([p, r.status, code(r)]).toEqual([p, 422, 'app_not_eligible']);
    }
  });

  it('refuses invalid input with 422 validation_failed', async () => {
    const bad = async (b: object) => {
      const r = await A.t.post(`${BZ}/sip/endpoints`, b);
      return [r.status, code(r)];
    };
    expect(await bad({})).toEqual([422, 'validation_failed']);
    expect(await bad({ workstationId: 'w1' })).toEqual([422, 'validation_failed']);
    expect(await bad({ workstationId: 'w1', displayName: '<script>' })).toEqual([422, 'validation_failed']);
    expect(await bad({ workstationId: 'w1', displayName: 'Ok', trunkId: 'x' })).toEqual([422, 'validation_failed']);
    expect(await bad({ workstationId: 'w1', displayName: 'Ok', codecs: ['speex'] })).toEqual([422, 'validation_failed']);
    expect(await bad({ workstationId: 'w1', displayName: 'Ok', maxContacts: 9 })).toEqual([422, 'validation_failed']);
    expect(await bad({ workstationId: 'w1', displayName: 'Ok', outboundDidId: 'nope' })).toEqual([422, 'validation_failed']);
    const q = await A.t.get(`${BZ}/sip/endpoints?state=weird`);
    expect([q.status, code(q)]).toEqual([422, 'validation_failed']);
    expect((await A.t.post(`${BZ}/sip/endpoints/not-a-uuid/rotate`, {})).status).toBe(404);
    const body = await A.t.post(`${BZ}/sip/endpoints/11111111-1111-4111-8111-111111111111/rotate`, { x: 1 });
    expect([body.status, code(body)]).toEqual([422, 'validation_failed']);
  });
});

describe('SIP endpoints: create, list, rotate, revoke', () => {
  it('dtmfMode: defaults to rfc4733, is stored and shown, and is refused for WebRTC', async () => {
    const def = await endpoint(A, 'w1', 'Dtmf default');
    expect((def.endpoint as any).dtmfMode).toBe('rfc4733');
    const inband = await endpoint(A, 'w1', 'Dtmf inband', { dtmfMode: 'inband' });
    schemaOf('bzCreateSipEndpoint').parse(inband);
    expect((inband.endpoint as any).dtmfMode).toBe('inband');
    const stored = await col('sip_endpoints').findOne({ username: inband.endpoint.sip.username });
    expect(stored.dtmf_mode).toBe('inband');
    const list = await A.t.get(`${BZ}/sip/endpoints`).expect(200);
    expect(list.body.items.find((i: any) => i.id === inband.endpoint.id).dtmfMode).toBe('inband');
    expect((await endpoint(A, 'w1', 'Dtmf web ok', { webrtc: true, dtmfMode: 'rfc4733' })).endpoint).toMatchObject({ dtmfMode: 'rfc4733', webrtc: true });
    const bad = await A.t.post(`${BZ}/sip/endpoints`, { workstationId: 'w1', displayName: 'Dtmf web', webrtc: true, dtmfMode: 'info' }, 'idem-sip-dtmf-bad-0001');
    expect(bad.status).toBe(422);
    const unknown = await A.t.post(`${BZ}/sip/endpoints`, { workstationId: 'w1', displayName: 'Dtmf x', dtmfMode: 'morse' }, 'idem-sip-dtmf-bad-0002');
    expect(unknown.status).toBe(422);
  });

  it('creates an endpoint for a workstation: contract shape, secret once, events, change feed', async () => {
    const r = await A.t.post(`${BZ}/sip/endpoints`, { workstationId: 'w1', displayName: 'Front desk', externalRef: 'fd-1', webrtc: true, codecs: ['alaw', 'ulaw'] }, 'idem-sip-create-0001');
    expect(r.status).toBe(201);
    schemaOf('bzCreateSipEndpoint').parse(r.body);
    expect(r.body.sip.password).toMatch(/.{12,}/);
    expect(r.body.endpoint).toMatchObject({ workstationId: 'w1', tenantId: A.tenant.w1, displayName: 'Front desk', externalRef: 'fd-1', enabled: true, webrtc: true, outbound: null });
    expect(r.body.endpoint.sip.username).toBe(r.body.sip.username);
    expect(JSON.stringify(r.body.endpoint)).not.toContain(r.body.sip.password);
    // a replay with the same key shows no password
    const replay = await A.t.post(`${BZ}/sip/endpoints`, { workstationId: 'w1', displayName: 'Front desk', externalRef: 'fd-1', webrtc: true, codecs: ['alaw', 'ulaw'] }, 'idem-sip-create-0001');
    expect(replay.status).toBe(201);
    expect(replay.body.sip.password).toBeNull();
    expect(replay.body.endpoint.id).toBe(r.body.endpoint.id);
    expect(await col('voice_accounts').countDocuments({ app_id: A.app._id })).toBe(1);
    // read model: listed with live status (true/false/null, never invented text)
    const list = await A.t.get(`${BZ}/sip/endpoints`).expect(200);
    schemaOf('bzListSipEndpoints').parse(list.body);
    expect(list.body.items).toHaveLength(1);
    expect([true, false, null]).toContain(list.body.items[0].registered);
    expect(JSON.stringify(list.body)).not.toContain(r.body.sip.password);
    expect((await A.t.get(`${BZ}/sip/endpoints?workstationId=w1`).expect(200)).body.items).toHaveLength(1);
    expect((await A.t.get(`${BZ}/sip/endpoints?workstationId=w2`).expect(200)).body.items).toHaveLength(0);
    // events + change feed: created only; no registered/unregistered signal is invented
    const types = await eventTypes(A.app._id);
    expect(types).toContain('sip.endpoint.created');
    expect(types.filter((t) => t === 'sip.endpoint.registered' || t === 'sip.endpoint.unregistered')).toEqual([]);
    const feed = await col('integration_changes').find({ app_id: A.app._id, resource_type: 'sip_endpoint' }).toArray();
    expect(feed).toHaveLength(1);
    expect(feed[0].data.id).toBe(r.body.endpoint.id);
    expect(JSON.stringify(feed)).not.toContain(r.body.sip.password);
    // the voice account of a workstation is its isolation unit: stored with tenant and workstation
    expect(await col('voice_accounts').findOne({ _id: r.body.endpoint.id })).toMatchObject({ app_id: A.app._id, tenant_id: A.tenant.w1, workstation_id: 'w1' });
  });

  it('the password reaches no log, audit row, event or change row', async () => {
    const c = await endpoint(A, 'w1', 'Leak check');
    const rot = await A.t.post(`${BZ}/sip/endpoints/${c.endpoint.id}/rotate`, {}, 'idem-sip-rot-leak-1').expect(200);
    const secrets = [c.sip.password!, rot.body.sip.password];
    expect(secrets[0]).not.toBe(secrets[1]);
    for (const name of ['audit_logs', 'event_outbox', 'integration_changes', 'idempotency_keys', 'voice_accounts', 'sip_endpoints']) {
      const dump = JSON.stringify(await col(name).find({}).toArray());
      for (const s of secrets) expect([name, dump.includes(s)]).toEqual([name, false]);
    }
  });

  it('caller ID: only a DID assigned to that workstation with caller-ID capability', async () => {
    const own = await e.did('+911140101001');
    const other = await e.did('+911140101002');
    const foreign = await e.did('+911140101003');
    await A.t.post(`${BZ}/dids/assign`, { didId: own, workstationId: 'w1' }, 'idem-sip-did-0001').expect(200);
    await A.t.post(`${BZ}/dids/assign`, { didId: other, workstationId: 'w2' }, 'idem-sip-did-0002').expect(200);
    await B.t.post(`${BZ}/dids/assign`, { didId: foreign, workstationId: 'b1' }, 'idem-sip-did-0003').expect(200);
    const unassigned = await e.did('+911140101004');
    const refuse = async (didId: string) => {
      const r = await A.t.post(`${BZ}/sip/endpoints`, { workstationId: 'w1', displayName: 'CID', outboundDidId: didId });
      return [r.status, code(r)];
    };
    expect(await refuse(other)).toEqual([409, 'did_not_assigned']); // another workstation of the same application
    expect(await refuse(unassigned)).toEqual([404, 'not_found']); // not held: not revealed
    expect(await refuse(foreign)).toEqual([404, 'not_found']); // another application
    const ok = await A.t.post(`${BZ}/sip/endpoints`, { workstationId: 'w1', displayName: 'CID', outboundDidId: own, allowedPrefixes: ['+91'] }, 'idem-sip-did-0004').expect(201);
    expect(ok.body.endpoint.outbound).toMatchObject({ callerIdDidId: own, callerId: '+911140101001', allowedPrefixes: ['+91'] });
    // no capability -> no caller ID
    await col('did_numbers').updateOne({ _id: '+911140101001' }, { $set: { 'capabilities.caller_id': false } });
    expect(await refuse(own)).toEqual([409, 'did_not_assigned']);
    // prefixes need a caller ID
    const p = await A.t.post(`${BZ}/sip/endpoints`, { workstationId: 'w1', displayName: 'CID2', allowedPrefixes: ['+91'] });
    expect([p.status, code(p)]).toEqual([422, 'validation_failed']);
  });

  it('limits: voice-account quota answers 429 quota_exceeded; a non-active workstation answers 409', async () => {
    const pol = await e.h.ctx.policies.get(A.app._id);
    await e.h.ctx.policies.put(A.app._id, { ...pol, maxVoiceAccounts: 2 }, 'owner-1');
    await endpoint(A, 'w1', 'One');
    await endpoint(A, 'w2', 'Two');
    const q = await A.t.post(`${BZ}/sip/endpoints`, { workstationId: 'w1', displayName: 'Three' });
    expect([q.status, code(q)]).toEqual([429, 'quota_exceeded']);
    await A.t.post(`${BZ}/workstations/w2/suspend`, {}, 'idem-sip-suspend-1').expect(200);
    const s = await A.t.post(`${BZ}/sip/endpoints`, { workstationId: 'w2', displayName: 'Late' });
    expect([s.status, code(s)]).toEqual([409, 'workstation_not_active']);
    const two = (await A.t.get(`${BZ}/sip/endpoints?workstationId=w2`).expect(200)).body.items[0];
    const rot = await A.t.post(`${BZ}/sip/endpoints/${two.id}/rotate`, {});
    expect([rot.status, code(rot)]).toEqual([409, 'workstation_not_active']);
  });

  it('rotate: new secret once, quota of 10 a day, replay without secret', async () => {
    const c = await endpoint(A, 'w1', 'Rot');
    const r = await A.t.post(`${BZ}/sip/endpoints/${c.endpoint.id}/rotate`, {}, 'idem-sip-rot-0001').expect(200);
    schemaOf('bzRotateSipEndpoint').parse(r.body);
    expect(r.body.sip.password).not.toBe(c.sip.password);
    expect(r.body.endpoint.credentialsPending).toBe(true);
    const replay = await A.t.post(`${BZ}/sip/endpoints/${c.endpoint.id}/rotate`, {}, 'idem-sip-rot-0001').expect(200);
    expect(replay.body.sip.password).toBeNull();
    for (let i = 0; i < 9; i++) await A.t.post(`${BZ}/sip/endpoints/${c.endpoint.id}/rotate`, {}, `idem-sip-rot-loop-${i}`).expect(200);
    const over = await A.t.post(`${BZ}/sip/endpoints/${c.endpoint.id}/rotate`, {}, 'idem-sip-rot-over-1');
    expect([over.status, code(over)]).toEqual([429, 'quota_exceeded']);
  });

  it('revoke: endpoint switched off, SIP password replaced, devices revoked, event published; rotate then refuses', async () => {
    const c = await endpoint(A, 'w1', 'Gone');
    const before = await e.h.ctx.vault.getByName(`sip.endpoint.${(await col('voice_accounts').findOne({ _id: c.endpoint.id })).endpoint_id}`);
    expect(before).toBe(c.sip.password);
    await col('devices').insertOne({
      _id: '22222222-2222-4222-8222-222222222222', app_id: A.app._id, tenant_id: A.tenant.w1, voice_account_id: c.endpoint.id, installation_id: 'install-w1-0001', platform: 'web', label: null, app_version: null,
      push_kind: 'none', push_env: null, push_topic: null, push_secret_id: null, push_fingerprint: null, push_suffix: null, last_push_at: null, last_push_error: null, push_failures: 0,
      state: 'active', revoked_at: null, revoked_by: null, revoke_reason: null, last_seen_at: new Date(), created_at: new Date(), updated_at: new Date(),
    });
    const r = await A.t.post(`${BZ}/sip/endpoints/${c.endpoint.id}/revoke`, { reason: 'employee left' }, 'idem-sip-revoke-001');
    expect([r.status, code(r)]).toEqual([200, undefined]);
    schemaOf('bzRevokeSipEndpoint').parse(r.body);
    expect(r.body).toMatchObject({ id: c.endpoint.id, enabled: false, credentialsPending: true });
    const va = await col('voice_accounts').findOne({ _id: c.endpoint.id });
    expect(va).toMatchObject({ desired_enabled: false, disabled_by: 'application' });
    const after = await e.h.ctx.vault.getByName(`sip.endpoint.${va.endpoint_id}`);
    expect(after).not.toBe(c.sip.password);
    expect(await col('sip_endpoints').findOne({ _id: va.endpoint_id })).toMatchObject({ enabled: false });
    expect(await col('devices').findOne({ _id: '22222222-2222-4222-8222-222222222222' })).toMatchObject({ state: 'revoked' });
    expect(await eventTypes(A.app._id)).toContain('sip.endpoint.revoked');
    expect((await col('audit_logs').find({ action: 'bizenly.sip_endpoint.revoked' }).toArray())).toHaveLength(1);
    const rot = await A.t.post(`${BZ}/sip/endpoints/${c.endpoint.id}/rotate`, {});
    expect([rot.status, code(rot)]).toEqual([409, 'conflict']);
    // repeating the revoke is safe
    await A.t.post(`${BZ}/sip/endpoints/${c.endpoint.id}/revoke`, {}, 'idem-sip-revoke-002').expect(200);
    // the owner's own disable is never overwritten by an application revoke
    const o = await endpoint(A, 'w2', 'Owner off');
    await e.h.ctx.tenancy.setVoiceAccountEnabled(A.app, o.endpoint.id, false, { type: 'owner', id: 'owner-1' });
    await A.t.post(`${BZ}/sip/endpoints/${o.endpoint.id}/revoke`, {}, 'idem-sip-revoke-003').expect(200);
    expect(await col('voice_accounts').findOne({ _id: o.endpoint.id })).toMatchObject({ disabled_by: 'owner' });
  });
});

describe('SIP endpoints: isolation', () => {
  it('another application cannot create for, list, rotate or revoke endpoints of this one (404)', async () => {
    const c = await endpoint(A, 'w1', 'Mine');
    const create = await B.t.post(`${BZ}/sip/endpoints`, { workstationId: 'w1', displayName: 'Steal' });
    expect([create.status, code(create)]).toEqual([404, 'not_found']);
    const rot = await B.t.post(`${BZ}/sip/endpoints/${c.endpoint.id}/rotate`, {});
    expect([rot.status, code(rot)]).toEqual([404, 'not_found']);
    const rev = await B.t.post(`${BZ}/sip/endpoints/${c.endpoint.id}/revoke`, {});
    expect([rev.status, code(rev)]).toEqual([404, 'not_found']);
    expect((await B.t.get(`${BZ}/sip/endpoints`).expect(200)).body.items).toEqual([]);
    const byWs = await B.t.get(`${BZ}/sip/endpoints?workstationId=w1`);
    expect([byWs.status, code(byWs)]).toEqual([404, 'not_found']);
    expect(await col('voice_accounts').findOne({ _id: c.endpoint.id })).toMatchObject({ desired_enabled: true });
  });

  it('a workstation-bound token manages only its own workstation: others are 403 binding_mismatch, other workstations stay hidden', async () => {
    const own = await endpoint(A, 'w1', 'Own');
    const peer = await endpoint(A, 'w2', 'Peer');
    const b1 = await A.bound({ workstation_id: 'w1' });
    expect(b1.status).toBe(200);
    const list = await b1.get(`${BZ}/sip/endpoints`).expect(200);
    expect(list.body.items.map((x: any) => x.id)).toEqual([own.endpoint.id]);
    const other = await b1.get(`${BZ}/sip/endpoints?workstationId=w2`);
    expect([other.status, code(other)]).toEqual([403, 'binding_mismatch']);
    const create = await b1.post(`${BZ}/sip/endpoints`, { workstationId: 'w2', displayName: 'Cross' }, 'idem-sip-cross-0001');
    expect([create.status, code(create)]).toEqual([403, 'binding_mismatch']);
    expect((await b1.post(`${BZ}/sip/endpoints/${peer.endpoint.id}/rotate`, {}, 'idem-sip-cross-0002')).status).toBe(403);
    expect((await b1.post(`${BZ}/sip/endpoints/${peer.endpoint.id}/revoke`, {}, 'idem-sip-cross-0003')).status).toBe(403);
    expect(await col('voice_accounts').findOne({ _id: peer.endpoint.id })).toMatchObject({ desired_enabled: true });
    // its own workstation works
    const mine = await b1.post(`${BZ}/sip/endpoints`, { workstationId: 'w1', displayName: 'Second' }, 'idem-sip-own-0001');
    expect([mine.status, code(mine)]).toEqual([201, undefined]);
    expect((await b1.post(`${BZ}/sip/endpoints/${own.endpoint.id}/rotate`, {}, 'idem-sip-own-0002')).status).toBe(200);
    // a voice-account-bound token is not a management token
    const vb = await A.bound({ voice_account_id: own.endpoint.id });
    expect((await vb.post(`${BZ}/sip/endpoints`, { workstationId: 'w1', displayName: 'VA' }, 'idem-sip-vab-0001')).status).toBe(403);
  });
});

describe('WhatsApp SIP', () => {
  const body = (o: object = {}) => ({ workstationId: 'w1', phoneNumberId: '110000000000001', wabaId: '220000000000001', businessNumber: '+919810000001', ...o });

  it('provisions an official Cloud API connection for a workstation; repeating returns the same one', async () => {
    const r = await A.t.post(`${BZ}/whatsapp-sip/provision`, body(), 'idem-wa-prov-0001');
    expect([r.status, code(r)]).toEqual([201, undefined]);
    schemaOf('bzProvisionWhatsappSip').parse(r.body);
    expect(r.body).toMatchObject({ workstationId: 'w1', tenantId: A.tenant.w1, phoneNumberId: '110000000000001', wabaId: '220000000000001', businessNumber: '+919810000001', state: 'pending', routingActive: true });
    expect(r.body.blockers).toEqual(expect.arrayContaining(['credentials_missing']));
    expect(Object.keys(r.body).sort()).toEqual(['blockers', 'businessNumber', 'callingDirection', 'callingEligibility', 'callingStatus', 'id', 'lastCheckedAt', 'lastError', 'mediaEncryption', 'outboundEnabled', 'phoneNumberId', 'route', 'routingActive', 'sipHost', 'state', 'tenantId', 'transport', 'version', 'wabaId', 'webhookVerifiedAt', 'workstationId']);
    expect(JSON.stringify(r.body)).not.toMatch(/hook_key|sip_password|trunk|verify_token/i);
    const again = await A.t.post(`${BZ}/whatsapp-sip/provision`, body(), 'idem-wa-prov-0002').expect(201);
    expect(again.body.id).toBe(r.body.id);
    expect(await col('meta_connections').countDocuments({ app_id: A.app._id })).toBe(1);
    const types = await eventTypes(A.app._id);
    expect(types.filter((t) => t === 'whatsapp.sip.provisioned')).toHaveLength(1); // the repeat announces nothing
    const feed = await col('integration_changes').find({ app_id: A.app._id, resource_type: 'whatsapp_account' }).toArray();
    expect(feed.length).toBeGreaterThanOrEqual(1);
    const list = await A.t.get(`${BZ}/whatsapp-sip/accounts`).expect(200);
    schemaOf('bzListWhatsappSipAccounts').parse(list.body);
    expect(list.body.items.map((x: any) => x.id)).toEqual([r.body.id]);
    expect((await A.t.get(`${BZ}/whatsapp-sip/accounts?workstationId=w2`).expect(200)).body.items).toEqual([]);
  });

  it('validation and eligibility: bad ids, non-active workstation, another application\'s number', async () => {
    for (const b of [{}, body({ phoneNumberId: 'abc' }), body({ wabaId: '' }), body({ businessNumber: '98100' }), body({ tenantId: A.tenant.w1 })]) {
      const r = await A.t.post(`${BZ}/whatsapp-sip/provision`, b);
      expect([r.status, code(r)]).toEqual([422, 'validation_failed']);
    }
    await A.t.post(`${BZ}/whatsapp-sip/provision`, body(), 'idem-wa-prov-1001').expect(201);
    // one WhatsApp number belongs to one application: B cannot take it for its own workstation
    const steal = await B.t.post(`${BZ}/whatsapp-sip/provision`, body({ workstationId: 'b1' }), 'idem-wa-prov-1002');
    expect(steal.status).toBeGreaterThanOrEqual(400);
    expect(await col('meta_connections').countDocuments({ phone_number_id: '110000000000001' })).toBe(1);
    expect((await col('meta_connections').findOne({ phone_number_id: '110000000000001' })).app_id).toBe(A.app._id);
    await A.t.post(`${BZ}/workstations/w2/suspend`, {}, 'idem-wa-suspend-1').expect(200);
    const s = await A.t.post(`${BZ}/whatsapp-sip/provision`, body({ workstationId: 'w2', phoneNumberId: '110000000000002', businessNumber: '+919810000002' }), 'idem-wa-prov-1003');
    expect([s.status, code(s)]).toEqual([409, 'workstation_not_active']);
    const f = await A.t.post(`${BZ}/whatsapp-sip/provision`, body({ workstationId: 'b1', phoneNumberId: '110000000000003', businessNumber: '+919810000003' }), 'idem-wa-prov-1004');
    expect([f.status, code(f)]).toEqual([404, 'not_found']);
  });

  it('verify reports what is missing (no Meta credentials are invented); disconnect takes the account out of routing and keeps the connection', async () => {
    const p = (await A.t.post(`${BZ}/whatsapp-sip/provision`, body(), 'idem-wa-prov-2001').expect(201)).body;
    const v = await A.t.post(`${BZ}/whatsapp-sip/${p.id}/verify`, {}, 'idem-wa-verify-001');
    expect([v.status, code(v)]).toEqual([200, undefined]);
    schemaOf('bzVerifyWhatsappSip').parse(v.body);
    expect(v.body.blockers).toContain('credentials_missing');
    const d = await A.t.post(`${BZ}/whatsapp-sip/${p.id}/disconnect`, {}, 'idem-wa-disc-0001');
    expect([d.status, code(d)]).toEqual([200, undefined]);
    schemaOf('bzDisconnectWhatsappSip').parse(d.body);
    expect(d.body).toMatchObject({ id: p.id, state: 'disabled', routingActive: false });
    expect(await col('meta_connections').findOne({ _id: p.id })).toMatchObject({ state: 'disabled', route: { kind: 'none' }, outbound_enabled: false });
    expect(await eventTypes(A.app._id)).toContain('whatsapp.sip.disconnected');
    // repeating changes nothing and announces nothing more
    const n = (await eventTypes(A.app._id)).filter((t) => t === 'whatsapp.sip.disconnected').length;
    await A.t.post(`${BZ}/whatsapp-sip/${p.id}/disconnect`, {}, 'idem-wa-disc-0002').expect(200);
    expect((await eventTypes(A.app._id)).filter((t) => t === 'whatsapp.sip.disconnected')).toHaveLength(n);
  });

  it('isolation: other applications get 404, a workstation-bound token only sees and manages its own workstation', async () => {
    const p1 = (await A.t.post(`${BZ}/whatsapp-sip/provision`, body(), 'idem-wa-prov-3001').expect(201)).body;
    const p2 = (await A.t.post(`${BZ}/whatsapp-sip/provision`, body({ workstationId: 'w2', phoneNumberId: '110000000000002', businessNumber: '+919810000002' }), 'idem-wa-prov-3002').expect(201)).body;
    for (const act of ['verify', 'disconnect']) {
      const r = await B.t.post(`${BZ}/whatsapp-sip/${p1.id}/${act}`, {});
      expect([act, r.status, code(r)]).toEqual([act, 404, 'not_found']);
    }
    expect((await B.t.get(`${BZ}/whatsapp-sip/accounts`).expect(200)).body.items).toEqual([]);
    const byWs = await B.t.get(`${BZ}/whatsapp-sip/accounts?workstationId=w1`);
    expect([byWs.status, code(byWs)]).toEqual([404, 'not_found']);
    const b1 = await A.bound({ workstation_id: 'w1' });
    expect((await b1.get(`${BZ}/whatsapp-sip/accounts`).expect(200)).body.items.map((x: any) => x.id)).toEqual([p1.id]);
    expect((await b1.get(`${BZ}/whatsapp-sip/accounts?workstationId=w2`)).status).toBe(403);
    expect((await b1.post(`${BZ}/whatsapp-sip/${p2.id}/verify`, {}, 'idem-wa-bnd-0001')).status).toBe(403);
    expect((await b1.post(`${BZ}/whatsapp-sip/${p2.id}/disconnect`, {}, 'idem-wa-bnd-0002')).status).toBe(403);
    const cross = await b1.post(`${BZ}/whatsapp-sip/provision`, body({ workstationId: 'w2', phoneNumberId: '110000000000009', businessNumber: '+919810000009' }), 'idem-wa-bnd-0003');
    expect([cross.status, code(cross)]).toEqual([403, 'binding_mismatch']);
    expect(await col('meta_connections').findOne({ _id: p2.id })).toMatchObject({ state: 'pending' });
  });
});
