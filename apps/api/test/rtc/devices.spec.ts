import { makeRingEnv, type RingEnv } from '../support/ring-harness';

let e: RingEnv;
afterEach(async () => {
  if (e) await e.close();
  e = undefined as never;
});

const FCM = (n: string) => ({ kind: 'fcm', token: `fcm-token-${'x'.repeat(30)}-${n}` });
const reg = (env: RingEnv, vaId: string, inst: string, push: object = FCM(inst), extra: object = {}) =>
  env.A.post('/v1/devices/register', { voiceAccountId: vaId, installationId: inst, platform: 'android', push, ...extra });

describe('devices', () => {
  it('registers by installation id (upsert), stores the token in the vault and never returns it', async () => {
    e = await makeRingEnv();
    const first = await reg(e, e.callee.id, 'install-0001', FCM('a'), { label: 'Pixel', appVersion: '1.2.3' }).expect(200);
    expect(first.body.created).toBe(true);
    expect(first.body.device).toMatchObject({ voiceAccountId: e.callee.id, tenantId: e.tenantId, platform: 'android', label: 'Pixel', state: 'active', push: { kind: 'fcm', tokenSuffix: expect.stringMatching(/^.{6}$/) } });
    expect(JSON.stringify(first.body)).not.toContain('fcm-token-a');
    const id = first.body.device.id as string;
    const doc = (await e.h.db.col('devices').findOne({ _id: id as never })) as unknown as Record<string, unknown>;
    expect(JSON.stringify(doc)).not.toContain('fcm-token-a');
    expect(doc.push_secret_id).toEqual(expect.any(String));
    expect(await e.h.ctx.vault.getById(doc.push_secret_id as string)).toBe(FCM('a').token);
    const again = await reg(e, e.callee.id, 'install-0001', FCM('b')).expect(200);
    expect(again.body).toMatchObject({ created: false, device: { id } });
    expect(await e.h.db.col('devices').countDocuments({})).toBe(1);
    // moving to another voice account of the application is allowed
    const moved = await reg(e, e.other.id, 'install-0001', FCM('b')).expect(200);
    expect(moved.body.device).toMatchObject({ id, voiceAccountId: e.other.id });
    expect(await e.h.db.col('audit_logs').countDocuments({ action: 'device.moved' } as never)).toBe(1);
    const list = await e.A.get('/v1/devices').expect(200);
    expect(list.body.items).toHaveLength(1);
    await e.A.get(`/v1/devices/${id}`).expect(200);
  });

  it('the same token on another installation (reinstall) moves to the new row', async () => {
    e = await makeRingEnv();
    const a = await reg(e, e.callee.id, 'install-old1', FCM('same')).expect(200);
    const b = await reg(e, e.callee.id, 'install-new1', FCM('same')).expect(200);
    expect(b.body.device.push.kind).toBe('fcm');
    const old = await e.A.get(`/v1/devices/${a.body.device.id}`).expect(200);
    expect(old.body.push).toMatchObject({ kind: 'none', tokenSuffix: null });
  });

  it('checks the platform against the push kind and the token formats', async () => {
    e = await makeRingEnv();
    await reg(e, e.callee.id, 'install-0002', { kind: 'apns_voip', token: 'a'.repeat(64), environment: 'sandbox', topic: 'com.x.app.voip' }).expect(422); // android + apns
    await e.A.post('/v1/devices/register', { voiceAccountId: e.callee.id, installationId: 'install-0003', platform: 'ios', push: { kind: 'apns_voip', token: 'a'.repeat(64), environment: 'sandbox', topic: 'com.x.app.voip' } }).expect(200);
    await e.A.post('/v1/devices/register', { voiceAccountId: e.callee.id, installationId: 'install-0004', platform: 'ios', push: { kind: 'apns_voip', token: 'zz', environment: 'sandbox', topic: 'com.x.app.voip' } }).expect(422);
    await e.A.post('/v1/devices/register', { voiceAccountId: e.callee.id, installationId: 'install-0005', platform: 'web', push: { kind: 'fcm', token: 'x'.repeat(30) } }).expect(422);
    await e.A.post('/v1/devices/register', { voiceAccountId: e.callee.id, installationId: 'install-0006', platform: 'web', push: { kind: 'none' } }).expect(200);
    await reg(e, e.callee.id, 'bad id', FCM('q')).expect(422);
  });

  it('limits devices per voice account, and isolates applications', async () => {
    e = await makeRingEnv({ ring: { maxDevicesPerVoiceAccount: 2 } });
    await reg(e, e.callee.id, 'install-1001').expect(200);
    await reg(e, e.callee.id, 'install-1002').expect(200);
    expect((await reg(e, e.callee.id, 'install-1003').expect(429)).body.error.code).toBe('quota_exceeded');
    await reg(e, e.callee.id, 'install-1002', FCM('new')).expect(200); // an update is not a new device
    const B = await e.h.mkApp('Other');
    const id = (await e.A.get('/v1/devices').expect(200)).body.items[0].id as string;
    await B.get(`/v1/devices/${id}`).expect(404);
    await B.post(`/v1/devices/${id}/revoke`, {}).expect(404);
    await B.post(`/v1/devices/${id}/token`, { push: { kind: 'none' } }).expect(404);
    expect((await B.get('/v1/devices').expect(200)).body.items).toHaveLength(0);
    // a foreign voice account is a 404
    const t2 = await e.h.ctx.tenancy.createTenant(B.app, { name: 'Tenant B', externalRef: 'b1' }, { type: 'owner', id: 'owner-1' });
    const bva = (await B.post('/v1/voice-accounts', { tenantId: t2.id, displayName: 'B' }).expect(201)).body.voiceAccount.id as string;
    await reg(e, bva, 'install-9999').expect(404);
  });

  it('rate limits registrations per voice account', async () => {
    e = await makeRingEnv({ ring: { maxDevicesPerVoiceAccount: 20 } });
    // Together, not one by one: on a slow machine 14 requests in a row outlast the limiter's one-minute window.
    const codes = await Promise.all(Array.from({ length: 14 }, (_, i) => reg(e, e.callee.id, `install-r${String(i).padStart(3, '0')}`).then((r) => r.status)));
    expect(codes.filter((s) => s === 429).length).toBeGreaterThan(0);
  });

  it('rotates the token, revokes (secret deleted at once, replays are fine) and refuses a token update on a revoked device', async () => {
    e = await makeRingEnv();
    const d = (await reg(e, e.callee.id, 'install-2001', FCM('one')).expect(200)).body.device;
    const upd = await e.A.post(`/v1/devices/${d.id}/token`, { push: FCM('two') }, 'tok-key-00001').expect(200);
    expect(upd.body.push.tokenSuffix).not.toBe(d.push.tokenSuffix);
    const secretId = ((await e.h.db.col('devices').findOne({ _id: d.id as never })) as unknown as { push_secret_id: string }).push_secret_id;
    expect(await e.h.ctx.vault.getById(secretId)).toBe(FCM('two').token);
    const rev = await e.A.post(`/v1/devices/${d.id}/revoke`, {}, 'rev-key-00001').expect(200);
    expect(rev.body).toMatchObject({ state: 'revoked', push: { kind: 'none', tokenSuffix: null } });
    expect(await e.h.ctx.vault.getById(secretId)).toBeNull();
    await e.A.post(`/v1/devices/${d.id}/revoke`, {}).expect(200);
    expect((await e.A.post(`/v1/devices/${d.id}/token`, { push: FCM('three') }).expect(409)).body.error.code).toBe('device_revoked');
    // a revoked device cannot answer a call
    const { internalCall } = await import('../support/ring-harness');
    const { sid } = await internalCall(e);
    expect((await e.A.post(`/v1/calls/${sid}/answer`, { voiceAccountId: e.callee.id, deviceId: d.id }).expect(409)).body.error.code).toBe('device_revoked');
    // registering the same installation again re-activates it
    expect((await reg(e, e.callee.id, 'install-2001', FCM('four')).expect(200)).body.device.state).toBe('active');
  });

  it('an owner revocation sticks: the application cannot re-register the same installation', async () => {
    e = await makeRingEnv();
    const d = (await reg(e, e.callee.id, 'install-2002', FCM('one')).expect(200)).body.device;
    await e.h.ctx.devices.adminRevoke(d.id, 'lost phone', 'owner-1');
    expect((await reg(e, e.callee.id, 'install-2002', FCM('two')).expect(409)).body.error.code).toBe('device_revoked');
    expect((await reg(e, e.callee.id, 'install-2003', FCM('three')).expect(200)).body.device.state).toBe('active'); // a new installation is fine
  });

  it('a device of another voice account cannot be used to answer, and deleting a voice account revokes its devices', async () => {
    e = await makeRingEnv();
    const d = (await reg(e, e.other.id, 'install-3001').expect(200)).body.device;
    const { internalCall } = await import('../support/ring-harness');
    const { sid } = await internalCall(e);
    expect((await e.A.post(`/v1/calls/${sid}/answer`, { voiceAccountId: e.callee.id, deviceId: d.id }).expect(403)).body.error.code).toBe('not_eligible');
    // owner deletes the account (no DID routes to `other`)
    await e.h.ctx.tenancy.deleteVoiceAccount(e.A.app, e.other.id, { type: 'owner', id: 'owner-1' });
    expect((await e.A.get(`/v1/devices/${d.id}`).expect(200)).body).toMatchObject({ state: 'revoked' });
  });

  it('removing the application removes its devices, ring sessions and push secrets', async () => {
    e = await makeRingEnv();
    const d = (await reg(e, e.callee.id, 'install-4001').expect(200)).body.device;
    const secretId = ((await e.h.db.col('devices').findOne({ _id: d.id as never })) as unknown as { push_secret_id: string }).push_secret_id;
    await e.h.db.transaction(async (tx) => e.h.ctx.tenancy.removeAllForApp(e.A.app._id, tx));
    expect(await e.h.db.col('devices').countDocuments({})).toBe(0);
    expect(await e.h.ctx.vault.getById(secretId)).toBeNull();
  });
});
