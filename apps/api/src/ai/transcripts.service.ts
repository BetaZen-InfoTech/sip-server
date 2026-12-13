import { randomUUID } from 'node:crypto';
import type { Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import type { RequestMeta } from '../jobs/job.service';
import { aiCol } from './db';
import { AiError } from './errors';
import type { SegmentMsg } from './media/protocol';
import { TranscriptCrypto, type EncBlob } from './transcript-crypto';

export const SUMMARY_LABEL = 'AI-generated summary. It may contain errors.';
export const MAX_SEGMENTS = 2000;

export interface TranscriptDoc {
  _id: string;
  call_session_id: string;
  source: 'ai_agent' | 'translation' | 'post_call';
  state: 'live' | 'complete' | 'failed';
  ai_generated: true;
  app_id: string | null;
  tenant_id: string | null;
  languages: string[];
  created_at: Date;
  expires_at: Date;
  ai_session_id?: string;
  translation_session_id?: string;
  recording_id?: string;
  provider_id?: string;
  model?: string;
  segment_count?: number;
  completed_at?: Date;
}
export interface SegmentDoc {
  _id: string;
  transcript_id: string;
  call_session_id: string;
  seq: number;
  speaker: 'caller' | 'agent' | 'ai' | 'mixed';
  text: string;
  kind: 'stt' | 'ai_speech';
  ai_generated: boolean;
  start_ms: number;
  end_ms: number;
  created_at: Date;
  expires_at: Date;
  lang?: string;
  translation?: { lang: string; text: string };
  /** Encrypted text (AI-08): when present `text` is '' and the text and translation live only in here. */
  enc?: EncBlob;
  confidence?: number;
  interrupted?: boolean;
  latency_ms?: number;
}
export interface SummaryDoc {
  _id: string;
  call_session_id: string;
  transcript_id: string;
  text: string;
  language: string;
  ai_generated: true;
  label: string;
  provider_id: string;
  model: string;
  created_at: Date;
  expires_at: Date;
  enc?: EncBlob;
}

export interface SegmentView {
  seq: number;
  speaker: SegmentDoc['speaker'];
  lang: string | null;
  text: string;
  translation: { lang: string; text: string } | null;
  startMs: number;
  endMs: number;
  confidence: number | null;
  aiGenerated: boolean;
  interrupted: boolean;
  latencyMs: number | null;
}
export interface SummaryView { id: string; text: string; language: string; aiGenerated: true; label: string; providerName: string; model: string; createdAt: string }
export interface TranscriptView {
  id: string;
  callId: string;
  source: TranscriptDoc['source'];
  state: TranscriptDoc['state'];
  aiGenerated: true;
  languages: string[];
  providerName: string | null;
  model: string | null;
  createdAt: string;
  completedAt: string | null;
  retentionUntil: string | null;
  segments: SegmentView[];
  summary: SummaryView | null;
}

export function transcriptView(d: TranscriptDoc, providerName: string | null = null): TranscriptView {
  return { id: d._id, callId: d.call_session_id, source: d.source, state: d.state, aiGenerated: true, languages: d.languages, providerName, model: d.model ?? null, createdAt: d.created_at.toISOString(), completedAt: d.completed_at ? d.completed_at.toISOString() : null, retentionUntil: d.expires_at.toISOString(), segments: [], summary: null };
}
export function segmentView(s: SegmentDoc): SegmentView {
  return { seq: s.seq, speaker: s.speaker, lang: s.lang ?? null, text: s.text, translation: s.translation ?? null, startMs: s.start_ms, endMs: s.end_ms, confidence: s.confidence ?? null, aiGenerated: s.ai_generated, interrupted: s.interrupted === true, latencyMs: s.latency_ms ?? null };
}

export class TranscriptService {
  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
    private readonly crypto: TranscriptCrypto,
  ) {}

  private sealSegment(d: SegmentDoc): SegmentDoc {
    const enc = this.crypto.seal({ text: d.text, ...(d.translation ? { translation: d.translation } : {}) }, TranscriptCrypto.segmentAad(d.transcript_id, d.seq));
    const { translation: _t, ...rest } = d;
    return { ...rest, text: '', enc };
  }
  /** Plaintext rows (written before 0015 and not yet migrated) are returned as they are. */
  private openSegment(d: SegmentDoc): SegmentDoc {
    if (!d.enc) return d;
    let p: { text: string; translation?: { lang: string; text: string } };
    try {
      p = this.crypto.open(d.enc, TranscriptCrypto.segmentAad(d.transcript_id, d.seq));
    } catch {
      // One altered or unreadable row must not hide the rest of the transcript; the row stays in the database untouched.
      const { enc: _x, translation: _y, ...bad } = d;
      return { ...bad, text: '[unavailable]' };
    }
    const { enc: _e, ...rest } = d;
    return { ...rest, text: p.text, ...(p.translation ? { translation: p.translation } : {}) };
  }
  private sealSummary(d: SummaryDoc): SummaryDoc {
    return { ...d, text: '', enc: this.crypto.seal({ text: d.text }, TranscriptCrypto.summaryAad(d.transcript_id)) };
  }
  private openSummary(d: SummaryDoc): SummaryDoc {
    if (!d.enc) return d;
    try {
      const { enc, ...rest } = d;
      return { ...rest, text: this.crypto.open<{ text: string }>(enc, TranscriptCrypto.summaryAad(d.transcript_id)).text };
    } catch {
      throw new AiError('transcript_not_available', 'a transcript summary cannot be decrypted (wrong key or altered data)');
    }
  }

  /**
   * Encrypts the rows written before 0015_transcript_crypto (ADR-113). Each row is replaced by one atomic
   * single-document update guarded on "not yet encrypted", so a row is readable (plaintext or encrypted) at every
   * moment, a crash loses nothing, and a second run continues where the first stopped. Returns the rows converted.
   */
  async encryptExisting(batch = 200): Promise<{ segments: number; summaries: number }> {
    let segments = 0;
    let summaries = 0;
    for (;;) {
      const rows = await this.s().find({ enc: { $exists: false } }, { limit: batch }).toArray();
      if (!rows.length) break;
      for (const r of rows) {
        const sealed = this.sealSegment(r);
        const res = await this.s().updateOne({ _id: r._id, enc: { $exists: false } }, { $set: { text: '', enc: sealed.enc }, $unset: { translation: '' } });
        if (res.modifiedCount) segments++;
      }
    }
    for (;;) {
      const rows = await this.sm().find({ enc: { $exists: false } }, { limit: batch }).toArray();
      if (!rows.length) break;
      for (const r of rows) {
        const sealed = this.sealSummary(r);
        const res = await this.sm().updateOne({ _id: r._id, enc: { $exists: false } }, { $set: { text: '', enc: sealed.enc } });
        if (res.modifiedCount) summaries++;
      }
    }
    return { segments, summaries };
  }

  private t() {
    return aiCol<TranscriptDoc>(this.store, 'transcripts');
  }
  private s() {
    return aiCol<SegmentDoc>(this.store, 'transcript_segments');
  }
  private sm() {
    return aiCol<SummaryDoc>(this.store, 'summaries');
  }

  async retentionDays(): Promise<number> {
    const d = await aiCol<{ _id: string; value?: { retentionDays?: number } }>(this.store, 'server_settings').findOne({ _id: 'ai.transcription' });
    const n = d?.value?.retentionDays;
    return typeof n === 'number' && n >= 1 ? n : 90;
  }

  expiry(days: number, from = this.now()): Date {
    return new Date(from.getTime() + days * 86_400_000);
  }

  async begin(i: { callSessionId: string; source: TranscriptDoc['source']; appId: string | null; tenantId: string | null; languages: string[]; aiSessionId?: string; translationSessionId?: string; recordingId?: string; providerId?: string; model?: string; retentionDays?: number }): Promise<TranscriptDoc> {
    const days = i.retentionDays ?? (await this.retentionDays());
    const now = this.now();
    const doc: TranscriptDoc = {
      _id: randomUUID(), call_session_id: i.callSessionId, source: i.source, state: 'live', ai_generated: true, app_id: i.appId, tenant_id: i.tenantId, languages: i.languages, created_at: now, expires_at: this.expiry(days, now), segment_count: 0,
      ...(i.aiSessionId ? { ai_session_id: i.aiSessionId } : {}), ...(i.translationSessionId ? { translation_session_id: i.translationSessionId } : {}), ...(i.recordingId ? { recording_id: i.recordingId } : {}), ...(i.providerId ? { provider_id: i.providerId } : {}), ...(i.model ? { model: i.model } : {}),
    };
    await this.t().insertOne(doc);
    return doc;
  }

  /** Appends one segment (best effort beyond the cap of 2000). Text over 4000 characters is cut. */
  async append(t: Pick<TranscriptDoc, '_id' | 'call_session_id' | 'expires_at'>, seq: number, m: SegmentMsg): Promise<boolean> {
    if (seq >= MAX_SEGMENTS) return false;
    const doc: SegmentDoc = {
      _id: randomUUID(), transcript_id: t._id, call_session_id: t.call_session_id, seq, speaker: m.speaker, text: m.text.slice(0, 4000), kind: m.kind,
      ai_generated: m.kind === 'ai_speech' || m.kind === 'stt' || !!m.translation, start_ms: Math.max(0, Math.round(m.startMs)), end_ms: Math.max(0, Math.round(m.endMs)), created_at: this.now(), expires_at: t.expires_at,
      ...(m.lang ? { lang: m.lang } : {}), ...(m.translation ? { translation: { lang: m.translation.lang, text: m.translation.text.slice(0, 4000) } } : {}),
      ...(m.confidence !== undefined ? { confidence: m.confidence } : {}), ...(m.interrupted ? { interrupted: true } : {}), ...(m.latencyMs !== undefined ? { latency_ms: m.latencyMs } : {}),
    };
    await this.s().insertOne(this.sealSegment(doc));
    return true;
  }

  async complete(id: string, segmentCount: number, state: 'complete' | 'failed' = 'complete'): Promise<void> {
    await this.t().updateOne({ _id: id }, { $set: { state, completed_at: this.now(), segment_count: segmentCount } });
  }

  async get(id: string, o: { appId?: string | null; segments?: boolean } = {}): Promise<TranscriptView> {
    const d = await this.t().findOne({ _id: id });
    if (!d || (o.appId !== undefined && d.app_id !== o.appId)) throw new AiError('not_found', 'transcript not found');
    const v = await this.withNames(d);
    if (o.segments !== false) v.segments = (await this.s().find({ transcript_id: id }, { sort: { seq: 1 }, limit: MAX_SEGMENTS }).toArray()).map((x) => segmentView(this.openSegment(x)));
    const sumRaw = await this.sm().findOne({ transcript_id: id });
    if (sumRaw) {
      const sum = this.openSummary(sumRaw);
      const pn = await aiCol<{ _id: string; name: string }>(this.store, 'ai_providers').findOne({ _id: sum.provider_id });
      v.summary = { id: sum._id, text: sum.text, language: sum.language, aiGenerated: true, label: SUMMARY_LABEL, providerName: pn?.name ?? '', model: sum.model, createdAt: sum.created_at.toISOString() };
    }
    return v;
  }

  async listForCall(callSessionId: string, o: { appId?: string | null } = {}): Promise<TranscriptView[]> {
    const q: Record<string, unknown> = { call_session_id: callSessionId };
    if (o.appId !== undefined) q.app_id = o.appId;
    const docs = await this.t().find(q, { sort: { created_at: 1 }, limit: 20 }).toArray();
    return Promise.all(docs.map((d) => this.withNames(d)));
  }

  private async withNames(d: TranscriptDoc): Promise<TranscriptView> {
    const pn = d.provider_id ? await aiCol<{ _id: string; name: string }>(this.store, 'ai_providers').findOne({ _id: d.provider_id }) : null;
    return transcriptView(d, pn?.name ?? null);
  }

  async delete(id: string, actor: string, meta: RequestMeta = {}): Promise<void> {
    const d = await this.t().findOne({ _id: id });
    if (!d) throw new AiError('not_found', 'transcript not found');
    await this.s().deleteMany({ transcript_id: id });
    await this.sm().deleteMany({ transcript_id: id });
    await this.t().deleteOne({ _id: id });
    await this.audit.append({ actorType: 'owner', actorId: actor, action: 'ai.transcript.deleted', targetType: 'transcript', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { callSessionId: d.call_session_id } });
  }

  async audited(id: string, actor: { type: 'owner' | 'application'; id: string }, meta: RequestMeta = {}): Promise<void> {
    await this.audit.append({ actorType: actor.type, actorId: actor.id, action: 'ai.transcript.read', targetType: 'transcript', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId });
  }

  async putSummary(i: { transcript: TranscriptDoc; text: string; language: string; providerId: string; model: string }): Promise<SummaryDoc> {
    const doc: SummaryDoc = { _id: randomUUID(), call_session_id: i.transcript.call_session_id, transcript_id: i.transcript._id, text: i.text.slice(0, 8000), language: i.language, ai_generated: true, label: SUMMARY_LABEL, provider_id: i.providerId, model: i.model, created_at: this.now(), expires_at: i.transcript.expires_at };
    const { _id, ...rest } = this.sealSummary(doc);
    await this.sm().updateOne({ transcript_id: i.transcript._id }, { $set: rest, $setOnInsert: { _id } }, { upsert: true });
    return this.openSummary((await this.sm().findOne({ transcript_id: i.transcript._id }))!);
  }

  async doc(id: string): Promise<TranscriptDoc | null> {
    return this.t().findOne({ _id: id });
  }
  async segmentsOf(id: string): Promise<SegmentDoc[]> {
    return (await this.s().find({ transcript_id: id }, { sort: { seq: 1 }, limit: MAX_SEGMENTS }).toArray()).map((x) => this.openSegment(x));
  }
}
