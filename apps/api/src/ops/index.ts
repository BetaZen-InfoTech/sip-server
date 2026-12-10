import { BackupService } from './backup.service';
import { ComplianceService } from './compliance.service';
import { ocol, shortError, type BackupJobDoc, type OpsDeps } from './model';
import { OffsiteService } from './offsite.service';
import type { OpsStatusReader } from './ops-status';
import { RecoveryService } from './recovery.service';
import { RestoreService } from './restore.service';
import { RetentionService } from './retention.service';
import { UpdateService } from './update.service';

export type { OpsDeps } from './model';
export type { S3Transport } from './s3-client';
export type { HttpsGetFn } from './safe-get';

export interface OpsModule {
  backups: BackupService;
  offsite: OffsiteService;
  restores: RestoreService;
  updates: UpdateService;
  recovery: RecoveryService;
  compliance: ComplianceService;
  retention: RetentionService;
  status: OpsStatusReader;
  /** Starts the reconcilers (backup index every 60 s, off-site uploader, run resumption, daily retention at 03:30 UTC). */
  start(): void;
  stop(): Promise<void>;
}

export function createOpsModule(deps: OpsDeps): OpsModule {
  const backups = new BackupService(deps);
  const offsite = new OffsiteService(deps, backups);
  const restores = new RestoreService(deps, backups);
  const updates = new UpdateService(deps, backups);
  const recovery = new RecoveryService(deps, backups, restores);
  const compliance = new ComplianceService(deps);
  const retention = new RetentionService(deps, compliance);

  // Job hooks (one per op): the helper applied the settings, a backup was fetched, a backup could not start.
  deps.jobs.onSuccess('backup.configure', async () => backups.onConfigured());
  deps.jobs.onSuccess('update.configure', async () => updates.onConfigured());
  deps.jobs.onSuccess('backup.fetch', async () => {
    await backups.reconcile();
  });
  deps.jobs.onFailure('backup.start', async (job, error) => {
    const id = typeof job.params.backupId === 'string' ? job.params.backupId : null;
    if (!id) return;
    await ocol<BackupJobDoc>(deps.store, 'backup_jobs')
      .updateOne({ _id: id, state: 'running' }, { $set: { state: 'failed', error: shortError(error ?? 'the backup could not be started', 300), finished_at: deps.now(), updated_at: deps.now() } })
      .catch(() => undefined);
  });

  let started = false;
  return {
    backups,
    offsite,
    restores,
    updates,
    recovery,
    compliance,
    retention,
    status: backups.status,
    start() {
      if (started) return;
      started = true;
      backups.startReconciler();
      offsite.start();
      retention.start();
      void restores.resume().catch((e) => deps.log('warn', `restore resume failed: ${shortError(e)}`));
      void updates.resume().catch((e) => deps.log('warn', `update resume failed: ${shortError(e)}`));
    },
    async stop() {
      backups.stop();
      offsite.stop();
      restores.stop();
      updates.stop();
      retention.stop();
    },
  };
}
