import { z } from 'zod';
import type { ErrorCode, RouteSpec } from './contract';

/**
 * /v1 billing routes (scope billing:read). Type-only import from contract.ts: contract.ts spreads
 * BILLING_ROUTES into ROUTES, so a runtime import here would be circular. Only the application's
 * own price-side charges and usage statements are exposed: no cost, margin or trunk data.
 */

const stamp = z.string().datetime({ offset: true });
const uuid = z.string().uuid();
const COMMON: ErrorCode[] = ['invalid_token', 'insufficient_scope', 'rate_limited'];

export const BillingSummaryQuery = z.object({ period: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/).optional(), currency: z.enum(['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD']).optional() });
export const StatementsQuery = z.object({ cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });
export const StatementIdParam = z.object({ id: uuid });

export const BillingSummaryModel = z
  .object({
    period: z.string(),
    currency: z.string(),
    lines: z.array(z.object({ kind: z.string(), direction: z.string().nullable(), quantity: z.number(), unit: z.string(), amountMicros: z.number().int(), amount: z.string() })),
    totalMicros: z.number().int(),
    total: z.string(),
    provisional: z.number().int().describe('Usage records of the period that are not final yet (their charges may still change).'),
    unrated: z.number().int().describe('Usage records of the period without a matching rate.'),
  })
  .meta({ id: 'BillingSummary', description: 'The application\'s own running charges for a month, from metered usage. Not a tax invoice.' });

export const StatementModel = z
  .object({
    id: uuid,
    number: z.string(),
    state: z.enum(['issued', 'void']),
    period: z.string(),
    currency: z.string(),
    lines: z.array(z.object({ kind: z.string(), description: z.string(), quantity: z.number(), unit: z.string(), amountMicros: z.number().int(), amount: z.string() })),
    subtotalMicros: z.number().int(),
    subtotal: z.string(),
    taxBps: z.number().int(),
    taxLabel: z.string(),
    taxMicros: z.number().int(),
    tax: z.string(),
    totalMicros: z.number().int(),
    total: z.string(),
    issuedAt: stamp,
    voidedAt: stamp.nullable(),
    disclaimer: z.string(),
  })
  .meta({ id: 'UsageStatement', description: 'A usage statement issued by the owner for one closed month. It is not a tax invoice.' });

export const BILLING_ROUTES: readonly RouteSpec[] = [
  {
    operationId: 'billingSummary',
    method: 'get',
    path: 'billing/summary',
    scope: 'billing:read',
    summary: 'Running charges for a month',
    description: 'Defaults to the current UTC month. Amounts are integer micro-units (1e-6 of the currency unit) plus a formatted string.',
    tag: 'Billing',
    query: BillingSummaryQuery,
    response: { status: 200, schema: BillingSummaryModel },
    errors: [...COMMON, 'validation_failed'],
    idempotent: false,
  },
  {
    operationId: 'listStatements',
    method: 'get',
    path: 'billing/statements',
    scope: 'billing:read',
    summary: 'List usage statements',
    tag: 'Billing',
    query: StatementsQuery,
    response: { status: 200, schema: z.object({ items: z.array(StatementModel), nextCursor: z.string().nullable() }) },
    errors: [...COMMON, 'validation_failed'],
    idempotent: false,
  },
  {
    operationId: 'getStatement',
    method: 'get',
    path: 'billing/statements/:id',
    scope: 'billing:read',
    summary: 'Get one usage statement',
    tag: 'Billing',
    params: StatementIdParam,
    response: { status: 200, schema: StatementModel },
    errors: [...COMMON, 'not_found'],
    idempotent: false,
  },
];
