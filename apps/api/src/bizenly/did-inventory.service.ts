import type { RequestMeta } from '../apps/application.service';
import type { Page } from '../apps/paging';
import type { BzDidHistoryEntryView, BzDidView } from '../public-api/bizenly-int-contract';
import { notImplemented, type BizenlyDeps } from './deps';
import type { BzDidDoc, DidFiltersQuery, ListAgenciesQuery, OwnerDidUpdateInput } from './model';
import type { Actor, BzScope, DidInventoryService, DidViewOptions } from './ports';

/** STUB (foundation): D4 DID inventory and views. The DID builder replaces this file. */
export class DidInventory implements DidInventoryService {
  constructor(private readonly d: BizenlyDeps) {}

  async list(scope: BzScope, query: DidFiltersQuery): Promise<Page<BzDidView>> {
    return notImplemented('DID listing');
  }
  async listAvailable(scope: BzScope, query: DidFiltersQuery): Promise<Page<BzDidView>> {
    return notImplemented('available DID listing');
  }
  async listInvalid(scope: BzScope, query: DidFiltersQuery): Promise<Page<BzDidView>> {
    return notImplemented('invalid DID listing');
  }
  async listForWorkstation(scope: BzScope, workstationId: string, query: DidFiltersQuery): Promise<Page<BzDidView>> {
    return notImplemented('workstation DID listing');
  }
  async get(scope: BzScope, didId: string): Promise<BzDidView> {
    return notImplemented('DID read');
  }
  async history(scope: BzScope, didId: string, query: ListAgenciesQuery): Promise<Page<BzDidHistoryEntryView>> {
    return notImplemented('DID history');
  }
  async view(doc: BzDidDoc, opts: DidViewOptions): Promise<BzDidView> {
    return notImplemented('DID view');
  }
  async ownerUpdate(number: string, input: OwnerDidUpdateInput, actor: Actor, meta: RequestMeta): Promise<BzDidDoc> {
    return notImplemented('owner DID update');
  }
}
