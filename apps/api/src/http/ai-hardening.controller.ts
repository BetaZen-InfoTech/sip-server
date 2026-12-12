import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AiModuleImpl } from '../ai/ai.module';
import type { AppContext } from '../app-context';
import { aiGuard } from './ai.controller';
import { ApiError, metaOf, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uid = (v: string): string => {
  if (!UUID.test(v)) throw new ApiError(404, 'not_found', 'template not found');
  return v;
};
const ListQuery = z.object({ state: z.enum(['draft', 'approved', 'retired']).optional() });

/** Phase 13 (ADR-65): owner-approved AI disclosure templates and the AI provider circuit state. */
@Controller('ai')
@UseGuards(OwnerSessionGuard)
export class AiHardeningController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get ai(): AiModuleImpl {
    return (this.ctx as unknown as { ai: AiModuleImpl }).ai;
  }
  private actor(req: AppRequest) {
    return [req.ownerSession!.ownerId, metaOf(req)] as const;
  }

  @Get('circuits')
  circuits() {
    return { items: this.ai.circuits() };
  }

  @Get('disclosure-templates')
  async list(@Query() query: unknown) {
    const q = ListQuery.parse(query ?? {});
    return { items: await aiGuard(this.ai.disclosure.list(q.state)) };
  }

  @Post('disclosure-templates')
  create(@Body() body: unknown, @Req() req: AppRequest) {
    return aiGuard(this.ai.disclosure.create(body, ...this.actor(req)));
  }

  @Patch('disclosure-templates/:id')
  update(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return aiGuard(this.ai.disclosure.update(uid(id), body, ...this.actor(req)));
  }

  @Post('disclosure-templates/:id/approve')
  @HttpCode(200)
  @RequireStepUp()
  approve(@Param('id') id: string, @Req() req: AppRequest) {
    return aiGuard(this.ai.disclosure.approve(uid(id), ...this.actor(req)));
  }

  @Post('disclosure-templates/:id/new-version')
  newVersion(@Param('id') id: string, @Req() req: AppRequest) {
    return aiGuard(this.ai.disclosure.newVersion(uid(id), ...this.actor(req)));
  }

  @Post('disclosure-templates/:id/retire')
  @HttpCode(200)
  @RequireStepUp()
  retire(@Param('id') id: string, @Req() req: AppRequest) {
    return aiGuard(this.ai.disclosure.retire(uid(id), ...this.actor(req)));
  }

  @Get('disclosure-settings')
  settings() {
    return aiGuard(this.ai.disclosure.settings());
  }

  @Put('disclosure-settings')
  @RequireStepUp()
  putSettings(@Body() body: unknown, @Req() req: AppRequest) {
    return aiGuard(this.ai.disclosure.putSettings(body, ...this.actor(req)));
  }
}
