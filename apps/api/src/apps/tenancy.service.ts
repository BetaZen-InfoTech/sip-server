import { randomInt, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DomainService } from '../domains/domain.service';
import { isDuplicateKey, type Store, type Tx } from '../database/mongo';
import type { JobDoc } from '../jobs/job.service';
import type { PushSender, RtcProvider } from '../rtc/contracts';
import type { DeviceService } from '../rtc/device.service';
import type { AuditLog } from '../security/audit-log';
import { CODECS, e164 } from '../telephony/sip-model';
import { SipError, type ConfigVersionDoc, type DidDoc, type EndpointDoc, type SipService } from '../telephony/sip.service';
import type { RequestMeta, ApplicationDoc } from './application.service';
import type { CallOwnership, CallOwnershipResolver, OwnershipQuery, TenancyAppHooks } from './contracts';
import { afterCursor, decodeCursor, encodeCursor, toPage, type Page } from './paging';
import type { PolicyService } from './policy.service';
import { bizenlyTenantMapped, bizenlyWorkstations } from './bizenly'; // Phase 11
import type { AppProfileService } from './profiles.service'; // Phase 11

/** What the owner allocate/release paths need of the DID lifecycle service (bizenly/did-lifecycle.service.ts). */
export interface DidOwnerPort {
  ownerAssign(appId: string, number: string, input: { tenantId: string | null; note?: string }, actor: { type: 'owner' | 'application'; id: string }, meta: RequestMeta): Promise<void>;
  ownerRelease(appId: string, number: string, input: { reason?: string }, actor: { type: 'owner' | 'application'; id: string }, meta: RequestMeta): Promise<unknown>;
}

// ---------------------------------------------------------------------------- errors

/** A refusal with its HTTP status and stable code; the controllers render it in the standard envelope. */
export class TenancyError extends Error {
  override readonly name = 'TenancyError';
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const notFound = (what: string) => new TenancyError(404, 'not_found', `${what} not found`);
const invalid = (path: string, message: string) => new TenancyError(422, 'validation_failed', message, { fields: [{ path, message }] });

/** SipError → TenancyError so the callers see one error type. */
function fromSip(err: unknown): never {
  if (err instanceof SipError) {
    if (err.code === 'not_found') throw notFound('endpoint');
    if (err.code === 'invalid' || err.code === 'too_many_networks') throw new TenancyError(422, 'validation_failed', err.message, err.fields.length ? { fields: err.fields } : {});
    if (err.code === 'in_use') throw new TenancyError(409, 'in_use', err.message);
    throw new TenancyError(409, err.code, err.message);
  }
  throw err;
}

// ---------------------------------------------------------------------------- documents

export interface TenantDoc {
  _id: string;
  app_id: string;
  name: string;
  external_ref: string;
  agency_id: string | null;
  /** Phase 11: the Bizenly workstation (= external_ref); null for other applications. Immutable. */
  workstation_id?: string | null;
  status: 'active' | 'disabled';
  created_at: Date;
  updated_at: Date;
}
export type VoiceAccountState = 'pending_apply' | 'active' | 'disabled';
export interface VoiceAccountDoc {
  _id: string;
  app_id: string;
  tenant_id: string;
  endpoint_id: string;
  external_ref: string | null;
  display_name: string;
  desired_enabled: boolean;
  /** Phase 9: how an incoming call reaches this account. `sip` (default) rings its SIP contacts; `claim` offers the call to the application's devices. */
  incoming_mode?: 'sip' | 'claim';
  /** Who last disabled the account: an application may not undo an owner's disable. */
  disabled_by?: 'owner' | 'application' | 'workstation' | null; // 0.9.0: 'workstation' = switched off by a workstation suspension/decommission
  /** Phase 11: copied from the tenant at creation (immutable, indexed). */
  agency_id?: string | null;
  workstation_id?: string | null;
  state: VoiceAccountState;
  credentials_pending: boolean;
  changed_at: Date;
  rotations: { day: string; count: number };
  created_by: 'owner' | 'application';
  created_at: Date;
  updated_at: Date;
}
export interface DidAllocationDoc {
  _id: string; // E.164 = did_numbers._id
  app_id: string;
  tenant_id: string | null;
  note: string;
  allocated_at: Date;
  allocated_by: string;
}

// ---------------------------------------------------------------------------- input schemas (shared with the /v1 contract)

const REF_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
export const ExternalRef = z.string().trim().regex(REF_RE, 'letters, digits and _ . : - only (max 128)');
const DISPLAY_RE = /^[A-Za-z0-9 _.,()@&'+-]{1,40}$/;
const prefix = z.string().trim().regex(/^\+[1-9][0-9]{0,5}$/, 'prefix like +91 or +9180');

export const CreateTenantInput = z
  .object({
    name: z.string().trim().min(2).max(80),
    externalRef: ExternalRef,
    agencyId: ExternalRef.optional(),
  })
  .strict();
export const UpdateTenantInput = z
  .object({ name: z.string().trim().min(2).max(80).optional(), status: z.enum(['active', 'disabled']).optional() })
  .strict();

export const CreateVoiceAccountInput = z
  .object({
    tenantId: z.string().uuid(),
    displayName: z.string().trim().regex(DISPLAY_RE, 'letters, digits, spaces and . , ( ) @ & \' + - only (max 40)'),
    externalRef: ExternalRef.optional(),
    outboundDid: e164.optional(),
    allowedPrefixes: z.array(prefix).max(20).optional(),
    codecs: z.array(z.enum(CODECS)).min(1).max(4).optional(),
    maxContacts: z.number().int().min(1).max(3).optional(),
    /** Browser/app endpoint (WebRTC over WSS). */
    webrtc: z.boolean().optional(),
    /** PJSIP dtmf_mode; absent = rfc4733. WebRTC accounts only accept rfc4733. */
    dtmfMode: z.enum(['rfc4733', 'inband', 'info', 'auto']).optional(),
    incomingMode: z.enum(['sip', 'claim']).optional(),
  })
  .strict();
export type CreateVoiceAccountInput = z.infer<typeof CreateVoiceAccountInput>;

export const UpdateVoiceAccountInput = z
  .object({
    displayName: z.string().trim().regex(DISPLAY_RE, 'letters, digits, spaces and . , ( ) @ & \' + - only (max 40)').optional(),
    externalRef: ExternalRef.nullable().optional(),
    webrtc: z.boolean().optional(),
    /** PJSIP dtmf_mode; absent = rfc4733. WebRTC accounts only accept rfc4733. */
    dtmfMode: z.enum(['rfc4733', 'inband', 'info', 'auto']).optional(),
    incomingMode: z.enum(['sip', 'claim']).optional(),
  })
  .strict();

export const AllocateDidInput = z.object({ number: e164, tenantId: z.string().uuid().nullable().optional(), note: z.string().trim().max(200).optional() }).strict();

// ---------------------------------------------------------------------------- views

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export type TenantUsability = 'ok' | 'tenant_disabled' | 'tenant_not_mapped';

export function tenantView(t: TenantDoc, usability: TenantUsability) {
  return { id: t._id, name: t.name, externalRef: t.external_ref, agencyId: t.agency_id, status: t.status, usable: usability === 'ok' };
}

export function voiceAccountView(v: VoiceAccountDoc, ep: Pick<EndpointDoc, 'username' | 'extension' | 'outbound_did' | 'allowed_prefixes' | 'outbound_trunk_id'> & { webrtc?: boolean; dtmf_mode?: 'rfc4733' | 'inband' | 'info' | 'auto' }) {
  return {
    id: v._id,
    tenantId: v.tenant_id,
    externalRef: v.external_ref,
    displayName: v.display_name,
    state: v.state,
    credentialsPending: v.credentials_pending,
    enabled: v.desired_enabled,
    sip: { username: ep.username, extension: ep.extension },
    webrtc: ep.webrtc === true,
    dtmfMode: ep.dtmf_mode ?? ('rfc4733' as 'rfc4733' | 'inband' | 'info' | 'auto'),
    incomingMode: v.incoming_mode ?? ('sip' as 'sip' | 'claim'),
    agencyId: v.agency_id ?? null, // Phase 11
    workstationId: v.workstation_id ?? null, // Phase 11
    outbound: ep.outbound_trunk_id && ep.outbound_did ? { callerId: ep.outbound_did, allowedPrefixes: ep.allowed_prefixes } : null,
    createdBy: v.created_by,
    createdAt: iso(v.created_at)!,
    updatedAt: iso(v.updated_at)!,
  };
}
export type VoiceAccountView = ReturnType<typeof voiceAccountView>;

export const VOICE_ACCOUNT_NOTICE =
  'Copy the password now. It cannot be shown again. The account works after the owner applies the SIP configuration (state becomes active). Phones register only from networks the owner has listed under SIP → Client networks.';
export const ROTATE_NOTICE =
  'Copy the new password now. It cannot be shown again. The previous password keeps working until the owner applies the SIP configuration (credentialsPending is true until then).';

const MAX_ROTATIONS_PER_DAY = 10;
const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const randomName = (len: number) => {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < len; i++) s += alphabet[randomInt(alphabet.length)];
  return s;
};

type Actor = { type: 'owner' | 'application'; id: string };

/**
 * Tenants, voice accounts and DID allocations (APP-02, DB-07), plus call ownership resolution for the runtime.
 *
 * Isolation rule: every query that serves an application filters by `app_id`; ids in request bodies
 * are selectors only, looked up with that filter, and a miss is a 404 that does not reveal whether the
 * id exists for another application.
 */
export class TenancyService implements CallOwnershipResolver, TenancyAppHooks {
  private provisioning: { touch(): void } | null = null;

  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly sip: SipService,
    private readonly policies: PolicyService,
    private readonly domains: Pick<DomainService, 'publicIpv4'> | null,
    private readonly now: () => Date,
  ) {}

