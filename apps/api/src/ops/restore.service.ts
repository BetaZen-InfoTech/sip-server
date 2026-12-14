import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { MIGRATIONS } from '../database/migrations';
import { isDuplicateKey } from '../database/mongo';
import { JobError } from '../jobs/job.service';
import { decodeCursor, encodeCursor } from '../telephony/recording.service';
import { recipientFingerprint } from './age-keys';
import { jobGuard, type BackupService } from './backup.service';
import { DrainTimeoutError, drainCalls, restoreOutbound } from './drain';
import {
  NO_MAINTENANCE,
  OpsError,
  UUID_RE,
  iso,
  ocol,
  putSetting,
  shortError,
  sleep,
  type BackupJobDoc,
  type MaintenanceSetting,
  type OpsDeps,
  type RequestMeta,
  type RestoreRunDoc,
} from './model';
import type { OpsStatusT } from './ops-status';

export const SETTING_MAINTENANCE = 'ops.maintenance';

const SCOPES = ['database', 'asterisk', 'recordings', 'prompts', 'master_key'] as const;
export const RestoreInput = z
  .object({
    scope: z.array(z.enum(SCOPES)).min(1).max(5).default(['database']),
    acceptUnauthenticated: z.boolean().optional(),
    confirm: z.string().max(100),
    passphrase: z.string().min(1).max(256).optional(),
    drainTimeoutS: z.number().int().min(0).max(3600).default(300),
    force: z.boolean().default(false),
  })
  .strict();
export const VerifyInput = z.object({ passphrase: z.string().min(1).max(256).optional() }).strict();

export interface RestoreRunView {
  id: string;
  mode: 'drill' | 'restore';
  backupId: string;
  scope: string[];
  state: string;
  preSnapshotId: string | null;
  drain: { activeAtStart: number; active: number | null; timeoutS: number; forced: boolean | null } | null;
  steps: { name: string; state: string; at: string }[];
  result: Record<string, unknown> | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

interface Pending {
  restoreIdentity: string;
  serverIdentity: string;
  actorId: string;
  meta: RequestMeta;
}

/** Status-file step -> run state while the helper works. */
const STEP_STATE: Record<string, string> = { pre_snapshot: 'snapshotting', stop_api: 'restoring', restore: 'restoring', migrate: 'migrating', start_api: 'verifying', rolling_back: 'rolling_back' };

export class RestoreService {
  private readonly pollers = new Map<string, NodeJS.Timeout>();
  private readonly pending = new Map<string, Pending>();
  private stopped = false;

  constructor(
    private readonly d: OpsDeps,
    private readonly backups: BackupService,
  ) {}

  private runs() {
    return ocol<RestoreRunDoc>(this.d.store, 'restore_runs');
  }
  private backupRows() {
    return ocol<BackupJobDoc>(this.d.store, 'backup_jobs');
  }
  private get pollMs() {
    return this.d.tuning?.pollMs ?? 2000;
  }

  async maintenance(): Promise<MaintenanceSetting> {
    const row = await this.d.store.col<{ _id: string; value: MaintenanceSetting }>('server_settings').findOne({ _id: SETTING_MAINTENANCE });
    return row?.value ?? NO_MAINTENANCE;
  }
  private setMaintenance(active: boolean, runId: string | null, kind: string | null): Promise<void> {
    return putSetting(this.d.store, SETTING_MAINTENANCE, active ? { active: true, kind, runId, since: this.d.now().toISOString() } : NO_MAINTENANCE, 'ops', this.d.now());
  }

  // ------------------------------------------------------------------------ views

  async view(r: RestoreRunDoc): Promise<RestoreRunView> {
    const st = await this.backups.status.read(r._id);
    return {
      id: r._id,
      mode: r.mode,
      backupId: r.backup_id,
      scope: r.scope,
      state: r.state,
      preSnapshotId: r.pre_snapshot_id,
      drain: r.drain ? { activeAtStart: r.drain.active_at_start, active: r.drain.active, timeoutS: r.drain.timeout_s, forced: r.drain.forced } : null,
      steps: st?.steps ?? [],
      result: r.result,
      error: r.error,
      createdAt: r.created_at.toISOString(),
      finishedAt: iso(r.finished_at),
    };
  }

