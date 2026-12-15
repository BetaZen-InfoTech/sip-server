import type { Db as MongoDatabase, Document } from 'mongodb';
import { up0008 } from './migration-0008';
import { up0009 } from './migration-0009';
import { up0010 } from './migration-0010'; // Phase 11
import { up0011 } from './migration-0011';
import { up0012 } from './migration-0012';
import { up0013 } from './migration-0013';
import { up0014 } from './migration-0014';
import { up0015 } from './migration-0015';
import { up0016 } from './migration-0016';
import { up0017 } from './migration-0017';
import { up0018 } from './migration-0018'; // 0.9.0 Bizenly deep integration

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
  {
    id: '0002_domains_jobs_applications',
    description: 'Domains & DNS, privileged jobs, applications, API credentials and tokens, webhooks',
    async up(db) {
      // ------------------------------------------------------------ domains (§6, §7)
      // One document per service hostname (role = sip-admin, sip-api, sip, ...).
      await ensureCollection(db, 'domain_hosts', {
        bsonType: 'object',
        required: ['_id', 'role', 'fqdn', 'enabled', 'updated_at'],
        properties: {
          _id: { bsonType: 'string', pattern: '^[a-z][a-z0-9-]{1,30}$' }, // = role
          role: { bsonType: 'string' },
          fqdn: { bsonType: 'string', pattern: '^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$' },
          enabled: { bsonType: 'bool' },
          dns_status: { enum: ['unknown', 'ok', 'missing', 'wrong_ip', 'proxied', 'partial', 'error'] },
        },
      });
      await db.collection('domain_hosts').createIndex({ fqdn: 1 }, { unique: true });
      await ensureCollection(db, 'dns_checks', { bsonType: 'object', required: ['_id', 'checked_at', 'results'] });
      await db.collection('dns_checks').createIndex({ checked_at: -1 });

      // ------------------------------------------------------------ privileged jobs (ADR-12)
      await ensureCollection(db, 'privileged_jobs', {
        bsonType: 'object',
        required: ['_id', 'op', 'params', 'status', 'requested_by', 'created_at'],
        properties: {
          op: { bsonType: 'string', pattern: '^[a-z]+\\.[a-z_]+$' },
          status: { enum: ['queued', 'running', 'succeeded', 'failed'] },
          output: { bsonType: 'array', maxItems: 2000 },
        },
      });
      await db.collection('privileged_jobs').createIndex({ created_at: -1 });
      await db.collection('privileged_jobs').createIndex({ status: 1 });
      // At most one unfinished job (active_lock is set on insert and removed when the job ends).
      await db
        .collection('privileged_jobs')
        .createIndex({ active_lock: 1 }, { unique: true, partialFilterExpression: { active_lock: true }, name: 'one_active_job' });

      // ------------------------------------------------------------ applications (§16, §19)
      await ensureCollection(db, 'applications', {
        bsonType: 'object',
        required: ['_id', 'name', 'kind', 'status', 'scopes', 'mapping', 'created_at'],
        properties: {
          name: { bsonType: 'string', minLength: 2, maxLength: 80 },
          kind: { enum: ['bizenly', 'waapi', 'meta_whatsapp', 'custom'] },
          status: { enum: ['pending', 'configured', 'tested', 'active', 'disabled', 'error'] },
          scopes: { bsonType: 'array', items: { bsonType: 'string', pattern: '^[a-z_]+:[a-z_]+$' } },
          mapping: { bsonType: 'object' },
        },
      });
      await db.collection('applications').createIndex({ name: 1 }, { unique: true });

      await ensureCollection(db, 'app_credentials', {
        bsonType: 'object',
        required: ['_id', 'app_id', 'client_id', 'secret_hash', 'created_at'],
        properties: {
          client_id: { bsonType: 'string', pattern: '^bzc_[A-Za-z0-9_-]{16,64}$' },
          secret_hash: { bsonType: 'string', pattern: '^[0-9a-f]{64}$' },
        },
      });
      await db.collection('app_credentials').createIndex({ client_id: 1 }, { unique: true });
      await db.collection('app_credentials').createIndex({ app_id: 1 });

      await ensureCollection(db, 'app_access_tokens', {
        bsonType: 'object',
        required: ['_id', 'token_hash', 'app_id', 'credential_id', 'scopes', 'expires_at', 'created_at'],
      });
      await db.collection('app_access_tokens').createIndex({ token_hash: 1 }, { unique: true });
      // Expired tokens are useless: MongoDB removes them a while after expiry.
      await db.collection('app_access_tokens').createIndex({ expires_at: 1 }, { expireAfterSeconds: 86_400 });

      // ------------------------------------------------------------ webhooks (§20)
      await ensureCollection(db, 'webhook_endpoints', {
        bsonType: 'object',
        required: ['_id', 'app_id', 'url', 'events', 'secret_id', 'enabled', 'created_at'],
        properties: {
          url: { bsonType: 'string', pattern: '^https://', maxLength: 2048 },
          events: { bsonType: 'array', items: { bsonType: 'string' } },
          enabled: { bsonType: 'bool' },
        },
      });
      await db.collection('webhook_endpoints').createIndex({ app_id: 1 });
      await ensureCollection(db, 'webhook_deliveries', {
        bsonType: 'object',
        required: ['_id', 'endpoint_id', 'event', 'status', 'created_at'],
        properties: { status: { enum: ['delivered', 'failed', 'blocked'] } },
      });
      await db.collection('webhook_deliveries').createIndex({ endpoint_id: 1, created_at: -1 });
      // Delivery logs are kept for 30 days.
      await db.collection('webhook_deliveries').createIndex({ created_at: 1 }, { expireAfterSeconds: 30 * 86_400, name: 'ttl_30d' });
    },
  },
  {
    id: '0003_sip_core',
    description: 'SIP endpoints, operator trunks, DID inventory, versioned Asterisk configuration',
    async up(db) {
      // ------------------------------------------------------------ SIP endpoints (§10 "SIP endpoints")
      await ensureCollection(db, 'sip_endpoints', {
        bsonType: 'object',
        required: ['_id', 'username', 'extension', 'display_name', 'codecs', 'max_contacts', 'enabled', 'secret_id', 'allowed_prefixes', 'created_at', 'updated_at'],
        properties: {
          username: { bsonType: 'string', pattern: '^[a-z0-9][a-z0-9_.-]{2,31}$' },
          extension: { bsonType: 'string', pattern: '^[1-9][0-9]{2,5}$' },
          enabled: { bsonType: 'bool' },
          max_contacts: { bsonType: 'int', minimum: 1, maximum: 5 },
          outbound_trunk_id: { bsonType: ['string', 'null'] },
          outbound_did: { bsonType: ['string', 'null'], pattern: '^\\+[1-9][0-9]{6,14}$' },
          allowed_prefixes: { bsonType: 'array', maxItems: 20, items: { bsonType: 'string', pattern: '^\\+[1-9][0-9]{0,5}$' } },
        },
      });
      await db.collection('sip_endpoints').createIndex({ username: 1 }, { unique: true });
      await db.collection('sip_endpoints').createIndex({ extension: 1 }, { unique: true });

      // ------------------------------------------------------------ trunks (§10 "SIP trunks", §11)
      await ensureCollection(db, 'sip_trunks', {
        bsonType: 'object',
        required: ['_id', 'name', 'operator', 'auth_mode', 'host', 'port', 'transport', 'match_cidrs', 'codecs', 'number_format', 'max_channels', 'enabled', 'created_at', 'updated_at'],
        properties: {
          name: { bsonType: 'string', pattern: '^[a-z0-9][a-z0-9-]{1,30}$' },
          operator: { enum: ['jio', 'airtel', 'vi', 'bsnl', 'generic'] },
          auth_mode: { enum: ['ip', 'register'] },
          transport: { enum: ['udp', 'tcp'] },
          port: { bsonType: 'int', minimum: 1, maximum: 65535 },
          max_channels: { bsonType: 'int', minimum: 1, maximum: 10000 },
          enabled: { bsonType: 'bool' },
        },
      });
      await db.collection('sip_trunks').createIndex({ name: 1 }, { unique: true });

      // ------------------------------------------------------------ DID inventory (§10 "DID inventory")
      await ensureCollection(db, 'did_numbers', {
        bsonType: 'object',
        required: ['_id', 'trunk_id', 'enabled', 'created_at', 'updated_at'],
        properties: {
          _id: { bsonType: 'string', pattern: '^\\+[1-9][0-9]{6,14}$' }, // E.164 is the identity
          trunk_id: { bsonType: 'string' },
          route_endpoint_id: { bsonType: ['string', 'null'] },
          enabled: { bsonType: 'bool' },
        },
      });
      await db.collection('did_numbers').createIndex({ trunk_id: 1 });

      // ------------------------------------------------------------ configuration versions (§37)
      // Desired configuration per revision. Secret values are stored redacted; the job that applied a
      // revision and its outcome are linked, so history shows what ran and whether it worked.
      await ensureCollection(db, 'config_versions', {
        bsonType: 'object',
        required: ['_id', 'kind', 'revision', 'sha256', 'files', 'created_at', 'created_by'],
        properties: {
          kind: { enum: ['asterisk'] },
          revision: { bsonType: 'int', minimum: 1 },
          status: { enum: ['applying', 'applied', 'failed', 'superseded'] },
        },
      });
      await db.collection('config_versions').createIndex({ kind: 1, revision: -1 }, { unique: true });
    },
  },
  {
    id: '0004_ttl_cleanup',
    description: 'Expire short-lived auth documents, throttle counters and DNS check history',
    async up(db) {
      const ttl = (name: string, field: string, seconds: number) =>
        db.collection(name).createIndex({ [field]: 1 }, { expireAfterSeconds: seconds, name: `ttl_${field}` });
      // One day of grace after expiry keeps recent attempts available for investigation.
      await ttl('auth_challenges', 'expires_at', 86_400);
      await ttl('otp_challenges', 'expires_at', 86_400);
      await ttl('console_tokens', 'expires_at', 86_400);
      await ttl('login_throttle', 'window_start', 86_400);
      await ttl('dns_checks', 'checked_at', 90 * 86_400);
    },
  },
  {
    id: '0005_calls',
    description: 'Call sessions and events, recordings, CDR records, call runtime and recording settings',
    async up(db) {
      // ------------------------------------------------------------ call sessions (one per controlled call)
      await ensureCollection(db, 'call_sessions', {
        bsonType: 'object',
        required: ['_id', 'state', 'direction', 'a_channel_id', 'legs', 'created_at', 'version'],
        properties: {
          _id: { bsonType: 'string', pattern: UUID_PATTERN },
          state: { enum: ['created', 'routing', 'ringing', 'answered', 'active', 'held', 'transferring', 'conference', 'completed', 'failed', 'canceled'] },
          direction: { enum: ['inbound', 'outbound', 'internal'] },
          legs: { bsonType: 'array', maxItems: 16 },
        },
      });
      const sessions = db.collection('call_sessions');
      await sessions.createIndex({ a_channel_id: 1 }, { unique: true });
      await sessions.createIndex({ 'legs.channel_id': 1 });
      await sessions.createIndex({ state: 1, created_at: -1 });
      await sessions.createIndex({ created_at: -1 });

      // ------------------------------------------------------------ call events (append-only, 180 days)
      await ensureCollection(db, 'call_events', {
        bsonType: 'object',
        required: ['_id', 'session_id', 'seq', 'type', 'at'],
        properties: { seq: { bsonType: ['int', 'long', 'double'] }, type: { bsonType: 'string', maxLength: 64 } },
      });
      const events = db.collection('call_events');
      await events.createIndex({ session_id: 1, seq: 1 }, { unique: true });
      await events.createIndex({ at: 1 }, { expireAfterSeconds: 180 * 86_400, name: 'ttl_at' });

      // ------------------------------------------------------------ recordings
      await ensureCollection(db, 'recordings', {
        bsonType: 'object',
        required: ['_id', 'session_id', 'name', 'format', 'state', 'started_by', 'consent', 'started_at'],
        properties: {
          name: { bsonType: 'string', pattern: '^bz-[0-9a-f-]{36}-[0-9]{1,2}$' },
          format: { enum: ['wav'] },
          state: { enum: ['recording', 'paused', 'completed', 'failed', 'deleted'] },
          started_by: { enum: ['policy', 'owner'] },
        },
      });
      const recs = db.collection('recordings');
      await recs.createIndex({ name: 1 }, { unique: true });
      await recs.createIndex({ session_id: 1 });
      await recs.createIndex({ state: 1, retention_until: 1 });
      await recs.createIndex({ started_at: -1 });

      // ------------------------------------------------------------ CDR (the id is the hash of the CSV line)
      await ensureCollection(db, 'cdr_records', {
        bsonType: 'object',
        required: ['_id', 'uniqueid', 'start', 'end', 'ingested_at'],
        properties: { _id: { bsonType: 'string', pattern: '^[0-9a-f]{64}$' } },
      });
      const cdr = db.collection('cdr_records');
      await cdr.createIndex({ start: -1 });
      await cdr.createIndex({ linkedid: 1 });
      await cdr.createIndex({ uniqueid: 1 });
      await cdr.createIndex({ session_id: 1 });

      // ------------------------------------------------------------ settings (never overwrite what the owner set)
      const at = new Date();
      for (const [key, value] of [
        ['calls.runtime_mode', 'controlled'],
        ['calls.outbound_blocked', false],
        ['calls.limits', { cpsPerTrunk: 5, maxActiveCalls: 100 }],
        ['recording.policy', { mode: 'off', announce: true, retentionDays: 90, minFreeGb: 5 }],
        ['cdr.cursor', { inode: null, offset: 0, rejected: 0, lastIngestAt: null, lastError: null }],
      ] as const) {
        await db.collection('server_settings').updateOne({ _id: key as never }, { $setOnInsert: { value, updated_at: at, updated_by: 'system' } }, { upsert: true });
      }
    },
  },
  {
    id: '0006_app_integration',
    description: 'Tenants, voice accounts, DID allocations, app policies, call requests, usage, idempotency keys, event outbox and webhook dispatches',
    async up(db) {
      // ------------------------------------------------------------ tenants (an application's business units)
      await ensureCollection(db, 'tenants', {
        bsonType: 'object',
        required: ['_id', 'app_id', 'name', 'external_ref', 'status', 'created_at', 'updated_at'],
        properties: {
          _id: { bsonType: 'string', pattern: UUID_PATTERN },
          app_id: { bsonType: 'string' },
          name: { bsonType: 'string', minLength: 2, maxLength: 80 },
          external_ref: { bsonType: 'string', pattern: '^[A-Za-z0-9_.:-]{1,128}$' },
          agency_id: nullable('string'),
          status: { enum: ['active', 'disabled'] },
        },
      });
      await db.collection('tenants').createIndex({ app_id: 1, external_ref: 1 }, { unique: true });
      await db.collection('tenants').createIndex({ app_id: 1, created_at: 1 });

      // ------------------------------------------------------------ voice accounts (SIP endpoints owned by an application)
      await ensureCollection(db, 'voice_accounts', {
        bsonType: 'object',
        required: ['_id', 'app_id', 'tenant_id', 'endpoint_id', 'display_name', 'desired_enabled', 'state', 'credentials_pending', 'changed_at', 'created_by', 'created_at', 'updated_at'],
        properties: {
          _id: { bsonType: 'string', pattern: UUID_PATTERN },
          state: { enum: ['pending_apply', 'active', 'disabled'] },
          desired_enabled: { bsonType: 'bool' },
          credentials_pending: { bsonType: 'bool' },
          external_ref: nullable('string'),
          created_by: { enum: ['owner', 'application'] },
        },
      });
      const va = db.collection('voice_accounts');
      await va.createIndex({ endpoint_id: 1 }, { unique: true });
      await va.createIndex({ app_id: 1, tenant_id: 1, created_at: 1 });
      await va.createIndex({ app_id: 1, external_ref: 1 }, { unique: true, partialFilterExpression: { external_ref: { $type: 'string' } } });
      await va.createIndex({ state: 1, changed_at: 1 });

      // ------------------------------------------------------------ DID allocations (one DID, one application)
      await ensureCollection(db, 'did_allocations', {
        bsonType: 'object',
        required: ['_id', 'app_id', 'allocated_at', 'allocated_by'],
        properties: {
          _id: { bsonType: 'string', pattern: '^\\+[1-9][0-9]{6,14}$' },
          tenant_id: nullable('string'),
          note: { bsonType: 'string', maxLength: 200 },
        },
      });
      await db.collection('did_allocations').createIndex({ app_id: 1, tenant_id: 1 });

      // ------------------------------------------------------------ application policies (quotas)
      await ensureCollection(db, 'app_policies', {
        bsonType: 'object',
        required: ['_id', 'max_voice_accounts', 'max_concurrent_calls', 'calls_per_minute', 'requests_per_minute', 'allow_outbound', 'allowed_prefixes', 'updated_at', 'updated_by'],
        properties: {
          max_voice_accounts: { bsonType: ['int', 'long', 'double'], minimum: 0, maximum: 10_000 },
          max_concurrent_calls: { bsonType: ['int', 'long', 'double'], minimum: 0, maximum: 1000 },
          calls_per_minute: { bsonType: ['int', 'long', 'double'], minimum: 1, maximum: 600 },
          requests_per_minute: { bsonType: ['int', 'long', 'double'], minimum: 60, maximum: 6000 },
          allow_outbound: { bsonType: 'bool' },
          allowed_prefixes: { bsonType: 'array', maxItems: 20, items: { bsonType: 'string', pattern: '^\\+[1-9][0-9]{0,5}$' } },
        },
      });

      // ------------------------------------------------------------ originate requests (POST /v1/calls)
      await ensureCollection(db, 'call_requests', {
        bsonType: 'object',
        required: ['_id', 'app_id', 'voice_account_id', 'endpoint_id', 'destination', 'state', 'created_at', 'expires_at'],
        properties: {
          _id: { bsonType: 'string', pattern: UUID_PATTERN },
          state: { enum: ['originating', 'linked', 'failed', 'canceled'] },
          metadata: nullable('object'),
        },
      });
      await db.collection('call_requests').createIndex({ app_id: 1, state: 1 });
      await db.collection('call_requests').createIndex({ state: 1, expires_at: 1 });
      await db.collection('call_requests').createIndex({ created_at: 1 }, { expireAfterSeconds: 30 * 86_400, name: 'ttl_30d' });

      // ------------------------------------------------------------ daily usage (kept: Phase 12 billing reads it)
      await ensureCollection(db, 'usage_daily', {
        bsonType: 'object',
        required: ['_id', 'app_id', 'day', 'day_start', 'updated_at'],
        properties: { day: { bsonType: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' } },
      });
      await db.collection('usage_daily').createIndex({ app_id: 1, day: -1 });
      await db.collection('usage_daily').createIndex({ day: 1 });

      // ------------------------------------------------------------ idempotency keys (24 h)
      await ensureCollection(db, 'idempotency_keys', {
        bsonType: 'object',
        required: ['_id', 'app_id', 'request_hash', 'state', 'created_at'],
        properties: { _id: { bsonType: 'string', pattern: '^[0-9a-f]{64}$' }, state: { enum: ['in_progress', 'completed'] } },
      });
      await db.collection('idempotency_keys').createIndex({ created_at: 1 }, { expireAfterSeconds: 86_400, name: 'ttl_24h' });

      // ------------------------------------------------------------ event outbox and webhook dispatches
      await ensureCollection(db, 'event_outbox', {
        bsonType: 'object',
        required: ['_id', 'app_id', 'sequence', 'type', 'occurred_at', 'created_at', 'body', 'synthetic'],
        properties: {
          _id: { bsonType: 'string', pattern: '^evt_[0-9a-f-]{36}$' },
          sequence: { bsonType: ['int', 'long'], minimum: 1 },
          type: { bsonType: 'string', maxLength: 64 },
          body: { bsonType: 'string', maxLength: 65_536 },
          synthetic: { bsonType: 'bool' },
          dedupe_key: nullable('string'),
        },
      });
      const outbox = db.collection('event_outbox');
      await outbox.createIndex({ app_id: 1, sequence: 1 }, { unique: true });
      await outbox.createIndex({ app_id: 1, dedupe_key: 1 }, { unique: true, partialFilterExpression: { dedupe_key: { $type: 'string' } }, name: 'dedupe' });
      await outbox.createIndex({ session_id: 1 }, { partialFilterExpression: { session_id: { $type: 'string' } } });
      await outbox.createIndex({ created_at: 1 }, { expireAfterSeconds: 30 * 86_400, name: 'ttl_30d' });

      await ensureCollection(db, 'webhook_dispatches', {
        bsonType: 'object',
        required: ['_id', 'event_id', 'app_id', 'endpoint_id', 'event_type', 'sequence', 'state', 'attempts', 'max_attempts', 'next_attempt_at', 'created_at', 'updated_at'],
        properties: {
          state: { enum: ['pending', 'in_flight', 'retrying', 'delivered', 'dead', 'canceled'] },
          attempts: { bsonType: ['int', 'long'], minimum: 0 },
          max_attempts: { bsonType: ['int', 'long'], minimum: 1, maximum: 50 },
          dead_reason: { enum: ['max_attempts', 'expired', 'blocked', 'gone', null] },
          last_error: { bsonType: ['string', 'null'], maxLength: 300 },
        },
      });
      const d = db.collection('webhook_dispatches');
      await d.createIndex({ event_id: 1, endpoint_id: 1 }, { unique: true });
      await d.createIndex({ state: 1, next_attempt_at: 1 });
      await d.createIndex({ state: 1, lease_until: 1 });
      await d.createIndex({ app_id: 1, state: 1, created_at: -1 });
      await d.createIndex({ endpoint_id: 1, created_at: -1 });
      await d.createIndex({ expires_at: 1 }, { expireAfterSeconds: 0, name: 'ttl_expires_at' });

      // ------------------------------------------------------------ indexes on earlier collections (new optional fields)
      await db.collection('webhook_deliveries').createIndex({ dispatch_id: 1 }, { partialFilterExpression: { dispatch_id: { $type: 'string' } } });
      await db.collection('call_sessions').createIndex({ app_id: 1, created_at: -1 }, { partialFilterExpression: { app_id: { $type: 'string' } } });
      await db.collection('call_sessions').createIndex({ app_id: 1, state: 1 }, { partialFilterExpression: { app_id: { $type: 'string' } } });
      await db.collection('sip_endpoints').createIndex({ app_id: 1 }, { partialFilterExpression: { app_id: { $type: 'string' } } });

      // Owner opt-in; never overwrite what the owner set.
      await db.collection('server_settings').updateOne({ _id: 'apps.auto_apply' as never }, { $setOnInsert: { value: { enabled: false }, updated_at: new Date(), updated_by: 'system' } }, { upsert: true });
    },
  },
  {
    id: '0007_webrtc_ring',
    description: 'Ring sessions (incoming calls offered to devices), application devices and the WebRTC settings',
    async up(db) {
      // ------------------------------------------------------------ ring sessions (_id = call session id)
      await ensureCollection(db, 'ring_sessions', {
        bsonType: 'object',
        required: ['_id', 'app_id', 'target_voice_account_id', 'state', 'policy', 'offered_at', 'expires_at', 'version', 'created_at', 'updated_at'],
        properties: {
          _id: { bsonType: 'string', pattern: UUID_PATTERN },
          state: { enum: ['ringing', 'claimed', 'connected', 'reconnecting', 'completed', 'missed', 'cancelled', 'fallback', 'failed'] },
          end_cause: { enum: ['caller_hangup', 'timeout', 'rejected', 'join_timeout', 'call_ended', 'agent_lost', 'runtime_lost', 'setup_failed', null] },
        },
      });
      const rs = db.collection('ring_sessions');
      await rs.createIndex({ app_id: 1, created_at: -1 });
      await rs.createIndex({ state: 1, expires_at: 1 });
      // One join token belongs to one ring session (sha256 hex, never the token itself).
      await rs.createIndex({ 'join.token_hash': 1 }, { unique: true, partialFilterExpression: { 'join.token_hash': { $type: 'string' } } });
      await rs.createIndex({ created_at: 1 }, { expireAfterSeconds: 30 * 86_400, name: 'ttl_30d' });

      // ------------------------------------------------------------ devices (phones and browsers of voice accounts)
      await ensureCollection(db, 'devices', {
        bsonType: 'object',
        required: ['_id', 'app_id', 'tenant_id', 'voice_account_id', 'installation_id', 'platform', 'push_kind', 'state', 'push_failures', 'last_seen_at', 'created_at', 'updated_at'],
        properties: {
          _id: { bsonType: 'string', pattern: UUID_PATTERN },
          platform: { enum: ['android', 'ios', 'web'] },
          push_kind: { enum: ['fcm', 'apns_voip', 'none'] },
          state: { enum: ['active', 'revoked'] },
          installation_id: { bsonType: 'string', pattern: '^[A-Za-z0-9_.:-]{8,128}$' },
          push_fingerprint: nullable('string'),
        },
      });
      const dv = db.collection('devices');
      await dv.createIndex({ app_id: 1, installation_id: 1 }, { unique: true });
      await dv.createIndex({ app_id: 1, voice_account_id: 1, state: 1 });
      await dv.createIndex({ app_id: 1, created_at: -1 });
      // The same push token cannot be active on two installations of one application (a reinstall takes it over).
      await dv.createIndex({ app_id: 1, push_fingerprint: 1 }, { unique: true, partialFilterExpression: { push_fingerprint: { $type: 'string' }, state: 'active' } });
      await dv.createIndex({ revoked_at: 1 }, { expireAfterSeconds: 30 * 86_400, partialFilterExpression: { state: 'revoked' }, name: 'ttl_revoked_30d' });

      // Owner setting; never overwrite what the owner set.
      await db.collection('server_settings').updateOne(
        { _id: 'rtc.settings' as never },
        { $setOnInsert: { value: { enabled: true, credentialTtlSeconds: 14_400, forceRelay: false }, updated_at: new Date(), updated_by: 'system' } },
        { upsert: true },
      );
    },
  },
  {
    id: '0008_ai_ivr',
    description: 'IVR flows and versions, prompts, DID routes, AI providers and agents, AI and translation sessions, transcripts, usage and jobs',
    async up(db) {
      await up0008(db, ensureCollection);
    },
  },
  {
    id: '0009_ops_billing',
    description: 'Monitoring, alerts, billing, backups, updates, recovery, compliance',
    up: up0009,
  },
  {
    id: '0010_meta_apps',
    description: 'Meta WhatsApp calling connections, call permissions, webhook dedupe, call links, outbound requests, application profiles; Bizenly agency/workstation fields',
    up: up0010,
  },
  {
    id: '0011_hardening',
    description: 'Phase 13 hardening: WebSocket tickets, TURN grants, fraud limits and events, security bans, AI disclosure templates',
    up: up0011,
  },
  {
    id: '0012_network_hw',
    description: 'Network discovery, CIDR allocations, staged network changes, firewall rules, WireGuard, hardware inventory, cables, carrier handoffs, generated artifacts',
    up: up0012,
  },
  {
    id: '0013_setup_ops',
    description: 'Setup wizard, server discovery, SSH operations, WebAuthn, security alerts, configuration drift, diagnostics, call supervision',
    up: up0013,
  },
  {
    id: '0014_did_routing',
    description: 'DID-level business hours and fallback (did_routing); channel pool model documented, no new collection',
    up: up0014,
  },
  {
    id: '0015_transcript_crypto',
    description: 'Transcript segments and summaries may hold their text encrypted (enc); existing rows are encrypted by the service at start, never rewritten here',
    up: up0015,
  },
  {
    id: '0016_ivr_nodes',
    description: 'IVR callback requests (ivr_callbacks) for the callback node',
    up: up0016,
  },
  {
    id: '0017_recording_encryption',
    description: 'Recordings may carry the state of their encrypted file (enc); existing rows and files are not touched',
    up: up0017,
  },
  {
    id: '0018_bizenly_integration',
    description: 'Bizenly integration: workstations, agencies, entitlements, DID lifecycle fields and history, reservations, release jobs, quarantine, health checks, channel allocations, operations, change feed, sync and API logs (additive; backfills only missing fields)',
    up: up0018,
  },
];