  private readonly createChains = new Map<string, Promise<unknown>>();

  useProvisioning(p: { touch(): void }) {
    this.provisioning = p;
  }

  /** Schedules the owner auto-apply of SIP config (no-op when auto-apply is off); for services that change rendered endpoint/DID data. */
  touchProvisioning(): void {
    this.provisioning?.touch();
  }

  private profiles: AppProfileService | null = null;
  /** Phase 11: Bizenly profile (voice account limit, default incoming mode). */
  useProfiles(p: AppProfileService) {
    this.profiles = p;
  }

  /** 0.9.0: the Bizenly DID lifecycle service; the owner allocate/release paths go through it (status, history, change feed). */
  private didOwner: DidOwnerPort | null = null;
  useDidOwner(p: DidOwnerPort) {
    this.didOwner = p;
  }

  /** 0.9.0: told after an endpoint-visible change of a tenant (voice account update/enable/disable/delete/rotate, workstation cascade); best effort. */
  private endpointChange: ((app: ApplicationDoc, tenantId: string | null) => Promise<unknown>) | null = null;
  useEndpointChangeHook(fn: (app: ApplicationDoc, tenantId: string | null) => Promise<unknown>) {
    this.endpointChange = fn;
  }
  private async endpointChanged(app: ApplicationDoc, tenantId: string | null): Promise<void> {
    try {
      await this.endpointChange?.(app, tenantId);
    } catch {
      /* the change feed is best effort; reconciliation repairs it */
    }
  }

  private rtc: RtcProvider | null = null;
  private devices: Pick<DeviceService, 'revokeForVoiceAccount' | 'removeAllForApp'> | null = null;
  private push: Pick<PushSender, 'removeForApp'> | null = null;

  /** Phase 13 (ADR-59): revokes unused WebSocket tickets of a voice account that was disabled or deleted. */
  private ticketRevoker: ((f: { voiceAccountId: string }) => Promise<unknown>) | null = null;
  useTicketRevoker(fn: (f: { voiceAccountId: string }) => Promise<unknown>) {
    this.ticketRevoker = fn;
  }

  /** Phase 9 collaborators (set once while the application context is built). */
  useRtc(h: { rtc?: RtcProvider; devices?: Pick<DeviceService, 'revokeForVoiceAccount' | 'removeAllForApp'>; push?: Pick<PushSender, 'removeForApp'> }) {
    if (h.rtc) this.rtc = h.rtc;
    if (h.devices) this.devices = h.devices;
    if (h.push) this.push = h.push;
  }

  private tenants() {
    return this.store.col<TenantDoc>('tenants');
  }
  private accounts() {
    return this.store.col<VoiceAccountDoc>('voice_accounts');
  }
  private allocations() {
    return this.store.col<DidAllocationDoc>('did_allocations');
  }
  private endpoints() {
    return this.store.col<EndpointDoc>('sip_endpoints');
  }
  private dids() {
    return this.store.col<DidDoc>('did_numbers');
  }
  private requests() {
    return this.store.col<{ _id: string; app_id: string; tenant_id: string | null; voice_account_id: string; state: string; metadata: Record<string, string> | null }>('call_requests');
  }

  private async log(actor: Actor, meta: RequestMeta, action: string, targetType: string, targetId: string, details: Record<string, unknown>, tx?: Tx) {
    await this.audit.append(
      { actorType: actor.type, actorId: actor.id, action, result: 'success', ip: meta.ip, requestId: meta.requestId, targetType, targetId, details },
      tx,
    );
  }

  // ------------------------------------------------------------------------ tenant usability

  /** Evaluated on every request, never cached: a tenant whose reference left the mapping stops working at once. */
  tenantUsability(app: ApplicationDoc, t: TenantDoc): TenantUsability {
    if (t.status !== 'active') return 'tenant_disabled';
    return this.isMapped(app, t.external_ref, t.agency_id) ? 'ok' : 'tenant_not_mapped';
  }

  private isMapped(app: ApplicationDoc, externalRef: string, agencyId: string | null): boolean {
    const m = app.mapping as Record<string, unknown>;
    switch (app.kind) {
      case 'bizenly':
        return bizenlyTenantMapped(m, externalRef, agencyId); // Phase 11: agencies[] and the legacy agencyId; every 0.7 tenant stays valid
      case 'waapi':
        return externalRef === (typeof m.phoneNumberId === 'string' ? m.phoneNumberId : m.waapiAccountId);
      case 'meta_whatsapp':
        return externalRef === m.phoneNumberId;
      default:
        return true;
    }
  }

  // ------------------------------------------------------------------------ tenants

  async listTenants(app: ApplicationDoc): Promise<ReturnType<typeof tenantView>[]> {
    const rows = await this.tenants().find({ app_id: app._id }, { sort: { created_at: 1, _id: 1 }, limit: 1000 }).toArray();
    return rows.map((t) => tenantView(t, this.tenantUsability(app, t)));
  }

