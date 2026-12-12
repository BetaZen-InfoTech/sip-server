import { Body, Controller, Inject, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { AppContext } from '../app-context';
import { TokenBucketLimiter } from '../apps/rate-limit';
import { ApiError } from '../http/http-support';
import { APP_CONTEXT } from '../http/tokens';
import { RtcError } from '../rtc/contracts';
import { WebrtcSessionInput } from '../rtc/rtc-contract';
import { AppTokenGuard, Route, type PublicRequest } from './guard';
import { guarded, parseWith } from './views';

/** Tickets per voice account per minute (abuse protection; the hourly caps are owner settings). */
export const TICKETS_PER_MINUTE = 60;

/** POST /v1/webrtc/ws-ticket: a single-use WebSocket ticket, with the same subject checks as the WebRTC session. */
@Controller()
@UseGuards(AppTokenGuard)
export class RtcTicketPublicController {
  private readonly limiter = new TokenBucketLimiter();

  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Post('webrtc/ws-ticket')
  @Route('createWebrtcWsTicket')
  async create(@Body() body: unknown, @Req() req: PublicRequest, @Res({ passthrough: true }) res: Response) {
    const input = parseWith(WebrtcSessionInput, body);
    const app = req.application!.app;
    res.setHeader('Cache-Control', 'no-store');
    return guarded(async () => {
      try {
        const va = await this.ctx.tenancy.getAccountDoc(app._id, input.voiceAccountId);
        await this.ctx.tenancy.usableTenant(app, va.tenant_id);
        if (!va.desired_enabled) throw new ApiError(409, 'voice_account_disabled', 'the voice account is disabled');
        if (va.state !== 'active') throw new ApiError(409, 'voice_account_not_ready', 'the voice account is not active yet (the owner has not applied the SIP configuration)');
        const ep = await this.ctx.tenancy.endpointOf(va);
        if (!ep) throw new ApiError(404, 'not_found', 'voice account not found');
        if (ep.webrtc !== true) throw new ApiError(422, 'validation_failed', 'WebRTC is not enabled on this voice account');
        const take = this.limiter.take(`wsticket:${va._id}`, TICKETS_PER_MINUTE);
        if (!take.ok) {
          res.setHeader('Retry-After', String(take.retryAfterSec));
          throw new ApiError(429, 'rate_limited', 'too many WebSocket ticket requests for this voice account', { retryAfter: take.retryAfterSec });
        }
        return await this.ctx.wsTickets.issue({ kind: 'voice_account', appId: app._id, voiceAccountId: va._id }, { boundIp: null });
      } catch (err) {
        if (err instanceof RtcError) throw new ApiError(err.status, err.code, err.message, err.extra);
        throw err;
      }
    });
  }
}
