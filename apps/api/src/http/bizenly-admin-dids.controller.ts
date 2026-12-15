import { Body, Controller, Get, Header, HttpCode, Inject, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import {
  AssignOwnerDidInput,
  AssignmentsQuery,
  BizenlyAdmin,
  DidHistoryQuery,
  ForceAvailableInput,
  InvalidDidQuery,
  OwnerDidQuery,
  OwnerReleaseInput,
  ReleasedDidQuery,
  RetireInput,
} from '../bizenly/admin-views';
import { OwnerDidUpdateInput, ReplaceDidInput, TransferDidInput } from '../bizenly/model';
import { guarded } from '../public-api/views';
import { registerAdminSchema } from './admin-openapi';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

registerAdminSchema('GET', '/bizenly/:appId/dids', { query: OwnerDidQuery, summary: 'DID inventory with filters, search, sorting and offset pagination' });
registerAdminSchema('GET', '/bizenly/:appId/dids/export.csv', { query: OwnerDidQuery, summary: 'DID inventory as CSV (same filters, at most 20000 rows)' });
registerAdminSchema('GET', '/bizenly/:appId/dids/assignments', { query: AssignmentsQuery, summary: 'DIDs assigned to the application' });
registerAdminSchema('GET', '/bizenly/:appId/dids/history', { query: DidHistoryQuery, summary: 'Assignment history of the application' });
registerAdminSchema('GET', '/bizenly/:appId/dids/invalid', { query: InvalidDidQuery, summary: 'Invalid or degraded DIDs of the application with affected workstations' });
registerAdminSchema('GET', '/bizenly/:appId/dids/released', { query: ReleasedDidQuery, summary: 'Released, quarantined and retired DIDs of the application' });
registerAdminSchema('POST', '/bizenly/:appId/dids/assign', { body: AssignOwnerDidInput, summary: 'Assign a DID to a workstation of the application (step-up)' });
registerAdminSchema('PATCH', '/bizenly/:appId/dids/:ref', { body: OwnerDidUpdateInput, summary: 'Edit owner-controlled DID attributes (step-up for provider status, sharing, offered applications)' });
registerAdminSchema('POST', '/bizenly/:appId/dids/:ref/release', { body: OwnerReleaseInput, summary: 'Release a DID through the release workflow (step-up)' });
registerAdminSchema('POST', '/bizenly/:appId/dids/:ref/transfer', { body: TransferDidInput, summary: 'Move a DID to another workstation of the application (step-up)' });
registerAdminSchema('POST', '/bizenly/:appId/dids/:ref/replace', { body: ReplaceDidInput, summary: 'Replace an invalid DID: asynchronous (step-up)' });
const MaintenanceInput = z.object({ on: z.boolean(), reason: z.string().trim().max(200).optional() }).strict();
registerAdminSchema('POST', '/bizenly/:appId/dids/:ref/maintenance', { body: MaintenanceInput, summary: 'Put a DID into or out of owner maintenance: it is not offered for reservation or assignment meanwhile (step-up)' });
registerAdminSchema('POST', '/bizenly/:appId/dids/:ref/release/:action', { summary: 'Retry, force (terminate live calls) or cancel the open or failed release of a DID (step-up); action is retry, force or cancel' });
registerAdminSchema('POST', '/bizenly/:appId/dids/:ref/force-available', { body: ForceAvailableInput, summary: 'Return a quarantined or released DID to the pool now (step-up)' });
registerAdminSchema('POST', '/bizenly/:appId/dids/:ref/retire', { body: RetireInput, summary: 'Retire a DID permanently: provider status becomes disconnected (step-up)' });

/**
 * Owner admin API of the Bizenly integration, part 2: DID inventory, assignments and history, invalid DIDs, released and
 * quarantined DIDs. The owner sees the whole inventory; every action on a DID that is allocated to an application is
 * limited to the application of the path (another application's DID is 404).
 */
@Controller('bizenly/:appId')
@UseGuards(OwnerSessionGuard)
export class BizenlyAdminDidsController {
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

  /** The DID's internal id, which the lifecycle services need. Older rows without one cannot be acted on through them. */
  private async idOf(appId: string, ref: string): Promise<{ didId: string; number: string; version: number }> {
    const doc = await this.h.didForApp(appId, ref);
    if (!doc.did_id) throw new ApiError(409, 'did_id_missing', 'this DID has no internal id yet; run the 0018 migration backfill');
    return { didId: doc.did_id, number: doc._id, version: doc.version ?? 1 };
  }

  // ------------------------------------------------------------------ lists (static paths first)

  @Get('dids')
  async dids(@Param('appId') appId: string, @Query() query: unknown, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return this.h.inventory(app._id, parseBody(OwnerDidQuery, query));
  }

  @Get('dids/summary')
  async summary(@Param('appId') appId: string, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return this.h.inventorySummary(app._id);
  }

  @Get('dids/export.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async exportCsv(@Param('appId') appId: string, @Query() query: unknown, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const { app, ownerId, meta } = await this.open(appId, req);
    const q = parseBody(OwnerDidQuery, { ...(query as object), cursor: undefined });
    const out = await this.h.inventoryCsv(app._id, q);
    await this.h.audit(ownerId, meta, 'bizenly.did_inventory.exported', app._id, { rows: out.rows, scope: q.scope });
    res.setHeader('Content-Disposition', `attachment; filename="did-inventory-${new Date().toISOString().slice(0, 10)}.csv"`);
    return out.csv;
  }

  @Get('dids/assignments')
  async assignments(@Param('appId') appId: string, @Query() query: unknown, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return this.h.assignments(app._id, parseBody(AssignmentsQuery, query));
  }

  @Get('dids/history')
  async history(@Param('appId') appId: string, @Query() query: unknown, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return this.h.history(app._id, parseBody(DidHistoryQuery, query));
  }

  @Get('dids/invalid')
  async invalid(@Param('appId') appId: string, @Query() query: unknown, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return this.h.invalidDids(app._id, parseBody(InvalidDidQuery, query));
  }

  @Get('dids/released')
  async released(@Param('appId') appId: string, @Query() query: unknown, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return this.h.releasedDids(app._id, parseBody(ReleasedDidQuery, query));
  }

  @Post('dids/assign')
  @RequireStepUp()
  async assign(@Param('appId') appId: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { app, ownerId, meta } = await this.open(appId, req);
    const input = parseBody(AssignOwnerDidInput, body);
    return { did: await guarded(() => this.h.assignOwner(app, input, ownerId, meta)) };
  }

  // ------------------------------------------------------------------ one DID

  @Get('dids/:ref')
  async one(@Param('appId') appId: string, @Param('ref') ref: string, @Req() req: AppRequest) {
    const { app } = await this.open(appId, req);
    return this.h.didDetail(app._id, ref);
  }

  @Patch('dids/:ref')
  async update(@Param('appId') appId: string, @Param('ref') ref: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { app, ownerId, meta } = await this.open(appId, req);
    const input = parseBody(OwnerDidUpdateInput, body);
    // Provider status, sharing and the offered-application list decide who may take the number: critical.
    if ((input.providerStatus !== undefined || input.sharing !== undefined || input.offeredAppIds !== undefined) && !this.ctx.auth.isStepUpFresh(req.ownerSession!)) {
      throw new ApiError(403, 'step_up_required', 'confirm your identity again to continue');
    }
    const doc = await this.h.didForApp(app._id, ref);
    await this.ctx.bz.didInventory.ownerUpdate(doc._id, input, this.h.actor(ownerId), meta);
    const [row] = await this.h.didRows(app._id, [await this.h.didByRef(doc._id)]);
    return { did: row };
  }

  @Post('dids/:ref/verify')
  @HttpCode(200)
  async verify(@Param('appId') appId: string, @Param('ref') ref: string, @Req() req: AppRequest) {
    const { app, scope } = await this.open(appId, req);
    const { didId } = await this.idOf(app._id, ref);
    return this.ctx.bz.didHealth.verify(scope, didId);
  }

  @Get('dids/:ref/recommend')
  async recommend(@Param('appId') appId: string, @Param('ref') ref: string, @Req() req: AppRequest) {
    const { app, scope } = await this.open(appId, req);
    const { didId } = await this.idOf(app._id, ref);
    return this.ctx.bz.didHealth.recommend(scope, didId);
  }

  @Post('dids/:ref/replace')
  @HttpCode(202)
  @RequireStepUp()
  async replace(@Param('appId') appId: string, @Param('ref') ref: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { app, scope } = await this.open(appId, req);
    const { didId } = await this.idOf(app._id, ref);
    return this.ctx.bz.didHealth.replace(scope, didId, parseBody(ReplaceDidInput, body));
  }

  @Post('dids/:ref/release')
  @HttpCode(202)
  @RequireStepUp()
  async release(@Param('appId') appId: string, @Param('ref') ref: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { app, ownerId, meta } = await this.open(appId, req);
    const input = parseBody(OwnerReleaseInput, body);
    const doc = await this.h.didForApp(app._id, ref);
    const alloc = await this.ctx.store.col<{ _id: string; app_id: string }>('did_allocations').findOne({ _id: doc._id } as never);
    if (!alloc || alloc.app_id !== app._id) throw new ApiError(409, 'did_not_assigned', 'the DID is not assigned to this application');
    // The D8 workflow (live-call policy, cleanup, history, billing, quarantine). The immediate didLifecycle.ownerRelease is
    // only for the legacy TenancyService contract.
    const entitlements = await this.ctx.bz.entitlements.get(app._id);
    const started = await this.ctx.bz.didRelease.start({
      appId: app._id,
      number: doc._id,
      reason: 'owner_released',
      activeCalls: input.activeCalls ?? entitlements.release_active_calls,
      actor: this.h.actor(ownerId),
      meta,
    });
    await this.ctx.bz.didRelease.advance(started._id).catch(() => undefined); // the sweeper retries a step that failed now
    const job = (await this.ctx.bz.didRelease.get(started._id)) ?? started;
    const operation = job.operation_id ? await this.ctx.bz.operations.get(app._id, job.operation_id) : null;
    return { job: this.h.jobView(job), operation: operation ? this.ctx.bz.operations.view(operation) : null };
  }

  /** Owner control of a stuck release: retry a failed one, force it (terminate live calls) or cancel it (the number returns to assigned). */
  @Post('dids/:ref/release/:action')
  @HttpCode(200)
  @RequireStepUp()
  async releaseControl(@Param('appId') appId: string, @Param('ref') ref: string, @Param('action') action: string, @Req() req: AppRequest) {
    if (action !== 'retry' && action !== 'force' && action !== 'cancel') throw new ApiError(404, 'not_found', 'unknown release action');
    const { app, ownerId, meta } = await this.open(appId, req);
    const doc = await this.h.didForApp(app._id, ref);
    const job = await this.ctx.store
      .col<{ _id: string; did: string; app_id: string; state: string; created_at: Date }>('did_release_jobs')
      .findOne({ did: doc._id, app_id: app._id, state: { $in: ['requested', 'waiting_calls', 'cleaning', 'failed'] } } as never, { sort: { created_at: -1 } });
    if (!job) throw new ApiError(404, 'not_found', 'this number has no open or failed release');
    const actor = this.h.actor(ownerId);
    const rel = this.ctx.bz.didRelease;
    const out = action === 'retry' ? await rel.retry(job._id, actor, meta) : action === 'force' ? await rel.force(job._id, actor, meta) : await rel.cancel(job._id, actor, meta);
    const fresh = (await rel.get(out._id)) ?? out;
    const operation = fresh.operation_id ? await this.ctx.bz.operations.get(app._id, fresh.operation_id) : null;
    return { job: this.h.jobView(fresh), operation: operation ? this.ctx.bz.operations.view(operation) : null };
  }

  @Post('dids/:ref/maintenance')
  @HttpCode(200)
  @RequireStepUp()
  async maintenance(@Param('appId') appId: string, @Param('ref') ref: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { app, ownerId, meta } = await this.open(appId, req);
    const input = parseBody(MaintenanceInput, body);
    const doc = await this.h.didForApp(app._id, ref);
    await this.ctx.bz.didInventory.ownerSetMaintenance(doc._id, input.on, input.reason ?? null, this.h.actor(ownerId), meta);
    const [row] = await this.h.didRows(app._id, [await this.h.didByRef(doc._id)]);
    return { did: row! };
  }

  @Post('dids/:ref/transfer')
  @HttpCode(200)
  @RequireStepUp()
  async transfer(@Param('appId') appId: string, @Param('ref') ref: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { app, scope } = await this.open(appId, req);
    const { didId } = await this.idOf(app._id, ref);
    return this.ctx.bz.didLifecycle.transfer(scope, didId, parseBody(TransferDidInput, body));
  }

  @Post('dids/:ref/force-available')
  @HttpCode(200)
  @RequireStepUp()
  async forceAvailable(@Param('appId') appId: string, @Param('ref') ref: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { app, ownerId, meta } = await this.open(appId, req);
    const input = parseBody(ForceAvailableInput, body);
    return { did: await this.h.moveAllocation(app._id, ref, 'available', ownerId, meta, input.reason) };
  }

  @Post('dids/:ref/retire')
  @HttpCode(200)
  @RequireStepUp()
  async retire(@Param('appId') appId: string, @Param('ref') ref: string, @Body() body: unknown, @Req() req: AppRequest) {
    const { app, ownerId, meta } = await this.open(appId, req);
    const input = parseBody(RetireInput, body);
    return { did: await this.h.moveAllocation(app._id, ref, 'retired', ownerId, meta, input.reason) };
  }
}
