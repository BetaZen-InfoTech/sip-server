import type { Db as MongoDatabase } from 'mongodb';

/**
 * 0017_recording_encryption (SEC-17, ADR-123): a recording row may carry `enc`, the state of its encrypted file. The validator is
 * re-applied with a typed, optional `enc` member, so every earlier row stays valid, and the worker's index is created. No row is
 * touched: recordings made before this release stay plain and readable until the owner starts the conversion. The wrapped data key
 * is in the file, not here. A release that does not know this migration refuses to start, which is wanted: it could not read
 * the encrypted files. Idempotent.
 */
const INT = ['int', 'long', 'double'];
const nullable = (t: string | string[]) => ({ bsonType: [...(Array.isArray(t) ? t : [t]), 'null'] });

export async function up0017(db: MongoDatabase): Promise<void> {
  const schema = {
    bsonType: 'object',
    required: ['_id', 'session_id', 'name', 'format', 'state', 'started_by', 'consent', 'started_at'],
    properties: {
      name: { bsonType: 'string', pattern: '^bz-[0-9a-f-]{36}-[0-9]{1,2}$' },
      format: { enum: ['wav'] },
      state: { enum: ['recording', 'paused', 'completed', 'failed', 'deleted'] },
      started_by: { enum: ['policy', 'owner'] },
      enc: {
        bsonType: ['object', 'null'],
        required: ['state', 'plain_removed', 'attempts'],
        properties: {
          state: { enum: ['pending', 'encrypted', 'missing'] },
          key_version: nullable(INT),
          file_bytes: nullable(INT),
          plain_removed: { bsonType: 'bool' },
          encrypted_at: nullable('date'),
          attempts: { bsonType: INT, minimum: 0 },
          next_attempt_at: nullable('date'),
          error: { bsonType: ['string', 'null'], maxLength: 400 },
        },
      },
    },
  };
  const exists = (await db.listCollections({ name: 'recordings' }, { nameOnly: true }).toArray()).length > 0;
  const validation = { validator: { $jsonSchema: schema }, validationLevel: 'strict', validationAction: 'error' };
  if (!exists) await db.createCollection('recordings', validation);
  else await db.command({ collMod: 'recordings', ...validation });
  await db.collection('recordings').createIndex({ 'enc.state': 1, started_at: 1 }, { name: 'encryption_work' });
}
