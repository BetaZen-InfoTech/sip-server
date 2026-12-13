import { until } from '../support/call-harness';
import type { CallSessionDoc } from '../../src/telephony/call-model';
import type { MetaConnectionDoc } from '../../src/integrations/meta/model';
import { BIZ, OWNER, PNID, WA_USER, metaWorld, type MetaWorld } from './meta-world';

/** Phase 11 x Phase 13 seam: WhatsApp (Meta) calls pass the same fraud admission, concurrency reservation and kill switch as every other call. */
const WA2 = '+919811122244';
const digits = (n: string) => n.slice(1);

describe('WhatsApp (Meta) calls and SIP fraud protection', () => {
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
    await w.h.ctx.meta.connections.setRoute(c._id, { kind: 'voice_account', voiceAccountId: vaId }, OWNER);
    await w.h.ctx.meta.connections.enableCalling(c._id, {}, OWNER);
    await w.h.ctx.meta.connections.markAnswered(c._id, 'inbound');
    await w.h.ctx.meta.connections.activate(c._id, OWNER);
    await w.h.ctx.meta.connections.update(c._id, { outboundEnabled: true }, OWNER);
    for (const n of [WA_USER, WA2]) w.graph.state.perms.set(digits(n), { status: 'temporary', allowed: true });
  });
  afterEach(async () => w.close());

  const create = (to = WA_USER) => w.h.ctx.meta.calls.createBusinessCall(w.a.app._id, { connectionId: c._id, voiceAccountId: vaId, to }, { tenantIds: null, voiceAccountId: null });
  const sessionOf = (id: string) => w.h.db.col<CallSessionDoc>('call_sessions').findOne({ _id: id as never });
  const events = async (reason: string) => {
    await w.h.ctx.fraud.flush();
    return w.h.db.col('fraud_events').countDocuments({ reason, path: 'api_originate' });
  };
  const trunkLegs = () => w.h.stub.requestsMatching('POST', /^\/channels\/create$/).filter((x) => String((x.query as Record<string, string>).endpoint ?? '').includes(`trunk-${c.trunk_name}`));

  it('the emergency outbound kill switch refuses the call before any phone rings', async () => {
    await w.h.ctx.calls.setOutboundBlocked(true, 'owner-1');
    await expect(create()).rejects.toMatchObject({ code: 'outbound_blocked' });
    expect(w.h.stub.requestsMatching('POST', /^\/channels$/)).toHaveLength(0);
  });

  it('the kill switch pulled while the employee phone rings ends the call at the dial step, without a trunk leg', async () => {
    const r = await create();
    await w.h.ctx.calls.setOutboundBlocked(true, 'owner-1');
    w.h.stub.answer(`bz-o-${r.id}`);
    const doc = await until(() => sessionOf(r.id));
    expect(doc).toMatchObject({ state: 'failed', end_reason: 'kill_switch', channel: 'whatsapp', app_id: w.a.app._id, voice_account_id: vaId });
    await until(async () => (await w.h.db.col('event_outbox' as never).countDocuments({ session_id: r.id, type: 'call.failed' } as never)) === 1);
    expect(trunkLegs()).toHaveLength(0);
  });

  it('a destination class the owner blocked is refused up front, with a fraud_blocked error and no ringing', async () => {
    const p = await w.h.ctx.fraud.policy();
    await w.h.ctx.fraud.updatePolicy({ ...p, blockedPrefixes: [...p.blockedPrefixes, '+9198111'] }, 'owner-1');
    await expect(create()).rejects.toMatchObject({ code: 'fraud_blocked', status: 403 });
    expect(w.h.stub.requestsMatching('POST', /^\/channels$/)).toHaveLength(0);
    expect(await w.h.db.col('meta_outbound_requests').countDocuments({ state: 'refused', refusal: 'fraud_blocked' })).toBe(1);
  });

  it('a destination blocked after the ring is refused at admission: the refusal is recorded and no trunk leg is created', async () => {
    const r = await create();
    const p = await w.h.ctx.fraud.policy();
    await w.h.ctx.fraud.updatePolicy({ ...p, blockedPrefixes: [...p.blockedPrefixes, '+9198111'] }, 'owner-1');
    w.h.stub.answer(`bz-o-${r.id}`);
    const doc = await until(() => sessionOf(r.id));
    expect(doc).toMatchObject({ state: 'failed', end_reason: 'fraud_blocked', channel: 'whatsapp' });
    expect(trunkLegs()).toHaveLength(0);
    expect(await events('destination_blocked')).toBe(1);
  });

  it('the concurrency limit of the endpoint counts WhatsApp calls: the second is refused, a later one passes after the first ends', async () => {
    await w.h.ctx.fraud.putLimit(`endpoint:${endpointUser}`, { cps: 50, maxConcurrent: 1 }, 'owner-1');
    const first = await create();
    w.h.stub.answer(`bz-o-${first.id}`);
    const d1 = await until(async () => {
      const d = await sessionOf(first.id);
      return d && d.legs.length >= 2 ? d : null;
    });
    w.h.stub.answer(`bz-${first.id}-b1`);
    await until(async () => (await sessionOf(first.id))?.state === 'active');
    const second = await create(WA2);
    w.h.stub.answer(`bz-o-${second.id}`);
    expect(await until(() => sessionOf(second.id))).toMatchObject({ state: 'failed', end_reason: 'fraud_blocked' });
    expect(await events('endpoint_concurrency')).toBe(1);
    await w.h.ctx.calls.hangup(d1._id, {}, 'owner-1');
    await until(async () => (await sessionOf(first.id))?.state === 'completed');
    await new Promise((r) => setTimeout(r, 1100)); // the connection's own start-rate window (one second) is not what this test is about
    const third = await create(WA2);
    w.h.stub.answer(`bz-o-${third.id}`);
    expect((await until(async () => ((await sessionOf(third.id))?.legs.length ?? 0) >= 2 ? sessionOf(third.id) : null))!.state).not.toBe('failed');
  });

  it('inbound WhatsApp calls pass the per-trunk inbound rate check: a flood on the Meta trunk is refused and recorded, not routed', async () => {
    const limit = 20; // default trunk inbound calls per second
    const ids: string[] = [];
    for (let i = 0; i < limit + 5; i++) {
      ids.push(
        w.h.stub.inbound({
          context: `bz-in-${c.trunk_name}`,
          exten: BIZ,
          args: ['did', BIZ],
          caller: WA_USER,
          id: `flood-${i}`,
          variables: { 'PJSIP_HEADER(read,X-WA-Meta-Phone-Number-Id)': PNID, 'PJSIP_HEADER(read,X-WA-Meta-WACID)': `wacid.FLOOD${i}` },
        }),
      );
    }
    await until(async () => (await w.h.db.col('call_sessions').countDocuments({ a_channel_id: { $in: ids } as never })) >= ids.length);
    await w.h.ctx.fraud.flush();
    expect(await w.h.db.col('fraud_events').countDocuments({ reason: 'trunk_inbound_cps', path: 'sip_inbound', trunk: c.trunk_name })).toBeGreaterThanOrEqual(5);
    expect(await w.h.db.col('call_sessions').countDocuments({ a_channel_id: { $in: ids } as never, end_reason: 'cps_limit' })).toBeGreaterThanOrEqual(5);
  });
});
