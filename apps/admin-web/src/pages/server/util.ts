import { ApiFailure } from '../../api';

export function errCode(e: unknown): string | null {
  return e instanceof ApiFailure ? e.code : null;
}
