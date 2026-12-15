import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { AgentClient } from './agent/agent-client';
import { ApplicationService } from './apps/application.service';
import { BindingService } from './apps/binding'; // Phase 11
import { AppProfileService } from './apps/profiles.service'; // Phase 11
import { createMetaModule, type MetaModule } from './integrations/meta'; // Phase 11
import { CallRequestService } from './apps/call-requests.service';
import type { EventsOptions } from './apps/contracts';
import { PolicyService } from './apps/policy.service';
import { ProvisioningApplier } from './apps/provisioning-apply';
import { TokenBucketLimiter } from './apps/rate-limit';
import type { SafePostOptions } from './apps/safe-https';
import { TenancyService } from './apps/tenancy.service';
import { UsageService } from './apps/usage.service';
import { WebhookService } from './apps/webhook.service';
import { createBillingModule, type BillingModule } from './billing';
import { createOpsModule, type OpsModule, type S3Transport, type HttpsGetFn } from './ops';
import { OwnerAuthService, type Mailer } from './auth/owner-auth.service';
import { SmtpOtpMailer } from './auth/otp-mailer';
import { createPhase15, type Phase15Module, type Phase15Options } from './phase15';
import { DeviceService } from './rtc/device.service';
import { IceService, type IceServiceOptions } from './rtc/ice.service';
import { PushService, type PushServiceOptions } from './rtc/push/push.service';
import { RingService } from './rtc/ring.service';
import type { AppConfig } from './config';
import { MongoStore, type Store } from './database/mongo';
import type { DnsTransport, ResolverSpec } from './domains/dns-check';
import { DomainService } from './domains/domain.service';
import { createEventsModule, type EventsModule } from './events';
import { JobService } from './jobs/job.service';
import { createAiModule, type AiModuleImpl } from './ai/ai.module';
import type { AiModuleOptions } from './ai/contracts';
import { createVoiceModule, type VoiceModule } from './voice/voice.module';
import { createMonitoringModule, type MonitoringModule } from './monitoring';
import { createNetworkModule, type NetworkDeps, type NetworkModule } from './network';
import { createBizenlyIntegration, type BizenlyIntegration } from './bizenly'; // 0.9.0 Bizenly deep integration
import { publishSipEndpointChanges } from './bizenly/sip-endpoint-feed';
import { createBizenlyScheduler, type BizenlyScheduler } from './bizenly/scheduler';
import { whatsappChangeHook } from './bizenly/whatsapp-events';
import type { AlertMailer } from './notify/mailer';
import { AuditLog } from './security/audit-log';
import { LoginThrottle } from './security/login-throttle';
import { WsTicketService } from './security/ws-ticket.service';
import { FraudGuardService } from './security/fraud/fraud-guard.service';
import { SpendWatcher, type SimulateFn } from './security/fraud/spend';
import { SipGuardService } from './security/sip-guard.service';
import { AppSuspensionService } from './security/app-suspension';
import { OrphanSweeper } from './security/orphan-sweeper';
import { CallRuntime, type CallRuntimeOptions } from './telephony/call-runtime';
import { CdrIngestor } from './telephony/cdr-ingest';
import type { RecordingEncryptionOptions } from './telephony/recording-encryption.service';
import { RecordingService, type RecordingServiceOptions } from './telephony/recording.service';
import { SipService } from './telephony/sip.service';
import { SecretVault, deriveKey, loadKeyringFile, parseKeyring, generateKeyringJson, type MasterKeyring } from './security/secret-vault';

