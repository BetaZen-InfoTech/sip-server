import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { assertSchemaCurrent } from '../database/migrator';
import { isDuplicateKey } from '../database/mongo';
import { JobError } from '../jobs/job.service';
import { decodeCursor, encodeCursor } from '../telephony/recording.service';
import { jobGuard, type BackupService } from './backup.service';
import { DrainTimeoutError, drainCalls, restoreOutbound } from './drain';
import {
  BACKUP_ID_RE,
  DEFAULT_UPDATE_SETTINGS,
  NO_MAINTENANCE,
  OpsError,
  RELEASE_DIR_RE,
  UUID_RE,
  VERSION_RE,
  getSetting,
  iso,
  ocol,
  putSetting,
  shortError,
  sleep,
  type BackupJobDoc,
  type OpsDeps,
  type RequestMeta,
  type UpdateRunDoc,
  type UpdateSettings,
} from './model';
import type { OpsStatusT } from './ops-status';
import { ManifestError, MAX_MANIFEST_BYTES, compareVersions, keyFingerprint, verifyManifest, type ReleaseManifestT } from './release-manifest';
import { safeGet } from './safe-get';
import { SETTING_MAINTENANCE } from './restore.service';

export const SETTING_UPDATE = 'update.settings';

export const UpdateSettingsInput = z
  .object({
    releaseBaseUrl: z
      .string()
      .max(300)
      .regex(/^https:\/\/[a-z0-9.-]{1,253}(:[0-9]{1,5})?(\/[A-Za-z0-9._~/-]{0,200})?$/, 'must be an https URL')
      .nullable(),
    channel: z.enum(['stable', 'beta']),
  })
  .strict();
export const CheckInput = z.object({ source: z.enum(['url', 'inbox']) }).strict();
export const StartUpdateInput = z
  .object({
    version: z.string().regex(VERSION_RE),
    confirm: z.string().max(100),
    drainTimeoutS: z.number().int().min(0).max(3600).default(300),
    forceAfterTimeout: z.boolean().default(false),
    drainAnyway: z.boolean().default(false),
  })
  .strict();
export const RollbackInput = z
  .object({
    mode: z.enum(['code', 'restore']),
    releaseDir: z.string().regex(RELEASE_DIR_RE),
    backupId: z.string().regex(BACKUP_ID_RE).optional(),
    passphrase: z.string().min(1).max(256).optional(),
    confirm: z.string().max(100),
    drainTimeoutS: z.number().int().min(0).max(3600).default(300),
    forceAfterTimeout: z.boolean().default(false),
  })
  .strict();

export interface ManifestView {
  version: string;
  channel: string;
  publishedAt: string;
  minUpgradeFrom: string;
  disruptive: boolean;
  restartsAsterisk: boolean;
  migrations: string[];
  irreversibleMigrations: string[];
  changelog: string;
  rollbackNotes: string;
  artifactBytes: number;
  verifiedAt: string;
  source: 'url' | 'inbox';
  newer: boolean;
  compatible: boolean;
  incompatibleReason: string | null;
}

export interface UpdateRunView {
  id: string;
  kind: UpdateRunDoc['kind'];
  fromVersion: string;
  toVersion: string;
  state: string;
  backupId: string | null;
  steps: { name: string; state: string; at: string; detail: string }[];
  drain: { activeAtStart: number; active: number | null; timeoutS: number; forced: boolean | null } | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

interface ManifestRow {
  _id: string;
  raw: string;
  signature: string;
  key_fingerprint: string;
  verified_at: Date;
  source: 'url' | 'inbox';
  source_url: string | null;
  channel: string;
  fetched_at: Date;
}

interface Pending {
  actorId: string;
  meta: RequestMeta;
  /** Rollback by restore: identities live only in memory until the helper has them. */
  identities: string[];
  forceAfterTimeout: boolean;
  drainTimeoutS: number;
  drain: boolean;
  source: 'url' | 'inbox';
  releaseDir: string | null;
  mode: 'code' | 'restore' | null;
}

const ACTIVE_BEFORE_APPLY = ['created', 'staging', 'staged', 'backing_up', 'draining', 'drain_timeout'];
const CANCELABLE = ACTIVE_BEFORE_APPLY;
const MAX_STEPS = 50;

export class UpdateService {
  private readonly pollers = new Map<string, NodeJS.Timeout>();
  private readonly pending = new Map<string, Pending>();
  private stopped = false;

  constructor(
    private readonly d: OpsDeps,
    private readonly backups: BackupService,
  ) {}

  private runs() {
    return ocol<UpdateRunDoc>(this.d.store, 'update_runs');
  }
  private manifests() {
    return ocol<ManifestRow>(this.d.store, 'release_manifests');
  }
  private get pollMs() {
    return this.d.tuning?.pollMs ?? 5000;
  }

  // ------------------------------------------------------------------------ host facts

