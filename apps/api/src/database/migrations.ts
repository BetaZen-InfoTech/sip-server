import type { Db as MongoDatabase, Document } from 'mongodb';

/**
 * Ordered schema migrations (DB-01). Each one is idempotent: creating a collection, setting its
 * validator and creating indexes can be re-applied safely, so a crash mid-migration is recovered
 * by running it again. Applied ids are recorded in `schema_migrations`.
 *
 * Conventions: ids are UUID strings (audit entries use a numeric sequence), timestamps are BSON
 * dates (UTC), field names are snake_case. Hashes and ciphertext are hex/base64 strings.
 */
export interface Migration {
  id: string;
  description: string;
  up(db: MongoDatabase): Promise<void>;
}

const UUID_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const nullable = (type: string | string[]) => ({ bsonType: [...(Array.isArray(type) ? type : [type]), 'null'] });

/** Creates the collection with a $jsonSchema validator, or updates the validator if it exists. */
export async function ensureCollection(db: MongoDatabase, name: string, schema?: Document): Promise<void> {
  const exists = (await db.listCollections({ name }, { nameOnly: true }).toArray()).length > 0;
  const validation = schema ? { validator: { $jsonSchema: schema }, validationLevel: 'strict', validationAction: 'error' } : {};
  if (!exists) {
    await db.createCollection(name, validation);
  } else if (schema) {
    await db.command({ collMod: name, ...validation });
  }
}

