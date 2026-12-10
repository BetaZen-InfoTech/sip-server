import { Body, Controller, Get, Inject, Param, Post, Req, Res, UseGuards, UseInterceptors } from '@nestjs/common';
import type { Response } from 'express';
import type { AppContext } from '../app-context';
import { metaOf } from '../http/http-support';
import { APP_CONTEXT } from '../http/tokens';
import { EmptyBody, ListDevicesQuery } from './contract';
import { AppTokenGuard, Route, type PublicRequest } from './guard';
import { IdempotencyInterceptor } from './idempotency';
import { guarded, parseWith, uuidParam } from './views';

/**
 * Devices and incoming-call answering (Phase 9). Every handler works on `req.application.app`; ids in
 * URLs and bodies are selectors looked up within that application, so a foreign id is a 404.
 *
 * `answerCall` and `rejoinCall` return a single-use join token and TURN credentials. They are not
 * idempotent on purpose (nothing secret is ever stored by the idempotency layer) and their responses
 * are marked `Cache-Control: no-store`.
 */
@Controller()
@UseGuards(AppTokenGuard)
@UseInterceptors(IdempotencyInterceptor)
export class RingPublicController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  // ------------------------------------------------------------------ devices

  @Post('devices/register')
  @Route('registerDevice')
  async registerDevice(@Body() body: unknown, @Req() req: PublicRequest) {
    return guarded(() => this.ctx.devices.register(req.application!.app, body, metaOf(req)));
  }

  @Get('devices')
  @Route('listDevices')
  async listDevices(@Req() req: PublicRequest) {
    const q = parseWith(ListDevicesQuery, req.query);
    return guarded(() => this.ctx.devices.page(req.application!.app._id, q));
  }

  @Get('devices/:id')
  @Route('getDevice')
  async getDevice(@Param('id') id: string, @Req() req: PublicRequest) {
    return guarded(() => this.ctx.devices.get(req.application!.app._id, uuidParam(id)));
  }

  @Post('devices/:id/token')
  @Route('updateDeviceToken')
  async updateToken(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    return guarded(() => this.ctx.devices.updateToken(req.application!.app, uuidParam(id), body, metaOf(req)));
  }

  @Post('devices/:id/revoke')
  @Route('revokeDevice')
  async revokeDevice(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    parseWith(EmptyBody, body);
    const app = req.application!.app;
    return guarded(() => this.ctx.devices.revoke(app._id, uuidParam(id), 'application', null, app._id, metaOf(req)));
  }

  // ------------------------------------------------------------------ incoming calls

  @Post('calls/:id/answer')
  @Route('answerCall')
  async answer(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return guarded(() => this.ctx.ring.claim(req.application!.app, uuidParam(id), body, metaOf(req)));
  }

  @Post('calls/:id/reject')
  @Route('rejectCall')
  async reject(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    return guarded(async () => {
      await this.ctx.ring.reject(req.application!.app, uuidParam(id), body, metaOf(req));
      return { ok: true as const };
    });
  }

  @Post('calls/:id/rejoin')
  @Route('rejoinCall')
  async rejoin(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return guarded(() => this.ctx.ring.rejoin(req.application!.app, uuidParam(id), body, metaOf(req)));
  }

  @Get('calls/:id/ring')
  @Route('getCallRing')
  async ring(@Param('id') id: string, @Req() req: PublicRequest) {
    return guarded(() => this.ctx.ring.getForApp(req.application!.app, uuidParam(id)));
  }
}
