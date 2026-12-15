import { randomUUID } from 'node:crypto';
import type { CallOwnership, CallOwnershipResolver, OwnershipQuery } from '../../src/apps/contracts';
import { toPublicCallView } from '../../src/apps/contracts';
import { createEventsModule, type EventsModule } from '../../src/events';
import { CallEventRouter } from '../../src/events/call-event-router';
import type { CallEventDoc, CallSessionDoc } from '../../src/telephony/call-model';
import { makeHarness, until, OWNER, type Harness } from '../support/call-harness';
import { FakeUsage } from './support';

const APP_A = 'app-a';
const APP_B = 'app-b';
const own = (appId: string, tenantId: string, vaId: string, metadata: Record<string, string> | null = null): CallOwnership => ({ appId, tenantId, voiceAccountId: vaId, metadata });

class FakeOwnership implements CallOwnershipResolver {
  readonly accounts = new Map<string, CallOwnership>(); // username → owner
  readonly requests = new Map<string, CallOwnership>(); // session id → owner (an originated call)
  readonly queries: OwnershipQuery[] = [];
  async resolve(q: OwnershipQuery): Promise<CallOwnership | null> {
    this.queries.push(q);
    return this.requests.get(q.sessionId) ?? (q.callerUsername ? this.accounts.get(q.callerUsername) : undefined) ?? (q.calleeUsername ? this.accounts.get(q.calleeUsername) : undefined) ?? null;
  }
  async internalCallAllowed(caller: string, callee: string): Promise<boolean> {
    const c = this.accounts.get(caller);
    return !c || this.accounts.get(callee)?.appId === c.appId;
  }
  async outboundCallAllowed(): Promise<boolean> {
    return true;
  }
}

const INTERNAL = { context: 'bz-internal', exten: '1002', caller: '1001', args: ['ep', 'bob'], name: 'PJSIP/alice-00000001' };

