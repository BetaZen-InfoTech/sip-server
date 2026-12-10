import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { AppContext } from '../app-context';
import { AlertError } from '../monitoring/alert.service';
import { ApiError, metaOf, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function guard<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    if (err instanceof AlertError) throw new ApiError(err.status, err.code, err.message, err.fields.length ? { fields: err.fields } : {});
    throw err;
  }
}

/** Alert rules, events and notification settings (ADR-44). */
@Controller('alerts')
@UseGuards(OwnerSessionGuard)
export class AlertsController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get alerts() {
    return this.ctx.monitoring.alerts;
  }

  @Get('rules')
  async rules() {
    return { rules: await this.alerts.rules() };
  }

  @Patch('rules/:id')
  @RequireStepUp()
  updateRule(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return guard(this.alerts.updateRule(id, body, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Get('events')
  events(@Query() query: unknown) {
    return guard(this.alerts.events(query));
  }

  @Post('events/:id/ack')
  @HttpCode(200)
  ack(@Param('id') id: string, @Req() req: AppRequest) {
    if (!UUID.test(id)) throw new ApiError(404, 'not_found', 'alert not found');
    return guard(this.alerts.ack(id, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Get('settings')
  settings() {
    return this.alerts.settings();
  }

  @Put('settings')
  @RequireStepUp()
  putSettings(@Body() body: unknown, @Req() req: AppRequest) {
    return guard(this.alerts.putSettings(body, req.ownerSession!.ownerId, metaOf(req)));
  }
}
