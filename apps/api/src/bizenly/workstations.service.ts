import type { RequestMeta } from '../apps/application.service';
import type { Page } from '../apps/paging';
import type { BzAgencyView, BzWorkstationCreatedView, BzWorkstationView } from '../public-api/bizenly-int-contract';
import { notImplemented, type BizenlyDeps } from './deps';
import type {
  ArchiveWorkstationInput,
  CreateWorkstationInput,
  DecommissionWorkstationInput,
  ExternalWorkstationDoc,
  ListAgenciesQuery,
  ListWorkstationsQuery,
  ReactivateWorkstationInput,
  SuspendWorkstationInput,
  UpdateWorkstationInput,
} from './model';
import type { Actor, BzScope, OperationAccepted, WorkstationService } from './ports';

/** STUB (foundation): D2/D3/D12 workstation lifecycle. The workstation builder replaces this file. */
export class WorkstationsService implements WorkstationService {
  constructor(private readonly d: BizenlyDeps) {}

  async create(scope: BzScope, input: CreateWorkstationInput): Promise<BzWorkstationCreatedView> {
    return notImplemented('workstation provisioning');
  }
  async list(scope: BzScope, query: ListWorkstationsQuery): Promise<Page<BzWorkstationView>> {
    return notImplemented('workstation listing');
  }
  async get(scope: BzScope, workstationId: string): Promise<BzWorkstationView> {
    return notImplemented('workstation read');
  }
  async update(scope: BzScope, workstationId: string, input: UpdateWorkstationInput, raw?: unknown): Promise<BzWorkstationView> {
    return notImplemented('workstation update');
  }
  async suspend(scope: BzScope, workstationId: string, input: SuspendWorkstationInput): Promise<BzWorkstationView> {
    return notImplemented('workstation suspend');
  }
  async reactivate(scope: BzScope, workstationId: string, input: ReactivateWorkstationInput): Promise<BzWorkstationView> {
    return notImplemented('workstation reactivate');
  }
  async archive(scope: BzScope, workstationId: string, input: ArchiveWorkstationInput): Promise<BzWorkstationView> {
    return notImplemented('workstation archive');
  }
  async decommission(scope: BzScope, workstationId: string, input: DecommissionWorkstationInput): Promise<OperationAccepted> {
    return notImplemented('workstation decommission');
  }
  async tick(): Promise<void> {
    // nothing to resume until decommission exists
  }
  async listAgencies(scope: BzScope, query: ListAgenciesQuery): Promise<Page<BzAgencyView>> {
    return notImplemented('agency listing');
  }
  async syncFromMapping(appId: string, actor: Actor, meta: RequestMeta): Promise<{ added: number; updated: number }> {
    return notImplemented('workstation mapping sync');
  }
  view(doc: ExternalWorkstationDoc, agencyName: string | null): BzWorkstationView {
    return notImplemented('workstation view');
  }
}
