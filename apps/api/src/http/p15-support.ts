import { JobError, type JobDoc } from '../jobs/job.service';
import { ServerError } from '../server/errors';
import { ApiError } from './http-support';

/** Maps the Phase 15 domain errors and job errors to the API error envelope; everything else passes through. */
export async function p15Guard<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    if (err instanceof ServerError) throw new ApiError(err.status, err.code, err.message, err.extra);
    if (err instanceof JobError) throw new ApiError(err.code === 'busy' ? 409 : 422, err.code, err.message);
    throw err;
  }
}

export function p15JobView(j: Omit<JobDoc, 'output'> & { output?: JobDoc['output'] }) {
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
