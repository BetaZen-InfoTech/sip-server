import { randomUUID } from 'node:crypto';
import type { AnyBulkWriteOperation, Db as MongoDatabase, Document } from 'mongodb';

/**
 * 0018_bizenly_integration (0.9.0, design.md D2-D14): additive only.
 *
 * - New collections with validators (ids, enums and types are checked; extra fields are allowed, as everywhere):
 *   external_agencies, external_workstations, app_entitlements, did_reservations, did_assignment_history, did_release_jobs,
 *   did_quarantine_records, did_health_checks, channel_allocations, channel_reservations, resource_operations,
 *   integration_changes, integration_counters, integration_sync_cursors, integration_sync_logs, integration_api_logs,
 *   integration_state.
 * - `did_numbers` validator: the 0003 literal re-applied with the new lifecycle fields as OPTIONAL typed members, so every
 *   existing row stays valid.
 * - Backfills only set fields that are missing (never overwrite, never touch `_id`, never delete), in batches:
 *   DID lifecycle fields (D4), one open assignment-history row per existing allocation (D4), entitlements rows for existing
 *   Bizenly applications (D6), external_workstations / external_agencies from existing Bizenly tenants (D2).
 *
 * Idempotent: validators are re-applied, indexes are re-created with identical definitions, backfills skip what exists. A
 * release older than 0.9.0 refuses a database that has this migration (the migrator's downgrade guard), so the release is
 * built with IRREVERSIBLE_MIGRATIONS=0018_bizenly_integration (rollback = restore the pre-upgrade backup).
 */

const UUID_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const E164 = '^\\+[1-9][0-9]{6,14}$';
const EXT_ID = '^[A-Za-z0-9_.:-]{1,128}$';
const INT = ['int', 'long', 'double'];
const nullable = (t: string | string[]) => ({ bsonType: [...(Array.isArray(t) ? t : [t]), 'null'] });
const str = { bsonType: 'string' };
const date = { bsonType: 'date' };
const bool = { bsonType: 'bool' };
const uuid = { bsonType: 'string', pattern: UUID_PATTERN };
const nonNeg = { bsonType: INT, minimum: 0 };
const actor = { bsonType: 'object', required: ['type', 'id'], properties: { type: { enum: ['application', 'owner', 'system'] }, id: str } };
const BATCH = 500;

const WORKSTATION_STATUSES = ['active', 'suspended', 'archived', 'decommissioning', 'decommissioned'];
const PROVIDER_STATUSES = ['pending_activation', 'active', 'suspended', 'invalid', 'disconnected', 'unknown'];
const ALLOCATION_STATUSES = ['available', 'reserved', 'assigned', 'release_pending', 'quarantined', 'released', 'retired'];
const OPERATIONAL_STATUSES = ['ready', 'busy', 'degraded', 'unreachable', 'maintenance', 'unknown'];
const HEALTH_STATES = ['ok', 'degraded', 'invalid'];
const RELEASE_REASONS = ['released', 'transferred', 'replaced', 'decommissioned', 'owner_released', 'retired'];
const CHANGE_RESOURCE_TYPES = ['workstation', 'agency', 'did', 'channel_allocation', 'sip_endpoint', 'whatsapp_account', 'entitlements'];

/** Same behaviour as ensureCollection in migrations.ts (kept local to avoid an import cycle). */
async function ensureCollection(db: MongoDatabase, name: string, schema: Document): Promise<void> {
  const exists = (await db.listCollections({ name }, { nameOnly: true }).toArray()).length > 0;
  const validation = { validator: { $jsonSchema: schema }, validationLevel: 'strict', validationAction: 'error' };
  if (!exists) await db.createCollection(name, validation);
  else await db.command({ collMod: name, ...validation });
}

const health = {
  bsonType: 'object',
  required: ['state'],
  properties: {
    state: { enum: HEALTH_STATES },
    failure_class: nullable('string'),
    failure_reason: { bsonType: ['string', 'null'], maxLength: 300 },
    since: nullable('date'),
  },
};

