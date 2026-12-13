import type { Db as MongoDatabase, Document } from 'mongodb';

/**
 * 0015_transcript_crypto (also: AI provider kinds, ADR-115): transcript segments and summaries may hold their text encrypted (`enc`:
 * AES-256-GCM, ADR-113). The validators are re-applied with a typed `enc` member; an encrypted row keeps
 * `text: ''`, so every earlier row and every earlier required field stays valid. This migration does NOT
 * touch any row: the data key is derived from the master keyring, which only the running service holds, so
 * the service encrypts the existing rows itself at start (one atomic update per row; a row is readable at
 * every moment). Idempotent.
 */
const enc = {
  bsonType: 'object',
  required: ['v', 'n', 'c', 't'],
  properties: { v: { enum: [1] }, n: { bsonType: 'string', maxLength: 32 }, c: { bsonType: 'string' }, t: { bsonType: 'string', maxLength: 32 } },
};

async function apply(db: MongoDatabase, name: string, schema: Document): Promise<void> {
  const exists = (await db.listCollections({ name }, { nameOnly: true }).toArray()).length > 0;
  const validation = { validator: { $jsonSchema: schema }, validationLevel: 'strict', validationAction: 'error' };
  if (!exists) await db.createCollection(name, validation);
  else await db.command({ collMod: name, ...validation });
}

const CAPS = ['realtime', 'stt', 'tts', 'llm', 'translate'];
const nullable = (type: string) => ({ bsonType: [type, 'null'] });

export async function up0015(db: MongoDatabase): Promise<void> {
  // ADR-115: two provider kinds (azure_openai, google_cloud_speech) and the Azure resource host (`endpoint_host`).
  await apply(db, 'ai_providers', {
    bsonType: 'object',
    required: ['_id', 'name', 'kind', 'enabled', 'secret_id', 'capabilities', 'models', 'status', 'allowed_app_ids', 'created_at', 'updated_at'],
    properties: {
      name: { bsonType: 'string', minLength: 2, maxLength: 60 },
      kind: { enum: ['openai', 'deepgram', 'elevenlabs', 'google_gemini', 'google_translate', 'azure_openai', 'google_cloud_speech'] },
      enabled: { bsonType: 'bool' },
      secret_id: nullable('string'),
      capabilities: { bsonType: 'array', items: { enum: CAPS } },
      models: { bsonType: 'object' },
      status: { enum: ['blocked_no_key', 'untested', 'ok', 'error', 'disabled'] },
      allowed_app_ids: { bsonType: 'array' },
      endpoint_host: { bsonType: ['string', 'null'], maxLength: 120 },
    },
  });
  await apply(db, 'transcript_segments', {
    bsonType: 'object',
    required: ['_id', 'transcript_id', 'call_session_id', 'seq', 'speaker', 'text', 'kind', 'ai_generated', 'start_ms', 'end_ms', 'created_at', 'expires_at'],
    properties: {
      seq: { bsonType: ['int', 'long'] },
      speaker: { enum: ['caller', 'agent', 'ai', 'mixed'] },
      text: { bsonType: 'string', maxLength: 4000 },
      kind: { enum: ['stt', 'ai_speech'] },
      ai_generated: { bsonType: 'bool' },
      expires_at: { bsonType: 'date' },
      enc,
    },
  });
  await apply(db, 'summaries', {
    bsonType: 'object',
    required: ['_id', 'call_session_id', 'transcript_id', 'text', 'language', 'ai_generated', 'label', 'provider_id', 'model', 'created_at', 'expires_at'],
    properties: { text: { bsonType: 'string', maxLength: 8000 }, ai_generated: { enum: [true] }, expires_at: { bsonType: 'date' }, enc },
  });
}
