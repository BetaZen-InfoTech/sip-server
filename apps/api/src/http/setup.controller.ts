import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { metaOf, type AppRequest } from './http-support';
import { OwnerSessionGuard } from './owner-session.guard';
import { p15Guard } from './p15-support';
import { APP_CONTEXT } from './tokens';

const Defer = z.object({ reason: z.string().trim().min(1).max(300) }).strict();
const Attest = z.object({ itemId: z.string().min(1).max(60), confirmed: z.boolean() }).strict();
const Format = z.enum(['json', 'md']).default('json');

/** Setup wizard (SET-01, UI-05, ADR-75): stored state, checks, defer/resume, attestations and the readiness report. */
@Controller('setup')
@UseGuards(OwnerSessionGuard)
export class SetupController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get w() {
    return this.ctx.p15.setup;
  }
  private actor(req: AppRequest) {
    return [req.ownerSession!.ownerId, metaOf(req)] as const;
  }

  @Get('wizard')
  wizard() {
    return p15Guard(this.w.view());
  }

  @Post('wizard/check')
  @HttpCode(200)
  check(@Req() req: AppRequest) {
    return p15Guard(this.w.checkAll(...this.actor(req)));
  }

  @Get('steps/:id')
  step(@Param('id') id: string) {
    return p15Guard(this.w.step(id));
  }

  @Post('steps/:id/check')
  @HttpCode(200)
  checkStep(@Param('id') id: string, @Req() req: AppRequest) {
    return p15Guard(this.w.checkStep(id, ...this.actor(req)));
  }

  @Post('steps/:id/defer')
  @HttpCode(200)
  defer(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = Defer.parse(body ?? {});
    return p15Guard(this.w.defer(id, b.reason, ...this.actor(req)));
  }

  @Post('steps/:id/resume')
  @HttpCode(200)
  resume(@Param('id') id: string, @Req() req: AppRequest) {
    return p15Guard(this.w.resume(id, ...this.actor(req)));
  }

  @Post('steps/:id/attest')
  @HttpCode(200)
  attest(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = Attest.parse(body ?? {});
    return p15Guard(this.w.attest(id, b.itemId, b.confirmed, ...this.actor(req)));
  }

  @Get('report')
  async report(@Query('format') format: string | undefined, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const f = Format.parse(format ?? undefined);
    const r = await p15Guard(this.w.report(f, req.ownerSession!.ownerId, metaOf(req)));
    res.setHeader('Content-Type', r.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${r.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    return r.body;
  }
}
