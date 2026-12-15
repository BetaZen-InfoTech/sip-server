import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res, StreamableFile, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { AppContext } from '../app-context';
import {
  BizenlyAdmin,
  DocsAccessInput,
  PACKAGE_ZIP_NAME,
  PROMPT_FILE_NAME,
  SyncLogsQuery,
  UsageQuery,
  WebhookLogsQuery,
} from '../bizenly/admin-views';
import { ListOperationsQuery, ResyncInput } from '../bizenly/model';
import { ApiLogQuery, queryApiLogs } from '../public-api/api-log';
import { registerAdminSchema } from './admin-openapi';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

registerAdminSchema('GET', '/bizenly/:appId/usage', { query: UsageQuery, summary: 'Calls and billing per application, agency or workstation, daily or monthly' });
registerAdminSchema('POST', '/bizenly/:appId/sync/resync', { body: ResyncInput, summary: 'Ask Bizenly to resynchronize: operation, reconcile and integration.resync.requested' });
registerAdminSchema('GET', '/bizenly/:appId/sync/logs', { query: SyncLogsQuery, summary: 'Synchronization log' });
registerAdminSchema('GET', '/bizenly/:appId/api-logs', { query: ApiLogQuery, summary: 'API request log of the application (metadata only)' });
registerAdminSchema('GET', '/bizenly/:appId/webhook-logs', { query: WebhookLogsQuery, summary: 'Webhook delivery log of the application' });
registerAdminSchema('GET', '/bizenly/:appId/operations', { query: ListOperationsQuery, summary: 'Asynchronous operations of the application' });
registerAdminSchema('PUT', '/bizenly/:appId/docs/access', { body: DocsAccessInput, summary: 'Public or Basic-auth protected integration documentation (step-up; a generated password is returned once)' });

/**
 * Owner admin API of the Bizenly integration, part 3: usage and billing, synchronization, API and webhook logs, operations,
 * documentation, the downloadable package and the prompt generator.
 */
@Controller('bizenly/:appId')
@UseGuards(OwnerSessionGuard)
export class BizenlyAdminOpsController {
  private readonly h: BizenlyAdmin;

  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {
    this.h = new BizenlyAdmin(ctx);
  }

  private async open(appId: string, req: AppRequest) {
    const ownerId = req.ownerSession!.ownerId;
    const meta = metaOf(req);
    const app = await this.h.prepare(appId, ownerId, meta);
    return { app, ownerId, meta, scope: this.h.scope(app, ownerId, meta) };
  }

  // ------------------------------------------------------------------ usage and billing

  @Get('usage')
  async usage(@Param('appId') appId: string, @Query() query: unknown, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return this.h.usageAndBilling(app, parseBody(UsageQuery, query));
  }

  // ------------------------------------------------------------------ synchronization

  @Get('sync')
  async sync(@Param('appId') appId: string, @Req() req: AppRequest) {
    const { app, scope } = await this.open(appId, req);
    const [status, state, logs] = await Promise.all([
      this.ctx.bz.sync.status(scope),
      this.ctx.bz.integration.bootstrapState(app._id),
      this.h.syncLogs(app._id, parseBody(SyncLogsQuery, { limit: 10 })),
    ]);
    return { status, bootstrap: { firstTokenAt: state?.first_token_at?.toISOString() ?? null, firstCapabilitiesAt: state?.first_capabilities_at?.toISOString() ?? null, webhookVerifiedAt: state?.webhook_verified_at?.toISOString() ?? null, firstSnapshotAt: state?.first_snapshot_at?.toISOString() ?? null, activatedAt: state?.activated_at?.toISOString() ?? null }, recentLogs: logs.items };
  }

  @Get('sync/logs')
  async syncLogs(@Param('appId') appId: string, @Query() query: unknown, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return this.h.syncLogs(app._id, parseBody(SyncLogsQuery, query));
  }

  @Post('sync/reconcile')
  @HttpCode(200)
  async reconcile(@Param('appId') appId: string, @Req() req: AppRequest) {
    const { app, ownerId, meta } = await this.open(appId, req);
    return this.ctx.bz.sync.reconcile(app._id, this.h.actor(ownerId), meta);
  }

