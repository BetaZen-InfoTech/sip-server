import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { statfs } from 'node:fs/promises';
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

/**
 * Recording (CALL-05, SEC-17). Asterisk records the mixed bridge audio itself (ARI), the files stay
 * in its spool directory, and this service never touches the filesystem: the hash is computed from
 * the file as ARI streams it, playback is proxied through ARI, deletion uses ARI. A recording that
 * needs a consent announcement is refused when the announcement prompt is not installed.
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
}

const PLAYBACK_TTL_MS = 5 * 60_000;
const PROMPT_RECHECK_MS = 60_000;
const MAX_TRACKS_PER_CALL = 40;

export class RecordingService {
  private promptCache: { at: number; ok: boolean } | null = null;
  private readonly downloads = new Map<string, number>();
  private sweeper: NodeJS.Timeout | null = null;
  private readonly opts: Required<Omit<RecordingServiceOptions, 'statfs'>> & { statfs: NonNullable<RecordingServiceOptions['statfs']> };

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
    };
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

  private async diskInfo(): Promise<{ freeBytes: number; totalBytes: number } | null> {
    try {
      const s = await this.opts.statfs(this.opts.diskPath);
      return { freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize) };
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
  async start(sessionId: string, by: 'owner' | 'policy', actorId: string | null, meta: RequestMeta = {}): Promise<RecordingDoc | null> {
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
      actorType: actorId ? 'owner' : 'system',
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

  private async control(sessionId: string, action: 'pause' | 'resume' | 'stop', actorId: string, meta: RequestMeta): Promise<RecordingDoc> {
    const rec = await this.activeFor(sessionId);
    if (!rec) throw new CallError('call_state_changed', 'this call is not being recorded');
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
      actorType: 'owner',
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
  pause(sessionId: string, actorId: string, meta: RequestMeta = {}) {
    return this.control(sessionId, 'pause', actorId, meta);
  }
  resume(sessionId: string, actorId: string, meta: RequestMeta = {}) {
    return this.control(sessionId, 'resume', actorId, meta);
  }
  stop(sessionId: string, actorId: string, meta: RequestMeta = {}) {
    return this.control(sessionId, 'stop', actorId, meta);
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
      await this.recordings().updateOne({ _id: rec._id }, { $set: { ...base, state: 'failed', error: 'Asterisk reported a recording failure' } });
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
      await this.recordings().updateOne({ _id: rec._id }, { $set: { ...base, state: 'completed', size_bytes: size, sha256: hash.digest('hex'), error: null } });
    } catch (err) {
      // Only a definite "not there" fails the recording. A disconnect or a server error leaves it open
      // so reconciliation, or the retention sweep, can finish it once Asterisk is reachable again.
      if (err instanceof AriError && err.status === 404) {
        await this.recordings().updateOne({ _id: rec._id }, { $set: { ...base, state: 'failed', error: 'the stored recording could not be read from Asterisk' } });
      }
    }
  }

  /** Closes one recording row whose RecordingFinished event was missed: stops it in Asterisk, then hashes the file. */
  private async closeRow(rec: RecordingDoc): Promise<void> {
    const ari = this.getAri();
    if (!ari) return;
    await ari.request('POST', `/recordings/live/${seg(rec.name)}/stop`).catch(() => undefined);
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
  async grantPlayback(recordingId: string, adminSessionId: string, actorId: string, meta: RequestMeta = {}): Promise<PlaybackGrant> {
    const rec = await this.get(recordingId);
    if (rec.state !== 'completed') throw new CallError('conflict', 'only a completed recording can be played');
    const exp = this.now().getTime() + this.opts.tokenTtlMs;
    await this.audit.append({
      actorType: 'owner',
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
    if (exp < this.now().getTime()) return false;
    const want = Buffer.from(this.sign(recordingId, adminSessionId, exp));
    const got = Buffer.from(m[2]!);
    return want.length === got.length && timingSafeEqual(want, got);
  }

  /**
   * Streams a recording through ARI. Returns the upstream response; `release` must be called when the
   * download ends (it frees the per-session concurrency slot).
   */
  async openAudio(
    recordingId: string,
    token: string,
    adminSessionId: string,
    actorId: string,
    download: boolean,
    meta: RequestMeta = {},
  ): Promise<{ res: Response; rec: RecordingDoc; release: () => void }> {
    if (!this.verifyToken(token, recordingId, adminSessionId)) {
      await this.audit.append({ actorType: 'owner', actorId, action: 'recording.audio_denied', targetType: 'recording', targetId: recordingId, result: 'denied', ip: meta.ip, requestId: meta.requestId });
      throw new CallError('not_found', 'recording not found');
    }
    const rec = await this.get(recordingId);
    if (rec.state !== 'completed') throw new CallError('not_found', 'recording not found');
    const open = this.downloads.get(adminSessionId) ?? 0;
    if (open >= this.opts.maxConcurrentDownloads) throw new CallError('conflict', 'too many recordings are being played at once');
    this.downloads.set(adminSessionId, open + 1);
    let res: Response;
    try {
      res = await this.ari().stream(`/recordings/stored/${seg(rec.name)}/file`);
    } catch (err) {
      this.releaseSlot(adminSessionId);
      throw this.mapAri(err);
    }
    await this.audit.append({
      actorType: 'owner',
      actorId,
      action: 'recording.audio_served',
      targetType: 'recording',
      targetId: rec._id,
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { sessionId: rec.session_id, download },
    });
    let released = false;
    return {
      res,
      rec,
      release: () => {
        if (!released) {
          released = true;
          this.releaseSlot(adminSessionId);
        }
      },
    };
  }

  private releaseSlot(adminSessionId: string): void {
    const n = (this.downloads.get(adminSessionId) ?? 1) - 1;
    if (n <= 0) this.downloads.delete(adminSessionId);
    else this.downloads.set(adminSessionId, n);
  }

  // ------------------------------------------------------------------------ deletion and retention

  private async removeStored(rec: RecordingDoc, reason: string): Promise<void> {
    try {
      await this.ari().request('DELETE', `/recordings/stored/${seg(rec.name)}`);
    } catch (err) {
      // Already gone in Asterisk: the database entry is still marked deleted.
      if (!(err instanceof AriError && err.status === 404)) throw this.mapAri(err);
    }
    await this.recordings().updateOne({ _id: rec._id }, { $set: { state: 'deleted', deleted_at: this.now(), delete_reason: reason } });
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

  startSweeper(everyMs = 3_600_000): void {
    if (this.sweeper) return;
    this.sweeper = setInterval(() => void this.sweep().catch(() => undefined), everyMs);
    this.sweeper.unref();
  }
  stopSweeper(): void {
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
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
