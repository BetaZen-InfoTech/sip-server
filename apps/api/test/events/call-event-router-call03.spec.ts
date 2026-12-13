import type { CallOwnership, CallOwnershipResolver, OwnershipQuery } from '../../src/apps/contracts';
import { createEventsModule, type EventsModule } from '../../src/events';
import type { CallEventDoc, CallSessionDoc } from '../../src/telephony/call-model';
import { makeHarness, until, OWNER, type Harness } from '../support/call-harness';
import { FakeUsage } from './support';

const own = (appId: string): CallOwnership => ({ appId, tenantId: 't-a', voiceAccountId: 'va', metadata: null });
class FakeOwnership implements CallOwnershipResolver {
  async resolve(q: OwnershipQuery): Promise<CallOwnership | null> {
    return q.calleeUsername === 'bob' || q.callerUsername === 'alice' ? own('app-a') : null;
  }
  async internalCallAllowed(): Promise<boolean> {
    return true;
  }
  async outboundCallAllowed(): Promise<boolean> {
    return true;
  }
}
const INTERNAL = { context: 'bz-internal', exten: '1002', caller: '1001', args: ['ep', 'bob'], name: 'PJSIP/alice-00000001' };

describe('CALL-03 events reach the application', () => {
  let h: Harness;
  let ev: EventsModule;
  beforeEach(async () => {
    h = await makeHarness({ callRuntime: { parkMinSeconds: 1 } });
    const c = h.ctx;
    ev = createEventsModule({ store: c.store, vault: c.vault, audit: c.audit, apps: c.apps, webhooks: c.webhooks, usage: new FakeUsage(), now: c.now, nodeId: 'test', log: () => undefined });
    c.calls.attach({ sink: ev.router, ownership: new FakeOwnership() });
  }, 120_000);
  afterEach(async () => {
    await ev.worker.stop();
    await h.close();
  });
  const rows = () => h.db.col<{ type: string; body: string }>('event_outbox').find({ app_id: 'app-a' }).sort({ sequence: 1 }).toArray();
  const types = async () => (await rows()).map((r) => r.type);
  // The runtime stores the state of the call first and the event right after it, so a test that saw the state waits for the event.
  const body = async (type: string) => JSON.parse((await until(async () => (await rows()).find((r) => r.type === type) ?? null)).body);
  const sess = async (sid: string) => (await h.session(sid))!;

  it('attended transfer: consult_started, transferred, one completed; a cancelled one is transfer_failed', async () => {
    const c = await h.startCall(INTERNAL);
    await h.connect(c);
    await h.ctx.calls.transferAttended(c.sid, { legId: c.b, targetEndpointId: h.ids.carol }, OWNER);
    let t = (await sess(c.sid)).consult!.target_leg;
    await h.ctx.calls.transferCancel(c.sid, OWNER);
    await h.ctx.calls.transferAttended(c.sid, { legId: c.b, targetEndpointId: h.ids.carol }, OWNER);
    t = (await sess(c.sid)).consult!.target_leg;
    h.stub.answer(t);
    await until(async () => ((await sess(c.sid)).consult?.answered ? true : null));
    await h.ctx.calls.transferComplete(c.sid, OWNER);
    h.stub.hangup(c.a);
    await until(async () => ((await sess(c.sid)).state === 'completed' ? true : null));
    await h.ctx.calls.idle();
    const all = await types();
    expect(all.filter((x) => x === 'call.consult_started')).toHaveLength(2);
    expect(all.filter((x) => x === 'call.transfer_failed')).toHaveLength(1);
    expect(all.filter((x) => x === 'call.transferred')).toHaveLength(1);
    expect(all.filter((x) => x === 'call.completed')).toHaveLength(1);
    expect((await body('call.transfer_failed')).data).toMatchObject({ reason: 'canceled', attended: true });
    expect((await body('call.transferred')).data).toMatchObject({ attended: true });
    expect((await body('call.consult_started')).data).toMatchObject({ target: 'carol' });
  });

  it('park: call.parked, call.park_timeout (ring-back), call.park_retrieved, and a park that ends the call is call.failed with the reason', async () => {
    const c = await h.startCall(INTERNAL);
    await h.connect(c);
    await h.ctx.calls.park(c.sid, { legId: c.b, timeoutSeconds: 1 }, OWNER);
    const ring = await until(async () => (await sess(c.sid)).park?.pending_leg ?? null);
    expect((await body('call.parked')).data).toMatchObject({ park: { expiresAt: expect.any(String) } });
    expect((await body('call.park_timeout')).data).toMatchObject({ action: 'ringback' });
    h.stub.answer(ring);
    await until(async () => ((await sess(c.sid)).park === null ? true : null));
    expect((await body('call.park_retrieved')).data).toMatchObject({ ringback: true });
    await h.ctx.calls.park(c.sid, { legId: ring, timeoutSeconds: 1 }, OWNER);
    const ring2 = await until(async () => (await sess(c.sid)).park?.pending_leg ?? null);
    h.stub.hangup(ring2, 19);
    await until(async () => ((await sess(c.sid)).state === 'completed' ? true : null));
    await h.ctx.calls.idle();
    const all = await types();
    expect(all.filter((x) => x === 'call.parked')).toHaveLength(2);
    expect(all.filter((x) => x === 'call.failed')).toHaveLength(1);
    expect((await body('call.failed')).data).toMatchObject({ endReason: 'park_timeout' });
  });
});

describe('CALL-03 event mapping (pure)', () => {
  const router = createEventsModule({ store: null as never, vault: null as never, audit: null as never, apps: null as never, webhooks: { useEvents: () => undefined } as never, usage: new FakeUsage(), now: () => new Date(), nodeId: 'x' }).router as unknown as { map(s: CallSessionDoc, e: CallEventDoc): { type: string; dedupeKey: string; extra?: Record<string, unknown> }[] };
  const session = { _id: 's1', direction: 'outbound', answered_at: null, end_reason: null, legs: [] } as unknown as CallSessionDoc;
  const event = (type: string, data: CallEventDoc['data'] = {}, seq = 9): CallEventDoc => ({ _id: 'e', session_id: 's1', seq, type, leg_id: 'l1', at: new Date(), data });
  it('maps the new internal events and keeps the quiet ones quiet', () => {
    const m = (e: CallEventDoc) => router.map(session, e).map((x) => x.type);
    expect(m(event('consult_started', { target: 'carol' }))).toEqual(['call.consult_started']);
    expect(m(event('transfer_failed', { reason: 'busy' }))).toEqual(['call.transfer_failed']); // a blind transfer that failed is reported now too
    expect(m(event('parked', { expiresAt: 'x' }))).toEqual(['call.parked']);
    expect(m(event('park_retrieved'))).toEqual(['call.park_retrieved']);
    expect(m(event('park_timeout', { action: 'end' }))).toEqual(['call.park_timeout']);
    for (const quiet of ['consult_answered', 'park_retrieving', 'park_retrieve_failed']) expect(m(event(quiet))).toEqual([]);
    expect(router.map(session, event('transfer_done', { attended: true }))[0]!.dedupeKey).toBe('s1:9');
  });
});