/** The 0003 `did_numbers` literal (the latest effective validator) plus the optional D4 members. */
export const DID_NUMBERS_SCHEMA_0018: Document = {
  bsonType: 'object',
  required: ['_id', 'trunk_id', 'enabled', 'created_at', 'updated_at'],
  properties: {
    _id: { bsonType: 'string', pattern: E164 },
    trunk_id: { bsonType: 'string' },
    route_endpoint_id: { bsonType: ['string', 'null'] },
    enabled: { bsonType: 'bool' },
    // 0018 (optional)
    did_id: uuid,
    provider_status: { enum: PROVIDER_STATUSES },
    provider_status_source: { enum: ['owner', 'migration', 'health_check'] },
    provider_status_at: nullable('date'),
    allocation_status: { enum: ALLOCATION_STATUSES },
    operational_status: { enum: OPERATIONAL_STATUSES },
    operational_status_at: nullable('date'),
    owner_maintenance: bool,
    health,
    country: { bsonType: ['string', 'null'], pattern: '^[A-Z]{2}$' },
    region: { bsonType: ['string', 'null'], maxLength: 60 },
    number_type: { enum: ['geographic', 'mobile', 'toll_free', 'national', 'unknown'] },
    capabilities: { bsonType: 'object', required: ['inbound', 'outbound', 'caller_id'], properties: { inbound: bool, outbound: bool, caller_id: bool } },
    sharing: { enum: ['dedicated', 'shared'] },
    max_concurrent: { bsonType: [...INT, 'null'], minimum: 1 },
    monthly_cost: {
      bsonType: ['object', 'null'],
      required: ['amount_minor', 'currency'],
      properties: { amount_minor: { bsonType: INT, minimum: 0 }, currency: { bsonType: 'string', pattern: '^[A-Z]{3}$' } },
    },
    offered_app_ids: { bsonType: 'array', maxItems: 100, items: str },
    reservation_id: nullable('string'),
    quarantine_until: nullable('date'),
    last_verified_at: nullable('date'),
    last_success_at: nullable('date'),
    channel_pool_id: nullable('string'),
    meta: { bsonType: 'object' },
    version: { bsonType: INT, minimum: 0 },
  },
};

