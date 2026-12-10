import type { Db as MongoDatabase, Document } from 'mongodb';
import { ALERT_RULE_DEFS } from '../monitoring/model';

/**
 * 0009_ops_billing: monitoring samples, alert rules and events, call quality, rate cards, usage
 * records, the append-only ledger, usage statements, backup/restore/update bookkeeping, recovery
 * checks and compliance records. Every operation is idempotent: collection validators are
 * re-applied, indexes are re-created with identical definitions, seeds use $setOnInsert only so
 * nothing the owner changed is ever overwritten.
 */

const UUID_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const nullable = (type: string | string[]) => ({ bsonType: [...(Array.isArray(type) ? type : [type]), 'null'] });
const NUM = ['int', 'long', 'double', 'decimal'];
const INT = ['int', 'long'];
const num = (extra: Document = {}) => ({ bsonType: NUM, ...extra });
const int = (extra: Document = {}) => ({ bsonType: INT, ...extra });
// Whole numbers above 2^31 are stored as BSON double by the driver; integrality is enforced in code.
const MICROS = { bsonType: ['int', 'long', 'double'] };

/** Same behaviour as ensureCollection in migrations.ts (kept local to avoid an import cycle). */
async function ensureCollection(db: MongoDatabase, name: string, schema?: Document): Promise<void> {
  const exists = (await db.listCollections({ name }, { nameOnly: true }).toArray()).length > 0;
  const validation = schema ? { validator: { $jsonSchema: schema }, validationLevel: 'strict', validationAction: 'error' } : {};
  if (!exists) await db.createCollection(name, validation);
  else if (schema) await db.command({ collMod: name, ...validation });
}

const KINDS = ['call_leg', 'did_rental', 'recording_storage', 'ai_tokens', 'ai_audio', 'translation'];
const USAGE_ID = '^(leg:[^:]{1,80}:[^:]{1,80}|cdr:[0-9a-f]{64}|did:\\+[0-9]{7,15}:[0-9]{4}-[0-9]{2}-[0-9]{2}|rec:[a-z0-9-]{1,40}:[0-9]{4}-[0-9]{2}-[0-9]{2}|ext:[a-z0-9_]{1,20}:[A-Za-z0-9._:-]{1,120})$';

