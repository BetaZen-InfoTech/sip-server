import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { statfs } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { Store } from '../database/mongo';
import type { RequestMeta } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import { AriError, seg, type AriClient } from './ari-client';
import {
  CallError,
  DEFAULT_POLICY,
  RECORDING_PROMPT_SOUND,
  RecordingPolicyInput,
  SETTING_RECORDING_POLICY,
  isFinal,
  recordingView,
  type CallSessionDoc,
  type PlaybackGrant,
  type RecordingDoc,
  type RecordingTrack,
  type RecordingPolicyView,
  type RecordingView,
} from './call-model';
import { RecordingEncryptionService, pendingEnc, type RecordingEncryptionOptions } from './recording-encryption.service';

/**
 * Recording (CALL-05, SEC-17). Asterisk records the mixed bridge audio itself (ARI) into its spool directory, which
 * this service never enters: the hash is computed from the file as ARI streams it. A finished recording is then encrypted into
 * the service's own directory and the plain file is deleted through ARI (ADR-123, RecordingEncryptionService). Everything that
 * reads a recording goes through `openStored`, which serves both kinds of file. A recording that needs a consent announcement
 * is refused when the announcement prompt is not installed.
 */

interface SettingDoc {
  _id: string;
  value: unknown;
  updated_at: Date;
  updated_by: string;
}

export interface RecordingServiceOptions {
  /** Directory whose filesystem holds the recordings (free space watermark). */
  diskPath?: string;
  statfs?: (path: string) => Promise<{ bavail: number | bigint; bsize: number | bigint; blocks: number | bigint }>;
  tokenTtlMs?: number;
  maxConcurrentDownloads?: number;
  /** Total time an application's audio stream may hold its slot (default 30 minutes). */
  appStreamMaxMs?: number;
  /** ADR-123. Absent: recordings stay as Asterisk wrote them. */
  encryption?: RecordingEncryptionOptions;
}

/** One byte range of a recording as asked for: `bytes=a-b`, `bytes=a-` or `bytes=-n`. */
export type ByteRange = { start: number; end: number | null } | { suffix: number };
export interface StoredAudio {
  /** Length of the whole recording; null when Asterisk did not say. */
  size: number | null;
  /** The part being served (inclusive), or null for the whole recording. */
  range: { start: number; end: number } | null;
  body: AsyncIterable<Uint8Array>;
  /** Frees the file or the connection. Must be called when the body was not read to its end. */
  close(): Promise<void>;
}
export class RangeNotSatisfiable extends Error {
  constructor(readonly size: number) {
    super('the requested range is outside the recording');
  }
}

/** A single well-formed range, or null (several ranges, another unit, nonsense): the whole recording is sent, as RFC 9110 allows. */
export function parseRange(header: string | undefined): ByteRange | null {
  const m = /^bytes=([0-9]{0,15})-([0-9]{0,15})$/.exec(header?.trim() ?? '');
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) return { suffix: Number(m[2]) };
  const start = Number(m[1]);
  const end = m[2] ? Number(m[2]) : null;
  return end !== null && end < start ? null : { start, end };
}
function resolveRange(r: ByteRange, size: number): { start: number; end: number } {
  const start = 'suffix' in r ? Math.max(0, size - r.suffix) : r.start;
  if (start >= size || ('suffix' in r && r.suffix === 0)) throw new RangeNotSatisfiable(size);
  return { start, end: 'suffix' in r || r.end === null ? size - 1 : Math.min(r.end, size - 1) };
}
async function* sliceOf(source: AsyncIterable<Uint8Array>, start: number, end: number): AsyncGenerator<Uint8Array> {
  let at = 0;
  for await (const c of source) {
    const from = Math.max(0, start - at);
    const to = Math.min(c.length, end - at + 1);
    if (from < to) yield c.subarray(from, to);
    at += c.length;
    if (at > end) return;
  }
}

const PLAYBACK_TTL_MS = 5 * 60_000;
const PROMPT_RECHECK_MS = 60_000;
const MAX_TRACKS_PER_CALL = 40;

