import type { Db as MongoDatabase, Document } from 'mongodb';

/**
 * Migration 0008_ai_ivr (Phase 10): IVR flows and versions, prompts, DID routes, AI providers, agents,
 * sessions, transcripts, usage and jobs. Kept in its own file; migrations.ts only registers it.
 * Every step is idempotent (collections, validators and indexes can be re-applied; settings use
 * $setOnInsert so the owner's values are never overwritten).
 */
type EnsureCollection = (db: MongoDatabase, name: string, schema?: Document) => Promise<void>;

const nullable = (type: string | string[]) => ({ bsonType: [...(Array.isArray(type) ? type : [type]), 'null'] });
const num = { bsonType: ['int', 'long', 'double'] };
const int0 = { bsonType: ['int', 'long', 'double'], minimum: 0 };
const UUIDISH = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const SHA = '^[0-9a-f]{64}$';
const PROVIDER_KINDS = ['openai', 'deepgram', 'elevenlabs', 'google_gemini', 'google_translate'];
const CAPS = ['realtime', 'stt', 'tts', 'llm', 'translate'];
const SESSION_STATES = ['starting', 'active', 'handing_over', 'ended', 'failed'];
const DAY = 86_400;

export async function up0008(db: MongoDatabase, ensureCollection: EnsureCollection): Promise<void> {
  const idx = (name: string) => db.collection(name);

  // ---------------------------------------------------------------- IVR
  await ensureCollection(db, 'ivr_flows', {
    bsonType: 'object',
    required: ['_id', 'name', 'app_id', 'tenant_id', 'languages', 'default_language', 'draft', 'draft_rev', 'draft_updated_at', 'published_version', 'archived_at', 'created_at', 'updated_at'],
    properties: {
      name: { bsonType: 'string', minLength: 2, maxLength: 80 },
      app_id: nullable('string'),
      tenant_id: nullable('string'),
      languages: { bsonType: 'array', minItems: 1, maxItems: 10 },
      default_language: { bsonType: 'string' },
      draft: { bsonType: 'object' },
      draft_rev: { bsonType: ['int', 'long'], minimum: 1 },
      published_version: nullable(['int', 'long']),
      archived_at: nullable('date'),
    },
  });
  await idx('ivr_flows').createIndex({ app_id: 1, name: 1 }, { unique: true });
  await idx('ivr_flows').createIndex({ archived_at: 1, updated_at: -1 });

  await ensureCollection(db, 'ivr_versions', {
    bsonType: 'object',
    required: ['_id', 'flow_id', 'version', 'graph', 'prompts', 'graph_sha256', 'has_external_transfer', 'node_count', 'created_at', 'created_by', 'note'],
    properties: {
      version: { bsonType: ['int', 'long'], minimum: 1 },
      graph: { bsonType: 'object' },
      prompts: { bsonType: 'object' },
      graph_sha256: { bsonType: 'string', pattern: SHA },
      has_external_transfer: { bsonType: 'bool' },
      node_count: int0,
      note: { bsonType: 'string', maxLength: 300 },
    },
  });
  await idx('ivr_versions').createIndex({ flow_id: 1, version: -1 }, { unique: true });

  await ensureCollection(db, 'voice_prompts', {
    bsonType: 'object',
    required: ['_id', 'owner_kind', 'owner_id', 'key', 'lang', 'text', 'source', 'sha256', 'duration_ms', 'created_at', 'updated_at'],
    properties: {
      owner_kind: { enum: ['ivr_flow', 'ai_agent'] },
      key: { bsonType: 'string', pattern: '^[a-z][a-z0-9_]{0,39}$' },
      text: { bsonType: ['string', 'null'], maxLength: 1000 },
      source: { enum: ['upload', 'tts', null] },
      sha256: { bsonType: ['string', 'null'], pattern: SHA },
      duration_ms: nullable(['int', 'long', 'double']),
    },
  });
  await idx('voice_prompts').createIndex({ owner_kind: 1, owner_id: 1, key: 1, lang: 1 }, { unique: true });
  await idx('voice_prompts').createIndex({ sha256: 1 });

  await ensureCollection(db, 'did_routes', {
    bsonType: 'object',
    required: ['_id', 'target', 'app_id', 'updated_at', 'updated_by'],
    properties: {
      _id: { bsonType: 'string', pattern: '^\\+[1-9][0-9]{6,14}$' },
      target: { bsonType: 'object', required: ['kind'], properties: { kind: { enum: ['ivr', 'ai_agent'] } } },
      app_id: nullable('string'),
    },
  });
  await idx('did_routes').createIndex({ 'target.flow_id': 1 });
  await idx('did_routes').createIndex({ 'target.agent_id': 1 });
  await idx('did_routes').createIndex({ app_id: 1 });

  await ensureCollection(db, 'ivr_runs', {
    bsonType: 'object',
    required: ['_id', 'flow_id', 'version', 'started_at', 'outcome', 'path'],
    properties: {
      version: int0,
      outcome: { enum: ['transferred', 'ai', 'hangup', 'caller_hangup', 'error', 'limit', 'translation', null] },
      path: { bsonType: 'array', maxItems: 200 },
    },
  });
  await idx('ivr_runs').createIndex({ flow_id: 1, started_at: -1 });
  await idx('ivr_runs').createIndex({ started_at: 1 }, { expireAfterSeconds: 180 * DAY, name: 'ttl_started_at' });

  // ---------------------------------------------------------------- AI
  await ensureCollection(db, 'ai_providers', {
    bsonType: 'object',
    required: ['_id', 'name', 'kind', 'enabled', 'secret_id', 'capabilities', 'models', 'status', 'allowed_app_ids', 'created_at', 'updated_at'],
    properties: {
      name: { bsonType: 'string', minLength: 2, maxLength: 60 },
      kind: { enum: PROVIDER_KINDS },
      enabled: { bsonType: 'bool' },
      secret_id: nullable('string'),
      capabilities: { bsonType: 'array', items: { enum: CAPS } },
      models: { bsonType: 'object' },
      status: { enum: ['blocked_no_key', 'untested', 'ok', 'error', 'disabled'] },
      allowed_app_ids: { bsonType: 'array' },
    },
  });
  await idx('ai_providers').createIndex({ name: 1 }, { unique: true });

  await ensureCollection(db, 'ai_agents', {
    bsonType: 'object',
    required: ['_id', 'kind', 'name', 'app_id', 'tenant_id', 'draft', 'draft_rev', 'published_version', 'archived_at', 'created_at', 'updated_at'],
    properties: {
      kind: { enum: ['voice_agent', 'translator'] },
      name: { bsonType: 'string', minLength: 2, maxLength: 80 },
      app_id: nullable('string'),
      tenant_id: nullable('string'),
      draft: { bsonType: 'object' },
      draft_rev: { bsonType: ['int', 'long'], minimum: 1 },
      published_version: nullable(['int', 'long']),
      archived_at: nullable('date'),
    },
  });
  await idx('ai_agents').createIndex({ app_id: 1, kind: 1, name: 1 }, { unique: true });

  await ensureCollection(db, 'ai_agent_versions', {
    bsonType: 'object',
    required: ['_id', 'agent_id', 'version', 'kind', 'config', 'prompts', 'provider_ids', 'created_at', 'created_by', 'note'],
    properties: {
      version: { bsonType: ['int', 'long'], minimum: 1 },
      kind: { enum: ['voice_agent', 'translator'] },
      config: { bsonType: 'object' },
      prompts: { bsonType: 'object' },
      provider_ids: { bsonType: 'array' },
    },
  });
  await idx('ai_agent_versions').createIndex({ agent_id: 1, version: -1 }, { unique: true });
  await idx('ai_agent_versions').createIndex({ provider_ids: 1 });

  await ensureCollection(db, 'ai_sessions', {
    bsonType: 'object',
    required: ['_id', 'call_session_id', 'agent_id', 'version', 'app_id', 'tenant_id', 'state', 'pipeline', 'started_at', 'metrics', 'usage'],
    properties: { version: int0, state: { enum: SESSION_STATES }, pipeline: { enum: ['realtime', 'cascade'] }, metrics: { bsonType: 'object' }, usage: { bsonType: 'object' } },
  });
  const ais = idx('ai_sessions');
  await ais.createIndex({ call_session_id: 1 });
  await ais.createIndex({ agent_id: 1, started_at: -1 });
  await ais.createIndex({ app_id: 1, started_at: -1 });
  await ais.createIndex({ state: 1 });
  await ais.createIndex({ started_at: 1 }, { expireAfterSeconds: 365 * DAY, name: 'ttl_started_at' });

  await ensureCollection(db, 'translation_sessions', {
    bsonType: 'object',
    required: ['_id', 'call_session_id', 'translator_id', 'version', 'app_id', 'state', 'party_leg_id', 'agent_leg_id', 'languages', 'started_at', 'metrics', 'usage', 'recording_paused'],
    properties: { version: int0, state: { enum: SESSION_STATES }, languages: { bsonType: 'object' }, recording_paused: { bsonType: 'bool' } },
  });
  const ts = idx('translation_sessions');
  await ts.createIndex({ call_session_id: 1 });
  await ts.createIndex({ translator_id: 1, started_at: -1 });
  await ts.createIndex({ app_id: 1, started_at: -1 });
  await ts.createIndex({ state: 1 });
  await ts.createIndex({ started_at: 1 }, { expireAfterSeconds: 365 * DAY, name: 'ttl_started_at' });

  await ensureCollection(db, 'transcripts', {
    bsonType: 'object',
    required: ['_id', 'call_session_id', 'source', 'state', 'ai_generated', 'app_id', 'tenant_id', 'languages', 'created_at', 'expires_at'],
    properties: {
      source: { enum: ['ai_agent', 'translation', 'post_call'] },
      state: { enum: ['live', 'complete', 'failed'] },
      ai_generated: { enum: [true] },
      languages: { bsonType: 'array' },
      expires_at: { bsonType: 'date' },
    },
  });
  await idx('transcripts').createIndex({ call_session_id: 1 });
  await idx('transcripts').createIndex({ app_id: 1, created_at: -1 });
  await idx('transcripts').createIndex({ expires_at: 1 }, { expireAfterSeconds: 0, name: 'ttl_expires_at' });

  await ensureCollection(db, 'transcript_segments', {
    bsonType: 'object',
    required: ['_id', 'transcript_id', 'call_session_id', 'seq', 'speaker', 'text', 'kind', 'ai_generated', 'start_ms', 'end_ms', 'created_at', 'expires_at'],
    properties: {
      seq: { bsonType: ['int', 'long'] },
      speaker: { enum: ['caller', 'agent', 'ai', 'mixed'] },
      text: { bsonType: 'string', maxLength: 4000 },
      kind: { enum: ['stt', 'ai_speech'] },
      ai_generated: { bsonType: 'bool' },
      expires_at: { bsonType: 'date' },
    },
  });
  await idx('transcript_segments').createIndex({ transcript_id: 1, seq: 1 }, { unique: true });
  await idx('transcript_segments').createIndex({ expires_at: 1 }, { expireAfterSeconds: 0, name: 'ttl_expires_at' });

  await ensureCollection(db, 'summaries', {
    bsonType: 'object',
    required: ['_id', 'call_session_id', 'transcript_id', 'text', 'language', 'ai_generated', 'label', 'provider_id', 'model', 'created_at', 'expires_at'],
    properties: { text: { bsonType: 'string', maxLength: 8000 }, ai_generated: { enum: [true] }, expires_at: { bsonType: 'date' } },
  });
  await idx('summaries').createIndex({ transcript_id: 1 }, { unique: true });
  await idx('summaries').createIndex({ expires_at: 1 }, { expireAfterSeconds: 0, name: 'ttl_expires_at' });

  await ensureCollection(db, 'ai_usage_daily', {
    bsonType: 'object',
    required: ['_id', 'day', 'updated_at'],
    properties: { day: { bsonType: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' } },
  });
  const usage = idx('ai_usage_daily');
  await usage.createIndex({ day: -1 });
  await usage.createIndex({ app_id: 1, day: -1 });
  await usage.createIndex({ agent_id: 1, day: -1 });
  await usage.createIndex({ provider_id: 1, day: -1 });

  await ensureCollection(db, 'ai_jobs', {
    bsonType: 'object',
    required: ['_id', 'kind', 'call_session_id', 'state', 'attempts', 'max_attempts', 'next_attempt_at', 'created_at', 'updated_at'],
    properties: {
      kind: { enum: ['transcribe_recording', 'summarize'] },
      state: { enum: ['pending', 'running', 'done', 'failed', 'dead'] },
      attempts: int0,
      max_attempts: { bsonType: ['int', 'long'], minimum: 1, maximum: 10 },
      last_error: { bsonType: ['string', 'null'], maxLength: 300 },
    },
  });
  await idx('ai_jobs').createIndex({ state: 1, next_attempt_at: 1 });
  await idx('ai_jobs').createIndex({ state: 1, lease_until: 1 });
  await idx('ai_jobs').createIndex({ call_session_id: 1 });
  await idx('ai_jobs').createIndex({ created_at: 1 }, { expireAfterSeconds: 30 * DAY, name: 'ttl_created_at' });

  await ensureCollection(db, 'app_ai_policies', {
    bsonType: 'object',
    required: ['_id', 'enabled', 'allowed_provider_ids', 'allowed_agent_ids', 'outbound_ai_allowed', 'max_concurrent', 'transcripts_access', 'updated_at', 'updated_by'],
    properties: {
      enabled: { bsonType: 'bool' },
      allowed_provider_ids: { bsonType: 'array' },
      allowed_agent_ids: { bsonType: 'array' },
      outbound_ai_allowed: { bsonType: 'bool' },
      max_concurrent: { bsonType: ['int', 'long', 'double'], minimum: 0, maximum: 100 },
      transcripts_access: { bsonType: 'bool' },
      max_audio_minutes_per_day: nullable(num.bsonType as string[]),
      max_tokens_per_day: nullable(num.bsonType as string[]),
      max_tts_chars_per_day: nullable(num.bsonType as string[]),
    },
  });

  // ---------------------------------------------------------------- indexes on earlier collections (new optional fields)
  await db.collection('call_sessions').createIndex({ mode: 1, state: 1 }, { partialFilterExpression: { mode: { $type: 'string' } } });
  await db.collection('call_sessions').createIndex({ aux_channels: 1 }, { partialFilterExpression: { aux_channels: { $type: 'array' } } });

  // ---------------------------------------------------------------- settings (never overwrite what the owner set)
  const now = new Date();
  const defaults: [string, unknown][] = [
    ['ivr.limits', { maxStepsPerCall: 300, maxVisitsPerNode: 10, maxCallMinutes: 30, externalPrefixes: ['+91'], ringbackTonezone: 'in' }],
    ['ai.enabled', false],
    ['ai.limits', { maxConcurrentSessions: 10, maxConcurrentTranslations: 5, latencyWarnMs: 1500 }],
    ['ai.compliance', { acknowledged: false, version: null, at: null, by: null }],
    ['ai.media', { portMin: 40000, portMax: 40999, byteOrder: 'be', leadMs: 60, selfTest: null }],
    ['ai.transcription', { mode: 'off', providerId: null, model: null, summaries: false, summaryProviderId: null, retentionDays: 90 }],
  ];
  for (const [key, value] of defaults) {
    await db.collection('server_settings').updateOne({ _id: key as never }, { $setOnInsert: { value, updated_at: now, updated_by: 'system' } }, { upsert: true });
  }
  void UUIDISH;
}
