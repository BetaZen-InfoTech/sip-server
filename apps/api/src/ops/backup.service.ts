import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { JobError } from '../jobs/job.service';
import { decodeCursor, encodeCursor } from '../telephony/recording.service';
import {
  OWNER_SCRYPT,
  ageIdentity,
  ageRecipient,
  constantTimeEqual,
  isValidRecipient,
  ownerBackupSecret,
  passphraseProblem,
  recipientFingerprint,
  serverBackupSecret,
} from './age-keys';
import { backupMac, backupMacKey, verifyBackupMac } from './backup-mac';
import { OpsStatusReader, type OpsStatusT } from './ops-status';
import {
  BACKUP_ID_RE,
  DEFAULT_BACKUP_SETTINGS,
  OpsError,
  getSetting,
  iso,
  newBackupId,
  ocol,
  putSetting,
  shortError,
  type BackupJobDoc,
  type BackupKind,
  type BackupMeta,
  type BackupSettings,
  type OffsiteSetting,
  type OpsDeps,
  type OwnerKeySetting,
  type RequestMeta,
} from './model';

export const SETTING_BACKUP = 'backup.settings';
export const SETTING_OWNER_KEY = 'backup.owner_key';
export const SETTING_OFFSITE = 'backup.offsite';

const HHMM_OR_OFF = /^(off|([01][0-9]|2[0-3]):[0-5][0-9])$/;
export const BackupSettingsInput = z
  .object({
    schedule: z.string().regex(HHMM_OR_OFF, 'off or a time as HH:MM (UTC)'),
    includeRecordings: z.boolean(),
    keepLast: z.number().int().min(1).max(90),
    keepDays: z.number().int().min(1).max(365),
    allowServerOnly: z.boolean().optional(),
  })
  .strict();
export const StartBackupInput = z.object({ includeRecordings: z.boolean().optional() }).strict();
export const PassphraseInput = z.object({ passphrase: z.string().min(1).max(256) }).strict();
export const RecipientInput = z.object({ recipient: z.string().max(100) }).strict();
export const DeleteBackupInput = z.object({ confirm: z.string().max(100), force: z.boolean().optional() }).strict();
export const SETTING_IMPORT_PREFIX = 'backup.import.';
/** server_settings ids must match ^[a-z][a-z0-9_.]{1,99}$, a backup id (bk-...T...Z-...) does not. */
export const importSettingKey = (id: string): string => SETTING_IMPORT_PREFIX + id.toLowerCase().replace(/[^a-z0-9_.]/g, '_');

export interface BackupView {
  id: string;
  kind: BackupKind;
  state: BackupJobDoc['state'];
  includeRecordings: boolean;
  bytes: number | null;
  sha256: string | null;
  components: { name: string; bytes: number | null; files: number | null }[];
  recipients: { type: string; fingerprint: string }[];
  release: string | null;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  requestedBy: string;
  verify: { state: string; at: string | null; runId: string | null };
  offsite: { state: string; at: string | null; attempts: number; error: string | null; hold: boolean };
  /** Phase 13: where the archive's sidecar MAC stands (local: made here; verified: imported and authentic; unverified: owner accepted an unauthenticated import). */
  authenticity: 'local' | 'verified' | 'unverified' | null;
  progress: { step: string | null; steps: { name: string; state: string; at: string }[] } | null;
}

export interface OwnerKeyView {
  type: 'passphrase' | 'key';
  fingerprint: string;
  setAt: string;
}

const ownerKeyView = (k: OwnerKeySetting | null): OwnerKeyView | null => (k ? { type: k.type, fingerprint: k.fingerprint, setAt: k.setAt } : null);

function onPath(tool: string): boolean {
  for (const dir of [...(process.env.PATH ?? '').split(':'), '/usr/bin', '/usr/local/bin', '/usr/sbin', '/usr/local/sbin']) {
    if (dir && existsSync(join(dir, tool))) return true;
  }
  return false;
}

/** Maps a job failure from the agent layer to an API error. */
export function jobGuard(err: unknown): never {
  if (err instanceof JobError) {
    if (err.code === 'busy') throw new OpsError(409, 'busy', 'another privileged operation is still running; try again in a moment');
    throw new OpsError(422, 'validation_failed', err.message);
  }
  throw err;
}

