import type { CallSessionDoc } from '../../src/telephony/call-model';
import { makeHarness, until, OWNER, type Harness } from '../support/call-harness';

// Each harness build runs every migration on a fresh database; under CPU load that alone takes tens of seconds.
const HOOK_MS = 120_000;
const INTERNAL = { context: 'bz-internal', exten: '1002', caller: '1001', args: ['ep', 'bob'] };
type Call = { a: string; sid: string; b: string };

describe('CALL-03: attended transfer and park', () => {
  let h: Harness;
  beforeEach(async () => (h = await makeHarness({ callRuntime: { parkMinSeconds: 1 } })), HOOK_MS);
  afterEach(async () => h?.close());

  const calls = () => h.ctx.calls as unknown as { sessions: Map<string, CallSessionDoc>; reconnecting: Set<string>; parkTimers: Map<string, unknown> };
  const doc = async (sid: string) => (await h.session(sid))!;
  const stateIs = (sid: string, state: string) => until(async () => ((await h.session(sid))?.state === state ? true : null));
  const events = async (sid: string, type?: string) => {
    const all = await h.db.col('call_events').find({ session_id: sid }).sort({ seq: 1 }).toArray();
    return type ? all.filter((e) => e.type === type) : all;
  };
  // The state is saved just before its event is written, so a test that saw the state waits for the event.
  const eventData = async (sid: string, type: string) => {
    const rows = await until(async () => {
      const r = await events(sid, type);
      return r.length ? r : null;
    });
    return rows.map((e) => e.data);
  };
  const main = (c: Call) => h.stub.bridges.get(`bz-${c.sid}`)!;
  const hold = (c: Call) => h.stub.bridges.get(`bz-${c.sid}-hold`);
  const active = async (): Promise<Call> => {
    const c = await h.startCall(INTERNAL);
    await h.connect(c);
    return c;
  };
  /** Bob (the callee) consults Carol about the caller (Alice). Returns the target leg id. */
  const consult = async (c: Call, target = h.ids.carol): Promise<string> => {
    await h.ctx.calls.transferAttended(c.sid, { legId: c.b, targetEndpointId: target }, OWNER);
    return (await doc(c.sid)).consult!.target_leg;
  };
  const consultAnswered = async (c: Call): Promise<string> => {
    const t = await consult(c);
    h.stub.answer(t);
    await until(async () => ((await doc(c.sid)).consult?.answered ? true : null));
    return t;
  };
  const park = async (c: Call, timeoutSeconds = 60) => h.ctx.calls.park(c.sid, { legId: c.b, timeoutSeconds }, OWNER);
  const parkedLeg = async (c: Call): Promise<string> => (await doc(c.sid)).park!.pending_leg!;

  describe('attended transfer', () => {
    it('consult, talk to the target, complete: the held party and the target are connected, the agent leaves, one session throughout', async () => {
      const c = await active();
      const t = await consult(c);
      let d = await doc(c.sid);
      expect(d.state).toBe('transferring');
      expect(d.consult).toMatchObject({ agent_leg: c.b, held_leg: c.a, target_leg: t, target_endpoint: 'carol', answered: false });
      const create = h.stub.requests.filter((r) => r.path === '/channels/create').pop()!;
      expect(create.query).toMatchObject({ endpoint: 'PJSIP/carol', originator: c.b }); // the target sees the agent
      expect(hold(c)!.channels).toEqual([c.a]);
      expect(hold(c)!.moh).toBe(true);
      expect(main(c).channels).toEqual([c.b]);
      expect(h.ctx.calls.channelsSnapshot().total).toBe(1); // the consultation is not a second call
      expect((await h.ctx.calls.active()).sessions[0]!.consultation).toMatchObject({ agentLegId: c.b, targetLegId: t, targetAnswered: false });

      await expect(h.ctx.calls.transferComplete(c.sid, OWNER)).rejects.toMatchObject({ code: 'conflict' }); // not answered yet
      h.stub.answer(t);
      await until(async () => ((await doc(c.sid)).consult?.answered ? true : null));
      expect(main(c).channels.sort()).toEqual([c.b, t].sort());
      expect(h.ctx.calls.channelsSnapshot().total).toBe(1);

      await h.ctx.calls.transferComplete(c.sid, OWNER);
      d = await doc(c.sid);
      expect(d).toMatchObject({ state: 'active', consult: null, _id: c.sid });
      expect(d.legs.find((l) => l.channel_id === t)).toMatchObject({ role: 'callee', state: 'up' });
      expect(d.legs.find((l) => l.channel_id === c.b)).toMatchObject({ state: 'gone', cause_txt: 'transferred' });
      expect(d.legs.find((l) => l.channel_id === c.a)).toMatchObject({ state: 'up', held: false });
      expect(main(c).channels.sort()).toEqual([c.a, t].sort());
      expect(hold(c)).toBeUndefined();
      expect(h.stub.channels.has(c.b)).toBe(false);
      expect(h.ctx.calls.channelsSnapshot().total).toBe(1);

      h.stub.hangup(c.a);
      await stateIs(c.sid, 'completed');
      await h.ctx.calls.idle();
      const types = (await events(c.sid)).map((e) => e.type);
      expect(types.filter((x) => x === 'ended')).toHaveLength(1);
      expect(types.filter((x) => x === 'transfer_done')).toHaveLength(1);
      expect(types.filter((x) => x === 'consult_started')).toHaveLength(1);
      expect(types.filter((x) => x === 'transfer_failed')).toHaveLength(0);
      expect((await eventData(c.sid, 'transfer_done'))[0]).toMatchObject({ attended: true, implicit: false, replaced: c.b });
      expect(await h.db.col('audit_logs').countDocuments({ action: { $in: ['calls.transfer_attended', 'calls.transfer_complete'] } })).toBe(2);
      expect(h.stub.channels.size).toBe(0);
      expect(h.stub.bridges.size).toBe(0);
    });

    it('works on an inbound trunk call and counts the trunk once', async () => {
      const c = await h.startCall({ context: 'bz-in-jio-main', exten: '+911140000001', caller: '+919000000001', args: ['ep', 'bob'] });
      await h.connect(c);
      expect(h.ctx.calls.channelsSnapshot().trunks['jio-main']!.active).toBe(1);
      const t = await consult(c);
      h.stub.answer(t);
      await until(async () => ((await doc(c.sid)).consult?.answered ? true : null));
      expect(h.ctx.calls.channelsSnapshot()).toMatchObject({ total: 1 });
      expect(h.ctx.calls.channelsSnapshot().trunks['jio-main']!.active).toBe(1);
      await h.ctx.calls.transferComplete(c.sid, OWNER);
      expect(h.ctx.calls.channelsSnapshot().trunks['jio-main']!.active).toBe(1);
      expect((await doc(c.sid)).legs.find((l) => l.channel_id === t)!.role).toBe('callee');
    });

    it('cancel after the target answered: the target is dropped and the agent has the party back', async () => {
      const c = await active();
      const t = await consultAnswered(c);
      await h.ctx.calls.transferCancel(c.sid, OWNER);
      const d = await doc(c.sid);
      expect(d).toMatchObject({ state: 'active', consult: null });
      expect(d.legs.find((l) => l.channel_id === t)!.state).toBe('gone');
      expect(h.stub.channels.has(t)).toBe(false);
      expect(main(c).channels.sort()).toEqual([c.a, c.b].sort());
      expect(hold(c)).toBeUndefined();
      expect(await eventData(c.sid, 'transfer_failed')).toEqual([expect.objectContaining({ reason: 'canceled', attended: true })]);
    });

    it('cancel while the target is still ringing', async () => {
      const c = await active();
      const t = await consult(c);
      await h.ctx.calls.transferCancel(c.sid, OWNER);
      expect((await doc(c.sid)).state).toBe('active');
      expect(h.stub.channels.has(t)).toBe(false);
      expect(main(c).channels.sort()).toEqual([c.a, c.b].sort());
    });

    it.each([
      ['busy', (id: string) => h.stub.hangup(id, 17), 'busy'],
      ['no answer', (id: string) => h.stub.hangup(id, 19), 'no_answer'],
      ['rejected', (id: string) => h.stub.hangup(id, 21), 'rejected'],
      ['congestion', (id: string) => h.stub.hangup(id, 34), 'congestion'],
      ['unspecified failure', (id: string) => h.stub.hangup(id, 1), 'failed'],
    ])('target %s while ringing: the call is back to the agent and the party', async (_n, drop, reason) => {
      const c = await active();
      const t = await consult(c);
      drop(t);
      await until(async () => ((await doc(c.sid)).state === 'active' ? true : null));
      const d = await doc(c.sid);
      expect(d.consult).toBeNull();
      expect(main(c).channels.sort()).toEqual([c.a, c.b].sort());
      expect(hold(c)).toBeUndefined();
      expect(await eventData(c.sid, 'transfer_failed')).toEqual([expect.objectContaining({ reason, attended: true })]);
      expect(h.ctx.calls.channelsSnapshot().total).toBe(1);
      // A second consultation can follow.
      const t2 = await consult(c);
      expect(t2).not.toBe(t);
    });

    it('the target hangs up after answering: the agent has the party back', async () => {
      const c = await active();
      const t = await consultAnswered(c);
      h.stub.hangup(t);
      await until(async () => ((await doc(c.sid)).state === 'active' ? true : null));
      expect(main(c).channels.sort()).toEqual([c.a, c.b].sort());
      expect(await eventData(c.sid, 'transfer_failed')).toEqual([expect.objectContaining({ reason: 'target_hangup' })]);
    });

    it('the agent hangs up with the target on the line: the transfer completes', async () => {
      const c = await active();
      const t = await consultAnswered(c);
      h.stub.hangup(c.b);
      await until(async () => ((await doc(c.sid)).state === 'active' ? true : null));
      const d = await doc(c.sid);
      expect(d.consult).toBeNull();
      expect(d.legs.find((l) => l.channel_id === t)!.role).toBe('callee');
      expect(d.legs.find((l) => l.channel_id === c.b)!.cause_txt).toBe('transferred');
      expect(main(c).channels.sort()).toEqual([c.a, t].sort());
      expect(hold(c)).toBeUndefined();
      expect(await eventData(c.sid, 'transfer_done')).toEqual([expect.objectContaining({ attended: true, implicit: true })]);
      // and the call then ends once, in the normal way
      h.stub.hangup(t);
      await stateIs(c.sid, 'completed');
      await h.ctx.calls.idle();
      expect((await events(c.sid, 'ended'))).toHaveLength(1);
    });

    it('the agent hangs up while the target still rings: the call ends, with one final event', async () => {
      const c = await active();
      const t = await consult(c);
      h.stub.hangup(c.b);
      await stateIs(c.sid, 'completed');
      await h.ctx.calls.idle();
      expect(h.stub.channels.has(t)).toBe(false);
      expect(h.stub.channels.has(c.a)).toBe(false);
      expect(h.stub.bridges.size).toBe(0);
      expect(await events(c.sid, 'ended')).toHaveLength(1);
      expect(await eventData(c.sid, 'transfer_failed')).toEqual([expect.objectContaining({ reason: 'call_ended' })]);
      expect(h.ctx.calls.channelsSnapshot().total).toBe(0);
    });

    it('the party hangs up while on hold: everything is cleaned up, one final event', async () => {
      const c = await active();
      const t = await consultAnswered(c);
      h.stub.hangup(c.a);
      await stateIs(c.sid, 'completed');
      await h.ctx.calls.idle();
      expect(h.stub.channels.has(t)).toBe(false);
      expect(h.stub.channels.has(c.b)).toBe(false);
      expect(h.stub.bridges.size).toBe(0);
      const d = await doc(c.sid);
      expect(d).toMatchObject({ end_reason: 'normal', consult: null });
      expect(await events(c.sid, 'ended')).toHaveLength(1);
      expect(await eventData(c.sid, 'transfer_failed')).toEqual([expect.objectContaining({ reason: 'call_ended' })]);
      await expect(h.ctx.calls.transferComplete(c.sid, OWNER)).rejects.toMatchObject({ code: 'call_state_changed' });
      expect(h.ctx.calls.channelsSnapshot().total).toBe(0);
    });

    it('a call-wide hang-up during the consultation ends the call once', async () => {
      const c = await active();
      await consultAnswered(c);
      await h.ctx.calls.hangup(c.sid, {}, OWNER);
      await stateIs(c.sid, 'completed');
      await h.ctx.calls.idle();
      expect(h.stub.channels.size).toBe(0);
      expect(h.stub.bridges.size).toBe(0);
      expect(await events(c.sid, 'ended')).toHaveLength(1);
    });

    it('complete twice at the same time: one succeeds, the other is refused, one transfer_done', async () => {
      const c = await active();
      await consultAnswered(c);
      const r = await Promise.allSettled([h.ctx.calls.transferComplete(c.sid, OWNER), h.ctx.calls.transferComplete(c.sid, OWNER)]);
      expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      const bad = r.find((x) => x.status === 'rejected') as PromiseRejectedResult;
      expect(bad.reason).toMatchObject({ code: 'call_state_changed' });
      await h.ctx.calls.idle();
      expect(await events(c.sid, 'transfer_done')).toHaveLength(1);
      expect((await doc(c.sid)).state).toBe('active');
    });

    it('complete racing cancel: exactly one wins and the call is consistent either way', async () => {
      for (const order of ['complete-first', 'cancel-first'] as const) {
        const c = await active();
        const t = await consultAnswered(c);
        const run = order === 'complete-first' ? [h.ctx.calls.transferComplete(c.sid, OWNER), h.ctx.calls.transferCancel(c.sid, OWNER)] : [h.ctx.calls.transferCancel(c.sid, OWNER), h.ctx.calls.transferComplete(c.sid, OWNER)];
        const r = await Promise.allSettled(run);
        expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
        expect((r.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'call_state_changed' });
        await h.ctx.calls.idle();
        const done = await events(c.sid, 'transfer_done');
        const failed = await events(c.sid, 'transfer_failed');
        expect(done.length + failed.length).toBe(1);
        const d = await doc(c.sid);
        expect(d.state).toBe('active');
        expect(d.consult).toBeNull();
        if (order === 'complete-first') {
          expect(done).toHaveLength(1);
          expect(main(c).channels.sort()).toEqual([c.a, t].sort());
        } else {
          expect(failed).toHaveLength(1);
          expect(main(c).channels.sort()).toEqual([c.a, c.b].sort());
          expect(h.stub.channels.has(t)).toBe(false);
        }
        await h.ctx.calls.hangup(c.sid, {}, OWNER);
        await stateIs(c.sid, 'completed');
      }
    });

    it('a failed complete (ARI refuses) leaves the consultation open and can be retried', async () => {
      const c = await active();
      const t = await consultAnswered(c);
      h.stub.failNext(/POST \/bridges\/bz-.*-hold\/removeChannel/, 404);
      await expect(h.ctx.calls.transferComplete(c.sid, OWNER)).rejects.toMatchObject({ code: 'call_state_changed' });
      expect((await doc(c.sid)).consult).not.toBeNull();
      expect(hold(c)!.channels).toEqual([c.a]); // still on hold, not lost
      await h.ctx.calls.transferComplete(c.sid, OWNER);
      expect(main(c).channels.sort()).toEqual([c.a, t].sort());
    });

    it('refuses what it cannot do: modes, hold, conference, parked, reconnecting, leg and target rules', async () => {
      const c = await active();
      const sess = calls().sessions.get(c.sid)!;
      // IVR, AI and translation own the call
      for (const mode of ['ivr', 'ai_agent', 'translation'] as const) {
        sess.mode = mode;
        await expect(h.ctx.calls.transferAttended(c.sid, { legId: c.b, targetEndpointId: h.ids.carol }, OWNER)).rejects.toMatchObject({ code: 'mode_conflict' });
        await expect(h.ctx.calls.park(c.sid, { legId: c.b, timeoutSeconds: 5 }, OWNER)).rejects.toMatchObject({ code: 'mode_conflict' });
      }
      sess.mode = 'human';
      // a ring-offer reconnect in progress
      calls().reconnecting.add(c.sid);
      await expect(h.ctx.calls.transferAttended(c.sid, { legId: c.b, targetEndpointId: h.ids.carol }, OWNER)).rejects.toMatchObject({ code: 'call_state_changed' });
      calls().reconnecting.delete(c.sid);
      // validation
      await expect(h.ctx.calls.transferAttended(c.sid, { legId: 'nope', targetEndpointId: h.ids.carol }, OWNER)).rejects.toMatchObject({ code: 'not_found' });
      await expect(h.ctx.calls.transferAttended(c.sid, { legId: c.b, targetEndpointId: '99999999-9999-4999-8999-999999999999' }, OWNER)).rejects.toMatchObject({ code: 'not_found' });
      await expect(h.ctx.calls.transferAttended(c.sid, { legId: c.b, targetEndpointId: h.ids.alice }, OWNER)).rejects.toMatchObject({ code: 'validation_failed' }); // already on the call
      await expect(h.ctx.calls.transferAttended(c.sid, { legId: c.b, targetEndpointId: h.ids.bob }, OWNER)).rejects.toMatchObject({ code: 'validation_failed' });
      h.stub.offline.add('carol');
      await expect(h.ctx.calls.transferAttended(c.sid, { legId: c.b, targetEndpointId: h.ids.carol }, OWNER)).rejects.toMatchObject({ code: 'endpoint_offline' });
      h.stub.offline.delete('carol');
      expect((await doc(c.sid)).state).toBe('active'); // nothing was changed by the refusals
      expect(hold(c)).toBeUndefined();
      // nothing to complete or cancel
      await expect(h.ctx.calls.transferComplete(c.sid, OWNER)).rejects.toMatchObject({ code: 'call_state_changed' });
      await expect(h.ctx.calls.transferCancel(c.sid, OWNER)).rejects.toMatchObject({ code: 'call_state_changed' });
      // on hold
      await h.ctx.calls.hold(c.sid, c.a, true, OWNER);
      await expect(h.ctx.calls.transferAttended(c.sid, { legId: c.b, targetEndpointId: h.ids.carol }, OWNER)).rejects.toMatchObject({ code: 'call_state_changed' });
      await h.ctx.calls.hold(c.sid, c.a, false, OWNER);
      // a conference (merge)
      const c2 = await h.startCall({ context: 'bz-internal', exten: '1003', caller: '1002', args: ['ep', 'carol'] });
      await h.connect(c2);
      await h.ctx.calls.merge(c.sid, c2.sid, OWNER);
      await expect(h.ctx.calls.transferAttended(c.sid, { legId: c.b, targetEndpointId: h.ids.carol }, OWNER)).rejects.toMatchObject({ code: 'call_state_changed' });
    });

    it('while consulting, hold, blind transfer, merge, participants and park are refused', async () => {
      const c = await active();
      const c2 = await h.startCall({ context: 'bz-internal', exten: '1003', caller: '1002', args: ['ep', 'carol'] });
      await h.connect(c2);
      await consultAnswered(c);
      await expect(h.ctx.calls.hold(c.sid, c.b, true, OWNER)).rejects.toMatchObject({ code: 'conflict' });
      await expect(h.ctx.calls.transfer(c.sid, { legId: c.b, targetEndpointId: h.ids.carol }, OWNER)).rejects.toMatchObject({ code: 'conflict' });
      await expect(h.ctx.calls.addParticipant(c.sid, h.ids.carol, OWNER)).rejects.toMatchObject({ code: 'conflict' });
      await expect(h.ctx.calls.merge(c.sid, c2.sid, OWNER)).rejects.toMatchObject({ code: 'conflict' });
      await expect(h.ctx.calls.merge(c2.sid, c.sid, OWNER)).rejects.toMatchObject({ code: 'conflict' });
      await expect(h.ctx.calls.park(c.sid, { legId: c.b, timeoutSeconds: 5 }, OWNER)).rejects.toMatchObject({ code: 'conflict' });
      await expect(h.ctx.calls.transferAttended(c.sid, { legId: c.b, targetEndpointId: h.ids.carol }, OWNER)).rejects.toMatchObject({ code: 'conflict' });
      expect((await doc(c.sid)).state).toBe('transferring');
    });

    it('API restart in the middle of a consultation: it survives and can be completed', async () => {
      const c = await active();
      const t = await consult(c);
      await h.ctx.calls.stop();
      h.ctx.calls.start();
      await h.ctx.calls.waitConnected();
      await h.ctx.calls.idle();
      let d = await doc(c.sid);
      expect(d).toMatchObject({ state: 'transferring' });
      expect(d.consult).toMatchObject({ target_leg: t, answered: false });
      h.stub.answer(t);
      await until(async () => ((await doc(c.sid)).consult?.answered ? true : null));
      await h.ctx.calls.stop();
      h.ctx.calls.start();
      await h.ctx.calls.waitConnected();
      await h.ctx.calls.idle();
      await h.ctx.calls.transferComplete(c.sid, OWNER);
      d = await doc(c.sid);
      expect(d.state).toBe('active');
      expect(main(c).channels.sort()).toEqual([c.a, t].sort());
    });

    it('API restart: a target that answered while the runtime was away is picked up', async () => {
      const c = await active();
      const t = await consult(c);
      await h.ctx.calls.stop();
      h.stub.answer(t);
      h.ctx.calls.start();
      await h.ctx.calls.waitConnected();
      await until(async () => ((await doc(c.sid)).consult?.answered ? true : null));
      expect(main(c).channels.sort()).toEqual([c.b, t].sort());
    });

    it('API restart: a target that left while the runtime was away returns the party to the agent', async () => {
      const c = await active();
      const t = await consult(c);
      await h.ctx.calls.stop();
      h.stub.hangup(t, 17);
      h.ctx.calls.start();
      await h.ctx.calls.waitConnected();
      await h.ctx.calls.idle();
      const d = await doc(c.sid);
      expect(d).toMatchObject({ state: 'active', consult: null });
      expect(main(c).channels.sort()).toEqual([c.a, c.b].sort());
      expect(await events(c.sid, 'transfer_failed')).toHaveLength(1);
    });

    it('API restart: an agent that left while the runtime was away completes the transfer to the answered target', async () => {
      const c = await active();
      const t = await consultAnswered(c);
      await h.ctx.calls.stop();
      h.stub.hangup(c.b);
      h.ctx.calls.start();
      await h.ctx.calls.waitConnected();
      await h.ctx.calls.idle();
      const d = await doc(c.sid);
      expect(d).toMatchObject({ state: 'active', consult: null });
      expect(main(c).channels.sort()).toEqual([c.a, t].sort());
    });
  });

  describe('park and retrieve', () => {
    it('park: the party waits on hold music, the parking phone leaves, the call still counts once; retrieve connects an internal endpoint', async () => {
      const c = await active();
      await park(c, 60);
      let d = await doc(c.sid);
      expect(d.state).toBe('held');
      expect(d.park).toMatchObject({ parker_leg: c.b, parker_role: 'callee', parker_endpoint: 'bob', held_leg: c.a, pending_leg: null });
      expect(d.legs.find((l) => l.channel_id === c.b)).toMatchObject({ state: 'gone', cause_txt: 'parked' });
      expect(h.stub.channels.has(c.b)).toBe(false);
      expect(hold(c)!.channels).toEqual([c.a]);
      expect(hold(c)!.moh).toBe(true);
      expect(h.ctx.calls.channelsSnapshot().total).toBe(1);
      expect((await h.ctx.calls.parked()).parked.map((s) => s.id)).toEqual([c.sid]);
      expect((await h.ctx.calls.parked()).parked[0]!.park).toMatchObject({ parkerEndpoint: 'bob', heldLegId: c.a, retrieving: null });
      expect((await h.ctx.calls.active()).sessions[0]!.park).not.toBeNull();
      // the owner cannot take the party off hold, merge or transfer it while parked
      await expect(h.ctx.calls.hold(c.sid, c.a, false, OWNER)).rejects.toMatchObject({ code: 'conflict' });
      await expect(h.ctx.calls.transfer(c.sid, { legId: c.a, targetEndpointId: h.ids.carol }, OWNER)).rejects.toMatchObject({ code: 'conflict' });
      await expect(h.ctx.calls.park(c.sid, { legId: c.a, timeoutSeconds: 5 }, OWNER)).rejects.toMatchObject({ code: 'conflict' });

      await h.ctx.calls.retrieve(c.sid, { targetEndpointId: h.ids.carol }, OWNER);
      d = await doc(c.sid);
      const rl = d.park!.pending_leg!;
      expect(h.stub.requests.filter((r) => r.path === '/channels/create').pop()!.query).toMatchObject({ endpoint: 'PJSIP/carol', originator: c.a });
      await expect(h.ctx.calls.retrieve(c.sid, { targetEndpointId: h.ids.bob }, OWNER)).rejects.toMatchObject({ code: 'conflict' }); // one at a time
      expect((await h.ctx.calls.parked()).parked[0]!.park!.retrieving).toEqual({ legId: rl, kind: 'retrieve' });
      h.stub.answer(rl);
      await until(async () => ((await doc(c.sid)).park === null ? true : null));
      d = await doc(c.sid);
      expect(d.state).toBe('active');
      expect(d.legs.find((l) => l.channel_id === rl)).toMatchObject({ role: 'callee', state: 'up' });
      expect(d.legs.find((l) => l.channel_id === c.a)).toMatchObject({ state: 'up', held: false });
      expect(main(c).channels.sort()).toEqual([c.a, rl].sort());
      expect(hold(c)).toBeUndefined();
      expect(calls().parkTimers.size).toBe(0);
      expect((await h.ctx.calls.parked()).parked).toEqual([]);
      expect((await eventData(c.sid, 'park_retrieved'))[0]).toMatchObject({ endpoint: 'carol', ringback: false });
      h.stub.hangup(c.a);
      await stateIs(c.sid, 'completed');
      await h.ctx.calls.idle();
      expect(await events(c.sid, 'ended')).toHaveLength(1);
      expect(h.ctx.calls.channelsSnapshot().total).toBe(0);
    });

    it('a retrieval that is not answered leaves the call parked, and it can be retrieved again', async () => {
      const c = await active();
      await park(c);
      await h.ctx.calls.retrieve(c.sid, { targetEndpointId: h.ids.carol }, OWNER);
      h.stub.hangup(await parkedLeg(c), 17);
      await until(async () => ((await doc(c.sid)).park?.pending_leg === null ? true : null));
      expect((await doc(c.sid)).state).toBe('held');
      expect(hold(c)!.channels).toEqual([c.a]);
      expect((await events(c.sid, 'park_retrieve_failed'))).toHaveLength(1);
      await h.ctx.calls.retrieve(c.sid, { targetEndpointId: h.ids.carol }, OWNER);
      h.stub.answer(await parkedLeg(c));
      await until(async () => ((await doc(c.sid)).park === null ? true : null));
      expect((await doc(c.sid)).state).toBe('active');
    });

    it('the person who retrieves takes the place of the parker, also when the parker was the calling side', async () => {
      const c = await active();
      await h.ctx.calls.park(c.sid, { legId: c.a, timeoutSeconds: 60 }, OWNER); // alice (the calling leg, known by her extension) parks bob
      const d = await doc(c.sid);
      expect(d.park).toMatchObject({ parker_leg: c.a, parker_role: 'caller', parker_endpoint: 'alice', held_leg: c.b });
      await h.ctx.calls.retrieve(c.sid, { targetEndpointId: h.ids.carol }, OWNER);
      h.stub.answer(await parkedLeg(c));
      await until(async () => ((await doc(c.sid)).park === null ? true : null));
      expect((await doc(c.sid)).legs.filter((l) => l.state === 'up').map((l) => l.role).sort()).toEqual(['callee', 'caller']);
    });

    it('the time is up: the parking phone is rung back and takes the call again', async () => {
      const c = await active();
      await park(c, 1);
      const ring = await until(async () => (await doc(c.sid)).park?.pending_leg ?? null);
      expect(h.stub.requests.filter((r) => r.path === '/channels/create').pop()!.query).toMatchObject({ endpoint: 'PJSIP/bob', originator: c.a });
      expect((await doc(c.sid)).park!.pending_kind).toBe('ringback');
      expect((await eventData(c.sid, 'park_timeout'))[0]).toMatchObject({ action: 'ringback', endpoint: 'bob' });
      await expect(h.ctx.calls.retrieve(c.sid, { targetEndpointId: h.ids.carol }, OWNER)).rejects.toMatchObject({ code: 'conflict' });
      h.stub.answer(ring);
      await until(async () => ((await doc(c.sid)).park === null ? true : null));
      const d = await doc(c.sid);
      expect(d.state).toBe('active');
      expect(d.legs.find((l) => l.channel_id === ring)!.role).toBe('callee');
      expect(main(c).channels.sort()).toEqual([c.a, ring].sort());
      expect((await eventData(c.sid, 'park_retrieved'))[0]).toMatchObject({ ringback: true });
    });

    it('the time is up and nobody answers the ring-back: the call ends with park_timeout, once', async () => {
      const c = await active();
      await park(c, 1);
      const ring = await until(async () => (await doc(c.sid)).park?.pending_leg ?? null);
      h.stub.hangup(ring, 19);
      await stateIs(c.sid, 'completed');
      await h.ctx.calls.idle();
      const d = await doc(c.sid);
      expect(d).toMatchObject({ end_reason: 'park_timeout', park: null });
      expect(d.hangup_text).toMatch(/not retrieved|ring-back/);
      expect(h.stub.channels.size).toBe(0);
      expect(h.stub.bridges.size).toBe(0);
      expect(await events(c.sid, 'ended')).toEqual([expect.objectContaining({ data: expect.objectContaining({ reason: 'park_timeout' }) })]);
      expect(h.ctx.calls.channelsSnapshot().total).toBe(0);
      expect(calls().parkTimers.size).toBe(0);
    });

    it('the time is up and the parking phone is offline: the call ends at once with park_timeout', async () => {
      const c = await active();
      await park(c, 1);
      h.stub.offline.add('bob');
      await stateIs(c.sid, 'completed');
      await h.ctx.calls.idle();
      const d = await doc(c.sid);
      expect(d.end_reason).toBe('park_timeout');
      await until(() => (h.stub.channels.size === 0 ? true : null));
      expect(await eventData(c.sid, 'park_timeout')).toEqual([expect.objectContaining({ action: 'end' })]);
    });

    it('a retrieval still ringing when the time is up decides: it is not raced by a ring-back, and when it fails the parker is rung back', async () => {
      const c = await active();
      await park(c, 5);
      await h.ctx.calls.retrieve(c.sid, { targetEndpointId: h.ids.carol }, OWNER);
      const rl = await parkedLeg(c);
      const expires = (await doc(c.sid)).park!.expires_at.getTime();
      await until(() => (Date.now() > expires + 300 ? true : null), 20_000); // the park time passes while carol's phone rings
      await h.ctx.calls.idle();
      expect((await doc(c.sid)).park!.pending_leg).toBe(rl); // no ring-back in parallel
      expect(h.stub.requests.filter((r) => r.path === '/channels/create' && r.query.endpoint === 'PJSIP/bob')).toHaveLength(1); // only the original call's leg to bob
      h.stub.hangup(rl, 19);
      const ring = await until(async () => {
        const p = (await doc(c.sid)).park;
        return p?.pending_kind === 'ringback' ? p.pending_leg : null;
      });
      expect(ring).not.toBe(rl);
    });

    it('the parked party hangs up: the call ends normally and the timer is gone', async () => {
      const c = await active();
      await park(c, 60);
      expect(calls().parkTimers.size).toBe(1);
      h.stub.hangup(c.a);
      await stateIs(c.sid, 'completed');
      await h.ctx.calls.idle();
      expect(await doc(c.sid)).toMatchObject({ end_reason: 'normal', park: null });
      expect(calls().parkTimers.size).toBe(0);
      expect(h.stub.bridges.size).toBe(0);
      expect(await events(c.sid, 'ended')).toHaveLength(1);
      await expect(h.ctx.calls.retrieve(c.sid, { targetEndpointId: h.ids.carol }, OWNER)).rejects.toMatchObject({ code: 'call_state_changed' });
    });

    it('an owner hang-up of a parked call ends it once', async () => {
      const c = await active();
      await park(c, 60);
      await h.ctx.calls.hangup(c.sid, {}, OWNER);
      await stateIs(c.sid, 'completed');
      await h.ctx.calls.idle();
      expect(await events(c.sid, 'ended')).toHaveLength(1);
      expect(h.stub.channels.size).toBe(0);
    });

    it('survives an API restart: still parked, the timer is re-armed, and retrieval works', async () => {
      const c = await active();
      await park(c, 15);
      await h.ctx.calls.stop();
      expect(calls().parkTimers.size).toBe(0);
      h.ctx.calls.start();
      await h.ctx.calls.waitConnected();
      await h.ctx.calls.idle();
      expect(calls().parkTimers.size).toBe(1);
      expect((await h.ctx.calls.parked()).parked.map((s) => s.id)).toEqual([c.sid]);
      expect(hold(c)!.channels).toEqual([c.a]);
      // the time passes after the restart: the parker is rung back
      await until(async () => ((await doc(c.sid)).park?.pending_kind === 'ringback' ? true : null), 40_000);
      h.stub.answer((await doc(c.sid)).park!.pending_leg!);
      await until(async () => ((await doc(c.sid)).park === null ? true : null));
      expect((await doc(c.sid)).state).toBe('active');
    });

    it('survives an API restart: a retrieval that was ringing and answered meanwhile is completed', async () => {
      const c = await active();
      await park(c, 60);
      await h.ctx.calls.retrieve(c.sid, { targetEndpointId: h.ids.carol }, OWNER);
      const rl = await parkedLeg(c);
      await h.ctx.calls.stop();
      h.stub.answer(rl);
      h.ctx.calls.start();
      await h.ctx.calls.waitConnected();
      await until(async () => ((await doc(c.sid)).park === null ? true : null));
      expect(main(c).channels.sort()).toEqual([c.a, rl].sort());
    });

    it('survives an API restart: the time ran out while the runtime was away', async () => {
      const c = await active();
      await park(c, 1);
      await h.ctx.calls.stop();
      await new Promise((r) => setTimeout(r, 1200));
      h.ctx.calls.start();
      await h.ctx.calls.waitConnected();
      await until(async () => (await doc(c.sid)).park?.pending_kind === 'ringback' ? true : null);
    });

    it('refuses what it cannot do: bad leg, trunk leg, hold, unknown time, not parked', async () => {
      const c = await active();
      await expect(h.ctx.calls.park(c.sid, { legId: c.b, timeoutSeconds: 0 }, OWNER)).rejects.toMatchObject({ code: 'validation_failed' }); // below the minimum
      await expect(h.ctx.calls.park(c.sid, { legId: c.b, timeoutSeconds: 99_999 }, OWNER)).rejects.toMatchObject({ code: 'validation_failed' });
      await expect(h.ctx.calls.park(c.sid, { legId: 'nope', timeoutSeconds: 5 }, OWNER)).rejects.toMatchObject({ code: 'not_found' });
      await expect(h.ctx.calls.retrieve(c.sid, { targetEndpointId: h.ids.carol }, OWNER)).rejects.toMatchObject({ code: 'call_state_changed' });
      await h.ctx.calls.hold(c.sid, c.a, true, OWNER);
      await expect(h.ctx.calls.park(c.sid, { legId: c.b, timeoutSeconds: 5 }, OWNER)).rejects.toMatchObject({ code: 'call_state_changed' });
      await h.ctx.calls.hold(c.sid, c.a, false, OWNER);
      expect((await doc(c.sid)).state).toBe('active');
      const t = await h.startCall({ context: 'bz-in-jio-main', exten: '+911140000001', caller: '+919000000001', args: ['ep', 'bob'] });
      await h.connect(t);
      await expect(h.ctx.calls.park(t.sid, { legId: t.a, timeoutSeconds: 5 }, OWNER)).rejects.toMatchObject({ code: 'validation_failed' }); // the trunk side cannot park
      // retrieve to an offline or unknown endpoint is refused and the call stays parked
      await park(c, 60);
      h.stub.offline.add('carol');
      await expect(h.ctx.calls.retrieve(c.sid, { targetEndpointId: h.ids.carol }, OWNER)).rejects.toMatchObject({ code: 'endpoint_offline' });
      expect((await doc(c.sid)).park!.pending_leg).toBeNull();
      expect(hold(c)!.channels).toEqual([c.a]);
    });

    it('a park that cannot move the party leaves the call as it was', async () => {
      const c = await active();
      h.stub.failNext(/POST \/bridges\/bz-.*-hold\/addChannel/, 404);
      await expect(park(c)).rejects.toMatchObject({ code: 'call_state_changed' });
      const d = await doc(c.sid);
      expect(d.park ?? null).toBeNull();
      expect(d.legs.find((l) => l.channel_id === c.b)!.state).toBe('up');
      expect(main(c).channels.sort()).toEqual([c.a, c.b].sort());
    });
  });
});
