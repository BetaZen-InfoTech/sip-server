import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { connect as tlsConnect } from 'node:tls';
import type { ApplicationDoc, ApplicationService } from '../../apps/application.service';
import type { EventBus, PublicEventType } from '../../apps/contracts';
import type { TenancyService } from '../../apps/tenancy.service';
import { isDuplicateKey, type Store } from '../../database/mongo';
import type { JobService, RequestMeta } from '../../jobs/job.service';
import type { AuditLog } from '../../security/audit-log';
import type { SecretVault } from '../../security/secret-vault';
import { AriError, type AriClient } from '../../telephony/ari-client';
import type { ConfigVersionDoc, SipService } from '../../telephony/sip.service';
import { TrunkPassword } from '../../telephony/sip-model';
import type { MetaSipProfile } from '../../telephony/meta-sip';
import { MetaGraphClient, MetaGraphError, type MetaHttpTransport } from './graph-client';
import type { MetaIpRangeService } from './ip-ranges.service';
import {
  CreateMetaConnectionInput,
  META_DEFAULT_GRAPH_VERSION,
  META_MAX_CONNECTIONS,
  MetaCredentialsInput,
  MetaError,
  MetaRouteInput,
  ProvisionMetaInput,
  UpdateMetaConnectionInput,
  appConnectionView,
  bicBlocked,
  computeBlockers,
  connectionView,
  nextState,
  scrub,
  trunkSig,
  type BlockerContext,
  type MetaAppConnectionView,
  type MetaBlocker,
  type MetaCapabilities,
  type MetaCheck,
  type MetaCheckId,
  type MetaConnectionDoc,
  type MetaConnectionView,
  type MetaFacts,
  type MetaPermissionDoc,
  type MetaRoute,
  type MetaState,
} from './model';

/**
 * WhatsApp (Meta) connections (ADR-51, ADR-58): create and provision, credentials, evidence-based
 * checks, the configure/enable/disable lifecycle against Meta's Graph API, routing and deletion.
 * Missing Meta credentials keep a connection `pending` with explicit blockers; nothing here ever
 * reports success it did not read back from Meta, Asterisk or the database.
 */

const EV_CONNECTION = 'whatsapp.connection.updated' as unknown as PublicEventType;
const RANK = { pending: 0, verified: 1, configured: 2, tested: 3, active: 4 } as const;

interface SettingDoc {
  _id: string;
  value: unknown;
  updated_at: Date;
  updated_by: string;
}
interface HostDoc {
  role: string;
  fqdn: string;
  enabled: boolean;
  dns_status?: string;
  cert_ready?: boolean;
}

export type MetaActor = { type: 'owner' | 'application'; id: string };

export interface MetaConnectionServiceDeps {
  store: Store;
  vault: SecretVault;
  audit: AuditLog;
  jobs: JobService;
  sip: SipService;
  tenancy: TenancyService;
  apps: ApplicationService;
  sipProfile: MetaSipProfile;
  ipRanges: MetaIpRangeService;
  bus: EventBus;
  ari: () => AriClient | null;
  now: () => Date;
  log: (level: 'warn' | 'error', msg: string) => void;
  transport?: MetaHttpTransport;
  tlsProbe?: (host: string, port: number) => Promise<{ ok: boolean; detail: string }>;
}

/** Real TLS handshake against the local listener with the Meta host as SNI; chain and host name are verified. */
export function defaultTlsProbe(host: string, port: number, timeoutMs = 4000): Promise<{ ok: boolean; detail: string }> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r: { ok: boolean; detail: string }) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(r);
    };
    const sock = tlsConnect({ host: '127.0.0.1', port, servername: host, rejectUnauthorized: true, minVersion: 'TLSv1.2', timeout: timeoutMs }, () => {
      const c = sock.getPeerCertificate();
      finish({ ok: true, detail: `certificate valid for ${host}${c?.valid_to ? `, expires ${c.valid_to}` : ''}` });
    });
    sock.on('timeout', () => finish({ ok: false, detail: 'the TLS listener did not answer in time' }));
    sock.on('error', (e: NodeJS.ErrnoException) => finish({ ok: false, detail: e.code === 'ECONNREFUSED' ? `nothing listens on TCP ${port}` : `TLS handshake failed (${e.code ?? e.message.slice(0, 80)})` }));
  });
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
const todayKey = (d: Date): string => d.toISOString().slice(0, 10);

const APP_MAX_CONNECTIONS = 10;
const APP_MAX_CONNECTIONS_PER_TENANT = 2;

export class MetaConnectionService {
  private readonly d: MetaConnectionServiceDeps;
  private trunkNames: { at: number; set: Set<string> } | null = null;
  private changeHook: ((next: MetaConnectionDoc, prev: MetaConnectionDoc) => Promise<void>) | null = null;

  constructor(d: MetaConnectionServiceDeps) {
    this.d = d;
  }

  /** Called after every stored change of a connection (the Bizenly change feed and whatsapp.sip.activated); failures never reach the caller. */
  useChangeHook(hook: (next: MetaConnectionDoc, prev: MetaConnectionDoc) => Promise<void>): void {
    this.changeHook = hook;
  }

  private col() {
    return this.d.store.col<MetaConnectionDoc>('meta_connections');
  }
  private settings() {
    return this.d.store.col<SettingDoc>('server_settings');
  }

  // ------------------------------------------------------------------------ lookups

  async getDoc(id: string): Promise<MetaConnectionDoc> {
    const c = await this.col().findOne({ _id: id });
    if (!c) throw new MetaError(404, 'not_found', 'WhatsApp connection not found');
    return c;
  }

  /** A connection of this application (never reveals that an id exists for another application). */
  async getForApp(appId: string, id: string, allowedTenants: string[] | null = null): Promise<MetaConnectionDoc> {
    const c = await this.col().findOne({ _id: id, app_id: appId });
    if (!c || (allowedTenants && (c.tenant_id === null || !allowedTenants.includes(c.tenant_id)))) throw new MetaError(404, 'not_found', 'WhatsApp connection not found');
    return c;
  }

  async byIdOrNull(id: string): Promise<MetaConnectionDoc | null> {
    return this.col().findOne({ _id: id });
  }

  async byHookKey(key: string): Promise<MetaConnectionDoc | null> {
    return this.col().findOne({ hook_key: key });
  }

  async byTrunkName(name: string): Promise<MetaConnectionDoc | null> {
    return this.col().findOne({ trunk_name: name });
  }

  /** Names of all Meta trunks, cached for 60 s and dropped on every change (the call runtime asks synchronously). */
  async refreshTrunkNames(): Promise<void> {
    const rows = await this.col().find({}, { projection: { trunk_name: 1 } }).toArray();
    this.trunkNames = { at: Date.now(), set: new Set(rows.map((r) => r.trunk_name)) };
  }
  isMetaTrunk(name: string): boolean {
    return this.trunkNames?.set.has(name) ?? false;
  }
  private invalidate(): void {
    void this.refreshTrunkNames().catch(() => undefined);
  }

  async list(): Promise<MetaConnectionDoc[]> {
    return this.col().find({}, { sort: { created_at: 1 } }).toArray();
  }

  async listForApp(appId: string, allowedTenants: string[] | null = null): Promise<MetaConnectionDoc[]> {
    const rows = await this.col().find({ app_id: appId }, { sort: { created_at: 1 } }).toArray();
    return allowedTenants ? rows.filter((c) => c.tenant_id !== null && allowedTenants.includes(c.tenant_id)) : rows;
  }

  // ------------------------------------------------------------------------ facts and views

  /** Shared platform facts (domain hosts, certificate host, ranges, runtime mode, latest applied revision), read once per request. */
  async platformFacts(): Promise<Omit<BlockerContext, 'trunkApplied' | 'hasToken' | 'hasAppSecret'> & { latestApplied: ConfigVersionDoc | null; sipMetaFqdn: string | null; ipRangesAt: Date | null; sipMetaDnsOk: boolean }> {
    const [host, active, mode, ranges, applied] = await Promise.all([
      this.d.store.col<HostDoc>('domain_hosts').findOne({ role: 'sip-meta' }),
      this.settings().findOne({ _id: 'domains.active' }),
      this.settings().findOne({ _id: 'calls.runtime_mode' }),
      this.d.ipRanges.confirmed(),
      this.d.store.col<ConfigVersionDoc>('config_versions').findOne({ kind: 'asterisk', status: 'applied' }, { sort: { revision: -1 } }),
    ]);
    const api = (active?.value as { apiHost?: string | null } | undefined)?.apiHost ?? null;
    return {
      sipMetaHostEnabled: !!host?.enabled,
      apiHost: api,
      tlsHost: this.d.sipProfile.tlsHost(),
      ipRangesConfirmed: !!ranges,
      runtimeMode: mode?.value === 'direct' ? 'direct' : 'controlled',
      latestApplied: applied,
      sipMetaFqdn: host?.enabled ? host.fqdn : null,
      ipRangesAt: ranges ? new Date(ranges.confirmed_at) : null,
      sipMetaDnsOk: host?.dns_status === 'ok' || host?.cert_ready === true,
    };
  }

