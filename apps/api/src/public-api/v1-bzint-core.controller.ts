import { Controller, Inject, UseGuards, UseInterceptors } from '@nestjs/common';
import type { AppContext } from '../app-context';
import { APP_CONTEXT } from '../http/tokens';
import { AppTokenGuard } from './guard';
import { IdempotencyInterceptor } from './idempotency';

/**
 * 0.9.0 `/v1/integrations/bizenly/*` (design.md D1): capabilities, health, resources, entitlements, agencies, workstations, sync, operations and webhooks.
 * Registry: public-api/bizenly-int-contract.ts (BIZENLY_INT_ROUTES). Every handler: `@Route('<operationId>')`, then
 * `const scope = this.ctx.bz.access.scope(req)` (kind bizenly + integration version), body/query through `parseWith`,
 * resources named by the caller only through `this.ctx.bz.access.*InScope(scope, …)`, then the service in `this.ctx.bz`.
 */
@Controller()
@UseGuards(AppTokenGuard)
@UseInterceptors(IdempotencyInterceptor)
export class V1BzIntCoreController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}
}
