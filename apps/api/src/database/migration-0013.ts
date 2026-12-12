import type { Db as MongoDatabase, Document } from 'mongodb';

/**
 * 0013_setup_ops: setup wizard state, server discovery snapshots, SSH operations, WebAuthn,
 * security alerts, configuration drift, diagnostics and call supervision (Phase 15).
 * Idempotent: validators are re-applied, indexes are re-created with identical definitions and the
 * seeds use $setOnInsert only, so nothing the owner changed is ever overwritten.
 */

const nullable = (type: string | string[]) => ({ bsonType: [...(Array.isArray(type) ? type : [type]), 'null'] });
const INT = ['int', 'long'];
const int = (extra: Document = {}) => ({ bsonType: INT, ...extra });
const str = (extra: Document = {}) => ({ bsonType: 'string', ...extra });
const date = { bsonType: 'date' };
const bool = { bsonType: 'bool' };
const dateOrNull = nullable('date');

/** Same behaviour as ensureCollection in migrations.ts (kept local to avoid an import cycle). */
async function ensureCollection(db: MongoDatabase, name: string, schema?: Document): Promise<void> {
  const exists = (await db.listCollections({ name }, { nameOnly: true }).toArray()).length > 0;
  const validation = schema ? { validator: { $jsonSchema: schema }, validationLevel: 'strict', validationAction: 'error' } : {};
  if (!exists) await db.createCollection(name, validation);
  else if (schema) await db.command({ collMod: name, ...validation });
}

export const SETUP_STEP_STATUSES = ['not_configured', 'awaiting_external', 'validating', 'ready', 'degraded', 'failed', 'rolled_back', 'deferred', 'not_installed'] as const;
export const DRIFT_STATES = ['in_sync', 'drifted', 'missing', 'unmanaged_extra', 'unknown_baseline', 'unreadable'] as const;
export const SSH_OP_KINDS = ['verify_login', 'harden', 'key_add', 'key_remove', 'revert'] as const;
export const SSH_OP_STATES = ['waiting_login', 'verified', 'expired', 'applying', 'pending_confirm', 'confirmed', 'rolled_back', 'rollback_failed', 'failed', 'requested', 'done'] as const;
export const SECURITY_ALERT_KINDS = ['new_login', 'failed_mfa', 'config_change', 'recovery_code_used', 'email_otp_fallback', 'webauthn_counter', 'test'] as const;
export const SECURITY_ALERT_STATES = ['pending', 'sent', 'blocked_smtp', 'failed', 'suppressed'] as const;