  async pageTenants(app: ApplicationDoc, q: { limit: number; cursor?: string }, allowed?: string[] | null): Promise<Page<ReturnType<typeof tenantView>>> {
    const cur = decodeCursor(q.cursor);
    if (q.cursor && !cur) throw invalid('cursor', 'invalid cursor');
    const rows = await this.tenants()
      .find({ app_id: app._id, ...(allowed ? { _id: { $in: allowed } } : {}), ...afterCursor('created_at', cur, 1) }, { sort: { created_at: 1, _id: 1 }, limit: q.limit + 1 }) // Phase 11: allowed = ids a bound token may see
      .toArray();
    return toPage(rows, q.limit, (t) => t.created_at, (t) => tenantView(t, this.tenantUsability(app, t)));
  }

  /** Phase 11: the tenant of an external reference (Bizenly: the workstation), or null. */
  async tenantByRef(app: ApplicationDoc, externalRef: string): Promise<TenantDoc | null> {
    return this.tenants().findOne({ app_id: app._id, external_ref: externalRef });
  }

  async getTenant(app: ApplicationDoc, id: string): Promise<TenantDoc> {
    const t = await this.tenants().findOne({ _id: id, app_id: app._id });
    if (!t) throw notFound('tenant');
    return t;
  }

  async createTenant(app: ApplicationDoc, raw: unknown, actor: Actor, meta: RequestMeta = {}) {
    const input = CreateTenantInput.parse(raw);
    const m = app.mapping as Record<string, unknown>;
    // Phase 11: a Bizenly tenant's agency comes from the mapping of its workstation; a supplied agencyId must agree.
    let agencyId: string | null = null;
    if (app.kind === 'bizenly') {
      const mapped = bizenlyWorkstations(m).get(input.externalRef) ?? null;
      if (mapped !== null && input.agencyId !== undefined && input.agencyId !== mapped) throw invalid('agencyId', "does not match the workstation's agency in the application mapping");
      agencyId = mapped ?? input.agencyId ?? null;
    }
    if (app.kind !== 'bizenly' && input.agencyId) throw invalid('agencyId', 'only Bizenly tenants have an agency');
    if (!this.isMapped(app, input.externalRef, agencyId)) {
      throw invalid('externalRef', this.mappingHint(app));
    }
    const now = this.now();
    const doc: TenantDoc = { _id: randomUUID(), app_id: app._id, name: input.name, external_ref: input.externalRef, agency_id: agencyId, workstation_id: app.kind === 'bizenly' ? input.externalRef : null, status: 'active', created_at: now, updated_at: now };
    try {
      await this.store.transaction(async (tx) => {
        await this.tenants().insertOne(doc, { session: tx });
        await this.log(actor, meta, 'tenant.created', 'tenant', doc._id, { appId: app._id, name: doc.name, externalRef: doc.external_ref }, tx);
      });
    } catch (err) {
      if (isDuplicateKey(err)) throw new TenancyError(409, 'conflict', 'a tenant with this external reference already exists for the application');
      throw err;
    }
    return tenantView(doc, this.tenantUsability(app, doc));
  }

  private mappingHint(app: ApplicationDoc): string {
    switch (app.kind) {
      case 'bizenly':
        return 'must be one of the workstation IDs in the application mapping (and the agency must match the mapping)';
      case 'waapi':
        return 'must be the WAapi account ID, or the phone number ID of an official connection, from the application mapping';
      case 'meta_whatsapp':
        return 'must be the phone number ID from the application mapping';
      default:
        return 'invalid reference';
    }
  }

  /** Creates the tenants the mapping implies (Bizenly: one per workstation); existing ones are skipped. */
  async importFromMapping(app: ApplicationDoc, actor: Actor, meta: RequestMeta = {}) {
    const m = app.mapping as Record<string, unknown>;
    const wanted: { ref: string; name: string; agency: string | null }[] = [];
    if (app.kind === 'bizenly') {
      for (const [ws, agency] of bizenlyWorkstations(m)) wanted.push({ ref: ws, name: `Workstation ${ws}`.slice(0, 80), agency }); // Phase 11: every agency of the mapping
    } else if (app.kind === 'waapi') {
      const ref = typeof m.phoneNumberId === 'string' ? m.phoneNumberId : (m.waapiAccountId as string);
      wanted.push({ ref, name: `WAapi ${ref}`.slice(0, 80), agency: null });
    } else if (app.kind === 'meta_whatsapp') {
      wanted.push({ ref: m.phoneNumberId as string, name: `WhatsApp ${m.phoneNumberId as string}`.slice(0, 80), agency: null });
    }
    let created = 0;
    let skipped = 0;
    const now = this.now();
    for (const w of wanted) {
      const doc: TenantDoc = { _id: randomUUID(), app_id: app._id, name: w.name, external_ref: w.ref, agency_id: w.agency, workstation_id: app.kind === 'bizenly' ? w.ref : null, status: 'active', created_at: now, updated_at: now };
      try {
        await this.tenants().insertOne(doc);
        created++;
      } catch (err) {
        if (!isDuplicateKey(err)) throw err;
        skipped++;
      }
    }
    await this.log(actor, meta, 'tenant.imported', 'application', app._id, { created, skipped });
    return { created, skipped };
  }

  async updateTenant(app: ApplicationDoc, id: string, raw: unknown, actor: Actor, meta: RequestMeta = {}) {
    const input = UpdateTenantInput.parse(raw);
    const cur = await this.getTenant(app, id);
    const set: Partial<TenantDoc> = { updated_at: this.now() };
    if (input.name !== undefined) set.name = input.name;
    if (input.status !== undefined) set.status = input.status;
    await this.store.transaction(async (tx) => {
      await this.tenants().updateOne({ _id: id, app_id: app._id }, { $set: set }, { session: tx });
      await this.log(actor, meta, 'tenant.updated', 'tenant', id, { appId: app._id, fields: Object.keys(input), status: input.status }, tx);
    });
    const next = { ...cur, ...set } as TenantDoc;
    return tenantView(next, this.tenantUsability(app, next));
  }

  async deleteTenant(app: ApplicationDoc, id: string, actor: Actor, meta: RequestMeta = {}) {
    await this.getTenant(app, id);
    if (await this.accounts().findOne({ app_id: app._id, tenant_id: id })) throw new TenancyError(409, 'in_use', 'the tenant still has voice accounts; delete them first');
    if (await this.allocations().findOne({ app_id: app._id, tenant_id: id })) throw new TenancyError(409, 'in_use', 'numbers are allocated to this tenant; release them first');
    await this.store.transaction(async (tx) => {
      await this.tenants().deleteOne({ _id: id, app_id: app._id }, { session: tx });
      await this.log(actor, meta, 'tenant.deleted', 'tenant', id, { appId: app._id }, tx);
    });
  }

  // ------------------------------------------------------------------------ voice accounts

