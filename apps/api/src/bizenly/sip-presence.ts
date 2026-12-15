import type { VoiceAccountDoc } from '../apps/tenancy.service';
import type { EndpointDoc } from '../telephony/sip.service';
import type { BizenlyDeps } from './deps';
import { sipEndpointView } from './sync-views';

/**
 * `sip.endpoint.registered` / `sip.endpoint.unregistered` (spec 24). The signal is Asterisk's own endpoint state read over
 * loopback ARI (`SipService.liveStatus`), polled by the scheduler; an event is published only on a real transition of an endpoint
 * of a Bizenly application, together with an updated `sip_endpoint` change-feed row.
 *
 * The last known state is kept in memory. The first observation of an endpoint after a restart only records the state (nothing
 * is announced for a state that may not be a transition), and an unreadable ARI changes nothing (never a guessed transition).
 * `trunk.status.changed` is deliberately not produced here: trunk identity is not exposed to applications.
 */
export class SipPresence {
  private readonly last = new Map<string, boolean>();

  constructor(private readonly d: Pick<BizenlyDeps, 'store' | 'sip' | 'emitter' | 'now' | 'log'>) {}

  async tick(): Promise<void> {
    const live = await this.d.sip.liveStatus(2000);
    if (!live.reachable) return;
    const state = new Map(live.endpoints.map((e) => [e.resource, e.state]));
    const apps = await this.d.store.col<{ _id: string }>('applications').find({ kind: 'bizenly' } as never, { projection: { _id: 1 } }).limit(500).toArray();
    if (!apps.length) return;
    const accounts = await this.d.store
      .col<VoiceAccountDoc>('voice_accounts')
      .find({ app_id: { $in: apps.map((a) => a._id) }, desired_enabled: true, state: { $ne: 'disabled' } } as never)
      .limit(20_000)
      .toArray();
    const eps = new Map((await this.d.store.col<EndpointDoc>('sip_endpoints').find({ _id: { $in: accounts.map((a) => a.endpoint_id) } } as never).toArray()).map((e) => [e._id, e]));
    const seen = new Set<string>();
    for (const va of accounts) {
      const ep = eps.get(va.endpoint_id);
      if (!ep?.enabled) continue;
      const s = state.get(ep.username);
      const registered = s === 'online' ? true : s === 'offline' || s === undefined ? false : null;
      if (registered === null) continue;
      seen.add(va._id);
      const before = this.last.get(va._id);
      this.last.set(va._id, registered);
      if (before === undefined || before === registered) continue;
      await this.publish(va, ep, registered);
    }
    for (const id of this.last.keys()) if (!seen.has(id)) this.last.delete(id);
  }

  private async publish(va: VoiceAccountDoc, ep: EndpointDoc, registered: boolean): Promise<void> {
    const now = this.d.now();
    const type = registered ? ('sip.endpoint.registered' as const) : ('sip.endpoint.unregistered' as const);
    try {
      // the same caller-ID DID id as the other publishers of this view (a null here would overwrite it in a replica)
      const didId = ep.outbound_did ? ((await this.d.store.col<{ _id: string; did_id?: string }>('did_numbers').findOne({ _id: ep.outbound_did }))?.did_id ?? null) : null;
      const view = { ...sipEndpointView(va, ep, didId), registered };
      await this.d.store.transaction(async (tx) => {
        await this.d.emitter.emit(tx, {
          appId: va.app_id,
          tenantId: va.tenant_id,
          workstationId: va.workstation_id ?? null,
          agencyId: va.agency_id ?? null,
          resource: { type: 'sip_endpoint', id: va._id, version: Math.max(1, va.updated_at.getTime(), now.getTime()) },
          op: 'upsert',
          view: view as unknown as Record<string, unknown>,
          event: { type, data: { endpointId: va._id, workstationId: va.workstation_id ?? null, extension: ep.extension, registered }, dedupeKey: `${type}:${va._id}:${now.getTime()}` },
        });
      });
      this.d.emitter.nudge(va.app_id);
    } catch (err) {
      this.last.delete(va._id); // announce again on the next beat
      this.d.log('warn', `sip presence event failed for ${va._id}: ${err instanceof Error ? err.name : 'error'}`);
    }
  }
}
