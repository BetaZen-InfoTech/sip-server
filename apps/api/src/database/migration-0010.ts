import type { Db as MongoDatabase, Document } from 'mongodb';

/**
 * 0010_meta_apps (Phase 11): WhatsApp (Meta) calling connections, call permissions and requests,
 * webhook dedupe, call links, outbound requests, application profiles, Meta trunks in the SIP trunk
 * validator, and the agency / workstation fields of tenants and voice accounts (Bizenly).
 * Every step is idempotent: validators are re-applied, indexes are re-created with identical
 * definitions, and backfills only set fields that are missing, so nothing the owner or an
 * application wrote is ever overwritten.
 */

const UUID_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const nullable = (type: string | string[]) => ({ bsonType: [...(Array.isArray(type) ? type : [type]), 'null'] });
const INT = ['int', 'long'];
const DIGITS = '^\\d{5,32}$';
const E164 = '^\\+[1-9][0-9]{6,14}$';

/** Same behaviour as ensureCollection in migrations.ts (kept local to avoid an import cycle). */
async function ensureCollection(db: MongoDatabase, name: string, schema?: Document): Promise<void> {
  const exists = (await db.listCollections({ name }, { nameOnly: true }).toArray()).length > 0;
  const validation = schema ? { validator: { $jsonSchema: schema }, validationLevel: 'strict', validationAction: 'error' } : {};
  if (!exists) await db.createCollection(name, validation);
  else if (schema) await db.command({ collMod: name, ...validation });
}

const STATES = ['pending', 'verified', 'configured', 'tested', 'active', 'error', 'disabled'];

