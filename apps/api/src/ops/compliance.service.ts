import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { decodeCursor, encodeCursor } from '../telephony/recording.service';
import { deriveKey } from '../security/secret-vault';
import { DEFAULT_COMPLIANCE, E164_RE, OpsError, UUID_RE, getSetting, iso, ocol, putSetting, shortError, type ComplianceSettings, type OpsDeps, type RequestMeta } from './model';

export const SETTING_COMPLIANCE = 'compliance.settings';

const MAX_CSV_BYTES = 1_048_576;
const MAX_CSV_ROWS = 10_000;
const MAX_ERASE_SESSIONS = 10_000;
const MAX_APP_OPT_OUTS = 50_000;
const EXPORT_TTL_MS = 10 * 60_000;
const MAX_EXPORT_BYTES = 8 * 1_048_576;

const Days = z.number().int().min(1).max(3650).nullable();
export const ComplianceSettingsInput = z
  .object({
    aiDisclosure: z.object({ required: z.boolean(), text: z.string().max(500) }).strict(),
    recordingDisclosureNote: z.string().max(500).default(''),
    retention: z.object({ callSessionsDays: Days, cdrDays: Days, usageRecordsDays: Days, paused: z.boolean() }).strict(),
  })
  .strict();
export const OptOutInput = z
  .object({
    number: z.string().min(3).max(32),
    scope: z.enum(['all', 'automated']).default('automated'),
    reason: z.string().max(200).default(''),
    expiresAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
export const ImportInput = z.object({ csv: z.string().max(MAX_CSV_BYTES) }).strict();
export const RequestInput = z.object({ type: z.enum(['erasure', 'export']), number: z.string().min(3).max(32), confirm: z.string().max(50).optional() }).strict();

export interface OptOutRow {
  _id: string;
  scope: 'all' | 'automated';
  source: 'owner' | 'application' | 'import';
  app_id: string | null;
  reason: string;
  created_at: Date;
  created_by: string;
  expires_at: Date | null;
}
export interface OptOutView {
  number: string;
  scope: 'all' | 'automated';
  source: string;
  appId: string | null;
  reason: string;
  createdAt: string;
  createdBy: string;
  expiresAt: string | null;
}
const optOutView = (r: OptOutRow): OptOutView => ({
  number: r._id,
  scope: r.scope,
  source: r.source,
  appId: r.app_id,
  reason: r.reason,
  createdAt: r.created_at.toISOString(),
  createdBy: r.created_by,
  expiresAt: iso(r.expires_at),
});

interface RequestRow {
  _id: string;
  type: 'erasure' | 'export';
  subject_hmac: string;
  subject_masked: string;
  state: 'pending' | 'running' | 'completed' | 'partial' | 'failed';
  counts: Record<string, number>;
  error: string | null;
  requested_by: string;
  created_at: Date;
  finished_at: Date | null;
  export_token_hash: string | null;
  export_expires_at: Date | null;
  /** Export result, kept only until it is downloaded or expires. */
  export_data?: string | null;
  /** Erasure: sessions whose recordings could not be deleted yet (retried by the retention run). */
  pending_recording_sessions?: string[];
}
export interface ComplianceRequestView {
  id: string;
  type: 'erasure' | 'export';
  subjectMasked: string;
  state: string;
  counts: Record<string, number>;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  downloadUrl: string | null;
}
const requestView = (r: RequestRow, downloadUrl: string | null = null): ComplianceRequestView => ({
  id: r._id,
  type: r.type,
  subjectMasked: r.subject_masked,
  state: r.state,
  counts: r.counts,
  error: r.error,
  createdAt: r.created_at.toISOString(),
  finishedAt: iso(r.finished_at),
  downloadUrl,
});

/** Accepts "+91 98765-43210" style input; returns E.164 or null. */
export function normalizeNumber(raw: string): string | null {
  const s = raw.replace(/[\s().-]/g, '');
  return E164_RE.test(s) ? s : null;
}
export const maskNumber = (n: string): string => `${n.slice(0, 3)}${'*'.repeat(Math.max(0, n.length - 7))}${n.slice(-4)}`;
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class ComplianceService {
  constructor(
    private readonly d: OpsDeps,
    /** Set by the module: recordings are deleted through the existing service. */
  ) {}

  private optOuts() {
    return ocol<OptOutRow>(this.d.store, 'opt_outs');
  }
  private requests() {
    return ocol<RequestRow>(this.d.store, 'compliance_requests');
  }

  // ------------------------------------------------------------------------ settings

  settings(): Promise<ComplianceSettings> {
    return getSetting<ComplianceSettings>(this.d.store, SETTING_COMPLIANCE, DEFAULT_COMPLIANCE);
  }

  async settingsView() {
    const [s, rec] = await Promise.all([this.settings(), this.d.recordings.policy()]);
    return {
      aiDisclosure: s.aiDisclosure,
      recording: { mode: rec.mode, announce: rec.announce, promptAvailable: rec.promptAvailable },
      retention: s.retention,
      fixedRetention: [
        { name: 'Call events', days: 180, mechanism: 'ttl' as const },
        { name: 'Webhook event outbox', days: 30, mechanism: 'ttl' as const },
        { name: 'Metric samples', days: 14, mechanism: 'ttl' as const },
        { name: 'Call quality samples', days: 30, mechanism: 'ttl' as const },
        { name: 'Resolved alerts', days: 180, mechanism: 'ttl' as const },
        { name: 'Recordings', days: rec.retentionDays, mechanism: 'sweeper' as const },
      ],
    };
  }

  async setSettings(input: unknown, actorId: string, meta: RequestMeta) {
    const p = ComplianceSettingsInput.parse(input);
    await putSetting(this.d.store, SETTING_COMPLIANCE, p satisfies ComplianceSettings, actorId, this.d.now());
    await this.audit('compliance.settings.updated', actorId, meta, { aiDisclosureRequired: p.aiDisclosure.required, retention: p.retention }, 'settings');
    return this.settingsView();
  }

  // ------------------------------------------------------------------------ opt-outs

  /** Fails closed at the call sites: an error thrown here makes the caller refuse the call. */
  async isOptedOut(e164: string, purpose: 'automated' | 'any', appId?: string | null): Promise<{ optedOut: boolean; scope: 'all' | 'automated' | null }> {
    const n = normalizeNumber(e164);
    if (!n) return { optedOut: false, scope: null };
    const row = await this.optOuts().findOne({ _id: n });
    if (!row) return { optedOut: false, scope: null };
    // An application's own entry only stops that application's calls (when the caller is known).
    if (row.source === 'application' && appId && row.app_id !== appId) return { optedOut: false, scope: null };
    if (row.expires_at && row.expires_at.getTime() <= this.d.now().getTime()) return { optedOut: false, scope: null };
    if (row.scope === 'all' || purpose === 'automated') return { optedOut: true, scope: row.scope };
    return { optedOut: false, scope: null };
  }

  /** The entry for a number regardless of purpose (for GET /v1 and the panel). */
  async find(number: string, appId?: string | null): Promise<OptOutRow | null> {
    const n = normalizeNumber(number);
    if (!n) throw new OpsError(422, 'invalid_number', 'the number must be in E.164 format, for example +919876543210');
    const row = await this.optOuts().findOne({ _id: n });
    if (!row || (row.expires_at && row.expires_at.getTime() <= this.d.now().getTime())) return null;
    // An application does not see entries other applications made.
    if (appId && row.source === 'application' && row.app_id !== appId) return null;
    return row;
  }

  async add(
    input: unknown,
    who: { source: 'owner' | 'application'; actorId: string; appId?: string | null },
    meta: RequestMeta,
  ): Promise<{ entry: OptOutView; created: boolean }> {
    const p = OptOutInput.parse(input);
    const n = normalizeNumber(p.number);
    if (!n) throw new OpsError(422, 'invalid_number', 'the number must be in E.164 format, for example +919876543210');
    const now = this.d.now();
    const expires = p.expiresAt ? new Date(p.expiresAt) : null;
    if (expires && expires.getTime() <= now.getTime()) throw new OpsError(422, 'validation_failed', 'expiresAt must be in the future');
    if (who.source === 'application') {
      // Applications cannot block human or panel calls, and cannot fill the list without bound.
      if (p.scope === 'all') throw new OpsError(422, 'validation_failed', 'applications can only add automated opt-outs; the owner sets scope all');
      if ((await this.optOuts().countDocuments({ app_id: who.appId ?? null, source: 'application' }, { limit: MAX_APP_OPT_OUTS })) >= MAX_APP_OPT_OUTS) throw new OpsError(422, 'validation_failed', 'this application has reached its opt-out limit');
    }
    const doc: OptOutRow = { _id: n, scope: p.scope, source: who.source, app_id: who.appId ?? null, reason: p.reason, created_at: now, created_by: who.actorId, expires_at: expires };
    const res = await this.optOuts().updateOne({ _id: n }, { $setOnInsert: doc }, { upsert: true });
    let created = res.upsertedCount === 1;
    if (!created) {
      // An existing entry only ever gets stronger (automated -> all); an expired one is replaced.
      const cur = await this.optOuts().findOne({ _id: n });
      if (cur?.expires_at && cur.expires_at.getTime() <= now.getTime()) {
        await this.optOuts().replaceOne({ _id: n }, doc);
        created = true;
      } else if (cur && cur.scope === 'automated' && p.scope === 'all') await this.optOuts().updateOne({ _id: n }, { $set: { scope: 'all', source: who.source, app_id: who.appId ?? null } });
    }
    const entry = (await this.optOuts().findOne({ _id: n }))!;
    if (created) await this.audit('compliance.optout.added', who.actorId, meta, { number: maskNumber(n), scope: entry.scope, source: who.source, appId: who.appId ?? null }, maskNumber(n), who.source === 'owner' ? 'owner' : 'application');
    return { entry: optOutView(entry), created };
  }

  async remove(number: string, actorId: string, meta: RequestMeta): Promise<void> {
    const n = normalizeNumber(number);
    if (!n) throw new OpsError(422, 'invalid_number', 'the number must be in E.164 format');
    const res = await this.optOuts().deleteOne({ _id: n });
    if (res.deletedCount === 0) throw new OpsError(404, 'not_found', 'that number is not on the opt-out list');
    await this.audit('compliance.optout.removed', actorId, meta, { number: maskNumber(n) }, maskNumber(n));
  }

  async list(q: string | undefined, cursor: string | undefined, limit: number): Promise<{ items: OptOutView[]; nextCursor: string | null }> {
    const filter: Record<string, unknown> = {};
    if (q) {
      const s = q.replace(/[^0-9+]/g, '');
      if (s) filter._id = { $regex: escapeRegex(s) };
    }
    if (cursor) {
      const c = decodeCursor(cursor);
      if (!c) throw new OpsError(422, 'validation_failed', 'invalid cursor');
      filter.$or = [{ created_at: { $lt: c.t } }, { created_at: c.t, _id: { $lt: c.id } }];
    }
    const rows = await this.optOuts()
      .find(filter, { sort: { created_at: -1, _id: -1 }, limit: limit + 1 })
      .toArray();
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: page.map(optOutView), nextCursor: rows.length > limit && last ? encodeCursor(last.created_at, last._id) : null };
  }

  async importCsv(input: unknown, actorId: string, meta: RequestMeta): Promise<{ added: number; skipped: number; invalid: { line: number; reason: string }[]; invalidCount: number }> {
    const p = ImportInput.parse(input);
    const lines = p.csv.split(/\r?\n/);
    const invalid: { line: number; reason: string }[] = [];
    let invalidCount = 0;
    let rows = 0;
    const now = this.d.now();
    const docs: OptOutRow[] = [];
    const seen = new Set<string>();
    const bad = (line: number, reason: string) => {
      invalidCount++;
      if (invalid.length < 100) invalid.push({ line, reason });
    };
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i]!.trim();
      if (!raw) continue;
      const cols = raw.split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
      if (i === 0 && /^number$/i.test(cols[0] ?? '')) continue;
      if (++rows > MAX_CSV_ROWS) throw new OpsError(422, 'too_large', `at most ${MAX_CSV_ROWS} rows can be imported at once`);
      const n = normalizeNumber(cols[0] ?? '');
      if (!n) {
        bad(i + 1, 'not an E.164 number');
        continue;
      }
      const scope = (cols[1] ?? '').toLowerCase();
      if (scope && scope !== 'all' && scope !== 'automated') {
        bad(i + 1, 'scope must be all or automated');
        continue;
      }
      if (seen.has(n)) continue;
      seen.add(n);
      docs.push({ _id: n, scope: scope === 'all' ? 'all' : 'automated', source: 'import', app_id: null, reason: (cols[2] ?? '').slice(0, 200), created_at: now, created_by: actorId, expires_at: null });
    }
    let added = 0;
    for (let i = 0; i < docs.length; i += 500) {
      const batch = docs.slice(i, i + 500);
      const res = await this.optOuts().bulkWrite(
        batch.map((doc) => ({ updateOne: { filter: { _id: doc._id }, update: { $setOnInsert: doc }, upsert: true } })),
        { ordered: false },
      );
      added += res.upsertedCount;
    }
    await this.audit('compliance.optout.imported', actorId, meta, { added, skipped: docs.length - added, invalid: invalidCount }, 'import');
    return { added, skipped: docs.length - added, invalid, invalidCount };
  }

  // ------------------------------------------------------------------------ data requests

  private hmac(number: string): string {
    return createHmac('sha256', deriveKey(this.d.keyring, 'compliance-number-hmac')).update(number).digest('hex');
  }
  private redaction(number: string): string {
    return `redacted:${this.hmac(number).slice(0, 8)}`;
  }

  async listRequests(cursor: string | undefined, limit: number): Promise<{ items: ComplianceRequestView[]; nextCursor: string | null }> {
    const filter: Record<string, unknown> = {};
    if (cursor) {
      const c = decodeCursor(cursor);
      if (!c) throw new OpsError(422, 'validation_failed', 'invalid cursor');
      filter.$or = [{ created_at: { $lt: c.t } }, { created_at: c.t, _id: { $lt: c.id } }];
    }
    const rows = await this.requests()
      .find(filter, { sort: { created_at: -1, _id: -1 }, limit: limit + 1, projection: { export_data: 0 } })
      .toArray();
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: page.map((r) => requestView(r)), nextCursor: rows.length > limit && last ? encodeCursor(last.created_at, last._id) : null };
  }

  async getRequest(id: string): Promise<ComplianceRequestView> {
    if (!UUID_RE.test(id)) throw new OpsError(404, 'not_found', 'request not found');
    const r = await this.requests().findOne({ _id: id }, { projection: { export_data: 0 } });
    if (!r) throw new OpsError(404, 'not_found', 'request not found');
    return requestView(r);
  }

  /** Number forms stored in call data: with and without the plus, the 00 international form and, for India, the national forms. */
  private forms(n: string): string[] {
    const digits = n.slice(1);
    const out = [n, digits, `00${digits}`];
    if (digits.startsWith('91') && digits.length === 12) out.push(digits.slice(2), `0${digits.slice(2)}`);
    return out;
  }

  async createRequest(input: unknown, actorId: string, meta: RequestMeta): Promise<ComplianceRequestView> {
    const p = RequestInput.parse(input);
    const n = normalizeNumber(p.number);
    if (!n) throw new OpsError(422, 'invalid_number', 'the number must be in E.164 format, for example +919876543210');
    if (p.type === 'erasure' && p.confirm !== `ERASE ${n.slice(-4)}`) throw new OpsError(422, 'confirmation_mismatch', `type ERASE ${n.slice(-4)} to confirm`);
    const active = await this.requests().findOne({ state: { $in: ['pending', 'running'] } });
    if (active) throw new OpsError(409, 'request_in_progress', 'another data request is still running');
    const now = this.d.now();
    const row: RequestRow = {
      _id: randomUUID(),
      type: p.type,
      subject_hmac: this.hmac(n),
      subject_masked: maskNumber(n),
      state: 'running',
      counts: {},
      error: null,
      requested_by: actorId,
      created_at: now,
      finished_at: null,
      export_token_hash: null,
      export_expires_at: null,
    };
    await this.requests().insertOne(row);
    await this.audit('compliance.request.created', actorId, meta, { type: p.type, subject: row.subject_masked, requestId: row._id }, row._id);
    let token: string | null = null;
    try {
      if (p.type === 'erasure') await this.runErasure(row, n, actorId);
      else token = await this.runExport(row, n);
    } catch (err) {
      await this.requests().updateOne({ _id: row._id }, { $set: { state: 'failed', error: shortError(err, 300), finished_at: this.d.now(), export_data: null } });
    }
    const fresh = (await this.requests().findOne({ _id: row._id }, { projection: { export_data: 0 } }))!;
    return requestView(fresh, token ? `/admin/v1/compliance/requests/${row._id}/download?t=${token}` : null);
  }

  private sessionFilter(n: string) {
    const f = this.forms(n);
    return { $or: [{ from: { $in: f } }, { to: { $in: f } }, { did: { $in: f } }, { caller_id_presented: { $in: f } }, { 'legs.number': { $in: f } }] };
  }
  private cdrFilter(n: string) {
    const f = this.forms(n);
    return { $or: [{ src: { $in: f } }, { dst: { $in: f } }, { clid: { $regex: f.map(escapeRegex).join('|') } }] };
  }

  private async runExport(row: RequestRow, n: string): Promise<string> {
    const sessions = await ocol(this.d.store, 'call_sessions')
      .find(this.sessionFilter(n), { sort: { created_at: -1 }, limit: MAX_ERASE_SESSIONS, projection: { version: 0, node_id: 0 } })
      .toArray();
    const cdr = await ocol(this.d.store, 'cdr_records').find(this.cdrFilter(n), { sort: { start: -1 }, limit: MAX_ERASE_SESSIONS }).toArray();
    const data = JSON.stringify({ generatedAt: this.d.now().toISOString(), subject: maskNumber(n), sessions, cdr, notIncluded: ['AI transcripts and summaries (stored encrypted; they are deleted by an erasure request)'] }, null, 1);
    if (Buffer.byteLength(data) > MAX_EXPORT_BYTES) throw new OpsError(422, 'too_large', 'the export is larger than 8 MB; narrow it with an erasure or contact support');
    const token = randomBytes(32).toString('base64url');
    await this.requests().updateOne(
      { _id: row._id },
      {
        $set: {
          state: 'completed',
          counts: { sessions: sessions.length, cdr: cdr.length },
          finished_at: this.d.now(),
          export_token_hash: createHash('sha256').update(token).digest('hex'),
          export_expires_at: new Date(this.d.now().getTime() + EXPORT_TTL_MS),
          export_data: data,
        },
      },
    );
    return token;
  }

  async download(id: string, token: string, actorId: string, meta: RequestMeta): Promise<{ filename: string; body: string }> {
    if (!UUID_RE.test(id) || !/^[A-Za-z0-9_-]{20,80}$/.test(token)) throw new OpsError(404, 'not_found', 'the download link is invalid or expired');
    const hash = createHash('sha256').update(token).digest('hex');
    const before = await this.requests().findOneAndUpdate(
      { _id: id, export_token_hash: hash, export_expires_at: { $gt: this.d.now() } },
      { $set: { export_token_hash: null, export_data: null } },
      { returnDocument: 'before' },
    );
    if (!before?.export_data || !before.export_token_hash || !safeEqual(before.export_token_hash, hash)) throw new OpsError(404, 'not_found', 'the download link is invalid or expired');
    await this.audit('compliance.export.downloaded', actorId, meta, { requestId: id }, id);
    return { filename: `betazen-data-export-${before.subject_masked.replace(/[^0-9+*]/g, '')}.json`, body: before.export_data };
  }

  private async deleteRecordings(sessionIds: string[], actorId: string): Promise<{ deleted: number; failed: string[] }> {
    let deleted = 0;
    const failed = new Set<string>();
    for (const sid of sessionIds) {
      const recs = await ocol<{ _id: string; deleted_at: Date | null }>(this.d.store, 'recordings').find({ session_id: sid, deleted_at: null }).toArray();
      for (const r of recs) {
        try {
          await this.d.recordings.delete(r._id, actorId);
          deleted++;
        } catch {
          failed.add(sid);
        }
      }
    }
    return { deleted, failed: [...failed] };
  }

  private async runErasure(row: RequestRow, n: string, actorId: string): Promise<void> {
    const red = this.redaction(n);
    const forms = new Set(this.forms(n));
    const swap = (v: unknown): unknown => (typeof v === 'string' && forms.has(v) ? red : v);
    const sessions = await ocol<Record<string, unknown> & { _id: string; ended_at: Date | null; legs?: { number: string | null }[] }>(this.d.store, 'call_sessions')
      .find(this.sessionFilter(n), { limit: MAX_ERASE_SESSIONS })
      .toArray();
    const ended = sessions.filter((s) => s.ended_at !== null && s.ended_at !== undefined);
    const skippedLive = sessions.length - ended.length;
    // Recordings first (they hold the audio); then the numbers are replaced.
    const rec = await this.deleteRecordings(
      ended.map((s) => s._id),
      actorId,
    );
    // AI transcripts, their segments and summaries hold the subject's words: they go with the recordings.
    const endedIds = ended.map((s) => s._id);
    let transcriptsDeleted = 0;
    if (endedIds.length) {
      await ocol(this.d.store, 'transcript_segments').deleteMany({ call_session_id: { $in: endedIds } } as never);
      await ocol(this.d.store, 'summaries').deleteMany({ call_session_id: { $in: endedIds } } as never);
      transcriptsDeleted = (await ocol(this.d.store, 'transcripts').deleteMany({ call_session_id: { $in: endedIds } } as never)).deletedCount;
    }
    for (const s of ended) {
      const set: Record<string, unknown> = {};
      for (const k of ['from', 'to', 'did', 'caller_id_presented'] as const) if (forms.has(String(s[k] ?? ''))) set[k] = red;
      if (Array.isArray(s.legs) && s.legs.some((l) => forms.has(String(l.number ?? '')))) set.legs = s.legs.map((l) => ({ ...l, number: swap(l.number) }));
      if (Object.keys(set).length) await ocol(this.d.store, 'call_sessions').updateOne({ _id: s._id } as never, { $set: set });
    }
    let cdrCount = 0;
    const cdrs = await ocol<{ _id: string; src: string; dst: string; clid: string }>(this.d.store, 'cdr_records').find(this.cdrFilter(n), { limit: MAX_ERASE_SESSIONS }).toArray();
    for (const c of cdrs) {
      const set: Record<string, string> = {};
      if (forms.has(c.src)) set.src = red;
      if (forms.has(c.dst)) set.dst = red;
      let clid = c.clid ?? '';
      for (const f of forms) clid = clid.split(f).join(red);
      if (clid !== c.clid) set.clid = clid;
      if (Object.keys(set).length) {
        await ocol(this.d.store, 'cdr_records').updateOne({ _id: c._id } as never, { $set: set });
        cdrCount++;
      }
    }
    // Pseudonymous identifiers kept for billing are cleared too.
    const usageHmac = createHmac('sha256', deriveKey(this.d.keyring, 'billing-number-hmac')).update(n).digest('hex');
    const usageRes = await ocol(this.d.store, 'usage_records').updateMany({ number_hmac: usageHmac } as never, { $set: { number_hmac: null, number_prefix: null } });
    const truncated = sessions.length >= MAX_ERASE_SESSIONS || cdrs.length >= MAX_ERASE_SESSIONS;
    const partial = rec.failed.length > 0 || skippedLive > 0 || truncated;
    await this.requests().updateOne(
      { _id: row._id },
      {
        $set: {
          state: partial ? 'partial' : 'completed',
          counts: { sessions: ended.length, recordingsDeleted: rec.deleted, recordingsPending: rec.failed.length, transcriptsDeleted, sessionsSkippedLive: skippedLive, cdr: cdrCount, usageRecords: usageRes.modifiedCount },
          pending_recording_sessions: rec.failed,
          error: truncated
            ? `more than ${MAX_ERASE_SESSIONS} records matched; this pass erased the first batch, run the request again for the rest`
            : partial
              ? 'some recordings could not be deleted or some calls are still live; the daily retention run retries the recordings'
              : null,
          finished_at: this.d.now(),
        },
      },
    );
  }

  /** Retention run hook: removes export contents whose download window has passed. */
  async purgeExpiredExports(): Promise<number> {
    const r = await this.requests().updateMany({ export_data: { $ne: null }, export_expires_at: { $lte: this.d.now() } } as never, { $set: { export_data: null, export_token_hash: null } });
    return r.modifiedCount;
  }

  /** Retention run hook: retries recordings of partial erasure requests. Returns the number deleted. */
  async retryPendingRecordings(): Promise<number> {
    const rows = await this.requests().find({ type: 'erasure', state: 'partial', pending_recording_sessions: { $exists: true, $ne: [] } }, { limit: 20 }).toArray();
    let total = 0;
    for (const r of rows) {
      const res = await this.deleteRecordings(r.pending_recording_sessions ?? [], 'ops');
      total += res.deleted;
      await this.requests().updateOne(
        { _id: r._id },
        {
          $set: {
            pending_recording_sessions: res.failed,
            'counts.recordingsPending': res.failed.length,
            'counts.recordingsDeleted': (r.counts.recordingsDeleted ?? 0) + res.deleted,
            ...(res.failed.length === 0 && !(r.counts.sessionsSkippedLive ?? 0) ? { state: 'completed', error: null } : {}),
          },
        },
      );
    }
    return total;
  }

  private async audit(action: string, actorId: string, meta: RequestMeta, details: Record<string, unknown>, targetId: string, actorType: 'owner' | 'application' = 'owner') {
    await this.d.audit
      .append({ actorType, actorId, action, targetType: 'compliance', targetId, result: 'success', ip: meta.ip, requestId: meta.requestId, details })
      .catch((e) => this.d.log('warn', `audit ${action} failed: ${shortError(e)}`));
  }
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
