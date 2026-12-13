import { randomBytes } from 'node:crypto';
import type { Collection, Document } from 'mongodb';
import type { CollectionName, Store } from '../database/mongo';

/**
 * Phase 12 (ops): shared types for backups, restore, updates, recovery and compliance.
 * Collections created by migration 0009 are opened through `ocol` so this module does not
 * depend on the order in which COLLECTIONS is extended.
 */

export function ocol<T extends Document = Document>(store: Store, name: string): Collection<T> {
  return store.col<T>(name as CollectionName);
}

/** A refusal with an HTTP status and a stable machine-readable code (mapped to ApiError by the controllers). */
export class OpsError extends Error {
  override readonly name = 'OpsError';
  constructor(
    readonly status: number,
    readonly code: string,
    message: string = code,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const BACKUP_ID_RE = /^bk-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}$/;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const VERSION_RE = /^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/;
export const RELEASE_DIR_RE = /^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}-[0-9a-f]{12}$/;
export const E164_RE = /^\+[1-9][0-9]{6,14}$/;

export function newBackupId(now: Date): string {
  const c = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `bk-${c}-${randomBytes(3).toString('hex')}`;
}

export type BackupKind = 'scheduled' | 'manual' | 'pre_upgrade' | 'pre_restore';
export type BackupState = 'running' | 'local_ok' | 'failed' | 'pruned' | 'deleted' | 'missing';

export interface BackupJobDoc {
  _id: string;
  kind: BackupKind;
  state: BackupState;
  include_recordings: boolean;
  bytes: number | null;
  sha256: string | null;
  components: { name: 'database' | 'config' | 'asterisk' | 'prompts' | 'recordings'; bytes: number | null; files: number | null; detail: Record<string, unknown> | null }[];
  recipients: { type: 'server' | 'owner_passphrase' | 'owner_key'; fingerprint: string; key_version: string | null }[];
  release: string | null;
  migrations: string[];
  started_at: Date;
  finished_at: Date | null;
  error: string | null;
  requested_by: string;
  verify: { state: 'never' | 'running' | 'ok' | 'failed'; at: Date | null; run_id: string | null };
  offsite: { state: 'disabled' | 'pending' | 'uploading' | 'uploaded' | 'failed' | 'deleted'; key: string | null; at: Date | null; attempts: number; error: string | null; hold?: boolean };
  /** Phase 13: HMAC of the sidecar (backup-mac.ts) and where the archive came from. */
  mac?: { v: 1; alg: 'HS256'; value: string } | null;
  authenticity?: 'local' | 'verified' | 'unverified' | null;
  updated_at: Date;
}

/** Sidecar written next to every backup by the helper (public: no secrets). */
export interface BackupMeta {
  v: 1;
  id: string;
  kind: BackupKind;
  createdAt: string;
  finishedAt: string;
  hostname?: string;
  nodeId?: string;
  release: string | null;
  migrations: string[];
  db?: { name: string; mode: string; collections: Record<string, number> };
  components: { name: 'database' | 'config' | 'asterisk' | 'prompts' | 'recordings'; bytes?: number | null; files?: number | null; /** recordings: how many of the files are encrypted (absent on older backups) */ encrypted?: number | null }[];
  recipients: { type: 'server' | 'owner_passphrase' | 'owner_key'; fingerprint: string; keyVersion?: string | null }[];
  encryption: string;
  bytes: number;
  sha256: string;
  includeRecordings?: boolean;
  prunedAt?: string | null;
  /** Phase 13: HMAC added by the API (the helper has no key). */
  mac?: { v: 1; alg: 'HS256'; value: string } | null;
}

export interface SettingRow<T = unknown> {
  _id: string;
  value: T;
  updated_at: Date;
  updated_by: string;
}

export interface BackupSettings {
  schedule: string;
  includeRecordings: boolean;
  keepLast: number;
  keepDays: number;
  appliedAt: string | null;
}
export const DEFAULT_BACKUP_SETTINGS: BackupSettings = { schedule: 'off', includeRecordings: false, keepLast: 7, keepDays: 14, appliedAt: null };

export interface OwnerKeySetting {
  type: 'passphrase' | 'key';
  recipient: string;
  salt?: string;
  N?: number;
  r?: number;
  p?: number;
  fingerprint: string;
  setAt: string;
}

export interface OffsiteSetting {
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  pathStyle: boolean;
  allowPrivateEndpoint: boolean;
  keepDays: number;
  verifiedAt: string | null;
}

