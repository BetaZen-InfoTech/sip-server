import type { CollectionName, Store } from '../database/mongo';
import { ApiError } from '../http/http-support';
import type { PublicRequest } from '../public-api/guard';
import { bindingRule, type BindingRule, type LookupKind } from '../public-api/binding-rules';
import type { AuditLog } from '../security/audit-log';
import type { ApplicationDoc } from './application.service';
import { bizenlyAgencies, bizenlyStorefront, bizenlyWorkstations } from './bizenly';
import type { EventEnvelope } from './contracts';
import type { AppProfileService } from './profiles.service';
import { TenancyError, type TenancyService, type TenantDoc, type VoiceAccountDoc } from './tenancy.service';

/**
 * Phase 11 (ADR-55, ADR-56): token binding. An access token can be limited at issuance to one agency, one
 * tenant (a Bizenly workstation) or one voice account. The binding is re-validated against the live mapping
 * and the database on every request, so removing a workstation from the mapping ends the access at once.
 * Everything fails closed: a route without a rule is refused for a bound token.
 */

export interface TokenBinding {
  agencyId: string | null;
  tenantId: string | null;
  workstationId: string | null;
  voiceAccountId: string | null;
  storefrontHost: string | null;
}

/** Resolved per request. tenantIds null = unbound (the whole application). */
export interface BindingScope {
  tenantIds: string[] | null;
  voiceAccountId: string | null;
  agencyId: string | null;
}

export interface BindingRequest {
  tenantId?: string;
  workstationId?: string;
  agencyId?: string;
  voiceAccountId?: string;
  storefrontHost?: string;
}

/** A refused binding: `code` is the stable machine code (also used as the 403 error code on /v1). */
export class BindingError extends Error {
  override readonly name = 'BindingError';
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const AGENCY_CAP = 5000;
const THROTTLE_MS = 60_000;

type Resource = { tenantId: string | null; voiceAccountId?: string | null };

export type StreamAuth = { app: ApplicationDoc; binding: TokenBinding | null };
export type StreamFilter = (env: Pick<EventEnvelope, 'tenantId' | 'data'> & { event?: string }) => boolean;

export class BindingService {
  private readonly store: Store;
  private readonly audit: AuditLog;
  private readonly tenancy: TenancyService;
  private readonly profiles: AppProfileService;
  private readonly now: () => Date;
  private readonly denied = new Map<string, number>();

  constructor(d: { store: Store; audit: AuditLog; tenancy: TenancyService; profiles: AppProfileService; now: () => Date }) {
    this.store = d.store;
    this.audit = d.audit;
    this.tenancy = d.tenancy;
    this.profiles = d.profiles;
    this.now = d.now;
  }

  private col<T extends object>(name: string) {
    return this.store.col<T & { _id: string }>(name as CollectionName);
  }

  // ------------------------------------------------------------------------ issuance