export const MIGRATIONS: readonly Migration[] = [
  {
    id: '0001_security_foundation',
    description: 'Owner identity, MFA, sessions, encrypted secrets, audit log, throttling, settings',
    async up(db) {
      // ------------------------------------------------------------ settings
      await ensureCollection(db, 'server_settings', {
        bsonType: 'object',
        required: ['_id', 'value', 'updated_at', 'updated_by'],
        properties: {
          _id: { bsonType: 'string', pattern: '^[a-z][a-z0-9_.]{1,99}$' },
          updated_at: { bsonType: 'date' },
          updated_by: { bsonType: 'string' },
        },
      });
      const now = new Date();
      for (const [key, value] of [
        ['node.id', 'primary-node'],
        // Becomes true only after SMTP is configured and the owner proved receipt of a test OTP.
        ['security.email_otp_active', false],
      ] as const) {
        await db
          .collection('server_settings')
          .updateOne({ _id: key as never }, { $setOnInsert: { value, updated_at: now, updated_by: 'system' } }, { upsert: true });
      }

      // ------------------------------------------------------------ owner (singleton, SEC-01)
      await ensureCollection(db, 'owner_account', {
        bsonType: 'object',
        required: ['_id', 'singleton', 'email', 'password_hash', 'status', 'created_at'],
        properties: {
          _id: { bsonType: 'string', pattern: UUID_PATTERN },
          // Exactly one owner: unique index on a field that can only be true.
          singleton: { enum: [true] },
          email: { bsonType: 'string', pattern: '^[^A-Z@\\s]+@[^A-Z@\\s]+$' },
          password_hash: { bsonType: 'string', minLength: 20 },
          totp_secret_id: nullable('string'),
          totp_enrolled_at: nullable('date'),
          totp_last_used_step: nullable(['long', 'int', 'double']),
          status: { enum: ['active', 'locked'] },
        },
      });
      await db.collection('owner_account').createIndex({ singleton: 1 }, { unique: true, name: 'one_owner' });

      // Single-use tokens printed on the local console (root shell), never over the web.
      await ensureCollection(db, 'console_tokens', {
        bsonType: 'object',
        required: ['_id', 'purpose', 'token_hash', 'expires_at', 'created_at'],
        properties: {
          purpose: { enum: ['enrollment', 'console_login'] },
          token_hash: { bsonType: 'string', pattern: '^[0-9a-f]{64}$' },
          enrollment_totp_secret_id: nullable('string'),
          expires_at: { bsonType: 'date' },
          used_at: nullable('date'),
        },
      });
      await db.collection('console_tokens').createIndex({ token_hash: 1 }, { unique: true });
      await db.collection('console_tokens').createIndex({ purpose: 1, used_at: 1, expires_at: 1 });

      // ------------------------------------------------------------ encrypted secrets (SEC-11)
      // One document per secret; every version is kept (AES-256-GCM, AAD = id + version).
      await ensureCollection(db, 'secrets', {
        bsonType: 'object',
        required: ['_id', 'name', 'purpose', 'current_version', 'versions', 'created_at'],
        properties: {
          name: { bsonType: 'string', pattern: '^[a-z0-9][a-z0-9_.:-]{1,127}$' },
          current_version: { bsonType: ['int', 'long'], minimum: 1 },
          versions: {
            bsonType: 'array',
            items: {
              bsonType: 'object',
              required: ['version', 'key_version', 'nonce', 'ciphertext', 'auth_tag'],
              properties: {
                version: { bsonType: ['int', 'long'], minimum: 1 },
                key_version: { bsonType: ['int', 'long'], minimum: 1 },
                nonce: { bsonType: 'string' },
                ciphertext: { bsonType: 'string' },
                auth_tag: { bsonType: 'string' },
              },
            },
          },
        },
      });
      await db.collection('secrets').createIndex({ name: 1 }, { unique: true });

      // ------------------------------------------------------------ login flow
      await ensureCollection(db, 'auth_challenges', {
        bsonType: 'object',
        required: ['_id', 'token_hash', 'owner_id', 'purpose', 'possession_method', 'expires_at', 'created_at'],
        properties: {
          purpose: { enum: ['login', 'step_up'] },
          possession_method: { enum: ['email_otp', 'console_token'] },
          second_factor_method: { enum: ['totp', 'recovery_code', 'webauthn', null] },
          expires_at: { bsonType: 'date' },
        },
      });
      await db.collection('auth_challenges').createIndex({ token_hash: 1 }, { unique: true });

      await ensureCollection(db, 'otp_challenges', {
        bsonType: 'object',
        required: ['_id', 'auth_challenge_id', 'code_hash', 'attempts', 'max_attempts', 'expires_at', 'sent_at', 'created_at'],
        properties: {
          attempts: { bsonType: ['int', 'long'], minimum: 0 },
          max_attempts: { bsonType: ['int', 'long'], minimum: 1, maximum: 10 },
        },
      });
      await db.collection('otp_challenges').createIndex({ auth_challenge_id: 1, created_at: -1 });

      await ensureCollection(db, 'recovery_codes', {
        bsonType: 'object',
        required: ['_id', 'owner_id', 'code_hash', 'created_at'],
      });
      await db.collection('recovery_codes').createIndex({ code_hash: 1 }, { unique: true });
      await db.collection('recovery_codes').createIndex({ owner_id: 1, used_at: 1 });

      // ------------------------------------------------------------ sessions (SEC-07)
      await ensureCollection(db, 'admin_sessions', {
        bsonType: 'object',
        required: ['_id', 'token_hash', 'csrf_token_hash', 'owner_id', 'created_at', 'last_seen_at', 'idle_timeout_sec', 'absolute_expires_at', 'mfa_verified_at'],
        properties: {
          idle_timeout_sec: { bsonType: ['int', 'long'], minimum: 60, maximum: 3600 },
          absolute_expires_at: { bsonType: 'date' },
          mfa_verified_at: { bsonType: 'date' },
          revoked_at: nullable('date'),
        },
      });
      await db.collection('admin_sessions').createIndex({ token_hash: 1 }, { unique: true });
      await db.collection('admin_sessions').createIndex({ owner_id: 1, revoked_at: 1, last_seen_at: -1 });

      // ------------------------------------------------------------ throttling (SEC-13)
      await ensureCollection(db, 'login_throttle', {
        bsonType: 'object',
        required: ['_id', 'failures', 'window_start'],
      });

      // ------------------------------------------------------------ audit log (SEC-12)
      // Append-only and hash-chained. _id is the chain position (1, 2, 3 ...). The application's
      // database role can only find/insert here (see roles.ts); the chain detects any edit made
      // with higher privileges.
      await ensureCollection(db, 'audit_logs', {
        bsonType: 'object',
        required: ['_id', 'occurred_at', 'actor_type', 'action', 'result', 'details', 'prev_hash', 'hash'],
        properties: {
          _id: { bsonType: ['int', 'long'], minimum: 1 },
          occurred_at: { bsonType: 'date' },
          actor_type: { enum: ['owner', 'system', 'agent', 'application', 'anonymous'] },
          actor_id: nullable('string'),
          action: { bsonType: 'string', pattern: '^[a-z][a-z0-9_.]{2,99}$' },
          target_type: nullable('string'),
          target_id: nullable('string'),
          result: { enum: ['success', 'failure', 'denied'] },
          ip: nullable('string'),
          request_id: nullable('string'),
          details: { bsonType: 'object' },
          prev_hash: { bsonType: 'string' },
          hash: { bsonType: 'string', pattern: '^[0-9a-f]{64}$' },
        },
      });
      await db.collection('audit_logs').createIndex({ hash: 1 }, { unique: true });
      await db.collection('audit_logs').createIndex({ occurred_at: -1 });
      await db.collection('audit_logs').createIndex({ action: 1, _id: -1 });

      // Chain head: serializes appends (every append updates this document inside its transaction).
      await ensureCollection(db, 'counters', { bsonType: 'object', required: ['_id'] });
    },
  },
];
