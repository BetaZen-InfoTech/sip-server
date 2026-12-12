/**
 * Phase 11: pure helpers over the Bizenly application mapping (ADR-56). The mapping is owner
 * controlled and validated by `catalog.ts`; these functions only read it. Nothing here touches
 * the database, so a workstation removed from the mapping is gone on the next call.
 */

type Mapping = Record<string, unknown>;

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** workstationId -> agencyId (null for workstations of the legacy list when the mapping has no legacy agency). */
export function bizenlyWorkstations(mapping: Mapping): Map<string, string | null> {
  const out = new Map<string, string | null>();
  const legacy = typeof mapping.agencyId === 'string' ? mapping.agencyId : null;
  for (const ws of strings(mapping.workstationIds)) out.set(ws, legacy);
  if (Array.isArray(mapping.agencies)) {
    for (const a of mapping.agencies as { agencyId?: unknown; workstationIds?: unknown }[]) {
      if (typeof a?.agencyId !== 'string') continue;
      for (const ws of strings(a.workstationIds)) out.set(ws, a.agencyId);
    }
  }
  return out;
}

/** Every agency the mapping names (the legacy agency and the `agencies` list). */
export function bizenlyAgencies(mapping: Mapping): Set<string> {
  const out = new Set<string>();
  if (typeof mapping.agencyId === 'string') out.add(mapping.agencyId);
  if (Array.isArray(mapping.agencies)) {
    for (const a of mapping.agencies as { agencyId?: unknown }[]) if (typeof a?.agencyId === 'string') out.add(a.agencyId);
  }
  return out;
}

/** The workstation (and its agency) a storefront hostname belongs to; hostnames compare case-insensitively. */
export function bizenlyStorefront(mapping: Mapping, host: string): { workstationId: string; agencyId: string | null } | null {
  const wanted = host.trim().toLowerCase();
  if (!Array.isArray(mapping.storefronts)) return null;
  const hit = (mapping.storefronts as { host?: unknown; workstationId?: unknown }[]).find((s) => typeof s?.host === 'string' && s.host.toLowerCase() === wanted && typeof s.workstationId === 'string');
  if (!hit) return null;
  const ws = hit.workstationId as string;
  const agency = bizenlyWorkstations(mapping).get(ws);
  if (agency === undefined) return null; // the workstation left the mapping: the storefront is dead too
  return { workstationId: ws, agencyId: agency };
}

/** The storefront hostnames of one workstation. */
export function bizenlyStorefrontsOf(mapping: Mapping, workstationId: string): string[] {
  if (!Array.isArray(mapping.storefronts)) return [];
  return (mapping.storefronts as { host?: unknown; workstationId?: unknown }[])
    .filter((s) => s?.workstationId === workstationId && typeof s.host === 'string')
    .map((s) => s.host as string)
    .sort();
}

/**
 * Is a tenant with this external reference (= workstation) and agency valid under the mapping?
 * Every tenant that was valid in release 0.7 stays valid: a workstation without a mapped agency accepts the
 * agency the tenant was created with; a workstation with a mapped agency requires the same agency.
 */
export function bizenlyTenantMapped(mapping: Mapping, externalRef: string, tenantAgencyId: string | null): boolean {
  const ws = bizenlyWorkstations(mapping);
  if (!ws.has(externalRef)) return false;
  const mapped = ws.get(externalRef) ?? null;
  return mapped === null || tenantAgencyId === mapped;
}
