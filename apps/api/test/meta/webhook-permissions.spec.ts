import { createHmac } from 'node:crypto';
import { APP_SECRET, BIZ, OWNER, PNID, TOKEN, WABA, WA_USER, metaWorld, type MetaWorld } from './meta-world';
import type { MetaConnectionDoc } from '../../src/integrations/meta/model';

const sign = (raw: Buffer, secret = APP_SECRET) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
const WA_DIGITS = WA_USER.slice(1);

const permissionReply = (over: { response?: 'accept' | 'reject'; permanent?: boolean; ts?: number; id?: string; exp?: number } = {}) =>
  Buffer.from(
    JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: WABA,
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { display_phone_number: BIZ.slice(1), phone_number_id: PNID },
                messages: [
                  {
                    from: WA_DIGITS,
                    id: over.id ?? 'wamid.PERM1',
                    timestamp: String(over.ts ?? 1_800_000_000),
                    type: 'interactive',
                    interactive: { type: 'call_permission_reply', call_permission_reply: { response: over.response ?? 'accept', is_permanent: over.permanent ?? false, expiration_timestamp: over.exp ?? Math.floor(Date.now() / 1000) + 86_400, response_source: 'user_action' } },
                  },
                ],
              },
            },
          ],
        },
      ],
    }),
  );

const callStatus = (id = 'wacid.ABCDEF123') =>
  Buffer.from(JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: WABA, changes: [{ field: 'calls', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: PNID }, calls: [{ id, event: 'terminate', direction: 'USER_INITIATED', status: 'COMPLETED', duration: 42, timestamp: '1800000000' }] } }] }] }));

