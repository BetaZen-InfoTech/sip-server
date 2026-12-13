import type { JobDoc, JobService, RequestMeta } from '../jobs/job.service';
import { JobError } from '../jobs/job.service';
import { ApiError } from '../http/http-support';
import type { AuditLog } from '../security/audit-log';
import type { RecordingEncryptionService } from '../telephony/recording-encryption.service';
import { adoptKeyring, loadKeyringFile, type MasterKeyring, type SecretVault } from '../security/secret-vault';

/**
 * AGT-02 (ADR-103..106): owner-requested secret rotation and master-key versions.
 * The root helper generates, writes and reloads; the API never sees a rotated ARI or TURN secret and never sends one.
 */
export type RotateTarget = 'ari' | 'turn';

export interface SecretOpsDeps {
  audit: AuditLog;
  jobs: JobService;
  vault: SecretVault;
  /** The one keyring object every holder shares (adoptKeyring updates it in place). */
  keyring: MasterKeyring;
  keyFile: string;
  /** ADR-123: the data keys of encrypted recordings are wrapped with the master key as well. */
  recordings?: Pick<RecordingEncryptionService, 'rewrapAll' | 'staleCount' | 'versionsInUse'> | null;
  now: () => Date;
  log: (l: 'warn' | 'error', m: string) => void;
  /** Test seam: reads the keyring file (default loadKeyringFile). */
  readKeyring?: (path: string) => Promise<MasterKeyring>;
  /** Makes the call runtime re-read runtime.env (ARI password rotated or restored). */
  reloadCallCredentials?: () => void;
}

export interface VaultStatus {
  currentVersion: number;
  versions: number[];
  /** Secrets that still hold a value under an older key version. */
  staleSecrets: number;
  /** Encrypted recordings whose data key is still wrapped with an older key version. */
  staleRecordings: number;
  /** Versions that must stay in the key file. The oldest always does: stored HMACs and the backup identity derive from it. */
  neededVersions: number[];
  lastRekey: { at: string; reencrypted: number; remaining: number } | null;
}

function guard(e: unknown): never {
  if (e instanceof JobError) throw new ApiError(e.code === 'busy' ? 409 : 422, e.code, e.message);
  throw e;
}

export class SecretOpsService {
  private lastRekey: VaultStatus['lastRekey'] = null;

  constructor(private readonly d: SecretOpsDeps) {
    d.jobs.onSuccess('vault.key_add', async (job) => {
      // The file now holds the new version. If re-encryption fails the job is marked failed, but nothing is unreadable:
      // every old key is still in the file and in memory, so the owner can run Re-encrypt again.
      const r = await this.rekey(job.requested_by, {});
      if (r.remaining > 0) throw new Error(`${r.remaining} secret(s) are still under an older key; run Re-encrypt again`);
    });
    d.jobs.onFailure('secret.rotate', async (job) => {
      // The helper restored the old password on failure; a runtime that already re-read it must read it again.
      if ((job.params as { target?: unknown }).target === 'ari') d.reloadCallCredentials?.();
    });
    d.jobs.onSuccess('secret.rotate', async (job) => {
      // The ARI REST client keeps the password it read at connect time: reconnect now instead of waiting for the health check.
      if ((job.params as { target?: unknown }).target === 'ari') d.reloadCallCredentials?.();
      await d.audit
        .append({ actorType: 'owner', actorId: job.requested_by, action: 'config.secret.rotated', result: 'success', targetType: 'secret', targetId: String((job.params as { target?: unknown }).target ?? ''), details: { jobId: job._id } })
        .catch((e) => d.log('warn', `audit secret rotate failed: ${String(e)}`));
    });
  }

  async rotate(target: RotateTarget, actorId: string, meta: RequestMeta): Promise<JobDoc> {
    try {
      const job = await this.d.jobs.start('secret.rotate', { target }, actorId, meta);
      await this.d.audit.append({ actorType: 'owner', actorId, action: 'config.secret.rotate_requested', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'secret', targetId: target, details: { jobId: job._id } });
      return job;
    } catch (e) {
      return guard(e);
    }
  }

  async addKey(actorId: string, meta: RequestMeta): Promise<JobDoc> {
    try {
      const job = await this.d.jobs.start('vault.key_add', {}, actorId, meta);
      await this.d.audit.append({ actorType: 'owner', actorId, action: 'config.vault.key_add_requested', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'vault', targetId: 'master_key', details: { jobId: job._id } });
      return job;
    } catch (e) {
      return guard(e);
    }
  }

  /**
   * Adopts the keyring file (never loses a key) and re-encrypts every value under the current version. Safe to repeat and safe to
   * interrupt: the re-encryption is one database transaction, and every key version stays available throughout.
   */
  async rekey(actorId: string, meta: RequestMeta): Promise<{ reencrypted: number; remaining: number; currentVersion: number; recordings: { rewrapped: number; remaining: number } }> {
    const fresh = await (this.d.readKeyring ?? loadKeyringFile)(this.d.keyFile);
    adoptKeyring(this.d.keyring, fresh);
    let reencrypted = 0;
    try {
      reencrypted = await this.d.vault.reencryptToCurrentKey();
    } catch (e) {
      await this.d.audit
        .append({ actorType: 'owner', actorId, action: 'config.vault.rekey', result: 'failure', ip: meta.ip, requestId: meta.requestId, targetType: 'vault', targetId: 'master_key', details: { currentVersion: this.d.keyring.current, error: e instanceof Error ? e.message.slice(0, 200) : 'failed' } })
        .catch(() => undefined);
      throw e;
    }
    const remaining = await this.d.vault.staleCount();
    // Only the keys inside the recording files are rewritten. A large number continues in the background; until then the old version is needed.
    const recordings = (await this.d.recordings?.rewrapAll()) ?? { rewrapped: 0, remaining: 0 };
    this.lastRekey = { at: this.d.now().toISOString(), reencrypted, remaining };
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'config.vault.rekey', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'vault', targetId: 'master_key', details: { currentVersion: this.d.keyring.current, reencrypted, remaining, recordingKeysRewrapped: recordings.rewrapped, recordingKeysRemaining: recordings.remaining } });
    return { reencrypted, remaining, currentVersion: this.d.keyring.current, recordings };
  }

  async status(): Promise<VaultStatus> {
    const versions = [...this.d.keyring.keys.keys()].sort((a, b) => a - b);
    const needed = new Set([versions[0]!, this.d.keyring.current, ...(await this.d.vault.versionsInUse()), ...((await this.d.recordings?.versionsInUse()) ?? [])]);
    return {
      currentVersion: this.d.keyring.current,
      versions,
      staleSecrets: await this.d.vault.staleCount(),
      staleRecordings: (await this.d.recordings?.staleCount()) ?? 0,
      neededVersions: [...needed].sort((a, b) => a - b),
      lastRekey: this.lastRekey,
    };
  }
}
