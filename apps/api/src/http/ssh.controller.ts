import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { AppContext } from '../app-context';
import { metaOf, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { p15Guard, p15JobView } from './p15-support';
import { APP_CONTEXT } from './tokens';

/** SSH and root management (UI-07, SEC-15, ADR-77): keys, access log and the hardening workflow with a timed rollback. */
@Controller('ssh')
@UseGuards(OwnerSessionGuard)
export class SshController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get ssh() {
    return this.ctx.p15.server.ssh;
  }
  private actor(req: AppRequest) {
    return [req.ownerSession!.ownerId, metaOf(req)] as const;
  }

  @Get()
  view() {
    return p15Guard(this.ssh.view());
  }

  @Post('refresh')
  @HttpCode(202)
  async refresh(@Req() req: AppRequest) {
    return { job: p15JobView(await p15Guard(this.ssh.refresh(...this.actor(req)))) };
  }

  @Post('keys')
  @HttpCode(202)
  @RequireStepUp()
  async addKey(@Body() body: unknown, @Req() req: AppRequest) {
    const r = await p15Guard(this.ssh.addKey(body, ...this.actor(req)));
    return { job: p15JobView(r.job), fingerprint: r.fingerprint };
  }

  @Post('keys/remove')
  @HttpCode(202)
  @RequireStepUp()
  async removeKey(@Body() body: unknown, @Req() req: AppRequest) {
    return { job: p15JobView(await p15Guard(this.ssh.removeKey(body, ...this.actor(req)))) };
  }

  @Post('verify-login')
  @HttpCode(200)
  verify(@Body() body: unknown, @Req() req: AppRequest) {
    return p15Guard(this.ssh.startVerify(body, ...this.actor(req)));
  }

  @Post('verify-login/:id/check')
  @HttpCode(202)
  async check(@Param('id') id: string, @Req() req: AppRequest) {
    const r = await p15Guard(this.ssh.checkVerify(id, ...this.actor(req)));
    return { job: p15JobView(r.job), run: r.run };
  }

  @Get('runs/:id')
  run(@Param('id') id: string) {
    return p15Guard(this.ssh.run(id));
  }

  @Post('hardening/apply')
  @HttpCode(202)
  @RequireStepUp()
  async apply(@Body() body: unknown, @Req() req: AppRequest) {
    const r = await p15Guard(this.ssh.applyHardening(body, ...this.actor(req)));
    return { job: p15JobView(r.job), run: r.run };
  }

  @Post('hardening/revert')
  @HttpCode(202)
  @RequireStepUp()
  async revert(@Body() body: unknown, @Req() req: AppRequest) {
    return { job: p15JobView(await p15Guard(this.ssh.revert(body, ...this.actor(req)))) };
  }

  @Post('hardening/:id/confirm')
  @HttpCode(202)
  async confirm(@Param('id') id: string, @Req() req: AppRequest) {
    const r = await p15Guard(this.ssh.confirm(id, ...this.actor(req)));
    return { job: p15JobView(r.job), run: r.run };
  }

  /** Protective: rolling back needs no step-up. */
  @Post('hardening/:id/rollback')
  @HttpCode(202)
  async rollback(@Param('id') id: string, @Req() req: AppRequest) {
    const r = await p15Guard(this.ssh.rollback(id, ...this.actor(req)));
    return { job: p15JobView(r.job), run: r.run };
  }
}
