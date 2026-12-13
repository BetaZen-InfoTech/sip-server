import type { CallSessionDoc } from '../../src/telephony/call-model';
import { OWNER_SCOPE } from '../../src/voice/ivr.service';
import { makeHarness, until, OWNER, type Harness } from '../support/call-harness';
import { publishedFlow, VOICE_ACTOR } from '../support/voice-fixtures';

const DID = '+911140000001';

describe('call runtime: Phase 10 hooks', () => {
  let h: Harness;
  let flowId: string;
  beforeEach(async () => {
    h = await makeHarness();
    flowId = (await publishedFlow(h.ctx)).id;
  });
  afterEach(async () => h.close());
  const spec = (target: object) => ({ target, controller: { kind: 'ivr' as const, flowId }, actor: VOICE_ACTOR }) as never;
  const toEndpoint = (id: string) => spec({ kind: 'endpoint', endpointId: id });
  const external = (dest: string, via = h.ids.alice) => spec({ kind: 'external', viaEndpointId: via, destination: dest });
  const doc = async (sid: string) => (await h.session(sid))!;
  const playingOn = (c: string) => [...h.stub.playbacks.values()].find((p) => p.state === 'playing' && p.channelId === c);

  describe('originateManaged', () => {
    it('rings an owner endpoint, answers via StasisStart(auto) and starts the controller', async () => {
      const r = await h.ctx.calls.originateManaged(toEndpoint(h.ids.bob));
      const req = h.stub.requests.find((x) => x.method === 'POST' && x.path === '/channels')!;
      expect(req.query).toMatchObject({ endpoint: 'PJSIP/bob', app: 'bz-calls', appArgs: `auto,${r.sessionId}`, channelId: r.channelId });
      expect(await doc(r.sessionId)).toMatchObject({ state: 'routing', controller: 'voice' });
      h.stub.answer(r.channelId);
      await until(() => playingOn(r.channelId));
      expect(await doc(r.sessionId)).toMatchObject({ state: 'active', mode: 'ivr', direction: 'internal' });
      expect(h.stub.bridges.get(`bz-${r.sessionId}`)!.channels).toEqual([r.channelId]);
      expect(await h.db.col('audit_logs').countDocuments({ action: 'calls.originate_managed' })).toBe(1);
    });

    it('no answer ends the call cleanly without starting the controller', async () => {
      const r = await h.ctx.calls.originateManaged(toEndpoint(h.ids.bob));
      h.stub.hangup(r.channelId, 19);
      await until(async () => ['failed', 'missed', 'completed'].includes((await doc(r.sessionId)).state));
      expect([...h.stub.playbacks.values()]).toHaveLength(0);
      await h.ctx.calls.idle();
      expect(h.stub.bridges.size).toBe(0);
      expect((await h.ctx.calls.active()).sessions).toHaveLength(0);
    });

    it('refuses an offline endpoint and an endpoint that belongs to an application', async () => {
      h.stub.offline.add('bob');
      await expect(h.ctx.calls.originateManaged(toEndpoint(h.ids.bob))).rejects.toMatchObject({ code: 'endpoint_offline' });
      await h.db.col('sip_endpoints').updateOne({ _id: h.ids.carol as never }, { $set: { app_id: 'some-app' } });
      await expect(h.ctx.calls.originateManaged(toEndpoint(h.ids.carol))).rejects.toMatchObject({ code: 'validation_failed' });
    });

    it('external: same refusal rules as an outbound call placed by an endpoint', async () => {
      // Allowed: rung through the trunk with the endpoint's caller ID.
      const ok = await h.ctx.calls.originateManaged(external('+919876543210'));
      const req = h.stub.requests.filter((x) => x.method === 'POST' && x.path === '/channels').pop()!;
      expect(req.query.endpoint).toBe('PJSIP/+919876543210@trunk-jio-main');
      expect(req.body).toEqual({ variables: { 'CALLERID(num)': '+911140000001', 'CALLERID(name)': '' } });
      expect(await doc(ok.sessionId)).toMatchObject({ direction: 'outbound', trunk_name: 'jio-main' });
      await h.ctx.calls.hangup(ok.sessionId, {}, OWNER);
      await until(async () => (await doc(ok.sessionId)).state !== 'routing' && (await doc(ok.sessionId)).state !== 'ringing');
      // The refusal table of the Phase 7 outbound path (see 'call runtime: outbound safety').
      await expect(h.ctx.calls.originateManaged(external('+14155550123'))).rejects.toMatchObject({ code: 'validation_failed' }); // prefix
      await expect(h.ctx.calls.originateManaged(external('9876543210'))).rejects.toMatchObject({ code: 'validation_failed' }); // not E.164
      await expect(h.ctx.calls.originateManaged(external('+919876543210', h.ids.carol))).rejects.toMatchObject({ code: 'validation_failed' }); // no outbound trunk
      await h.ctx.calls.setOutboundBlocked(true, OWNER);
      await expect(h.ctx.calls.originateManaged(external('+919876543210'))).rejects.toMatchObject({ code: 'outbound_blocked' }); // kill switch
      await h.ctx.calls.setOutboundBlocked(false, OWNER);
    });

    it('external: CPS, total and trunk limits', async () => {
      // Phase 13: lift the per-endpoint fraud rate so the trunk CPS and total limits are what is tested.
      const fp = await h.ctx.fraud.policy();
      await h.ctx.fraud.updatePolicy({ ...fp, endpointDefaults: { cps: 100, maxConcurrent: 1000 } }, 'owner-1');
      await h.ctx.calls.updateSettings({ cpsPerTrunk: 1 }, OWNER);
      await h.ctx.calls.originateManaged(external('+919876543210'));
      await expect(h.ctx.calls.originateManaged(external('+919876543211'))).rejects.toMatchObject({ code: 'conflict' });
      await h.ctx.calls.updateSettings({ cpsPerTrunk: 10, maxActiveCalls: 1 }, OWNER);
      await expect(h.ctx.calls.originateManaged(external('+919876543212'))).rejects.toMatchObject({ code: 'conflict' });
    });

    it('a rejected origination leaves no reservation behind', async () => {
      await h.ctx.calls.updateSettings({ maxActiveCalls: 1 }, OWNER);
      await expect(h.ctx.calls.originateManaged(external('+14155550123'))).rejects.toBeDefined();
      await h.ctx.calls.originateManaged(external('+919876543210')); // the single slot is still free
    });
  });

  describe('managed legs and channel accounting', () => {
    const trunkFlow = () =>
      publishedFlow(h.ctx, {
        graph: (g) => ({ ...g, entry: 'main', fallback: 'bye', nodes: { main: { type: 'transfer', target: { kind: 'external', trunkId: h.ids.trunk, number: '+919876543210', callerDid: DID }, ringTimeoutSec: 30, onFailure: 'bye' }, bye: { type: 'hangup' } } }),
      });

    it('activeOnTrunk counts the carrier leg of an IVR transfer', async () => {
      await h.ctx.sip.updateTrunk(h.ids.trunk, { maxChannels: 2 }, OWNER);
      const f = await trunkFlow();
      await h.ctx.voice.didRoutes.set(DID, OWNER_SCOPE, { kind: 'ivr', flowId: f.id }, VOICE_ACTOR);
      const a = h.stub.inbound({ context: 'bz-in-jio-main', exten: DID, args: ['ep', 'bob'], caller: '+919000000001', id: 'a-trunk1' });
      // The inbound call takes one channel of the trunk and the carrier leg of the transfer the second one.
      const first = await until(() => h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a }));
      await until(() => [...h.stub.channels.keys()].some((id) => id.startsWith(`bz-${first._id}-b`)));
      // The trunk is full only because the managed carrier leg counts: a further outbound call is refused.
      await expect(h.ctx.calls.originateManaged(external('+919876543211'))).rejects.toMatchObject({ code: 'conflict' });
    });

    it('hold, transfer, merge and add-participant answer mode_conflict while a controller runs the call', async () => {
      await h.ctx.voice.didRoutes.set(DID, OWNER_SCOPE, { kind: 'ivr', flowId }, VOICE_ACTOR);
      const a = h.stub.inbound({ context: 'bz-in-jio-main', exten: DID, args: ['ep', 'bob'], caller: '+919000000001', id: 'a-mode1' });
      const sid = (await until(() => h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a })))._id;
      await until(async () => (await doc(sid)).mode === 'ivr');
      const leg = (await doc(sid)).legs[0]!.channel_id;
      await expect(h.ctx.calls.hold(sid, leg, true, 'owner-1')).rejects.toMatchObject({ code: 'mode_conflict' });
      await expect(h.ctx.calls.transfer(sid, { legId: leg, targetEndpointId: h.ids.carol }, 'owner-1')).rejects.toMatchObject({ code: 'mode_conflict' });
      await expect(h.ctx.calls.addParticipant(sid, h.ids.carol, 'owner-1')).rejects.toMatchObject({ code: 'mode_conflict' });
      const other = await h.startCall({ context: 'bz-internal', exten: '1003', caller: '1001', args: ['ep', 'carol'] });
      await expect(h.ctx.calls.merge(sid, other.sid, 'owner-1')).rejects.toMatchObject({ code: 'mode_conflict' });
      expect((await h.ctx.calls.active()).sessions.find((s) => s.id === sid)).toMatchObject({ mode: 'ivr' });
    });
  });

  describe('auxiliary channels and bridges', () => {
    beforeEach(() => {
      let n = 0;
      h.stub.addRoute((r) => {
        if (r.method !== 'POST' || r.path !== '/channels/externalMedia') return null;
        const id = r.query.channelId!;
        h.stub.channels.set(id, { id, name: `UnicastRTP/127.0.0.1:${++n}`, state: 'Up', caller: { name: '', number: '' }, connected: { name: '', number: '' }, dialplan: { context: '', exten: '', priority: 1, app_name: 'Stasis', app_data: '' }, creationtime: new Date().toISOString(), inStasis: true, appArgs: [], muted: false });
        return { status: 200, body: { id, name: `UnicastRTP/127.0.0.1:${n}`, state: 'Up', caller: { name: '', number: '' }, connected: { name: '', number: '' }, dialplan: { context: '', exten: '', priority: 1 }, channelvars: { UNICASTRTP_LOCAL_ADDRESS: '127.0.0.1', UNICASTRTP_LOCAL_PORT: '14000' } } };
      });
    });

    it('external media and aux bridges are recorded on the session and cleaned up when the call ends', async () => {
      await h.ctx.voice.didRoutes.set(DID, OWNER_SCOPE, { kind: 'ivr', flowId }, VOICE_ACTOR);
      const a = h.stub.inbound({ context: 'bz-in-jio-main', exten: DID, args: ['ep', 'bob'], caller: '+919000000001', id: 'a-aux1' });
      const sid = (await until(() => h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a })))._id;
      await until(() => playingOn(a));
      const { chan, bridge } = await h.ctx.calls.withManagedCall(sid, async (c) => {
        const m = await c.externalMedia({ host: '127.0.0.1', port: 14002, format: 'slin16' });
        const b = await c.auxBridge('ai');
        return { chan: m, bridge: b };
      });
      expect(chan).toMatchObject({ asteriskAddress: '127.0.0.1', asteriskPort: 14000 });
      expect(chan.channelId).toMatch(new RegExp(`^bz-${sid}-x[0-9]+$`));
      expect(bridge).toBe(`bz-${sid}-ai`);
      expect((await doc(sid)).aux_channels).toContain(chan.channelId);
      h.stub.hangup(a);
      await until(async () => (await doc(sid)).state === 'completed');
      await h.ctx.calls.idle();
      expect(h.stub.channels.has(chan.channelId)).toBe(false);
      expect(h.stub.bridges.has(bridge)).toBe(false);
    });

    it('reconcile removes aux channels and bridges of sessions that are over', async () => {
      h.stub.channels.set('bz-11111111-1111-4111-8111-111111111111-x1', { id: 'bz-11111111-1111-4111-8111-111111111111-x1', name: 'UnicastRTP/x', state: 'Up', caller: { name: '', number: '' }, connected: { name: '', number: '' }, dialplan: { context: '', exten: '', priority: 1, app_name: '', app_data: '' }, creationtime: new Date().toISOString(), inStasis: true, appArgs: [], muted: false });
      h.stub.bridges.set('bz-11111111-1111-4111-8111-111111111111-ai', { id: 'bz-11111111-1111-4111-8111-111111111111-ai', bridge_type: 'mixing', channels: [], moh: false });
      await h.ctx.calls.stop();
      h.ctx.calls.start();
      await h.ctx.calls.waitConnected();
      await until(() => !h.stub.channels.has('bz-11111111-1111-4111-8111-111111111111-x1') && !h.stub.bridges.has('bz-11111111-1111-4111-8111-111111111111-ai'));
    });
  });

  it('appendEvent adds an event to a finished call, in sequence', async () => {
    const c = await h.startCall({ context: 'bz-internal', exten: '1002', caller: '1001', args: ['ep', 'bob'] });
    await h.connect(c);
    await h.ctx.calls.hangup(c.sid, {}, OWNER);
    await until(async () => (await doc(c.sid)).state === 'completed');
    await h.ctx.calls.appendEvent(c.sid, 'transcript_ready', { segments: 3 });
    const ev = await h.db.col('call_events').find({ session_id: c.sid }).sort({ seq: 1 }).toArray();
    expect(ev.at(-1)).toMatchObject({ type: 'transcript_ready', data: { segments: 3 } });
    expect(ev.map((e) => e.seq)).toEqual(ev.map((_, i) => i + 1));
  });

  it('API restart: an IVR call survives a dialled leg that ended before, and its answered trunk leg still counts', async () => {
    // After a restart an IVR resumes at its fallback node: here a menu that keeps the call, so the runtime's own state can be checked.
    const waitMenu = { type: 'menu', prompt: 'welcome', options: { '1': 'bye' }, timeoutSec: 60, retries: 0, onFailure: 'bye' };
    const keep = await publishedFlow(h.ctx, { graph: (g) => ({ ...g, entry: 'main', fallback: 'wait', nodes: { main: waitMenu, wait: waitMenu, bye: { type: 'hangup' } } }) });
    await h.ctx.voice.didRoutes.set(DID, OWNER_SCOPE, { kind: 'ivr', flowId: keep.id }, VOICE_ACTOR);
    const a = h.stub.inbound({ context: 'bz-in-jio-main', exten: DID, args: ['ep', 'bob'], caller: '+919000000001', id: 'a-restart1' });
    const sid = (await until(() => h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a })))._id;
    await until(() => playingOn(a));
    // a queue loser: dialled, then gone
    const loser = await h.ctx.calls.withManagedCall(sid, (c) => c.dial({ kind: 'endpoint', endpointId: h.ids.carol }, { timeoutSec: 20, autoJoin: false }));
    h.stub.hangup(loser, 19);
    await until(async () => (await doc(sid)).legs.find((l) => l.channel_id === loser)?.state === 'gone');
    // an external transfer leg on the trunk, answered
    const ext = await h.ctx.calls.withManagedCall(sid, (c) => c.dial({ kind: 'external', trunkId: h.ids.trunk, number: '+919876543210', callerDid: DID }, { timeoutSec: 20, autoJoin: true }));
    h.stub.answer(ext);
    await until(async () => (await doc(sid)).legs.find((l) => l.channel_id === ext)?.state === 'up');
    await h.ctx.calls.idle();
    expect(h.ctx.calls.channelsSnapshot().trunks['jio-main']!.active).toBe(2); // the inbound call and the transfer leg
    await h.ctx.calls.stop();
    h.ctx.calls.start();
    await h.ctx.calls.waitConnected();
    await h.ctx.calls.idle();
    expect((await doc(sid)).ended_at).toBeNull(); // not ended over the loser
    expect(h.ctx.calls.channelsSnapshot().trunks['jio-main']!.active).toBe(2);
    expect(h.ctx.calls.activeManagedTrunkLegs().map((x) => x.trunk_name)).toEqual(['jio-main']);
    h.stub.hangup(a);
    await until(async () => (await doc(sid)).ended_at !== null);
    await h.ctx.calls.idle();
    expect(h.ctx.calls.channelsSnapshot().trunks['jio-main']?.active ?? 0).toBe(0); // nothing left counted
  });

  it('API restart: a call handed over to a person survives a dialled leg that never joined', async () => {
    const waitMenu = { type: 'menu', prompt: 'welcome', options: { '1': 'bye' }, timeoutSec: 60, retries: 0, onFailure: 'bye' };
    const keep = await publishedFlow(h.ctx, { graph: (g) => ({ ...g, entry: 'main', fallback: 'wait', nodes: { main: waitMenu, wait: waitMenu, bye: { type: 'hangup' } } }) });
    await h.ctx.voice.didRoutes.set(DID, OWNER_SCOPE, { kind: 'ivr', flowId: keep.id }, VOICE_ACTOR);
    const a = h.stub.inbound({ context: 'bz-in-jio-main', exten: DID, args: ['ep', 'bob'], caller: '+919000000002', id: 'a-restart2' });
    const sid = (await until(() => h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a })))._id;
    await until(() => playingOn(a));
    // the first handover target was busy: dialled, never joined, gone
    const busy = await h.ctx.calls.withManagedCall(sid, (c) => c.dial({ kind: 'endpoint', endpointId: h.ids.carol }, { timeoutSec: 20, autoJoin: false }));
    h.stub.hangup(busy, 17);
    await until(async () => (await doc(sid)).legs.find((l) => l.channel_id === busy)?.state === 'gone');
    // the second answered and was joined; the call is the person's now
    const agent = await h.ctx.calls.withManagedCall(sid, (c) => c.dial({ kind: 'external', trunkId: h.ids.trunk, number: '+919876543211', callerDid: DID }, { timeoutSec: 20, autoJoin: true }));
    h.stub.answer(agent);
    await until(async () => (await doc(sid)).legs.find((l) => l.channel_id === agent)?.joined_at != null);
    await h.ctx.calls.withManagedCall(sid, (c) => c.setMode('human', null));
    await h.ctx.calls.idle();
    await h.ctx.calls.stop();
    h.ctx.calls.start();
    await h.ctx.calls.waitConnected();
    await h.ctx.calls.idle();
    expect((await doc(sid)).ended_at).toBeNull(); // not ended over the busy target
    h.stub.hangup(a);
    await until(async () => (await doc(sid)).ended_at !== null);
    await h.ctx.calls.idle();
    expect(h.ctx.calls.channelsSnapshot().trunks['jio-main']?.active ?? 0).toBe(0);
  });

  it('managedSessionIds lists only live controller sessions', async () => {
    expect(h.ctx.calls.managedSessionIds()).toEqual([]);
    const r = await h.ctx.calls.originateManaged(toEndpoint(h.ids.bob));
    expect(h.ctx.calls.managedSessionIds()).toEqual([r.sessionId]);
  });
});
