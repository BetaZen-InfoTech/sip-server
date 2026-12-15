import type { RequestMeta } from '../apps/application.service';
import type { BzChangesView, BzSnapshotView, BzSyncStatusView } from '../public-api/bizenly-int-contract';
import { notImplemented, type BizenlyDeps } from './deps';
import type { ResyncInput, SyncChangesQuery, SyncSnapshotQuery } from './model';
import type { Actor, BzScope, OperationAccepted, ReconcileReport, SyncService } from './ports';

/** STUB (foundation): D12 snapshot, change feed, status, reconciliation. The sync builder replaces this file. */
export class Sync implements SyncService {
  constructor(private readonly d: BizenlyDeps) {}

  async snapshot(scope: BzScope, query: SyncSnapshotQuery): Promise<BzSnapshotView> {
    return notImplemented('sync snapshot');
  }
  async changes(scope: BzScope, query: SyncChangesQuery): Promise<BzChangesView> {
    return notImplemented('sync changes');
  }
  async status(scope: BzScope): Promise<BzSyncStatusView> {
    return notImplemented('sync status');
  }
  async resync(scope: BzScope, input: ResyncInput): Promise<OperationAccepted> {
    return notImplemented('resync');
  }
  async reconcile(appId: string, actor: Actor, meta: RequestMeta): Promise<ReconcileReport> {
    return notImplemented('reconciliation');
  }
  async tick(): Promise<void> {
    // reconciliation not built yet
  }
}
