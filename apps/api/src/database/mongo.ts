import { MongoClient, type ClientSession, type Collection, type Db as MongoDatabase, type Document } from 'mongodb';

/**
 * MongoDB system of record (ADR-04, revised by ADR-16). Multi-document transactions are used for
 * every flow that must commit atomically (enrollment, sign-in completion, audit append), so the
 * deployment must be a replica set: the installer runs a single-node replica set locally, and a
 * remote MongoDB must be a replica set or sharded cluster (Atlas qualifies).
 */

/** An open transaction. Pass it to every operation that must commit with the caller. */
export type Tx = ClientSession;

export const COLLECTIONS = [
  'server_settings',
  'owner_account',
  'console_tokens',
  'secrets',
  'auth_challenges',
  'otp_challenges',
  'recovery_codes',
  'admin_sessions',
  'login_throttle',
  'audit_logs',
  'counters',
  'schema_migrations',
  // 0002: domains, privileged jobs, applications, webhooks
  'domain_hosts',
  'dns_checks',
  'privileged_jobs',
  'applications',
  'app_credentials',
  'app_access_tokens',
  'webhook_endpoints',
  'webhook_deliveries',
  // 0003: SIP core
  'sip_endpoints',
  'sip_trunks',
  'did_numbers',
  'config_versions',
  // 0005: call runtime
  'call_sessions',
  'call_events',
  'recordings',
  'cdr_records',
  // 0006: app integration
  'tenants',
  'voice_accounts',
  'did_allocations',
  'app_policies',
  'call_requests',
  'usage_daily',
  'idempotency_keys',
  'event_outbox',
  'webhook_dispatches',
  // 0007: WebRTC ring sessions and devices
  'ring_sessions',
  'devices',
  // 0008: IVR, AI, translation
  'ivr_flows',
  'ivr_versions',
  'voice_prompts',
  'did_routes',
  'ivr_runs',
  'ivr_callbacks', // 0016
  'ai_providers',
  'ai_agents',
  'ai_agent_versions',
  'ai_sessions',
  'translation_sessions',
  'transcripts',
  'transcript_segments',
  'summaries',
  'ai_usage_daily',
  'ai_jobs',
  'app_ai_policies',
  // 0009: ops, billing, compliance
  'metric_samples',
  'alert_rules',
  'alert_events',
  'call_quality',
  'rate_cards',
  'usage_records',
  'usage_ledger',
  'invoices',
  'billing_reconciliations',
  'backup_jobs',
  'restore_runs',
  'release_manifests',
  'update_runs',
  'recovery_checks',
  'opt_outs',
  'compliance_requests',
  'retention_runs',
  // 0010: Phase 11 Meta WhatsApp calling, application profiles
  'meta_connections',
  'meta_call_permissions',
  'meta_permission_requests',
  'meta_webhook_events',
  'meta_call_links',
  'meta_outbound_requests',
  'app_profiles',
  // 0011: Phase 13 hardening
  'rtc_ws_tickets',
  'turn_grants',
  'fraud_limits',
  'fraud_events',
  'security_bans',
  'ai_disclosure_templates',
  // 0012: Phase 5 network, VPN, hardware, downloads
  'network_discoveries',
  'ip_allocations',
  'net_changes',
  'firewall_rules',
  'vpn_interfaces',
  'vpn_peers',
  'hardware_devices',
  'cable_links',
  'carrier_handoffs',
  'generated_artifacts',
  // 0013: setup wizard, server and SSH operations, WebAuthn, security alerts, drift, diagnostics, supervision
  'setup_steps',
  'discovery_snapshots',
  'ssh_operations',
  'webauthn_credentials',
  'webauthn_challenges',
  'security_alerts',
  'configuration_drift',
  'diagnostic_runs',
  'supervision_sessions',
  // 0014: DID-level business hours and fallback
  'did_routing',
  // 0018: Bizenly deep integration (workstations, DID lifecycle, channels, sync, operations)
  'external_agencies',
  'external_workstations',
  'app_entitlements',
  'did_reservations',
  'did_assignment_history',
  'did_release_jobs',
  'did_quarantine_records',
  'did_health_checks',
  'channel_allocations',
  'channel_allocation_history',
  'channel_reservations',
  'resource_operations',
  'integration_changes',
  'integration_counters',
  'integration_sync_cursors',
  'integration_sync_logs',
  'integration_api_logs',
  'integration_state',
] as const;
export type CollectionName = (typeof COLLECTIONS)[number];

