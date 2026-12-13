import { randomUUID } from 'node:crypto';
import { makeOpsHarness, type OpsHarness } from '../support/ops-harness';

const META = { ip: '127.0.0.1', requestId: 'r1' };
const OWNER = { source: 'owner' as const, actorId: 'o1' };

describe('compliance', () => {
  let h: OpsHarness;
  beforeEach(async () => {
    h = await makeOpsHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it('keeps an opt-out list that applications and the owner can add to', async () => {
    const c = h.ops.compliance;
    const a = await c.add({ number: '+91 98765-43210', scope: 'automated', reason: 'asked to stop' }, { source: 'application', actorId: 'app1', appId: 'app1' }, META);
    expect(a.created).toBe(true);
    expect(a.entry.number).toBe('+919876543210');
    const again = await c.add({ number: '+919876543210' }, OWNER, META);
    expect(again.created).toBe(false);
    await expect(c.add({ number: '9876543210' }, OWNER, META)).rejects.toMatchObject({ code: 'invalid_number' });
    expect(await c.isOptedOut('+919876543210', 'automated')).toEqual({ optedOut: true, scope: 'automated' });
    expect((await c.isOptedOut('+919876543210', 'any')).optedOut).toBe(false);
    await c.add({ number: '+919876543210', scope: 'all' }, OWNER, META); // only gets stronger
    expect((await c.isOptedOut('+919876543210', 'any')).optedOut).toBe(true);
    expect((await c.isOptedOut('+919000000000', 'any')).optedOut).toBe(false);
    expect((await c.list(undefined, undefined, 10)).items).toHaveLength(1);
    await c.remove('+919876543210', 'o1', META);
    await expect(c.remove('+919876543210', 'o1', META)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('ignores an expired entry', async () => {
    const c = h.ops.compliance;
    await c.add({ number: '+919876543210', scope: 'all', expiresAt: '2026-12-10T10:30:00Z' }, OWNER, META);
    expect((await c.isOptedOut('+919876543210', 'any')).optedOut).toBe(true);
    h.clock.now = new Date('2026-12-10T11:00:00Z');
    expect((await c.isOptedOut('+919876543210', 'any')).optedOut).toBe(false);
  });

  it('imports a CSV and reports invalid lines', async () => {
    const r = await h.ops.compliance.importCsv({ csv: 'number,scope,reason\n+919876543210,all,dnc\n+919876543211\nnot-a-number\n+919876543211\n+919876543212,maybe' }, 'o1', META);
    expect(r.added).toBe(2);
    expect(r.invalid.map((i) => i.line)).toEqual([4, 6]);
    const again = await h.ops.compliance.importCsv({ csv: '+919876543210' }, 'o1', META);
    expect(again).toMatchObject({ added: 0, skipped: 1 });
  });

  it('stores settings and shows the recording disclosure read-only', async () => {
    const v = await h.ops.compliance.setSettings({ aiDisclosure: { required: true, text: 'This call is handled by an AI assistant.' }, retention: { callSessionsDays: 365, cdrDays: null, usageRecordsDays: null, paused: false } }, 'o1', META);
    expect(v.aiDisclosure.text).toContain('AI assistant');
    expect(v.recording).toMatchObject({ announce: true, promptAvailable: true });
    await expect(h.ops.compliance.setSettings({ aiDisclosure: { required: true, text: 'x' }, retention: { callSessionsDays: 0, cdrDays: null, usageRecordsDays: null, paused: false } }, 'o1', META)).rejects.toThrow();
  });

  const session = (over: Record<string, unknown> = {}) => ({
    _id: randomUUID(),
    state: 'completed',
    direction: 'inbound',
    a_channel_id: 'ch-' + randomUUID(),
    from: '+919876543210',
    to: '+911140000001',
    did: '+911140000001',
    caller_id_presented: null,
    legs: [{ channel_id: 'x', number: '+919876543210' }],
    created_at: new Date('2026-12-01T00:00:00Z'),
    ended_at: new Date('2026-12-01T00:05:00Z'),
    version: 1,
    ...over,
  });

  it('erases a number from sessions and CDR, deletes recordings, and keeps the audit trail clean', async () => {
    const s1 = session();
    const s2 = session({ from: '+911234567890', legs: [{ channel_id: 'y', number: '+911234567890' }] });
    await h.store.col('call_sessions').insertMany([s1, s2] as never[]);
    await h.store.col('recordings').insertOne({ _id: 'rec-1', session_id: s1._id, name: 'bz-' + s1._id + '-1', format: 'wav', state: 'completed', started_by: 'policy', consent: { required: true, announced: true }, started_at: new Date(), deleted_at: null } as never);
    await h.store.col('cdr_records').insertOne({ _id: 'a'.repeat(64), uniqueid: 'u', start: new Date(), end: new Date(), ingested_at: new Date(), src: '+919876543210', dst: '+911140000001', clid: '"X" <+919876543210>' } as never);
    await expect(h.ops.compliance.createRequest({ type: 'erasure', number: '+919876543210', confirm: 'ERASE 0000' }, 'o1', META)).rejects.toMatchObject({ code: 'confirmation_mismatch' });
    const d0 = new Date('2026-12-01T00:00:00Z');
    const tr = (id: string, sid: string) => ({ _id: id, call_session_id: sid, source: 'post_call', state: 'complete', ai_generated: true, app_id: null, tenant_id: null, languages: ['en'], created_at: d0, expires_at: d0 });
    await h.store.col('transcripts').insertMany([tr('t1', s1._id), tr('t2', s2._id)] as never[]);
    const sg = (id: string, t: string, sid: string) => ({ _id: id, transcript_id: t, call_session_id: sid, seq: 0, speaker: 'caller', text: 'hello', kind: 'stt', ai_generated: true, start_ms: 0, end_ms: 1, created_at: d0, expires_at: d0 });
    await h.store.col('transcript_segments').insertMany([sg('g1', 't1', s1._id), sg('g2', 't2', s2._id)] as never[]);
    const sm = (id: string, t: string, sid: string) => ({ _id: id, transcript_id: t, call_session_id: sid, text: 'sum', language: 'en', ai_generated: true, label: 'AI', provider_id: null, model: null, created_at: d0, expires_at: d0 });
    await h.store.col('summaries').insertMany([sm('m1', 't1', s1._id), sm('m2', 't2', s2._id)] as never[]);
    const r = await h.ops.compliance.createRequest({ type: 'erasure', number: '+919876543210', confirm: 'ERASE 3210' }, 'o1', META);
    expect(r.state).toBe('completed');
    expect(r.counts).toMatchObject({ sessions: 1, recordingsDeleted: 1, cdr: 1, transcriptsDeleted: 1 });
    // The subject's transcript, segments and summary are gone; another caller's remain.
    expect(await h.store.col('transcripts').find({}).toArray()).toMatchObject([{ _id: 't2' }]);
    expect(await h.store.col('transcript_segments').find({}).toArray()).toMatchObject([{ _id: 'g2' }]);
    expect(await h.store.col('summaries').find({}).toArray()).toMatchObject([{ _id: 'm2' }]);
    expect(h.deleted).toEqual(['rec-1']);
    const after = (await h.store.col('call_sessions').findOne({ _id: s1._id } as never)) as unknown as { from: string; legs: { number: string }[] };
    expect(after.from).toMatch(/^redacted:[0-9a-f]{8}$/);
    expect(after.legs[0]!.number).toBe(after.from);
    const other = (await h.store.col('call_sessions').findOne({ _id: s2._id } as never)) as unknown as { from: string };
    expect(other.from).toBe('+911234567890');
    const cdr = (await h.store.col('cdr_records').findOne({})) as unknown as { src: string; clid: string };
    expect(cdr.src).toMatch(/^redacted:/);
    expect(cdr.clid).not.toContain('9876543210');
    expect(JSON.stringify(r)).not.toContain('9876543210');
    expect(r.subjectMasked).toMatch(/^\+91\*+3210$/);
  });

  it('exports a number with a one-time ten-minute link', async () => {
    await h.store.col('call_sessions').insertOne(session() as never);
    const r = await h.ops.compliance.createRequest({ type: 'export', number: '+919876543210' }, 'o1', META);
    expect(r.state).toBe('completed');
    const token = /t=([A-Za-z0-9_-]+)/.exec(r.downloadUrl!)![1]!;
    await expect(h.ops.compliance.download(r.id, 'wrong-token-wrong-token-1234', 'o1', META)).rejects.toMatchObject({ code: 'not_found' });
    const f = await h.ops.compliance.download(r.id, token, 'o1', META);
    expect(JSON.parse(f.body).sessions).toHaveLength(1);
    await expect(h.ops.compliance.download(r.id, token, 'o1', META)).rejects.toMatchObject({ code: 'not_found' });
    const again = await h.ops.compliance.createRequest({ type: 'export', number: '+919876543210' }, 'o1', META);
    const t2 = /t=([A-Za-z0-9_-]+)/.exec(again.downloadUrl!)![1]!;
    h.clock.now = new Date(h.clock.now.getTime() + 11 * 60_000);
    await expect(h.ops.compliance.download(again.id, t2, 'o1', META)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('applies retention in batches, never touches the ledger and honours pause', async () => {
    const old = new Date('2025-01-01T00:00:00Z');
    await h.store.col('call_sessions').insertMany([session({ ended_at: old }), session({ ended_at: old }), session()] as never[]);
    await h.store.col('call_sessions').insertOne(session({ state: 'active', ended_at: null }) as never);
    await h.ops.compliance.setSettings({ aiDisclosure: { required: true, text: '' }, retention: { callSessionsDays: 30, cdrDays: null, usageRecordsDays: null, paused: true } }, 'o1', META);
    const paused = await h.ops.retention.run('owner', 'o1', META);
    expect(paused.counts).toEqual({});
    expect(await h.store.col('call_sessions').countDocuments({})).toBe(4);
    await h.ops.compliance.setSettings({ aiDisclosure: { required: true, text: '' }, retention: { callSessionsDays: 30, cdrDays: null, usageRecordsDays: null, paused: false } }, 'o1', META);
    const run = await h.ops.retention.run('owner', 'o1', META);
    expect(run.counts.callSessions).toBe(2); // the two old ones; the 9-day-old and the live session stay
    expect(await h.store.col('call_sessions').countDocuments({})).toBe(2);
  });
});
