import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { AppContext } from '../app-context';
import {
  ArchiveWorkstationInput,
  CreateWorkstationInput,
  DecommissionWorkstationInput,
  EntitlementsInput,
  ListAgenciesQuery,
  ListWorkstationsQuery,
  ReactivateWorkstationInput,
  ReleaseChannelsInput,
  SetChannelAllocationInput,
  SuspendWorkstationInput,
  UpdateWorkstationInput,
  UsageRangeQuery,
  WorkstationId,
} from '../bizenly/model';
import { ActivateInput, BizenlyAdmin, SipEndpointsQuery, VerifyWebhookInput, VoiceAccountsQuery } from '../bizenly/admin-views';
import { guarded } from '../public-api/views';
import { registerAdminSchema } from './admin-openapi';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

registerAdminSchema('PUT', '/bizenly/:appId/entitlements', { body: EntitlementsInput, summary: 'Set what the application may manage itself (step-up)' });
registerAdminSchema('POST', '/bizenly/:appId/setup/verify-webhook', { body: VerifyWebhookInput, summary: 'Send a signed webhook verification event and record evidence only when it is acknowledged' });
registerAdminSchema('POST', '/bizenly/:appId/setup/activate', { body: ActivateInput, summary: 'Activate the integration after the activation checks (step-up)' });
registerAdminSchema('POST', '/bizenly/:appId/workstations', { body: CreateWorkstationInput, summary: 'Provision a workstation (step-up)' });
registerAdminSchema('PATCH', '/bizenly/:appId/workstations/:workstationId', { body: UpdateWorkstationInput, summary: 'Update the Bizenly-owned fields of a workstation (optimistic concurrency)' });
registerAdminSchema('POST', '/bizenly/:appId/workstations/:workstationId/suspend', { body: SuspendWorkstationInput, summary: 'Suspend a workstation' });
registerAdminSchema('POST', '/bizenly/:appId/workstations/:workstationId/reactivate', { body: ReactivateWorkstationInput, summary: 'Reactivate a workstation (step-up)' });
registerAdminSchema('POST', '/bizenly/:appId/workstations/:workstationId/archive', { body: ArchiveWorkstationInput, summary: 'Archive a workstation' });
registerAdminSchema('POST', '/bizenly/:appId/workstations/:workstationId/decommission', { body: DecommissionWorkstationInput, summary: 'Decommission a workstation: asynchronous, releases DIDs and credentials (step-up)' });
registerAdminSchema('PUT', '/bizenly/:appId/workstations/:workstationId/channels', { body: SetChannelAllocationInput, summary: 'Set the whole channel allocation of a workstation' });
registerAdminSchema('POST', '/bizenly/:appId/channels/release', { body: ReleaseChannelsInput, summary: 'Remove the channel allocation of a workstation' });
registerAdminSchema('GET', '/bizenly/:appId/workstations', { query: ListWorkstationsQuery, summary: 'Workstations of the application' });
registerAdminSchema('GET', '/bizenly/:appId/agencies', { query: ListAgenciesQuery, summary: 'Agencies of the application' });
registerAdminSchema('GET', '/bizenly/:appId/voice-accounts', { query: VoiceAccountsQuery, summary: 'Voice accounts of the application, optionally of one workstation' });
registerAdminSchema('GET', '/bizenly/:appId/sip-endpoints', { query: SipEndpointsQuery, summary: 'SIP endpoints with their live registration state' });

/**
 * Owner admin API of the Bizenly integration, part 1: overview, setup wizard, entitlements, agencies, workstations,
 * voice accounts, channels, SIP endpoints, WhatsApp SIP and live calls (design D16, spec 4/5/30). Every route first checks
 * that `:appId` is an application of kind `bizenly`. Writes go through the same services as the public namespace with
 * the actor `owner`.
 */
@Controller('bizenly/:appId')
@UseGuards(OwnerSessionGuard)
export class BizenlyAdminController {
  private readonly h: BizenlyAdmin;

  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {
    this.h = new BizenlyAdmin(ctx);
  }

  private async open(appId: string, req: AppRequest) {
    const ownerId = req.ownerSession!.ownerId;
    const meta = metaOf(req);
    const app = await this.h.prepare(appId, ownerId, meta);
    return { app, ownerId, meta, scope: this.h.scope(app, ownerId, meta) };
  }

