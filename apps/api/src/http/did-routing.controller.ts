import { Body, Controller, Delete, Get, Inject, Param, Put, Req, UseGuards } from '@nestjs/common';
import type { AppContext } from '../app-context';
import { buildChannelsView } from '../telephony/channels.service';
import { metaOf, type AppRequest } from './http-support';
import { voiceGuard } from './ivr.controller';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

/** DID business hours and fallback (SIP-06, ADR-95). Owner only; every change needs a fresh step-up and is audited. */
@Controller('did-routes')
@UseGuards(OwnerSessionGuard)
export class DidRoutingController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get svc() {
    return this.ctx.voice.didRoutes;
  }

  @Get('routing')
  list() {
    return voiceGuard(this.svc.listRouting());
  }

  @Get(':did/routing')
  get(@Param('did') did: string) {
    return voiceGuard(this.svc.getRouting(did));
  }

  @Put(':did/schedule')
  @RequireStepUp()
  setSchedule(@Param('did') did: string, @Body() body: unknown, @Req() req: AppRequest) {
    return voiceGuard(this.svc.setSchedule(did, body, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Delete(':did/schedule')
  @RequireStepUp()
  clearSchedule(@Param('did') did: string, @Req() req: AppRequest) {
    return voiceGuard(this.svc.clearSchedule(did, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Put(':did/fallback')
  @RequireStepUp()
  setFallback(@Param('did') did: string, @Body() body: unknown, @Req() req: AppRequest) {
    return voiceGuard(this.svc.setFallback(did, body, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Delete(':did/fallback')
  @RequireStepUp()
  clearFallback(@Param('did') did: string, @Req() req: AppRequest) {
    return voiceGuard(this.svc.clearFallback(did, req.ownerSession!.ownerId, metaOf(req)));
  }
}

/** Channel pools (DB-05, ADR-98): read-only usage against the trunk, application and global limits. */
@Controller('sip')
@UseGuards(OwnerSessionGuard)
export class SipChannelsController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get('channels')
  channels() {
    return buildChannelsView({ store: this.ctx.store, calls: this.ctx.calls, policies: this.ctx.policies, now: this.ctx.now });
  }
}