  async list(cursor: string | undefined, limit: number): Promise<{ items: RestoreRunView[]; nextCursor: string | null }> {
    const filter: Record<string, unknown> = {};
    if (cursor) {
      const c = decodeCursor(cursor);
      if (!c) throw new OpsError(422, 'validation_failed', 'invalid cursor');
      filter.$or = [{ created_at: { $lt: c.t } }, { created_at: c.t, _id: { $lt: c.id } }];
    }
    const rows = await this.runs()
      .find(filter, { sort: { created_at: -1, _id: -1 }, limit: limit + 1 })
      .toArray();
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: await Promise.all(page.map((r) => this.view(r))), nextCursor: rows.length > limit && last ? encodeCursor(last.created_at, last._id) : null };
  }

  async get(id: string): Promise<RestoreRunView> {
    return this.view(await this.row(id));
  }
  private async row(id: string): Promise<RestoreRunDoc> {
    if (!UUID_RE.test(id)) throw new OpsError(404, 'not_found', 'run not found');
    const r = await this.runs().findOne({ _id: id });
    if (!r) throw new OpsError(404, 'not_found', 'run not found');
    return r;
  }

  // ------------------------------------------------------------------------ drill

  async verify(backupId: string, input: unknown, actorId: string, meta: RequestMeta): Promise<RestoreRunView> {
    const p = VerifyInput.parse(input);
    const backup = await this.backups.row(backupId);
    if (backup.state !== 'local_ok') throw new OpsError(409, 'backup_not_local', 'only backups stored on this server can be verified here (fetch it from off-site first)');
    const identity = await this.backups.identityFor(backup, p.passphrase);
    const now = this.d.now();
    const run: RestoreRunDoc = {
      _id: randomUUID(),
      mode: 'drill',
      backup_id: backupId,
      scope: [],
      state: 'verifying',
      pre_snapshot_id: null,
      drain: null,
      result: null,
      error: null,
      requested_by: actorId,
      created_at: now,
      updated_at: now,
      finished_at: null,
    };
    await this.runs().insertOne(run);
    try {
      const job = await this.d.jobs.start('backup.verify', { backupId, runId: run._id }, actorId, meta, { identity });
      const done = await this.d.jobs.waitFor(job._id, 60_000);
      if (done.status !== 'succeeded') throw new OpsError(502, 'agent_failed', shortError(done.error ?? 'the server could not start the verification', 300));
    } catch (err) {
      await this.runs().updateOne({ _id: run._id }, { $set: { state: 'failed', error: err instanceof OpsError ? err.message : shortError(err), finished_at: this.d.now(), updated_at: this.d.now() } });
      if (err instanceof JobError) return jobGuard(err);
      throw err;
    }
    await this.backupRows().updateOne({ _id: backupId }, { $set: { verify: { state: 'running', at: null, run_id: run._id }, updated_at: this.d.now() } });
    await this.audit('backup.verify.requested', actorId, meta, { backupId, runId: run._id, withPassphrase: Boolean(p.passphrase) }, backupId);
    this.track(run._id);
    return this.view(run);
  }

  // ------------------------------------------------------------------------ restore