export class RecordingService {
  private promptCache: { at: number; ok: boolean } | null = null;
  private readonly downloads = new Map<string, number>();
  private sweeper: NodeJS.Timeout | null = null;
  /** Playback tokens in use: one audit entry per token and kind, and seeking keeps working while the recording plays. */
  private readonly served = new Map<string, { until: number; kinds: Set<boolean> }>();
  readonly encryption: RecordingEncryptionService | null;
  private readonly opts: Required<Omit<RecordingServiceOptions, 'statfs' | 'encryption'>> & { statfs: NonNullable<RecordingServiceOptions['statfs']> };

  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly tokenKey: Buffer,
    private readonly now: () => Date,
    private readonly getAri: () => AriClient | null,
    opts: RecordingServiceOptions = {},
  ) {
    this.opts = {
      diskPath: opts.diskPath ?? '/var/spool',
      statfs: opts.statfs ?? ((p) => statfs(p, { bigint: false })),
      tokenTtlMs: opts.tokenTtlMs ?? PLAYBACK_TTL_MS,
      maxConcurrentDownloads: opts.maxConcurrentDownloads ?? 2,
      appStreamMaxMs: opts.appStreamMaxMs ?? 30 * 60_000,
    };
    this.encryption = opts.encryption ? new RecordingEncryptionService(store, audit, now, getAri, { statfs: this.opts.statfs, ...opts.encryption }) : null;
  }

  private recordings() {
    return this.store.col<RecordingDoc>('recordings');
  }
  private sessions() {
    return this.store.col<CallSessionDoc>('call_sessions');
  }
  private settings() {
    return this.store.col<SettingDoc>('server_settings');
  }
  private ari(): AriClient {
    const a = this.getAri();
    if (!a) throw new CallError('runtime_unavailable', 'the call runtime is not connected to Asterisk');
    return a;
  }

  /** Called when the connection to Asterisk is (re)established: the prompt list may have changed. */
  resetPromptCache(): void {
    this.promptCache = null;
  }

  // ------------------------------------------------------------------------ policy

  async rawPolicy(): Promise<{ mode: 'off' | 'on_demand' | 'always'; announce: boolean; retentionDays: number; minFreeGb: number }> {
    const doc = await this.settings().findOne({ _id: SETTING_RECORDING_POLICY });
    const parsed = RecordingPolicyInput.safeParse(doc?.value);
    return parsed.success ? parsed.data : { ...DEFAULT_POLICY };
  }

  /** Free space where Asterisk records and where the encrypted files go: the fuller of the two counts. */
  private async diskInfo(): Promise<{ freeBytes: number; totalBytes: number } | null> {
    const read = async (path: string) => {
      const s = await this.opts.statfs(path);
      return { freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize) };
    };
    try {
      const spool = await read(this.opts.diskPath);
      const enc = this.encryption ? await read(this.encryption.dir).catch(() => null) : null;
      return enc && enc.freeBytes < spool.freeBytes ? enc : spool;
    } catch {
      return null;
    }
  }

  async promptAvailable(): Promise<boolean> {
    const t = this.now().getTime();
    if (this.promptCache && (this.promptCache.ok || t - this.promptCache.at < PROMPT_RECHECK_MS)) return this.promptCache.ok;
    const ari = this.getAri();
    if (!ari) return false;
    try {
      // No format filter: the installer writes the prompt as 8 kHz .wav, which Asterisk lists as "wav", not "slin".
      const list = await ari.request<{ id: string }[]>('GET', '/sounds', { lang: 'en' });
      const ok = Array.isArray(list) && list.some((s) => s.id === RECORDING_PROMPT_SOUND);
      this.promptCache = { at: t, ok };
      return ok;
    } catch {
      return false;
    }
  }

  async policy(): Promise<RecordingPolicyView> {
    const [p, disk, prompt] = await Promise.all([this.rawPolicy(), this.diskInfo(), this.promptAvailable()]);
    return { ...p, promptAvailable: prompt, disk };
  }

  async setPolicy(raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<RecordingPolicyView> {
    const input = RecordingPolicyInput.parse(raw);
    const before = await this.rawPolicy();
    await this.settings().updateOne({ _id: SETTING_RECORDING_POLICY }, { $set: { value: input, updated_at: this.now(), updated_by: actorId } }, { upsert: true });
    await this.audit.append({
      actorType: 'owner',
      actorId,
      action: 'recording.policy.updated',
      targetType: 'setting',
      targetId: SETTING_RECORDING_POLICY,
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { before, after: input },
    });
    return this.policy();
  }

  // ------------------------------------------------------------------------ live control

  async activeFor(sessionId: string): Promise<RecordingDoc | null> {
    // Tracks of a translated call are their own rows; they are never "the" recording the owner pauses or stops.
    return this.recordings().findOne({ session_id: sessionId, kind: { $nin: ['track', 'voicemail'] }, state: { $in: ['recording', 'paused'] } });
  }

  /**
   * Starts recording the session's mixed bridge. `by: 'policy'` is the automatic start for the
   * "always" policy and returns null when the policy does not ask for it.
   */
  async start(sessionId: string, by: 'owner' | 'policy', actorId: string | null, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner'): Promise<RecordingDoc | null> {
    const policy = await this.rawPolicy();
    if (by === 'policy' && policy.mode !== 'always') return null;
    if (by === 'owner' && policy.mode === 'off') throw new CallError('recording_disabled', 'recording is switched off in the recording policy');
    const session = await this.sessions().findOne({ _id: sessionId });
    if (!session) throw new CallError('not_found', 'call not found');
    if (isFinal(session.state) || !session.bridge_id || !['active', 'held', 'conference'].includes(session.state)) {
      throw new CallError('call_state_changed', 'the call is not in a state that can be recorded');
    }
    if (await this.activeFor(sessionId)) throw new CallError('conflict', 'this call is already being recorded');
    const disk = await this.diskInfo();
    // Fail closed: an unreadable disk is treated like a full one.
    if (!disk || disk.freeBytes < policy.minFreeGb * 1e9) throw new CallError('insufficient_storage', 'not enough free disk space on the recording volume');
    const ari = this.ari();
    if (policy.announce && !(await this.promptAvailable())) {
      throw new CallError('consent_prompt_missing', 'the recording announcement prompt is not installed on the server; recording is refused');
    }
    const n = (await this.recordings().countDocuments({ session_id: sessionId })) + 1;
    if (n > 99) throw new CallError('conflict', 'too many recordings for this call');
    const name = `bz-${sessionId}-${n}`;
    const doc: RecordingDoc = {
      _id: randomUUID(),
      session_id: sessionId,
      name,
      format: 'wav',
      state: 'recording',
      started_by: by,
      actor_id: actorId,
      consent: { required: policy.announce, announced: false },
      started_at: this.now(),
      ended_at: null,
      duration_s: null,
      size_bytes: null,
      sha256: null,
      retention_until: null,
      error: null,
      deleted_at: null,
      delete_reason: null,
    };
    await this.recordings().insertOne(doc);
    try {
      await ari.request('POST', `/bridges/${seg(session.bridge_id)}/record`, {
        name,
        format: 'wav',
        ifExists: 'fail',
        beep: false,
        terminateOn: 'none',
        maxDurationSeconds: 14_400,
      });
      if (policy.announce) {
        await ari.request('POST', `/bridges/${seg(session.bridge_id)}/play`, { media: `sound:${RECORDING_PROMPT_SOUND}` });
        doc.consent.announced = true;
        await this.recordings().updateOne({ _id: doc._id }, { $set: { 'consent.announced': true } });
      }
    } catch (err) {
      // Never keep recording when the notice could not be played.
      await ari.request('POST', `/recordings/live/${seg(name)}/stop`).catch(() => undefined);
      await this.recordings().updateOne({ _id: doc._id }, { $set: { state: 'failed', ended_at: this.now(), error: 'could not start recording', retention_until: this.now() } });
      throw this.mapAri(err);
    }
    await this.audit.append({
      actorType: actorId ? actorType : 'system',
      actorId,
      action: 'recording.started',
      targetType: 'recording',
      targetId: doc._id,
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { sessionId, by, announced: policy.announce },
    });
    return doc;
  }

  /**
   * AI-01: records the caller of an IVR voicemail node. It is its own recording (`kind: 'voicemail'`), independent of the
   * recording policy (a voicemail is left on purpose; the node's greeting is the notice), still subject to the disk check
   * and the retention sweep. Ends after `maxSec`, after 10 s of silence, or when the node stops it.
   */
  async startVoicemail(sessionId: string, maxSec: number, v: { flowId: string; node: string }): Promise<RecordingDoc> {
    const policy = await this.rawPolicy();
    // A voicemail is a recording of the caller: the owner's recording policy still applies (off = no voicemail, announce = notice first).
    if (policy.mode === 'off') throw new CallError('recording_disabled', 'recording is switched off in the recording policy; voicemail is refused');
    const session = await this.sessions().findOne({ _id: sessionId });
    if (!session) throw new CallError('not_found', 'call not found');
    if (isFinal(session.state) || !session.bridge_id || !['active', 'held', 'conference'].includes(session.state)) {
      throw new CallError('call_state_changed', 'the call is not in a state that can be recorded');
    }
    const disk = await this.diskInfo();
    if (!disk || disk.freeBytes < policy.minFreeGb * 1e9) throw new CallError('insufficient_storage', 'not enough free disk space on the recording volume');
    if (policy.announce && !(await this.promptAvailable())) {
      throw new CallError('consent_prompt_missing', 'the recording announcement prompt is not installed on the server; recording is refused');
    }
    if (await this.recordings().findOne({ session_id: sessionId, kind: 'voicemail', state: 'recording' })) throw new CallError('conflict', 'a voicemail is already being recorded on this call');
    const n = (await this.recordings().countDocuments({ session_id: sessionId })) + 1;
    if (n > 99) throw new CallError('conflict', 'too many recordings for this call');
    const name = `bz-${sessionId}-${n}`;
    const doc: RecordingDoc = {
      _id: randomUUID(),
      session_id: sessionId,
      name,
      format: 'wav',
      state: 'recording',
      started_by: 'policy',
      actor_id: null,
      consent: { required: policy.announce, announced: false },
      started_at: this.now(),
      ended_at: null,
      duration_s: null,
      size_bytes: null,
      sha256: null,
      retention_until: null,
      error: null,
      deleted_at: null,
      delete_reason: null,
      kind: 'voicemail',
      voicemail: { flow_id: v.flowId, node: v.node },
    };
    await this.recordings().insertOne(doc);
    try {
      if (policy.announce) {
        await this.ari().request('POST', `/bridges/${seg(session.bridge_id)}/play`, { media: `sound:${RECORDING_PROMPT_SOUND}` });
        doc.consent.announced = true;
        await this.recordings().updateOne({ _id: doc._id }, { $set: { 'consent.announced': true } });
      }
      await this.ari().request('POST', `/bridges/${seg(session.bridge_id)}/record`, {
        name,
        format: 'wav',
        ifExists: 'fail',
        beep: true,
        terminateOn: 'none',
        maxDurationSeconds: Math.max(5, Math.min(300, Math.round(maxSec))),
        maxSilenceSeconds: 10,
      });
    } catch (err) {
      await this.recordings().updateOne({ _id: doc._id }, { $set: { state: 'failed', ended_at: this.now(), error: 'could not start recording', retention_until: this.now() } });
      throw this.mapAri(err);
    }
    await this.audit.append({ actorType: 'system', actorId: 'voice', action: 'recording.started', targetType: 'recording', targetId: doc._id, result: 'success', details: { sessionId, by: 'voicemail', flowId: v.flowId, node: v.node } });
    return doc;
  }

  /** Stops the voicemail recording of a call (no error when none is running). */
  async stopVoicemail(sessionId: string): Promise<void> {
    const rec = await this.recordings().findOne({ session_id: sessionId, kind: 'voicemail', state: 'recording' });
    const ari = this.getAri();
    if (rec && ari) await ari.request('POST', `/recordings/live/${seg(rec.name)}/stop`).catch(() => undefined);
  }

  /**
   * AI-06 (ADR-114): records one channel of a translated call on its own (ARI channel record, which captures what that
   * channel sends into the call): the original speech of each side and the translator's output for each side. Each track
   * is a separate recording row (own hash, retention, playback grant and deletion).
   * Consent gate: a track is recorded only while the call's own recording (policy "always" or started by the owner) is
   * running or paused, so the recording policy and its announcement have applied; a recording that requires the
   * announcement and has not played it blocks the tracks. Returns null (nothing recorded, no error) when not allowed.
   */
  async startTrack(sessionId: string, t: { channelId: string; role: RecordingTrack['role']; party: RecordingTrack['party']; lang: string | null }): Promise<RecordingDoc | null> {
    const policy = await this.rawPolicy();
    if (policy.mode === 'off') return null;
    const main = await this.activeFor(sessionId);
    if (!main || (main.consent.required && !main.consent.announced)) return null;
    const session = await this.sessions().findOne({ _id: sessionId });
    if (!session || isFinal(session.state)) return null;
    const disk = await this.diskInfo();
    if (!disk || disk.freeBytes < policy.minFreeGb * 1e9) return null;
    if (await this.recordings().findOne({ session_id: sessionId, kind: 'track', 'track.channel_id': t.channelId, state: 'recording' })) return null;
    // Tracks have their own cap; a track that could not start is deleted again (nothing was recorded), so failed attempts never use up the call's 99 recordings.
    if ((await this.recordings().countDocuments({ session_id: sessionId, kind: 'track' })) >= MAX_TRACKS_PER_CALL) return null;
    const n = (await this.recordings().countDocuments({ session_id: sessionId })) + 1;
    if (n > 99) return null;
    const name = `bz-${sessionId}-${n}`;
    const doc: RecordingDoc = {
      _id: randomUUID(), session_id: sessionId, name, format: 'wav', state: 'recording', started_by: main.started_by, actor_id: main.actor_id,
      consent: { required: main.consent.required, announced: main.consent.announced }, started_at: this.now(), ended_at: null, duration_s: null, size_bytes: null, sha256: null, retention_until: null, error: null, deleted_at: null, delete_reason: null,
      kind: 'track', track: { role: t.role, party: t.party, lang: t.lang, channel_id: t.channelId },
    };
    await this.recordings().insertOne(doc);
    try {
      await this.ari().request('POST', `/channels/${seg(t.channelId)}/record`, { name, format: 'wav', ifExists: 'fail', beep: false, terminateOn: 'none', maxDurationSeconds: 14_400 });
    } catch {
      await this.recordings().deleteOne({ _id: doc._id });
      await this.audit.append({ actorType: 'system', actorId: 'translation', action: 'recording.track_failed', targetType: 'recording', targetId: doc._id, result: 'failure', details: { sessionId, role: t.role, party: t.party } });
      return null;
    }
    await this.audit.append({ actorType: 'system', actorId: 'translation', action: 'recording.track_started', targetType: 'recording', targetId: doc._id, result: 'success', details: { sessionId, role: t.role, party: t.party } });
    return doc;
  }

  /** The owner's pause, resume or stop of the call's recording applies to the track recordings too (consent withdrawn means nothing keeps recording). */
  private async controlTracks(sessionId: string, action: 'pause' | 'resume' | 'stop'): Promise<void> {
    const ari = this.getAri();
    if (!ari) return;
    const rows = await this.recordings().find({ session_id: sessionId, kind: 'track', state: { $in: ['recording', 'paused'] } }).toArray();
    for (const rec of rows) {
      if (action === 'pause' && rec.state === 'recording') {
        await ari.request('POST', `/recordings/live/${seg(rec.name)}/pause`).then(() => this.recordings().updateOne({ _id: rec._id }, { $set: { state: 'paused' } })).catch(() => undefined);
      } else if (action === 'resume' && rec.state === 'paused') {
        await ari.request('DELETE', `/recordings/live/${seg(rec.name)}/pause`).then(() => this.recordings().updateOne({ _id: rec._id }, { $set: { state: 'recording' } })).catch(() => undefined);
      } else if (action === 'stop') {
        await ari.request('POST', `/recordings/live/${seg(rec.name)}/stop`).catch(() => undefined);
      }
    }
  }

  /** The translation ended but the call goes on: stops the track recordings (RecordingFinished completes each row). */
  async stopTracks(sessionId: string): Promise<void> {
    const ari = this.getAri();
    if (!ari) return;
    const rows = await this.recordings().find({ session_id: sessionId, kind: 'track', state: { $in: ['recording', 'paused'] } }).toArray();
    for (const rec of rows) await ari.request('POST', `/recordings/live/${seg(rec.name)}/stop`).catch(() => undefined);
  }

  private mapAri(err: unknown): unknown {
    if (err instanceof CallError) return err;
    if (err instanceof AriError) {
      if (err.status === 0) return new CallError('runtime_unavailable', 'the call runtime is not connected to Asterisk');
      return new CallError('call_state_changed', 'the call or recording no longer exists in Asterisk');
    }
    return err;
  }

  private async control(sessionId: string, action: 'pause' | 'resume' | 'stop', actorId: string, meta: RequestMeta, actorType: 'owner' | 'application' = 'owner'): Promise<RecordingDoc> {
    const rec = await this.activeFor(sessionId);
    if (!rec) throw new CallError('call_state_changed', 'this call is not being recorded');
    // A recording the owner's policy made mandatory is not the application's to pause or stop.
    if (actorType === 'application' && (action === 'pause' || action === 'stop') && (rec.started_by === 'policy' || (await this.rawPolicy()).mode === 'always')) {
      await this.audit.append({ actorType, actorId, action: `recording.${action}`, targetType: 'recording', targetId: rec._id, result: 'denied', ip: meta.ip, requestId: meta.requestId, details: { sessionId, reason: 'mandatory_by_policy' } });
      throw new CallError('conflict', 'this recording is required by the owner recording policy and cannot be paused or stopped by an application');
    }
    if (action === 'pause' && rec.state === 'paused') {
      await this.controlTracks(sessionId, action);
      return rec;
    }
    if (action === 'resume' && rec.state === 'recording') return rec;
    const ari = this.ari();
    try {
      if (action === 'pause') await ari.request('POST', `/recordings/live/${seg(rec.name)}/pause`);
      else if (action === 'resume') await ari.request('DELETE', `/recordings/live/${seg(rec.name)}/pause`);
      else await ari.request('POST', `/recordings/live/${seg(rec.name)}/stop`);
    } catch (err) {
      throw this.mapAri(err);
    }
    if (action !== 'stop') await this.recordings().updateOne({ _id: rec._id }, { $set: { state: action === 'pause' ? 'paused' : 'recording' } });
    await this.controlTracks(sessionId, action);
    await this.audit.append({
      actorType,
      actorId,
      action: `recording.${action}`,
      targetType: 'recording',
      targetId: rec._id,
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { sessionId },
    });
    return (await this.recordings().findOne({ _id: rec._id })) ?? rec;
  }
  pause(sessionId: string, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner') {
    return this.control(sessionId, 'pause', actorId, meta, actorType);
  }
  resume(sessionId: string, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner') {
    return this.control(sessionId, 'resume', actorId, meta, actorType);
  }
  stop(sessionId: string, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner') {
    return this.control(sessionId, 'stop', actorId, meta, actorType);
  }

  /**
   * A party joined a bridge that is already being recorded (participant, transfer target, merged call):
   * it hears the recording notice too. If the notice cannot be played to it, the recording stops:
   * nobody is recorded without having been told.
   */
  async announceToJoiner(sessionId: string, channelId: string): Promise<void> {
    const rec = await this.activeFor(sessionId);
    if (!rec || !rec.consent.required) return;
    const ari = this.getAri();
    try {
      if (!ari) throw new Error('runtime not connected');
      await ari.request('POST', `/channels/${seg(channelId)}/play`, { media: `sound:${RECORDING_PROMPT_SOUND}` });
    } catch {
      if (ari) await ari.request('POST', `/recordings/live/${seg(rec.name)}/stop`).catch(() => undefined);
      await this.controlTracks(sessionId, 'stop');
      await this.audit.append({
        actorType: 'system',
        action: 'recording.stopped',
        targetType: 'recording',
        targetId: rec._id,
        result: 'success',
        details: { sessionId, reason: 'notice_not_played_to_new_party' },
      });
    }
  }

  /** Stops a session's recording without an owner action (the call is being merged away). */
  async stopQuietly(sessionId: string): Promise<void> {
    const rec = await this.activeFor(sessionId);
    const ari = this.getAri();
    if (rec && ari) await ari.request('POST', `/recordings/live/${seg(rec.name)}/stop`).catch(() => undefined);
    await this.controlTracks(sessionId, 'stop');
  }

  // ------------------------------------------------------------------------ ARI events

  /** RecordingFinished / RecordingFailed: hashes the stored file and records size, duration and retention. */
  async onFinished(name: string, ariState: string): Promise<void> {
    const rec = await this.recordings().findOne({ name });
    if (!rec || !['recording', 'paused'].includes(rec.state)) return;
    const ended = this.now();
    const policy = await this.rawPolicy();
    const retention = new Date(ended.getTime() + policy.retentionDays * 86_400_000);
    const base = { ended_at: ended, duration_s: Math.max(0, Math.round((ended.getTime() - rec.started_at.getTime()) / 1000)), retention_until: retention };
    if (ariState === 'failed') {
      await this.recordings().updateOne({ _id: rec._id }, { $set: { ...base, state: 'failed', error: 'Asterisk reported a recording failure', ...this.toEncrypt() } });
      this.encryption?.kick(); // a failed recording may still have left audio behind
      return;
    }
    try {
      const res = await this.ari().stream(`/recordings/stored/${seg(name)}/file`);
      const hash = createHash('sha256');
      let size = 0;
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        hash.update(chunk);
        size += chunk.length;
      }
      await this.recordings().updateOne({ _id: rec._id }, { $set: { ...base, state: 'completed', size_bytes: size, sha256: hash.digest('hex'), error: null, ...this.toEncrypt() } });
      this.encryption?.kick();
    } catch (err) {
      // Only a definite "not there" fails the recording. A disconnect or a server error leaves it open
      // so reconciliation, or the retention sweep, can finish it once Asterisk is reachable again.
      if (err instanceof AriError && err.status === 404) {
        await this.recordings().updateOne({ _id: rec._id }, { $set: { ...base, state: 'failed', error: 'the stored recording could not be read from Asterisk' } });
      }
    }
  }

  /** Written together with the final state, so a crash right after it cannot leave a recording that nobody encrypts. */
  private toEncrypt(): Pick<RecordingDoc, 'enc'> {
    return this.encryption ? { enc: pendingEnc() } : {};
  }

  /** Closes one recording row whose RecordingFinished event was missed: stops it in Asterisk, then hashes the file. */
  private async closeRow(rec: RecordingDoc): Promise<void> {
    const ari = this.getAri();
    if (!ari) return;
    const stopped = await ari.request('POST', `/recordings/live/${seg(rec.name)}/stop`).then(() => true, () => false);
    // Asterisk closes the file a moment after it accepted the stop; the checksum must be the one of the finished file.
    for (let i = 0; stopped && i < 20; i++) {
      if (!(await ari.request('GET', `/recordings/live/${seg(rec.name)}`).then(() => true, () => false))) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await this.onFinished(rec.name, 'done');
  }

  /** The call ended: asks Asterisk to stop its recordings. The RecordingFinished event completes the row; closeOrphans is the safety net if it never comes. */
  async closeSession(sessionId: string): Promise<void> {
    const ari = this.getAri();
    if (!ari) return;
    const rows = await this.recordings().find({ session_id: sessionId, state: { $in: ['recording', 'paused'] } }).toArray();
    for (const rec of rows) await ari.request('POST', `/recordings/live/${seg(rec.name)}/stop`).catch(() => undefined);
  }

  /** Recordings left open by calls that are already over (a missed event, a restart). */
  async closeOrphans(): Promise<number> {
    const rows = await this.recordings().find({ state: { $in: ['recording', 'paused'] } }, { limit: 200 }).toArray();
    let n = 0;
    for (const rec of rows) {
      const s = await this.sessions().findOne({ _id: rec.session_id });
      const stale = this.now().getTime() - rec.started_at.getTime() > 5 * 3_600_000; // the longest recording is 4 hours
      // A call that ended a moment ago still has its RecordingFinished event on the way.
      const over = !s || (isFinal(s.state) && (!s.ended_at || this.now().getTime() - s.ended_at.getTime() > 120_000));
      if (over || stale) {
        await this.closeRow(rec).catch(() => undefined);
        n++;
      }
    }
    return n;
  }

  // ------------------------------------------------------------------------ queries

  async list(opts: { cursor?: string; limit: number; sessionId?: string }): Promise<{ recordings: RecordingView[]; nextCursor: string | null }> {
    const filter: Record<string, unknown> = {};
    if (opts.sessionId) filter.session_id = opts.sessionId;
    if (opts.cursor) {
      const c = decodeCursor(opts.cursor);
      if (!c) throw new CallError('validation_failed', 'invalid cursor');
      filter.$or = [{ started_at: { $lt: c.t } }, { started_at: c.t, _id: { $lt: c.id } }];
    }
    const rows = await this.recordings().find(filter, { sort: { started_at: -1, _id: -1 }, limit: opts.limit + 1 }).toArray();
    const page = rows.slice(0, opts.limit);
    const last = page[page.length - 1];
    return { recordings: page.map(recordingView), nextCursor: rows.length > opts.limit && last ? encodeCursor(last.started_at, last._id) : null };
  }

  async forSession(sessionId: string): Promise<RecordingView[]> {
    return (await this.recordings().find({ session_id: sessionId }, { sort: { started_at: 1 } }).toArray()).map(recordingView);
  }

  async get(id: string): Promise<RecordingDoc> {
    const rec = await this.recordings().findOne({ _id: id });
    if (!rec) throw new CallError('not_found', 'recording not found');
    return rec;
  }

  // ------------------------------------------------------------------------ playback

  private sign(recordingId: string, adminSessionId: string, exp: number): string {
    return createHmac('sha256', this.tokenKey).update(`v1|${recordingId}|${adminSessionId}|${exp}`).digest('base64url');
  }

  /** A short-lived URL bound to this admin session and this recording. The caller has already required step-up. */
  async grantPlayback(recordingId: string, adminSessionId: string, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner'): Promise<PlaybackGrant> {
    const rec = await this.get(recordingId);
    if (rec.state !== 'completed') throw new CallError('conflict', 'only a completed recording can be played');
    await (await this.encryption?.openFile(rec))?.close(); // a damaged file or a missing key is explained here, not by a silent player
    const exp = this.now().getTime() + this.opts.tokenTtlMs;
    await this.audit.append({
      actorType,
      actorId,
      action: 'recording.playback_granted',
      targetType: 'recording',
      targetId: rec._id,
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { sessionId: rec.session_id },
    });
    return { url: `/admin/v1/recordings/${rec._id}/audio?t=${exp}.${this.sign(rec._id, adminSessionId, exp)}`, expiresAt: new Date(exp).toISOString() };
  }

  private verifyToken(token: string, recordingId: string, adminSessionId: string): boolean {
    const m = /^([0-9]{10,16})\.([A-Za-z0-9_-]{43})$/.exec(token);
    if (!m) return false;
    const exp = Number(m[1]);
    const t = this.now().getTime();
    if (exp < t && (this.served.get(token)?.until ?? 0) < t) return false;
    const want = Buffer.from(this.sign(recordingId, adminSessionId, exp));
    const got = Buffer.from(m[2]!);
    return want.length === got.length && timingSafeEqual(want, got);
  }

  /**
   * The audio of a stored recording, encrypted or plain. An encrypted file is preferred; while the row says the plain one is still
   * the recording (not encrypted yet, or the plain copy not removed yet) Asterisk is asked. Once a recording is encrypted, a plain
   * file that turns up under its name is never served.
   */
  async openStored(rec: RecordingDoc, want: ByteRange | null = null): Promise<StoredAudio> {
    for (let attempt = 0; ; attempt++) {
      const plainCounts = !(rec.enc?.state === 'encrypted' && rec.enc.plain_removed);
      let file = null;
      let unreadable: CallError | null = null;
      try {
        file = (await this.encryption?.openFile(rec)) ?? null;
      } catch (err) {
        if (!(plainCounts && err instanceof CallError)) throw err;
        unreadable = err;
      }
      if (file) {
        try {
          const range = want ? resolveRange(want, file.size) : null;
          return { size: file.size, range, body: file.read(range?.start, range?.end), close: () => file.close() };
        } catch (err) {
          await file.close();
          throw err;
        }
      }
      if (!plainCounts) throw new CallError('recording_unreadable', 'the encrypted file of this recording is missing on the server');
      let res: Response;
      try {
        res = await this.ari().stream(`/recordings/stored/${seg(rec.name)}/file`);
      } catch (err) {
        // It may have been encrypted between the two lookups.
        const fresh = err instanceof AriError && err.status === 404 && attempt === 0 ? await this.recordings().findOne({ _id: rec._id }) : null;
        if (!fresh) throw unreadable ?? this.mapAri(err);
        rec = fresh;
        continue;
      }
      const len = res.headers.get('content-length');
      const size = len && /^[0-9]+$/.test(len) ? Number(len) : null;
      const close = async () => {
        if (!res.body?.locked) await res.body?.cancel().catch(() => undefined);
      };
      const source = (res.body ?? Readable.from([])) as unknown as AsyncIterable<Uint8Array>;
      if (!want || size === null) return { size, range: null, body: source, close };
      try {
        const range = resolveRange(want, size);
        return { size, range, body: sliceOf(source, range.start, range.end), close };
      } catch (err) {
        await close();
        throw err;
      }
    }
  }

  /** A token that is being played stays usable for seeking for the length of the recording plus its normal lifetime. */
  private tokenServed(token: string, rec: RecordingDoc): { until: number; kinds: Set<boolean> } {
    const t = this.now().getTime();
    for (const [k, v] of this.served) if (v.until < t) this.served.delete(k);
    let s = this.served.get(token);
    if (!s) this.served.set(token, (s = { until: t + (rec.duration_s ?? 0) * 1000 + this.opts.tokenTtlMs, kinds: new Set() }));
    return s;
  }

  /**
   * Streams a recording to the owner. Returns a ready response (200, 206 or 416); `release` must be called when the
   * download ends (it closes the file and frees the per-session concurrency slot).
   */
  async openAudio(
    recordingId: string,
    token: string,
    adminSessionId: string,
    actorId: string,
    download: boolean,
    meta: RequestMeta = {},
    range: ByteRange | null = null,
    actorType: 'owner' | 'application' = 'owner',
  ): Promise<{ res: Response; rec: RecordingDoc; release: () => void }> {
    if (!this.verifyToken(token, recordingId, adminSessionId)) {
      await this.audit.append({ actorType, actorId, action: 'recording.audio_denied', targetType: 'recording', targetId: recordingId, result: 'denied', ip: meta.ip, requestId: meta.requestId });
      throw new CallError('not_found', 'recording not found');
    }
    const rec = await this.get(recordingId);
    if (rec.state !== 'completed') throw new CallError('not_found', 'recording not found');
    // Owner: one counter per admin session. Application: one counter per token (a leaked URL only blocks itself) and a larger
    // cap per workstation grant key, so one slow reader cannot starve every agent of the workstation.
    const slots: Array<[string, number]> =
      actorType === 'application'
        ? [[`tok:${createHash('sha256').update(token).digest('hex').slice(0, 24)}`, this.opts.maxConcurrentDownloads], [adminSessionId, this.opts.maxConcurrentDownloads * 8]]
        : [[adminSessionId, this.opts.maxConcurrentDownloads]];
    const full = () => slots.some(([k, cap]) => (this.downloads.get(k) ?? 0) >= cap);
    // Seeking opens the next range while the browser is still closing the previous one.
    for (let i = 0; range && full() && i < 20; i++) await new Promise((r) => setTimeout(r, 50));
    if (full()) throw new CallError('conflict', 'too many recordings are being played at once');
    for (const [k] of slots) this.downloads.set(k, (this.downloads.get(k) ?? 0) + 1);
    let res: Response;
    let audio: StoredAudio | null = null;
    try {
      audio = await this.openStored(rec, range);
      const headers: Record<string, string> = { 'accept-ranges': 'bytes' };
      if (audio.range) headers['content-range'] = `bytes ${audio.range.start}-${audio.range.end}/${audio.size}`;
      if (audio.size !== null) headers['content-length'] = String(audio.range ? audio.range.end - audio.range.start + 1 : audio.size);
      res = new Response(Readable.toWeb(Readable.from(audio.body, { objectMode: false })) as never, { status: audio.range ? 206 : 200, headers });
    } catch (err) {
      if (!(err instanceof RangeNotSatisfiable)) {
        for (const [k] of slots) this.releaseSlot(k);
        throw err;
      }
      res = new Response(null, { status: 416, headers: { 'accept-ranges': 'bytes', 'content-range': `bytes */${err.size}` } });
    }
    const served = this.tokenServed(token, rec);
    // Every complete request is audited; a player that fetches the recording in many ranges is audited once per grant.
    if (audio && (!audio.range || !served.kinds.has(download))) {
      served.kinds.add(download);
      await this.audit.append({
        actorType,
        actorId,
        action: 'recording.audio_served',
        targetType: 'recording',
        targetId: rec._id,
        result: 'success',
        ip: meta.ip,
        requestId: meta.requestId,
        details: { sessionId: rec.session_id, download },
      });
    }
    let released = false;
    let cap: NodeJS.Timeout | null = null;
    const release = () => {
      if (!released) {
        released = true;
        if (cap) clearTimeout(cap);
        for (const [k] of slots) this.releaseSlot(k);
        void audio?.close().catch(() => undefined);
      }
    };
    // An application stream has a total time limit: a reader that never finishes cannot hold its slot forever.
    if (actorType === 'application') {
      cap = setTimeout(release, this.opts.appStreamMaxMs);
      cap.unref?.();
    }
    return { res, rec, release };
  }

  private releaseSlot(adminSessionId: string): void {
    const n = (this.downloads.get(adminSessionId) ?? 1) - 1;
    if (n <= 0) this.downloads.delete(adminSessionId);
    else this.downloads.set(adminSessionId, n);
  }

  // ------------------------------------------------------------------------ deletion and retention

  /** Deletes every stored copy, then the row's claim that there is one. Asterisk is asked first: if it cannot be reached nothing has changed yet. */
  private async removeStored(row: RecordingDoc, reason: string): Promise<void> {
    const run = async () => {
      const rec = await this.get(row._id);
      const plainGone = rec.enc?.state === 'encrypted' && rec.enc.plain_removed;
      try {
        await this.ari().request('DELETE', `/recordings/stored/${seg(rec.name)}`);
      } catch (err) {
        // Already gone in Asterisk: the database entry is still marked deleted.
        if (!plainGone && !(err instanceof AriError && err.status === 404)) throw this.mapAri(err);
      }
      await this.encryption?.removeFiles(rec);
      await this.recordings().updateOne({ _id: rec._id }, { $set: { state: 'deleted', deleted_at: this.now(), delete_reason: reason }, $unset: { enc: '' } });
    };
    if (!this.encryption) return run();
    this.encryption.interrupt(row._id);
    return this.encryption.exclusive(row._id, run);
  }

  async delete(id: string, actorId: string, meta: RequestMeta = {}): Promise<void> {
    const rec = await this.get(id);
    if (rec.state === 'recording' || rec.state === 'paused') throw new CallError('conflict', 'stop the recording before deleting it');
    if (rec.state === 'deleted') return;
    await this.removeStored(rec, 'owner');
    await this.audit.append({ actorType: 'owner', actorId, action: 'recording.deleted', targetType: 'recording', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { sessionId: rec.session_id } });
  }

  /** Deletes recordings past their retention date. Safe to run at any time and repeatedly. */
  async sweep(actorId: string | null = null, meta: RequestMeta = {}): Promise<{ deleted: number; errors: number }> {
    await this.closeOrphans().catch(() => undefined);
    const due = await this.recordings()
      .find({ state: { $in: ['completed', 'failed'] }, retention_until: { $lte: this.now() } }, { limit: 200 })
      .toArray();
    let deleted = 0;
    let errors = 0;
    for (const rec of due) {
      try {
        await this.removeStored(rec, 'retention');
        deleted++;
      } catch {
        errors++;
      }
    }
    if (deleted || errors || actorId) {
      await this.audit.append({
        actorType: actorId ? 'owner' : 'system',
        actorId,
        action: 'recording.retention_run',
        result: errors ? 'failure' : 'success',
        ip: meta.ip,
        requestId: meta.requestId,
        details: { deleted, errors },
      });
    }
    return { deleted, errors };
  }

  /** Retention every hour, and the encryption worker. */
  startSweeper(everyMs = 3_600_000): void {
    if (this.sweeper) return;
    this.encryption?.start();
    this.sweeper = setInterval(() => void this.sweep().catch(() => undefined), everyMs);
    this.sweeper.unref();
  }
  async stopSweeper(): Promise<void> {
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
    await this.encryption?.stop();
  }
}

export function encodeCursor(t: Date, id: string): string {
  return Buffer.from(`${t.getTime()}|${id}`).toString('base64url');
}
export function decodeCursor(c: string): { t: Date; id: string } | null {
  try {
    const [ms, id] = Buffer.from(c, 'base64url').toString().split('|');
    const n = Number(ms);
    if (!id || !Number.isFinite(n) || id.length > 64) return null;
    return { t: new Date(n), id };
  } catch {
    return null;
  }
}