  @Post('sync/resync')
  @HttpCode(202)
  async resync(@Param('appId') appId: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { scope } = await this.open(appId, req);
    return this.ctx.bz.sync.resync(scope, parseBody(ResyncInput, body));
  }

  // ------------------------------------------------------------------ logs

  @Get('api-logs')
  async apiLogs(@Param('appId') appId: string, @Query() query: unknown, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    const q = parseBody(ApiLogQuery, query);
    try {
      return await queryApiLogs(this.ctx.store, app._id, q);
    } catch (err) {
      if (err instanceof RangeError) throw new ApiError(422, 'validation_failed', 'invalid cursor');
      throw err;
    }
  }

  @Get('webhooks')
  async webhooks(@Param('appId') appId: string, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return this.h.webhooks(app._id);
  }

  @Get('webhook-logs')
  async webhookLogs(@Param('appId') appId: string, @Query() query: unknown, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return this.h.webhookLogs(app._id, parseBody(WebhookLogsQuery, query));
  }

  // ------------------------------------------------------------------ operations

  @Get('operations')
  async operations(@Param('appId') appId: string, @Query() query: unknown, @Req() req: AppRequest) {
    const { scope } = await this.open(appId, req);
    return this.ctx.bz.operations.list(scope, parseBody(ListOperationsQuery, query));
  }

  @Get('operations/:operationId')
  async operation(@Param('appId') appId: string, @Param('operationId') operationId: string, @Req() req: AppRequest) {
    const { scope } = await this.open(appId, req);
    return { operation: this.ctx.bz.operations.view(await this.ctx.bz.access.operationInScope(scope, operationId)) };
  }

  // ------------------------------------------------------------------ documentation, package, prompt

  @Get('docs')
  async docs(@Param('appId') appId: string, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return this.h.docsOverview(app._id);
  }

  @Get('docs/access')
  async docsAccess(@Param('appId') appId: string, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return this.h.docsAccess(app._id);
  }

  @Put('docs/access')
  @RequireStepUp()
  async setDocsAccess(@Param('appId') appId: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { app, ownerId, meta } = await this.open(appId, req);
    return this.h.setDocsAccess(app._id, parseBody(DocsAccessInput, body), ownerId, meta);
  }

  @Get('docs/search-index')
  async docsSearch(@Param('appId') appId: string, @Req() req: AppRequest) {
    await this.open(appId, req);
    return this.h.docsSearch();
  }

  @Get('docs/pages/:name')
  async docsPage(@Param('appId') appId: string, @Param('name') name: string, @Req() req: AppRequest) {
    await this.open(appId, req);
    return this.h.docsPage(name);
  }

  @Get('package')
  async packageList(@Param('appId') appId: string, @Req() req: AppRequest) {
    await this.open(appId, req);
    return this.h.packageList();
  }

  @Get('package/files/:name')
  async packageFile(@Param('appId') appId: string, @Param('name') name: string, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const { app, ownerId, meta } = await this.open(appId, req);
    const f = await this.h.packageFile(name);
    await this.h.audit(ownerId, meta, 'bizenly.package.downloaded', app._id, { file: f.name });
    res.setHeader('Content-Type', f.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${f.name.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
    return f.content;
  }

  @Get('package.zip')
  async packageZip(@Param('appId') appId: string, @Req() req: AppRequest) {
    const { app, ownerId, meta } = await this.open(appId, req);
    const zip = this.ctx.bz.docs.zip(await this.h.docsBaseUrl());
    await this.h.audit(ownerId, meta, 'bizenly.package.downloaded', app._id, { file: PACKAGE_ZIP_NAME, bytes: zip.length });
    return new StreamableFile(zip, { type: 'application/zip', disposition: `attachment; filename="${PACKAGE_ZIP_NAME}"`, length: zip.length });
  }

  @Get('prompt')
  async prompt(@Param('appId') appId: string, @Req() req: AppRequest) {
    const { app, ownerId, meta } = await this.open(appId, req);
    const markdown = this.ctx.bz.docs.prompt(await this.h.docsBaseUrl());
    await this.h.audit(ownerId, meta, 'bizenly.prompt.generated', app._id, { bytes: Buffer.byteLength(markdown, 'utf8') });
    return { filename: PROMPT_FILE_NAME, markdown };
  }
}
