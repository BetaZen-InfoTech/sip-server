import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { AppContext } from '../app-context';
import { DeleteBackupInput, PassphraseInput, RecipientInput, StartBackupInput } from '../ops/backup.service';
import { z } from 'zod';
import { ApiError, metaOf, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { PageQuery, jobOut, opsGuard } from './ops-support';
import { APP_CONTEXT } from './tokens';

const FetchInput = z.object({ acceptUnauthenticated: z.boolean().optional(), confirm: z.string().max(100).optional() }).strict();

/** Backups, off-site copies, restore drills and restores (blueprint: backup and recovery). Route order matters: fixed paths before `:id`. */
@Controller()
@UseGuards(OwnerSessionGuard)
export class BackupsController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get ops() {
    return this.ctx.ops;
  }
  private actor(req: AppRequest) {
    return [req.ownerSession!.ownerId, metaOf(req)] as const;
  }

  @Get('backups')
  async overview() {
    const o = await opsGuard(this.ops.backups.overview());
    const { activeRestoreId, ...rest } = o;
    return { ...rest, activeRestore: activeRestoreId ? await this.ops.restores.get(activeRestoreId).catch(() => null) : null };
  }

  @Get('backups/list')
  list(@Query() query: unknown) {
    const q = PageQuery.parse(query);
    return opsGuard(this.ops.backups.list(q.cursor, q.limit));
  }

  @Post('backups')
  @HttpCode(202)
  async create(@Body() body: unknown, @Req() req: AppRequest) {
    const p = StartBackupInput.parse(body ?? {});
    const settings = await this.ops.backups.settings();
    const r = await opsGuard(this.ops.backups.start({ kind: 'manual', includeRecordings: p.includeRecordings ?? settings.includeRecordings }, ...this.actor(req)));
    return { backup: r.backup, job: jobOut(r.job) };
  }

  @Put('backups/settings')
  @HttpCode(202)
  @RequireStepUp()
  async settings(@Body() body: unknown, @Req() req: AppRequest) {
    const r = await opsGuard(this.ops.backups.configure(body, ...this.actor(req)));
    return { settings: r.settings, job: jobOut(r.job) };
  }

  @Post('backups/keys/passphrase')
  @HttpCode(200)
  @RequireStepUp()
  setPassphrase(@Body() body: unknown, @Req() req: AppRequest) {
    const p = PassphraseInput.parse(body);
    return opsGuard(this.ops.backups.setOwnerPassphrase(p.passphrase, ...this.actor(req)));
  }

  @Post('backups/keys/recipient')
  @HttpCode(200)
  @RequireStepUp()
  setRecipient(@Body() body: unknown, @Req() req: AppRequest) {
    const p = RecipientInput.parse(body);
    return opsGuard(this.ops.backups.setOwnerRecipient(p.recipient, ...this.actor(req)));
  }

  @Get('backups/keys/recovery-kit')
  @RequireStepUp()
  async recoveryKit(@Req() req: AppRequest, @Res() res: Response) {
    const kit = await opsGuard(this.ops.backups.recoveryKit(...this.actor(req)));
    res.status(200);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${kit.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
    res.send(JSON.stringify(kit.body, null, 2));
  }

  // ------------------------------------------------------------------ off-site

  @Get('backups/offsite')
  offsite() {
    return opsGuard(this.ops.offsite.view());
  }

  @Put('backups/offsite')
  @RequireStepUp()
  putOffsite(@Body() body: unknown, @Req() req: AppRequest) {
    return opsGuard(this.ops.offsite.put(body, ...this.actor(req)));
  }

  @Delete('backups/offsite')
  @HttpCode(204)
  @RequireStepUp()
  async deleteOffsite(@Req() req: AppRequest) {
    await opsGuard(this.ops.offsite.remove(...this.actor(req)));
  }

  @Post('backups/offsite/test')
  @HttpCode(200)
  testOffsite() {
    return opsGuard(this.ops.offsite.test());
  }

  @Get('backups/offsite/remote')
  remote() {
    return opsGuard(this.ops.offsite.listRemote());
  }

  @Post('backups/offsite/:id/fetch')
  @HttpCode(202)
  @RequireStepUp()
  async fetch(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const p = FetchInput.parse(body ?? {});
    const r = await opsGuard(this.ops.offsite.fetch(id, ...this.actor(req), { acceptUnauthenticated: p.acceptUnauthenticated, confirm: p.confirm, stepUpFresh: this.ctx.auth.isStepUpFresh(req.ownerSession!) }));
    return { job: jobOut(r.job) };
  }

  // ------------------------------------------------------------------ one backup

  @Get('backups/:id')
  get(@Param('id') id: string) {
    return opsGuard(this.ops.backups.get(id));
  }

  @Delete('backups/:id')
  @HttpCode(202)
  @RequireStepUp()
  async remove(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const p = DeleteBackupInput.partial({ confirm: true }).parse(body ?? {});
    const r = await opsGuard(this.ops.backups.delete(id, p.confirm ?? '', ...this.actor(req), { force: p.force === true }));
    return { job: jobOut(r.job) };
  }

  @Post('backups/:id/offsite')
  @HttpCode(202)
  async queue(@Param('id') id: string) {
    await opsGuard(this.ops.offsite.queue(id));
    return { queued: true };
  }

  @Post('backups/:id/verify')
  @HttpCode(202)
  async verify(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const withPass = typeof (body as { passphrase?: unknown } | undefined)?.passphrase === 'string';
    if (withPass && !this.ctx.auth.isStepUpFresh(req.ownerSession!)) throw new ApiError(403, 'step_up_required', 'confirm your identity again to continue');
    return opsGuard(this.ops.restores.verify(id, body ?? {}, ...this.actor(req)));
  }

  @Post('backups/:id/restore')
  @HttpCode(202)
  @RequireStepUp()
  restore(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return opsGuard(this.ops.restores.restore(id, body, ...this.actor(req)));
  }

  // ------------------------------------------------------------------ restore runs

  @Get('restore-runs')
  runs(@Query() query: unknown) {
    const q = PageQuery.parse(query);
    return opsGuard(this.ops.restores.list(q.cursor, q.limit));
  }

  @Get('restore-runs/:id')
  run(@Param('id') id: string) {
    return opsGuard(this.ops.restores.get(id));
  }

  @Post('restore-runs/:id/force')
  @HttpCode(200)
  @RequireStepUp()
  force(@Param('id') id: string, @Req() req: AppRequest) {
    return opsGuard(this.ops.restores.force(id, ...this.actor(req)));
  }

  @Post('restore-runs/:id/cancel')
  @HttpCode(200)
  cancel(@Param('id') id: string, @Req() req: AppRequest) {
    return opsGuard(this.ops.restores.cancel(id, ...this.actor(req)));
  }
}
