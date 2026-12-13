import type { RequestMeta } from '../auth/owner-auth.service';
import type { Store } from '../database/mongo';
import type { DiscoveryFile } from '../server/ops-files';
import type { AriStatus, DiskUsage, ServiceState, TlsCertInfo } from '../system/system-info';

/**
 * Setup wizard model (SET-01, UI-05, ADR-75). The wizard stores the last probe result per step.
 * Status comes only from probes; owner attestations are listed separately and never make a
 * machine-checkable evidence item green.
 */
export type StepId =
  | 'server_readiness'
  | 'owner_enrollment'
  | 'public_network'
  | 'domain'
  | 'tls'
  | 'management_vpn'
  | 'hardware'
  | 'operator_vpn'
  | 'sip_runtime'
  | 'trunk_did'
  | 'applications'
  | 'ai_meta'
  | 'mobile'
  | 'production_gate';
export type StepStatus = 'not_configured' | 'awaiting_external' | 'validating' | 'ready' | 'degraded' | 'failed' | 'rolled_back' | 'deferred' | 'not_installed';
export type DiagStatus = 'pass' | 'warn' | 'fail' | 'skipped' | 'blocked';

export interface Evidence {
  id: string;
  label: string;
  ok: boolean | null;
  detail: string;
  source: 'check' | 'snapshot' | 'owner_attestation';
  at: string;
}
export interface ExternalAction {
  id: string;
  label: string;
  who: 'owner' | 'provider' | 'operator' | 'physical';
  attestable: boolean;
  attestedAt: string | null;
}
export interface StepFix {
  text: string;
  page: string | null;
  runbook: string | null;
}
export interface WizardStepView {
  id: StepId;
  number: number;
  title: string;
  purpose: string;
  ownerPhase: number;
  required: boolean;
  deferrable: boolean;
  status: StepStatus;
  summary: string;
  evidence: Evidence[];
  automatic: string[];
  external: ExternalAction[];
  fix: StepFix | null;
  links: { label: string; page: string }[];
  prerequisites: StepId[];
  blockedBy: StepId[];
  checkedAt: string | null;
  lastReadyAt: string | null;
  deferred: { at: string; reason: string } | null;
}
export interface WizardView {
  nodeId: string;
  startedAt: string | null;
  completedAt: string | null;
  currentStep: StepId | null;
  progress: { ready: number; total: number; required: number; requiredReady: number; deferred: number; notInstalled: number };
  productionReady: boolean;
  checkedAt: string | null;
  steps: WizardStepView[];
}
/** What a probe returns; the service adds catalog fields, attestations and persistence. */
export interface ProbeResult {
  status: Exclude<StepStatus, 'deferred'>;
  summary: string;
  evidence: Omit<Evidence, 'at'>[];
  fix: StepFix | null;
}
export type StepProbe = (ctx: ProbeContext) => Promise<ProbeResult>;

/** Data from the security, diagnostics and configuration services (narrow, so the wizard does not import their classes). */
export interface WizardSources {
  emailOtp(): Promise<{ active: boolean; smtpConfigured: boolean; smtpVerifiedAt: string | null }>;
  securityKeys(): Promise<number>;
  latestDiagnostics(): Promise<{ id: string; finishedAt: string | null; summary: Record<DiagStatus, number>; criticalFailures: number } | null>;
  driftSummary(): Promise<{ drifted: number; missing: number; scannedAt: string | null } | null>;
}

/** Everything a probe may look at. System facts are injected so tests never touch the host. */
export interface ProbeContext {
  now: () => Date;
  store: Store;
  nodeId: string;
  snapshot(): Promise<{ at: string; data: DiscoveryFile } | null>;
  hostFacts(): { os: string; cpuCount: number; memory: { totalBytes: number; freeBytes: number } };
  disk(path: string): Promise<DiskUsage | null>;
  serviceStates(names: readonly string[]): Promise<Record<string, ServiceState>>;
  managedServices(): string[];
  ntpSynchronized(): Promise<boolean | null>;
  ari(): Promise<AriStatus>;
  servedCert(host: string): Promise<TlsCertInfo>;
  domains(): Promise<{ baseDomain: string | null; hosts: { role: string; fqdn: string | null; enabled: boolean; dnsStatus: string }[] }>;
  publicIp(): Promise<{ effective: string | null; detected: string[] }>;
  interfaceIps(): string[];
  runtime(): Promise<{ configured: boolean; connected: boolean; lastError: string | null } | null>;
  liveEndpoints(): Promise<{ reachable: boolean; error?: string; endpoints: { resource: string; state: string }[] }>;
  owner(): Promise<{ id: string; email: string; totpEnrolledAt: Date | null } | null>;
  recoveryCodes(ownerId: string): Promise<number>;
  sshEffective(): Promise<{ passwordAuthentication: string; permitRootLogin: string; source: 'snapshot' | 'unprivileged' }>;
  /** Existing collection names that are not part of COLLECTIONS yet (other phases' modules). */
  hasCollection(name: string): Promise<boolean>;
  countCollection(name: string, filter?: Record<string, unknown>): Promise<number>;
  sources: WizardSources;
  /** Statuses of the other steps (for the production gate); filled in by the service. */
  stepStatuses: Partial<Record<StepId, StepStatus>>;
}

