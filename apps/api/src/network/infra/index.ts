import type { AppConfig } from '../../config';
import type { Store } from '../../database/mongo';
import type { DomainService } from '../../domains/domain.service';
import type { JobService } from '../../jobs/job.service';
import type { AuditLog } from '../../security/audit-log';
import type { SecretVault } from '../../security/secret-vault';
import type { SipService } from '../../telephony/sip.service';
import type { NetworkCore } from '../contracts';
import { ArtifactService } from '../artifacts/artifact.service';
import { ExtraArtifacts } from '../artifacts/extras';
import { PlanService } from '../artifacts/plan-export';
import { HandoffService } from '../hardware/handoff.service';
import { HardwareService } from '../hardware/hardware.service';
import { RouterOsService } from '../routeros/routeros.service';
import type { ConnectFn } from '../routeros/api-client';
import { VpnService } from '../vpn/vpn.service';

export interface InfraOptions {
  sipProbe?: { timeoutMs?: number; allowLoopback?: boolean };
  routerosConnect?: ConnectFn;
  sweepMs?: number;
}

export interface InfraDeps {
  store: Store;
  vault: SecretVault;
  audit: AuditLog;
  jobs: JobService;
  config: AppConfig;
  domains: DomainService;
  sip: SipService;
  now: () => Date;
  log: (level: 'warn' | 'error', msg: string) => void;
  core: NetworkCore;
  options?: InfraOptions;
}

export interface InfraModule {
  vpn: VpnService;
  hardware: HardwareService;
  handoffs: HandoffService;
  routeros: RouterOsService;
  artifacts: ArtifactService;
  plan: PlanService;
  extras: ExtraArtifacts;
  start(): void;
  stop(): Promise<void>;
}

/** VPN, hardware, handoffs, RouterOS and the Downloads Center (Phase 5, builder B part). */
export function createInfraModule(deps: InfraDeps): InfraModule {
  const { store, vault, audit, domains, sip, now, core } = deps;
  const o = deps.options ?? {};
  const artifacts = new ArtifactService(store, vault, audit, now, o.sweepMs);
  const hardware = new HardwareService(store, audit, artifacts, now);
  const handoffs = new HandoffService(store, audit, artifacts, core, now);
  const vpn = new VpnService(store, vault, audit, domains, artifacts, core, now, o.sipProbe);
  handoffs.useVpn(vpn);
  vpn.useHandoffs(handoffs);
  const routeros = new RouterOsService(store, vault, audit, artifacts, hardware, handoffs, vpn, core, now, { routerosConnect: o.routerosConnect });
  const plan = new PlanService(core, hardware, handoffs, vpn, artifacts, now);
  const extras = new ExtraArtifacts(artifacts, core, now);

  core.discovery.useCarrierInfo(() => handoffs.addressInfo());
  sip.useCarrierTransports(() => handoffs.carrierTransports());
  core.changes.onSettled('wireguard', vpn.onWireguardSettled);

  return {
    vpn,
    hardware,
    handoffs,
    routeros,
    artifacts,
    plan,
    extras,
    start: () => artifacts.start(),
    stop: () => artifacts.stop(),
  };
}
