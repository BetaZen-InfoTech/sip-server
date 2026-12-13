/** Phase 15 view types (mirror apps/api Phase 15 admin routes) and small helpers. Calls go through api() from api.ts. */
import { api, type Job } from './api';

export type StepStatus = 'not_configured' | 'awaiting_external' | 'validating' | 'ready' | 'degraded' | 'failed' | 'rolled_back' | 'deferred' | 'not_installed';
export type DriftState = 'in_sync' | 'drifted' | 'missing' | 'unmanaged_extra' | 'unknown_baseline' | 'unreadable';
export type DiagStatus = 'pass' | 'warn' | 'fail' | 'skipped' | 'blocked';
export type SupervisionMode = 'listen' | 'whisper' | 'barge';

// ------------------------------------------------------------------ setup wizard
export interface Evidence { id: string; label: string; ok: boolean | null; detail: string; source: 'check' | 'snapshot' | 'owner_attestation'; at: string }
export interface ExternalAction { id: string; label: string; who: 'owner' | 'provider' | 'operator' | 'physical'; attestable: boolean; attestedAt: string | null }
export interface StepFix { text: string; page: string | null; runbook: string | null }
export interface WizardStepView {
  id: string; number: number; title: string; purpose: string; ownerPhase: number;
  required: boolean; deferrable: boolean; status: StepStatus; summary: string;
  evidence: Evidence[]; automatic: string[]; external: ExternalAction[]; fix: StepFix | null;
  links: { label: string; page: string }[]; prerequisites: string[]; blockedBy: string[];
  checkedAt: string | null; lastReadyAt: string | null; deferred: { at: string; reason: string } | null;
  history?: { at: string; status: StepStatus }[];
}
export interface WizardView {
  nodeId: string; startedAt: string | null; completedAt: string | null; currentStep: string | null;
  progress: { ready: number; total: number; required: number; requiredReady: number; deferred: number; notInstalled: number };
  productionReady: boolean; checkedAt: string | null; steps: WizardStepView[];
}

// ------------------------------------------------------------------ server
export interface ServiceView { unit: string; label: string; state: string; enabled: boolean | null; version: string | null; actions: string[]; impact: string }
export interface ListenerView { proto: 'tcp' | 'udp'; address: string; port: number; process: string | null; exposure: 'loopback' | 'public' | 'private'; expected: boolean; note: string | null }
export interface ServerOverview {
  nodeId: string; generatedAt: string;
  host: { hostname: string; os: string; kernel: string; arch: string; cpuCount: number; cpuModel: string | null; loadAverage: number[]; uptimeSeconds: number; memory: { totalBytes: number; availableBytes: number }; swap: { totalBytes: number; freeBytes: number } | null };
  disks: { mount: string; fs: string | null; totalBytes: number; freeBytes: number; usedPercent: number; inodesFreePercent: number | null }[];
  time: { ntpSynchronized: boolean | null; ntpService: string | null; timezone: string | null; source: 'timedatectl' | 'snapshot' | 'unavailable' };
  services: ServiceView[]; listening: ListenerView[]; listeningSource: 'snapshot' | 'unprivileged';
  processes: { pid: number; name: string; rssBytes: number; cpuSeconds: number; user: string | null }[];
  versions: Record<string, string | null> | null; rebootRequired: boolean | null; pendingUpdates: number | null;
  snapshot: { at: string; ageSeconds: number; jobId: string | null } | null;
  reboot: { scheduledFor: string | null; jobId: string | null };
}
export interface UninstallPlan { command: string; dryRun: string; purge: string; removed: string[]; kept: string[]; warnings: string[]; latestBackup: { id: string; finishedAt: string; offsite: boolean } | null }

// ------------------------------------------------------------------ ssh
export interface SshKeyView { type: string; bits: number | null; fingerprint: string; comment: string; managed: boolean; hasOptions: boolean }
export interface SshUserView { user: string; uid: number; shell: string; passwordLocked: boolean | null; authorizedKeysFile: 'ok' | 'missing' | 'symlink' | 'unreadable'; keys: SshKeyView[] }
export interface SshAccessView {
  since: string; accepted: { at: string; user: string; method: string; ip: string; fingerprint: string | null }[];
  acceptedCount: Record<string, number>; failedCount: number; topFailedIps: { ip: string; count: number }[];
  fail2ban: { active: boolean; banned: number | null };
}
export interface SshRunView {
  id: string; kind: 'verify_login' | 'harden' | 'revert'; state: string; user: string; fingerprint: string | null;
  startedAt: string; expiresAt: string | null; appliedAt: string | null; deadlineAt: string | null;
  confirmedAt: string | null; rolledBackAt: string | null; evidence: { at: string; ip: string } | null; error: string | null; instructions: string[] | null;
}
export interface SshView {
  source: 'snapshot' | 'unprivileged'; at: string | null; ageSeconds: number | null;
  effective: { passwordAuthentication: string; permitRootLogin: string; pubkeyAuthentication: string | null; kbdInteractiveAuthentication: string | null; authenticationMethods: string | null; ports: number[] };
  dropins: { name: string; managed: boolean; sets: string[] }[];
  users: SshUserView[]; access: SshAccessView | null;
  hardening: { applied: boolean; activeRun: SshRunView | null; lastRun: SshRunView | null };
  recovery: { consoleInstructions: string[] };
}

