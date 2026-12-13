import type { ApplicationService } from '../../apps/application.service';
import type { EventBus, OptOutChecker } from '../../apps/contracts';
import type { TenancyService } from '../../apps/tenancy.service';
import type { Store } from '../../database/mongo';
import type { JobService } from '../../jobs/job.service';
import type { AuditLog } from '../../security/audit-log';
import type { SecretVault } from '../../security/secret-vault';
import type { AriClient } from '../../telephony/ari-client';
import { MetaSipProfile } from '../../telephony/meta-sip';
import type { SipService } from '../../telephony/sip.service';
import { MetaCallService, type RuntimePort } from './call.service';
import { MetaConnectionService, type MetaConnectionServiceDeps } from './connection.service';
import type { MetaHttpTransport } from './graph-client';
import { MetaIpRangeService } from './ip-ranges.service';
import { MetaPermissionService } from './permission.service';
import { MetaWebhookService } from './webhook.service';

export interface MetaModule {
  sipProfile: MetaSipProfile;
  ipRanges: MetaIpRangeService;
  connections: MetaConnectionService;
  permissions: MetaPermissionService;
  webhooks: MetaWebhookService;
  calls: MetaCallService;
}

export interface MetaModuleDeps {
  store: Store;
  vault: SecretVault;
  audit: AuditLog;
  jobs: JobService;
  sip: SipService;
  tenancy: TenancyService;
  apps: ApplicationService;
  bus: EventBus;
  ari: () => AriClient | null;
  runtime: () => RuntimePort | null;
  optOut: () => OptOutChecker | undefined;
  now: () => Date;
  log: (level: 'warn' | 'error', msg: string) => void;
  transport?: MetaHttpTransport;
  runtimeEnvFile: string;
  tlsProbe?: MetaConnectionServiceDeps['tlsProbe'];
  whois?: ConstructorParameters<typeof MetaIpRangeService>[0]['whois'];
}

/** Builds the WhatsApp (Meta) module (ADR-51..58). Wiring into the application context is done in app-context.ts. */
export function createMetaModule(d: MetaModuleDeps): MetaModule {
  const sipProfile = new MetaSipProfile({ store: d.store, vault: d.vault, audit: d.audit, now: d.now, runtimeEnvFile: d.runtimeEnvFile });
  const ipRanges = new MetaIpRangeService({ store: d.store, audit: d.audit, now: d.now, ...(d.whois ? { whois: d.whois } : {}) });
  const connections = new MetaConnectionService({
    store: d.store,
    vault: d.vault,
    audit: d.audit,
    jobs: d.jobs,
    sip: d.sip,
    tenancy: d.tenancy,
    apps: d.apps,
    sipProfile,
    ipRanges,
    bus: d.bus,
    ari: d.ari,
    now: d.now,
    log: d.log,
    ...(d.transport ? { transport: d.transport } : {}),
    ...(d.tlsProbe ? { tlsProbe: d.tlsProbe } : {}),
  });
  const permissions = new MetaPermissionService({ store: d.store, audit: d.audit, bus: d.bus, connections, now: d.now, log: d.log });
  const calls = new MetaCallService({ store: d.store, audit: d.audit, connections, permissions, runtime: d.runtime, optOut: d.optOut, now: d.now, log: d.log, bus: d.bus, outboundAllowed: (u, dest) => d.tenancy.outboundCallAllowed(u, dest), tenantUsable: async (appId, tenantId) => { const app = await d.apps.get(appId); await d.tenancy.usableTenant(app, tenantId); return true; } });
  const webhooks = new MetaWebhookService({ store: d.store, vault: d.vault, audit: d.audit, connections, permissions, calls, now: d.now, log: d.log });
  return { sipProfile, ipRanges, connections, permissions, webhooks, calls };
}
