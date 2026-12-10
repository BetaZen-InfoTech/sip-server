import { ROUTES } from '../../src/public-api/contract';
import { internalCall, makeRingEnv, type RingEnv } from '../support/ring-harness';

let e: RingEnv;
afterEach(async () => {
  if (e) await e.close();
  e = undefined as never;
});

const FAKE = '11111111-1111-4111-8111-111111111111';

describe('/v1 devices, answer and ring routes', () => {
  it('registers the Phase 9 routes with their scopes and idempotency flags', () => {
    const by = new Map(ROUTES.map((r) => [r.operationId, r]));
    for (const id of ['registerDevice', 'listDevices', 'getDevice', 'updateDeviceToken', 'revokeDevice']) expect(by.get(id)!.scope).toBe('devices:write');
    for (const id of ['answerCall', 'rejectCall', 'rejoinCall']) expect(by.get(id)!.scope).toBe('calls:control');
    expect(by.get('getCallRing')!.scope).toBe('calls:read');
    expect(by.get('answerCall')!.idempotent).toBe(false);
    expect(by.get('rejoinCall')!.idempotent).toBe(false);
    expect(by.get('rejectCall')!.idempotent).toBe(true);
    expect(by.get('registerDevice')!.idempotent).toBe(true);
    expect(by.get('createWebrtcSession')!.idempotent).toBe(false);
  });

  it('refuses tokens without the scope', async () => {
    e = await makeRingEnv();
    const calls = await e.h.mkApp('Read only', { scopes: ['calls:read'] });
    await calls.post(`/v1/calls/${FAKE}/answer`, { voiceAccountId: FAKE }).expect(403);
    await calls.post('/v1/devices/register', {}).expect(403);
    await calls.get('/v1/devices').expect(403);
    await calls.get(`/v1/calls/${FAKE}/ring`).expect(404); // calls:read is enough, and the id is unknown
  });

  it('answer: errors use the standard envelope; body is validated strictly; the claim is not stored by idempotency', async () => {
    e = await makeRingEnv();
    const { sid } = await internalCall(e);
    expect((await e.A.post(`/v1/calls/${sid}/answer`, {}).expect(422)).body.error.code).toBe('validation_failed');
    expect((await e.A.post(`/v1/calls/${sid}/answer`, { voiceAccountId: e.callee.id, extra: 1 }).expect(422)).body.error.code).toBe('validation_failed');
    expect((await e.A.post('/v1/calls/not-a-uuid/answer', { voiceAccountId: e.callee.id }).expect(404)).body.error.code).toBe('not_found');
    expect((await e.A.post(`/v1/calls/${FAKE}/answer`, { voiceAccountId: e.callee.id }).expect(404)).body.error.code).toBe('not_found');
    const r = await e.A.post(`/v1/calls/${sid}/answer`, { voiceAccountId: e.callee.id }, 'answer-key-0001').expect(200);
    const stored = await e.h.db.col('idempotency_keys').find({}).toArray();
    expect(JSON.stringify(stored)).not.toContain(r.body.join.token);
    expect(JSON.stringify(stored)).not.toContain('credential');
    expect(await e.h.db.col('idempotency_keys').countDocuments({ path: { $regex: 'answer' } } as never)).toBe(0);
    // GET ring shows the claim without secrets
    const ring = await e.A.get(`/v1/calls/${sid}/ring`).expect(200);
    expect(ring.body).toMatchObject({ callId: sid, state: 'claimed', claim: { voiceAccountId: e.callee.id } });
    expect(JSON.stringify(ring.body)).not.toContain(r.body.join.token);
  });

  it('answer without WebRTC available still works for a SIP softphone (no wss, no ICE servers)', async () => {
    e = await makeRingEnv({ rtc: false });
    const { sid } = await internalCall(e);
    const r = await e.A.post(`/v1/calls/${sid}/answer`, { voiceAccountId: e.callee.id }).expect(200);
    expect(r.body.sip.wssUrl).toBeNull();
    expect(r.body.iceServers).toEqual([]);
    expect(r.body.join.extension).toBe('bzjoin');
  });

  it('register / revoke replays return the stored response and create nothing new', async () => {
    e = await makeRingEnv();
    const body = { voiceAccountId: e.callee.id, installationId: 'install-idem1', platform: 'android', push: { kind: 'fcm', token: 'f'.repeat(40) } };
    const a = await e.A.post('/v1/devices/register', body, 'dev-key-000001').expect(200);
    const b = await e.A.post('/v1/devices/register', body, 'dev-key-000001').expect(200);
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect(b.body).toEqual(a.body);
    expect(await e.h.db.col('devices').countDocuments({})).toBe(1);
    expect((await e.A.post('/v1/devices/register', { ...body, installationId: 'install-idem2' }, 'dev-key-000001').expect(422)).body.error.code).toBe('idempotency_key_reused');
    const r1 = await e.A.post(`/v1/devices/${a.body.device.id}/revoke`, {}, 'rev-key-000001').expect(200);
    const r2 = await e.A.post(`/v1/devices/${a.body.device.id}/revoke`, {}, 'rev-key-000001').expect(200);
    expect(r2.body).toEqual(r1.body);
    // the push token never reaches the idempotency table
    expect(JSON.stringify(await e.h.db.col('idempotency_keys').find({}).toArray())).not.toContain('f'.repeat(40));
  });

  it('voice accounts show webrtc and incomingMode; they can be changed with PATCH and from the owner API; /v1/me shows the ring policy', async () => {
    e = await makeRingEnv();
    const va = (await e.A.get(`/v1/voice-accounts/${e.callee.id}`).expect(200)).body;
    expect(va).toMatchObject({ webrtc: true, incomingMode: 'claim' });
    const caller = (await e.A.get(`/v1/voice-accounts/${e.caller.id}`).expect(200)).body;
    expect(caller).toMatchObject({ webrtc: false, incomingMode: 'sip' });
    const patched = await e.A.patch(`/v1/voice-accounts/${e.caller.id}`, { incomingMode: 'claim', webrtc: true }).expect(200);
    expect(patched.body).toMatchObject({ webrtc: true, incomingMode: 'claim', state: 'pending_apply' });
    const created = await e.A.post('/v1/voice-accounts', { tenantId: e.tenantId, displayName: 'Web agent', webrtc: true }).expect(201);
    expect(created.body.sip).toMatchObject({ wssUrl: 'wss://203.0.113.7/rtc/ws', transports: ['udp', 'tcp', 'wss'] });
    const plain = await e.A.post('/v1/voice-accounts', { tenantId: e.tenantId, displayName: 'Plain agent' }).expect(201);
    expect(plain.body.sip).toMatchObject({ wssUrl: null, transports: ['udp', 'tcp'] });
    const me = await e.A.get('/v1/me').expect(200);
    expect(me.body.limits.ring).toMatchObject({ enabled: true, ringTimeoutSec: 30, joinTimeoutSec: 20, reconnectSec: 30, fallback: 'none', directPush: false, maxDevicesPerVoiceAccount: 5 });
  });

  it('the ring policy validates ranges, keeps its values when other fields change and refuses direct push without credentials', async () => {
    e = await makeRingEnv();
    const base = { maxVoiceAccounts: 10, maxConcurrentCalls: 5, callsPerMinute: 60, requestsPerMinute: 6000, allowOutbound: true, allowedPrefixes: ['+91'], extensionRange: { from: 2000, to: 2099 } };
    const put = (ring: object) => e.h.ctx.policies.put(e.A.app._id, { ...base, ring }, 'owner-1');
    await expect(put({ ringTimeoutSec: 5 })).rejects.toThrow();
    await expect(put({ reconnectSec: 500 })).rejects.toThrow();
    await expect(put({ directPush: true })).rejects.toThrow(/push credentials/);
    const p = await put({ ringTimeoutSec: 45, fallback: 'sip' });
    expect(p.ring).toMatchObject({ ringTimeoutSec: 45, fallback: 'sip', joinTimeoutSec: 20 });
    const q = await e.h.ctx.policies.put(e.A.app._id, base, 'owner-1'); // no ring: keeps it
    expect(q.ring).toMatchObject({ ringTimeoutSec: 45, fallback: 'sip' });
  });
});
