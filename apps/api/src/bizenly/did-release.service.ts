import type { Tx } from '../database/mongo';
import { notImplemented, type BizenlyDeps } from './deps';
import type { DidReleaseJobDoc, ReleaseDidInput } from './model';
import type { BzScope, DidReleaseService, OperationAccepted, ReleaseRequest } from './ports';

/** STUB (foundation): D8 DID release workflow. The release builder replaces this file. */
export class DidRelease implements DidReleaseService {
  constructor(private readonly d: BizenlyDeps) {}

  async request(scope: BzScope, didId: string, input: ReleaseDidInput): Promise<OperationAccepted> {
    return notImplemented('DID release');
  }
  async start(input: ReleaseRequest, tx?: Tx): Promise<DidReleaseJobDoc> {
    return notImplemented('DID release');
  }
  async advance(jobId: string): Promise<DidReleaseJobDoc> {
    return notImplemented('DID release step');
  }
  async tick(): Promise<void> {
    // no jobs can exist until the release workflow is built
  }
  async get(jobId: string): Promise<DidReleaseJobDoc | null> {
    return this.d.store.col<DidReleaseJobDoc>('did_release_jobs').findOne({ _id: jobId });
  }
}
