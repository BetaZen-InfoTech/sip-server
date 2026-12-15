import type { BzResourceCountsView, BzResourcesView, BzWorkstationResourcesView, BzWorkstationUsageView } from '../public-api/bizenly-int-contract';
import { notImplemented, type BizenlyDeps } from './deps';
import type { ResourcesQuery, UsageRangeQuery } from './model';
import type { BzScope, ResourceService } from './ports';

/** STUB (foundation): spec section 14 resource dashboards. The resources builder replaces this file. */
export class Resources implements ResourceService {
  constructor(private readonly d: BizenlyDeps) {}

  async application(scope: BzScope, query: ResourcesQuery): Promise<BzResourcesView> {
    return notImplemented('application resources');
  }
  async workstation(scope: BzScope, workstationId: string): Promise<BzWorkstationResourcesView> {
    return notImplemented('workstation resources');
  }
  async usage(scope: BzScope, workstationId: string, query: UsageRangeQuery): Promise<BzWorkstationUsageView> {
    return notImplemented('workstation usage');
  }
  async counts(appId: string, tenantIds: readonly string[] | null): Promise<BzResourceCountsView> {
    return notImplemented('resource counts');
  }
}
