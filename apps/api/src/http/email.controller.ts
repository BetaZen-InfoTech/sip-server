import { Body, Controller, Delete, Get, HttpCode, Inject, Post, Put, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { SmtpSettingsError } from '../notify/smtp-settings.service';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const TestInput = z.object({ to: z.string().trim().max(254).optional() }).strict();

async function guard<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    if (err instanceof SmtpSettingsError) throw new ApiError(err.status, err.code, err.message, err.fields.length ? { fields: err.fields } : {});
    throw err;
  }
}

/** Outgoing mail account for alerts (the password is write-only). */
@Controller('email')
@UseGuards(OwnerSessionGuard)
export class EmailController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get smtp() {
    return this.ctx.monitoring.smtp;
  }

  @Get('smtp')
  get() {
    return this.smtp.get();
  }

  @Put('smtp')
  @RequireStepUp()
  put(@Body() body: unknown, @Req() req: AppRequest) {
    return guard(this.smtp.put(body, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Delete('smtp')
  @RequireStepUp()
  async remove(@Req() req: AppRequest) {
    await this.smtp.delete(req.ownerSession!.ownerId, metaOf(req));
    return { ok: true as const };
  }

  /** Sends a real message; the answer is the real result or error code. At most 3 per 10 minutes. */
  @Post('smtp/test')
  @HttpCode(200)
  async test(@Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(TestInput, body);
    const settings = await this.ctx.monitoring.alerts.settings();
    const r = await guard(this.smtp.test(b.to ?? null, settings.effectiveEmailTo, req.ownerSession!.ownerId, metaOf(req)));
    return { ok: true as const, sentAt: r.sentAt };
  }
}
