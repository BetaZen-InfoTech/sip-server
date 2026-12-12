import { existsSync, readFileSync } from 'node:fs';
import type { Store } from '../database/mongo';
import type { JobService } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import { DEFAULT_RTP_RANGE, type ExposureContext } from './exposure';
import { ServerDiscoveryService, type DiscoveryDeps } from './discovery.service';
import { ServerServicesService } from './services.service';
import { SshService } from './ssh.service';
import { UninstallInfoService } from './uninstall-info';

export interface ServerModule {
  discovery: ServerDiscoveryService;
  services: ServerServicesService;
  ssh: SshService;
  uninstall: UninstallInfoService;
}

export interface ServerModuleDeps {
  store: Store;
  audit: AuditLog;
  jobs: JobService;
  nodeId: string;
  opsDir: string;
  runtimeEnvFile: string;
  now: () => Date;
  activeCalls: () => Promise<number>;
  serverAddress: () => Promise<string | null>;
  procRoot?: string;
  sshdRoot?: string;
  passwdFile?: string;
  log: (level: 'info' | 'warn' | 'error', msg: string) => void;
  /** Tests: replaces the unprivileged socket and time probes. */
  discovery?: Pick<DiscoveryDeps, 'timedatectl' | 'listSockets'>;
}

/** Builds the server services and registers the job hooks of the Phase 15 server and SSH operations. */
export function createServerModule(d: ServerModuleDeps): ServerModule {
  const exposureContext = async (): Promise<ExposureContext> => {
    const [trunks, endpoints] = await Promise.all([d.store.col('sip_trunks').countDocuments({ enabled: true }), d.store.col('sip_endpoints').countDocuments({})]);
    let turnEnabled = false;
    try {
      turnEnabled = /^TURN_ENABLED=1$/m.test(readFileSync(d.runtimeEnvFile, 'utf8'));
    } catch {
      /* no runtime.env on this host */
    }
    return { trunks, endpoints, turnEnabled, wireguard: existsSync('/etc/wireguard'), rtpRange: DEFAULT_RTP_RANGE };
  };
  const discovery = new ServerDiscoveryService({
    store: d.store,
    audit: d.audit,
    jobs: d.jobs,
    nodeId: d.nodeId,
    opsDir: d.opsDir,
    runtimeEnvFile: d.runtimeEnvFile,
    procRoot: d.procRoot,
    passwdFile: d.passwdFile,
    now: d.now,
    exposureContext,
    log: d.log,
    ...d.discovery,
  });
  const services = new ServerServicesService({ store: d.store, audit: d.audit, jobs: d.jobs, opsDir: d.opsDir, runtimeEnvFile: d.runtimeEnvFile, now: d.now, activeCalls: d.activeCalls });
  const ssh = new SshService({ store: d.store, audit: d.audit, jobs: d.jobs, opsDir: d.opsDir, sshdRoot: d.sshdRoot, now: d.now, serverAddress: d.serverAddress });

  d.jobs.onSuccess('system.discover', (job) => discovery.ingest(job));
  d.jobs.onSuccess('system.reboot', (job) => services.recordReboot(job, false));
  d.jobs.onSuccess('system.reboot_cancel', (job) => services.recordReboot(job, true));
  d.jobs.onSuccess('ssh.login_check', (job) => ssh.onLoginChecked(job));
  d.jobs.onSuccess('ssh.harden_apply', (job) => ssh.onHardenApplied(job));
  d.jobs.onFailure('ssh.harden_apply', (job, error) => ssh.onHardenFailed(job, error));
  d.jobs.onSuccess('ssh.harden_confirm', (job) => ssh.onHardenConfirmed(job));
  d.jobs.onFailure('ssh.harden_confirm', (job, error) => ssh.onConfirmFailed(job, error));
  d.jobs.onSuccess('ssh.harden_rollback', (job) => ssh.onRolledBack(job));
  d.jobs.onSuccess('ssh.harden_revert', (job) => ssh.onRevertDone(job));
  d.jobs.onSuccess('ssh.key_add', (job) => ssh.onKeyJobDone(job, true));
  d.jobs.onFailure('ssh.key_add', (job, error) => ssh.onKeyJobDone(job, false, error));
  d.jobs.onSuccess('ssh.key_remove', (job) => ssh.onKeyJobDone(job, true));
  d.jobs.onFailure('ssh.key_remove', (job, error) => ssh.onKeyJobDone(job, false, error));

  return { discovery, services, ssh, uninstall: new UninstallInfoService(d.store, d.now) };
}

export * from './errors';
export { ServerDiscoveryService } from './discovery.service';
export type { ServerOverview, ServiceView } from './discovery.service';
export { ServerServicesService } from './services.service';
export { SshService } from './ssh.service';
export type { SshView, SshRunView } from './ssh.service';
export { UninstallInfoService } from './uninstall-info';
export type { UninstallPlan } from './uninstall-info';
export { classifyListeners } from './exposure';
export type { ExposureContext, ListenerView } from './exposure';
