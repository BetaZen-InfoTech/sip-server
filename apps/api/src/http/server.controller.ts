import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { AppContext } from '../app-context';
import { metaOf, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { p15Guard, p15JobView } from './p15-support';
import { APP_CONTEXT } from './tokens';

/** Server page (UI-06, ADR-76): overview, discovery snapshot, service control and reboot, uninstall plan. */
@Controller('server')
@UseGuards(OwnerSessionGuard)
export class ServerController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get s() {
    return this.ctx.p15.server;
  }
  private actor(req: AppRequest) {
    return [req.ownerSession!.ownerId, metaOf(req)] as const;
  }

  @Get('overview')
  overview() {
    return p15Guard(this.s.discovery.overview());
  }

  @Post('discover')
  @HttpCode(202)
  async discover(@Req() req: AppRequest) {
    return { job: p15JobView(await p15Guard(this.s.discovery.startDiscovery(...this.actor(req)))) };
  }

  @Get('discovery')
  async discovery() {
    const snap = await p15Guard(this.s.discovery.snapshot());
    return { snapshot: snap?.data ?? null, at: snap?.at ?? null, jobId: snap?.jobId ?? null };
  }

  @Post('services/:unit/:action')
  @HttpCode(202)
  @RequireStepUp()
  async control(@Param('unit') unit: string, @Param('action') action: string, @Body() body: unknown, @Req() req: AppRequest) {
    return { job: p15JobView(await p15Guard(this.s.services.control(unit, action, body, ...this.actor(req)))) };
  }

  @Post('reboot')
  @HttpCode(202)
  @RequireStepUp()
  async reboot(@Body() body: unknown, @Req() req: AppRequest) {
    return { job: p15JobView(await p15Guard(this.s.services.reboot(body, ...this.actor(req)))) };
  }

  /** Protective: cancelling a scheduled reboot needs no step-up. */
  @Post('reboot/cancel')
  @HttpCode(202)
  async cancel(@Req() req: AppRequest) {
    return { job: p15JobView(await p15Guard(this.s.services.cancelReboot(...this.actor(req)))) };
  }

  @Get('uninstall')
  uninstall() {
    return p15Guard(this.s.uninstall.view());
  }
}