export class BackupService {
  private timer: NodeJS.Timeout | null = null;
  private reconciling: Promise<void> | null = null;
  readonly status: OpsStatusReader;

  constructor(private readonly d: OpsDeps) {
    this.status = new OpsStatusReader(d.opsStatusDir, d.log);
  }

  private rows() {
    return ocol<BackupJobDoc>(this.d.store, 'backup_jobs');
  }

  // ------------------------------------------------------------------------ keys

  serverRecipient(): string {
    return ageRecipient(serverBackupSecret(this.d.keyring));
  }
  serverIdentity(): string {
    return ageIdentity(serverBackupSecret(this.d.keyring));
  }
  ownerKey(): Promise<OwnerKeySetting | null> {
    return getSetting<OwnerKeySetting | null>(this.d.store, SETTING_OWNER_KEY, null);
  }
  async settings(): Promise<BackupSettings> {
    return { ...DEFAULT_BACKUP_SETTINGS, ...(await getSetting<Partial<BackupSettings>>(this.d.store, SETTING_BACKUP, {})) };
  }

  /** The identity that opens a backup: the server's own, or the owner's (passphrase) for foreign/DR backups. */
  async identityFor(backup: Pick<BackupJobDoc, 'recipients'>, passphrase: string | undefined): Promise<string> {
    const serverFp = recipientFingerprint(this.serverRecipient());
    if (backup.recipients.some((r) => r.type === 'server' && r.fingerprint === serverFp)) return this.serverIdentity();
    const key = await this.ownerKey();
    if (!passphrase) throw new OpsError(422, 'passphrase_required', 'this backup was made on another server or key: enter the owner backup passphrase');
    if (!key || key.type !== 'passphrase' || !key.salt) throw new OpsError(422, 'key_mismatch', 'no passphrase-derived owner key is set on this server; use the recovery kit and the offline tool');
    const priv = await ownerBackupSecret(passphrase, { salt: Buffer.from(key.salt, 'base64'), N: key.N ?? OWNER_SCRYPT.N, r: key.r ?? OWNER_SCRYPT.r, p: key.p ?? OWNER_SCRYPT.p });
    const recipient = ageRecipient(priv);
    if (!constantTimeEqual(recipient, key.recipient)) throw new OpsError(422, 'key_mismatch', 'the passphrase does not match the owner backup key');
    if (!backup.recipients.some((r) => r.fingerprint === recipientFingerprint(recipient))) {
      throw new OpsError(422, 'key_mismatch', 'this backup was not encrypted to the current owner key; use the key that was active when it was made');
    }
    return ageIdentity(priv);
  }

  async setOwnerPassphrase(passphrase: string, actorId: string, meta: RequestMeta): Promise<{ ownerKey: OwnerKeyView }> {
    const problem = passphraseProblem(passphrase);
    if (problem) throw new OpsError(422, 'validation_failed', problem);
    const salt = randomBytes(16);
    const N = this.d.tuning?.scryptN ?? OWNER_SCRYPT.N;
    const priv = await ownerBackupSecret(passphrase, { salt, N, r: OWNER_SCRYPT.r, p: OWNER_SCRYPT.p });
    const recipient = ageRecipient(priv);
    const value: OwnerKeySetting = { type: 'passphrase', recipient, salt: salt.toString('base64'), N, r: OWNER_SCRYPT.r, p: OWNER_SCRYPT.p, fingerprint: recipientFingerprint(recipient), setAt: this.d.now().toISOString() };
    await putSetting(this.d.store, SETTING_OWNER_KEY, value, actorId, this.d.now());
    await this.audit('backup.owner_key.set', actorId, meta, { type: 'passphrase', fingerprint: value.fingerprint });
    await this.reapplyConfiguration(actorId, meta);
    return { ownerKey: ownerKeyView(value)! };
  }

  async setOwnerRecipient(recipient: string, actorId: string, meta: RequestMeta): Promise<{ ownerKey: OwnerKeyView }> {
    if (!isValidRecipient(recipient)) throw new OpsError(422, 'validation_failed', 'not a valid age public key (age1…)');
    if (recipient === this.serverRecipient()) throw new OpsError(422, 'validation_failed', 'that is the server key; the owner key must be a key only you hold');
    const value: OwnerKeySetting = { type: 'key', recipient, fingerprint: recipientFingerprint(recipient), setAt: this.d.now().toISOString() };
    await putSetting(this.d.store, SETTING_OWNER_KEY, value, actorId, this.d.now());
    await this.audit('backup.owner_key.set', actorId, meta, { type: 'key', fingerprint: value.fingerprint });
    await this.reapplyConfiguration(actorId, meta);
    return { ownerKey: ownerKeyView(value)! };
  }