export async function up0010(db: MongoDatabase): Promise<void> {
  const col = (n: string) => db.collection(n);

  // ------------------------------------------------------------ SIP trunks: Meta trunks (copy of the 0003 literal, extended)
  await ensureCollection(db, 'sip_trunks', {
    bsonType: 'object',
    required: ['_id', 'name', 'operator', 'auth_mode', 'host', 'port', 'transport', 'match_cidrs', 'codecs', 'number_format', 'max_channels', 'enabled', 'created_at', 'updated_at'],
    properties: {
      name: { bsonType: 'string', pattern: '^[a-z0-9][a-z0-9-]{1,30}$' },
      operator: { enum: ['jio', 'airtel', 'vi', 'bsnl', 'generic', 'meta'] },
      auth_mode: { enum: ['ip', 'register', 'meta'] },
      transport: { enum: ['udp', 'tcp', 'tls'] },
      port: { bsonType: 'int', minimum: 1, maximum: 65535 },
      max_channels: { bsonType: 'int', minimum: 1, maximum: 10000 },
      enabled: { bsonType: 'bool' },
      meta: { bsonType: 'object', required: ['connection_id', 'phone_number_id', 'business_number'] },
    },
  });
  await col('sip_trunks').createIndex({ name: 1 }, { unique: true });

  // ------------------------------------------------------------ connections
  await ensureCollection(db, 'meta_connections', {
    bsonType: 'object',
    required: [
      '_id', 'app_id', 'tenant_id', 'label', 'waba_id', 'phone_number_id', 'business_number', 'meta_app_id', 'messaging_account_id',
      'calling_direction', 'graph_version', 'sip', 'secrets', 'secrets_set_at', 'sip_password_sha256', 'hook_key', 'trunk_id', 'trunk_name',
      'state', 'last_good_state', 'blockers', 'last_error', 'capabilities', 'evidence', 'outbound_enabled', 'route', 'requested_by',
      'created_at', 'updated_at', 'version',
    ],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      app_id: { bsonType: 'string' },
      tenant_id: nullable('string'),
      label: { bsonType: 'string', minLength: 2, maxLength: 60 },
      waba_id: { bsonType: 'string', pattern: DIGITS },
      phone_number_id: { bsonType: 'string', pattern: DIGITS },
      business_number: { bsonType: 'string', pattern: E164 },
      meta_app_id: nullable('string'),
      messaging_account_id: nullable('string'),
      calling_direction: { enum: ['inbound', 'outbound', 'both'] },
      graph_version: { bsonType: 'string', pattern: '^v[0-9]{2}\\.0$' },
      sip: {
        bsonType: 'object',
        required: ['hostname', 'srtp', 'additional_codecs', 'webhook_delivery', 'username_form', 'identify', 'max_channels'],
        properties: {
          hostname: nullable('string'),
          srtp: { enum: ['SDES', 'DTLS'] },
          additional_codecs: { bsonType: 'array', maxItems: 2, items: { enum: ['PCMA', 'PCMU'] } },
          webhook_delivery: { bsonType: 'bool' },
          username_form: { enum: ['e164_noplus', 'e164'] },
          identify: { enum: ['header', 'ip'] },
          max_channels: { bsonType: INT, minimum: 1, maximum: 1000 },
        },
      },
      secrets: { bsonType: 'object', required: ['token_id', 'app_secret_id', 'verify_token_id', 'sip_password_id'] },
      secrets_set_at: { bsonType: 'object' },
      sip_password_sha256: nullable('string'),
      hook_key: { bsonType: 'string', pattern: '^[A-Za-z0-9_-]{43}$' },
      trunk_id: { bsonType: 'string' },
      trunk_name: { bsonType: 'string', pattern: '^wa-[0-9a-f]{8}$' },
      state: { enum: STATES },
      last_good_state: { enum: STATES.filter((s) => s !== 'error') },
      blockers: { bsonType: 'array', items: { bsonType: 'string' } },
      last_error: nullable('object'),
      capabilities: nullable('object'),
      evidence: { bsonType: 'object' },
      outbound_enabled: { bsonType: 'bool' },
      route: { bsonType: 'object', required: ['kind'], properties: { kind: { enum: ['none', 'voice_account', 'ivr', 'ai_agent'] } } },
      requested_by: { enum: ['owner', 'application'] },
      created_at: { bsonType: 'date' },
      updated_at: { bsonType: 'date' },
      version: { bsonType: INT, minimum: 0 },
    },
  });
  const mc = col('meta_connections');
  await mc.createIndex({ phone_number_id: 1 }, { unique: true });
  await mc.createIndex({ business_number: 1 }, { unique: true });
  await mc.createIndex({ hook_key: 1 }, { unique: true });
  await mc.createIndex({ trunk_name: 1 }, { unique: true });
  await mc.createIndex({ app_id: 1, created_at: 1 });

  // ------------------------------------------------------------ call permissions (one per connection and WhatsApp user)
  await ensureCollection(db, 'meta_call_permissions', {
    bsonType: 'object',
    required: ['_id', 'connection_id', 'app_id', 'wa_id', 'status', 'expires_at', 'source', 'response_source', 'event_at', 'consecutive_unanswered', 'last_connected_call_at', 'updated_at'],
    properties: {
      _id: { bsonType: 'string', pattern: '^[0-9a-f-]{36}:[1-9][0-9]{6,14}$' },
      connection_id: { bsonType: 'string' },
      app_id: { bsonType: 'string' },
      wa_id: { bsonType: 'string', pattern: E164 },
      status: { enum: ['no_permission', 'temporary', 'permanent', 'rejected', 'revoked', 'expired'] },
      expires_at: nullable('date'),
      source: { enum: ['webhook', 'relay', 'meta_live'] },
      response_source: { bsonType: ['string', 'null'], enum: ['user_action', 'automatic', null] },
      event_at: { bsonType: 'date' },
      consecutive_unanswered: { bsonType: INT, minimum: 0 },
      last_connected_call_at: nullable('date'),
      updated_at: { bsonType: 'date' },
    },
  });
  await col('meta_call_permissions').createIndex({ connection_id: 1, updated_at: -1 });
  await col('meta_call_permissions').createIndex({ app_id: 1, updated_at: -1 });

  // ------------------------------------------------------------ permission requests (35 days)
  await ensureCollection(db, 'meta_permission_requests', {
    bsonType: 'object',
    required: ['_id', 'connection_id', 'app_id', 'wa_id', 'kind', 'state', 'meta_message_id', 'error', 'requested_by', 'created_at'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      wa_id: { bsonType: 'string', pattern: E164 },
      kind: { enum: ['interactive', 'template'] },
      state: { enum: ['sent', 'failed'] },
      meta_message_id: nullable('string'),
      error: nullable('object'),
      requested_by: { enum: ['owner', 'application'] },
      created_at: { bsonType: 'date' },
    },
  });
  await col('meta_permission_requests').createIndex({ connection_id: 1, wa_id: 1, created_at: -1 });
  await col('meta_permission_requests').createIndex({ created_at: 1 }, { expireAfterSeconds: 35 * 86_400, name: 'ttl_35d' });

  // ------------------------------------------------------------ webhook dedupe and evidence (no payloads, 8 days)
  await ensureCollection(db, 'meta_webhook_events', {
    bsonType: 'object',
    required: ['_id', 'connection_id', 'field', 'kind', 'source', 'received_at'],
    properties: {
      _id: { bsonType: 'string', pattern: '^[0-9a-f]{64}$' },
      connection_id: { bsonType: 'string' },
      field: { enum: ['calls', 'messages', 'statuses', 'other'] },
      kind: { bsonType: 'string', maxLength: 40 },
      source: { enum: ['webhook', 'relay'] },
      received_at: { bsonType: 'date' },
    },
  });
  await col('meta_webhook_events').createIndex({ connection_id: 1, received_at: -1 });
  await col('meta_webhook_events').createIndex({ received_at: 1 }, { expireAfterSeconds: 8 * 86_400, name: 'ttl_8d' });

  // ------------------------------------------------------------ WACID <-> session links (90 days)
  await ensureCollection(db, 'meta_call_links', {
    bsonType: 'object',
    required: ['_id', 'connection_id', 'session_id', 'direction', 'created_at', 'updated_at'],
    properties: {
      _id: { bsonType: 'string', maxLength: 200 },
      connection_id: { bsonType: 'string' },
      session_id: nullable('string'),
      direction: { enum: ['user_initiated', 'business_initiated'] },
      meta_event: nullable('string'),
      meta_status: nullable('string'),
      duration_s: nullable(['int', 'long', 'double']),
      error_code: nullable(['int', 'long', 'double']),
      created_at: { bsonType: 'date' },
      updated_at: { bsonType: 'date' },
    },
  });
  await col('meta_call_links').createIndex({ session_id: 1 }, { partialFilterExpression: { session_id: { $type: 'string' } }, name: 'session_id_1' });
  await col('meta_call_links').createIndex({ connection_id: 1, created_at: -1 });
  await col('meta_call_links').createIndex({ created_at: 1 }, { expireAfterSeconds: 90 * 86_400, name: 'ttl_90d' });

  // ------------------------------------------------------------ outbound requests (pre-authorized business-initiated calls, 30 days)
  await ensureCollection(db, 'meta_outbound_requests', {
    bsonType: 'object',
    required: ['_id', 'app_id', 'tenant_id', 'voice_account_id', 'endpoint_id', 'connection_id', 'destination', 'state', 'refusal', 'metadata', 'created_at', 'expires_at'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      app_id: { bsonType: 'string' },
      tenant_id: nullable('string'),
      voice_account_id: { bsonType: 'string' },
      endpoint_id: { bsonType: 'string' },
      connection_id: { bsonType: 'string' },
      destination: { bsonType: 'string', pattern: E164 },
      state: { enum: ['originating', 'linked', 'refused', 'expired'] },
      refusal: nullable('string'),
      metadata: nullable('object'),
      created_at: { bsonType: 'date' },
      expires_at: { bsonType: 'date' },
    },
  });
  await col('meta_outbound_requests').createIndex({ app_id: 1, created_at: -1 });
  await col('meta_outbound_requests').createIndex({ state: 1, expires_at: 1 });
  await col('meta_outbound_requests').createIndex({ created_at: 1 }, { expireAfterSeconds: 30 * 86_400, name: 'ttl_30d' });

  // ------------------------------------------------------------ application profiles (no seed: a missing profile means the defaults)
  await ensureCollection(db, 'app_profiles', {
    bsonType: 'object',
    required: ['_id', 'kind', 'bizenly', 'waapi', 'updated_at', 'updated_by'],
    properties: {
      _id: { bsonType: 'string' },
      kind: { enum: ['bizenly', 'waapi'] },
      bizenly: nullable('object'),
      waapi: nullable('object'),
      updated_at: { bsonType: 'date' },
      updated_by: { bsonType: 'string' },
    },
  });

  // ------------------------------------------------------------ Bizenly agency / workstation fields (backfill only what is missing)
  const tenants = col('tenants');
  const bizenlyApps = (await col('applications').find({ kind: 'bizenly' }, { projection: { _id: 1 } }).toArray()).map((a) => String(a._id));
  if (bizenlyApps.length) {
    await tenants.updateMany({ app_id: { $in: bizenlyApps }, workstation_id: { $exists: false } }, [{ $set: { workstation_id: '$external_ref' } }]);
  }
  await tenants.updateMany({ workstation_id: { $exists: false } }, { $set: { workstation_id: null } });
  await tenants.createIndex({ app_id: 1, agency_id: 1 });

  const accounts = col('voice_accounts');
  const missing = { $or: [{ agency_id: { $exists: false } }, { workstation_id: { $exists: false } }] };
  if ((await accounts.countDocuments(missing, { limit: 1 })) > 0) {
    for await (const t of tenants.find({}, { projection: { _id: 1, agency_id: 1, workstation_id: 1 } })) {
      const tenantId = String(t._id);
      await accounts.updateMany({ tenant_id: tenantId, agency_id: { $exists: false } }, { $set: { agency_id: (t.agency_id as string | null | undefined) ?? null } });
      await accounts.updateMany({ tenant_id: tenantId, workstation_id: { $exists: false } }, { $set: { workstation_id: (t.workstation_id as string | null | undefined) ?? null } });
    }
    // Voice accounts whose tenant no longer exists keep explicit nulls rather than missing fields.
    await accounts.updateMany({ agency_id: { $exists: false } }, { $set: { agency_id: null } });
    await accounts.updateMany({ workstation_id: { $exists: false } }, { $set: { workstation_id: null } });
  }
  await accounts.createIndex({ app_id: 1, workstation_id: 1 });
  await accounts.createIndex({ app_id: 1, agency_id: 1 });
}
