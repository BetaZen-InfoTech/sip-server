import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { SSH_FP_RE, SSH_USER_RE } from '../agent/ops-p15';

/**
 * Root-written result files in <opsDir>/p15 (ADR-76). They are untrusted input to the API: the
 * file name is fixed or validated, the size is capped and the content is schema-checked.
 */

const MAX_BYTES = 2_097_152;
const iso = z.string().max(40);
const sha = z.string().regex(/^[0-9a-f]{64}$/);

const VERSION_KEYS = ['asterisk', 'nginx', 'mongod', 'redis', 'node', 'coturn', 'openssl', 'openssh', 'certbot', 'ufw'] as const;

export const DiscoveryFile = z.object({
  v: z.literal(1),
  at: iso,
  os: z.object({ prettyName: z.string().max(120), id: z.string().max(40), versionId: z.string().max(40), kernel: z.string().max(80), arch: z.string().max(20), virtualization: z.string().max(40).nullable() }),
  cpu: z.object({ model: z.string().max(120).nullable(), cores: z.number().int().min(1), threads: z.number().int().min(1) }),
  memory: z.object({ totalBytes: z.number().min(0), availableBytes: z.number().min(0), swapTotalBytes: z.number().min(0), swapFreeBytes: z.number().min(0) }),
  disks: z
    .array(z.object({ mount: z.string().max(200), fs: z.string().max(40), totalBytes: z.number().min(0), usedBytes: z.number().min(0), availBytes: z.number().min(0), inodesTotal: z.number().nullable(), inodesFree: z.number().nullable() }))
    .max(32),
  interfaces: z
    .array(
      z.object({
        name: z.string().max(40),
        state: z.string().max(20),
        addresses: z.array(z.object({ family: z.enum(['inet', 'inet6']), address: z.string().max(60), prefix: z.number().int(), scope: z.string().max(20) })).max(16),
      }),
    )
    .max(64),
  listening: z
    .array(z.object({ proto: z.enum(['tcp', 'udp']), address: z.string().max(60), port: z.number().int().min(0).max(65535), process: z.string().max(40).nullable(), pid: z.number().int().nullable(), user: z.string().max(40).nullable() }))
    .max(500),
  time: z.object({ ntpSynchronized: z.boolean().nullable(), ntpService: z.string().max(40).nullable(), timezone: z.string().max(60).nullable() }),
  services: z.array(z.object({ unit: z.string().max(60), active: z.string().max(20), sub: z.string().max(30), enabled: z.string().max(30).nullable() })).max(40),
  versions: z.object(Object.fromEntries(VERSION_KEYS.map((k) => [k, z.string().max(80).nullable()])) as Record<(typeof VERSION_KEYS)[number], z.ZodNullable<z.ZodString>>),
  rebootRequired: z.boolean(),
  pendingUpdates: z.number().int().nullable(),
  firewall: z.object({ active: z.boolean().nullable(), defaultIncoming: z.string().max(20).nullable() }),
});
export type DiscoveryFile = z.infer<typeof DiscoveryFile>;

const SshKey = z.object({ type: z.string().max(60), bits: z.number().int().nullable(), fingerprint: z.string().max(80), comment: z.string().max(120), managed: z.boolean(), hasOptions: z.boolean() });
export const SshStatusFile = z.object({
  v: z.literal(1),
  at: iso,
  effective: z.object({
    passwordAuthentication: z.string().max(40),
    permitRootLogin: z.string().max(40),
    pubkeyAuthentication: z.string().max(40).nullable(),
    kbdInteractiveAuthentication: z.string().max(40).nullable(),
    authenticationMethods: z.string().max(200).nullable(),
    ports: z.array(z.number().int()).max(16),
  }),
  dropins: z.array(z.object({ name: z.string().max(100), managed: z.boolean(), sets: z.array(z.string().max(40)).max(20) })).max(40),
  users: z
    .array(
      z.object({
        user: z.string().regex(SSH_USER_RE),
        uid: z.number().int(),
        shell: z.string().max(100),
        passwordLocked: z.boolean().nullable(),
        authorizedKeysFile: z.enum(['ok', 'missing', 'symlink', 'unreadable']),
        keys: z.array(SshKey).max(50),
      }),
    )
    .max(10),
  access: z.object({
    since: iso,
    accepted: z.array(z.object({ at: iso, user: z.string().max(40), method: z.string().max(40), ip: z.string().max(60), fingerprint: z.string().max(80).nullable() })).max(50),
    acceptedCount: z.record(z.string(), z.number().int()),
    failedCount: z.number().int().min(0),
    topFailedIps: z.array(z.object({ ip: z.string().max(60), count: z.number().int() })).max(20),
    fail2ban: z.object({ active: z.boolean(), banned: z.number().int().nullable() }),
  })
    // The access summary is built from log text an attacker can shape: one bad row must not disable the whole SSH feature.
    .catch({ since: new Date(0).toISOString(), accepted: [], acceptedCount: {}, failedCount: 0, topFailedIps: [], fail2ban: { active: false, banned: null } }),
});
export type SshStatusFile = z.infer<typeof SshStatusFile>;

