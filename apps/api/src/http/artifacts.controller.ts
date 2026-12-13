import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { netActor, netGuard, requireFreshStepUp, uuidParam } from './net-support';
import type { AppRequest } from './http-support';
import { APP_CONTEXT } from './tokens';

const ListQuery = z.object({ kind: z.string().max(40).optional(), targetId: z.string().max(80).optional(), cursor: z.string().max(100).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }).strict();
const ExportBody = z.object({ format: z.enum(['json', 'yaml']) }).strict();
const NetplanBody = z
  .object({ ifname: z.string().max(15), addresses: z.array(z.string().max(18)).min(1).max(8), routes: z.array(z.object({ to: z.string().max(18), via: z.string().max(15) }).strict()).max(16).optional() })
  .strict();
const DocBody = z.object({ document: z.unknown() }).strict();

/** Downloads Center (UI-15, ADR-73). All downloads are POST (CSRF), never cached, never rendered by the browser. */
@Controller('artifacts')
@UseGuards(OwnerSessionGuard)
export class ArtifactsController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get infra() {
    return this.ctx.network.infra;
  }

  @Get()
  list(@Query() query: unknown) {
    const q = ListQuery.parse(query);
    return netGuard(this.infra.artifacts.list(q));
  }

  @Post('export-plan')
  @HttpCode(201)
  exportPlan(@Body() body: unknown, @Req() req: AppRequest) {
    return netGuard(this.infra.plan.export(ExportBody.parse(body).format, netActor(req)));
  }

  @Post('import-plan/preview')
  @HttpCode(200)
  async previewImport(@Body() body: unknown) {
    const { create, skip, blocks } = await netGuard(this.infra.plan.previewImport(DocBody.parse(body).document));
    return { create, skip, blocks };
  }

  @Post('import-plan/apply')
  @HttpCode(200)
  @RequireStepUp()
  applyImport(@Body() body: unknown, @Req() req: AppRequest) {
    return netGuard(this.infra.plan.apply(DocBody.parse(body).document, netActor(req)));
  }

  @Post('netplan-secondary')
  @HttpCode(201)
  netplan(@Body() body: unknown, @Req() req: AppRequest) {
    return netGuard(this.infra.extras.netplanSecondary(NetplanBody.parse(body), netActor(req)));
  }

  @Post('firewall-diff')
  @HttpCode(201)
  firewallDiff(@Req() req: AppRequest) {
    return netGuard(this.infra.extras.firewallDiff(netActor(req)));
  }

  @Post('diagnostic-report')
  @HttpCode(201)
  diagnostic(@Req() req: AppRequest) {
    return netGuard(this.infra.extras.diagnosticReport(netActor(req)));
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return netGuard(this.infra.artifacts.get(uuidParam(id)));
  }

  @Get(':id/preview')
  preview(@Param('id') id: string) {
    return netGuard(this.infra.artifacts.preview(uuidParam(id)));
  }

  @Post(':id/download')
  @HttpCode(200)
  async download(@Param('id') id: string, @Req() req: AppRequest, @Res() res: Response) {
    const meta = await netGuard(this.infra.artifacts.get(uuidParam(id)));
    // A file that carries a key needs a fresh identity confirmation and can be fetched once.
    if (meta.secretBearing) requireFreshStepUp(this.ctx, req);
    const f = await netGuard(this.infra.artifacts.download(meta.id, netActor(req)));
    res.status(200);
    res.setHeader('Content-Type', f.contentType);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', 'sandbox');
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
    res.setHeader('X-Checksum-SHA256', f.sha256);
    res.send(f.body);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id') id: string, @Req() req: AppRequest) {
    await netGuard(this.infra.artifacts.delete(uuidParam(id), netActor(req)));
  }
}
