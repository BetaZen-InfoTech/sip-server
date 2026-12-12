import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { DIAG_CATEGORIES } from '../diagnostics/catalog';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { PageQuery } from './ops-support';
import { OwnerSessionGuard } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const StartBody = z
  .object({
    categories: z.array(z.enum(DIAG_CATEGORIES as unknown as [string, ...string[]])).max(8).optional(),
    tests: z.array(z.string().regex(/^[a-z0-9_.]{3,60}$/)).max(60).optional(),
  })
  .strict();
const UUID = /^[0-9a-f-]{36}$/i;

/** Diagnostics Center (OPS-04, ADR-81). */
@Controller('diagnostics')
@UseGuards(OwnerSessionGuard)
export class DiagnosticsController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}
  private get svc() {
    return this.ctx.p15.diagnostics;
  }

  @Get('tests')
  tests() {
    return { tests: this.svc.catalog() };
  }

  @Post('runs')
  @HttpCode(202)
  start(@Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(StartBody, body);
    return this.svc.start({ categories: b.categories as never, tests: b.tests }, req.ownerSession!.ownerId, metaOf(req));
  }

  @Get('runs')
  list(@Query() q: unknown) {
    const p = PageQuery.parse(q ?? {});
    return this.svc.list(p.cursor, p.limit);
  }

  @Get('runs/:id')
  get(@Param('id') id: string) {
    if (!UUID.test(id)) throw new ApiError(404, 'not_found', 'not found');
    return this.svc.get(id);
  }

  @Get('runs/:id/report')
  async report(@Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    if (!UUID.test(id)) throw new ApiError(404, 'not_found', 'not found');
    const r = await this.svc.report(id);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${r.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.send(r.body);
  }
}
