import type { RequestMeta } from '../apps/application.service';
import type { BzDidView, BzHealthCheckView } from '../public-api/bizenly-int-contract';
import { notImplemented, type BizenlyDeps } from './deps';
import type { BzDidDoc, DidHealthCheckDoc, HealthCheckSource, ProviderStatus, ReplaceDidInput } from './model';
import type { Actor, BzScope, DidHealthService, OperationAccepted } from './ports';

/** STUB (foundation): D10 DID health, verification and replacement. The health builder replaces this file. */
export class DidHealthChecks implements DidHealthService {
  constructor(private readonly d: BizenlyDeps) {}

  async verify(scope: BzScope, didId: string): Promise<BzHealthCheckView> {
    return notImplemented('DID verification');
  }
  async evaluate(number: string, source: HealthCheckSource, appId?: string | null): Promise<DidHealthCheckDoc> {
    return notImplemented('DID health evaluation');
  }
  async tick(): Promise<void> {
    // health evaluation not built yet
  }
  async recommend(scope: BzScope, didId: string): Promise<{ items: BzDidView[] }> {
    return notImplemented('DID replacement candidates');
  }
  async replace(scope: BzScope, didId: string, input: ReplaceDidInput): Promise<OperationAccepted> {
    return notImplemented('DID replacement');
  }
  async ownerSetProviderStatus(number: string, status: ProviderStatus, actor: Actor, meta: RequestMeta, reason?: string | null): Promise<BzDidDoc> {
    return notImplemented('DID provider status');
  }
}
