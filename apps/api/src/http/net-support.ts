import { z } from 'zod';
import type { AppContext } from '../app-context';
import { JobError } from '../jobs/job.service';
import { NetError, type NetActor } from '../network/contracts';
import { ApiError, metaOf, type AppRequest } from './http-support';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Domain errors to the API envelope; zod errors pass through to the exception filter (422). */
export async function netGuard<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    if (err instanceof NetError) throw new ApiError(err.status, err.code, err.message, err.extra);
    if (err instanceof JobError) {
      if (err.code === 'busy') throw new ApiError(409, 'busy', err.message);
      throw new ApiError(422, 'validation_failed', err.message);
    }
    throw err;
  }
}

export function netActor(req: AppRequest): NetActor {
  return { id: req.ownerSession!.ownerId, meta: metaOf(req), ip: req.ip ?? null };
}

/** Conditional step-up (e.g. downloads that carry a secret). */
export function requireFreshStepUp(ctx: AppContext, req: AppRequest): void {
  if (!req.ownerSession || !ctx.auth.isStepUpFresh(req.ownerSession)) throw new ApiError(403, 'step_up_required', 'confirm your identity again to continue');
}

export function uuidParam(id: string): string {
  if (!UUID.test(id)) throw new ApiError(404, 'not_found', 'not found');
  return id;
}

export const ZUuid = z.string().regex(UUID);
