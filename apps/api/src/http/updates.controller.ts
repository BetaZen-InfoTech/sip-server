import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { AppContext } from '../app-context';
import { metaOf, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { PageQuery, jobOut, opsGuard } from './ops-support';
import { APP_CONTEXT } from './tokens';

/** Update Center: signed releases, upgrades with a pre-upgrade backup, rollback. */
@Controller('updates')
@UseGuards(OwnerSessionGuard)
export class UpdatesController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get u() {
    return this.ctx.ops.updates;
  }
  private actor(req: AppRequest) {
    return [req.ownerSession!.ownerId, metaOf(req)] as const;
  }

  @Get()
  overview() {
    return opsGuard(this.u.overview());
  }

  @Put('settings')
  @HttpCode(202)
  @RequireStepUp()
  async settings(@Body() body: unknown, @Req() req: AppRequest) {
    const r = await opsGuard(this.u.setSettings(body, ...this.actor(req)));
    return { settings: r.settings, job: jobOut(r.job) };
  }

  @Post('check')
  @HttpCode(200)
  check(@Body() body: unknown, @Req() req: AppRequest) {
    return opsGuard(this.u.check(body, ...this.actor(req)));
  }

  @Post('runs')
  @HttpCode(202)
  @RequireStepUp()
  start(@Body() body: unknown, @Req() req: AppRequest) {
    return opsGuard(this.u.start(body, ...this.actor(req)));
  }

  @Get('runs')
  runs(@Query() query: unknown) {
    const q = PageQuery.parse(query);
    return opsGuard(this.u.list(q.cursor, q.limit));
  }

  @Get('runs/:id')
  run(@Param('id') id: string) {
    return opsGuard(this.u.get(id));
  }

  @Post('runs/:id/cancel')
  @HttpCode(200)
  cancel(@Param('id') id: string, @Req() req: AppRequest) {
    return opsGuard(this.u.cancel(id, ...this.actor(req)));
  }

  @Post('runs/:id/force')
  @HttpCode(200)
  @RequireStepUp()
  force(@Param('id') id: string, @Req() req: AppRequest) {
    return opsGuard(this.u.force(id, ...this.actor(req)));
  }

  @Post('rollback')
  @HttpCode(202)
  @RequireStepUp()
  rollback(@Body() body: unknown, @Req() req: AppRequest) {
    return opsGuard(this.u.rollback(body, ...this.actor(req)));
  }
}
