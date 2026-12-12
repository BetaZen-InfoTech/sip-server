import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const Mode = z.enum(['listen', 'whisper', 'barge']);
const StartBody = z.object({ mode: Mode, supervisorEndpointId: z.string().regex(UUID), targetLegId: z.string().regex(/^[A-Za-z0-9._-]{1,80}$/).optional() }).strict();
const ModeBody = z.object({ mode: Mode }).strict();
const Empty = z.object({}).strict();
const ListQuery = z.object({ callId: z.string().regex(UUID).optional(), cursor: z.string().max(80).optional(), limit: z.coerce.number().int().min(1).max(100).default(25) }).strict();

/** Call supervision: listen, whisper, barge (CALL-06, ADR-82). */
@Controller('supervision')
@UseGuards(OwnerSessionGuard)
export class SupervisionController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}
  private get svc() {
    return this.ctx.p15.supervision;
  }

  @Get('policy')
  async policy() {
    const { ACK_TEXT } = await import('../telephony/supervision.service');
    return { ...(await this.svc.policy()), acknowledgementText: ACK_TEXT };
  }

  @Put('policy')
  @RequireStepUp()
  updatePolicy(@Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.updatePolicy(body, req.ownerSession!.ownerId, metaOf(req));
  }

  @Get('sessions')
  sessions(@Query() q: unknown) {
    return this.svc.list(ListQuery.parse(q ?? {}));
  }

  @Post('calls/:callId/start')
  @HttpCode(201)
  @RequireStepUp()
  start(@Param('callId') callId: string, @Body() body: unknown, @Req() req: AppRequest) {
    if (!UUID.test(callId)) throw new ApiError(404, 'not_found', 'not found');
    return this.svc.start(callId, parseBody(StartBody, body), req.ownerSession!.ownerId, metaOf(req));
  }

  @Post('sessions/:id/mode')
  @HttpCode(200)
  @RequireStepUp()
  mode(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    if (!UUID.test(id)) throw new ApiError(404, 'not_found', 'not found');
    return this.svc.changeMode(id, parseBody(ModeBody, body).mode, req.ownerSession!.ownerId, metaOf(req));
  }

  @Post('sessions/:id/stop')
  @HttpCode(200)
  stop(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    if (!UUID.test(id)) throw new ApiError(404, 'not_found', 'not found');
    parseBody(Empty, body);
    return this.svc.stop(id, req.ownerSession!.ownerId, metaOf(req));
  }
}