  /** Re-sends the recipients (and the current settings) to the server; failures are logged, the key is stored anyway. */
  private async reapplyConfiguration(actorId: string, meta: RequestMeta): Promise<void> {
    try {
      const s = await this.settings();
      await this.configure({ schedule: s.schedule, includeRecordings: s.includeRecordings, keepLast: s.keepLast, keepDays: s.keepDays }, actorId, meta);
    } catch (err) {
      this.d.log('warn', `backup recipients could not be applied now: ${shortError(err)}`);
    }
  }

  private async recipients(allowServerOnly: boolean): Promise<{ type: 'server' | 'owner_passphrase' | 'owner_key'; recipient: string }[]> {
    const list: { type: 'server' | 'owner_passphrase' | 'owner_key'; recipient: string }[] = [{ type: 'server', recipient: this.serverRecipient() }];
    const key = await this.ownerKey();
    if (key) list.push({ type: key.type === 'passphrase' ? 'owner_passphrase' : 'owner_key', recipient: key.recipient });
    else if (!allowServerOnly) throw new OpsError(409, 'owner_key_missing', 'set the owner backup passphrase (or an age public key) first: without it, a lost server means lost backups');
    return list;
  }

  async configure(input: unknown, actorId: string, meta: RequestMeta): Promise<{ settings: BackupSettings; job: Awaited<ReturnType<OpsDeps['jobs']['start']>> }> {
    const p = BackupSettingsInput.parse(input);
    const recipients = await this.recipients(p.allowServerOnly === true);
    const settings: BackupSettings = { schedule: p.schedule, includeRecordings: p.includeRecordings, keepLast: p.keepLast, keepDays: p.keepDays, appliedAt: null };
    let job;
    try {
      job = await this.d.jobs.start('backup.configure', { keepLast: p.keepLast, keepDays: p.keepDays, schedule: p.schedule, includeRecordings: p.includeRecordings }, actorId, meta, { recipients });
    } catch (err) {
      return jobGuard(err);
    }
    await putSetting(this.d.store, SETTING_BACKUP, settings, actorId, this.d.now());
    await this.audit('backup.settings.updated', actorId, meta, { schedule: p.schedule, keepLast: p.keepLast, keepDays: p.keepDays, includeRecordings: p.includeRecordings, serverOnly: !(await this.ownerKey()) });
    return { settings, job };
  }

  /** Job hook: the helper applied the settings. */
  async onConfigured(): Promise<void> {
    await this.d.store.col('server_settings').updateOne({ _id: SETTING_BACKUP as never }, { $set: { 'value.appliedAt': this.d.now().toISOString() } });
  }

