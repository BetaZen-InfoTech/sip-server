import { Body, Controller, Get, Inject, Param, Post, Query, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { APP_CONTEXT } from '../http/tokens';
import { AssignDidInput, BulkAssignDidsInput, DidFiltersQuery, ListAgenciesQuery, UsageRangeQuery, ReleaseDidInput, ReplaceDidInput, ReserveDidInput, TransferDidInput, VerifyDidInput } from '../bizenly/model';
import { AppTokenGuard, Route, type PublicRequest } from './guard';
import { IdempotencyInterceptor } from './idempotency';
import { guarded, parseWith, uuidParam } from './views';

const EmptyBody = z.object({}).strict();

/**
 * 0.9.0 `/v1/integrations/bizenly/*` (design.md D1): DIDs (dids/*).
 * Registry: public-api/bizenly-int-contract.ts (BIZENLY_INT_ROUTES). Every handler: `@Route('<operationId>')`, then
 * `const scope = this.ctx.bz.access.scope(req)` (kind bizenly + integration version), body/query through `parseWith`,
 * resources named by the caller only through `this.ctx.bz.access.*InScope(scope, …)`, then the service in `this.ctx.bz`.
 *
 * Declaration order matters: the literal paths (`dids/available`, `dids/invalid`, `dids/reserve`, `dids/assign`,
 * `dids/bulk-assign`, `dids/reservations/:id/cancel`) come before `dids/:id`.
 */
@Controller()
@UseGuards(AppTokenGuard)
@UseInterceptors(IdempotencyInterceptor)
export class V1BzIntDidsController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get bz() {
    return this.ctx.bz;
  }

  // ------------------------------------------------------------ reads

  @Get('integrations/bizenly/dids')
  @Route('bzListDids')
  async list(@Req() req: PublicRequest, @Query() query: unknown) {
    const scope = this.bz.access.scope(req);
    const q = parseWith(DidFiltersQuery, query);
    return guarded(() => this.bz.didInventory.list(scope, q));
  }

  @Get('integrations/bizenly/dids/available')
  @Route('bzListAvailableDids')
  async available(@Req() req: PublicRequest, @Query() query: unknown) {
    const scope = this.bz.access.scope(req);
    const q = parseWith(DidFiltersQuery, query);
    return guarded(() => this.bz.didInventory.listAvailable(scope, q));
  }

  @Get('integrations/bizenly/dids/invalid')
  @Route('bzListInvalidDids')
  async invalid(@Req() req: PublicRequest, @Query() query: unknown) {
    const scope = this.bz.access.scope(req);
    const q = parseWith(DidFiltersQuery, query);
    return guarded(() => this.bz.didInventory.listInvalid(scope, q));
  }

  @Get('integrations/bizenly/dids/:id')
  @Route('bzGetDid')
  async get(@Req() req: PublicRequest, @Param('id') id: string) {
    const scope = this.bz.access.scope(req);
    // The service resolves the DID with the pool-visibility rule (an available DID may be read before it is assigned).
    return guarded(() => this.bz.didInventory.get(scope, id));
  }

  @Get('integrations/bizenly/dids/:id/history')
  @Route('bzGetDidHistory')
  async history(@Req() req: PublicRequest, @Param('id') id: string, @Query() query: unknown) {
    const scope = this.bz.access.scope(req);
    // No didInScope pre-check: DidInventory.history() resolves the DID itself and also serves a DID this application released.
    const q = parseWith(ListAgenciesQuery, query);
    return guarded(() => this.bz.didInventory.history(scope, id, q));
  }

  @Get('integrations/bizenly/dids/:id/usage')
  @Route('bzGetDidUsage')
  async usage(@Req() req: PublicRequest, @Param('id') id: string, @Query() query: unknown) {
    const scope = this.bz.access.scope(req);
    await this.bz.access.didInScope(scope, id);
    return guarded(() => this.bz.didInventory.usage(scope, id, parseWith(UsageRangeQuery, query)));
  }

  @Get('integrations/bizenly/dids/:id/replacement-candidates')
  @Route('bzGetDidReplacementCandidates')
  async candidates(@Req() req: PublicRequest, @Param('id') id: string) {
    const scope = this.bz.access.scope(req);
    await this.bz.access.didInScope(scope, id);
    return guarded(() => this.bz.didHealth.recommend(scope, id));
  }

  // ------------------------------------------------------------ writes

  @Post('integrations/bizenly/dids/reserve')
  @Route('bzReserveDid')
  async reserve(@Req() req: PublicRequest, @Body() body: unknown) {
    const scope = this.bz.access.scope(req);
    const input = parseWith(ReserveDidInput, body);
    if (input.workstationId !== undefined) await this.bz.access.workstationInScope(scope, input.workstationId);
    return guarded(() => this.bz.didLifecycle.reserve(scope, input));
  }

  @Post('integrations/bizenly/dids/reservations/:id/cancel')
  @Route('bzCancelDidReservation')
  async cancelReservation(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = this.bz.access.scope(req);
    parseWith(EmptyBody, body);
    return guarded(() => this.bz.didLifecycle.cancelReservation(scope, uuidParam(id)));
  }

  @Post('integrations/bizenly/dids/assign')
  @Route('bzAssignDid')
  async assign(@Req() req: PublicRequest, @Body() body: unknown) {
    const scope = this.bz.access.scope(req);
    const input = parseWith(AssignDidInput, body);
    await this.bz.access.workstationInScope(scope, input.workstationId);
    return guarded(() => this.bz.didLifecycle.assign(scope, input));
  }

  @Post('integrations/bizenly/dids/bulk-assign')
  @Route('bzBulkAssignDids')
  async bulkAssign(@Req() req: PublicRequest, @Body() body: unknown) {
    const scope = this.bz.access.scope(req);
    const input = parseWith(BulkAssignDidsInput, body);
    await this.bz.access.workstationInScope(scope, input.workstationId);
    return guarded(() => this.bz.didLifecycle.bulkAssign(scope, input));
  }

  @Post('integrations/bizenly/dids/:id/release')
  @Route('bzReleaseDid')
  async release(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = this.bz.access.scope(req);
    await this.bz.access.didInScope(scope, id);
    const input = parseWith(ReleaseDidInput, body);
    return guarded(() => this.bz.didRelease.request(scope, id, input));
  }

  @Post('integrations/bizenly/dids/:id/transfer')
  @Route('bzTransferDid')
  async transfer(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = this.bz.access.scope(req);
    await this.bz.access.didInScope(scope, id);
    const input = parseWith(TransferDidInput, body);
    await this.bz.access.workstationInScope(scope, input.toWorkstationId);
    return guarded(() => this.bz.didLifecycle.transfer(scope, id, input));
  }

  @Post('integrations/bizenly/dids/:id/replace')
  @Route('bzReplaceDid')
  async replace(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = this.bz.access.scope(req);
    await this.bz.access.didInScope(scope, id);
    const input = parseWith(ReplaceDidInput, body);
    return guarded(() => this.bz.didHealth.replace(scope, id, input));
  }

  @Post('integrations/bizenly/dids/:id/verify')
  @Route('bzVerifyDid')
  async verify(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = this.bz.access.scope(req);
    await this.bz.access.didInScope(scope, id);
    parseWith(VerifyDidInput, body);
    return guarded(() => this.bz.didHealth.verify(scope, id));
  }
}
