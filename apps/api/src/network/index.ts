import { join } from 'node:path';
import type { AppConfig } from '../config';
import type { Store } from '../database/mongo';
import type { DomainService } from '../domains/domain.service';
import type { JobService } from '../jobs/job.service';
import type { MasterKeyring, SecretVault } from '../security/secret-vault';
import type { AuditLog } from '../security/audit-log';
import type { SipService } from '../telephony/sip.service';
import type { NetworkCore } from './contracts';
import { AdminAccessService } from './core/admin-access.service';
import { ChangeService } from './core/changes.service';
import { DiscoveryService } from './core/discovery.service';
import { FirewallService } from './core/firewall.service';
import { defaultNatProbe } from './core/nat-probe';
import { NetStatus } from './core/net-status';
import { NetworkPlanner } from './core/planner.service';
import { createInfraModule, type InfraModule, type InfraOptions } from './infra';

export type { InfraModule };

export interface NetworkDeps {
  store: Store;
  vault: SecretVault;
  audit: AuditLog;
  jobs: JobService;
  keyring: MasterKeyring;
  config: AppConfig;
  domains: DomainService;
  sip: SipService;
  now: () => Date;
  log: (level: 'warn' | 'error', msg: string) => void;
  /** config.BETAZEN_OPS_STATUS_DIR; the network files are in <dir>/network. */
  opsStatusDir: string;
  /** config.BETAZEN_RUNTIME_ENV_FILE (RTC_PUBLIC_IPV4). */
  runtimeEnvFile: string;
  options?: { natProbe?: () => Promise<string | null>; reconcileMs?: number; jobWaitMs?: number; infra?: InfraOptions };
}

export interface NetworkModule extends NetworkCore {
  adminAccess: AdminAccessService;
  firewallSvc: FirewallService;
  planner: NetworkPlanner;
  changes: ChangeService;
  discovery: DiscoveryService;
  infra: InfraModule;
  start(): void;
  stop(): Promise<void>;
}

/** Phase 5: network discovery, CIDR planner, staged changes, firewall and admin access; VPN, hardware, RouterOS and downloads live in ./infra. */
export function createNetworkModule(deps: NetworkDeps): NetworkModule {
  const dir = join(deps.opsStatusDir, 'network');
  const o = deps.options ?? {};
  const waitMs = o.jobWaitMs ?? 30_000;
  const planner = new NetworkPlanner(deps.store, deps.audit, deps.now);
  const status = new NetStatus(deps.jobs, dir, waitMs);
  const changes = new ChangeService({ store: deps.store, audit: deps.audit, jobs: deps.jobs, dir, now: deps.now, waitMs, reconcileMs: o.reconcileMs ?? 10_000, log: deps.log });
  const discovery = new DiscoveryService({
    store: deps.store,
    audit: deps.audit,
    jobs: deps.jobs,
    planner,
    dir,
    runtimeEnvFile: deps.runtimeEnvFile,
    now: deps.now,
    waitMs,
    ownerPublicIp: async () => (await deps.domains.publicIpv4()).override,
    natProbe: o.natProbe ?? defaultNatProbe,
    log: deps.log,
  });
  const latestData = async () => (await discovery.latest())?.data ?? null;
  const firewallSvc = new FirewallService({ store: deps.store, audit: deps.audit, jobs: deps.jobs, changes, dir, now: deps.now, waitMs, discovery: latestData, wgStatus: () => status.wireguard() });
  const adminAccess = new AdminAccessService({ store: deps.store, audit: deps.audit, changes, status, discovery: latestData, now: deps.now, log: deps.log });
  changes.onSettled('admin_access', (c) => adminAccess.onSettled(c));

  // The helper's status files are authoritative: a finished stage job only makes the reconciler look sooner.
  const nudge = async () => {
    await changes.reconcile().catch((e) => deps.log('warn', `network reconcile failed: ${e instanceof Error ? e.message : String(e)}`));
  };
  deps.jobs.onSuccess('net.discover', (job) => discovery.commit(job));
  for (const op of ['net.stage', 'net.confirm', 'net.rollback'] as const) {
    deps.jobs.onSuccess(op, nudge);
    deps.jobs.onFailure(op, nudge);
  }

  const core: NetworkCore = { planner, changes, discovery, status, firewall: firewallSvc };
  const infra = createInfraModule({ store: deps.store, vault: deps.vault, audit: deps.audit, jobs: deps.jobs, config: deps.config, domains: deps.domains, sip: deps.sip, now: deps.now, log: deps.log, core, options: o.infra });

  let started = false;
  return {
    ...core,
    planner,
    changes,
    discovery,
    adminAccess,
    firewallSvc,
    infra,
    start() {
      if (started) return;
      started = true;
      changes.start();
      infra.start();
    },
    async stop() {
      changes.stop();
      await infra.stop();
    },
  };
}
