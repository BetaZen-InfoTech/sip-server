import type { z } from 'zod';
import { PolicyError } from '../apps/policy.service';
import { TenancyError } from '../apps/tenancy.service';
import { UsageError } from '../apps/usage.service';
import { RtcError } from '../rtc/contracts';
import { ApiError } from '../http/http-support';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An id in a URL that is not a UUID cannot exist: answer like any other unknown id. */
export function uuidParam(id: string): string {
  if (!UUID.test(id)) throw new ApiError(404, 'not_found', 'not found');
  return id;
}

/** Domain refusals → the standard error envelope. Anything else is rethrown untouched. */
export function toApiError(err: unknown): never {
  if (err instanceof TenancyError) throw new ApiError(err.status, err.code, err.message, err.extra);
  if (err instanceof PolicyError) throw new ApiError(err.code === 'not_found' ? 404 : 422, err.code === 'not_found' ? 'not_found' : 'validation_failed', err.message, err.fields.length ? { fields: err.fields } : {});
  if (err instanceof RtcError) throw new ApiError(err.status, err.code, err.message, err.extra);
  if (err instanceof UsageError) throw new ApiError(422, 'validation_failed', err.message);
  throw err;
}

export function parseWith<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  return schema.parse(data ?? {});
}

/** Wraps a handler body so domain errors become API errors. */
export async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    return toApiError(err);
  }
}
