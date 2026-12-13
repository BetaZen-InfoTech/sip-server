import { constants } from 'node:fs';
import { access, open, readdir, rename, stat, statfs, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Store } from '../database/mongo';
import type { RequestMeta } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import type { MasterKeyring } from '../security/secret-vault';
import { AriError, seg, type AriClient } from './ari-client';
import {
  CallError,
  FINAL_STATES,
  RECORDING_NAME_RE,
  SETTING_RECORDING_CONVERSION,
  type CallSessionDoc,
  type RecordingDoc,
  type RecordingEncDoc,
  type RecordingEncryptionView,
} from './call-model';
import { EncryptedRecording, RecordingCryptoError, RecordingKeys, encryptRecording, inspectRecordingFile, rewrapRecording, type Pace } from './recording-crypto';

/**
 * Encryption of finished recordings (SEC-17, ADR-123).
 *
 * Asterisk writes a plain file while the call runs; only Asterisk's user can enter that directory. This service reads the finished file
 * through ARI, writes an encrypted copy into its own directory and then asks Asterisk to delete the plain one. The order is what
 * makes a crash harmless at every step:
 *   1. copy to `<name>.bzrec.partial`, sync      crash: the plain file is the recording; the partial file is removed at start
 *   2. read the copy back, compare the SHA-256   crash: same
 *   3. rename to `<name>.bzrec`, sync directory  crash: both are complete; the copy is checked and adopted at start
 *   4. mark the row `encrypted`                  crash: both are complete; the copy is checked again, then step 5
 *   5. delete the plain file through ARI         crash: the plain file is gone or not; step 5 is repeated ("not found" is success)
 *   6. mark `plain_removed`
 * The plain file is never deleted before steps 1 to 4 are done, and the data key is inside the encrypted file, so no database state
 * is needed to read it.
 */
export const RECORDING_FILE_SUFFIX = '.bzrec';
const PARTIAL = '.partial';
/** The helper holds plain files in place while it archives them; a hold older than this was left by a crash. */
const HOLD_MAX_MS = 24 * 3_600_000;
const DISK_RESERVE = 256 * 1024 * 1024;
const MB = 1024 * 1024;

export interface RecordingEncryptionOptions {
  keyring: MasterKeyring;
  /** Directory owned by the service user (mode 0700), created by the installer. */
  dir: string;
  /** false: encrypts nothing and removes no plain file; everything that is encrypted stays readable, deletable and re-wrappable. */
  enabled?: boolean;
  /** Written by the helper while it makes a backup with recordings. */
  holdFile?: string;
  log?: (level: 'warn' | 'error', msg: string) => void;
  tickMs?: number;
  /** Bytes per second: a recording that just finished, the conversion, and the conversion while calls are live. */
  rates?: { fresh: number; convert: number; convertWithCalls: number };
  statfs?: (path: string) => Promise<{ bavail: number | bigint; bsize: number | bigint }>;
  /** Tests: called before each step; a promise that never settles stands for a process that died there. */
  step?: (step: 'copying' | 'copied' | 'checked' | 'renamed' | 'recorded' | 'plain_deleted', rec: RecordingDoc) => Promise<void> | void;
}

interface Conversion {
  state: 'running' | 'paused' | 'done';
  total: number;
  startedAt: string;
  startedBy: string;
  finishedAt: string | null;
  problem: string | null;
}

const errnoOf = (e: unknown) => (e as NodeJS.ErrnoException | null)?.code;
const iso = (d: Date) => d.toISOString();
class Stopped extends Error {}

export const pendingEnc = (): RecordingEncDoc => ({ state: 'pending', key_version: null, file_bytes: null, plain_removed: false, encrypted_at: null, attempts: 0, next_attempt_at: null, error: null });

/** Makes a rename or an unlink durable. Windows (development only) cannot open a directory. */
async function syncDir(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  const fh = await open(dir, 'r');
  try {
    await fh.sync();
  } finally {
    await fh.close();
  }
}