  async installedVersion(): Promise<string> {
    if (this.d.host) return this.d.host.version;
    for (const dir of [process.cwd(), join(process.cwd(), '..', '..')]) {
      try {
        const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as { version?: unknown };
        if (typeof pkg.version === 'string' && VERSION_RE.test(pkg.version)) return pkg.version;
      } catch {
        /* try the next location */
      }
    }
    return '0.0.0';
  }

  private async hostFacts(): Promise<{ os: string; arch: string }> {
    if (this.d.host) return { os: this.d.host.os, arch: this.d.host.arch };
    let os = 'unknown';
    try {
      const txt = await readFile('/etc/os-release', 'utf8');
      const id = /^ID=("?)([a-z0-9._-]+)\1$/m.exec(txt)?.[2];
      const ver = /^VERSION_ID=("?)([0-9.]+)\1$/m.exec(txt)?.[2];
      if (id && ver) os = `${id}-${ver}`;
    } catch {
      /* not Linux */
    }
    return { os, arch: process.arch === 'x64' ? 'x86_64' : process.arch };
  }

  /** The pinned release key; null when it was never installed (the Update Center is BLOCKED then). */
  private async signingKey(): Promise<string | null> {
    try {
      const pem = await readFile(this.d.releaseKeyFile, 'utf8');
      return pem.trim() ? pem : null;
    } catch {
      return null;
    }
  }

  private async needKey(): Promise<string> {
    const pem = await this.signingKey();
    if (!pem) throw new OpsError(409, 'signing_key_missing', 'no release signing key is pinned on this server; install it once with: sudo bash install.sh --release-key=FILE');
    return pem;
  }

  // ------------------------------------------------------------------------ settings

  settings(): Promise<UpdateSettings> {
    return getSetting<UpdateSettings>(this.d.store, SETTING_UPDATE, DEFAULT_UPDATE_SETTINGS);
  }

  async setSettings(input: unknown, actorId: string, meta: RequestMeta) {
    const p = UpdateSettingsInput.parse(input);
    let job;
    try {
      job = await this.d.jobs.start('update.configure', { baseUrl: p.releaseBaseUrl, channel: p.channel }, actorId, meta);
    } catch (err) {
      return jobGuard(err);
    }
    const settings: UpdateSettings = { releaseBaseUrl: p.releaseBaseUrl, channel: p.channel, appliedAt: null };
    await putSetting(this.d.store, SETTING_UPDATE, settings, actorId, this.d.now());
    await this.audit('update.settings.updated', actorId, meta, { releaseBaseUrl: p.releaseBaseUrl, channel: p.channel }, 'settings');
    return { settings, job };
  }

  /** Job hook: the helper wrote the update configuration. */
  async onConfigured(): Promise<void> {
    await this.d.store.col('server_settings').updateOne({ _id: SETTING_UPDATE as never }, { $set: { 'value.appliedAt': this.d.now().toISOString() } });
  }

  // ------------------------------------------------------------------------ views

  private async manifestView(row: ManifestRow, installed: string, host: { os: string; arch: string }): Promise<ManifestView | null> {
    let m: ReleaseManifestT;
    try {
      m = JSON.parse(row.raw) as ReleaseManifestT;
    } catch {
      return null;
    }
    let reason: string | null = null;
    if (compareVersions(installed, m.minUpgradeFrom) < 0) reason = `needs at least ${m.minUpgradeFrom} installed (this server runs ${installed}); upgrade in steps`;
    else if (!m.os.includes(host.os as 'ubuntu-24.04')) reason = `this release supports ${m.os.join(', ')}, the server runs ${host.os}`;
    else if (!m.arch.includes(host.arch as 'x86_64')) reason = `this release supports ${m.arch.join(', ')}, the server runs ${host.arch}`;
    return {
      version: m.version,
      channel: m.channel,
      publishedAt: m.publishedAt,
      minUpgradeFrom: m.minUpgradeFrom,
      disruptive: m.disruptive,
      restartsAsterisk: m.restartsAsterisk,
      migrations: m.migrations,
      irreversibleMigrations: m.irreversibleMigrations,
      changelog: m.changelog,
      rollbackNotes: m.rollbackNotes,
      artifactBytes: m.artifact.bytes,
      verifiedAt: row.verified_at.toISOString(),
      source: row.source,
      newer: compareVersions(m.version, installed) > 0,
      compatible: reason === null,
      incompatibleReason: reason,
    };
  }

  async view(r: UpdateRunDoc): Promise<UpdateRunView> {
    return {
      id: r._id,
      kind: r.kind,
      fromVersion: r.from_version,
      toVersion: r.to_version,
      state: r.state,
      backupId: r.backup_id,
      steps: r.steps.map((s) => ({ name: s.name, state: s.state, at: s.at.toISOString(), detail: s.detail })),
      drain: r.drain ? { activeAtStart: r.drain.active_at_start, active: r.drain.active, timeoutS: r.drain.timeout_s, forced: r.drain.forced } : null,
      error: r.error,
      createdAt: r.created_at.toISOString(),
      finishedAt: iso(r.finished_at),
    };
  }

  async overview() {
    const installed = await this.installedVersion();
    const host = await this.hostFacts();
    const releases = await this.backups.status.releases();
    const key = await this.signingKey();
    const settings = await this.settings();
    const latestRow = (await this.manifests().find({}, { sort: { fetched_at: -1 }, limit: 20 }).toArray()).sort((a, b) => compareVersions(b._id, a._id))[0];
    const active = await this.runs().findOne({ active_lock: true as never });
    const rows = await this.runs().find({}, { sort: { created_at: -1, _id: -1 }, limit: 20 }).toArray();
    const blocked: string[] = [];
    if (!key) blocked.push('signing_key_missing');
    if (!settings.releaseBaseUrl) blocked.push('release_url_not_set');
    return {
      installed: { version: installed, releaseDir: releases?.current ?? null },
      releases: (releases?.available ?? []).map((r) => ({ dir: r.dir, version: r.version, deployedAt: r.deployedAt, current: r.dir === releases?.current })),
      signingKey: key ? { fingerprint: keyFingerprint(key) } : null,
      settings: { releaseBaseUrl: settings.releaseBaseUrl, channel: settings.channel, applied: settings.appliedAt !== null },
      latest: latestRow ? await this.manifestView(latestRow, installed, host) : null,
      activeRun: active ? await this.view(active) : null,
      runs: await Promise.all(rows.map((r) => this.view(r))),
      blocked,
    };
  }

  async list(cursor: string | undefined, limit: number): Promise<{ items: UpdateRunView[]; nextCursor: string | null }> {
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

  async get(id: string): Promise<UpdateRunView> {
    return this.view(await this.row(id));
  }
  private async row(id: string): Promise<UpdateRunDoc> {
    if (!UUID_RE.test(id)) throw new OpsError(404, 'not_found', 'run not found');
    const r = await this.runs().findOne({ _id: id });
    if (!r) throw new OpsError(404, 'not_found', 'run not found');
    return r;
  }

  // ------------------------------------------------------------------------ check

  private async store(m: ReleaseManifestT, raw: Buffer, sig: string, pem: string, source: 'url' | 'inbox', url: string | null): Promise<ManifestRow> {
    const now = this.d.now();
    const row: ManifestRow = { _id: m.version, raw: raw.toString('utf8'), signature: sig, key_fingerprint: keyFingerprint(pem), verified_at: now, source, source_url: url, channel: m.channel, fetched_at: now };
    await this.manifests().replaceOne({ _id: m.version }, row, { upsert: true });
    return row;
  }

  async check(input: unknown, actorId: string, meta: RequestMeta): Promise<{ manifest: ManifestView | null }> {
    const p = CheckInput.parse(input);
    const pem = await this.needKey();
    const settings = await this.settings();
    const installed = await this.installedVersion();
    const host = await this.hostFacts();
    let chosen: ManifestRow | null = null;
    try {
      if (p.source === 'url') {
        if (!settings.releaseBaseUrl) throw new OpsError(409, 'release_url_not_set', 'set the release base URL first');
        const base = settings.releaseBaseUrl.replace(/\/+$/, '');
        const get = this.d.httpsGet ?? safeGet;
        const url = `${base}/${settings.channel}/release-manifest.json`;
        const [mf, sg] = await Promise.all([get(url, { maxBytes: MAX_MANIFEST_BYTES, timeoutMs: 15_000 }), get(`${url}.sig`, { maxBytes: 4096, timeoutMs: 15_000 })]).catch((e) => {
          throw new OpsError(502, 'release_fetch_failed', `could not download the release manifest: ${shortError(e, 200)}`);
        });
        if (mf.status !== 200 || sg.status !== 200) throw new OpsError(502, 'release_fetch_failed', `the release server answered ${mf.status}/${sg.status}`);
        const sig = sg.body.toString('utf8').trim();
        const m = verifyManifest(mf.body, sig, pem);
        if (m.channel !== settings.channel) throw new OpsError(422, 'manifest_invalid', `the manifest is for the ${m.channel} channel, not ${settings.channel}`);
        chosen = await this.store(m, mf.body, sig, pem, 'url', url);
      } else {
        let job;
        try {
          job = await this.d.jobs.start('update.inbox_scan', {}, actorId, meta);
        } catch (err) {
          return jobGuard(err);
        }
        const done = await this.d.jobs.waitFor(job._id, 60_000);
        if (done.status !== 'succeeded') throw new OpsError(502, 'agent_failed', shortError(done.error ?? 'the inbox scan failed', 300));
        let best: { m: ReleaseManifestT; raw: Buffer; sig: string } | null = null;
        for (const c of await this.backups.status.inboxManifests()) {
          try {
            const m = verifyManifest(c.raw, c.sig, pem);
            if (m.version !== c.version) continue;
            if (!best || compareVersions(m.version, best.m.version) > 0) best = { m, raw: c.raw, sig: c.sig };
          } catch {
            /* a manifest that does not verify is ignored */
          }
        }
        if (best) chosen = await this.store(best.m, best.raw, best.sig, pem, 'inbox', null);
      }
    } catch (err) {
      if (err instanceof ManifestError) throw new OpsError(422, err.code, err.message);
      throw err;
    }
    await this.audit('update.checked', actorId, meta, { source: p.source, version: chosen?._id ?? null }, chosen?._id ?? 'none');
    return { manifest: chosen ? await this.manifestView(chosen, installed, host) : null };
  }

  // ------------------------------------------------------------------------ runs

  private async setMaintenance(active: boolean, runId: string | null, kind: string | null): Promise<void> {
    await putSetting(this.d.store, SETTING_MAINTENANCE, active ? { active: true, kind, runId, since: this.d.now().toISOString() } : NO_MAINTENANCE, 'ops', this.d.now());
  }

  private async note(runId: string, name: string, state: string, detail = ''): Promise<void> {
    const entry = { name, state, at: this.d.now(), detail: detail.slice(0, 300) };
    const cur = await this.runs().findOne({ _id: runId });
    if (!cur) return;
    const steps = [...cur.steps, entry].slice(-MAX_STEPS);
    await this.runs().updateOne({ _id: runId }, { $set: { steps, updated_at: this.d.now() } });
  }

  private async setState(runId: string, state: string): Promise<void> {
    await this.runs().updateOne({ _id: runId }, { $set: { state, updated_at: this.d.now() } });
  }

  private async guardLocks(): Promise<void> {
    if (await ocol(this.d.store, 'restore_runs').findOne({ active_lock: true as never })) throw new OpsError(409, 'restore_in_progress', 'a restore is running');
    if (await this.runs().findOne({ active_lock: true as never })) throw new OpsError(409, 'update_in_progress', 'an update or rollback is already running');
  }

  /**
   * guardLocks() reads restore_runs and this collection, but that read and the insert of our own
   * run are not one atomic step across the two collections, so an update and a restore started at
   * the same instant can both pass their guard before either inserts. After claiming our own lock we
   * therefore re-check for a restore and stand down — deleting the run we just created — if one is
   * present. If both raced, both stand down (neither proceeds with the other active) and the owner
   * retries; the common, non-racing case still gets the plain "a restore is running" error.
   */
  private async standDownIfRestoreRaced(runId: string): Promise<void> {
    if (await ocol(this.d.store, 'restore_runs').findOne({ active_lock: true as never })) {
      await this.runs().deleteOne({ _id: runId });
      throw new OpsError(409, 'restore_in_progress', 'a restore is running');
    }
  }

  private async appliedMigrations(): Promise<string[]> {
    const rows = await ocol<{ _id: string }>(this.d.store, 'schema_migrations').find({}, { projection: { _id: 1 } }).toArray();
    return rows.map((r) => r._id).sort();
  }

  async start(input: unknown, actorId: string, meta: RequestMeta): Promise<UpdateRunView> {
    const p = StartUpdateInput.parse(input);
    if (p.confirm !== `UPGRADE ${p.version}`) throw new OpsError(422, 'confirmation_mismatch', `type UPGRADE ${p.version} to confirm`);
    const pem = await this.needKey();
    const installed = await this.installedVersion();
    const host = await this.hostFacts();
    const stored = await this.manifests().findOne({ _id: p.version });
    if (!stored) throw new OpsError(404, 'not_found', `version ${p.version} has not been checked yet; run "Check for updates" first`);
    let m: ReleaseManifestT;
    try {
      m = verifyManifest(Buffer.from(stored.raw, 'utf8'), stored.signature, pem);
    } catch (err) {
      if (err instanceof ManifestError) throw new OpsError(422, err.code, err.message);
      throw err;
    }
    if (compareVersions(m.version, installed) <= 0) throw new OpsError(409, 'not_newer', `version ${m.version} is not newer than the installed ${installed}`);
    if (compareVersions(installed, m.minUpgradeFrom) < 0) throw new OpsError(409, 'upgrade_path_unsupported', `this release needs at least ${m.minUpgradeFrom} installed; upgrade in steps`);
    if (!m.os.includes(host.os as 'ubuntu-24.04') || !m.arch.includes(host.arch as 'x86_64')) throw new OpsError(409, 'os_unsupported', `this release does not support ${host.os} ${host.arch}`);
    await this.guardLocks();
    const releases = await this.backups.status.releases();
    const now = this.d.now();
    const run: UpdateRunDoc = {
      _id: randomUUID(),
      kind: 'upgrade',
      from_version: installed,
      to_version: m.version,
      from_release_dir: releases?.current ?? null,
      to_release_dir: null,
      state: 'created',
      backup_id: null,
      drain: null,
      migrations_before: await this.appliedMigrations(),
      migrations_after: null,
      steps: [],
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
      if (isDuplicateKey(err)) throw new OpsError(409, 'update_in_progress', 'an update or rollback is already running');
      throw err;
    }
    await this.standDownIfRestoreRaced(run._id);
    await this.setMaintenance(true, run._id, 'upgrade');
    this.pending.set(run._id, {
      actorId,
      meta,
      identities: [],
      forceAfterTimeout: p.forceAfterTimeout,
      drainTimeoutS: p.drainTimeoutS,
      drain: m.disruptive || m.restartsAsterisk || p.drainAnyway,
      source: stored.source,
      releaseDir: null,
      mode: null,
    });
    await this.audit('update.requested', actorId, meta, { runId: run._id, from: installed, to: m.version, disruptive: m.disruptive, restartsAsterisk: m.restartsAsterisk }, run._id);
    void this.execute(run._id);
    return this.view(run);
  }

  /** Migration ids a kept release knows, read from its compiled migrations file; null when unreadable. */
  private async releaseMigrations(dir: string): Promise<string[] | null> {
    if (!/^[A-Za-z0-9._-]+$/.test(dir)) return null;
    try {
      const prefix = this.d.host?.appPrefix ?? '/opt/betazen-sip';
      const src = await readFile(join(prefix, 'releases', dir, 'apps', 'api', 'dist', 'database', 'migrations.js'), 'utf8');
      const ids = [...src.matchAll(/\bid:\s*['"](\d{4}_[a-z0-9_]+)['"]/g)].map((m) => m[1] as string);
      return ids.length ? ids : null;
    } catch {
      return null;
    }
  }

  async rollback(input: unknown, actorId: string, meta: RequestMeta): Promise<UpdateRunView> {
    const p = RollbackInput.parse(input);
    if (p.mode === 'code' && p.confirm !== 'ROLLBACK') throw new OpsError(422, 'confirmation_mismatch', 'type ROLLBACK to confirm');
    const releases = await this.backups.status.releases();
    const target = releases?.available.find((r) => r.dir === p.releaseDir);
    if (!releases || !target || target.dir === releases.current) throw new OpsError(409, 'no_previous_release', 'that release is not kept on this server or is already the running one');
    const installed = await this.installedVersion();
    const applied = await this.appliedMigrations();
    let backupId: string | null = null;
    let identities: string[] = [];
    if (p.mode === 'code') {
      const row = await this.manifests().findOne({ _id: target.version });
      // Without a stored manifest the release's own migration list is read from disk; when it cannot be
      // read the rollback is refused (fail closed) instead of skipping the check.
      const list = row ? (JSON.parse(row.raw) as ReleaseManifestT).migrations : await this.releaseMigrations(target.dir);
      if (!list) throw new OpsError(409, 'rollback_needs_restore', `the migrations of release ${target.version} could not be determined; use the restore rollback`);
      const known = new Set(list);
      const unknown = applied.filter((id) => !known.has(id));
      if (unknown.length) throw new OpsError(409, 'rollback_needs_restore', `the database has migrations release ${target.version} does not know (${unknown.join(', ')}); use the restore rollback`);
    } else {
      const last = await this.runs().findOne({ kind: 'upgrade', state: 'succeeded', backup_id: { $ne: null } }, { sort: { created_at: -1 } });
      if (!last?.backup_id) throw new OpsError(409, 'not_found', 'there is no successful upgrade with a pre-upgrade backup to restore');
      if (p.backupId && p.backupId !== last.backup_id) throw new OpsError(422, 'validation_failed', 'only the pre-upgrade backup of the last successful upgrade can be restored');
      backupId = last.backup_id;
      // The restoring rollback drops everything written since the upgrade: the backup id is part of the phrase.
      if (p.confirm !== `ROLLBACK ${backupId}`) throw new OpsError(422, 'confirmation_mismatch', `type ROLLBACK ${backupId} to confirm; data written since the upgrade is lost (it stays in the pre-rollback snapshot)`);
      const backup: BackupJobDoc = await this.backups.row(backupId);
      if (backup.state !== 'local_ok') throw new OpsError(409, 'backup_not_local', 'the pre-upgrade backup is no longer stored on this server');
      identities = [await this.backups.identityFor(backup, p.passphrase), this.backups.serverIdentity()];
    }
    await this.guardLocks();
    const now = this.d.now();
    const run: UpdateRunDoc = {
      _id: randomUUID(),
      kind: p.mode === 'code' ? 'rollback_code' : 'rollback_restore',
      from_version: installed,
      to_version: target.version,
      from_release_dir: releases.current,
      to_release_dir: target.dir,
      state: 'created',
      backup_id: backupId,
      drain: null,
      migrations_before: applied,
      migrations_after: null,
      steps: [],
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
      if (isDuplicateKey(err)) throw new OpsError(409, 'update_in_progress', 'an update or rollback is already running');
      throw err;
    }
    await this.standDownIfRestoreRaced(run._id);
    await this.setMaintenance(true, run._id, 'rollback');
    this.pending.set(run._id, { actorId, meta, identities, forceAfterTimeout: p.forceAfterTimeout, drainTimeoutS: p.drainTimeoutS, drain: true, source: 'url', releaseDir: target.dir, mode: p.mode });
    await this.audit('update.rollback.requested', actorId, meta, { runId: run._id, mode: p.mode, to: target.version, releaseDir: target.dir, backupId }, run._id);
    void this.execute(run._id);
    return this.view(run);
  }

  /** Starts a helper job, waiting while another job holds the one-active-job lock. */
  private async startJob(op: 'update.stage' | 'update.apply' | 'update.rollback', params: Record<string, unknown>, pend: Pending, payload?: unknown) {
    for (let attempt = 0; ; attempt++) {
      try {
        const job = await this.d.jobs.start(op, params, pend.actorId, pend.meta, payload);
        const done = await this.d.jobs.waitFor(job._id, 90_000);
        if (done.status !== 'succeeded') throw new Error(shortError(done.error ?? `the server could not start ${op}`, 300));
        return;
      } catch (err) {
        if (err instanceof JobError && err.code === 'busy' && attempt < 20) {
          await sleep(this.pollMs);
          continue;
        }
        throw err instanceof JobError ? new Error(err.message) : err;
      }
    }
  }

  /** Waits for the helper to finish an operation (stage). */
  private async waitStatus(runId: string, op: OpsStatusT['op'], timeoutMs: number): Promise<OpsStatusT> {
    const deadline = this.d.now().getTime() + timeoutMs;
    let spins = 0;
    for (;;) {
      const run = await this.runs().findOne({ _id: runId });
      if (!run || run.state === 'canceled') throw new Error('canceled');
      const st = await this.backups.status.read(runId);
      if (st && st.op === op && st.state !== 'running') return st;
      spins++;
      if (this.d.now().getTime() > deadline || spins * this.pollMs > timeoutMs) throw new Error(`the ${op} step did not finish in time`);
      await sleep(this.pollMs);
    }
  }

  private async failRun(runId: string, state: string, error: string): Promise<void> {
    const r = await this.runs().findOne({ _id: runId });
    if (r?.drain && !r.drain.prior_outbound_blocked) await restoreOutbound(this.d.calls, false, 'ops', {}).catch(() => undefined);
    await this.setMaintenance(false, null, null).catch(() => undefined);
    await this.runs().updateOne({ _id: runId }, { $set: { state, error: shortError(error, 400), finished_at: this.d.now(), updated_at: this.d.now() }, $unset: { active_lock: '' } });
    this.pending.delete(runId);
  }

  private async execute(runId: string): Promise<void> {
    const pend = this.pending.get(runId);
    try {
      const run = await this.row(runId);
      if (!pend) throw new Error('the update was interrupted before it was applied (the API restarted); nothing was changed');
      if (run.kind === 'upgrade' && ['created', 'staging'].includes(run.state)) {
        await this.setState(runId, 'staging');
        await this.note(runId, 'stage', 'running');
        await this.startJob('update.stage', { version: run.to_version, runId, source: pend.source }, pend);
        const st = await this.waitStatus(runId, 'stage', 20 * 60_000);
        if (st.state !== 'succeeded') throw new Error(st.error ?? 'staging the release failed');
        await this.note(runId, 'stage', 'ok');
        await this.setState(runId, 'staged');
        await this.setState(runId, 'backing_up');
        await this.note(runId, 'pre_upgrade_backup', 'running');
        const b = await this.backups.start({ kind: 'pre_upgrade', includeRecordings: false }, pend.actorId, pend.meta);
        await this.runs().updateOne({ _id: runId }, { $set: { backup_id: b.backup.id } });
        await this.waitBackup(runId, b.backup.id);
        await this.note(runId, 'pre_upgrade_backup', 'ok', b.backup.id);
      }
      if (pend.drain) {
        const cur = await this.row(runId);
        if (!cur.drain?.finished_at) {
          const priorSaved = cur.state === 'drain_timeout' ? cur.drain?.prior_outbound_blocked : undefined;
          const moved = await this.runs().updateOne({ _id: runId, state: { $ne: 'canceled' } }, { $set: { state: 'draining', updated_at: this.d.now() } });
          if (moved.matchedCount === 0) return; // canceled
          try {
            const r = await drainCalls({
              calls: this.d.calls,
              timeoutS: pend.drainTimeoutS,
              force: pend.forceAfterTimeout,
              actorId: pend.actorId,
              meta: pend.meta,
              now: this.d.now,
              pollMs: this.d.tuning?.drainPollMs,
              onProgress: async (active) => {
                await this.runs().updateOne(
                  { _id: runId, drain: null },
                  { $set: { drain: { started_at: this.d.now(), active_at_start: active, active, timeout_s: pend.drainTimeoutS, force: pend.forceAfterTimeout, prior_outbound_blocked: false, finished_at: null, forced: null } } },
                );
                await this.runs().updateOne({ _id: runId }, { $set: { 'drain.active': active, updated_at: this.d.now() } });
              },
            });
            await this.runs().updateOne(
              { _id: runId },
              { $set: { 'drain.active_at_start': r.activeAtStart, 'drain.prior_outbound_blocked': priorSaved ?? r.priorOutboundBlocked, 'drain.forced': r.forced, 'drain.finished_at': this.d.now(), updated_at: this.d.now() } },
            );
          } catch (err) {
            if (err instanceof DrainTimeoutError) {
              await this.runs().updateOne({ _id: runId, state: { $ne: 'canceled' } }, { $set: { state: 'drain_timeout', 'drain.prior_outbound_blocked': err.priorOutboundBlocked, 'drain.active': err.active, updated_at: this.d.now() } });
              return; // waits for the owner: force or cancel
            }
            throw err;
          }
        }
      }
      if ((await this.runs().findOne({ _id: runId }))?.state === 'canceled') return; // canceled while draining
      await this.apply(runId, pend);
    } catch (err) {
      // As in RestoreService: nobody awaits this run, so recording the failure must not reject (an unhandled rejection
      // ends the process). After stop() the store is closing; resume() settles the run at the next start.
      if (this.stopped) return;
      try {
        const cur = await this.runs().findOne({ _id: runId });
        if (cur && cur.state !== 'canceled' && cur.finished_at === null) await this.failRun(runId, 'failed', shortError(err, 400));
      } catch (e) {
        this.d.log('warn', `update ${runId}: could not record the failure: ${shortError(e)}`);
      }
    }
  }

  private async waitBackup(runId: string, backupId: string): Promise<void> {
    const deadline = this.d.now().getTime() + 30 * 60_000;
    let spins = 0;
    for (;;) {
      const run = await this.runs().findOne({ _id: runId });
      if (!run || run.state === 'canceled') throw new Error('canceled');
      await this.backups.reconcile();
      const b = await this.backups.row(backupId).catch(() => null);
      if (b?.state === 'local_ok') return;
      if (b && ['failed', 'missing', 'deleted', 'pruned'].includes(b.state)) throw new Error(`the pre-upgrade backup failed: ${b.error ?? b.state}`);
      spins++;
      if (this.d.now().getTime() > deadline || spins * this.pollMs > 30 * 60_000) throw new Error('the pre-upgrade backup did not finish in time');
      await sleep(this.pollMs);
    }
  }

  private async apply(runId: string, pend: Pending): Promise<void> {
    const run = await this.row(runId);
    if (run.state === 'canceled') return;
    await this.setState(runId, 'applying');
    await this.note(runId, run.kind === 'upgrade' ? 'apply' : 'rollback', 'running');
    if (run.kind === 'upgrade') await this.startJob('update.apply', { version: run.to_version, runId }, pend);
    else {
      await this.startJob(
        'update.rollback',
        { runId, releaseDir: pend.releaseDir ?? run.to_release_dir, mode: pend.mode ?? (run.kind === 'rollback_code' ? 'code' : 'restore'), backupId: run.backup_id },
        pend,
        { identities: pend.identities },
      );
    }
    pend.identities = [];
    this.pending.delete(runId);
    this.track(runId);
  }

  async force(id: string, actorId: string, meta: RequestMeta): Promise<UpdateRunView> {
    const run = await this.row(id);
    if (run.state !== 'drain_timeout') throw new OpsError(409, 'conflict', 'the run is not waiting for a drain decision');
    const pend = this.pending.get(id);
    if (!pend) {
      await this.failRun(id, 'failed', 'the API restarted while waiting; start again');
      throw new OpsError(409, 'conflict', 'the API restarted while waiting; start again');
    }
    pend.actorId = actorId;
    pend.meta = meta;
    pend.forceAfterTimeout = true;
    await this.runs().updateOne({ _id: id }, { $set: { 'drain.finished_at': null } });
    await this.audit('update.forced', actorId, meta, { runId: id, activeCalls: run.drain?.active ?? null }, id);
    void this.execute(id);
    return this.view(await this.row(id));
  }

  async cancel(id: string, actorId: string, meta: RequestMeta): Promise<UpdateRunView> {
    const run = await this.row(id);
    if (!CANCELABLE.includes(run.state)) throw new OpsError(409, 'conflict', 'the run can no longer be canceled');
    await this.failRun(id, 'canceled', 'canceled by the owner');
    await this.audit('update.canceled', actorId, meta, { runId: id }, id);
    return this.view(await this.row(id));
  }

  // ------------------------------------------------------------------------ tracking the helper

  track(runId: string): void {
    if (this.pollers.has(runId) || this.stopped) return;
    const tick = async () => {
      this.pollers.delete(runId);
      if (this.stopped) return;
      let again = true;
      try {
        again = !(await this.step(runId));
      } catch (err) {
        this.d.log('warn', `tracking update run ${runId} failed: ${shortError(err)}`);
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
      // A restore rollback replaced the database: the run is rebuilt from the status file (ids only).
      if (!st || st.op !== 'rollback') return false;
      run = await this.rebuild(st);
    }
    if (!st || (st.op !== 'upgrade' && st.op !== 'rollback')) {
      if (this.d.now().getTime() - run.updated_at.getTime() > 15 * 60_000 && run.state === 'applying') {
        await this.finish(run, null, 'rollback_failed', 'the helper never reported progress; check the server console');
        return true;
      }
      return false;
    }
    if (st.state === 'running') return false;
    if (st.state === 'failed') {
      const res = st.result ?? {};
      const outcome = typeof res.outcome === 'string' ? res.outcome : null;
      let state: string;
      if (run.kind === 'upgrade') state = res.rolledBack === true ? 'rolled_back' : 'rollback_failed';
      else state = outcome === 'refused' || outcome === 'failed_clean' ? 'failed' : 'rollback_failed';
      await this.finish(run, st, state, st.error);
      return true;
    }
    // Succeeded according to the helper: the new process checks itself.
    await this.setState(runId, 'verifying');
    const problem = await this.selfCheck(run);
    if (problem) await this.finish(run, st, 'rollback_failed', `the helper reported success but the health check failed: ${problem}`);
    else await this.finish(run, st, 'succeeded', null);
    return true;
  }

  private async selfCheck(run: UpdateRunDoc): Promise<string | null> {
    try {
      const installed = await this.installedVersion();
      if (installed !== run.to_version) return `the running version is ${installed}, expected ${run.to_version}`;
      await assertSchemaCurrent(this.d.store);
      await this.d.calls.status();
      return null;
    } catch (err) {
      return shortError(err, 200);
    }
  }

  private async rebuild(st: OpsStatusT): Promise<UpdateRunDoc> {
    const meta = (st.meta ?? {}) as { releaseDir?: string; mode?: string; backupId?: string | null };
    const releaseDir = typeof meta.releaseDir === 'string' && RELEASE_DIR_RE.test(meta.releaseDir) ? meta.releaseDir : null;
    const run: UpdateRunDoc = {
      _id: st.id,
      kind: meta.mode === 'code' ? 'rollback_code' : 'rollback_restore',
      from_version: 'unknown',
      to_version: releaseDir ? releaseDir.split('-')[0]! : 'unknown',
      from_release_dir: null,
      to_release_dir: releaseDir,
      state: 'applying',
      backup_id: typeof meta.backupId === 'string' ? meta.backupId : null,
      drain: null,
      migrations_before: [],
      migrations_after: null,
      steps: [],
      error: null,
      requested_by: 'unknown (the database was replaced by the rollback)',
      created_at: new Date(st.startedAt),
      updated_at: this.d.now(),
      finished_at: null,
      active_lock: true,
    };
    await this.runs().updateOne({ _id: run._id }, { $setOnInsert: run }, { upsert: true });
    return run;
  }

  private async finish(run: UpdateRunDoc, st: OpsStatusT | null, state: string, error: string | null): Promise<void> {
    const now = this.d.now();
    let after: string[] | null = null;
    try {
      after = await this.appliedMigrations();
    } catch {
      /* the database may be unreachable */
    }
    await this.setMaintenance(false, null, null).catch((e) => this.d.log('warn', `could not clear maintenance: ${shortError(e)}`));
    if (run.drain && !run.drain.prior_outbound_blocked) await restoreOutbound(this.d.calls, false, 'ops', {}).catch(() => undefined);
    if (state === 'succeeded' && run.kind === 'upgrade') await this.d.store.col('server_settings').updateOne({ _id: SETTING_UPDATE as never }, { $set: { 'value.lastUpgradeAt': now.toISOString() } }).catch(() => undefined);
    const steps = (st?.steps ?? []).map((s) => ({ name: s.name, state: s.state, at: new Date(s.at), detail: '' }));
    await this.runs().updateOne(
      { _id: run._id },
      {
        $set: { state, error: error ? shortError(error, 500) : null, migrations_after: after, finished_at: now, updated_at: now, ...(steps.length ? { steps: [...run.steps, ...steps].slice(-MAX_STEPS) } : {}) },
        $unset: { active_lock: '' },
      },
    );
    await this.audit('update.finished', 'ops', {}, { runId: run._id, state, kind: run.kind, to: run.to_version }, run._id);
    void this.backups.reconcile();
  }

  async resume(): Promise<void> {
    const active = await this.runs().find({ active_lock: true as never }).toArray();
    for (const r of active) {
      if (ACTIVE_BEFORE_APPLY.includes(r.state)) await this.failRun(r._id, 'failed', 'the API restarted before the update was applied; nothing was changed. Start it again.');
      else this.track(r._id);
    }
    const lost = await this.backups.status.list(['upgrade', 'rollback'], 30 * 60_000, this.d.now().getTime());
    for (const st of lost) {
      if (active.some((r) => r._id === st.id)) continue;
      if (st.state !== 'running' && (await this.runs().findOne({ _id: st.id }))) continue;
      if (st.op === 'rollback') this.track(st.id);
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
      .append({ actorType: actorId === 'ops' ? 'system' : 'owner', actorId, action, targetType: 'update', targetId, result: 'success', ip: meta.ip, requestId: meta.requestId, details })
      .catch((e) => this.d.log('warn', `audit ${action} failed: ${shortError(e)}`));
  }
}
