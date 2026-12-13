import { randomUUID } from 'node:crypto';
import type { Db as MongoDatabase, Document } from 'mongodb';
import { DEFAULT_FRAUD_POLICY } from '../security/security-model';
import { DEFAULT_SIPGUARD_SETTINGS, DEFAULT_WS_TICKET_SETTINGS } from '../security/security-model';
import { DEFAULT_RTC_QUOTAS } from '../rtc/rtc-quotas';

/**
 * 0011_hardening (Phase 13): WebSocket tickets, TURN grants, fraud limits and events, security bans and the AI
 * disclosure templates. Idempotent: validators are re-applied, indexes re-created identically, seeds use
 * $setOnInsert only so nothing the owner changed is overwritten. The fraud policy seed is computed from the
 * prefixes the owner already allowed, so an upgrade never starts refusing calls that worked before.
 */

const UUID_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const nullable = (type: string | string[]) => ({ bsonType: [...(Array.isArray(type) ? type : [type]), 'null'] });
const INT = ['int', 'long', 'double'];

async function ensureCollection(db: MongoDatabase, name: string, schema?: Document): Promise<void> {
  const exists = (await db.listCollections({ name }, { nameOnly: true }).toArray()).length > 0;
  const validation = schema ? { validator: { $jsonSchema: schema }, validationLevel: 'strict', validationAction: 'error' } : {};
  if (!exists) await db.createCollection(name, validation);
  else if (schema) await db.command({ collMod: name, ...validation });
}

/** Adds `value` to the enum found at `path` inside a stored $jsonSchema, if missing. Returns whether it changed. */
function addEnum(schema: Document, path: string[], value: string): boolean {
  let node: Document | undefined = schema;
  for (const p of path) node = node?.[p] as Document | undefined;
  if (!node || !Array.isArray(node.enum)) return false;
  if (node.enum.includes(value)) return false;
  node.enum.push(value);
  return true;
}

async function patchValidator(db: MongoDatabase, name: string, patch: (schema: Document) => boolean): Promise<void> {
  const info = (await db.listCollections({ name }).toArray())[0] as { options?: { validator?: { $jsonSchema?: Document } } } | undefined;
  const schema = info?.options?.validator?.$jsonSchema;
  if (!schema) return;
  if (patch(schema)) await db.command({ collMod: name, validator: { $jsonSchema: schema }, validationLevel: 'strict', validationAction: 'error' });
}