export class RecordingEncryptionService {
  readonly keys: RecordingKeys;
  private readonly o: Required<Omit<RecordingEncryptionOptions, 'holdFile' | 'step'>> & Pick<RecordingEncryptionOptions, 'holdFile' | 'step'>;
  private timer: NodeJS.Timeout | null = null;
  private loop: Promise<void> | null = null;
  private again = false;
  private stopping = new AbortController();
  private reconciled = false;
  private current: { id: string; abort: AbortController } | null = null;
  private readonly locks = new Map<string, Promise<unknown>>();
  private live: { at: number; any: boolean } = { at: 0, any: false };
  private orphans = new Map<string, number[]>();

  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
    private readonly getAri: () => AriClient | null,
    opts: RecordingEncryptionOptions,
  ) {
    this.keys = new RecordingKeys(opts.keyring);
    this.o = {
      ...opts,
      enabled: opts.enabled ?? true,
      log: opts.log ?? (() => undefined),
      tickMs: opts.tickMs ?? 30_000,
      rates: opts.rates ?? { fresh: 32 * MB, convert: 8 * MB, convertWithCalls: 2 * MB },
      statfs: opts.statfs ?? ((p) => statfs(p)),
    };
  }

  private rows() {
    return this.store.col<RecordingDoc>('recordings');
  }
  private settings() {
    return this.store.col<{ _id: string; value: unknown; updated_at: Date; updated_by: string }>('server_settings');
  }
  get dir(): string {
    return this.o.dir;
  }
  private file(name: string): string {
    if (!RECORDING_NAME_RE.test(name)) throw new CallError('validation_failed', 'invalid recording name');
    return join(this.o.dir, `${name}${RECORDING_FILE_SUFFIX}`);
  }

  async available(): Promise<boolean> {
    try {
      if (!(await stat(this.o.dir)).isDirectory()) return false;
      await access(this.o.dir, constants.R_OK | constants.W_OK | constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------------------ worker

  start(): void {
    if (this.timer) return;
    this.stopping = new AbortController();
    this.timer = setInterval(() => this.kick(), this.o.tickMs);
    this.timer.unref();
    this.kick();
  }

  /** Stops between two chunks; what was unfinished is picked up at the next start. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.stopping.abort();
    this.current?.abort.abort();
    await this.loop?.catch(() => undefined);
  }

  /** There may be something to do. No effect unless the worker was started. */
  kick(): void {
    if (!this.timer) return;
    this.again = true;
    if (this.loop) return;
    this.loop = (async () => {
      try {
        while (this.again && !this.stopping.signal.aborted) {
          this.again = false;
          while (!this.stopping.signal.aborted && (await this.runOnce())) {
            /* drain */
          }
        }
      } catch (e) {
        if (!this.stopping.signal.aborted) this.o.log('warn', `recording encryption: ${e instanceof Error ? e.message : 'failed'}`);
      } finally {
        this.loop = null;
      }
    })();
  }

  /** One unit of work; false when nothing is due. The first call after a start compares the directory with the database. */
  async runOnce(): Promise<boolean> {
    if (!(await this.available())) return false;
    if (!this.reconciled) {
      await this.reconcile();
      this.reconciled = true;
    }
    const due = { state: { $in: ['completed', 'failed'] as RecordingDoc['state'][] }, $or: [{ 'enc.next_attempt_at': null }, { 'enc.next_attempt_at': { $lte: this.now() } }] };
    if (this.o.enabled && this.getAri()) {
      const left = (await this.held()) ? null : await this.rows().findOne({ ...due, 'enc.state': 'encrypted', 'enc.plain_removed': false } as never);
      if (left) return this.work(left, (rec, pace) => this.finishPlain(rec, pace), false);
      const pending = await this.rows().findOne({ ...due, 'enc.state': 'pending' } as never, { sort: { started_at: 1 } });
      if (pending) return this.work(pending, (rec, pace) => this.encrypt(rec, pace, false), false);
    }
    const stale = await this.rows().findOne({ ...due, 'enc.state': 'encrypted', 'enc.key_version': { $ne: this.keys.current } } as never);
    if (stale) return this.work(stale, (rec) => this.rewrap(rec), false);
    return this.convertNext();
  }

  /** Runs fn on the fresh row while nobody else touches this recording. Errors are recorded on the row and retried later. */
  private async work(row: RecordingDoc, fn: (rec: RecordingDoc, pace: Pace) => Promise<void>, background: boolean): Promise<boolean> {
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, this.stopping.signal]);
    return this.exclusive(row._id, async () => {
      const rec = await this.rows().findOne({ _id: row._id, state: { $in: ['completed', 'failed'] } });
      if (!rec) return true;
      this.current = { id: rec._id, abort };
      try {
        await fn(rec, this.pacer(background, signal));
        return true;
      } catch (err) {
        if (err instanceof Stopped || signal.aborted) return !this.stopping.signal.aborted;
        // Asterisk went away: nothing is wrong with this recording, the next tick tries again.
        if (err instanceof AriError && err.status === 0) return false;
        await this.failure(rec, err instanceof Error ? err.message : 'failed');
        return true;
      } finally {
        this.current = null;
      }
    });
  }

  private pacer(background: boolean, signal: AbortSignal): Pace {
    let debt = 0;
    return async (bytes) => {
      if (signal.aborted) throw new Stopped();
      const r = this.o.rates;
      debt += (bytes / (background ? ((await this.callsLive()) ? r.convertWithCalls : r.convert) : r.fresh)) * 1000;
      if (debt < 20) return;
      const t = Date.now();
      await sleep(debt, undefined, { signal }).catch(() => {
        throw new Stopped();
      });
      debt = Math.max(0, debt - (Date.now() - t));
    };
  }

  private async callsLive(): Promise<boolean> {
    if (Date.now() - this.live.at > 5000) {
      const s = await this.store.col<CallSessionDoc>('call_sessions').findOne({ state: { $nin: [...FINAL_STATES] } }, { projection: { _id: 1 } });
      this.live = { at: Date.now(), any: s !== null };
    }
    return this.live.any;
  }

  private async failure(rec: RecordingDoc, error: string): Promise<void> {
    // Read again: a step may have moved the row on before it failed (for example encrypted, but the plain file could not be deleted).
    const enc = (await this.rows().findOne({ _id: rec._id }))?.enc ?? pendingEnc();
    const attempts = enc.attempts + 1;
    const next = new Date(this.now().getTime() + Math.min(6 * 3_600_000, 60_000 * 2 ** Math.min(attempts - 1, 10)));
    const msg = error.slice(0, 300);
    await this.rows().updateOne({ _id: rec._id, state: rec.state }, { $set: { enc: { ...enc, attempts, next_attempt_at: next, error: msg } } });
    if (attempts > 1) return;
    this.o.log('warn', `recording ${rec._id} could not be encrypted: ${msg}`);
    await this.audit.append({ actorType: 'system', actorId: 'recording-encryption', action: 'recording.encryption_failed', targetType: 'recording', targetId: rec._id, result: 'failure', details: { sessionId: rec.session_id, error: msg } });
  }

  /** Serialises everything that writes or deletes the files of one recording. */
  async exclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const run = prev.then(fn);
    const tail = run.catch(() => undefined);
    this.locks.set(id, tail);
    try {
      return await run;
    } finally {
      if (this.locks.get(id) === tail) this.locks.delete(id);
    }
  }

  // ------------------------------------------------------------------------ one recording

  private async step(step: Parameters<NonNullable<RecordingEncryptionOptions['step']>>[0], rec: RecordingDoc): Promise<void> {
    await this.o.step?.(step, rec);
  }

  /** Reads an existing encrypted file completely. null: there is none. */
  private async checkFile(rec: RecordingDoc, path: string, pace: Pace): Promise<{ ok: true; size: number; sha256: string; keyVersion: number; fileBytes: number } | { ok: false; error: string } | null> {
    try {
      const f = await EncryptedRecording.open(path, rec._id, this.keys);
      const out = { ok: true as const, size: f.size, keyVersion: f.keyVersion, fileBytes: f.fileBytes, sha256: await f.verify(pace) };
      if (rec.sha256 && rec.sha256 !== out.sha256) return { ok: false, error: 'the encrypted copy does not match the checksum taken when the recording finished' };
      return out;
    } catch (err) {
      if (errnoOf(err) === 'ENOENT') return null;
      if (err instanceof RecordingCryptoError) return { ok: false, error: err.message };
      throw err;
    }
  }

  private async encrypt(rec: RecordingDoc, pace: Pace, background: boolean): Promise<void> {
    const ari = this.getAri();
    if (!ari) throw new AriError(0, 'not connected');
    const path = this.file(rec.name);
    const partial = path + PARTIAL;
    // A crash after the rename, or a database restored from before the encryption: the copy is there already.
    const have = await this.checkFile(rec, path, pace);
    if (have?.ok) return this.commit(rec, have, background);
    if (rec.size_bytes && !(await this.hasRoom(rec.size_bytes))) throw new Error('not enough free disk space to write the encrypted copy; the recording stays as it is');
    let res: Response;
    try {
      res = await ari.stream(`/recordings/stored/${seg(rec.name)}/file`);
    } catch (err) {
      if (!(err instanceof AriError && err.status === 404)) throw err;
      // Neither copy can be read. Nothing is deleted: a damaged or foreign file may still be recovered from a backup or with its key.
      const error = rec.state === 'failed' && !have ? null : (have?.error ?? 'the recording file is no longer on the server');
      await this.rows().updateOne({ _id: rec._id, state: rec.state }, { $set: { enc: { ...pendingEnc(), state: 'missing', plain_removed: true, error } } });
      return;
    }
    await this.step('copying', rec);
    await unlink(partial).catch(() => undefined);
    const made = await encryptRecording(partial, rec._id, (res.body ?? []) as unknown as AsyncIterable<Uint8Array>, this.keys, pace);
    try {
      await this.step('copied', rec);
      if (rec.sha256 && made.sha256 !== rec.sha256) throw new Error('the plain file does not match the checksum taken when the recording finished; it was left as it is');
      const announced = res.headers.get('content-length');
      if (announced && Number(announced) !== made.size) throw new Error('Asterisk sent an incomplete file; the plain file was left as it is');
      const back = await this.checkFile(rec, partial, pace);
      if (!back?.ok || back.sha256 !== made.sha256 || back.size !== made.size) throw new Error('the encrypted copy could not be read back correctly; the plain file was left as it is');
      await this.step('checked', rec);
      await rename(partial, path);
    } catch (err) {
      await unlink(partial).catch(() => undefined);
      throw err;
    }
    await syncDir(this.o.dir);
    await this.step('renamed', rec);
    await this.commit(rec, made, background);
  }

  private async commit(rec: RecordingDoc, f: { keyVersion: number; fileBytes: number }, background: boolean): Promise<void> {
    const enc: RecordingEncDoc = { state: 'encrypted', key_version: f.keyVersion, file_bytes: f.fileBytes, plain_removed: false, encrypted_at: this.now(), attempts: 0, next_attempt_at: null, error: null };
    await this.rows().updateOne({ _id: rec._id, state: rec.state }, { $set: { enc } });
    await this.step('recorded', rec);
    // The conversion is audited as one run; a recording of today has its own trail (started, finished, encrypted, played).
    if (!background) await this.audit.append({ actorType: 'system', actorId: 'recording-encryption', action: 'recording.encrypted', targetType: 'recording', targetId: rec._id, result: 'success', details: { sessionId: rec.session_id, keyVersion: f.keyVersion } });
    await this.removePlain({ ...rec, enc });
  }

  /** The row says encrypted but the plain file was not confirmed deleted: the copy is read completely once more before it goes. */
  private async finishPlain(rec: RecordingDoc, pace: Pace): Promise<void> {
    const f = await this.checkFile(rec, this.file(rec.name), pace);
    if (f?.ok) return this.removePlain(rec);
    await this.rows().updateOne({ _id: rec._id, state: rec.state }, { $set: { enc: pendingEnc() } });
  }

  private async removePlain(rec: RecordingDoc): Promise<void> {
    if (await this.held()) return; // the worker comes back to it
    const ari = this.getAri();
    if (!ari) return;
    try {
      await ari.request('DELETE', `/recordings/stored/${seg(rec.name)}`);
    } catch (err) {
      if (!(err instanceof AriError && err.status === 404)) throw err;
    }
    await this.step('plain_deleted', rec);
    await this.rows().updateOne({ _id: rec._id, 'enc.state': 'encrypted' } as never, { $set: { 'enc.plain_removed': true, 'enc.attempts': 0, 'enc.next_attempt_at': null, 'enc.error': null } } as never);
  }

  private async rewrap(rec: RecordingDoc): Promise<void> {
    let version: number;
    try {
      version = await rewrapRecording(this.file(rec.name), this.keys);
    } catch (err) {
      throw errnoOf(err) === 'ENOENT' ? new Error('the encrypted file is missing') : err;
    }
    await this.rows().updateOne({ _id: rec._id, 'enc.state': 'encrypted' } as never, { $set: { 'enc.key_version': version, 'enc.attempts': 0, 'enc.next_attempt_at': null, 'enc.error': null } } as never);
  }

  private async hasRoom(bytes: number): Promise<boolean> {
    const s = await this.o.statfs(this.o.dir);
    return Number(s.bavail) * Number(s.bsize) >= bytes + DISK_RESERVE;
  }

  /** True while the helper archives recordings: it lists the plain files first, so they must not disappear under it. */
  private async held(): Promise<boolean> {
    if (!this.o.holdFile) return false;
    try {
      return Date.now() - (await stat(this.o.holdFile)).mtimeMs < HOLD_MAX_MS;
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------------------ start-up comparison

  /**
   * Compares the directory with the database: after a crash, and after a restore of either one without the other.
   * Deletes only unfinished copies; everything else becomes work for the normal steps, which check before they act.
   */
  async reconcile(): Promise<void> {
    const names = new Set<string>();
    this.orphans = new Map();
    for (const f of await readdir(this.o.dir)) {
      if (f.endsWith(RECORDING_FILE_SUFFIX + PARTIAL)) await unlink(join(this.o.dir, f)).catch(() => undefined);
      else if (f.endsWith(RECORDING_FILE_SUFFIX) && RECORDING_NAME_RE.test(f.slice(0, -RECORDING_FILE_SUFFIX.length))) names.add(f.slice(0, -RECORDING_FILE_SUFFIX.length));
    }
    const all = [...names];
    for (let i = 0; i < all.length; i += 500) {
      const part = all.slice(i, i + 500);
      const rows = new Map((await this.rows().find({ name: { $in: part } }, { projection: { name: 1, state: 1, enc: 1 } }).toArray()).map((r) => [r.name, r]));
      for (const name of part) {
        const head = await inspectRecordingFile(this.file(name)).catch(() => null);
        const row = rows.get(name);
        if (!row || (row.state !== 'completed' && row.state !== 'failed')) {
          this.orphans.set(name, head?.slots.map((s) => s.version) ?? []);
          continue;
        }
        if (row.enc?.state !== 'encrypted') {
          await this.rows().updateOne({ _id: row._id, state: row.state }, { $set: { enc: pendingEnc() } });
          continue;
        }
        const error = !head
          ? 'the encrypted file is damaged'
          : head.slots.some((s) => this.keys.holds(s))
            ? null
            : `encrypted with master key version ${head.slots.map((s) => `${s.version} (fingerprint ${s.fingerprint})`).join(' or ')}, which this server does not have`;
        // A file restored from before a rotation, or a rotation interrupted between its two slots, still names an older version.
        const version = head?.slots.find((s) => s.version !== this.keys.current)?.version ?? head?.slots[0]?.version ?? row.enc.key_version;
        if (error !== row.enc.error || version !== row.enc.key_version) {
          await this.rows().updateOne({ _id: row._id }, { $set: { 'enc.key_version': version, 'enc.error': error, 'enc.attempts': 0, 'enc.next_attempt_at': null } } as never);
        }
      }
    }
    for await (const row of this.rows().find({ 'enc.state': 'encrypted' } as never, { projection: { name: 1 } })) {
      if (names.has(row.name)) continue;
      await this.rows().updateOne({ _id: row._id, 'enc.state': 'encrypted' } as never, { $set: { enc: pendingEnc() } });
    }
    // Looked for once more at every start: a restore may have brought the file back.
    await this.rows().updateMany({ state: { $in: ['completed', 'failed'] }, 'enc.state': 'missing' } as never, { $set: { enc: pendingEnc() } });
    if (this.orphans.size) this.o.log('warn', `${this.orphans.size} encrypted recording file(s) have no recording row; they are kept`);
  }

  // ------------------------------------------------------------------------ conversion of older recordings

  private plainFilter() {
    return { state: { $in: ['completed', 'failed'] as RecordingDoc['state'][] }, enc: null };
  }
  private async conversion(): Promise<Conversion | null> {
    return ((await this.settings().findOne({ _id: SETTING_RECORDING_CONVERSION }))?.value as Conversion | undefined) ?? null;
  }
  private async saveConversion(value: Conversion, by: string): Promise<void> {
    await this.settings().updateOne({ _id: SETTING_RECORDING_CONVERSION }, { $set: { value, updated_at: this.now(), updated_by: by } }, { upsert: true });
  }

  async control(action: 'start' | 'pause', actorId: string, meta: RequestMeta = {}): Promise<RecordingEncryptionView> {
    const c = await this.conversion();
    if (action === 'start') {
      if (!this.o.enabled || !(await this.available())) throw new CallError('conflict', this.unavailableText());
      const left = await this.rows().countDocuments(this.plainFilter());
      if (left === 0) throw new CallError('conflict', 'there is no unencrypted recording to convert');
      if (c?.state !== 'running') {
        const resumed = c?.state === 'paused';
        await this.saveConversion({ state: 'running', total: resumed ? Math.max(c.total, left) : left, startedAt: resumed ? c.startedAt : iso(this.now()), startedBy: actorId, finishedAt: null, problem: null }, actorId);
      }
    } else {
      if (c?.state !== 'running') throw new CallError('conflict', 'no conversion is running');
      await this.saveConversion({ ...c, state: 'paused' }, actorId);
    }
    await this.audit.append({ actorType: 'owner', actorId, action: action === 'start' ? 'recording.encryption.conversion_started' : 'recording.encryption.conversion_paused', targetType: 'setting', targetId: SETTING_RECORDING_CONVERSION, result: 'success', ip: meta.ip, requestId: meta.requestId });
    this.kick();
    return this.view();
  }

  private async convertNext(): Promise<boolean> {
    const c = await this.conversion();
    if (!this.o.enabled || c?.state !== 'running' || !this.getAri()) return false;
    const rec = await this.rows().findOne(this.plainFilter(), { sort: { started_at: 1 } });
    if (!rec) {
      await this.saveConversion({ ...c, state: 'done', finishedAt: iso(this.now()) }, 'system');
      const problems = await this.rows().countDocuments({ state: 'completed', 'enc.error': { $type: 'string' } } as never);
      await this.audit.append({ actorType: 'system', actorId: 'recording-encryption', action: 'recording.encryption.conversion_finished', targetType: 'setting', targetId: SETTING_RECORDING_CONVERSION, result: problems ? 'failure' : 'success', details: { total: c.total, problems } });
      return false;
    }
    if (rec.size_bytes && !(await this.hasRoom(rec.size_bytes))) {
      await this.saveConversion({ ...c, state: 'paused', problem: 'not enough free disk space; free some space and start the conversion again' }, 'system');
      return false;
    }
    return this.work(rec, (r, pace) => this.encrypt(r, pace, true), true);
  }

  // ------------------------------------------------------------------------ reading and deleting

  /** The encrypted file opened for reading, or null when there is none. Throws a CallError that says why it cannot be read. */
  async openFile(rec: RecordingDoc): Promise<EncryptedRecording | null> {
    try {
      const f = await EncryptedRecording.open(this.file(rec.name), rec._id, this.keys);
      if (rec.size_bytes !== null && rec.size_bytes !== f.size) {
        await f.close();
        throw new CallError('recording_unreadable', 'the encrypted recording does not have the length that was recorded for it');
      }
      return f;
    } catch (err) {
      if (errnoOf(err) === 'ENOENT') return null;
      if (err instanceof RecordingCryptoError) throw new CallError('recording_unreadable', err.message);
      throw err;
    }
  }

  /** Stops a copy that is being made of this recording, so a deletion does not wait for it. */
  interrupt(id: string): void {
    if (this.current?.id === id) this.current.abort.abort();
  }

  async removeFiles(rec: RecordingDoc): Promise<void> {
    if (rec.enc?.state === 'encrypted' && !(await this.available())) throw new CallError('runtime_unavailable', `the folder for encrypted recordings (${this.o.dir}) cannot be used`);
    const path = this.file(rec.name);
    let any = false;
    for (const p of [path, path + PARTIAL]) {
      try {
        await unlink(p);
        any = true;
      } catch (err) {
        if (errnoOf(err) !== 'ENOENT') throw err;
      }
    }
    if (any) await syncDir(this.o.dir);
  }

  // ------------------------------------------------------------------------ master-key versions

  /**
   * Re-wraps the data keys of every stored recording with the current master-key version (the audio is not rewritten).
   * Works for at most `budgetMs`; the worker does the rest. Every old key version stays in the keyring throughout.
   */
  async rewrapAll(budgetMs = 10_000): Promise<{ rewrapped: number; remaining: number }> {
    const end = Date.now() + budgetMs;
    let rewrapped = 0;
    if (await this.available()) {
      for await (const row of this.rows().find({ 'enc.state': 'encrypted', 'enc.key_version': { $ne: this.keys.current } } as never)) {
        if (Date.now() > end) break;
        await this.exclusive(row._id, async () => {
          const rec = await this.rows().findOne({ _id: row._id, 'enc.state': 'encrypted' } as never);
          if (!rec) return;
          try {
            await this.rewrap(rec);
            rewrapped++;
          } catch (err) {
            await this.failure(rec, err instanceof Error ? err.message : 'failed');
          }
        });
      }
      for (const [name, versions] of this.orphans) {
        if (Date.now() > end || versions.every((v) => v === this.keys.current)) continue;
        await rewrapRecording(this.file(name), this.keys).then((v) => this.orphans.set(name, [v])).catch(() => undefined);
      }
    }
    this.kick();
    return { rewrapped, remaining: await this.staleCount() };
  }

  async staleCount(): Promise<number> {
    const orphans = [...this.orphans.values()].filter((v) => v.some((x) => x !== this.keys.current)).length;
    return (await this.rows().countDocuments({ 'enc.state': 'encrypted', 'enc.key_version': { $ne: this.keys.current } } as never)) + orphans;
  }

  /** Master-key versions without which at least one stored recording cannot be opened. */
  async versionsInUse(): Promise<number[]> {
    const rows = (await this.rows().distinct('enc.key_version' as never, { 'enc.state': 'encrypted' } as never)) as unknown as (number | null)[];
    return [...new Set([...rows.filter((v): v is number => typeof v === 'number'), ...[...this.orphans.values()].flat()])].sort((a, b) => a - b);
  }

  /** Files that only this server's present master key opens: replacing the key would make them unreadable. */
  async filesUnderThisKey(): Promise<number> {
    if (!(await this.available())) return 0;
    let n = 0;
    for (const f of await readdir(this.o.dir)) {
      if (!f.endsWith(RECORDING_FILE_SUFFIX)) continue;
      const head = await inspectRecordingFile(join(this.o.dir, f)).catch(() => null);
      if (head?.slots.some((s) => this.keys.holds(s))) n++;
    }
    return n;
  }

  // ------------------------------------------------------------------------ state for the panel

  private unavailableText(): string {
    if (!this.o.enabled) return 'it is switched off in the service configuration (BETAZEN_RECORDING_ENCRYPTION=off)';
    return `the folder for encrypted recordings (${this.o.dir}) does not exist or the service cannot write to it; run the installer again (install.sh --repair)`;
  }

  async view(): Promise<RecordingEncryptionView> {
    const count = (f: Record<string, unknown>) => this.rows().countDocuments({ state: 'completed', ...f } as never);
    const failing = { state: { $in: ['completed', 'failed'] }, 'enc.error': { $type: 'string' } };
    const [usable, plain, pending, encrypted, missing, plainCopies, heldByBackup, errorCount, errors, c, keyVersions] = await Promise.all([
      this.available(),
      count({ enc: null }),
      count({ 'enc.state': 'pending' }),
      count({ 'enc.state': 'encrypted' }),
      count({ 'enc.state': 'missing' }),
      count({ 'enc.state': 'encrypted', 'enc.plain_removed': false }),
      this.held(),
      this.rows().countDocuments(failing as never),
      this.rows().find(failing as never, { sort: { started_at: -1 }, limit: 20 }).toArray(),
      this.conversion(),
      this.versionsInUse(),
    ]);
    const available = usable && this.o.enabled;
    return {
      available,
      problem: available ? null : this.unavailableText(),
      plain,
      pending,
      encrypted,
      missing,
      plainCopies,
      heldByBackup,
      errors: errors.map((r) => ({ id: r._id, startedAt: iso(r.started_at), error: r.enc!.error! })),
      errorCount,
      conversion: c ? { state: c.state, total: c.total, startedAt: c.startedAt, finishedAt: c.finishedAt, problem: c.problem } : null,
      keyVersions,
      currentKeyVersion: this.keys.current,
      orphanFiles: this.orphans.size,
    };
  }
}
