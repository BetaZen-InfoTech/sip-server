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

/** WebRTC session details per voice account: at most this many per minute (credentials last hours; this is only abuse protection). */
export const SESSIONS_PER_MINUTE = 30;

/**
 * POST /v1/webrtc/session. Not idempotent on purpose: the response holds TURN credentials, which must never be
 * stored in the idempotency table; repeating the request is harmless (it only mints new short-lived credentials).
 */
@Controller()
@UseGuards(AppTokenGuard)
export class RtcPublicController {
  private readonly limiter = new TokenBucketLimiter();

  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Post('webrtc/session')
  @Route('createWebrtcSession')
  async createSession(@Body() body: unknown, @Req() req: PublicRequest, @Res({ passthrough: true }) res: Response) {
    const input = parseWith(WebrtcSessionInput, body);
    const app = req.application!.app;
    res.setHeader('Cache-Control', 'no-store');
    return guarded(async () => {
      try {
        const va = await this.ctx.tenancy.getAccountDoc(app._id, input.voiceAccountId); // foreign or unknown id: 404
        await this.ctx.tenancy.usableTenant(app, va.tenant_id); // 403 tenant_disabled / tenant_not_mapped
        if (!va.desired_enabled) throw new ApiError(409, 'voice_account_disabled', 'the voice account is disabled');
        if (va.state !== 'active') throw new ApiError(409, 'voice_account_not_ready', 'the voice account is not active yet (the owner has not applied the SIP configuration)');
        const ep = await this.ctx.tenancy.endpointOf(va);
        if (!ep) throw new ApiError(404, 'not_found', 'voice account not found');
        if (ep.webrtc !== true) throw new ApiError(422, 'validation_failed', 'WebRTC is not enabled on this voice account: enable it first (PATCH /v1/voice-accounts/:id with webrtc: true)');
        const take = this.limiter.take(`webrtc:${va._id}`, SESSIONS_PER_MINUTE);
        if (!take.ok) {
          res.setHeader('Retry-After', String(take.retryAfterSec));
          throw new ApiError(429, 'rate_limited', 'too many WebRTC session requests for this voice account', { retryAfter: take.retryAfterSec });
        }
        const [wss, conn] = await Promise.all([this.ctx.rtc.wss(), this.ctx.tenancy.connectionDetails()]);
        if (!wss) throw new RtcError(503, 'webrtc_unavailable', 'no public address or hostname is known for WebRTC signalling');
        // The ticket (the lower cap) first: a refused ticket must not leave a counted TURN grant behind.
        const wsTicket = await this.ctx.wsTickets.issue({ kind: 'voice_account', appId: app._id, voiceAccountId: va._id }, { boundIp: null });
        const grant = await this.ctx.rtc.issue({ kind: 'voice_account', id: va._id }, { appId: app._id });
        return {
          voiceAccountId: va._id,
          sip: { wssUrl: wss.url, domain: conn.domain ?? wss.domain, username: ep.username, extension: ep.extension, certificateTrusted: wss.certificateTrusted },
          iceServers: grant.iceServers,
          iceTransportPolicy: grant.iceTransportPolicy,
          expiresAt: grant.expiresAt,
          ttlSeconds: grant.ttlSeconds,
          wsTicket,
        };
      } catch (err) {
        if (err instanceof RtcError) throw new ApiError(err.status, err.code, err.message, err.extra);
        throw err;
      }
    });
  }
}