export const SshLoginFile = z.object({ v: z.literal(1), runId: z.string(), found: z.boolean(), checkedAt: iso, at: iso.nullable(), ip: z.string().max(60).nullable() });
export type SshLoginFile = z.infer<typeof SshLoginFile>;

export const SshHardenFile = z.object({
  v: z.literal(1),
  runId: z.string(),
  state: z.enum(['pending_confirm', 'confirmed', 'rolled_back', 'rollback_failed']),
  user: z.string().regex(SSH_USER_RE),
  fingerprint: z.string().regex(SSH_FP_RE),
  permitRootLogin: z.enum(['prohibit-password', 'no']),
  appliedAt: iso,
  appliedEpoch: z.number().int(),
  deadline: iso,
  rollbackSeconds: z.number().int(),
  timerUnit: z.string().max(80),
  confirmedAt: iso.optional(),
  rolledBackAt: iso.optional(),
  rollbackBy: z.string().max(20).optional(),
  error: z.string().max(300).optional(),
});
export type SshHardenFile = z.infer<typeof SshHardenFile>;

export const RebootFile = z.object({ v: z.literal(1), scheduledFor: iso.nullable(), scheduledAt: iso });
export type RebootFile = z.infer<typeof RebootFile>;

const DriftStateEnum = z.enum(['in_sync', 'drifted', 'missing', 'unmanaged_extra', 'unknown_baseline', 'unreadable']);
export const DriftFile = z.object({
  v: z.literal(1),
  at: iso,
  trigger: z.enum(['timer', 'job', 'installer']),
  asterisk: z.object({ appliedRevision: z.number().int().nullable(), appliedPjsipSha256: sha.nullable(), appliedDialplanSha256: sha.nullable() }),
  files: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9_.]{3,60}$/),
        path: z.string().max(200),
        exists: z.boolean(),
        symlink: z.boolean(),
        sha256: sha.nullable(),
        size: z.number().nullable(),
        mode: z.string().max(10).nullable(),
        owner: z.string().max(80).nullable(),
        mtime: iso.nullable(),
        marker: z.boolean(),
        secret: z.boolean(),
        baseline: z.object({ sha256: sha, source: z.enum(['installer', 'applied_revision', 'owner_accept']), at: iso }).nullable(),
        state: DriftStateEnum,
        extra: z.array(z.object({ path: z.string().max(300), sha256: sha })).max(20).optional(),
        preview: z.object({ lines: z.array(z.string().max(400)).max(200), truncated: z.boolean() }).optional(),
      }),
    )
    .max(80),
});
export type DriftFile = z.infer<typeof DriftFile>;

async function readJson(file: string): Promise<unknown | null> {
  try {
    const st = await stat(file);
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

async function readValidated<T>(schema: z.ZodType<T>, file: string, log?: (m: string) => void): Promise<T | null> {
  const raw = await readJson(file);
  if (raw === null) return null;
  const p = schema.safeParse(raw);
  if (!p.success) {
    log?.(`${file} does not match its schema`);
    return null;
  }
  return p.data;
}

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const dir = (opsDir: string) => join(opsDir, 'p15');

export const readDiscoveryFile = (opsDir: string) => readValidated(DiscoveryFile, join(dir(opsDir), 'discovery.json'));
export const readSshStatusFile = (opsDir: string) => readValidated(SshStatusFile, join(dir(opsDir), 'ssh.json'));
export const readRebootFile = (opsDir: string) => readValidated(RebootFile, join(dir(opsDir), 'reboot.json'));
export const readDriftFile = (opsDir: string) => readValidated(DriftFile, join(dir(opsDir), 'drift.json'));
export async function readSshLoginFile(opsDir: string, runId: string): Promise<SshLoginFile | null> {
  if (!RUN_ID.test(runId)) return null;
  return readValidated(SshLoginFile, join(dir(opsDir), `ssh-login-${runId}.json`));
}
export async function readSshHardenFile(opsDir: string, runId: string): Promise<SshHardenFile | null> {
  if (!RUN_ID.test(runId)) return null;
  return readValidated(SshHardenFile, join(dir(opsDir), `ssh-harden-${runId}.json`));
}
