import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { PageQuery } from './ops-support';
import { APP_CONTEXT } from './tokens';

const Confirm = z.object({ confirm: z.string().max(60) }).strict();
const Code = z.object({ code: z.string().trim().min(1).max(12) }).strict();
const Name = z.object({ name: z.string().max(80) }).strict();
const Register = z.object({ name: z.string().max(80), credential: z.record(z.string(), z.unknown()) }).strict();
const UUID = /^[0-9a-f-]{36}$/i;

/** Email OTP activation (SEC-03, ADR-78). */
@Controller('security/email-otp')
@UseGuards(OwnerSessionGuard)
export class EmailOtpController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}
  private get svc() {
    return this.ctx.p15.security.emailOtp;
  }

  @Get()
  view() {
    return this.svc.view();
  }

  @Post('activation/start')
  @HttpCode(200)
  @RequireStepUp()
  start(@Req() req: AppRequest) {
    return this.svc.startActivation(req.ownerSession!, metaOf(req));
  }

  @Post('activation/confirm')
  @HttpCode(200)
  @RequireStepUp()
  confirm(@Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.confirmActivation(req.ownerSession!, parseBody(Code, body).code, metaOf(req));
  }

  @Post('deactivate')
  @HttpCode(200)
  @RequireStepUp()
  deactivate(@Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.deactivate(req.ownerSession!, parseBody(Confirm, body).confirm, metaOf(req));
  }
}

/** WebAuthn security keys (SEC-05, ADR-79). Login assertions are in AuthController. */
@Controller('security/webauthn')
@UseGuards(OwnerSessionGuard)
export class WebAuthnController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}
  private get svc() {
    return this.ctx.p15.security.webauthn;
  }

  @Get()
  status(@Req() req: AppRequest) {
    return this.svc.status(req.hostname ?? null);
  }

  @Post('register/options')
  @HttpCode(200)
  @RequireStepUp()
  options(@Req() req: AppRequest) {
    return this.svc.registrationOptions(req.ownerSession!, req.hostname ?? null);
  }

  @Post('register/verify')
  @HttpCode(200)
  @RequireStepUp()
  verify(@Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(Register, body);
    return this.svc.verifyRegistration(req.ownerSession!, b as never, req.hostname ?? null, metaOf(req));
  }

  @Patch(':id')
  rename(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    if (!UUID.test(id)) throw new ApiError(404, 'not_found', 'not found');
    return this.svc.rename(id, parseBody(Name, body).name, req.ownerSession!.ownerId, metaOf(req));
  }

  @Delete(':id')
  @RequireStepUp()
  async remove(@Param('id') id: string, @Req() req: AppRequest) {
    if (!UUID.test(id)) throw new ApiError(404, 'not_found', 'not found');
    await this.svc.remove(id, req.ownerSession!.ownerId, metaOf(req));
    return { ok: true as const };
  }
}

/** Security alert emails (SEC-14). */
@Controller('security/alerts')
@UseGuards(OwnerSessionGuard)
export class SecurityAlertsController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}
  private get svc() {
    return this.ctx.p15.security.alerts;
  }

  @Get('settings')
  settings() {
    return this.svc.settings();
  }

  @Put('settings')
  @RequireStepUp()
  async put(@Body() body: unknown, @Req() req: AppRequest) {
    await this.svc.updateSettings(body, req.ownerSession!.ownerId, metaOf(req));
    return this.svc.settings();
  }

  @Get()
  list(@Query() q: unknown) {
    const p = PageQuery.parse(q ?? {});
    return this.svc.list(p.cursor, p.limit);
  }

  @Post('test')
  @HttpCode(200)
  test(@Req() req: AppRequest) {
    return this.svc.sendTest(req.ownerSession!.ownerId, metaOf(req));
  }
}
