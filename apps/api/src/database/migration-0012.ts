import type { Db as MongoDatabase, Document } from 'mongodb';

/**
 * 0012_network_hw (Phase 5): network discovery snapshots, the CIDR planner, staged network changes,
 * owner firewall rules, WireGuard interfaces and peers, hardware inventory, cables, carrier handoffs
 * and generated artifacts. Every operation is idempotent: validators are re-applied, indexes are
 * re-created with identical definitions and seeds use $setOnInsert only (owner data is never overwritten).
 */

const UUID_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const HEX64 = '^[0-9a-f]{64}$';
const CIDR_PATTERN = '^([0-9]{1,3}\\.){3}[0-9]{1,3}/[0-9]{1,2}$';
const IPV4_PATTERN = '^([0-9]{1,3}\\.){3}[0-9]{1,3}$';
const WG_KEY_PATTERN = '^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$';
const LABEL_PATTERN = '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$';
const nullable = (type: string | string[]) => ({ bsonType: [...(Array.isArray(type) ? type : [type]), 'null'] });
const INT = ['int', 'long'];
const int = (extra: Document = {}) => ({ bsonType: INT, ...extra });
const nint = (extra: Document = {}) => ({ bsonType: [...INT, 'null'], ...extra });
const UINT = { bsonType: ['int', 'long', 'double'], minimum: 0, maximum: 4_294_967_295 };

async function ensureCollection(db: MongoDatabase, name: string, schema?: Document): Promise<void> {
  const exists = (await db.listCollections({ name }, { nameOnly: true }).toArray()).length > 0;
  const validation = schema ? { validator: { $jsonSchema: schema }, validationLevel: 'strict', validationAction: 'error' } : {};
  if (!exists) await db.createCollection(name, validation);
  else if (schema) await db.command({ collMod: name, ...validation });
}

const DAY = 86_400;

