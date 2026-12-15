import type { ApplicationDoc } from '../apps/application.service';
import type { WebhookEndpointDoc } from '../apps/webhook.service';
import { DISPATCHES, type DispatchDoc } from '../events/event-bus';
import type { BzHealthView } from '../public-api/bizenly-int-contract';
import type { BizenlyDeps } from './deps';
import type { IntegrationStateDoc } from './model';
import type { BzScope } from './ports';

/** A webhook endpoint with this many consecutive failed deliveries counts as failing. */
export const WEBHOOK_FAILING_AFTER = 3;
/** Every enabled endpoint failing at least this often in a row = the receiver is gone (state `disconnected`). */
export const WEBHOOK_DOWN_AFTER = 10;
/** Pending deliveries older than this are a backlog. */
export const WEBHOOK_BACKLOG_MS = 15 * 60_000;

export type HealthState = 'connected' | 'degraded' | 'disconnected';
export interface HealthExtras {
  health_state?: HealthState | null;
  health_changed_at?: Date | null;
  health_reasons?: string[];
  health_seq?: number;
}
export type StateWithHealth = IntegrationStateDoc & HealthExtras;

const STATE_OF: Record<BzHealthView['status'], HealthState> = { healthy: 'connected', degraded: 'degraded', down: 'disconnected' };

/**
 * Integration health (spec 5/33, D12): webhook delivery state (consecutive failures, oldest pending age, dead events), sync
 * lag, runtime reachability and the application's own status, folded into healthy / degraded / down with named reasons.
 * Transitions between connected / degraded / disconnected publish integration.connected | degraded | disconnected exactly
 * once: the stored state is moved with a compare-and-set in the same transaction that publishes the event.
 */
export class HealthEvaluator {
  constructor(private readonly d: BizenlyDeps) {}

  async evaluate(scope: BzScope, record = true): Promise<BzHealthView> {
    const now = this.d.now();
    const app = await this.d.store.col<ApplicationDoc>('applications').findOne({ _id: scope.appId });
    const state = (await this.d.store.col<StateWithHealth>('integration_state').findOne({ _id: scope.appId })) as StateWithHealth | null;
    const issues: { code: string; message: string }[] = [];
    let down = false;

    if (!app) {
      issues.push({ code: 'application_missing', message: 'the application does not exist' });
      down = true;
    } else if (app.status === 'disabled') {
      issues.push({ code: 'application_disabled', message: 'the application is disabled by the owner' });
      down = true;
    }

    // webhooks
    const endpoints = await this.d.store.col<WebhookEndpointDoc>('webhook_endpoints').find({ app_id: scope.appId }).limit(200).toArray();
    const enabled = endpoints.filter((e) => e.enabled);
    const failingEps = enabled.filter((e) => (e.consecutive_failures ?? 0) >= WEBHOOK_FAILING_AFTER);
    const dispatches = this.d.store.col<DispatchDoc>(DISPATCHES as never);
    const [dead24, oldestPending] = await Promise.all([
      dispatches.countDocuments({ app_id: scope.appId, state: 'dead', finished_at: { $gte: new Date(now.getTime() - 86_400_000) } }),
      dispatches.findOne({ app_id: scope.appId, state: { $in: ['pending', 'retrying'] } }, { sort: { created_at: 1 }, projection: { created_at: 1 } }),
    ]);
    const lastDeliveryAt = endpoints.reduce<Date | null>((m, e) => (e.last_delivery_at && (!m || e.last_delivery_at > m) ? e.last_delivery_at : m), null);
    for (const e of failingEps) issues.push({ code: 'webhook_failing', message: `webhook ${e._id} failed ${(e.consecutive_failures ?? 0)} deliveries in a row` });
    const pendingAge = oldestPending ? now.getTime() - oldestPending.created_at.getTime() : 0;
    if (pendingAge > WEBHOOK_BACKLOG_MS) issues.push({ code: 'webhook_backlog', message: `the oldest undelivered event is ${Math.round(pendingAge / 60_000)} minutes old` });
    if (dead24 > 0) issues.push({ code: 'webhook_dead_events', message: `${dead24} event(s) could not be delivered in the last 24 hours` });
    if (enabled.length > 0 && failingEps.length === enabled.length && failingEps.every((e) => (e.consecutive_failures ?? 0) >= WEBHOOK_DOWN_AFTER)) {
      issues.push({ code: 'webhook_unreachable', message: 'every enabled webhook endpoint keeps failing; the receiver looks offline' });
      down = true;
    }
    if (app?.status === 'active' && enabled.length === 0) issues.push({ code: 'no_webhook', message: 'the integration is active but has no enabled webhook endpoint' });

    // sync
    const sync = await this.d.services().sync.status(scope);
    // a replica that never pulled anything is still bootstrapping (shown in `sync`, not a fault); one that did and fell behind is
    if (sync.stale && (sync.lastChangesAt || state?.first_snapshot_at)) issues.push({ code: 'sync_stale', message: `the replica is behind by ${sync.lag ?? 'an unknown number of'} change(s) and has not pulled recently` });

    // runtime
    let mode: 'controlled' | 'direct' = 'direct';
    let reachable = false;
    try {
      const rt = this.d.runtime();
      mode = (await rt.settings()).runtimeMode;
      reachable = rt.isConnected();
    } catch {
      reachable = false;
    }
    if (!reachable) issues.push({ code: 'runtime_unreachable', message: 'the call runtime (Asterisk ARI) is not connected; calls cannot be controlled' });

    const status: BzHealthView['status'] = down ? 'down' : issues.length ? 'degraded' : 'healthy';
    const view: BzHealthView = {
      status,
      checkedAt: now.toISOString(),
      application: { status: app?.status ?? 'missing', lastTokenAt: app?.last_token_at?.toISOString() ?? null },
      webhooks: { endpoints: endpoints.length, enabled: enabled.length, failing: failingEps.length, lastDeliveryAt: lastDeliveryAt?.toISOString() ?? null, deadLast24h: dead24 },
      sync: { latestSeq: sync.latestSeq, lastCursor: sync.lastCursor, lag: sync.lag, lastChangesAt: sync.lastChangesAt, stale: sync.stale },
      runtime: { reachable, mode },
      bootstrap: {
        firstTokenAt: state?.first_token_at?.toISOString() ?? null,
        firstCapabilitiesAt: state?.first_capabilities_at?.toISOString() ?? null,
        webhookVerifiedAt: state?.webhook_verified_at?.toISOString() ?? null,
        firstSnapshotAt: state?.first_snapshot_at?.toISOString() ?? null,
        activatedAt: state?.activated_at?.toISOString() ?? null,
      },
      issues,
    };
    if (record && app) await this.transition(scope.appId, STATE_OF[status], issues.map((i) => i.code), state);
    return view;
  }

