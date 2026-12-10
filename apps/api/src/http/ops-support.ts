import { z } from 'zod';
import type { JobDoc } from '../jobs/job.service';
import { OpsError } from '../ops/model';
import { ApiError } from './http-support';

/** Domain errors to the API envelope; everything else (including zod errors) passes through. */
export async function opsGuard<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    if (err instanceof OpsError) throw new ApiError(err.status, err.code, err.message, err.extra);
    throw err;
  }
}

export const PageQuery = z.object({ cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).default(25) });

export function jobOut(j: Omit<JobDoc, 'output'> & { output?: JobDoc['output'] }) {
  return {
    id: j._id,
    op: j.op,
    params: j.params,
    status: j.status,
    requestedBy: j.requested_by,
    createdAt: j.created_at.toISOString(),
    startedAt: j.started_at ? j.started_at.toISOString() : null,
    finishedAt: j.finished_at ? j.finished_at.toISOString() : null,
    exitCode: j.exit_code ?? null,
    error: j.error ?? null,
  };
}
