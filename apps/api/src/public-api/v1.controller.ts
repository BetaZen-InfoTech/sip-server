import { Body, Controller, Get, Inject, Param, Patch, Post, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import type { AppContext } from '../app-context';
import { ApiError, metaOf } from '../http/http-support';
import { APP_CONTEXT } from '../http/tokens';
import { tenantView } from '../apps/tenancy.service';
import {
  EmptyBody,
  ListCallsQuery,
  ListDidsQuery,
  ListQuery,
  ListVoiceAccountsQuery,
  UsageQuery,
} from './contract';
import { AppTokenGuard, Route, type PublicRequest } from './guard';
import { IdempotencyInterceptor } from './idempotency';
import { guarded, parseWith, uuidParam } from './views';

/**
 * Application API (blueprint §19): tenants, voice accounts, numbers, calls, usage.
 * Every handler works on `req.application.app`, the application the token belongs to; ids in
 * URLs and bodies are only selectors that are looked up within that application.
 */
@Controller()
@UseGuards(AppTokenGuard)
@UseInterceptors(IdempotencyInterceptor)
export class V1Controller {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private actor(req: PublicRequest) {
    return { type: 'application' as const, id: req.application!.app._id };
  }

  // ------------------------------------------------------------------ tenants

  @Get('tenants')
  @Route('listTenants')
  async listTenants(@Req() req: PublicRequest) {
    const q = parseWith(ListQuery, req.query);
    return guarded(() => this.ctx.tenancy.pageTenants(req.application!.app, q, req.bindingScope?.tenantIds)); // Phase 11: a bound token sees its own tenants
  }

  @Get('tenants/:id')
  @Route('getTenant')
  async getTenant(@Param('id') id: string, @Req() req: PublicRequest) {
    const app = req.application!.app;
    return guarded(async () => {
      const t = await this.ctx.tenancy.getTenant(app, uuidParam(id));
      return tenantView(t, this.ctx.tenancy.tenantUsability(app, t));
    });
  }

  // ------------------------------------------------------------------ voice accounts

  @Get('voice-accounts')
  @Route('listVoiceAccounts')
  async listVoiceAccounts(@Req() req: PublicRequest) {
    const q = parseWith(ListVoiceAccountsQuery, req.query);
    return guarded(() => this.ctx.tenancy.pageVoiceAccounts(req.application!.app._id, q));
  }

  @Post('voice-accounts')
  @Route('createVoiceAccount')
  async createVoiceAccount(@Body() body: unknown, @Req() req: PublicRequest) {
    return guarded(() => this.ctx.tenancy.createVoiceAccount(req.application!.app, body, this.actor(req), metaOf(req)));
  }

  @Get('voice-accounts/:id')
  @Route('getVoiceAccount')
  async getVoiceAccount(@Param('id') id: string, @Req() req: PublicRequest) {
    return guarded(() => this.ctx.tenancy.getVoiceAccount(req.application!.app._id, uuidParam(id)));
  }

  @Patch('voice-accounts/:id')
  @Route('updateVoiceAccount')
  async updateVoiceAccount(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    return guarded(() => this.ctx.tenancy.updateVoiceAccount(req.application!.app, uuidParam(id), body, this.actor(req), metaOf(req)));
  }

  @Post('voice-accounts/:id/rotate')
  @Route('rotateVoiceAccount')
  async rotate(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    parseWith(EmptyBody, body);
    return guarded(() => this.ctx.tenancy.rotateVoiceAccount(req.application!.app, uuidParam(id), this.actor(req), metaOf(req)));
  }

  @Post('voice-accounts/:id/disable')
  @Route('disableVoiceAccount')
  async disable(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    parseWith(EmptyBody, body);
    return guarded(() => this.ctx.tenancy.setVoiceAccountEnabled(req.application!.app, uuidParam(id), false, this.actor(req), metaOf(req)));
  }

  @Post('voice-accounts/:id/enable')
  @Route('enableVoiceAccount')
  async enable(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    parseWith(EmptyBody, body);
    return guarded(() => this.ctx.tenancy.setVoiceAccountEnabled(req.application!.app, uuidParam(id), true, this.actor(req), metaOf(req)));
  }

  // ------------------------------------------------------------------ numbers

  @Get('dids')
  @Route('listDids')
  async listDids(@Req() req: PublicRequest) {
    const q = parseWith(ListDidsQuery, req.query);
    return guarded(() => this.ctx.tenancy.pageDids(req.application!.app._id, q));
  }

  // ------------------------------------------------------------------ calls

  @Get('calls')
  @Route('listCalls')
  async listCalls(@Req() req: PublicRequest) {
    const q = parseWith(ListCallsQuery, req.query);
    return guarded(() =>
      this.ctx.callRequests.list(req.application!.app, {
        ...q,
        ...(q.from ? { from: new Date(q.from) } : {}),
        ...(q.to ? { to: new Date(q.to) } : {}),
      } as never),
    );
  }

  // `calls/active` is declared before `calls/:id`.
  @Get('calls/active')
  @Route('activeCalls')
  async activeCalls(@Req() req: PublicRequest) {
    return guarded(() => this.ctx.callRequests.active(req.application!.app, req.bindingScope)); // Phase 11: bound tokens see their own tenants / voice account
  }

  @Get('calls/:id')
  @Route('getCall')
  async getCall(@Param('id') id: string, @Req() req: PublicRequest) {
    return guarded(() => this.ctx.callRequests.get(req.application!.app, uuidParam(id)));
  }

  @Post('calls')
  @Route('createCall')
  async createCall(@Body() body: unknown, @Req() req: PublicRequest) {
    const mode = (body as { mode?: unknown } | null)?.mode;
    if (mode !== undefined && mode !== 'agent_first') {
      // Phase 10 modes (ai_agent, ivr) are not available yet; never pretend to start them.
      throw new ApiError(422, 'mode_not_supported', 'only mode agent_first is available; AI and IVR modes arrive in a later release');
    }
    return guarded(() => this.ctx.callRequests.originate(req.application!.app, body, metaOf(req), req.bindingScope)); // Phase 11: internal destinations stay inside the binding
  }

  @Post('calls/:id/hangup')
  @Route('hangupCall')
  async hangup(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    return guarded(async () => {
      await this.ctx.callRequests.hangup(req.application!.app, uuidParam(id), body, metaOf(req));
      return { ok: true as const };
    });
  }

  // ------------------------------------------------------------------ usage

  @Get('usage')
  @Route('usage')
  async usage(@Req() req: PublicRequest) {
    const q = parseWith(UsageQuery, req.query);
    return guarded(() => this.ctx.usage.daily(req.application!.app._id, q.from, q.to));
  }

  @Get('channels/usage')
  @Route('channelsUsage')
  async channelsUsage(@Req() req: PublicRequest) {
    return guarded(() => this.ctx.callRequests.channelsUsage(req.application!.app));
  }
}