  async restore(backupId: string, input: unknown, actorId: string, meta: RequestMeta): Promise<RestoreRunView> {
    const p = RestoreInput.parse(input);
    const backup = await this.backups.row(backupId);
    if (p.confirm !== `RESTORE ${backupId}`) throw new OpsError(422, 'confirmation_mismatch', `type RESTORE ${backupId} to confirm`);
    if (backup.state !== 'local_ok') throw new OpsError(409, 'backup_not_local', 'only a backup stored on this server can be restored (fetch it from off-site first)');
    const known = new Set(MIGRATIONS.map((m) => m.id));
    const unknown = backup.migrations.filter((m) => !known.has(m));
    if (unknown.length) throw new OpsError(409, 'newer_schema', `the backup was made by a newer release (${unknown.join(', ')}); upgrade first`);
    const scope = [...new Set(p.scope)];
    // Prompt metadata without its audio breaks IVR and AI calls: a database restore brings the prompt files along when the backup holds them.
    if (scope.includes('database') && !scope.includes('prompts') && backup.components.some((c) => c.name === 'prompts')) scope.push('prompts');
    await this.backups.assertRestorable(backup, p.acceptUnauthenticated === true);
    const foreign = !backup.recipients.some((r) => r.type === 'server' && r.fingerprint === recipientFingerprint(this.backups.serverRecipient()));
    if (scope.includes('master_key')) {
      if (!foreign) throw new OpsError(422, 'validation_failed', 'the master key scope is only for backups made on another server (disaster recovery)');
      // The restore replaces the key file; recordings encrypted here since the installation would lose their key with it (ADR-123).
      const own = (await this.d.recordings.encryption?.filesUnderThisKey()) ?? 0;
      if (own > 0) throw new OpsError(409, 'recordings_need_current_key', `this server holds ${own} recording(s) encrypted with its own master key, which this restore would replace; download the ones you need and delete them on the Recordings page first`);
    } else if (foreign && scope.includes('recordings')) {
      const encrypted = Number(backup.components.find((c) => c.name === 'recordings')?.detail?.encrypted ?? 0);
      if (encrypted > 0) throw new OpsError(409, 'recordings_need_master_key', `this backup comes from another server and holds ${encrypted} encrypted recording(s); without the master key scope they could not be opened here. Add the master key scope, or leave the recordings out`);
    }
    const restoreIdentity = await this.backups.identityFor(backup, p.passphrase);
    const serverIdentity = this.backups.serverIdentity();
    if (await ocol(this.d.store, 'update_runs').findOne({ active_lock: true as never })) throw new OpsError(409, 'update_in_progress', 'an update is running');
    const now = this.d.now();
    const run: RestoreRunDoc = {
      _id: randomUUID(),
      mode: 'restore',
      backup_id: backupId,
      scope,
      state: 'created',
      pre_snapshot_id: null,
      drain: { active_at_start: 0, active: null, timeout_s: p.drainTimeoutS, forced: null, prior_outbound_blocked: false, started_at: now, finished_at: null },
      result: null,
      error: null,
      requested_by: actorId,
      created_at: now,
      updated_at: now,
      finished_at: null,
      active_lock: true,
    };
    try {
      await this.runs().insertOne(run);
    } catch (err) {
      if (isDuplicateKey(err)) throw new OpsError(409, 'restore_in_progress', 'another restore is already running');
      throw err;
    }
    // The update guard at the top of this method and this insert are not one atomic step across the
    // two collections, so an update started at the same instant could also have passed its guard.
    // Re-check now that our lock exists and stand down (removing the run) if one appeared; if both
    // raced, both stand down and the owner retries. Symmetric with update.service.
    if (await ocol(this.d.store, 'update_runs').findOne({ active_lock: true as never })) {
      await this.runs().deleteOne({ _id: run._id });
      throw new OpsError(409, 'update_in_progress', 'an update is running');
    }
    await this.setMaintenance(true, run._id, 'restore');
    await this.backupRows().updateOne({ _id: backupId }, { $set: { updated_at: now } });
    await this.audit('backup.restore.requested', actorId, meta, { backupId, runId: run._id, scope, drainTimeoutS: p.drainTimeoutS, force: p.force, acceptedUnauthenticated: backup.authenticity === 'unverified' }, backupId);
    this.pending.set(run._id, { restoreIdentity, serverIdentity, actorId, meta });
    void this.execute(run._id, p.force);
    return this.view(run);
  }