  /** Connection details shown with a new account: the enabled `sip` host, or the server's public IPv4. */
  async connectionDetails(webrtc = false): Promise<{ domain: string | null; port: number; transports: string[]; wssUrl: string | null }> {
    const host = await this.store.col<{ role: string; fqdn: string; enabled: boolean }>('domain_hosts').findOne({ role: 'sip', enabled: true });
    let domain: string | null = host?.fqdn ?? null;
    if (!domain && this.domains) {
      try {
        domain = (await this.domains.publicIpv4()).effective;
      } catch {
        domain = null;
      }
    }
    let wssUrl: string | null = null;
    if (webrtc && this.rtc) {
      try {
        wssUrl = (await this.rtc.enabled()) ? ((await this.rtc.wss())?.url ?? null) : null;
      } catch {
        wssUrl = null;
      }
    }
    return { domain, port: 5060, transports: webrtc && wssUrl ? ['udp', 'tcp', 'wss'] : ['udp', 'tcp'], wssUrl };
  }

  private async view(v: VoiceAccountDoc) {
    const ep = await this.endpoints().findOne({ _id: v.endpoint_id });
    return voiceAccountView(v, ep ?? { username: '', extension: '', outbound_did: null, allowed_prefixes: [], outbound_trunk_id: null });
  }

  private async views(rows: VoiceAccountDoc[]) {
    const eps = rows.length ? await this.endpoints().find({ _id: { $in: rows.map((r) => r.endpoint_id) } }).toArray() : [];
    const byId = new Map(eps.map((e) => [e._id, e]));
    return rows.map((v) => voiceAccountView(v, byId.get(v.endpoint_id) ?? { username: '', extension: '', outbound_did: null, allowed_prefixes: [], outbound_trunk_id: null }));
  }

  async listVoiceAccounts(appId: string, q: { tenantId?: string; state?: VoiceAccountState; limit?: number } = {}) {
    const rows = await this.accounts()
      .find({ app_id: appId, ...(q.tenantId ? { tenant_id: q.tenantId } : {}), ...(q.state ? { state: q.state } : {}) }, { sort: { created_at: 1, _id: 1 }, limit: q.limit ?? 1000 })
      .toArray();
    return this.views(rows);
  }

  async pageVoiceAccounts(appId: string, q: { tenantId?: string; workstationId?: string; state?: VoiceAccountState; limit: number; cursor?: string }): Promise<Page<VoiceAccountView>> {
    const cur = decodeCursor(q.cursor);
    if (q.cursor && !cur) throw invalid('cursor', 'invalid cursor');
    const rows = await this.accounts()
      .find(
        { app_id: appId, ...(q.tenantId ? { tenant_id: q.tenantId } : {}), ...(q.workstationId ? { workstation_id: q.workstationId } : {}), ...(q.state ? { state: q.state } : {}), ...afterCursor('created_at', cur, 1) },
        { sort: { created_at: 1, _id: 1 }, limit: q.limit + 1 },
      )
      .toArray();
    const more = rows.length > q.limit;
    const slice = more ? rows.slice(0, q.limit) : rows;
    const items = await this.views(slice);
    const last = slice[slice.length - 1];
    return { items, nextCursor: more && last ? encodeCursor(last.created_at, last._id) : null };
  }

  async getAccountDoc(appId: string, id: string): Promise<VoiceAccountDoc> {
    const v = await this.accounts().findOne({ _id: id, app_id: appId });
    if (!v) throw notFound('voice account');
    return v;
  }

  async getVoiceAccount(appId: string, id: string) {
    return this.view(await this.getAccountDoc(appId, id));
  }

  async usableTenant(app: ApplicationDoc, tenantId: string): Promise<TenantDoc> {
    const t = await this.tenants().findOne({ _id: tenantId, app_id: app._id });
    if (!t) throw notFound('tenant');
    const u = this.tenantUsability(app, t);
    if (u !== 'ok') throw new TenancyError(403, u, u === 'tenant_disabled' ? 'the tenant is disabled' : 'the tenant is no longer in the application mapping');
    return t;
  }

  private async pickExtension(range: { from: number; to: number }): Promise<string[]> {
    const used = new Set((await this.endpoints().find({}, { projection: { extension: 1 } }).toArray()).map((e) => e.extension));
    const free: string[] = [];
    for (let n = range.from; n <= range.to && free.length < 6; n++) {
      const s = String(n);
      if (s === '600' || used.has(s)) continue; // 600 is the echo test
      free.push(s);
    }
    return free;
  }

  /** Serialised per application so concurrent creates cannot overshoot max_voice_accounts. */
  createVoiceAccount(app: ApplicationDoc, raw: unknown, actor: Actor, meta: RequestMeta = {}) {
    const prev = this.createChains.get(app._id) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(() => this.createVoiceAccountLocked(app, raw, actor, meta));
    this.createChains.set(app._id, next);
    const cleanup = () => {
      if (this.createChains.get(app._id) === next) this.createChains.delete(app._id);
    };
    next.then(cleanup, cleanup);
    return next;
  }

