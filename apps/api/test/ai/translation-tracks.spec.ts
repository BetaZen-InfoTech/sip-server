import type { RecordingDoc } from '../../src/telephony/call-model';
import { makeHarness, OWNER, type Harness } from '../support/call-harness';

const INTERNAL = { context: 'bz-internal', exten: '1002', caller: '1001', args: ['ep', 'bob'] };
const POLICY = { mode: 'on_demand', announce: true, retentionDays: 30, minFreeGb: 1 };

describe('separate original and translated recording tracks (AI-06)', () => {
  let h: Harness;
  let c: { a: string; sid: string; b: string };
  const rec = () => h.ctx.recordings;
  const rows = () => h.db.col<RecordingDoc>('recordings').find({ session_id: c.sid }).toArray();
  beforeEach(async () => {
    h = await makeHarness();
    // The shared ARI stub records bridges only; a channel record is accepted here like Asterisk does.
    const trackNames = new Set<string>();
    h.stub.addRoute((r) => {
      if (r.method === 'POST' && /^\/channels\/[^/]+\/record$/.test(r.path)) {
        trackNames.add(String(r.query.name));
        return { status: 201, body: { name: r.query.name, state: 'recording' } };
      }
      const m = /^\/recordings\/live\/([^/]+)\/(pause|stop)$/.exec(r.path);
      return m && trackNames.has(m[1]!) ? { status: 204, body: {} } : null;
    });
    await rec().setPolicy(POLICY, OWNER);
    c = await h.startCall(INTERNAL);
    await h.connect(c);
  });
  afterEach(async () => h.close());

  it('records nothing while the call itself is not being recorded (no consent path)', async () => {
    expect(await rec().startTrack(c.sid, { channelId: c.a, role: 'original', party: 'party', lang: 'hi' })).toBeNull();
    expect(h.stub.requests.some((x) => x.path.endsWith('/record'))).toBe(false);
    expect(await rows()).toHaveLength(0);
  });

  it('records nothing when the policy is off', async () => {
    await h.ctx.calls.recordingCommand(c.sid, 'start', OWNER);
    await rec().setPolicy({ ...POLICY, mode: 'off' }, OWNER);
    expect(await rec().startTrack(c.sid, { channelId: c.a, role: 'original', party: 'party', lang: 'hi' })).toBeNull();
  });

  it('while the main recording is paused, each track is its own channel recording and its own row', async () => {
    const main = (await h.ctx.calls.recordingCommand(c.sid, 'start', OWNER))!;
    await h.ctx.calls.recordingCommand(c.sid, 'pause', OWNER);
    const t1 = await rec().startTrack(c.sid, { channelId: c.a, role: 'original', party: 'party', lang: 'hi' });
    const t2 = await rec().startTrack(c.sid, { channelId: c.b, role: 'translated', party: 'agent', lang: 'en' });
    expect(t1).toMatchObject({ kind: 'track', track: { role: 'original', party: 'party', lang: 'hi', channel_id: c.a }, consent: { required: true, announced: true } });
    expect(t2!.name).not.toBe(t1!.name);
    expect(h.stub.requests.find((x) => x.path === `/channels/${c.a}/record`)!.query).toMatchObject({ name: t1!.name, format: 'wav', ifExists: 'fail' });
    // The same channel is not recorded twice; the main recording is still the one the owner controls.
    expect(await rec().startTrack(c.sid, { channelId: c.a, role: 'original', party: 'party', lang: 'hi' })).toBeNull();
    expect((await rec().activeFor(c.sid))!._id).toBe(main._id);
    const views = await rec().forSession(c.sid);
    expect(views.filter((v) => v.track).map((v) => v.track!.role).sort()).toEqual(['original', 'translated']);
    await rec().stopTracks(c.sid);
    expect(h.stub.requests.some((x) => x.path === `/recordings/live/${t1!.name}/stop`)).toBe(true);
    expect(h.stub.requests.some((x) => x.path === `/recordings/live/${main.name}/stop`)).toBe(false);
  });

  it('a failing ARI record call leaves a failed row and reports nothing recorded', async () => {
    await h.ctx.calls.recordingCommand(c.sid, 'start', OWNER);
    h.stub.failNext(/POST \/channels\/.*\/record/, 500);
    expect(await rec().startTrack(c.sid, { channelId: c.a, role: 'original', party: 'party', lang: null })).toBeNull();
    expect((await rows()).filter((r) => r.kind === 'track')).toHaveLength(0);
  });

  it('the owner stop and pause reach the tracks, and the live view shows only the main recording', async () => {
    const main = (await h.ctx.calls.recordingCommand(c.sid, 'start', OWNER))!;
    await h.ctx.calls.recordingCommand(c.sid, 'pause', OWNER);
    const t1 = await rec().startTrack(c.sid, { channelId: c.a, role: 'original', party: 'party', lang: 'hi' });
    await h.ctx.calls.recordingCommand(c.sid, 'pause', OWNER);
    expect(h.stub.requests.some((x) => x.path === `/recordings/live/${t1!.name}/pause`)).toBe(true);
    expect((await rows()).find((r) => r._id === t1!._id)!.state).toBe('paused');
    await h.ctx.calls.recordingCommand(c.sid, 'stop', OWNER);
    expect(h.stub.requests.some((x) => x.path === `/recordings/live/${t1!.name}/stop`)).toBe(true);
    expect(h.stub.requests.some((x) => x.path === `/recordings/live/${main.name}/stop`)).toBe(true);
  });

  it('failed track attempts do not use up the 99-recording cap of the call', async () => {
    await h.ctx.calls.recordingCommand(c.sid, 'start', OWNER);
    for (let i = 0; i < 6; i++) {
      h.stub.failNext(/POST \/channels\/.*\/record/, 500);
      await rec().startTrack(c.sid, { channelId: c.a, role: 'original', party: 'party', lang: null });
    }
    expect((await rows()).filter((r) => r.kind === 'track')).toHaveLength(0);
    expect(await rows()).toHaveLength(1);
  });
});
