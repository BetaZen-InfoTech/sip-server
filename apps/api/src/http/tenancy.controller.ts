import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { AppError, type ApplicationDoc } from '../apps/application.service';
import { policyView } from '../apps/policy.service';
import { buildOpenApi } from '../public-api/openapi';
import { guarded } from '../public-api/views';
import { ApiError, metaOf, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROVISIONING = z.object({ autoApply: z.boolean() }).strict();
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function uuid(v: string, what: string): string {
  if (!UUID.test(v)) throw new ApiError(404, 'not_found', `${what} not found`);
  return v;
}

/**
 * Owner panel routes for the application integration (blueprint §16): tenants, voice accounts,
 * number allocation, quotas, usage and the API reference. Everything is addressed through the
 * application id, and every row is read and written with that application's filter.
 */
@Controller()
@UseGuards(OwnerSessionGuard)
export class TenancyController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private actor(req: AppRequest) {
    return { type: 'owner' as const, id: req.ownerSession!.ownerId };
  }

  private async app(id: string): Promise<ApplicationDoc> {
    try {
      return await this.ctx.apps.get(uuid(id, 'application'));
    } catch (err) {
      if (err instanceof AppError) throw new ApiError(404, 'not_found', 'application not found');
      throw err;
    }
  }

  private stepUp(req: AppRequest) {
    if (!this.ctx.auth.isStepUpFresh(req.ownerSession!)) throw new ApiError(403, 'step_up_required', 'confirm your identity again to continue');
  }

  // ------------------------------------------------------------------ tenants

  @Get('applications/:id/tenants')
  async tenants(@Param('id') id: string) {
    const app = await this.app(id);
    return guarded(async () => ({ tenants: await this.ctx.tenancy.listTenants(app) }));
  }

  @Post('applications/:id/tenants')
  @RequireStepUp()
  async createTenant(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const app = await this.app(id);
    return guarded(() => this.ctx.tenancy.createTenant(app, body, this.actor(req), metaOf(req)));
  }

  @Post('applications/:id/tenants/import-mapping')
  @HttpCode(200)
  @RequireStepUp()
  async importMapping(@Param('id') id: string, @Req() req: AppRequest) {
    const app = await this.app(id);
    return guarded(() => this.ctx.tenancy.importFromMapping(app, this.actor(req), metaOf(req)));
  }

  @Patch('applications/:id/tenants/:tid')
  async updateTenant(@Param('id') id: string, @Param('tid') tid: string, @Body() body: unknown, @Req() req: AppRequest) {
    const app = await this.app(id);
    if ((body as { status?: unknown } | null)?.status === 'active') this.stepUp(req); // enabling needs fresh MFA, disabling does not
    const status = (body as { status?: unknown } | null)?.status;
    if (app.kind === 'bizenly' && (status === 'active' || status === 'disabled')) {
      // 0.9.0: the workstation row moves with the owner's choice, otherwise the reconciler and the DID gate would undo it
      await guarded(() => this.ctx.bz.workstations.syncOwnerTenantStatus(app._id, uuid(tid, 'tenant'), status, this.actor(req), metaOf(req)));
    }
    return guarded(() => this.ctx.tenancy.updateTenant(app, uuid(tid, 'tenant'), body, this.actor(req), metaOf(req)));
  }

  @Delete('applications/:id/tenants/:tid')
  @HttpCode(204)
  @RequireStepUp()
  async deleteTenant(@Param('id') id: string, @Param('tid') tid: string, @Req() req: AppRequest) {
    const app = await this.app(id);
    await guarded(() => this.ctx.tenancy.deleteTenant(app, uuid(tid, 'tenant'), this.actor(req), metaOf(req)));
  }

  // ------------------------------------------------------------------ voice accounts

  @Get('applications/:id/voice-accounts')
  async voiceAccounts(@Param('id') id: string, @Query('tenantId') tenantId?: string) {
    const app = await this.app(id);
    return guarded(async () => ({ voiceAccounts: await this.ctx.tenancy.listVoiceAccounts(app._id, tenantId && UUID.test(tenantId) ? { tenantId } : {}), pendingApply: await this.ctx.tenancy.pendingCount() }));
  }

  @Post('applications/:id/voice-accounts')
  @RequireStepUp()
  async createVoiceAccount(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const app = await this.app(id);
    return guarded(() => this.ctx.tenancy.createVoiceAccount(app, body, this.actor(req), metaOf(req)));
  }

  @Patch('applications/:id/voice-accounts/:vid')
  async updateVoiceAccount(@Param('id') id: string, @Param('vid') vid: string, @Body() body: unknown, @Req() req: AppRequest) {
    const app = await this.app(id);
    return guarded(() => this.ctx.tenancy.updateVoiceAccount(app, uuid(vid, 'voice account'), body, this.actor(req), metaOf(req)));
  }

  @Post('applications/:id/voice-accounts/:vid/rotate')
  @HttpCode(200)
  @RequireStepUp()
  async rotate(@Param('id') id: string, @Param('vid') vid: string, @Req() req: AppRequest) {
    const app = await this.app(id);
    return guarded(() => this.ctx.tenancy.rotateVoiceAccount(app, uuid(vid, 'voice account'), this.actor(req), metaOf(req)));
  }

  @Post('applications/:id/voice-accounts/:vid/disable')
  @HttpCode(200)
  async disable(@Param('id') id: string, @Param('vid') vid: string, @Req() req: AppRequest) {
    const app = await this.app(id);
    return guarded(() => this.ctx.tenancy.setVoiceAccountEnabled(app, uuid(vid, 'voice account'), false, this.actor(req), metaOf(req)));
  }

  @Post('applications/:id/voice-accounts/:vid/enable')
  @HttpCode(200)
  @RequireStepUp()
  async enable(@Param('id') id: string, @Param('vid') vid: string, @Req() req: AppRequest) {
    const app = await this.app(id);
    return guarded(() => this.ctx.tenancy.setVoiceAccountEnabled(app, uuid(vid, 'voice account'), true, this.actor(req), metaOf(req)));
  }

  @Delete('applications/:id/voice-accounts/:vid')
  @HttpCode(204)
  @RequireStepUp()
  async deleteVoiceAccount(@Param('id') id: string, @Param('vid') vid: string, @Req() req: AppRequest) {
    const app = await this.app(id);
    await guarded(() => this.ctx.tenancy.deleteVoiceAccount(app, uuid(vid, 'voice account'), this.actor(req), metaOf(req)));
  }

  // ------------------------------------------------------------------ numbers

  @Get('applications/:id/dids')
  async dids(@Param('id') id: string) {
    const app = await this.app(id);
    return guarded(async () => ({ dids: await this.ctx.tenancy.listAllocations(app._id) }));
  }

  @Post('applications/:id/dids')
  @RequireStepUp()
  async allocate(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const app = await this.app(id);
    return guarded(() => this.ctx.tenancy.allocateDid(app, body, this.actor(req), metaOf(req)));
  }

  @Delete('applications/:id/dids/:number')
  @HttpCode(204)
  async release(@Param('id') id: string, @Param('number') number: string, @Req() req: AppRequest) {
    const app = await this.app(id);
    await guarded(() => this.ctx.tenancy.releaseDid(app, number.startsWith('+') ? number : `+${number.trim()}`, this.actor(req), metaOf(req)));
  }

  // ------------------------------------------------------------------ policy and usage

  @Get('applications/:id/policy')
  async policy(@Param('id') id: string) {
    const app = await this.app(id);
    return guarded(async () => {
      const [policy, accounts, live] = await Promise.all([
        this.ctx.policies.get(app._id),
        this.ctx.store.col('voice_accounts').countDocuments({ app_id: app._id }),
        this.ctx.callRequests.channelsUsage(app),
      ]);
      return { policy: policyView(policy), usage: { voiceAccounts: accounts, activeCalls: live.activeCalls, originating: live.originating } };
    });
  }

  @Put('applications/:id/policy')
  @RequireStepUp()
  async putPolicy(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const app = await this.app(id);
    return guarded(async () => ({ policy: policyView(await this.ctx.policies.put(app._id, body, req.ownerSession!.ownerId, metaOf(req))) }));
  }

  @Get('applications/:id/usage')
  async usage(@Param('id') id: string, @Query('from') from?: string, @Query('to') to?: string) {
    const app = await this.app(id);
    return guarded(async () => ({
      ...(await this.ctx.usage.daily(app._id, from && DAY.test(from) ? from : undefined, to && DAY.test(to) ? to : undefined)),
      live: await this.ctx.callRequests.channelsUsage(app),
    }));
  }

  @Get('usage/summary')
  async usageSummary(@Query('date') date?: string) {
    return guarded(() => this.ctx.usage.summary(date));
  }

  @Get('policies/extension-ranges')
  async ranges() {
    return { ranges: await this.ctx.policies.ranges() };
  }

  // ------------------------------------------------------------------ provisioning and API reference

  @Get('provisioning/settings')
  async provisioning() {
    return { ...(await this.ctx.provisioning.getSettings()), pending: await this.ctx.tenancy.pendingCount() };
  }

  @Put('provisioning/settings')
  async putProvisioning(@Body() body: unknown, @Req() req: AppRequest) {
    const input = PROVISIONING.parse(body ?? {});
    if (input.autoApply) this.stepUp(req); // turning it on deploys saved SIP changes automatically
    return this.ctx.provisioning.setSettings(input.autoApply, req.ownerSession!.ownerId, metaOf(req));
  }

  @Get('api-docs/openapi.json')
  openapi() {
    return buildOpenApi();
  }
}