  private blockerCtx(c: MetaConnectionDoc, f: Awaited<ReturnType<MetaConnectionService['platformFacts']>>): BlockerContext {
    return {
      sipMetaHostEnabled: f.sipMetaHostEnabled,
      apiHost: f.apiHost,
      tlsHost: f.tlsHost,
      ipRangesConfirmed: f.ipRangesConfirmed,
      runtimeMode: f.runtimeMode,
      trunkApplied: f.latestApplied ? f.latestApplied.files.pjsip.includes(`[trunk-${c.trunk_name}]`) && (c.evidence.applied_sig == null || c.evidence.applied_sig === trunkSig(c)) : null,
      hasToken: c.secrets.token_id !== null,
      hasAppSecret: c.secrets.app_secret_id !== null,
    };
  }

  callbackUrl(c: Pick<MetaConnectionDoc, 'hook_key'>, apiHost: string | null): string | null {
    return apiHost ? `https://${apiHost}/v1/integrations/meta/webhook/${c.hook_key}` : null;
  }

  async view(c: MetaConnectionDoc, facts?: Awaited<ReturnType<MetaConnectionService['platformFacts']>>): Promise<MetaConnectionView> {
    const f = facts ?? (await this.platformFacts());
    const app = await this.d.store.col<ApplicationDoc>('applications').findOne({ _id: c.app_id }, { projection: { name: 1, kind: 1 } });
    return connectionView(c, { appName: app?.name ?? '(deleted application)', appKind: app?.kind ?? 'custom', callbackUrl: this.callbackUrl(c, f.apiHost), blockers: computeBlockers(c, this.blockerCtx(c, f)), today: todayKey(this.d.now()) });
  }

  async views(rows: MetaConnectionDoc[]): Promise<MetaConnectionView[]> {
    const f = await this.platformFacts();
    return Promise.all(rows.map((c) => this.view(c, f)));
  }

  async appView(c: MetaConnectionDoc, facts?: Awaited<ReturnType<MetaConnectionService['platformFacts']>>): Promise<MetaAppConnectionView> {
    const f = facts ?? (await this.platformFacts());
    return appConnectionView(c, this.callbackUrl(c, f.apiHost), computeBlockers(c, this.blockerCtx(c, f)));
  }

  /** What the owner still has to do after an application provisioned a connection (text, no secrets). */
  async ownerActionsRequired(c: MetaConnectionDoc): Promise<string[]> {
    const f = await this.platformFacts();
    const b = new Set(computeBlockers(c, this.blockerCtx(c, f)));
    const out: string[] = [];
    if (b.has('credentials_missing') || b.has('app_secret_missing')) out.push('Enter the Meta access token and app secret in WhatsApp calling (admin panel).');
    if (b.has('sip_host_missing')) out.push('Enable the sip-meta host in Domains and SSL.');
    if (b.has('tls_not_ready')) out.push('Issue and install the sip-meta certificate (WhatsApp calling, TLS).');
    if (b.has('meta_ip_ranges_missing')) out.push("Fetch and confirm Meta's IP ranges (WhatsApp calling, Meta IP ranges).");
    if (b.has('api_host_missing')) out.push('Activate the API host so Meta can reach the webhook URL.');
    out.push('Run the checks, configure SIP at Meta, apply the SIP configuration and activate the connection.');
    return out;
  }

