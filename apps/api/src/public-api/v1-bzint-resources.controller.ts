import { Body, Controller, Get, Inject, Param, Post, Query, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { SipEndpointsFacade } from '../bizenly/sip-endpoints.facade';
import { WhatsappSipFacade } from '../bizenly/whatsapp-sip.facade';
import { AllocateChannelsInput, CreateSipEndpointInput, ListSipEndpointsQuery, ListWhatsappSipQuery, ProvisionWhatsappSipInput, ReleaseChannelsInput, RevokeSipEndpointInput } from '../bizenly/model';
import { APP_CONTEXT } from '../http/tokens';
import { AppTokenGuard, Route, type PublicRequest } from './guard';
import { IdempotencyInterceptor } from './idempotency';
import { metaGuarded } from './v1-meta.controller';
import { guarded, parseWith, uuidParam } from './views';

const EmptyBody = z.object({}).strict();

/**
 * 0.9.0 `/v1/integrations/bizenly/*` (design.md D1): channels, SIP endpoints and WhatsApp SIP.
 * Registry: public-api/bizenly-int-contract.ts (BIZENLY_INT_ROUTES). Every handler: `@Route('<operationId>')`, then
 * `const scope = this.ctx.bz.access.scope(req)` (kind bizenly + integration version), body/query through `parseWith`,
 * resources named by the caller only through `this.ctx.bz.access.*InScope(scope, …)`, then the service in `this.ctx.bz`.
 * SIP endpoints and WhatsApp accounts are facades over the voice accounts and the Meta connections (bizenly/*.facade.ts).
 */
@Controller()
@UseGuards(AppTokenGuard)
@UseInterceptors(IdempotencyInterceptor)
export class V1BzIntResourcesController {
  private readonly sipEndpoints: SipEndpointsFacade;
  private readonly whatsapp: WhatsappSipFacade;

  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {
    this.sipEndpoints = new SipEndpointsFacade(ctx.bz.deps, { devices: ctx.devices });
    this.whatsapp = new WhatsappSipFacade(ctx.bz.deps);
  }

  private get bz() {
    return this.ctx.bz;
  }

  // ------------------------------------------------------------ channels

  @Post('integrations/bizenly/channels/allocate')
  @Route('bzAllocateChannels')
  async allocate(@Req() req: PublicRequest, @Body() body: unknown) {
    const scope = this.bz.access.scope(req);
    const input = parseWith(AllocateChannelsInput, body);
    await this.bz.access.workstationInScope(scope, input.workstationId);
    return guarded(() => this.bz.capacity.allocate(scope, input));
  }

  @Post('integrations/bizenly/channels/release')
  @Route('bzReleaseChannels')
  async releaseChannels(@Req() req: PublicRequest, @Body() body: unknown) {
    const scope = this.bz.access.scope(req);
    const input = parseWith(ReleaseChannelsInput, body);
    await this.bz.access.workstationInScope(scope, input.workstationId);
    return guarded(() => this.bz.capacity.release(scope, input));
  }

  @Get('integrations/bizenly/channels/usage')
  @Route('bzChannelsUsage')
  async usage(@Req() req: PublicRequest) {
    const scope = this.bz.access.scope(req);
    return guarded(() => this.bz.capacity.usage(scope));
  }

  // ------------------------------------------------------------ SIP endpoints

  @Post('integrations/bizenly/sip/endpoints')
  @Route('bzCreateSipEndpoint')
  async createSipEndpoint(@Req() req: PublicRequest, @Body() body: unknown) {
    const scope = this.bz.access.scope(req);
    const input = parseWith(CreateSipEndpointInput, body);
    return guarded(() => this.sipEndpoints.create(scope, input));
  }

  @Get('integrations/bizenly/sip/endpoints')
  @Route('bzListSipEndpoints')
  async listSipEndpoints(@Req() req: PublicRequest, @Query() query: unknown) {
    const scope = this.bz.access.scope(req);
    const q = parseWith(ListSipEndpointsQuery, query);
    return guarded(() => this.sipEndpoints.list(scope, q));
  }

  @Post('integrations/bizenly/sip/endpoints/:id/rotate')
  @Route('bzRotateSipEndpoint')
  async rotateSipEndpoint(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = this.bz.access.scope(req);
    parseWith(EmptyBody, body);
    return guarded(() => this.sipEndpoints.rotate(scope, uuidParam(id)));
  }

  @Post('integrations/bizenly/sip/endpoints/:id/revoke')
  @Route('bzRevokeSipEndpoint')
  async revokeSipEndpoint(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = this.bz.access.scope(req);
    const input = parseWith(RevokeSipEndpointInput, body);
    return guarded(() => this.sipEndpoints.revoke(scope, uuidParam(id), input));
  }

  // ------------------------------------------------------------ WhatsApp SIP

  @Post('integrations/bizenly/whatsapp-sip/provision')
  @Route('bzProvisionWhatsappSip')
  async provisionWhatsapp(@Req() req: PublicRequest, @Body() body: unknown) {
    const scope = this.bz.access.scope(req);
    const input = parseWith(ProvisionWhatsappSipInput, body);
    return metaGuarded(() => this.whatsapp.provision(scope, input));
  }

  @Get('integrations/bizenly/whatsapp-sip/accounts')
  @Route('bzListWhatsappSipAccounts')
  async listWhatsapp(@Req() req: PublicRequest, @Query() query: unknown) {
    const scope = this.bz.access.scope(req);
    const q = parseWith(ListWhatsappSipQuery, query);
    return metaGuarded(() => this.whatsapp.list(scope, q));
  }

  @Post('integrations/bizenly/whatsapp-sip/:id/verify')
  @Route('bzVerifyWhatsappSip')
  async verifyWhatsapp(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = this.bz.access.scope(req);
    parseWith(EmptyBody, body);
    return metaGuarded(() => this.whatsapp.verify(scope, uuidParam(id)));
  }

  @Post('integrations/bizenly/whatsapp-sip/:id/disconnect')
  @Route('bzDisconnectWhatsappSip')
  async disconnectWhatsapp(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = this.bz.access.scope(req);
    parseWith(EmptyBody, body);
    return metaGuarded(() => this.whatsapp.disconnect(scope, uuidParam(id)));
  }
}
