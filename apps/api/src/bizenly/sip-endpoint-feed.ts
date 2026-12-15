import type { VoiceAccountDoc } from '../apps/tenancy.service';
import type { EndpointDoc } from '../telephony/sip.service';
import type { BizenlyDeps } from './deps';
import { sipEndpointView } from './sync-views';

/**
 * Spec 25: publishes the current view of the SIP endpoints (voice accounts) of ONE tenant to the change feed, after a change that
 * the facade did not make itself (a DID release, transfer or replacement that moved or cleared the caller ID, ...). Best effort and
 * AFTER the writing transaction: the data is already committed, the hourly reconciliation and sync/snapshot expose it anyway, so a
 * failure here is logged and never fails the operation.
 *
 * Voice accounts carry no counter and the feed's version is the account's `updated_at` in ms (sip-endpoints.facade), so the rows are
 * touched to a strictly later `updated_at` first; otherwise a replica would drop the new row as stale.
 */
export async function publishSipEndpointChanges(d: BizenlyDeps, appId: string, tenantId: string | null): Promise<number> {
  if (!tenantId) return 0;
  try {
    const accounts = d.store.col<VoiceAccountDoc>('voice_accounts');
    const rows = await accounts.find({ app_id: appId, tenant_id: tenantId }, { limit: 500 }).toArray();
    if (!rows.length) return 0;
    const eps = new Map((await d.store.col<EndpointDoc>('sip_endpoints').find({ _id: { $in: rows.map((r) => r.endpoint_id) } }).toArray()).map((e) => [e._id, e]));
    const numbers = [...new Set([...eps.values()].map((e) => e.outbound_did).filter((n): n is string => !!n))];
    const idOf = new Map((await d.store.col<{ _id: string; did_id?: string }>('did_numbers').find({ _id: { $in: numbers } }).toArray()).map((n) => [n._id, n.did_id ?? null]));
    let n = 0;
    for (const va of rows) {
      const at = new Date(Math.max(d.now().getTime(), va.updated_at.getTime() + 1));
      await d.store.transaction(async (tx) => {
        const touched = await accounts.findOneAndUpdate({ _id: va._id, updated_at: va.updated_at }, { $set: { updated_at: at } }, { session: tx, returnDocument: 'after' });
        if (!touched) return; // changed meanwhile by someone else, who publishes it
        const ep = eps.get(va.endpoint_id) ?? null;
        const view = sipEndpointView(touched, ep, ep?.outbound_did ? (idOf.get(ep.outbound_did) ?? null) : null);
        await d.emitter.emit(tx, {
          appId,
          tenantId,
          workstationId: touched.workstation_id ?? null,
          agencyId: touched.agency_id ?? null,
          resource: { type: 'sip_endpoint', id: touched._id, version: Math.max(1, at.getTime()) },
          op: 'upsert',
          view: view as unknown as Record<string, unknown>,
        });
        n++;
      });
    }
    if (n) d.emitter.nudge(appId);
    return n;
  } catch (err) {
    d.log('warn', `sip endpoint change feed write failed for tenant ${tenantId}: ${err instanceof Error ? err.name : 'error'}`);
    return 0;
  }
}