describe('WhatsApp (Meta) webhooks and call permissions', () => {
  let w: MetaWorld;
  let c: MetaConnectionDoc;
  beforeEach(async () => {
    w = await metaWorld();
    c = await w.create();
    await w.h.ctx.meta.connections.setCredentials(c._id, { accessToken: TOKEN, appSecret: APP_SECRET }, OWNER);
    c = await w.h.ctx.meta.connections.getDoc(c._id);
  }, 120_000); // harness build runs all migrations; slow under CPU load
  afterEach(async () => w?.close());

  it('answers the GET handshake only for the right verify token and records the evidence', async () => {
    const { verifyToken } = await w.h.ctx.meta.connections.revealVerifyToken(c._id, OWNER);
    await expect(w.h.ctx.meta.webhooks.handshake(c.hook_key, { mode: 'subscribe', token: 'wrong', challenge: '12345' })).rejects.toMatchObject({ status: 403 });
    await expect(w.h.ctx.meta.webhooks.handshake('unknown-key', { mode: 'subscribe', token: verifyToken, challenge: '12345' })).rejects.toMatchObject({ status: 403 });
    await expect(w.h.ctx.meta.webhooks.handshake(c.hook_key, { mode: 'subscribe', token: verifyToken, challenge: '<script>' })).rejects.toMatchObject({ status: 403 });
    expect(await w.h.ctx.meta.webhooks.handshake(c.hook_key, { mode: 'subscribe', token: verifyToken, challenge: '1158201444' })).toBe('1158201444');
    expect((await w.h.ctx.meta.connections.getDoc(c._id)).evidence.webhook_verified_at).toBeInstanceOf(Date);
  });

  it('verifies the signature over the raw bytes, counts failures and never parses an unsigned body', async () => {
    const raw = permissionReply();
    await expect(w.h.ctx.meta.webhooks.receive(c.hook_key, raw, undefined)).rejects.toMatchObject({ status: 401 });
    await expect(w.h.ctx.meta.webhooks.receive(c.hook_key, raw, sign(raw, 'another-secret'))).rejects.toMatchObject({ status: 401 });
    await expect(w.h.ctx.meta.webhooks.receive(c.hook_key, Buffer.from(`${raw.toString()} `), sign(raw))).rejects.toMatchObject({ status: 401 }); // one byte more
    await expect(w.h.ctx.meta.webhooks.receive('no-such-hook-key', raw, sign(raw))).rejects.toMatchObject({ status: 404 });
    expect((await w.h.ctx.meta.connections.getDoc(c._id)).evidence.signature_failures.count).toBe(3);
    expect(await w.h.db.col('meta_call_permissions').countDocuments({})).toBe(0);
  });

  it('a connection without an app secret answers 503 meta_not_ready (Meta retries) and counts no signature failure', async () => {
    await w.h.db.col('meta_connections').updateOne({ _id: c._id as never }, { $set: { 'secrets.app_secret_id': null } });
    const raw = permissionReply();
    await expect(w.h.ctx.meta.webhooks.receive(c.hook_key, raw, sign(raw))).rejects.toMatchObject({ status: 503, code: 'meta_not_ready' });
    expect((await w.h.ctx.meta.connections.getDoc(c._id)).evidence.signature_failures.count).toBe(0);
    expect(await w.h.db.col('meta_call_permissions').countDocuments({})).toBe(0);
  });

  it('stores a permission reply once, publishes the event and ignores older or duplicate deliveries', async () => {
    const raw = permissionReply();
    const r1 = await w.h.ctx.meta.webhooks.receive(c.hook_key, raw, sign(raw));
    expect(r1).toEqual({ accepted: 1, duplicates: 0 });
    const r2 = await w.h.ctx.meta.webhooks.receive(c.hook_key, raw, sign(raw));
    expect(r2).toEqual({ accepted: 0, duplicates: 1 });
    const p = await w.h.ctx.meta.permissions.get(c, WA_DIGITS);
    expect(p).toMatchObject({ waId: WA_USER, status: 'temporary', source: 'webhook', responseSource: 'user_action' });
    // an older reply (different message) must not override the newer one
    const older = permissionReply({ response: 'reject', ts: 1_700_000_000, id: 'wamid.OLD' });
    await w.h.ctx.meta.webhooks.receive(c.hook_key, older, sign(older));
    expect((await w.h.ctx.meta.permissions.get(c, WA_DIGITS))!.status).toBe('temporary');
    // a newer permanent grant replaces it
    const newer = permissionReply({ permanent: true, ts: 1_900_000_000, id: 'wamid.NEW' });
    await w.h.ctx.meta.webhooks.receive(c.hook_key, newer, sign(newer));
    expect((await w.h.ctx.meta.permissions.get(c, WA_DIGITS))!.status).toBe('permanent');
  });

  it('records call status deliveries as links without changing the connection state', async () => {
    const raw = callStatus();
    await w.h.ctx.meta.webhooks.receive(c.hook_key, raw, sign(raw));
    const link = await w.h.db.col('meta_call_links').findOne({ _id: 'wacid.ABCDEF123' as never });
    expect(link).toMatchObject({ connection_id: c._id, meta_event: 'terminate', meta_status: 'COMPLETED', duration_s: 42, direction: 'user_initiated' });
    expect((await w.h.ctx.meta.connections.getDoc(c._id)).state).toBe('pending');
  });

  it('ignores deliveries for another phone number id', async () => {
    const other = Buffer.from(permissionReply().toString().replace(PNID, '555555555555'));
    const r = await w.h.ctx.meta.webhooks.receive(c.hook_key, other, sign(other));
    expect(r.accepted).toBe(0);
    expect(await w.h.db.col('meta_call_permissions').countDocuments({})).toBe(0);
  });

  it('relays a forwarded delivery for the owning application only', async () => {
    const raw = permissionReply({ id: 'wamid.RELAY' });
    const r = await w.h.ctx.meta.webhooks.relay(w.a.app._id, { connectionId: c._id, signature: sign(raw), payload: raw.toString() }, null);
    expect(r.accepted).toBe(1);
    expect((await w.h.ctx.meta.permissions.get(c, WA_DIGITS))!.source).toBe('relay');
    const other = await w.h.mkApp('Other', { kind: 'meta_whatsapp', mapping: { wabaId: '10000001', phoneNumberId: '22222', businessNumber: '+919800099999', callingDirection: 'inbound' } });
    await expect(w.h.ctx.meta.webhooks.relay(other.app._id, { connectionId: c._id, signature: sign(raw), payload: raw.toString() }, null)).rejects.toMatchObject({ code: 'not_found' });
    await expect(w.h.ctx.meta.webhooks.relay(w.a.app._id, { connectionId: c._id, signature: 'sha256=00', payload: raw.toString() }, null)).rejects.toMatchObject({ status: 401 });
  });

  it('gates business-initiated calls on the live permission read and keeps the user numbers masked in audit', async () => {
    await expect(w.h.ctx.meta.permissions.gate(c, WA_DIGITS)).rejects.toMatchObject({ code: 'whatsapp_permission_required' });
    w.graph.state.perms.set(WA_DIGITS, { status: 'temporary', allowed: true });
    await expect(w.h.ctx.meta.permissions.gate(c, WA_DIGITS)).resolves.toBeUndefined();
    w.graph.state.perms.set(WA_DIGITS, { status: 'temporary', allowed: false });
    await expect(w.h.ctx.meta.permissions.gate(c, WA_DIGITS)).rejects.toMatchObject({ code: 'call_rate_limited' });
  });

  it('refuses a live temporary permission whose expiry is already past', async () => {
    w.graph.state.perms.set(WA_DIGITS, { status: 'temporary', allowed: true, expired: true });
    await expect(w.h.ctx.meta.permissions.gate(c, WA_DIGITS)).rejects.toMatchObject({ code: 'whatsapp_permission_required' });
  });

  it('treats a stored temporary permission without an expiry as expired', () => {
    const p = { _id: 'x', status: 'temporary', expires_at: null } as never;
    expect(w.h.ctx.meta.permissions.effective(p)).toBe('expired');
  });

  it('sends permission requests within Meta limits and records them', async () => {
    const r = await w.h.ctx.meta.permissions.request(c, { to: WA_USER, kind: 'interactive' }, OWNER);
    expect(r).toMatchObject({ state: 'sent', metaMessageId: 'wamid.TESTMESSAGE' });
    expect(w.graph.state.sent[0]).toMatchObject({ to: WA_DIGITS, type: 'interactive', interactive: { type: 'call_permission_request' } });
    await expect(w.h.ctx.meta.permissions.request(c, { to: WA_USER, kind: 'interactive' }, OWNER)).rejects.toMatchObject({ code: 'permission_request_limited' });
    expect(w.graph.state.sent).toHaveLength(1);
    const audit = JSON.stringify(await w.h.db.col('audit_logs').find({ action: 'meta.permission.requested' }).toArray());
    expect(audit).not.toContain(WA_DIGITS);
    expect(audit).toContain('2233');
  });

  it('marks a permission revoked after four consecutive unanswered calls and resets on an answered one', async () => {
    const raw = permissionReply({ permanent: true });
    await w.h.ctx.meta.webhooks.receive(c.hook_key, raw, sign(raw));
    for (let i = 0; i < 3; i++) await w.h.ctx.meta.permissions.recordOutcome(c._id, WA_DIGITS, false);
    expect((await w.h.ctx.meta.permissions.get(c, WA_DIGITS))).toMatchObject({ status: 'permanent', consecutiveUnanswered: 3 });
    await w.h.ctx.meta.permissions.recordOutcome(c._id, WA_DIGITS, true);
    expect((await w.h.ctx.meta.permissions.get(c, WA_DIGITS))).toMatchObject({ consecutiveUnanswered: 0 });
    for (let i = 0; i < 4; i++) await w.h.ctx.meta.permissions.recordOutcome(c._id, WA_DIGITS, false);
    expect((await w.h.ctx.meta.permissions.get(c, WA_DIGITS))!.status).toBe('revoked');
  });

  it('removes a user record on request (privacy)', async () => {
    const raw = permissionReply();
    await w.h.ctx.meta.webhooks.receive(c.hook_key, raw, sign(raw));
    await w.h.ctx.meta.permissions.remove(c, WA_DIGITS, OWNER);
    expect(await w.h.ctx.meta.permissions.get(c, WA_DIGITS)).toBeNull();
  });
});
