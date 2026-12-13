import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { backoffMs } from '../events/backoff';
import { jobGuard, SETTING_OFFSITE, type BackupService } from './backup.service';
import { verifyBackupMac } from './backup-mac';
import {
  BACKUP_ID_RE,
  OpsError,
  getSetting,
  ocol,
  putSetting,
  shortError,
  type BackupJobDoc,
  type BackupMeta,
  type OffsiteSetting,
  type OpsDeps,
  type RequestMeta,
} from './model';
import { S3Client, S3Error, defaultS3Transport } from './s3-client';
import { resolveSafe, SafeRequestError } from './safe-get';

const VAULT_AKID = 'backup.offsite.access_key_id';
const VAULT_SECRET = 'backup.offsite.secret_access_key';
const MAX_ATTEMPTS = 10;

export const OffsiteInput = z
  .object({
    endpoint: z.string().max(300),
    region: z.string().regex(/^[a-z0-9-]{2,32}$/, 'a region such as us-east-1 or auto'),
    bucket: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,62}$/, 'a valid bucket name'),
    prefix: z.string().max(100).regex(/^[A-Za-z0-9._/-]*$/, 'letters, digits and . _ - /').default(''),
    pathStyle: z.boolean(),
    allowPrivateEndpoint: z.boolean(),
    keepDays: z.number().int().min(7).max(3650),
    accessKeyId: z.string().regex(/^[A-Za-z0-9/+=_.-]{3,128}$/).optional(),
    secretAccessKey: z.string().regex(/^[\x21-\x7e]{8,256}$/).optional(),
  })
  .strict();

export interface OffsiteView {
  configured: boolean;
  endpoint: string | null;
  region: string | null;
  bucket: string | null;
  prefix: string | null;
  pathStyle: boolean | null;
  allowPrivateEndpoint: boolean | null;
  keepDays: number | null;
  verifiedAt: string | null;
  accessKeySet: boolean;
  blockedReason: string | null;
}

export interface RemoteBackup {
  id: string;
  bytes: number;
  createdAt: string | null;
  kind: string | null;
  release: string | null;
  localState: string | null;
}

const BLOCKED = 'BLOCKED: needs S3-compatible storage credentials (endpoint, bucket, access key). Enter them on this page.';

export class OffsiteService {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(
    private readonly d: OpsDeps,
    private readonly backups: BackupService,
  ) {}

  private rows() {
    return ocol<BackupJobDoc>(this.d.store, 'backup_jobs');
  }

  private settings(): Promise<OffsiteSetting | null> {
    return getSetting<OffsiteSetting | null>(this.d.store, SETTING_OFFSITE, null);
  }

  async view(): Promise<OffsiteView> {
    const s = await this.settings();
    if (!s) return { configured: false, endpoint: null, region: null, bucket: null, prefix: null, pathStyle: null, allowPrivateEndpoint: null, keepDays: null, verifiedAt: null, accessKeySet: false, blockedReason: BLOCKED };
    return { configured: true, ...s, accessKeySet: (await this.d.vault.getByName(VAULT_AKID)) !== null, blockedReason: null };
  }

  private async client(): Promise<{ s3: S3Client; cfg: OffsiteSetting }> {
    const cfg = await this.settings();
    if (!cfg) throw new OpsError(409, 'offsite_not_configured', BLOCKED);
    const [akid, secret] = await Promise.all([this.d.vault.getByName(VAULT_AKID), this.d.vault.getByName(VAULT_SECRET)]);
    if (!akid || !secret) throw new OpsError(409, 'offsite_not_configured', 'the storage access key is missing: enter it again');
    return {
      cfg,
      s3: new S3Client({ endpoint: cfg.endpoint, region: cfg.region, bucket: cfg.bucket, pathStyle: cfg.pathStyle, allowPrivateEndpoint: cfg.allowPrivateEndpoint }, { accessKeyId: akid, secretAccessKey: secret }, this.d.s3 ?? defaultS3Transport, this.d.now),
    };
  }

  private key(cfg: OffsiteSetting, name: string): string {
    return cfg.prefix ? `${cfg.prefix.replace(/^\/+|\/+$/g, '')}/${name}` : name;
  }

