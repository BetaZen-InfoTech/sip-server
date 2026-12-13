import type { CallSessionDoc } from '../../src/telephony/call-model';
import { OWNER_SCOPE } from '../../src/voice/ivr.service';
import { makeHarness, until, type Harness } from '../support/call-harness';
import { publishedFlow, VOICE_ACTOR } from '../support/voice-fixtures';

/** AI-01 nodes on a live call (ARI stub): ring group, conference, voicemail and callback. */

jest.setTimeout(90_000); // the harness starts a database and a runtime per test

const DID = '+911140000001';
const caller = '+919000000001';

describe('IVR nodes on a live call', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await makeHarness();
    // a voicemail is a recording: the owner's recording policy must allow it (default is off); the notice is the node's greeting here
    await h.ctx.recordings.setPolicy({ mode: 'on_demand', announce: false, retentionDays: 90, minFreeGb: 1 }, 'owner-1');
  });
  afterEach(async () => h.close());

  const flow = (nodes: Record<string, unknown>) => publishedFlow(h.ctx, { graph: (g) => ({ ...g, entry: 'main', fallback: 'bye', nodes: { bye: { type: 'hangup' }, ...nodes } }) });
  const start = async (flowId: string) => {
    await h.ctx.voice.didRoutes.set(DID, OWNER_SCOPE, { kind: 'ivr', flowId }, VOICE_ACTOR);
    const a = h.stub.inbound({ context: 'bz-in-jio-main', exten: DID, args: ['ep', 'bob'], caller, id: `a-${Math.random().toString(36).slice(2, 10)}` });
    const sid = (await until(() => h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a })))._id;
    return { a, sid };
  };
  const doc = async (sid: string) => (await h.session(sid))!;
  const legs = (sid: string) => [...h.stub.channels.keys()].filter((id) => id.startsWith(`bz-${sid}-b`));
  const ep = (id: string) => ({ kind: 'endpoint', endpointId: id });

  it('ring group: everybody rings, the first to answer takes the caller and the others stop ringing', async () => {
    const { a, sid } = await start((await flow({ main: { type: 'queue', targets: [ep(h.ids.carol), ep(h.ids.alice)], ringTimeoutSec: 20, onFailure: 'bye' } })).id);
    await until(() => legs(sid).length === 2);
    const [first, second] = legs(sid) as [string, string];
    h.stub.answer(second);
    await until(async () => (await doc(sid)).mode === 'human');
    await until(() => !h.stub.channels.has(first)); // the loser was hung up
    expect(h.stub.bridges.get(`bz-${sid}`)!.channels.sort()).toEqual([a, second].sort());
    await until(async () => (await h.db.col('ivr_runs').findOne({ _id: sid as never }))?.outcome === 'transferred');
  });

  it('ring group: when nobody answers the flow continues at onFailure', async () => {
    const { sid } = await start((await flow({ main: { type: 'queue', targets: [ep(h.ids.carol), ep(h.ids.alice)], onFailure: 'bye' } })).id);
    await until(() => legs(sid).length === 2);
    for (const l of legs(sid)) h.stub.busy(l);
    await until(async () => ['completed', 'failed', 'missed'].includes((await doc(sid)).state));
    expect((await h.db.col('ivr_runs').findOne({ _id: sid as never }))?.path.map((p: { node: string }) => p.node)).toEqual(['main', 'bye']);
  });

  it('conference: the first answer starts it and a later answer joins the same bridge', async () => {
    const { a, sid } = await start((await flow({ main: { type: 'conference', targets: [ep(h.ids.carol), ep(h.ids.alice)], ringTimeoutSec: 30, onFailure: 'bye' } })).id);
    await until(() => legs(sid).length === 2);
    const [x, y] = legs(sid) as [string, string];
    h.stub.answer(x);
    await until(async () => (await doc(sid)).mode === 'human');
    expect(h.stub.channels.has(y)).toBe(true); // still ringing
    h.stub.answer(y);
    await until(() => h.stub.bridges.get(`bz-${sid}`)!.channels.length === 3);
    expect(h.stub.bridges.get(`bz-${sid}`)!.channels.sort()).toEqual([a, x, y].sort());
  });

  it('voicemail: records the caller into a voicemail recording and announces voicemail_ready when it is stored', async () => {
    const { a, sid } = await start((await flow({ main: { type: 'voicemail', maxSeconds: 30, next: 'bye', onFailure: 'bye' } })).id);
    const rec = await until(() => h.db.col('recordings').findOne({ session_id: sid, kind: 'voicemail' } as never));
    const req = (await until(() => h.stub.requests.find((r) => r.method === 'POST' && r.path === `/bridges/bz-${sid}/record`)))!;
    expect(req.query).toMatchObject({ name: (rec as unknown as { name: string }).name, beep: 'true', maxDurationSeconds: '30' });
    h.stub.dtmf(a, '#'); // the caller ends the message
    await until(async () => ((await h.db.col('recordings').findOne({ session_id: sid, kind: 'voicemail' } as never)) as unknown as { state: string } | null)?.state === 'completed');
    const ready = await until(() => h.db.col('call_events').findOne({ session_id: sid, type: 'voicemail_ready' } as never));
    expect(ready).toMatchObject({ data: { recordingId: (rec as unknown as { _id: string })._id, node: 'main' } });
    await until(async () => (await doc(sid)).state === 'completed'); // next node is a hangup
  });

  it('voicemail is refused while the recording policy is off', async () => {
    await h.ctx.recordings.setPolicy({ mode: 'off', announce: false, retentionDays: 90, minFreeGb: 1 }, 'owner-1');
    const { sid } = await start((await flow({ main: { type: 'voicemail', maxSeconds: 30, next: 'bye', onFailure: 'bye' } })).id);
    await new Promise((r) => setTimeout(r, 600));
    expect(await h.db.col('recordings').findOne({ session_id: sid, kind: 'voicemail' } as never)).toBeNull();
  });

  it('voicemail still ends cleanly when the caller hangs up while recording', async () => {
    const { a, sid } = await start((await flow({ main: { type: 'voicemail', maxSeconds: 30, next: 'bye', onFailure: 'bye' } })).id);
    await until(() => h.db.col('recordings').findOne({ session_id: sid, kind: 'voicemail' } as never));
    h.stub.hangup(a);
    await until(async () => (await doc(sid)).state === 'completed');
    await until(() => h.db.col('call_events').findOne({ session_id: sid, type: 'voicemail_ready' } as never));
    expect(await h.db.col('call_events').countDocuments({ session_id: sid, type: 'voicemail_ready' } as never)).toBe(1);
  });

  it('callback: stores one request for the caller number and logs callback_requested; the flow goes on', async () => {
    const { sid } = await start((await flow({ main: { type: 'callback', delayMinutes: 10, next: 'bye', onFailure: 'bye' } })).id);
    await until(async () => ['completed', 'failed', 'missed'].includes((await doc(sid)).state));
    // A flow of the owner has no application and a number the owner already holds in the CDR: the request is stored without an application.
    const row = await h.db.col('ivr_callbacks').findOne({ session_id: sid } as never);
    expect(row).toMatchObject({ number: caller, state: 'pending', node: 'main', app_id: null });
    expect(await h.db.col('call_events').findOne({ session_id: sid, type: 'callback_requested' } as never)).toMatchObject({ data: { number: caller, node: 'main' } });
  });
});