export async function up0018(db: MongoDatabase): Promise<void> {
  const col = (n: string) => db.collection(n);
  const now = new Date();

  // ------------------------------------------------------------ agencies and workstations (D2/D3)
  await ensureCollection(db, 'external_agencies', {
    bsonType: 'object',
    required: ['_id', 'app_id', 'agency_id', 'status', 'source', 'version', 'created_at', 'updated_at'],
    properties: {
      _id: uuid,
      app_id: str,
      agency_id: { bsonType: 'string', pattern: EXT_ID },
      name: { bsonType: ['string', 'null'], maxLength: 120 },
      status: { enum: ['active', 'archived'] },
      source: { enum: ['owner_mapping', 'application'] },
      version: { bsonType: INT, minimum: 1 },
      created_at: date,
      updated_at: date,
    },
  });
  await col('external_agencies').createIndex({ app_id: 1, agency_id: 1 }, { unique: true, name: 'app_agency' });

  await ensureCollection(db, 'external_workstations', {
    bsonType: 'object',
    required: ['_id', 'app_id', 'workstation_id', 'status', 'source', 'version', 'created_at', 'updated_at'],
    properties: {
      _id: uuid,
      app_id: str,
      workstation_id: { bsonType: 'string', pattern: EXT_ID },
      agency_id: nullable('string'),
      tenant_id: nullable('string'),
      status: { enum: WORKSTATION_STATUSES },
      source: { enum: ['owner_mapping', 'application'] },
      display_name: { bsonType: ['string', 'null'], maxLength: 120 },
      external_tenant_id: nullable('string'),
      subscription_id: nullable('string'),
      services: { bsonType: 'array', maxItems: 20, items: str },
      metadata: { bsonType: 'object' },
      default_incoming_did_id: nullable('string'),
      default_outgoing_did_id: nullable('string'),
      voice_account_id: nullable('string'),
      status_reason: { bsonType: ['string', 'null'], maxLength: 200 },
      suspended_at: nullable('date'),
      archived_at: nullable('date'),
      decommissioned_at: nullable('date'),
      decommission_operation_id: nullable('string'),
      version: { bsonType: INT, minimum: 1 },
      created_at: date,
      updated_at: date,
      created_by: actor,
      updated_by: actor,
    },
  });
  const ws = col('external_workstations');
  await ws.createIndex({ app_id: 1, workstation_id: 1 }, { unique: true, name: 'app_workstation' });
  await ws.createIndex({ app_id: 1, tenant_id: 1 }, { name: 'app_tenant' });
  await ws.createIndex({ app_id: 1, status: 1 }, { name: 'app_status' });
  await ws.createIndex({ app_id: 1, agency_id: 1 }, { name: 'app_agency' });

  // ------------------------------------------------------------ entitlements (D6)
  await ensureCollection(db, 'app_entitlements', {
    bsonType: 'object',
    required: ['_id', 'workstation_management', 'did_pool', 'channels_total', 'channels_committed', 'version', 'updated_at', 'updated_by'],
    properties: {
      _id: str,
      workstation_management: { enum: ['owner', 'application'] },
      max_workstations: { bsonType: INT, minimum: 0, maximum: 5000 },
      max_agencies: { bsonType: INT, minimum: 0, maximum: 1000 },
      did_self_service: bool,
      did_pool: { enum: ['offered_only', 'all_available'] },
      max_dids: nonNeg,
      allowed_operators: { bsonType: 'array', maxItems: 20, items: str },
      allowed_regions: { bsonType: 'array', maxItems: 100, items: str },
      channel_self_service: bool,
      channels_total: nonNeg,
      // the invariant channels_committed <= channels_total is kept by guarded $inc in EntitlementsService.commitChannels
      channels_committed: nonNeg,
      ai_sessions_total: nonNeg,
      translation_sessions_total: nonNeg,
      conference_legs_total: nonNeg,
      reservation_ttl_seconds: { bsonType: INT, minimum: 60, maximum: 86_400 },
      quarantine_days: { bsonType: INT, minimum: 0, maximum: 365 },
      release_active_calls: { enum: ['wait', 'terminate'] },
      allow_cross_workstation_internal_calls: bool,
      webhook_allowed_hosts: { bsonType: 'array', maxItems: 20, items: str },
      webhook_self_service: bool,
      docs_access: { enum: ['public', 'basic'] },
      version: nonNeg,
      updated_at: date,
      updated_by: str,
    },
  });

  // ------------------------------------------------------------ DID inventory: lifecycle fields (D4)
  await ensureCollection(db, 'did_numbers', DID_NUMBERS_SCHEMA_0018);
  const dids = col('did_numbers');

  await ensureCollection(db, 'did_reservations', {
    bsonType: 'object',
    required: ['_id', 'did', 'app_id', 'state', 'expires_at', 'created_at', 'created_by'],
    properties: {
      _id: uuid,
      did: { bsonType: 'string', pattern: E164 },
      did_id: nullable('string'),
      app_id: str,
      tenant_id: nullable('string'),
      workstation_id: nullable('string'),
      state: { enum: ['active', 'consumed', 'expired', 'cancelled'] },
      expires_at: date,
      created_at: date,
      created_by: actor,
      ended_at: nullable('date'),
    },
  });
  await col('did_reservations').createIndex({ state: 1, expires_at: 1 }, { name: 'state_expiry' });
  await col('did_reservations').createIndex({ app_id: 1, state: 1 }, { name: 'app_state' });

  await ensureCollection(db, 'did_assignment_history', {
    bsonType: 'object',
    required: ['_id', 'did', 'app_id', 'started_at', 'started_by'],
    properties: {
      _id: uuid,
      did: { bsonType: 'string', pattern: E164 },
      did_id: nullable('string'),
      app_id: str,
      tenant_id: nullable('string'),
      workstation_id: nullable('string'),
      agency_id: nullable('string'),
      started_at: date,
      started_by: actor,
      ended_at: nullable('date'),
      ended_by: { bsonType: ['object', 'null'] },
      end_reason: { enum: [...RELEASE_REASONS, null] },
      release_job_id: nullable('string'),
      replaces: nullable('string'),
      replaced_by: nullable('string'),
      billing_reconciled_at: nullable('date'),
      source: { enum: ['migration', 'lifecycle'] },
    },
  });
  await col('did_assignment_history').createIndex({ did: 1, started_at: -1 }, { name: 'did_started' });
  await col('did_assignment_history').createIndex({ app_id: 1, tenant_id: 1, started_at: -1 }, { name: 'app_tenant_started' });

  await ensureCollection(db, 'did_release_jobs', {
    bsonType: 'object',
    required: ['_id', 'did', 'app_id', 'state', 'reason', 'active_calls', 'created_at', 'updated_at'],
    properties: {
      _id: uuid,
      did: { bsonType: 'string', pattern: E164 },
      did_id: nullable('string'),
      app_id: str,
      tenant_id: nullable('string'),
      workstation_id: nullable('string'),
      state: { enum: ['requested', 'waiting_calls', 'cleaning', 'quarantined', 'completed', 'failed', 'cancelled'] },
      reason: { enum: RELEASE_REASONS },
      active_calls: { enum: ['wait', 'terminate'] },
      operation_id: nullable('string'),
      history_id: nullable('string'),
      steps_done: { bsonType: 'array', items: str },
      wait_deadline: nullable('date'),
      quarantine_until: nullable('date'),
      error: { bsonType: ['object', 'null'] },
      attempts: nonNeg,
      created_at: date,
      updated_at: date,
    },
  });
  await col('did_release_jobs').createIndex({ state: 1, updated_at: 1 }, { name: 'state_updated' });
  await col('did_release_jobs').createIndex({ did: 1, state: 1 }, { name: 'did_state' });

  await ensureCollection(db, 'did_quarantine_records', {
    bsonType: 'object',
    required: ['_id', 'did', 'app_id', 'started_at', 'until'],
    properties: {
      _id: uuid,
      did: { bsonType: 'string', pattern: E164 },
      did_id: nullable('string'),
      app_id: str,
      tenant_id: nullable('string'),
      release_job_id: nullable('string'),
      started_at: date,
      until: date,
      ended_at: nullable('date'),
      outcome: { enum: ['available', 'retired', 'held', null] },
      reason: { bsonType: ['string', 'null'], maxLength: 300 },
    },
  });
  await col('did_quarantine_records').createIndex({ did: 1, started_at: -1 }, { name: 'did_started' });
  await col('did_quarantine_records').createIndex({ ended_at: 1, until: 1 }, { name: 'open_until' });

  await ensureCollection(db, 'did_health_checks', {
    bsonType: 'object',
    required: ['_id', 'did', 'at', 'source', 'result', 'operational_status'],
    properties: {
      _id: uuid,
      did: { bsonType: 'string', pattern: E164 },
      did_id: nullable('string'),
      at: date,
      source: { enum: ['owner', 'application', 'system'] },
      app_id: nullable('string'),
      result: health,
      operational_status: { enum: OPERATIONAL_STATUSES },
      checks: { bsonType: 'array', maxItems: 50 },
    },
  });
  await col('did_health_checks').createIndex({ did: 1, at: -1 }, { name: 'did_at' });

  // ------------------------------------------------------------ channels (D7)
  await ensureCollection(db, 'channel_allocations', {
    bsonType: 'object',
    required: ['_id', 'app_id', 'tenant_id', 'mode', 'channels', 'burst', 'in_use', 'version', 'updated_at'],
    properties: {
      _id: str,
      app_id: str,
      tenant_id: str,
      workstation_id: nullable('string'),
      agency_id: nullable('string'),
      mode: { enum: ['dedicated', 'shared'] },
      channels: nonNeg,
      burst: nonNeg,
      inbound_max: { bsonType: [...INT, 'null'], minimum: 0 },
      outbound_max: { bsonType: [...INT, 'null'], minimum: 0 },
      cps: { bsonType: [...INT, 'null'], minimum: 1 },
      max_call_duration_sec: { bsonType: [...INT, 'null'], minimum: 1 },
      daily_minutes: { bsonType: [...INT, 'null'], minimum: 0 },
      monthly_minutes: { bsonType: [...INT, 'null'], minimum: 0 },
      ai_sessions: { ...nullable(INT), minimum: 0 },
      translation_sessions: { ...nullable(INT), minimum: 0 },
      conference_legs: { ...nullable(INT), minimum: 0 },
      ai_budget_minor: { bsonType: [...INT, 'null'], minimum: 0 },
      in_use: nonNeg,
      in_use_inbound: nonNeg,
      in_use_outbound: nonNeg,
      ai_in_use: nonNeg,
      translation_in_use: nonNeg,
      version: { bsonType: INT, minimum: 1 },
      updated_at: date,
    },
  });
  await col('channel_allocations').createIndex({ app_id: 1 }, { name: 'app' });

  await ensureCollection(db, 'channel_reservations', {
    bsonType: 'object',
    required: ['_id', 'kind', 'app_id', 'tenant_id', 'session_id', 'created_at'],
    properties: {
      _id: str,
      kind: { enum: ['call', 'ai', 'translation', 'conference_leg'] },
      token: { bsonType: 'string' },
      leg_id: { bsonType: ['string', 'null'] },
      app_id: str,
      tenant_id: str,
      did: { bsonType: ['string', 'null'], pattern: E164 },
      direction: { enum: ['inbound', 'outbound', 'internal', null] },
      session_id: str,
      max_call_duration_sec: { bsonType: [...INT, 'null'], minimum: 1 },
      created_at: date,
    },
  });
  await col('channel_reservations').createIndex({ tenant_id: 1 }, { name: 'tenant' });
  await col('channel_reservations').createIndex({ did: 1 }, { name: 'did' });
  await col('channel_reservations').createIndex({ created_at: 1 }, { name: 'created' });

  // ------------------------------------------------------------ operations (D14)
  await ensureCollection(db, 'resource_operations', {
    bsonType: 'object',
    required: ['_id', 'app_id', 'kind', 'state', 'resource', 'steps', 'created_at', 'updated_at', 'created_by'],
    properties: {
      _id: uuid,
      app_id: str,
      kind: { enum: ['did_release', 'did_replace', 'did_bulk_assign', 'workstation_decommission', 'resync'] },
      state: { enum: ['pending', 'running', 'waiting', 'succeeded', 'failed', 'cancelled'] },
      resource: { bsonType: 'object', required: ['type', 'id'], properties: { type: { enum: CHANGE_RESOURCE_TYPES }, id: str } },
      tenant_id: nullable('string'),
      workstation_id: nullable('string'),
      steps: { bsonType: 'array', maxItems: 200 },
      result: { bsonType: ['object', 'null'] },
      error: { bsonType: ['object', 'null'] },
      created_at: date,
      updated_at: date,
      created_by: actor,
    },
  });
  await col('resource_operations').createIndex({ app_id: 1, created_at: -1 }, { name: 'app_created' });
  await col('resource_operations').createIndex({ state: 1, updated_at: 1 }, { name: 'state_updated' });

  // ------------------------------------------------------------ change feed and sync (D11/D12)
  await ensureCollection(db, 'integration_changes', {
    bsonType: 'object',
    required: ['_id', 'app_id', 'seq', 'resource_type', 'resource_id', 'version', 'op', 'at'],
    properties: {
      _id: str,
      app_id: str,
      seq: { bsonType: INT, minimum: 1 },
      resource_type: { enum: CHANGE_RESOURCE_TYPES },
      resource_id: str,
      version: nonNeg,
      op: { enum: ['upsert', 'delete'] },
      tenant_id: nullable('string'),
      workstation_id: nullable('string'),
      at: date,
      data: { bsonType: ['object', 'null'] },
    },
  });
  await col('integration_changes').createIndex({ app_id: 1, seq: 1 }, { unique: true, name: 'app_seq' });
  await col('integration_changes').createIndex({ at: 1 }, { expireAfterSeconds: 30 * 86_400, name: 'ttl_30d' });

  await ensureCollection(db, 'integration_counters', { bsonType: 'object', required: ['_id', 'seq'], properties: { _id: str, seq: nonNeg } });

  await ensureCollection(db, 'integration_sync_cursors', {
    bsonType: 'object',
    required: ['_id', 'updated_at'],
    properties: {
      _id: str,
      last_cursor: { bsonType: [...INT, 'null'], minimum: 0 },
      last_changes_at: nullable('date'),
      last_snapshot_at: nullable('date'),
      last_snapshot_cursor: { bsonType: [...INT, 'null'], minimum: 0 },
      updated_at: date,
    },
  });

  await ensureCollection(db, 'integration_sync_logs', {
    bsonType: 'object',
    required: ['_id', 'app_id', 'at', 'kind', 'result'],
    properties: {
      _id: uuid,
      app_id: str,
      at: date,
      kind: { enum: ['snapshot', 'reconcile', 'resync', 'failure'] },
      result: { enum: ['ok', 'drift', 'failed'] },
      resource: nullable('string'),
      detail: { bsonType: ['string', 'null'], maxLength: 500 },
      counts: { bsonType: 'object' },
      operation_id: nullable('string'),
    },
  });
  await col('integration_sync_logs').createIndex({ app_id: 1, at: -1 }, { name: 'app_at' });

  await ensureCollection(db, 'integration_api_logs', {
    bsonType: 'object',
    required: ['_id', 'app_id', 'at', 'method', 'status', 'duration_ms'],
    properties: {
      _id: uuid,
      app_id: str,
      at: date,
      method: { bsonType: 'string', maxLength: 10 },
      route: { bsonType: ['string', 'null'], maxLength: 100 },
      path_template: { bsonType: ['string', 'null'], maxLength: 300 },
      status: { bsonType: INT, minimum: 100, maximum: 599 },
      duration_ms: nonNeg,
      tenant_id: nullable('string'),
      workstation_id: nullable('string'),
      ip: { bsonType: ['string', 'null'], maxLength: 64 },
      request_id: { bsonType: ['string', 'null'], maxLength: 100 },
      error_code: { bsonType: ['string', 'null'], maxLength: 64 },
      token_id: nullable('string'),
    },
  });
  await col('integration_api_logs').createIndex({ app_id: 1, at: -1 }, { name: 'app_at' });
  await col('integration_api_logs').createIndex({ at: 1 }, { expireAfterSeconds: 14 * 86_400, name: 'ttl_14d' });

  await ensureCollection(db, 'integration_state', {
    bsonType: 'object',
    required: ['_id', 'updated_at'],
    properties: {
      _id: str,
      first_token_at: nullable('date'),
      first_capabilities_at: nullable('date'),
      webhook_verified_at: nullable('date'),
      webhook_verified_endpoint_id: nullable('string'),
      first_snapshot_at: nullable('date'),
      activated_at: nullable('date'),
      docs_basic_hash: nullable('string'),
      docs_basic_set_at: nullable('date'),
      updated_at: date,
    },
  });

  // ------------------------------------------------------------ calls per DID (release checks, per-DID concurrency)
  await col('call_sessions').createIndex({ did: 1, state: 1 }, { partialFilterExpression: { did: { $type: 'string' } }, name: 'did_state' });

  // ============================================================ backfills (only missing fields)
  await backfillDids(db, now);
  await dids.createIndex({ did_id: 1 }, { unique: true, sparse: true, name: 'did_id_unique' });
  await dids.createIndex({ allocation_status: 1, provider_status: 1, enabled: 1 }, { name: 'allocation_provider_enabled' });
  await dids.createIndex({ offered_app_ids: 1 }, { name: 'offered_app_ids' });
  await backfillHistory(db);
  const bizenlyApps = (await col('applications').find({ kind: 'bizenly' }, { projection: { _id: 1 } }).toArray()).map((a) => String(a._id));
  await backfillEntitlements(db, bizenlyApps, now);
  await backfillWorkstations(db, bizenlyApps, now);
  await settleBackfillRace(db, now);
}

