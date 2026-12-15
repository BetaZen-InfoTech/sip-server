import type { ApplicationDoc, RequestMeta } from '../apps/application.service';
import type { BindingScope } from '../apps/binding';
import type { CollectionName, Store } from '../database/mongo';
import { ApiError } from '../http/http-support';
import type { PublicRequest } from '../public-api/guard';
import type { AuditLog } from '../security/audit-log';
import {
  INTEGRATION_VERSION,
  INTEGRATION_VERSION_HEADER,
  SUPPORTED_INTEGRATION_VERSIONS,
  type BzDidAllocationDoc,
  type BzDidDoc,
  type ExternalWorkstationDoc,
  type IntegrationVersion,
  type ResourceOperationDoc,
} from './model';
import type { Actor, BzScope } from './ports';

/**
 * Security-critical request helpers of `/v1/integrations/bizenly/*` (design D1, D13; binding semantics of apps/binding.ts).
 *
 * Rules every handler of the namespace follows:
 *   1. `access.scope(req)` first: the application must be of kind `bizenly` (else 422 app_not_eligible) and the optional
 *      `X-Bizenly-Integration-Version` header must be supported (else 400 integration_version_unsupported). The returned
 *      BzScope is the only source of the application id and the binding limits for the services.
 *   2. A resource named in the path or body is loaded ONLY through the `*InScope` helpers. They always filter by the scope's
 *      application: anything of another application is 404 (never 403, never a hint that it exists).
 *   3. When the scope is bound (tenantIds !== null), a resource outside the bound tenants is refused with 403
 *      binding_mismatch (audited, throttled like BindingService) — the same answer the binding rules give for `params`.
 *   4. List queries add `tenantFilter(scope)` so a bound token only sees its own tenants.
 * A workstation id or tenant id from a request is never proof of ownership: it is only a selector inside the application.
 */

const THROTTLE_MS = 60_000;
const UNBOUND: BindingScope = { tenantIds: null, voiceAccountId: null, agencyId: null };
const WS_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 422 app_not_eligible unless the token belongs to a Bizenly application. */
export function requireBizenlyApp(req: PublicRequest): ApplicationDoc {
  const app = req.application?.app;
  if (!app) throw new ApiError(401, 'unauthenticated', 'bearer token required');
  if (app.kind !== 'bizenly') throw new ApiError(422, 'app_not_eligible', 'the Bizenly integration routes are for applications of kind bizenly');
  return app;
}

/** The integration version the request asks for (header optional; default = current). 400 for an unknown value. */
export function integrationVersion(req: PublicRequest): IntegrationVersion {
  const raw = req.get?.(INTEGRATION_VERSION_HEADER) ?? (req.headers?.[INTEGRATION_VERSION_HEADER] as string | undefined);
  if (raw === undefined || raw === '') return INTEGRATION_VERSION;
  const v = String(raw).trim();
  if (!(SUPPORTED_INTEGRATION_VERSIONS as readonly string[]).includes(v)) {
    throw new ApiError(400, 'integration_version_unsupported', `integration version ${v.slice(0, 40)} is not supported`, { supported: [...SUPPORTED_INTEGRATION_VERSIONS] });
  }
  return v as IntegrationVersion;
}

/** The binding scope the guard resolved; unbound when absent. */
export function bindingScopeOf(req: PublicRequest): BindingScope {
  return req.bindingScope ?? UNBOUND;
}

/** Request meta for audit rows. */
export function metaOf(req: PublicRequest): RequestMeta {
  return { ip: req.ip ?? null, requestId: req.requestId ?? null };
}

/** The application actor of the request (audit actorType 'application'). */
export function actorOf(req: PublicRequest): Actor {
  return { type: 'application', id: requireBizenlyApp(req)._id };
}