describe('call events → application events', () => {
  let h: Harness;
  let ev: EventsModule;
  let usage: FakeUsage;
  let owners: FakeOwnership;
  beforeEach(async () => {
    h = await makeHarness();
    usage = new FakeUsage();
    owners = new FakeOwnership();
    owners.accounts.set('alice', own(APP_A, 't-a', 'va-alice'));
    owners.accounts.set('bob', own(APP_A, 't-a', 'va-bob'));
    owners.accounts.set('carol', own(APP_B, 't-b', 'va-carol'));
    const c = h.ctx;
    ev = createEventsModule({ store: c.store, vault: c.vault, audit: c.audit, apps: c.apps, webhooks: c.webhooks, usage, now: c.now, nodeId: 'test', log: () => undefined });
    c.calls.attach({ sink: ev.router, ownership: owners });
  });
  afterEach(async () => {
    await ev.worker.stop();
    await h.close();
  });

  const outbox = (appId: string) => h.db.col<{ type: string; sequence: number; body: string; dedupe_key: string | null }>('event_outbox').find({ app_id: appId }).sort({ sequence: 1 }).toArray();
  const types = async (appId: string) => (await outbox(appId)).map((r) => r.type);
  const waitEnded = (sid: string) => until(async () => ((await h.session(sid))?.end_reason ? await h.session(sid) : null));

  it('an application-to-application-owned internal call yields created, ringing, answered, completed in order, with the app-safe view', async () => {
    const c = await h.startCall(INTERNAL);
    await h.connect(c);
    await h.ctx.calls.hangup(c.sid, {}, OWNER);
    await waitEnded(c.sid);
    await h.ctx.calls.idle();
    const rows = await outbox(APP_A);
    expect(rows.map((r) => r.type)).toEqual(['call.created', 'call.ringing', 'call.answered', 'call.completed']);
    expect(rows.map((r) => r.sequence)).toEqual([1, 2, 3, 4]);
    expect(rows.map((r) => r.dedupe_key)).toEqual([`${c.sid}:created`, `${c.sid}:ringing`, `${c.sid}:answered`, `${c.sid}:final`]);
    const last = JSON.parse(rows[3]!.body);
    expect(last).toMatchObject({ event: 'call.completed', applicationId: APP_A, tenantId: 't-a', data: { id: c.sid, state: 'completed', direction: 'internal', from: '1001', to: '1002', voiceAccountId: 'va-alice', endReason: 'normal' } });
    // Nothing about the infrastructure leaks into the event.
    const sample = (await h.session(c.sid))! as CallSessionDoc;
    expect(Object.keys(last.data).sort()).toEqual(Object.keys(toPublicCallView(sample)).sort());
    for (const secret of ['legs', 'trunk', 'bridgeId', 'sipCallId', 'a_channel_id', 'endpoint_usernames']) expect(JSON.stringify(last)).not.toContain(secret);
    expect(usage.finals).toEqual([{ own: owners.accounts.get('alice'), id: c.sid, end_reason: 'normal' }]);
    expect(await types(APP_B)).toEqual([]);
  });

  it('an inbound call that the caller abandons is call.incoming then call.missed', async () => {
    const c = await h.startCall({ context: 'bz-in-jio-main', exten: '+911140000001', caller: '+919000000001', args: ['ep', 'bob'], name: 'PJSIP/jio-main-00000001' });
    h.stub.hangup(c.a);
    await waitEnded(c.sid);
    await h.ctx.calls.idle();
    const t = await types(APP_A);
    expect(t[0]).toBe('call.incoming');
    expect(t.at(-1)).toBe('call.missed');
    expect(t).not.toContain('call.failed');
    expect(JSON.parse((await outbox(APP_A))[0]!.body).data).toMatchObject({ direction: 'inbound', did: '+911140000001', from: '+919000000001' });
    expect(usage.finals).toHaveLength(1);
  });

  it('a busy callee is call.failed (an outbound or internal call is never "missed")', async () => {
    const c = await h.startCall(INTERNAL);
    h.stub.busy(c.b);
    await waitEnded(c.sid);
    await h.ctx.calls.idle();
    const t = await types(APP_A);
    expect(t.at(-1)).toBe('call.failed');
    expect(JSON.parse((await outbox(APP_A)).at(-1)!.body).data.endReason).toBe('busy');
  });

  it('hold and unhold are call.held / call.resumed with the leg id', async () => {
    const c = await h.startCall(INTERNAL);
    await h.connect(c);
    await h.ctx.calls.hold(c.sid, c.b, true, OWNER);
    await h.ctx.calls.hold(c.sid, c.b, false, OWNER);
    const rows = await outbox(APP_A);
    const held = JSON.parse(rows.find((r) => r.type === 'call.held')!.body);
    expect(held.data).toMatchObject({ legId: c.b, state: 'held' });
    expect(rows.map((r) => r.type)).toEqual(expect.arrayContaining(['call.held', 'call.resumed']));
  });

  it('a voice account of one application may not call another application\'s account (controlled mode): refused, rejected', async () => {
    const a = h.stub.inbound({ context: 'bz-internal', exten: '1003', caller: '1001', args: ['ep', 'carol'], name: 'PJSIP/alice-00000002' });
    const doc = await until(() => h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a }));
    expect(doc).toMatchObject({ state: 'failed', end_reason: 'rejected', hangup_text: 'cross-application internal call', app_id: APP_A });
    await h.ctx.calls.idle();
    const rows = await outbox(APP_A);
    expect(rows.map((r) => r.type)).toEqual(['call.failed', 'call.rejected']); // 0.9.0: call.rejected in addition
    expect(JSON.parse(rows[0]!.body).data).toMatchObject({ reason: 'rejected', state: 'failed' });
    expect(await types(APP_B)).toEqual([]);
    expect(h.stub.requests.filter((r) => r.path === '/channels/create')).toHaveLength(0);
    expect(usage.finals).toHaveLength(1);
    // The owner's own endpoints are not restricted.
    expect(await owners.internalCallAllowed('zed', 'carol')).toBe(true);
  });

  it('a call nobody owns produces no events and no usage', async () => {
    const a = h.stub.inbound({ context: 'bz-internal', exten: '1003', caller: '1009', args: ['ep', 'nobody-owns'], name: 'PJSIP/zed-00000001' });
    await until(() => h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a }));
    await h.ctx.calls.idle();
    expect(await h.db.col('event_outbox').countDocuments()).toBe(0);
    expect(usage.finals).toEqual([]);
  });

  it('an originated call keeps the id it was given and carries the request\'s ownership and metadata', async () => {
    const sid = randomUUID();
    owners.requests.set(sid, own(APP_A, 't-a', 'va-alice', { crm: '42' }));
    const r = await h.ctx.calls.originate(h.ids.alice, '1002', 'app-1', {}, { actorType: 'application', sessionId: sid });
    expect(r).toEqual({ channelId: `bz-o-${sid}`, sessionId: sid });
    expect(h.stub.requests.find((q) => q.method === 'POST' && q.path === '/channels')!.query.channelId).toBe(`bz-o-${sid}`);
    const audit = await h.db.col('audit_logs').findOne({ action: 'calls.originate' });
    expect(audit).toMatchObject({ actor_type: 'application', actor_id: 'app-1' });
    // The channel enters Stasis under that id (the dialplan hands the originated call over).
    h.stub.inbound({ ...INTERNAL, id: `bz-o-${sid}` });
    const doc = await until(() => h.session(sid));
    expect(doc).toMatchObject({ _id: sid, app_id: APP_A, tenant_id: 't-a', voice_account_id: 'va-alice', app_metadata: { crm: '42' } });
    await until(async () => (await types(APP_A)).includes('call.created'));
    expect(JSON.parse((await outbox(APP_A))[0]!.body).data).toMatchObject({ id: sid, metadata: { crm: '42' } });
    await expect(h.ctx.calls.originate(h.ids.alice, '1002', 'x', {}, { sessionId: 'not-a-uuid' })).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('recordings: started and completed events carry the recording id; the app hangup path audits as the application', async () => {
    await h.ctx.recordings.setPolicy({ mode: 'on_demand', announce: true, retentionDays: 30, minFreeGb: 1 }, OWNER);
    const c = await h.startCall(INTERNAL);
    await h.connect(c);
    await h.ctx.calls.recordingCommand(c.sid, 'start', OWNER);
    await h.ctx.calls.recordingCommand(c.sid, 'stop', OWNER);
    await until(async () => (await types(APP_A)).includes('recording.completed'));
    const rows = await outbox(APP_A);
    const started = JSON.parse(rows.find((r) => r.type === 'recording.started')!.body).data;
    const done = JSON.parse(rows.find((r) => r.type === 'recording.completed')!.body).data;
    const rec = (await h.db.col('recordings').findOne({ session_id: c.sid }))!;
    expect(started.recordingId).toBe(rec._id);
    expect(done.recordingId).toBe(rec._id);
    await h.ctx.calls.hangup(c.sid, {}, 'app-1', {}, 'application');
    expect(await h.db.col('audit_logs').findOne({ action: 'calls.hangup', actor_type: 'application' })).toMatchObject({ actor_id: 'app-1' });
  });

  it('the runtime event and the outbox rows commit together: a failing sink leaves no call event behind', async () => {
    h.ctx.calls.attach({ sink: { onCallEvent: async () => { throw new Error('outbox down'); } } });
    const c = await h.startCall(INTERNAL);
    await h.ctx.calls.idle();
    expect(await h.db.col<CallEventDoc>('call_events').countDocuments({ session_id: c.sid, type: 'created' })).toBe(0);
    expect(await h.db.col('event_outbox').countDocuments()).toBe(0);
  });
});