/**
 * The migration runs while the previous release may still be serving: an allocation released meanwhile leaves a DID marked 'assigned'
 * (backfillDids) or an open history row (backfillHistory) with no allocation behind it. Re-check at the very end and settle both.
 */
async function settleBackfillRace(db: MongoDatabase, now: Date): Promise<void> {
  const allocations = db.collection('did_allocations');
  const history = db.collection('did_assignment_history');
  const dids = db.collection('did_numbers');
  const stale: string[] = [];
  for await (const d of dids.find({ allocation_status: 'assigned' }, { projection: { _id: 1 } })) {
    if (!(await allocations.findOne({ _id: d._id }, { projection: { _id: 1 } }))) stale.push(String(d._id));
  }
  for (const id of stale) {
    if (await allocations.findOne({ _id: id as never }, { projection: { _id: 1 } })) continue;
    await dids.updateOne({ _id: id as never, allocation_status: 'assigned' }, { $set: { allocation_status: 'available', updated_at: now } });
  }
  for await (const h of history.find({ ended_at: null, source: 'migration' }, { projection: { _id: 1, did: 1 } })) {
    if (await allocations.findOne({ _id: h.did as never }, { projection: { _id: 1 } })) continue;
    await history.updateOne({ _id: h._id, ended_at: null }, { $set: { ended_at: now, ended_by: { type: 'system', id: 'migration-0018' }, end_reason: 'released' } });
  }
}