  private wsId(raw: string): string {
    const r = WorkstationId.safeParse(raw);
    if (!r.success) throw new ApiError(404, 'not_found', 'workstation not found');
    return r.data;
  }

  // ------------------------------------------------------------------ overview and setup

  @Get('overview')
  async overview(@Param('appId') appId: string, @Req() req: AppRequest) {
    const { app, scope } = await this.open(appId, req);
    return this.h.overview(app, scope);
  }

  @Get('setup')
  async setup(@Param('appId') appId: string, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return this.h.setup(app);
  }

  @Post('setup/verify-webhook')
  @HttpCode(200)
  async verifyWebhook(@Param('appId') appId: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { app, ownerId, meta } = await this.open(appId, req);
    const input = parseBody(VerifyWebhookInput, body);
    return guarded(() => this.h.verifyWebhook(app, ownerId, meta, input.webhookId));
  }

  @Post('setup/activate')
  @HttpCode(200)
  @RequireStepUp()
  async activate(@Param('appId') appId: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { app, ownerId, meta } = await this.open(appId, req);
    const input = parseBody(ActivateInput, body);
    return this.h.activate(app, ownerId, meta, input.acknowledgeIncomplete === true);
  }

  /** Protective: no step-up. */
  @Post('setup/suspend')
  @HttpCode(200)
  async suspend(@Param('appId') appId: string, @Req() req: AppRequest) {
    const { app, ownerId, meta } = await this.open(appId, req);
    return this.h.suspend(app, ownerId, meta);
  }

  // ------------------------------------------------------------------ entitlements

  @Get('entitlements')
  async entitlements(@Param('appId') appId: string, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return this.ctx.bz.entitlements.view(app._id);
  }

  @Put('entitlements')
  @RequireStepUp()
  async putEntitlements(@Param('appId') appId: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { app, ownerId, meta } = await this.open(appId, req);
    const input = parseBody(EntitlementsInput, body);
    return this.ctx.bz.entitlements.put(app._id, input, this.h.actor(ownerId), meta);
  }

  // ------------------------------------------------------------------ agencies and workstations

  @Get('agencies')
  async agencies(@Param('appId') appId: string, @Query() query: unknown, @Req() req: AppRequest) {
    const { scope } = await this.open(appId, req);
    return this.ctx.bz.workstations.listAgencies(scope, parseBody(ListAgenciesQuery, query));
  }

  @Get('workstations')
  async workstations(@Param('appId') appId: string, @Query() query: unknown, @Req() req: AppRequest) {
    const { scope } = await this.open(appId, req);
    return this.ctx.bz.workstations.list(scope, parseBody(ListWorkstationsQuery, query));
  }

  @Post('workstations')
  @RequireStepUp()
  async createWorkstation(@Param('appId') appId: string, @Body() body: unknown, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const { scope } = await this.open(appId, req);
    const out = await this.ctx.bz.workstations.create(scope, parseBody(CreateWorkstationInput, body));
    res.status(out.created ? 201 : 200);
    return out;
  }

  @Get('workstations/:workstationId')
  async workstation(@Param('appId') appId: string, @Param('workstationId') ws: string, @Req() req: AppRequest) {
    const { scope } = await this.open(appId, req);
    return this.ctx.bz.workstations.get(scope, this.wsId(ws));
  }

  @Get('workstations/:workstationId/detail')
  async workstationDetail(@Param('appId') appId: string, @Param('workstationId') ws: string, @Req() req: AppRequest) {
    const { app, scope } = await this.open(appId, req);
    return this.h.workstationDetail(app, scope, this.wsId(ws));
  }

  @Patch('workstations/:workstationId')
  async updateWorkstation(@Param('appId') appId: string, @Param('workstationId') ws: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { scope } = await this.open(appId, req);
    return this.ctx.bz.workstations.update(scope, this.wsId(ws), parseBody(UpdateWorkstationInput, body));
  }

  @Post('workstations/:workstationId/suspend')
  @HttpCode(200)
  async suspendWorkstation(@Param('appId') appId: string, @Param('workstationId') ws: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { scope } = await this.open(appId, req);
    return this.ctx.bz.workstations.suspend(scope, this.wsId(ws), parseBody(SuspendWorkstationInput, body));
  }

