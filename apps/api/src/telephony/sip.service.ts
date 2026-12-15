import { createHash, randomInt, randomUUID } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { z } from 'zod';
import type { OpName } from '../agent/ops';
import { loadAriConfig } from './ari-client';
import { isDuplicateKey, type Store } from '../database/mongo';
import type { JobDoc, JobService, RequestMeta } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import type { SecretVault } from '../security/secret-vault';
import { fraudPolicyOf } from '../security/security-model';
import { SETTING_APPLIED_RUNTIME_MODE, SETTING_RUNTIME_MODE } from './call-model';
import { renderAsterisk, passwordMd5, type RenderCarrierTransport, type RenderEndpoint, type RenderInput, type RenderTrunk } from './asterisk-render';
import { DidInput, EndpointInput, NUMBER_FORMATS, OPERATORS, SipClientNetworks, TrunkInput, TrunkPassword, type Codec, type NumberFormat, type OperatorId } from './sip-model';
import type { MetaSipProfile, MetaTrunkSubdoc } from './meta-sip'; // Phase 11
import type { HandoffDoc } from '../network/hardware/handoff-model'; // WP2
import { prefillFromHandoff, TrunkFromHandoffInput } from './trunk-from-handoff';
import { csvCell, DidImportInput, normaliseNumber, rowsFromCsv, validLabel, type ImportRowInput } from './did-import';
import { newDidLifecycleFields } from '../bizenly/did-defaults';

export type SipErrorCode = 'not_found' | 'conflict' | 'in_use' | 'invalid' | 'secret_missing' | 'too_many_networks';