  private async fail(runId: string, state: string, error: string): Promise<void> {
    const r = await this.runs().findOne({ _id: runId });
    if (r?.drain && !r.drain.prior_outbound_blocked) await restoreOutbound(this.d.calls, false, 'ops', {}).catch(() => undefined);
    await this.setMaintenance(false, null, null).catch(() => undefined);
    await this.runs().updateOne({ _id: runId }, { $set: { state, error, finished_at: this.d.now(), updated_at: this.d.now() }, $unset: { active_lock: '' } });
    this.pending.delete(runId);
  }

  /** Drain, then hand over to the helper. Runs in the background; every outcome is written to the run. */
  private async execute(runId: string, force: boolean): Promise<void> {
    const pend = this.pending.get(runId);
    try {
      const run = await this.row(runId);
      const priorSaved = run.state === 'drain_timeout' ? run.drain?.prior_outbound_blocked : undefined;
      if (!pend) throw new Error('the restore was interrupted before it started (the API restarted while draining); start it again');
      const started = await this.runs().updateOne({ _id: runId, state: { $ne: 'canceled' } }, { $set: { state: 'draining', updated_at: this.d.now() } });
      if (started.matchedCount === 0) return; // canceled before the drain began
      const timeoutS = run.drain?.timeout_s ?? 300;
      try {
        const r = await drainCalls({
          calls: this.d.calls,
          timeoutS,
          force,
          actorId: pend.actorId,
          meta: pend.meta,
          now: this.d.now,
          pollMs: this.d.tuning?.drainPollMs,
          onProgress: async (active) => {
            await this.runs().updateOne({ _id: runId }, { $set: { 'drain.active': active, updated_at: this.d.now() } });
          },
        });
        await this.runs().updateOne(
          { _id: runId },
          { $set: { 'drain.active_at_start': r.activeAtStart, 'drain.prior_outbound_blocked': priorSaved ?? r.priorOutboundBlocked, 'drain.forced': r.forced, 'drain.finished_at': this.d.now(), updated_at: this.d.now() } },
        );
      } catch (err) {
        if (err instanceof DrainTimeoutError) {
          await this.runs().updateOne(
            { _id: runId, state: { $ne: 'canceled' } },
            { $set: { state: 'drain_timeout', 'drain.prior_outbound_blocked': err.priorOutboundBlocked, 'drain.active': err.active, updated_at: this.d.now() } },
          );
          return; // waits for the owner: force or cancel (the outbound block stays on)
        }
        throw err;
      }
      if ((await this.runs().findOne({ _id: runId }))?.state === 'canceled') return; // canceled while draining
      await this.startHelper(runId, pend);
    } catch (err) {
      // Phase 13 (TST-05): after stop() (shutdown, or the test harness closing the database) the background run ends
      // quietly instead of failing a second time against a closed store (an unhandled rejection that failed unrelated tests).
      if (this.stopped) return;
      await this.fail(runId, 'failed', shortError(err, 400)).catch((e) => this.d.log('warn', `restore ${runId}: could not record the failure: ${shortError(e)}`));
    }
  }

  private async startHelper(runId: string, pend: Pending): Promise<void> {
    const run = await this.row(runId);
    const moved = await this.runs().updateOne({ _id: runId, state: { $ne: 'canceled' } }, { $set: { state: 'restoring', updated_at: this.d.now() } });
    if (moved.matchedCount === 0) return; // canceled: never start the helper
    let job;
    for (let attempt = 0; ; attempt++) {
      try {
        job = await this.d.jobs.start('backup.restore', { backupId: run.backup_id, runId, scope: run.scope }, pend.actorId, pend.meta, { restoreIdentity: pend.restoreIdentity, serverIdentity: pend.serverIdentity });
        break;
      } catch (err) {
        if (err instanceof JobError && err.code === 'busy' && attempt < 20) {
          await sleep(this.d.tuning?.pollMs ?? 1500);
          continue;
        }
        throw err instanceof JobError ? new Error(err.message) : err;
      }
    }
    this.pending.delete(runId); // the identities are gone from memory once the helper has them
    const done = await this.d.jobs.waitFor(job._id, 90_000);
    if (done.status !== 'succeeded') throw new Error(shortError(done.error ?? 'the server could not start the restore', 300));
    this.track(runId);
  }