  @Post('workstations/:workstationId/reactivate')
  @HttpCode(200)
  @RequireStepUp()
  async reactivateWorkstation(@Param('appId') appId: string, @Param('workstationId') ws: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { scope } = await this.open(appId, req);
    return this.ctx.bz.workstations.reactivate(scope, this.wsId(ws), parseBody(ReactivateWorkstationInput, body));
  }

  @Post('workstations/:workstationId/archive')
  @HttpCode(200)
  async archiveWorkstation(@Param('appId') appId: string, @Param('workstationId') ws: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { scope } = await this.open(appId, req);
    return this.ctx.bz.workstations.archive(scope, this.wsId(ws), parseBody(ArchiveWorkstationInput, body));
  }

  @Post('workstations/:workstationId/decommission')
  @HttpCode(202)
  @RequireStepUp()
  async decommissionWorkstation(@Param('appId') appId: string, @Param('workstationId') ws: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { scope } = await this.open(appId, req);
    return this.ctx.bz.workstations.decommission(scope, this.wsId(ws), parseBody(DecommissionWorkstationInput, body));
  }

  @Get('workstations/:workstationId/resources')
  async workstationResources(@Param('appId') appId: string, @Param('workstationId') ws: string, @Req() req: AppRequest) {
    const { scope } = await this.open(appId, req);
    return this.ctx.bz.resources.workstation(scope, this.wsId(ws));
  }

  @Get('workstations/:workstationId/usage')
  async workstationUsage(@Param('appId') appId: string, @Param('workstationId') ws: string, @Query() query: unknown, @Req() req: AppRequest) {
    const { scope } = await this.open(appId, req);
    return this.ctx.bz.resources.usage(scope, this.wsId(ws), parseBody(UsageRangeQuery, query));
  }

  @Get('workstations/:workstationId/voice-accounts')
  async workstationVoiceAccounts(@Param('appId') appId: string, @Param('workstationId') ws: string, @Query() query: unknown, @Req() req: AppRequest) {
    const { app, scope } = await this.open(appId, req);
    const id = this.wsId(ws);
    await this.ctx.bz.access.workstationInScope(scope, id);
    return this.voiceAccounts(app._id, { ...(query as object), workstationId: id });
  }

  @Get('workstations/:workstationId/channels')
  async workstationChannels(@Param('appId') appId: string, @Param('workstationId') ws: string, @Req() req: AppRequest) {
    const { scope } = await this.open(appId, req);
    return this.ctx.bz.capacity.get(scope, this.wsId(ws));
  }

  @Put('workstations/:workstationId/channels')
  async putWorkstationChannels(@Param('appId') appId: string, @Param('workstationId') ws: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { scope } = await this.open(appId, req);
    return this.ctx.bz.capacity.put(scope, this.wsId(ws), parseBody(SetChannelAllocationInput, body));
  }

  // ------------------------------------------------------------------ voice accounts, SIP endpoints

  private async voiceAccounts(appId: string, query: unknown) {
    const q = parseBody(VoiceAccountsQuery, query);
    return guarded(() => this.ctx.tenancy.pageVoiceAccounts(appId, { limit: q.limit, ...(q.cursor ? { cursor: q.cursor } : {}), ...(q.workstationId ? { workstationId: q.workstationId } : {}), ...(q.state ? { state: q.state } : {}) }));
  }

  @Get('voice-accounts')
  async voiceAccountList(@Param('appId') appId: string, @Query() query: unknown, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return this.voiceAccounts(app._id, query);
  }

  @Get('sip-endpoints')
  async sipEndpoints(@Param('appId') appId: string, @Query() query: unknown, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return guarded(() => this.h.sipEndpoints(app, parseBody(SipEndpointsQuery, query)));
  }

  @Get('whatsapp-sip')
  async whatsapp(@Param('appId') appId: string, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return this.h.whatsappAccounts(app);
  }

  @Get('live-calls')
  async liveCalls(@Param('appId') appId: string, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return this.h.liveCalls(app);
  }

  // ------------------------------------------------------------------ channels

  @Get('channels')
  async channels(@Param('appId') appId: string, @Req() req: AppRequest) {
    const { app, scope } = await this.open(appId, req);
    return this.h.channelsOverview(app, scope);
  }

  @Post('channels/release')
  @HttpCode(200)
  async releaseChannels(@Param('appId') appId: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { scope } = await this.open(appId, req);
    return this.ctx.bz.capacity.release(scope, parseBody(ReleaseChannelsInput, body));
  }
}