  private async createVoiceAccountLocked(app: ApplicationDoc, raw: unknown, actor: Actor, meta: RequestMeta = {}) {
    const input = CreateVoiceAccountInput.parse(raw);
    const policy = await this.policies.get(app._id);
    const tenant = await this.usableTenant(app, input.tenantId);

    if ((await this.accounts().countDocuments({ app_id: app._id })) >= policy.maxVoiceAccounts) {
      throw new TenancyError(429, 'quota_exceeded', `the application may have at most ${policy.maxVoiceAccounts} voice accounts`, { quota: 'voice_accounts', limit: policy.maxVoiceAccounts });
    }
    if (!policy.extensionRange) throw new TenancyError(409, 'extension_range_missing', 'the owner has not assigned an extension range to this application');
    // Phase 11: Bizenly profile - voice accounts per workstation and the default incoming mode.
    let defaultIncomingMode: 'sip' | 'claim' | null = null;
    if (app.kind === 'bizenly' && this.profiles) {
      const profile = await this.profiles.bizenly(app._id);
      const limit = profile.maxVoiceAccountsPerWorkstation;
      if (limit !== null && (await this.accounts().countDocuments({ app_id: app._id, tenant_id: tenant._id })) >= limit) {
        throw new TenancyError(429, 'quota_exceeded', `a workstation may have at most ${limit} voice accounts`, { quota: 'voice_accounts_per_workstation', limit });
      }
      if (profile.defaultIncomingMode === 'claim') defaultIncomingMode = 'claim';
    }

    let outboundTrunkId: string | null = null;
    let outboundDid: string | null = null;
    let allowedPrefixes: string[] = [];
    if (input.outboundDid) {
      if (!policy.allowOutbound) throw new TenancyError(403, 'outbound_not_allowed', 'outbound calling is not enabled for this application');
      const alloc = await this.allocations().findOne({ _id: input.outboundDid, app_id: app._id });
      if (!alloc || (alloc.tenant_id !== null && alloc.tenant_id !== tenant._id)) throw notFound('number');
      const did = await this.dids().findOne({ _id: input.outboundDid });
      if (!did) throw notFound('number');
      outboundTrunkId = did.trunk_id;
      outboundDid = did._id;
      allowedPrefixes = [...new Set(input.allowedPrefixes ?? policy.allowedPrefixes)];
      const bad = allowedPrefixes.filter((p) => !policy.allowedPrefixes.some((pp) => p.startsWith(pp)));
      if (bad.length) throw invalid('allowedPrefixes', `not permitted by the application's policy: ${bad.join(', ')}`);
    } else if (input.allowedPrefixes?.length) {
      throw invalid('allowedPrefixes', 'only valid together with outboundDid');
    }

    let created: Awaited<ReturnType<SipService['createEndpointFor']>> | null = null;
    for (let attempt = 0; attempt < 5 && !created; attempt++) {
      const candidates = await this.pickExtension(policy.extensionRange);
      if (!candidates.length) throw new TenancyError(409, 'extension_range_exhausted', 'no free extension left in the application range');
      const extension = candidates[Math.min(attempt, candidates.length - 1)]!;
      try {
        created = await this.sip.createEndpointFor(
          {
            username: `va${randomName(10)}`,
            extension,
            displayName: input.displayName,
            codecs: input.codecs ?? ['alaw', 'ulaw'],
            maxContacts: input.maxContacts ?? 1,
            ...(input.webrtc ? { webrtc: true } : {}),
            ...(input.dtmfMode ? { dtmfMode: input.dtmfMode } : {}),
            enabled: true,
            outboundTrunkId,
            outboundDid,
            allowedPrefixes,
          },
          actor,
          meta,
          { appId: app._id },
        );
      } catch (err) {
        if (err instanceof SipError && err.code === 'conflict') continue; // extension or username taken meanwhile
        fromSip(err);
      }
    }
    if (!created) throw new TenancyError(409, 'conflict', 'could not reserve an extension; try again');

    const now = this.now();
    const doc: VoiceAccountDoc = {
      _id: randomUUID(),
      app_id: app._id,
      tenant_id: tenant._id,
      endpoint_id: created.doc._id,
      external_ref: input.externalRef ?? null,
      display_name: input.displayName,
      desired_enabled: true,
      ...(input.incomingMode ? { incoming_mode: input.incomingMode } : defaultIncomingMode ? { incoming_mode: defaultIncomingMode } : {}),
      agency_id: tenant.agency_id ?? null, // Phase 11
      workstation_id: tenant.workstation_id ?? (app.kind === 'bizenly' ? tenant.external_ref : null),
      state: 'pending_apply',
      credentials_pending: false,
      changed_at: now,
      rotations: { day: dayOf(now), count: 0 },
      created_by: actor.type,
      created_at: now,
      updated_at: now,
    };
    try {
      await this.store.transaction(async (tx) => {
        await this.accounts().insertOne(doc, { session: tx });
        await this.log(actor, meta, 'voice_account.created', 'voice_account', doc._id, { appId: app._id, tenantId: tenant._id, extension: created!.doc.extension, outbound: outboundDid !== null }, tx);
      });
    } catch (err) {
      await this.sip.deleteEndpoint(created.doc._id, actor.id, meta, { allowAppOwned: true }).catch(() => undefined);
      if (isDuplicateKey(err)) throw new TenancyError(409, 'conflict', 'a voice account with this externalRef already exists');
      throw err;
    }
    this.provisioning?.touch();
    const conn = await this.connectionDetails(input.webrtc === true);
    return {
      voiceAccount: voiceAccountView(doc, created.doc),
      sip: { username: created.doc.username, password: created.password, domain: conn.domain, port: conn.port, transports: conn.transports, wssUrl: conn.wssUrl },
      notice: VOICE_ACCOUNT_NOTICE,
    };
  }

  async updateVoiceAccount(app: ApplicationDoc, id: string, raw: unknown, actor: Actor, meta: RequestMeta = {}) {
    const input = UpdateVoiceAccountInput.parse(raw);
    const cur = await this.getAccountDoc(app._id, id);
    if (actor.type === 'application') await this.usableTenant(app, cur.tenant_id);
    const set: Partial<VoiceAccountDoc> = { updated_at: this.now() };
    if (input.externalRef !== undefined) set.external_ref = input.externalRef;
    if (input.incomingMode !== undefined) set.incoming_mode = input.incomingMode;
    let epChanged = false;
    if (input.webrtc !== undefined || input.dtmfMode !== undefined) {
      const ep = await this.endpoints().findOne({ _id: cur.endpoint_id });
      const webrtcChanged = input.webrtc !== undefined && (ep?.webrtc === true) !== input.webrtc;
      const dtmfChanged = input.dtmfMode !== undefined && input.dtmfMode !== (ep?.dtmf_mode ?? 'rfc4733');
      if (webrtcChanged || dtmfChanged) {
        // A transport or DTMF change is only live after the next apply (the voice account is pending until then).
        try {
          await this.sip.updateEndpoint(cur.endpoint_id, { ...(webrtcChanged ? { webrtc: input.webrtc } : {}), ...(dtmfChanged ? { dtmfMode: input.dtmfMode } : {}) }, actor.id, meta, actor.type);
        } catch (err) {
          fromSip(err);
        }
        set.state = 'pending_apply';
        set.changed_at = this.now();
        epChanged = true;
      }
    }
    if (input.displayName !== undefined && input.displayName !== cur.display_name) {
      // The name is only presented by Asterisk after the next apply; calls keep working meanwhile, so the state is not changed.
      try {
        await this.sip.updateEndpoint(cur.endpoint_id, { displayName: input.displayName }, actor.id, meta, actor.type);
      } catch (err) {
        fromSip(err);
      }
      set.display_name = input.displayName;
      set.changed_at = this.now();
    }
    try {
      await this.accounts().updateOne({ _id: id, app_id: app._id }, { $set: set });
    } catch (err) {
      if (isDuplicateKey(err)) throw new TenancyError(409, 'conflict', 'a voice account with this externalRef already exists');
      throw err;
    }
    await this.log(actor, meta, 'voice_account.updated', 'voice_account', id, { appId: app._id, fields: Object.keys(input) });
    if (set.display_name || epChanged) this.provisioning?.touch();
    await this.endpointChanged(app, cur.tenant_id);
    return this.view({ ...cur, ...set } as VoiceAccountDoc);
  }

  async rotateVoiceAccount(app: ApplicationDoc, id: string, actor: Actor, meta: RequestMeta = {}) {
    const cur = await this.getAccountDoc(app._id, id);
    if (actor.type === 'application') await this.usableTenant(app, cur.tenant_id);
    const now = this.now();
    if (actor.type === 'application') {
      const today = dayOf(now);
      // Atomic: either today's counter is below the limit, or it is from an earlier day and restarts at 1.
      const counted =
        (await this.accounts().findOneAndUpdate({ _id: id, app_id: app._id, 'rotations.day': today, 'rotations.count': { $lt: MAX_ROTATIONS_PER_DAY } }, { $inc: { 'rotations.count': 1 } })) ??
        (await this.accounts().findOneAndUpdate({ _id: id, app_id: app._id, 'rotations.day': { $ne: today } }, { $set: { rotations: { day: today, count: 1 } } }));
      if (!counted) throw new TenancyError(429, 'quota_exceeded', `at most ${MAX_ROTATIONS_PER_DAY} password rotations per voice account per day`, { quota: 'rotations', limit: MAX_ROTATIONS_PER_DAY });
    }
    let password: string;
    try {
      ({ password } = await this.sip.rotateEndpointFor(cur.endpoint_id, actor, meta));
    } catch (err) {
      fromSip(err);
    }
    await this.accounts().updateOne({ _id: id, app_id: app._id }, { $set: { credentials_pending: true, state: 'pending_apply', changed_at: now, updated_at: now } });
    await this.log(actor, meta, 'voice_account.rotated', 'voice_account', id, { appId: app._id });
    this.provisioning?.touch();
    await this.endpointChanged(app, cur.tenant_id);
    const next = { ...cur, credentials_pending: true, state: 'pending_apply', changed_at: now, updated_at: now } as VoiceAccountDoc;
    const ep = await this.endpoints().findOne({ _id: cur.endpoint_id });
    const conn = await this.connectionDetails(ep?.webrtc === true);
    return {
      voiceAccount: await this.view(next),
      sip: { username: ep?.username ?? '', password, domain: conn.domain, port: conn.port, transports: conn.transports, wssUrl: conn.wssUrl },
      notice: ROTATE_NOTICE,
    };
  }