export interface UpdateSettings {
  releaseBaseUrl: string | null;
  channel: 'stable' | 'beta';
  appliedAt: string | null;
}
export const DEFAULT_UPDATE_SETTINGS: UpdateSettings = { releaseBaseUrl: null, channel: 'stable', appliedAt: null };

export interface MaintenanceSetting {
  active: boolean;
  kind: string | null;
  runId: string | null;
  since: string | null;
}
export const NO_MAINTENANCE: MaintenanceSetting = { active: false, kind: null, runId: null, since: null };

export interface ComplianceSettings {
  aiDisclosure: { required: boolean; text: string };
  recordingDisclosureNote: string;
  retention: { callSessionsDays: number | null; cdrDays: number | null; usageRecordsDays: number | null; paused: boolean };
}
export const DEFAULT_COMPLIANCE: ComplianceSettings = {
  aiDisclosure: { required: true, text: '' },
  recordingDisclosureNote: '',
  retention: { callSessionsDays: null, cdrDays: null, usageRecordsDays: null, paused: false },
};

export interface RestoreRunDoc {
  _id: string;
  mode: 'drill' | 'restore';
  backup_id: string;
  scope: ('database' | 'asterisk' | 'recordings' | 'prompts' | 'master_key')[];
  state: string;
  pre_snapshot_id: string | null;
  drain: { active_at_start: number; active: number | null; timeout_s: number; forced: boolean | null; prior_outbound_blocked: boolean | null; started_at: Date; finished_at: Date | null } | null;
  result: Record<string, unknown> | null;
  error: string | null;
  requested_by: string;
  created_at: Date;
  updated_at: Date;
  finished_at: Date | null;
  active_lock?: true;
}

export interface UpdateRunDoc {
  _id: string;
  kind: 'upgrade' | 'rollback_code' | 'rollback_restore';
  from_version: string;
  to_version: string;
  from_release_dir: string | null;
  to_release_dir: string | null;
  state: string;
  backup_id: string | null;
  drain: { started_at: Date; active_at_start: number; active: number | null; timeout_s: number; force: boolean; prior_outbound_blocked: boolean; finished_at: Date | null; forced: boolean | null } | null;
  migrations_before: string[];
  migrations_after: string[] | null;
  steps: { name: string; state: string; at: Date; detail: string }[];
  error: string | null;
  requested_by: string;
  created_at: Date;
  updated_at: Date;
  finished_at: Date | null;
  active_lock?: true;
}

export const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

/** Short, secret-free error text for stored fields. */
export function shortError(err: unknown, max = 300): string {
  const m = err instanceof Error ? err.message : String(err);
  return m.replace(/AGE-SECRET-KEY-1[0-9A-Z]+/g, '[identity]').slice(0, max);
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------- module wiring

import type { AppConfig } from '../config';
import type { JobService, RequestMeta } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import type { MasterKeyring, SecretVault } from '../security/secret-vault';
import type { CallRuntime } from '../telephony/call-runtime';
import type { RecordingService } from '../telephony/recording.service';
import type { S3Transport } from './s3-client';
import type { HttpsGetFn } from './safe-get';

export type { RequestMeta };

export interface OpsDeps {
  store: Store;
  audit: AuditLog;
  vault: SecretVault;
  keyring: MasterKeyring;
  jobs: JobService;
  calls: CallRuntime;
  recordings: RecordingService;
  config: AppConfig;
  now: () => Date;
  log: (level: 'warn' | 'error', msg: string) => void;
  /** Default config.BETAZEN_OPS_STATUS_DIR. */
  opsStatusDir: string;
  /** Default config.BETAZEN_BACKUPS_DIR. */
  backupsDir: string;
  /** Default config.BETAZEN_RELEASE_KEY_FILE. */
  releaseKeyFile: string;
  s3?: S3Transport;
  httpsGet?: HttpsGetFn;
  /** Tests: host facts for the update compatibility checks (default: /etc/os-release, process.arch, package.json). */
  host?: { os: string; arch: string; version: string; appPrefix?: string };
  /** Tests: cheap scrypt cost and fast polling. */
  tuning?: { scryptN?: number; pollMs?: number; drainPollMs?: number };
}

/** Reads one settings row (`server_settings._id`); the fallback is returned when it is absent. */
export async function getSetting<T>(store: Store, id: string, fallback: T): Promise<T> {
  const row = await store.col<SettingRow<T>>('server_settings').findOne({ _id: id });
  return row ? row.value : fallback;
}
export async function putSetting(store: Store, id: string, value: unknown, actorId: string, now: Date): Promise<void> {
  await store.col<SettingRow>('server_settings').updateOne({ _id: id }, { $set: { value, updated_at: now, updated_by: actorId } }, { upsert: true });
}
