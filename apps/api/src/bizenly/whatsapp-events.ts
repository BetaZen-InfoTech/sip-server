import type { Store } from '../database/mongo';
import type { MetaConnectionDoc } from '../integrations/meta/model';
import type { IntegrationEmitter } from './emitter';
import type { ExternalWorkstationDoc } from './model';
import { whatsappAccountView } from './sync-views';

/**
 * Owner-side changes of a WhatsApp calling connection (activation, calling enabled, disabled, route, check results) reach the
 * Bizenly application: one `whatsapp_account` change-feed row, and `whatsapp.sip.activated` on the transition to `active`.
 * Registered on MetaConnectionService (`useChangeHook`) from app-context; only connections of Bizenly applications are published.
 */
export interface WhatsappEventsDeps {
  store: Store;
  emitter: Pick<IntegrationEmitter, 'emit' | 'nudge'>;
  log: (level: 'warn', message: string) => void;
}

/** What a Bizenly application can see of a connection; a change of any of these is published. */
function signature(c: MetaConnectionDoc): string {
  return JSON.stringify([c.state, c.blockers, c.route, c.outbound_enabled, c.capabilities?.calling_status ?? null, c.capabilities?.can_receive_call_sip ?? null, c.last_error?.code ?? null, c.evidence.webhook_verified_at?.getTime() ?? null, c.calling_direction]);
}

export function whatsappChangeHook(d: WhatsappEventsDeps): (next: MetaConnectionDoc, prev: MetaConnectionDoc) => Promise<void> {
  return async (next, prev) => {
    try {
      if (signature(next) === signature(prev)) return;
      const app = await d.store.col<{ _id: string; kind: string }>('applications').findOne({ _id: next.app_id }, { projection: { kind: 1 } });
      if (!app || app.kind !== 'bizenly') return;
      const ws = next.tenant_id ? await d.store.col<ExternalWorkstationDoc>('external_workstations').findOne({ app_id: next.app_id, tenant_id: next.tenant_id }) : null;
      const view = whatsappAccountView(next, ws?.workstation_id ?? null, !ws || ws.status === 'active');
      const activated = next.state === 'active' && prev.state !== 'active';
      await d.store.transaction(async (tx) => {
        await d.emitter.emit(tx, {
          appId: next.app_id,
          tenantId: next.tenant_id,
          workstationId: view.workstationId,
          resource: { type: 'whatsapp_account', id: next._id, version: next.version },
          op: 'upsert',
          view: view as unknown as Record<string, unknown>,
          ...(activated
            ? { event: { type: 'whatsapp.sip.activated' as const, data: { accountId: next._id, workstationId: view.workstationId, phoneNumberId: next.phone_number_id, state: next.state }, dedupeKey: `whatsapp.sip.activated:${next._id}:${next.version}` } }
            : {}),
        });
      });
      d.emitter.nudge(next.app_id);
    } catch (err) {
      d.log('warn', `whatsapp account change could not be published for ${next._id}: ${err instanceof Error ? err.name : 'error'}`);
    }
  };
}