export async function up0011(db: MongoDatabase): Promise<void> {
  const col = (n: string) => db.collection(n);
  const at = new Date();

  // ------------------------------------------------------------ WebSocket tickets
  await ensureCollection(db, 'rtc_ws_tickets', {
    bsonType: 'object',
    required: ['_id', 'subject_kind', 'subject_id', 'issued_at', 'expires_at'],
    properties: {
      _id: { bsonType: 'string', pattern: '^[0-9a-f]{64}$' },
      subject_kind: { enum: ['voice_account', 'owner_endpoint'] },
      subject_id: { bsonType: 'string' },
      endpoint_username: { bsonType: 'string' },
      app_id: nullable('string'),
      bound_ip: nullable('string'),
      issued_at: { bsonType: 'date' },
      expires_at: { bsonType: 'date' },
      used_at: nullable('date'),
      used_ip: nullable('string'),
    },
  });
  await col('rtc_ws_tickets').createIndex({ expires_at: 1 }, { expireAfterSeconds: 3600, name: 'ttl_1h' });
  await col('rtc_ws_tickets').createIndex({ app_id: 1, issued_at: -1 }, { name: 'app_issued' });
  await col('rtc_ws_tickets').createIndex({ subject_id: 1, used_at: 1 }, { name: 'subject_used' });

  // ------------------------------------------------------------ TURN grants
  await ensureCollection(db, 'turn_grants', {
    bsonType: 'object',
    required: ['_id', 'subject_kind', 'subject_id', 'issued_at', 'expires_at'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      app_id: nullable('string'),
      subject_kind: { bsonType: 'string' },
      subject_id: { bsonType: 'string' },
      issued_at: { bsonType: 'date' },
      expires_at: { bsonType: 'date' },
    },
  });
  await col('turn_grants').createIndex({ app_id: 1, issued_at: -1 }, { name: 'app_issued' });
  await col('turn_grants').createIndex({ subject_id: 1, issued_at: -1 }, { name: 'subject_issued' });
  await col('turn_grants').createIndex({ expires_at: 1 }, { expireAfterSeconds: 86_400, name: 'ttl_1d' });

  // ------------------------------------------------------------ fraud limits and events
  await ensureCollection(db, 'fraud_limits', {
    bsonType: 'object',
    required: ['_id', 'kind', 'updated_at', 'updated_by'],
    properties: {
      _id: { bsonType: 'string', pattern: '^(endpoint:[a-z0-9][a-z0-9_.-]{2,31}|app:[0-9a-f-]{36}|trunk:[a-z0-9][a-z0-9-]{1,30})$' },
      kind: { enum: ['endpoint', 'app', 'trunk'] },
      cps: nullable(INT),
      max_concurrent: nullable(INT),
      daily_spend_micros: nullable(INT),
      inbound_cps: nullable(INT),
      updated_at: { bsonType: 'date' },
      updated_by: { bsonType: 'string' },
    },
  });
  await col('fraud_limits').createIndex({ kind: 1 }, { name: 'kind' });

  await ensureCollection(db, 'fraud_events', {
    bsonType: 'object',
    required: ['_id', 'at', 'kind', 'reason'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      at: { bsonType: 'date' },
      kind: { enum: ['refused', 'cut', 'alert'] },
      reason: { bsonType: 'string', maxLength: 40 },
      path: nullable('string'),
      app_id: nullable('string'),
      endpoint: nullable('string'),
      trunk: nullable('string'),
      session_id: nullable('string'),
      number_prefix: nullable('string'),
      number_hmac: nullable('string'),
      details: nullable('object'),
    },
  });
  await col('fraud_events').createIndex({ at: -1 }, { name: 'at_desc' });
  await col('fraud_events').createIndex({ reason: 1, at: -1 }, { name: 'reason_at' });
  await col('fraud_events').createIndex({ app_id: 1, at: -1 }, { name: 'app_at' });
  await col('fraud_events').createIndex({ at: 1 }, { expireAfterSeconds: 90 * 86_400, name: 'ttl_90d' });

  // ------------------------------------------------------------ security bans
  await ensureCollection(db, 'security_bans', {
    bsonType: 'object',
    required: ['_id', 'ip', 'source', 'state', 'banned_at'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      ip: { bsonType: 'string', maxLength: 64 },
      source: { enum: ['fail2ban', 'manual', 'ws_auth'] },
      state: { enum: ['active', 'released'] },
      banned_at: { bsonType: 'date' },
      until: nullable('date'),
      released_at: nullable('date'),
      reason: { bsonType: 'string', maxLength: 300 },
      by: { bsonType: 'string' },
    },
  });
  await col('security_bans').createIndex({ ip: 1, state: 1 }, { name: 'ip_state' });
  await col('security_bans').createIndex({ banned_at: -1 }, { name: 'banned_desc' });
  await col('security_bans').createIndex({ released_at: 1 }, { expireAfterSeconds: 180 * 86_400, partialFilterExpression: { released_at: { $type: 'date' } }, name: 'ttl_released_180d' });
  // ws_auth lockouts are never reconciled by fail2ban: they expire on their own a day after the lock ended.
  await col('security_bans').createIndex({ until: 1 }, { expireAfterSeconds: 86_400, partialFilterExpression: { source: 'ws_auth' }, name: 'ttl_ws_auth_until' });

  // ------------------------------------------------------------ AI disclosure templates
  await ensureCollection(db, 'ai_disclosure_templates', {
    bsonType: 'object',
    required: ['_id', 'name', 'version', 'state', 'texts', 'created_at', 'updated_at'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      name: { bsonType: 'string', minLength: 1, maxLength: 80 },
      version: { bsonType: INT },
      state: { enum: ['draft', 'approved', 'retired'] },
      texts: { bsonType: 'object' },
      created_at: { bsonType: 'date' },
      created_by: { bsonType: 'string' },
      approved_at: nullable('date'),
      approved_by: nullable('string'),
      retired_at: nullable('date'),
      updated_at: { bsonType: 'date' },
    },
  });
  await col('ai_disclosure_templates').createIndex({ state: 1, name: 1 }, { name: 'state_name' });
  await col('ai_disclosure_templates').createIndex({ name: 1, version: 1 }, { unique: true, name: 'name_version' });

  // Daily spend aggregation reads usage_records by day.
  await col('usage_records').createIndex({ kind: 1, occurred_at: 1 }, { name: 'bz_spend_day' });

  // ------------------------------------------------------------ patch existing validators (prompts in backups)
  await patchValidator(db, 'backup_jobs', (s) => addEnum(s, ['properties', 'components', 'items', 'properties', 'name'], 'prompts'));
  await patchValidator(db, 'restore_runs', (s) => addEnum(s, ['properties', 'scope', 'items'], 'prompts'));

  // ------------------------------------------------------------ seeds
  const seed = (key: string, value: unknown) =>
    col('server_settings').updateOne({ _id: key as never }, { $setOnInsert: { value, updated_at: at, updated_by: 'system' } }, { upsert: true });
  // An upgrade with existing endpoints or voice accounts: their 0.7.0 clients connect without a ticket, so start in monitor
  // mode for 7 days (the owner switches to enforce in the panel). Fresh installs enforce at once.
  const hadClients = (await col('sip_endpoints').countDocuments({}, { limit: 1 })) + (await col('voice_accounts').countDocuments({}, { limit: 1 })) > 0;
  await seed(
    'rtc.ws_ticket',
    hadClients ? { ...DEFAULT_WS_TICKET_SETTINGS, mode: 'monitor', monitorUntil: new Date(at.getTime() + 7 * 86_400_000).toISOString() } : DEFAULT_WS_TICKET_SETTINGS,
  );
  await seed('rtc.quotas', DEFAULT_RTC_QUOTAS);
  await seed('security.sipguard', DEFAULT_SIPGUARD_SETTINGS);
  // An upgrade with application agents already published must not stop their calls at once: strict mode starts OFF there
  // (publishing still needs a template once the owner turns it on in the panel). Fresh installs start strict.
  const hadAppAgents = (await col('ai_agents').countDocuments({ app_id: { $ne: null } })) > 0;
  await seed('ai.disclosure', { requireTemplateForApps: !hadAppAgents });

  // Fraud policy: keep every international prefix the owner had already allowed.
  const allowed = new Set<string>();
  const eps = await col('sip_endpoints').find({}, { projection: { allowed_prefixes: 1 } }).limit(5000).toArray();
  const pols = await col('app_policies').find({}, { projection: { allowed_prefixes: 1 } }).limit(5000).toArray();
  for (const d of [...eps, ...pols]) for (const p of (d.allowed_prefixes as string[] | undefined) ?? []) if (!p.startsWith('+91')) allowed.add(p);
  // IVR/AI transfers to targets the owner allowed through ivr.limits keep working.
  const ivrLimits = (await col('server_settings').findOne({ _id: 'ivr.limits' as never })) as { value?: { externalPrefixes?: unknown } } | null;
  for (const p of Array.isArray(ivrLimits?.value?.externalPrefixes) ? (ivrLimits!.value!.externalPrefixes as unknown[]) : []) {
    if (typeof p === 'string' && p.startsWith('+') && !p.startsWith('+91')) allowed.add(p);
  }
  await seed('fraud.policy', {
    ...DEFAULT_FRAUD_POLICY,
    international: allowed.size > 0 ? 'allow_listed' : 'block',
    internationalAllow: [...allowed].sort().slice(0, 200),
    // Existing endpoints (PBX, call-centre seats, click-to-call) made more than 1 call/s or 4 parallel calls in 0.7.0: do not
    // start refusing them. The owner tightens the limits in the panel. Fresh installs keep the strict defaults.
    ...(hadClients && (await col('sip_endpoints').countDocuments({}, { limit: 1 })) > 0 ? { endpointDefaults: { cps: 100, maxConcurrent: 1000 } } : {}),
  });

  // AI agent and translation calls stored their live transcript unconditionally in 0.7.0. An upgrade with AI agents or stored
  // transcripts keeps doing so until the owner decides (saving the transcription settings in the panel clears this flag).
  const hadAi = (await col('ai_agents').countDocuments({}, { limit: 1 })) + (await col('transcript_segments').countDocuments({}, { limit: 1 })) > 0;
  // (the setting row may already exist from an earlier migration: flag it only while the owner has not saved it)
  if (hadAi) {
    await seed('ai.transcription', { mode: 'off', providerId: null, model: null, summaries: false, summaryProviderId: null, retentionDays: 90 });
    await col('server_settings').updateOne({ _id: 'ai.transcription' as never, updated_by: 'system', 'value.mode': 'off', 'value.legacyLiveTranscripts': { $exists: false } }, { $set: { 'value.legacyLiveTranscripts': true } });
  }

  if ((await col('ai_disclosure_templates').countDocuments({}, { limit: 1 })) === 0) {
    await col('ai_disclosure_templates').insertOne({
      _id: randomUUID() as never,
      name: 'Standard AI disclosure',
      version: 1,
      state: 'draft',
      texts: { en: 'This call is handled by an automated AI voice assistant. You can ask to speak to a person at any time.' },
      created_at: at,
      created_by: 'system',
      approved_at: null,
      approved_by: null,
      retired_at: null,
      updated_at: at,
    });
  }
}
