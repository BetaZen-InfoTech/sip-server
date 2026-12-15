import type { BzCapabilitiesView, BzHealthView } from '../public-api/bizenly-int-contract';
import { notImplemented, type BizenlyDeps } from './deps';
import type { IntegrationStateDoc } from './model';
import type { ActivationCheck, BootstrapEvidence, BzScope, IntegrationService } from './ports';

/** STUB (foundation): capabilities, health, bootstrap evidence, activation checks. The integration builder replaces this file. */
export class Integration implements IntegrationService {
  constructor(private readonly d: BizenlyDeps) {}

  async capabilities(scope: BzScope, tokenScopes: readonly string[]): Promise<BzCapabilitiesView> {
    return notImplemented('capabilities');
  }
  async health(scope: BzScope): Promise<BzHealthView> {
    return notImplemented('integration health');
  }
  async bootstrapState(appId: string): Promise<IntegrationStateDoc | null> {
    return this.d.store.col<IntegrationStateDoc>('integration_state').findOne({ _id: appId });
  }
  async recordEvidence(appId: string, kind: BootstrapEvidence, detail?: { endpointId?: string }): Promise<void> {
    return notImplemented('bootstrap evidence');
  }
  async activationChecks(appId: string): Promise<ActivationCheck[]> {
    return notImplemented('activation checks');
  }
}
