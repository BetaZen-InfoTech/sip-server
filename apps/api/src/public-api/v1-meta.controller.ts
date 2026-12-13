import { Body, Controller, Get, Inject, Param, Patch, Post, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import type { AppContext } from '../app-context';
import { ApiError, metaOf } from '../http/http-support';
import { APP_CONTEXT } from '../http/tokens';
import { MetaError, PermissionRequestInput, ProvisionMetaInput, WaIdParam, CreateWhatsAppCallInput, RelayWebhookInput, AppRouteInput } from '../integrations/meta/model';
import { AppTokenGuard, Route, type PublicRequest } from './guard';
import { IdempotencyInterceptor } from './idempotency';
import { guarded, parseWith, uuidParam } from './views';

/** MetaError -> the standard /v1 error envelope; anything else goes through the shared mapping. */
export async function metaGuarded<T>(fn: () => Promise<T>): Promise<T> {
  return guarded(async () => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof MetaError) throw new ApiError(err.status, err.code, err.message, err.extra);
      throw err;
    }
  });
}

/**
 * Application API of WhatsApp Business Calling (Phase 11). Everything is scoped to the token's application;
 * a bound token additionally sees only the connections of its tenants. Foreign ids are 404.
 */
@Controller()
@UseGuards(AppTokenGuard)
@UseInterceptors(IdempotencyInterceptor)
export class V1MetaController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get meta() {
    return this.ctx.meta;
  }
  private tenants(req: PublicRequest): string[] | null {
    return req.bindingScope?.tenantIds ?? null;
  }

  @Post('integrations/meta/connections')
  @Route('provisionMeta')
  async provision(@Req() req: PublicRequest, @Body() body: unknown) {
    const b = parseWith(ProvisionMetaInput, body);
    const allowed = this.tenants(req);
    if (allowed && !b.tenantId) {
      if (allowed.length !== 1) throw new ApiError(422, 'validation_failed', 'tenantId is required for this token', { fields: [{ path: 'tenantId', message: 'required for a bound token' }] });
      b.tenantId = allowed[0]!;
    }
    return metaGuarded(async () => {
      const r = await this.meta.connections.provisionFromApp(req.application!.app, b, metaOf(req), allowed);
      return { connection: await this.meta.connections.appView(r.connection), created: r.created, ownerActionsRequired: r.created ? await this.meta.connections.ownerActionsRequired(r.connection) : [] };
    });
  }

  @Get('integrations/meta/connections')
  @Route('listMetaConnections')
  async list(@Req() req: PublicRequest) {
    return metaGuarded(async () => {
      const rows = await this.meta.connections.listForApp(req.application!.app._id, this.tenants(req));
      const f = await this.meta.connections.platformFacts();
      return { items: await Promise.all(rows.map((c) => this.meta.connections.appView(c, f))) };
    });
  }

  @Get('integrations/meta/connections/:id')
  @Route('getMetaConnection')
  async get(@Req() req: PublicRequest, @Param('id') id: string) {
    return metaGuarded(async () => this.meta.connections.appView(await this.meta.connections.getForApp(req.application!.app._id, uuidParam(id), this.tenants(req))));
  }

  @Patch('integrations/meta/connections/:id/route')
  @Route('setMetaRoute')
  async setRoute(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parseWith(AppRouteInput, body);
    return metaGuarded(async () => {
      const app = req.application!.app;
      const c = await this.meta.connections.setRoute(uuidParam(id), b, { type: 'application', id: app._id }, metaOf(req), { appId: app._id, allowedTenants: this.tenants(req) });
      return this.meta.connections.appView(c);
    });
  }

  @Post('integrations/meta/connections/:id/permission-requests')
  @Route('requestCallPermission')
  async requestPermission(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parseWith(PermissionRequestInput, body);
    return metaGuarded(async () => {
      const app = req.application!.app;
      const c = await this.meta.connections.getForApp(app._id, uuidParam(id), this.tenants(req));
      return this.meta.permissions.request(c, b, { type: 'application', id: app._id }, metaOf(req));
    });
  }

  @Get('integrations/meta/connections/:id/permissions/:waId')
  @Route('getCallPermission')
  async getPermission(@Req() req: PublicRequest, @Param('id') id: string, @Param('waId') waId: string) {
    const digits = WaIdParam.safeParse(waId);
    if (!digits.success) throw new ApiError(404, 'not_found', 'not found');
    return metaGuarded(async () => {
      const c = await this.meta.connections.getForApp(req.application!.app._id, uuidParam(id), this.tenants(req));
      const p = await this.meta.permissions.get(c, digits.data);
      if (!p) throw new MetaError(404, 'not_found', 'no permission record for this user');
      return p;
    });
  }

  @Post('whatsapp/calls')
  @Route('createWhatsAppCall')
  async createCall(@Req() req: PublicRequest, @Body() body: unknown) {
    const b = parseWith(CreateWhatsAppCallInput, body);
    return metaGuarded(() =>
      this.meta.calls.createBusinessCall(req.application!.app._id, b, { tenantIds: this.tenants(req), voiceAccountId: req.bindingScope?.voiceAccountId ?? null }, metaOf(req)),
    );
  }

  @Post('integrations/meta/webhook-relay')
  @Route('relayMetaWebhook')
  async relay(@Req() req: PublicRequest, @Body() body: unknown) {
    const b = parseWith(RelayWebhookInput, body);
    return metaGuarded(async () => {
      try {
        return await this.meta.webhooks.relay(req.application!.app._id, b, this.tenants(req));
      } catch (err) {
        if (err instanceof MetaError && err.status === 401) throw new MetaError(422, 'validation_failed', 'the signature does not match the payload', { fields: [{ path: 'signature', message: 'invalid' }] });
        throw err;
      }
    });
  }
}