/** Everything the HTTP layer and the CLI need, built once per process. */
export interface AppContext {
  config: AppConfig;
  store: Store;
  keyring: MasterKeyring;
  vault: SecretVault;
  audit: AuditLog;
  throttle: LoginThrottle;
  auth: OwnerAuthService;
  domains: DomainService;
  jobs: JobService;
  apps: ApplicationService;
  webhooks: WebhookService;
  sip: SipService;
  calls: CallRuntime;
  recordings: RecordingService;
  cdr: CdrIngestor;
  /** Phase 8: outbox, delivery worker and WebSocket stream. */
  events: EventsModule;
  tenancy: TenancyService;
  policies: PolicyService;
  usage: UsageService;
  callRequests: CallRequestService;
  provisioning: ProvisioningApplier;
  /** Phase 9: WebRTC media (TURN credentials, WSS), push delivery, devices and ring sessions. */
  rtc: IceService;
  push: PushService;
  devices: DeviceService;
  ring: RingService;
  /** Phase 10: IVR flows, prompts, DID routes and the voice orchestrator. */
  voice: VoiceModule;
  /** Phase 10: AI providers, agents, call modes, transcripts and budgets. */
  ai: AiModuleImpl;
  /** Phase 12: metrics, alerts and SMTP; usage rating, ledger and usage statements. */
  monitoring: MonitoringModule;
  billing: BillingModule;
  ops: OpsModule;
  /** Phase 13 (Builder A): WebSocket tickets, SIP fraud guard, SIP bans, application suspension, orphan endpoints. */
  wsTickets: WsTicketService;
  fraud: FraudGuardService;
  spendWatcher: SpendWatcher;
  sipGuard: SipGuardService;
  suspension: AppSuspensionService;
  orphans: OrphanSweeper;
  /** Phase 11: Bizenly/WAapi profiles, token binding and the WhatsApp (Meta) calling module. */
  profiles: AppProfileService;
  binding: BindingService;
  meta: MetaModule;
  /** Phase 15: setup wizard, server and SSH, email OTP, WebAuthn, alerts, configuration and diagnostics centers, supervision. */
  p15: Phase15Module;
  /** Phase 5: network discovery, CIDR planner, staged changes, firewall, admin access, VPN, hardware, RouterOS and downloads. */
  network: NetworkModule;
  /** 0.9.0: Bizenly deep integration services (bizenly/index.ts). */
  bz: BizenlyIntegration;
  /** 0.9.0: the integration's periodic work (release, quarantine, health, capacity, sync); started by main.ts. */
  bzScheduler: BizenlyScheduler;
  now: () => Date;
}

/**
 * Email delivery before SMTP is configured. It is never reached in normal operation because the
 * email OTP factor is activated only after SMTP is verified; until then the console token is used.
 */
export class SmtpNotConfiguredMailer implements Mailer {
  async sendOtp(): Promise<void> {
    throw new Error('SMTP is not configured');
  }
}

/** Opens the configured database. `admin` selects the schema-owner connection (installer only). */
export async function openStore(config: AppConfig, opts: { admin?: boolean } = {}): Promise<Store> {
  if (config.BETAZEN_DEV_MONGODB) {
    // Development-only path, refused in production by loadConfig().
    const { openDevMongo } = await import('./database/dev-mongo');
    return openDevMongo();
  }
  const uri = opts.admin ? (config.MONGODB_ADMIN_URI ?? config.MONGODB_URI) : config.MONGODB_URI;
  return MongoStore.connect(uri!);
}

async function loadKeyring(config: AppConfig): Promise<MasterKeyring> {
  if (config.NODE_ENV !== 'production' && !existsSync(config.BETAZEN_MASTER_KEY_FILE)) {
    // Local development without an installed server: ephemeral keyring, never persisted.
    return parseKeyring(generateKeyringJson());
  }
  return loadKeyringFile(config.BETAZEN_MASTER_KEY_FILE);
}