  async setVoiceAccountEnabled(app: ApplicationDoc, id: string, enabled: boolean, actor: Actor, meta: RequestMeta = {}) {
    const cur = await this.getAccountDoc(app._id, id);
    if (enabled && actor.type === 'application' && cur.disabled_by === 'owner') {
      throw new TenancyError(403, 'disabled_by_owner', 'the owner disabled this voice account; only the owner can enable it again');
    }
    if (enabled) await this.usableTenant(app, cur.tenant_id);
    if (enabled && app.status === 'disabled') throw new TenancyError(409, 'conflict', 'the application is disabled: enable the application first (its voice accounts stay suspended until then)');
    try {
      await this.sip.setEndpointEnabled(cur.endpoint_id, enabled, actor, meta);
    } catch (err) {
      fromSip(err);
    }
    const now = this.now();
    await this.accounts().updateOne({ _id: id, app_id: app._id }, { $set: { desired_enabled: enabled, disabled_by: enabled ? null : actor.type, state: 'pending_apply', changed_at: now, updated_at: now } });
    await this.log(actor, meta, enabled ? 'voice_account.enabled' : 'voice_account.disabled', 'voice_account', id, { appId: app._id });
    if (!enabled) await this.ticketRevoker?.({ voiceAccountId: id }).catch(() => undefined);
    this.provisioning?.touch();
    await this.endpointChanged(app, cur.tenant_id);
    return this.view({ ...cur, desired_enabled: enabled, state: 'pending_apply', changed_at: now, updated_at: now });
  }

  /** Owner only (panel). Refused while a DID routes to the account. */
  async deleteVoiceAccount(app: ApplicationDoc, id: string, actor: Actor, meta: RequestMeta = {}) {
    const cur = await this.getAccountDoc(app._id, id);
    const routed = await this.sip.didsRoutedTo(cur.endpoint_id);
    if (routed.length) throw new TenancyError(409, 'in_use', `${routed.length} number(s) route to this voice account (${routed.join(', ')}); change their routing first`);
    try {
      await this.sip.deleteEndpoint(cur.endpoint_id, actor.id, meta, { allowAppOwned: true });
    } catch (err) {
      if (!(err instanceof SipError && err.code === 'not_found')) fromSip(err);
    }
    await this.devices?.revokeForVoiceAccount(app._id, id);
    await this.accounts().deleteOne({ _id: id, app_id: app._id });
    await this.ticketRevoker?.({ voiceAccountId: id }).catch(() => undefined);
    await this.log(actor, meta, 'voice_account.deleted', 'voice_account', id, { appId: app._id });
    this.provisioning?.touch();
    await this.endpointChanged(app, cur.tenant_id);
  }

  // ------------------------------------------------------------------------ DID allocation

  private didView(a: DidAllocationDoc, did: DidDoc | undefined, routedTo: { account: VoiceAccountDoc } | null, trunkEnabled: boolean) {
    return {
      number: a._id,
      tenantId: a.tenant_id,
      label: did?.label ?? '',
      inboundVoiceAccountId: routedTo?.account._id ?? null,
      usableAsCallerId: !!did && did.enabled && trunkEnabled,
    };
  }

  /** Allocated DIDs as the application sees them (no trunk identity). */
  async pageDids(appId: string, q: { tenantId?: string; limit: number; cursor?: string }) {
    const cur = decodeCursor(q.cursor);
    if (q.cursor && !cur) throw invalid('cursor', 'invalid cursor');
    const rows = await this.allocations()
      .find({ app_id: appId, ...(q.tenantId ? { tenant_id: q.tenantId } : {}), ...afterCursor('allocated_at', cur, 1) }, { sort: { allocated_at: 1, _id: 1 }, limit: q.limit + 1 })
      .toArray();
    const more = rows.length > q.limit;
    const slice = more ? rows.slice(0, q.limit) : rows;
    const items = await this.didViews(slice);
    const last = slice[slice.length - 1];
    return { items, nextCursor: more && last ? encodeCursor(last.allocated_at, last._id) : null };
  }

  private async didViews(rows: DidAllocationDoc[]) {
    if (!rows.length) return [];
    const dids = await this.dids().find({ _id: { $in: rows.map((r) => r._id) } }).toArray();
    const byDid = new Map(dids.map((d) => [d._id, d]));
    const trunks = await this.store.col<{ _id: string; enabled: boolean }>('sip_trunks').find({ _id: { $in: [...new Set(dids.map((d) => d.trunk_id))] } }).toArray();
    const trunkOn = new Map(trunks.map((t) => [t._id, t.enabled]));
    const routeIds = dids.map((d) => d.route_endpoint_id).filter((x): x is string => !!x);
    const accounts = routeIds.length ? await this.accounts().find({ endpoint_id: { $in: routeIds } }).toArray() : [];
    const accByEp = new Map(accounts.map((a) => [a.endpoint_id, a]));
    return rows.map((a) => {
      const did = byDid.get(a._id);
      const acc = did?.route_endpoint_id ? accByEp.get(did.route_endpoint_id) : undefined;
      return this.didView(a, did, acc && acc.app_id === a.app_id ? { account: acc } : null, did ? trunkOn.get(did.trunk_id) === true : false);
    });
  }

  /** Owner panel list: allocations of one application with their inbound route. */
  async listAllocations(appId: string) {
    const rows = await this.allocations().find({ app_id: appId }, { sort: { _id: 1 }, limit: 1000 }).toArray();
    const base = await this.didViews(rows);
    return rows.map((a, i) => ({ ...base[i]!, note: a.note, allocatedAt: iso(a.allocated_at)! }));
  }

  async allocateDid(app: ApplicationDoc, raw: unknown, actor: Actor, meta: RequestMeta = {}) {
    const input = AllocateDidInput.parse(raw);
    const did = await this.dids().findOne({ _id: input.number });
    if (!did) throw invalid('number', 'this number is not in the DID inventory (add it under SIP → Numbers first)');
    if (input.tenantId) {
      if (!(await this.tenants().findOne({ _id: input.tenantId, app_id: app._id }))) throw invalid('tenantId', 'tenant not found for this application');
    }
    if (did.route_endpoint_id) {
      const ep = await this.endpoints().findOne({ _id: did.route_endpoint_id });
      if (ep && ep.app_id !== app._id) {
        throw new TenancyError(409, 'in_use', ep.app_id ? `this number routes to an endpoint of another application; change its routing first` : 'this number routes to an owner endpoint; change its routing to nothing (or to one of the application\'s voice accounts) first');
      }
    }
    if (this.didOwner) {
      await this.didOwner.ownerAssign(app._id, input.number, { tenantId: input.tenantId ?? null, note: input.note ?? '' }, actor, meta);
      return (await this.listAllocations(app._id)).find((x) => x.number === input.number)!;
    }
    const doc: DidAllocationDoc = { _id: input.number, app_id: app._id, tenant_id: input.tenantId ?? null, note: input.note ?? '', allocated_at: this.now(), allocated_by: actor.id };
    try {
      await this.store.transaction(async (tx) => {
        await this.allocations().insertOne(doc, { session: tx });
        await this.log(actor, meta, 'did.allocated', 'did_number', doc._id, { appId: app._id, tenantId: doc.tenant_id }, tx);
      });
    } catch (err) {
      if (isDuplicateKey(err)) throw new TenancyError(409, 'in_use', 'this number is already allocated to an application');
      throw err;
    }
    return (await this.listAllocations(app._id)).find((x) => x.number === doc._id)!;
  }

