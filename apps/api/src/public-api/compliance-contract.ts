import { z } from 'zod';
import type { ErrorCode, RouteSpec } from './contract';

/**
 * /v1 compliance routes (scope compliance:write). Type-only import from contract.ts: contract.ts
 * spreads COMPLIANCE_ROUTES into ROUTES, so a runtime import here would be circular.
 * Applications can add numbers to the do-not-call list and look one up; only the owner can remove entries.
 */

const stamp = z.string().datetime({ offset: true });
const COMMON: ErrorCode[] = ['invalid_token', 'insufficient_scope', 'rate_limited'];
/** Scope added to the catalog by the integrator (`apps/catalog.ts`): "Add numbers to the opt-out (do-not-call) list". */
const SCOPE = 'compliance:write' as const;

export const OptOutBody = z.object({
  number: z.string().min(3).max(32).describe('E.164 number, for example +919876543210.'),
  scope: z.enum(['automated', 'all']).default('automated').describe('automated: no calls started by applications. all: no calls at all, also from the panel.'),
  reason: z.string().max(200).optional(),
});
export const OptOutParams = z.object({ number: z.string().min(3).max(32).describe('E.164 number; URL-encode the plus sign as %2B.') });

export const OptOutEntryModel = z
  .object({ number: z.string(), scope: z.enum(['automated', 'all']), createdAt: stamp })
  .meta({ id: 'OptOutEntry', description: 'A number on the opt-out list.' });
export const OptOutLookupModel = z
  .object({ number: z.string(), optedOut: z.boolean(), scope: z.enum(['automated', 'all']).nullable() })
  .meta({ id: 'OptOutLookup', description: 'Whether calls to the number from applications are refused.' });

export const COMPLIANCE_ROUTES: readonly RouteSpec[] = [
  {
    operationId: 'addOptOut',
    method: 'post',
    path: 'compliance/opt-outs',
    scope: SCOPE,
    summary: 'Add a number to the opt-out list',
    description: 'Returns 201 when the entry was created and 200 with the existing entry when the number is already listed (the call is naturally idempotent). Calls from applications to a listed number are refused with `destination_opted_out`.',
    tag: 'Compliance',
    body: OptOutBody,
    response: { status: 201, schema: OptOutEntryModel },
    errors: [...COMMON, 'validation_failed'],
    idempotent: false,
  },
  {
    operationId: 'getOptOut',
    method: 'get',
    path: 'compliance/opt-outs/:number',
    scope: SCOPE,
    summary: 'Check a number against the opt-out list',
    tag: 'Compliance',
    params: OptOutParams,
    response: { status: 200, schema: OptOutLookupModel },
    errors: [...COMMON, 'validation_failed'],
    idempotent: false,
  },
];