// ------------------------------------------------------------------ security
export interface EmailOtpView {
  active: boolean; activatedAt: string | null;
  smtp: { configured: boolean; verifiedAt: string | null; changedSinceActivation: boolean };
  pendingActivation: { expiresAt: string } | null;
  lastFallback: { at: string; count: number } | null;
  blocked: { code: 'smtp_not_configured' | 'smtp_not_verified'; text: string; page: string } | null;
}
export interface SecurityAlertSettings { enabled: boolean; newLogin: boolean; failedMfa: boolean; configChange: boolean; to: string | null }
export interface SecurityAlertSettingsView extends SecurityAlertSettings { effectiveTo: string | null; smtpConfigured: boolean }
export interface SecurityAlertView { id: string; kind: string; state: string; subject: string; createdAt: string; sentAt: string | null; error: string | null }
export interface WebAuthnCredentialView { id: string; name: string; createdAt: string; lastUsedAt: string | null; transports: string[]; backupEligible: boolean | null; alg: number }
export interface WebAuthnStatus { available: boolean; blockedReason: string | null; rpId: string | null; origin: string | null; credentials: WebAuthnCredentialView[] }

// ------------------------------------------------------------------ configuration center
export interface ConfigSetView {
  id: string; title: string; description: string; source: 'generated' | 'installer' | 'mixed';
  files: { id: string; path: string; secret: boolean; drift: DriftState; scannedAt: string | null }[];
  appliedRevision: number | null; pendingChanges: boolean | null;
  actions: { validate: boolean; apply: boolean; rollback: boolean; page: string | null };
  lastChange: { at: string; actor: string; summary: string } | null;
}
export interface ValidateResult {
  ok: boolean; problems: string[]; preview: unknown;
  affectedServices: string[]; activeCalls: number | null; callImpact: string;
  helperCheck: { state: 'started'; jobId: string } | { state: 'unavailable'; reason: string } | null;
}
export interface VaultStatus { currentVersion: number; versions: number[]; staleSecrets: number; staleRecordings: number; neededVersions: number[]; lastRekey: { at: string; reencrypted: number; remaining: number } | null }
export interface ConfigHistoryEntry { at: string; kind: string; status: string; actor: string | null; revision: number | null; jobId: string | null; summary: string }
export interface ConfigSetDetail extends ConfigSetView { history: ConfigHistoryEntry[]; revisions: { revision: number; status: string; createdAt: string }[] }
export interface DiffView { from: string; to: string; files: { name: string; hunks: { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: { op: ' ' | '+' | '-'; text: string }[] }[]; truncated: boolean }[] }
export interface DriftFileView {
  id: string; path: string; exists: boolean; symlink: boolean; sha256: string | null; size: number | null; mode: string | null; owner: string | null; mtime: string | null; marker: boolean; secret: boolean;
  baseline: { sha256: string; source: string; at: string } | null; state: DriftState; extra?: { path: string; sha256: string }[]; preview?: { lines: string[]; truncated: boolean };
  setId: string; acceptedAt: string | null; acceptedBy: string | null; history: { at: string; state: DriftState }[];
}
export interface DriftView { scannedAt: string | null; ageSeconds: number | null; stale: boolean; counts: Record<DriftState, number>; files: DriftFileView[] }

// ------------------------------------------------------------------ diagnostics
export type DiagCategory = 'network' | 'dns' | 'certificate' | 'sip' | 'media' | 'api' | 'storage' | 'security';
export interface DiagCatalogItem { id: string; category: DiagCategory; title: string; critical: boolean; explanation: string }
export interface DiagResult extends DiagCatalogItem { status: DiagStatus; evidence: string; fix?: { text: string; page: string | null; runbook: string | null }; durationMs: number }
export interface DiagnosticRunView { id: string; state: 'running' | 'finished' | 'failed'; startedAt: string; finishedAt: string | null; categories: DiagCategory[]; summary: Record<DiagStatus, number>; criticalFailures: number; results: DiagResult[]; nodeId: string }

// ------------------------------------------------------------------ supervision
export interface SupervisionPolicy {
  enabled: boolean; allowedModes: SupervisionMode[]; supervisorEndpointIds: string[]; notice: 'none' | 'prompt'; noticePromptSha256: string | null; allowApplicationCalls: boolean;
  acknowledgement: { version: 'supervision-v1'; acceptedAt: string; acceptedBy: string } | null;
}
export interface SupervisionSessionView { id: string; callId: string; mode: SupervisionMode; state: 'dialing' | 'active' | 'ended' | 'failed'; supervisorEndpointId: string; targetLegId: string | null; noticePlayed: boolean; startedAt: string; answeredAt: string | null; endedAt: string | null; endReason: string | null }

/** The text the owner acknowledges before supervision can be enabled (version supervision-v1). */
export const SUPERVISION_ACK_TEXT = [
  'I will use listen, whisper and barge only on calls that run on this infrastructure.',
  'The employees and other people who may be monitored have been informed.',
  'I have checked the local law on monitoring calls, and a notice prompt is recommended.',
];

export type JobAccepted = { job: Job };

/** Plain fetch helpers used by several pages. */
export const p15 = {
  wizard: () => api<WizardView>('GET', '/setup/wizard'),
  checkAll: () => api<WizardView>('POST', '/setup/wizard/check', {}),
};

/** Statuses of the wizard, one fixed colour and label each. */
export const STEP_STATUS: Record<StepStatus, { tone: 'green' | 'amber' | 'red' | 'gray' | 'blue'; label: string }> = {
  ready: { tone: 'green', label: 'Ready' },
  validating: { tone: 'blue', label: 'Validating' },
  awaiting_external: { tone: 'amber', label: 'Waiting for you or a provider' },
  not_configured: { tone: 'gray', label: 'Not configured' },
  degraded: { tone: 'amber', label: 'Degraded' },
  failed: { tone: 'red', label: 'Failed' },
  rolled_back: { tone: 'amber', label: 'Rolled back' },
  deferred: { tone: 'gray', label: 'Deferred' },
  not_installed: { tone: 'gray', label: 'Not installed yet' },
};