/** D4: lifecycle fields of every DID, each set only where it is missing. */
async function backfillDids(db: MongoDatabase, now: Date): Promise<void> {
  const dids = db.collection('did_numbers');
  const missing = (f: string) => ({ [f]: { $exists: false } });
  // Enabled DIDs were put in service by the owner: provider status active (documented); disabled ones unknown.
  await dids.updateMany({ ...missing('provider_status'), enabled: true }, { $set: { provider_status: 'active' } });
  await dids.updateMany(missing('provider_status'), { $set: { provider_status: 'unknown' } });
  await dids.updateMany(missing('provider_status_source'), { $set: { provider_status_source: 'migration' } });
  await dids.updateMany(missing('provider_status_at'), { $set: { provider_status_at: now } });
  // allocation_status: assigned where a did_allocations row exists, otherwise available.
  const allocations = db.collection('did_allocations');
  let batch: string[] = [];
  const flush = async () => {
    if (batch.length) await dids.updateMany({ _id: { $in: batch as never[] }, ...missing('allocation_status') }, { $set: { allocation_status: 'assigned' } });
    batch = [];
  };
  for await (const a of allocations.find({}, { projection: { _id: 1 } })) {
    batch.push(String(a._id));
    if (batch.length >= BATCH) await flush();
  }
  await flush();
  await dids.updateMany(missing('allocation_status'), { $set: { allocation_status: 'available' } });
  await dids.updateMany(missing('operational_status'), { $set: { operational_status: 'unknown' } });
  await dids.updateMany(missing('sharing'), { $set: { sharing: 'dedicated' } });
  await dids.updateMany(missing('capabilities'), { $set: { capabilities: { inbound: true, outbound: true, caller_id: true } } });
  await dids.updateMany(missing('offered_app_ids'), { $set: { offered_app_ids: [] } });
  await dids.updateMany(missing('version'), { $set: { version: 1 } });
  // did_id: a random uuid per DID, in batches.
  let ops: AnyBulkWriteOperation<Document>[] = [];
  for await (const d of dids.find(missing('did_id'), { projection: { _id: 1 } })) {
    ops.push({ updateOne: { filter: { _id: d._id, ...missing('did_id') }, update: { $set: { did_id: randomUUID() } } } });
    if (ops.length >= BATCH) {
      await dids.bulkWrite(ops, { ordered: false });
      ops = [];
    }
  }
  if (ops.length) await dids.bulkWrite(ops, { ordered: false });
}