  /** Moves the stored connection state once per change and publishes the event in the same transaction. */
  private async transition(appId: string, next: HealthState, reasons: string[], state: StateWithHealth | null): Promise<void> {
    const prev = state?.health_state ?? null;
    if (prev === next) return;
    const col = this.d.store.col<StateWithHealth>('integration_state');
    const now = this.d.now();
    // an application nobody has called yet has no connection to report: remember the state without announcing it
    const silent = prev === null && !state?.first_token_at;
    await col.updateOne({ _id: appId }, { $setOnInsert: { first_token_at: null, first_capabilities_at: null, webhook_verified_at: null, webhook_verified_endpoint_id: null, first_snapshot_at: null, activated_at: null, docs_basic_hash: null, docs_basic_set_at: null, updated_at: now } }, { upsert: true }).catch(() => undefined);
    const published = await this.d.store.transaction(async (tx) => {
      const guard = prev === null ? { $or: [{ health_state: null }, { health_state: { $exists: false } }] } : { health_state: prev };
      const after = await col.findOneAndUpdate({ _id: appId, ...guard } as never, { $set: { health_state: next, health_changed_at: now, health_reasons: reasons.slice(0, 20), updated_at: now }, $inc: { health_seq: 1 } }, { returnDocument: 'after', session: tx });
      if (!after) return false; // another evaluation already made this move
      if (silent) return false;
      const type = `integration.${next}` as 'integration.connected' | 'integration.degraded' | 'integration.disconnected';
      await this.d.emitter.event(tx, { appId, tenantId: null, workstationId: null, type, data: { state: next, previous: prev, reasons: reasons.slice(0, 20), changedAt: now.toISOString() }, dedupeKey: `${type}:${appId}:${after.health_seq ?? 0}` });
      return true;
    });
    if (published) this.d.emitter.nudge(appId);
  }
}
