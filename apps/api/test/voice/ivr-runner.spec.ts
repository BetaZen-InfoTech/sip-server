import type { CallSessionDoc } from '../../src/telephony/call-model';
import { OWNER_SCOPE } from '../../src/voice/ivr.service';
import { makeHarness, until, type Harness } from '../support/call-harness';
import { publishedFlow, VOICE_ACTOR } from '../support/voice-fixtures';

const DID = '+911140000001';
const ARGS = ['ep', 'bob'];
const caller = '+919000000001';

describe('IVR runner (live, ARI stub)', () => {
  let h: Harness;
  beforeEach(async () => (h = await makeHarness()));
  afterEach(async () => h.close());

  const menuFlow = (over: Record<string, unknown> = {}) =>
    publishedFlow(h.ctx, {
      graph: (g) => ({
        ...g,
        entry: 'main',
        fallback: 'bye',
        nodes: {
          main: { type: 'menu', prompt: 'welcome', options: { '1': 'sales', '2': 'bye' }, timeoutSec: 5, retries: 0, onFailure: 'bye' },
          sales: { type: 'transfer', target: { kind: 'endpoint', endpointId: h.ids.carol }, ringTimeoutSec: 20, onFailure: 'bye' },
          bye: { type: 'hangup' },
        },
        ...over,
      }),
    });
  const route = async (flowId: string) => h.ctx.voice.didRoutes.set(DID, OWNER_SCOPE, { kind: 'ivr', flowId }, VOICE_ACTOR);

  /** A call to the routed DID: resolves when the IVR session exists and its first prompt is playing. */
  const ring = async () => {
    const a = h.stub.inbound({ context: 'bz-in-jio-main', exten: DID, args: ARGS, caller, id: `a-${Math.random().toString(36).slice(2, 10)}` });
    const sid = (await until(() => h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a })))._id;
    await until(() => [...h.stub.playbacks.values()].find((p) => p.state === 'playing' && p.channelId === a));
    return { a, sid };
  };
  const playing = (a: string) => [...h.stub.playbacks.values()].filter((p) => p.state === 'playing' && p.channelId === a);
  const finishAll = async (a: string) => {
    for (const p of playing(a)) h.stub.finishPlayback(p.id);
  };
  const doc = async (sid: string) => (await h.session(sid))!;

  it('answers, bridges and plays the prompt with a tracked playback id', async () => {
    await route((await menuFlow()).id);
    const { a, sid } = await ring();
    const d = await doc(sid);
    expect(d).toMatchObject({ state: 'active', controller: 'voice', mode: 'ivr', direction: 'inbound', did: DID });
    expect(h.stub.bridges.get(`bz-${sid}`)!.channels).toEqual([a]);
    expect(h.stub.requestsMatching('POST', new RegExp(`/channels/${a}/answer`))).toHaveLength(1);
    const pb = playing(a)[0]!;
    expect(pb.id).toMatch(new RegExp(`^bzp-${sid}-[0-9]+$`));
    expect(pb.media).toMatch(/^sound:bz-prompts\/[0-9a-f]{2}\/[0-9a-f]{64}$/);
    const events = (await h.db.col('call_events').find({ session_id: sid }).toArray()).map((e) => e.type);
    expect(events).toEqual(expect.arrayContaining(['created', 'answered', 'ivr_started', 'ivr_node']));
    expect((await h.db.col('ivr_runs').findOne({ _id: sid as never }))).toMatchObject({ version: 1 });
  });

  it('DTMF 1 transfers to the endpoint: mode human, callee in the main bridge', async () => {
    await route((await menuFlow()).id);
    const { a, sid } = await ring();
    await finishAll(a);
    h.stub.dtmf(a, '1');
    const b = await until(() => [...h.stub.channels.keys()].find((id) => id.startsWith(`bz-${sid}-b`)));
    expect(h.stub.requests.find((r) => r.path === '/channels/create' && r.query.channelId === b)!.query.endpoint).toBe('PJSIP/carol');
    h.stub.answer(b);
    await until(async () => (await doc(sid)).mode === 'human');
    expect(h.stub.bridges.get(`bz-${sid}`)!.channels.sort()).toEqual([a, b].sort());
    await until(async () => (await h.db.col('ivr_runs').findOne({ _id: sid as never }))?.outcome === 'transferred');
    expect((await h.db.col('call_events').find({ session_id: sid }).toArray()).map((e) => e.type)).toContain('managed_dial');
  });

  it('a real run stores the events and the ivr_runs row that the ivr.execution.* public events are built from', async () => {
    const flow = await menuFlow();
    await route(flow.id);
    const { a, sid } = await ring();
    await finishAll(a);
    h.stub.dtmf(a, '1');
    const b = await until(() => [...h.stub.channels.keys()].find((id) => id.startsWith(`bz-${sid}-b`)));
    h.stub.answer(b);
    const run = await until(async () => {
      const r = await h.db.col('ivr_runs').findOne({ _id: sid as never });
      return r?.outcome === 'transferred' && r.ended_at ? r : null;
    });
    expect(run).toMatchObject({ flow_id: flow.id, version: flow.version, outcome: 'transferred' });
    const events = await h.db.col('call_events').find({ session_id: sid }).sort({ at: 1 } as never).toArray();
    const started = events.find((e) => e.type === 'ivr_started');
    const ended = events.find((e) => e.type === 'ivr_ended');
    // exactly the fields CallEventRouter reads (flowId, version / outcome), once each
    expect(started?.data).toMatchObject({ flowId: flow.id, version: flow.version });
    expect(ended?.data).toMatchObject({ outcome: 'transferred' });
    expect(events.filter((e) => e.type === 'ivr_started')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'ivr_ended')).toHaveLength(1);
    expect(run.ended_at!.getTime()).toBeGreaterThanOrEqual(run.started_at.getTime());
  });

  it('transfer failed (busy) continues at onFailure and hangs up', async () => {
    await route((await menuFlow()).id);
    const { a, sid } = await ring();
    await finishAll(a);
    h.stub.dtmf(a, '1');
    const b = await until(() => [...h.stub.channels.keys()].find((id) => id.startsWith(`bz-${sid}-b`)));
    h.stub.busy(b);
    await until(async () => ['completed', 'failed', 'missed'].includes((await doc(sid)).state));
    expect(h.stub.channels.has(a)).toBe(false);
  });

  it('only DTMF from the calling party counts', async () => {
    await route((await menuFlow()).id);
    const { a, sid } = await ring();
    await finishAll(a);
    h.stub.dtmf(a, '1');
    const b = await until(() => [...h.stub.channels.keys()].find((id) => id.startsWith(`bz-${sid}-b`)));
    h.stub.dtmf(b, '2'); // would hang up via the menu if it were accepted
    await new Promise((r) => setTimeout(r, 150));
    expect((await doc(sid)).state).not.toBe('completed');
    expect(h.stub.channels.has(a)).toBe(true);
  });

  it('collected digits never appear in call events, ivr_runs or the audit log', async () => {
    const f = await publishedFlow(h.ctx, {
      graph: (g) => ({
        ...g,
        entry: 'ask',
        fallback: 'bye',
        nodes: {
          ask: { type: 'collect', prompt: 'welcome', variable: 'acct', minDigits: 4, maxDigits: 4, firstDigitTimeoutSec: 5, retries: 0, next: 'bye', onFailure: 'bye' },
          bye: { type: 'hangup' },
        },
      }),
    });
    await route(f.id);
    const { a, sid } = await ring();
    await finishAll(a);
    for (const d of ['4', '8', '2', '7']) h.stub.dtmf(a, d);
    await until(async () => (await doc(sid)).state === 'completed');
    const all = JSON.stringify([await h.db.col('call_events').find({}).toArray(), await h.db.col('ivr_runs').find({}).toArray(), await h.db.col('audit_logs').find({}).toArray(), await h.session(sid)]);
    expect(all).not.toContain('4827');
    expect(all).not.toMatch(/"digit"/);
    expect((await h.db.col('ivr_runs').findOne({ _id: sid as never }))?.path.map((p: { node: string }) => p.node)).toEqual(['ask', 'bye']);
  });

  it('the caller hanging up during the prompt ends the run as caller_hangup', async () => {
    await route((await menuFlow()).id);
    const { a, sid } = await ring();
    h.stub.hangup(a);
    await until(async () => (await doc(sid)).state === 'completed');
    await until(async () => (await h.db.col('ivr_runs').findOne({ _id: sid as never }))?.outcome === 'caller_hangup');
    await h.ctx.calls.idle();
    expect(h.stub.bridges.size).toBe(0);
  });

  it('a playback that fails goes to the fallback once and the call ends', async () => {
    await route((await menuFlow()).id);
    const { a, sid } = await ring();
    h.stub.finishPlayback(playing(a)[0]!.id, 'failed');
    await until(async () => (await doc(sid)).state === 'completed');
    const run = await h.db.col('ivr_runs').findOne({ _id: sid as never });
    expect(run?.outcome).toBe('error');
    expect(run?.path.map((p: { node: string }) => p.node)).toEqual(['main', 'bye']);
  });

  it('a call without a runnable target is handled by the normal endpoint route', async () => {
    const f = await menuFlow();
    await route(f.id);
    await h.ctx.voice.ivr.archive(f.id, OWNER_SCOPE, true, VOICE_ACTOR).catch(() => undefined); // in_use: stays routed
    await h.ctx.voice.didRoutes.clear(DID, OWNER_SCOPE, VOICE_ACTOR);
    await h.ctx.voice.ivr.archive(f.id, OWNER_SCOPE, true, VOICE_ACTOR);
    await h.ctx.voice.didRoutes.invalidate();
    const c = await h.startCall({ context: 'bz-in-jio-main', exten: DID, caller, args: ARGS });
    expect((await h.session(c.sid))!.controller ?? null).toBeNull();
  });

  describe('external transfer', () => {
    const external = (h2: Harness) =>
      publishedFlow(h2.ctx, {
        graph: (g) => ({
          ...g,
          entry: 'main',
          fallback: 'bye',
          nodes: {
            main: { type: 'transfer', target: { kind: 'external', trunkId: h2.ids.trunk, number: '+919876543210', callerDid: DID }, ringTimeoutSec: 20, onFailure: 'bye' },
            bye: { type: 'hangup' },
          },
        }),
        extraPrompts: [],
      });
    const carrierLegs = () => h.stub.requests.filter((r) => r.path === '/channels/create' && /PJSIP\/jio-main|\+919876543210/.test(JSON.stringify(r.query)));

    it('dials the carrier through the trunk when allowed', async () => {
      await route((await external(h)).id);
      const a = h.stub.inbound({ context: 'bz-in-jio-main', exten: DID, args: ARGS, caller, id: 'a-ext1' });
      const sid = (await until(() => h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a })))._id;
      await until(() => carrierLegs().length > 0);
      expect(JSON.stringify(carrierLegs()[0]!.query)).toContain('919876543210');
      expect((await doc(sid)).state).not.toBe('failed');
    });

    it('is refused under the outbound kill switch', async () => {
      await route((await external(h)).id);
      await h.ctx.calls.setOutboundBlocked(true, 'owner-1');
      const a = h.stub.inbound({ context: 'bz-in-jio-main', exten: DID, args: ARGS, caller, id: 'a-ext2' });
      const sid = (await until(() => h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a })))._id;
      await until(async () => (await doc(sid)).state === 'completed');
      expect(carrierLegs()).toHaveLength(0);
    });

    it('is refused by the fraud guard when the destination is on the block list', async () => {
      await route((await external(h)).id);
      const p = await h.ctx.fraud.policy();
      await h.ctx.fraud.updatePolicy({ ...p, blockedPrefixes: [...p.blockedPrefixes, '+9198'] }, 'owner-1');
      const a = h.stub.inbound({ context: 'bz-in-jio-main', exten: DID, args: ARGS, caller, id: 'a-ext4' });
      const sid = (await until(() => h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a })))._id;
      await until(async () => (await doc(sid)).state === 'completed');
      expect(carrierLegs()).toHaveLength(0);
      await h.ctx.fraud.flush();
      expect(await h.db.col('fraud_events').countDocuments({ reason: 'destination_blocked', path: 'managed_dial' })).toBe(1);
    });

    it('is refused when the number is outside the allowed prefixes', async () => {
      await route((await external(h)).id);
      await h.ctx.voice.ivr.putSettings({ ...(await h.ctx.voice.ivr.settings()), externalPrefixes: ['+44'] }, VOICE_ACTOR);
      const a = h.stub.inbound({ context: 'bz-in-jio-main', exten: DID, args: ARGS, caller, id: 'a-ext3' });
      const sid = (await until(() => h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a })))._id;
      await until(async () => (await doc(sid)).state === 'completed');
      expect(carrierLegs()).toHaveLength(0);
    });
  });

  it('API restart: the run continues at the fallback node', async () => {
    await route((await menuFlow()).id);
    const { a, sid } = await ring();
    await h.ctx.calls.stop();
    h.ctx.calls.start();
    await h.ctx.calls.waitConnected();
    await until(async () => (await doc(sid)).state === 'completed', 8000);
    const run = await h.db.col('ivr_runs').findOne({ _id: sid as never });
    expect(run?.path.map((p: { node: string }) => p.node)).toContain('bye');
    expect(h.stub.channels.has(a)).toBe(false);
  });
});
