import { createHash } from 'node:crypto';
import type { RecordingDoc } from '../../src/telephony/call-model';
import { makeHarness, until, OWNER, type Harness } from '../support/call-harness';

const INTERNAL = { context: 'bz-internal', exten: '1002', caller: '1001', args: ['ep', 'bob'] };
const POLICY = { mode: 'on_demand', announce: true, retentionDays: 30, minFreeGb: 1 };

describe('recording', () => {
  let h: Harness;
  let c: { a: string; sid: string; b: string };
  const rec = () => h.ctx.recordings;
  beforeEach(async () => {
    h = await makeHarness();
    await rec().setPolicy(POLICY, OWNER);
    c = await h.startCall(INTERNAL);
    await h.connect(c);
  });
  afterEach(async () => h.close());
  const doc = (id: string) => h.db.col<RecordingDoc>('recordings').findOne({ _id: id });

  it('refused while the policy is off', async () => {
    await rec().setPolicy({ ...POLICY, mode: 'off' }, OWNER);
    await expect(h.ctx.calls.recordingCommand(c.sid, 'start', OWNER)).rejects.toMatchObject({ code: 'recording_disabled' });
  });

  it('start records the mixed bridge and plays the notice into it', async () => {
    const r = (await h.ctx.calls.recordingCommand(c.sid, 'start', OWNER))!;
    const req = h.stub.requests.find((x) => x.path === `/bridges/bz-${c.sid}/record`)!;
    expect(req.query).toMatchObject({ name: `bz-${c.sid}-1`, format: 'wav', ifExists: 'fail', beep: 'false', terminateOn: 'none', maxDurationSeconds: '14400' });
    expect(h.stub.requests.find((x) => x.path === `/bridges/bz-${c.sid}/play`)!.query.media).toBe('sound:custom/bz-recording-notice');
    expect(await doc(r._id)).toMatchObject({ state: 'recording', consent: { required: true, announced: true }, started_by: 'owner' });
    await expect(h.ctx.calls.recordingCommand(c.sid, 'start', OWNER)).rejects.toMatchObject({ code: 'conflict' });
    expect((await h.ctx.calls.active()).sessions[0]!.recording).toMatchObject({ id: r._id, state: 'recording' });
  });

  it('sounds lookup has no format filter (the prompt is a .wav file)', async () => {
    await h.ctx.calls.recordingCommand(c.sid, 'start', OWNER);
    const q = h.stub.requests.find((x) => x.method === 'GET' && x.path === '/sounds')!;
    expect(q.query.format).toBeUndefined();
  });

  it('a participant who joins a recorded call hears the notice', async () => {
    await h.ctx.calls.recordingCommand(c.sid, 'start', OWNER);
    await h.ctx.calls.addParticipant(c.sid, h.ids.carol, OWNER);
    const p = (await h.session(c.sid))!.legs.find((l) => l.role === 'participant')!;
    h.stub.answer(p.channel_id);
    await until(async () => (await h.session(c.sid))?.state === 'conference');
    await h.ctx.calls.idle();
    const play = h.stub.requests.find((x) => x.method === 'POST' && x.path === `/channels/${p.channel_id}/play`)!;
    expect(play.query.media).toBe('sound:custom/bz-recording-notice');
  });

  it('notice cannot be played to a new party: the recording stops', async () => {
    const r = (await h.ctx.calls.recordingCommand(c.sid, 'start', OWNER))!;
    await h.ctx.calls.addParticipant(c.sid, h.ids.carol, OWNER);
    const p = (await h.session(c.sid))!.legs.find((l) => l.role === 'participant')!;
    h.stub.failNext(/POST \/channels\/.*\/play/, 500);
    h.stub.answer(p.channel_id);
    await until(async () => (await h.session(c.sid))?.state === 'conference');
    await h.ctx.calls.idle();
    expect(h.stub.requests.some((x) => x.method === 'POST' && x.path === `/recordings/live/${r.name}/stop`)).toBe(true);
  });

  it('missing prompt: no recording at all', async () => {
    h.stub.sounds = [];
    rec().resetPromptCache();
    await expect(h.ctx.calls.recordingCommand(c.sid, 'start', OWNER)).rejects.toMatchObject({ code: 'consent_prompt_missing' });
    expect(h.stub.requests.some((x) => x.path.endsWith('/record'))).toBe(false);
    expect(await h.db.col('recordings').countDocuments()).toBe(0);
  });

  it('announcement not required: records without the prompt', async () => {
    await rec().setPolicy({ ...POLICY, announce: false }, OWNER);
    h.stub.sounds = [];
    await h.ctx.calls.recordingCommand(c.sid, 'start', OWNER);
    expect(h.stub.requests.some((x) => x.path.endsWith('/play'))).toBe(false);
  });

  it('free-disk watermark', async () => {
    await h.close();
    h = await makeHarness({ recordings: { statfs: async () => ({ bavail: 10, bsize: 4096, blocks: 1000 }) } });
    await h.ctx.recordings.setPolicy(POLICY, OWNER);
    c = await h.startCall(INTERNAL);
    await h.connect(c);
    await expect(h.ctx.calls.recordingCommand(c.sid, 'start', OWNER)).rejects.toMatchObject({ code: 'insufficient_storage' });
  });

  it('pause, resume, stop; the stored file is hashed', async () => {
    const r = (await h.ctx.calls.recordingCommand(c.sid, 'start', OWNER))!;
    await h.ctx.calls.recordingCommand(c.sid, 'pause', OWNER);
    expect(h.stub.live.get(r.name)!.state).toBe('paused');
    expect((await doc(r._id))!.state).toBe('paused');
    await h.ctx.calls.recordingCommand(c.sid, 'resume', OWNER);
    expect(h.stub.live.get(r.name)!.state).toBe('recording');
    await h.ctx.calls.recordingCommand(c.sid, 'stop', OWNER);
    const done = await until(async () => {
      const d = await doc(r._id);
      return d?.state === 'completed' ? d : null;
    });
    const bytes = Buffer.from(`RIFF-stub-${r.name}`);
    expect(done.size_bytes).toBe(bytes.length);
    expect(done.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(done.retention_until!.getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    await expect(h.ctx.calls.recordingCommand(c.sid, 'pause', OWNER)).rejects.toMatchObject({ code: 'call_state_changed' });
  });

  it('ending the call finishes the recording', async () => {
    const r = (await h.ctx.calls.recordingCommand(c.sid, 'start', OWNER))!;
    await h.ctx.calls.hangup(c.sid, {}, OWNER);
    await until(async () => (await doc(r._id))?.state === 'completed');
  });

  it('policy "always" records from the moment of answer', async () => {
    await rec().setPolicy({ ...POLICY, mode: 'always' }, OWNER);
    const c2 = await h.startCall({ context: 'bz-internal', exten: '1003', caller: '1002', args: ['ep', 'carol'] });
    await h.connect(c2);
    const r = await until(() => h.db.col<RecordingDoc>('recordings').findOne({ session_id: c2.sid }));
    expect(r).toMatchObject({ started_by: 'policy', state: 'recording' });
  });

  it('"always" with the prompt missing: call goes on, recording refused and audited', async () => {
    await rec().setPolicy({ ...POLICY, mode: 'always' }, OWNER);
    h.stub.sounds = [];
    rec().resetPromptCache();
    const c2 = await h.startCall({ context: 'bz-internal', exten: '1003', caller: '1002', args: ['ep', 'carol'] });
    await h.connect(c2);
    await until(async () => (await h.db.col('audit_logs').countDocuments({ action: 'recording.refused' })) === 1);
    expect(await h.db.col('recordings').countDocuments({ session_id: c2.sid })).toBe(0);
  });

  async function completed(): Promise<RecordingDoc> {
    const r = (await h.ctx.calls.recordingCommand(c.sid, 'start', OWNER))!;
    await h.ctx.calls.recordingCommand(c.sid, 'stop', OWNER);
    return until(async () => {
      const d = await doc(r._id);
      return d?.state === 'completed' ? d : null;
    });
  }

  it('retention sweeper deletes through ARI, tolerates a file already gone', async () => {
    const r1 = await completed();
    await h.ctx.calls.hangup(c.sid, {}, OWNER);
    await h.db.col<RecordingDoc>('recordings').updateOne({ _id: r1._id }, { $set: { retention_until: new Date(Date.now() - 1000) } });
    const missing = { ...r1, _id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: `bz-${c.sid}-2`, retention_until: new Date(Date.now() - 1000) };
    await h.db.col('recordings').insertOne(missing as never);
    const out = await rec().sweep(OWNER);
    expect(out).toEqual({ deleted: 2, errors: 0 });
    expect(h.stub.stored.has(r1.name)).toBe(false);
    expect(await doc(r1._id)).toMatchObject({ state: 'deleted', delete_reason: 'retention' });
    expect(await rec().sweep()).toEqual({ deleted: 0, errors: 0 });
  });

  it('owner delete needs a stopped recording', async () => {
    const r = await completed();
    await rec().delete(r._id, OWNER);
    expect(h.stub.stored.has(r.name)).toBe(false);
    expect(await doc(r._id)).toMatchObject({ state: 'deleted', delete_reason: 'owner' });
  });

  it('playback token: bound to session and recording, expires, audited, 2 at a time', async () => {
    const r = await completed();
    const g = await rec().grantPlayback(r._id, 'sess-1', OWNER);
    const token = new URL(g.url, 'http://x').searchParams.get('t')!;
    expect(g.url).toContain(`/admin/v1/recordings/${r._id}/audio?t=`);
    const a = await rec().openAudio(r._id, token, 'sess-1', OWNER, false);
    expect(Buffer.from(await a.res.arrayBuffer()).toString()).toBe(`RIFF-stub-${r.name}`);
    await expect(rec().openAudio(r._id, token, 'sess-2', OWNER, false)).rejects.toMatchObject({ code: 'not_found' });
    await expect(rec().openAudio('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', token, 'sess-1', OWNER, false)).rejects.toMatchObject({ code: 'not_found' });
    await expect(rec().openAudio(r._id, token.slice(0, -2) + 'AA', 'sess-1', OWNER, false)).rejects.toMatchObject({ code: 'not_found' });
    const b = await rec().openAudio(r._id, token, 'sess-1', OWNER, true);
    await expect(rec().openAudio(r._id, token, 'sess-1', OWNER, false)).rejects.toMatchObject({ code: 'conflict' });
    a.release();
    b.release();
    (await rec().openAudio(r._id, token, 'sess-1', OWNER, false)).release();
    expect(await h.db.col('audit_logs').countDocuments({ action: 'recording.playback_granted' })).toBe(1);
    expect(await h.db.col('audit_logs').countDocuments({ action: 'recording.audio_served' })).toBe(3);
    expect(await h.db.col('audit_logs').countDocuments({ action: 'recording.audio_denied' })).toBe(3);
  });

  it('expired token is refused', async () => {
    await h.close();
    h = await makeHarness({ recordings: { tokenTtlMs: -1000, statfs: async () => ({ bavail: 1e8, bsize: 4096, blocks: 2e8 }) } });
    await h.ctx.recordings.setPolicy(POLICY, OWNER);
    c = await h.startCall(INTERNAL);
    await h.connect(c);
    const r = await completed();
    const g = await h.ctx.recordings.grantPlayback(r._id, 's', OWNER);
    await expect(h.ctx.recordings.openAudio(r._id, new URL(g.url, 'http://x').searchParams.get('t')!, 's', OWNER, false)).rejects.toMatchObject({ code: 'not_found' });
  });
});