const rated = {
  bsonType: ['object', 'null'],
  properties: {
    card_id: { bsonType: 'string' },
    card_version: int(),
    rule_id: { bsonType: 'string' },
    currency: { enum: ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD'] },
    billable_units: num(),
    amount_micros: MICROS,
  },
};

export async function up0009(db: MongoDatabase): Promise<void> {
  const col = (n: string) => db.collection(n);
  const at = new Date();

  // ------------------------------------------------------------ monitoring
  await ensureCollection(db, 'metric_samples', {
    bsonType: 'object',
    required: ['_id', 'at', 'g'],
    properties: {
      _id: { bsonType: 'string', pattern: '^m:[0-9]{1,12}$' },
      at: { bsonType: 'date' },
      g: { bsonType: 'object' },
      errors: { bsonType: 'array', maxItems: 20, items: { bsonType: 'string' } },
    },
  });
  await col('metric_samples').createIndex({ at: 1 }, { expireAfterSeconds: 14 * 86_400, name: 'ttl_14d' });

  await ensureCollection(db, 'alert_rules', {
    bsonType: 'object',
    required: ['_id', 'kind', 'enabled', 'notify', 'for_s', 'repeat_s', 'updated_at', 'updated_by'],
    properties: {
      _id: { bsonType: 'string', pattern: '^[a-z][a-z0-9_.]{2,63}$' },
      kind: { enum: ALERT_RULE_DEFS.map((r) => r.id) },
      enabled: { bsonType: 'bool' },
      notify: { bsonType: 'bool' },
      warn: nullable(NUM),
      crit: nullable(NUM),
      for_s: int({ minimum: 0, maximum: 86_400 }),
      repeat_s: int({ minimum: 300, maximum: 604_800 }),
      builtin: { enum: [true] },
      updated_at: { bsonType: 'date' },
      updated_by: { bsonType: 'string' },
    },
  });
  for (const r of ALERT_RULE_DEFS) {
    await col('alert_rules').updateOne(
      { _id: r.id as never },
      { $setOnInsert: { kind: r.id, enabled: true, notify: true, warn: r.warn, crit: r.crit, for_s: r.forS, repeat_s: r.repeatS, builtin: true, updated_at: at, updated_by: 'system' } },
      { upsert: true },
    );
  }

  await ensureCollection(db, 'alert_events', {
    bsonType: 'object',
    required: ['_id', 'rule_id', 'dedupe_key', 'labels', 'state', 'severity', 'summary', 'started_at', 'last_seen_at', 'notify_state', 'notifications'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      rule_id: { bsonType: 'string' },
      dedupe_key: { bsonType: 'string', maxLength: 200 },
      labels: { bsonType: 'object' },
      state: { enum: ['firing', 'resolved'] },
      severity: { enum: ['warning', 'critical'] },
      value: nullable(NUM),
      threshold: nullable(NUM),
      summary: { bsonType: 'string', maxLength: 300 },
      started_at: { bsonType: 'date' },
      last_seen_at: { bsonType: 'date' },
      resolved_at: nullable('date'),
      acked_at: nullable('date'),
      acked_by: nullable('string'),
      notify_state: { enum: ['pending', 'sent', 'blocked_smtp', 'failed', 'suppressed_quiet', 'suppressed_maintenance', 'disabled'] },
      notifications: {
        bsonType: 'array',
        maxItems: 20,
        items: {
          bsonType: 'object',
          required: ['at', 'kind', 'result'],
          properties: { at: { bsonType: 'date' }, kind: { enum: ['firing', 'repeat', 'escalated', 'resolved'] }, result: { bsonType: 'string' }, error: nullable('string') },
        },
      },
      expires_at: nullable('date'),
    },
  });
  const ev = col('alert_events');
  // One open event per dedupe key: concurrent evaluations cannot open duplicates.
  await ev.createIndex({ dedupe_key: 1 }, { unique: true, partialFilterExpression: { state: 'firing' }, name: 'one_firing' });
  await ev.createIndex({ state: 1, started_at: -1 });
  await ev.createIndex({ started_at: -1 });
  await ev.createIndex({ expires_at: 1 }, { expireAfterSeconds: 0, name: 'ttl_expires_at' });

  await ensureCollection(db, 'call_quality', {
    bsonType: 'object',
    required: ['_id', 'session_id', 'channel_id', 'samples', 'poor', 'updated_at'],
    properties: {
      session_id: { bsonType: 'string' },
      channel_id: { bsonType: 'string' },
      trunk: nullable('string'),
      endpoint: nullable('string'),
      samples: int({ minimum: 0 }),
      poor: { bsonType: 'bool' },
      updated_at: { bsonType: 'date' },
    },
  });
  await col('call_quality').createIndex({ session_id: 1 });
  await col('call_quality').createIndex({ updated_at: -1 });
  await col('call_quality').createIndex({ updated_at: 1 }, { expireAfterSeconds: 30 * 86_400, name: 'ttl_30d' });

  // ------------------------------------------------------------ billing
  await ensureCollection(db, 'rate_cards', {
    bsonType: 'object',
    required: ['_id', 'name', 'kind', 'scope_key', 'currency', 'version', 'state', 'rounding', 'rules', 'created_at', 'created_by'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      name: { bsonType: 'string', minLength: 1, maxLength: 80 },
      kind: { enum: ['cost', 'price'] },
      scope_key: { bsonType: 'string', pattern: '^(trunk:(\\*|[a-z0-9][a-z0-9_-]{0,39})|app:(\\*|[0-9a-f-]{36}))$' },
      currency: { enum: ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD'] },
      version: int({ minimum: 1 }),
      state: { enum: ['draft', 'active', 'retired'] },
      effective_from: nullable('date'),
      effective_to: nullable('date'),
      rounding: {
        bsonType: 'object',
        required: ['increment_s', 'minimum_s'],
        properties: { increment_s: int({ minimum: 1, maximum: 3600 }), minimum_s: int({ minimum: 0, maximum: 3600 }) },
      },
      rules: {
        bsonType: 'array',
        maxItems: 500,
        items: {
          bsonType: 'object',
          required: ['id', 'usage_kind', 'direction', 'leg', 'prefix', 'unit', 'rate_micros', 'connect_fee_micros'],
          properties: {
            id: { bsonType: 'string', maxLength: 40 },
            usage_kind: { enum: KINDS },
            direction: { enum: ['inbound', 'outbound', 'internal', 'any'] },
            leg: { enum: ['trunk', 'endpoint', 'any'] },
            prefix: { bsonType: 'string', pattern: '^(\\+[0-9]{0,15})?$' },
            unit: { enum: ['minute', 'second', 'day', 'gb_month', 'call', 'k_tokens'] },
            rate_micros: { ...MICROS, minimum: 0, maximum: 1e12 },
            connect_fee_micros: { ...MICROS, minimum: 0, maximum: 1e12 },
          },
        },
      },
      notes: { bsonType: 'string', maxLength: 500 },
      supersedes_id: nullable('string'),
      created_at: { bsonType: 'date' },
      created_by: { bsonType: 'string' },
      activated_at: nullable('date'),
      activated_by: nullable('string'),
    },
  });
  const rc = col('rate_cards');
  await rc.createIndex({ kind: 1, name: 1, version: 1 }, { unique: true });
  await rc.createIndex({ kind: 1, scope_key: 1, state: 1, effective_from: -1 });
  await rc.createIndex({ kind: 1, scope_key: 1 }, { unique: true, partialFilterExpression: { state: 'active' }, name: 'one_active_per_scope' });

  await ensureCollection(db, 'usage_records', {
    bsonType: 'object',
    required: ['_id', 'kind', 'source', 'occurred_at', 'period', 'quantity', 'quantity_unit', 'status', 'rating_rev', 'created_at', 'updated_at'],
    properties: {
      _id: { bsonType: 'string', pattern: USAGE_ID },
      kind: { enum: KINDS },
      source: { enum: ['runtime', 'cdr', 'runtime+cdr', 'snapshot', 'external'] },
      occurred_at: { bsonType: 'date' },
      ended_at: nullable('date'),
      period: { bsonType: 'string', pattern: '^[0-9]{4}-[0-9]{2}$' },
      app_id: nullable('string'),
      tenant_id: nullable('string'),
      session_id: nullable('string'),
      channel_id: nullable('string'),
      trunk: nullable('string'),
      endpoint: nullable('string'),
      direction: { enum: ['inbound', 'outbound', 'internal', null] },
      leg_kind: { enum: ['trunk', 'endpoint', null] },
      number_prefix: { bsonType: ['string', 'null'], maxLength: 8 },
      number_hmac: { bsonType: ['string', 'null'], pattern: '^[0-9a-f]{64}$' },
      quantity: num({ minimum: 0 }),
      quantity_unit: { enum: ['second', 'day', 'byte_day', 'token', 'second_audio'] },
      runtime_seconds: nullable(INT),
      cdr_billsec: nullable(INT),
      status: { enum: ['provisional', 'final', 'unrated', 'excluded'] },
      flags: { bsonType: 'array', items: { enum: ['no_cdr', 'billsec_mismatch', 'cdr_only', 'no_cost_rule', 'no_price_rule', 'currency_mismatch'] } },
      rating: { bsonType: 'object', properties: { cost: rated, price: rated } },
      rating_rev: int({ minimum: 0 }),
      rated_at: nullable('date'),
      created_at: { bsonType: 'date' },
      updated_at: { bsonType: 'date' },
    },
  });
  const ur = col('usage_records');
  await ur.createIndex({ app_id: 1, period: 1, kind: 1 });
  await ur.createIndex({ status: 1, occurred_at: 1 });
  await ur.createIndex({ session_id: 1 }, { partialFilterExpression: { session_id: { $type: 'string' } } });
  await ur.createIndex({ trunk: 1, period: 1 }, { partialFilterExpression: { trunk: { $type: 'string' } } });
  await ur.createIndex({ period: 1, kind: 1 });

  await ensureCollection(db, 'usage_ledger', {
    bsonType: 'object',
    required: ['_id', 'side', 'entry_type', 'kind', 'period', 'currency', 'amount_micros', 'units', 'created_at', 'created_by'],
    properties: {
      _id: { bsonType: 'string', maxLength: 260 },
      usage_id: nullable('string'),
      side: { enum: ['cost', 'price'] },
      entry_type: { enum: ['charge', 'reversal', 'adjustment'] },
      reverses: nullable('string'),
      app_id: nullable('string'),
      tenant_id: nullable('string'),
      trunk: nullable('string'),
      kind: { bsonType: 'string' },
      period: { bsonType: 'string', pattern: '^[0-9]{4}-[0-9]{2}$' },
      currency: { enum: ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD'] },
      amount_micros: MICROS,
      units: num(),
      card: { bsonType: ['object', 'null'] },
      reason: { bsonType: ['string', 'null'], maxLength: 300 },
      created_at: { bsonType: 'date' },
      created_by: { bsonType: 'string' },
    },
  });
  const lg = col('usage_ledger');
  await lg.createIndex({ side: 1, app_id: 1, period: 1 });
  await lg.createIndex({ side: 1, trunk: 1, period: 1 });
  await lg.createIndex({ usage_id: 1 });
  await lg.createIndex({ period: 1, side: 1 });

  await ensureCollection(db, 'invoices', {
    bsonType: 'object',
    required: ['_id', 'number', 'app_id', 'period', 'currency', 'state', 'lines', 'subtotal_micros', 'tax_bps', 'tax_micros', 'total_micros', 'ledger_count', 'ledger_checksum', 'issued_at', 'issued_by'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      number: { bsonType: 'string', pattern: '^[A-Z]{1,6}-[0-9]{4}-[0-9]{6}$' },
      app_id: { bsonType: 'string' },
      period: { bsonType: 'string', pattern: '^[0-9]{4}-[0-9]{2}$' },
      currency: { enum: ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD'] },
      state: { enum: ['issued', 'void'] },
      lines: {
        bsonType: 'array',
        maxItems: 200,
        items: {
          bsonType: 'object',
          required: ['kind', 'description', 'quantity', 'unit', 'amount_micros'],
          properties: { kind: { bsonType: 'string' }, description: { bsonType: 'string', maxLength: 120 }, quantity: num(), unit: { bsonType: 'string' }, amount_micros: MICROS },
        },
      },
      subtotal_micros: MICROS,
      tax_bps: int({ minimum: 0, maximum: 10_000 }),
      tax_label: { bsonType: 'string', maxLength: 40 },
      tax_micros: MICROS,
      total_micros: MICROS,
      ledger_count: int({ minimum: 0 }),
      ledger_checksum: { bsonType: 'string', pattern: '^[0-9a-f]{64}$' },
      issued_at: { bsonType: 'date' },
      issued_by: { bsonType: 'string' },
      voided_at: nullable('date'),
      voided_by: nullable('string'),
      void_reason: { bsonType: ['string', 'null'], maxLength: 300 },
    },
  });
  const inv = col('invoices');
  await inv.createIndex({ number: 1 }, { unique: true });
  await inv.createIndex({ app_id: 1, period: 1, currency: 1 }, { unique: true, partialFilterExpression: { state: 'issued' }, name: 'one_issued_per_period' });
  await inv.createIndex({ issued_at: -1 });

  await ensureCollection(db, 'billing_reconciliations', {
    bsonType: 'object',
    required: ['_id', 'period', 'trunk', 'computed_cost_micros', 'currency', 'status', 'updated_at', 'updated_by'],
    properties: {
      _id: { bsonType: 'string', maxLength: 80 },
      period: { bsonType: 'string', pattern: '^[0-9]{4}-[0-9]{2}$' },
      trunk: { bsonType: 'string' },
      computed_cost_micros: MICROS,
      currency: { enum: ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD'] },
      statement_micros: nullable(MICROS.bsonType),
      variance_micros: nullable(INT),
      counts: { bsonType: 'object' },
      status: { enum: ['open', 'matched', 'variance'] },
      note: { bsonType: 'string', maxLength: 500 },
      updated_at: { bsonType: 'date' },
      updated_by: { bsonType: 'string' },
    },
  });
  await col('billing_reconciliations').createIndex({ period: 1 });

  // ------------------------------------------------------------ backups, restore, updates, recovery (Builder B owns the documents)
  await ensureCollection(db, 'backup_jobs', {
    bsonType: 'object',
    required: ['_id', 'kind', 'state', 'include_recordings', 'started_at', 'requested_by', 'updated_at'],
    properties: {
      _id: { bsonType: 'string', pattern: '^bk-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}$' },
      kind: { enum: ['scheduled', 'manual', 'pre_upgrade', 'pre_restore'] },
      state: { enum: ['running', 'local_ok', 'failed', 'pruned', 'deleted', 'missing'] },
      include_recordings: { bsonType: 'bool' },
      bytes: nullable(INT),
      sha256: { bsonType: ['string', 'null'], pattern: '^[0-9a-f]{64}$' },
      components: {
        bsonType: 'array',
        items: { bsonType: 'object', required: ['name'], properties: { name: { enum: ['database', 'config', 'asterisk', 'recordings'] }, bytes: nullable(INT), files: nullable(INT), detail: { bsonType: ['object', 'null'] } } },
      },
      recipients: {
        bsonType: 'array',
        maxItems: 4,
        items: { bsonType: 'object', required: ['type', 'fingerprint'], properties: { type: { enum: ['server', 'owner_passphrase', 'owner_key'] }, fingerprint: { bsonType: 'string', maxLength: 32 }, key_version: nullable('string') } },
      },
      release: nullable('string'),
      migrations: { bsonType: 'array', items: { bsonType: 'string' } },
      started_at: { bsonType: 'date' },
      finished_at: nullable('date'),
      error: { bsonType: ['string', 'null'], maxLength: 500 },
      requested_by: { bsonType: 'string' },
      verify: {
        bsonType: 'object',
        properties: { state: { enum: ['never', 'running', 'ok', 'failed'] }, at: nullable('date'), run_id: nullable('string') },
      },
      offsite: {
        bsonType: 'object',
        properties: { state: { enum: ['disabled', 'pending', 'uploading', 'uploaded', 'failed', 'deleted'] }, key: nullable('string'), at: nullable('date'), attempts: int({ minimum: 0 }), error: nullable('string') },
      },
      updated_at: { bsonType: 'date' },
    },
  });
  const bj = col('backup_jobs');
  await bj.createIndex({ state: 1, started_at: -1 });
  await bj.createIndex({ kind: 1, started_at: -1 });
  await bj.createIndex({ 'offsite.state': 1, started_at: 1 });
  await bj.createIndex({ started_at: -1 });

  await ensureCollection(db, 'restore_runs', {
    bsonType: 'object',
    required: ['_id', 'mode', 'backup_id', 'scope', 'state', 'requested_by', 'created_at', 'updated_at'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      mode: { enum: ['drill', 'restore'] },
      backup_id: { bsonType: 'string' },
      scope: { bsonType: 'array', items: { enum: ['database', 'asterisk', 'recordings', 'master_key'] } },
      state: { bsonType: 'string' },
      pre_snapshot_id: nullable('string'),
      drain: { bsonType: ['object', 'null'] },
      result: { bsonType: ['object', 'null'] },
      error: nullable('string'),
      requested_by: { bsonType: 'string' },
      created_at: { bsonType: 'date' },
      updated_at: { bsonType: 'date' },
      finished_at: nullable('date'),
      active_lock: { enum: [true] },
    },
  });
  await col('restore_runs').createIndex({ active_lock: 1 }, { unique: true, partialFilterExpression: { active_lock: true }, name: 'one_active' });
  await col('restore_runs').createIndex({ created_at: -1 });

  await ensureCollection(db, 'release_manifests', {
    bsonType: 'object',
    required: ['_id', 'raw', 'signature', 'key_fingerprint', 'verified_at', 'source', 'channel', 'fetched_at'],
    properties: {
      _id: { bsonType: 'string', pattern: '^[0-9]+\\.[0-9]+\\.[0-9]+$' },
      raw: { bsonType: 'string', maxLength: 262_144 },
      signature: { bsonType: 'string', maxLength: 200 },
      key_fingerprint: { bsonType: 'string', pattern: '^[0-9a-f]{64}$' },
      verified_at: { bsonType: 'date' },
      source: { enum: ['url', 'inbox'] },
      source_url: { bsonType: ['string', 'null'], maxLength: 300 },
      channel: { bsonType: 'string' },
      fetched_at: { bsonType: 'date' },
    },
  });
  await col('release_manifests').createIndex({ fetched_at: -1 });

  await ensureCollection(db, 'update_runs', {
    bsonType: 'object',
    required: ['_id', 'kind', 'from_version', 'to_version', 'state', 'requested_by', 'created_at', 'updated_at'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      kind: { enum: ['upgrade', 'rollback_code', 'rollback_restore'] },
      from_version: { bsonType: 'string' },
      to_version: { bsonType: 'string' },
      from_release_dir: nullable('string'),
      to_release_dir: nullable('string'),
      state: { bsonType: 'string' },
      backup_id: nullable('string'),
      drain: { bsonType: ['object', 'null'] },
      migrations_before: { bsonType: 'array', items: { bsonType: 'string' } },
      migrations_after: { bsonType: ['array', 'null'] },
      steps: { bsonType: 'array', maxItems: 50 },
      error: nullable('string'),
      requested_by: { bsonType: 'string' },
      created_at: { bsonType: 'date' },
      updated_at: { bsonType: 'date' },
      finished_at: nullable('date'),
      active_lock: { enum: [true] },
    },
  });
  await col('update_runs').createIndex({ active_lock: 1 }, { unique: true, partialFilterExpression: { active_lock: true }, name: 'one_active' });
  await col('update_runs').createIndex({ created_at: -1 });

  await ensureCollection(db, 'recovery_checks', {
    bsonType: 'object',
    required: ['_id', 'status', 'evidence', 'checked_at'],
    properties: {
      status: { enum: ['ok', 'warn', 'fail', 'blocked', 'unknown'] },
      evidence: { bsonType: 'string', maxLength: 500 },
      checked_at: { bsonType: 'date' },
      attested_at: nullable('date'),
      attested_by: nullable('string'),
      attest_note: { bsonType: ['string', 'null'], maxLength: 300 },
      attest_expires_at: nullable('date'),
    },
  });

  // ------------------------------------------------------------ compliance
  await ensureCollection(db, 'opt_outs', {
    bsonType: 'object',
    required: ['_id', 'scope', 'source', 'reason', 'created_at', 'created_by'],
    properties: {
      _id: { bsonType: 'string', pattern: '^\\+[1-9][0-9]{6,14}$' },
      scope: { enum: ['all', 'automated'] },
      source: { enum: ['owner', 'application', 'import'] },
      app_id: nullable('string'),
      reason: { bsonType: 'string', maxLength: 200 },
      created_at: { bsonType: 'date' },
      created_by: { bsonType: 'string' },
      expires_at: nullable('date'),
    },
  });
  await col('opt_outs').createIndex({ app_id: 1, created_at: -1 }, { partialFilterExpression: { app_id: { $type: 'string' } } });
  await col('opt_outs').createIndex({ created_at: -1 });
  await col('opt_outs').createIndex({ expires_at: 1 }, { expireAfterSeconds: 0, partialFilterExpression: { expires_at: { $type: 'date' } }, name: 'ttl_expires_at' });

  await ensureCollection(db, 'compliance_requests', {
    bsonType: 'object',
    required: ['_id', 'type', 'subject_hmac', 'subject_masked', 'state', 'requested_by', 'created_at'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      type: { enum: ['erasure', 'export'] },
      subject_hmac: { bsonType: 'string', pattern: '^[0-9a-f]{64}$' },
      subject_masked: { bsonType: 'string', maxLength: 40 },
      state: { enum: ['pending', 'running', 'completed', 'partial', 'failed'] },
      counts: { bsonType: 'object' },
      error: nullable('string'),
      requested_by: { bsonType: 'string' },
      created_at: { bsonType: 'date' },
      finished_at: nullable('date'),
      export_token_hash: { bsonType: ['string', 'null'], pattern: '^[0-9a-f]{64}$' },
      export_expires_at: nullable('date'),
    },
  });
  await col('compliance_requests').createIndex({ created_at: -1 });

  await ensureCollection(db, 'retention_runs', {
    bsonType: 'object',
    required: ['_id', 'trigger', 'policy', 'counts', 'started_at', 'state'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      trigger: { enum: ['schedule', 'owner'] },
      policy: { bsonType: 'object' },
      counts: { bsonType: 'object' },
      errors: { bsonType: 'array', maxItems: 20 },
      started_at: { bsonType: 'date' },
      finished_at: nullable('date'),
      state: { enum: ['running', 'completed', 'failed'] },
    },
  });
  await col('retention_runs').createIndex({ started_at: -1 });
  await col('retention_runs').createIndex({ started_at: 1 }, { expireAfterSeconds: 365 * 86_400, name: 'ttl_365d' });

  // ------------------------------------------------------------ indexes on earlier collections
  await col('call_sessions').createIndex({ ended_at: 1, _id: 1 }, { partialFilterExpression: { ended_at: { $type: 'date' } }, name: 'rating_cursor' });
  await col('cdr_records').createIndex({ ingested_at: 1, _id: 1 }, { name: 'rating_cursor' });
  await col('recordings').createIndex({ state: 1, started_at: 1 });

  // ------------------------------------------------------------ settings (never overwritten)
  const settings: [string, unknown][] = [
    ['monitoring.settings', { collectIntervalS: 15, persistIntervalS: 60 }],
    ['alerts.settings', { emailTo: null, quietHours: { enabled: false, start: '22:00', end: '07:00', tz: 'Asia/Kolkata' }, criticalBypassQuiet: true, maxEmailsPerHour: 20 }],
    ['billing.settings', { defaultCurrency: 'INR', taxBps: 0, taxLabel: '', provisionalGraceMin: 15, billsecToleranceS: 2, invoicePrefix: 'BZ' }],
    ['billing.cursor', { sessions: { t: null, id: null }, cdr: { t: null, id: null }, snapshotsDay: null }],
    ['backup.settings', { schedule: 'off', includeRecordings: false, keepLast: 7, keepDays: 14, appliedAt: null }],
    ['update.settings', { releaseBaseUrl: null, channel: 'stable', appliedAt: null }],
    ['compliance.settings', { aiDisclosure: { required: true, text: '' }, recordingDisclosureNote: '', retention: { callSessionsDays: null, cdrDays: null, usageRecordsDays: null, paused: false } }],
    ['ops.maintenance', { active: false, kind: null, runId: null, since: null }],
  ];
  for (const [key, value] of settings) {
    await col('server_settings').updateOne({ _id: key as never }, { $setOnInsert: { value, updated_at: at, updated_by: 'system' } }, { upsert: true });
  }
}
