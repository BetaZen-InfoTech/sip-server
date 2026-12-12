import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { AppContext } from '../app-context';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { netActor, netGuard, uuidParam } from './net-support';
import type { AppRequest } from './http-support';
import { APP_CONTEXT } from './tokens';

/** RouterOS script generation, import reports, verification and the read-only API-SSL link (MTK-01..03). */
@Controller('mikrotik')
@UseGuards(OwnerSessionGuard)
export class MikrotikController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get ros() {
    return this.ctx.network.infra.routeros;
  }

  @Get('devices')
  devices() {
    return netGuard(this.ros.overview());
  }

  @Post('devices/:id/generate')
  @HttpCode(201)
  generate(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return netGuard(this.ros.generate(uuidParam(id), body, netActor(req)));
  }

  @Get('devices/:id/configurations')
  configurations(@Param('id') id: string) {
    return netGuard(this.ros.configurations(uuidParam(id)));
  }

  @Post('devices/:id/import-report')
  @HttpCode(200)
  report(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return netGuard(this.ros.importReport(uuidParam(id), body, netActor(req)));
  }

  @Post('devices/:id/verify')
  @HttpCode(200)
  verify(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return netGuard(this.ros.verify(uuidParam(id), body, netActor(req)));
  }

  @Put('devices/:id/api')
  @RequireStepUp()
  putApi(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return netGuard(this.ros.putApi(uuidParam(id), body, netActor(req)));
  }

  @Post('devices/:id/api/test')
  @HttpCode(200)
  testApi(@Param('id') id: string, @Req() req: AppRequest) {
    return netGuard(this.ros.testApi(uuidParam(id), netActor(req)));
  }

  @Delete('devices/:id/api')
  @HttpCode(204)
  @RequireStepUp()
  async deleteApi(@Param('id') id: string, @Req() req: AppRequest) {
    await netGuard(this.ros.deleteApi(uuidParam(id), netActor(req)));
  }
}
