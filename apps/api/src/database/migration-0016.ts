import type { Db as MongoDatabase, Document } from 'mongodb';

/**
 * 0016_ivr_nodes: call-back requests of the IVR `callback` node (`ivr_callbacks`, ADR-109).
 * One row per session and node (`_id` = `<session>:<node>`), so a replayed step never stores a second request.
 * The row holds the caller's own number (the one the CDR already holds) and a due time; the owning
 * application places the call. Rows expire 30 days after the due time. Idempotent: the validator is
 * re-applied and the indexes are re-created with the same definitions. Nothing existing is rewritten.
 */

async function ensureCollection(db: MongoDatabase, name: string, schema?: Document): Promise<void> {
  const exists = (await db.listCollections({ name }, { nameOnly: true }).toArray()).length > 0;
  const validation = schema ? { validator: { $jsonSchema: schema }, validationLevel: 'strict', validationAction: 'error' } : {};
  if (!exists) await db.createCollection(name, validation);
  else if (schema) await db.command({ collMod: name, ...validation });
}

export async function up0016(db: MongoDatabase): Promise<void> {
  await ensureCollection(db, 'ivr_callbacks', {
    bsonType: 'object',
    required: ['_id', 'session_id', 'flow_id', 'node', 'number', 'due_at', 'state', 'created_at'],
    properties: {
      _id: { bsonType: 'string', maxLength: 120 },
      session_id: { bsonType: 'string' },
      flow_id: { bsonType: 'string' },
      node: { bsonType: 'string', maxLength: 32 },
      app_id: { bsonType: ['string', 'null'] },
      tenant_id: { bsonType: ['string', 'null'] },
      number: { bsonType: 'string', pattern: '^\\+[1-9][0-9]{6,14}$' },
      did: { bsonType: ['string', 'null'] },
      language: { bsonType: ['string', 'null'] },
      state: { enum: ['pending', 'done', 'cancelled'] },
      due_at: { bsonType: 'date' },
      created_at: { bsonType: 'date' },
    },
  });
  const col = db.collection('ivr_callbacks');
  await col.createIndex({ state: 1, due_at: 1 });
  await col.createIndex({ app_id: 1, due_at: -1 });
  await col.createIndex({ due_at: 1 }, { expireAfterSeconds: 30 * 86_400, name: 'ttl_due_at' });
}
