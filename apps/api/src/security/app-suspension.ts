import type { Store } from '../database/mongo';
import type { RequestMeta } from '../jobs/job.service';
import type { AuditLog } from './audit-log';
import type { ActiveSessionSnapshot } from './fraud/contracts';

/**
 * Disabling an application takes its SIP endpoints out of service too (ADR-63). Before this, a disabled application could no
 * longer call the API, but its voice accounts stayed registered and callable. Now the endpoints are switched off (marked
 * `suspended_by: 'app_disabled'`), unused WebSocket tickets are revoked and the application's live calls are ended. Enabling the
 * application restores exactly the endpoints this module switched off, and only those of voice accounts the owner or the application
 * did not disable themselves. Nothing is deleted.
 */
export interface SuspensionDeps {
  store: Store;
  audit: AuditLog;
  now: () => Date;
  sip: { setEndpointsSuspended(ids: string[], suspended: boolean, actor: { id: string; type: 'owner' | 'system' }, meta?: RequestMeta, by?: 'app_disabled' | 'orphan'): Promise<number> };
  tickets: { revokeFor(f: { appId?: string }): Promise<number> };
  runtime: { activeSessions(f?: { appId?: string }): ReadonlyArray<ActiveSessionSnapshot>; terminateForPolicy(sid: string, reason: 'spend_cap' | 'fraud_blocked' | 'app_disabled'): Promise<boolean> };
  provisioning: { touch(): void };
  log: (level: 'warn' | 'error', msg: string) => void;
}

export class AppSuspensionService {
  constructor(private readonly d: SuspensionDeps) {}

  /** Registered with ApplicationService.addStatusListener. */
  readonly onStatus = async (appId: string, status: 'active' | 'disabled', actorId: string, meta: RequestMeta): Promise<void> => {
    const accounts = await this.d.store.col<{ endpoint_id: string; desired_enabled: boolean }>('voice_accounts').find({ app_id: appId }, { projection: { endpoint_id: 1, desired_enabled: 1 } }).toArray();
    const actor = { id: actorId, type: 'owner' as const };
    if (status === 'disabled') {
      const changed = await this.d.sip.setEndpointsSuspended(
        accounts.map((a) => a.endpoint_id),
        true,
        actor,
        meta,
        'app_disabled',
      );
      const revoked = await this.d.tickets.revokeFor({ appId }).catch(() => 0);
      let ended = 0;
      for (const s of this.d.runtime.activeSessions({ appId })) {
        if (await this.d.runtime.terminateForPolicy(s._id, 'app_disabled').catch(() => false)) ended++;
      }
      if (changed) this.d.provisioning.touch();
      await this.d.audit.append({ actorType: 'owner', actorId, action: 'application.endpoints_suspended', targetType: 'application', targetId: appId, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { count: changed, ticketsRevoked: revoked, callsEnded: ended } });
      return;
    }
    // Restore only the endpoints of voice accounts that are still meant to be enabled.
    const ids = accounts.filter((a) => a.desired_enabled).map((a) => a.endpoint_id);
    const restored = await this.d.sip.setEndpointsSuspended(ids, false, actor, meta, 'app_disabled');
    if (restored) this.d.provisioning.touch();
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'application.endpoints_restored', targetType: 'application', targetId: appId, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { count: restored } });
  };

  /** Number of endpoints currently suspended by an application disable (SIP security overview). */
  async suspendedCount(): Promise<number> {
    return this.d.store.col('sip_endpoints').countDocuments({ suspended_by: 'app_disabled' });
  }
}