describe('call event mapping (pure)', () => {
  const router = createEventsModule({ store: null as never, vault: null as never, audit: null as never, apps: null as never, webhooks: { useEvents: () => undefined } as never, usage: new FakeUsage(), now: () => new Date(), nodeId: 'x' }).router as unknown as { map(s: CallSessionDoc, e: CallEventDoc): { type: string; dedupeKey: string; extra?: Record<string, unknown> }[] };
  const session = (o: Partial<CallSessionDoc>): CallSessionDoc =>
    ({ _id: 's1', direction: 'outbound', answered_at: null, end_reason: null, legs: [{ channel_id: 'l1', role: 'participant' }, { channel_id: 'l2', role: 'callee' }], ...o }) as unknown as CallSessionDoc;
  const event = (type: string, data: CallEventDoc['data'] = {}, leg: string | null = null, seq = 7): CallEventDoc => ({ _id: 'e', session_id: 's1', seq, type, leg_id: leg, at: new Date(), data });

  it('maps every runtime event of the design table and ignores the rest', () => {
    const m = (s: CallSessionDoc, e: CallEventDoc) => router.map(s, e).map((x) => x.type);
    expect(m(session({ direction: 'inbound' }), event('created'))).toEqual(['call.incoming']);
    expect(m(session({ direction: 'internal' }), event('created'))).toEqual(['call.created']);
    expect(m(session({}), event('transfer_done', {}, 'l1'))).toEqual(['call.transferred']);
    expect(m(session({}), event('merged_into', { target: 's2' }))).toEqual(['call.merged']);
    expect(m(session({}), event('participant_joined', {}, 'l1'))).toEqual(['conference.participant.joined']);
    expect(m(session({}), event('leg_ended', {}, 'l1'))).toEqual(['conference.participant.left']);
    expect(m(session({}), event('leg_ended', {}, 'l2'))).toEqual([]); // a callee leg ending is the end of the call, reported by "ended"
    for (const quiet of ['dtmf', 'leg_started', 'mute', 'unmute', 'hangup_requested', 'setup_failed', 'transfer_started', 'participant_added', 'dtmf_sent', 'recording_refused']) expect(m(session({}), event(quiet))).toEqual([]);
  });

  it('ended: completed only when answered and normal; missed only for unanswered inbound; everything else failed', () => {
    const m = (s: Partial<CallSessionDoc>) => router.map(session(s), event('ended'))[0]!.type;
    expect(m({ answered_at: new Date(), end_reason: 'normal' })).toBe('call.completed');
    expect(m({ answered_at: new Date(), end_reason: 'runtime_lost' })).toBe('call.failed');
    for (const r of ['no_answer', 'busy', 'canceled', 'rejected'] as const) expect(m({ direction: 'inbound', end_reason: r })).toBe('call.missed');
    expect(m({ direction: 'inbound', end_reason: 'failed' })).toBe('call.failed');
    expect(m({ direction: 'outbound', end_reason: 'no_answer' })).toBe('call.failed');
  });

  it('refused: call.failed, plus channel.limit.reached for capacity and cps limits', () => {
    const r = (reason: string) => router.map(session({}), event('refused', { reason }));
    expect(r('rejected').map((x) => x.type)).toEqual(['call.failed', 'call.rejected']); // 0.9.0: call.rejected in addition
    expect(r('capacity').map((x) => x.type)).toEqual(['call.failed', 'channel.limit.reached']);
    expect(r('capacity')[1]).toMatchObject({ dedupeKey: 's1:limit', extra: { limit: 'capacity' } });
    expect(r('cps_limit')[1]).toMatchObject({ extra: { limit: 'cps' } });
  });
});

