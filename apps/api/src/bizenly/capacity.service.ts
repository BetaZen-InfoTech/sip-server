import type { BzChannelsUsageView, BzWorkstationChannelsView } from '../public-api/bizenly-int-contract';
import { notImplemented, type BizenlyDeps } from './deps';
import type { AllocateChannelsInput, ChannelReservationKind, ReleaseChannelsInput, SetChannelAllocationInput } from './model';
import type { AdmitInput, AdmitResult, BzScope, CapacityGate, CapacityService } from './ports';

/** STUB (foundation): D7 channel allocations. The capacity builder replaces this file. */
export class Capacity implements CapacityService {
  constructor(private readonly d: BizenlyDeps) {}

  async get(scope: BzScope, workstationId: string): Promise<BzWorkstationChannelsView> {
    return notImplemented('channel allocation read');
  }
  async put(scope: BzScope, workstationId: string, input: SetChannelAllocationInput): Promise<BzWorkstationChannelsView> {
    return notImplemented('channel allocation');
  }
  async allocate(scope: BzScope, input: AllocateChannelsInput): Promise<BzWorkstationChannelsView> {
    return notImplemented('channel allocation');
  }
  async release(scope: BzScope, input: ReleaseChannelsInput): Promise<BzWorkstationChannelsView> {
    return notImplemented('channel release');
  }
  async usage(scope: BzScope): Promise<BzChannelsUsageView> {
    return notImplemented('channel usage');
  }
}

/**
 * STUB (foundation): D7 live admission. Until the capacity builder replaces it, the gate is NOT attached to the runtime
 * (createBizenlyIntegration does not call setCapacityGate), so existing call behaviour is unchanged.
 */
export class CapacityGateImpl implements CapacityGate {
  constructor(private readonly d: BizenlyDeps) {}

  async admit(input: AdmitInput): Promise<AdmitResult> {
    return notImplemented('capacity admission');
  }
  async release(sessionId: string): Promise<void> {
    return notImplemented('capacity release');
  }
  async admitAi(input: { id: string; kind: Exclude<ChannelReservationKind, 'call'>; appId: string | null; tenantId: string | null }): Promise<AdmitResult> {
    return notImplemented('AI session admission');
  }
  async releaseAi(id: string, kind: Exclude<ChannelReservationKind, 'call'>): Promise<void> {
    return notImplemented('AI session release');
  }
  async tick(): Promise<void> {
    // nothing to reconcile until admission exists
  }
}
