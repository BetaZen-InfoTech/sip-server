import type { Store } from '../database/mongo';

/**
 * Diagnostics Center model (OPS-04, ADR-81). Tests run inside the API process with loopback targets,
 * fixed public hosts and the latest privileged snapshots; they never take a URL or host from the owner.
 */

export type DiagCategory = 'network' | 'dns' | 'certificate' | 'sip' | 'media' | 'api' | 'storage' | 'security';
export type DiagStatus = 'pass' | 'warn' | 'fail' | 'skipped' | 'blocked';
export const DIAG_CATEGORIES: readonly DiagCategory[] = ['network', 'dns', 'certificate', 'sip', 'media', 'api', 'storage', 'security'];
export const DIAG_STATUSES: readonly DiagStatus[] = ['pass', 'warn', 'fail', 'skipped', 'blocked'];

export interface DiagFix {
  text: string;
  page: string | null;
  runbook: string | null;
}
export interface DiagOutcome {
  status: DiagStatus;
  evidence: string;
  fix?: DiagFix;
}
export interface DiagTestDef {
  id: string;
  category: DiagCategory;
  title: string;
  critical: boolean;
  explanation: string;
  run(c: DiagContext): Promise<DiagOutcome>;
}
export interface DiagResult extends DiagOutcome {
  id: string;
  category: DiagCategory;
  title: string;
  critical: boolean;
  explanation: string;
  durationMs: number;
}
export interface DiagnosticRunView {
  id: string;
  state: 'running' | 'finished' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  categories: DiagCategory[];
  summary: Record<DiagStatus, number>;
  criticalFailures: number;
  results: DiagResult[];
  nodeId: string;
  error?: string | null;
}

export interface DiagnosticsOptions {
  testTimeoutMs?: number;
  runTimeoutMs?: number;
  /** Tests: SIP OPTIONS target (default 127.0.0.1:5060). */
  sipTarget?: { host: string; port: number };
  /** Tests: loopback API bases (default http://127.0.0.1:3001, :3000 and https://127.0.0.1). */
  httpBase?: { admin: string; public: string; nginx: string };
  /** Tests: host name used for the system resolver check (default acme-v02.api.letsencrypt.org). */
  resolverName?: string;
  /** Tests: outbound TLS probe target (default acme-v02.api.letsencrypt.org:443). */
  outboundProbe?: { host: string; port: number };
}

/** Subset of the privileged discovery snapshot that tests read (A's DiscoveryFile is a superset). */
export interface DiscoveryLite {
  disks: { mount: string; totalBytes: number; usedBytes: number; availBytes: number; inodesTotal: number | null; inodesFree: number | null }[];
  interfaces: { name: string; state: string; addresses: { family: 'inet' | 'inet6'; address: string; prefix: number; scope: string }[] }[];
  listening: { proto: 'tcp' | 'udp'; address: string; port: number; process: string | null; pid: number | null; user: string | null }[];
  time: { ntpSynchronized: boolean | null };
  services: { unit: string; active: string; sub: string; enabled: string | null }[];
  rebootRequired: boolean;
  pendingUpdates: number | null;
  firewall: { active: boolean | null; defaultIncoming: string | null };
}

export interface DiagContext {
  now: () => Date;
  nodeId: string;
  configNodeId: string;
  store: Store;
  opts: DiagnosticsOptions;
  runtimeEnvFile: string;
  adminHost(): Promise<string | null>;
  apiHost(): Promise<string | null>;
  hosts(): Promise<{ role: string; fqdn: string | null; enabled: boolean; dnsStatus: string; problems: string[] }[]>;
  publicIpv4(): Promise<string | null>;
  turnTlsHost(): Promise<string | null>;
  callRuntime(): Promise<{ configured: boolean; connected: boolean; lastError: string | null; activeCalls: number }>;
  sipPending(): Promise<boolean>;
  sipLive(): Promise<{ reachable: boolean; error?: string; endpoints: { resource: string; state: string }[] }>;
  rtc(): Promise<{
    installed: boolean;
    enabled: boolean;
    turnTls: boolean;
    probes: Record<'stun' | 'turnAllocate' | 'asteriskWs' | 'nginxWss', { ok: boolean | null; detail: string }>;
  }>;
  rtcProbe(): Promise<void>;
  firewall(): Promise<{ at?: string; active?: boolean; defaultIncoming?: string | null; sipRules?: number } | null>;
  discovery(): Promise<{ at: string; data: DiscoveryLite } | null>;
  ssh(): Promise<{ passwordAuthentication: string; permitRootLogin: string; at: string | null } | null>;
  classify(l: DiscoveryLite['listening'], c: { trunks: number; endpoints: number; turnEnabled: boolean; wireguard: boolean; rtpRange: [number, number] }): { port: number; proto: string; address: string; process: string | null; expected: boolean; note: string | null; exposure: string }[];
  emailOtp(): Promise<{ active: boolean; smtpConfigured: boolean; smtpVerifiedAt: string | null }>;
  keysCount(): Promise<number>;
  totpEnrolled(): Promise<boolean>;
  recoveryCodes(): Promise<number>;
  auditChain(): Promise<{ ok: boolean; checked: number; brokenAtId?: number }>;
  drift(): Promise<{ drifted: number; missing: number; scannedAt: string | null } | null>;
  serviceStates(names: string[]): Promise<Record<string, string>>;
  exec(cmd: string, args: string[]): Promise<string>;
  disk(path: string): Promise<{ totalBytes: number; freeBytes: number } | null>;
  counts(): Promise<{ trunks: number; endpoints: number }>;
}

export const SNAPSHOT_MAX_AGE_MS = 24 * 3_600_000;

import { apiTests } from './tests/api';
import { certTests } from './tests/cert';
import { dnsTests } from './tests/dns';
import { mediaTests } from './tests/media';
import { networkTests } from './tests/network';
import { securityTests } from './tests/security';
import { sipTests } from './tests/sip';
import { storageTests } from './tests/storage';

export const ALL_TESTS: readonly DiagTestDef[] = [...networkTests, ...dnsTests, ...certTests, ...sipTests, ...mediaTests, ...apiTests, ...storageTests, ...securityTests];

export function emptySummary(): Record<DiagStatus, number> {
  return { pass: 0, warn: 0, fail: 0, skipped: 0, blocked: 0 };
}