export interface AppContextOptions {
  store?: Store;
  admin?: boolean;
  keyring?: MasterKeyring;
  mailer?: Mailer;
  now?: () => Date;
  /** Tests: DNS transport/resolvers and interface IPs for the domain checks. */
  dns?: { transport?: DnsTransport; resolvers?: readonly ResolverSpec[]; interfaceIps?: () => string[] };
  /** Tests: agent socket path override. */
  agentSocket?: string;
  /** Tests: call runtime timing and recording-service overrides. */
  callRuntime?: CallRuntimeOptions;
  recordings?: Omit<RecordingServiceOptions, 'encryption'> & { encryption?: Partial<RecordingEncryptionOptions> };
  /** Tests: allow loopback webhook receivers with a private CA. */
  webhookTesting?: SafePostOptions['testing'];
  /** Tests: event worker timing (retry backoff, polling) and stream limits. */
  events?: EventsOptions;
  /** Tests: automatic apply timing. */
  provisioning?: { debounceMs?: number; retryMs?: number; maxRetries?: number };
  /** Tests: WebRTC probe targets and push provider endpoints. */
  rtc?: IceServiceOptions;
  push?: PushServiceOptions;
  /** Phase 10 tests: prompt directory, AI provider origins and media/jobs timing. */
  voice?: { promptsDir?: string };
  ai?: AiModuleOptions;
  /** Phase 11 tests: Graph transport, TLS probe and whois for the WhatsApp module. */
  meta?: { transport?: import('./integrations/meta/graph-client').MetaHttpTransport; tlsProbe?: (host: string, port: number) => Promise<{ ok: boolean; detail: string }>; whois?: (query: string) => Promise<string> };
  /** Tests: Phase 12 overrides. */
  /** Tests: Phase 15 overrides. */
  phase15?: Phase15Options;
  /** Tests: Phase 5 overrides (status directory, NAT probe, reconcile timing, infra options). */
  phase5?: { opsStatusDir?: string; network?: NetworkDeps['options'] };
  phase12?: { alertMailer?: AlertMailer; procRoot?: string; metricsPort?: number; s3?: S3Transport; httpsGet?: HttpsGetFn; opsStatusDir?: string; backupsDir?: string; releaseKeyFile?: string };
}

