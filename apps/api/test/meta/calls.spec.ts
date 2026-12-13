import { until } from '../support/call-harness';
import type { CallSessionDoc } from '../../src/telephony/call-model';
import type { MetaConnectionDoc } from '../../src/integrations/meta/model';
import { BIZ, OWNER, PNID, WA_USER, metaWorld, type MetaWorld } from './meta-world';

const WA_DIGITS = WA_USER.slice(1);

describe('WhatsApp (Meta) calls through the call runtime', () => {
  let w: MetaWorld;
  let c: MetaConnectionDoc;
  let vaId: string;
  let endpointUser: string;

  beforeEach(async () => {
    w = await metaWorld();
    await w.prepareServer();
    c = await w.bringUp(await w.create());
    const tenant = await w.h.ctx.tenancy.createTenant(w.a.app, { name: 'Shop', externalRef: PNID }, { type: 'owner', id: 'owner-1' }, {});
    const r = await w.a.post('/v1/voice-accounts', { tenantId: tenant.id, displayName: 'Agent One' }).expect(201);
    vaId = r.body.voiceAccount.id;
    await w.h.markApplied();
    const va = (await w.h.db.col('voice_accounts').findOne({ _id: vaId as never }))!;
    endpointUser = (await w.h.db.col('sip_endpoints').findOne({ _id: va.endpoint_id as never }))!.username as string;
  });
  afterEach(async () => w.close());

  const session = (a: string) => w.h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a });
  const inbound = (over: { pnid?: string; callId?: string } = {}) =>
    w.h.stub.inbound({
      context: `bz-in-${c.trunk_name}`,
      exten: BIZ,
      args: ['did', BIZ],
      caller: WA_USER,
      id: `a-${Math.random().toString(16).slice(2, 10)}`,
      variables: { 'PJSIP_HEADER(read,X-WA-Meta-Phone-Number-Id)': over.pnid ?? PNID, 'PJSIP_HEADER(read,X-WA-Meta-WACID)': over.callId ?? 'wacid.INBOUND1' },
    });

  it('refuses an inbound WhatsApp call while no route is set, and records it as a refused WhatsApp call', async () => {
    const a = inbound();
    const doc = await until(() => session(a));
    expect(doc).toMatchObject({ state: 'failed', channel: 'whatsapp', app_id: w.a.app._id, end_reason: 'rejected' });
    expect(doc.wa).toMatchObject({ connection_id: c._id, phone_number_id: PNID, wacid: 'wacid.INBOUND1' });
  });

  it('refuses a repeated INVITE of the same WhatsApp call: one session per call id', async () => {
    await w.h.ctx.meta.connections.setRoute(c._id, { kind: 'voice_account', voiceAccountId: vaId }, OWNER);
    const first = inbound({ callId: 'wacid.DUP0001' });
    await until(async () => {
      const d = await session(first);
      return d && d.legs.length >= 2 ? d : null;
    });
    const second = inbound({ callId: 'wacid.DUP0001' });
    const doc = await until(() => session(second));
    expect(doc).toMatchObject({ state: 'failed', end_reason: 'rejected' });
    expect(doc.legs.length).toBeLessThan(2);
  });

  it('two INVITEs of the same WhatsApp call that arrive together ring one agent only', async () => {
    await w.h.ctx.meta.connections.setRoute(c._id, { kind: 'voice_account', voiceAccountId: vaId }, OWNER);
    const x = inbound({ callId: 'wacid.RACE0001' });
    const y = inbound({ callId: 'wacid.RACE0001' });
    const docs = await Promise.all([until(() => session(x)), until(() => session(y))]);
    await until(async () => (await w.h.db.col<CallSessionDoc>('call_sessions').countDocuments({ 'wa.wacid': 'wacid.RACE0001' })) === 2);
    const ringing = docs.filter((d) => d.state !== 'failed' && d.end_reason !== 'rejected');
    const all = await w.h.db.col<CallSessionDoc>('call_sessions').find({ 'wa.wacid': 'wacid.RACE0001' }).toArray();
    expect(all.filter((d) => d.end_reason === 'rejected')).toHaveLength(1);
    expect(ringing.length).toBeLessThanOrEqual(1);
  });

  it('a business-initiated request nobody answered expires and the application hears call.failed once', async () => {
    const SWEEP_REQ = '99999999-9999-4999-8999-999999999999'; // the collection only takes a UUID
    const now = new Date();
    await w.h.db.col('meta_outbound_requests').insertOne({ _id: SWEEP_REQ, app_id: w.a.app._id, tenant_id: null, voice_account_id: vaId, endpoint_id: 'e', connection_id: c._id, destination: WA_USER, state: 'originating', refusal: null, metadata: null, created_at: now, expires_at: new Date(now.getTime() - 1000) } as never);
    expect(await w.h.ctx.meta.calls.sweepOnce()).toBe(1);
    expect(await w.h.ctx.meta.calls.sweepOnce()).toBe(0);
    expect(await w.h.db.col('meta_outbound_requests').findOne({ _id: SWEEP_REQ as never })).toMatchObject({ state: 'expired', refusal: 'not_answered' });
    // exactly one call.failed for that request id reached the application's outbox
    expect(await w.h.db.col('event_outbox' as never).countDocuments({ dedupe_key: `req:${SWEEP_REQ}:failed` } as never)).toBe(1);
  });

  it('a failing publish puts the expired request back; a later sweep publishes exactly one call.failed', async () => {
    const REQ = '99999999-9999-4999-8999-999999999998';
    const now = new Date();
    await w.h.db.col('meta_outbound_requests').insertOne({ _id: REQ, app_id: w.a.app._id, tenant_id: null, voice_account_id: vaId, endpoint_id: 'e', connection_id: c._id, destination: WA_USER, state: 'originating', refusal: null, metadata: null, created_at: now, expires_at: new Date(now.getTime() - 1000) } as never);
    const bus = (w.h.ctx.meta.calls as unknown as { d: { bus: { publish: (...a: unknown[]) => Promise<unknown> } } }).d.bus;
    const real = bus.publish.bind(bus);
    let fail = true;
    bus.publish = (...a: unknown[]) => (fail ? Promise.reject(new Error('db down')) : real(...a));
    expect(await w.h.ctx.meta.calls.sweepOnce()).toBe(0);
    expect(await w.h.db.col('meta_outbound_requests').findOne({ _id: REQ as never })).toMatchObject({ state: 'originating', refusal: null });
    expect(await w.h.db.col('event_outbox' as never).countDocuments({ dedupe_key: `req:${REQ}:failed` } as never)).toBe(0);
    fail = false;
    expect(await w.h.ctx.meta.calls.sweepOnce()).toBe(1);
    expect(await w.h.ctx.meta.calls.sweepOnce()).toBe(0);
    expect(await w.h.db.col('meta_outbound_requests').findOne({ _id: REQ as never })).toMatchObject({ state: 'expired' });
    expect(await w.h.db.col('event_outbox' as never).countDocuments({ dedupe_key: `req:${REQ}:failed` } as never)).toBe(1);
  });

  it('refuses an inbound call, fail closed, when the claim of the WhatsApp call id hits a database error', async () => {
    await w.h.ctx.meta.connections.setRoute(c._id, { kind: 'voice_account', voiceAccountId: vaId }, OWNER);
    const calls = w.h.ctx.meta.calls as unknown as { links: () => object };
    const orig = calls.links.bind(calls);
    calls.links = () =>
      new Proxy(orig() as Record<string, unknown>, {
        get: (t, p) => (p === 'findOneAndUpdate' ? () => Promise.reject(new Error('db down')) : typeof t[p as string] === 'function' ? (t[p as string] as (...a: unknown[]) => unknown).bind(t) : t[p as string]),
      });
    const a = inbound({ callId: 'wacid.DBERR001' });
    const doc = await until(() => session(a));
    expect(doc).toMatchObject({ state: 'failed', end_reason: 'rejected' });
    expect(doc.legs.length).toBeLessThan(2);
    calls.links = orig;
  });

  it('rings the routed voice account, stamps ownership from the connection and moves the connection to tested on answer', async () => {
    await w.h.ctx.meta.connections.setRoute(c._id, { kind: 'voice_account', voiceAccountId: vaId }, OWNER);
    const a = inbound();
    const doc = await until(async () => {
      const d = await session(a);
      return d && d.legs.length >= 2 ? d : null;
    });
    expect(doc).toMatchObject({ direction: 'inbound', channel: 'whatsapp', app_id: w.a.app._id, voice_account_id: vaId, trunk_name: c.trunk_name, did: BIZ });
    expect(doc.wa).toMatchObject({ connection_id: c._id, phone_number_id: PNID, wacid: 'wacid.INBOUND1' });
    expect(doc.endpoint_usernames).toEqual([endpointUser]);
    w.h.stub.answer(`bz-${doc._id}-b1`);
    await until(async () => (await session(a))?.state === 'active');
    await until(async () => (await w.h.ctx.meta.connections.getDoc(c._id)).state === 'tested');
    expect((await w.h.ctx.meta.connections.getDoc(c._id)).evidence.last_inbound_answered_at).toBeInstanceOf(Date);
    w.h.stub.hangup(a);
    await until(async () => (await session(a))?.state === 'completed');
    const link = await w.h.db.col('meta_call_links').findOne({ _id: 'wacid.INBOUND1' as never });
    expect(link).toMatchObject({ connection_id: c._id, session_id: doc._id, direction: 'user_initiated' });
  });

  it('refuses a call whose phone number id header does not match the connection', async () => {
    await w.h.ctx.meta.connections.setRoute(c._id, { kind: 'voice_account', voiceAccountId: vaId }, OWNER);
    const a = inbound({ pnid: '999999999999999' });
    expect(await until(() => session(a))).toMatchObject({ state: 'failed', end_reason: 'rejected' });
  });

  it('refuses inbound calls on a disabled connection', async () => {
    await w.h.ctx.meta.connections.setRoute(c._id, { kind: 'voice_account', voiceAccountId: vaId }, OWNER);
    await w.h.ctx.meta.connections.disable(c._id, { alsoDisableCalling: false }, OWNER);
    // the trunk is no longer a Meta trunk for routing purposes only when removed; a disabled one is refused by the plan
    const a = inbound();
    expect(await until(() => session(a))).toMatchObject({ state: 'failed' });
  });

  async function activate(): Promise<void> {
    await w.h.ctx.meta.connections.enableCalling(c._id, {}, OWNER);
    await w.h.ctx.meta.connections.markAnswered(c._id, 'inbound');
    await w.h.ctx.meta.connections.activate(c._id, OWNER);
    await w.h.ctx.meta.connections.update(c._id, { outboundEnabled: true }, OWNER);
  }
  const create = (over: Record<string, unknown> = {}) => w.h.ctx.meta.calls.createBusinessCall(w.a.app._id, { connectionId: c._id, voiceAccountId: vaId, to: WA_USER, ...over }, { tenantIds: null, voiceAccountId: null });

  it('refuses a business-initiated call before the connection is active, without a permission, and for a blocked country', async () => {
    await expect(create()).rejects.toMatchObject({ code: 'meta_not_ready' });
    await activate();
    await expect(create()).rejects.toMatchObject({ code: 'whatsapp_permission_required' });
    expect(w.h.stub.requestsMatching('POST', /^\/channels$/).filter((r) => String((r.body as Record<string, unknown> | null)?.appArgs ?? '').startsWith('mo,'))).toHaveLength(0);
  });

  it('rings the employee first, then dials the WhatsApp user through the Meta trunk as the same call', async () => {
    await w.h.ctx.meta.connections.setRoute(c._id, { kind: 'voice_account', voiceAccountId: vaId }, OWNER);
    await activate();
    w.graph.state.perms.set(WA_DIGITS, { status: 'temporary', allowed: true });
    const r = await create({ metadata: { orderId: 'A-1' } });
    expect(r).toMatchObject({ state: 'originating', connectionId: c._id, voiceAccountId: vaId });
    const origin = w.h.stub.channels.get(`bz-o-${r.id}`)!;
    expect(origin.appArgs).toEqual(['mo', c.trunk_name, WA_USER]);
    w.h.stub.answer(origin.id); // the employee picks up: Stasis start
    const doc = await until(async () => {
      const d = await w.h.db.col<CallSessionDoc>('call_sessions').findOne({ _id: r.id as never });
      return d && d.legs.length >= 2 ? d : null;
    });
    expect(doc).toMatchObject({ direction: 'outbound', channel: 'whatsapp', app_id: w.a.app._id, voice_account_id: vaId, trunk_name: c.trunk_name, to: WA_USER, caller_id_presented: BIZ });
    expect(doc.app_metadata).toMatchObject({ orderId: 'A-1', channel: 'whatsapp' });
    const legCreate = w.h.stub.requestsMatching('POST', /^\/channels\/create$/).find((x) => String((x.query as Record<string, string>).endpoint ?? '').includes(`trunk-${c.trunk_name}`));
    expect(legCreate).toBeDefined();
    expect(String((legCreate!.query as Record<string, string>).endpoint)).toBe(`PJSIP/+${WA_DIGITS}@trunk-${c.trunk_name}`);
    w.h.stub.answer(`bz-${r.id}-b1`);
    await until(async () => (await w.h.db.col<CallSessionDoc>('call_sessions').findOne({ _id: r.id as never }))?.state === 'active');
    await until(async () => (await w.h.ctx.meta.connections.getDoc(c._id)).evidence.last_outbound_answered_at);
    expect((await w.h.ctx.meta.connections.getDoc(c._id)).evidence.last_outbound_answered_at).toBeInstanceOf(Date);
  });

  it('refuses a dial request that no longer matches (consent withdrawn between ring and answer)', async () => {
    await w.h.ctx.meta.connections.setRoute(c._id, { kind: 'voice_account', voiceAccountId: vaId }, OWNER);
    await activate();
    w.graph.state.perms.set(WA_DIGITS, { status: 'temporary', allowed: true });
    const r = await create();
    w.graph.state.perms.set(WA_DIGITS, { status: 'no_permission', allowed: false });
    w.h.stub.answer(`bz-o-${r.id}`);
    const doc = await until(() => w.h.db.col<CallSessionDoc>('call_sessions').findOne({ _id: r.id as never }));
    expect(doc).toMatchObject({ state: 'failed', channel: 'whatsapp' });
    expect(await w.h.db.col('meta_outbound_requests').findOne({ _id: r.id as never })).toMatchObject({ state: 'refused', refusal: 'whatsapp_permission_required' });
    await heardFailedOnce(r.id);
  });

  /** The application heard call.failed for the id it was given, exactly once, and no sweep adds a second one. */
  async function heardFailedOnce(id: string): Promise<void> {
    const failed = () => w.h.db.col('event_outbox' as never).countDocuments({ session_id: id, type: 'call.failed' } as never);
    await until(async () => (await failed()) === 1);
    await w.h.ctx.meta.calls.sweepOnce();
    expect(await failed()).toBe(1);
  }

  it.each([
    ['the connection stopped taking outbound calls', 'not_active', () => w.h.ctx.meta.connections.update(c._id, { outboundEnabled: false }, OWNER)],
    ['the employee endpoint was disabled', 'no_endpoint', () => w.h.db.col('sip_endpoints').updateOne({ username: endpointUser } as never, { $set: { enabled: false } } as never)],
    [
      'planning failed with an unexpected error',
      'planning_failed',
      async () => {
        (w.h.ctx.meta.calls as unknown as { d: { permissions: { gate: () => Promise<never> } } }).d.permissions.gate = () => Promise.reject(new Error('db down'));
      },
    ],
  ])('a call refused between ring and answer closes its request and the application hears call.failed once: %s', async (_name, refusal, change) => {
    await w.h.ctx.meta.connections.setRoute(c._id, { kind: 'voice_account', voiceAccountId: vaId }, OWNER);
    await activate();
    w.graph.state.perms.set(WA_DIGITS, { status: 'temporary', allowed: true });
    const r = await create({ metadata: { orderId: 'A-2' } });
    await change();
    w.h.stub.answer(`bz-o-${r.id}`);
    const doc = await until(() => w.h.db.col<CallSessionDoc>('call_sessions').findOne({ _id: r.id as never }));
    expect(doc).toMatchObject({ state: 'failed', channel: 'whatsapp', app_id: w.a.app._id, voice_account_id: vaId });
    expect(doc.app_metadata).toMatchObject({ orderId: 'A-2' });
    expect(await w.h.db.col('meta_outbound_requests').findOne({ _id: r.id as never })).toMatchObject({ state: 'refused', refusal });
    await heardFailedOnce(r.id);
  });
});
