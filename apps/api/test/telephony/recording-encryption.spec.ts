import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AiJobsService } from '../../src/ai/jobs.service';
import { encodeWav } from '../../src/ai/media/dsp';
import type { MasterKeyring } from '../../src/security/secret-vault';
import type { RecordingDoc } from '../../src/telephony/call-model';
import { CHUNK_SIZE, encryptRecording, inspectRecordingFile, RecordingKeys } from '../../src/telephony/recording-crypto';
import { RecordingEncryptionService, type RecordingEncryptionOptions } from '../../src/telephony/recording-encryption.service';
import { parseRange } from '../../src/telephony/recording.service';
import { makeHarness, until, OWNER, type Harness } from '../support/call-harness';

/**
 * SEC-17, ADR-123: finished recordings are encrypted, against the in-memory ARI and a real directory. A crash is a step that never
 * returns: the first service is left hanging there, exactly as the files and rows were, and a second one takes over.
 */
const POLICY = { mode: 'on_demand', announce: true, retentionDays: 30, minFreeGb: 1 };
const FAST = { fresh: 1e12, convert: 1e12, convertWithCalls: 1e12 };
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
type Step = Parameters<NonNullable<RecordingEncryptionOptions['step']>>[0];

describe('recordings encrypted at rest', () => {
  let h: Harness;
  let dir: string;
  let hold: string;
  const roots: string[] = [];

  beforeEach(async () => {
    const root = mkdtempSync(join(tmpdir(), 'bz-recsvc-'));
    roots.push(root);
    dir = join(root, 'enc');
    hold = join(root, 'recordings.hold');
    mkdirSync(dir);
    h = await makeHarness({ recordings: { encryption: { dir, holdFile: hold, rates: FAST, log: () => undefined } } });
    await h.ctx.recordings.setPolicy(POLICY, OWNER);
  });
  afterEach(async () => {
    await h.ctx.recordings.stopSweeper();
    await h.close();
  });
  afterAll(() => {
    for (const r of roots) rmSync(r, { recursive: true, force: true, maxRetries: 3 });
  });

  const rec = () => h.ctx.recordings;
  const enc = () => h.ctx.recordings.encryption!;
  const rows = () => h.db.col<RecordingDoc>('recordings');
  const doc = async (id: string) => (await rows().findOne({ _id: id }))!;
  const file = (r: { name: string }) => join(dir, `${r.name}.bzrec`);
  const audits = (action: string) => h.db.col('audit_logs').countDocuments({ action });
  const drain = async (s: RecordingEncryptionService = enc()) => {
    while (await s.runOnce()) {
      /* until nothing is due */
    }
  };

  /** A finished recording as a release without encryption left it (no `enc`), or as onFinished leaves it now (`pending`). */
  async function seed(bytes: Buffer, over: Partial<RecordingDoc> = {}, o: { pending?: boolean; stored?: boolean } = {}): Promise<RecordingDoc> {
    const sid = randomUUID();
    const at = new Date(Date.now() - 60_000);
    const r: RecordingDoc = {
      _id: randomUUID(), session_id: sid, name: `bz-${sid}-1`, format: 'wav', state: 'completed', started_by: 'policy', actor_id: null, consent: { required: true, announced: true },
      started_at: at, ended_at: at, duration_s: 10, size_bytes: bytes.length, sha256: sha(bytes), retention_until: new Date(Date.now() + 86_400_000), error: null, deleted_at: null, delete_reason: null,
      ...(o.pending ? { enc: { state: 'pending', key_version: null, file_bytes: null, plain_removed: false, encrypted_at: null, attempts: 0, next_attempt_at: null, error: null } } : {}),
      ...over,
    };
    await rows().insertOne(r);
    if (o.stored !== false) h.stub.stored.set(r.name, bytes);
    return r;
  }
  async function heard(r: RecordingDoc): Promise<Buffer> {
    const a = await rec().openStored(await doc(r._id));
    const out: Buffer[] = [];
    for await (const c of a.body) out.push(Buffer.from(c));
    return Buffer.concat(out);
  }
  /** A second process over the same database, directory and Asterisk. */
  const restarted = (over: Partial<RecordingEncryptionOptions> = {}) =>
    new RecordingEncryptionService(h.db, h.ctx.audit, () => new Date(), () => h.ctx.calls.ari(), { keyring: h.ctx.keyring, dir, holdFile: hold, rates: FAST, log: () => undefined, ...over });
  const addKey = () => {
    const kr = h.ctx.keyring as MasterKeyring;
    (kr.keys as Map<number, Buffer>).set(kr.current + 1, randomBytes(32));
    kr.current++;
  };
  const retryNow = (r: RecordingDoc) => rows().updateOne({ _id: r._id }, { $set: { 'enc.next_attempt_at': new Date(0) } } as never);

  it('a recorded call: finished, encrypted by the worker, plain file gone, audited, playable', async () => {
    rec().startSweeper();
    const c = await h.startCall({ context: 'bz-internal', exten: '1002', caller: '1001', args: ['ep', 'bob'] });
    await h.connect(c);
    const r = (await h.ctx.calls.recordingCommand(c.sid, 'start', OWNER))!;
    expect((await doc(r._id)).enc).toBeUndefined();
    await h.ctx.calls.recordingCommand(c.sid, 'stop', OWNER);
    const done = await until(async () => {
      const d = await doc(r._id);
      return d.enc?.plain_removed ? d : null;
    });
    expect(done).toMatchObject({ state: 'completed', enc: { state: 'encrypted', key_version: 1, error: null, attempts: 0 } });
    expect(h.stub.stored.has(r.name)).toBe(false);
    expect(readdirSync(dir)).toEqual([`${r.name}.bzrec`]);
    const plain = Buffer.from(`RIFF-stub-${r.name}`);
    expect(readFileSync(file(r)).includes('RIFF')).toBe(false);
    expect((await heard(r)).equals(plain)).toBe(true);
    expect(await audits('recording.encrypted')).toBe(1);
    expect((await rec().list({ limit: 5 })).recordings[0]!.encryption).toEqual({ state: 'encrypted', plainCopy: false, error: null });
  });

  it.each(['copying', 'copied', 'checked', 'renamed', 'recorded', 'plain_deleted'] as Step[])('a crash at "%s" loses nothing and is finished after a restart', async (at) => {
    const bytes = randomBytes(2 * CHUNK_SIZE + 99);
    const r = await seed(bytes, {}, { pending: true });
    let reached!: () => void;
    const there = new Promise<void>((res) => (reached = res));
    const dying = restarted({ step: (s) => (s === at ? (reached(), new Promise<void>(() => undefined)) : undefined) });
    void dying.runOnce();
    await there;
    // At the moment of the crash a complete copy exists and the normal reader finds it.
    expect((await heard(r)).equals(bytes)).toBe(true);
    if (at !== 'plain_deleted') expect(h.stub.stored.get(r.name)!.equals(bytes)).toBe(true);
    if (at === 'copying') writeFileSync(`${file(r)}.partial`, randomBytes(70_000)); // the copy was cut in the middle
    await drain(restarted());
    expect((await doc(r._id)).enc).toMatchObject({ state: 'encrypted', plain_removed: true, error: null });
    expect(h.stub.stored.size).toBe(0);
    expect(readdirSync(dir)).toEqual([`${r.name}.bzrec`]);
    expect((await heard(r)).equals(bytes)).toBe(true);
  });

  it('a copy that was damaged after the crash is made again from the plain file', async () => {
    const bytes = randomBytes(90_000);
    const r = await seed(bytes, {}, { pending: true });
    let reached!: () => void;
    const there = new Promise<void>((res) => (reached = res));
    void restarted({ step: (s) => (s === 'recorded' ? (reached(), new Promise<void>(() => undefined)) : undefined) }).runOnce();
    await there;
    const b = readFileSync(file(r));
    b[b.length - 1]! ^= 1;
    writeFileSync(file(r), b);
    await drain(restarted());
    expect(h.stub.stored.size).toBe(0);
    expect((await heard(r)).equals(bytes)).toBe(true);
  });

  describe('errors leave the plain file alone and are shown', () => {
    it('the plain file does not match its checksum', async () => {
      const r = await seed(randomBytes(500), { sha256: 'a'.repeat(64) }, { pending: true });
      await drain();
      const d = await doc(r._id);
      expect(d.enc).toMatchObject({ state: 'pending', attempts: 1, error: expect.stringContaining('checksum') });
      expect(d.enc!.next_attempt_at!.getTime()).toBeGreaterThan(Date.now() + 30_000);
      expect(h.stub.stored.has(r.name)).toBe(true);
      expect(readdirSync(dir)).toEqual([]);
      expect(await enc().view()).toMatchObject({ pending: 1, encrypted: 0, errorCount: 1, errors: [{ id: r._id, error: expect.stringContaining('checksum') }] });
      await retryNow(r);
      await drain();
      expect((await doc(r._id)).enc!.attempts).toBe(2);
      expect(await audits('recording.encryption_failed')).toBe(1);
    });

    it('Asterisk refuses to delete: encrypted, the plain copy is reported and removed later', async () => {
      const r = await seed(randomBytes(500), {}, { pending: true });
      h.stub.failNext(/DELETE \/recordings\/stored/, 500);
      await drain();
      expect((await doc(r._id)).enc).toMatchObject({ state: 'encrypted', plain_removed: false, attempts: 1 });
      expect(await enc().view()).toMatchObject({ encrypted: 1, plainCopies: 1, errorCount: 1 });
      await retryNow(r);
      await drain();
      expect((await doc(r._id)).enc).toMatchObject({ state: 'encrypted', plain_removed: true, error: null });
    });

    it('not enough disk space', async () => {
      const r = await seed(randomBytes(500), {}, { pending: true });
      await drain(restarted({ statfs: async () => ({ bavail: 100, bsize: 4096 }) }));
      expect((await doc(r._id)).enc).toMatchObject({ state: 'pending', error: expect.stringContaining('disk space') });
      expect(h.stub.stored.has(r.name)).toBe(true);
    });

    it('the folder is missing (the installer did not run): recording goes on, the panel says why', async () => {
      const r = await seed(randomBytes(500), {}, { pending: true });
      const s = restarted({ dir: join(dir, 'nowhere') });
      expect(await s.runOnce()).toBe(false);
      expect(await s.view()).toMatchObject({ available: false, problem: expect.stringContaining('install.sh --repair'), pending: 1 });
      expect((await doc(r._id)).enc!.attempts).toBe(0);
      await expect(s.control('start', OWNER)).rejects.toMatchObject({ code: 'conflict' });
    });

    it('Asterisk is not reachable: not an error of the recording', async () => {
      const r = await seed(randomBytes(500), {}, { pending: true });
      const s = new RecordingEncryptionService(h.db, h.ctx.audit, () => new Date(), () => null, { keyring: h.ctx.keyring, dir, rates: FAST });
      expect(await s.runOnce()).toBe(false);
      expect((await doc(r._id)).enc).toMatchObject({ state: 'pending', attempts: 0, error: null });
    });
  });

  it('switched off: nothing is encrypted or removed, what is encrypted stays usable', async () => {
    const bytes = randomBytes(500);
    const before = await seed(bytes, {}, { pending: true });
    await drain();
    const r = await seed(randomBytes(500), {}, { pending: true });
    const old = await seed(randomBytes(500));
    const s = restarted({ enabled: false });
    expect(await s.runOnce()).toBe(false);
    expect(h.stub.stored.has(r.name) && h.stub.stored.has(old.name)).toBe(true);
    expect(await s.view()).toMatchObject({ available: false, problem: expect.stringContaining('switched off'), plain: 1, pending: 1, encrypted: 1 });
    await expect(s.control('start', OWNER)).rejects.toMatchObject({ code: 'conflict' });
    (rec() as unknown as { encryption: RecordingEncryptionService }).encryption = s;
    expect((await heard(before)).equals(bytes)).toBe(true);
    addKey();
    expect(await s.rewrapAll()).toEqual({ rewrapped: 1, remaining: 0 });
    await rec().delete(before._id, OWNER);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('a running backup keeps the plain files until it is finished; a forgotten marker does not', async () => {
    const r = await seed(randomBytes(500), {}, { pending: true });
    writeFileSync(hold, '');
    await drain();
    expect((await doc(r._id)).enc).toMatchObject({ state: 'encrypted', plain_removed: false, error: null });
    expect(h.stub.stored.has(r.name)).toBe(true);
    expect((await enc().view()).heldByBackup).toBe(true);
    const old = new Date(Date.now() - 25 * 3_600_000);
    utimesSync(hold, old, old);
    await drain();
    expect(h.stub.stored.has(r.name)).toBe(false);
  });

  // ---------------------------------------------------------------- readers, with both kinds of file

  describe.each(['plain', 'encrypted'] as const)('readers with a file that is %s', (kind) => {
    const stored = async (bytes: Buffer, over: Partial<RecordingDoc> = {}) => {
      const r = await seed(bytes, over, { pending: kind === 'encrypted' });
      if (kind === 'encrypted') await drain();
      expect(h.stub.stored.has(r.name)).toBe(kind === 'plain');
      expect(existsSync(file(r))).toBe(kind === 'encrypted');
      return doc(r._id);
    };
    const play = async (r: RecordingDoc, range?: string, dl = false) => {
      const g = await rec().grantPlayback(r._id, 's1', OWNER);
      return rec().openAudio(r._id, new URL(g.url, 'http://x').searchParams.get('t')!, 's1', OWNER, dl, {}, parseRange(range));
    };

    it('playback and download, whole and in ranges', async () => {
      const bytes = randomBytes(CHUNK_SIZE + 1000);
      const r = await stored(bytes);
      const full = await play(r, undefined, true);
      expect(full.res.status).toBe(200);
      expect(full.res.headers.get('content-length')).toBe(String(bytes.length));
      expect(full.res.headers.get('accept-ranges')).toBe('bytes');
      expect(Buffer.from(await full.res.arrayBuffer()).equals(bytes)).toBe(true);
      full.release();
      const L = bytes.length;
      const good: [string, number, number][] = [
        ['bytes=0-', 0, L - 1],
        ['bytes=0-0', 0, 0],
        [`bytes=${CHUNK_SIZE - 1}-${CHUNK_SIZE}`, CHUNK_SIZE - 1, CHUNK_SIZE],
        [`bytes=${L - 1}-${L + 500}`, L - 1, L - 1],
        ['bytes=-44', L - 44, L - 1],
        [`bytes=-${L + 5}`, 0, L - 1],
      ];
      for (const [q, a, b] of good) {
        const p = await play(r, q);
        expect(p.res.status).toBe(206);
        expect(p.res.headers.get('content-range')).toBe(`bytes ${a}-${b}/${L}`);
        expect(p.res.headers.get('content-length')).toBe(String(b - a + 1));
        expect(Buffer.from(await p.res.arrayBuffer()).equals(bytes.subarray(a, b + 1))).toBe(true);
        p.release();
      }
      for (const q of [`bytes=${L}-`, 'bytes=-0']) {
        const p = await play(r, q);
        expect(p.res.status).toBe(416);
        expect(p.res.headers.get('content-range')).toBe(`bytes */${L}`);
        p.release();
      }
      for (const q of ['bytes=5-2', 'bytes=0-1,4-5', 'items=0-1', 'bytes=-']) {
        const p = await play(r, q);
        expect(p.res.status).toBe(200);
        p.release();
      }
    });

    it('an empty recording', async () => {
      const r = await stored(Buffer.alloc(0), { size_bytes: 0 });
      const p = await play(r);
      expect(p.res.status).toBe(200);
      expect((await p.res.arrayBuffer()).byteLength).toBe(0);
      p.release();
    });

    it.each([
      ['voicemail', { kind: 'voicemail', voicemail: { flow_id: 'f', node: 'n' } }],
      ['translated track', { kind: 'track', track: { role: 'translated', party: 'agent', lang: 'hi', channel_id: 'c1' } }],
    ] as [string, Partial<RecordingDoc>][])('%s', async (_name, over) => {
      const bytes = randomBytes(3000);
      const r = await stored(bytes, over);
      expect((await heard(r)).equals(bytes)).toBe(true);
      await rec().delete(r._id, OWNER);
      expect(h.stub.stored.size).toBe(0);
      expect(readdirSync(dir)).toEqual([]);
    });

    it('transcription gets the audio', async () => {
      const samples = new Int16Array(16_000).map((_, i) => Math.round(8000 * Math.sin(i / 20)));
      const r = await stored(encodeWav(samples, 16_000));
      let sent: Buffer | null = null;
      const jobs = new AiJobsService(
        h.db,
        { get: async () => ({ compliance: { acknowledged: true }, transcription: { mode: 'on_demand', providerId: 'p1', model: null, summaries: false, summaryProviderId: null } }) } as never,
        { stages: async () => ({ doc: { _id: 'p1', models: { stt: 'm' } }, stages: { sttBatch: { transcribe: async (wav: Buffer) => ((sent = wav), { segments: [{ text: 'hello', lang: 'en' }] }) } } }), noteSuccess: () => undefined } as never,
        { retentionDays: async () => 30, begin: async () => ({ _id: 't1' }), append: async () => true, complete: async () => undefined } as never,
        { ari: () => h.ctx.calls.ari(), on: () => undefined, appendEvent: async () => undefined },
        () => new Date(),
        () => undefined,
        5000,
        (x) => rec().openStored(x),
      );
      const jid = await jobs.enqueueTranscribe(r.session_id, r._id, null);
      expect(await jobs.runOnce()).toBe(true);
      expect(await h.db.col('ai_jobs').findOne({ _id: jid as never })).toMatchObject({ state: 'done', last_error: null });
      expect((sent as Buffer | null)!.equals(encodeWav(samples, 16_000))).toBe(true);
    });

    it('retention and the owner delete every copy; the row keeps no claim of a file', async () => {
      const a = await stored(randomBytes(100), { retention_until: new Date(Date.now() - 1000) });
      expect(await rec().sweep()).toEqual({ deleted: 1, errors: 0 });
      const b = await stored(randomBytes(100));
      await rec().delete(b._id, OWNER);
      expect(h.stub.stored.size).toBe(0);
      expect(readdirSync(dir)).toEqual([]);
      for (const r of [a, b]) {
        const d = await doc(r._id);
        expect(d.state).toBe('deleted');
        expect(d.enc).toBeUndefined();
      }
    });
  });

  it('deleting needs Asterisk only while a plain copy may exist', async () => {
    const a = await seed(randomBytes(100), {}, { pending: true });
    await drain();
    const b = await seed(randomBytes(100));
    await h.ctx.calls.stop();
    await rec().delete(a._id, OWNER);
    expect(existsSync(file(a))).toBe(false);
    await expect(rec().delete(b._id, OWNER)).rejects.toMatchObject({ code: 'runtime_unavailable' });
    expect((await doc(b._id)).state).toBe('completed');
  });

  it('deleting a recording that is being encrypted stops the copy and leaves nothing behind', async () => {
    const slow = restarted({ rates: { fresh: 200_000, convert: 1, convertWithCalls: 1 } });
    (rec() as unknown as { encryption: RecordingEncryptionService }).encryption = slow;
    const r = await seed(randomBytes(2_000_000), {}, { pending: true }); // 10 s at this rate
    const running = slow.runOnce();
    await until(() => existsSync(`${file(r)}.partial`));
    const t = Date.now();
    await rec().delete(r._id, OWNER);
    await running;
    expect(Date.now() - t).toBeLessThan(8000);
    expect((await doc(r._id)).state).toBe('deleted');
    expect(h.stub.stored.size).toBe(0);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('damage is explained before playback starts; a plain file under the same name is not served instead', async () => {
    const r = await seed(randomBytes(1000), {}, { pending: true });
    await drain();
    h.stub.stored.set(r.name, Buffer.from('planted'));
    const b = readFileSync(file(r));
    b[300]! ^= 1;
    writeFileSync(file(r), b);
    await expect(rec().grantPlayback(r._id, 's1', OWNER)).rejects.toMatchObject({ code: 'recording_unreadable', message: expect.stringContaining('damaged') });
    unlinkSync(file(r));
    await expect(rec().openStored(await doc(r._id))).rejects.toMatchObject({ code: 'recording_unreadable', message: expect.stringContaining('missing') });
  });

  it('seeking works for the length of the recording; one audit entry per grant, every whole download has its own', async () => {
    const clock = { ms: Date.now() };
    const r = await seed(randomBytes(1000), { duration_s: 3600 }, { pending: true });
    await drain();
    (rec() as unknown as { now: () => Date }).now = () => new Date(clock.ms);
    const token = async () => new URL((await rec().grantPlayback(r._id, 's1', OWNER)).url, 'http://x').searchParams.get('t')!;
    const get = async (t: string, range: string | undefined, sess = 's1') => (await rec().openAudio(r._id, t, sess, OWNER, false, {}, parseRange(range))).release();
    const t = await token();
    for (const q of ['bytes=0-', 'bytes=5-', 'bytes=900-']) await get(t, q);
    expect(await audits('recording.audio_served')).toBe(1);
    clock.ms += 30 * 60_000;
    await get(t, 'bytes=10-');
    await expect(get(t, 'bytes=10-', 's2')).rejects.toMatchObject({ code: 'not_found' });
    clock.ms += 40 * 60_000;
    await expect(get(t, 'bytes=10-')).rejects.toMatchObject({ code: 'not_found' });
    const unused = await token();
    clock.ms += 6 * 60_000;
    await expect(get(unused, 'bytes=0-')).rejects.toMatchObject({ code: 'not_found' });
    const u = await token();
    await get(u, undefined);
    await get(u, undefined);
    expect(await audits('recording.audio_served')).toBe(3);
  });

  // ---------------------------------------------------------------- older recordings

  describe('conversion of older recordings', () => {
    it('nothing happens to them before the owner starts it', async () => {
      const r = await seed(randomBytes(100));
      await drain();
      expect((await doc(r._id)).enc).toBeUndefined();
      expect(h.stub.stored.has(r.name)).toBe(true);
      expect(await enc().view()).toMatchObject({ plain: 1, encrypted: 0, conversion: null });
    });

    it('start, pause, resume, finish: progress, one problem reported, audited as one run', async () => {
      const bytes = Array.from({ length: 4 }, () => randomBytes(5000));
      const all: RecordingDoc[] = [];
      for (const b of bytes) all.push(await seed(b));
      const bad = await seed(randomBytes(10), { sha256: 'b'.repeat(64) });
      await expect(enc().control('pause', OWNER)).rejects.toMatchObject({ code: 'conflict' });
      expect((await enc().control('start', OWNER)).conversion).toMatchObject({ state: 'running', total: 5, finishedAt: null });
      expect(await enc().runOnce()).toBe(true);
      expect(await enc().view()).toMatchObject({ plain: 4 });
      await enc().control('pause', OWNER);
      await drain();
      expect(await enc().view()).toMatchObject({ plain: 4, conversion: { state: 'paused', total: 5 } });
      await enc().control('start', OWNER);
      await drain(restarted()); // the run survives a restart
      expect(await enc().view()).toMatchObject({ plain: 0, encrypted: 4, pending: 1, errorCount: 1, errors: [{ id: bad._id }], conversion: { state: 'done', total: 5, finishedAt: expect.any(String) } });
      for (const [i, r] of all.entries()) expect((await heard(r)).equals(bytes[i]!)).toBe(true);
      expect(h.stub.stored.has(bad.name)).toBe(true);
      expect([await audits('recording.encryption.conversion_started'), await audits('recording.encryption.conversion_paused'), await audits('recording.encryption.conversion_finished'), await audits('recording.encrypted')]).toEqual([2, 1, 1, 0]);
      await expect(enc().control('start', OWNER)).rejects.toMatchObject({ code: 'conflict' });
    });

    it('is slower while calls are live, and pauses when the disk is nearly full', async () => {
      await seed(randomBytes(60_000));
      const s = restarted({ rates: { fresh: 1e12, convert: 1e12, convertWithCalls: 120_000 } });
      const c = await h.startCall({ context: 'bz-internal', exten: '1002', caller: '1001', args: ['ep', 'bob'] });
      await h.connect(c);
      await s.control('start', OWNER);
      const t = Date.now();
      await s.runOnce(); // written and read back: 120 kB at 120 kB/s
      expect(Date.now() - t).toBeGreaterThan(800);
      await seed(randomBytes(10));
      await s.control('start', OWNER);
      await drain(restarted({ statfs: async () => ({ bavail: 1, bsize: 4096 }) }));
      expect(await s.view()).toMatchObject({ plain: 1, conversion: { state: 'paused', problem: expect.stringContaining('disk space') } });
    });

    it('a row whose file is gone is reported, not repeated for ever', async () => {
      const r = await seed(randomBytes(10), {}, { stored: false });
      await enc().control('start', OWNER);
      await drain();
      expect((await doc(r._id)).enc).toMatchObject({ state: 'missing', error: expect.any(String) });
      expect(await enc().view()).toMatchObject({ missing: 1, conversion: { state: 'done' } });
    });
  });

  // ---------------------------------------------------------------- key rotation and restore

  it('rotation re-wraps the keys of every file and says which versions are still needed', async () => {
    const bytes = randomBytes(70_000);
    const a = await seed(bytes, {}, { pending: true });
    const b = await seed(randomBytes(10), {}, { pending: true });
    await drain();
    expect([await enc().versionsInUse(), await enc().staleCount()]).toEqual([[1], 0]);
    addKey();
    expect([await enc().versionsInUse(), await enc().staleCount()]).toEqual([[1], 2]);
    const audio = readFileSync(file(a)).subarray(256);
    expect(await enc().rewrapAll(-1)).toEqual({ rewrapped: 0, remaining: 2 }); // out of time: the worker does it
    expect((await heard(a)).equals(bytes)).toBe(true);
    await enc().runOnce();
    expect(await enc().staleCount()).toBe(1);
    expect(await enc().rewrapAll()).toEqual({ rewrapped: 1, remaining: 0 });
    expect(await enc().versionsInUse()).toEqual([2]);
    for (const r of [a, b]) expect((await inspectRecordingFile(file(r))).slots.map((s) => s.version)).toEqual([2]);
    expect(readFileSync(file(a)).subarray(256).equals(audio)).toBe(true);
    expect((await heard(a)).equals(bytes)).toBe(true);
  });

  describe('after a restore', () => {
    it('database from before the encryption, files from after it: the files are found again', async () => {
      const bytes = randomBytes(5000);
      const r = await seed(bytes, {}, { pending: true });
      await drain();
      await rows().updateOne({ _id: r._id }, { $unset: { enc: '' } });
      expect((await heard(r)).equals(bytes)).toBe(true); // readable at once
      await drain(restarted());
      expect((await doc(r._id)).enc).toMatchObject({ state: 'encrypted', plain_removed: true });
      expect((await heard(r)).equals(bytes)).toBe(true);
    });

    it('a file from before a rotation is re-wrapped', async () => {
      const r = await seed(randomBytes(100), {}, { pending: true });
      await drain();
      const old = readFileSync(file(r));
      addKey();
      await enc().rewrapAll();
      writeFileSync(file(r), old);
      const s = restarted();
      await s.reconcile();
      expect([await s.versionsInUse(), await s.staleCount()]).toEqual([[1], 1]);
      await drain(s);
      expect(await s.versionsInUse()).toEqual([2]);
    });

    it('files of a server with another master key: refused with the reason, kept on disk', async () => {
      const r = await seed(randomBytes(100), {}, { pending: true });
      await drain();
      unlinkSync(file(r));
      const foreign = new RecordingKeys({ current: 1, keys: new Map([[1, randomBytes(32)]]) });
      await encryptRecording(
        file(r),
        r._id,
        (async function* () {
          yield randomBytes(100);
        })(),
        foreign,
      );
      const s = restarted();
      await drain(s);
      const v = await s.view();
      expect(v).toMatchObject({ encrypted: 1, errorCount: 1 });
      expect(v.errors[0]!.error).toMatch(/master key version 1 \(fingerprint [0-9a-f]{16}\), which this server does not have/);
      await expect(rec().grantPlayback(r._id, 's1', OWNER)).rejects.toMatchObject({ code: 'recording_unreadable', message: expect.stringContaining('does not have') });
      expect(existsSync(file(r))).toBe(true);
      expect(await s.filesUnderThisKey()).toBe(0);
    });

    it('a lost file is reported as missing and found again when it comes back', async () => {
      const bytes = randomBytes(100);
      const r = await seed(bytes, {}, { pending: true });
      await drain();
      const saved = readFileSync(file(r));
      unlinkSync(file(r));
      await drain(restarted());
      expect((await doc(r._id)).enc).toMatchObject({ state: 'missing' });
      writeFileSync(file(r), saved);
      await drain(restarted());
      expect((await doc(r._id)).enc).toMatchObject({ state: 'encrypted', plain_removed: true, error: null });
      expect((await heard(r)).equals(bytes)).toBe(true);
    });

    it('a file without a row is kept, counted, and its key version stays needed', async () => {
      const r = await seed(randomBytes(100), {}, { pending: true });
      await drain();
      await rows().deleteOne({ _id: r._id });
      addKey();
      const s = restarted();
      await s.reconcile();
      expect(existsSync(file(r))).toBe(true);
      expect(await s.view()).toMatchObject({ orphanFiles: 1, keyVersions: [1], currentKeyVersion: 2 });
      expect(await s.filesUnderThisKey()).toBe(1);
    });
  });
});
