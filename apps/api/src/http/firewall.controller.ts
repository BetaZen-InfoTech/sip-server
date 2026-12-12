import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { parseBody, type AppRequest } from './http-support';
import { netActor, netGuard, uuidParam } from './net-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const ApplyBody = z.object({ rollbackSeconds: z.number().int().min(60).max(1800) }).strict();

/** Owner-only firewall page: the ufw state and the owner's own rules (Phase 5). Not part of /v1. */
@Controller('firewall')
@UseGuards(OwnerSessionGuard)
export class FirewallController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get f() {
    return this.ctx.network.firewallSvc;
  }

  @Get()
  async state() {
    return this.f.overview(await this.ctx.network.changes.pending());
  }

  @Post('inspect')
  @HttpCode(202)
  inspect(@Req() req: AppRequest) {
    return netGuard(this.f.inspect(netActor(req)));
  }

  @Get('rules')
  async rules() {
    return { items: await this.f.listRules() };
  }

  @Post('rules')
  @HttpCode(201)
  create(@Body() body: unknown, @Req() req: AppRequest) {
    return netGuard(this.f.createRule(body ?? {}, netActor(req)));
  }

  @Patch('rules/:id')
  update(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return netGuard(this.f.updateRule(uuidParam(id), body ?? {}, netActor(req)));
  }

  @Delete('rules/:id')
  @HttpCode(204)
  async remove(@Param('id') id: string, @Req() req: AppRequest) {
    await netGuard(this.f.deleteRule(uuidParam(id), netActor(req)));
  }

  @Post('preview')
  @HttpCode(200)
  async preview(@Req() req: AppRequest) {
    const { preview } = await netGuard(this.f.preview(netActor(req)));
    return { preview };
  }

  @Post('apply')
  @HttpCode(202)
  @RequireStepUp()
  apply(@Body() body: unknown, @Req() req: AppRequest) {
    return netGuard(this.f.apply(parseBody(ApplyBody, body).rollbackSeconds, netActor(req)));
  }
}