  async recoveryKit(actorId: string, meta: RequestMeta): Promise<{ filename: string; body: Record<string, unknown> }> {
    const key = await this.ownerKey();
    const offsite = await getSetting<OffsiteSetting | null>(this.d.store, SETTING_OFFSITE, null);
    const host = hostname().replace(/[^A-Za-z0-9.-]/g, '').slice(0, 60) || 'server';
    const body = {
      product: 'betazen-sip-controller',
      kind: 'recovery-kit',
      version: 1,
      createdAt: this.d.now().toISOString(),
      hostname: host,
      nodeId: this.d.config.BETAZEN_NODE_ID,
      serverRecipientFingerprint: recipientFingerprint(this.serverRecipient()),
      owner: key ? { type: key.type, recipient: key.recipient, fingerprint: key.fingerprint, ...(key.type === 'passphrase' ? { salt: key.salt, N: key.N, r: key.r, p: key.p } : {}) } : null,
      offsite: offsite ? { endpoint: offsite.endpoint, bucket: offsite.bucket, prefix: offsite.prefix, region: offsite.region } : null,
      instructions: [
        'This file contains no secrets. Keep it with the owner passphrase, but not in the same place.',
        'Backups are age-encrypted. Without the owner passphrase (or your age private key) a backup cannot be opened if the server and its master key are lost.',
        key?.type === 'passphrase' ? 'Derive the identity: node scripts/recovery/derive-backup-identity.mjs <this file> > key.txt' : 'Use the age private key that belongs to the recipient above.',
        'Decrypt and unpack: age -d -i key.txt <backup>.tar.age | tar -x   (then: mongorestore --archive=mongo.archive.gz --gzip --drop)',
        'On a new server: run the installer, pin the release key, restore with the passphrase from Backups > Restore (master key scope), reissue TLS, re-enter SMTP and off-site secrets (they are not in backups).',
      ],
    };
    await this.audit('backup.recovery_kit.downloaded', actorId, meta, { ownerKeyType: key?.type ?? null });
    const now = this.d.now();
    await ocol(this.d.store, 'recovery_checks').updateOne(
      { _id: 'recovery_kit.exported' as never },
      { $set: { attested_at: now, attested_by: actorId, attest_note: 'recovery kit downloaded', attest_expires_at: new Date(now.getTime() + 365 * 86_400_000) }, $setOnInsert: { status: 'unknown', evidence: '', checked_at: now } },
      { upsert: true },
    );
    return { filename: `betazen-recovery-kit-${host}.json`, body };
  }

  // ------------------------------------------------------------------------ views

  async view(row: BackupJobDoc, withProgress = false): Promise<BackupView> {
    let progress: BackupView['progress'] = null;
    if (withProgress) {
      const st = await this.status.read(row._id);
      progress = st ? { step: st.step, steps: st.steps } : null;
    }
    return {
      id: row._id,
      kind: row.kind,
      state: row.state,
      includeRecordings: row.include_recordings,
      bytes: row.bytes,
      sha256: row.sha256,
      components: row.components.map((c) => ({ name: c.name, bytes: c.bytes, files: c.files })),
      recipients: row.recipients.map((r) => ({ type: r.type, fingerprint: r.fingerprint })),
      release: row.release,
      startedAt: row.started_at.toISOString(),
      finishedAt: iso(row.finished_at),
      error: row.error,
      requestedBy: row.requested_by,
      verify: { state: row.verify.state, at: iso(row.verify.at), runId: row.verify.run_id },
      offsite: { state: row.offsite.state, at: iso(row.offsite.at), attempts: row.offsite.attempts, error: row.offsite.error, hold: row.offsite.hold === true },
      authenticity: row.authenticity ?? null,
      progress,
    };
  }

