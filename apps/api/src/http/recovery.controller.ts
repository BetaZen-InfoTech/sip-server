import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { AppContext } from '../app-context';
import { ApiError, metaOf, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { jobOut, opsGuard } from './ops-support';
import { APP_CONTEXT } from './tokens';

/** Recovery Center: readiness checks, runbooks, SIP revision rollback, firewall inspection. */
@Controller('recovery')
@UseGuards(OwnerSessionGuard)
export class RecoveryController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get r() {
    return this.ctx.ops.recovery;
  }
  private actor(req: AppRequest) {
    return [req.ownerSession!.ownerId, metaOf(req)] as const;
  }

  @Get()
  overview() {
    return opsGuard(this.r.overview());
  }

  @Post('checks/run')
  @HttpCode(200)
  async run() {
    return { checks: await opsGuard(this.r.runChecks()) };
  }

  @Post('checks/:id/attest')
  @HttpCode(200)
  @RequireStepUp()
  async attest(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return { checks: await opsGuard(this.r.attest(id, body ?? {}, ...this.actor(req))) };
  }

  @Post('firewall/inspect')
  @HttpCode(202)
  async firewall(@Req() req: AppRequest) {
    const r = await opsGuard(this.r.inspectFirewall(...this.actor(req)));
    return { job: jobOut(r.job) };
  }

  @Get('sip-revisions')
  async revisions() {
    return { revisions: await opsGuard(this.r.sipRevisions()) };
  }

  @Post('sip-revisions/:rev/rollback')
  @HttpCode(202)
  @RequireStepUp()
  async rollback(@Param('rev') rev: string, @Body() body: unknown, @Req() req: AppRequest) {
    if (!/^[0-9]{1,9}$/.test(rev)) throw new ApiError(404, 'not_found', 'not found');
    const r = await opsGuard(this.r.rollbackSip(Number(rev), body ?? {}, ...this.actor(req)));
    return { job: jobOut(r.job) };
  }
}
