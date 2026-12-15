import { ZodError } from 'zod';
import { bizenlyWorkstations } from '../apps/bizenly';
import type { Store } from '../database/mongo';
import { ApiError } from '../http/http-support';
import type { ExternalWorkstationDoc } from './model';

/** Helpers of the workstation lifecycle (D2/D3): mapping edits, stored extras, the inbound gate. Pure or store-only. */

/** Extra bookkeeping the lifecycle keeps on an `external_workstations` row (not part of the app-facing view). */
export interface WorkstationRow extends ExternalWorkstationDoc {
  /** What the last suspension/archive switched off, so reactivate reverses exactly that. */
  suspension?: {
    at: Date;
    accounts: string[];
    /** connection id -> the route it had before it was taken out of routing (stored shape of MetaRoute). */
    meta_routes: Record<string, Record<string, unknown>>;
  } | null;
  /** Who suspended/archived the workstation; an application may not undo a suspension made by the owner or the system. */
  suspended_by?: { type: string; id: string } | null;
  /** The mapping sync suspended the workstation while its tenant was active (the reconciler then disabled the tenant): returning to the mapping restores that tenant. */
  mapping_disabled_tenant?: boolean;
  /** Decommission request parameters. */
  decommission?: { active_calls: 'wait' | 'terminate'; reason: string | null } | null;
}

type Mapping = Record<string, unknown>;

/** Adds a workstation to a Bizenly mapping (to the agency's list, creating the agency entry when it is new). */
export function addWorkstationToMapping(mapping: Mapping, workstationId: string, agencyId: string | null): Mapping {
  const m: Mapping = { ...mapping };
  const agencies = Array.isArray(m.agencies) ? [...(m.agencies as { agencyId: string; workstationIds: string[] }[])] : [];
  if (agencyId === null) {
    m.workstationIds = [...((m.workstationIds as string[] | undefined) ?? []), workstationId];
  } else if (typeof m.agencyId === 'string' && m.agencyId === agencyId && !agencies.some((a) => a.agencyId === agencyId)) {
    m.workstationIds = [...((m.workstationIds as string[] | undefined) ?? []), workstationId]; // the legacy single agency
  } else {
    const i = agencies.findIndex((a) => a.agencyId === agencyId);
    if (i >= 0) agencies[i] = { ...agencies[i]!, workstationIds: [...agencies[i]!.workstationIds, workstationId] };
    else agencies.push({ agencyId, workstationIds: [workstationId] });
  }
  m.agencies = agencies;
  return m;
}

/** Removes a workstation (and its storefront hostnames) from a Bizenly mapping. Agencies stay, possibly empty. */
export function removeWorkstationFromMapping(mapping: Mapping, workstationId: string): Mapping {
  const m: Mapping = { ...mapping };
  if (Array.isArray(m.workstationIds)) m.workstationIds = (m.workstationIds as string[]).filter((w) => w !== workstationId);
  if (Array.isArray(m.agencies)) {
    m.agencies = (m.agencies as { agencyId: string; workstationIds: string[] }[]).map((a) => ({ ...a, workstationIds: a.workstationIds.filter((w) => w !== workstationId) }));
  }
  if (Array.isArray(m.storefronts)) m.storefronts = (m.storefronts as { host: string; workstationId: string }[]).filter((s) => s.workstationId !== workstationId);
  return m;
}

/** A mapping validation failure becomes a client error (422), anything else is rethrown. */
export function mappingError(err: unknown): never {
  if (err instanceof ZodError) {
    throw new ApiError(422, 'validation_failed', `the application mapping cannot take this change: ${err.issues[0]?.message ?? 'invalid mapping'}`);
  }
  throw err;
}

/**
 * D9 inbound gate: does the tenant of a workstation take calls? True when the tenant has no workstation row (non-Bizenly
 * tenants, rows not synced yet) or its workstation is `active`. Fails closed for every other lifecycle status.
 */
export async function workstationAcceptsInbound(store: Store, appId: string, tenantId: string | null): Promise<boolean> {
  if (!tenantId) return true;
  const ws = await store.col<ExternalWorkstationDoc>('external_workstations').findOne({ app_id: appId, tenant_id: tenantId }, { projection: { status: 1 } });
  return !ws || ws.status === 'active';
}

/** The agency of a workstation according to the mapping: string, null (no agency) or undefined (not mapped). */
export function mappedAgencyOf(mapping: Mapping, workstationId: string): string | null | undefined {
  return bizenlyWorkstations(mapping).get(workstationId);
}

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const SUSPENDED_BY_MAPPING = 'removed_from_application_mapping';
