import { randomBytes } from 'node:crypto';
import { AuditLog } from '../../src/security/audit-log';
import { TranscriptService } from '../../src/ai/transcripts.service';
import { TranscriptCrypto } from '../../src/ai/transcript-crypto';
import { MIGRATIONS } from '../../src/database/migrations';
import { createTestStore, type TestStore } from '../support/mongo-db';

describe('transcripts encrypted at rest (AI-08, 0015_transcript_crypto)', () => {
  let store: TestStore;
  let svc: TranscriptService;
  const now = () => new Date('2026-12-12T10:00:00Z');
  const key = randomBytes(32);
  const seg = (text: string, tr?: string) => ({ speaker: 'caller' as const, text, kind: 'stt' as const, startMs: 0, endMs: 900, ...(tr ? { lang: 'hi', translation: { lang: 'en', text: tr } } : {}) });
  const raw = (id: string) => store.db.collection('transcript_segments').find({ transcript_id: id }).sort({ seq: 1 }).toArray();

  beforeEach(async () => {
    store = await createTestStore();
    svc = new TranscriptService(store, new AuditLog(store, now), now, new TranscriptCrypto(key));
  });
  afterEach(async () => store.close());

  it('registers the migration', () => {
    expect(MIGRATIONS.map((m) => m.id)).toContain('0015_transcript_crypto');
  });

  it('stores ciphertext only and decrypts on read, including the translation and the summary', async () => {
    const t = await svc.begin({ callSessionId: 'c1', source: 'translation', appId: null, tenantId: null, languages: ['hi', 'en'] });
    await svc.append(t, 0, seg('mera account number 12345', 'my account number 12345'));
    await svc.append(t, 1, seg('dhanyavaad'));
    await svc.complete(t._id, 2);
    await svc.putSummary({ transcript: t, text: 'Customer asked about account 12345', language: 'en', providerId: 'p', model: 'm' });
    const rows = await raw(t._id);
    const dump = JSON.stringify(rows) + JSON.stringify(await store.db.collection('summaries').find({}).toArray());
    expect(dump).not.toMatch(/account number|dhanyavaad|12345/);
    expect(rows[0]!.enc).toBeDefined();
    const v = await svc.get(t._id);
    expect(v.segments.map((s) => s.text)).toEqual(['mera account number 12345', 'dhanyavaad']);
    expect(v.segments[0]!.translation).toEqual({ lang: 'en', text: 'my account number 12345' });
    expect(v.summary!.text).toBe('Customer asked about account 12345');
    expect((await svc.segmentsOf(t._id))[1]!.text).toBe('dhanyavaad');
  });

  it('rejects a row moved to another position or read with another key', async () => {
    const t = await svc.begin({ callSessionId: 'c2', source: 'ai_agent', appId: null, tenantId: null, languages: ['en'] });
    await svc.append(t, 0, seg('first'));
    await svc.append(t, 1, seg('second'));
    const [a] = await raw(t._id);
    await store.db.collection('transcript_segments').updateOne({ transcript_id: t._id, seq: 1 }, { $set: { enc: a!.enc } });
    // The altered row is marked unavailable; the readable rows stay readable and nothing is lost.
    expect((await svc.get(t._id)).segments.map((x) => x.text)).toEqual(['first', '[unavailable]']);
    const other = new TranscriptService(store, new AuditLog(store, now), now, new TranscriptCrypto(randomBytes(32)));
    expect((await other.get(t._id)).segments.map((x) => x.text)).toEqual(['[unavailable]', '[unavailable]']);
    expect(JSON.stringify(await raw(t._id))).not.toMatch(/\[unavailable\]/);
  });

  it('migrates old plaintext rows without loss; every row is readable at every point of an interrupted run', async () => {
    const t = await svc.begin({ callSessionId: 'c3', source: 'ai_agent', appId: null, tenantId: null, languages: ['en'] });
    const col = store.db.collection('transcript_segments');
    const base = { transcript_id: t._id, call_session_id: 'c3', speaker: 'caller', kind: 'stt', ai_generated: true, start_ms: 0, end_ms: 1, created_at: now(), expires_at: t.expires_at };
    for (let i = 0; i < 5; i++) await col.insertOne({ _id: `old-${i}`, seq: i, text: `old text ${i}`, ...(i === 2 ? { translation: { lang: 'en', text: 'translated two' } } : {}), ...base } as never);
    await store.db.collection('summaries').insertOne({ _id: 'sum1', call_session_id: 'c3', transcript_id: t._id, text: 'old summary', language: 'en', ai_generated: true, label: 'x', provider_id: 'p', model: 'm', created_at: now(), expires_at: t.expires_at } as never);
    const texts = async () => (await svc.get(t._id)).segments.map((s) => s.text);
    const expected = [0, 1, 2, 3, 4].map((i) => `old text ${i}`);
    expect(await texts()).toEqual(expected);

    // Interrupted run: only part of the rows converted (simulated by running the real per-row step on a subset).
    const failing = Object.create(svc) as TranscriptService;
    let calls = 0;
    const realOne = col.updateOne.bind(col);
    const spy = jest.spyOn(Object.getPrototypeOf(col), 'updateOne').mockImplementation(function (this: unknown, ...a: unknown[]) {
      if (++calls === 3) throw new Error('crash');
      return (realOne as unknown as (...x: unknown[]) => unknown)(...a);
    } as never);
    await expect(failing.encryptExisting(2)).rejects.toThrow('crash');
    spy.mockRestore();
    const mid = await raw(t._id);
    expect(mid.filter((r) => r.enc).length).toBe(2);
    expect(mid.filter((r) => !r.enc).length).toBe(3);
    expect(await texts()).toEqual(expected);

    expect(await svc.encryptExisting()).toEqual({ segments: 3, summaries: 1 });
    expect(await svc.encryptExisting()).toEqual({ segments: 0, summaries: 0 });
    expect((await raw(t._id)).every((r) => r.enc && r.text === '' && !('translation' in r))).toBe(true);
    expect(await texts()).toEqual(expected);
    const v = await svc.get(t._id);
    expect(v.segments[2]!.translation).toEqual({ lang: 'en', text: 'translated two' });
    expect(v.summary!.text).toBe('old summary');
    expect(JSON.stringify(await raw(t._id))).not.toContain('old text');
  });
});