describe('ring session events (Phase 9) in the router mapping', () => {
  const router = new CallEventRouter({} as never, {} as never, {} as never);
  const session = { _id: 'sid-1', direction: 'inbound', answered_at: null, end_reason: null, legs: [] } as unknown as CallSessionDoc;
  const ev = (type: string, data: Record<string, string | number | boolean | null>, seq = 3): CallEventDoc => ({ _id: 'e', session_id: 'sid-1', seq, type, leg_id: null, at: new Date(), data });

  it('call.ringing carries the ring object only for a ring session; the 0.6 meaning is unchanged otherwise', () => {
    expect(router.map(session, ev('ringing', {}))).toEqual([{ type: 'call.ringing', dedupeKey: 'sid-1:ringing' }]);
    const [m] = router.map(session, ev('ringing', { ring: true, ringExpiresAt: '2030-01-01T00:00:00.000Z', targetVoiceAccountId: 'va-1' }));
    expect(m).toMatchObject({ type: 'call.ringing', dedupeKey: 'sid-1:ringing', extra: { ring: { mode: 'claim', expiresAt: '2030-01-01T00:00:00.000Z', targetVoiceAccountId: 'va-1', answerPath: '/v1/calls/sid-1/answer' } } });
  });

  it('maps claim, cancel, loss and rejoin events with their own dedupe keys', () => {
    expect(router.map(session, ev('ring_claimed', { voiceAccountId: 'va-1', deviceId: null, joinExpiresAt: 'x' }, 4))).toEqual([
      { type: 'call.claimed', dedupeKey: 'sid-1:claimed:4', extra: { claim: { voiceAccountId: 'va-1', deviceId: null, joinExpiresAt: 'x' } } },
    ]);
    expect(router.map(session, ev('ring_cancelled', { reason: 'answered_elsewhere', voiceAccountId: 'va-1', deviceId: 'd-1', fallback: null }))[0]).toMatchObject({
      type: 'call.ring_cancelled',
      dedupeKey: 'sid-1:ring_cancelled',
      extra: { ring: { reason: 'answered_elsewhere', answeredBy: { voiceAccountId: 'va-1', deviceId: 'd-1' }, fallback: null } },
    });
    expect(router.map(session, ev('ring_cancelled', { reason: 'timeout', fallback: 'sip' }))[0]!.extra).toEqual({ ring: { reason: 'timeout', answeredBy: null, fallback: 'sip' } });
    expect(router.map(session, ev('agent_lost', { cause: 34, reconnectUntil: 'T' }, 9))[0]).toMatchObject({ type: 'call.reconnecting', dedupeKey: 'sid-1:reconnecting:9', extra: { reconnect: { deadline: 'T' } } });
    expect(router.map(session, ev('agent_rejoined', { voiceAccountId: 'va-1', deviceId: null }, 10))[0]).toMatchObject({ type: 'call.reconnected', dedupeKey: 'sid-1:reconnected:10' });
    expect(router.map(session, ev('answered', { claim: true, voiceAccountId: 'va-1', deviceId: null }))[0]).toMatchObject({ type: 'call.answered', extra: { claim: { voiceAccountId: 'va-1' } } });
    expect(router.map(session, ev('answered', {}))).toEqual([{ type: 'call.answered', dedupeKey: 'sid-1:answered' }]);
  });
});
