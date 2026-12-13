import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { AppContext } from '../app-context';
import type { VpnKind } from '../network/vpn/vpn-model';
import { SipProbeInput } from '../network/vpn/vpn-model';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { netActor, netGuard, requireFreshStepUp, uuidParam } from './net-support';
import type { AppRequest } from './http-support';
import { ApiError } from './http-support';
import { APP_CONTEXT } from './tokens';

/** WireGuard interfaces, peers, apply with timed rollback, diagnostics (VPN-01..03). Owner-only; never part of /v1. */
@Controller('vpn')
@UseGuards(OwnerSessionGuard)
export class VpnController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get vpn() {
    return this.ctx.network.infra.vpn;
  }

  @Get()
  overview() {
    return netGuard(this.vpn.overview());
  }

  @Put('interfaces/:kind')
  @RequireStepUp()
  configure(@Param('kind') kind: string, @Body() body: unknown, @Req() req: AppRequest) {
    if (kind !== 'mgmt' && kind !== 'office') throw new ApiError(404, 'not_found', 'not found');
    return netGuard(this.vpn.configureInterface(kind as VpnKind, body, netActor(req)));
  }

  @Post('peers')
  @HttpCode(201)
  createPeer(@Body() body: unknown, @Req() req: AppRequest) {
    const b = (body ?? {}) as { keyMode?: unknown; psk?: unknown };
    // A key or pre-shared key created here is shown once: ask for fresh identity confirmation.
    if (b.keyMode === 'server_generated' || b.psk === true) requireFreshStepUp(this.ctx, req);
    return netGuard(this.vpn.createPeer(body, netActor(req)));
  }

  @Patch('peers/:id')
  patchPeer(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    if ((body as { extraAllowedIps?: unknown } | undefined)?.extraAllowedIps !== undefined) requireFreshStepUp(this.ctx, req);
    return netGuard(this.vpn.patchPeer(uuidParam(id), body, netActor(req)));
  }

  @Post('peers/:id/rotate')
  @HttpCode(200)
  @RequireStepUp()
  rotate(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return netGuard(this.vpn.rotatePeer(uuidParam(id), body, netActor(req)));
  }

  @Post('peers/:id/revoke')
  @HttpCode(200)
  @RequireStepUp()
  revoke(@Param('id') id: string, @Req() req: AppRequest) {
    return netGuard(this.vpn.revokePeer(uuidParam(id), netActor(req)));
  }

  @Post('preview')
  @HttpCode(200)
  async preview(@Req() req: AppRequest) {
    return { preview: await netGuard(this.vpn.preview(netActor(req))) };
  }

  @Post('apply')
  @HttpCode(202)
  @RequireStepUp()
  apply(@Body() body: unknown, @Req() req: AppRequest) {
    return netGuard(this.vpn.apply(body, netActor(req)));
  }

  @Post('status/refresh')
  @HttpCode(200)
  refresh(@Req() req: AppRequest) {
    return netGuard(this.vpn.refreshStatus(netActor(req)));
  }

  @Post('peers/:id/diagnose')
  @HttpCode(200)
  diagnose(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return netGuard(this.vpn.diagnose(uuidParam(id), body ?? {}, netActor(req)));
  }

  @Post('peers/:id/artifacts')
  @HttpCode(201)
  artifact(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return netGuard(this.vpn.peerArtifact(uuidParam(id), body, netActor(req)));
  }

  @Post('sip-probe')
  @HttpCode(200)
  sipProbe(@Body() body: unknown, @Req() req: AppRequest) {
    const b = SipProbeInput.parse(body);
    return netGuard(this.vpn.sipProbe(b, netActor(req)));
  }
}