/** D4: one open assignment-history row per existing allocation (started_at = allocated_at); skipped when one is open. */
async function backfillHistory(db: MongoDatabase): Promise<void> {
  const history = db.collection('did_assignment_history');
  const tenants = db.collection('tenants');
  const dids = db.collection('did_numbers');
  let page: Document[] = [];
  const flush = async () => {
    if (!page.length) return;
    const numbers = page.map((a) => String(a._id));
    const open = new Set((await history.find({ did: { $in: numbers }, ended_at: null }, { projection: { did: 1 } }).toArray()).map((h) => String(h.did)));
    const todo = page.filter((a) => !open.has(String(a._id)));
    if (todo.length) {
      const tenantIds = [...new Set(todo.map((a) => a.tenant_id).filter((t): t is string => typeof t === 'string'))];
      const ts = new Map((await tenants.find({ _id: { $in: tenantIds as never[] } }, { projection: { workstation_id: 1, agency_id: 1 } }).toArray()).map((t) => [String(t._id), t]));
      const ids = new Map((await dids.find({ _id: { $in: todo.map((a) => a._id) as never[] } }, { projection: { did_id: 1 } }).toArray()).map((d) => [String(d._id), d.did_id as string | undefined]));
      await history.insertMany(
        todo.map((a) => {
          const t = typeof a.tenant_id === 'string' ? ts.get(a.tenant_id) : undefined;
          return {
            _id: randomUUID() as never,
            did: String(a._id),
            did_id: ids.get(String(a._id)) ?? null,
            app_id: String(a.app_id),
            tenant_id: (a.tenant_id as string | null | undefined) ?? null,
            workstation_id: (t?.workstation_id as string | null | undefined) ?? null,
            agency_id: (t?.agency_id as string | null | undefined) ?? null,
            started_at: a.allocated_at instanceof Date ? a.allocated_at : new Date(0),
            started_by: { type: 'owner', id: typeof a.allocated_by === 'string' && a.allocated_by ? a.allocated_by : 'owner' },
            ended_at: null,
            ended_by: null,
            end_reason: null,
            release_job_id: null,
            replaces: null,
            replaced_by: null,
            billing_reconciled_at: null,
            source: 'migration',
          };
        }),
        { ordered: true },
      );
    }
    page = [];
  };
  for await (const a of db.collection('did_allocations').find({}, { sort: { _id: 1 } })) {
    page.push(a);
    if (page.length >= BATCH) await flush();
  }
  await flush();
}

