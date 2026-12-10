import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { RING_STATES } from '../rtc/ring-model';
import { guarded } from '../public-api/views';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const limit = z.coerce.number().int().min(1).max(200).default(50);
const uuid = z.string().regex(UUID);

const DevicesQuery = z.object({ appId: uuid.optional(), voiceAccountId: uuid.optional(), state: z.enum(['active', 'revoked']).optional(), cursor: z.string().max(400).optional(), limit }).strict();
const RingQuery = z.object({ appId: uuid.optional(), state: z.enum(RING_STATES).optional(), cursor: z.string().max(400).optional(), limit }).strict();
const RevokeBody = z.object({ reason: z.string().trim().max(200).optional() }).strict();

function id(v: string, what: string): string {
  if (!UUID.test(v)) throw new ApiError(404, 'not_found', `${what} not found`);
  return v;
}

/** Owner views of devices and ring sessions (Phase 9). Read-only except revoking a device. */
@Controller()
@UseGuards(OwnerSessionGuard)
export class RingAdminController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get('devices')
  async devices(@Query() query: unknown) {
    const q = parseBody(DevicesQuery, query);
    return guarded(() => this.ctx.devices.pageAdmin(q));
  }

  @Post('devices/:id/revoke')
  @HttpCode(200)
  async revoke(@Param('id') deviceId: string, @Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(RevokeBody, body ?? {});
    return guarded(() => this.ctx.devices.adminRevoke(id(deviceId, 'device'), input.reason ?? null, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Get('ring-sessions')
  async ringSessions(@Query() query: unknown) {
    const q = parseBody(RingQuery, query);
    return guarded(() => this.ctx.ring.pageAdmin(q));
  }

  @Get('ring-sessions/:id')
  async ringSession(@Param('id') sid: string) {
    return guarded(() => this.ctx.ring.getAdmin(id(sid, 'ring session')));
  }
}
