import type { AiModuleImpl } from './ai/ai.module';
import type { ApplicationService } from './apps/application.service';
import type { OwnerAuthService } from './auth/owner-auth.service';
import type { SmtpOtpMailer } from './auth/otp-mailer';
import { ConfigCenterService } from './config-center/config-center.service';
import { SecretOpsService } from './config-center/secret-ops.service';
import type { AppConfig } from './config';
import type { Store } from './database/mongo';
import { classifyListeners as classify } from './server/exposure';
import { DiagnosticsService } from './diagnostics/diagnostics.service';
import type { DiagnosticsOptions } from './diagnostics/catalog';
import type { DomainService } from './domains/domain.service';
import type { EventsModule } from './events';
import type { JobService } from './jobs/job.service';
import type { MonitoringModule } from './monitoring';
import { createAlertMailer } from './notify/mailer';
import type { OpsModule } from './ops';
import type { DeviceService } from './rtc/device.service';
import type { IceService } from './rtc/ice.service';
import type { PushService } from './rtc/push/push.service';
import type { AuditLog } from './security/audit-log';
import { createSecurityP15Module, type SecurityP15Module } from './security/p15-security';
import type { MasterKeyring, SecretVault } from './security/secret-vault';
import { createServerModule, type ServerModule } from './server';
import { SetupWizardService } from './setup/wizard.service';
import type { ProbeContext, WizardSources } from './setup/wizard-model';
import { ariStatus, diskUsage, hostFacts, managedServices, serviceStates, servedCertInfo, type ServiceState } from './system/system-info';
import { SupervisionService } from './telephony/supervision.service';
import type { CallRuntime } from './telephony/call-runtime';
import type { RecordingService } from './telephony/recording.service';
import type { SipService } from './telephony/sip.service';
import type { VoiceModule } from './voice/voice.module';
import { execFile } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

/**
 * Phase 15 composition (setup wizard, server and SSH management, email OTP, WebAuthn, security
 * alerts, configuration and diagnostics centers, supervision). app-context.ts holds one field, `p15`.
 */
export interface Phase15Options {
  opsDir?: string;
  procRoot?: string;
  sshdRoot?: string;
  diagnostics?: DiagnosticsOptions;
  webauthn?: { rpIdOverride?: string; originOverride?: string };
  alertsIntervalMs?: number;
  supervision?: { dialTimeoutSec?: number };
}

export interface Phase15Deps {
  config: AppConfig;
  store: Store;
  vault: SecretVault;
  keyring: MasterKeyring;
  audit: AuditLog;
  auth: OwnerAuthService;
  jobs: JobService;
  domains: DomainService;
  sip: SipService;
  calls: CallRuntime;
  recordings: RecordingService;
  rtc: IceService;
  apps: ApplicationService;
  events: EventsModule;
  monitoring: MonitoringModule;
  ops: OpsModule;
  ai: AiModuleImpl;
  voice: VoiceModule;
  devices: DeviceService;
  push: PushService;
  otpMailer: SmtpOtpMailer;
  now: () => Date;
  log: (level: 'info' | 'warn' | 'error', msg: string) => void;
  options?: Phase15Options;
}

export interface Phase15Module {
  setup: SetupWizardService;
  server: ServerModule;
  security: SecurityP15Module;
  config: ConfigCenterService;
  secretOps: SecretOpsService;
  diagnostics: DiagnosticsService;
  supervision: SupervisionService;
  start(): void;
  stop(): Promise<void>;
}

export const RELEASE_VERSION = '0.8.2';

async function timedatectlNtp(): Promise<boolean | null> {
  try {
    const { stdout } = await execFileP('timedatectl', ['show', '-p', 'NTPSynchronized', '--value'], { timeout: 3000 });
    const v = stdout.trim();
    return v === 'yes' ? true : v === 'no' ? false : null;
  } catch {
    return null;
  }
}