/** D6: existing Bizenly applications keep cross-workstation internal calls (behaviour unchanged); everything else denies. */
async function backfillEntitlements(db: MongoDatabase, bizenlyApps: string[], now: Date): Promise<void> {
  const ent = db.collection('app_entitlements');
  for (const appId of bizenlyApps) {
    await ent.updateOne(
      { _id: appId as never },
      {
        $setOnInsert: {
          workstation_management: 'owner',
          max_workstations: 0,
          max_agencies: 0,
          did_self_service: false,
          did_pool: 'offered_only',
          max_dids: 0,
          allowed_operators: [],
          allowed_regions: [],
          channel_self_service: false,
          channels_total: 0,
          channels_committed: 0,
          ai_sessions_total: 0,
          translation_sessions_total: 0,
          conference_legs_total: 0,
          reservation_ttl_seconds: 900,
          quarantine_days: 7,
          release_active_calls: 'wait',
          allow_cross_workstation_internal_calls: true,
          webhook_allowed_hosts: [],
          webhook_self_service: false,
          docs_access: 'public',
          version: 1,
          updated_at: now,
          updated_by: 'migration',
        },
      },
      { upsert: true },
    );
  }
}

/** D2: one external_workstations row per existing Bizenly tenant with a workstation id (+ its agency). */
async function backfillWorkstations(db: MongoDatabase, bizenlyApps: string[], now: Date): Promise<void> {
  if (!bizenlyApps.length) return;
  const ws = db.collection('external_workstations');
  const agencies = db.collection('external_agencies');
  const accounts = db.collection('voice_accounts');
  for await (const t of db.collection('tenants').find({ app_id: { $in: bizenlyApps }, workstation_id: { $type: 'string' } }, { sort: { created_at: 1, _id: 1 } })) {
    const appId = String(t.app_id);
    const workstationId = String(t.workstation_id);
    if (!new RegExp(EXT_ID).test(workstationId)) continue;
    const agencyId = typeof t.agency_id === 'string' && t.agency_id ? t.agency_id : null;
    const created = t.created_at instanceof Date ? t.created_at : now;
    if (agencyId) {
      await agencies.updateOne(
        { app_id: appId, agency_id: agencyId },
        { $setOnInsert: { _id: randomUUID() as never, name: null, status: 'active', source: 'owner_mapping', version: 1, created_at: created, updated_at: now } },
        { upsert: true },
      );
    }
    if (await ws.findOne({ app_id: appId, workstation_id: workstationId }, { projection: { _id: 1 } })) continue;
    const primary = await accounts.findOne({ app_id: appId, tenant_id: String(t._id) }, { sort: { created_at: 1, _id: 1 }, projection: { _id: 1 } });
    const status = t.status === 'active' ? 'active' : 'suspended';
    await ws.updateOne(
      { app_id: appId, workstation_id: workstationId },
      {
        $setOnInsert: {
          _id: randomUUID() as never,
          agency_id: agencyId,
          tenant_id: String(t._id),
          status,
          source: 'owner_mapping',
          display_name: typeof t.name === 'string' ? t.name.slice(0, 120) : null,
          external_tenant_id: null,
          subscription_id: null,
          services: [],
          metadata: {},
          default_incoming_did_id: null,
          default_outgoing_did_id: null,
          voice_account_id: primary ? String(primary._id) : null,
          status_reason: status === 'suspended' ? 'tenant disabled before 0.9.0' : null,
          suspended_at: status === 'suspended' ? (t.updated_at instanceof Date ? t.updated_at : now) : null,
          archived_at: null,
          decommissioned_at: null,
          decommission_operation_id: null,
          version: 1,
          created_at: created,
          updated_at: now,
          created_by: { type: 'system', id: 'migration' },
          updated_by: { type: 'system', id: 'migration' },
        },
      },
      { upsert: true },
    );
  }
}
