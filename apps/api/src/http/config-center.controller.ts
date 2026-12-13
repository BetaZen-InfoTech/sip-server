import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { jobOut } from './ops-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const SET_ID = /^[a-z0-9_.]{2,60}$/;
const FILE_ID = /^[a-z0-9_.]{3,60}$/;
const DiffQuery = z.object({ from: z.string().max(20), to: z.string().max(20) }).strict();
const FileQuery = z.object({ ref: z.string().max(20).optional() }).strict();
const Empty = z.object({}).strict();
const Rollback = z.object({ revision: z.number().int().min(1).max(999_999_999), confirm: z.string().max(40) }).strict();
const RotateBody = z.object({ target: z.enum(['ari', 'turn']), confirm: z.string().max(40) }).strict();
const KeyAddBody = z.object({ confirm: z.string().max(40) }).strict();
const Accept = z.object({ confirm: z.string().max(80), note: z.string().trim().max(300).default('') }).strict();

/** Configuration Center and drift (UI-13, CFG-03, ADR-80). */
@Controller('config')
@UseGuards(OwnerSessionGuard)
export class ConfigCenterController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}
  private get svc() {
    return this.ctx.p15.config;
  }
  private setId(id: string): string {
    if (!SET_ID.test(id)) throw new ApiError(404, 'config_set_unknown', 'unknown configuration set');
    return id;
  }
  private fileId(id: string): string {
    if (!FILE_ID.test(id)) throw new ApiError(404, 'drift_not_found', 'unknown managed file');
    return id;
  }

  @Get('sets')
  sets() {
    return this.svc.sets();
  }

  @Get('sets/:id')
  set(@Param('id') id: string) {
    return this.svc.set(this.setId(id));
  }

  @Get('sets/:id/diff')
  diff(@Param('id') id: string, @Query() q: unknown) {
    const p = DiffQuery.parse(q ?? {});
    return this.svc.diff(this.setId(id), p.from, p.to);
  }

  @Get('sets/:id/files/:fileId')
  file(@Param('id') id: string, @Param('fileId') fileId: string, @Query() q: unknown) {
    const p = FileQuery.parse(q ?? {});
    return this.svc.file(this.setId(id), this.fileId(fileId), p.ref ?? 'current');
  }

  /** One file as a download: redacted or hash-only for secret files, never cached, audited (UI-13). */
  @Get('sets/:id/files/:fileId/download')
  async download(@Param('id') id: string, @Param('fileId') fileId: string, @Query() q: unknown, @Req() req: AppRequest, @Res() res: Response) {
    const p = FileQuery.parse(q ?? {});
    const d = await this.svc.download(this.setId(id), this.fileId(fileId), p.ref ?? 'current', req.ownerSession!.ownerId, metaOf(req));
    res.status(200);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${d.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-BZ-Export-Mode', d.mode);
    res.send(d.content);
  }

  @Post('sets/:id/validate')
  @HttpCode(200)
  validate(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    parseBody(Empty, body);
    return this.svc.validate(this.setId(id), req.ownerSession!.ownerId, metaOf(req));
  }

  @Post('sets/:id/apply')
  @HttpCode(202)
  @RequireStepUp()
  async apply(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    parseBody(Empty, body);
    const r = await this.svc.apply(this.setId(id), req.ownerSession!.ownerId, metaOf(req));
    return { job: jobOut(r.job), ...(r.revision !== undefined ? { revision: r.revision } : {}) };
  }

  @Post('sets/:id/rollback')
  @HttpCode(202)
  @RequireStepUp()
  async rollback(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(Rollback, body);
    const r = await this.svc.rollback(this.setId(id), b.revision, b.confirm, req.ownerSession!.ownerId, metaOf(req));
    return { job: jobOut(r.job) };
  }

  // ---- AGT-02: secret rotation and master-key versions (the helper does the work; nothing secret is returned)
  @Get('vault')
  vault() {
    return this.ctx.p15.secretOps.status();
  }

  @Post('secrets/rotate')
  @HttpCode(202)
  @RequireStepUp()
  async rotate(@Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(RotateBody, body);
    if (b.confirm !== `ROTATE ${b.target.toUpperCase()}`) throw new ApiError(422, 'confirmation_mismatch', `type ROTATE ${b.target.toUpperCase()} to confirm`);
    return { job: jobOut(await this.ctx.p15.secretOps.rotate(b.target, req.ownerSession!.ownerId, metaOf(req))) };
  }

  @Post('vault/key')
  @HttpCode(202)
  @RequireStepUp()
  async addKey(@Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(KeyAddBody, body);
    if (b.confirm !== 'ADD KEY') throw new ApiError(422, 'confirmation_mismatch', 'type ADD KEY to confirm');
    return { job: jobOut(await this.ctx.p15.secretOps.addKey(req.ownerSession!.ownerId, metaOf(req))) };
  }

  @Post('vault/reencrypt')
  @RequireStepUp()
  async reencrypt(@Body() body: unknown, @Req() req: AppRequest) {
    parseBody(Empty, body);
    return this.ctx.p15.secretOps.rekey(req.ownerSession!.ownerId, metaOf(req));
  }

  @Get('drift')
  drift() {
    return this.svc.drift();
  }

  @Post('drift/scan')
  @HttpCode(202)
  async scan(@Body() body: unknown, @Req() req: AppRequest) {
    parseBody(Empty, body);
    return { job: jobOut(await this.svc.scan(req.ownerSession!.ownerId, metaOf(req))) };
  }

  @Post('drift/:fileId/accept')
  @HttpCode(202)
  @RequireStepUp()
  async accept(@Param('fileId') fileId: string, @Body() body: unknown, @Req() req: AppRequest) {
    const id = this.fileId(fileId);
    const b = parseBody(Accept, body);
    if (b.confirm !== `ACCEPT ${id}`) throw new ApiError(422, 'confirmation_mismatch', `type ACCEPT ${id} to confirm`);
    const r = await this.svc.accept(id, b.note, req.ownerSession!.ownerId, metaOf(req));
    return { job: jobOut(r.job) };
  }

  @Post('drift/:fileId/reconcile')
  @RequireStepUp()
  async reconcile(@Param('fileId') fileId: string, @Body() body: unknown, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    parseBody(Empty, body);
    const r = await this.svc.reconcile(this.fileId(fileId), req.ownerSession!.ownerId, metaOf(req));
    if ('job' in r) {
      res.status(202);
      return { job: jobOut(r.job) };
    }
    return r;
  }
}
