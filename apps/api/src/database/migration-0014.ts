import type { Db as MongoDatabase, Document } from 'mongodb';

/**
 * 0014_did_routing: DID-level business hours and fallback (`did_routing`, ADR-95). Channel pools need no
 * collection (ADR-98: the pool model is trunk limit + application quota + CPS, counted from call_sessions).
 * Idempotent: the validator is re-applied and the index is re-created with the same definition. Nothing
 * existing is rewritten.
 */

const nullable = (type: string | string[]) => ({ bsonType: [...(Array.isArray(type) ? type : [type]), 'null'] });
const TARGET_KINDS = ['endpoint', 'voice_account', 'ivr', 'reject'];

const target = { bsonType: 'object', required: ['kind'], properties: { kind: { enum: TARGET_KINDS } } };

async function ensureCollection(db: MongoDatabase, name: string, schema?: Document): Promise<void> {
  const exists = (await db.listCollections({ name }, { nameOnly: true }).toArray()).length > 0;
  const validation = schema ? { validator: { $jsonSchema: schema }, validationLevel: 'strict', validationAction: 'error' } : {};
  if (!exists) await db.createCollection(name, validation);
  else if (schema) await db.command({ collMod: name, ...validation });
}

export async function up0014(db: MongoDatabase): Promise<void> {
  await ensureCollection(db, 'did_routing', {
    bsonType: 'object',
    required: ['_id', 'schedule', 'fallback', 'updated_at', 'updated_by'],
    properties: {
      _id: { bsonType: 'string', pattern: '^\\+[1-9][0-9]{6,14}$' },
      schedule: {
        bsonType: ['object', 'null'],
        properties: {
          tz: { bsonType: 'string', maxLength: 64 },
          weekly: { bsonType: 'array', minItems: 1, maxItems: 14 },
          holidays: { bsonType: 'array', maxItems: 100, items: { bsonType: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' } },
          closed_target: target,
        },
      },
      fallback: {
        bsonType: ['object', 'null'],
        properties: {
          after_sec: { bsonType: ['int', 'long'], minimum: 5, maximum: 120 },
          on_busy: nullable('object'),
          on_no_answer: nullable('object'),
          on_offline: nullable('object'),
        },
      },
      updated_at: { bsonType: 'date' },
      updated_by: { bsonType: 'string' },
    },
  });
  await db.collection('did_routing').createIndex({ 'schedule.closed_target.kind': 1 }, { sparse: true });
}