  async put(input: unknown, actorId: string, meta: RequestMeta): Promise<OffsiteView> {
    const p = OffsiteInput.parse(input);
    let url: URL;
    try {
      url = new URL(p.endpoint);
    } catch {
      throw new OpsError(422, 'validation_failed', 'the endpoint is not a valid URL');
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search) throw new OpsError(422, 'validation_failed', 'the endpoint must be https://host[:port] with no path or credentials');
    if (!p.allowPrivateEndpoint) {
      try {
        await resolveSafe(url.hostname, false);
      } catch (err) {
        throw new OpsError(422, 'validation_failed', err instanceof SafeRequestError ? err.message : 'the endpoint does not resolve');
      }
    }
    const previous = await this.settings();
    const hasKey = (await this.d.vault.getByName(VAULT_AKID)) !== null;
    if (!hasKey && (!p.accessKeyId || !p.secretAccessKey)) throw new OpsError(422, 'validation_failed', 'the access key id and secret are required the first time');
    if ((p.accessKeyId && !p.secretAccessKey) || (!p.accessKeyId && p.secretAccessKey)) throw new OpsError(422, 'validation_failed', 'enter the access key id and the secret together');
    if (p.accessKeyId && p.secretAccessKey) {
      await this.d.vault.put(VAULT_AKID, 'off-site backup storage access key id', p.accessKeyId);
      await this.d.vault.put(VAULT_SECRET, 'off-site backup storage secret access key', p.secretAccessKey);
    }
    const value: OffsiteSetting = {
      endpoint: `https://${url.host}`,
      region: p.region,
      bucket: p.bucket,
      prefix: p.prefix.replace(/^\/+|\/+$/g, ''),
      pathStyle: p.pathStyle,
      allowPrivateEndpoint: p.allowPrivateEndpoint,
      keepDays: p.keepDays,
      verifiedAt: null,
    };
    await putSetting(this.d.store, SETTING_OFFSITE, value, actorId, this.d.now());
    // Backups that were waiting with "disabled" now go to the queue.
    await this.rows().updateMany({ state: 'local_ok', 'offsite.state': 'disabled' }, { $set: { 'offsite.state': 'pending', 'offsite.attempts': 0, 'offsite.error': null, updated_at: this.d.now() } });
    await this.setPolicy(true, actorId, meta);
    await this.d.audit.append({
      actorType: 'owner',
      actorId,
      action: 'backup.offsite.updated',
      targetType: 'setting',
      targetId: SETTING_OFFSITE,
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { endpoint: value.endpoint, bucket: value.bucket, prefix: value.prefix, region: value.region, keyReplaced: Boolean(p.accessKeyId), firstTime: previous === null },
    });
    return this.view();
  }

