import type { RequestMeta } from '../apps/application.service';
import type { Tx } from '../database/mongo';
import type { BzBulkAssignResultView, BzDidReservationView, BzDidResultView } from '../public-api/bizenly-int-contract';
import { notImplemented, type BizenlyDeps } from './deps';
import type { AssignDidInput, BulkAssignDidsInput, DidReleaseJobDoc, ExternalWorkstationDoc, ReleaseActiveCalls, ReserveDidInput, TransferDidInput } from './model';
import type { Actor, BzScope, DidLifecycleService } from './ports';

/** STUB (foundation): D5 reservation / assignment / transfer. The DID lifecycle builder replaces this file. */
export class DidLifecycle implements DidLifecycleService {
  constructor(private readonly d: BizenlyDeps) {}

  async reserve(scope: BzScope, input: ReserveDidInput): Promise<BzDidReservationView> {
    return notImplemented('DID reservation');
  }
  async cancelReservation(scope: BzScope, reservationId: string): Promise<BzDidReservationView> {
    return notImplemented('DID reservation cancel');
  }
  async assign(scope: BzScope, input: AssignDidInput): Promise<BzDidResultView> {
    return notImplemented('DID assignment');
  }
  async bulkAssign(scope: BzScope, input: BulkAssignDidsInput): Promise<BzBulkAssignResultView> {
    return notImplemented('DID bulk assignment');
  }
  async transfer(scope: BzScope, didId: string, input: TransferDidInput): Promise<BzDidResultView> {
    return notImplemented('DID transfer');
  }
  async setDefaults(
    tx: Tx,
    workstation: ExternalWorkstationDoc,
    defaults: { incomingDidId?: string | null; outgoingDidId?: string | null },
  ): Promise<{ default_incoming_did_id: string | null; default_outgoing_did_id: string | null }> {
    return notImplemented('workstation DID defaults');
  }
  async clearDefaultsFor(tx: Tx, appId: string, didId: string): Promise<void> {
    return notImplemented('workstation DID defaults cleanup');
  }
  async ownerAssign(appId: string, number: string, input: { tenantId: string | null; note?: string }, actor: Actor, meta: RequestMeta): Promise<void> {
    return notImplemented('owner DID assignment');
  }
  async ownerRelease(appId: string, number: string, input: { activeCalls?: ReleaseActiveCalls; reason?: string }, actor: Actor, meta: RequestMeta): Promise<DidReleaseJobDoc> {
    return notImplemented('owner DID release');
  }
  async expireReservations(): Promise<number> {
    return 0;
  }
}