  async force(id: string, actorId: string, meta: RequestMeta): Promise<RestoreRunView> {
    const run = await this.row(id);
    if (run.state !== 'drain_timeout') throw new OpsError(409, 'conflict', 'the run is not waiting for a drain decision');
    const pend = this.pending.get(id);
    if (!pend) {
      await this.fail(id, 'failed', 'the API restarted while waiting; start the restore again');
      throw new OpsError(409, 'conflict', 'the API restarted while waiting; start the restore again');
    }
    pend.actorId = actorId;
    pend.meta = meta;
    await this.audit('backup.restore.forced', actorId, meta, { runId: id, activeCalls: run.drain?.active ?? null }, run.backup_id);
    void this.execute(id, true);
    return this.view(await this.row(id));
  }

  async cancel(id: string, actorId: string, meta: RequestMeta): Promise<RestoreRunView> {
    const run = await this.row(id);
    if (!['created', 'draining', 'drain_timeout'].includes(run.state)) throw new OpsError(409, 'conflict', 'the run can no longer be canceled');
    await this.fail(id, 'canceled', 'canceled by the owner');
    await this.audit('backup.restore.canceled', actorId, meta, { runId: id }, run.backup_id);
    return this.view(await this.row(id));
  }

  // ------------------------------------------------------------------------ tracking the helper

  /** Polls the status file of a run until the helper is done. Survives an API restart through resume(). */
  track(runId: string): void {
    if (this.pollers.has(runId) || this.stopped) return;
    const tick = async () => {
      this.pollers.delete(runId);
      if (this.stopped) return;
      let again = true;
      try {
        again = !(await this.step(runId));
      } catch (err) {
        this.d.log('warn', `tracking run ${runId} failed: ${shortError(err)}`);
      }
      if (again && !this.stopped) {
        const t = setTimeout(() => void tick(), this.pollMs);
        t.unref();
        this.pollers.set(runId, t);
      }
    };
    const t = setTimeout(() => void tick(), 0);
    t.unref();
    this.pollers.set(runId, t);
  }

  /** One polling step; true when the run reached a terminal state. */
  private async step(runId: string): Promise<boolean> {
    const st = await this.backups.status.read(runId);
    let run = await this.runs().findOne({ _id: runId });
    if (!run) {
      // The restore replaced the database: the run is rebuilt from the status file (ids only, no secrets).
      if (!st || st.op !== 'restore') return false;
      run = await this.rebuild(st);
    }
    if (!st) {
      if (this.d.now().getTime() - run.created_at.getTime() > 10 * 60_000 && run.mode === 'restore' && run.state === 'restoring') {
        await this.finish(run, null, 'failed', 'the restore unit never reported progress');
        return true;
      }
      return false;
    }
    if (st.state === 'running') {
      const next = run.mode === 'drill' ? 'verifying' : (st.step ? STEP_STATE[st.step] : undefined) ?? run.state;
      if (next !== run.state) await this.runs().updateOne({ _id: runId }, { $set: { state: next, updated_at: this.d.now() } });
      if (run.mode === 'restore') await this.setMaintenance(true, runId, 'restore').catch(() => undefined);
      return false;
    }
    const outcome = st.result && typeof st.result.outcome === 'string' ? st.result.outcome : st.state === 'succeeded' ? 'succeeded' : 'failed_clean';
    if (run.mode === 'drill') await this.finish(run, st, st.state === 'succeeded' ? 'succeeded' : 'failed', st.error);
    else {
      const map: Record<string, string> = { succeeded: 'succeeded', rolled_back: 'rolled_back', rollback_failed: 'rollback_failed', failed_clean: 'failed' };
      await this.finish(run, st, map[outcome] ?? (st.state === 'succeeded' ? 'succeeded' : 'failed'), st.error);
    }
    return true;
  }

