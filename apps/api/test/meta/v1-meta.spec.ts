import { createHmac } from 'node:crypto';
import { APP_SECRET, BIZ, OWNER, PNID, TOKEN, WABA, WA_USER, metaWorld, type MetaWorld } from './meta-world';

const body = { phoneNumberId: PNID, wabaId: WABA, businessNumber: BIZ };
const sign = (raw: string) => `sha256=${createHmac('sha256', APP_SECRET).update(raw).digest('hex')}`;

describe('/v1 WhatsApp (Meta) routes', () => {
  let w: MetaWorld;
  beforeEach(async () => {
    w = await metaWorld();
  });
  afterEach(async () => w.close());

  it('requires a token and the right scope', async () => {
    await w.h.v1().get('/v1/integrations/meta/connections').expect(401);
    const weak = await w.h.mkApp('Weak', { kind: 'meta_whatsapp', scopes: ['calls:read'], mapping: { wabaId: '10000001', phoneNumberId: '22222', businessNumber: '+919800099999', callingDirection: 'inbound' } });
    const r = await weak.get('/v1/integrations/meta/connections').expect(403);
    expect(r.body.error.code).toBe('insufficient_scope');
  });

  it('provisions a connection once per phone number and tells the owner what is left', async () => {
    const r1 = await w.a.post('/v1/integrations/meta/connections', body).expect(200);
    expect(r1.body).toMatchObject({ created: true, connection: { phoneNumberId: PNID, wabaId: WABA, businessNumber: BIZ, state: 'pending' } });
    expect(r1.body.ownerActionsRequired.join(' ')).toMatch(/access token/);
    expect(JSON.stringify(r1.body)).not.toMatch(/hook_?key|"secrets?"|password|token_id|verify_?token/i);
    const r2 = await w.a.post('/v1/integrations/meta/connections', body).expect(200);
    expect(r2.body).toMatchObject({ created: false, connection: { id: r1.body.connection.id } });
    expect(await w.h.db.col('meta_connections').countDocuments({})).toBe(1);
  });

  it('refuses values that differ from the application mapping and numbers owned by another application', async () => {
    const bad = await w.a.post('/v1/integrations/meta/connections', { ...body, phoneNumberId: '999999999999' }).expect(422);
    expect(bad.body.error.code).toBe('validation_failed');
    await w.a.post('/v1/integrations/meta/connections', body).expect(200);
    const other = await w.h.mkApp('Other', { kind: 'meta_whatsapp', mapping: { wabaId: WABA, phoneNumberId: PNID, businessNumber: BIZ, callingDirection: 'both' } });
    const r = await other.post('/v1/integrations/meta/connections', body).expect(409);
    expect(r.body.error.code).toBe('conflict');
  });

  it('keeps applications apart: lists, reads and routing see only their own connections', async () => {
    const mine = (await w.a.post('/v1/integrations/meta/connections', body).expect(200)).body.connection;
    const other = await w.h.mkApp('Other', { kind: 'meta_whatsapp', mapping: { wabaId: '10000001', phoneNumberId: '22222', businessNumber: '+919800099999', callingDirection: 'inbound' } });
    expect((await other.get('/v1/integrations/meta/connections').expect(200)).body.items).toEqual([]);
    await other.get(`/v1/integrations/meta/connections/${mine.id}`).expect(404);
    await other.patch(`/v1/integrations/meta/connections/${mine.id}/route`, { kind: 'none' }).expect(404);
    const list = (await w.a.get('/v1/integrations/meta/connections').expect(200)).body.items;
    expect(list.map((c: { id: string }) => c.id)).toEqual([mine.id]);
    await w.a.get('/v1/integrations/meta/connections/not-a-uuid').expect(404);
  });

  it('sets the route only to targets of the application', async () => {
    const mine = (await w.a.post('/v1/integrations/meta/connections', body).expect(200)).body.connection;
    const r = await w.a.patch(`/v1/integrations/meta/connections/${mine.id}/route`, { kind: 'ivr', flowId: '00000000-0000-4000-8000-000000000000' }).expect(422);
    expect(r.body.error.code).toBe('target_not_allowed');
    const ok = await w.a.patch(`/v1/integrations/meta/connections/${mine.id}/route`, { kind: 'none' }).expect(200);
    expect(ok.body.route).toEqual({ kind: 'none' });
  });

  it('explains what blocks permission requests, permission reads and calls while the connection is not ready', async () => {
    const mine = (await w.a.post('/v1/integrations/meta/connections', body).expect(200)).body.connection;
    const req = await w.a.post(`/v1/integrations/meta/connections/${mine.id}/permission-requests`, { to: WA_USER, kind: 'interactive' }).expect(409);
    expect(req.body.error.code).toBe('meta_not_ready');
    await w.a.get(`/v1/integrations/meta/connections/${mine.id}/permissions/${WA_USER.slice(1)}`).expect(404);
    await w.a.get(`/v1/integrations/meta/connections/${mine.id}/permissions/notanumber`).expect(404);
    const call = await w.a.post('/v1/whatsapp/calls', { connectionId: mine.id, voiceAccountId: '00000000-0000-4000-8000-000000000000', to: WA_USER }).expect(409);
    expect(call.body.error.code).toBe('meta_not_ready');
  });

  it('sends a permission request through Meta once the owner entered the credentials', async () => {
    const mine = (await w.a.post('/v1/integrations/meta/connections', body).expect(200)).body.connection;
    await w.h.ctx.meta.connections.setCredentials(mine.id, { accessToken: TOKEN, appSecret: APP_SECRET }, OWNER);
    const r = await w.a.post(`/v1/integrations/meta/connections/${mine.id}/permission-requests`, { to: WA_USER, kind: 'interactive' }, 'perm-key-1').expect(200);
    expect(r.body).toMatchObject({ state: 'sent', metaMessageId: 'wamid.TESTMESSAGE' });
    const again = await w.a.post(`/v1/integrations/meta/connections/${mine.id}/permission-requests`, { to: WA_USER, kind: 'interactive' }, 'perm-key-1').expect(200);
    expect(again.body.requestId).toBe(r.body.requestId); // idempotent replay, one message only
    expect(w.graph.state.sent).toHaveLength(1);
    const limited = await w.a.post(`/v1/integrations/meta/connections/${mine.id}/permission-requests`, { to: WA_USER, kind: 'interactive' }, 'perm-key-2').expect(429);
    expect(limited.body.error.code).toBe('permission_request_limited');
  });

  it('relays a forwarded delivery after checking its signature', async () => {
    const mine = (await w.a.post('/v1/integrations/meta/connections', body).expect(200)).body.connection;
    await w.h.ctx.meta.connections.setCredentials(mine.id, { accessToken: TOKEN, appSecret: APP_SECRET }, OWNER);
    const payload = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: WABA, changes: [{ field: 'calls', value: { metadata: { phone_number_id: PNID }, calls: [{ id: 'wacid.RELAYED01', event: 'terminate', status: 'COMPLETED' }] } }] }] });
    const bad = await w.a.post('/v1/integrations/meta/webhook-relay', { connectionId: mine.id, signature: 'sha256=00', payload }).expect(422);
    expect(bad.body.error.code).toBe('validation_failed');
    const ok = await w.a.post('/v1/integrations/meta/webhook-relay', { connectionId: mine.id, signature: sign(payload), payload }).expect(200);
    expect(ok.body).toEqual({ accepted: 1, duplicates: 0 });
    expect((await w.a.post('/v1/integrations/meta/webhook-relay', { connectionId: mine.id, signature: sign(payload), payload }).expect(200)).body).toEqual({ accepted: 0, duplicates: 1 });
  });

  describe('the public Meta webhook', () => {
    let hookKey: string;
    let verify: string;
    beforeEach(async () => {
      const mine = (await w.a.post('/v1/integrations/meta/connections', body).expect(200)).body.connection;
      await w.h.ctx.meta.connections.setCredentials(mine.id, { accessToken: TOKEN, appSecret: APP_SECRET }, OWNER);
      hookKey = (await w.h.ctx.meta.connections.getDoc(mine.id)).hook_key;
      verify = (await w.h.ctx.meta.connections.revealVerifyToken(mine.id, OWNER)).verifyToken;
    });

    it('answers the handshake with the challenge as plain text only for the verify token', async () => {
      const r = await w.h.v1().get(`/v1/integrations/meta/webhook/${hookKey}`).query({ 'hub.mode': 'subscribe', 'hub.verify_token': verify, 'hub.challenge': '1158201444' }).expect(200);
      expect(r.text).toBe('1158201444');
      expect(r.headers['content-type']).toMatch(/^text\/plain/);
      await w.h.v1().get(`/v1/integrations/meta/webhook/${hookKey}`).query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '1' }).expect(403);
      await w.h.v1().get(`/v1/integrations/meta/webhook/${'x'.repeat(43)}`).query({ 'hub.mode': 'subscribe', 'hub.verify_token': verify, 'hub.challenge': '1' }).expect(403);
      await w.h.v1().get('/v1/integrations/meta/webhook/short').query({ 'hub.mode': 'subscribe' }).expect(404);
    });

    it('accepts a signed delivery over the raw bytes and rejects altered or unsigned ones without a reason', async () => {
      const payload = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: WABA, changes: [{ field: 'calls', value: { metadata: { phone_number_id: PNID }, calls: [{ id: 'wacid.WEBHOOK01', event: 'connect', status: 'RINGING' }] } }] }] });
      await w.h.v1().post(`/v1/integrations/meta/webhook/${hookKey}`).set('content-type', 'application/json').set('x-hub-signature-256', sign(payload)).send(payload).expect(200);
      expect(await w.h.db.col('meta_call_links').countDocuments({ _id: 'wacid.WEBHOOK01' as never })).toBe(1);
      const unsigned = await w.h.v1().post(`/v1/integrations/meta/webhook/${hookKey}`).set('content-type', 'application/json').send(payload).expect(401);
      expect(unsigned.text).toBe('rejected');
      await w.h.v1().post(`/v1/integrations/meta/webhook/${hookKey}`).set('content-type', 'application/json').set('x-hub-signature-256', sign(payload)).send(payload.replace('RINGING', 'ACCEPTED')).expect(401);
      await w.h.v1().post(`/v1/integrations/meta/webhook/${'y'.repeat(43)}`).set('content-type', 'application/json').set('x-hub-signature-256', sign(payload)).send(payload).expect(404);
      await w.h.v1().put(`/v1/integrations/meta/webhook/${hookKey}`).expect(405);
    });
  });
});