  /** For /v1/auth/token: validates the requested binding for this application. Throws BindingError (-> OAuth invalid_target). */
  async resolveForToken(app: ApplicationDoc, req: BindingRequest): Promise<TokenBinding | null> {
    const asked = Object.values(req).some((v) => v !== undefined && v !== '');
    if (!asked) return null;
    const bizenly = app.kind === 'bizenly';
    if (!bizenly && (req.workstationId || req.agencyId || req.storefrontHost)) {
      throw new BindingError('app_not_eligible', 'workstation, agency and storefront binding exist for Bizenly applications only');
    }
    const mapping = app.mapping as Record<string, unknown>;
    let agencyId: string | null = null;
    let workstationId: string | null = null;
    let tenantId: string | null = null;
    let voiceAccountId: string | null = null;
    let storefrontHost: string | null = null;

    if (req.storefrontHost) {
      const sf = bizenlyStorefront(mapping, req.storefrontHost);
      if (!sf) throw new BindingError('storefront_not_mapped', 'this storefront hostname is not in the application mapping');
      if (req.workstationId && req.workstationId !== sf.workstationId) throw new BindingError('binding_mismatch', 'the storefront belongs to another workstation');
      storefrontHost = req.storefrontHost.trim().toLowerCase();
      workstationId = sf.workstationId;
    }
    if (req.workstationId) workstationId = req.workstationId;
    if (workstationId) {
      const agency = bizenlyWorkstations(mapping).get(workstationId);
      if (agency === undefined) throw new BindingError('workstation_not_mapped', 'this workstation is not in the application mapping');
      agencyId = agency;
    }
    if (req.agencyId) {
      if (!bizenlyAgencies(mapping).has(req.agencyId)) throw new BindingError('agency_not_mapped', 'this agency is not in the application mapping');
      if (agencyId !== null && agencyId !== req.agencyId) throw new BindingError('binding_mismatch', 'the workstation belongs to another agency');
      agencyId = req.agencyId;
    }
    if (workstationId) {
      const t = await this.tenancy.tenantByRef(app, workstationId);
      if (!t) throw new BindingError('tenant_not_mapped', 'the workstation has no tenant yet; create it first');
      tenantId = t._id;
    }
    if (req.tenantId) {
      if (tenantId && tenantId !== req.tenantId) throw new BindingError('binding_mismatch', 'the tenant is not the one of the workstation');
      tenantId = req.tenantId;
    }
    if (tenantId) {
      const t = await this.usableTenant(app, tenantId);
      if (bizenly) {
        if (agencyId !== null && t.agency_id !== agencyId) throw new BindingError('binding_mismatch', 'the tenant belongs to another agency');
        if (!workstationId) workstationId = t.workstation_id ?? t.external_ref;
        if (agencyId === null) agencyId = t.agency_id;
      }
    }
    if (req.voiceAccountId) {
      const va = await this.col<VoiceAccountDoc>('voice_accounts').findOne({ _id: req.voiceAccountId, app_id: app._id });
      if (!va) throw new BindingError('not_found', 'voice account not found');
      if (tenantId && va.tenant_id !== tenantId) throw new BindingError('binding_mismatch', 'the voice account belongs to another tenant');
      if (!tenantId) {
        const t = await this.usableTenant(app, va.tenant_id);
        tenantId = t._id;
        if (bizenly) {
          workstationId = t.workstation_id ?? t.external_ref;
          agencyId = t.agency_id;
        }
      }
      voiceAccountId = va._id;
    }
    return { agencyId, tenantId, workstationId, voiceAccountId, storefrontHost };
  }

  /** The tenants a binding reaches, from live data. Throws BindingError when the binding is no longer valid. */
  async scopeOf(app: ApplicationDoc, binding: TokenBinding): Promise<BindingScope> {
    if (binding.voiceAccountId) {
      const va = await this.col<VoiceAccountDoc>('voice_accounts').findOne({ _id: binding.voiceAccountId, app_id: app._id });
      if (!va) throw new BindingError('binding_mismatch', 'the voice account of this token no longer exists');
      if (va.disabled_by === 'owner') throw new BindingError('binding_mismatch', 'the voice account of this token was disabled by the owner');
      if (binding.tenantId && va.tenant_id !== binding.tenantId) throw new BindingError('binding_mismatch', 'the voice account of this token moved to another tenant');
      const t = await this.usableTenant(app, va.tenant_id);
      this.assertAgency(binding, t);
      return { tenantIds: [t._id], voiceAccountId: va._id, agencyId: t.agency_id ?? null };
    }
    if (binding.tenantId) {
      const t = await this.usableTenant(app, binding.tenantId);
      this.assertAgency(binding, t);
      return { tenantIds: [t._id], voiceAccountId: null, agencyId: t.agency_id ?? null };
    }
    if (binding.agencyId) {
      if (app.kind !== 'bizenly' || !bizenlyAgencies(app.mapping as Record<string, unknown>).has(binding.agencyId)) {
        throw new BindingError('agency_not_mapped', 'the agency of this token is no longer in the application mapping');
      }
      const rows = await this.col<TenantDoc>('tenants').find({ app_id: app._id, agency_id: binding.agencyId }, { sort: { created_at: 1 }, limit: AGENCY_CAP }).toArray();
      const ids = rows.filter((t) => this.tenancy.tenantUsability(app, t) === 'ok').map((t) => t._id);
      return { tenantIds: ids, voiceAccountId: null, agencyId: binding.agencyId };
    }
    throw new BindingError('binding_mismatch', 'the binding of this token is empty');
  }

  private assertAgency(binding: TokenBinding, t: TenantDoc): void {
    if (binding.agencyId && (t.agency_id ?? null) !== binding.agencyId) throw new BindingError('binding_mismatch', 'the tenant of this token moved to another agency');
  }

  private async usableTenant(app: ApplicationDoc, tenantId: string): Promise<TenantDoc> {
    try {
      return await this.tenancy.usableTenant(app, tenantId);
    } catch (err) {
      if (err instanceof TenancyError) throw new BindingError(err.code === 'not_found' ? 'not_found' : err.code, err.message);
      throw err;
    }
  }

  // ------------------------------------------------------------------------ per request