  async remove(actorId: string, meta: RequestMeta): Promise<void> {
    await this.d.store.col('server_settings').deleteOne({ _id: SETTING_OFFSITE as never });
    await this.d.vault.delete(VAULT_AKID);
    await this.d.vault.delete(VAULT_SECRET);
    await this.rows().updateMany({ 'offsite.state': { $in: ['pending', 'failed', 'uploading'] } }, { $set: { 'offsite.state': 'disabled', 'offsite.error': null, updated_at: this.d.now() } });
    await this.rows().updateMany({ 'offsite.hold': true }, { $set: { 'offsite.hold': false } });
    await this.setPolicy(false, actorId, meta);
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'backup.offsite.deleted', targetType: 'setting', targetId: SETTING_OFFSITE, result: 'success', ip: meta.ip, requestId: meta.requestId });
  }

  async test(): Promise<{ ok: true; latencyMs: number }> {
    const { s3, cfg } = await this.client();
    const key = this.key(cfg, `.betazen-write-test-${randomUUID()}`);
    const t0 = Date.now();
    try {
      await s3.putBuffer(key, Buffer.from('betazen write test'));
      await s3.delete(key);
    } catch (err) {
      throw new OpsError(502, 'offsite_failed', err instanceof S3Error || err instanceof SafeRequestError ? shortError(err, 200) : 'the storage service could not be reached');
    }
    await this.d.store.col('server_settings').updateOne({ _id: SETTING_OFFSITE as never }, { $set: { 'value.verifiedAt': this.d.now().toISOString() } });
    return { ok: true, latencyMs: Date.now() - t0 };
  }

  /** (Re)queues the upload of one local backup. */
  async queue(id: string): Promise<void> {
    const row = await this.backups.row(id);
    if (row.state !== 'local_ok') throw new OpsError(409, 'backup_not_local', 'only backups stored on this server can be uploaded');
    if (!(await this.settings())) throw new OpsError(409, 'offsite_not_configured', BLOCKED);
    await this.rows().updateOne({ _id: id }, { $set: { 'offsite.state': 'pending', 'offsite.attempts': 0, 'offsite.error': null, updated_at: this.d.now() } });
    void this.tick();
  }

  // ------------------------------------------------------------------------ upload loop

  private due(r: BackupJobDoc): boolean {
    if (r.offsite.attempts === 0 || !r.offsite.at) return true;
    return this.d.now().getTime() - r.offsite.at.getTime() >= backoffMs(r.offsite.attempts, { baseMs: 60_000, capMs: 3_600_000 }, () => 0.5);
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const cfg = await this.settings();
      if (!cfg) return;
      const rows = await this.rows()
        .find({ state: 'local_ok', 'offsite.state': { $in: ['pending', 'failed'] }, 'offsite.attempts': { $lt: MAX_ATTEMPTS } }, { sort: { started_at: 1 }, limit: 10 })
        .toArray();
      for (const r of rows) if (this.due(r)) await this.upload(r);
      await this.syncHolds().catch((err) => this.d.log('warn', `off-site hold sync failed: ${shortError(err)}`));
      await this.retention().catch((err) => this.d.log('warn', `off-site retention failed: ${shortError(err)}`));
    } catch (err) {
      this.d.log('warn', `off-site upload loop failed: ${shortError(err)}`);
    } finally {
      this.ticking = false;
    }
  }

  private async upload(r: BackupJobDoc): Promise<void> {
    const now = this.d.now();
    await this.rows().updateOne({ _id: r._id }, { $set: { 'offsite.state': 'uploading', updated_at: now }, $inc: { 'offsite.attempts': 1 } });
    try {
      const { s3, cfg } = await this.client();
      if (!r.sha256 || r.bytes === null) throw new Error('the backup has no recorded size or sha256 yet');
      const file = join(this.d.backupsDir, `${r._id}.tar.age`);
      const k = this.key(cfg, `${r._id}.tar.age`);
      await s3.put(k, file, r.bytes, r.sha256);
      const sidecar = await this.sidecar(r);
      await s3.putBuffer(this.key(cfg, `${r._id}.meta.json`), Buffer.from(JSON.stringify(sidecar)));
      const head = await s3.head(k);
      if (!head || head.bytes !== r.bytes || (head.sha256 !== null && head.sha256 !== r.sha256)) throw new Error('the uploaded object does not match (size or sha256)');
      await this.rows().updateOne({ _id: r._id }, { $set: { 'offsite.state': 'uploaded', 'offsite.key': k, 'offsite.at': this.d.now(), 'offsite.error': null, updated_at: this.d.now() } });
      await this.releaseHold(r._id);
    } catch (err) {
      const msg = err instanceof OpsError ? err.message : err instanceof S3Error || err instanceof SafeRequestError ? shortError(err, 200) : shortError(err, 200);
      await this.rows().updateOne({ _id: r._id }, { $set: { 'offsite.state': 'failed', 'offsite.at': this.d.now(), 'offsite.error': msg, updated_at: this.d.now() } });
      this.d.log('warn', `off-site upload of ${r._id} failed: ${msg}`);
    }
  }

  private async sidecar(r: BackupJobDoc): Promise<BackupMeta> {
    const index = await this.backups.status.backupsIndex();
    const m = index.find((x) => x.id === r._id);
    if (m) return { ...m, ...(r.mac ? { mac: r.mac } : {}) };
    return {
      v: 1,
      id: r._id,
      kind: r.kind,
      createdAt: r.started_at.toISOString(),
      finishedAt: (r.finished_at ?? r.started_at).toISOString(),
      release: r.release,
      migrations: r.migrations,
      components: r.components.map((c) => ({ name: c.name, bytes: c.bytes, files: c.files, ...(typeof c.detail?.encrypted === 'number' ? { encrypted: c.detail.encrypted } : {}) })),
      recipients: r.recipients.map((x) => ({ type: x.type, fingerprint: x.fingerprint, keyVersion: x.key_version })),
      encryption: 'age-x25519',
      bytes: r.bytes ?? 0,
      sha256: r.sha256 ?? '',
      ...(r.mac ? { mac: r.mac } : {}),
    };
  }

  /** Deletes remote backups older than keepDays, but never the newest uploaded one. */
  private async retention(): Promise<void> {
    const cfg = await this.settings();
    if (!cfg) return;
    const cutoff = new Date(this.d.now().getTime() - cfg.keepDays * 86_400_000);
    const uploaded = await this.rows().find({ 'offsite.state': 'uploaded' }, { sort: { started_at: -1 }, limit: 1000 }).toArray();
    if (uploaded.length < 2) return;
    const { s3 } = await this.client();
    for (const r of uploaded.slice(1)) {
      if (r.started_at >= cutoff) continue;
      try {
        // The key recorded at upload time is used, not one rebuilt from today's prefix.
        const archiveKey = r.offsite.key ?? this.key(cfg, `${r._id}.tar.age`);
        await s3.delete(archiveKey);
        await s3.delete(archiveKey.replace(/\.tar\.age$/, '.meta.json'));
        await this.rows().updateOne({ _id: r._id }, { $set: { 'offsite.state': 'deleted', 'offsite.at': this.d.now(), updated_at: this.d.now() } });
      } catch (err) {
        this.d.log('warn', `off-site retention could not delete ${r._id}: ${shortError(err)}`);
      }
    }
  }

  // ------------------------------------------------------------------------ remote listing and fetch

  async listRemote(): Promise<{ items: RemoteBackup[] }> {
    const { s3, cfg } = await this.client();
    let objs;
    try {
      objs = await s3.list(this.key(cfg, ''), 1000);
    } catch (err) {
      throw new OpsError(502, 'offsite_failed', shortError(err, 200));
    }
    const prefix = this.key(cfg, '');
    const local = new Map((await this.rows().find({}, { limit: 1000 }).toArray()).map((r) => [r._id, r.state]));
    const out: RemoteBackup[] = [];
    for (const o of objs) {
      const name = o.key.slice(prefix.length);
      const m = /^(bk-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6})\.tar\.age$/.exec(name);
      if (!m) continue;
      const state = local.get(m[1]!) ?? null;
      if (state === 'local_ok') continue;
      out.push({ id: m[1]!, bytes: o.size, createdAt: o.lastModified, kind: null, release: null, localState: state });
    }
    return { items: out };
  }

  async fetch(id: string, actorId: string, meta: RequestMeta, opts: { acceptUnauthenticated?: boolean; confirm?: string; stepUpFresh?: boolean } = {}) {
    if (!BACKUP_ID_RE.test(id)) throw new OpsError(404, 'not_found', 'backup not found');
    const { s3, cfg } = await this.client();
    const local = await this.rows().findOne({ _id: id });
    if (local?.state === 'local_ok') throw new OpsError(409, 'conflict', 'this backup is already on the server');
    let sidecar: Buffer | null;
    try {
      sidecar = await s3.get(this.key(cfg, `${id}.meta.json`), 65_536);
    } catch (err) {
      throw new OpsError(502, 'offsite_failed', shortError(err, 200));
    }
    if (!sidecar) throw new OpsError(404, 'not_found', 'the remote backup has no sidecar');
    let metaDoc: BackupMeta;
    try {
      metaDoc = JSON.parse(sidecar.toString('utf8')) as BackupMeta;
    } catch {
      throw new OpsError(422, 'manifest_invalid', 'the remote sidecar is not valid JSON');
    }
    if (metaDoc.id !== id || metaDoc.v !== 1 || typeof metaDoc.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(metaDoc.sha256) || !Number.isInteger(metaDoc.bytes) || metaDoc.bytes < 1) {
      throw new OpsError(422, 'manifest_invalid', 'the remote sidecar does not describe this backup');
    }
    // Phase 13 (ADR-64): the sidecar must carry a valid MAC made with this server's keyring; anything else is an explicit owner decision.
    const authentic = verifyBackupMac(this.backups.macKey(), metaDoc);
    if (!authentic) {
      if (opts.acceptUnauthenticated !== true) {
        throw new OpsError(409, 'archive_unauthenticated', 'the remote sidecar has no valid authenticity MAC for this server (it was made elsewhere or altered). For disaster recovery on a new server, accept it explicitly.');
      }
      if (opts.confirm !== 'IMPORT UNAUTHENTICATED') throw new OpsError(422, 'confirmation_mismatch', 'type IMPORT UNAUTHENTICATED to confirm');
      if (opts.stepUpFresh === false) throw new OpsError(403, 'step_up_required', 'confirm your identity again to continue');
    }
    if (!cfg.allowPrivateEndpoint) await resolveSafe(new URL(cfg.endpoint).hostname, false).catch(() => {
      throw new OpsError(422, 'validation_failed', 'the storage endpoint resolves to a private address');
    });
    const [akid, secret] = await Promise.all([this.d.vault.getByName(VAULT_AKID), this.d.vault.getByName(VAULT_SECRET)]);
    const url = s3.target(this.key(cfg, `${id}.tar.age`)).url;
    // The verdict is recorded BEFORE the archive can land on disk: a failed write aborts the fetch, so an archive never exists without its marker.
    await this.backups.recordImport(id, authentic ? 'verified' : 'unverified', actorId);
    let job;
    try {
      job = await this.d.jobs.start('backup.fetch', { backupId: id, bytes: metaDoc.bytes, sha256: metaDoc.sha256 }, actorId, meta, {
        url,
        region: cfg.region,
        accessKeyId: akid!,
        secretAccessKey: secret!,
        meta: metaDoc as unknown as Record<string, unknown>,
      });
    } catch (err) {
      return jobGuard(err);
    }
    await this.d.audit.append({ actorType: 'owner', actorId, action: authentic ? 'backup.offsite.fetched' : 'backup.offsite.fetched_unauthenticated', targetType: 'backup', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { bytes: metaDoc.bytes, authentic } });
    return { job };
  }

  // ------------------------------------------------------------------------ holds (ADR-64)

  /** Turns the helper's "hold new backups until off-site" policy on or off and holds what is waiting. Failures retry on the next tick. */
  private async setPolicy(enabled: boolean, actorId: string, meta: RequestMeta): Promise<void> {
    try {
      await this.d.jobs.start('backup.offsite_policy', { enabled }, actorId, meta);
    } catch (err) {
      this.d.log('warn', `off-site hold policy could not be applied now (retried by the uploader): ${shortError(err)}`);
    }
    if (enabled) void this.syncHolds().catch(() => undefined);
  }

  private async releaseHold(id: string): Promise<void> {
    try {
      await this.d.jobs.start('backup.hold', { backupId: id, action: 'release' }, 'ops', {});
      await this.rows().updateOne({ _id: id }, { $set: { 'offsite.hold': false, updated_at: this.d.now() } });
    } catch (err) {
      this.d.log('warn', `could not release the hold of ${id} yet: ${shortError(err)}`);
    }
  }

  /** Holds local backups that are not off-site yet and releases the ones that are (or no longer need it). Idempotent. */
  async syncHolds(): Promise<void> {
    const cfg = await this.settings();
    if (cfg) {
      const toHold = await this.rows().find({ state: 'local_ok', 'offsite.state': { $in: ['pending', 'failed', 'uploading'] }, 'offsite.hold': { $ne: true } }, { limit: 50 }).toArray();
      for (const r of toHold) {
        try {
          await this.d.jobs.start('backup.hold', { backupId: r._id, action: 'hold' }, 'ops', {});
          await this.rows().updateOne({ _id: r._id }, { $set: { 'offsite.hold': true, updated_at: this.d.now() } });
        } catch (err) {
          this.d.log('warn', `could not hold ${r._id} yet: ${shortError(err)}`);
          break;
        }
      }
    }
    const toRelease = await this.rows().find({ 'offsite.hold': true, $or: [{ state: { $ne: 'local_ok' } }, { 'offsite.state': { $in: ['uploaded', 'disabled', 'deleted'] } }] }, { limit: 50 }).toArray();
    for (const r of toRelease) await this.releaseHold(r._id);
  }

  start(everyMs = 5 * 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), everyMs);
    this.timer.unref();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