  private async publishState(c: MetaConnectionDoc): Promise<void> {
    try {
      const f = await this.platformFacts();
      await this.d.bus.publish({
        appId: c.app_id,
        tenantId: c.tenant_id,
        type: EV_CONNECTION,
        data: { connectionId: c._id, phoneNumberId: c.phone_number_id, state: c.state, blockers: computeBlockers(c, this.blockerCtx(c, f)) },
        dedupeKey: `conn:${c._id}:${c.version}`,
      });
    } catch (err) {
      this.d.log('warn', `whatsapp.connection.updated could not be published: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Writes a patch, bumps the version, and publishes an event when the state or the blockers changed. */
  private async save(c: MetaConnectionDoc, set: Partial<MetaConnectionDoc>, opts: { silent?: boolean } = {}): Promise<MetaConnectionDoc> {
    const next: MetaConnectionDoc = { ...c, ...set, updated_at: this.d.now(), version: c.version + 1 };
    if (set.last_good_state === undefined && set.state && set.state !== 'error' && set.state !== 'pending' && set.state !== c.state) next.last_good_state = set.state === 'disabled' ? c.last_good_state : set.state;
    const { _id, ...rest } = next;
    void _id;
    await this.col().updateOne({ _id: c._id }, { $set: rest });
    if (this.changeHook) await this.changeHook(next, c).catch(() => undefined);
    if (!opts.silent && (next.state !== c.state || JSON.stringify(next.blockers) !== JSON.stringify(c.blockers))) await this.publishState(next);
    return next;
  }

  // ------------------------------------------------------------------------ create

  private async eligibility(app: ApplicationDoc, input: { phoneNumberId: string; wabaId: string; businessNumber: string; tenantId: string | null }): Promise<{ tenantId: string | null; direction: 'inbound' | 'outbound' | 'both' }> {
    if (app.status === 'disabled') throw new MetaError(409, 'conflict', 'the application is disabled');
    const m = app.mapping as Record<string, unknown>;
    const mismatch = (path: string, message: string) => new MetaError(422, 'validation_failed', message, { fields: [{ path, message }] });
    let direction: 'inbound' | 'outbound' | 'both' = 'inbound';
    let tenantId = input.tenantId;
    switch (app.kind) {
      case 'meta_whatsapp':
        if (m.phoneNumberId !== input.phoneNumberId) throw mismatch('phoneNumberId', 'the phone number id does not match the application mapping');
        if (m.wabaId !== input.wabaId) throw mismatch('wabaId', 'the WABA id does not match the application mapping');
        if (m.businessNumber !== input.businessNumber) throw mismatch('businessNumber', 'the business number does not match the application mapping');
        if (m.callingDirection === 'inbound' || m.callingDirection === 'outbound' || m.callingDirection === 'both') direction = m.callingDirection;
        break;
      case 'waapi':
        if (m.connectionType !== 'official_cloud_api') throw new MetaError(409, 'qr_session_not_supported', 'QR-linked WhatsApp sessions cannot place or receive WhatsApp calls; only numbers on the official WhatsApp Business Platform (Cloud API) can');
        if (m.phoneNumberId !== input.phoneNumberId) throw mismatch('phoneNumberId', 'the phone number id does not match the application mapping');
        if (m.wabaId !== input.wabaId) throw mismatch('wabaId', 'the WABA id does not match the application mapping');
        break;
      case 'bizenly':
        if (!tenantId) throw mismatch('tenantId', 'a Bizenly connection belongs to a workstation tenant: tenantId is required');
        break;
      default:
        throw new MetaError(422, 'app_not_eligible', 'only Meta WhatsApp, WAapi (official Cloud API) and Bizenly applications can have WhatsApp calling connections');
    }
    if (app.kind === 'meta_whatsapp' || app.kind === 'waapi') {
      if (!tenantId) {
        const t = await this.d.store.col<{ _id: string }>('tenants').findOne({ app_id: app._id, external_ref: input.phoneNumberId });
        tenantId = t?._id ?? null;
      }
    }
    if (tenantId) await this.d.tenancy.usableTenant(app, tenantId); // 404 / 403 tenant_disabled / tenant_not_mapped (TenancyError)
    return { tenantId, direction };
  }

  async create(raw: unknown, actor: MetaActor, meta: RequestMeta = {}, opts: { defaults?: { direction?: 'inbound' | 'outbound' | 'both' } } = {}): Promise<MetaConnectionDoc> {
    const input = CreateMetaConnectionInput.parse(raw);
    const app = await this.d.apps.get(input.appId).catch(() => {
      throw new MetaError(404, 'not_found', 'application not found');
    });
    if ((await this.col().countDocuments({})) >= META_MAX_CONNECTIONS) throw new MetaError(409, 'conflict', `at most ${META_MAX_CONNECTIONS} WhatsApp connections are supported`);
    const el = await this.eligibility(app, input);
    const id = randomUUID();
    const trunkName = `wa-${randomBytes(4).toString('hex')}`;
    const now = this.d.now();
    const host = await this.d.store.col<HostDoc>('domain_hosts').findOne({ role: 'sip-meta', enabled: true });
    const verifyToken = randomBytes(32).toString('base64url');
    const direction = opts.defaults?.direction ?? (app.kind === 'meta_whatsapp' ? el.direction : input.callingDirection);
    const sip = {
      hostname: host?.fqdn ?? null,
      srtp: input.sip.srtp,
      additional_codecs: input.sip.additionalCodecs,
      webhook_delivery: input.sip.webhookDelivery,
      username_form: input.sip.usernameForm,
      identify: input.sip.identify,
      max_channels: input.sip.maxChannels,
    };
    let doc!: MetaConnectionDoc;
    try {
      await this.d.store.transaction(async (tx) => {
        const verify = await this.d.vault.put(`meta:${id}:verify_token`, 'meta-webhook-verify-token', verifyToken, tx);
        const trunkId = await this.d.sipProfile.createTrunk({ connectionId: id, trunkName, phoneNumberId: input.phoneNumberId, businessNumber: input.businessNumber, maxChannels: sip.max_channels, sip }, tx);
        doc = {
          _id: id,
          app_id: app._id,
          tenant_id: el.tenantId,
          label: input.label,
          waba_id: input.wabaId,
          phone_number_id: input.phoneNumberId,
          business_number: input.businessNumber,
          meta_app_id: input.metaAppId,
          messaging_account_id: input.messagingAccountId,
          calling_direction: direction,
          graph_version: input.graphVersion ?? META_DEFAULT_GRAPH_VERSION,
          sip,
          secrets: { token_id: null, app_secret_id: null, verify_token_id: verify.id, sip_password_id: null },
          secrets_set_at: { token: null, app_secret: null, sip_password: null },
          sip_password_sha256: null,
          hook_key: randomBytes(32).toString('base64url'),
          trunk_id: trunkId,
          trunk_name: trunkName,
          state: 'pending',
          last_good_state: 'pending',
          blockers: [],
          last_error: null,
          capabilities: null,
          evidence: { webhook_verified_at: null, last_signed_event_at: null, signature_failures: { day: todayKey(now), count: 0 }, tls_ok_at: null, applied_revision: null, last_inbound_answered_at: null, last_outbound_answered_at: null },
          outbound_enabled: false,
          route: { kind: 'none' },
          requested_by: actor.type,
          created_at: now,
          updated_at: now,
          version: 1,
        };
        await this.col().insertOne(doc, { session: tx });
        await this.d.audit.append(
          { actorType: actor.type, actorId: actor.id, action: 'meta.connection.created', targetType: 'meta_connection', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { appId: app._id, phoneNumberId: input.phoneNumberId, trunk: trunkName, requestedBy: actor.type } },
          tx,
        );
      });
    } catch (err) {
      await this.d.vault.delete(`meta:${id}:verify_token`).catch(() => undefined);
      if (isDuplicateKey(err)) throw new MetaError(409, 'conflict', 'a WhatsApp connection for this phone number id or business number already exists');
      throw err;
    }
    this.invalidate();
    return doc;
  }

  /** /v1: idempotent per (application, phone number id). */
  async provisionFromApp(app: ApplicationDoc, raw: unknown, meta: RequestMeta = {}, allowedTenants: string[] | null = null): Promise<{ connection: MetaConnectionDoc; created: boolean }> {
    const body = ProvisionMetaInput.parse(raw);
    // A tenant-bound token may only provision inside its own tenants; a foreign tenant looks like an unknown one.
    if (allowedTenants && (!body.tenantId || !allowedTenants.includes(body.tenantId))) throw new MetaError(404, 'not_found', 'tenant not found');
    const existing = await this.col().findOne({ phone_number_id: body.phoneNumberId });
    if (existing) {
      // No existence oracle: an application not mapped to this number gets the eligibility answer, never 'already connected'.
      if (existing.app_id !== app._id) await this.eligibility(app, { phoneNumberId: body.phoneNumberId, wabaId: body.wabaId, businessNumber: body.businessNumber, tenantId: body.tenantId ?? null });
      if (existing.app_id !== app._id) throw new MetaError(409, 'conflict', 'this phone number is already connected');
      if ((existing.tenant_id ?? null) !== (body.tenantId ?? null)) throw new MetaError(409, 'conflict', 'this phone number is already connected');
      return { connection: existing, created: false };
    }
    // An application may not use up the owner's global connection limit: small caps per application and per tenant.
    if ((await this.col().countDocuments({ app_id: app._id })) >= APP_MAX_CONNECTIONS) throw new MetaError(409, 'conflict', `an application may provision at most ${APP_MAX_CONNECTIONS} WhatsApp connections`);
    if (body.tenantId && (await this.col().countDocuments({ app_id: app._id, tenant_id: body.tenantId })) >= APP_MAX_CONNECTIONS_PER_TENANT) throw new MetaError(409, 'conflict', `a tenant may provision at most ${APP_MAX_CONNECTIONS_PER_TENANT} WhatsApp connections`);
    const connection = await this.create(
      { appId: app._id, tenantId: body.tenantId ?? null, label: `WhatsApp ${body.businessNumber}`.slice(0, 60), wabaId: body.wabaId, phoneNumberId: body.phoneNumberId, businessNumber: body.businessNumber },
      { type: 'application', id: app._id },
      meta,
    );
    return { connection, created: true };
  }

  // ------------------------------------------------------------------------ update

  async update(id: string, raw: unknown, actor: MetaActor, meta: RequestMeta = {}): Promise<MetaConnectionDoc> {
    const c = await this.getDoc(id);
    const input = UpdateMetaConnectionInput.parse(raw);
    const set: Partial<MetaConnectionDoc> = {};
    if (input.label !== undefined) set.label = input.label;
    if (input.metaAppId !== undefined) set.meta_app_id = input.metaAppId;
    if (input.messagingAccountId !== undefined) set.messaging_account_id = input.messagingAccountId;
    if (input.callingDirection !== undefined) set.calling_direction = input.callingDirection;
    if (input.graphVersion !== undefined) set.graph_version = input.graphVersion;
    if (input.sip) {
      const s = input.sip;
      set.sip = {
        ...c.sip,
        ...(s.srtp ? { srtp: s.srtp } : {}),
        ...(s.additionalCodecs ? { additional_codecs: s.additionalCodecs } : {}),
        ...(s.webhookDelivery !== undefined ? { webhook_delivery: s.webhookDelivery } : {}),
        ...(s.usernameForm ? { username_form: s.usernameForm } : {}),
        ...(s.identify ? { identify: s.identify } : {}),
        ...(s.maxChannels !== undefined ? { max_channels: s.maxChannels } : {}),
      };
    }
    const direction = set.calling_direction ?? c.calling_direction;
    if (input.outboundEnabled !== undefined) {
      if (input.outboundEnabled) {
        if (c.state !== 'active') throw new MetaError(409, 'meta_not_ready', 'business-initiated calls can be enabled only on an active connection', { blockers: [] });
        if (direction === 'inbound') throw new MetaError(422, 'validation_failed', 'the calling direction is inbound only', { fields: [{ path: 'callingDirection', message: 'choose outbound or both first' }] });
        if (bicBlocked(c.business_number)) throw new MetaError(403, 'business_initiated_unavailable', 'business-initiated calling is not available for business numbers of this country (Meta)');
      }
      set.outbound_enabled = input.outboundEnabled;
    }
    if (direction === 'inbound' && (set.outbound_enabled ?? c.outbound_enabled)) set.outbound_enabled = false;
    const next = await this.save(c, set);
    if (RANK[(c.state === 'error' || c.state === 'disabled' ? c.last_good_state : c.state) as keyof typeof RANK] >= RANK.configured && (set.sip || set.calling_direction)) {
      await this.d.sipProfile.syncTrunk(next, c.state !== 'disabled');
    }
    await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action: 'meta.connection.updated', targetType: 'meta_connection', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { changed: Object.keys(set).filter((k) => k !== 'secrets').sort() } });
    return next;
  }

  // ------------------------------------------------------------------------ credentials and verify token

  async setCredentials(id: string, raw: unknown, actor: MetaActor, meta: RequestMeta = {}): Promise<{ accessTokenSet: boolean; appSecretSet: boolean }> {
    const c = await this.getDoc(id);
    const input = MetaCredentialsInput.parse(raw);
    const now = this.d.now();
    const secrets = { ...c.secrets };
    const at = { ...c.secrets_set_at };
    const fields: string[] = [];
    if (input.accessToken) {
      secrets.token_id = (await this.d.vault.put(`meta:${id}:token`, 'meta-access-token', input.accessToken)).id;
      at.token = now;
      fields.push('accessToken');
    }
    if (input.appSecret) {
      secrets.app_secret_id = (await this.d.vault.put(`meta:${id}:app_secret`, 'meta-app-secret', input.appSecret)).id;
      at.app_secret = now;
      fields.push('appSecret');
    }
    const prior: Exclude<MetaState, 'error'> = c.state === 'error' ? c.last_good_state : c.state;
    await this.save(c, { secrets, secrets_set_at: at, state: 'pending', last_good_state: prior === 'pending' ? c.last_good_state : prior, blockers: [], last_error: null });
    await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action: 'meta.credentials.set', targetType: 'meta_connection', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { fields } });
    return { accessTokenSet: secrets.token_id !== null, appSecretSet: secrets.app_secret_id !== null };
  }

  /** Step-up at the controller. The verify token is shown because the owner has to paste it into Meta; every reveal is audited. */
  async revealVerifyToken(id: string, actor: MetaActor, meta: RequestMeta = {}): Promise<{ verifyToken: string; callbackUrl: string | null }> {
    const c = await this.getDoc(id);
    const v = c.secrets.verify_token_id ? await this.d.vault.getById(c.secrets.verify_token_id) : null;
    if (!v) throw new MetaError(409, 'meta_not_ready', 'the verify token is missing; rotate it');
    await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action: 'meta.verify_token.revealed', targetType: 'meta_connection', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId });
    return { verifyToken: v, callbackUrl: this.callbackUrl(c, (await this.platformFacts()).apiHost) };
  }

  async rotateVerifyToken(id: string, actor: MetaActor, meta: RequestMeta = {}): Promise<{ verifyToken: string; callbackUrl: string | null }> {
    const c = await this.getDoc(id);
    const token = randomBytes(32).toString('base64url');
    const put = await this.d.vault.put(`meta:${id}:verify_token`, 'meta-webhook-verify-token', token);
    await this.save(c, { secrets: { ...c.secrets, verify_token_id: put.id }, evidence: { ...c.evidence, webhook_verified_at: null } });
    await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action: 'meta.verify_token.rotated', targetType: 'meta_connection', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId });
    return { verifyToken: token, callbackUrl: this.callbackUrl(c, (await this.platformFacts()).apiHost) };
  }

  // ------------------------------------------------------------------------ Graph access

  /** A Graph client for this connection, or a clear "not ready" refusal when the token is missing. */
  async client(c: MetaConnectionDoc): Promise<MetaGraphClient> {
    const token = c.secrets.token_id ? await this.d.vault.getById(c.secrets.token_id) : null;
    if (!token) throw new MetaError(409, 'meta_not_ready', 'the Meta access token has not been entered', { blockers: ['credentials_missing'] });
    const secret = c.secrets.app_secret_id ? await this.d.vault.getById(c.secrets.app_secret_id) : null;
    return new MetaGraphClient({ version: c.graph_version, token, appSecret: secret, gateKey: c._id, ...(this.d.transport ? { transport: this.d.transport } : {}) });
  }

  graphError(err: unknown): MetaError {
    if (err instanceof MetaError) return err;
    if (err instanceof MetaGraphError) {
      return new MetaError(502, 'meta_api_error', err.message, { graphCode: err.code, graphSubcode: err.subcode, fbtraceId: err.fbtraceId, kind: err.kind });
    }
    throw err;
  }

  private async recordError(c: MetaConnectionDoc, code: string, err: unknown): Promise<MetaConnectionDoc> {
    const g = err instanceof MetaGraphError ? err : null;
    const message = scrub(err instanceof Error ? err.message : String(err));
    return this.save(c, { state: 'error', blockers: g?.tokenInvalid ? ['token_invalid'] : [], last_error: { code, message, at: this.d.now(), graph_code: g?.code ?? null, graph_subcode: g?.subcode ?? null, fbtrace_id: g?.fbtraceId ?? null } });
  }

  // ------------------------------------------------------------------------ checks

  async runChecks(id: string, actor: MetaActor, meta: RequestMeta = {}): Promise<{ checks: MetaCheck[]; connection: MetaConnectionView }> {
    const c = await this.getDoc(id);
    const now = this.d.now();
    const at = now.toISOString();
    const checks: MetaCheck[] = [];
    const add = (cid: MetaCheckId, label: string, status: MetaCheck['status'], detail: string, fix: string | null = null) => checks.push({ id: cid, label, status, detail, fix, at });
    const stored = new Set<MetaBlocker>();
    const curRank = RANK[(c.state === 'error' || c.state === 'disabled' || c.state === 'pending' ? c.last_good_state : c.state) as keyof typeof RANK] ?? 0;
    const f = await this.platformFacts();
    const caps: MetaCapabilities = {
      checked_at: now,
      display_phone_number: null,
      verified_name: null,
      platform_type: null,
      quality_rating: null,
      status: null,
      messaging_limit: null,
      calling_status: null,
      sip_status: null,
      sip_servers: [],
      srtp_key_exchange_protocol: null,
      call_permission_mode: null,
      call_icon_visibility: null,
      can_receive_call_sip: null,
      health_errors: [],
      restrictions: [],
      waba_subscribed: null,
      opus_transcoder: c.capabilities?.opus_transcoder ?? null,
      ...(c.capabilities?.live_permissions_supported !== undefined ? { live_permissions_supported: c.capabilities.live_permissions_supported } : {}),
    };
    let numberOk = false;
    let wabaOk = false;
    let phoneOk = false;
    let cloudOk = true;
    let graphReachable = true;
    let failure: MetaFacts['failure'] = null;
    let passwordChangedAtMeta = false;
    let otherServer = false;
    let lastError: MetaConnectionDoc['last_error'] = null;

    // ---- credentials
    const hasToken = c.secrets.token_id !== null;
    add('credentials', 'Meta credentials entered', hasToken && c.secrets.app_secret_id ? 'ok' : hasToken ? 'warning' : 'blocked', hasToken ? (c.secrets.app_secret_id ? 'access token and app secret are stored' : 'the app secret is missing: webhooks cannot be verified and Graph requests carry no appsecret_proof') : 'the access token has not been entered', hasToken ? (c.secrets.app_secret_id ? null : 'Enter the app secret (Meta app dashboard, App settings, Basic).') : 'Enter the system-user access token and the app secret.');
    if (!hasToken) stored.add('credentials_missing');
    if (!c.secrets.app_secret_id) stored.add('app_secret_missing');

    // ---- Graph reads
    let client: MetaGraphClient | null = null;
    if (hasToken) client = await this.client(c);
    const graphFail = (e: unknown, cid: MetaCheckId, label: string) => {
      const g = e instanceof MetaGraphError ? e : null;
      if (g?.tokenInvalid) {
        stored.add('token_invalid');
        if (curRank >= 1) failure ??= 'token_invalid';
        add(cid, label, 'failed', 'Meta rejected the access token', 'Create a new system-user token with whatsapp_business_management and whatsapp_business_messaging and enter it again.');
      } else if (g?.permissionMissing) {
        stored.add('permission_missing');
        add(cid, label, 'failed', `Meta refused access (code ${g.code})`, 'Grant the app the whatsapp_business_management permission (Advanced access) and the whatsapp_business_messaging permission.');
      } else if (g && g.kind === 'graph') {
        add(cid, label, 'failed', scrub(g.message), 'Check the ids you entered and the token permissions.');
        lastError = { code: 'graph_error', message: scrub(g.message), at: now, graph_code: g.code, graph_subcode: g.subcode, fbtrace_id: g.fbtraceId };
      } else {
        graphReachable = false;
        stored.add('graph_unreachable');
        add(cid, label, 'failed', g ? scrub(g.message) : 'the Graph API could not be reached', 'Check the server internet access (HTTPS to graph.facebook.com) and try again.');
      }
    };
    if (!client) {
      for (const [cid, label] of [['graph_phone', 'Phone number readable at Meta'], ['number_match', 'Number matches'], ['cloud_api', 'Number is on the Cloud API'], ['graph_waba', 'WABA matches'], ['health_sip', 'SIP health at Meta'], ['messaging_limit', 'Messaging limit'], ['settings_read', 'Calling settings readable'], ['sip_server', 'Meta SIP server points at this server'], ['waba_subscription', 'App subscribed to the WABA']] as [MetaCheckId, string][]) {
        add(cid, label, 'blocked', 'needs the Meta access token', 'Enter the access token first.');
      }
    } else {
      try {
        const p = await client.getPhoneNumber(c.phone_number_id);
        phoneOk = true;
        caps.display_phone_number = p.display_phone_number ?? null;
        caps.verified_name = p.verified_name ?? null;
        caps.platform_type = p.platform_type ?? null;
        caps.quality_rating = p.quality_rating ?? null;
        caps.status = p.status ?? null;
        add('graph_phone', 'Phone number readable at Meta', 'ok', `${p.display_phone_number ?? c.phone_number_id}${p.verified_name ? ` (${p.verified_name})` : ''}`);
        const want = c.business_number.replace(/\D/g, '');
        const got = (p.display_phone_number ?? '').replace(/\D/g, '');
        numberOk = got !== '' && got === want;
        if (!numberOk) {
          stored.add('number_mismatch');
          if (curRank >= 1) failure ??= 'number_mismatch';
        }
        add('number_match', 'Number matches', numberOk ? 'ok' : 'failed', numberOk ? 'the phone number id belongs to the business number you entered' : `Meta reports ${p.display_phone_number ?? 'no number'} for this phone number id`, numberOk ? null : 'Correct the business number or the phone number id.');
        if (p.platform_type && p.platform_type !== 'CLOUD_API') {
          cloudOk = false;
          stored.add('not_cloud_api');
          add('cloud_api', 'Number is on the Cloud API', 'failed', `platform type is ${p.platform_type}`, 'WhatsApp calling needs a number registered on the Cloud API.');
        } else add('cloud_api', 'Number is on the Cloud API', p.platform_type ? 'ok' : 'warning', p.platform_type ? 'platform type CLOUD_API' : 'Meta did not report the platform type', p.platform_type ? null : 'Confirm in WhatsApp Manager that the number is on the Cloud API.');
        // health_status.entities[] with can_receive_call_sip
        const entities = ((p.health_status as { entities?: unknown[] } | undefined)?.entities ?? []) as Record<string, unknown>[];
        const sipEntities = entities.filter((e) => (e.entity_type === 'PHONE_NUMBER' || e.entity_type === 'APP') && typeof e.can_receive_call_sip === 'string');
        const states = sipEntities.map((e) => e.can_receive_call_sip as string);
        caps.can_receive_call_sip = states.includes('BLOCKED') ? 'BLOCKED' : states.includes('LIMITED') ? 'LIMITED' : states.includes('AVAILABLE') ? 'AVAILABLE' : null;
        caps.health_errors = sipEntities.flatMap((e) => (Array.isArray(e.errors) ? (e.errors as Record<string, unknown>[]) : []).flatMap((er) => (typeof er.error_code === 'number' ? [{ code: er.error_code, description: scrub(String(er.error_description ?? ''), 300) }] : [])));
        if (caps.can_receive_call_sip === 'BLOCKED') {
          stored.add('can_receive_call_sip_blocked');
          add('health_sip', 'SIP health at Meta', 'failed', caps.health_errors.map((e) => `${e.code}: ${e.description}`).join('; ') || 'Meta reports that this number cannot receive SIP calls', 'Resolve the listed Meta error (138024: enable SIP; 138025: configure a SIP server for this app).');
        } else add('health_sip', 'SIP health at Meta', caps.can_receive_call_sip ? 'ok' : 'warning', caps.can_receive_call_sip ?? 'Meta did not report SIP health yet (normal before SIP is configured)');
      } catch (e) {
        graphFail(e, 'graph_phone', 'Phone number readable at Meta');
        for (const [cid, label] of [['number_match', 'Number matches'], ['cloud_api', 'Number is on the Cloud API'], ['health_sip', 'SIP health at Meta']] as [MetaCheckId, string][]) add(cid, label, 'skipped', 'the phone number could not be read', null);
      }
      if (graphReachable) {
        caps.messaging_limit = await client.getMessagingLimit(c.phone_number_id);
        add('messaging_limit', 'Messaging limit', 'ok', caps.messaging_limit ? `${caps.messaging_limit}` : 'unknown - check WhatsApp Manager (Meta requires at least 2,000 unique recipients per day for calling)');
        try {
          const w = await client.getWaba(c.waba_id);
          const numbers = await client.listWabaPhoneNumbers(c.waba_id);
          wabaOk = w.id === c.waba_id && numbers.includes(c.phone_number_id);
          if (!wabaOk) {
            stored.add('waba_mismatch');
            if (curRank >= 1) failure ??= 'waba_mismatch';
          }
          add('graph_waba', 'WABA matches', wabaOk ? 'ok' : 'failed', wabaOk ? `WABA ${c.waba_id}${w.name ? ` (${w.name})` : ''} contains this number` : 'the WABA does not contain this phone number id', wabaOk ? null : 'Correct the WABA id or the phone number id.');
        } catch (e) {
          graphFail(e, 'graph_waba', 'WABA matches');
        }
        try {
          const s = await client.getSettings(c.phone_number_id, curRank >= RANK.configured);
          caps.calling_status = s.callingStatus;
          caps.sip_status = s.sipStatus;
          caps.sip_servers = s.servers.map((x) => ({ hostname: x.hostname, port: x.port, app_id: x.appId }));
          caps.srtp_key_exchange_protocol = s.srtp;
          caps.call_permission_mode = s.callPermissionMode;
          caps.call_icon_visibility = s.callIconVisibility;
          caps.restrictions = s.restrictions;
          add('settings_read', 'Calling settings readable', 'ok', `calling ${s.callingStatus ?? 'unknown'}, SIP ${s.sipStatus ?? 'unknown'}`);
          const ours = s.servers.filter((x) => x.hostname.toLowerCase() === (c.sip.hostname ?? '').toLowerCase());
          const foreign = s.servers.filter((x) => x.hostname.toLowerCase() !== (c.sip.hostname ?? '').toLowerCase() || (c.meta_app_id && x.appId && x.appId !== c.meta_app_id));
          if (!s.servers.length) {
            if (curRank >= RANK.configured) {
              stored.add('sip_settings_missing');
              add('sip_server', 'Meta SIP server points at this server', 'failed', 'Meta has no SIP server for this number', 'Run "Configure SIP" again.');
            } else add('sip_server', 'Meta SIP server points at this server', 'warning', 'no SIP server is configured at Meta yet (expected before the configure step)');
          } else if (foreign.length || !ours.length) {
            otherServer = true;
            stored.add('sip_server_owned_by_other_app');
            if (curRank >= RANK.configured) failure ??= 'sip_server_owned_by_other_app';
            add('sip_server', 'Meta SIP server points at this server', 'failed', `Meta sends calls of this number to ${foreign.map((x) => x.hostname).join(', ') || 'another server'}`, 'Configure SIP replaces it only after you confirm with the phone number id.');
          } else {
            add('sip_server', 'Meta SIP server points at this server', 'ok', `${ours[0]!.hostname}:${ours[0]!.port || '5061'}`);
            // A reset at Meta changes the password: detected by its hash, never by storing it again.
            const meta0 = ours[0]!;
            if (curRank >= RANK.configured && c.sip_password_sha256 && meta0.password && sha256(meta0.password) !== c.sip_password_sha256) passwordChangedAtMeta = true;
          }
        } catch (e) {
          graphFail(e, 'settings_read', 'Calling settings readable');
        }
        add('sip_password', 'Meta SIP password stored', c.secrets.sip_password_id ? (passwordChangedAtMeta ? 'failed' : 'ok') : curRank >= RANK.configured ? 'failed' : 'warning', c.secrets.sip_password_id ? (passwordChangedAtMeta ? 'the password at Meta changed (reset there)' : 'stored in the vault') : 'not stored yet (expected before the configure step)', passwordChangedAtMeta ? 'Run "Reset SIP password" or "Configure SIP" to read the new password.' : null);
        if (passwordChangedAtMeta) failure ??= 'sip_password_changed';
        if (c.meta_app_id) {
          try {
            const apps = await client.getSubscribedApps(c.waba_id);
            caps.waba_subscribed = apps.includes(c.meta_app_id);
            add('waba_subscription', 'App subscribed to the WABA', caps.waba_subscribed ? 'ok' : 'warning', caps.waba_subscribed ? 'the Meta app receives this WABA\'s webhooks' : 'the Meta app is not listed in the WABA subscriptions', caps.waba_subscribed ? null : 'Subscribe the app to the WABA (Meta app dashboard, WhatsApp, Configuration).');
          } catch {
            add('waba_subscription', 'App subscribed to the WABA', 'warning', 'the subscriptions could not be read');
          }
        } else add('waba_subscription', 'App subscribed to the WABA', 'skipped', 'the Meta app id was not entered');
      } else {
        for (const [cid, label] of [['graph_waba', 'WABA matches'], ['messaging_limit', 'Messaging limit'], ['settings_read', 'Calling settings readable'], ['sip_server', 'Meta SIP server points at this server'], ['sip_password', 'Meta SIP password stored'], ['waba_subscription', 'App subscribed to the WABA']] as [MetaCheckId, string][]) add(cid, label, 'skipped', 'the Graph API could not be reached', null);
      }
    }

    // ---- webhook
    add('webhook_handshake', 'Webhook URL verified by Meta', c.evidence.webhook_verified_at ? 'ok' : 'warning', c.evidence.webhook_verified_at ? `verified ${c.evidence.webhook_verified_at.toISOString()}` : 'Meta has not verified the callback URL yet', c.evidence.webhook_verified_at ? null : 'Enter the callback URL and verify token in the Meta app dashboard (WhatsApp, Configuration) and subscribe to calls and messages.');
    const fresh = c.evidence.last_signed_event_at && now.getTime() - c.evidence.last_signed_event_at.getTime() < 30 * 86_400_000;
    add('webhook_events', 'Signed events received', fresh ? 'ok' : 'warning', c.evidence.last_signed_event_at ? `last event ${c.evidence.last_signed_event_at.toISOString()}` : 'no signed event received yet', fresh ? null : 'Events arrive after Meta verified the URL and the app is subscribed.');

    // ---- network and platform
    const ageDays = f.ipRangesAt ? (now.getTime() - f.ipRangesAt.getTime()) / 86_400_000 : null;
    add('ip_ranges', "Meta IP ranges confirmed", f.ipRangesConfirmed ? (ageDays! > 30 ? 'warning' : 'ok') : 'failed', f.ipRangesConfirmed ? `confirmed ${Math.floor(ageDays!)} day(s) ago` : "Meta's IP ranges have not been confirmed", f.ipRangesConfirmed ? (ageDays! > 30 ? 'The list is older than 30 days: fetch it again (Meta changes it periodically).' : null) : "Fetch and confirm Meta's IP ranges (WhatsApp calling, Meta IP ranges).");
    add('sip_host', 'sip-meta host enabled', f.sipMetaHostEnabled && f.sipMetaDnsOk ? 'ok' : f.sipMetaHostEnabled ? 'warning' : 'failed', f.sipMetaHostEnabled ? `${f.sipMetaFqdn}${f.sipMetaDnsOk ? '' : ' (DNS not verified yet)'}` : 'no enabled sip-meta host', f.sipMetaHostEnabled && f.sipMetaDnsOk ? null : 'Add the sip-meta host in Domains and SSL and point its A record at this server (no proxy).');
    add('api_host', 'API host active (webhook URL)', f.apiHost ? 'ok' : 'failed', f.apiHost ?? 'no active API host', f.apiHost ? null : 'Activate the API host in Domains and SSL: Meta needs a public HTTPS URL.');
    const tlsFiles = !!f.tlsHost && f.tlsHost === c.sip.hostname;
    add('tls_files', 'sip-meta certificate installed for Asterisk', tlsFiles ? 'ok' : 'failed', tlsFiles ? `installed for ${f.tlsHost}` : f.tlsHost ? `installed for ${f.tlsHost}, not for ${c.sip.hostname ?? 'the sip-meta host'}` : 'not installed', tlsFiles ? null : 'Run "Install TLS certificate" (WhatsApp calling, TLS).');
    let tlsOk: Date | null = c.evidence.tls_ok_at;
    if (tlsFiles && c.sip.hostname) {
      const r = await (this.d.tlsProbe ?? defaultTlsProbe)(c.sip.hostname, 5061);
      if (r.ok) tlsOk = now;
      add('tls_listener', 'Asterisk answers TLS on 5061', r.ok ? 'ok' : 'failed', r.detail, r.ok ? null : 'Apply the SIP configuration (it renders the TLS transport once the certificate is installed).');
    } else add('tls_listener', 'Asterisk answers TLS on 5061', 'skipped', 'needs the installed certificate');
    add('runtime_mode', 'Call runtime is controlled', f.runtimeMode === 'controlled' ? 'ok' : 'failed', f.runtimeMode, f.runtimeMode === 'controlled' ? null : 'WhatsApp calls need the controlled call runtime (Calls, Settings).');
    const applied = f.latestApplied ? f.latestApplied.files.pjsip.includes(`[trunk-${c.trunk_name}]`) && (c.evidence.applied_sig == null || c.evidence.applied_sig === trunkSig(c)) : false;
    add('trunk_applied', 'Trunk is in the applied SIP configuration', applied ? 'ok' : curRank >= RANK.configured ? 'failed' : 'warning', applied ? `revision ${f.latestApplied!.revision}` : 'the applied SIP configuration does not contain this WhatsApp trunk', applied ? null : 'Apply the SIP configuration (SIP, Apply).');
    let appliedRevision = c.evidence.applied_revision;
    if (applied) appliedRevision = f.latestApplied!.revision;
    const ari = this.d.ari();
    if (!ari) {
      add('endpoint_loaded', 'Asterisk has loaded the trunk', 'warning', 'ARI is not connected');
      add('opus', 'Opus transcoder in Asterisk', 'warning', 'ARI is not connected');
    } else {
      try {
        await ari.request('GET', `/endpoints/PJSIP/trunk-${c.trunk_name}`);
        add('endpoint_loaded', 'Asterisk has loaded the trunk', 'ok', `PJSIP endpoint trunk-${c.trunk_name} exists`);
      } catch (e) {
        add('endpoint_loaded', 'Asterisk has loaded the trunk', e instanceof AriError && e.status === 404 ? 'failed' : 'warning', e instanceof AriError && e.status === 404 ? 'Asterisk does not know this endpoint' : 'ARI could not be queried', 'Apply the SIP configuration.');
      }
      try {
        await ari.request('GET', '/asterisk/modules/codec_opus');
        caps.opus_transcoder = true;
        add('opus', 'Opus transcoder in Asterisk', 'ok', 'codec_opus is loaded');
      } catch (e) {
        if (e instanceof AriError && e.status === 404) {
          caps.opus_transcoder = false;
          add('opus', 'Opus transcoder in Asterisk', 'warning', 'codec_opus is not loaded: calls use PCMA/PCMU (Meta transcodes)', 'Informational: install the Opus codec module only if you need Opus end to end.');
        } else add('opus', 'Opus transcoder in Asterisk', 'warning', 'ARI could not be queried');
      }
    }
    add('route', 'Inbound routing set', c.route.kind === 'none' ? 'warning' : 'ok', c.route.kind === 'none' ? 'WhatsApp calls would be refused: no route' : `routes to ${c.route.kind}`, c.route.kind === 'none' ? 'Choose a voice account, an IVR flow or an AI agent (Routing).' : null);
    if (c.calling_direction !== 'inbound') {
      const blocked = bicBlocked(c.business_number);
      add('bic_country', 'Business-initiated calling available for this number', blocked ? 'failed' : 'ok', blocked ? 'Meta does not offer business-initiated calling for business numbers in the US, Canada, Egypt, Vietnam and Nigeria' : 'the number is not in an excluded country', blocked ? 'Use direction "inbound" for this number.' : null);
    } else add('bic_country', 'Business-initiated calling available for this number', 'skipped', 'direction is inbound only');

    // ---- state
    const facts: MetaFacts = {
      verified: hasToken && (graphReachable ? phoneOk && numberOk && wabaOk && cloudOk : curRank >= 1),
      failure,
      sipConfigured: c.secrets.sip_password_id !== null && (c.state === 'configured' || c.state === 'tested' || c.state === 'active' || curRank >= RANK.configured),
      answered: c.evidence.last_inbound_answered_at !== null || c.evidence.last_outbound_answered_at !== null,
      activated: c.state === 'active' || (c.state !== 'tested' && c.last_good_state === 'active' && (c.state === 'error' || c.state === 'pending')),
      disabled: c.state === 'disabled',
      credentialsChanged: false,
    };
    const next = nextState(c, facts);
    // An unreachable Graph API must not move a connection: keep what was known.
    const state: MetaState = !graphReachable && curRank >= 1 ? (c.state === 'disabled' ? 'disabled' : c.state) : next.state;
    const nextBlockers = [...stored];
    const failed = checks.filter((x) => x.status === 'failed').map((x) => x.id);
    const error = state === 'error' ? (lastError ?? { code: failure ?? 'check_failed', message: `the check failed: ${failed.join(', ') || 'see blockers'}`, at: now, graph_code: null, graph_subcode: null, fbtrace_id: null }) : null;
    const saved = await this.save(c, {
      state,
      blockers: nextBlockers,
      capabilities: caps,
      last_error: error ?? (state !== 'error' ? null : c.last_error),
      evidence: { ...c.evidence, tls_ok_at: tlsOk, applied_revision: appliedRevision },
    });
    await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action: 'meta.connection.checked', targetType: 'meta_connection', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { failed, state: saved.state } });
    return { checks, connection: await this.view(saved) };
  }

  // ------------------------------------------------------------------------ configure at Meta

  private rank(c: MetaConnectionDoc): number {
    return RANK[(c.state === 'error' || c.state === 'disabled' || c.state === 'pending' ? c.last_good_state : c.state) as keyof typeof RANK] ?? 0;
  }

  private sipBody(c: MetaConnectionDoc): Record<string, unknown> {
    return {
      sip: { status: 'ENABLED', webhook_delivery: c.sip.webhook_delivery ? 'ENABLED' : 'DISABLED', servers: [{ hostname: c.sip.hostname, port: '5061' }] },
      srtp_key_exchange_protocol: c.sip.srtp,
      audio: { additional_codecs: c.sip.additional_codecs },
    };
  }

  /** Reads the Meta-generated SIP password for our server and vaults it. Returns the updated connection. */
  private async pullPassword(c: MetaConnectionDoc, client: MetaGraphClient): Promise<MetaConnectionDoc> {
    const s = await client.getSettings(c.phone_number_id, true);
    const mine = s.servers.find((x) => x.hostname.toLowerCase() === (c.sip.hostname ?? '').toLowerCase());
    const pw = mine?.password ?? null;
    if (!pw) throw new MetaError(502, 'meta_api_error', 'Meta did not return a SIP password for this server', { code: 'sip_password_missing' });
    if (!TrunkPassword.safeParse(pw).success) throw new MetaError(502, 'meta_api_error', "the SIP password Meta generated contains characters that cannot be written safely into the Asterisk configuration; contact support with the connection id", { code: 'sip_password_unsupported' });
    const put = await this.d.vault.put(`meta:${c._id}:sip_password`, 'meta-sip-password', pw);
    return this.save(c, { secrets: { ...c.secrets, sip_password_id: put.id }, secrets_set_at: { ...c.secrets_set_at, sip_password: this.d.now() }, sip_password_sha256: sha256(pw) }, { silent: true });
  }

  private notReady(message: string, blockers: MetaBlocker[]): MetaError {
    return new MetaError(409, 'meta_not_ready', message, { blockers });
  }

  async configureSip(id: string, raw: { replaceOtherServer?: boolean; confirm?: string } = {}, actor: MetaActor, meta: RequestMeta = {}): Promise<{ connection: MetaConnectionDoc; applyRequired: boolean }> {
    let c = await this.getDoc(id);
    if (this.rank(c) < RANK.verified || c.state === 'pending') throw this.notReady('verify the connection with Meta first (run the checks)', c.blockers.length ? c.blockers : ['credentials_missing']);
    const f = await this.platformFacts();
    const need: MetaBlocker[] = [];
    if (!c.sip.hostname) {
      const host = await this.d.store.col<HostDoc>('domain_hosts').findOne({ role: 'sip-meta', enabled: true });
      if (host) c = await this.save(c, { sip: { ...c.sip, hostname: host.fqdn } }, { silent: true });
      else need.push('sip_host_missing');
    }
    if (!f.tlsHost || f.tlsHost !== c.sip.hostname) need.push('tls_not_ready');
    if (!f.ipRangesConfirmed) need.push('meta_ip_ranges_missing');
    if (f.runtimeMode === 'direct') need.push('runtime_direct_mode');
    if (need.length) throw this.notReady('the server is not ready for Meta SIP', need);
    const client = await this.client(c);
    try {
      const cur = await client.getSettings(c.phone_number_id, false);
      const foreign = cur.servers.filter((x) => x.hostname.toLowerCase() !== (c.sip.hostname ?? '').toLowerCase());
      if (foreign.length && !(raw.replaceOtherServer === true && raw.confirm === c.phone_number_id)) {
        throw this.notReady(`Meta currently sends calls of this number to ${foreign.map((x) => x.hostname).join(', ')}; replacing it needs your explicit confirmation`, ['sip_server_owned_by_other_app']);
      }
      // 1. SIP settings with our server; calling.status is deliberately not sent (unchanged).
      await client.postSettings(c.phone_number_id, this.sipBody(c));
    } catch (e) {
      if (e instanceof MetaError) throw e;
      throw this.graphError(e);
    }
    // 2. read the Meta-generated password and vault it; 3. enable the trunk.
    try {
      c = await this.pullPassword(c, client);
      await this.d.sipProfile.syncTrunk(c, true);
    } catch (e) {
      await this.recordError(c, e instanceof MetaError ? String(e.extra.code ?? 'sip_password_missing') : 'sip_configure_failed', e);
      throw e instanceof MetaError ? e : this.graphError(e);
    }
    const facts: MetaFacts = { verified: true, failure: null, sipConfigured: true, answered: c.evidence.last_inbound_answered_at !== null || c.evidence.last_outbound_answered_at !== null, activated: false, disabled: false, credentialsChanged: false };
    const st = nextState({ state: c.state === 'error' || c.state === 'disabled' ? c.state : c.state, last_good_state: c.last_good_state }, { ...facts, activated: c.last_good_state === 'active' && c.state !== 'disabled' });
    const state: MetaState = RANK[st.state as keyof typeof RANK] > RANK.configured && c.state === 'disabled' ? 'configured' : st.state;
    c = await this.save(c, { state, blockers: [], last_error: null });
    this.invalidate();
    await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action: 'meta.sip.configured', targetType: 'meta_connection', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { hostname: c.sip.hostname, srtp: c.sip.srtp, codecs: c.sip.additional_codecs } });
    return { connection: c, applyRequired: true };
  }

  async enableCalling(id: string, raw: { callIconVisibility?: 'DEFAULT' | 'DISABLE_ALL' } = {}, actor: MetaActor, meta: RequestMeta = {}): Promise<MetaConnectionDoc> {
    let c = await this.getDoc(id);
    if (!(c.state === 'configured' || c.state === 'tested' || c.state === 'active')) throw this.notReady('configure SIP at Meta first', c.blockers);
    const f = await this.platformFacts();
    const blockers = computeBlockers(c, this.blockerCtx(c, f)).filter((b) => b === 'sip_apply_pending' || b === 'tls_not_ready' || b === 'meta_ip_ranges_missing');
    if (blockers.length) throw this.notReady('the server side is not ready yet', blockers);
    const client = await this.client(c);
    try {
      await client.postSettings(c.phone_number_id, { status: 'ENABLED', ...(raw.callIconVisibility ? { call_icon_visibility: raw.callIconVisibility } : {}) });
      const s = await client.getSettings(c.phone_number_id, false);
      c = await this.save(c, { capabilities: { ...(c.capabilities ?? emptyCaps(this.d.now())), checked_at: this.d.now(), calling_status: s.callingStatus, sip_status: s.sipStatus, call_icon_visibility: s.callIconVisibility } }, { silent: true });
    } catch (e) {
      throw this.graphError(e);
    }
    await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action: 'meta.calling.enabled', targetType: 'meta_connection', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { callIconVisibility: raw.callIconVisibility ?? null } });
    return c;
  }

  async resetSipPassword(id: string, raw: { confirm: string }, actor: MetaActor, meta: RequestMeta = {}): Promise<{ connection: MetaConnectionDoc; applyRequired: true }> {
    let c = await this.getDoc(id);
    if (raw.confirm !== c.phone_number_id) throw new MetaError(422, 'validation_failed', 'type the phone number id to confirm', { fields: [{ path: 'confirm', message: 'does not match the phone number id' }] });
    if (this.rank(c) < RANK.configured || !c.sip.hostname) throw this.notReady('SIP is not configured at Meta yet', c.blockers);
    const client = await this.client(c);
    try {
      // Meta documents the reset as: disable SIP and delete the server, then enable it again with the server.
      await client.postSettings(c.phone_number_id, { sip: { status: 'DISABLED', servers: [] } });
      await client.postSettings(c.phone_number_id, this.sipBody(c));
      c = await this.pullPassword(c, client);
      await this.d.sipProfile.syncTrunk(c, true);
    } catch (e) {
      await this.recordError(c, 'sip_reset_failed', e);
      throw this.graphError(e);
    }
    c = await this.save(c, { state: c.state === 'error' ? c.last_good_state : c.state, last_error: null, blockers: [] });
    await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action: 'meta.sip.password_reset', targetType: 'meta_connection', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId });
    return { connection: c, applyRequired: true };
  }

  async disable(id: string, raw: { alsoDisableCalling: boolean }, actor: MetaActor, meta: RequestMeta = {}): Promise<{ connection: MetaConnectionDoc; metaDisabled: boolean; metaError: string | null }> {
    let c = await this.getDoc(id);
    let metaDisabled = false;
    let metaError: string | null = null;
    if (c.secrets.token_id) {
      try {
        const client = await this.client(c);
        await client.postSettings(c.phone_number_id, { sip: { status: 'DISABLED' }, ...(raw.alsoDisableCalling ? { status: 'DISABLED' } : {}) });
        metaDisabled = true;
      } catch (e) {
        metaError = scrub(e instanceof Error ? e.message : String(e));
      }
    }
    const prior: Exclude<MetaState, 'error'> = c.state === 'error' ? c.last_good_state : c.state;
    await this.d.sipProfile.syncTrunk(c, false);
    c = await this.save(c, { state: 'disabled', last_good_state: prior === 'disabled' ? c.last_good_state : prior, outbound_enabled: false, blockers: [] });
    this.invalidate();
    await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action: 'meta.connection.disabled', targetType: 'meta_connection', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { metaDisabled, alsoDisableCalling: raw.alsoDisableCalling } });
    return { connection: c, metaDisabled, metaError };
  }

  async activate(id: string, actor: MetaActor, meta: RequestMeta = {}): Promise<MetaConnectionDoc> {
    const c = await this.getDoc(id);
    if (c.state !== 'tested') throw new MetaError(409, 'not_tested', 'only a tested connection can be activated: an answered WhatsApp call over this trunk is required first');
    const next = await this.save(c, { state: 'active' });
    await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action: 'meta.connection.activated', targetType: 'meta_connection', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId });
    return next;
  }

  async remove(id: string, actor: MetaActor, meta: RequestMeta = {}): Promise<void> {
    const c = await this.getDoc(id);
    if (!(c.state === 'disabled' || c.state === 'pending' || c.state === 'verified') || c.outbound_enabled) {
      throw new MetaError(409, 'conflict', 'disable the connection before deleting it');
    }
    await this.d.store.transaction(async (tx) => {
      await this.d.sipProfile.deleteTrunk(c.trunk_id, tx);
      for (const name of ['meta_call_permissions', 'meta_permission_requests', 'meta_call_links', 'meta_outbound_requests', 'meta_webhook_events'] as const) {
        await this.d.store.col(name).deleteMany({ connection_id: id }, { session: tx });
      }
      await this.col().deleteOne({ _id: id }, { session: tx });
      await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action: 'meta.connection.deleted', targetType: 'meta_connection', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { phoneNumberId: c.phone_number_id } }, tx);
    });
    for (const n of ['token', 'app_secret', 'verify_token', 'sip_password']) await this.d.vault.delete(`meta:${id}:${n}`).catch(() => undefined);
    this.invalidate();
  }

  // ------------------------------------------------------------------------ TLS for the sip-meta host

  /** Issues (own certbot lineage) and installs the sip-meta certificate for Asterisk's TLS transport. Returns the job. */
  async startTlsSync(actorId: string, raw: { email?: string | null } = {}, meta: RequestMeta = {}) {
    const f = await this.platformFacts();
    if (!f.sipMetaFqdn) throw this.notReady('enable the sip-meta host in Domains and SSL first', ['sip_host_missing']);
    if (!f.sipMetaDnsOk) throw this.notReady('the sip-meta host does not resolve to this server yet', ['sip_host_missing']);
    return this.d.jobs.start('meta.tls', { host: f.sipMetaFqdn, email: raw.email ?? null }, actorId, meta);
  }

  // ------------------------------------------------------------------------ routing

  async setRoute(id: string, raw: unknown, actor: MetaActor, meta: RequestMeta = {}, scope: { allowedTenants?: string[] | null; appId?: string } = {}): Promise<MetaConnectionDoc> {
    const c = scope.appId ? await this.getForApp(scope.appId, id, scope.allowedTenants ?? null) : await this.getDoc(id);
    const input = MetaRouteInput.parse(raw);
    const refuse = (why: string) => new MetaError(422, 'target_not_allowed', why);
    let route: MetaRoute;
    if (input.kind === 'none') route = { kind: 'none' };
    else if (input.kind === 'voice_account') {
      const va = await this.d.store.col<{ _id: string; app_id: string; tenant_id: string; desired_enabled: boolean; disabled_by?: string | null }>('voice_accounts').findOne({ _id: input.voiceAccountId, app_id: c.app_id });
      if (!va || (c.tenant_id && va.tenant_id !== c.tenant_id)) throw refuse('the voice account does not belong to this connection\'s application and tenant');
      if (!va.desired_enabled || va.disabled_by === 'owner') throw refuse('the voice account is disabled');
      route = { kind: 'voice_account', voice_account_id: va._id };
    } else if (input.kind === 'ivr') {
      const f = await this.d.store.col<{ _id: string; app_id: string | null; tenant_id: string | null; published_version: number | null; archived_at: Date | null }>('ivr_flows').findOne({ _id: input.flowId });
      if (!f || (scope.appId ? f.app_id !== c.app_id : f.app_id !== null && f.app_id !== c.app_id) || (f.tenant_id !== null && f.tenant_id !== c.tenant_id) || f.archived_at) throw refuse('the IVR flow is not available to this connection');
      if (f.published_version === null) throw refuse('the IVR flow has no published version');
      route = { kind: 'ivr', flow_id: f._id };
    } else {
      const a = await this.d.store.col<{ _id: string; kind: string; app_id: string | null; tenant_id: string | null; published_version: number | null; archived_at: Date | null }>('ai_agents').findOne({ _id: input.agentId });
      let agentOk = !!a && (a.app_id === null ? !scope.appId : a.app_id === c.app_id);
      if (a && !agentOk && scope.appId) {
        const pol = await this.d.store.col<{ _id: string; enabled: boolean; allowed_agent_ids: string[] }>('app_ai_policies').findOne({ _id: c.app_id });
        agentOk = !!(pol?.enabled && pol.allowed_agent_ids.includes(a._id));
      }
      if (!a || a.kind !== 'voice_agent' || !agentOk || (a.tenant_id !== null && a.tenant_id !== c.tenant_id) || a.archived_at) throw refuse('the AI agent is not available to this connection');
      if (a.published_version === null) throw refuse('the AI agent has no published version');
      route = { kind: 'ai_agent', agent_id: a._id };
    }
    const next = await this.save(c, { route });
    await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action: 'meta.route.set', targetType: 'meta_connection', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { kind: route.kind } });
    return next;
  }

  // ------------------------------------------------------------------------ hooks from other parts

  /** After an Asterisk apply: remember which revision contains each trunk (clears sip_apply_pending). */
  async onApplied(): Promise<void> {
    const applied = await this.d.store.col<ConfigVersionDoc>('config_versions').findOne({ kind: 'asterisk', status: 'applied' }, { sort: { revision: -1 } });
    if (!applied) return;
    for (const c of await this.list()) {
      if (applied.files.pjsip.includes(`[trunk-${c.trunk_name}]`) && (c.evidence.applied_revision !== applied.revision || c.evidence.applied_sig !== trunkSig(c))) {
        const next = await this.save(c, { evidence: { ...c.evidence, applied_revision: applied.revision, applied_sig: trunkSig(c) } }, { silent: true });
        await this.publishState(next);
      }
    }
  }

  /** Marks a real answered Meta call: `configured` becomes `tested` (never earlier). */
  async markAnswered(connectionId: string, direction: 'inbound' | 'outbound'): Promise<void> {
    const c = await this.col().findOne({ _id: connectionId });
    if (!c) return;
    const now = this.d.now();
    const evidence = { ...c.evidence, ...(direction === 'inbound' ? { last_inbound_answered_at: now } : { last_outbound_answered_at: now }) };
    const state: MetaState = c.state === 'configured' ? 'tested' : c.state;
    await this.save(c, { evidence, state });
  }

  /** Meta webhook handshake / signed event evidence. */
  async touchEvidence(connectionId: string, patch: Partial<MetaConnectionDoc['evidence']>): Promise<void> {
    await this.col().updateOne({ _id: connectionId }, { $set: Object.fromEntries(Object.entries(patch).map(([k, v]) => [`evidence.${k}`, v])) });
  }

  async permissionRecordsOf(connectionId: string): Promise<MetaPermissionDoc[]> {
    return this.d.store.col<MetaPermissionDoc>('meta_call_permissions').find({ connection_id: connectionId }).toArray();
  }
}

function emptyCaps(now: Date): MetaCapabilities {
  return {
    checked_at: now, display_phone_number: null, verified_name: null, platform_type: null, quality_rating: null, status: null, messaging_limit: null,
    calling_status: null, sip_status: null, sip_servers: [], srtp_key_exchange_protocol: null, call_permission_mode: null, call_icon_visibility: null,
    can_receive_call_sip: null, health_errors: [], restrictions: [], waba_subscribed: null, opus_transcoder: null,
  };
}