export async function createAppContext(config: AppConfig, opts: AppContextOptions = {}): Promise<AppContext> {
  const now = opts.now ?? (() => new Date());
  const store = opts.store ?? (await openStore(config, { admin: opts.admin }));
  const keyring = opts.keyring ?? (await loadKeyring(config));
  const vault = new SecretVault(store, keyring);
  const audit = new AuditLog(store, now);
  const throttle = new LoginThrottle(store, now);
  const otpMailer = new SmtpOtpMailer(now);
  const auth = new OwnerAuthService(
    store,
    vault,
    audit,
    throttle,
    opts.mailer ?? otpMailer,
    { otpHmacKey: deriveKey(keyring, 'email-otp-hmac'), recoveryHmacKey: deriveKey(keyring, 'recovery-code-hmac') },
    now,
  );
  const domains = new DomainService(store, audit, now, opts.dns?.transport, { resolvers: opts.dns?.resolvers, interfaceIps: opts.dns?.interfaceIps });
  const jobs = new JobService(store, audit, new AgentClient(opts.agentSocket ?? config.BETAZEN_AGENT_SOCKET), now);
  const apps = new ApplicationService(store, audit, deriveKey(keyring, 'app-credential-hmac'), now);
  const webhooks = new WebhookService(store, vault, audit, apps, now, opts.webhookTesting);
  const sip = new SipService(store, vault, audit, jobs, now, config.BETAZEN_RUNTIME_ENV_FILE);
  const calls: { runtime?: CallRuntime } = {};
  const recordings = new RecordingService(store, audit, deriveKey(keyring, 'recording-playback'), now, () => calls.runtime?.ari() ?? null, {
    ...opts.recordings,
    encryption: {
      keyring,
      dir: config.BETAZEN_RECORDINGS_DIR,
      enabled: config.BETAZEN_RECORDING_ENCRYPTION === 'on',
      holdFile: join(opts.phase12?.opsStatusDir ?? config.BETAZEN_OPS_STATUS_DIR, 'recordings.hold'),
      log: (level, msg) => console.error(`[recordings] ${level}: ${msg}`),
      ...opts.recordings?.encryption,
    },
  });
  calls.runtime = new CallRuntime(store, audit, recordings, now, config.BETAZEN_RUNTIME_ENV_FILE, {
    nodeId: config.BETAZEN_NODE_ID,
    log: (level, msg) => (level === 'info' ? undefined : console.error(`[call-runtime] ${level}: ${msg}`)),
    ...opts.callRuntime,
  });
  const cdr = new CdrIngestor(store, config.BETAZEN_CDR_FILE, now, (level, msg) => (level === 'info' ? undefined : console.error(`[cdr] ${level}: ${msg}`)));
  registerJobHooks(store, jobs, now);
  jobs.onSuccess('asterisk.apply', (job) => sip.onApplySucceeded(job));
  jobs.onFailure('asterisk.apply', (job, error) => sip.onApplyFailed(job, error));

  // Phase 8, in dependency order: usage -> events -> policies -> tenancy -> call requests -> provisioning.
  const warn = (level: 'warn' | 'error', msg: string) => console.error(`[api] ${level}: ${msg}`);
  const usage = new UsageService(store, now, warn);
  const events = createEventsModule({
    store,
    vault,
    audit,
    apps,
    webhooks,
    usage,
    now,
    nodeId: config.BETAZEN_NODE_ID,
    options: { ...(opts.webhookTesting ? { testing: opts.webhookTesting } : {}), ...opts.events },
  });
  const policies = new PolicyService(store, audit, now);
  const tenancy = new TenancyService(store, audit, sip, policies, domains, now);
  const runtime = calls.runtime;
  const callRequests = new CallRequestService(store, audit, tenancy, policies, usage, events.bus, () => runtime, new TokenBucketLimiter(() => now().getTime()), now, warn);
  const provisioning = new ProvisioningApplier({
    store,
    audit,
    now,
    apply: (actorId, meta) => sip.apply(actorId, meta),
    pending: () => tenancy.pendingCount(),
    log: warn,
    ...opts.provisioning,
  });
  tenancy.useProvisioning(provisioning);
  // Phase 9: rtc -> push -> devices -> ring -> runtime hook.
  const rtc = new IceService({ store, audit, jobs, now, runtimeEnvFile: config.BETAZEN_RUNTIME_ENV_FILE }, opts.rtc);
  rtc.registerJobHooks(jobs);
  const push = new PushService({ store, vault, audit, now }, opts.push);
  policies.usePush(push);
  const devices = new DeviceService({ store, vault, audit, keyring, tenancy, policies, now });
  const ring = new RingService({ store, audit, now, tenancy, policies, devices, rtc, push, runtime: () => runtime, log: warn });
  tenancy.useRtc({ rtc, devices, push });
  // Phase 10: voice control and the AI module (the orchestrator is built first because the AI modes call back into it).
  const voice = createVoiceModule({ store, audit, now, promptsDir: opts.voice?.promptsDir ?? config.BETAZEN_PROMPTS_DIR, sip, runtime, vault, toolTesting: opts.webhookTesting, log: warn });
  const ai = createAiModule({ store, vault, audit, now, runtime, voiceHost: voice.host, prompts: voice.prompts, orchestrator: voice.orchestrator, bus: events.bus, options: opts.ai, transcriptKey: deriveKey(keyring, 'ai-transcripts'), recordings });
  voice.useAi(ai);
  callRequests.useAiOutbound(ai.outboundHook);
  runtime.attach({ sink: events.router, ownership: tenancy, ring, voice: voice.orchestrator });
  runtime.attachDidPolicy(voice.didRoutes); // WP2 (ADR-95): DID business hours and fallback
  // Also runs when a successful apply is only discovered later (reconciliation), so voice accounts become active either way.
  sip.addApplyListener((job) => tenancy.onApplySucceeded(job));
  // Phase 12: billing first (no dependencies on the others), then monitoring, which reads everything through the database.
  const ops = createOpsModule({ store, audit, vault, keyring, jobs, calls: runtime, recordings, config, now, log: (level, msg) => console.error(`[ops] ${level}: ${msg}`), opsStatusDir: opts.phase12?.opsStatusDir ?? config.BETAZEN_OPS_STATUS_DIR, backupsDir: opts.phase12?.backupsDir ?? config.BETAZEN_BACKUPS_DIR, releaseKeyFile: opts.phase12?.releaseKeyFile ?? config.BETAZEN_RELEASE_KEY_FILE, s3: opts.phase12?.s3, httpsGet: opts.phase12?.httpsGet });
  runtime.attach({ optOut: ops.compliance });
  // Phase 11: profiles and binding (B), then the WhatsApp module (A) with its call-runtime hook.
  const profiles = new AppProfileService({ store, audit, now });
  tenancy.useProfiles(profiles);
  const binding = new BindingService({ store, audit, tenancy, profiles, now });
  events.useBindingFilter((auth) => binding.streamFilter(auth));
  const meta = createMetaModule({
    store,
    vault,
    audit,
    jobs,
    sip,
    tenancy,
    apps,
    bus: events.bus,
    ari: () => runtime.ari(),
    runtime: () => runtime,
    optOut: () => ops.compliance,
    runtimeEnvFile: config.BETAZEN_RUNTIME_ENV_FILE,
    now,
    log: warn,
    ...(opts.meta ?? {}),
  });
  sip.useTlsHost(() => meta.sipProfile.tlsHost()); // WP2 (ADR-96)
  sip.useMeta(meta.sipProfile);
  runtime.attach({ meta: meta.calls });
  meta.calls.follow();
  sip.addApplyListener(() => meta.connections.onApplied());
  void meta.connections.refreshTrunkNames().catch(() => undefined);
  // 0.9.0: Bizenly deep integration (no side effects at construction; sweepers are started by their builders).
  const bz = createBizenlyIntegration({ store, audit, bus: events.bus, tenancy, sip, apps, policies, profiles, binding, didRoutes: voice.didRoutes, webhooks, usage, metaConnections: meta.connections, runtime: () => runtime, now, log: warn });
  // 0.9.0 (D7): workstation channel and AI/translation session limits on the live call paths (no row = not limited).
  meta.connections.useChangeHook(whatsappChangeHook({ store, emitter: bz.emitter, log: (_l, m) => warn('warn', m) }));
  runtime.setCapacityGate(bz.capacityGate);
  callRequests.setCapacityGate(bz.capacityGate);
  ai.setCapacityGate(bz.capacityGate);
  tenancy.useDidOwner(bz.didLifecycle);
  tenancy.useEndpointChangeHook((app, tenantId) => (app.kind === 'bizenly' ? publishSipEndpointChanges(bz.deps, app._id, tenantId) : Promise.resolve(0)));
  events.router.useDidOutcomes((o) => bz.didHealth.recordCallOutcome?.(o));
  callRequests.useOptOut(ops.compliance);
  const billing = createBillingModule({ store, audit, keyring, now, log: warn });
  // 0.9.0 spec 32: an owner adjustment on the price side of an application is announced to it (cost-side adjustments are internal).
  billing.ledger.useAdjustedPublisher(async (e) => {
    if (e.side !== 'price' || !e.app_id) return;
    await events.bus.publish({ appId: e.app_id, tenantId: null, type: 'billing.adjusted', data: { entryId: e._id, period: e.period, currency: e.currency, amountMicros: e.amount_micros }, dedupeKey: `billing.adjusted:${e._id}` });
  });
  // Phase 13 (Builder B): gauges whose source lives in another module; `hardeningHooks.wsAuth` is attached where the WebSocket ticket service is built.
  const hardeningHooks: NonNullable<Parameters<typeof createMonitoringModule>[0]['hardening']> = { aiCircuits: () => ai.circuits().length };
  const monitoring = createMonitoringModule({ store, audit, vault, config, calls: runtime, cdr, events, now, log: warn, mailer: opts.phase12?.alertMailer, procRoot: opts.phase12?.procRoot, metricsPort: opts.phase12?.metricsPort, hardening: hardeningHooks });
  // Phase 5: network, VPN, firewall, hardware and downloads (after ops: they share the ops status directory).
  const network = createNetworkModule({ store, vault, audit, jobs, keyring, config, domains, sip, now, log: warn, opsStatusDir: opts.phase5?.opsStatusDir ?? config.BETAZEN_OPS_STATUS_DIR, runtimeEnvFile: config.BETAZEN_RUNTIME_ENV_FILE, options: opts.phase5?.network });
  // Phase 15: the email OTP mailer needs the SMTP account that the monitoring module owns, so it is bound here.
  otpMailer.bind(monitoring.smtp);
  const p15 = createPhase15({ config, store, vault, keyring, audit, auth, jobs, domains, sip, calls: runtime, recordings, rtc, apps, events, monitoring, ops, ai, voice, devices, push, otpMailer, now, log: (level, msg) => console.error(`[p15] ${level}: ${msg}`), options: opts.phase15 });
  // Phase 13 (Builder A): WebSocket tickets, fraud guard, SIP bans, application suspension and the orphan sweeper.
  const wsTickets = new WsTicketService({ store, audit, now, wss: () => rtc.wss(), tenantUsable: (app, t) => tenancy.usableTenant(app, t) });
  hardeningHooks.wsAuth = () => wsTickets.counters();
  tenancy.useTicketRevoker((f) => wsTickets.revokeFor(f));
  ring.useTickets(wsTickets);
  const fraud = new FraudGuardService({
    store,
    audit,
    now,
    hmacKey: deriveKey(keyring, 'billing-number-hmac'),
    simulate: (q) => billing.cards.simulate(q) as ReturnType<SimulateFn>,
    currency: async () => (await billing.settings()).defaultCurrency,
    log: (level, msg) => console.error(`[fraud] ${level}: ${msg}`),
  });
  runtime.attach({ fraud });
  const spendWatcher = new SpendWatcher({ store, audit, now, tracker: fraud.spend, simulate: (q) => billing.cards.simulate(q) as ReturnType<SimulateFn>, policy: () => fraud.policy(), overrides: () => fraud.overrides(), runtime, log: warn });
  const sipGuard = new SipGuardService({ store, audit, jobs, now, log: warn });
  sip.addApplyListener(async () => sipGuard.onApplied());
  const suspension = new AppSuspensionService({ store, audit, now, sip, tickets: wsTickets, runtime, provisioning, log: warn });
  apps.addStatusListener(suspension.onStatus);
  const orphans = new OrphanSweeper({ store, audit, now, sip, provisioning, log: warn });
  return { config, store, keyring, vault, audit, throttle, auth, domains, jobs, apps, webhooks, sip, calls: runtime, recordings, cdr, events, tenancy, policies, usage, callRequests, provisioning, rtc, push, devices, ring, voice, ai, monitoring, billing, ops, profiles, binding, meta, wsTickets, fraud, spendWatcher, sipGuard, suspension, orphans, p15, network, bz, bzScheduler: createBizenlyScheduler(bz), now };
}

/** What a successful job changes in the recorded state. */
function registerJobHooks(store: Store, jobs: JobService, now: () => Date) {
  const settings = store.col<{ _id: string; value: unknown; updated_at: Date; updated_by: string }>('server_settings');
  jobs.onSuccess('domains.activate', async (job) => {
    const p = job.params as { adminHost: string; apiHost: string | null; staging: boolean };
    await settings.updateOne(
      { _id: 'domains.active' },
      {
        $set: {
          value: { adminHost: p.adminHost, apiHost: p.apiHost, staging: p.staging, activatedAt: now().toISOString(), jobId: job._id },
          updated_at: now(),
          updated_by: job.requested_by,
        },
      },
      { upsert: true },
    );
  });
  jobs.onSuccess('domains.deactivate', async () => {
    await settings.deleteOne({ _id: 'domains.active' });
  });
}