  /** Every request of a token: applies the route rule. Sets req.bindingScope; throws ApiError 403/404/422. */
  async enforce(req: PublicRequest, operationId: string): Promise<void> {
    const auth = req.application!;
    const app = auth.app;
    const binding = auth.binding ?? null;
    const rule = bindingRule(operationId);
    if (!binding) {
      req.bindingScope = { tenantIds: null, voiceAccountId: null, agencyId: null };
      if (app.kind === 'bizenly' && (await this.profiles.bizenly(app._id)).requireBinding === 'workstation' && rule?.unbound !== 'allow') {
        await this.deny(req, operationId, 'binding_required', 'this application requires a token bound to an agency, workstation or voice account for this route');
      }
      return;
    }
    if (!rule || rule.bound === 'deny') await this.deny(req, operationId, 'binding_not_allowed', 'a bound token cannot use this route');
    if (binding.voiceAccountId && rule!.voiceAccount === 'deny') await this.deny(req, operationId, 'binding_not_allowed', 'a token bound to a voice account cannot use this management route');
    let scope: BindingScope;
    try {
      scope = await this.scopeOf(app, binding);
    } catch (err) {
      if (err instanceof BindingError) return this.deny(req, operationId, err.code === 'not_found' ? 'binding_mismatch' : err.code, err.message);
      throw err;
    }
    req.bindingScope = scope;
    await this.checkRequest(req, operationId, rule!, binding, scope);
  }

  private async checkRequest(req: PublicRequest, operationId: string, rule: BindingRule, binding: TokenBinding, scope: BindingScope): Promise<void> {
    const app = req.application!.app;
    const method = req.method.toUpperCase();
    const check = async (kind: LookupKind, value: unknown, shared: boolean) => {
      if (typeof value !== 'string' || value.length === 0 || value.length > 200) return; // the schema of the route rejects it
      const res = await this.lookup(kind, value, app._id);
      if (!res) throw new ApiError(404, 'not_found', 'not found');
      if (!this.allowed(rule, binding, scope, res, kind, method, shared)) {
        await this.deny(req, operationId, 'binding_mismatch', 'the resource belongs to another agency, workstation or voice account than the token');
      }
    };
    for (const [param, kind] of Object.entries(rule.params ?? {})) await check(kind, (req.params as Record<string, unknown> | undefined)?.[param], false);
    const body = req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? (req.body as Record<string, unknown>) : null;
    for (const field of rule.requireBody ?? []) {
      if (!body || body[field] === undefined) throw new ApiError(422, 'validation_failed', `${field} is required for a bound token`, { fields: [{ path: field, message: 'required for a bound token' }] });
    }
    for (const [field, kind] of Object.entries(rule.body ?? {})) if (body && body[field] !== undefined) await check(kind, body[field], false);
    for (const [field, kind] of Object.entries(rule.bodyShared ?? {})) if (body && body[field] !== undefined) await check(kind, body[field], true);

    // Query filters: validated when present, forced when a single value is implied.
    const q = { ...(req.query as Record<string, unknown>) };
    let changed = false;
    for (const [name, kind] of Object.entries(rule.query ?? {})) {
      const v = q[name];
      if (typeof v === 'string' && v.length > 0) {
        await check(kind, v, false);
        continue;
      }
      if (kind === 'tenant') {
        if (scope.tenantIds && scope.tenantIds.length === 1) {
          q[name] = scope.tenantIds[0];
          changed = true;
        } else if (scope.tenantIds) {
          throw new ApiError(422, 'validation_failed', 'tenantId required for an agency-bound token', { fields: [{ path: name, message: 'tenantId required for an agency-bound token' }] });
        }
      } else if (kind === 'voice_account') {
        if (scope.voiceAccountId) {
          q[name] = scope.voiceAccountId;
          changed = true;
        } else if (rule.requireQuery?.includes(name)) {
          throw new ApiError(422, 'validation_failed', `${name} is required for a bound token`, { fields: [{ path: name, message: 'required for a bound token' }] });
        }
      }
    }
    if (changed) Object.defineProperty(req, 'query', { value: q, configurable: true, enumerable: true, writable: true }); // Express 5: query is a getter
  }

  private allowed(rule: BindingRule, binding: TokenBinding, scope: BindingScope, res: Resource, kind: LookupKind, method: string, shared: boolean): boolean {
    if (res.tenantId === null) {
      if (!(shared || (method === 'GET' && rule.appWideRead))) return false;
    } else if (scope.tenantIds && !scope.tenantIds.includes(res.tenantId)) {
      return false;
    }
    if (binding.voiceAccountId && res.voiceAccountId !== undefined && !(kind === 'call' && rule.callTenantOnly)) {
      if (res.voiceAccountId !== binding.voiceAccountId) return false;
    }
    return true;
  }