export function createPhase15(d: Phase15Deps): Phase15Module {
  const opsDir = d.options?.opsDir ?? d.config.BETAZEN_OPS_STATUS_DIR;
  const nodeId = d.config.BETAZEN_NODE_ID;
  const activeCalls = async () => (await d.calls.status().catch(() => ({ activeCalls: 0 }))).activeCalls;
  const activeAdminHost = async (): Promise<string | null> => {
    const s = await d.store.col<{ _id: string; value: { adminHost?: string; staging?: boolean } }>('server_settings').findOne({ _id: 'domains.active' });
    return s?.value && s.value.staging === false && typeof s.value.adminHost === 'string' ? s.value.adminHost : null;
  };

  const server = createServerModule({
    store: d.store,
    audit: d.audit,
    jobs: d.jobs,
    nodeId,
    opsDir,
    runtimeEnvFile: d.config.BETAZEN_RUNTIME_ENV_FILE,
    now: d.now,
    activeCalls,
    serverAddress: async () => (await d.domains.publicIpv4().catch(() => null))?.effective ?? null,
    procRoot: d.options?.procRoot,
    sshdRoot: d.options?.sshdRoot,
    log: d.log,
  });

  const security = createSecurityP15Module({
    store: d.store,
    audit: d.audit,
    auth: d.auth,
    keyring: d.keyring,
    otpMailer: d.otpMailer,
    smtp: d.monitoring.smtp,
    alertMailer: createAlertMailer(d.monitoring.smtp, d.now),
    now: d.now,
    activeAdminHost,
    alertsIntervalMs: d.options?.alertsIntervalMs,
    webauthn: d.options?.webauthn,
    log: (level, msg) => d.log(level, msg),
  });

  const config = new ConfigCenterService({ store: d.store, audit: d.audit, jobs: d.jobs, sip: d.sip, ops: d.ops, rtc: d.rtc, calls: d.calls, opsDir, now: d.now, log: (l, m) => d.log(l, m) });
  const secretOps = new SecretOpsService({ audit: d.audit, jobs: d.jobs, vault: d.vault, keyring: d.keyring, keyFile: d.config.BETAZEN_MASTER_KEY_FILE, reloadCallCredentials: () => d.calls.reloadCredentials(), recordings: d.recordings.encryption, now: d.now, log: (l, m) => d.log(l, m) });

  const diagnostics = new DiagnosticsService({
    appConfig: d.config,
    store: d.store,
    audit: d.audit,
    auth: d.auth,
    now: d.now,
    log: (l, m) => d.log(l, m),
    domains: d.domains as never,
    sip: d.sip,
    calls: d.calls,
    rtc: d.rtc,
    ops: d.ops,
    discovery: server.discovery,
    ssh: { status: () => server.ssh.view() },
    classifyListeners: classify as never,
    emailOtp: security.emailOtp,
    webauthn: security.webauthn,
    config,
    options: d.options?.diagnostics,
  });

  const supervision = new SupervisionService({ store: d.store, audit: d.audit, runtime: d.calls, now: d.now, nodeId, log: (l, m) => d.log(l, m), dialTimeoutSec: d.options?.supervision?.dialTimeoutSec });
  d.calls.attachSupervision(supervision);

  const sources: WizardSources = {
    emailOtp: () => security.emailOtp.summary(),
    securityKeys: () => security.webauthn.count(),
    latestDiagnostics: () => diagnostics.latestSummary(),
    driftSummary: () => config.driftSummary(),
  };

  const makeContext = (): ProbeContext => ({
    now: d.now,
    store: d.store,
    nodeId,
    snapshot: async () => {
      const s = await server.discovery.snapshot();
      return s ? { at: s.at, data: s.data } : null;
    },
    hostFacts,
    disk: diskUsage,
    serviceStates: (names) => serviceStates(names) as Promise<Record<string, ServiceState>>,
    managedServices: () => managedServices(d.config),
    ntpSynchronized: timedatectlNtp,
    ari: () => ariStatus(d.config.BETAZEN_RUNTIME_ENV_FILE),
    servedCert: (host) => servedCertInfo(host, d.now()),
    domains: async () => {
      const o = await d.domains.overview();
      return { baseDomain: o.baseDomain, hosts: o.hosts.map((h) => ({ role: h.role, fqdn: h.fqdn, enabled: h.enabled, dnsStatus: h.dnsStatus })) };
    },
    publicIp: async () => {
      const p = await d.domains.publicIpv4();
      return { effective: p.effective, detected: p.detected };
    },
    interfaceIps: () =>
      Object.values(networkInterfaces())
        .flatMap((l) => l ?? [])
        .filter((a) => a.family === 'IPv4')
        .map((a) => a.address),
    runtime: async () => {
      const s = await d.calls.status();
      return { configured: s.configured, connected: s.connected, lastError: s.lastError };
    },
    liveEndpoints: () => d.sip.liveStatus(),
    owner: () => d.auth.ownerProfile(),
    recoveryCodes: (id) => d.auth.remainingRecoveryCodes(id),
    sshEffective: async () => {
      const v = await server.ssh.view();
      return { passwordAuthentication: v.effective.passwordAuthentication, permitRootLogin: v.effective.permitRootLogin, source: v.source };
    },
    // Collections of modules that are not part of COLLECTIONS yet (other phases) are reached with the raw handle.
    hasCollection: async (name) => (await d.store.db.listCollections({ name }, { nameOnly: true }).toArray()).length > 0,
    countCollection: (name, filter) => d.store.db.collection(name).countDocuments(filter ?? {}),
    sources,
    stepStatuses: {},
  });

  const setup = new SetupWizardService({ store: d.store, audit: d.audit, nodeId, version: RELEASE_VERSION, now: d.now, makeContext, sources, log: (l, m) => d.log(l, m) });

  let started = false;
  let driftTimer: NodeJS.Timeout | null = null;
  return {
    setup,
    server,
    security,
    config,
    secretOps,
    diagnostics,
    supervision,
    start() {
      if (started) return;
      started = true;
      security.start();
      // The hourly root timer rewrites drift.json; read it in so tampering between owner scans is audited and alerted.
      const ingest = () => void config.driftSvc.ingest().catch((e) => d.log('warn', `drift ingest failed: ${String(e)}`));
      driftTimer = setInterval(ingest, 5 * 60_000);
      driftTimer.unref();
      setTimeout(ingest, 20_000).unref();
      void d.store
        .col<{ _id: string; value: unknown }>('server_settings')
        .findOne({ _id: 'node.id' })
        .then((s) => {
          if (s && typeof s.value === 'string' && s.value !== nodeId) d.log('error', `BETAZEN_NODE_ID (${nodeId}) does not match the node id recorded in the database (${s.value}); the diagnostics test storage.node_id fails until they match`);
        })
        .catch(() => undefined);
    },
    async stop() {
      if (driftTimer) clearInterval(driftTimer);
      await security.stop().catch(() => undefined);
    },
  };
}