  async releaseDid(app: ApplicationDoc, number: string, actor: Actor, meta: RequestMeta = {}) {
    const alloc = await this.allocations().findOne({ _id: number, app_id: app._id });
    if (!alloc) throw notFound('allocation');
    const using = await this.endpoints().find({ app_id: app._id, outbound_did: number }).toArray();
    if (using.length) throw new TenancyError(409, 'in_use', `${using.length} voice account(s) use this number as caller ID; change them first`);
    const did = await this.dids().findOne({ _id: number });
    if (did?.route_endpoint_id) {
      const ep = await this.endpoints().findOne({ _id: did.route_endpoint_id });
      if (ep?.app_id === app._id) throw new TenancyError(409, 'in_use', 'the number routes to a voice account of this application; change its routing first');
    }
    if (this.didOwner) {
      await this.didOwner.ownerRelease(app._id, number, { reason: 'owner release' }, actor, meta);
      return;
    }
    await this.store.transaction(async (tx) => {
      await this.allocations().deleteOne({ _id: number, app_id: app._id }, { session: tx });
      // A number routed to this application's IVR flow or AI agent must not keep running it after release.
      await this.store.col('did_routes').deleteOne({ _id: number as never, app_id: app._id } as never, { session: tx });
      await this.log(actor, meta, 'did.released', 'did_number', number, { appId: app._id }, tx);
    });
  }

  // ------------------------------------------------------------------------ call ownership (runtime)

  private async accountByUsername(username: string | null): Promise<VoiceAccountDoc | null> {
    if (!username) return null;
    const ep = await this.endpoints().findOne({ username });
    if (!ep || !ep.app_id) return null;
    return this.accounts().findOne({ endpoint_id: ep._id });
  }

  async resolve(q: OwnershipQuery): Promise<CallOwnership | null> {
    // 1. An originate request made through /v1 carries its own ownership.
    const req = await this.requests().findOne({ _id: q.sessionId });
    if (req) {
      await this.requests().updateOne({ _id: req._id, state: 'originating' }, { $set: { state: 'linked' } });
      return { appId: req.app_id, tenantId: req.tenant_id, voiceAccountId: req.voice_account_id, metadata: req.metadata ?? null };
    }
    const callee = await this.accountByUsername(q.calleeUsername);
    // 2. Inbound to an allocated DID.
    if (q.direction === 'inbound' && q.did) {
      const alloc = await this.allocations().findOne({ _id: q.did });
      if (alloc) {
        const own = callee && callee.app_id === alloc.app_id ? callee : null;
        return { appId: alloc.app_id, tenantId: alloc.tenant_id ?? own?.tenant_id ?? null, voiceAccountId: own?._id ?? null, metadata: null };
      }
    }
    // 3. The caller is a voice account.
    const caller = await this.accountByUsername(q.callerUsername);
    if (caller) return { appId: caller.app_id, tenantId: caller.tenant_id, voiceAccountId: caller._id, metadata: null };
    // 4. The callee is a voice account (an owner endpoint calling an application agent).
    if (callee) return { appId: callee.app_id, tenantId: callee.tenant_id, voiceAccountId: callee._id, metadata: null };
    // 5. An owner-only call.
    return null;
  }

  /** Fails closed: a missing or disabled application, a disabled tenant, or a tenant that left the mapping stops the account's calls. */
  async isAccountUsable(account: VoiceAccountDoc): Promise<boolean> {
    return this.accountUsable(account);
  }

  private async accountUsable(account: VoiceAccountDoc): Promise<boolean> {
    const app = await this.store.col<ApplicationDoc>('applications').findOne({ _id: account.app_id });
    if (!app || app.status === 'disabled' || app.status === 'error') return false;
    const t = await this.tenants().findOne({ _id: account.tenant_id, app_id: app._id });
    return !!t && this.tenantUsability(app, t) === 'ok';
  }

  /** Runtime check for a voice account placing a PSTN call: application, tenant and policy state at call time. */
  async outboundCallAllowed(callerUsername: string, destination: string): Promise<boolean> {
    const caller = await this.accountByUsername(callerUsername);
    if (!caller) return true; // an owner endpoint
    if (!(await this.accountUsable(caller))) return false;
    const policy = await this.policies.get(caller.app_id);
    return policy.allowOutbound && policy.allowedPrefixes.some((p) => destination.startsWith(p));
  }

  async internalCallAllowed(callerUsername: string, calleeUsername: string): Promise<boolean> {
    const caller = await this.accountByUsername(callerUsername);
    if (!caller) return true; // an owner endpoint may call anyone
    if (!(await this.accountUsable(caller))) return false;
    const callee = await this.accountByUsername(calleeUsername);
    if (!callee || callee.app_id !== caller.app_id) return false;
    // 0.9.0 (D6): a Bizenly application calls across its workstations only when the owner allowed it (app_entitlements).
    if (callee.tenant_id !== caller.tenant_id) {
      const app = await this.store.col<ApplicationDoc>('applications').findOne({ _id: caller.app_id }, { projection: { kind: 1 } });
      if (app?.kind === 'bizenly') {
        const ent = await this.store.col<{ _id: string; allow_cross_workstation_internal_calls?: boolean }>('app_entitlements').findOne({ _id: caller.app_id });
        if (ent?.allow_cross_workstation_internal_calls !== true) return false;
      }
    }
    return true;
  }

  /** The voice account that owns an extension, within one application (internal destinations of /v1/calls). */
  async accountByExtension(appId: string, extension: string): Promise<VoiceAccountDoc | null> {
    const ep = await this.endpoints().findOne({ extension, app_id: appId });
    return ep ? this.accounts().findOne({ endpoint_id: ep._id, app_id: appId }) : null;
  }

  async endpointOf(account: VoiceAccountDoc): Promise<EndpointDoc | null> {
    return this.endpoints().findOne({ _id: account.endpoint_id });
  }

  // ------------------------------------------------------------------------ 0.9.0 workstation lifecycle helpers (Bizenly integration)

  /** Tenant of an application by id, inside `tx` when given (workstation provisioning/lifecycle). */
  async tenantDocById(appId: string, tenantId: string, tx?: Tx): Promise<TenantDoc | null> {
    return this.tenants().findOne({ _id: tenantId, app_id: appId }, tx ? { session: tx } : {});
  }

