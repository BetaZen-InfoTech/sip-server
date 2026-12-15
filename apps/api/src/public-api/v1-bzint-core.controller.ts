import { Body, Controller, Get, Inject, Param, Patch, Post, Query, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import type { AppContext } from '../app-context';
import { UsageReportQuery } from '../bizenly/resources-usage';
import { WebhookSelfService } from '../bizenly/webhook-selfservice';
import { ApiError } from '../http/http-support';
import { APP_CONTEXT } from '../http/tokens';
import {
  controllerOwnedFields,
  ArchiveWorkstationInput,
  CreateWebhookInput,
  CreateWorkstationInput,
  DecommissionWorkstationInput,
  DidFiltersQuery,
  ListAgenciesQuery,
  ListDeliveriesQuery,
  ListOperationsQuery,
  ListWorkstationsQuery,
  RedeliverWebhookInput,
  ReactivateWorkstationInput,
  ResourcesQuery,
  ResyncInput,
  SetChannelAllocationInput,
  SuspendWorkstationInput,
  SyncChangesQuery,
  SyncSnapshotQuery,
  UpdateWorkstationInput,
  UsageRangeQuery,
} from '../bizenly/model';
import { AppTokenGuard, Route, type PublicRequest } from './guard';
import { IdempotencyInterceptor } from './idempotency';
import { guarded, parseWith, uuidParam } from './views';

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
  private readonly hooks: WebhookSelfService;

  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {
    this.hooks = new WebhookSelfService({
      webhooks: ctx.webhooks,
      events: ctx.events.admin,
      store: ctx.store,
      audit: ctx.audit,
      entitlements: ctx.bz.entitlements,
      integration: ctx.bz.integration,
      now: ctx.now,
    });
  }

  // ------------------------------------------------------------ capabilities, health, resources, entitlements, agencies

  @Get('integrations/bizenly/capabilities')
  @Route('bzGetCapabilities')
  async capabilities(@Req() req: PublicRequest) {
    const scope = this.ctx.bz.access.scope(req);
    return guarded(() => this.ctx.bz.integration.capabilities(scope, req.application!.scopes));
  }

  @Get('integrations/bizenly/health')
  @Route('bzGetHealth')
  async health(@Req() req: PublicRequest) {
    const scope = this.ctx.bz.access.scope(req);
    return guarded(() => this.ctx.bz.integration.health(scope));
  }

  @Get('integrations/bizenly/resources')
  @Route('bzGetResources')
  async resources(@Req() req: PublicRequest, @Query() query: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    const q = parseWith(ResourcesQuery, query);
    return guarded(() => this.ctx.bz.resources.application(scope, q));
  }

  @Get('integrations/bizenly/entitlements')
  @Route('bzGetEntitlements')
  async entitlements(@Req() req: PublicRequest) {
    const scope = this.ctx.bz.access.scope(req);
    return guarded(() => this.ctx.bz.entitlements.view(scope.appId));
  }

  @Get('integrations/bizenly/agencies')
  @Route('bzListAgencies')
  async agencies(@Req() req: PublicRequest, @Query() query: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    const q = parseWith(ListAgenciesQuery, query);
    return guarded(() => this.ctx.bz.workstations.listAgencies(scope, q));
  }

  // ------------------------------------------------------------ workstations

  @Post('integrations/bizenly/workstations')
  @Route('bzCreateWorkstation')
  async createWorkstation(@Req() req: PublicRequest, @Body() body: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    const input = parseWith(CreateWorkstationInput, body);
    return guarded(() => this.ctx.bz.workstations.create(scope, input));
  }

  @Get('integrations/bizenly/workstations')
  @Route('bzListWorkstations')
  async listWorkstations(@Req() req: PublicRequest, @Query() query: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    const q = parseWith(ListWorkstationsQuery, query);
    return guarded(() => this.ctx.bz.workstations.list(scope, q));
  }

  @Get('integrations/bizenly/workstations/:id')
  @Route('bzGetWorkstation')
  async getWorkstation(@Req() req: PublicRequest, @Param('id') id: string) {
    const scope = this.ctx.bz.access.scope(req);
    await this.ctx.bz.access.workstationInScope(scope, id);
    return guarded(() => this.ctx.bz.workstations.get(scope, id));
  }

  @Patch('integrations/bizenly/workstations/:id')
  @Route('bzUpdateWorkstation')
  async updateWorkstation(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    await this.ctx.bz.access.workstationInScope(scope, id);
    const bad = controllerOwnedFields(body);
    if (bad.length) throw new ApiError(422, 'field_not_writable', `these fields are owned by the controller and cannot be written: ${bad.join(', ')}`, { fields: bad });
    const input = parseWith(UpdateWorkstationInput, body);
    return guarded(() => this.ctx.bz.workstations.update(scope, id, input, body));
  }

  @Post('integrations/bizenly/workstations/:id/suspend')
  @Route('bzSuspendWorkstation')
  async suspend(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    await this.ctx.bz.access.workstationInScope(scope, id);
    const input = parseWith(SuspendWorkstationInput, body);
    return guarded(() => this.ctx.bz.workstations.suspend(scope, id, input));
  }

  @Post('integrations/bizenly/workstations/:id/reactivate')
  @Route('bzReactivateWorkstation')
  async reactivate(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    await this.ctx.bz.access.workstationInScope(scope, id);
    const input = parseWith(ReactivateWorkstationInput, body);
    return guarded(() => this.ctx.bz.workstations.reactivate(scope, id, input));
  }

  @Post('integrations/bizenly/workstations/:id/archive')
  @Route('bzArchiveWorkstation')
  async archive(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    await this.ctx.bz.access.workstationInScope(scope, id);
    const input = parseWith(ArchiveWorkstationInput, body);
    return guarded(() => this.ctx.bz.workstations.archive(scope, id, input));
  }

  @Post('integrations/bizenly/workstations/:id/decommission')
  @Route('bzDecommissionWorkstation')
  async decommission(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    await this.ctx.bz.access.workstationInScope(scope, id);
    const input = parseWith(DecommissionWorkstationInput, body);
    return guarded(() => this.ctx.bz.workstations.decommission(scope, id, input));
  }

  @Get('integrations/bizenly/workstations/:id/resources')
  @Route('bzGetWorkstationResources')
  async workstationResources(@Req() req: PublicRequest, @Param('id') id: string) {
    const scope = this.ctx.bz.access.scope(req);
    await this.ctx.bz.access.workstationInScope(scope, id);
    return guarded(() => this.ctx.bz.resources.workstation(scope, id));
  }

  @Get('integrations/bizenly/workstations/:id/usage')
  @Route('bzGetWorkstationUsage')
  async workstationUsage(@Req() req: PublicRequest, @Param('id') id: string, @Query() query: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    await this.ctx.bz.access.workstationInScope(scope, id);
    const q = parseWith(UsageRangeQuery, query);
    return guarded(() => this.ctx.bz.resources.usage(scope, id, q));
  }

  @Get('integrations/bizenly/usage')
  @Route('bzGetUsageReport')
  async usageReport(@Req() req: PublicRequest, @Query() query: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    const q = parseWith(UsageReportQuery, query);
    return guarded(() => this.ctx.bz.resources.usageReport(scope, q));
  }

  @Get('integrations/bizenly/workstations/:id/dids')
  @Route('bzListWorkstationDids')
  async workstationDids(@Req() req: PublicRequest, @Param('id') id: string, @Query() query: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    await this.ctx.bz.access.workstationInScope(scope, id);
    const q = parseWith(DidFiltersQuery, query);
    return guarded(() => this.ctx.bz.didInventory.listForWorkstation(scope, id, q));
  }

  @Get('integrations/bizenly/workstations/:id/channels')
  @Route('bzGetWorkstationChannels')
  async workstationChannels(@Req() req: PublicRequest, @Param('id') id: string) {
    const scope = this.ctx.bz.access.scope(req);
    await this.ctx.bz.access.workstationInScope(scope, id);
    return guarded(() => this.ctx.bz.capacity.get(scope, id));
  }

  @Patch('integrations/bizenly/workstations/:id/channels')
  @Route('bzSetWorkstationChannels')
  async setWorkstationChannels(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    await this.ctx.bz.access.workstationInScope(scope, id);
    const input = parseWith(SetChannelAllocationInput, body);
    return guarded(() => this.ctx.bz.capacity.put(scope, id, input));
  }

  // ------------------------------------------------------------ sync and operations

  @Get('integrations/bizenly/sync/snapshot')
  @Route('bzSyncSnapshot')
  async snapshot(@Req() req: PublicRequest, @Query() query: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    const q = parseWith(SyncSnapshotQuery, query);
    return guarded(() => this.ctx.bz.sync.snapshot(scope, q));
  }

  @Get('integrations/bizenly/sync/changes')
  @Route('bzSyncChanges')
  async changes(@Req() req: PublicRequest, @Query() query: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    const q = parseWith(SyncChangesQuery, query);
    return guarded(() => this.ctx.bz.sync.changes(scope, q));
  }

  @Get('integrations/bizenly/sync/status')
  @Route('bzSyncStatus')
  async syncStatus(@Req() req: PublicRequest) {
    const scope = this.ctx.bz.access.scope(req);
    return guarded(() => this.ctx.bz.sync.status(scope));
  }

  @Post('integrations/bizenly/sync/resync')
  @Route('bzSyncResync')
  async resync(@Req() req: PublicRequest, @Body() body: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    const input = parseWith(ResyncInput, body);
    return guarded(() => this.ctx.bz.sync.resync(scope, input));
  }

  @Get('integrations/bizenly/operations')
  @Route('bzListOperations')
  async operations(@Req() req: PublicRequest, @Query() query: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    const q = parseWith(ListOperationsQuery, query);
    return guarded(() => this.ctx.bz.operations.list(scope, q));
  }

  @Get('integrations/bizenly/operations/:id')
  @Route('bzGetOperation')
  async operation(@Req() req: PublicRequest, @Param('id') id: string) {
    const scope = this.ctx.bz.access.scope(req);
    const doc = await this.ctx.bz.access.operationInScope(scope, id);
    return this.ctx.bz.operations.view(doc);
  }

  // ------------------------------------------------------------ webhooks (self-service, D13)

  @Post('integrations/bizenly/webhooks')
  @Route('bzCreateWebhook')
  async createWebhook(@Req() req: PublicRequest, @Body() body: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    const input = parseWith(CreateWebhookInput, body);
    return guarded(() => this.hooks.create(scope, input));
  }

  @Get('integrations/bizenly/webhooks')
  @Route('bzListWebhooks')
  async listWebhooks(@Req() req: PublicRequest) {
    const scope = this.ctx.bz.access.scope(req);
    return guarded(() => this.hooks.list(scope));
  }

  @Post('integrations/bizenly/webhooks/:id/test')
  @Route('bzTestWebhook')
  async testWebhook(@Req() req: PublicRequest, @Param('id') id: string) {
    const scope = this.ctx.bz.access.scope(req);
    return guarded(() => this.hooks.test(scope, uuidParam(id)));
  }

  @Get('integrations/bizenly/webhooks/:id/deliveries')
  @Route('bzListWebhookDeliveries')
  async webhookDeliveries(@Req() req: PublicRequest, @Param('id') id: string, @Query() query: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    const q = parseWith(ListDeliveriesQuery, query);
    return guarded(() => this.hooks.deliveries(scope, uuidParam(id), q));
  }

  @Post('integrations/bizenly/webhooks/:id/redeliver')
  @Route('bzRedeliverWebhook')
  async redeliverWebhook(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = this.ctx.bz.access.scope(req);
    const input = parseWith(RedeliverWebhookInput, body);
    return guarded(() => this.hooks.redeliver(scope, uuidParam(id), input));
  }

  @Post('integrations/bizenly/webhooks/:id/disable')
  @Route('bzDisableWebhook')
  async disableWebhook(@Req() req: PublicRequest, @Param('id') id: string) {
    const scope = this.ctx.bz.access.scope(req);
    return guarded(() => this.hooks.disable(scope, uuidParam(id)));
  }
}