  private async rebuild(st: OpsStatusT): Promise<RestoreRunDoc> {
    const meta = (st.meta ?? {}) as { backupId?: string; scope?: string[] };
    const run: RestoreRunDoc = {
      _id: st.id,
      mode: 'restore',
      backup_id: typeof meta.backupId === 'string' ? meta.backupId : 'unknown',
      scope: (meta.scope ?? ['database']).filter((s): s is RestoreRunDoc['scope'][number] => (SCOPES as readonly string[]).includes(s)),
      state: 'restoring',
      pre_snapshot_id: null,
      drain: null,
      result: null,
      error: null,
      requested_by: 'unknown (the database was replaced by the restore)',
      created_at: new Date(st.startedAt),
      updated_at: this.d.now(),
      finished_at: null,
      active_lock: true,
    };
    await this.runs().updateOne({ _id: run._id }, { $setOnInsert: run }, { upsert: true });
    return run;
  }

  private async finish(run: RestoreRunDoc, st: OpsStatusT | null, state: string, error: string | null): Promise<void> {
    const now = this.d.now();
    const snap = st?.result && typeof st.result.preSnapshotId === 'string' ? st.result.preSnapshotId : run.pre_snapshot_id;
    const write = () =>
      this.runs().updateOne(
        { _id: run._id },
        { $set: { state, error: error ? shortError(error, 500) : null, result: st?.result ?? null, pre_snapshot_id: snap ?? null, finished_at: now, updated_at: now }, $unset: { active_lock: '' } },
      );
    if (run.mode === 'drill') {
      await write();
      await this.backupRows().updateOne({ _id: run.backup_id }, { $set: { verify: { state: state === 'succeeded' ? 'ok' : 'failed', at: now, run_id: run._id }, updated_at: now } });
      await this.audit('backup.verify.finished', 'ops', {}, { runId: run._id, state }, run.backup_id);
      return;
    }
    // The database may have been replaced: always leave maintenance mode, and give back the kill switch
    // unless the restored data decides it (a successful restore carries the backup's own setting).
    // The terminal state is written last, so whoever sees it also sees the system released.
    await this.setMaintenance(false, null, null).catch((e) => this.d.log('warn', `could not clear maintenance: ${shortError(e)}`));
    const dbReplaced = state === 'succeeded' && run.scope.includes('database');
    if (!dbReplaced && run.drain && !run.drain.prior_outbound_blocked) await restoreOutbound(this.d.calls, false, 'ops', {}).catch(() => undefined);
    await write();
    await this.audit('backup.restore.finished', 'ops', {}, { runId: run._id, state, backupId: run.backup_id, scope: run.scope }, run.backup_id);
    void this.backups.reconcile();
  }

  /** Called when the API starts: continue tracking runs, including one whose database the restore replaced. */
  async resume(): Promise<void> {
    const active = await this.runs().find({ $or: [{ active_lock: true as never }, { mode: 'drill', state: { $in: ['created', 'verifying'] } }] }).toArray();
    for (const r of active) {
      if (r.mode === 'restore' && ['created', 'draining', 'drain_timeout'].includes(r.state)) {
        // The identities lived only in the memory of the previous process.
        await this.fail(r._id, 'failed', 'the API restarted before the restore started; nothing was changed. Start it again.');
      } else this.track(r._id);
    }
    const lost = await this.backups.status.list(['restore'], 30 * 60_000, this.d.now().getTime());
    for (const st of lost) {
      if (active.some((r) => r._id === st.id)) continue;
      if ((await this.runs().findOne({ _id: st.id })) && st.state !== 'running') continue;
      this.track(st.id);
    }
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.pollers.values()) clearTimeout(t);
    this.pollers.clear();
    this.pending.clear();
  }

  private async audit(action: string, actorId: string, meta: RequestMeta, details: Record<string, unknown>, targetId: string) {
    await this.d.audit
      .append({ actorType: actorId === 'ops' ? 'system' : 'owner', actorId, action, targetType: 'backup', targetId, result: 'success', ip: meta.ip, requestId: meta.requestId, details })
      .catch((e) => this.d.log('warn', `audit ${action} failed: ${shortError(e)}`));
  }
}