export class SipError extends Error {
  constructor(
    readonly code: SipErrorCode,
    message: string,
    readonly fields: { path: string; message: string }[] = [],
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------- stored documents

export interface EndpointDoc {
  _id: string;
  username: string;
  extension: string;
  display_name: string;
  codecs: Codec[];
  max_contacts: number;
  enabled: boolean;
  secret_id: string;
  outbound_trunk_id: string | null;
  outbound_did: string | null;
  allowed_prefixes: string[];
  secret_rotated_at: Date | null;
  /** Owning application (a voice account's endpoint); missing or null = an owner endpoint. */
  app_id?: string | null;
  /** WebRTC endpoint (webrtc = yes in PJSIP); missing = false. */
  webrtc?: boolean;
  /** DTMF transport (PJSIP dtmf_mode); missing = rfc4733. Always rfc4733 for a WebRTC endpoint. */
  dtmf_mode?: 'rfc4733' | 'inband' | 'info' | 'auto';
  /** Phase 13 (ADR-63): why an endpoint was switched off by the system (its application is disabled, or it is an orphan). */
  suspended_by?: 'app_disabled' | 'orphan' | null;
  suspended_at?: Date | null;
  orphan?: { detected_at: Date; reason: 'app_missing' | 'account_missing' } | null;
  created_at: Date;
  updated_at: Date;
}

/** Who performs a change: the owner (panel) or an application (/v1). Recorded in the audit log. */
export interface Actor {
  type: 'owner' | 'application';
  id: string;
}

export interface TrunkDoc {
  _id: string;
  name: string;
  operator: OperatorId | 'meta'; // Phase 11: 'meta' = WhatsApp Business Calling, managed by its connection
  auth_mode: 'ip' | 'register' | 'meta';
  host: string;
  port: number;
  transport: 'udp' | 'tcp' | 'tls';
  match_cidrs: string[];
  codecs: Codec[];
  dtmf_mode: 'rfc4733' | 'inband' | 'info';
  number_format: NumberFormat;
  max_channels: number;
  /** WP2: calls per second agreed with the carrier; missing/null = the global limit. */
  max_cps?: number | null;
  /** WP2: the carrier handoff this trunk was created from; missing/null = none. */
  handoff_id?: string | null;
  username: string | null;
  /** Vault id of the carrier password (register mode). */
  secret_id: string | null;
  from_domain: string | null;
  enabled: boolean;
  /** Phase 11: present on WhatsApp (Meta) trunks only. */
  meta?: MetaTrunkSubdoc;
  created_at: Date;
  updated_at: Date;
}

export interface DidDoc {
  _id: string;
  trunk_id: string;
  route_endpoint_id: string | null;
  label: string;
  enabled: boolean;
  created_at: Date;
  updated_at: Date;
}

export type VersionStatus = 'applying' | 'applied' | 'failed' | 'superseded';

export interface ConfigVersionDoc {
  _id: string;
  kind: 'asterisk';
  revision: number;
  status: VersionStatus;
  sha256: { pjsip: string; dialplan: string };
  /** Hash of the content without the revision number: what "pending changes" compares. */
  content_sha256: string;
  /** Redacted PJSIP + dialplan: secrets are never stored here. */
  files: { pjsip: string; dialplan: string };
  job_id: string | null;
  error?: string | null;
  created_at: Date;
  created_by: string;
  /** When rendering of this revision began: voice-account changes made up to then are contained in it. */
  render_started_at?: Date;
  finished_at?: Date | null;
}

// ---------------------------------------------------------------------------- views

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export const endpointView = (e: EndpointDoc) => ({
  id: e._id,
  username: e.username,
  extension: e.extension,
  displayName: e.display_name,
  codecs: e.codecs,
  maxContacts: e.max_contacts,
  enabled: e.enabled,
  outboundTrunkId: e.outbound_trunk_id,
  outboundDid: e.outbound_did,
  allowedPrefixes: e.allowed_prefixes,
  appId: e.app_id ?? null,
  webrtc: e.webrtc === true,
  dtmfMode: e.dtmf_mode ?? ('rfc4733' as 'rfc4733' | 'inband' | 'info' | 'auto'),
  createdAt: iso(e.created_at),
  updatedAt: iso(e.updated_at),
  secretRotatedAt: iso(e.secret_rotated_at ?? e.created_at),
});

export const trunkView = (t: TrunkDoc) => ({
  id: t._id,
  name: t.name,
  operator: t.operator,
  authMode: t.auth_mode,
  host: t.host,
  port: t.port,
  transport: t.transport,
  matchCidrs: t.match_cidrs,
  codecs: t.codecs,
  dtmfMode: t.dtmf_mode,
  numberFormat: t.number_format,
  maxChannels: t.max_channels,
  maxCps: t.max_cps ?? null,
  handoffId: t.handoff_id ?? null,
  username: t.username,
  hasPassword: t.secret_id !== null,
  fromDomain: t.from_domain,
  enabled: t.enabled,
  createdAt: iso(t.created_at),
  updatedAt: iso(t.updated_at),
});

export const didView = (d: DidDoc) => ({
  number: d._id,
  trunkId: d.trunk_id,
  routeEndpointId: d.route_endpoint_id,
  label: d.label,
  enabled: d.enabled,
  createdAt: iso(d.created_at),
  updatedAt: iso(d.updated_at),
});

export const versionView = (v: ConfigVersionDoc) => ({
  revision: v.revision,
  status: v.status,
  createdAt: iso(v.created_at),
  createdBy: v.created_by,
  jobId: v.job_id,
  sha256: v.sha256,
  ...(v.error ? { error: v.error } : {}),
});

const PASSWORD_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/** 24 characters of [A-Za-z0-9] from the CSPRNG (~143 bits). */
export function generatePassword(length = 24): string {
  let out = '';
  for (let i = 0; i < length; i++) out += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
  return out;
}

export const SETTING_CLIENT_NETWORKS = 'sip.client_networks';
export const SETTING_APPLIED_REVISION = 'sip.applied_revision';
const MAX_FIREWALL_CIDRS = 64;

interface SettingDoc {
  _id: string;
  value: unknown;
  updated_at: Date;
  updated_by: string;
}

export interface LiveEndpoint {
  resource: string;
  state: string;
  channelCount: number;
}

type SpecificAudit = { action: string; targetType: string; targetId: string; details?: Record<string, unknown> };

/**
 * SIP infrastructure (blueprint §10-§12, §37): endpoints, operator trunks, DIDs, the generated
 * Asterisk configuration and its versions. Secrets live only in the vault; the rendered files carry
 * MD5 digests (endpoints) or the carrier password (trunk registration) and travel to the agent as a
 * job payload that is never stored.
 */
export class SipService {
  constructor(
    private readonly store: Store,
    private readonly vault: SecretVault,
    private readonly audit: AuditLog,
    private readonly jobs: JobService,
    private readonly now: () => Date,
    private readonly runtimeEnvFile: string,
  ) {}

  private endpoints() {
    return this.store.col<EndpointDoc>('sip_endpoints');
  }
  private trunks() {
    return this.store.col<TrunkDoc>('sip_trunks');
  }
  private dids() {
    return this.store.col<DidDoc>('did_numbers');
  }
  private versions() {
    return this.store.col<ConfigVersionDoc>('config_versions');
  }
  private settings() {
    return this.store.col<SettingDoc>('server_settings');
  }

  private async log(actorId: string, meta: RequestMeta, a: SpecificAudit, result: 'success' | 'failure' = 'success', actorType: 'owner' | 'application' | 'system' = 'owner') {
    await this.audit.append({ actorType, actorId, result, ip: meta.ip, requestId: meta.requestId, ...a });
  }

  private didAllocations() {
    return this.store.col<{ _id: string; app_id: string; tenant_id: string | null }>('did_allocations');
  }

  private applyListeners: ((job: JobDoc) => Promise<void>)[] = [];

  // Phase 11: the WhatsApp (Meta) trunk profile (set by the Meta module). Without it nothing changes.
  private meta: MetaSipProfile | undefined;
  useMeta(p: MetaSipProfile) {
    this.meta = p;
  }

  /** WP2 (ADR-96): the installed SIP TLS certificate host (runtime.env META_SIP_TLS_HOST); null = none installed. */
  private tlsHostFn: (() => string | null) | null = null;
  useTlsHost(fn: () => string | null): void {
    this.tlsHostFn = fn;
  }

  /** Phase 11: Meta trunks are managed by their WhatsApp connection, never through the generic routes. */
  private assertNotMeta(t: { operator: string } | null | undefined) {
    if (t && t.operator === 'meta') throw new SipError('in_use', 'this trunk is managed by its WhatsApp (Meta) connection');
  }

  private carrierTransportsFn: (() => Promise<RenderCarrierTransport[]>) | null = null;

  /** Phase 5: the network module supplies the carrier transports of active handoffs (empty = none). */
  useCarrierTransports(fn: () => Promise<RenderCarrierTransport[]>): void {
    this.carrierTransportsFn = fn;
  }

  /** Called after a configuration revision was recorded as applied (also when found out later by reconciliation). */
  addApplyListener(fn: (job: JobDoc) => Promise<void>) {
    this.applyListeners.push(fn);
  }

  // ------------------------------------------------------------------------ overview

  async overview() {
    await this.reconcileVersions();
    const [endpoints, trunks, dids, networks, last, applied] = await Promise.all([
      this.endpoints().find({}, { sort: { extension: 1 } }).toArray(),
      this.trunks().find({}, { sort: { name: 1 } }).toArray(),
      this.dids().find({}, { sort: { _id: 1 } }).toArray(),
      this.clientNetworks(),
      this.versions().find({ kind: 'asterisk' }, { sort: { revision: -1 }, limit: 1 }).toArray(),
      this.lastApplied(),
    ]);
    return {
      endpoints: endpoints.map(endpointView),
      trunks: trunks.map(trunkView),
      dids: dids.map(didView),
      operators: Object.entries(OPERATORS).map(([id, o]) => ({ id, title: o.title, note: o.note })),
      numberFormats: Object.entries(NUMBER_FORMATS).map(([id, title]) => ({ id, title })),
      clientNetworks: networks,
      config: {
        appliedRevision: applied?.revision ?? null,
        pendingChanges: await this.pendingChanges(applied),
        lastVersion: last[0] ? versionView(last[0]) : null,
      },
    };
  }

  // ------------------------------------------------------------------------ endpoints

  private async checkEndpointRefs(i: EndpointInput) {
    const fields: { path: string; message: string }[] = [];
    if (i.outboundTrunkId === null) {
      if (i.outboundDid !== null) fields.push({ path: 'outboundDid', message: 'only valid together with an outbound trunk' });
      if (i.allowedPrefixes.length) fields.push({ path: 'allowedPrefixes', message: 'only valid together with an outbound trunk' });
    } else {
      const trunk = await this.trunks().findOne({ _id: i.outboundTrunkId });
      if (!trunk) fields.push({ path: 'outboundTrunkId', message: 'trunk not found' });
      else if (!i.outboundDid) fields.push({ path: 'outboundDid', message: 'choose the caller ID (one of the trunk DIDs) for outbound calls' });
      else {
        const did = await this.dids().findOne({ _id: i.outboundDid });
        if (!did || did.trunk_id !== trunk._id) fields.push({ path: 'outboundDid', message: 'must be a DID of the selected trunk' });
      }
    }
    if (fields.length) throw new SipError('invalid', 'invalid endpoint settings', fields);
  }

  /** An endpoint owned by application X may only present DIDs allocated to X as caller ID. */
  private async checkAppOutboundDid(appId: string | null | undefined, outboundDid: string | null) {
    if (!appId || !outboundDid) return;
    const alloc = await this.didAllocations().findOne({ _id: outboundDid });
    if (!alloc || alloc.app_id !== appId) {
      throw new SipError('invalid', 'invalid endpoint settings', [{ path: 'outboundDid', message: 'this endpoint belongs to an application; the caller ID must be a DID allocated to that application' }]);
    }
  }

  async createEndpoint(raw: unknown, actorId: string, meta: RequestMeta = {}) {
    const r = await this.createEndpointFor(raw, { type: 'owner', id: actorId }, meta, { appId: null });
    return { endpoint: r.endpoint, password: r.password };
  }

  /** Shared by the SIP page (owner endpoints) and voice accounts (appId set). The password is generated here and returned once. */
  async createEndpointFor(raw: unknown, actor: Actor, meta: RequestMeta, opts: { appId: string | null }) {
    const input = EndpointInput.parse(raw);
    await this.checkEndpointRefs(input);
    await this.checkAppOutboundDid(opts.appId, input.outboundDid);
    await this.assertEndpointFree(input.username, input.extension);
    const id = randomUUID();
    const password = generatePassword();
    const secretName = `sip.endpoint.${id}`;
    const { id: secretId } = await this.vault.put(secretName, 'sip-endpoint-password', password);
    const now = this.now();
    const doc: EndpointDoc = {
      _id: id,
      username: input.username,
      extension: input.extension,
      display_name: input.displayName,
      codecs: input.codecs,
      max_contacts: input.maxContacts,
      enabled: input.enabled,
      secret_id: secretId,
      outbound_trunk_id: input.outboundTrunkId,
      outbound_did: input.outboundDid,
      allowed_prefixes: input.allowedPrefixes,
      ...(input.webrtc ? { webrtc: true } : {}),
      ...(input.dtmfMode && input.dtmfMode !== 'rfc4733' ? { dtmf_mode: input.dtmfMode } : {}),
      secret_rotated_at: null,
      ...(opts.appId ? { app_id: opts.appId } : {}),
      created_at: now,
      updated_at: now,
    };
    try {
      await this.endpoints().insertOne(doc);
    } catch (err) {
      await this.vault.delete(secretName).catch(() => undefined); // no orphaned secret
      if (isDuplicateKey(err)) throw new SipError('conflict', 'username or extension already exists');
      throw err;
    }
    await this.log(actor.id, meta, { action: 'sip.endpoint.created', targetType: 'sip_endpoint', targetId: id, details: { username: input.username, extension: input.extension, appId: opts.appId } }, 'success', actor.type);
    return { endpoint: endpointView(doc), password, doc };
  }

  private async assertEndpointFree(username: string, extension: string, exceptId?: string) {
    const clash = await this.endpoints().findOne({ $or: [{ username }, { extension }], ...(exceptId ? { _id: { $ne: exceptId } } : {}) });
    if (clash) throw new SipError('conflict', clash.username === username ? `username ${username} already exists` : `extension ${extension} already exists`);
  }

  async updateEndpoint(id: string, raw: unknown, actorId: string, meta: RequestMeta = {}, actorType: 'owner' | 'application' = 'owner') {
    const cur = await this.endpoints().findOne({ _id: id });
    if (!cur) throw new SipError('not_found', 'endpoint not found');
    const patch = asObject(raw);
    const requested = typeof patch.username === 'string' ? patch.username.trim().toLowerCase() : patch.username;
    if (requested !== undefined && requested !== cur.username) {
      throw new SipError('invalid', 'the username cannot be changed', [{ path: 'username', message: 'cannot be changed; create a new endpoint instead' }]);
    }
    const input = EndpointInput.parse({
      username: cur.username,
      extension: cur.extension,
      displayName: cur.display_name,
      codecs: cur.codecs,
      maxContacts: cur.max_contacts,
      enabled: cur.enabled,
      outboundTrunkId: cur.outbound_trunk_id,
      outboundDid: cur.outbound_did,
      allowedPrefixes: cur.allowed_prefixes,
      webrtc: cur.webrtc === true,
      ...(cur.dtmf_mode ? { dtmfMode: cur.dtmf_mode } : {}),
      ...patch,
    });
    await this.checkEndpointRefs(input);
    await this.checkAppOutboundDid(cur.app_id, input.outboundDid);
    if (input.extension !== cur.extension) await this.assertEndpointFree(input.username, input.extension, id);
    const set = {
      extension: input.extension,
      display_name: input.displayName,
      codecs: input.codecs,
      max_contacts: input.maxContacts,
      enabled: input.enabled,
      outbound_trunk_id: input.outboundTrunkId,
      outbound_did: input.outboundDid,
      allowed_prefixes: input.allowedPrefixes,
      webrtc: input.webrtc,
      ...(input.dtmfMode !== undefined ? { dtmf_mode: input.dtmfMode } : {}),
      updated_at: this.now(),
    };
    // DIDs routed to a disabled endpoint are rendered as rejected calls (see buildRenderInput), so nothing needs refusing here.
    try {
      await this.endpoints().updateOne({ _id: id }, { $set: set });
    } catch (err) {
      if (isDuplicateKey(err)) throw new SipError('conflict', `extension ${input.extension} already exists`);
      throw err;
    }
    await this.log(actorId, meta, { action: 'sip.endpoint.updated', targetType: 'sip_endpoint', targetId: id, details: { username: cur.username, changed: changedKeys(cur, set) } }, 'success', actorType);
    return { endpoint: endpointView({ ...cur, ...set }) };
  }

  async rotateEndpoint(id: string, actorId: string, meta: RequestMeta = {}) {
    const r = await this.rotateEndpointFor(id, { type: 'owner', id: actorId }, meta);
    return { endpoint: r.endpoint, password: r.password };
  }

  async rotateEndpointFor(id: string, actor: Actor, meta: RequestMeta = {}) {
    const cur = await this.endpoints().findOne({ _id: id });
    if (!cur) throw new SipError('not_found', 'endpoint not found');
    const password = generatePassword();
    await this.vault.put(`sip.endpoint.${id}`, 'sip-endpoint-password', password);
    const now = this.now();
    await this.endpoints().updateOne({ _id: id }, { $set: { secret_rotated_at: now, updated_at: now } });
    await this.log(actor.id, meta, { action: 'sip.endpoint.password_rotated', targetType: 'sip_endpoint', targetId: id, details: { username: cur.username } }, 'success', actor.type);
    return { endpoint: endpointView({ ...cur, secret_rotated_at: now, updated_at: now }), password };
  }

  async setEndpointEnabled(id: string, enabled: boolean, actor: Actor, meta: RequestMeta = {}) {
    const cur = await this.endpoints().findOne({ _id: id });
    if (!cur) throw new SipError('not_found', 'endpoint not found');
    await this.endpoints().updateOne({ _id: id }, { $set: { enabled, updated_at: this.now() } });
    await this.log(actor.id, meta, { action: 'sip.endpoint.updated', targetType: 'sip_endpoint', targetId: id, details: { username: cur.username, changed: ['enabled'] } }, 'success', actor.type);
  }

  /**
   * Phase 13 (ADR-63): switches application endpoints off (their application was disabled) or back on, through the one place that
   * writes the endpoint, so the pending-configuration logic sees it. Returns how many endpoints changed.
   */
  async setEndpointsSuspended(ids: string[], suspended: boolean, actor: { id: string; type: 'owner' | 'system' }, meta: RequestMeta = {}, by: 'app_disabled' | 'orphan' = 'app_disabled'): Promise<number> {
    if (!ids.length) return 0;
    const now = this.now();
    const filter = suspended ? { _id: { $in: ids }, enabled: true } : { _id: { $in: ids }, suspended_by: by };
    const rows = await this.endpoints().find(filter).toArray();
    if (!rows.length) return 0;
    const set = suspended ? { enabled: false, suspended_by: by, suspended_at: now, updated_at: now } : { enabled: true, updated_at: now };
    await this.endpoints().updateMany({ _id: { $in: rows.map((r) => r._id) } }, suspended ? { $set: set } : { $set: set, $unset: { suspended_by: '', suspended_at: '' } });
    for (const r of rows) {
      await this.log(actor.id, meta, { action: suspended ? 'sip.endpoint.suspended' : 'sip.endpoint.restored', targetType: 'sip_endpoint', targetId: r._id, details: { username: r.username, by } }, 'success', actor.type === 'system' ? 'system' : 'owner');
    }
    return rows.length;
  }

  async deleteEndpoint(id: string, actorId: string, meta: RequestMeta = {}, opts: { allowAppOwned?: boolean } = {}) {
    const cur = await this.endpoints().findOne({ _id: id });
    if (!cur) throw new SipError('not_found', 'endpoint not found');
    if (cur.app_id && !opts.allowAppOwned) {
      throw new SipError('in_use', `this endpoint is owned by application ${cur.app_id}; delete the voice account instead`);
    }
    const routed = await this.dids().find({ route_endpoint_id: id }).toArray();
    if (routed.length) throw new SipError('in_use', `${routed.length} DID(s) route to this endpoint (${routed.map((d) => d._id).join(', ')}); change their routing first`);
    await this.endpoints().deleteOne({ _id: id });
    await this.vault.delete(`sip.endpoint.${id}`).catch(() => undefined);
    await this.log(actorId, meta, { action: 'sip.endpoint.deleted', targetType: 'sip_endpoint', targetId: id, details: { username: cur.username } });
  }

  /** Whether a DID routes to this endpoint (voice account deletion is refused while it does). */
  async didsRoutedTo(endpointId: string): Promise<string[]> {
    return (await this.dids().find({ route_endpoint_id: endpointId }).toArray()).map((d) => d._id);
  }

  // ------------------------------------------------------------------------ trunks

  private parsePassword(v: unknown): string | undefined {
    if (v === undefined) return undefined;
    const r = TrunkPassword.safeParse(v);
    if (!r.success) throw new SipError('invalid', 'invalid carrier password', [{ path: 'password', message: r.error.issues[0]?.message ?? 'invalid' }]);
    return r.data;
  }

  async createTrunk(raw: unknown, actorId: string, meta: RequestMeta = {}) {
    const { password: rawPassword, ...rest } = asObject(raw);
    this.assertNotMeta(rest as { operator: string }); // Phase 11
    const input = TrunkInput.parse(rest);
    const password = this.parsePassword(rawPassword);
    if (input.authMode === 'register' && password === undefined) throw new SipError('invalid', 'registration trunks need the carrier password', [{ path: 'password', message: 'required for registration trunks' }]);
    if (input.authMode === 'ip' && password !== undefined) throw new SipError('invalid', 'IP-authenticated trunks have no password', [{ path: 'password', message: 'only for registration trunks' }]);
    if (await this.trunks().findOne({ name: input.name })) throw new SipError('conflict', `trunk ${input.name} already exists`);
    const id = randomUUID();
    const secretName = `sip.trunk.${id}`;
    const secretId = password === undefined ? null : (await this.vault.put(secretName, 'sip-trunk-password', password)).id;
    const now = this.now();
    const doc = trunkDocFrom(id, input, secretId, now, now);
    try {
      await this.trunks().insertOne(doc);
    } catch (err) {
      if (secretId) await this.vault.delete(secretName).catch(() => undefined);
      if (isDuplicateKey(err)) throw new SipError('conflict', `trunk ${input.name} already exists`);
      throw err;
    }
    await this.log(actorId, meta, { action: 'sip.trunk.created', targetType: 'sip_trunk', targetId: id, details: { name: input.name, operator: input.operator, authMode: input.authMode, host: input.host, carrierLogin: secretId !== null } });
    return { trunk: trunkView(doc) };
  }

  async updateTrunk(id: string, raw: unknown, actorId: string, meta: RequestMeta = {}) {
    const cur = await this.trunks().findOne({ _id: id });
    if (!cur) throw new SipError('not_found', 'trunk not found');
    this.assertNotMeta(cur); // Phase 11
    const { password: rawPassword, ...patch } = asObject(raw);
    this.assertNotMeta(patch as { operator: string }); // Phase 11
    const password = this.parsePassword(rawPassword);
    const input = TrunkInput.parse({
      name: cur.name,
      operator: cur.operator,
      authMode: cur.auth_mode,
      host: cur.host,
      port: cur.port,
      transport: cur.transport,
      matchCidrs: cur.match_cidrs,
      codecs: cur.codecs,
      dtmfMode: cur.dtmf_mode,
      numberFormat: cur.number_format,
      maxChannels: cur.max_channels,
      maxCps: cur.max_cps ?? null,
      handoffId: cur.handoff_id ?? null,
      username: cur.username,
      fromDomain: cur.from_domain,
      enabled: cur.enabled,
      ...patch,
    });
    if (input.authMode === 'ip' && password !== undefined) throw new SipError('invalid', 'IP-authenticated trunks have no password', [{ path: 'password', message: 'only for registration trunks' }]);
    if (input.authMode === 'register' && password === undefined && cur.secret_id === null) {
      throw new SipError('invalid', 'registration trunks need the carrier password', [{ path: 'password', message: 'required for registration trunks' }]);
    }
    for (const hid of new Set([input.handoffId, cur.handoff_id].filter((x): x is string => typeof x === 'string' && x !== ''))) if (input.enabled && !cur.enabled) await this.assertHandoffPermits(hid); // WP2: clearing handoffId does not bypass the check
    if (input.name !== cur.name && (await this.trunks().findOne({ name: input.name }))) throw new SipError('conflict', `trunk ${input.name} already exists`);
    const secretName = `sip.trunk.${id}`;
    let secretId = cur.secret_id;
    // Replacing an existing secret happens only after the trunk row is saved, so a failed update never changes the carrier password.
    const replaceLater = input.authMode === 'register' && password !== undefined && cur.secret_id !== null;
    if (input.authMode === 'register' && password !== undefined && !replaceLater) secretId = (await this.vault.put(secretName, 'sip-trunk-password', password)).id;
    const now = this.now();
    const next = trunkDocFrom(id, input, input.authMode === 'register' ? secretId : null, cur.created_at, now);
    const { _id, created_at, ...set } = next;
    void _id;
    void created_at;
    try {
      await this.trunks().updateOne({ _id: id }, { $set: set });
    } catch (err) {
      // A secret written for a trunk row that never got its secret_id would stay in the vault forever.
      if (input.authMode === 'register' && password !== undefined && !replaceLater) await this.vault.delete(secretName).catch(() => undefined);
      if (isDuplicateKey(err)) throw new SipError('conflict', `trunk ${input.name} already exists`);
      throw err;
    }
    if (replaceLater) await this.vault.put(secretName, 'sip-trunk-password', password as string);
    // Switching to IP authentication leaves nothing to keep: do not retain the carrier password.
    if (input.authMode === 'ip' && cur.secret_id) await this.vault.delete(secretName).catch(() => undefined);
    await this.log(actorId, meta, {
      action: 'sip.trunk.updated',
      targetType: 'sip_trunk',
      targetId: id,
      details: { name: cur.name, changed: changedKeys(cur, set), passwordReplaced: password !== undefined },
    });
    return { trunk: trunkView(next) };
  }

  async deleteTrunk(id: string, actorId: string, meta: RequestMeta = {}) {
    const cur = await this.trunks().findOne({ _id: id });
    if (!cur) throw new SipError('not_found', 'trunk not found');
    this.assertNotMeta(cur); // Phase 11
    const [dids, eps] = await Promise.all([this.dids().countDocuments({ trunk_id: id }), this.endpoints().countDocuments({ outbound_trunk_id: id })]);
    if (dids || eps) throw new SipError('in_use', `trunk is in use by ${dids} DID(s) and ${eps} endpoint(s); remove those first`);
    await this.trunks().deleteOne({ _id: id });
    if (cur.secret_id) await this.vault.delete(`sip.trunk.${id}`).catch(() => undefined);
    await this.log(actorId, meta, { action: 'sip.trunk.deleted', targetType: 'sip_trunk', targetId: id, details: { name: cur.name } });
  }

  // ------------------------------------------------------------------------ trunk from a carrier handoff (WP2, ADR-96)

  private async loadHandoff(id: string): Promise<HandoffDoc> {
    const h = await this.store.col<HandoffDoc>('carrier_handoffs').findOne({ _id: id });
    if (!h) throw new SipError('not_found', 'carrier handoff not found');
    return h;
  }

  /** A trunk created from a handoff may only be enabled while the carrier has not forbidden carrying it over a VPN. */
  private async assertHandoffPermits(handoffId: string): Promise<void> {
    const h = await this.store.col<HandoffDoc>('carrier_handoffs').findOne({ _id: handoffId });
    if (h && h.carrier.vpnPermission === 'forbidden') {
      throw new SipError('invalid', 'the carrier handoff forbids carrying the trunk over a VPN; the trunk cannot be enabled', [{ path: 'enabled', message: 'blocked by the handoff (vpnPermission = forbidden)' }]);
    }
  }

  /** What a trunk created from this handoff would contain, and what is missing. Read-only. */
  async handoffTrunkPreview(handoffId: string) {
    const h = await this.loadHandoff(handoffId);
    const r = prefillFromHandoff(h);
    const existing = await this.trunks().find({ handoff_id: handoffId }, { projection: { name: 1 } }).toArray();
    return { handoffId, handoffLabel: h.label, ok: r.ok, prefill: r.prefill, refusals: r.refusals, notes: r.notes, existingTrunks: existing.map((t) => t.name) };
  }

  async createTrunkFromHandoff(handoffId: string, raw: unknown, actorId: string, meta: RequestMeta = {}) {
    const h = await this.loadHandoff(handoffId);
    const parsed = TrunkFromHandoffInput.safeParse(raw);
    if (!parsed.success) throw new SipError('invalid', 'invalid trunk settings', parsed.error.issues.map((i) => ({ path: i.path.join('.') || 'body', message: i.message })));
    const r = prefillFromHandoff(h);
    if (!r.ok || !r.prefill) throw new SipError('invalid', 'the handoff cannot be turned into a trunk yet', r.refusals);
    const { name, enabled, transport, port, numberFormat, username, password, fromDomain, maxChannels, maxCps } = parsed.data;
    if (enabled) await this.assertHandoffPermits(handoffId);
    const body: Record<string, unknown> = {
      name,
      operator: r.prefill.operator,
      authMode: r.prefill.authMode,
      host: r.prefill.host,
      port: port ?? r.prefill.port,
      matchCidrs: r.prefill.matchCidrs,
      codecs: r.prefill.codecs,
      dtmfMode: r.prefill.dtmfMode,
      maxChannels: maxChannels ?? r.prefill.maxChannels,
      maxCps: maxCps === undefined ? r.prefill.maxCps : maxCps,
      handoffId,
      enabled,
      ...(transport ? { transport } : {}),
      ...(numberFormat ? { numberFormat } : {}),
      ...(username !== undefined ? { username } : {}),
      ...(fromDomain !== undefined ? { fromDomain } : {}),
      ...(password !== undefined ? { password } : {}),
    };
    return this.createTrunk(body, actorId, meta);
  }

  // ------------------------------------------------------------------------ DIDs

  private async checkDidRefs(i: DidInput) {
    const fields: { path: string; message: string }[] = [];
    const trunkDoc = await this.trunks().findOne({ _id: i.trunkId });
    if (!trunkDoc) fields.push({ path: 'trunkId', message: 'trunk not found' });
    else if (trunkDoc.operator === 'meta') fields.push({ path: 'trunkId', message: 'WhatsApp (Meta) trunks have no DIDs; they are managed by their WhatsApp connection' }); // Phase 11
    const ep = i.routeEndpointId ? await this.endpoints().findOne({ _id: i.routeEndpointId }) : null;
    if (i.routeEndpointId && !ep) fields.push({ path: 'routeEndpointId', message: 'endpoint not found' });
    // A DID allocated to an application only routes to that application's voice accounts, and vice versa.
    const alloc = await this.didAllocations().findOne({ _id: i.number });
    if (ep?.app_id && (!alloc || alloc.app_id !== ep.app_id)) {
      fields.push({ path: 'routeEndpointId', message: `this endpoint belongs to application ${ep.app_id}; allocate the DID to it first` });
    } else if (ep && alloc && ep.app_id !== alloc.app_id) {
      fields.push({ path: 'routeEndpointId', message: `this DID is allocated to application ${alloc.app_id}; route it to one of that application's voice accounts or to nothing` });
    }
    if (fields.length) throw new SipError('invalid', 'invalid DID settings', fields);
  }

  async createDid(raw: unknown, actorId: string, meta: RequestMeta = {}) {
    const input = DidInput.parse(raw);
    await this.checkDidRefs(input);
    const now = this.now();
    const doc: DidDoc = { _id: input.number, trunk_id: input.trunkId, route_endpoint_id: input.routeEndpointId, label: input.label, enabled: input.enabled, created_at: now, updated_at: now, ...newDidLifecycleFields(now, input.enabled) } as DidDoc; // 0.9.0: D4 lifecycle defaults
    try {
      await this.dids().insertOne(doc);
    } catch (err) {
      if (isDuplicateKey(err)) throw new SipError('conflict', `DID ${input.number} already exists`);
      throw err;
    }
    await this.log(actorId, meta, { action: 'sip.did.created', targetType: 'did_number', targetId: input.number, details: { trunkId: input.trunkId, routeEndpointId: input.routeEndpointId } });
    return { did: didView(doc) };
  }

  async updateDid(number: string, raw: unknown, actorId: string, meta: RequestMeta = {}) {
    const cur = await this.dids().findOne({ _id: number });
    if (!cur) throw new SipError('not_found', 'DID not found');
    const patch = asObject(raw);
    const input = DidInput.parse({ number: cur._id, trunkId: cur.trunk_id, routeEndpointId: cur.route_endpoint_id, label: cur.label, enabled: cur.enabled, ...patch });
    if (input.number !== cur._id) throw new SipError('invalid', 'the number cannot be changed', [{ path: 'number', message: 'cannot be changed; add a new DID instead' }]);
    await this.checkDidRefs(input);
    if (input.trunkId !== cur.trunk_id) {
      const users = await this.endpoints().countDocuments({ outbound_did: cur._id });
      if (users) throw new SipError('in_use', `${users} endpoint(s) use this DID as caller ID; change them first`);
    }
    const set = { trunk_id: input.trunkId, route_endpoint_id: input.routeEndpointId, label: input.label, enabled: input.enabled, updated_at: this.now() };
    await this.dids().updateOne({ _id: number }, { $set: set, $inc: { version: 1 } }); // 0.9.0: DID version (optimistic concurrency of the integration)
    await this.log(actorId, meta, { action: 'sip.did.updated', targetType: 'did_number', targetId: number, details: { changed: changedKeys(cur, set) } });
    return { did: didView({ ...cur, ...set }) };
  }

  async deleteDid(number: string, actorId: string, meta: RequestMeta = {}) {
    const cur = await this.dids().findOne({ _id: number });
    if (!cur) throw new SipError('not_found', 'DID not found');
    if (await this.didAllocations().findOne({ _id: number })) throw new SipError('in_use', 'this DID is allocated to an application; release it first');
    const users = await this.endpoints().countDocuments({ outbound_did: number });
    if (users) throw new SipError('in_use', `${users} endpoint(s) use this DID as caller ID; change them first`);
    await this.dids().deleteOne({ _id: number });
    // The schedule and fallback belong to the number: they must not come back when it is created again.
    await this.store.col<{ _id: string }>('did_routing').deleteOne({ _id: number });
    await this.log(actorId, meta, { action: 'sip.did.deleted', targetType: 'did_number', targetId: number, details: { trunkId: cur.trunk_id } });
  }

  // ------------------------------------------------------------------------ DID bulk import and export (SIP-03, ADR-97)

  /**
   * Imports many numbers into one trunk. Every row is normalised to E.164 and checked against the file and the database; the result lists
   * each row. With dryRun nothing is written. Otherwise the valid rows are inserted in one transaction (all rows must be valid unless
   * skipInvalid is set).
   */
  async importDids(raw: unknown, actorId: string, meta: RequestMeta = {}) {
    const parsed = DidImportInput.safeParse(raw);
    if (!parsed.success) throw new SipError('invalid', 'invalid import request', parsed.error.issues.map((i) => ({ path: i.path.join('.') || 'body', message: i.message })));
    const input = parsed.data;
    const trunk = await this.trunks().findOne({ _id: input.trunkId });
    if (!trunk) throw new SipError('not_found', 'trunk not found');
    this.assertNotMeta(trunk);
    let rows: ImportRowInput[];
    if (input.csv !== undefined) {
      const r = rowsFromCsv(input.csv);
      if (r.error) throw new SipError('invalid', r.error, [{ path: 'csv', message: r.error }]);
      rows = r.rows;
    } else rows = input.rows!;

    type Status = 'create' | 'exists_same_trunk' | 'conflict' | 'duplicate_in_file' | 'invalid';
    interface RowResult { line: number; input: string; number: string | null; status: Status; message: string | null; endpoint: string | null }
    const results: RowResult[] = [];
    const normalised = rows.map((r) => normaliseNumber(r.number));
    const existing = new Map((await this.dids().find({ _id: { $in: normalised.filter((n): n is string => n !== null) } }).toArray()).map((d) => [d._id, d]));
    const trunkNames = new Map((await this.trunks().find({}, { projection: { name: 1 } }).toArray()).map((t) => [t._id, t.name]));
    const endpointNames = [...new Set(rows.map((r) => r.endpoint).filter((x): x is string => !!x))];
    const eps = new Map((await this.endpoints().find({ username: { $in: endpointNames } }).toArray()).map((e) => [e.username, e]));
    const seen = new Set<string>();
    const toCreate: DidDoc[] = [];
    const now = this.now();
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!;
      const n = normalised[i] ?? null;
      const base = { line: i + 1, input: r.number.slice(0, 40), number: n, endpoint: r.endpoint ?? null };
      const label = (r.label ?? '').trim();
      if (!n) { results.push({ ...base, status: 'invalid', message: 'not a valid phone number (use +CC..., 00CC..., 10 digits, or 0 + 10 digits)' }); continue; }
      if (!validLabel(label)) { results.push({ ...base, status: 'invalid', message: 'label: letters, digits, spaces and . , _ - + @ & only (max 60)' }); continue; }
      if (seen.has(n)) { results.push({ ...base, status: 'duplicate_in_file', message: 'the number appears earlier in the file' }); continue; }
      seen.add(n);
      const ex = existing.get(n);
      if (ex) {
        results.push(ex.trunk_id === trunk._id
          ? { ...base, status: 'exists_same_trunk', message: 'already on this trunk (left unchanged)' }
          : { ...base, status: 'conflict', message: `already on trunk ${trunkNames.get(ex.trunk_id) ?? 'another trunk'}` });
        continue;
      }
      let ep: EndpointDoc | undefined;
      if (r.endpoint) {
        ep = eps.get(r.endpoint);
        if (!ep) { results.push({ ...base, status: 'invalid', message: `endpoint ${r.endpoint} not found` }); continue; }
        if (ep.app_id) { results.push({ ...base, status: 'invalid', message: 'application voice accounts cannot be routed from an import; allocate the number to the application instead' }); continue; }
      }
      if (await this.didAllocations().findOne({ _id: n })) { results.push({ ...base, status: 'conflict', message: 'allocated to an application' }); continue; }
      results.push({ ...base, status: 'create', message: null });
      toCreate.push({ _id: n, trunk_id: trunk._id, route_endpoint_id: ep?._id ?? null, label, enabled: true, created_at: now, updated_at: now, ...newDidLifecycleFields(now, true) } as DidDoc);
    }
    const counts = { total: rows.length, create: 0, exists_same_trunk: 0, conflict: 0, duplicate_in_file: 0, invalid: 0 } as Record<string, number>;
    for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
    const errors = counts.conflict! + counts.duplicate_in_file! + counts.invalid!;
    const willWrite = !input.dryRun && toCreate.length > 0 && (errors === 0 || input.skipInvalid);
    let created = 0;
    if (willWrite) {
      try {
        await this.store.transaction(async (tx) => {
          await this.dids().insertMany(toCreate, { session: tx });
        });
        created = toCreate.length;
      } catch (err) {
        if (isDuplicateKey(err)) throw new SipError('conflict', 'a number was added by someone else while importing; run the import again');
        throw err;
      }
      await this.log(actorId, meta, { action: 'sip.did.imported', targetType: 'sip_trunk', targetId: trunk._id, details: { trunk: trunk.name, created, skipped: counts.exists_same_trunk, rejected: errors, source: input.csv !== undefined ? 'csv' : 'rows' } });
    }
    return { dryRun: input.dryRun, applied: created > 0, created, wouldCreate: toCreate.length, counts, blocked: !input.dryRun && !willWrite && errors > 0 && !input.skipInvalid, results };
  }

  /** All numbers as CSV (number,trunk,endpoint,label,enabled); cells that a spreadsheet could read as formulas are neutralised. */
  async exportDidsCsv(trunkId?: string) {
    const filter = trunkId ? { trunk_id: trunkId } : {};
    const [dids, trunks, eps] = await Promise.all([
      this.dids().find(filter, { sort: { _id: 1 } }).toArray(),
      this.trunks().find({}, { projection: { name: 1 } }).toArray(),
      this.endpoints().find({}, { projection: { username: 1 } }).toArray(),
    ]);
    const tn = new Map(trunks.map((t) => [t._id, t.name]));
    const en = new Map(eps.map((e) => [e._id, e.username]));
    const lines = ['number,trunk,endpoint,label,enabled', ...dids.map((d) => [d._id, tn.get(d.trunk_id) ?? '', d.route_endpoint_id ? (en.get(d.route_endpoint_id) ?? '') : '', d.label, d.enabled ? 'yes' : 'no'].map(csvCell).join(','))];
    return { filename: 'betazen-dids.csv', contentType: 'text/csv', count: dids.length, csv: lines.join('\r\n') + '\r\n' };
  }

  // ------------------------------------------------------------------------ client networks

  async clientNetworks(): Promise<string[]> {
    const d = await this.settings().findOne({ _id: SETTING_CLIENT_NETWORKS });
    const parsed = SipClientNetworks.safeParse(d?.value ?? []);
    return parsed.success ? parsed.data : [];
  }

  async setClientNetworks(raw: unknown, actorId: string, meta: RequestMeta = {}) {
    const cidrs = [...new Set(SipClientNetworks.parse(raw))];
    const now = this.now();
    await this.settings().updateOne({ _id: SETTING_CLIENT_NETWORKS }, { $set: { value: cidrs, updated_at: now, updated_by: actorId } }, { upsert: true });
    await this.log(actorId, meta, { action: 'sip.client_networks.updated', targetType: 'server_setting', targetId: SETTING_CLIENT_NETWORKS, details: { cidrs } });
    return { clientNetworks: cidrs };
  }

  // ------------------------------------------------------------------------ rendering

  /** Builds the renderer input from the stored state; decrypts the secrets it needs. */
  async buildRenderInput(revision: number): Promise<RenderInput> {
    const routed = new Set((await this.store.col<{ _id: string }>('did_routes').find({}, { projection: { _id: 1 } }).toArray()).map((r) => r._id)); // Phase 10
    // WP2 (ADR-95): a number with business hours must reach the call runtime even without an endpoint (the runtime decides what happens when it is closed).
    for (const r of await this.store.col<{ _id: string }>('did_routing').find({ schedule: { $ne: null } }, { projection: { _id: 1 } }).toArray()) routed.add(r._id);
    const [eps, trs, dids] = await Promise.all([
      this.endpoints().find({}, { sort: { extension: 1 } }).toArray(),
      this.trunks().find({}, { sort: { name: 1 } }).toArray(),
      this.dids().find({}, { sort: { _id: 1 } }).toArray(),
    ]);
    const enabledTrunks = trs.filter((t) => t.enabled);
    const trunkById = new Map(enabledTrunks.map((t) => [t._id, t]));
    const enabledEps = eps.filter((e) => e.enabled);
    const epById = new Map(enabledEps.map((e) => [e._id, e]));

    // A DID the owner took out of service is no longer presented as caller ID either.
    const didEnabled = new Map(dids.map((d) => [d._id, d.enabled]));
    const fraudCfg = await this.fraudRenderConfig();
    const endpoints: RenderEndpoint[] = [];
    for (const e of enabledEps) {
      const pw = await this.vault.getById(e.secret_id);
      if (pw === null) throw new SipError('secret_missing', `the password of endpoint ${e.username} is missing from the vault; rotate it`);
      const trunk = e.outbound_trunk_id ? trunkById.get(e.outbound_trunk_id) : undefined;
      endpoints.push({
        username: e.username,
        extension: e.extension,
        displayName: e.display_name,
        codecs: e.codecs,
        maxContacts: e.max_contacts,
        passwordMd5: passwordMd5(e.username, pw),
        webrtc: e.webrtc === true,
        ...(e.dtmf_mode && e.dtmf_mode !== 'rfc4733' ? { dtmfMode: e.dtmf_mode } : {}),
        // A disabled trunk (or no caller ID) means no outbound calling, never a half-configured route.
        outbound: trunk && e.outbound_did && didEnabled.get(e.outbound_did) !== false ? { trunkName: trunk.name, callerE164: e.outbound_did, allowedPrefixes: e.allowed_prefixes, maxConcurrent: fraudCfg.maxConcurrentOf(e.username) } : null,
      });
    }

    const trunks: RenderTrunk[] = [];
    for (const t of enabledTrunks) {
      if (t.operator === 'meta') continue; // Phase 11: rendered by the Meta profile below
      let password: string | null = null;
      if (t.auth_mode === 'register') {
        password = t.secret_id ? await this.vault.getById(t.secret_id) : null;
        if (password === null) throw new SipError('secret_missing', `the carrier password of trunk ${t.name} is missing from the vault; set it again`);
      }
      trunks.push({
        name: t.name,
        operator: t.operator,
        authMode: t.auth_mode,
        host: t.host,
        port: t.port,
        transport: t.transport,
        matchCidrs: t.match_cidrs,
        codecs: t.codecs,
        dtmfMode: t.dtmf_mode,
        numberFormat: t.number_format,
        maxChannels: t.max_channels,
        username: t.username,
        password,
        fromDomain: t.from_domain,
        dids: dids
          .filter((d) => d.enabled && d.trunk_id === t._id)
          .map((d) => ({ e164: d._id, endpointUsername: d.route_endpoint_id ? (epById.get(d.route_endpoint_id)?.username ?? null) : null, label: d.label, managed: routed.has(d._id) })),
      });
    }
    // Calls go through the runtime (Stasis) unless the owner switched to the direct Phase 6 dialplan.
    const mode = (await this.settings().findOne({ _id: 'calls.runtime_mode' }))?.value;
    const callRuntime: 'controlled' | 'direct' = mode === 'direct' ? 'direct' : 'controlled';
    const join = callRuntime === 'controlled' && enabledEps.some((e) => !!e.app_id);
    const fraud = { blockedPrefixes: fraudCfg.blockedPrefixes }; // Phase 13
    // WP2 (ADR-96): a carrier trunk on TLS uses the same transport block and certificate as WhatsApp; without the installed certificate it cannot be rendered.
    const tlsTrunks = trunks.filter((t) => t.transport === 'tls');
    const tlsHost = tlsTrunks.length ? (this.tlsHostFn?.() ?? this.meta?.tlsHost() ?? null) : null;
    if (tlsTrunks.length && !tlsHost) {
      throw new SipError('invalid', `trunk ${tlsTrunks.map((t) => t.name).join(', ')} uses TLS, but no server certificate is installed for SIP over TLS; set up the SIP TLS certificate first (Domains > certificates) or switch the trunk to UDP/TCP`, [{ path: 'transport', message: 'SIP TLS certificate not installed' }]);
    }
    const tlsFlag = tlsTrunks.length ? { tlsTransport: true } : {};
    // Phase 5: carrier transports of active handoffs (empty = none, the rendered files stay as they were).
    const carrierTransports = this.carrierTransportsFn ? await this.carrierTransportsFn() : [];
    const carrier = carrierTransports.length ? { carrierTransports } : {};
    // Phase 11: WhatsApp trunks, only when the Meta module is attached and a Meta trunk exists.
    const mp = this.meta && enabledTrunks.some((t) => t.operator === 'meta') ? await this.meta.renderPart(enabledTrunks, false) : null;
    if (mp) {
      trunks.push(...mp.trunks);
      return { revision, endpoints, trunks, callRuntime, join, fraud, ...carrier, ...tlsFlag, ...(mp.metaTls ? { metaTls: mp.metaTls } : {}), ...(mp.skipped.length ? { metaSkipped: mp.skipped } : {}) };
    }
    return { revision, endpoints, trunks, callRuntime, join, fraud, ...carrier, ...tlsFlag };
  }

  /** Phase 13 (ADR-62): what the dialplan needs from the fraud policy: blocked prefixes and the per-endpoint concurrency limit (direct mode). */
  private async fraudRenderConfig(): Promise<{ blockedPrefixes: string[]; maxConcurrentOf: (username: string) => number }> {
    const [policyRow, limits] = await Promise.all([
      this.settings().findOne({ _id: 'fraud.policy' }),
      this.store.col<{ _id: string; max_concurrent: number | null }>('fraud_limits').find({ kind: 'endpoint' } as never, { limit: 5000 }).toArray().catch(() => []),
    ]);
    const policy = fraudPolicyOf(policyRow?.value);
    const byName = new Map(limits.map((l) => [l._id.slice('endpoint:'.length), l.max_concurrent]));
    return { blockedPrefixes: policy.blockedPrefixes, maxConcurrentOf: (u) => byName.get(u) ?? policy.endpointDefaults.maxConcurrent };
  }

  /** Phase 11: the networks the firewall opens for Meta's SIP and RTP; empty while no Meta trunk is rendered. */
  async metaFirewallCidrs(): Promise<string[]> {
    if (!this.meta) return [];
    const trs = await this.trunks().find({ operator: 'meta', enabled: true }).toArray();
    if (!trs.length) return [];
    return (await this.meta.renderPart(trs, false)).metaCidrs;
  }

  /** Phase 11: whether apply jobs carry a metaCidrs parameter (any Meta trunk or confirmed Meta range exists), so installations without WhatsApp keep their job parameters unchanged. */
  private async metaFirewallManaged(): Promise<boolean> {
    if (!this.meta) return false;
    const [t, s] = await Promise.all([this.trunks().countDocuments({ operator: 'meta' }), this.settings().countDocuments({ _id: 'meta.ip_ranges' })]);
    return t + s > 0;
  }

  /** Enabled trunks' signalling networks and IPv4 hosts, plus the owner's client networks. */
  async firewallCidrs(): Promise<string[]> {
    const [trs, nets] = await Promise.all([this.trunks().find({ enabled: true }).toArray(), this.clientNetworks()]);
    const out = new Set<string>();
    for (const t of trs) {
      for (const c of t.match_cidrs) out.add(c);
      if (isIPv4(t.host)) out.add(t.host);
    }
    for (const n of nets) out.add(n);
    const list = [...out];
    if (list.length > MAX_FIREWALL_CIDRS) throw new SipError('too_many_networks', `${list.length} networks would be opened in the firewall (max ${MAX_FIREWALL_CIDRS}); remove some`);
    return list;
  }

  /** Hashes of the files as shown to the owner. The hash of the real pjsip file would let a weak carrier password be guessed offline, so it travels only in the agent request. */
  private shownHashes(r: { pjsipRedacted: string; dialplan: string; sha256: { dialplan: string } }) {
    return { pjsip: createHash('sha256').update(r.pjsipRedacted).digest('hex'), dialplan: r.sha256.dialplan };
  }

  private contentHash(r: { pjsip: string; dialplan: string }, firewall: string[], metaCidrs: string[] = []): string {
    // Phase 11: the Meta networks join the hash only when there are any, so every existing hash stays identical.
    const parts = metaCidrs.length ? [r.pjsip, r.dialplan, [...firewall].sort(), [...metaCidrs].sort()] : [r.pjsip, r.dialplan, [...firewall].sort()];
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  }

  /** Hash of what would be installed, independent of the revision number in the file headers. */
  private async currentContentHash(): Promise<string> {
    const [input, firewall, metaCidrs] = await Promise.all([this.buildRenderInput(0), this.firewallCidrs(), this.metaFirewallCidrs()]);
    return this.contentHash(renderAsterisk(input), firewall, metaCidrs);
  }

  private async lastApplied() {
    return this.versions().findOne({ kind: 'asterisk', status: 'applied' }, { sort: { revision: -1 } });
  }

  /** Phase 10: true while saved SIP changes have not been applied (the DID route panel shows "apply required"). */
  async hasPendingChanges(): Promise<boolean> {
    return this.pendingChanges(await this.lastApplied());
  }

  private async pendingChanges(applied: ConfigVersionDoc | null): Promise<boolean> {
    try {
      if (!applied) {
        const [e, t] = await Promise.all([this.endpoints().countDocuments({}), this.trunks().countDocuments({})]);
        return e + t > 0;
      }
      return (await this.currentContentHash()) !== applied.content_sha256;
    } catch {
      return true; // cannot render (e.g. a secret is missing): there is something to fix
    }
  }

  private async nextRevision(): Promise<number> {
    const last = await this.versions().find({ kind: 'asterisk' }, { sort: { revision: -1 }, limit: 1, projection: { revision: 1 } }).toArray();
    return (last[0]?.revision ?? 0) + 1;
  }

  async preview() {
    await this.reconcileVersions();
    const revision = await this.nextRevision();
    const [input, firewallCidrs, applied, metaCidrs] = await Promise.all([this.buildRenderInput(revision), this.firewallCidrs(), this.lastApplied(), this.metaFirewallCidrs()]);
    const r = renderAsterisk(input);
    return {
      revision,
      pjsip: r.pjsipRedacted,
      dialplan: r.dialplan,
      sha256: this.shownHashes(r),
      firewallCidrs,
      ...(metaCidrs.length ? { metaCidrs } : {}), // Phase 11
      // Same rule as overview(): the hash must ignore the revision number in the file headers.
      pendingChanges: await this.pendingChanges(applied),
    };
  }

  /**
   * AGT-02: renders the configuration that would be applied next and starts the read-only `asterisk.validate` job with the real
   * files as payload (helper-side syntax and content check; nothing is installed or reloaded). No version is recorded.
   */
  async startValidation(actorId: string, meta: RequestMeta = {}): Promise<{ job: JobDoc; revision: number }> {
    await this.reconcileVersions();
    const revision = await this.nextRevision();
    const input = await this.buildRenderInput(revision);
    const r = renderAsterisk(input);
    const job = await this.jobs.start('asterisk.validate', { sha256: r.sha256 }, actorId, meta, { pjsip: r.pjsip, dialplan: r.dialplan });
    return { job, revision };
  }

  // ------------------------------------------------------------------------ apply

  /** Renders, records the version (redacted) and starts the apply job with the real files as payload. */
  async apply(actorId: string, meta: RequestMeta = {}) {
    await this.reconcileVersions();
    const revision = await this.nextRevision();
    // Taken before reading any state: voice-account changes up to this instant are contained in the render.
    const renderStartedAt = this.now();
    const [input, firewallCidrs, metaCidrs, metaManaged] = await Promise.all([this.buildRenderInput(revision), this.firewallCidrs(), this.metaFirewallCidrs(), this.metaFirewallManaged()]);
    const r = renderAsterisk(input);
    const doc: ConfigVersionDoc = {
      _id: randomUUID(),
      kind: 'asterisk',
      revision,
      render_started_at: renderStartedAt,
      status: 'applying',
      sha256: this.shownHashes(r),
      content_sha256: this.contentHash(renderAsterisk({ ...input, revision: 0 }), firewallCidrs, metaCidrs),
      files: { pjsip: r.pjsipRedacted, dialplan: r.dialplan },
      job_id: null,
      created_at: this.now(),
      created_by: actorId,
    };
    try {
      await this.versions().insertOne(doc);
    } catch (err) {
      if (isDuplicateKey(err)) throw new SipError('conflict', 'another configuration revision was just created; try again');
      throw err;
    }
    let job: JobDoc;
    try {
      job = await this.jobs.start('asterisk.apply', { revision, sha256: r.sha256, firewallCidrs, ...(metaManaged ? { metaCidrs } : {}) }, actorId, meta, { pjsip: r.pjsip, dialplan: r.dialplan }); // Phase 11: metaCidrs
    } catch (err) {
      // The job never started (busy / invalid): the revision never ran, so do not leave it behind.
      await this.versions().deleteOne({ _id: doc._id, status: 'applying' }).catch(() => undefined);
      throw err;
    }
    await this.versions().updateOne({ _id: doc._id }, { $set: { job_id: job._id } });
    await this.log(actorId, meta, { action: 'sip.config.apply_requested', targetType: 'config_version', targetId: doc._id, details: { revision, jobId: job._id, firewallCidrs, ...(metaManaged ? { metaCidrs } : {}) } });
    return { job, revision };
  }

  /** Job hooks (registered in app-context). The version is addressed by the revision in the job parameters. */
  async onApplySucceeded(job: JobDoc) {
    const revision = (job.params as { revision: number }).revision;
    const now = this.now();
    const v = await this.versions().findOneAndUpdate({ kind: 'asterisk', revision, status: 'applying' }, { $set: { status: 'applied', finished_at: now, job_id: job._id } }, { returnDocument: 'after' });
    if (!v) return;
    await this.versions().updateMany({ kind: 'asterisk', status: 'applied', revision: { $ne: revision } }, { $set: { status: 'superseded' } });
    await this.settings().updateOne({ _id: SETTING_APPLIED_REVISION }, { $set: { value: revision, updated_at: now, updated_by: job.requested_by } }, { upsert: true });
    // Remember which dialplan is now installed: the kill switch and call limits only bind in controlled mode.
    const mode = (await this.settings().findOne({ _id: SETTING_RUNTIME_MODE }))?.value;
    await this.settings().updateOne({ _id: SETTING_APPLIED_RUNTIME_MODE }, { $set: { value: mode === 'direct' ? 'direct' : 'controlled', updated_at: now, updated_by: job.requested_by } }, { upsert: true });
    for (const fn of this.applyListeners) await fn(job);
  }

  async onApplyFailed(job: JobDoc, error: string | null) {
    const revision = (job.params as { revision: number }).revision;
    await this.versions().updateOne(
      { kind: 'asterisk', revision, status: 'applying' },
      { $set: { status: 'failed', finished_at: this.now(), job_id: job._id, error: error ? error.slice(0, 500) : 'the apply job failed' } },
    );
  }

  /** Versions whose job is gone or finished unsuccessfully (e.g. API restart) must not stay "applying". */
  async reconcileVersions() {
    const stuck = await this.versions().find({ kind: 'asterisk', status: 'applying' }).toArray();
    for (const v of stuck) {
      const job = v.job_id ? await this.jobs.get(v.job_id) : null;
      if (job && (job.status === 'queued' || job.status === 'running')) continue;
      // A job started a moment ago may not have its id recorded yet.
      if (!job && !v.job_id && this.now().getTime() - v.created_at.getTime() < 60_000) continue;
      if (job?.status === 'succeeded') await this.onApplySucceeded(job);
      else await this.versions().updateOne({ _id: v._id, status: 'applying' }, { $set: { status: 'failed', finished_at: this.now(), error: job?.error ?? 'interrupted before the result was recorded' } });
    }
  }

  async listVersions() {
    await this.reconcileVersions();
    const v = await this.versions().find({ kind: 'asterisk' }, { sort: { revision: -1 }, limit: 50 }).toArray();
    return { versions: v.map(versionView) };
  }

  // ------------------------------------------------------------------------ live status (ARI)

  /** Asterisk's own view of the PJSIP endpoints, over loopback ARI. Never fabricates: unreachable is reported as such. */
  async liveStatus(timeoutMs = 3000): Promise<{ reachable: boolean; error?: string; endpoints: LiveEndpoint[] }> {
    const cfg = loadAriConfig(this.runtimeEnvFile);
    if (!cfg.ok) return { reachable: false, error: cfg.error, endpoints: [] };
    const base = cfg.config.baseUrl;
    const headers = { authorization: `Basic ${Buffer.from(`${cfg.config.user}:${cfg.config.password}`).toString('base64')}` };
    try {
      const res = await fetch(`${base}/endpoints/PJSIP`, { headers, signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return { reachable: false, error: `ARI responded ${res.status}`, endpoints: [] };
      }
      const body = z
        .array(z.object({ resource: z.string(), state: z.string().optional(), channel_ids: z.array(z.string()).optional() }).passthrough())
        .parse(await res.json());
      return { reachable: true, endpoints: body.map((e) => ({ resource: e.resource, state: e.state ?? 'unknown', channelCount: e.channel_ids?.length ?? 0 })) };
    } catch (err) {
      return { reachable: false, error: err instanceof Error ? err.name : 'request failed', endpoints: [] };
    }
  }

  async startStatusJob(actorId: string, meta: RequestMeta = {}) {
    return this.jobs.start('asterisk.status' satisfies OpName, {}, actorId, meta);
  }
}

// ---------------------------------------------------------------------------- helpers

function asObject(raw: unknown): Record<string, unknown> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new SipError('invalid', 'request body must be a JSON object');
  return { ...(raw as Record<string, unknown>) };
}

function changedKeys(before: object, after: Record<string, unknown>): string[] {
  const b = before as Record<string, unknown>;
  return Object.keys(after)
    .filter((k) => k !== 'updated_at' && JSON.stringify(b[k]) !== JSON.stringify(after[k]))
    .sort();
}

function trunkDocFrom(id: string, i: TrunkInput, secretId: string | null, createdAt: Date, updatedAt: Date): TrunkDoc {
  return {
    _id: id,
    name: i.name,
    operator: i.operator,
    auth_mode: i.authMode,
    host: i.host,
    port: i.port,
    transport: i.transport,
    match_cidrs: i.matchCidrs,
    codecs: i.codecs,
    dtmf_mode: i.dtmfMode,
    number_format: i.numberFormat,
    max_channels: i.maxChannels,
    max_cps: i.maxCps,
    handoff_id: i.handoffId,
    username: i.username, // kept as entered; the renderer only uses it for registration
    secret_id: secretId,
    from_domain: i.fromDomain,
    enabled: i.enabled,
    created_at: createdAt,
    updated_at: updatedAt,
  };
}