export async function up0013(db: MongoDatabase): Promise<void> {
  const col = (n: string) => db.collection(n);
  const at = new Date();

  // ------------------------------------------------------------ setup wizard
  await ensureCollection(db, 'setup_steps', {
    bsonType: 'object',
    required: ['_id', 'status', 'summary', 'evidence', 'updated_at', 'version'],
    properties: {
      _id: str({ pattern: '^[a-z_]{3,40}$' }),
      status: { enum: [...SETUP_STEP_STATUSES] },
      summary: str({ maxLength: 500 }),
      evidence: { bsonType: 'array', maxItems: 40, items: { bsonType: 'object' } },
      updated_at: date,
      version: int({ minimum: 0 }),
      checked_at: dateOrNull,
      last_ready_at: dateOrNull,
      deferred: nullable('object'),
      attestations: { bsonType: 'object' },
      history: { bsonType: 'array', maxItems: 20, items: { bsonType: 'object', required: ['at', 'status'], properties: { at: date, status: str() } } },
      node_id: str(),
    },
  });
  await col('setup_steps').createIndex({ status: 1 });

  await ensureCollection(db, 'discovery_snapshots', {
    bsonType: 'object',
    required: ['_id', 'at', 'source', 'data', 'node_id'],
    properties: { _id: str(), at: date, source: { enum: ['helper'] }, data: { bsonType: 'object' }, node_id: str(), job_id: nullable('string') },
  });
  await col('discovery_snapshots').createIndex({ at: -1 });
  await col('discovery_snapshots').createIndex({ at: 1 }, { expireAfterSeconds: 30 * 86_400, name: 'ttl_30d' });

  // ------------------------------------------------------------ SSH operations
  await ensureCollection(db, 'ssh_operations', {
    bsonType: 'object',
    required: ['_id', 'kind', 'state', 'user', 'started_at', 'created_by'],
    properties: {
      _id: str(),
      kind: { enum: [...SSH_OP_KINDS] },
      state: { enum: [...SSH_OP_STATES] },
      user: str({ pattern: '^(root|[a-z_][a-z0-9_-]{0,31})$' }),
      started_at: date,
      created_by: str(),
      fingerprint: { bsonType: ['string', 'null'], pattern: '^SHA256:[A-Za-z0-9+/]{43}$' },
      expires_at: dateOrNull,
      applied_at: dateOrNull,
      deadline_at: dateOrNull,
      confirmed_at: dateOrNull,
      rolled_back_at: dateOrNull,
      verify_run_id: nullable('string'),
      permit_root_login: { enum: ['prohibit-password', 'no', null] },
      rollback_seconds: int({ minimum: 120, maximum: 900 }),
      evidence: nullable('object'),
      job_ids: { bsonType: 'array', maxItems: 20, items: { bsonType: 'string' } },
      error: { bsonType: ['string', 'null'], maxLength: 500 },
      active: { enum: [true] },
    },
  });
  await col('ssh_operations').createIndex({ active: 1 }, { unique: true, partialFilterExpression: { active: true }, name: 'one_active_hardening' });
  await col('ssh_operations').createIndex({ kind: 1, started_at: -1 });
  await col('ssh_operations').createIndex({ started_at: 1 }, { expireAfterSeconds: 365 * 86_400, name: 'ttl_365d' });

  // ------------------------------------------------------------ WebAuthn
  await ensureCollection(db, 'webauthn_credentials', {
    bsonType: 'object',
    required: ['_id', 'owner_id', 'credential_id', 'public_key', 'alg', 'sign_count', 'rp_id', 'name', 'created_at'],
    properties: {
      _id: str(),
      owner_id: str(),
      credential_id: str({ minLength: 16, maxLength: 1366 }),
      public_key: str({ maxLength: 4096 }),
      alg: { enum: [-7, -8, -257] },
      sign_count: int({ minimum: 0 }),
      rp_id: str(),
      name: str({ minLength: 1, maxLength: 60 }),
      created_at: date,
      transports: { bsonType: 'array', maxItems: 6, items: { bsonType: 'string' } },
      aaguid: str({ maxLength: 36 }),
      backup_eligible: bool,
      backup_state: bool,
      last_used_at: dateOrNull,
    },
  });
  await col('webauthn_credentials').createIndex({ credential_id: 1 }, { unique: true });
  await col('webauthn_credentials').createIndex({ owner_id: 1 });

  await ensureCollection(db, 'webauthn_challenges', {
    bsonType: 'object',
    required: ['_id', 'purpose', 'challenge_hash', 'rp_id', 'expires_at', 'created_at'],
    properties: {
      _id: str(),
      purpose: { enum: ['register', 'authenticate'] },
      challenge_hash: str({ pattern: '^[0-9a-f]{64}$' }),
      rp_id: str(),
      expires_at: date,
      created_at: date,
      owner_id: str(),
      auth_challenge_id: str(),
      session_id: str(),
      used_at: dateOrNull,
    },
  });
  await col('webauthn_challenges').createIndex({ challenge_hash: 1 }, { unique: true });
  await col('webauthn_challenges').createIndex({ expires_at: 1 }, { expireAfterSeconds: 3600, name: 'ttl_expires' });

  // ------------------------------------------------------------ security alerts
  await ensureCollection(db, 'security_alerts', {
    bsonType: 'object',
    required: ['_id', 'kind', 'state', 'subject', 'created_at'],
    properties: {
      _id: str(),
      kind: { enum: [...SECURITY_ALERT_KINDS] },
      state: { enum: [...SECURITY_ALERT_STATES] },
      subject: str({ maxLength: 200 }),
      created_at: date,
      audit_ids: { bsonType: 'array', maxItems: 100, items: { bsonType: ['int', 'long', 'double'] } },
      dedupe_key: str({ maxLength: 120 }),
      sent_at: dateOrNull,
      error: { bsonType: ['string', 'null'], maxLength: 300 },
      details: { bsonType: 'object' },
    },
  });
  await col('security_alerts').createIndex({ state: 1, created_at: -1 });
  await col('security_alerts').createIndex({ created_at: -1 });
  await col('security_alerts').createIndex({ dedupe_key: 1 }, { unique: true, partialFilterExpression: { dedupe_key: { $type: 'string' } }, name: 'unique_dedupe' });
  await col('security_alerts').createIndex({ created_at: 1 }, { expireAfterSeconds: 180 * 86_400, name: 'ttl_180d' });

  // ------------------------------------------------------------ configuration drift
  await ensureCollection(db, 'configuration_drift', {
    bsonType: 'object',
    required: ['_id', 'path', 'state', 'scanned_at'],
    properties: {
      _id: str({ pattern: '^[a-z0-9_.]{3,60}$' }),
      path: str(),
      state: { enum: [...DRIFT_STATES] },
      scanned_at: date,
      current: { bsonType: 'object' },
      baseline: nullable('object'),
      preview: nullable('object'),
      history: { bsonType: 'array', maxItems: 20, items: { bsonType: 'object' } },
      accepted_note: str({ maxLength: 300 }),
    },
  });
  await col('configuration_drift').createIndex({ state: 1 });

  // ------------------------------------------------------------ diagnostics
  await ensureCollection(db, 'diagnostic_runs', {
    bsonType: 'object',
    required: ['_id', 'state', 'requested_by', 'started_at', 'categories', 'results', 'summary', 'node_id'],
    properties: {
      _id: str(),
      state: { enum: ['running', 'finished', 'failed'] },
      requested_by: str(),
      started_at: date,
      categories: { bsonType: 'array', items: { bsonType: 'string' } },
      results: { bsonType: 'array', maxItems: 120 },
      summary: { bsonType: 'object' },
      node_id: str(),
      finished_at: dateOrNull,
      running_lock: { enum: [true] },
      error: nullable('string'),
    },
  });
  await col('diagnostic_runs').createIndex({ started_at: -1 });
  await col('diagnostic_runs').createIndex({ running_lock: 1 }, { unique: true, partialFilterExpression: { running_lock: true }, name: 'one_running_diagnostics' });
  await col('diagnostic_runs').createIndex({ started_at: 1 }, { expireAfterSeconds: 90 * 86_400, name: 'ttl_90d' });

  // ------------------------------------------------------------ call supervision
  await ensureCollection(db, 'supervision_sessions', {
    bsonType: 'object',
    required: ['_id', 'call_session_id', 'mode', 'supervisor_endpoint_id', 'state', 'notice', 'started_at', 'created_by', 'node_id'],
    properties: {
      _id: str(),
      call_session_id: str(),
      mode: { enum: ['listen', 'whisper', 'barge'] },
      supervisor_endpoint_id: str(),
      state: { enum: ['dialing', 'active', 'ended', 'failed'] },
      notice: { enum: ['none', 'prompt'] },
      started_at: date,
      created_by: str(),
      node_id: str(),
      target_leg_id: nullable('string'),
      snoop_channel_id: nullable('string'),
      supervisor_channel_id: nullable('string'),
      aux_bridge_id: nullable('string'),
      answered_at: dateOrNull,
      ended_at: dateOrNull,
      end_reason: { enum: ['stopped', 'call_ended', 'no_answer', 'supervisor_hangup', 'runtime_lost', 'failed', null] },
      notice_played: bool,
      mode_history: { bsonType: 'array', maxItems: 20 },
      active: { enum: [true] },
    },
  });
  await col('supervision_sessions').createIndex({ call_session_id: 1 });
  await col('supervision_sessions').createIndex({ call_session_id: 1, active: 1 }, { unique: true, partialFilterExpression: { active: true }, name: 'one_supervision_per_call' });
  await col('supervision_sessions').createIndex({ started_at: -1 });
  await col('supervision_sessions').createIndex({ started_at: 1 }, { expireAfterSeconds: 365 * 86_400, name: 'ttl_365d' });

  // ------------------------------------------------------------ seeds (never overwritten)
  const settings = col('server_settings');
  const seed = (id: string, value: unknown) => settings.updateOne({ _id: id as never }, { $setOnInsert: { value, updated_at: at, updated_by: 'system' } }, { upsert: true });
  await seed('setup.wizard', { startedAt: null, completedAt: null });
  await seed('security.alerts', { enabled: true, newLogin: true, failedMfa: true, configChange: true, to: null });
  // History is never mailed: the cursor starts at the newest audit entry present when the migration first runs.
  const newest = await col('audit_logs').find({}, { projection: { _id: 1 } }).sort({ _id: -1 }).limit(1).toArray();
  const last = Number((newest[0] as { _id?: unknown } | undefined)?._id ?? 0);
  await seed('security.alerts.cursor', { lastAuditId: Number.isFinite(last) ? last : 0 });
  await seed('calls.supervision', {
    enabled: false,
    allowedModes: ['listen', 'whisper', 'barge'],
    supervisorEndpointIds: [],
    notice: 'prompt',
    noticePromptSha256: null,
    allowApplicationCalls: false,
    acknowledgement: null,
  });
}