  /**
   * Inserts the tenant of a workstation inside the caller's transaction. `app` must already carry the mapping that contains the
   * workstation (the caller updated it in the same transaction). Returns the existing tenant of that reference when there is one.
   */
  async createWorkstationTenantTx(app: ApplicationDoc, input: { externalRef: string; name: string; agencyId: string | null }, tx: Tx): Promise<{ tenant: TenantDoc; created: boolean }> {
    const existing = await this.tenants().findOne({ app_id: app._id, external_ref: input.externalRef }, { session: tx });
    if (existing) return { tenant: existing, created: false };
    const now = this.now();
    const doc: TenantDoc = { _id: randomUUID(), app_id: app._id, name: input.name.slice(0, 80), external_ref: input.externalRef, agency_id: input.agencyId, workstation_id: input.externalRef, status: 'active', created_at: now, updated_at: now };
    await this.tenants().insertOne(doc, { session: tx });
    return { tenant: doc, created: true };
  }

  /** Sets the tenant status inside the caller's transaction (workstation lifecycle). */
  async setTenantStatusTx(appId: string, tenantId: string, status: 'active' | 'disabled', tx: Tx): Promise<void> {
    await this.tenants().updateOne({ _id: tenantId, app_id: appId }, { $set: { status, updated_at: this.now() } }, { session: tx });
  }

  /**
   * Workstation suspension: every enabled voice account of the tenant is switched off (endpoint disabled, so SIP registration stops
   * at the next apply) and marked `disabled_by: 'workstation'`. Accounts that were already disabled are left alone, so
   * `restoreWorkstationAccounts` reverses exactly this. Returns the ids switched off. Idempotent.
   */
  async suspendWorkstationAccounts(app: ApplicationDoc, tenantId: string, actor: Actor, meta: RequestMeta = {}): Promise<string[]> {
    const rows = await this.accounts().find({ app_id: app._id, tenant_id: tenantId, desired_enabled: true }).toArray();
    const done: string[] = [];
    for (const va of rows) {
      try {
        await this.sip.setEndpointEnabled(va.endpoint_id, false, actor, meta);
      } catch (err) {
        if (!(err instanceof SipError && err.code === 'not_found')) fromSip(err);
      }
      const now = this.now();
      await this.accounts().updateOne({ _id: va._id, app_id: app._id }, { $set: { desired_enabled: false, disabled_by: 'workstation', state: 'pending_apply', changed_at: now, updated_at: now } });
      await this.log(actor, meta, 'voice_account.disabled', 'voice_account', va._id, { appId: app._id, by: 'workstation' });
      await this.ticketRevoker?.({ voiceAccountId: va._id }).catch(() => undefined);
      done.push(va._id);
    }
    if (done.length) {
      this.provisioning?.touch();
      await this.endpointChanged(app, tenantId);
    }
    return done;
  }

  /** Reverses `suspendWorkstationAccounts`: only accounts marked `disabled_by: 'workstation'` are switched on again. */
  async restoreWorkstationAccounts(app: ApplicationDoc, tenantId: string, actor: Actor, meta: RequestMeta = {}): Promise<string[]> {
    const rows = await this.accounts().find({ app_id: app._id, tenant_id: tenantId, disabled_by: 'workstation' }).toArray();
    const done: string[] = [];
    for (const va of rows) {
      try {
        await this.sip.setEndpointEnabled(va.endpoint_id, true, actor, meta);
      } catch (err) {
        if (!(err instanceof SipError && err.code === 'not_found')) fromSip(err);
      }
      const now = this.now();
      await this.accounts().updateOne({ _id: va._id, app_id: app._id }, { $set: { desired_enabled: true, disabled_by: null, state: 'pending_apply', changed_at: now, updated_at: now } });
      await this.log(actor, meta, 'voice_account.enabled', 'voice_account', va._id, { appId: app._id, by: 'workstation' });
      done.push(va._id);
    }
    if (done.length) {
      this.provisioning?.touch();
      await this.endpointChanged(app, tenantId);
    }
    return done;
  }

  /**
   * Workstation decommission: accounts are switched off, their devices revoked and their SIP password replaced by one nobody
   * receives, so the credentials stop working for good. The rows stay (call history references them). Idempotent.
   */
  async retireWorkstationAccounts(app: ApplicationDoc, tenantId: string, actor: Actor, meta: RequestMeta = {}): Promise<{ accounts: number; rotated: number }> {
    await this.suspendWorkstationAccounts(app, tenantId, actor, meta);
    const rows = await this.accounts().find({ app_id: app._id, tenant_id: tenantId }).toArray();
    let rotated = 0;
    for (const va of rows) {
      await this.devices?.revokeForVoiceAccount(app._id, va._id);
      try {
        await this.sip.rotateEndpointFor(va.endpoint_id, actor, meta); // the new password is discarded on purpose
        rotated++;
      } catch (err) {
        if (!(err instanceof SipError && err.code === 'not_found')) fromSip(err);
      }
      const now = this.now();
      await this.accounts().updateOne({ _id: va._id, app_id: app._id }, { $set: { credentials_pending: true, state: 'pending_apply', changed_at: now, updated_at: now } });
    }
    if (rows.length) this.provisioning?.touch();
    if (rows.length) await this.endpointChanged(app, tenantId);
    return { accounts: rows.length, rotated };
  }

  // ------------------------------------------------------------------------ apply hook

  /** After a configuration revision was applied: accounts changed before its render started are now live. */
  async onApplySucceeded(job: JobDoc): Promise<void> {
    const revision = (job.params as { revision?: number }).revision;
    if (typeof revision !== 'number') return;
    const v = await this.store.col<ConfigVersionDoc>('config_versions').findOne({ kind: 'asterisk', revision });
    if (!v) return;
    const cutoff = v.render_started_at ?? v.created_at;
    const now = this.now();
    await this.accounts().updateMany({ state: 'pending_apply', desired_enabled: true, changed_at: { $lte: cutoff } }, { $set: { state: 'active', credentials_pending: false, updated_at: now } });
    await this.accounts().updateMany({ state: 'pending_apply', desired_enabled: false, changed_at: { $lte: cutoff } }, { $set: { state: 'disabled', credentials_pending: false, updated_at: now } });
  }

  async pendingCount(): Promise<number> {
    return this.accounts().countDocuments({ state: 'pending_apply' });
  }

  // ------------------------------------------------------------------------ application removal

  async assertAppRemovable(appId: string): Promise<void> {
    const [accounts, allocations] = await Promise.all([this.accounts().countDocuments({ app_id: appId }), this.allocations().countDocuments({ app_id: appId })]);
    if (accounts || allocations) {
      throw new TenancyError(409, 'in_use', `the application still has ${accounts} voice account(s) and ${allocations} allocated number(s); delete and release them first`);
    }
  }

  async removeAllForApp(appId: string, tx: Tx): Promise<void> {
    await this.tenants().deleteMany({ app_id: appId }, { session: tx });
    await this.store.col('app_policies').deleteMany({ _id: appId as never }, { session: tx });
    await this.store.col('idempotency_keys').deleteMany({ app_id: appId }, { session: tx });
    await this.store.col('call_requests').deleteMany({ app_id: appId }, { session: tx });
    await this.devices?.removeAllForApp(appId, tx);
    await this.store.col('ring_sessions').deleteMany({ app_id: appId }, { session: tx });
    await this.push?.removeForApp(appId, tx);
    await this.profiles?.remove(appId, tx); // Phase 11
    this.policies.invalidate(appId);
  }
}