  /** The resource a request names, always looked up within the token's application. null = not found. */
  private async lookup(kind: LookupKind, id: string, appId: string): Promise<Resource | null> {
    switch (kind) {
      case 'tenant': {
        const t = await this.col<TenantDoc>('tenants').findOne({ _id: id, app_id: appId });
        return t ? { tenantId: t._id } : null;
      }
      case 'voice_account': {
        const v = await this.col<VoiceAccountDoc>('voice_accounts').findOne({ _id: id, app_id: appId });
        return v ? { tenantId: v.tenant_id, voiceAccountId: v._id } : null;
      }
      case 'call': {
        const row =
          (await this.col<{ tenant_id?: string | null; voice_account_id?: string | null }>('call_sessions').findOne({ _id: id, app_id: appId })) ??
          (await this.col<{ tenant_id?: string | null; voice_account_id?: string | null }>('call_requests').findOne({ _id: id, app_id: appId })) ??
          (await this.col<{ tenant_id?: string | null; voice_account_id?: string | null }>('meta_outbound_requests').findOne({ _id: id, app_id: appId })) ??
          (await this.col<{ tenant_id?: string | null; target_voice_account_id?: string | null }>('ring_sessions').findOne({ _id: id, app_id: appId }));
        if (!row) return null;
        const r = row as { tenant_id?: string | null; voice_account_id?: string | null; target_voice_account_id?: string | null };
        return { tenantId: r.tenant_id ?? null, voiceAccountId: r.voice_account_id ?? r.target_voice_account_id ?? null };
      }
      case 'device': {
        const d = await this.col<{ tenant_id: string; voice_account_id: string }>('devices').findOne({ _id: id, app_id: appId } as never);
        return d ? { tenantId: d.tenant_id, voiceAccountId: d.voice_account_id } : null;
      }
      case 'ivr_flow':
      case 'ai_agent':
      case 'meta_connection': {
        const name = kind === 'ivr_flow' ? 'ivr_flows' : kind === 'ai_agent' ? 'ai_agents' : 'meta_connections';
        const r = await this.col<{ tenant_id?: string | null }>(name).findOne({ _id: id, app_id: appId } as never);
        return r ? { tenantId: r.tenant_id ?? null } : null;
      }
      case 'did': {
        const a = await this.col<{ tenant_id: string | null }>('did_allocations').findOne({ _id: id, app_id: appId } as never);
        return a ? { tenantId: a.tenant_id ?? null } : null;
      }
    }
  }

  /** Audited at most once per token and reason per minute, then refused with 403. */
  private async deny(req: PublicRequest, operationId: string, reason: string, message: string): Promise<never> {
    const auth = req.application!;
    const key = `${auth.tokenId}:${reason}`;
    const t = this.now().getTime();
    const last = this.denied.get(key);
    if (last === undefined || t - last >= THROTTLE_MS) {
      this.denied.set(key, t);
      if (this.denied.size > 5000) for (const [k, v] of this.denied) if (t - v >= THROTTLE_MS) this.denied.delete(k);
      await this.audit
        .append({
          actorType: 'application',
          actorId: auth.app._id,
          action: 'api.binding_denied',
          result: 'denied',
          ip: req.ip ?? null,
          requestId: req.requestId ?? null,
          targetType: 'app_access_token',
          targetId: auth.tokenId,
          details: { operationId, reason },
        })
        .catch(() => undefined);
    }
    throw new ApiError(403, reason, message);
  }

  // ------------------------------------------------------------------------ event stream

  /** WebSocket: null = deliver everything of the application; else the predicate (a token whose binding broke gets nothing). */
  async streamFilter(auth: StreamAuth): Promise<StreamFilter | null> {
    if (!auth.binding) {
      // Same rule as the REST routes: an unbound token of an application that requires binding gets no application-wide stream.
      if (auth.app.kind === 'bizenly' && (await this.profiles.bizenly(auth.app._id)).requireBinding === 'workstation') throw new ApiError(403, 'binding_required', 'this application requires a token bound to an agency, workstation or voice account for the event stream');
      return null;
    }
    let scope: BindingScope;
    try {
      scope = await this.scopeOf(auth.app, auth.binding);
    } catch (err) {
      if (err instanceof BindingError) return () => false;
      throw err;
    }
    const tenants = new Set(scope.tenantIds ?? []);
    const va = scope.voiceAccountId;
    return (env) => {
      if (env.tenantId === null || !tenants.has(env.tenantId)) return false;
      if (va) return (env.data as { voiceAccountId?: unknown } | undefined)?.voiceAccountId === va;
      return true;
    };
  }
}