/** BzScope of an application request (checks kind + integration version). */
export function scopeOf(req: PublicRequest): BzScope {
  const app = requireBizenlyApp(req);
  integrationVersion(req);
  const ids = bindingScopeOf(req).tenantIds;
  return {
    appId: app._id,
    actor: { type: 'application', id: app._id },
    meta: metaOf(req),
    tenantIds: ids === null ? null : [...ids],
    tokenId: req.application?.tokenId ?? null,
  };
}

/** BzScope of the owner admin API (unbound; actor `owner`). */
export function ownerScope(appId: string, ownerId: string, meta: RequestMeta): BzScope {
  return { appId, actor: { type: 'owner', id: ownerId }, meta, tenantIds: null, tokenId: null };
}

/** BzScope of a sweeper/job (unbound; actor `system`). */
export function systemScope(appId: string, job = 'bizenly'): BzScope {
  return { appId, actor: { type: 'system', id: job }, meta: {}, tenantIds: null, tokenId: null };
}

/**
 * Mongo filter fragment that limits a list to the bound tenants: `{}` when unbound, else `{[field]: {$in: ids}}`
 * (an agency-bound token with no usable tenant gets `$in: []`, i.e. nothing).
 */
export function tenantFilter(s: BzScope | PublicRequest, field = 'tenant_id'): Record<string, unknown> {
  const ids = tenantIdsOf(s);
  return ids === null ? {} : { [field]: { $in: [...ids] } };
}

/** true when the tenant is inside the binding (always true when unbound; a null tenant is outside any binding). */
export function tenantInScope(s: BzScope | PublicRequest, tenantId: string | null | undefined): boolean {
  const ids = tenantIdsOf(s);
  if (ids === null) return true;
  return typeof tenantId === 'string' && ids.includes(tenantId);
}

function isScope(s: BzScope | PublicRequest): s is BzScope {
  return typeof (s as BzScope).appId === 'string' && typeof (s as BzScope).actor === 'object' && (s as BzScope).actor !== null;
}

function tenantIdsOf(s: BzScope | PublicRequest): readonly string[] | null {
  return isScope(s) ? s.tenantIds : bindingScopeOf(s).tenantIds;
}

export interface BizenlyAccessDeps {
  store: Store;
  audit: AuditLog;
  now: () => Date;
}

export class BizenlyAccess {
  private readonly denied = new Map<string, number>();

  constructor(private readonly d: BizenlyAccessDeps) {}

  private col<T extends object>(name: CollectionName) {
    return this.d.store.col<T & { _id: string }>(name);
  }

  private toScope(s: BzScope | PublicRequest): BzScope {
    return isScope(s) ? s : scopeOf(s);
  }

  /** Rule 1: Bizenly application + supported integration version. Returns the application. */
  app(req: PublicRequest): ApplicationDoc {
    const app = requireBizenlyApp(req);
    integrationVersion(req);
    return app;
  }

  /** Rule 1 as a BzScope (what the services take). */
  scope(req: PublicRequest): BzScope {
    return scopeOf(req);
  }

  tenantFilter(s: BzScope | PublicRequest, field = 'tenant_id'): Record<string, unknown> {
    return tenantFilter(isScope(s) ? s : this.toScope(s), field);
  }

  /** 403 binding_mismatch (audited) when the tenant is outside the binding. */
  async assertTenantInScope(s: BzScope | PublicRequest, tenantId: string | null | undefined): Promise<void> {
    const scope = this.toScope(s);
    if (!tenantInScope(scope, tenantId)) await this.deny(scope, 'binding_mismatch', 'the resource belongs to another agency, workstation or voice account than the token');
  }

  /**
   * The workstation `workstationId` of the scope's application (404 not_found otherwise), inside the binding
   * (403 binding_mismatch otherwise). Does not check the status: callers decide (e.g. writes need `active`).
   */
  async workstationInScope(s: BzScope | PublicRequest, workstationId: string): Promise<ExternalWorkstationDoc> {
    const scope = this.toScope(s);
    if (typeof workstationId !== 'string' || !WS_ID_RE.test(workstationId)) throw new ApiError(404, 'not_found', 'workstation not found');
    const ws = await this.col<ExternalWorkstationDoc>('external_workstations').findOne({ app_id: scope.appId, workstation_id: workstationId });
    if (!ws) throw new ApiError(404, 'not_found', 'workstation not found');
    await this.assertTenantInScope(scope, ws.tenant_id);
    return ws as ExternalWorkstationDoc;
  }

