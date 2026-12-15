import { randomUUID } from 'node:crypto';

/**
 * D4 defaults of a NEW `did_numbers` row (SipService.createDid / importDids). Migration 0018 backfilled the existing rows;
 * rows created afterwards get the same fields here, so every DID always carries its lifecycle fields.
 * An enabled DID was put in service by the owner: provider status `active` (source `owner`); a disabled one is `unknown`.
 * Pure (no imports of services) so telephony code can use it without an import cycle.
 */
export function newDidLifecycleFields(now: Date, enabled: boolean) {
  return {
    did_id: randomUUID(),
    provider_status: enabled ? ('active' as const) : ('unknown' as const),
    provider_status_source: 'owner' as const,
    provider_status_at: now,
    allocation_status: 'available' as const,
    operational_status: 'unknown' as const,
    operational_status_at: null as Date | null,
    health: { state: 'ok' as const, failure_class: null, failure_reason: null, since: null as Date | null },
    country: null as string | null,
    region: null as string | null,
    number_type: 'unknown' as const,
    capabilities: { inbound: true, outbound: true, caller_id: true },
    sharing: 'dedicated' as const,
    max_concurrent: null as number | null,
    monthly_cost: null,
    offered_app_ids: [] as string[],
    reservation_id: null as string | null,
    quarantine_until: null as Date | null,
    last_verified_at: null as Date | null,
    last_success_at: null as Date | null,
    channel_pool_id: null as string | null,
    meta: {} as Record<string, string>,
    version: 1,
  };
}
