import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { AppContext } from '../app-context';
import { AppError } from '../apps/application.service';
import { TokenBucketLimiter } from '../apps/rate-limit';
import { JobError } from '../jobs/job.service';
import { RtcError } from '../rtc/contracts';
import { IceEndpointInput } from '../rtc/rtc-model';
import { PushTestInput } from '../rtc/push/push-model';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Domain errors of the WebRTC layer → the standard admin error envelope. */
function mapErrors(err: unknown): never {
  if (err instanceof RtcError) throw new ApiError(err.status, err.code, err.message, err.extra);
  if (err instanceof JobError) throw new ApiError(err.code === 'busy' ? 409 : 422, err.code, err.message);
  if (err instanceof AppError && err.code === 'not_found') throw new ApiError(404, 'not_found', err.message);
  throw err;
}

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    return mapErrors(err);
  }
}

function limit(l: TokenBucketLimiter, key: string, perMinute: number) {
  const take = l.take(key, perMinute);
  if (!take.ok) throw new ApiError(429, 'rate_limited', 'too many requests; wait a moment', { retryAfter: take.retryAfterSec });
}

/** Owner panel: WebRTC (WSS + TURN) status, real probes, settings, apply and ICE details for owner test endpoints. */
@Controller('rtc')
@UseGuards(OwnerSessionGuard)
export class RtcAdminController {
  private readonly limiter = new TokenBucketLimiter();

  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get('status')
  async status() {
    return guarded(() => this.ctx.rtc.status());
  }

  @Post('probe')
  @HttpCode(200)
  async probe() {
    limit(this.limiter, 'probe', 6);
    return guarded(() => this.ctx.rtc.probe());
  }

  @Get('settings')
  async settings() {
    return guarded(() => this.ctx.rtc.settings());
  }

  @Put('settings')
  async updateSettings(@Body() body: unknown, @Req() req: AppRequest) {
    return guarded(() => this.ctx.rtc.updateSettings(body, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Post('apply')
  @HttpCode(202)
  @RequireStepUp()
  async apply(@Body() body: unknown, @Req() req: AppRequest) {
    return guarded(async () => ({ jobId: (await this.ctx.rtc.apply(body, req.ownerSession!.ownerId, metaOf(req)))._id }));
  }

  /** ICE servers and signalling details for an owner endpoint that has WebRTC enabled (the panel softphone). */
  @Post('ice-servers')
  @HttpCode(200)
  async iceServers(@Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(IceEndpointInput, body);
    limit(this.limiter, 'ice', 30);
    return guarded(async () => {
      const ep = await this.ctx.store.col<{ _id: string; username: string; extension: string; enabled: boolean; webrtc?: boolean; app_id?: string | null }>('sip_endpoints').findOne({ _id: input.endpointId });
      if (!ep) throw new ApiError(404, 'not_found', 'endpoint not found');
      if (ep.webrtc !== true) throw new ApiError(422, 'validation_failed', 'WebRTC is not enabled on this endpoint');
      if (!ep.enabled) throw new ApiError(409, 'endpoint_disabled', 'the endpoint is disabled');
      const [wss, conn] = await Promise.all([this.ctx.rtc.wss(), this.ctx.tenancy.connectionDetails()]);
      if (!wss) throw new RtcError(503, 'webrtc_unavailable', 'no public address or hostname is known for WebRTC signalling');
      // The ticket (the lower cap) first: a refused ticket must not leave a counted TURN grant behind.
      const wsTicket = await this.ctx.wsTickets.issue({ kind: 'owner_endpoint', endpointId: ep._id }, { boundIp: req.ip ?? null });
      const grant = await this.ctx.rtc.issue({ kind: 'owner_endpoint', id: ep._id }, { appId: null });
      return { ...grant, wsTicket, sip: { wssUrl: wss.url, domain: conn.domain ?? wss.domain, username: ep.username, extension: ep.extension, certificateTrusted: wss.certificateTrusted } };
    });
  }
}

/** Owner panel: optional direct push credentials per application (FCM HTTP v1, APNs VoIP). */
@Controller('applications')
@UseGuards(OwnerSessionGuard)
export class PushAdminController {
  private readonly limiter = new TokenBucketLimiter();

  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private async appId(id: string): Promise<string> {
    if (!UUID.test(id)) throw new ApiError(404, 'not_found', 'application not found');
    try {
      return (await this.ctx.apps.get(id))._id;
    } catch (err) {
      return mapErrors(err);
    }
  }

  @Get(':id/push')
  async status(@Param('id') id: string) {
    const appId = await this.appId(id);
    return guarded(() => this.ctx.push.status(appId));
  }

  @Put(':id/push/fcm')
  @RequireStepUp()
  async setFcm(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const appId = await this.appId(id);
    return guarded(() => this.ctx.push.setFcm(appId, body, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Put(':id/push/apns')
  @RequireStepUp()
  async setApns(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const appId = await this.appId(id);
    return guarded(() => this.ctx.push.setApns(appId, body, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Delete(':id/push/:kind')
  @RequireStepUp()
  async remove(@Param('id') id: string, @Param('kind') kind: string, @Req() req: AppRequest) {
    if (kind !== 'fcm' && kind !== 'apns') throw new ApiError(404, 'not_found', 'unknown push kind');
    const appId = await this.appId(id);
    return guarded(() => this.ctx.push.remove(appId, kind, req.ownerSession!.ownerId, metaOf(req)));
  }

  /** Sends a real test push to one device of the application and returns the provider's actual answer. */
  @Post(':id/push/test')
  @HttpCode(200)
  async test(@Param('id') id: string, @Body() body: unknown) {
    const appId = await this.appId(id);
    const input = parseBody(PushTestInput, body);
    limit(this.limiter, `test:${appId}`, 5);
    return guarded(async () => {
      const dev = await this.ctx.store
        .col<{ _id: string; app_id: string; platform: 'android' | 'ios' | 'web'; push_kind: 'fcm' | 'apns_voip' | 'none'; push_env: 'sandbox' | 'production' | null; push_topic: string | null; push_secret_id: string | null; state: string }>('devices')
        .findOne({ _id: input.deviceId, app_id: appId });
      if (!dev) throw new ApiError(404, 'not_found', 'device not found');
      if (dev.state !== 'active') throw new ApiError(409, 'device_revoked', 'the device is revoked');
      if (dev.push_kind === 'none' || !dev.push_secret_id || dev.platform === 'web') throw new ApiError(409, 'push_not_configured', 'this device has no push token');
      const cfg = await this.ctx.push.configured(appId);
      if (!(dev.push_kind === 'fcm' ? cfg.fcm : cfg.apns)) throw new ApiError(409, 'push_not_configured', `configure ${dev.push_kind === 'fcm' ? 'FCM' : 'APNs'} credentials for this application first`);
      const token = await this.ctx.vault.getById(dev.push_secret_id);
      if (!token) throw new ApiError(409, 'push_not_configured', 'the device push token is missing');
      const [result] = await this.ctx.push.send(
        appId,
        [{ deviceId: dev._id, platform: dev.platform === 'ios' ? 'ios' : 'android', kind: dev.push_kind, token, environment: dev.push_env, topic: dev.push_topic }],
        { type: 'bz.test', applicationId: appId, sentAt: this.ctx.now().toISOString() },
        60,
      );
      if (!result) throw new ApiError(502, 'push_failed', 'no result from the push provider');
      return result;
    });
  }
}