  /**
   * A DID by its internal id. Allocated to this application -> returned with its allocation, after the binding check.
   * Not allocated to this application -> only when `visible(did)` says the application may see it (available pool, or its
   * own reservation) AND the scope is unbound; otherwise 404 (another application's number is never revealed).
   */
  async didInScope(
    s: BzScope | PublicRequest,
    didId: string,
    opts: { visible?: (did: BzDidDoc) => boolean | Promise<boolean> } = {},
  ): Promise<{ did: BzDidDoc; allocation: BzDidAllocationDoc | null }> {
    const scope = this.toScope(s);
    const nf = () => new ApiError(404, 'not_found', 'DID not found');
    if (typeof didId !== 'string' || !UUID_RE.test(didId)) throw nf();
    const did = (await this.col<BzDidDoc>('did_numbers').findOne({ did_id: didId })) as BzDidDoc | null;
    if (!did) throw nf();
    const allocation = (await this.col<BzDidAllocationDoc>('did_allocations').findOne({ _id: did._id })) as BzDidAllocationDoc | null;
    if (allocation) {
      // Allocated to another application: it does not exist for this one, whatever `visible` says.
      if (allocation.app_id !== scope.appId) throw nf();
      await this.assertTenantInScope(scope, allocation.tenant_id);
      return { did, allocation };
    }
    if (scope.tenantIds !== null) throw nf();
    if (opts.visible && (await opts.visible(did))) return { did, allocation: null };
    throw nf();
  }

  /** An operation of this application (404 operation_not_found), inside the binding. */
  async operationInScope(s: BzScope | PublicRequest, operationId: string): Promise<ResourceOperationDoc> {
    const scope = this.toScope(s);
    const nf = () => new ApiError(404, 'operation_not_found', 'operation not found');
    if (typeof operationId !== 'string' || !UUID_RE.test(operationId)) throw nf();
    const op = await this.col<ResourceOperationDoc>('resource_operations').findOne({ _id: operationId, app_id: scope.appId });
    if (!op) throw nf();
    // An app-wide operation (tenant null, e.g. resync) is visible to unbound scopes only.
    await this.assertTenantInScope(scope, op.tenant_id);
    return op as ResourceOperationDoc;
  }

  /** Audited at most once per token (or actor) and reason per minute (same as BindingService), then refused with 403. */
  async deny(s: BzScope | PublicRequest, reason: string, message: string): Promise<never> {
    const scope = isScope(s) ? s : (() => {
      try {
        return scopeOf(s);
      } catch {
        return null;
      }
    })();
    const t = this.d.now().getTime();
    if (scope) {
      const key = `${scope.tokenId ?? `${scope.actor.type}:${scope.actor.id}`}:${reason}`;
      const last = this.denied.get(key);
      if (last === undefined || t - last >= THROTTLE_MS) {
        this.denied.set(key, t);
        if (this.denied.size > 5000) for (const [k, v] of this.denied) if (t - v >= THROTTLE_MS) this.denied.delete(k);
        await this.d.audit
          .append({
            actorType: scope.actor.type,
            actorId: scope.actor.id,
            action: 'api.binding_denied',
            result: 'denied',
            ip: scope.meta.ip ?? null,
            requestId: scope.meta.requestId ?? null,
            targetType: scope.tokenId ? 'app_access_token' : 'application',
            targetId: scope.tokenId ?? scope.appId,
            details: { reason, namespace: 'bizenly', appId: scope.appId },
          })
          .catch(() => undefined);
      }
    }
    throw new ApiError(403, reason, message);
  }
}