export interface DatabaseInfo {
  version: string;
  replicaSet: string | null;
  sharded: boolean;
  transactions: boolean;
  host: string;
  tls: boolean;
}

export interface Store {
  readonly db: MongoDatabase;
  readonly client: MongoClient;
  col<T extends Document = Document>(name: CollectionName): Collection<T>;
  /** Runs fn in a multi-document transaction; fn may be re-run on transient errors, so keep it free of side effects outside the database. */
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  info(): Promise<DatabaseInfo>;
  close(): Promise<void>;
}

/** Session option for an optional transaction. */
export function inTx(tx?: Tx): { session?: ClientSession } {
  return tx ? { session: tx } : {};
}

/** Database name from the URI path, defaulting to betazen_sip. */
export function databaseNameFromUri(uri: string): string {
  const m = /^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]*)/.exec(uri);
  const name = m?.[1] ? decodeURIComponent(m[1]) : '';
  return name || 'betazen_sip';
}

/** Host part of a MongoDB URI with credentials removed (safe to display and log). */
export function redactMongoUri(uri: string): string {
  return uri.replace(/^(mongodb(?:\+srv)?:\/\/)([^@/]*@)?/, (_m, scheme: string, creds?: string) => `${scheme}${creds ? '***@' : ''}`).replace(/\?.*$/, '');
}

export class MongoStore implements Store {
  private constructor(
    readonly client: MongoClient,
    readonly db: MongoDatabase,
    private readonly ownsClient: boolean,
    private readonly displayHost: string,
  ) {}

  static async connect(uri: string, opts: { dbName?: string; appName?: string } = {}): Promise<MongoStore> {
    const client = new MongoClient(uri, {
      appName: opts.appName ?? 'betazen-sip-controller',
      maxPoolSize: 20,
      serverSelectionTimeoutMS: 10_000,
      retryWrites: true,
      // Undefined fields are omitted (not stored as null), matching canonicalJson for audit hashes.
      ignoreUndefined: true,
    });
    await client.connect();
    const dbName = opts.dbName ?? databaseNameFromUri(uri);
    return new MongoStore(client, client.db(dbName), true, redactMongoUri(uri));
  }

  col<T extends Document = Document>(name: CollectionName): Collection<T> {
    return this.db.collection<T>(name);
  }

  async transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const session = this.client.startSession();
    try {
      let result: T | undefined;
      await session.withTransaction(
        async (s) => {
          result = await fn(s);
        },
        { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, readPreference: 'primary' },
      );
      return result as T;
    } finally {
      await session.endSession();
    }
  }

  async info(): Promise<DatabaseInfo> {
    const admin = this.db.admin();
    const [build, hello] = await Promise.all([admin.command({ buildInfo: 1 }), admin.command({ hello: 1 })]);
    const replicaSet = typeof hello.setName === 'string' ? hello.setName : null;
    const sharded = hello.msg === 'isdbgrid';
    return {
      version: String(build.version),
      replicaSet,
      sharded,
      transactions: replicaSet !== null || sharded,
      host: this.displayHost,
      tls: this.client.options.tls === true,
    };
  }

  async close(): Promise<void> {
    if (this.ownsClient) await this.client.close();
  }
}

/** True for MongoDB duplicate-key errors (unique index violations). */
export function isDuplicateKey(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 11000;
}
