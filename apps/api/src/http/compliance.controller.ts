import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { ApiError, metaOf, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { PageQuery, opsGuard } from './ops-support';
import { APP_CONTEXT } from './tokens';

const OptOutQuery = PageQuery.extend({ q: z.string().max(40).optional() });

/** Compliance: disclosures, the do-not-call list, retention and data requests. */
@Controller('compliance')
@UseGuards(OwnerSessionGuard)
export class ComplianceController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get c() {
    return this.ctx.ops.compliance;
  }
  private actor(req: AppRequest) {
    return [req.ownerSession!.ownerId, metaOf(req)] as const;
  }

  @Get('settings')
  settings() {
    return opsGuard(this.c.settingsView());
  }

  @Put('settings')
  @RequireStepUp()
  putSettings(@Body() body: unknown, @Req() req: AppRequest) {
    return opsGuard(this.c.setSettings(body, ...this.actor(req)));
  }

  @Get('opt-outs')
  optOuts(@Query() query: unknown) {
    const q = OptOutQuery.parse(query);
    return opsGuard(this.c.list(q.q, q.cursor, q.limit));
  }

  @Post('opt-outs')
  @HttpCode(201)
  async addOptOut(@Body() body: unknown, @Req() req: AppRequest) {
    const [actorId, meta] = this.actor(req);
    return (await opsGuard(this.c.add(body, { source: 'owner', actorId }, meta))).entry;
  }

  @Post('opt-outs/import')
  @HttpCode(200)
  @RequireStepUp()
  importOptOuts(@Body() body: unknown, @Req() req: AppRequest) {
    return opsGuard(this.c.importCsv(body, ...this.actor(req)));
  }

  @Delete('opt-outs/:number')
  @HttpCode(204)
  @RequireStepUp()
  async removeOptOut(@Param('number') number: string, @Req() req: AppRequest) {
    await opsGuard(this.c.remove(decodeURIComponent(number), ...this.actor(req)));
  }

  @Post('retention/run')
  @HttpCode(200)
  @RequireStepUp()
  runRetention(@Req() req: AppRequest) {
    return opsGuard(this.ctx.ops.retention.run('owner', ...this.actor(req)));
  }

  @Get('retention/runs')
  retentionRuns(@Query() query: unknown) {
    const q = PageQuery.parse(query);
    return opsGuard(this.ctx.ops.retention.list(q.cursor, q.limit));
  }

  @Post('requests')
  @HttpCode(202)
  @RequireStepUp()
  createRequest(@Body() body: unknown, @Req() req: AppRequest) {
    return opsGuard(this.c.createRequest(body, ...this.actor(req)));
  }

  @Get('requests')
  requests(@Query() query: unknown) {
    const q = PageQuery.parse(query);
    return opsGuard(this.c.listRequests(q.cursor, q.limit));
  }

  @Get('requests/:id')
  request(@Param('id') id: string) {
    return opsGuard(this.c.getRequest(id));
  }

  /** One-time link, valid for ten minutes; the export is dropped from the database once downloaded. */
  @Get('requests/:id/download')
  async download(@Param('id') id: string, @Query('t') token: string | undefined, @Req() req: AppRequest, @Res() res: Response) {
    if (typeof token !== 'string') throw new ApiError(404, 'not_found', 'the download link is invalid or expired');
    const f = await opsGuard(this.c.download(id, token, ...this.actor(req)));
    res.status(200);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename.replace(/[^A-Za-z0-9._+*-]/g, '_')}"`);
    res.send(f.body);
  }
}