export async function up0012(db: MongoDatabase): Promise<void> {
  const col = (n: string) => db.collection(n);
  const at = new Date();

  // ------------------------------------------------------------ discovery
  await ensureCollection(db, 'network_discoveries', {
    bsonType: 'object',
    required: ['_id', 'at', 'sha256', 'job_id', 'data', 'raw_bytes'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      at: { bsonType: 'date' },
      sha256: { bsonType: 'string', pattern: HEX64 },
      job_id: { bsonType: 'string' },
      data: { bsonType: 'object' },
      raw_bytes: int({ minimum: 0 }),
    },
  });
  await col('network_discoveries').createIndex({ at: -1 }, { name: 'at_desc' });
  await col('network_discoveries').createIndex({ at: 1 }, { expireAfterSeconds: 30 * DAY, name: 'ttl_30d' });

  // ------------------------------------------------------------ planner
  await ensureCollection(db, 'ip_allocations', {
    bsonType: 'object',
    required: ['_id', 'cidr', 'start', 'end', 'prefix', 'purpose', 'source', 'label', 'state', 'created_at', 'updated_at', 'created_by'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      cidr: { bsonType: 'string', pattern: CIDR_PATTERN },
      start: UINT,
      end: UINT,
      prefix: int({ minimum: 0, maximum: 32 }),
      purpose: { enum: ['mgmt_vpn', 'office_vpn', 'vps_private', 'office_lan', 'mgmt_lan', 'reserved', 'carrier', 'observed'] },
      source: { enum: ['planned', 'observed', 'carrier_supplied', 'owner_declared'] },
      label: { bsonType: 'string', maxLength: 80 },
      owner_kind: { enum: ['vpn_interface', 'carrier_handoff', 'discovery', 'owner', 'hardware', null] },
      owner_id: nullable('string'),
      state: { enum: ['active', 'released'] },
      created_at: { bsonType: 'date' },
      updated_at: { bsonType: 'date' },
      created_by: { bsonType: 'string' },
    },
  });
  const alloc = col('ip_allocations');
  await alloc.createIndex({ cidr: 1 }, { unique: true, partialFilterExpression: { state: 'active', source: 'planned' }, name: 'uniq_planned_cidr' });
  await alloc.createIndex({ state: 1, start: 1, end: 1 });
  await alloc.createIndex({ owner_kind: 1, owner_id: 1 });
  await alloc.createIndex({ purpose: 1, state: 1 });

  // ------------------------------------------------------------ staged changes
  await ensureCollection(db, 'net_changes', {
    bsonType: 'object',
    required: ['_id', 'kind', 'state', 'summary', 'preview', 'spec_redacted', 'spec_sha256', 'rollback_seconds', 'created_by', 'created_at', 'updated_at'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      kind: { enum: ['firewall', 'wireguard', 'admin_access'] },
      state: { enum: ['staging', 'awaiting_confirmation', 'committed', 'rolled_back', 'failed'] },
      summary: { bsonType: 'string', maxLength: 200 },
      preview: { bsonType: 'object' },
      spec_redacted: {},
      spec_sha256: { bsonType: 'string', pattern: HEX64 },
      rollback_seconds: int({ minimum: 0, maximum: 1800 }),
      deadline: nullable('date'),
      requester_ip: nullable('string'),
      job_ids: { bsonType: 'object' },
      ref: nullable('object'),
      rolled_back_by: { enum: ['timer', 'owner', 'verify_failed', null] },
      error: { bsonType: ['string', 'null'], maxLength: 500 },
      checks: { bsonType: 'array', maxItems: 40 },
      created_by: { bsonType: 'string' },
      created_at: { bsonType: 'date' },
      updated_at: { bsonType: 'date' },
      finished_at: nullable('date'),
      active_lock: { enum: [true] },
    },
  });
  const nc = col('net_changes');
  await nc.createIndex({ active_lock: 1 }, { unique: true, partialFilterExpression: { active_lock: true }, name: 'one_pending_change' });
  await nc.createIndex({ created_at: -1 });
  await nc.createIndex({ kind: 1, created_at: -1 });
  await nc.createIndex({ finished_at: 1 }, { expireAfterSeconds: 180 * DAY, partialFilterExpression: { finished_at: { $type: 'date' } }, name: 'ttl_settled_180d' });

  // ------------------------------------------------------------ owner firewall rules
  await ensureCollection(db, 'firewall_rules', {
    bsonType: 'object',
    required: ['_id', 'key', 'action', 'proto', 'from', 'enabled', 'created_at', 'updated_at', 'created_by'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      key: { bsonType: 'string', maxLength: 120 },
      action: { enum: ['allow', 'deny'] },
      proto: { enum: ['tcp', 'udp', 'any'] },
      port: { bsonType: ['string', 'null'], pattern: '^[0-9]{1,5}(:[0-9]{1,5})?$' },
      from: { bsonType: 'string', maxLength: 20 },
      iface: { enum: ['wg-bzmgmt', 'wg-bzoffice', null] },
      note: { bsonType: ['string', 'null'], maxLength: 120 },
      enabled: { bsonType: 'bool' },
      created_at: { bsonType: 'date' },
      updated_at: { bsonType: 'date' },
      created_by: { bsonType: 'string' },
    },
  });
  await col('firewall_rules').createIndex({ key: 1 }, { unique: true });
  await col('firewall_rules').createIndex({ created_at: 1 });

  // ------------------------------------------------------------ WireGuard
  await ensureCollection(db, 'vpn_interfaces', {
    bsonType: 'object',
    required: ['_id', 'ifname', 'enabled', 'listen_port', 'revision', 'state', 'updated_at', 'updated_by'],
    properties: {
      _id: { enum: ['mgmt', 'office'] },
      ifname: { enum: ['wg-bzmgmt', 'wg-bzoffice'] },
      enabled: { bsonType: 'bool' },
      allocation_id: nullable('string'),
      address: nullable('string'),
      listen_port: int({ minimum: 1024, maximum: 65535 }),
      mtu: nint({ minimum: 1280, maximum: 1500 }),
      endpoint_host: nullable('string'),
      public_key: nullable('string'),
      revision: int({ minimum: 0 }),
      applied_revision: nint(),
      state: { enum: ['not_configured', 'pending_apply', 'active', 'disabled'] },
      updated_at: { bsonType: 'date' },
      updated_by: { bsonType: 'string' },
    },
  });
  await col('vpn_interfaces').createIndex({ ifname: 1 }, { unique: true });
  await col('vpn_interfaces').createIndex({ listen_port: 1 }, { unique: true });

  await ensureCollection(db, 'vpn_peers', {
    bsonType: 'object',
    required: ['_id', 'interface_id', 'name', 'kind', 'address', 'address_num', 'public_key', 'key_origin', 'state', 'created_at', 'updated_at'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      interface_id: { enum: ['mgmt', 'office'] },
      name: { bsonType: 'string', minLength: 1, maxLength: 60 },
      kind: { enum: ['owner_device', 'office_router', 'other'] },
      address: { bsonType: 'string', pattern: IPV4_PATTERN },
      address_num: UINT,
      public_key: { bsonType: 'string', pattern: WG_KEY_PATTERN },
      key_origin: { enum: ['peer_generated', 'server_generated'] },
      psk_secret_name: nullable('string'),
      extra_allowed_ips: { bsonType: 'array', maxItems: 32, items: { bsonType: 'string', pattern: CIDR_PATTERN } },
      endpoint: nullable('string'),
      keepalive: nint({ minimum: 0, maximum: 120 }),
      device_id: nullable('string'),
      state: { enum: ['pending_apply', 'active', 'pending_revoke', 'revoked'] },
      live: { enum: [true] },
      applied_revision: nint(),
      last_diagnostic: nullable('object'),
      created_at: { bsonType: 'date' },
      updated_at: { bsonType: 'date' },
      rotated_at: nullable('date'),
      revoked_at: nullable('date'),
    },
  });
  const peers = col('vpn_peers');
  await peers.createIndex({ interface_id: 1, address: 1 }, { unique: true, partialFilterExpression: { live: true }, name: 'uniq_live_address' });
  await peers.createIndex({ public_key: 1 }, { unique: true, partialFilterExpression: { live: true }, name: 'uniq_live_key' });
  await peers.createIndex({ interface_id: 1, state: 1 });
  await peers.createIndex({ revoked_at: 1 }, { expireAfterSeconds: 90 * DAY, partialFilterExpression: { revoked_at: { $type: 'date' } }, name: 'ttl_revoked_90d' });

  // ------------------------------------------------------------ hardware
  await ensureCollection(db, 'hardware_devices', {
    bsonType: 'object',
    required: ['_id', 'kind', 'model', 'label', 'os', 'ports', 'config', 'created_at', 'updated_at'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      kind: { enum: ['switch', 'router', 'ont', 'server', 'workstation', 'other'] },
      model: { bsonType: 'string', maxLength: 40 },
      label: { bsonType: 'string', pattern: LABEL_PATTERN },
      vendor: { bsonType: ['string', 'null'], maxLength: 40 },
      os: { enum: ['routeros', 'swos', 'unknown', 'none'] },
      ros_version: nullable('string'),
      serial: { bsonType: ['string', 'null'], maxLength: 64 },
      operator: { enum: ['jio', 'airtel', 'vi', 'bsnl', 'other', null] },
      mgmt: nullable('object'),
      bridge_name: nullable('string'),
      ports: { bsonType: 'array', maxItems: 64 },
      verification: nullable('object'),
      api: nullable('object'),
      config: { bsonType: 'object' },
      created_at: { bsonType: 'date' },
      updated_at: { bsonType: 'date' },
    },
  });
  await col('hardware_devices').createIndex({ label: 1 }, { unique: true });
  await col('hardware_devices').createIndex({ kind: 1 });

  await ensureCollection(db, 'cable_links', {
    bsonType: 'object',
    required: ['_id', 'code', 'ends', 'a', 'b', 'cable', 'created_at', 'updated_at'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      code: { bsonType: 'string', pattern: '^C[0-9]{2,3}$' },
      ends: { bsonType: 'array', minItems: 2, maxItems: 2, items: { bsonType: 'string' } },
      a: { bsonType: 'object' },
      b: { bsonType: 'object' },
      cable: { enum: ['cat6', 'cat5e', 'cat6a', 'fiber_sm', 'fiber_mm', 'dac', 'sfp_rj45', 'other'] },
      speed: { enum: ['100M', '1G', '2.5G', '10G', '25G', 'auto', null] },
      color: { bsonType: ['string', 'null'], maxLength: 20 },
      note: { bsonType: ['string', 'null'], maxLength: 120 },
      created_at: { bsonType: 'date' },
      updated_at: { bsonType: 'date' },
    },
  });
  await col('cable_links').createIndex({ ends: 1 }, { unique: true });
  await col('cable_links').createIndex({ code: 1 }, { unique: true });

  await ensureCollection(db, 'carrier_handoffs', {
    bsonType: 'object',
    required: ['_id', 'operator', 'label', 'handoff_type', 'carrier', 'activated', 'created_at', 'updated_at'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      operator: { enum: ['jio', 'airtel', 'vi', 'bsnl', 'other'] },
      label: { bsonType: 'string', pattern: LABEL_PATTERN },
      handoff_type: { enum: ['ethernet_untagged', 'ethernet_tagged', 'managed_cpe', 'direct_router', 'carrier_cloud_sip'] },
      local_vlan: nint({ minimum: 2, maximum: 4094 }),
      carrier: { bsonType: 'object' },
      carrier_reference: nullable('object'),
      switch: nullable('object'),
      router: nullable('object'),
      transport_port: nint({ minimum: 5071, maximum: 5079 }),
      activated: { bsonType: 'bool' },
      activated_at: nullable('date'),
      verified_at: nullable('date'),
      last_diagnostic: nullable('object'),
      created_at: { bsonType: 'date' },
      updated_at: { bsonType: 'date' },
    },
  });
  const ho = col('carrier_handoffs');
  await ho.createIndex({ label: 1 }, { unique: true });
  await ho.createIndex({ transport_port: 1 }, { unique: true, partialFilterExpression: { transport_port: { $gte: 5071 } }, name: 'uniq_transport_port' });
  await ho.createIndex({ local_vlan: 1 }, { unique: true, partialFilterExpression: { local_vlan: { $gte: 2 } }, name: 'uniq_local_vlan' });

  // ------------------------------------------------------------ Downloads Center
  await ensureCollection(db, 'generated_artifacts', {
    bsonType: 'object',
    required: ['_id', 'kind', 'format', 'filename', 'title', 'target', 'profile', 'secret_bearing', 'source_hash', 'created_by', 'created_at', 'expires_at', 'download_count'],
    properties: {
      _id: { bsonType: 'string', pattern: UUID_PATTERN },
      kind: { bsonType: 'string', maxLength: 40 },
      format: { enum: ['rsc', 'conf', 'json', 'yaml', 'sh', 'svg', 'html', 'md', 'csv', 'txt'] },
      filename: { bsonType: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$' },
      title: { bsonType: 'string', maxLength: 120 },
      target: { bsonType: 'object' },
      profile: { bsonType: 'object' },
      secret_bearing: { bsonType: 'bool' },
      content: nullable('string'),
      content_template: nullable('string'),
      secret_name: nullable('string'),
      sha256: { bsonType: ['string', 'null'], pattern: HEX64 },
      bytes: nint({ minimum: 0 }),
      source_hash: { bsonType: 'string', pattern: HEX64 },
      created_by: { bsonType: 'string' },
      created_at: { bsonType: 'date' },
      expires_at: { bsonType: 'date' },
      download_count: int({ minimum: 0 }),
      last_downloaded_at: nullable('date'),
      consumed_at: nullable('date'),
    },
  });
  const ga = col('generated_artifacts');
  await ga.createIndex({ expires_at: 1 }, { expireAfterSeconds: 0, name: 'ttl_expiry' });
  await ga.createIndex({ kind: 1, created_at: -1 });
  await ga.createIndex({ 'target.id': 1, created_at: -1 });
  await ga.createIndex({ secret_name: 1 }, { partialFilterExpression: { secret_name: { $type: 'string' } }, name: 'secret_name_partial' });

  // ------------------------------------------------------------ seeds (never overwrite the owner's values)
  const settings = col('server_settings');
  await settings.updateOne({ _id: 'network.settings' as never }, { $setOnInsert: { value: { rollbackSeconds: 300, poolCidr: '10.240.0.0/16' }, updated_at: at, updated_by: 'system' } }, { upsert: true });
  await settings.updateOne({ _id: 'network.admin_access' as never }, { $setOnInsert: { value: { mode: 'open', allow: [] }, updated_at: at, updated_by: 'system' } }, { upsert: true });
  const vi = col('vpn_interfaces');
  for (const [id, ifname, port] of [['mgmt', 'wg-bzmgmt', 51820], ['office', 'wg-bzoffice', 51821]] as const) {
    await vi.updateOne(
      { _id: id as never },
      { $setOnInsert: { ifname, enabled: false, allocation_id: null, address: null, listen_port: port, mtu: null, endpoint_host: null, public_key: null, revision: 0, applied_revision: null, state: 'not_configured', updated_at: at, updated_by: 'system' } },
      { upsert: true },
    );
  }
}