  async list(cursor: string | undefined, limit: number): Promise<{ items: BackupView[]; nextCursor: string | null }> {
    const filter: Record<string, unknown> = {};
    if (cursor) {
      const c = decodeCursor(cursor);
      if (!c) throw new OpsError(422, 'validation_failed', 'invalid cursor');
      filter.$or = [{ started_at: { $lt: c.t } }, { started_at: c.t, _id: { $lt: c.id } }];
    }
    const rows = await this.rows()
      .find(filter, { sort: { started_at: -1, _id: -1 }, limit: limit + 1 })
      .toArray();
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: await Promise.all(page.map((r) => this.view(r))), nextCursor: rows.length > limit && last ? encodeCursor(last.started_at, last._id) : null };
  }

  async get(id: string): Promise<BackupView> {
    if (!BACKUP_ID_RE.test(id)) throw new OpsError(404, 'not_found', 'backup not found');
    const row = await this.rows().findOne({ _id: id });
    if (!row) throw new OpsError(404, 'not_found', 'backup not found');
    return this.view(row, true);
  }

  async row(id: string): Promise<BackupJobDoc> {
    if (!BACKUP_ID_RE.test(id)) throw new OpsError(404, 'not_found', 'backup not found');
    const row = await this.rows().findOne({ _id: id });
    if (!row) throw new OpsError(404, 'not_found', 'backup not found');
    return row;
  }

  async overview() {
    const [settings, ownerKey, offsite, cfg] = await Promise.all([
      this.settings(),
      this.ownerKey(),
      getSetting<OffsiteSetting | null>(this.d.store, SETTING_OFFSITE, null),
      this.status.backupConfig() as Promise<{ appliedAt?: string } | null>,
    ]);
    const [ok, verified, uploaded, active] = await Promise.all([
      this.rows().find({ state: 'local_ok' }, { sort: { started_at: -1 }, limit: 1 }).toArray(),
      this.rows().find({ 'verify.state': 'ok' }, { sort: { 'verify.at': -1 }, limit: 1 }).toArray(),
      this.rows().find({ 'offsite.state': 'uploaded' }, { sort: { 'offsite.at': -1 }, limit: 1 }).toArray(),
      ocol(this.d.store, 'restore_runs').findOne({ active_lock: true as never }),
    ]);
    let disk: { freeBytes: number | null; totalBytes: number | null } = { freeBytes: null, totalBytes: null };
    try {
      const s = await statfs(this.d.backupsDir);
      disk = { freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize) };
    } catch {
      /* directory not created yet (installer not run): shown as not measured */
    }
    return {
      tools: { age: onPath('age'), mongodump: onPath('mongodump') },
      settings: { ...settings, applied: Boolean(settings.appliedAt || cfg?.appliedAt) },
      serverKey: { fingerprint: recipientFingerprint(this.serverRecipient()) },
      ownerKey: ownerKeyView(ownerKey),
      offsite: {
        configured: offsite !== null,
        endpoint: offsite?.endpoint ?? null,
        bucket: offsite?.bucket ?? null,
        prefix: offsite?.prefix ?? null,
        keepDays: offsite?.keepDays ?? null,
        verifiedAt: offsite?.verifiedAt ?? null,
        blockedReason: offsite ? null : 'BLOCKED: needs S3-compatible storage credentials (endpoint, bucket, access key). Enter them under Off-site.',
      },
      disk,
      last: { ok: ok[0] ? await this.view(ok[0]) : null, verified: verified[0] ? await this.view(verified[0]) : null, offsite: uploaded[0] ? await this.view(uploaded[0]) : null },
      activeRestoreId: (active as { _id?: string } | null)?._id ?? null,
    };
  }

  // ------------------------------------------------------------------------ actions

  /** Starts a backup (manual from the panel; pre_upgrade / pre_restore from the update and restore flows). */
  async start(input: { kind: 'manual' | 'pre_upgrade' | 'pre_restore'; includeRecordings: boolean }, actorId: string, meta: RequestMeta) {
    if (!(await this.ownerKey())) {
      const st = await this.settings();
      if (!st.appliedAt) throw new OpsError(409, 'not_configured', 'backups are not configured yet: set the owner backup key and the settings first');
    }
    const running = await this.rows().findOne({ state: 'running' });
    if (running) throw new OpsError(409, 'backup_running', `backup ${running._id} is still running`);
    const id = newBackupId(this.d.now());
    const now = this.d.now();
    const offsite = await getSetting<OffsiteSetting | null>(this.d.store, SETTING_OFFSITE, null);
    const row: BackupJobDoc = {
      _id: id,
      kind: input.kind,
      state: 'running',
      include_recordings: input.includeRecordings,
      bytes: null,
      sha256: null,
      components: [],
      recipients: [],
      release: null,
      migrations: [],
      started_at: now,
      finished_at: null,
      error: null,
      requested_by: actorId,
      verify: { state: 'never', at: null, run_id: null },
      offsite: { state: offsite ? 'pending' : 'disabled', key: null, at: null, attempts: 0, error: null },
      updated_at: now,
    };
    await this.rows().insertOne(row);
    let job;
    try {
      job = await this.d.jobs.start('backup.start', { kind: input.kind, backupId: id, includeRecordings: input.includeRecordings }, actorId, meta);
    } catch (err) {
      await this.rows().deleteOne({ _id: id });
      return jobGuard(err);
    }
    await this.audit('backup.requested', actorId, meta, { id, kind: input.kind, includeRecordings: input.includeRecordings }, id);
    return { backup: await this.view(row), job };
  }

  async delete(id: string, confirm: string, actorId: string, meta: RequestMeta, opts: { force?: boolean } = {}) {
    const row = await this.row(id);
    const force = opts.force === true;
    if (force) {
      if (confirm !== 'DELETE NOT UPLOADED') throw new OpsError(422, 'confirmation_mismatch', 'type DELETE NOT UPLOADED to confirm');
    } else {
      if (confirm !== `DELETE ${id}`) throw new OpsError(422, 'confirmation_mismatch', `type DELETE ${id} to confirm`);
      if (row.offsite.hold === true) throw new OpsError(409, 'not_uploaded', 'the backup is not off-site yet; wait for the upload or delete it with the forced option');
    }
    if (row.state === 'running') throw new OpsError(409, 'backup_running', 'the backup is still running');
    if (row.state !== 'local_ok') throw new OpsError(409, 'backup_not_local', 'only backups stored on this server can be deleted here');
    let job;
    try {
      job = await this.d.jobs.start('backup.delete', { backupId: id, ...(force ? { force: true } : {}) }, actorId, meta);
    } catch (err) {
      return jobGuard(err);
    }
    await this.audit(force ? 'backup.deleted_not_uploaded' : 'backup.deleted', actorId, meta, { id, forced: force }, id);
    return { job };
  }

  // ------------------------------------------------------------------------ reconciliation

  /** Merges what the helper sees on disk (index) and the status files into backup_jobs. Safe to run repeatedly. */
  reconcile(): Promise<void> {
    if (this.reconciling) return this.reconciling;
    this.reconciling = this.doReconcile()
      .catch((err) => this.d.log('warn', `backup reconcile failed: ${shortError(err)}`))
      .finally(() => {
        this.reconciling = null;
      });
    return this.reconciling;
  }

  private async doReconcile(): Promise<void> {
    const now = this.d.now();
    const index = await this.status.backupsIndexFull();
    const offsite = await getSetting<OffsiteSetting | null>(this.d.store, SETTING_OFFSITE, null);
    const rows = await this.rows().find({}, { sort: { started_at: -1 }, limit: 500 }).toArray();
    const byId = new Map(rows.map((r) => [r._id, r]));
    if (index) {
      const seen = new Set<string>();
      for (const m of index.backups) {
        seen.add(m.id);
        const existing = byId.get(m.id);
        const fields = this.fieldsFromMeta(m);
        if (!existing) {
          if (index.removed.some((r) => r.id === m.id)) continue;
          const auth = await this.authFor(m);
          await this.rows().updateOne(
            { _id: m.id },
            {
              $setOnInsert: {
                _id: m.id,
                ...fields,
                authenticity: auth.authenticity,
                mac: auth.mac,
                state: 'local_ok',
                requested_by: 'timer',
                started_at: new Date(m.createdAt),
                finished_at: new Date(m.finishedAt),
                error: null,
                verify: { state: 'never', at: null, run_id: null },
                offsite: { state: offsite ? 'pending' : 'disabled', key: null, at: null, attempts: 0, error: null },
                updated_at: now,
              },
            },
            { upsert: true },
          );
        } else if (existing.state === 'running' || existing.state === 'missing' || existing.state === 'failed') {
          await this.rows().updateOne({ _id: m.id }, { $set: { ...fields, state: 'local_ok', finished_at: new Date(m.finishedAt), error: null, updated_at: now } });
        } else if (existing.state === 'local_ok' && existing.sha256 !== m.sha256) {
          await this.rows().updateOne({ _id: m.id }, { $set: { ...fields, updated_at: now } });
        }
      }
      // Phase 13: every local backup carries a MAC over its sidecar (legacy rows are adopted once, trust on first use).
      for (const m of index.backups) {
        const ex = byId.get(m.id);
        if (!ex || ex.authenticity || ex.state === 'failed') continue;
        const a = await this.authFor(m);
        await this.rows().updateOne({ _id: m.id, authenticity: { $exists: false } as never }, { $set: { authenticity: a.authenticity, mac: a.mac, updated_at: now } });
      }
      for (const r of rows) {
        if (seen.has(r._id) || (r.state !== 'local_ok' && r.state !== 'missing')) continue;
        const gone = index.removed.find((x) => x.id === r._id);
        const state = gone ? (gone.reason === 'deleted' ? 'deleted' : 'pruned') : 'missing';
        if (r.state !== state) await this.rows().updateOne({ _id: r._id }, { $set: { state, updated_at: now } });
      }
    }
    for (const r of rows) {
      if (r.state !== 'running') continue;
      const st = await this.status.read(r._id);
      if (st?.state === 'failed') {
        await this.rows().updateOne({ _id: r._id, state: 'running' }, { $set: { state: 'failed', error: shortError(st.error ?? 'the backup failed', 500), finished_at: now, updated_at: now } });
      } else if (!st && now.getTime() - r.started_at.getTime() > 10 * 60_000) {
        await this.rows().updateOne({ _id: r._id, state: 'running' }, { $set: { state: 'failed', error: 'the backup unit never reported (is the agent running and the installer current?)', finished_at: now, updated_at: now } });
      }
    }
  }

  // ------------------------------------------------------------------------ authenticity (ADR-64)

  /** HMAC key for the sidecar (derived from the oldest master key). */
  macKey(): Buffer {
    return backupMacKey(this.d.keyring);
  }

  /** Authenticity of a sidecar that has just become a local backup: an import records its verdict first, everything else was made here. */
  private async authFor(m: BackupMeta): Promise<{ authenticity: 'local' | 'verified' | 'unverified'; mac: BackupMeta['mac'] | null }> {
    const marker = await getSetting<{ authenticity?: string } | null>(this.d.store, importSettingKey(m.id), null);
    if (marker) {
      if (marker.authenticity === 'verified' && verifyBackupMac(this.macKey(), m)) return { authenticity: 'verified', mac: m.mac ?? null };
      return { authenticity: 'unverified', mac: null };
    }
    // No marker (it is lost when the database is restored from an older backup): a sidecar whose MAC does not verify here came from
    // another server or was altered, so it is never re-labelled as made locally.
    if (m.mac && !verifyBackupMac(this.macKey(), m)) return { authenticity: 'unverified', mac: null };
    return { authenticity: 'local', mac: backupMac(this.macKey(), m) };
  }

  /** The importer records its verdict before the archive lands on disk. */
  async recordImport(id: string, authenticity: 'verified' | 'unverified', actorId: string): Promise<void> {
    await putSetting(this.d.store, importSettingKey(id), { authenticity }, actorId, this.d.now());
  }

  /** Refuses a restore when the archive is unauthenticated (unless accepted) or its sidecar no longer matches the stored MAC. */
  async assertRestorable(row: BackupJobDoc, acceptUnauthenticated: boolean): Promise<void> {
    if (row.authenticity === 'unverified') {
      if (!acceptUnauthenticated) throw new OpsError(409, 'archive_unauthenticated', 'this archive was imported without a valid authenticity MAC; restoring it needs an explicit acceptance');
      return;
    }
    if (!row.mac) return;
    const current = (await this.status.backupsIndex()).find((x) => x.id === row._id);
    if (!current) return;
    const want = Buffer.from(backupMac(this.macKey(), current).value);
    const have = Buffer.from(row.mac.value);
    if (want.length !== have.length || !timingSafeEqual(want, have)) throw new OpsError(422, 'archive_mac_invalid', 'the backup sidecar changed since it was recorded (size, checksum or contents): the archive is not trusted');
  }

  private fieldsFromMeta(m: BackupMeta) {
    return {
      kind: m.kind,
      include_recordings: m.includeRecordings === true || m.components.some((c) => c.name === 'recordings'),
      bytes: m.bytes,
      sha256: m.sha256,
      components: m.components.map((c) => ({ name: c.name, bytes: c.bytes ?? null, files: c.files ?? null, detail: typeof c.encrypted === 'number' ? { encrypted: c.encrypted } : null })),
      recipients: m.recipients.map((r) => ({ type: r.type, fingerprint: r.fingerprint, key_version: r.keyVersion ?? null })),
      release: m.release,
      migrations: m.migrations,
    };
  }

  /** The status file of a running backup (for progress displays). */
  progressOf(id: string): Promise<OpsStatusT | null> {
    return this.status.read(id);
  }

  // ------------------------------------------------------------------------ lifecycle

  startReconciler(everyMs = 60_000): void {
    if (this.timer) return;
    void this.reconcile();
    this.timer = setInterval(() => void this.reconcile(), everyMs);
    this.timer.unref();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async audit(action: string, actorId: string, meta: RequestMeta, details: Record<string, unknown>, targetId?: string) {
    await this.d.audit.append({ actorType: 'owner', actorId, action, targetType: 'backup', targetId: targetId ?? null, result: 'success', ip: meta.ip, requestId: meta.requestId, details });
  }
}