export interface StepDef {
  id: StepId;
  number: number;
  title: string;
  purpose: string;
  ownerPhase: number;
  required: boolean;
  deferrable: boolean;
  links: { label: string; page: string }[];
  prerequisites: StepId[];
  automatic: string[];
  external: { id: string; label: string; who: ExternalAction['who'] }[];
}

const L = (label: string, page: string) => ({ label, page });

/** The 14 steps of blueprint section 30. */
export const STEP_CATALOG: readonly StepDef[] = [
  {
    id: 'server_readiness', number: 1, title: 'Server readiness', purpose: 'The server meets the minimum for a production SIP controller: supported operating system, CPU, memory, disk, synchronised clock and core services running.',
    ownerPhase: 15, required: true, deferrable: false, links: [L('Server', '#/server')], prerequisites: [],
    automatic: ['Reads operating system, CPU, memory and disk', 'Checks time synchronisation and core services', 'Takes a privileged discovery snapshot on request'],
    external: [{ id: 'vps.console_access', label: "I can open my VPS provider's web console (the way back in if SSH ever fails)", who: 'owner' }],
  },
  {
    id: 'owner_enrollment', number: 2, title: 'Owner enrollment and MFA', purpose: 'The single owner account exists with an authenticator, recovery codes and email one-time codes for every new sign-in.',
    ownerPhase: 15, required: true, deferrable: false, links: [L('Security', '#/security'), L('Alerts and SMTP', '#/alerts')], prerequisites: [],
    automatic: ['Verifies the authenticator enrollment and the number of unused recovery codes', 'Checks that SMTP is verified and email OTP is active'],
    external: [{ id: 'smtp.account', label: 'I have an SMTP account (host, port, user, sender) for the email codes', who: 'owner' }],
  },
  {
    id: 'public_network', number: 3, title: 'Public network', purpose: 'The server has a public IPv4 address, a DNS name that points at it and reachable web ports.',
    ownerPhase: 15, required: true, deferrable: false, links: [L('Server', '#/server'), L('Domains and SSL', '#/domains')], prerequisites: ['server_readiness'],
    automatic: ['Detects the public IPv4 candidate and whether it is on an interface', 'Checks that a verified DNS name resolves to it', 'Treats a production certificate as proof that ports 80 and 443 are reachable'],
    external: [{ id: 'network.security_group', label: "My provider's firewall / security group allows 22, 80, 443 and the SIP ports I need", who: 'provider' }],
  },
  {
    id: 'domain', number: 4, title: 'Domain planner (DNS only)', purpose: 'The base domain and the hostnames of this installation resolve to the server without HTTP proxying.',
    ownerPhase: 5, required: true, deferrable: false, links: [L('Domains and SSL', '#/domains')], prerequisites: ['public_network'],
    automatic: ['Generates the DNS records to add', 'Checks every enabled hostname against public resolvers'],
    external: [{ id: 'dns.records_added', label: 'I added the A records at my DNS provider (grey cloud, no proxy)', who: 'owner' }],
  },
  {
    id: 'tls', number: 5, title: 'TLS certificates', purpose: 'The panel and API are served with a browser-trusted production certificate that renews automatically.',
    ownerPhase: 5, required: true, deferrable: false, links: [L('Domains and SSL', '#/domains')], prerequisites: ['domain'],
    automatic: ['Issues Let\'s Encrypt certificates over HTTP-01', 'Reads the certificate nginx really serves', 'Checks the renewal timer'],
    external: [],
  },
  {
    id: 'management_vpn', number: 6, title: 'Management VPN', purpose: 'Administrator access is restricted to a WireGuard VPN. Optional for the production gate, strongly recommended.',
    ownerPhase: 5, required: false, deferrable: true, links: [L('VPN', '#/vpn')], prerequisites: ['tls'],
    automatic: ['Generates WireGuard server and peer configuration files'],
    external: [{ id: 'vpn.client_installed', label: 'WireGuard is installed on my computer and the peer file is imported', who: 'owner' }],
  },
  {
    id: 'hardware', number: 7, title: 'Hardware connection', purpose: 'Operator ONT, MikroTik switch and router are cabled and configured according to the hardware guide.',
    ownerPhase: 5, required: false, deferrable: true, links: [L('Hardware', '#/hardware')], prerequisites: ['management_vpn'],
    automatic: ['Generates RouterOS scripts and VLAN plans (never applied automatically)'],
    external: [
      { id: 'hardware.cabled', label: 'The devices are cabled as shown in the hardware guide', who: 'physical' },
      { id: 'hardware.routeros_applied', label: 'I applied the generated RouterOS configuration on the devices', who: 'owner' },
    ],
  },
  {
    id: 'operator_vpn', number: 8, title: 'Operator VPN', purpose: 'The tunnel or private link to the telecom operator is up.',
    ownerPhase: 5, required: false, deferrable: true, links: [L('VPN', '#/vpn')], prerequisites: ['hardware'],
    automatic: ['Generates tunnel configuration from the operator data you enter'],
    external: [{ id: 'operator.handoff_received', label: 'The operator sent the hand-off data (tunnel endpoints, addresses, credentials)', who: 'operator' }],
  },
  {
    id: 'sip_runtime', number: 9, title: 'SIP runtime', purpose: 'Asterisk runs, the call runtime is connected and a configuration revision is applied.',
    ownerPhase: 6, required: true, deferrable: false, links: [L('SIP', '#/sip'), L('Calls', '#/calls')], prerequisites: ['server_readiness'],
    automatic: ['Generates, validates and applies Asterisk configuration with automatic restore on failure', 'Connects the call runtime over ARI'],
    external: [],
  },
  {
    id: 'trunk_did', number: 10, title: 'Trunk and DID', purpose: 'At least one operator trunk and one DID number are configured and the trunk answers.',
    ownerPhase: 6, required: true, deferrable: false, links: [L('SIP', '#/sip')], prerequisites: ['sip_runtime'],
    automatic: ['Renders the trunk and DID routing', 'Reads the trunk state from Asterisk'],
    external: [{ id: 'operator.activation', label: 'The operator activated the trunk and the DID for my server address', who: 'operator' }],
  },
  {
    id: 'applications', number: 11, title: 'Applications', purpose: 'At least one application is registered and receives signed webhooks.',
    ownerPhase: 8, required: false, deferrable: true, links: [L('Applications', '#/applications')], prerequisites: ['sip_runtime'],
    automatic: ['Issues scoped credentials and signs webhooks', 'Retries deliveries and keeps a delivery log'],
    external: [{ id: 'app.receiver_ready', label: "The application's webhook receiver is deployed", who: 'owner' }],
  },
  {
    id: 'ai_meta', number: 12, title: 'AI and Meta', purpose: 'AI providers have keys; the official Meta WhatsApp calling integration is configured when it is used.',
    ownerPhase: 10, required: false, deferrable: true, links: [L('AI providers', '#/ai-providers'), L('Meta', '#/whatsapp')], prerequisites: ['sip_runtime'],
    automatic: ['Stores provider keys encrypted and tests them with a real request'],
    external: [{ id: 'meta.approval', label: 'Meta approved WhatsApp Business Calling for my account', who: 'provider' }],
  },
  {
    id: 'mobile', number: 13, title: 'Mobile calling', purpose: 'Phones can register for incoming-call push and WebRTC.',
    ownerPhase: 9, required: false, deferrable: true, links: [L('WebRTC and mobile', '#/webrtc')], prerequisites: ['tls'],
    automatic: ['Issues TURN credentials and registers devices', 'Sends push through the configured provider'],
    external: [{ id: 'mobile.permissions', label: 'The mobile app has notification, microphone and full-screen call permissions on a real phone', who: 'owner' }],
  },
  {
    id: 'production_gate', number: 14, title: 'Production gate', purpose: 'Every required step is ready, diagnostics are clean, a fresh backup exists, SSH is hardened, email OTP is active and no configuration drift is open.',
    ownerPhase: 15, required: false, deferrable: false, links: [L('Diagnostics', '#/diagnostics'), L('Backups', '#/backups')], prerequisites: [],
    automatic: ['Combines the results of all required steps, diagnostics, backups, SSH, email OTP and drift'],
    external: [],
  },
];

export const STEP_IDS = STEP_CATALOG.map((s) => s.id);
export function stepDef(id: string): StepDef | undefined {
  return STEP_CATALOG.find((s) => s.id === id);
}

const probes = new Map<StepId, StepProbe>();
/** Later phases replace the default probe of their steps at merge time. */
export function registerStepProbe(id: StepId, probe: StepProbe): void {
  probes.set(id, probe);
}
export function getStepProbe(id: StepId): StepProbe | undefined {
  return probes.get(id);
}

export interface WizardServiceActor {
  actorId: string;
  meta: RequestMeta;
}
